#!/usr/bin/env node
// gloop-engine nightly@0.1.0 — do not edit here; fix it in the gloop skill
// A nightly full check of the integration branch head, scheduled with launchd (macOS).
//   node tools/gloop/nightly.mjs install [--dry-run] [--hour <0-23> [--minute <0-59>]]
//   node tools/gloop/nightly.mjs uninstall [--dry-run]
//   node tools/gloop/nightly.mjs status
//   node tools/gloop/nightly.mjs run [--now] [--dry-run] [--launchd]
// install writes a LaunchAgent and uninstall removes one: lasting changes to the machine. Both run only through
// the consent gate
//   node tools/gloop/go.mjs --go "<owner's words>" --what "install the nightly check" -- node tools/gloop/nightly.mjs install
// and refuse otherwise (exit 3). The check is core's verifyGo, loaded from the project's tools/gloop/lib.mjs.
// --dry-run prints what would be written or removed and changes nothing.
// install records every file it writes in <install dir>/install.json. uninstall removes exactly those files and
// nothing else: no directory is removed with its contents, and a path outside the two places install writes to
// is refused even when the record names it.
//
// Slot: 03:00 when no other LaunchAgent on this machine starts within two hours of it; otherwise the hour
// between 00:00 and 05:00 farthest from every other agent's start time. --hour overrides.
// run: fetch → detached worktree at origin/<integration> (reset every night) → `worktree.mjs prepare` there (links
// the untracked files named in config worktree.link and runs worktree.afterNew, as for any worktree) → the machine-wide lock
// `machine-nightly` (one nightly check at a time on this machine, whatever the project) → check.mjs --all →
// a dated report in .gloop/nightly/ of the main checkout. A green run leaves a stamp, which release-plan
// reads as "last full green run".
// A sleeping Mac runs the job when it wakes: started by launchd after `nightly.latestHour` (default 7) it
// records "skipped: late" and does nothing, so it never takes the devices during the day.
// launchd runs a copy of this file, so nothing is imported statically; what it shares with core (the slug rule,
// the consent check) is loaded from the project at run time. Re-run install after an upgrade.
// Exit: 0 green, skipped or done · 1 red or failed · 2 usage · 3 install or uninstall not started by go.mjs.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const PREFERRED = 3 * 60;
const CANDIDATES = [0, 1, 2, 3, 4, 5].map((h) => h * 60);
const GAP_MIN = 120;

