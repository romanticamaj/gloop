// gloop-engine ledger@0.1.0 — do not edit here; fix it in the gloop skill
// "What is deployed equals what is in the repo" ledger for the backend.
//
//   node tools/gloop/ledger.mjs [--check]            compare the repo with ops/backend-deployed.json; exit 1 on drift
//   node tools/gloop/ledger.mjs --write <item>… [--rollout <file>]
//                                                       record items right after their deploy succeeded
//   node tools/gloop/ledger.mjs --pending            print drifting items, one per line, exit 0
//   node tools/gloop/ledger.mjs --list               print every item the repo has, one per line
//   add --json to --check for machine-readable output
//
// Items:
//   fn:<name>            an Edge Function: sha256 over index.ts and everything it imports by relative path
//   worker:<name>        a Worker: its entry's import closure, wrangler.toml and its static assets directory
//   migration:<version>  a migration file: recorded when it was applied to production
//   secret:<NAME>        a secret name a function lists in its secrets.json: recorded when it was set (the value never comes near this script)
//
// The ledger only knows what was recorded. It catches "changed and not deployed"; "deployed and not recorded"
// is caught by the live checks in docs (function download diff, applied-versions query).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LEDGER = join(ROOT, "ops", "backend-deployed.json");
const KINDS = ["fn", "worker", "migration", "secret"];
const MIGRATION_NAME = /^(\d{14})_([a-z0-9_]+)\.sql$/;

const fail = (msg, code = 1) => { console.error(`ledger: ${msg}`); process.exit(code); };

// ---- arguments: unknown ones are refused (an ops script must not guess) ----
const argv = process.argv.slice(2);
const opt = { mode: null, targets: [], rollout: null, json: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (["--check", "--write", "--pending", "--list"].includes(a)) {
    if (opt.mode) fail(`only one of --check, --write, --pending, --list (got ${opt.mode} and ${a})`, 2);
    opt.mode = a;
  } else if (a === "--rollout") {
    opt.rollout = argv[++i];
    if (!opt.rollout) fail("--rollout needs a file", 2);
  } else if (a === "--json") opt.json = true;
  else if (/^(fn|worker|migration|secret):[\w.-]+$/.test(a)) opt.targets.push(a);
  else fail(`unknown argument: ${a}`, 2);
}
opt.mode ||= "--check";
if (opt.mode !== "--write" && (opt.targets.length || opt.rollout)) fail("items and --rollout are only valid with --write", 2);
if (opt.json && opt.mode !== "--check") fail("--json is only valid with --check", 2);

