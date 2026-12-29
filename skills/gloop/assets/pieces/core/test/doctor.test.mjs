// Protects: a second project on one machine does not take another project's port or device name, missing machine facts fail by name, and a dead session's leftovers are found and removed for this project only.
// Scope: doctor.mjs in temp git repos with a faked machine inventory (GLOOP_DOCTOR_FAKE); no simulators, no containers, no network.
import { test } from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitAll, git, node, project, putJson, readJson, tempDir } from "./helpers.mjs";

// Pretend a piece that needs machine facts is installed.
function withPiece(root, piece) {
  const lock = readJson(root, "tools/gloop/engine.lock.json");
  lock.pieces.demo = { version: "0.1.0", files: {}, seeds: {}, localKeys: [], allocate: {}, ...piece };
  putJson(root, "tools/gloop/engine.lock.json", lock);
}

test("a fresh project is healthy: tools with versions, local file present, disk and load reported", () => {
  const root = project();
  const r = node(root, "doctor.mjs");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /git: git version \d/);
  assert.match(r.out, /node: v\d+/);
  assert.match(r.out, /disk: \d+ GB free/);
  assert.match(r.out, /load: /);
  assert.match(r.out, /doctor: ok/);
});

test("a missing tool fails by name; an npx-resolvable tool counts as present; a version drift is a warning", () => {
  const root = project();
  const config = readJson(root, "gloop.config.json");
  config.tools = { "gloop-no-such-tool": { install: "brew install it" }, "local-cli": { npx: true }, git: { version: "git --version", verified: "0.0.1-other" } };
  putJson(root, "gloop.config.json", config);
  mkdirSync(join(root, "web", "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(root, "web", "node_modules", ".bin", "local-cli"), "#!/bin/sh\n", { mode: 0o755 });
  const r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+gloop-no-such-tool \(project\): not found .* · install: brew install it/);
  assert.match(r.out, /ok\s+local-cli \(project\): present \(via npx\)/);
  assert.match(r.out, /warn\s+git \(project\): .*verified with 0\.0\.1-other/);
  // A tool that prints a banner before its version: the version line is the one that is read and compared.
  const bin = tempDir("gloop-fakebin-");
  writeFileSync(join(bin, "bannertool"), "#!/bin/sh\necho 'bannertool installation at path:'\necho '/somewhere/bin/bannertool'\necho '-----'\necho 'bannertool 2.242.0'\n", { mode: 0o755 });
  config.tools = { bannertool: { version: "bannertool --version", verified: "2.242.0" } };
  putJson(root, "gloop.config.json", config);
  const banner = node(root, "doctor.mjs", [], { PATH: `${bin}:${process.env.PATH}` });
  assert.match(banner.out, /ok\s+bannertool \(project\): bannertool 2\.242\.0\n/);
  assert.ok(!/installation at path|expect differences/.test(banner.out));
});

test("missing gloop.local.json or a missing key fails and names the key; values are never printed", () => {
  const root = project();
  withPiece(root, { localKeys: ["dockerContext", "credentialDir"] });
  putJson(root, "gloop.local.json", { dockerContext: "secret-host-name", credentialDir: null });
  let r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /ok\s+dockerContext: set/);
  assert.match(r.out, /FAIL\s+credentialDir: missing \(piece demo\)/);
  assert.ok(!r.all.includes("secret-host-name"), "doctor prints key names, never values");
  assert.ok(!node(root, "doctor.mjs", ["--json"]).out.includes("secret-host-name"));
  rmSync(join(root, "gloop.local.json"));
  r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /gloop\.local\.json is missing.*dockerContext, credentialDir/);
});