// ── pure parts (self-tested) ────────────────────────────────────────────────
export const labelFor = (slug) => `dev.gloop.${String(slug).toLowerCase().replace(/[^a-z0-9-]+/g, "-")}.nightly`;
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function plist({ label, node, script, hour, minute, env, logs }) {
  const envXml = Object.entries(env).filter(([, v]) => v != null && v !== "").map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by tools/gloop/nightly.mjs install. Do not edit: run install again. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(script)}</string>
    <string>run</string>
    <string>--launchd</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>RunAtLoad</key>
  <false/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>${xml(join(logs, "launchd.out.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(join(logs, "launchd.err.log"))}</string>
</dict>
</plist>
`;
}

/** Start times (minute of day) in one LaunchAgent plist text. Entries without an Hour fire every hour and are ignored. */
export function calendarTimes(text) {
  const m = String(text).match(/<key>StartCalendarInterval<\/key>\s*(<dict>[\s\S]*?<\/dict>|<array>[\s\S]*?<\/array>)/);
  if (!m) return [];
  const out = [];
  for (const d of m[1].match(/<dict>[\s\S]*?<\/dict>/g) || []) {
    const hour = d.match(/<key>Hour<\/key>\s*<integer>(\d+)<\/integer>/)?.[1];
    if (hour === undefined) continue;
    const minute = d.match(/<key>Minute<\/key>\s*<integer>(\d+)<\/integer>/)?.[1] ?? "0";
    out.push(Number(hour) * 60 + Number(minute));
  }
  return out;
}
export const labelOf = (text) => String(text).match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? null;

/** Other agents' daily start times. Binary plists are converted with plutil when it exists. */
export function otherSchedules(dir, ownLabel) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".plist")).sort()) {
    let text;
    try {
      text = readFileSync(join(dir, f), "utf8");
      if (text.startsWith("bplist")) {
        const r = spawnSync("plutil", ["-convert", "xml1", "-o", "-", join(dir, f)], { encoding: "utf8" });
        if (r.status !== 0) continue;
        text = r.stdout;
      }
    } catch { continue; }
    const label = labelOf(text) || f.replace(/\.plist$/, "");
    if (label === ownLabel) continue;
    for (const t of calendarTimes(text)) out.push({ label, at: t });
  }
  return out;
}

const circ = (a, b) => { const d = Math.abs(a - b) % 1440; return Math.min(d, 1440 - d); };
const hhmm = (t) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
/** → { hour, minute, why } */
export function chooseSlot(others, { preferred = PREFERRED, candidates = CANDIDATES, gap = GAP_MIN } = {}) {
  const nearest = (t) => others.reduce((best, o) => (best === null || circ(t, o.at) < best.d ? { d: circ(t, o.at), o } : best), null);
  const p = nearest(preferred);
  if (!p || p.d >= gap) return { hour: Math.floor(preferred / 60), minute: preferred % 60, why: p ? `no other agent starts within ${gap} minutes of ${hhmm(preferred)}` : "no other scheduled agent on this machine" };
  let best = null;
  for (const c of candidates) { const n = nearest(c); if (!best || n.d > best.n.d) best = { c, n }; }
  return {
    hour: Math.floor(best.c / 60), minute: best.c % 60,
    why: `${hhmm(preferred)} is taken (${p.o.label} starts at ${hhmm(p.o.at)}); ${hhmm(best.c)} is ${best.n.d} minutes from the nearest other agent (${best.n.o.label} at ${hhmm(best.n.o.at)})`
      + (best.n.d < gap ? `. That is less than ${gap} minutes: the runs may overlap and the later one waits for the machine lock` : ""),
  };
}

/** Seconds to wait for the machine lock: until the latest start hour when launchd started us, two hours by hand. */
export function lockWait({ launchd, now, latestHour, nowDate = new Date() }) {
  if (!launchd || now) return 7200;
  const end = new Date(nowDate); end.setHours(latestHour, 0, 0, 0);
  return Math.max(60, Math.round((end - nowDate) / 1000));
}
export const tooLate = ({ launchd, now, latestHour, hour }) => launchd && !now && hour >= latestHour;

export function report({ date, commit, subject, branch, started, ended, verdict, results, log }) {
  const L = [`# Nightly check ${date}`, "", `- commit: \`${commit.slice(0, 8)}\` ${subject} (${branch})`,
    `- time: ${started}–${ended}`, `- result: ${verdict}`, `- log: \`${log}\``, ""];
  const names = Object.keys(results || {});
  if (names.length) {
    L.push("| gate | result | seconds | note |", "|---|---|---|---|");
    for (const n of names) { const r = results[n] || {}; L.push(`| ${n} | ${r.status ?? "?"} | ${r.seconds ?? ""} | ${String(r.note ?? "").replace(/\|/g, "/")} |`); }
  }
  return `${L.join("\n")}\n`;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const spec = { install: { "--dry-run": 0, "--hour": 1, "--minute": 1 }, uninstall: { "--dry-run": 0 }, status: {}, run: { "--now": 0, "--dry-run": 0, "--launchd": 0 } }[command];
  if (!spec) throw new Error(`unknown command: ${command ?? "(none)"}`);
  const o = { command };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!(a in spec)) throw new Error(`unknown flag for ${command}: ${a}`);
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (spec[a] === 0) { o[key] = true; continue; }
    const v = rest[++i];
    if (!/^\d+$/.test(v ?? "")) throw new Error(`${a} needs a number`);
    o[key] = Number(v);
  }
  if (o.hour !== undefined && o.hour > 23) throw new Error("--hour is 0 to 23");
  if (o.minute !== undefined && (o.minute > 59 || o.hour === undefined)) throw new Error("--minute is 0 to 59 and needs --hour");
  return o;
}

