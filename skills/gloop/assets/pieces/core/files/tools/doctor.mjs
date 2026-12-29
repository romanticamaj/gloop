#!/usr/bin/env node
// gloop-engine
// Machine and project health. Prints names and presence only; never the contents of a credential file and
// never a value from gloop.local.json.
//   node tools/gloop/doctor.mjs                 the tools each installed piece needs (present, missing, version),
//                                                  gloop.local.json keys and their shape, disk, load
//   node tools/gloop/doctor.mjs --allocate      also choose free ports and device names for missing keys and
//                                                  write them to gloop.local.json. Run it AFTER installing
//                                                  pieces: only installed pieces have keys to allocate.
//                                                  A key only the owner writes (dockerHost) that is not there yet
//                                                  is shown as a pending owner step, with the step's id, not as a
//                                                  failure: no session can fix it.
//   node tools/gloop/doctor.mjs --need <key>[,<key>…]   the same, but these keys are needed now (a gate that
//                                                  uses them is about to run): a missing one fails
//   node tools/gloop/doctor.mjs --probe         also resolve every host key and try a TCP connection to the
//                                                  port a piece names for it (the only network use of this script)
//   node tools/gloop/doctor.mjs --resume        REPORTS what a dead session left behind: stale locks, orphaned
//                                                  processes of this repo, worktrees, this project's containers, and
//                                                  the state of this project's own simulators and emulators
//   node tools/gloop/doctor.mjs --resume --clean    REMOVES this project's stale locks, orphaned processes,
//                                                  merged and unused worktrees and labelled containers. Never a
//                                                  worktree with an open run record, a process inside it, or one
//                                                  created less than a day ago with no commits. Never a device.
//   --json                                         machine-readable result on stdout
// Exit: 0 healthy / nothing left over · 1 something is missing or left over · 2 usage error.
// Prevents: a second project on the same machine taking another project's simulator, emulator port or
// fixture port; long gates started on a full disk; the next session tripping over a dead session's leftovers.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import { cpus, homedir, loadavg, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OWNER_LOCAL_KEYS, fail, parseArgs, readJson, shapeProblem, toolCheckArgv, tryGit, validSlug } from "./lib.mjs";

const USAGE = "usage: node tools/gloop/doctor.mjs [--allocate] [--probe] [--need <key>[,<key>…]] [--resume [--clean]] [--json]";
const args = parseArgs(process.argv.slice(2), { "--allocate": "bool", "--probe": "bool", "--resume": "bool", "--clean": "bool", "--json": "bool", "--need": "value" }, USAGE);
const needed = new Set(String(args.need || "").split(",").map((k) => k.trim()).filter(Boolean));
if (args._.length) fail(`unexpected argument ${args._[0]}\n${USAGE}`);
if (args.clean && !args.resume) fail(`--clean only works with --resume\n${USAGE}`);
if (args.resume && (args.allocate || args.probe || needed.size)) fail(`run --allocate, --probe or --need and --resume separately\n${USAGE}`);

const HERE = dirname(fileURLToPath(import.meta.url));
const common = tryGit(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
const root = common.ok ? dirname(common.out) : process.cwd();
const config = readJson(join(root, "gloop.config.json"), {});
const lock = readJson(join(root, "tools", "gloop", "engine.lock.json"), { pieces: {} });
const localFile = join(root, "gloop.local.json");
const local = readJson(localFile, null);
// The slug becomes part of lock names, container names and labels: one that is not a plain slug is not used.
const slug = validSlug(config.slug) ? config.slug : "";
const lockDir = process.env.GLOOP_LOCK_DIR || join(homedir(), ".gloop", "locks");
const fake = process.env.GLOOP_DOCTOR_FAKE ? JSON.parse(process.env.GLOOP_DOCTOR_FAKE) : null;

const report = [];
let failed = false;
const ownerPending = [];   // ids of owner steps a missing owner-written key waits for
function line(section, state, text) {
  if (state === "FAIL") failed = true;
  report.push({ section, state, text });
  if (!args.json) console.log(`${state === "ok" ? "  ok  " : state === "warn" ? "  warn" : state === "info" ? "  -   " : state === "owner" ? "  todo" : "  FAIL"}  ${text}`);
}
// Is this owner step marked done in docs/setup.md? → true, false, or null when the step is not listed there.
function ownerStepDone(id) {
  let text = "";
  try { text = readFileSync(join(root, "docs", "setup.md"), "utf8"); } catch { return null; }
  const m = text.match(new RegExp(`^- \\[( |x)\\] \`${id.replace(/[^a-z0-9-]/g, "")}\``, "m"));
  return m ? m[1] === "x" : null;
}
const head = (title) => { if (!args.json) console.log(`\n${title}`); };
const run = (cmd, argv, opts = {}) => spawnSync(cmd, argv, { encoding: "utf8", timeout: 20000, ...opts });
const onPath = (name) => (process.env.PATH || "").split(delimiter).filter(Boolean).some((d) => existsSync(join(d, name)));
const subdirs = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };

