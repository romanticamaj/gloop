#!/usr/bin/env node
// gloop-engine
// One worktree per piece of work, set up so a build inside it works, and removed after the merge.
//   node tools/gloop/worktree.mjs new <name> [--base <ref>]    branch <name> from the integration branch
//   node tools/gloop/worktree.mjs rm <name> [--force]          refuses when dirty, not merged, or somebody's:
//                                                                  an open run record names it, a process has its
//                                                                  working directory inside it, or it is less than a
//                                                                  day old and has no commit yet (--force: the session
//                                                                  that owns it says so)
//   node tools/gloop/worktree.mjs prepare                      link files and run worktree.afterNew in the current
//                                                                  checkout (for a worktree made by another tool)
//   node tools/gloop/worktree.mjs list [--json]                 each worktree: name, absolute path, branch, state
//   node tools/gloop/worktree.mjs index                        this checkout's number (0 = main checkout)
// Worktrees live in .gloop/worktrees/<name>. `new` links the untracked files named in config
// `worktree.link` (gloop.local.json always), gives the worktree the lowest free index (a script that needs
// its own port uses base port + index), then runs the commands in config `worktree.afterNew`. `rm` runs
// `worktree.beforeRm` first. Hooks run inside the worktree with GLOOP_WORKTREE and GLOOP_WORKTREE_INDEX set.
// Exit: 0 · 1 refused or a hook failed · 2 usage error.
// Prevents: runs sharing a port or an env file by accident; worktrees with multi-GB build output left behind.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fail, git, loadConfig, mainRoot, parseArgs, readJson, repoRoot, tryGit } from "./lib.mjs";

const USAGE = "usage: node tools/gloop/worktree.mjs new <name> [--base <ref>] | rm <name> [--force] | list [--json] | index | prepare";
const argv = process.argv.slice(2);
const command = argv[0];
if (!["new", "rm", "list", "index", "prepare"].includes(command)) fail(USAGE);
const args = parseArgs(argv.slice(1), { new: { "--base": "value" }, rm: { "--force": "bool" }, list: { "--json": "bool" }, index: {}, prepare: {} }[command], USAGE);

const main = mainRoot();
const config = loadConfig(main);
const integration = (config.branches && config.branches.integration) || "dev";
const home = join(main, ".gloop", "worktrees");
const indexOf = (dir) => readJson(join(dir, ".gloop", "worktree.json"), { index: null }).index;

