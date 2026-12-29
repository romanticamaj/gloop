// gloop-engine
// Shared helpers for the engine scripts in tools/gloop/: flag parsing that rejects unknown flags,
// git helpers, the tree hash, the path-rule matcher, the gate planner, the fix-commit rule, the go check
// (verifyGo) and the read-only list for owner-step verify commands. Other pieces import from here; they do
// not keep copies.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

// Gate levels, cheapest first. fast: seconds to a few minutes, no device. heavy: slow or takes a heavy-build lock,
// still no simulator or emulator (a headless browser run, a container). device: needs a simulator or emulator.
export const LEVELS = ["fast", "heavy", "device"];

export function fail(message, code = 2) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

// spec: { "--all": "bool", "--base": "value", "--gate": "list" }. Everything after `--` goes to `rest`.
// "list" takes one or more values up to the next flag and may be repeated. Unknown flags exit 2.
export function parseArgs(argv, spec, usage) {
  const out = { _: [], rest: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") { out.rest = argv.slice(i + 1); break; }
    if (!a.startsWith("-")) { out._.push(a); continue; }
    const kind = spec[a];
    if (!kind) fail(`unknown flag ${a}\n${usage}`);
    const key = a.replace(/^--/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (kind === "bool") { out[key] = true; continue; }
    if (kind === "value") {
      if (i + 1 >= argv.length || argv[i + 1] === "--") fail(`flag ${a} needs a value\n${usage}`);
      out[key] = argv[i += 1];
      continue;
    }
    out[key] = out[key] || [];
    const before = out[key].length;
    while (i + 1 < argv.length && !argv[i + 1].startsWith("-")) out[key].push(argv[i += 1]);
    if (out[key].length === before) fail(`flag ${a} needs at least one value\n${usage}`);
  }
  return out;
}

export function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
}
export function tryGit(args, opts = {}) {
  const r = spawnSync("git", args, { encoding: "utf8", ...opts });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

// The checkout this command runs in (a worktree has its own root).
export function repoRoot(cwd = process.cwd()) {
  const r = tryGit(["rev-parse", "--show-toplevel"], { cwd });
  if (!r.ok) fail("not inside a git repository (run from the project root)");
  return r.out;
}
// The main checkout. Stamps, run records and gloop.local.json live here so every worktree sees them.
export function mainRoot(cwd = process.cwd()) {
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd });
  return dirname(common);
}

export function readJson(path, fallback) {
  if (!existsSync(path)) {
    if (fallback !== undefined) return fallback;
    fail(`missing ${path}`);
  }
  try { return JSON.parse(readFileSync(path, "utf8")); } catch (e) { return fail(`${path} is not valid JSON: ${e.message}`); }
}
export const loadConfig = (root) => readJson(join(root, "gloop.config.json"), {});
export const loadLocal = (root) => readJson(join(mainRoot(root), "gloop.local.json"), {});