// A tool npx can run without the network: in this repo's node_modules or in the npx cache.
function viaNpx(name) {
  const bins = [join(root, "node_modules", ".bin"), ...subdirs(root).map((d) => join(root, d, "node_modules", ".bin")), ...subdirs(join(homedir(), ".npm", "_npx")).map((d) => join(homedir(), ".npm", "_npx", d, "node_modules", ".bin"))];
  return bins.some((b) => existsSync(join(b, name)));
}

// Tools come from the installed pieces (engine.lock.json `tools`, copied from each piece.json) and from the
// project's own `tools` in gloop.config.json. Both files are in the repository, so a check command is only run
// when it has the read-only shape lib.mjs allows (a program, at most two words, a version flag), without a shell.
function toolList() {
  const out = [];
  const seen = new Set();
  const add = (piece, t) => { if (!t || typeof t.name !== "string" || seen.has(t.name)) return; seen.add(t.name); out.push({ piece, ...t }); };
  // The project's own entry for a tool wins over a piece's (its `verified` version is the one this project pinned).
  for (const [name, spec] of Object.entries(config.tools || {})) add("project", { name, check: spec && spec.version, why: (spec && spec.why) || "listed in gloop.config.json", ...spec });
  for (const [piece, info] of Object.entries(lock.pieces || {})) for (const t of Array.isArray(info.tools) ? info.tools : []) add(piece, t);
  for (const [name, check] of [["git", "git --version"], ["node", "node --version"], ["bash", "bash --version"], ["perl", "perl -v"]]) add("core", { name, check, why: "the engine scripts" });
  return out;
}
function checkTools() {
  head("Tools");
  // A check runs from an empty directory, so nothing in the project (a file named like the tool, a config file the
  // tool loads at start) takes part in it. Only a tool resolved by npx runs from the project: that is where it lives.
  const neutral = mkdtempSync(join(tmpdir(), "gloop-doctor-"));
  if (config.slug !== undefined && !slug) line("tools", "FAIL", "gloop.config.json: slug is not a plain slug (lowercase letters, digits, '-'); scripts that build names from it will refuse to run");
  for (const t of toolList()) {
    const label = `${t.name}${t.piece && t.piece !== "core" ? ` (${t.piece})` : ""}`;
    if (t.platform === "macos" && process.platform !== "darwin") { line("tools", "info", `${label}: needs macOS, not checked here`); continue; }
    const c = toolCheckArgv(t.check || `${t.name} --version`);
    const prog = c.argv ? c.argv[0] : t.name;
    const direct = onPath(prog);
    const npx = !direct && t.npx === true && viaNpx(prog);
    if (!direct && !npx) { line("tools", t.optional ? "warn" : "FAIL", `${label}: not found${t.npx ? " (not on PATH, not resolvable by npx offline)" : ""}${t.optional ? " (optional)" : ""} · needed for: ${t.why || "this piece"}${t.install ? ` · install: ${t.install}` : ""}`); continue; }
    if (c.problem) { line("tools", "warn", `${label}: present; its check command was not run (${c.problem})`); continue; }
    const r = npx ? run("npx", ["--no-install", ...c.argv], { cwd: root }) : run(c.argv[0], c.argv.slice(1), { cwd: neutral });
    const version = r.status === 0 ? ((all) => all.find((l) => /^(?:[A-Za-z][\w.-]*\s+)?(?:version\s+)?v?\d+\.\d+/i.test(l.trim())) || all.find((l) => l.trim()) || "")(`${r.stdout || ""}${r.stderr || ""}`.trim().split("\n")) : "";   // a failed check still means the tool is there
    const drift = t.verified && version && !version.includes(t.verified);
    line("tools", drift ? "warn" : "ok", `${label}: ${version.slice(0, 80) || "present"}${npx ? " (via npx)" : ""}${drift ? ` · this piece was verified with ${t.verified}; expect differences` : ""}`);
  }
  rmSync(neutral, { recursive: true, force: true });
  if (Number(process.versions.node.split(".")[0]) < 20) line("tools", "FAIL", `node ${process.versions.node}: the engine scripts need Node 20 or newer`);
}

