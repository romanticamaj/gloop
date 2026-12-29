// Protects: the nightly check takes a free time slot, runs every gate on the integration head in its own worktree, and is installed only with the owner's go.
// Scope: plist text, slot choice, a real run in a temp project with a local bare remote; LaunchAgents read from a temp directory; nothing is loaded into launchd.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordInstall, recordedFiles, removeRecorded, plist, calendarTimes, labelOf, otherSchedules, chooseSlot, lockWait, tooLate, report, parseArgs, labelFor } from "../files/nightly.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "files", "nightly.mjs");
const SKILL = join(HERE, "..", "..", "..", "..");
const INSTALLER = join(SKILL, "scripts", "gloop.mjs");
const tmp = (t, prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const agent = (label, body) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>Label</key><string>${label}</string>\n${body}\n</dict></plist>\n`;
const at = (h, m) => `<key>StartCalendarInterval</key>\n<dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${m}</integer></dict>`;

test("plist: valid, runs `run --launchd` every day at the slot, escapes paths", (t) => {
  const text = plist({
    label: labelFor("Acme App"), node: "/opt/node/bin/node", script: "/tmp/h/Library/Application Support/gloop-nightly/acme/nightly.mjs",
    hour: 2, minute: 30, env: { PATH: "/usr/bin:/bin", HOME: "/tmp/h", GLOOP_MAIN: "/tmp/h/code/a&b", JAVA_HOME: undefined }, logs: "/tmp/h/Library/Logs/gloop-nightly/acme",
  });
  assert.equal(labelOf(text), "dev.gloop.acme-app.nightly");
  assert.deepEqual(calendarTimes(text), [150]);
  assert.match(text, /<string>run<\/string>\n\s+<string>--launchd<\/string>/);
  assert.match(text, /<key>RunAtLoad<\/key>\n\s+<false\/>/);
  assert.match(text, /a&amp;b/);
  assert.doesNotMatch(text, /JAVA_HOME/, "unset variables are left out");
  if (process.platform === "darwin") {
    const f = join(tmp(t, "gloop-plist-"), "x.plist");
    writeFileSync(f, text);
    const r = spawnSync("plutil", ["-lint", f], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
});

test("other agents' schedules: dict and array forms, hourly entries ignored, own label left out", (t) => {
  const dir = tmp(t, "gloop-agents-");
  writeFileSync(join(dir, "a.plist"), agent("com.example.other-nightly", at(3, 0)));
  writeFileSync(join(dir, "b.plist"), agent("com.example.twice", `<key>StartCalendarInterval</key>\n<array><dict><key>Hour</key><integer>1</integer></dict><dict><key>Hour</key><integer>13</integer><key>Minute</key><integer>15</integer></dict></array>`));
  writeFileSync(join(dir, "c.plist"), agent("com.example.hourly", `<key>StartCalendarInterval</key>\n<dict><key>Minute</key><integer>5</integer></dict>`));
  writeFileSync(join(dir, "d.plist"), agent("com.example.keepalive", "<key>KeepAlive</key><true/>"));
  writeFileSync(join(dir, "e.plist"), agent("dev.gloop.acme.nightly", at(3, 0)));
  writeFileSync(join(dir, "notes.txt"), "not a plist");
  assert.deepEqual(otherSchedules(dir, "dev.gloop.acme.nightly"), [
    { label: "com.example.other-nightly", at: 180 }, { label: "com.example.twice", at: 60 }, { label: "com.example.twice", at: 795 },
  ]);
  assert.deepEqual(otherSchedules(join(dir, "missing"), "x"), []);
});

test("slot: 03:00 when free, otherwise the hour farthest from every other agent", () => {
  assert.deepEqual([chooseSlot([]).hour, chooseSlot([]).minute], [3, 0]);
  assert.equal(chooseSlot([{ label: "noon", at: 12 * 60 }]).hour, 3);
  assert.equal(chooseSlot([{ label: "far", at: 5 * 60 + 1 }]).hour, 3, "121 minutes away is far enough");
  const taken = chooseSlot([{ label: "com.example.other-nightly", at: 180 }]);
  assert.equal(taken.hour, 0, "00:00 is three hours from a 03:00 job; 05:00 only two");
  assert.match(taken.why, /03:00 is taken \(com\.example\.other-nightly starts at 03:00\)/);
  const two = chooseSlot([{ label: "a", at: 180 }, { label: "b", at: 0 }]);
  assert.equal(two.hour, 5, "between a 00:00 and a 03:00 job, 05:00 is the farthest");
  const crowded = chooseSlot([0, 1, 2, 3, 4, 5].map((h) => ({ label: `job${h}`, at: h * 60 + 30 })));
  assert.match(crowded.why, /less than 120 minutes: the runs may overlap/);
});

test("late start and lock wait", () => {
  assert.equal(tooLate({ launchd: true, now: false, latestHour: 7, hour: 9 }), true);
  assert.equal(tooLate({ launchd: true, now: false, latestHour: 7, hour: 3 }), false);
  assert.equal(tooLate({ launchd: true, now: true, latestHour: 7, hour: 9 }), false);
  assert.equal(tooLate({ launchd: false, now: false, latestHour: 7, hour: 9 }), false, "a run by hand is never late");
  assert.equal(lockWait({ launchd: false, now: false, latestHour: 7 }), 7200);
  assert.equal(lockWait({ launchd: true, now: false, latestHour: 7, nowDate: new Date(2030, 0, 1, 3, 0, 0) }), 4 * 3600);
  assert.equal(lockWait({ launchd: true, now: false, latestHour: 7, nowDate: new Date(2030, 0, 1, 6, 59, 50) }), 60);
});

test("arguments: unknown commands and flags are refused", () => {
  assert.deepEqual(parseArgs(["install", "--dry-run", "--hour", "4", "--minute", "30"]), { command: "install", dryRun: true, hour: 4, minute: 30 });
  assert.deepEqual(parseArgs(["run", "--now"]), { command: "run", now: true });
  for (const bad of [[], ["load"], ["install", "--force"], ["run", "--hour", "3"], ["install", "--hour", "24"], ["install", "--minute", "5"], ["install", "--hour"]]) assert.throws(() => parseArgs(bad), `${bad}`);
});

test("report lists every gate with its result", () => {
  const r = report({ date: "2030-01-02", commit: "a".repeat(40), subject: "feat: x", branch: "origin/dev", started: "03:00", ended: "03:40", verdict: "RED: ios-ui", log: "x.log", results: { meta: { status: "green", seconds: 2 }, "ios-ui": { status: "red", seconds: 900, note: "exit 1" } } });
  assert.match(r, /# Nightly check 2030-01-02/);
  assert.match(r, /\| meta \| green \| 2 \|/);
  assert.match(r, /\| ios-ui \| red \| 900 \| exit 1 \|/);
});

test("one consent check: this script has no copy of verifyGo; it loads core's", () => {
  const text = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(text, /export function verifyGo|function verifyGo/);
  assert.match(text, /c\.core\.verifyGo\(/);
  assert.match(text, /core\.validSlug\(config\.slug\)/);
});

test("uninstall removes exactly what install recorded: nothing recursive, nothing outside, nothing on a forged record", (t) => {
  const agents = tmp(t, "gloop-agents-"), base = tmp(t, "gloop-install-");
  const c = { label: "dev.gloop.acme.nightly", agents, installDir: join(base, "acme") };
  // no record: nothing is touched (the old uninstall removed the whole directory, whatever was in it)
  mkdirSync(c.installDir);
  writeFileSync(join(c.installDir, "keep.txt"), "someone else's file");
  writeFileSync(join(agents, `${c.label}.plist`), "<plist/>");
  assert.match(recordedFiles(c).error, /no install record/);

  const w = recordInstall(c, { plistText: "<plist/>" });
  assert.deepEqual(JSON.parse(readFileSync(w.manifest, "utf8")).files, [w.dest, w.script, w.manifest]);
  writeFileSync(join(agents, "other.plist"), "<plist/>");
  let rec = recordedFiles(c);
  assert.deepEqual(rec, { remove: [w.dest, w.script, w.manifest], refused: [], error: null });
  let done = removeRecorded(c, rec.remove);
  assert.deepEqual(done.removed, [w.dest, w.script, w.manifest]);
  assert.deepEqual(readdirSync(c.installDir), ["keep.txt"], "a file install did not write survives, and so does its directory");
  assert.match(done.left[0], /not empty/);
  assert.deepEqual(readdirSync(agents), ["other.plist"]);

  // a record that names other paths: they are refused, not removed
  const victim = join(tmp(t, "gloop-victim-"), "important.txt");
  writeFileSync(victim, "x");
  recordInstall(c, { plistText: "<plist/>" });
  writeFileSync(w.manifest, JSON.stringify({ label: c.label, files: [w.dest, victim, dirname(victim), join(agents, "other.plist"), "/"] }));
  rec = recordedFiles(c);
  assert.deepEqual(rec.remove, [w.dest]);
  assert.deepEqual(rec.refused, [victim, dirname(victim), join(agents, "other.plist"), "/"]);
  removeRecorded(c, rec.remove);
  assert.ok(existsSync(victim) && existsSync(join(agents, "other.plist")));
  // a record for another label is not this project's record
  writeFileSync(w.manifest, JSON.stringify({ label: "dev.gloop.other.nightly", files: [w.script] }));
  assert.match(recordedFiles(c).error, /no install record/);
  // a directory sitting where a recorded file should be is left alone
  rmSync(w.script, { force: true }); mkdirSync(w.script);
  assert.deepEqual(removeRecorded(c, [w.script]).removed, []);
});

// ── with a real project from the installer ──────────────────────────────────
const canInstall = { skip: (!existsSync(INSTALLER) && "installer not present") || (process.platform !== "darwin" && "the nightly piece installs on macOS only") };
function project(t) {
  const root = tmp(t, "gloop-nightly-");
  const env = { ...process.env, GLOOP_LOCK_DIR: tmp(t, "gloop-locks-"), GLOOP_LAUNCH_AGENTS_DIR: tmp(t, "gloop-agents-"), GLOOP_NIGHTLY_INSTALL_DIR: tmp(t, "gloop-install-"), GLOOP_WATCH_POLL: "1", GLOOP_LOCK_POLL: "1",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
  delete env.GLOOP_MAIN; delete env.GLOOP_ROOT; delete env.NODE_TEST_CONTEXT; delete env.GLOOP_GO_ID;
  const run = (cmd, args, cwd = root) => { const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" }); return { code: r.status, out: r.stdout || "", err: r.stderr || "", all: `${r.stdout}${r.stderr}` }; };
  const must = (cmd, args, cwd) => { const r = run(cmd, args, cwd); assert.equal(r.code, 0, `${cmd} ${args.join(" ")}: ${r.all}`); return r; };
  must("node", [INSTALLER, "init", "--name", "Acme", "--slug", "acme"]);
  must("node", [INSTALLER, "add", "nightly"]);
  return { root, env, run, must };
}

test("install --dry-run shows slot and plist and writes nothing; install outside go.mjs refuses", { skip: canInstall.skip || (process.platform !== "darwin" && "macOS only") }, (t) => {
  const p = project(t);
  writeFileSync(join(p.env.GLOOP_LAUNCH_AGENTS_DIR, "other.plist"), agent("com.example.other-nightly", at(3, 0)));
  let r = p.run("node", ["tools/gloop/nightly.mjs", "install", "--dry-run"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /slot: 00:00 every day \(03:00 is taken \(com\.example\.other-nightly starts at 03:00\)/);
  assert.match(r.out, /<string>dev\.gloop\.acme\.nightly<\/string>/);
  assert.match(r.out, /nothing written, nothing loaded/);
  assert.deepEqual(readdirSync(p.env.GLOOP_LAUNCH_AGENTS_DIR), ["other.plist"]);
  assert.deepEqual(readdirSync(p.env.GLOOP_NIGHTLY_INSTALL_DIR), []);

  r = p.run("node", ["tools/gloop/nightly.mjs", "install"]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /NOT INSTALLED \(GLOOP_GO_ID is not set.*A LaunchAgent is a lasting change/);
  assert.deepEqual(readdirSync(p.env.GLOOP_LAUNCH_AGENTS_DIR), ["other.plist"]);
  const spoof = join(tmp(t, "gloop-spoof-"), "go.mjs");
  writeFileSync(spoof, `import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync(process.argv[2], process.argv.slice(3), { stdio: "inherit" }).status ?? 1);\n`);
  r = p.run("node", [spoof, process.execPath, "tools/gloop/nightly.mjs", "install"]);
  assert.equal(r.code, 3, "a parent called go.mjs is not consent");
  assert.deepEqual(readdirSync(p.env.GLOOP_LAUNCH_AGENTS_DIR), ["other.plist"]);
  assert.equal(p.run("node", ["tools/gloop/nightly.mjs", "install", "--now"]).code, 2);

  // uninstall: nothing recorded → nothing removed; with a record it still needs the owner's go
  mkdirSync(join(p.env.GLOOP_NIGHTLY_INSTALL_DIR, "acme"));
  writeFileSync(join(p.env.GLOOP_NIGHTLY_INSTALL_DIR, "acme", "notes.txt"), "not ours");
  r = p.run("node", ["tools/gloop/nightly.mjs", "uninstall"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /NOTHING REMOVED: no install record/);
  assert.deepEqual(readdirSync(join(p.env.GLOOP_NIGHTLY_INSTALL_DIR, "acme")), ["notes.txt"]);
  const c = { label: "dev.gloop.acme.nightly", agents: p.env.GLOOP_LAUNCH_AGENTS_DIR, installDir: join(p.env.GLOOP_NIGHTLY_INSTALL_DIR, "acme") };
  recordInstall(c, { plistText: "<plist/>" });
  r = p.run("node", ["tools/gloop/nightly.mjs", "uninstall", "--dry-run"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /would stop dev\.gloop\.acme\.nightly and remove:/);
  r = p.run("node", ["tools/gloop/nightly.mjs", "uninstall"]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /NOT REMOVED \(GLOOP_GO_ID is not set/);
  assert.deepEqual(readdirSync(c.installDir).sort(), ["install.json", "nightly.mjs", "notes.txt"]);
  assert.ok(existsSync(join(c.agents, "dev.gloop.acme.nightly.plist")));

  // a slug that is not a slug never becomes a path
  const cfg = JSON.parse(readFileSync(join(p.root, "gloop.config.json"), "utf8"));
  for (const slug of ["../../Documents", "a/b", "Acme", ""]) {
    writeFileSync(join(p.root, "gloop.config.json"), JSON.stringify({ ...cfg, slug }, null, 2));
    for (const cmd of [["uninstall"], ["install", "--dry-run"], ["status"], ["run", "--dry-run"]]) {
      r = p.run("node", ["tools/gloop/nightly.mjs", ...cmd]);
      assert.equal(r.code, 1, `${slug} ${cmd}: ${r.all}`);
      assert.match(r.err, /slug is missing or is not a slug/);
    }
  }
});

test("run --now: detached worktree at the integration head, machine lock, report, stamp; a red gate is reported red", canInstall, (t) => {
  const p = project(t);
  const gatesFile = join(p.root, "gates.json");
  const setGates = (cmd) => writeFileSync(gatesFile, JSON.stringify({ gates: { meta: { cmd: "true", level: "fast" }, unit: { cmd, level: "fast" } }, paths: [{ match: "docs/**", gates: [] }, { match: "ops/**", gates: [] }], always: ["meta"], unknown: "all" }, null, 2));
  setGates("true");
  const origin = tmp(t, "gloop-origin-");
  p.must("git", ["init", "-q", "--bare", origin]);
  if (p.run("git", ["rev-parse", "--git-dir"]).code !== 0) p.must("git", ["init", "-q", "-b", "dev"]);
  p.must("git", ["checkout", "-q", "-B", "dev"]);
  p.must("git", ["add", "-A"]); p.must("git", ["commit", "-q", "-m", "chore: skeleton"]);
  p.must("git", ["remote", "add", "origin", origin]); p.must("git", ["push", "-q", "origin", "dev"]);

  let r = p.run("node", ["tools/gloop/nightly.mjs", "run", "--dry-run"]);
  assert.match(r.out, /with-locks\.sh --wait 7200 machine-nightly -- node tools\/gloop\/check\.mjs --all --json/);
  assert.ok(!existsSync(join(p.root, ".gloop/nightly")), "dry run creates nothing");

  r = p.run("node", ["tools/gloop/nightly.mjs", "run", "--now"]);
  assert.equal(r.code, 0, r.all);
  const head = p.must("git", ["rev-parse", "HEAD"]).out.trim();
  const out = join(p.root, ".gloop/nightly");
  assert.match(readFileSync(join(out, "nightly.log"), "utf8"), new RegExp(`${head.slice(0, 8)} green: every gate`));
  const md = readdirSync(out).find((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f));
  assert.match(readFileSync(join(out, md), "utf8"), /\| unit \| green \|/);
  assert.equal(p.must("git", ["rev-parse", "HEAD"], join(out, "worktree")).out.trim(), head);
  assert.ok(existsSync(join(out, "worktree", "gloop.local.json")), "worktree.mjs prepare linked the untracked machine file, as for any worktree");
  const tree = p.must("git", ["rev-parse", "HEAD^{tree}"]).out.trim();
  assert.ok(existsSync(join(p.root, ".gloop/stamps", `${tree}.json`)), "the stamp is in the main checkout, where release-plan reads it");
  assert.deepEqual(readdirSync(p.env.GLOOP_LOCK_DIR).filter((x) => x.includes("nightly")), [], "the machine lock is released");

  // a red gate on the next integration head; the main checkout itself is on another branch and is not touched
  setGates("false");
  p.must("git", ["commit", "-qam", "chore: break unit"]); p.must("git", ["push", "-q", "origin", "dev"]);
  p.must("git", ["checkout", "-q", "-b", "feature/x"]);
  r = p.run("node", ["tools/gloop/nightly.mjs", "run", "--now"]);
  assert.equal(r.code, 1, r.all);
  assert.match(readFileSync(join(out, "nightly.log"), "utf8"), /RED: unit/);
  assert.equal(p.must("git", ["rev-parse", "--abbrev-ref", "HEAD"]).out.trim(), "feature/x");

  // started by launchd after the latest hour: nothing runs
  const cfg = JSON.parse(readFileSync(join(p.root, "gloop.config.json"), "utf8"));
  cfg.nightly.latestHour = 0;
  writeFileSync(join(p.root, "gloop.config.json"), JSON.stringify(cfg, null, 2));
  r = p.run("node", ["tools/gloop/nightly.mjs", "run", "--launchd"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /skipped: late/);
});