// Hash of exactly what is on disk: tracked and untracked files, minus ignored ones. Does not touch the real index.
export function treeHash(root) {
  const dir = mkdtempSync(join(tmpdir(), "gloop-index-"));
  const index = join(dir, "index");
  try {
    // Starts from an empty index on purpose: every file is hashed from its content. Reusing the real index
    // would trust its cached timestamps and can miss an edit made in the same second as the last commit.
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(["add", "-A"], { cwd: root, env });
    return git(["write-tree"], { cwd: root, env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export const treeOfRef = (root, ref) => git(["rev-parse", `${ref}^{tree}`], { cwd: root });

// Skills that a coding agent or a skills installer put into the project (`npx skills add`, a project-scope
// plugin or extension). They are someone else's files: the project's own checks do not read them.
export const VENDORED = /^\.(?:agents|claude|codex|gemini|cursor|opencode|windsurf)\/(?:skills|plugins|extensions)\/(?!gloop-milestone\/)/;
export const isVendored = (path) => VENDORED.test(path) || path === "skills-lock.json";
// The project's files that exist and are not ignored (tracked or not yet added).
export function listFiles(root) {
  return git(["ls-files", "-co", "--exclude-standard"], { cwd: root }).split("\n").filter((f) => f && !isVendored(f) && existsSync(join(root, f)));
}

// `**` crosses directories, `*` and `?` do not. A pattern without a slash matches at the top level only.
export function globToRegex(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
const globCache = new Map();
// Argument order: (glob, path).
export function matchGlob(glob, path) {
  if (!globCache.has(glob)) globCache.set(glob, globToRegex(glob));
  return globCache.get(glob).test(path);
}
export const matchAny = (path, globs) => (globs || []).some((g) => matchGlob(g, path));

export function loadGates(root) {
  const doc = readJson(join(root, "gates.json"));
  const errors = validateGates(doc);
  if (errors.length) fail(`gates.json is not consistent:\n  ${errors.join("\n  ")}`);
  return doc;
}
export function validateGates(doc) {
  const errors = [];
  const gates = doc.gates && typeof doc.gates === "object" ? doc.gates : null;
  if (!gates) return ["gates: must be an object of gate definitions"];
  for (const [name, g] of Object.entries(gates)) {
    if (!/^[a-z0-9][a-z0-9:_-]*$/.test(name)) errors.push(`gate ${name}: name must be lowercase letters, digits, ':', '_' or '-'`);
    if (typeof g.cmd !== "string" || !g.cmd.trim()) errors.push(`gate ${name}: cmd must be a non-empty string`);
    else if (/(^|[^|])\|([^|]|$)/.test(g.cmd) && !g.cmd.includes("pipefail")) errors.push(`gate ${name}: cmd pipes its output, which hides the exit code; put the pipeline in a script with pipefail`);
    if (!LEVELS.includes(g.level)) errors.push(`gate ${name}: level must be one of ${LEVELS.join(", ")}`);
    if (g.locks !== undefined && !(Array.isArray(g.locks) && g.locks.every((l) => /^[a-z0-9][a-z0-9-]*$/.test(l)))) errors.push(`gate ${name}: locks must be an array of lowercase names`);
    if (g.platform !== undefined && !["any", "macos"].includes(g.platform)) errors.push(`gate ${name}: platform must be "any" or "macos"`);
    if (g.last !== undefined && typeof g.last !== "boolean") errors.push(`gate ${name}: last must be true or false`);
    if (g.when !== undefined && !(typeof g.when === "string" && g.when.trim())) errors.push(`gate ${name}: when must be a command (exit 0: run the gate · exit 1: what it tests on is not there)`);
    if (g.when !== undefined && g.last === true) errors.push(`gate ${name}: a last gate has no when`);
    for (const k of ["stallSec", "maxSec", "lockWaitSec"]) if (g[k] !== undefined && !(Number.isInteger(g[k]) && g[k] > 0)) errors.push(`gate ${name}: ${k} must be a positive integer`);
  }
  if (!Array.isArray(doc.paths)) errors.push("paths: must be an array");
  for (const [i, rule] of (Array.isArray(doc.paths) ? doc.paths : []).entries()) {
    if (typeof rule.match !== "string" || !rule.match) errors.push(`paths[${i}]: match must be a non-empty string`);
    if (!Array.isArray(rule.gates)) errors.push(`paths[${i}]: gates must be an array`);
    else for (const g of rule.gates) if (!gates[g]) errors.push(`paths[${i}] (${rule.match}): gate ${g} is not defined`);
  }
  if (!Array.isArray(doc.always)) errors.push("always: must be an array");
  else for (const g of doc.always) if (!gates[g]) errors.push(`always: gate ${g} is not defined`);
  if (doc.unknown !== "all") errors.push('unknown: must be "all" (a path no rule matches selects every gate)');
  return errors;
}

// Which gates a set of changed paths selects, and why. `changed === null` means everything.
export function planGates(doc, changed) {
  const why = new Map();
  const add = (gate, reason) => { if (!why.has(gate)) why.set(gate, []); if (!why.get(gate).includes(reason)) why.get(gate).push(reason); };
  const unknown = [];
  if (changed === null) for (const g of Object.keys(doc.gates)) add(g, "all gates requested");
  else {
    for (const g of doc.always) add(g, "always");
    for (const path of changed) {
      const rules = doc.paths.filter((r) => matchGlob(r.match, path));
      // A rule in gates.json always applies. Only where none does is an installed skill left out of "no rule
      // matches, so run everything": it is not the project's code. The gates that always run still run.
      if (!rules.length && !isVendored(path)) unknown.push(path);
      for (const r of rules) for (const g of r.gates) add(g, `${path} matches ${r.match}`);
    }
    if (unknown.length) for (const g of Object.keys(doc.gates)) add(g, `no path rule matches ${unknown[0]}${unknown.length > 1 ? ` (+${unknown.length - 1} more)` : ""}`);
  }
  // Keep the order of gates.json so runs are predictable.
  const gates = Object.keys(doc.gates).filter((g) => why.has(g)).map((name) => ({ name, why: why.get(name) }));
  return { gates, unknown };
}

// True when every path is covered by a rule and no rule selects a gate (for example docs/** or ops/**).
export function selectsNoGates(doc, paths) {
  return paths.every((p) => {
    const rules = doc.paths.filter((r) => matchGlob(r.match, p));
    return rules.length > 0 && rules.every((r) => r.gates.length === 0);
  });
}

export const isInertPath = (doc, path) => selectsNoGates(doc, [path]);

export function integrationBase(root, config) {
  const branch = (config.branches && config.branches.integration) || "dev";
  for (const ref of [`origin/${branch}`, branch]) {
    const r = tryGit(["merge-base", "HEAD", ref], { cwd: root });
    if (r.ok && r.out) return { ref, base: r.out };
  }
  return null;
}

// The commit a change "since <ref>" is measured from: where `head` left <ref>, so that what only <ref> gained since
// then (a branch that is behind) is not counted as this branch's change. No common history → <ref> itself.
export function changeBase(root, ref, head = "HEAD") {
  const r = tryGit(["merge-base", head, ref], { cwd: root });
  if (r.ok && r.out) return r.out.trim();
  const own = tryGit(["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd: root });
  return own.ok ? own.out.trim() : ref;
}

// Paths that differ between `base` and the files on disk (committed, staged, unstaged and untracked).
export function changedPaths(root, base) {
  const diff = git(["diff", "--name-only", "--no-renames", base], { cwd: root }).split("\n");
  const untracked = git(["ls-files", "--others", "--exclude-standard"], { cwd: root }).split("\n");
  return [...new Set([...diff, ...untracked].filter(Boolean))].sort();
}

export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ── identifiers that end up in paths, labels and container names ─────────────────────────────────────────
export const SLUG_RE = /^[a-z][a-z0-9-]{0,62}$/;
export const validSlug = (s) => typeof s === "string" && SLUG_RE.test(s);
// Config keys that still hold the placeholder the installer wrote (gloop.config.json `placeholders`).
export const placeholderKeys = (config) => Object.entries((config && config.placeholders) || {}).filter(([, v]) => v === true).map(([k]) => k);

// ── the fix-commit rule (one matcher: commit-check.mjs and the release check both use it) ─────────────────
export const TRAILERS = ["Feature", "Stamp", "No-Test-Reason", "Covers-Fix"];
export const TEST_PATTERNS = ["**/*.test.*", "**/*.spec.*", "**/*Test.*", "**/*Tests.*", "**/test/**", "**/tests/**", "**/*Tests/**", "**/androidTest/**"];
export const testPatterns = (config) => (config && config.tests && Array.isArray(config.tests.patterns) ? config.tests.patterns : TEST_PATTERNS);
// `fix: …`, `fix(scope)!: …` and a bare `fix …` are fixes. `Revert "fix…"` starts with Revert and is not.
export const isFixSubject = (subject) => /^fix(\([^)]*\))?!?:|^fix\b/i.test(String(subject || "").trim());
export const hasNoTestReason = (message) => /^No-Test-Reason:[ \t]*\S/im.test(String(message || ""));
export const featureOf = (message) => { const m = String(message || "").match(/^Feature:[ \t]*(\S+)/im); return m ? m[1] : null; };
// commits: [{sha, subject, body, files}] oldest first → the fix commits that neither touch a test nor say why.
// Fine: a test file among its files · a `No-Test-Reason: <why>` trailer · only inert files (inert(path) is true
// for all) · a later commit that touches a test and carries `Covers-Fix: <sha prefix>` (a pushed message cannot be changed).
export function untestedFixes(commits, { testPatterns: patterns = TEST_PATTERNS, inert = () => false } = {}) {
  const isTest = (f) => matchAny(f, patterns);
  const covered = [];
  commits.forEach((c, i) => {
    if (!(c.files || []).some(isTest)) return;
    for (const m of String(c.body || "").matchAll(/^Covers-Fix:[ \t]*([0-9a-f]{7,40})\b/gim)) covered.push({ prefix: m[1].toLowerCase(), at: i });
  });
  return commits.filter((c, i) => isFixSubject(c.subject)
    && !(c.files || []).some(isTest)
    && !hasNoTestReason(c.body)
    && !((c.files || []).length > 0 && c.files.every((f) => inert(f)))
    && !covered.some((x) => x.at > i && String(c.sha).toLowerCase().startsWith(x.prefix)));
}

// ── consent: was this process started by go.mjs for exactly this command? ─────────────────────────────────
// go.mjs logs a START entry (no `exit`) with `sums` before it starts the command and hands the child
// GLOOP_GO_ID. The logged `cmd` is redacted, so the command line is compared through `sums`: one hash per
// word i of the command, over [basename(word i), ...the words after it], salted with the id.
export function goSums(id, argv, key = process.env.GLOOP_GO_KEY || "") {
  return argv.map((w, i) => createHmac("sha256", String(key)).update(`${id}\0${JSON.stringify([basename(String(w)), ...argv.slice(i + 1)])}`).digest("hex"));
}
// The pids above this process, nearest first.
function ancestors() {
  const out = [];
  let pid = process.pid;
  for (let n = 0; n < 40 && pid > 1; n += 1) {
    const r = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" });
    const parent = Number(String(r.stdout || "").trim());
    if (!Number.isInteger(parent) || parent <= 0 || parent === pid) break;
    out.push(parent);
    pid = parent;
  }
  return out;
}
// → {ok, why}. Passes only when `id` is the LAST line of ops/go-log.jsonl, that line is still open, carries
// the owner's words, was written for this script with exactly these arguments, and the go.mjs that wrote it is
// still running as a parent of this process (so an entry left open by a killed go.mjs cannot be used again).
// The sums in the log are keyed with GLOOP_GO_KEY, which go.mjs hands to its command and never writes down,
// so the log does not let anyone test guesses for an argument it shows as ***.
// It keeps a script from running by mistake. A process that writes a matching line into the log and sets the
// variables gets through: the log is a file the agent can write. The real consent is the permission prompt.
export function verifyGo(root, { script, args, id = process.env.GLOOP_GO_ID, key = process.env.GLOOP_GO_KEY }) {
  const how = `run it as: node tools/gloop/go.mjs --go "<the owner's words>" --what "<action>" -- <this command>`;
  if (!id) return { ok: false, why: `GLOOP_GO_ID is not set: this command was not started by tools/gloop/go.mjs; ${how}` };
  let last = null;
  try { last = JSON.parse(readFileSync(join(root, "ops", "go-log.jsonl"), "utf8").split("\n").filter((l) => l.trim()).at(-1)); } catch { /* missing or broken */ }
  if (!last || typeof last !== "object") return { ok: false, why: "ops/go-log.jsonl has no readable last entry" };
  if (last.id !== id) return { ok: false, why: "GLOOP_GO_ID is not the last entry of ops/go-log.jsonl" };
  if ("exit" in last) return { ok: false, why: "that go has already finished: one go covers one run" };
  if (typeof last.go !== "string" || !last.go.trim()) return { ok: false, why: "the log entry carries no go" };
  if (!key) return { ok: false, why: `GLOOP_GO_KEY is not set: this command was not started by tools/gloop/go.mjs; ${how}` };
  const want = goSums(id, [script, ...args.map(String)], key)[0];
  if (!Array.isArray(last.sums) || !last.sums.includes(want)) return { ok: false, why: `the go was given for another command line (logged: ${Array.isArray(last.cmd) ? last.cmd.join(" ") : "none"})` };
  if (!Number.isInteger(last.pid) || !ancestors().includes(last.pid)) return { ok: false, why: `the go.mjs that wrote that entry is not running as a parent of this command, so the go cannot be used (again); ${how}` };
  return { ok: true, why: `go ${id}: ${last.what ?? ""}` };
}

// ── piece `tools`: the check command doctor may run ──────────────────────────────────────────────────────
// Read-only by shape: a program name and one version or help flag, nothing in between. A word in between could
// be a file for the program to run (`bash x --version`, `node script.js --version`), so the few checks that
// need a subcommand are listed here whole. doctor runs a check without a shell, from an empty directory.
const TOOL_CHECK_AS_IS = ["xcode-select -p", "xcrun simctl help", "xcrun xcodebuild -version", "docker context ls", "docker compose version", "docker buildx version"];
const TOOL_CHECK_FLAGS = ["--version", "-version", "version", "-v", "-V", "--help"];
export function toolCheckArgv(check) {
  if (typeof check !== "string" || !check.trim()) return { problem: "empty check" };
  const argv = check.trim().split(/\s+/);
  if (TOOL_CHECK_AS_IS.includes(argv.join(" "))) return { argv };
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(argv[0])) return { problem: "the program is a plain name (no path)" };
  if (argv.length !== 2 || !TOOL_CHECK_FLAGS.includes(argv[1])) return { problem: `a tool check is the program and one of ${TOOL_CHECK_FLAGS.join(", ")}, with nothing in between (or one of: ${TOOL_CHECK_AS_IS.join(" · ")})` };
  return { argv };
}

// ── gloop.local.json value shapes (doctor validates; names only are ever printed) ─────────────────────
export const LOCAL_SHAPES = ["string", "host", "port", "path", "list", "endpoint"];
// Keys of gloop.local.json that only the owner writes, by hand: the guard reads them as policy, so the installer's
// `set --local` refuses them and no agent edit may change them. Until the owner has written one it is a pending
// owner step, not something a session can fix.
// Machine keys that are a decision of the owner: which database host counts as local, and whether tests may
// put a build on a real phone (and over which app). The installer does not set them and the guard refuses an
// edit that changes them (the same list is in guard.mjs, which imports nothing).
export const OWNER_LOCAL_KEYS = ["dockerHost", "iosDevice", "iosDeviceReplaceApp", "androidDevice", "androidDeviceReplaceApp"];
export function shapeProblem(shape, value) {
  const text = typeof value === "string";
  if (shape === "host") return text && /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^[0-9a-fA-F:]+$/.test(value) ? null : "must be a host name or an IP address (no scheme such as ssh://, no user@, no port, no slash)";
  if (shape === "port") return Number.isInteger(value) && value >= 1024 && value <= 65535 ? null : "must be a whole number from 1024 to 65535 (not a string)";
  if (shape === "path") return text && (value.startsWith("/") || value.startsWith("~/")) && !/[\n\r]/.test(value) ? null : "must be an absolute path or start with ~/";
  if (shape === "list") return Array.isArray(value) && value.length > 0 && value.every((x) => typeof x === "string" && x) ? null : 'must be a JSON array of non-empty strings, for example ["ssh://host"]';
  if (shape === "endpoint") return text && /^[a-z][a-z0-9+.-]*:\/\/\S+$/.test(value) ? null : "must look like scheme://address";
  return text || typeof value === "number" || typeof value === "boolean" ? null : "must be a string, a number or true/false";
}

// ── owner-step verify commands ──────────────────────────────────────────────────────────────────────────
// A verify command is text in a tracked file, so it is only ever run without a shell, and only when it is one
// of a short list of read-only forms with arguments from per-command allow-lists. verifyArgv returns {argv}
// or {problem}. Engine scripts are allowed as script + leading-words pairs that pieces declare (`readOnly`).
const VERIFY_BANNED = /[;|&$`<>()\n\r\\]/;
const NEVER_IN_VERIFY = new Set(["--", "--go", "--clean", "--kill", "--allocate", "--force", "--fix", "--write", "--verify", "--apply"]);
export const CORE_READ_ONLY = ["stamp.mjs verify", "stamp.mjs tree", "conf.mjs get", "conf.mjs final", "setup.mjs list", "worktree.mjs list", "doctor.mjs", "check.mjs --plan"];
const REF = /^[A-Za-z0-9_@][A-Za-z0-9._/@^{}~-]*$/;
const PLAIN = /^[A-Za-z0-9_.@*][A-Za-z0-9._/@*:+,=-]*$/;
const flagName = (x) => x.split("=")[0];
// {flags: allowed flag names, values: flags whose value is the next word, pos: test for positionals, max: positional count}
const only = (a, { flags = [], values = [], pos = PLAIN, max = 99, min = 0 }) => {
  let n = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    if (x.startsWith("-") && x !== "-") {
      if (values.includes(x)) { if (i + 1 >= a.length || !PLAIN.test(a[i + 1])) return false; i += 1; continue; }
      if (!flags.includes(flagName(x))) return false;
      if (x.includes("=") && !PLAIN.test(x.slice(x.indexOf("=") + 1))) return false;
      continue;
    }
    n += 1;
    if (!pos.test(x)) return false;
  }
  return n >= min && n <= max;
};
const GIT_READ = {
  remote: (a) => (a[0] === "get-url" && a.length === 2 && /^[A-Za-z0-9._-]+$/.test(a[1])) || (a.length === 1 && a[0] === "-v"),
  config: (a) => only(a, { flags: ["--get", "--local", "--global"], pos: /^[A-Za-z0-9][A-Za-z0-9.-]*$/, max: 1, min: 1 }),
  "rev-parse": (a) => only(a, { flags: ["--verify", "-q", "--quiet", "--abbrev-ref", "--short", "--show-toplevel", "--is-inside-work-tree", "--symbolic-full-name", "--git-dir", "--git-common-dir", "--path-format"], pos: REF }),
  status: (a) => only(a, { flags: ["--porcelain", "--short", "-s", "-b", "--branch", "--untracked-files", "-z"], max: 0 }),
  "ls-files": (a) => only(a, { flags: ["--error-unmatch", "-c", "--cached", "-o", "--others", "-m", "--modified", "-d", "--deleted", "--exclude-standard"] }),
  // No URL and no --upload-pack/--exec (they run a program): a remote NAME and a short list of flags only.
  "ls-remote": (a) => only(a, { flags: ["--heads", "--tags", "--exit-code", "-q", "--quiet", "--refs"], pos: /^[A-Za-z0-9_][A-Za-z0-9._*/-]*$/, min: 1 }) && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(a.find((x) => !x.startsWith("-"))),
  describe: (a) => only(a, { flags: ["--tags", "--always", "--abbrev", "--dirty", "--exact-match", "--long", "--all"], pos: REF }),
  "show-ref": (a) => only(a, { flags: ["--verify", "-q", "--quiet", "--heads", "--tags", "--head", "-s", "--hash"], pos: REF }),
  log: (a) => only(a.filter((x) => !/^-\d+$/.test(x)), { flags: ["--oneline", "--format", "--pretty", "--no-merges", "--max-count", "--first-parent", "--name-only"], values: ["-n"], pos: REF }),
  branch: (a) => a.every((x) => ["--list", "--show-current", "-a", "-r", "-l"].includes(x)),
  tag: (a) => a.length >= 1 && ["-l", "--list"].includes(a[0]) && a.slice(1).every((x) => PLAIN.test(x)),
};
const GH_LIST = { flags: ["--paginate", "--web=false"], values: ["--repo", "-R", "--json", "--jq", "-q", "--limit", "-L", "--state", "--branch", "--hostname", "--env", "--workflow"] };
const GH_READ = [["auth", "status"], ["repo", "view"], ["secret", "list"], ["variable", "list"], ["run", "list"], ["pr", "list"], ["pr", "view"], ["release", "list"], ["release", "view"]];
// Each form is matched whole: what may follow it is listed here and nowhere else. No flag that names another
// endpoint, profile, config file or directory (--project-ref, --db-url, --workdir, --cwd, --config, --token, -H, -s).
const NOTHING = { max: 0 };
const SUPABASE_LIST = { flags: ["--linked", "--local", "--output"], values: ["-o", "--output"], max: 0 };
const OTHER_READ = [
  [["xcrun", "simctl", "list"], { flags: ["-j", "--json"], pos: /^(?:devices|devicetypes|runtimes|pairs|available)$/, max: 2 }],
  [["adb", "devices"], { flags: ["-l"], max: 0 }],
  [["xcodebuild", "-version"], NOTHING], [["xcode-select", "-p"], NOTHING], [["java", "-version"], NOTHING],
  [["supabase", "projects", "list"], SUPABASE_LIST], [["supabase", "functions", "list"], SUPABASE_LIST], [["supabase", "migration", "list"], SUPABASE_LIST], [["supabase", "secrets", "list"], SUPABASE_LIST],
  [["vercel", "whoami"], NOTHING], [["wrangler", "whoami"], NOTHING], [["fastlane", "--version"], NOTHING],
];
const DOCKER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const DOCKER_READ = [
  [["ps"], { flags: ["-a", "--all", "-q", "--quiet", "--no-trunc", "-l", "--latest", "-s", "--size", "--filter", "--format", "--last"], values: ["--filter", "-f", "--format", "-n", "--last"], max: 0 }],
  [["images"], { flags: ["-a", "--all", "-q", "--quiet", "--no-trunc", "--digests", "--filter", "--format"], values: ["--filter", "-f", "--format"], max: 1 }],
  [["inspect"], { flags: ["-s", "--size", "--format", "--type"], values: ["--format", "-f", "--type"], min: 1 }],
  [["version"], { flags: ["--format"], values: ["--format", "-f"], max: 0 }],
  [["info"], { flags: ["--format"], values: ["--format", "-f"], max: 0 }],
  [["context", "ls"], { flags: ["-q", "--quiet", "--format"], values: ["--format"], max: 0 }],
  [["context", "inspect"], { flags: ["--format"], values: ["--format", "-f"], pos: DOCKER_NAME, max: 1 }],
];
const formOk = (forms, words) => forms.some(([form, rest]) => form.every((w, i) => words[i] === w) && only(words.slice(form.length), rest));
export const VERIFY_FORMS = "git (remote get-url <name>, config <key>, rev-parse, status, ls-files, ls-remote <remote name> with --heads/--tags/--exit-code/-q/--refs, log, branch --list, tag -l, describe, show-ref; never -C or -c) · gh (auth status, repo view, api <path> with only --jq and --paginate, secret/variable/run/pr/release list or view) · test · ls · grep on files (not recursive) · node tools/gloop/<script>.mjs or bash tools/gloop/<script>.sh for a script + first words an installed piece declares as readOnly (never with --, --go, --write, --clean, --kill, --allocate, --force, --fix, --apply, --verify) · xcrun simctl list [devices|devicetypes|runtimes|pairs] [available] [-j] · adb devices [-l] · xcodebuild -version · xcode-select -p · java -version · docker [--context <name>] ps|images|inspect <name>|version|info|context ls|context inspect <name> with their listing flags (--all, --quiet, --filter, --format; never -H, --host or --config) · supabase projects|functions|migration|secrets list [--linked|--local] [-o <format>] · vercel whoami · wrangler whoami · fastlane --version; each of these exactly, with nothing else after it";

export function splitArgv(text) {
  const out = [];
  let cur = "";
  let has = false;
  let quote = null;
  for (const c of text) {
    if (quote) { if (c === quote) quote = null; else cur += c; continue; }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (/\s/.test(c)) { if (has || cur) out.push(cur); cur = ""; has = false; continue; }
    cur += c;
  }
  if (quote) return null;
  if (has || cur) out.push(cur);
  return out;
}
// The readOnly pairs of every installed piece (engine.lock.json), plus core's own.
export function readOnlyPairs(root) {
  const lock = readJson(join(root, "tools", "gloop", "engine.lock.json"), { pieces: {} });
  const out = [...CORE_READ_ONLY];
  for (const info of Object.values(lock.pieces || {})) for (const p of Array.isArray(info.readOnly) ? info.readOnly : []) if (typeof p === "string") out.push(p);
  return [...new Set(out)];
}
export function verifyArgv(command, { pairs = CORE_READ_ONLY } = {}) {
  if (typeof command !== "string" || !command.trim()) return { problem: "empty command" };
  const banned = command.match(VERIFY_BANNED);
  if (banned) return { problem: `contains ${JSON.stringify(banned[0])}; a verify command is one program with plain arguments (no ; | & $ \` < > ( ) or backslash), run without a shell` };
  let argv = splitArgv(command);
  if (!argv || !argv.length) return { problem: "unbalanced quotes" };
  const [prog, ...a] = argv;
  let ok = false;
  if (prog === "test" || prog === "ls") ok = true;
  else if (prog === "grep") ok = !a.some((x) => /^-[A-Za-z]*[rR]/.test(x) || x.startsWith("--recursive")) && a.filter((x) => !x.startsWith("-")).length >= 2;
  else if (prog === "git") {
    const rule = GIT_READ[a[0]];   // a[0] must be the subcommand: -C, -c, --git-dir and the like are refused
    ok = Boolean(rule) && rule(a.slice(1));
    // Run with settings that keep a repository's own config from starting a program.
    if (ok) argv = ["git", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit", ...a];
  } else if (prog === "gh") {
    if (a[0] === "api") ok = only(a.slice(1), { flags: ["--paginate"], values: ["--jq", "-q"], pos: /^\/?[A-Za-z0-9._{}][A-Za-z0-9._/{}:-]*$/, max: 1, min: 1 });
    else ok = GH_READ.some((f) => f.every((w, i) => a[i] === w)) && only(a.slice(2), GH_LIST);
  } else if (prog === "node" || prog === "bash") {
    const m = (a[0] || "").match(prog === "node" ? /^tools\/gloop\/([A-Za-z0-9_-]+\.mjs)$/ : /^tools\/gloop\/([A-Za-z0-9_-]+\.sh)$/);
    const rest = a.slice(1);
    ok = Boolean(m) && !rest.some((x) => NEVER_IN_VERIFY.has(flagName(x)))
      && pairs.some((p) => { const [script, ...lead] = p.trim().split(/\s+/); return script === m[1] && lead.every((w, i) => rest[i] === w); });
  } else if (prog === "docker") {
    // A named context first is part of the form (the owner's own list of contexts); -H/--host, --config and the
    // TLS flags are not, wherever they stand.
    const named = a[0] === "--context";
    ok = (!named || (a.length > 1 && DOCKER_NAME.test(a[1]))) && formOk(DOCKER_READ, named ? a.slice(2) : a);
  } else ok = formOk(OTHER_READ, argv);
  if (!ok) return { problem: `\`${argv.slice(0, 3).join(" ")}\` is not on the read-only list. Allowed: ${VERIFY_FORMS}` };
  return { argv };
}