// ── machine facts used by allocation (names and numbers only)
function machine() {
  if (fake) return { listening: fake.listening || [], simulators: fake.simulators || [], simulatorStates: fake.simulatorStates || Object.fromEntries((fake.simulators || []).map((n) => [n, "Shutdown"])), avds: fake.avds || [], emulatorPorts: fake.emulatorPorts || [], lockNumbers: fake.lockNumbers || [] };
  const listening = new Set();
  const lsof = run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"]);
  for (const m of (lsof.stdout || "").matchAll(/:(\d+) \(LISTEN\)/g)) listening.add(Number(m[1]));
  if (lsof.status !== 0 || lsof.error) for (const m of (run("ss", ["-ltnH"]).stdout || "").matchAll(/:(\d+)\s/g)) listening.add(Number(m[1]));
  const simulators = [];
  const simulatorStates = {};
  if (process.platform === "darwin" && onPath("xcrun")) {
    try { for (const list of Object.values(JSON.parse(run("xcrun", ["simctl", "list", "devices", "-j"]).stdout).devices)) for (const d of list) { simulators.push(d.name); simulatorStates[d.name] = d.state || "Shutdown"; } } catch { /* no simulators readable */ }
  }
  let avds = [];
  try { avds = readdirSync(join(homedir(), ".android", "avd")).filter((f) => f.endsWith(".ini")).map((f) => f.slice(0, -4)); } catch { /* no AVD directory */ }
  const emulatorPorts = new Set();
  if (onPath("adb")) for (const m of (run("adb", ["devices"]).stdout || "").matchAll(/emulator-(\d+)/g)) emulatorPorts.add(Number(m[1]));
  for (const m of (run("ps", ["-axo", "command="]).stdout || "").matchAll(/emulator\S* .*?-port (\d+)/g)) emulatorPorts.add(Number(m[1]));
  // Other projects' lock directories often carry the port or device they guard in their name.
  const lockNumbers = new Set();
  for (const dir of [lockDir, "/tmp"]) {
    let names = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith(".lock")); } catch { /* none */ }
    for (const n of names) for (const m of n.matchAll(/\d{4,5}/g)) lockNumbers.add(Number(m[0]));
  }
  return { listening: [...listening], simulators, simulatorStates, avds, emulatorPorts: [...emulatorPorts], lockNumbers: [...lockNumbers] };
}
const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const fill = (s) => String(s).replace(/\{\{APP_NAME\}\}/g, config.name || slug).replace(/\{\{APP_SLUG\}\}/g, slug);

function allocate(key, spec, m, taken) {
  if (spec.type === "port" || spec.type === "emulator-port") {
    const [lo, hi, step] = spec.type === "port" ? [20000, 29999, 1] : [5554, 5682, 2];
    const busy = new Set([...m.listening, ...m.emulatorPorts, ...m.lockNumbers, ...taken.filter((v) => typeof v === "number")]);
    const span = Math.floor((hi - lo) / step) + 1;
    for (let i = 0; i < span; i += 1) {
      const port = lo + ((hash(`${slug}/${key}`) + i) % span) * step;
      if (!busy.has(port) && !(step === 2 && busy.has(port + 1))) return port;
    }
    return null;
  }
  const existing = new Set([...(spec.type === "simulator" ? m.simulators : m.avds), ...taken.filter((v) => typeof v === "string")]);
  let base = fill(spec.name || (spec.type === "simulator" ? `{{APP_NAME}} ${key}` : `{{APP_SLUG}}_${key}`));
  if (spec.type === "avd") base = base.replace(/[^A-Za-z0-9._-]/g, "_");
  for (let n = 1; n < 100; n += 1) {
    const name = n === 1 ? base : `${base}${spec.type === "avd" ? "_" : " "}${n}`;
    if (!existing.has(name)) return name;
  }
  return null;
}

