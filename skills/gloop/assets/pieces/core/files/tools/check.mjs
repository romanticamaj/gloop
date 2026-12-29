#!/usr/bin/env node
// gloop-engine
// Runs the gates from gates.json that a change needs, each under the watchdog and its locks, and stamps the
// tree when all of them are green.
//   node tools/gloop/check.mjs                      gates selected by what changed since the integration branch
//   node tools/gloop/check.mjs --changed --base <ref>
//   node tools/gloop/check.mjs --all                every gate
//   node tools/gloop/check.mjs --gate <name>…       only the named gates
//   --level fast|heavy|device|all   fast = fast gates only; heavy = fast and heavy gates (slow, but no simulator or
//                                  emulator); device = those and the device gates; all (default) = every level
//   --plan                    print which gates would run and why; run nothing
//   --json                    print the plan or the result as JSON on stdout
// Exit: 0 all green (stamp written) · 1 a gate is red, hung or its lock is busy · 2 usage or gates.json error ·
//       4 gates green but files changed during the run, so no stamp was written.
// A red gate is never retried. A hang is killed and retried once by watch.sh. A gate whose tool is missing is red.
// Order: fast gates, then the others, then gates marked `"last": true` in gates.json. A last gate judges what the
// gates before it did, so it runs only when all of them are green, and it reads .gloop/logs/run.json (its path is
// in GLOOP_RUN): the tree, and for every gate of this run its status, its log and when it started and ended.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LEVELS, changeBase, changedPaths, fail, integrationBase, loadConfig, loadGates, mainRoot, parseArgs, planGates, repoRoot, treeHash, tryGit } from "./lib.mjs";

const USAGE = "usage: node tools/gloop/check.mjs [--changed [--base <ref>]] [--all] [--gate <name>…] [--level fast|heavy|device|all] [--plan] [--json]";
const args = parseArgs(process.argv.slice(2), { "--changed": "bool", "--base": "value", "--all": "bool", "--gate": "list", "--level": "value", "--plan": "bool", "--json": "bool" }, USAGE);
if (args._.length) fail(`unexpected argument ${args._[0]}\n${USAGE}`);
if ([args.all, args.gate, args.changed || args.base].filter(Boolean).length > 1) fail(`choose one of --changed, --all, --gate\n${USAGE}`);
const level = args.level || "all";
if (![...LEVELS, "all"].includes(level)) fail(`--level must be ${LEVELS.join(", ")} or all\n${USAGE}`);

const HERE = dirname(fileURLToPath(import.meta.url));
const root = repoRoot();
const doc = loadGates(root);
const say = (line) => process.stderr.write(`${line}\n`);

// ── plan
let plan;
let basis;
if (args.gate) {
  for (const g of args.gate) if (!doc.gates[g]) fail(`gate ${g} is not defined in gates.json`);
  plan = { gates: Object.keys(doc.gates).filter((g) => args.gate.includes(g)).map((name) => ({ name, why: ["named with --gate"] })), unknown: [] };
  basis = "named gates";
} else if (args.all) {
  plan = planGates(doc, null);
  basis = "all gates";
} else {
  let base = args.base;
  if (base && !tryGit(["rev-parse", "--verify", "-q", `${base}^{commit}`], { cwd: root }).ok) fail(`--base ${base} is not a commit`);
  // "Changed since <ref>" is what this branch changed: measured from where it left <ref>, so a branch that is
  // behind <ref> does not get gates for files only <ref> changed.
  if (base) base = changeBase(root, base);
  else { const found = integrationBase(root, loadConfig(root)); base = found && found.base; }
  if (!base) { plan = planGates(doc, null); basis = "no integration branch to compare with, so all gates"; }
  else { const changed = changedPaths(root, base); plan = planGates(doc, changed); plan.changed = changed; basis = `${changed.length} path(s) changed since ${base.slice(0, 12)}`; }
}
const keep = (name) => level === "all" || LEVELS.indexOf(doc.gates[name].level) <= LEVELS.indexOf(level);
const left = plan.gates.filter((g) => !keep(g.name)).map((g) => g.name);
plan.gates = plan.gates.filter((g) => keep(g.name));

if (args.plan) {
  if (args.json) process.stdout.write(`${JSON.stringify({ basis, level, gates: plan.gates, unknown: plan.unknown, leftOutByLevel: left, changed: plan.changed || null }, null, 2)}\n`);
  else {
    console.log(`plan (${basis}; level ${level}):`);
    for (const g of plan.gates) console.log(`  ${g.name}  [${doc.gates[g.name].level}]  ${doc.gates[g.name].cmd}\n      because: ${g.why.join("; ")}`);
    if (!plan.gates.length) console.log("  no gates");
    if (left.length) console.log(`  left out by --level ${level}: ${left.join(", ")}`);
  }
  process.exit(0);
}