// ── machine parts ───────────────────────────────────────────────────────────
function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  return { code: r.status ?? 1, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}
function mainCheckout() {
  if (process.env.GLOOP_MAIN) return process.env.GLOOP_MAIN;
  const r = sh("git", ["-C", dirname(SELF), "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (r.code !== 0) throw new Error("cannot find the project (run inside it, or set GLOOP_MAIN)");
  return dirname(r.out);
}
/** Core's shared rules, from the project this copy belongs to. */
async function coreLib(main) {
  const f = join(main, "tools", "gloop", "lib.mjs");
  if (!existsSync(f)) throw new Error(`${f} is missing (piece core)`);
  return import(pathToFileURL(f).href);
}
async function context() {
  const main = mainCheckout();
  const config = existsSync(join(main, "gloop.config.json")) ? JSON.parse(readFileSync(join(main, "gloop.config.json"), "utf8")) : {};
  const core = await coreLib(main);
  // the slug names directories under the home directory and the launchd label: only core's slug shape is accepted
  if (!core.validSlug(config.slug)) throw new Error("gloop.config.json: slug is missing or is not a slug (lower-case letters, digits, hyphens); refusing to derive paths from it");
  const n = { latestHour: 7, remote: "origin", ...(config.nightly || {}) };
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(n.remote))) throw new Error("gloop.config.json: nightly.remote is not a remote name");
  const home = homedir();
  const branch = (config.branches && config.branches.integration) || "dev";
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)) throw new Error("gloop.config.json: branches.integration is not a branch name");
  return {
    main, config, n, core, slug: config.slug, label: labelFor(config.slug), branch,
    agents: process.env.GLOOP_LAUNCH_AGENTS_DIR || join(home, "Library", "LaunchAgents"),
    installDir: join(process.env.GLOOP_NIGHTLY_INSTALL_DIR || join(home, "Library", "Application Support", "gloop-nightly"), config.slug),
    logs: join(home, "Library", "Logs", "gloop-nightly", config.slug),
    out: join(main, ".gloop", "nightly"),
    worktree: join(main, ".gloop", "nightly", "worktree"),
  };
}

const MANIFEST = "install.json";
/** Writes the schedule file and the copy of this script, and records exactly which files were written.
 *  c: { label, agents, installDir }. → { dest, script, manifest } */
export function recordInstall(c, { plistText, self = SELF }) {
  const dest = join(c.agents, `${c.label}.plist`);
  const script = join(c.installDir, "nightly.mjs");
  const manifest = join(c.installDir, MANIFEST);
  mkdirSync(c.installDir, { recursive: true }); mkdirSync(c.agents, { recursive: true });
  copyFileSync(self, script);
  writeFileSync(dest, plistText);
  writeFileSync(manifest, `${JSON.stringify({ label: c.label, at: new Date().toISOString(), files: [dest, script, manifest] }, null, 2)}\n`);
  return { dest, script, manifest };
}
/** What uninstall may remove: the files the record lists, and only when each is one of the three files install
 *  writes for this label. Anything else in the record is reported and left alone. → { remove:[path], refused:[path], error } */
export function recordedFiles(c) {
  const manifest = join(c.installDir, MANIFEST);
  let rec = null;
  try { rec = JSON.parse(readFileSync(manifest, "utf8")); } catch { /* missing or unreadable */ }
  if (!rec || rec.label !== c.label || !Array.isArray(rec.files)) return { remove: [], refused: [], error: `no install record for ${c.label} at ${manifest}` };
  const allowed = [join(c.agents, `${c.label}.plist`), join(c.installDir, "nightly.mjs"), manifest];
  const listed = rec.files.map(String);
  return { remove: allowed.filter((f) => listed.includes(f)), refused: listed.filter((f) => !allowed.includes(f)), error: null };
}
/** Removes the recorded files (regular files and links only, never a directory), then the install directory if
 *  it is empty. → { removed:[path], left:[path] } */