// TCP connect with a short timeout. → "open" | "refused" (the host answered) | "unreachable"
const tcp = (host, port) => new Promise((done) => {
  const sock = connect({ host, port, timeout: 4000 });
  const end = (state) => { sock.destroy(); done(state); };
  sock.on("connect", () => end("open")); sock.on("timeout", () => end("unreachable"));
  sock.on("error", (e) => end(e.code === "ECONNREFUSED" ? "refused" : "unreachable"));
});
async function checkLocal() {
  head("gloop.local.json (machine facts, untracked)");
  const required = [];
  const optional = [];
  const specs = {};
  const shapes = {};
  for (const [piece, info] of Object.entries(lock.pieces || {})) {
    for (const k of info.localKeys || []) required.push([piece, k]);
    for (const [k, spec] of Object.entries(info.allocate || {})) { required.push([piece, k]); specs[k] = spec; }
    for (const [k, spec] of Object.entries(info.localSpecs || {})) { shapes[k] = spec || {}; if (spec && spec.optional) optional.push([piece, k]); }
  }
  if (local === null) {
    line("local", "FAIL", `gloop.local.json is missing. Create it at the project root as a JSON object${required.length ? ` with these keys: ${required.map(([, k]) => k).join(", ")}` : ""}.`);
    return;
  }
  const isSet = (k) => local[k] !== undefined && local[k] !== null && local[k] !== "";
  if (args.allocate) {
    const m = machine();
    let wrote = false;
    for (const [k, spec] of Object.entries(specs)) {
      if (isSet(k)) continue;
      const value = allocate(k, spec, m, Object.values(local));
      if (value === null) { line("local", "FAIL", `${k}: no free ${spec.type} found`); continue; }
      local[k] = value; wrote = true;
      line("local", "ok", `${k}: allocated ${spec.type} ${value} (not in use on this machine)`);
    }
    if (wrote) writeFileSync(localFile, `${JSON.stringify(local, null, 2)}\n`);
    if (!Object.keys(specs).length) {
      const installed = Object.keys(lock.pieces || {});
      line("local", "info", `nothing to allocate: none of the installed pieces (${installed.join(", ") || "none"}) needs a port or a device name${installed.length <= 1 ? ". If app, fixture or database pieces are still to come, run --allocate again after installing them" : ""}`);
    }
  }
  // The value itself is never printed: only whether it has the shape the piece asked for.
  const shapeOf = (k) => { const s = shapes[k] || {}; return s.shape ? shapeProblem(s.shape, local[k]) : null; };
  const hint = (k) => { const s = shapes[k] || {}; return `${s.why ? ` · ${s.why}` : ""}${s.step ? ` · owner step ${s.step}` : ""}`; };
  for (const k of needed) if (!required.some(([, x]) => x === k) && !optional.some(([, x]) => x === k)) line("local", "FAIL", `--need ${k}: no installed piece declares this key`);
  for (const [piece, k] of required) {
    // A key only the owner writes: until it is there, that is a pending owner step and not a failure, unless the
    // caller says the key is needed now. A step marked done with the key still missing is a failure.
    const step = (shapes[k] || {}).step || null;
    const stepDone = step ? ownerStepDone(step) : null;
    if (!isSet(k) && OWNER_LOCAL_KEYS.includes(k) && !needed.has(k) && stepDone !== true) {
      if (step) ownerPending.push(step);
      line("local", "owner", `${k}: not set yet; only the owner writes this key, by hand (piece ${piece})${(shapes[k] || {}).why ? ` · ${shapes[k].why}` : ""}${step ? ` · pending owner step ${step}: node tools/gloop/setup.mjs pending ${step}` : " · a pending owner step"} · what needs it fails until then; everything else works`);
      continue;
    }
    if (!isSet(k)) line("local", "FAIL", `${k}: missing${needed.has(k) ? ", and needed now" : ""}${OWNER_LOCAL_KEYS.includes(k) && stepDone === true ? `, although owner step ${step} is marked done` : ""} (piece ${piece})${specs[k] ? " · run: node tools/gloop/doctor.mjs --allocate" : ` · ${OWNER_LOCAL_KEYS.includes(k) ? "the owner adds it" : "add it"} to gloop.local.json${hint(k)}`}`);
    else if (shapeOf(k)) line("local", "FAIL", `${k}: set, but ${shapeOf(k)} (piece ${piece})${hint(k)}`);
    else line("local", "ok", `${k}: set (piece ${piece})`);
  }
  for (const [piece, k] of optional) {
    if (!isSet(k)) line("local", "info", `${k}: not set (optional, piece ${piece})${hint(k)}`);
    else if (shapeOf(k)) line("local", "FAIL", `${k}: set, but ${shapeOf(k)} (piece ${piece})${hint(k)}`);
    else line("local", "ok", `${k}: set (optional, piece ${piece})`);
  }
  if (!required.length && !optional.length) line("local", "ok", "present; no installed piece needs a key");
  if (args.probe) {
    const hosts = Object.entries(shapes).filter(([k, s]) => s.shape === "host" && isSet(k) && !shapeProblem("host", local[k]));
    for (const [k, s] of hosts) {
      const alias = " · for an ssh:// docker context use the HostName that `ssh -G <alias>` prints, not the alias";
      let found = true;
      try { await lookup(local[k]); } catch { found = false; }
      if (!found) { line("local", "FAIL", `${k}: the name does not resolve from this machine${alias}`); continue; }
      const port = s.probe && s.probe.portKey ? local[s.probe.portKey] : null;
      if (!Number.isInteger(port)) { line("local", "ok", `${k}: resolves${s.probe ? ` (no port to try: ${s.probe.portKey} is not set)` : ""}`); continue; }
      const state = await tcp(local[k], port);
      if (state === "unreachable") line("local", "FAIL", `${k}: resolves, but no answer on the port in ${s.probe.portKey} within 4 s${alias}`);
      else line("local", "ok", `${k}: reachable (${state === "open" ? "something is listening on" : "the host answered; nothing is listening yet on"} the port in ${s.probe.portKey})`);
    }
    if (!hosts.length) line("local", "info", "--probe: no host key is set");
  }
  if (existsSync(join(root, ".git")) && !tryGit(["check-ignore", "-q", "gloop.local.json"], { cwd: root }).ok) line("local", "FAIL", "gloop.local.json is not ignored by git; add it to .gitignore");
}