// Working directories of every running process (one lsof call; /proc on Linux). null when they cannot be read.
function processDirs() {
  const out = [];
  if (existsSync("/proc/self/cwd")) {
    for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) { const r = spawnSync("readlink", [`/proc/${pid}/cwd`], { encoding: "utf8" }); if (r.status === 0) out.push({ pid: Number(pid), cwd: r.stdout.trim() }); }
    return out.length ? out : null;
  }
  const r = spawnSync("lsof", ["-a", "-d", "cwd", "-Fpn"], { encoding: "utf8", timeout: 20000 });
  if (r.error || !r.stdout) return null;   // lsof exits 1 when it could not read every process; its output still counts
  let pid = null;
  for (const l of r.stdout.split("\n")) { if (l.startsWith("p")) pid = Number(l.slice(1)); else if (l.startsWith("n") && pid) out.push({ pid, cwd: l.slice(1) }); }
  return out.some((d) => d.pid === process.pid) ? out : null;   // a listing without this very process is not a listing
}
// Run records (written by the features piece) whose last phase is still open: {branch, worktree, id}.
// null when a record is there but cannot be read.
function openRuns() {
  const out = [];
  let ids = [];
  try { ids = readdirSync(join(main, ".gloop", "runs")); } catch { return out; }   // no run records
  for (const id of ids) {
    const file = join(main, ".gloop", "runs", id, "record.json");
    if (!existsSync(file)) continue;
    let rec = null;
    try { rec = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
    if (!rec || typeof rec !== "object" || !Array.isArray(rec.phases)) return null;
    const last = rec.phases[rec.phases.length - 1];
    if (last && !last.endedAt) out.push({ id, branch: rec.branch || null, worktree: rec.worktree || null });
  }
  return out;
}
// Why a worktree is somebody's and must be kept, or null when it is nobody's. Whatever cannot be checked counts
// as a reason to keep: `rm` and `doctor --resume --clean` remove only what is known to be unused.
function keepReason(w, dirs, runs) {
  if (!w.present) return null;
  if (runs === null) return "a run record could not be read, so it is not known whether a feature is using it";
  const same = (a, b) => a === b || a === `/private${b}` || `/private${a}` === b;
  const run = runs.find((r) => (r.branch && r.branch === w.branch) || (r.worktree && same(r.worktree, w.path)));
  if (run) return `feature ${run.id} has an open phase in its run record`;
  if (dirs === null) return "the running processes could not be listed, so it is not known whether one is working inside it";
  const mine = new Set([process.pid, process.ppid]);
  const inside = dirs.find((d) => !mine.has(d.pid) && (same(d.cwd, w.path) || d.cwd.startsWith(`${w.path}/`) || d.cwd.startsWith(`/private${w.path}/`)));
  if (inside) return `a running process (pid ${inside.pid}) is working inside it`;
  if (!w.branch) return null;   // detached: no branch whose history says whether it was used
  const commits = tryGit(["reflog", "show", "--format=%H", w.branch], { cwd: main });
  if (!commits.ok) return "the history of its branch could not be read";
  if (commits.out.split("\n").filter(Boolean).length > 1) return null;   // it has commits of its own: merged-and-clean decides
  let created = NaN;
  try { created = Date.parse(JSON.parse(readFileSync(join(w.path, ".gloop", "worktree.json"), "utf8")).created || ""); } catch { /* no record of its age */ }
  if (Number.isNaN(created)) return "it has no commit yet and its age is not recorded";
  if (Date.now() - created < 24 * 3600000) return "new and unused (created less than a day ago, no commit yet)";
  return null;
}

function worktrees() {
  const out = [];
  let cur = null;
  for (const line of git(["worktree", "list", "--porcelain"], { cwd: main }).split("\n")) {
    if (line.startsWith("worktree ")) { cur = { path: line.slice(9), branch: null, prunable: false }; out.push(cur); }
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace("refs/heads/", "");
    else if (line.startsWith("prunable")) cur.prunable = true;
  }
  const dirs = out.length > 1 ? processDirs() : [];
  const runs = openRuns();
  return out.slice(1).map((w0) => {
    const w = { ...w0, present: existsSync(w0.path) };
    w.keep = keepReason(w, dirs, runs);
    return w;
  }).map((w) => {
    const present = w.present;
    const dirty = present ? git(["status", "--porcelain"], { cwd: w.path }) !== "" : false;
    const merged = w.branch ? tryGit(["merge-base", "--is-ancestor", w.branch, integration], { cwd: main }).ok : false;
    return { ...w, name: w.path.startsWith(`${home}/`) ? w.path.slice(home.length + 1) : null, present, dirty, merged, index: present ? indexOf(w.path) : null };
  });
}
function link(dir) {
  for (const rel of new Set(["gloop.local.json", ...((config.worktree && config.worktree.link) || [])])) {
    if (typeof rel !== "string" || rel.startsWith("/") || rel.split("/").includes("..")) fail(`worktree.link: ${JSON.stringify(rel)} is not a path inside the project`, 1);
    if (!existsSync(join(main, rel)) || existsSync(join(dir, rel))) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    symlinkSync(join(main, rel), join(dir, rel));
    console.log(`  linked ${rel}`);
  }
}
function hooks(list, dir, index) {
  for (const cmd of list || []) {
    console.log(`  hook: ${cmd}`);
    const r = spawnSync("bash", ["-c", cmd], { cwd: dir, stdio: "inherit", env: { ...process.env, GLOOP_WORKTREE: dir, GLOOP_WORKTREE_INDEX: String(index) } });
    if (r.status !== 0) fail(`worktree hook failed (exit ${r.status}): ${cmd}`, 1);
  }
}

if (command === "prepare") {
  if (args._.length) fail(USAGE);
  const dir = repoRoot();
  if (dir === main) { console.log("this is the main checkout; nothing to prepare"); process.exit(0); }
  link(dir);
  hooks(config.worktree && config.worktree.afterNew, dir, indexOf(dir) ?? 0);
  console.log(`prepared ${dir}`);
} else if (command === "index") {
  if (args._.length) fail(USAGE);
  console.log(repoRoot() === main ? 0 : indexOf(repoRoot()) ?? 0);
} else if (command === "list") {
  if (args._.length) fail(USAGE);
  const all = worktrees();
  if (args.json) console.log(JSON.stringify(all, null, 2));
  else {
    for (const w of all) console.log(`${w.name || w.path}  path ${w.path}  branch ${w.branch || "(detached)"}  ${!w.present ? "MISSING (git worktree prune)" : w.dirty ? "uncommitted changes" : "clean"}  ${w.merged ? `merged into ${integration}` : "not merged"}${w.keep ? `  KEPT: ${w.keep}` : ""}`);
    console.log(`${all.length} worktree(s) besides the main checkout`);
  }
} else {
  const name = args._[0];
  if (args._.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) fail(`a worktree name is letters, digits, '.', '_' or '-'\n${USAGE}`);
  const dir = join(home, name);
  if (command === "new") {
    if (existsSync(dir)) fail(`worktree ${name} already exists at ${dir}`, 1);
    const base = args.base || integration;
    if (!tryGit(["rev-parse", "--verify", "-q", `${base}^{commit}`], { cwd: main }).ok) fail(`base ${base} is not a commit (the integration branch needs at least one commit)`, 1);
    mkdirSync(home, { recursive: true });
    const add = tryGit(["worktree", "add", "-b", name, dir, base], { cwd: main });
    if (!add.ok) fail(`git worktree add failed: ${add.err}`, 1);
    const used = new Set(worktrees().map((w) => w.index));
    let index = 1;
    while (used.has(index)) index += 1;
    mkdirSync(join(dir, ".gloop"), { recursive: true });
    writeFileSync(join(dir, ".gloop", "worktree.json"), `${JSON.stringify({ name, index, base, created: new Date().toISOString() }, null, 2)}\n`);
    link(dir);
    hooks(config.worktree && config.worktree.afterNew, dir, index);
    console.log(`worktree ${name} ready: ${dir} (branch ${name} from ${base}, index ${index})`);
  } else {
    const w = worktrees().find((x) => x.path === dir || x.name === name);
    if (!w) fail(`no worktree named ${name}; see: node tools/gloop/worktree.mjs list`, 1);
    if (!args.force && w.present && w.dirty) fail(`worktree ${name} has uncommitted changes; commit them or use --force`, 1);
    if (!args.force && w.keep) fail(`worktree ${name} is kept: ${w.keep}. If it is yours and you are done with it, use --force.`, 1);
    if (!args.force && !w.merged) fail(`branch ${w.branch} is not merged into ${integration}; merge it or use --force`, 1);
    if (w.present) hooks(config.worktree && config.worktree.beforeRm, w.path, w.index ?? 0);
    const rm = tryGit(["worktree", "remove", "--force", w.path], { cwd: main });
    if (!rm.ok) fail(`git worktree remove failed: ${rm.err}`, 1);
    if (w.branch && w.merged) tryGit(["branch", "-d", w.branch], { cwd: main });
    console.log(`worktree ${name} removed${w.branch && w.merged ? `; branch ${w.branch} deleted (merged)` : `; branch ${w.branch} kept (not merged)`}`);
  }
}