// ---- repo state ----
const readJson = (file, fallback) => {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) { return fail(`${posix.relative(ROOT, file)} is not valid JSON: ${e.message}`); }
};
const config = readJson(join(ROOT, "gloop.config.json"), {});
const FN_DIR = config.backend?.functionsDir ?? "backend/supabase/functions";
const MIG_DIR = config.backend?.migrationsDir ?? "backend/supabase/migrations";
const WORKER_DIR = config.backend?.workersDir ?? "backend/workers";

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const isFile = (rel) => existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isFile();
const isDir = (rel) => existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isDirectory();
const dirs = (rel) => (isDir(rel) ? readdirSync(join(ROOT, rel), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : []);
const walk = (rel) => readdirSync(join(ROOT, rel)).sort().flatMap((n) => (isDir(`${rel}/${n}`) ? walk(`${rel}/${n}`) : [`${rel}/${n}`]));

/** Relative imports in a source file: import/export … from, side-effect import, dynamic import. URLs and package names are left out. */
function importsOf(src) {
  const out = [];
  const re = /(?:import|export)\s[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\s*["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
  for (const m of src.matchAll(re)) out.push(m[1] || m[2] || m[3]);
  return out;
}

/** Entry file plus everything it reaches through relative imports. An import that resolves to no file is an error. */
function closure(entry) {
  const seen = new Set(), stack = [entry];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const rel of importsOf(read(f))) {
      const base = posix.normalize(posix.join(posix.dirname(f), rel));
      const hit = [base, `${base}.ts`, `${base}.js`, `${base}.mjs`, `${base}/index.ts`, `${base}/index.js`].find(isFile);
      if (!hit) fail(`${f} imports ${rel}, which resolves to no file; the hash would be incomplete`);
      stack.push(hit);
    }
  }
  return [...seen].sort();
}

/** sha256 over "name + content" of each file in name order; CRLF is normalised so every checkout gets the same value. */
function hashFiles(files) {
  const h = createHash("sha256");
  for (const f of [...files].sort()) h.update(`${f}\n`).update(read(f).replace(/\r\n/g, "\n")).update("\n\0\n");
  return h.digest("hex");
}

function current() {
  const cur = { fn: {}, worker: {}, migration: {}, secret: {} };
  for (const name of dirs(FN_DIR)) {
    if (name.startsWith("_")) continue;
    const entry = `${FN_DIR}/${name}/index.ts`;
    if (!isFile(entry)) continue;
    const files = closure(entry);
    for (const extra of [`${FN_DIR}/${name}/deno.json`, `${FN_DIR}/${name}/deno.jsonc`]) if (isFile(extra)) files.push(extra);
    cur.fn[name] = { files: files.sort(), sha256: hashFiles(files) };
    const manifest = `${FN_DIR}/${name}/secrets.json`;
    if (isFile(manifest)) {
      const names = readJson(join(ROOT, manifest), []);
      if (!Array.isArray(names) || names.some((n) => typeof n !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(n))) fail(`${manifest} must be a JSON array of secret NAMES (upper case, digits, underscore)`);
      for (const n of names) (cur.secret[n] ||= { neededBy: [] }).neededBy.push(`fn:${name}`);
    }
  }
  for (const name of dirs(WORKER_DIR)) {
    const toml = `${WORKER_DIR}/${name}/wrangler.toml`;
    if (!isFile(toml)) continue;
    const text = read(toml);
    const main = /^\s*main\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] ?? "src/index.js";
    const entry = posix.normalize(`${WORKER_DIR}/${name}/${main}`);
    if (!isFile(entry)) fail(`${toml}: main "${main}" does not exist`);
    const files = [...closure(entry), toml];
    const assets = /^\s*\[assets\][^[]*?^\s*directory\s*=\s*["']([^"']+)["']/ms.exec(text)?.[1];
    if (assets) {
      const dir = posix.normalize(`${WORKER_DIR}/${name}/${assets}`);
      if (isDir(dir)) files.push(...walk(dir));
    }
    cur.worker[name] = { files: [...new Set(files)].sort(), sha256: hashFiles(files) };
  }
  if (isDir(MIG_DIR)) {
    for (const f of readdirSync(join(ROOT, MIG_DIR)).sort()) {
      const m = MIGRATION_NAME.exec(f);
      if (!m) continue;   // file-name rules are the backend guard test's job
      if (cur.migration[m[1]]) fail(`two migration files share version ${m[1]}`);
      const rel = `${MIG_DIR}/${f}`;
      cur.migration[m[1]] = { name: m[2], files: [rel], sha256: hashFiles([rel]) };
    }
  }
  return cur;
}

function drift(cur, ledger) {
  const out = [];
  for (const kind of ["fn", "worker"]) {
    for (const [name, v] of Object.entries(cur[kind])) {
      const rec = ledger[kind]?.[name];
      if (!rec) out.push({ item: `${kind}:${name}`, why: "unrecorded", text: "no deploy is recorded" });
      else if (rec.sha256 !== v.sha256) out.push({ item: `${kind}:${name}`, why: "changed", text: `the repo differs from the deploy recorded at commit ${rec.commit}` });
    }
  }
  for (const [version, v] of Object.entries(cur.migration)) {
    const rec = ledger.migration?.[version];
    if (!rec) out.push({ item: `migration:${version}`, why: "unrecorded", text: `${v.name} is not recorded as applied` });
    else if (rec.sha256 !== v.sha256) out.push({ item: `migration:${version}`, why: "changed", text: "the file was edited after it was applied; write a new migration instead" });
  }
  for (const version of Object.keys(ledger.migration || {})) {
    if (!cur.migration[version]) out.push({ item: `migration:${version}`, why: "missing", text: "recorded as applied, but the file is gone from the repo" });
  }
  for (const [name, v] of Object.entries(cur.secret)) {
    if (!ledger.secret?.[name]) out.push({ item: `secret:${name}`, why: "unrecorded", text: `needed by ${v.neededBy.join(", ")}, not recorded as set` });
  }
  return out;
}

const ledger = readJson(LEDGER, {});
for (const k of KINDS) ledger[k] ||= {};
const cur = current();
const items = KINDS.flatMap((k) => Object.keys(cur[k]).map((n) => `${k}:${n}`));

if (opt.mode === "--list") {
  for (const i of items) console.log(i);
  process.exit(0);
}

if (opt.mode === "--write") {
  if (!opt.targets.length) fail("--write needs at least one item (see --list)", 2);
  const unknown = opt.targets.filter((t) => !items.includes(t));
  if (unknown.length) fail(`not an item of this repo: ${unknown.join(" ")} (see --list)`, 2);
  if (opt.rollout && !isFile(opt.rollout)) fail(`--rollout file not found: ${opt.rollout}`, 2);
  const git = (...a) => execFileSync("git", ["-c", "core.quotepath=off", ...a], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  let commit;
  try { commit = git("rev-parse", "--short", "HEAD").trim(); } catch { fail("not a git repository with a commit; the ledger records the commit that was deployed"); }
  // The recorded commit must contain exactly what was deployed.
  for (const t of opt.targets) {
    const [kind, name] = [t.slice(0, t.indexOf(":")), t.slice(t.indexOf(":") + 1)];
    const files = cur[kind][name].files || [];
    if (files.length && git("status", "--porcelain", "--", ...files).trim()) fail(`${t} has uncommitted changes; commit, deploy that commit, then record it`);
  }
  const at = new Date().toISOString();
  for (const t of opt.targets) {
    const [kind, name] = [t.slice(0, t.indexOf(":")), t.slice(t.indexOf(":") + 1)];
    const v = cur[kind][name];
    const extra = opt.rollout ? { rollout: opt.rollout } : {};
    if (kind === "secret") ledger.secret[name] = { set_at: at, commit, ...extra };
    else if (kind === "migration") ledger.migration[name] = { name: v.name, sha256: v.sha256, applied_at: at, commit, ...extra };
    else ledger[kind][name] = { sha256: v.sha256, files: v.files, deployed_at: at, commit, ...extra };
    console.log(`recorded ${t}${v.sha256 ? ` ${v.sha256.slice(0, 12)}` : ""} at commit ${commit}`);
  }
  mkdirSync(dirname(LEDGER), { recursive: true });
  writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`);
  process.exit(0);
}

const diffs = drift(cur, ledger);
if (opt.mode === "--pending") {
  for (const d of diffs) console.log(d.item);
  process.exit(0);
}
if (opt.json) {
  console.log(JSON.stringify({ ok: diffs.length === 0, items: items.length, drift: diffs }));
  process.exit(diffs.length ? 1 : 0);
}
if (!diffs.length) {
  console.log(`ledger: clean (${Object.keys(cur.fn).length} function(s), ${Object.keys(cur.worker).length} worker(s), ${Object.keys(cur.migration).length} migration(s), ${Object.keys(cur.secret).length} secret name(s))`);
  process.exit(0);
}
for (const d of diffs) console.log(`  drift ${d.item}: ${d.text}`);
console.log(`ledger: ${diffs.length} item(s) differ between the repo and what is recorded as deployed. Deploy, verify, then: node tools/gloop/ledger.mjs --write <item>`);
process.exit(1);