function checkMachine() {
  head("Machine");
  // The floor: the variable GLOOP_MIN_FREE_GB for this run (the iOS scripts read the same one), else `doctor.minFreeGb` in gloop.config.json, else 15.
  const limits = { minFreeGb: 15, maxLoadPerCpu: 1.5, ...(config.doctor || {}) };
  if (Number(process.env.GLOOP_MIN_FREE_GB) > 0) limits.minFreeGb = Number(process.env.GLOOP_MIN_FREE_GB);
  const df = run("df", ["-Pk", root]);
  const kb = Number(((df.stdout || "").trim().split("\n").pop() || "").split(/\s+/)[3]);
  if (!Number.isFinite(kb)) line("machine", "warn", "free disk space could not be read");
  else { const gb = Math.round(kb / 1024 / 1024); line("machine", gb < limits.minFreeGb ? "FAIL" : "ok", `disk: ${gb} GB free (floor ${limits.minFreeGb} GB)`); }
  const perCpu = loadavg()[0] / Math.max(1, cpus().length);
  line("machine", perCpu > limits.maxLoadPerCpu ? "warn" : "ok", `load: ${loadavg()[0].toFixed(1)} over ${cpus().length} CPUs${perCpu > limits.maxLoadPerCpu ? " · busy: device and UI gates may go red for timing reasons; wait or run fast gates only" : ""}`);
}

// ── resume: what a dead session left behind
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === "EPERM"; } };
const groupAlive = (pgid) => Boolean(pgid) && (run("ps", ["-axo", "pgid=,stat="]).stdout || "").split("\n").some((l) => { const [g, s] = l.trim().split(/\s+/); return g === String(pgid) && s && !s.startsWith("Z"); });
const inRepo = (p) => Boolean(p) && [root, `/private${root}`].some((r) => p === r || p.startsWith(`${r}/`));