// ── run
const logDir = join(root, ".gloop", "logs");
mkdirSync(logDir, { recursive: true });
const treeBefore = treeHash(root);
const results = {};
const runFile = join(logDir, "run.json");
const run = { tree: treeBefore, startedAt: new Date().toISOString(), basis, level, gates: {} };
const writeRun = () => writeFileSync(runFile, `${JSON.stringify(run, null, 2)}\n`);

function runGate(name) {
  const gate = doc.gates[name];
  if (gate.platform === "macos" && process.platform !== "darwin") return { status: "skipped", note: "needs macOS; not stamped" };
  if (gate.when) {
    // The gate tests on something that may not be there (a phone on a cable). The probe answers in seconds:
    // exit 0 it is there, exit 1 it is not (the gate is absent: not red, not green, not stamped), anything
    // else is a broken probe and red.
    const probe = spawnSync("bash", ["-c", gate.when], { cwd: root, encoding: "utf8", timeout: (gate.whenSec || 60) * 1000, env: { ...process.env } });
    const said = `${probe.stdout || ""}\n${probe.stderr || ""}`.trim().split("\n").filter(Boolean).pop() || "";
    if (probe.status === 1) return { status: "absent", note: `${said || "what it tests on is not there"}; not stamped` };
    if (probe.status !== 0) return { status: "red", code: probe.status === null ? 124 : probe.status, at: new Date().toISOString(), note: `its probe (${gate.when}) ${probe.status === null ? "did not answer in time" : `exited ${probe.status}`}${said ? `: ${said}` : ""}` };
  }
  const log = join(logDir, `${name.replace(/[^a-z0-9_-]/g, "_")}.log`);
  rmSync(`${log}.hang`, { force: true });
  let cmd = ["bash", join(HERE, "watch.sh"), "--name", name, "--log", log, "--stall", String(gate.stallSec || 900), "--max", String(gate.maxSec || 5400)];
  if (gate.onHang) cmd.push("--on-hang", gate.onHang);
  cmd.push("--", "bash", "-c", gate.cmd);
  if (gate.locks && gate.locks.length) cmd = ["bash", join(HERE, "with-locks.sh"), "--wait", String(gate.lockWaitSec || 7200), ...gate.locks, "--", ...cmd];
  const started = Date.now();
  run.gates[name] = { status: "running", level: gate.level, log, startedAt: new Date(started).toISOString() };
  writeRun();
  // The gate's own exit code comes straight back through watch.sh and with-locks.sh; nothing is piped.
  const env = { ...process.env, GLOOP_ROOT: root, GLOOP_GATE: name, GLOOP_RUN: runFile };
  delete env.NODE_TEST_CONTEXT;   // a gate that runs `node --test` must report its own result even when check runs inside a test
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, stdio: ["ignore", 2, 2], env });
  const code = r.status === null ? 1 : r.status;
  const hangs = existsSync(`${log}.hang`) ? Number(readFileSync(`${log}.hang`, "utf8").trim()) || 1 : 0;
  const out = { status: "green", code, seconds: Math.round((Date.now() - started) / 1000), at: new Date().toISOString(), log, hangs };
  if (code === 124) out.status = "hang";
  else if (code === 75) { out.status = "busy"; out.note = "a lock stayed busy; nothing ran"; }
  else if (code !== 0) { out.status = "red"; if (code === 127 || code === 126) out.note = "a command the gate needs is missing or not executable"; }
  return out;
}

const isLast = (g) => doc.gates[g.name].last === true;
const first = plan.gates.filter((g) => !isLast(g));
const order = [...first.filter((g) => doc.gates[g.name].level === "fast"), ...first.filter((g) => doc.gates[g.name].level !== "fast"), ...plan.gates.filter(isLast)];
const PASSING = ["green", "skipped", "absent"];
const notGreen = () => Object.entries(results).filter(([, r]) => !PASSING.includes(r.status)).map(([n]) => n);
let fastRed = false;
writeRun();
for (const { name } of order) {
  const last = doc.gates[name].last === true;
  if (last && notGreen().length) { results[name] = { status: "not-run", note: `it judges the gates before it, and ${notGreen().join(", ")} is not green` }; continue; }
  if (fastRed && doc.gates[name].level !== "fast") { results[name] = { status: "not-run", note: "a fast gate is red" }; continue; }
  say(`▶ ${name}: ${doc.gates[name].cmd}`);
  const r = results[name] = runGate(name);
  run.gates[name] = { ...run.gates[name], status: r.status, endedAt: r.at || new Date().toISOString() };
  writeRun();
  if (!PASSING.includes(r.status) && doc.gates[name].level === "fast" && !last) fastRed = true;
  const extra = [r.seconds !== undefined ? `${r.seconds}s` : "", r.hangs ? `hung ${r.hangs} time(s), killed and retried` : "", r.note || ""].filter(Boolean).join(" · ");
  say(`${r.status === "green" ? "✓" : ["skipped", "absent"].includes(r.status) ? "–" : "✗"} ${name}: ${r.status.toUpperCase()}${r.code ? ` (exit ${r.code})` : ""}${extra ? ` · ${extra}` : ""}`);
  if (["red", "hang"].includes(r.status) && existsSync(r.log)) {
    const tail = readFileSync(r.log, "utf8").trimEnd().split("\n").slice(-30).map((l) => `    ${l}`).join("\n");
    say(`${tail}\n    full log: ${r.log}`);
  }
}