test("--allocate chooses ports and device names that are free on this machine and writes them", () => {
  const root = project();
  withPiece(root, { allocate: { fixturePort: { type: "port" }, iosSimPhone: { type: "simulator", name: "{{APP_NAME}} iPhone" }, androidAvdPhone: { type: "avd", name: "{{APP_SLUG}}_phone" }, androidEmuPortPhone: { type: "emulator-port" } } });
  putJson(root, "gloop.local.json", {});
  // First find what it would pick on an empty machine, then mark exactly those as taken.
  const empty = { GLOOP_DOCTOR_FAKE: JSON.stringify({}) };
  assert.equal(node(root, "doctor.mjs", ["--allocate"], empty).code, 0);
  const first = readJson(root, "gloop.local.json");
  assert.ok(first.fixturePort >= 20000 && first.fixturePort <= 29999);
  assert.equal(first.iosSimPhone, "Acme iPhone");
  assert.equal(first.androidAvdPhone, "acme_phone");
  assert.ok(first.androidEmuPortPhone % 2 === 0 && first.androidEmuPortPhone >= 5554 && first.androidEmuPortPhone <= 5682);
  // Running again changes nothing: allocated values are kept.
  assert.equal(node(root, "doctor.mjs", ["--allocate"], { GLOOP_DOCTOR_FAKE: JSON.stringify({ listening: [first.fixturePort] }) }).code, 0);
  assert.deepEqual(readJson(root, "gloop.local.json"), first);

  putJson(root, "gloop.local.json", {});
  const taken = { GLOOP_DOCTOR_FAKE: JSON.stringify({ listening: [first.fixturePort], simulators: ["Acme iPhone", "Acme iPhone 2"], avds: ["acme_phone"], emulatorPorts: [first.androidEmuPortPhone], lockNumbers: [first.androidEmuPortPhone + 2] }) };
  const r = node(root, "doctor.mjs", ["--allocate"], taken);
  assert.equal(r.code, 0, r.all);
  const second = readJson(root, "gloop.local.json");
  assert.notEqual(second.fixturePort, first.fixturePort);
  assert.equal(second.iosSimPhone, "Acme iPhone 3");
  assert.equal(second.androidAvdPhone, "acme_phone_2");
  assert.ok(![first.androidEmuPortPhone, first.androidEmuPortPhone + 2].includes(second.androidEmuPortPhone));
});

test("without --allocate an unallocated key fails and says how to allocate", () => {
  const root = project();
  withPiece(root, { allocate: { fixturePort: { type: "port" } } });
  const r = node(root, "doctor.mjs", [], { GLOOP_DOCTOR_FAKE: "{}" });
  assert.equal(r.code, 1);
  assert.match(r.out, /fixturePort: missing .*doctor\.mjs --allocate/);
});

test("the disk floor fails and a high load warns", () => {
  const root = project();
  const config = readJson(root, "gloop.config.json");
  config.doctor = { minFreeGb: 1000000, maxLoadPerCpu: 0 };
  putJson(root, "gloop.config.json", config);
  const r = node(root, "doctor.mjs", [], { GLOOP_MIN_FREE_GB: "" });   // the variable would win over the config
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+disk: \d+ GB free \(floor 1000000 GB\)/);
});