export function removeRecorded(c, files) {
  const removed = [], left = [];
  for (const f of files) {
    let st = null;
    try { st = lstatSync(f); } catch { continue; }
    if (st.isDirectory()) { left.push(f); continue; }
    rmSync(f, { force: true });
    removed.push(f);
  }
  try { rmdirSync(c.installDir); } catch { if (existsSync(c.installDir)) left.push(`${c.installDir}/ (not empty: something else is in it)`); }
  return { removed, left };
}
/** go.mjs logs in the checkout it was run from. */
function consent(c) {
  const top = sh("git", ["rev-parse", "--show-toplevel"]);
  return c.core.verifyGo(top.code === 0 ? top.out : c.main, { script: "nightly.mjs", args: process.argv.slice(2) });
}

async function install(o) {
  const c = await context();
  if (process.platform !== "darwin") { console.error("nightly: launchd exists on macOS only; on another system schedule `nightly.mjs run` with its own scheduler"); return 1; }
  const others = otherSchedules(c.agents, c.label);
  const slot = o.hour !== undefined ? { hour: o.hour, minute: o.minute ?? 0, why: "given with --hour" } : chooseSlot(others);
  const script = join(c.installDir, "nightly.mjs");
  const env = {
    PATH: [...new Set((process.env.PATH || "").split(":").filter((p) => p && existsSync(p)))].join(":"),
    HOME: homedir(), LANG: "en_US.UTF-8", GLOOP_MAIN: c.main,
    ANDROID_HOME: process.env.ANDROID_HOME, JAVA_HOME: process.env.JAVA_HOME,
  };
  const text = plist({ label: c.label, node: process.execPath, script, hour: slot.hour, minute: slot.minute, env, logs: c.logs });
  console.log(`slot: ${hhmm(slot.hour * 60 + slot.minute)} every day (${slot.why})`);
  console.log(`other scheduled agents seen: ${others.length ? others.map((x) => `${x.label} ${hhmm(x.at)}`).join(", ") : "none"}`);
  if (o.dryRun) { console.log(text); console.log("(--dry-run: nothing written, nothing loaded)"); return 0; }
  const go = consent(c);
  if (!go.ok) {
    console.error(`nightly: NOT INSTALLED (${go.why}). A LaunchAgent is a lasting change to this machine and needs the owner's go:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "install the nightly check" -- node tools/gloop/nightly.mjs install`);
    return 3;
  }
  mkdirSync(c.logs, { recursive: true }); mkdirSync(c.out, { recursive: true });
  const { dest } = recordInstall(c, { plistText: text });
  if (sh("plutil", ["-lint", dest]).code !== 0) { console.error(`nightly: ${dest} is not a valid plist`); return 1; }
  const uid = String(process.getuid());
  sh("launchctl", ["bootout", `gui/${uid}/${c.label}`]);
  const r = sh("launchctl", ["bootstrap", `gui/${uid}`, dest]);
  if (r.code !== 0) { console.error(`nightly: launchctl bootstrap failed: ${r.err}`); return 1; }
  console.log(`installed ${dest}\nruns ${script}\nreports in ${c.out}/`);
  return 0;
}

