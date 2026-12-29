// Protects: the check runner. Red stays red and is not retried, a hang is killed and retried once, an unknown path selects every gate.
// Scope: check.mjs with watch.sh and with-locks.sh in temp git repos; short stall times; no devices, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { LOCKS, commitAll, count, git, node, project, put, readJson, setGates } from "./helpers.mjs";

const json = (r) => JSON.parse(r.out);

test("all green: exit 0 and a stamp for the exact tree with every gate that ran", () => {
  const root = project();
  setGates(root, { a: { cmd: "true" }, b: { cmd: "echo hello" } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 0, r.all);
  const out = json(r);
  const stamp = readJson(root, `.gloop/stamps/${out.tree}.json`);
  assert.equal(stamp.tree, out.tree);
  assert.deepEqual(Object.keys(stamp.gates), ["a", "b"]);
  assert.equal(stamp.gates.a.ok, true);
  assert.equal(typeof stamp.gates.a.seconds, "number");
  assert.equal(node(root, "stamp.mjs", ["tree"]).out.trim(), out.tree);
});

test("a red gate is red: exit 1, run exactly once, no stamp, the gate's own exit code is reported", () => {
  const root = project();
  setGates(root, { bad: { cmd: "echo run >> .gloop/count; echo boom; exit 7" }, good: { cmd: "true" } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  const out = json(r);
  assert.equal(out.results.bad.status, "red");
  assert.equal(out.results.bad.code, 7);
  assert.equal(out.results.good.status, "green");
  assert.equal(count(root, ".gloop/count"), 1, "a real red must not be retried");
  assert.equal(out.stamp, null);
  assert.ok(!existsSync(join(root, ".gloop", "stamps", `${out.tree}.json`)));
  assert.match(r.err, /boom/, "the tail of the log is shown");
});

test("a hang is killed, retried once and reported as hang", () => {
  const root = project();
  setGates(root, { stuck: { cmd: "echo run >> .gloop/count; sleep 300", stallSec: 2 } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(json(r).results.stuck.status, "hang");
  assert.equal(json(r).results.stuck.code, 124);
  assert.equal(count(root, ".gloop/count"), 2, "one run plus exactly one retry");
  assert.match(r.err, /stuck/);
});

test("a hang that passes on the retry is green, and the stamp remembers the hang", () => {
  const root = project();
  setGates(root, { flaky: { cmd: "echo run >> .gloop/count; if [ $(wc -l < .gloop/count) -lt 2 ]; then sleep 300; fi", stallSec: 2 } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(json(r).results.flaky.hangs, 1);
  assert.equal(readJson(root, `.gloop/stamps/${json(r).tree}.json`).gates.flaky.hangs, 1);
});

test("a gate whose tool is missing is red, never skipped", () => {
  const root = project();
  setGates(root, { needs: { cmd: "gloop-no-such-tool --version" } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(json(r).results.needs.status, "red");
  assert.match(json(r).results.needs.note, /missing/);
});

test("--changed: a path no rule matches selects every gate; a docs change selects only the always gates", () => {
  const root = project();
  setGates(root, { meta: { cmd: "true" }, app: { cmd: "true" }, ui: { cmd: "true", level: "device" } },
    { paths: [{ match: "docs/**", gates: [] }, { match: "app/**", gates: ["app"] }, { match: "gates.json", gates: [] }], always: ["meta"] });
  put(root, "app/main.txt", "x\n");
  commitAll(root, "feat: start");
  put(root, "docs/note.md", "note\n");
  let plan = json(node(root, "check.mjs", ["--changed", "--base", "HEAD", "--plan", "--json"]));
  assert.deepEqual(plan.gates.map((g) => g.name), ["meta"]);
  put(root, "app/main.txt", "y\n");
  plan = json(node(root, "check.mjs", ["--base", "HEAD", "--plan", "--json"]));
  assert.deepEqual(plan.gates.map((g) => g.name), ["meta", "app"]);
  put(root, "mystery/new-thing.txt", "?\n");
  plan = json(node(root, "check.mjs", ["--changed", "--base", "HEAD", "--plan", "--json"]));
  assert.deepEqual(plan.gates.map((g) => g.name), ["meta", "app", "ui"]);
  assert.deepEqual(plan.unknown, ["mystery/new-thing.txt"]);
  assert.match(plan.gates[2].why.join(" "), /no path rule matches mystery\/new-thing.txt/);
  assert.ok(!existsSync(join(root, ".gloop", "logs")), "--plan runs nothing");
});

test("--changed without --base compares with the integration branch", () => {
  const root = project();
  setGates(root, { meta: { cmd: "true" }, app: { cmd: "true" } }, { paths: [{ match: "app/**", gates: ["app"] }, { match: "**", gates: [] }], always: ["meta"] });
  put(root, "app/a.txt", "1\n");
  commitAll(root, "feat: base");
  git(root, "checkout", "-q", "-b", "feature");
  put(root, "app/a.txt", "2\n");
  commitAll(root, "feat: change");
  const plan = json(node(root, "check.mjs", ["--plan", "--json"]));
  assert.deepEqual(plan.changed, ["app/a.txt"]);
  assert.deepEqual(plan.gates.map((g) => g.name), ["meta", "app"]);
});

test("--changed --base <branch> on a branch that is behind it selects gates for this branch's change only", () => {
  const root = project();
  setGates(root, { meta: { cmd: "true" }, app: { cmd: "true" }, web: { cmd: "true" }, ui: { cmd: "true", level: "device" } },
    { paths: [{ match: "app/**", gates: ["app"] }, { match: "web/**", gates: ["web"] }, { match: "docs/**", gates: [] }, { match: "gates.json", gates: [] }], always: ["meta"] });
  put(root, "app/a.txt", "1\n");
  commitAll(root, "feat: base");
  const trunk = git(root, "rev-parse", "--abbrev-ref", "HEAD").trim();
  git(root, "checkout", "-q", "-b", "feature");
  put(root, "docs/note.md", "mine\n");
  commitAll(root, "docs: my change");
  git(root, "checkout", "-q", trunk);
  put(root, "web/page.txt", "theirs\n");
  put(root, "release/notes.txt", "a path no rule matches\n");
  commitAll(root, "feat: landed by someone else");
  git(root, "checkout", "-q", "feature");
  for (const args of [["--changed", "--base", trunk], ["--changed"]]) {
    const plan = json(node(root, "check.mjs", [...args, "--plan", "--json"]));
    assert.deepEqual(plan.changed, ["docs/note.md"], args.join(" "));
    assert.deepEqual(plan.gates.map((g) => g.name), ["meta"], "the files only the other branch changed select nothing here");
    assert.deepEqual(plan.unknown, []);
  }
  // The stamp check with --plan-base reads the same change.
  assert.equal(node(root, "check.mjs", ["--changed", "--base", trunk]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--plan-base", trunk]).code, 0, "meta is stamped and nothing else is needed");
  // After the merge the two readings agree anyway; an edit on top is still seen.
  git(root, "merge", "-q", "--no-edit", trunk);
  put(root, "app/a.txt", "2\n");
  const plan = json(node(root, "check.mjs", ["--changed", "--base", trunk, "--plan", "--json"]));
  assert.deepEqual(plan.changed, ["app/a.txt", "docs/note.md"]);
  assert.deepEqual(plan.gates.map((g) => g.name), ["meta", "app"]);
  // A base that is ahead of HEAD with nothing of our own: only what is on disk counts.
  git(root, "checkout", "-q", "--", "app/a.txt");
  git(root, "checkout", "-q", "-b", "old", "HEAD~2");
  assert.deepEqual(json(node(root, "check.mjs", ["--changed", "--base", trunk, "--plan", "--json"])).changed, []);
});

test("a third level sits between fast and device: --level heavy runs fast and heavy gates, --level device adds the device gates", () => {
  const root = project();
  setGates(root, { unit: { cmd: "true" }, e2e: { cmd: "true", level: "heavy" }, ui: { cmd: "true", level: "device" } });
  const names = (level) => { const out = json(node(root, "check.mjs", ["--all", ...(level ? ["--level", level] : []), "--plan", "--json"])); return [out.gates.map((g) => g.name), out.leftOutByLevel]; };
  assert.deepEqual(names("fast"), [["unit"], ["e2e", "ui"]]);
  assert.deepEqual(names("heavy"), [["unit", "e2e"], ["ui"]]);
  assert.deepEqual(names("device"), [["unit", "e2e", "ui"], []]);
  assert.deepEqual(names(null), [["unit", "e2e", "ui"], []]);
  assert.equal(node(root, "check.mjs", ["--all", "--level", "slow"]).code, 2);
  setGates(root, { unit: { cmd: "true" }, odd: { cmd: "true", level: "slow" } });
  const bad = node(root, "check.mjs", ["--all"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /gate odd: level must be one of fast, heavy, device/);
});

test("--level fast leaves device gates out; a red fast gate stops device gates from running", () => {
  const root = project();
  setGates(root, { unit: { cmd: "exit 1" }, ui: { cmd: "echo run >> .gloop/ui", level: "device" } });
  let r = node(root, "check.mjs", ["--all", "--level", "fast", "--plan", "--json"]);
  assert.deepEqual(json(r).gates.map((g) => g.name), ["unit"]);
  assert.deepEqual(json(r).leftOutByLevel, ["ui"]);
  r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(json(r).results.ui.status, "not-run");
  assert.equal(count(root, ".gloop/ui"), 0);
});

test("a gate marked last runs after every other gate, sees what they did in the run record, and does not run when one of them is red", () => {
  const root = project();
  // The last gate is listed first and is a fast gate: its place in the run comes from the mark alone.
  setGates(root, { judge: { cmd: "cat \"$GLOOP_RUN\" > .gloop/seen.json", last: true }, unit: { cmd: "echo unit ran" }, ui: { cmd: "echo ui ran", level: "device" } });
  let r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 0, r.all);
  const seen = readJson(root, ".gloop/seen.json");
  assert.equal(seen.tree, json(r).tree);
  assert.deepEqual(Object.keys(seen.gates), ["unit", "ui", "judge"]);
  assert.equal(seen.gates.unit.status, "green");
  assert.equal(seen.gates.ui.status, "green");
  assert.equal(seen.gates.judge.status, "running");
  assert.match(readFileSync(seen.gates.ui.log, "utf8"), /ui ran/);
  assert.ok(seen.gates.unit.startedAt <= seen.gates.unit.endedAt);
  assert.equal(readJson(root, `.gloop/stamps/${json(r).tree}.json`).gates.judge.ok, true);

  setGates(root, { judge: { cmd: "echo run >> .gloop/judged", last: true }, unit: { cmd: "true" }, ui: { cmd: "exit 1", level: "device" } });
  r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(json(r).results.judge.status, "not-run");
  assert.match(json(r).results.judge.note, /ui is not green/);
  assert.equal(count(root, ".gloop/judged"), 0);

  // A red last gate is a red check, and it does not stop anything: everything else already ran.
  setGates(root, { judge: { cmd: "exit 1", last: true }, unit: { cmd: "true" }, ui: { cmd: "echo run >> .gloop/ui", level: "device" } });
  r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(json(r).results.judge.status, "red");
  assert.equal(count(root, ".gloop/ui"), 1);

  setGates(root, { judge: { cmd: "true", last: "yes" } });
  r = node(root, "check.mjs", ["--all"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /gate judge: last must be true or false/);
});

test("--gate runs only the named gates and adds them to the stamp of the same tree", () => {
  const root = project();
  setGates(root, { a: { cmd: "true" }, b: { cmd: "true" } });
  assert.equal(node(root, "check.mjs", ["--gate", "a"]).code, 0);
  const r = node(root, "check.mjs", ["--gate", "b", "--json"]);
  assert.deepEqual(Object.keys(readJson(root, `.gloop/stamps/${json(r).tree}.json`).gates).sort(), ["a", "b"]);
  assert.equal(node(root, "check.mjs", ["--gate", "nope"]).code, 2);
});

test("a gate holds its locks while it runs, and a busy lock is red (busy), not a skip", () => {
  const root = project();
  setGates(root, { build: { cmd: "ls \"${GLOOP_LOCK_DIR}\" > .gloop/seen", locks: ["sim-phone", "machine-heavy-build"], lockWaitSec: 1 } });
  let r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(count(root, ".gloop/seen"), 2, "both lock directories exist while the gate runs");
  // Hold the machine lock by hand (no owner file: never reclaimed) and run again.
  mkdirSync(join(LOCKS, "machine-heavy-build.lock"));
  r = node(root, "check.mjs", ["--all", "--json"]);
  rmdirSync(join(LOCKS, "machine-heavy-build.lock"));
  assert.equal(r.code, 1);
  assert.equal(json(r).results.build.status, "busy");
  assert.ok(!existsSync(join(LOCKS, "acme--sim-phone.lock")), "the lock taken first is released when the second is busy");
});

test("files that change during the run mean no stamp: exit 4", () => {
  const root = project();
  setGates(root, { writes: { cmd: "date +%s%N > generated.txt; echo x >> generated.txt" } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 4);
  assert.equal(json(r).stamp, null);
  assert.deepEqual(json(r).changedDuringRun, ["generated.txt"]);
  assert.match(r.err, /1 file\(s\) changed during the run; no stamp written:\n {4}generated\.txt\n.*\.gitignore/s);
  // The cure the message names: once the output is ignored, the same gate stamps.
  appendFileSync(join(root, ".gitignore"), "generated.txt\n");
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0);
});

test("build output that sits untracked before the run and is rewritten by a gate is named too", () => {
  const root = project();
  put(root, "build/out.bin", "old\n");
  put(root, "build/keep.txt", "same\n");
  setGates(root, { build: { cmd: "date +%s%N > build/out.bin; echo more >> build/out.bin" } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 4);
  assert.deepEqual(json(r).changedDuringRun, ["build/out.bin"]);
});

test("a gate that needs macOS is skipped elsewhere and never stamped as green there", { skip: process.platform === "darwin" }, () => {
  const root = project();
  setGates(root, { mac: { cmd: "true", platform: "macos" } });
  const r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(json(r).results.mac.status, "skipped");
  assert.deepEqual(readJson(root, `.gloop/stamps/${json(r).tree}.json`).gates, {});
});

test("unknown flags, stray arguments and a broken gates.json exit 2", () => {
  const root = project();
  assert.equal(node(root, "check.mjs", ["--fast"]).code, 2);
  assert.equal(node(root, "check.mjs", ["everything"]).code, 2);
  assert.equal(node(root, "check.mjs", ["--all", "--gate", "meta"]).code, 2);
  assert.equal(node(root, "check.mjs", ["--level", "slow"]).code, 2);
  setGates(root, { a: { cmd: "true" } }, { always: ["ghost"] });
  const r = node(root, "check.mjs", ["--all"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /ghost is not defined/);
  setGates(root, { a: { cmd: "npm test | tail -5" } });
  assert.match(node(root, "check.mjs", ["--all"]).err, /hides the exit code/);
});

test("a gate with a `when` probe: not there is absent (not red, not stamped, not needed by default), there runs the gate, a broken probe is red", () => {
  const root = project();
  setGates(root, { unit: { cmd: "echo unit ran" }, phone: { cmd: "echo on the phone > .gloop/phone-ran", when: "test -f .gloop/attached || { echo no phone is attached; exit 1; }", level: "device" } });
  let r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 0, r.all);
  let out = JSON.parse(r.out);
  assert.equal(out.results.phone.status, "absent");
  assert.match(out.results.phone.note, /^no phone is attached; not stamped$/);
  assert.match(r.err, /– phone: ABSENT · no phone is attached; not stamped/);
  assert.ok(!existsSync(join(root, ".gloop/phone-ran")), "the gate's command did not run");
  assert.deepEqual(Object.keys(readJson(root, `.gloop/stamps/${out.tree}.json`).gates), ["unit"]);
  assert.equal(readJson(root, ".gloop/logs/run.json").gates.phone.status, "absent", "a gate that judges the run sees that it did not run");
  // Landing and release do not wait for a phone; asking for it by name does.
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "phone"]).code, 1);
  // It is there: the gate runs like any other, and a red run of it is red.
  put(root, ".gloop/attached", "");
  r = node(root, "check.mjs", ["--all", "--json"]);
  out = JSON.parse(r.out);
  assert.equal(out.results.phone.status, "green");
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "phone"]).code, 0);
  // Red with the phone there is remembered for the tree: an earlier stamp of the same tree, and taking the
  // phone away, do not make it go away. A green run of the gate does.
  const gates = (cmd) => ({ unit: { cmd: "echo unit ran" }, phone: { cmd, when: "test -f .gloop/attached || { echo no phone is attached; exit 1; }", level: "device" } });
  setGates(root, gates("test -f .gloop/fixed"));
  rmSync(join(root, ".gloop/attached"));
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0, "no phone: nothing is asked of it");
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "unit", "--when-ran", "phone"]).code, 0, "nor by a caller whose plan selects it");
  put(root, ".gloop/attached", "");
  assert.equal(node(root, "check.mjs", ["--all"]).code, 1);
  r = node(root, "stamp.mjs", ["verify"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /missing: phone/);
  rmSync(join(root, ".gloop/attached"));
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0, "absent again: the run itself is not red");
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 1, "but the red run on this tree still stands");
  // A change no gate is for (docs) makes a new tree; the green stamp from before the phone came is not carried
  // over the red run.
  put(root, "docs/note.md", "a note\n");
  r = node(root, "stamp.mjs", ["verify", "--json"]);
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(JSON.parse(r.out).missing, ["phone"]);
  // The same for a caller that names its gates: asked for by name, or passed as a gate its plan selects.
  r = node(root, "stamp.mjs", ["verify", "--json", "--need", "unit", "--when-ran", "phone"]);
  assert.equal(r.code, 1);
  assert.deepEqual(JSON.parse(r.out).missing, ["phone"]);
  r = node(root, "stamp.mjs", ["verify", "--json", "--need", "unit", "phone"]);
  assert.equal(r.code, 1);
  assert.ok(JSON.parse(r.out).missing.includes("phone"));
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "unit"]).code, 0, "a caller that does not look at the phone gate");
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "unit", "--when-ran", "unit"]).code, 2, "--when-ran takes gates with a probe");
  rmSync(join(root, "docs/note.md"));
  put(root, ".gloop/attached", ""); put(root, ".gloop/fixed", "");
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0);
  // A red run during which files changed is recorded all the same, for the tree it ended on too.
  setGates(root, { unit: { cmd: "echo unit ran" }, phone: { cmd: "echo changed > during.txt; exit 1", when: "true", level: "device" } });
  assert.equal(node(root, "check.mjs", ["--all"]).code, 1);
  r = node(root, "stamp.mjs", ["verify", "--json"]);
  assert.equal(r.code, 1);
  assert.deepEqual(JSON.parse(r.out).missing, ["unit", "phone"]);
  rmSync(join(root, "during.txt"));
  setGates(root, { unit: { cmd: "echo unit ran" }, phone: { cmd: "exit 1", when: "true", level: "device" } });
  assert.equal(node(root, "check.mjs", ["--all"]).code, 1);
  // A probe that fails in another way is not an answer.
  setGates(root, { unit: { cmd: "echo unit ran" }, phone: { cmd: "true", when: "echo adb is missing; exit 127", level: "device" } });
  r = node(root, "check.mjs", ["--all", "--json"]);
  assert.equal(r.code, 1);
  assert.match(JSON.parse(r.out).results.phone.note, /its probe \(echo adb is missing; exit 127\) exited 127: adb is missing/);
  // gates.json: the probe is a command, and a last gate has none.
  setGates(root, { unit: { cmd: "true", when: "" } });
  assert.match(node(root, "check.mjs", ["--plan"]).err, /gate unit: when must be a command/);
  setGates(root, { unit: { cmd: "true", when: "true", last: true } });
  assert.match(node(root, "check.mjs", ["--plan"]).err, /gate unit: a last gate has no when/);
});

test("a probed gate named with --need: an older green on a tree that differs by docs does not stand in for a newer red", () => {
  const root = project();
  setGates(root, { unit: { cmd: "true" }, phone: { cmd: "test ! -f docs/note.md", when: "true", level: "device" } });
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "unit", "phone"]).code, 0);
  put(root, "docs/note.md", "a note\n");   // a tree that differs by docs only; the phone gate is red on it
  assert.equal(node(root, "check.mjs", ["--gate", "phone"]).code, 1);
  for (const extra of [["--need", "unit", "phone"], ["--need", "unit", "--when-ran", "phone"], []]) {
    const r = node(root, "stamp.mjs", ["verify", "--json", ...extra]);
    assert.equal(r.code, 1, extra.join(" "));
    assert.deepEqual(JSON.parse(r.out).missing, ["phone"], extra.join(" "));
  }
});