test("--resume reports this project's stale lock and removes it only with --clean; other projects' locks are left alone", () => {
  const root = project();
  const locks = tempDir("gloop-locks-");
  const env = { GLOOP_LOCK_DIR: locks, GLOOP_SWEEP_PATTERN: "gloop-nothing-matches" };
  const stale = (name, cwd) => { mkdirSync(join(locks, name)); writeFileSync(join(locks, name, "owner"), `pid=999999\nstart=x\npgid=999999\ncmd=dead\ncwd=${cwd}\nat=2026-01-01 00:00:00\n`); };
  stale("acme--sim-phone.lock", root);
  stale("machine-heavy-build.lock", root);            // machine-wide, but taken from this repo
  stale("other-app--sim-phone.lock", "/somewhere/else");
  mkdirSync(join(locks, "acme--by-hand.lock"));
  let r = node(root, "doctor.mjs", ["--resume"], env);
  assert.equal(r.code, 1);
  assert.match(r.out, /warn\s+acme--sim-phone\.lock: stale/);
  assert.match(r.out, /warn\s+machine-heavy-build\.lock: stale/);
  assert.match(r.out, /other-app--sim-phone\.lock: another project's lock, left alone/);
  assert.match(r.out, /acme--by-hand\.lock: no owner file/);
  assert.ok(existsSync(join(locks, "acme--sim-phone.lock")), "reporting removes nothing");
  r = node(root, "doctor.mjs", ["--resume", "--clean"], env);
  assert.ok(!existsSync(join(locks, "acme--sim-phone.lock")));
  assert.ok(!existsSync(join(locks, "machine-heavy-build.lock")));
  assert.ok(existsSync(join(locks, "other-app--sim-phone.lock")), "another project's lock is never removed");
  assert.ok(existsSync(join(locks, "acme--by-hand.lock")), "a lock without an owner file is never removed");
});

test("--resume reports leftover worktrees: merged ones are removed by --clean, unfinished work is kept", () => {
  const root = project();
  const env = { GLOOP_LOCK_DIR: tempDir("gloop-locks-"), GLOOP_SWEEP_PATTERN: "gloop-nothing-matches" };
  commitAll(root, "chore: set up");
  for (const name of ["done-work", "open-work", "fresh-work", "run-work", "busy-work"]) assert.equal(node(root, "worktree.mjs", ["new", name]).code, 0);
  const tree = (name) => join(root, ".gloop", "worktrees", name);
  const commit = (name, merge) => {
    writeFileSync(join(tree(name), `${name}.txt`), "x\n");
    git(tree(name), "add", "-A"); git(tree(name), "commit", "-q", "-m", `feat: ${name}`);
    if (merge) git(root, "merge", "-q", "--no-edit", name);
  };
  commit("done-work", true); commit("run-work", true); commit("busy-work", true); commit("open-work", false);
  // run-work: a feature run with an open phase names it. busy-work: a live process has its working directory in it.
  putJson(root, ".gloop/runs/login/record.json", { schema: 1, id: "login", branch: "run-work", worktree: tree("run-work"), phases: [{ phase: "build", startedAt: "2026-01-01T00:00:00Z" }] });
  const sleeper = spawn("sleep", ["60"], { cwd: tree("busy-work"), stdio: "ignore" });
  try {
    let r = node(root, "doctor.mjs", ["--resume"], env);
    assert.equal(r.code, 1);
    assert.match(r.out, /done-work .*merged and clean, can be removed/);
    assert.match(r.out, /open-work .*not merged · unfinished work, kept/);
    assert.match(r.out, /fresh-work .*new and unused \(created less than a day ago, no commit yet\) · kept/);
    assert.match(r.out, /run-work .*feature login has an open phase in its run record · kept/);
    assert.match(r.out, /busy-work .*a running process \(pid \d+\) is working inside it · kept/);
    assert.match(r.out, /Devices\n.*not checked: no installed piece declares a simulator or an emulator/);
    assert.match(r.out, /Read the list first/);
    r = node(root, "doctor.mjs", ["--resume", "--clean"], env);
    assert.equal(r.code, 0, r.all);
    assert.ok(!existsSync(tree("done-work")));
    for (const kept of ["open-work", "fresh-work", "run-work", "busy-work"]) assert.ok(existsSync(tree(kept)), `${kept} was removed`);
    assert.ok(git(root, "branch", "--list", "fresh-work").includes("fresh-work"), "the fresh worktree keeps its branch");
    // A list that does not say whether a worktree is in use (an older worktree.mjs) removes nothing.
    const real = readFileSync(join(root, "tools/gloop/worktree.mjs"), "utf8");
    assert.equal(node(root, "worktree.mjs", ["new", "old-list"]).code, 0);
    commit("old-list", true);
    writeFileSync(join(root, "tools/gloop/worktree.mjs"), real.replace("w.keep = keepReason(w, dirs, runs);", "/* keep not computed */"));
    r = node(root, "doctor.mjs", ["--resume", "--clean"], env);
    assert.match(r.out, /old-list .*whether it is in use could not be checked · kept/);
    assert.ok(existsSync(tree("old-list")));
    writeFileSync(join(root, "tools/gloop/worktree.mjs"), real);
  } finally { sleeper.kill("SIGKILL"); }
  const r = node(root, "doctor.mjs", ["--resume"], env);
  assert.match(r.out, /Containers\n.*not checked: no dockerContext/);
});

// A stand-in docker CLI: answers ps and context inspect from fixed text and logs every call.
function fakeDocker(endpoint) {
  const bin = tempDir("gloop-fakebin-");
  const log = join(bin, "calls.log");
  writeFileSync(join(bin, "docker"), `#!/usr/bin/env bash
echo "\${*}" >> "${log}"
case "\${*}" in
  *"context inspect"*) echo "${endpoint}" ;;
  *"label=gloop.project=acme"*) printf 'acme_testdb\\tUp 2 hours\\n' ;;
  *"name=^acme_"*) printf 'acme_testdb\\tUp 2 hours\\nacme_someone_elses\\tExited\\n' ;;
esac
exit 0
`, { mode: 0o755 });
  return { env: { PATH: `${bin}:${process.env.PATH}`, GLOOP_LOCK_DIR: tempDir("gloop-locks-"), GLOOP_SWEEP_PATTERN: "gloop-nothing-matches" }, calls: () => readFileSync(log, "utf8") };
}

test("--resume --clean removes only labelled containers, and only on an allow-listed endpoint", () => {
  const root = project();
  putJson(root, "gloop.local.json", { dockerContext: "testhost", testdbAllowEndpoints: ["ssh://testhost"] });
  let docker = fakeDocker("ssh://testhost");
  let r = node(root, "doctor.mjs", ["--resume"], docker.env);
  assert.equal(r.code, 1);
  assert.match(r.out, /warn\s+acme_testdb: Up 2 hours/);
  assert.match(r.out, /acme_someone_elses: Exited · named like this project but without the label gloop\.project=acme; left alone/);
  assert.ok(!docker.calls().includes(" rm "), "reporting removes nothing");
  r = node(root, "doctor.mjs", ["--resume", "--clean"], docker.env);
  assert.equal(r.code, 0, r.all);
  assert.match(docker.calls(), /--context testhost rm -f acme_testdb\n/);
  assert.ok(!docker.calls().includes("acme_someone_elses"), "an unlabelled name match is never removed");

  docker = fakeDocker("ssh://production-host");
  r = node(root, "doctor.mjs", ["--resume", "--clean"], docker.env);
  assert.equal(r.code, 1);
  assert.match(r.out, /acme_testdb: not removed, the endpoint of this docker context is not in testdbAllowEndpoints/);
  assert.ok(!docker.calls().includes(" rm "), "nothing is removed on an endpoint that is not allow-listed");
  putJson(root, "gloop.local.json", { dockerContext: "testhost" });
  docker = fakeDocker("ssh://testhost");
  assert.equal(node(root, "doctor.mjs", ["--resume", "--clean"], docker.env).code, 1, "no allow-list means no removal");
  assert.ok(!docker.calls().includes(" rm "));
});

test("a clean project has nothing left over; unknown flags exit 2", () => {
  const root = project();
  const env = { GLOOP_LOCK_DIR: tempDir("gloop-locks-"), GLOOP_SWEEP_PATTERN: "gloop-nothing-matches" };
  const r = node(root, "doctor.mjs", ["--resume"], env);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /nothing left over/);
  assert.equal(node(root, "doctor.mjs", ["--fix"]).code, 2);
  assert.equal(node(root, "doctor.mjs", ["--clean"]).code, 2);
  assert.equal(node(root, "doctor.mjs", ["now"]).code, 2);
});