async function uninstall(o) {
  const c = await context();
  const rec = recordedFiles(c);
  if (rec.error) {
    console.error(`nightly: NOTHING REMOVED: ${rec.error}. Uninstall removes only what install recorded. If an older install left files, the owner removes them by hand: ${join(c.agents, `${c.label}.plist`)} and ${c.installDir}/`);
    return 1;
  }
  for (const f of rec.refused) console.error(`nightly: the install record names ${f}, which install never writes; it is left alone`);
  if (o.dryRun) { console.log(`would stop ${c.label} and remove:\n${rec.remove.map((f) => `  ${f}`).join("\n")}\n(--dry-run: nothing stopped, nothing removed)`); return 0; }
  const go = consent(c);
  if (!go.ok) {
    console.error(`nightly: NOT REMOVED (${go.why}). Removing a LaunchAgent is a change to this machine and needs the owner's go:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "remove the nightly check" -- node tools/gloop/nightly.mjs uninstall`);
    return 3;
  }
  const r = sh("launchctl", ["bootout", `gui/${process.getuid()}/${c.label}`]);
  console.log(r.code === 0 ? `stopped ${c.label}` : `${c.label} was not loaded`);
  const done = removeRecorded(c, rec.remove);
  for (const f of done.removed) console.log(`removed ${f}`);
  for (const f of done.left) console.log(`left in place: ${f}`);
  console.log(`logs are kept: ${c.logs}/`);
  return 0;
}