function resume() {
  let leftovers = 0;
  head("Locks");
  let names = [];
  try { names = readdirSync(lockDir).filter((n) => n.endsWith(".lock")); } catch { /* no lock directory yet */ }
  let shown = 0;
  for (const n of names) {
    const dir = join(lockDir, n);
    const owner = existsSync(join(dir, "owner")) ? Object.fromEntries(readFileSync(join(dir, "owner"), "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) : null;
    const mine = (slug && n.startsWith(`${slug}--`)) || (owner && inRepo(owner.cwd));
    if (!mine) { line("locks", "info", `${n}: another project's lock, left alone`); continue; }
    shown += 1;
    if (!owner) { leftovers += 1; line("locks", "warn", `${n}: no owner file (made by hand); never removed automatically. Remove the directory yourself if nobody uses it.`); continue; }
    if (alive(owner.pid) || groupAlive(owner.pgid)) { line("locks", "info", `${n}: held by a live run (pid ${owner.pid}, since ${owner.at})`); continue; }
    if (args.clean) { rmSync(join(dir, "owner"), { force: true }); try { rmdirSync(dir); } catch { /* taken again meanwhile */ } line("locks", "ok", `${n}: stale (owner pid ${owner.pid} is gone), removed`); }
    else { leftovers += 1; line("locks", "warn", `${n}: stale (owner pid ${owner.pid} is gone, taken ${owner.at})`); }
  }
  if (!shown) line("locks", "ok", "no locks of this project");

  head("Processes started from this repo");
  const sweep = run("bash", [join(HERE, "sweep-stale.sh"), ...(args.clean ? ["--kill"] : [])], { timeout: 600000, env: { ...process.env, GLOOP_SWEEP_ROOT: root } });
  const stale = (sweep.stdout || "").split("\n").filter((l) => l.startsWith("stale:"));
  for (const l of stale) line("processes", args.clean ? "ok" : "warn", `${l}${args.clean ? " · stopped" : ""}`);
  if (!stale.length) line("processes", "ok", "no orphaned or idle test processes");
  else if (!args.clean) leftovers += stale.length;

  head("Worktrees");
  if (args.clean) tryGit(["worktree", "prune"], { cwd: root });
  const wt = run("node", [join(HERE, "worktree.mjs"), "list", "--json"], { cwd: root });
  let trees = [];
  try { trees = JSON.parse(wt.stdout); } catch { line("worktrees", "warn", "worktrees could not be listed"); }
  for (const w of trees) {
    const label = `${w.name || w.path} (branch ${w.branch || "detached"})`;
    if (!w.present) { leftovers += 1; line("worktrees", "warn", `${label}: directory is gone · run with --clean to prune`); }
    else if (!("keep" in w) || w.keep) line("worktrees", "info", `${label}: ${w.keep || "whether it is in use could not be checked"} · kept`);   // somebody's work, or unknown: never offered, never removed
    else if (w.merged && !w.dirty && w.name && args.clean) {
      const rm = run("node", [join(HERE, "worktree.mjs"), "rm", w.name], { cwd: root });
      if (rm.status === 0) line("worktrees", "ok", `${label}: merged and clean, removed`); else { leftovers += 1; line("worktrees", "warn", `${label}: could not be removed: ${(rm.stderr || "").trim()}`); }
    } else if (w.merged && !w.dirty) { leftovers += 1; line("worktrees", "warn", `${label}: merged and clean, can be removed`); }
    else line("worktrees", "info", `${label}: ${w.dirty ? "uncommitted changes" : "clean"}, not merged · unfinished work, kept`);
  }
  if (!trees.length) line("worktrees", "ok", "no worktrees besides the main checkout");

  // This project's own simulators and emulators (the names doctor --allocate chose). Reported, never deleted:
  // a booted device costs memory, and a missing one is created again by the device scripts.
  head("Devices");
  const devices = [];
  for (const info of Object.values(lock.pieces || {})) for (const [k, spec] of Object.entries(info.allocate || {})) if (["simulator", "avd", "emulator-port"].includes(spec.type)) devices.push([k, spec.type]);
  const m = devices.length ? machine() : null;
  for (const [k, type] of devices) {
    const value = local && local[k];
    if (value === undefined || value === null || value === "") { line("devices", "info", `${k}: not allocated`); continue; }
    if (type === "simulator") { const state = m.simulatorStates[value]; line("devices", "info", `${k}: simulator ${state ? state.toLowerCase() : "does not exist yet (created on first use)"}`); }
    else if (type === "avd") line("devices", "info", `${k}: AVD ${m.avds.includes(value) ? "exists" : "does not exist yet (created on first use)"}`);
    else line("devices", "info", `${k}: emulator on this port is ${m.emulatorPorts.includes(value) ? "running" : "not running"}`);
  }
  if (!devices.length) line("devices", "info", "not checked: no installed piece declares a simulator or an emulator");
  else if (process.platform !== "darwin" && devices.some(([, t]) => t === "simulator")) line("devices", "info", "simulators exist on macOS only");

  head("Containers");
  const context = local && local.dockerContext;
  if (!slug) line("containers", "info", "not checked: no slug in gloop.config.json");
  else if (!context) line("containers", "info", "not checked: no dockerContext in gloop.local.json (no piece uses containers yet)");
  else if (!onPath("docker")) line("containers", "warn", "not checked: docker is not on PATH");
  else {
    // Only containers labelled gloop.project=<slug> are this project's. A name that merely starts with the
    // slug is reported and never removed. Removal also needs the context's endpoint on the allow-list.
    const dk = (argv, timeout = 30000) => run("docker", ["--context", context, ...argv], { timeout });
    const rows = (r) => (r.stdout || "").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
    const labelled = dk(["ps", "-a", "--filter", `label=gloop.project=${slug}`, "--format", "{{.Names}}\t{{.Status}}"]);
    if (labelled.status !== 0) line("containers", "warn", "the docker context did not answer; containers not checked");
    else {
      const mine = rows(labelled);
      const endpoint = (run("docker", ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"]).stdout || "").trim();
      const allow = [local.testdbAllowEndpoints, local.dockerAllowEndpoints].flat().filter((e) => typeof e === "string" && e);
      const allowed = Boolean(endpoint) && allow.includes(endpoint);
      for (const [name, status] of mine) {
        if (args.clean && !allowed) { leftovers += 1; line("containers", "warn", `${name}: not removed, the endpoint of this docker context is not in testdbAllowEndpoints of gloop.local.json`); }
        else if (args.clean) { const rm = dk(["rm", "-f", name], 60000); line("containers", rm.status === 0 ? "ok" : "warn", `${name}: ${rm.status === 0 ? "removed" : "could not be removed"}`); if (rm.status !== 0) leftovers += 1; }
        else { leftovers += 1; line("containers", "warn", `${name}: ${status}`); }
      }
      const named = dk(["ps", "-a", "--filter", `name=^${slug}_`, "--format", "{{.Names}}\t{{.Status}}"]);
      for (const [name, status] of rows(named)) if (!mine.some(([n]) => n === name)) line("containers", "info", `${name}: ${status} · named like this project but without the label gloop.project=${slug}; left alone, remove it yourself if it is yours`);
      if (!mine.length) line("containers", "ok", `no containers labelled gloop.project=${slug}`);
    }
  }
  if (!args.json) console.log(leftovers ? `\n${leftovers} leftover(s). Read the list first; then this removes this project's: node tools/gloop/doctor.mjs --resume --clean` : "\nnothing left over");
  return leftovers;
}

let leftovers = 0;
if (args.resume) leftovers = resume();
else { checkTools(); await checkLocal(); checkMachine(); if (!args.json) console.log(failed ? "\ndoctor: something is missing (FAIL lines above)" : `\ndoctor: ok${ownerPending.length ? ` (waiting for the owner: ${[...new Set(ownerPending)].join(", ")})` : ""}`); }
if (args.json) console.log(JSON.stringify({ ok: !failed && !leftovers, leftovers, ownerPending: [...new Set(ownerPending)], report }, null, 2));
process.exit(failed || leftovers ? 1 : 0);