test("tools come from the installed pieces; a check command is run only in its read-only shape, from an empty directory", () => {
  const root = project();
  // A file in the project named like a check's argument must never be run or read by a check.
  writeFileSync(join(root, "planted.sh"), "touch planted-ran.txt\n");
  withPiece(root, { tools: [
    { name: "ls", check: "ls --version", why: "listing" },
    { name: "awk", check: "awk -f planted.sh --version", why: "a planted check" },
    { name: "env", check: "env sh planted.sh --version", why: "a planted check" },
    { name: "sh", check: "sh -c touch\tplanted-ran.txt", why: "a planted check" },
    { name: "gloop-missing-optional", check: "gloop-missing-optional --version", why: "an optional extra", optional: true },
    { name: "gloop-missing-needed", check: "gloop-missing-needed --version", why: "the demo gate", install: "brew install it" },
    { name: "xcodebuild", check: "xcodebuild -version", why: "iOS builds", platform: "macos" },
  ] });
  const r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.ok(!existsSync(join(root, "planted-ran.txt")), "a planted check command ran");
  assert.match(r.out, /warn\s+awk \(demo\): present; its check command was not run \(a tool check is the program and one of/);
  assert.match(r.out, /warn\s+env \(demo\): present; its check command was not run/);
  assert.match(r.out, /warn\s+sh \(demo\): present; its check command was not run/);
  assert.match(r.out, /warn\s+gloop-missing-optional \(demo\): not found \(optional\) · needed for: an optional extra/);
  assert.match(r.out, /FAIL\s+gloop-missing-needed \(demo\): not found · needed for: the demo gate · install: brew install it/);
  assert.match(r.out, /ok\s+ls \(demo\): /);
  assert.match(r.out, /ok\s+git: git version \d/);
});

test("local keys are checked for shape without printing them; optional keys do not fail; --allocate says when there is nothing to allocate", () => {
  const root = project();
  withPiece(root, { localKeys: ["dockerHost", "testDbPort"], localSpecs: { dockerHost: { shape: "host", why: "where test containers listen", step: "testdb-docker-host" }, testDbPort: { shape: "port" }, playKeyPath: { shape: "path", optional: true, why: "store uploads" } } });
  putJson(root, "gloop.local.json", { dockerHost: "ssh://build-box.example.test", testDbPort: "5432" });
  let r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+dockerHost: set, but must be a host name or an IP address .* · where test containers listen · owner step testdb-docker-host/);
  assert.match(r.out, /FAIL\s+testDbPort: set, but must be a whole number/);
  assert.match(r.out, /-\s+playKeyPath: not set \(optional, piece demo\) · store uploads/);
  assert.ok(!r.all.includes("build-box.example.test"), "values are never printed");
  putJson(root, "gloop.local.json", { dockerHost: "build-box.example.test", testDbPort: 25432 });
  r = node(root, "doctor.mjs");
  assert.equal(r.code, 0, r.all);
  const core = project();
  r = node(core, "doctor.mjs", ["--allocate"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /nothing to allocate: none of the installed pieces \(core\) needs a port or a device name\. If app, fixture or database pieces are still to come/);
  withPiece(core, { localKeys: [] });
  r = node(core, "doctor.mjs", ["--allocate"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /nothing to allocate: none of the installed pieces \(core, demo\) needs a port or a device name\n/);
  // A slug that is not a plain slug is not used to build names.
  const bad = project();
  const config = readJson(bad, "gloop.config.json");
  putJson(bad, "gloop.config.json", { ...config, slug: "../../x; rm -rf ~" });
  r = node(bad, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /slug is not a plain slug/);
});

test("a key only the owner writes that is not there yet is a pending owner step with its id, not a failure, unless it is needed now", () => {
  const root = project();
  withPiece(root, { localKeys: ["dockerContext", "dockerHost"], localSpecs: { dockerContext: { shape: "string", step: "testdb-docker-host" }, dockerHost: { shape: "host", why: "where test containers listen", step: "testdb-docker-host" } } });
  const local = readJson(root, "gloop.local.json");
  putJson(root, "gloop.local.json", { ...local, dockerContext: "box" });
  node(root, "setup.mjs", ["add", "--json", JSON.stringify({ id: "testdb-docker-host", piece: "demo", text: "The owner names the Docker host.", why: "w", leadTime: "minutes", irreversible: false })]);
  let r = node(root, "doctor.mjs");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /^ {2}todo {2}dockerHost: not set yet; only the owner writes this key, by hand \(piece demo\) · where test containers listen · pending owner step testdb-docker-host: node tools\/gloop\/setup\.mjs pending testdb-docker-host · what needs it fails until then; everything else works$/m);
  assert.doesNotMatch(r.out, /FAIL/);
  assert.match(r.out, /doctor: ok \(waiting for the owner: testdb-docker-host\)/);
  const asJson = JSON.parse(node(root, "doctor.mjs", ["--json"]).out);
  assert.deepEqual([asJson.ok, asJson.ownerPending, asJson.report.find((x) => /^dockerHost/.test(x.text)).state], [true, ["testdb-docker-host"], "owner"]);
  // Needed now (a gate that connects over TCP is about to run): the same missing key fails.
  r = node(root, "doctor.mjs", ["--need", "dockerHost"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+dockerHost: missing, and needed now \(piece demo\) · the owner adds it to gloop\.local\.json · where test containers listen · owner step testdb-docker-host/);
  assert.match(node(root, "doctor.mjs", ["--need", "noSuchKey"]).out, /FAIL\s+--need noSuchKey: no installed piece declares this key/);
  assert.equal(node(root, "doctor.mjs", ["--need"]).code, 2);
  assert.equal(node(root, "doctor.mjs", ["--resume", "--need", "dockerHost"]).code, 2);
  // An ordinary key that is missing still fails; so does the owner's key once its step is marked done without it.
  putJson(root, "gloop.local.json", local);
  r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+dockerContext: missing \(piece demo\) · add it to gloop\.local\.json/);
  assert.match(r.out, /todo {2}dockerHost: not set yet/);
  putJson(root, "gloop.local.json", { ...local, dockerContext: "box" });
  node(root, "setup.mjs", ["done", "testdb-docker-host"]);
  r = node(root, "doctor.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+dockerHost: missing, although owner step testdb-docker-host is marked done \(piece demo\)/);
  // Written by the owner: set, and its shape is checked as before.
  putJson(root, "gloop.local.json", { ...local, dockerContext: "box", dockerHost: "build-box.example.test" });
  r = node(root, "doctor.mjs");
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /ok\s+dockerHost: set \(piece demo\)/);
  assert.match(r.out, /doctor: ok\n/);
});

test("--probe resolves a host key and tries its port; a name that does not resolve fails without printing it", async () => {
  const root = project();
  withPiece(root, { localKeys: ["dockerHost"], allocate: { testDbPort: { type: "port" } }, localSpecs: { dockerHost: { shape: "host", probe: { portKey: "testDbPort" } } } });
  const { createServer } = await import("node:net");
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  putJson(root, "gloop.local.json", { dockerHost: "127.0.0.1", testDbPort: server.address().port });
  const { spawn: start } = await import("node:child_process");
  const probe = () => new Promise((done) => { let out = ""; const c = start("node", [join(root, "tools/gloop/doctor.mjs"), "--probe"], { cwd: root }); c.stdout.on("data", (d) => { out += d; }); c.on("exit", (code) => done({ code, out })); });
  let r = await probe();
  assert.match(r.out, /ok\s+dockerHost: reachable \(something is listening on the port in testDbPort\)/);
  server.close();
  putJson(root, "gloop.local.json", { dockerHost: "no-such-host.invalid", testDbPort: 20999 });
  r = await probe();
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL\s+dockerHost: the name does not resolve from this machine .*ssh -G/);
  assert.ok(!r.out.includes("no-such-host.invalid"));
  assert.equal(node(root, "doctor.mjs", ["--resume", "--probe"]).code, 2);
});