const bad = Object.entries(results).filter(([, r]) => !PASSING.includes(r.status)).map(([n]) => n);
const treeAfter = treeHash(root);
let exit = bad.length ? 1 : 0;
let stamp = null;
let changedDuringRun = null;
// A gate with a `when` probe is not needed for a stamp while what it tests on is not there. When it was there
// and the gate was red, that is recorded for this tree, so an earlier stamp of the same tree (written while the
// phone was not attached) does not cover the red run. A green run of the gate, or other code, clears it.
const failedProbed = Object.entries(results).filter(([name, r]) => doc.gates[name].when && ["red", "hang"].includes(r.status));
// Recording a red is the careful direction, so it is written whether or not files changed during the run: for
// the tree the run started on and for the one it ended on.
for (const t of failedProbed.length ? new Set([treeBefore, treeAfter]) : []) {
  const file = join(mainRoot(root), ".gloop", "stamps", `${t}.json`);
  mkdirSync(dirname(file), { recursive: true });
  let prev = { tree: t, head: null, gates: {}, level };
  if (existsSync(file)) { try { prev = JSON.parse(readFileSync(file, "utf8")); } catch { /* a stamp that cannot be read covers nothing */ } }
  const gates = { ...(prev.gates || {}) };
  for (const [name, r] of failedProbed) gates[name] = { ok: false, at: r.at || new Date().toISOString() };
  writeFileSync(file, `${JSON.stringify({ ...prev, tree: t, gates }, null, 2)}\n`);
}
if (!bad.length && treeAfter !== treeBefore) {
  exit = 4;
  const diff = tryGit(["diff", "--name-only", "--no-renames", treeBefore, treeAfter], { cwd: root });
  changedDuringRun = diff.ok ? diff.out.split("\n").filter(Boolean) : [];
  say(`✗ gates were green but ${changedDuringRun.length || "some"} file(s) changed during the run; no stamp written:`);
  for (const f of changedDuringRun.slice(0, 15)) say(`    ${f}`);
  if (changedDuringRun.length > 15) say(`    … and ${changedDuringRun.length - 15} more`);
  say("  If a gate wrote these (build output, reports, caches), ignore them in .gitignore (a piece lists them under its `gitignore` key), then run the check again.");
} else if (!bad.length) {
  stamp = join(mainRoot(root), ".gloop", "stamps", `${treeBefore}.json`);
  mkdirSync(dirname(stamp), { recursive: true });
  const prev = existsSync(stamp) ? JSON.parse(readFileSync(stamp, "utf8")) : { gates: {} };
  const head = tryGit(["rev-parse", "HEAD"], { cwd: root });
  const gates = { ...prev.gates };
  for (const [name, r] of Object.entries(results)) if (r.status === "green") gates[name] = { ok: true, seconds: r.seconds, at: r.at, ...(r.hangs ? { hangs: r.hangs } : {}) };
  // A last gate judges the gates that ran before it in the same run. Its entry names each of them with the
  // time of the run it saw, and nothing from an earlier run of it: a verdict over gates of two runs is one
  // nobody gave (each run may have left to the other what neither looked at). stamp.mjs verify does not count
  // the gate for a gate it did not judge.
  for (const [name, r] of Object.entries(results)) {
    if (r.status !== "green" || doc.gates[name].last !== true) continue;
    gates[name].judged = Object.fromEntries(Object.entries(results).filter(([g, other]) => other.status === "green" && doc.gates[g].last !== true).map(([g, other]) => [g, other.at]));
  }
  writeFileSync(stamp, `${JSON.stringify({ tree: treeBefore, head: head.ok ? head.out : null, gates, level }, null, 2)}\n`);
}
const green = Object.values(results).filter((r) => r.status === "green").length;
say(exit === 0 ? `check: GREEN · ${green} gate(s) · tree ${treeBefore.slice(0, 12)} · stamp ${stamp}` : exit === 1 ? `check: RED · ${bad.join(", ")}` : "check: NO STAMP");
if (args.json) process.stdout.write(`${JSON.stringify({ ok: exit === 0, exit, basis, level, tree: treeBefore, stamp, results, leftOutByLevel: left, changedDuringRun }, null, 2)}\n`);
process.exit(exit);