async function status() {
  const c = await context();
  const dest = join(c.agents, `${c.label}.plist`);
  if (existsSync(dest)) { const t = calendarTimes(readFileSync(dest, "utf8")); console.log(`schedule file: ${dest}${t.length ? ` (${hhmm(t[0])} every day)` : ""}`); }
  else console.log("schedule file: none (install through go.mjs; see the header of this script)");
  const r = sh("launchctl", ["print", `gui/${process.getuid()}/${c.label}`]);
  console.log(r.code === 0 ? r.out.split("\n").filter((l) => /^\s*(state|last exit code|runs) =/.test(l)).map((l) => `  ${l.trim()}`).join("\n") || "  loaded" : "  launchd: not loaded");
  const log = join(c.out, "nightly.log");
  console.log("last nights:");
  console.log(existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").slice(-5).map((l) => `  ${l}`).join("\n") : "  (never ran)");
  return 0;
}

const stamp = () => { const d = new Date(); const p = (n) => String(n).padStart(2, "0"); return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` }; };

function prepareWorktree(c) {
  const fetch = sh("git", ["-C", c.main, "fetch", "-q", c.n.remote, c.branch]);
  if (fetch.code !== 0) throw new Error(`git fetch ${c.n.remote} ${c.branch} failed: ${fetch.err}`);
  const commit = sh("git", ["-C", c.main, "rev-parse", `${c.n.remote}/${c.branch}`]).out;
  sh("git", ["-C", c.main, "worktree", "prune"]);
  const known = sh("git", ["-C", c.main, "worktree", "list", "--porcelain"]).out.split("\n").includes(`worktree ${c.worktree}`);
  if (known) {
    if (sh("git", ["-C", c.worktree, "checkout", "-q", "--detach", "-f", commit]).code !== 0 || sh("git", ["-C", c.worktree, "clean", "-fdq"]).code !== 0) throw new Error(`cannot reset ${c.worktree}`);
  } else {
    if (existsSync(c.worktree)) throw new Error(`${c.worktree} exists and is not a worktree; remove it by hand`);
    const r = sh("git", ["-C", c.main, "worktree", "add", "-q", "--detach", c.worktree, commit]);
    if (r.code !== 0) throw new Error(`cannot create ${c.worktree}: ${r.err}`);
  }
  // untracked files a gate needs and per-worktree setup: the same step every other worktree gets
  if (existsSync(join(c.worktree, "tools", "gloop", "worktree.mjs"))) {
    const r = sh(process.execPath, ["tools/gloop/worktree.mjs", "prepare"], { cwd: c.worktree });
    if (r.code !== 0) throw new Error(`worktree.mjs prepare failed in ${c.worktree}: ${(r.err || r.out).split("\n").at(-1)}`);
  }
  return commit;
}

async function run(o) {
  const c = await context();
  const launchd = !!o.launchd;
  const { date, time } = stamp();
  const oneLine = (text) => { mkdirSync(c.out, { recursive: true }); appendFileSync(join(c.out, "nightly.log"), `${date} ${time} ${text}\n`); console.log(text); };
  const wait = lockWait({ launchd, now: !!o.now, latestHour: c.n.latestHour });
  if (o.dryRun) {
    console.log(`(--dry-run: nothing fetched, no worktree, no lock, no gate)
project: ${c.main}
1. git fetch ${c.n.remote} ${c.branch}; worktree ${c.worktree} detached at ${c.n.remote}/${c.branch} (checkout -f and clean -fd every night)
2. node tools/gloop/worktree.mjs prepare in that worktree (links: config worktree.link; hooks: worktree.afterNew)
3. caffeinate -i for the length of the run
4. bash tools/gloop/with-locks.sh --wait ${wait} machine-nightly -- node tools/gloop/check.mjs --all --json
   lock busy → "skipped: busy"; started by launchd after ${c.n.latestHour}:00 → "skipped: late"
5. report ${join(c.out, `${date}.md`)}, log ${join(c.out, `${date}.log`)}, one line in ${join(c.out, "nightly.log")}`);
    return 0;
  }
  if (tooLate({ launchd, now: !!o.now, latestHour: c.n.latestHour, hour: new Date().getHours() })) { oneLine(`skipped: late (woke after ${c.n.latestHour}:00; the devices belong to the day)`); return 0; }
  let commit;
  try { commit = prepareWorktree(c); } catch (e) { oneLine(`FAILED before the gates: ${e.message}`); return 1; }
  for (const need of ["tools/gloop/check.mjs", "tools/gloop/with-locks.sh"]) {
    if (!existsSync(join(c.worktree, need))) { oneLine(`FAILED before the gates: ${c.n.remote}/${c.branch} has no ${need}`); return 1; }
  }
  const subject = sh("git", ["-C", c.main, "log", "-1", "--format=%s", commit]).out;
  const logFile = join(c.out, `${date}.log`);
  mkdirSync(c.out, { recursive: true });
  spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: false }).on("error", () => {});
  const child = spawn("bash", ["tools/gloop/with-locks.sh", "--wait", String(wait), "machine-nightly", "--", process.execPath, "tools/gloop/check.mjs", "--all", "--json"], { cwd: c.worktree, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  const log = [];
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { log.push(d); process.stderr.write(d); });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));   // with-locks stops the gate tree and frees the lock
  const code = await new Promise((resolve) => { child.on("exit", (x) => resolve(x ?? 1)); child.on("error", () => resolve(127)); });
  writeFileSync(logFile, Buffer.concat(log.map((x) => Buffer.from(x))).toString("utf8") + stdout);
  let results = {};
  try { results = JSON.parse(stdout.slice(stdout.indexOf("{"))).results || {}; } catch { /* no JSON: the lock was busy or check did not start */ }
  const sha = commit.slice(0, 8);
  const red = Object.entries(results).filter(([, r]) => !["green", "skipped", "absent"].includes(r.status)).map(([n]) => n);
  const verdict = code === 75 ? `skipped: busy (machine-nightly was held for ${Math.round(wait / 60)} minutes)`
    : code === 0 ? "green: every gate" : `RED: ${red.join(", ") || `check exited ${code}`}`;
  writeFileSync(join(c.out, `${date}.md`), report({ date, commit, subject, branch: `${c.n.remote}/${c.branch}`, started: time, ended: stamp().time, verdict, results, log: logFile }));
  oneLine(`${sha} ${verdict} → ${join(c.out, `${date}.md`)}`);
  return code === 0 || code === 75 ? 0 : 1;
}

const isMain = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(SELF); } catch { return false; } })();
if (isMain) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(`nightly: ${e.message}\nusage: nightly.mjs install [--dry-run] [--hour H [--minute M]] | uninstall [--dry-run] | status | run [--now] [--dry-run] [--launchd]`); process.exit(2); }
  try {
    const code = o.command === "install" ? await install(o) : o.command === "uninstall" ? await uninstall(o) : o.command === "status" ? await status() : await run(o);
    process.exit(code);
  } catch (e) { console.error(`nightly: ${e.message}`); process.exit(1); }
}
