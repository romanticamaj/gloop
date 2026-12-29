// gloop-engine
//
// Feature manifests, derived status, run records and the generated handoff.
// Status is never stored: it is derived from `Feature: <id>` trailers on the
// integration branch, the owner-verify log and `.gloop/runs/<id>/record.json`.
// Node >= 20, zero dependencies. Unknown flags exit 2.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const FEATURE_SCHEMA = 'gloop.feature.v1';
export const RUN_SCHEMA = 'gloop.run.v1';
export const RISKS = ['low', 'normal', 'high'];
export const PHASES = ['plan', 'build', 'verify', 'fix', 'land', 'cleanup'];
export const DEFAULT_LAYERS = ['unit', 'integration', 'contract', 'db', 'ui', 'e2e', 'manual'];
const FEATURE_KEYS = ['schema', 'id', 'title', 'order', 'risk', 'dependsOn', 'surfaces', 'acceptance', 'ownerVerify', 'specRefs'];
export const REQUEST_KINDS = ['release-web', 'release-ios', 'release-android', 'backend-deploy', 'setup', 'other'];
const ACCEPTANCE_KEYS = ['id', 'text', 'test', 'spec'];
// A spec item id, as the spec piece reads them from docs/spec: AUTH-1, LIST-12a.
export const SPEC_ID_RE = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+[a-z]?$/;
// A stored status always goes stale (the reference project's did within weeks). These keys are refused by name.
const STATUS_KEYS = ['status', 'state', 'done', 'passes', 'passed', 'verified', 'merged', 'complete', 'completed', 'progress'];
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export class UsageError extends Error {}
export class Failure extends Error {}

// ---------------------------------------------------------------- git and paths
export function git(root, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).replace(/\n$/, '');
  } catch (e) {
    if (allowFail) return null;
    throw new Failure(`git ${args.join(' ')} failed: ${String(e.stderr || e.message).trim()}`);
  }
}

export function repoRoot(cwd = process.cwd()) {
  const top = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!top) throw new Failure('not inside a git repository');
  return top;
}

// The main checkout owns `.gloop/`, so a run record written from a feature worktree survives that
// worktree's removal.
export function mainCheckout(root) {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return path.basename(common) === '.git' ? path.dirname(common) : root;
}

export function loadConfig(root) {
  const file = path.join(root, 'gloop.config.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Failure(`gloop.config.json does not parse: ${e.message}`);
  }
}

export function integrationBranch(root, cfg = loadConfig(root)) {
  const name = (cfg.branches && cfg.branches.integration) || 'dev';
  for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
    if (git(root, ['rev-parse', '--verify', '--quiet', ref], { allowFail: true })) return { name, ref };
  }
  // Day 0: a repository without any commit has no branch yet. Nothing has landed; manifests can still be written.
  if (!git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true })) return { name, ref: null };
  throw new Failure(`integration branch "${name}" does not exist. Create it, or set branches.integration in gloop.config.json.`);
}

export function featurePrefix(cfg) {
  return (cfg.branches && cfg.branches.featurePrefix) || 'feature-';
}

export function now() {
  return process.env.GLOOP_NOW || new Date().toISOString();
}

const short = (sha) => (sha ? sha.slice(0, 8) : '');

// The same moment on this machine's clock, for the one line of the handoff that says which dates are which.
function localTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} UTC${off < 0 ? '-' : '+'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

// ---------------------------------------------------------------- manifests
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

// A manifest file holds one feature, or {"schema": "gloop.feature.v1", "features": [...]}.
// One file per feature is the default: parallel branches then never edit the same file.
export function loadFeatures(root) {
  const features = [];
  const errors = [];
  for (const file of walk(path.join(root, 'features'))) {
    const rel = path.relative(root, file);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      errors.push(`${rel}: does not parse: ${e.message}`);
      continue;
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      errors.push(`${rel}: must be a JSON object`);
      continue;
    }
    if (data.schema !== FEATURE_SCHEMA) {
      errors.push(`${rel}: "schema" must be "${FEATURE_SCHEMA}"`);
      continue;
    }
    if (Array.isArray(data.features)) {
      const extra = Object.keys(data).filter((k) => !['schema', 'features'].includes(k));
      if (extra.length) errors.push(`${rel}: unknown top-level key(s) ${extra.join(', ')}`);
      for (const f of data.features) features.push({ ...f, schema: FEATURE_SCHEMA, file: rel });
    } else {
      features.push({ ...data, file: rel });
    }
  }
  return { features, errors };
}

export function parseTest(spec) {
  const m = /^([a-z][a-z0-9-]*):\s*(\S.*)$/.exec(typeof spec === 'string' ? spec.trim() : '');
  if (!m) return null;
  const [filePart, ...rest] = m[2].split(' :: ');
  return { layer: m[1], target: m[2], file: filePart.trim(), name: rest.length ? rest.join(' :: ').trim() : null };
}

function headingsOf(text) {
  return text.split(/\r?\n/).filter((l) => /^#{1,6} /.test(l)).map((l) => l.replace(/^#{1,6} /, '').trim());
}

export function validateFeatures(root, loaded = loadFeatures(root), cfg = loadConfig(root)) {
  const errors = [...loaded.errors];
  const warnings = [];
  const layers = (cfg.features && cfg.features.layers) || DEFAULT_LAYERS;
  const byId = new Map();
  for (const f of loaded.features) {
    const at = `${f.file}${f.id ? ` (${f.id})` : ''}`;
    for (const key of Object.keys(f)) {
      if (key === 'file') continue;
      if (STATUS_KEYS.includes(key)) errors.push(`${at}: stored status field "${key}" is not allowed; status is derived (features.mjs status)`);
      else if (!FEATURE_KEYS.includes(key)) errors.push(`${at}: unknown key "${key}"`);
    }
    if (typeof f.id !== 'string' || !ID_RE.test(f.id)) { errors.push(`${at}: "id" must be lowercase letters, digits and hyphens`); continue; }
    if (byId.has(f.id)) errors.push(`${at}: duplicate id, also in ${byId.get(f.id).file}`);
    else byId.set(f.id, f);
    if (typeof f.title !== 'string' || !f.title.trim()) errors.push(`${at}: "title" is required`);
    if (!RISKS.includes(f.risk)) errors.push(`${at}: "risk" must be one of ${RISKS.join(', ')}`);
    if (f.order !== undefined && !(Number.isInteger(f.order) && f.order >= 0)) errors.push(`${at}: "order" must be a whole number, 0 or more (lower is built first)`);
    if (typeof f.ownerVerify !== 'boolean') errors.push(`${at}: "ownerVerify" must be true or false`);
    for (const key of ['dependsOn', 'surfaces']) {
      if (!Array.isArray(f[key]) || f[key].some((v) => typeof v !== 'string' || !v)) errors.push(`${at}: "${key}" must be an array of strings`);
    }
    if (Array.isArray(f.surfaces) && f.surfaces.length === 0) errors.push(`${at}: "surfaces" names at least one surface`);
    if (f.specRefs !== undefined) {
      if (!Array.isArray(f.specRefs)) errors.push(`${at}: "specRefs" must be an array of "path#heading"`);
      else for (const ref of f.specRefs) {
        const [file, heading] = String(ref).split('#');
        const full = path.join(root, file);
        if (!fs.existsSync(full)) errors.push(`${at}: specRefs "${ref}": file not found`);
        else if (heading && !headingsOf(fs.readFileSync(full, 'utf8')).includes(heading)) errors.push(`${at}: specRefs "${ref}": no such heading`);
      }
    }
    if (!Array.isArray(f.acceptance) || f.acceptance.length === 0) { errors.push(`${at}: at least one acceptance item is required`); continue; }
    const seen = new Set();
    for (const [i, a] of f.acceptance.entries()) {
      const where = `${at} acceptance[${i}]`;
      if (a === null || typeof a !== 'object' || Array.isArray(a)) { errors.push(`${where}: must be an object {id, text, test}`); continue; }
      for (const key of Object.keys(a)) {
        if (STATUS_KEYS.includes(key)) errors.push(`${where}: stored status field "${key}" is not allowed; results live in run records`);
        else if (!ACCEPTANCE_KEYS.includes(key)) errors.push(`${where}: unknown key "${key}"`);
      }
      if (typeof a.id !== 'string' || !ID_RE.test(a.id)) errors.push(`${where}: "id" must be lowercase letters, digits and hyphens`);
      else if (seen.has(a.id)) errors.push(`${where}: duplicate acceptance id "${a.id}"`);
      else seen.add(a.id);
      if (typeof a.text !== 'string' || !a.text.trim()) errors.push(`${where}: "text" is required`);
      const t = parseTest(a.test);
      if (!t) errors.push(`${where}: "test" must be "<layer>: <file or test name>"`);
      else if (!layers.includes(t.layer)) errors.push(`${where}: test layer "${t.layer}" is not one of ${layers.join(', ')}`);
      if (a.spec !== undefined && !(Array.isArray(a.spec) && a.spec.length && a.spec.every((s) => typeof s === 'string' && SPEC_ID_RE.test(s)))) errors.push(`${where}: "spec" must be a list of spec item ids such as ["AUTH-1"]`);
    }
    if (f.risk === 'high' && f.ownerVerify !== true) warnings.push(`${at}: risk is high but ownerVerify is not true; a high-risk feature gets the owner's look (features/README.md)`);
    if (f.acceptance.length > 5) warnings.push(`${at}: ${f.acceptance.length} acceptance items; more than 5 usually means two features (features/README.md, sizing)`);
    if (Array.isArray(f.surfaces) && f.surfaces.includes('ios') && f.surfaces.includes('android')) {
      warnings.push(`${at}: covers ios and android in one feature; the default slicing is one feature per platform (features/README.md)`);
    }
  }
  for (const f of byId.values()) {
    for (const dep of Array.isArray(f.dependsOn) ? f.dependsOn : []) {
      if (dep === f.id) errors.push(`${f.file} (${f.id}): depends on itself`);
      else if (!byId.has(dep)) errors.push(`${f.file} (${f.id}): depends on unknown feature "${dep}"`);
    }
  }
  // Cycles: depth-first search with three colours.
  const colour = new Map();
  const visit = (id, trail) => {
    if (colour.get(id) === 2) return;
    if (colour.get(id) === 1) { errors.push(`dependency cycle: ${[...trail.slice(trail.indexOf(id)), id].join(' -> ')}`); return; }
    colour.set(id, 1);
    for (const dep of byId.get(id).dependsOn || []) if (byId.has(dep) && dep !== id) visit(dep, [...trail, id]);
    colour.set(id, 2);
  };
  for (const id of byId.keys()) visit(id, []);
  return { errors: [...new Set(errors)], warnings, features: loaded.features, byId };
}

// Dependencies first, manifest order otherwise.
export function topoOrder(features) {
  const byId = new Map(features.map((f) => [f.id, f]));
  const out = [];
  const seen = new Set();
  const visit = (f) => {
    if (seen.has(f.id)) return;
    seen.add(f.id);
    for (const dep of f.dependsOn || []) if (byId.has(dep)) visit(byId.get(dep));
    out.push(f);
  };
  features.forEach(visit);
  return out;
}

// ---------------------------------------------------------------- facts from git
// id -> {commit, at, subject, stamp, tree, count}; the newest commit on the integration branch wins.
// `stamp` is the "Stamp:" trailer of that commit, `tree` the commit's own tree: they are equal exactly
// when the gates were green on the tree that was merged.
export function landedFeatures(root, ref) {
  const fmt = '%H%x1f%T%x1f%cI%x1f%s%x1f%(trailers:key=Feature,valueonly,separator=%x2C)%x1f%(trailers:key=Stamp,valueonly,separator=%x2C)%x1e';
  const landed = new Map();
  if (!ref) return landed;
  const out = git(root, ['log', `--format=${fmt}`, ref, '--']);
  for (const row of out.split('\x1e')) {
    const [commit, tree, at, subject, ids, stamps] = row.replace(/^\n/, '').split('\x1f');
    if (!ids) continue;
    for (const id of ids.split(',').map((s) => s.trim()).filter(Boolean)) {
      const have = landed.get(id);
      if (have) have.count += 1;
      else landed.set(id, { commit, tree, at, subject, stamp: (stamps || '').split(',')[0].trim() || null, count: 1 });
    }
  }
  return landed;
}

function branchHead(root, branch) {
  return branch ? git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true }) : null;
}

function worktrees(root) {
  const out = git(root, ['worktree', 'list', '--porcelain'], { allowFail: true }) || '';
  return out.split('\n\n').filter(Boolean).map((block) => {
    const get = (key) => (block.split('\n').find((l) => l.startsWith(`${key} `)) || '').slice(key.length + 1) || null;
    return { path: get('worktree'), branch: (get('branch') || '').replace('refs/heads/', '') || null, head: get('HEAD') };
  });
}

// ---------------------------------------------------------------- stored facts
// An id becomes a file name (features/<id>.json) and a directory name (.gloop/runs/<id>), so nothing
// that is not a plain id may reach a path: "../../x" would write outside the project.
export function assertId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new UsageError(`"${String(id).slice(0, 60)}" is not a feature id: lowercase letters, digits and hyphens, starting with a letter or digit`);
  return id;
}

export function runDir(main, id) {
  return path.join(main, '.gloop', 'runs', assertId(id));
}

export function readRecord(main, id) {
  const file = path.join(runDir(main, id), 'record.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { schema: RUN_SCHEMA, id, phases: [], corrupt: e.message };
  }
}

// Two reviewers of one feature may write at the same moment; a mkdir lock keeps read-modify-write whole.
function withRecordLock(main, id, fn) {
  const dir = runDir(main, id);
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'record.lock');
  for (let i = 0; ; i += 1) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const age = Date.now() - fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (age > 30_000) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      if (i > 200) throw new Failure(`${lock} is held; if no other session is writing, remove it`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

function writeRecord(main, record) {
  const dir = runDir(main, record.id);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `record.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(tmp, path.join(dir, 'record.json'));
}

// The owner's look at a landed feature is a fact only the owner supplies, so it is stored (tracked, append-only).
export function ownerLog(root) {
  const file = path.join(root, 'features', 'owner-verify.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// ---------------------------------------------------------------- tests named by acceptance items
function readAt(root, ref, file) {
  if (ref) return git(root, ['show', `${ref}:${file}`], { allowFail: true });
  const full = path.join(root, file);
  return fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, 'utf8') : null;
}

export function testExists(root, ref, spec) {
  const t = parseTest(spec);
  if (!t) return { exists: false, why: 'not "<layer>: <file or test name>"' };
  if (t.layer === 'manual') return { exists: true, manual: true, why: 'manual check; its result is recorded with features.mjs result' };
  const body = /^[\w@.\-/ ()[\]{}+]+$/.test(t.file) ? readAt(root, ref, t.file) : null;
  if (body !== null) {
    if (!t.name) return { exists: true, file: t.file, why: `file ${t.file}` };
    return body.includes(t.name) ? { exists: true, file: t.file, why: `"${t.name}" in ${t.file}` } : { exists: false, why: `${t.file} has no "${t.name}"` };
  }
  if (t.name) return { exists: false, why: `no file ${t.file}` };
  // No file named: the whole target is a test name; look for it in the tree.
  const args = ref ? ['grep', '-l', '-F', '-e', t.target, ref, '--'] : ['grep', '-l', '--untracked', '-F', '-e', t.target, '--', '.', ':!features'];
  if (ref) args.push('.', ':!features');
  const hit = git(root, args, { allowFail: true });
  const found = hit ? hit.split('\n')[0].replace(`${ref}:`, '') : null;
  return found ? { exists: true, file: found, why: `named in ${found}` } : { exists: false, why: `no file and no test named "${t.target}"` };
}

// Core's stamp contract, used only through its command line. null = stamp tool not installed.
function stampCovers(root, ref, base) {
  if (!fs.existsSync(path.join(root, 'tools', 'gloop', 'stamp.mjs'))) return null;
  const r = spawnSync(process.execPath, ['tools/gloop/stamp.mjs', 'verify', '--ref', ref, '--plan-base', base], { cwd: root, encoding: 'utf8' });
  return r.status === 0;
}

// Core's lib.mjs, when it is installed next to this file (set once at start-up). It maps a path to the gates
// that gates.json selects for it; without it only "is there a stamp for this tree" can be answered.
let CORE = null;
export async function loadCore(dir = path.dirname(fileURLToPath(import.meta.url))) {
  const file = path.join(dir, 'lib.mjs');
  if (!fs.existsSync(file)) return null;
  try {
    const lib = await import(pathToFileURL(file).href);
    CORE = typeof lib.planGates === 'function' && typeof lib.loadGates === 'function' ? lib : null;
  } catch { CORE = null; }
  return CORE;
}

// Which gates this tree needs and which of them are stamped, by name. null when core is not installed.
//   need / missing      every gate the change since <base> selects (what landing requires)
//   review / reviewMissing   the gates of the change that need no device (fast, heavy) plus the gate that holds
//                       each acceptance item's test
//                       (what must be stamped before a review; a device gate is in it only when an item's
//                       own test lives in that gate)
//   itemGates           per acceptance item: the gates its test file selects
export function gateView(root, ref, base, tests) {
  if (!CORE || !ref || !fs.existsSync(path.join(root, 'gates.json')) || !fs.existsSync(path.join(root, 'tools', 'gloop', 'stamp.mjs'))) return null;
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.join(root, 'gates.json'), 'utf8')); } catch { return null; }
  if (!doc || typeof doc.gates !== 'object' || !Array.isArray(doc.paths)) return null;
  doc.always = Array.isArray(doc.always) ? doc.always : [];
  const stamp = (extra) => {
    const r = spawnSync(process.execPath, ['tools/gloop/stamp.mjs', 'verify', '--ref', ref, ...extra, '--json'], { cwd: root, encoding: 'utf8' });
    try { const j = JSON.parse(r.stdout); return Array.isArray(j.need) && Array.isArray(j.missing) ? j : null; } catch { return null; }
  };
  const all = stamp(['--plan-base', base]);
  if (!all) return null;
  const order = Object.keys(doc.gates);
  const sorted = (names) => order.filter((g) => names.includes(g));
  const itemGates = {};
  for (const t of tests) {
    if (!t.file) { itemGates[t.id] = []; continue; }
    const plan = CORE.planGates(doc, [t.file]);
    // A file no path rule knows selects every gate; `always` gates are in the fast set already.
    // A gate with a `when` probe (a real device that may not be attached) is never what an item waits for.
    itemGates[t.id] = (plan.unknown.length ? order : plan.gates.map((g) => g.name).filter((g) => !doc.always.includes(g))).filter((g) => !doc.gates[g].when);
  }
  // Everything that needs no simulator or emulator (levels fast and heavy) is run in the build phase.
  const review = sorted([...all.need.filter((g) => doc.gates[g] && doc.gates[g].level !== 'device'), ...Object.values(itemGates).flat()]);
  const checked = review.length ? stamp(['--need', review.join(',')]) : { missing: [] };
  return { need: all.need, missing: all.missing, review, reviewMissing: checked ? checked.missing : review, itemGates, level: Object.fromEntries(order.map((g) => [g, doc.gates[g].level])) };
}

// ---------------------------------------------------------------- derived state
export function collect(cwd = process.cwd()) {
  const root = repoRoot(cwd);
  const main = mainCheckout(root);
  const cfg = loadConfig(root);
  const v = validateFeatures(root, loadFeatures(root), cfg);
  const integ = integrationBranch(root, cfg);
  const landed = landedFeatures(root, integ.ref);
  const owner = ownerLog(root);
  const trees = worktrees(root);
  const prefix = featurePrefix(cfg);
  const states = new Map();
  for (const f of v.features) {
    if (typeof f.id !== 'string' || states.has(f.id)) continue;
    states.set(f.id, deriveOne({ root, main, f, landed, owner, trees, prefix }));
  }
  return { root, main, cfg, integ, landed, owner, trees, prefix, states, ...v };
}

function deriveOne({ root, main, f, landed, owner, trees, prefix }) {
  const record = readRecord(main, f.id);
  const land = landed.get(f.id) || null;
  const branch = (record && record.branch) || `${prefix}${f.id}`;
  const head = branchHead(root, branch);
  const base = { id: f.id, title: f.title, risk: f.risk, record, branch: head ? branch : null, head };
  if (land) {
    const missing = (f.acceptance || []).filter((a) => !testExists(root, land.commit, a.test).exists).map((a) => a.id);
    const mine = owner.filter((e) => e.id === f.id);
    const last = mine[mine.length - 1] || null;
    let status = 'done';
    const why = [];
    if (missing.length) { status = 'merged-unproven'; why.push(`no test on the merged tree for: ${missing.join(', ')}`); }
    if (!land.stamp) { status = 'merged-unproven'; why.push('the landing commit has no "Stamp:" trailer'); }
    else if (land.stamp !== land.tree) { status = 'merged-unproven'; why.push(`the "Stamp:" trailer names tree ${short(land.stamp)} but the merged tree is ${short(land.tree)}`); }
    if (status === 'done' && last && last.outcome === 'needs-fix' && last.commit === land.commit) { status = 'needs-fix'; why.push(`owner: ${last.words || 'needs a fix'}`); }
    else if (status === 'done' && f.ownerVerify && !(last && last.outcome === 'accepted' && last.commit === land.commit)) { status = 'awaiting-owner'; why.push('landed; the owner has not looked at this commit yet'); }
    return { ...base, status, why, landed: land };
  }
  if (record || head) return { ...base, status: 'in-flight', why: [], flight: flightOf({ root, f, record, branch: head ? branch : null, head, trees }) };
  const waiting = (f.dependsOn || []).filter((d) => !landed.has(d));
  if (waiting.length) return { ...base, status: 'blocked', why: [`waits for ${waiting.join(', ')}`], waiting };
  return { ...base, status: 'ready', why: [] };
}

const AFTER = { plan: 'build', build: 'verify', fix: 'verify', land: 'cleanup' };

function flightOf({ root, f, record, branch, head, trees }) {
  const phases = (record && record.phases) || [];
  const last = phases[phases.length - 1] || null;
  const tree = trees.find((t) => branch && t.branch === branch) || (record && record.worktree ? trees.find((t) => t.path === record.worktree) : null) || null;
  const wtPath = tree ? tree.path : (record && record.worktree) || null;
  const wtExists = Boolean(wtPath && fs.existsSync(wtPath));
  let dirty = null;
  if (wtExists) {
    const st = git(wtPath, ['status', '--porcelain'], { allowFail: true });
    dirty = st === null ? null : st.split('\n').filter(Boolean).length;
  }
  const dir = record ? path.join('.gloop', 'runs', f.id) : null;
  const open = openFindings(record);
  const out = {
    phase: last ? last.phase : null,
    inside: Boolean(last && !last.endedAt),
    outcome: last && last.endedAt ? last.outcome || 'ok' : null,
    startedAt: last ? last.startedAt : null,
    endedAt: last ? last.endedAt || null : null,
    note: last ? last.note || null : null,
    // Parked: set aside on purpose by the session that worked on it, with the reason. Not dead, not waiting on
    // the owner. (A record written before the outcome existed says "blocked" with a note "parked: …".)
    parked: Boolean(last && last.endedAt && (last.outcome === 'parked' || (last.outcome === 'blocked' && /(^|; )parked:/.test(last.note || '')))),
    parkedWhy: last ? last.parkedWhy || ((/(?:^|; )parked:\s*(.*)$/.exec(last.note || '') || [])[1] ?? null) : null,
    parkedBy: last ? last.parkedBy || null : null,
    headAtPhaseStart: last ? last.headAtStart || null : null,
    worktree: wtPath, worktreeExists: wtExists, uncommitted: dirty,
    plan: Boolean(record && fs.existsSync(path.join(runDir(mainCheckout(root), f.id), 'plan.md'))),
    openFindings: open.length,
    minorFindings: record && Array.isArray(record.findings) && record.findings.length ? record.findings.filter((x) => x.round === Math.max(...record.findings.map((y) => y.round)) && x.severity === 'minor').length : 0,
    runDir: dir,
  };
  out.where = !last ? 'a branch exists but no phase was recorded'
    : out.inside ? `stopped inside ${last.phase} (started ${last.startedAt}, never ended)`
      : out.parked ? `${last.phase} parked at ${last.endedAt}${out.parkedBy ? ` by ${out.parkedBy}` : ''} (not dead, not waiting on the owner)`
        : `${last.phase} ended ${out.outcome} at ${last.endedAt}`;
  out.next = nextStep(f.id, out, head);
  return out;
}

function openFindings(record) {
  if (!record || !Array.isArray(record.findings) || !record.findings.length) return [];
  const round = Math.max(...record.findings.map((x) => x.round));
  return record.findings.filter((x) => x.round === round && x.severity !== 'minor');
}

function nextStep(id, fl, head) {
  const status = `node tools/gloop/features.mjs feature-status ${id}`;
  const dirt = fl.uncommitted ? ` The worktree has ${fl.uncommitted} uncommitted file(s): read that diff first, it is the unfinished step.` : '';
  if (!fl.phase) return `Run \`${status}\`, then record where you take over: \`node tools/gloop/features.mjs phase ${id} build --start\`.`;
  if (fl.inside) {
    const take = `If you did not start this phase in this session and no other session is working on it, take it over first (\`node tools/gloop/features.mjs phase ${id} ${fl.phase} --start --note resumed\`). A reviewer or another subagent does not: the session that sent it records the phase. `;
    switch (fl.phase) {
      case 'plan': return take + (fl.plan ? `Read ${fl.runDir}/plan.md; if it covers every acceptance item end the phase (\`phase ${id} plan --end\`), otherwise finish it.` : `No plan was saved. Redo the plan phase: write ${fl.runDir}/plan.md, then \`phase ${id} plan --end\`.`);
      case 'build': return `${take}Then resume the build, do not restart it. Run \`${status}\` to see which acceptance items already have their test, read ${fl.plan ? `${fl.runDir}/plan.md` : 'the manifest (no plan was saved: write one first)'}, and continue test-first from the first item whose test does not exist yet${fl.worktree ? `, in ${fl.worktree}` : ''}.${dirt} When \`check.mjs --changed --base <integration branch> --level heavy\` is green: \`phase ${id} build --end\`.`;
      case 'verify': return `${take}The review did not finish and it changes nothing, so run it again from the top (read the diff, \`${status}\`, \`stamp.mjs verify\`), then \`phase ${id} verify --end --outcome ok|fail\`.`;
      case 'fix': return `${take}Then resume the fix round: ${fl.openFindings} open finding(s) in ${fl.runDir}/findings.md. For each, test first, then fix.${dirt} Then \`phase ${id} fix --end\` and verify again.`;
      case 'land': return `${take}Landing did not finish and the feature is not on the integration branch. Landing is safe to repeat: start it again from its first step (update from the integration branch, \`check.mjs --changed --level all\`, stamp, merge with the checklist).`;
      default: return `Finish ${fl.phase}, then \`phase ${id} ${fl.phase} --end\`.`;
    }
  }
  if (fl.parked) return `Parked${fl.parkedBy ? ` by ${fl.parkedBy}` : ''} at ${fl.endedAt}: ${fl.parkedWhy || fl.note || 'no reason recorded'}. This is not waiting on the owner and stops no other work. Pick it up when that reason is gone: \`node tools/gloop/features.mjs phase ${id} ${fl.phase} --start --note resumed\`, then \`${status}\` says where the ${fl.phase} phase stopped.${dirt}`;
  if (fl.outcome === 'blocked') return `${fl.phase} ended blocked${fl.note ? `: ${fl.note}` : ''}. This needs the owner's answer before any work continues.`;
  if (fl.phase === 'verify') return fl.outcome === 'ok' ? `Verified. Land it: \`phase ${id} land --start\`.` : `Verify failed with ${fl.openFindings} open finding(s) in ${fl.runDir}/findings.md. Start a fix round: \`phase ${id} fix --start\`.`;
  if (fl.outcome !== 'ok') return `${fl.phase} ended ${fl.outcome}${fl.note ? `: ${fl.note}` : ''}. Read the note and the run directory before repeating the phase.`;
  if (fl.phase === 'land' || fl.phase === 'cleanup') return `The record says ${fl.phase} ended ok, but no commit on the integration branch carries "Feature: ${id}". Check the merge commit's trailers${head ? ` (branch head ${short(head)})` : ''} before doing anything else.`;
  return `Next phase is ${AFTER[fl.phase]}: \`node tools/gloop/features.mjs phase ${id} ${AFTER[fl.phase]} --start\`.`;
}

export function acceptanceStatus(ctx, id, refArg) {
  const f = ctx.byId.get(id);
  if (!f) throw new Failure(`unknown feature "${id}"`);
  const st = ctx.states.get(id);
  let ref = refArg || null;
  let label;
  if (ref) label = ref;
  else if (st.landed) { ref = st.landed.commit; label = `merged commit ${short(ref)}`; }
  else if (st.branch) { ref = st.branch; label = `branch ${st.branch}`; }
  else label = 'working tree (no branch yet)';
  const head = ref ? git(ctx.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true }) : null;
  if (ref && !head) throw new Failure(`ref "${ref}" does not exist`);
  let stamp = null;
  let stampWhy = 'no stamp tool installed';
  if (st.landed && head === st.landed.commit && st.landed.stamp && st.landed.stamp === st.landed.tree) { stamp = true; stampWhy = `Stamp trailer ${short(st.landed.stamp)} on the landing commit`; }
  const tests = new Map(f.acceptance.map((a) => [a.id, testExists(ctx.root, ref, a.test)]));
  let gates = null;
  if (!stamp && head) {
    const base = st.landed && head === st.landed.commit ? `${head}^1` : ctx.integ.name;
    gates = gateView(ctx.root, ref, base, f.acceptance.map((a) => ({ id: a.id, file: tests.get(a.id).manual ? null : tests.get(a.id).file || null })));
    if (gates) {
      stamp = gates.missing.length === 0;
      const have = gates.need.filter((g) => !gates.missing.includes(g));
      // Never just "no stamp": say which gates are green on this tree and which are not.
      stampWhy = stamp ? 'stamp covers this exact tree' : `stamped on this exact tree: ${have.join(', ') || 'none'} · not stamped: ${gates.missing.map((g) => `${g} (${gates.level[g]})`).join(', ')}`;
    } else {
      const ok = stampCovers(ctx.root, ref, base);
      if (ok !== null) { stamp = ok; stampWhy = ok ? 'stamp covers this exact tree' : 'no stamp for this exact tree'; }
    }
  }
  const results = (st.record && st.record.results) || {};
  const items = f.acceptance.map((a) => {
    const t = tests.get(a.id);
    const rec = results[a.id] || null;
    const own = gates && !t.manual ? gates.itemGates[a.id] || [] : [];
    const ownMissing = own.filter((g) => gates.reviewMissing.includes(g));
    let result = 'not run';
    let green = false;
    if (rec && head && rec.head === head) { result = `${rec.result} (recorded at this head, ${rec.at})`; green = rec.result === 'pass'; }
    else if (rec && !ref) { result = `${rec.result} (recorded ${rec.at}, on the working tree)`; green = rec.result === 'pass'; }
    else if (rec) result = `stale: ${rec.result} recorded at ${short(rec.head)}, head is now ${short(head)}`;
    const failedHere = rec && rec.head === head && rec.result === 'fail';
    if (t.exists && !t.manual && stamp && !failedHere) { result = `green (${stampWhy})`; green = true; }
    // The item's own gate is green on this exact tree: the item is proven even while a device gate that
    // only runs at landing is still missing.
    else if (t.exists && own.length && !ownMissing.length && !failedHere) { result = `green (${own.join(', ')} stamped on this exact tree)`; green = true; }
    else if (t.exists && ownMissing.length && !green) result = `${result}; its gate ${ownMissing.join(', ')} is not stamped on this tree`;
    return { id: a.id, text: a.text, test: a.test, exists: t.exists, manual: Boolean(t.manual), where: t.why, result, green, gates: own, gatesMissing: ownMissing };
  });
  return { id, title: f.title, status: st.status, ref: label, head, stamp, stampWhy, items, gates };
}

// ---------------------------------------------------------------- output
function statusRows(ctx) {
  // The owner's order first (unordered features last), dependencies still before their dependants.
  const rank = (f) => (Number.isInteger(f.order) ? f.order : Infinity);
  const ordered = ctx.features.filter((f) => ctx.states.has(f.id)).map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i).map((x) => x.f);
  return topoOrder(ordered).map((f) => ctx.states.get(f.id));
}

function describe(st) {
  if (st.status === 'in-flight') return st.flight.where;
  if (st.landed && st.why.length === 0) return `landed ${short(st.landed.commit)} ${st.landed.at.slice(0, 10)}`;
  return st.why.join('; ');
}

function printStatus(ctx) {
  const rows = statusRows(ctx);
  const count = {};
  for (const r of rows) count[r.status] = (count[r.status] || 0) + 1;
  const width = Math.max(4, ...rows.map((r) => r.id.length));
  console.log(`Integration branch: ${ctx.integ.name} @ ${(ctx.integ.ref ? short(git(ctx.root, ['rev-parse', ctx.integ.ref])) : 'no commit yet')}`);
  console.log(`${rows.length} feature(s): ${Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}\n`);
  for (const r of rows) console.log(`${r.id.padEnd(width)}  ${r.status.padEnd(15)}  ${describe(r)}`);
  for (const w of ctx.warnings) console.log(`warning: ${w}`);
}

export function pickNext(ctx) {
  const rows = statusRows(ctx);
  const fix = rows.find((r) => r.status === 'needs-fix');
  if (fix) return { id: fix.id, status: fix.status, why: `The owner asked for a fix (${fix.why.join('; ')}). Fixes go before new work.`, do: `Small loop on ${fix.id}: failing test first, fix, land with trailer "Feature: ${fix.id}".` };
  // A parked feature is in flight but does not hold the place: work that is going on comes first, and a
  // parked one is offered for picking up, together with the next ready feature in case its reason still holds.
  const fly = rows.find((r) => r.status === 'in-flight' && !r.flight.parked);
  if (fly) return { id: fly.id, status: fly.status, why: `Already started: ${fly.flight.where}. Finish it before starting another.`, do: fly.flight.next };
  // Among the features that are ready, the owner's order decides: the lowest "order" first, then the ones
  // without an order as the manifests sort. Dependencies are already satisfied for every ready feature.
  const orderOf = (r) => { const o = ctx.byId.get(r.id).order; return Number.isInteger(o) ? o : Infinity; };
  const ready = rows.filter((r) => r.status === 'ready').sort((a, b) => (orderOf(a) === orderOf(b) ? 0 : orderOf(a) < orderOf(b) ? -1 : 1))[0];
  const parked = rows.find((r) => r.status === 'in-flight' && r.flight.parked);
  if (parked) return { id: parked.id, status: parked.status, parked: true, why: `It was parked, not blocked (${parked.flight.where}). Nothing here waits on the owner.`, do: `${parked.flight.next}${ready ? ` If the reason for parking still holds, work on the next ready feature instead: ${ready.id} (\`node tools/gloop/features.mjs show ${ready.id}\`).` : ''}` };
  if (ready) return { id: ready.id, status: ready.status, why: `Its dependencies are merged and nothing is in flight${Number.isFinite(orderOf(ready)) ? `; order ${orderOf(ready)} is the lowest among the ready features` : ''}.`, do: `node tools/gloop/features.mjs show ${ready.id}, then: node tools/gloop/features.mjs phase ${ready.id} plan --start` };
  const waitOwner = rows.filter((r) => r.status === 'awaiting-owner').map((r) => r.id);
  const blocked = rows.filter((r) => r.status === 'blocked').map((r) => r.id);
  const unproven = rows.filter((r) => r.status === 'merged-unproven').map((r) => r.id);
  return {
    id: null, status: null,
    why: rows.length === 0 ? 'There are no feature manifests yet.' : 'Nothing is ready to build.',
    do: [unproven.length ? `Repair the proof for: ${unproven.join(', ')} (feature-status says what is missing).` : '', waitOwner.length ? `Ask the owner to look at: ${waitOwner.join(', ')}.` : '', blocked.length ? `Blocked by dependencies: ${blocked.join(', ')}.` : '', rows.length === 0 ? 'Turn the backlog into manifests (features/README.md).' : ''].filter(Boolean).join(' ') || 'Every feature is done.',
  };
}

function printFeatureStatus(s) {
  console.log(`${s.id}: ${s.title}`);
  console.log(`status: ${s.status}   looked at: ${s.ref}${s.head ? ` (${short(s.head)})` : ''}   stamp: ${s.stampWhy}\n`);
  for (const i of s.items) {
    console.log(`[${i.green ? 'x' : ' '}] ${i.id}: ${i.text}`);
    console.log(`      test:   ${i.test}`);
    console.log(`      exists: ${i.exists ? 'yes' : 'NO'} (${i.where})`);
    console.log(`      result: ${i.result}`);
  }
  if (s.gates) {
    const g = s.gates;
    const run = (names) => `node tools/gloop/check.mjs --gate ${names.join(' ')}`;
    console.log(`\ngates for a review (the gates of the change that need no simulator or emulator, plus the gate that holds each item's test): ${g.review.join(', ') || 'none'}`);
    console.log(g.reviewMissing.length ? `  not stamped on this tree: ${g.reviewMissing.join(', ')}   run: ${run(g.reviewMissing)}` : '  all stamped on this tree');
    const later = g.missing.filter((x) => !g.review.includes(x));
    if (later.length) console.log(`gates still needed at landing: ${later.join(', ')}   (the land phase runs them once)`);
  }
  const open = s.items.filter((i) => !i.green);
  if (!open.length) { console.log(`\nAll ${s.items.length} item(s) proven.`); return; }
  const missing = open.filter((i) => !i.exists).map((i) => i.id);
  const stale = open.filter((i) => i.exists && i.result.startsWith('stale: pass')).map((i) => i.id);
  const rest = open.filter((i) => i.exists && !i.result.startsWith('stale: pass')).map((i) => i.id);
  console.log(`\n${open.length} of ${s.items.length} item(s) not proven on this head.`);
  if (missing.length) console.log(`  test not written yet: ${missing.join(', ')}  <- work continues here`);
  if (rest.length) console.log(`  test exists, no pass recorded: ${rest.join(', ')}`);
  if (stale.length) console.log(`  passed at an earlier commit: ${stale.join(', ')}  (not redone; the check run at the end of the build proves every item at once)`);
}

export function checklist(ctx, id, ref) {
  const s = acceptanceStatus(ctx, id, ref);
  const lines = [`## Acceptance (${s.id}: ${s.title})`, ''];
  for (const i of s.items) {
    lines.push(`- [${i.green ? 'x' : ' '}] ${i.id}: ${i.text}`);
    lines.push(`  - ${i.test} — ${i.manual && !i.green ? `manual check, ${i.result === 'not run' ? 'not done yet' : i.result}` : i.exists ? i.result : `MISSING: ${i.where}`}`);
  }
  // A manual item is a person's check and may come after landing; it does not hold the landing back.
  const why = (i) => (!i.exists ? 'its test does not exist' : i.gatesMissing && i.gatesMissing.length ? `gate ${i.gatesMissing.join(', ')} is not stamped on this tree` : s.gates && s.gates.missing.length ? `not stamped on this tree: ${s.gates.missing.join(', ')}` : s.stampWhy);
  return { text: lines.join('\n'), open: s.items.filter((i) => !i.green && !i.manual).map((i) => `${id}/${i.id} (${why(i)})`), gates: s.gates };
}

function pendingOwnerSteps(root) {
  const file = path.join(root, 'docs', 'setup.md');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^\s*[-*] \[ \]/.test(l)).map((l) => l.replace(/^\s*[-*] \[ \]\s*/, '').trim());
}

export function handoff(ctx, since) {
  const rows = statusRows(ctx);
  const L = [];
  const head = ctx.integ.ref ? git(ctx.root, ['rev-parse', ctx.integ.ref]) : null;
  L.push(`# Handoff`, '', `Generated ${now()} from git and run records by \`features.mjs handoff\`. Do not edit or save this; run it again.`, `Dates: times ending in Z and the dates of requests are UTC (now ${localTime(now())} on this machine); the dates of commits and owner steps are this machine's local dates.`, '', `Integration branch: ${ctx.integ.name} @ ${head ? short(head) : 'no commit yet'}`, '');
  let landedRows = rows.filter((r) => r.landed).sort((a, b) => b.landed.at.localeCompare(a.landed.at));
  if (since) {
    if (!git(ctx.root, ['rev-parse', '--verify', '--quiet', `${since}^{commit}`], { allowFail: true })) throw new Failure(`--since: ref "${since}" does not exist`);
    const inRange = new Set(git(ctx.root, ['rev-list', `${since}..${ctx.integ.ref}`]).split('\n').filter(Boolean));
    landedRows = landedRows.filter((r) => inRange.has(r.landed.commit));
    L.push(`## Landed since ${since}`);
  } else {
    landedRows = landedRows.slice(0, 10);
    L.push('## Last landed (newest first, at most 10; use --since <ref> for a range)');
  }
  L.push('', ...(landedRows.length ? landedRows.map((r) => `- ${r.id}: ${r.title} — ${short(r.landed.commit)} ${r.landed.at.slice(0, 10)} — ${r.status}${r.why.length ? ` (${r.why.join('; ')})` : ''}`) : ['- none']), '');

  const flying = rows.filter((r) => r.status === 'in-flight');
  L.push('## In flight', '');
  if (!flying.length) L.push('- none', '');
  for (const r of flying) {
    const fl = r.flight;
    const acc = acceptanceStatus(ctx, r.id);
    const ahead = r.head && ctx.integ.ref ? git(ctx.root, ['rev-list', '--count', `${ctx.integ.ref}..${r.head}`], { allowFail: true }) : null;
    L.push(`### ${r.id}: ${r.title}`, '');
    L.push(`- Phase: ${fl.where}${fl.note ? ` — note: ${fl.note}` : ''}`);
    L.push(`- Branch: ${r.branch ? `${r.branch} @ ${short(r.head)} (${ahead} commit(s) ahead of ${ctx.integ.name}${fl.inside && fl.headAtPhaseStart ? `; head was ${short(fl.headAtPhaseStart)} when the phase started` : ''})` : 'none yet'}`);
    L.push(`- Worktree: ${fl.worktree ? `${fl.worktree} (${fl.worktreeExists ? `exists, ${fl.uncommitted ?? '?'} uncommitted file(s)` : 'gone'})` : 'none recorded'}`);
    L.push(`- Plan: ${fl.plan ? `${fl.runDir}/plan.md` : 'not saved'}; open findings: ${fl.openFindings} (blocker or major)${fl.minorFindings ? `, ${fl.minorFindings} minor to carry to the backlog` : ''}`);
    L.push(`- Acceptance: ${acc.items.filter((i) => i.green).length} of ${acc.items.length} proven; ${acc.items.filter((i) => i.exists).length} of ${acc.items.length} have their test (\`features.mjs feature-status ${r.id}\`)`);
    L.push(`- Next: ${fl.next}`, '');
  }

  const fix = rows.filter((r) => r.status === 'needs-fix');
  const look = rows.filter((r) => r.status === 'awaiting-owner');
  const unproven = rows.filter((r) => r.status === 'merged-unproven');
  const steps = pendingOwnerSteps(ctx.root);
  L.push('## Waiting on the owner', '');
  const ownerLines = [
    ...fix.map((r) => `- FIX FIRST ${r.id}: ${r.why.join('; ')}`),
    ...look.map((r) => `- Look at ${r.id} (${r.title}), landed ${short(r.landed.commit)}; record the answer with \`features.mjs owner-verify ${r.id} --accepted|--needs-fix --words "…"\``),
    // One line per step: the id and the start of its text. The full text, the reason and the verify command
    // are in `setup.mjs pending`; printing all of it here buried everything else in the handoff.
    ...steps.map((s) => { const t = s.split(' · ')[0]; return `- Owner step ${t.length > 110 ? `${t.slice(0, 107).trimEnd()}…` : t}${/ · IRREVERSIBLE/.test(s) ? ' (cannot be undone)' : ''}`; }),
    ...(steps.length ? ['  (full text, reasons and verify commands: `node tools/gloop/setup.mjs pending`)'] : []),
  ];
  L.push(...(ownerLines.length ? ownerLines : ['- nothing']), '');
  const requests = readRequests(ctx.root).filter((r) => r.open);
  if (requests.length) L.push('## Requests that stopped before they finished (not features)', '', ...requests.map((r) => `- ${requestLine(r)}`), '', 'Pick each one up with the skill for its kind (a release or deploy: gloop-ship) or close it: `features.mjs request close <n> --outcome done|withdrawn`.', '');
  if (unproven.length) L.push('## Merged without proof', '', ...unproven.map((r) => `- ${r.id}: ${r.why.join('; ')}`), '');

  const ms = path.join(ctx.root, 'tools', 'gloop', 'milestones.mjs');
  if (fs.existsSync(ms)) {
    const r = spawnSync(process.execPath, [ms, 'status', '--brief'], { cwd: ctx.root, encoding: 'utf8' });
    L.push('## Milestones and human gates', '', (r.status === 0 ? r.stdout.trim() : `milestones.mjs status failed: ${(r.stderr || '').trim()}`) || '- none', '');
  }

  const next = pickNext(ctx);
  L.push('## Next', '', next.id ? `- ${next.id}: ${next.why}` : `- ${next.why}`, `- Do: ${next.do}`, '');
  const ready = rows.filter((r) => r.status === 'ready').map((r) => r.id);
  const blocked = rows.filter((r) => r.status === 'blocked');
  L.push(`Ready: ${ready.join(', ') || 'none'}`);
  L.push(`Blocked: ${blocked.map((r) => `${r.id} (${r.why.join('; ')})`).join(', ') || 'none'}`, '');

  // Leftovers the dead session or a finished feature did not clean.
  const owed = [];
  for (const r of rows.filter((x) => x.landed)) {
    if (r.branch) owed.push(`- ${r.id} is merged but branch ${r.branch} still exists`);
    const t = ctx.trees.find((w) => w.branch && w.branch === `${ctx.prefix}${r.id}`);
    if (t) owed.push(`- ${r.id} is merged but its worktree ${t.path} still exists`);
  }
  if (owed.length) L.push('## Cleanup owed', '', ...owed, '');
  return L.join('\n');
}

// ---------------------------------------------------------------- commands that write
function cmdPhase(ctx, id, phase, o) {
  return withRecordLock(ctx.main, id, () => cmdPhaseLocked(ctx, id, phase, o));
}

function cmdPhaseLocked(ctx, id, phase, o) {
  if (!ctx.byId.has(id)) throw new Failure(`unknown feature "${id}"`);
  if (!PHASES.includes(phase)) throw new UsageError(`phase must be one of ${PHASES.join(', ')}`);
  if (Boolean(o.start) === Boolean(o.end)) throw new UsageError('give exactly one of --start or --end');
  const record = readRecord(ctx.main, id) || { schema: RUN_SCHEMA, id, branch: null, worktree: null, phases: [], results: {}, findings: [] };
  if (record.corrupt) throw new Failure(`.gloop/runs/${id}/record.json does not parse (${record.corrupt}); move it aside and record the phase again`);
  if (o.branch) record.branch = o.branch;
  if (!record.branch) record.branch = `${ctx.prefix}${id}`;
  // A relative path means "relative to the main checkout", whichever worktree the command is run from.
  if (o.worktree) record.worktree = path.resolve(ctx.main, o.worktree);
  else if (!record.worktree && ctx.root !== ctx.main) record.worktree = ctx.root;
  const head = branchHead(ctx.root, record.branch);
  const last = record.phases[record.phases.length - 1];
  if (o.start) {
    if (o.outcome) throw new UsageError('--outcome goes with --end');
    // A phase left open by a dead session is closed as abandoned, so the history shows the death.
    if (last && !last.endedAt) {
      last.endedAt = now(); last.outcome = 'abandoned'; last.note = [last.note, `closed when ${phase} started`].filter(Boolean).join('; ');
      console.log(`${id}: the ${last.phase} phase left open since ${last.startedAt} is closed as abandoned and stays in the history (features.mjs show ${id})`);
    }
    record.phases.push({ phase, startedAt: now(), headAtStart: head, ...(o.note ? { note: o.note } : {}) });
  } else {
    if (!last || last.phase !== phase || last.endedAt) throw new Failure(`cannot end ${phase}: the open phase is ${last && !last.endedAt ? last.phase : 'none'}. Start it first.`);
    const outcome = o.outcome || 'ok';
    if (!['ok', 'fail', 'blocked', 'parked'].includes(outcome)) throw new UsageError('--outcome must be ok, fail, blocked (it waits on the owner) or parked (set aside, with --note "<why>")');
    if (outcome === 'parked' && !o.note) throw new UsageError('--outcome parked needs --note "<why it is set aside and what it waits for>"');
    if (o.by && outcome !== 'parked') throw new UsageError('--by goes with --outcome parked');
    Object.assign(last, { endedAt: now(), outcome, headAtEnd: head, ...(o.note ? { note: [last.note, o.note].filter(Boolean).join('; ') } : {}), ...(outcome === 'parked' ? { parkedWhy: o.note, ...(o.by ? { parkedBy: o.by } : {}) } : {}) });
  }
  writeRecord(ctx.main, record);
  console.log(`${id}: ${phase} ${o.start ? 'started' : `ended ${record.phases[record.phases.length - 1].outcome}`} (record: .gloop/runs/${id}/record.json)`);
}

// After landing: remove the feature's worktree and branch, then record the cleanup phase as one closed entry.
// The phase is not opened first, because worktree.mjs keeps a worktree whose run record has an open phase.
function cmdCleanup(ctx, id) {
  return withRecordLock(ctx.main, id, () => {
    if (!ctx.byId.has(id)) throw new Failure(`unknown feature "${id}"`);
    const st = ctx.states.get(id);
    if (!st.landed) throw new Failure(`${id} is ${st.status}, not landed: only a landed feature is cleaned up`);
    const record = readRecord(ctx.main, id) || { schema: RUN_SCHEMA, id, branch: `${ctx.prefix}${id}`, worktree: null, phases: [], results: {}, findings: [] };
    if (record.corrupt) throw new Failure(`.gloop/runs/${id}/record.json does not parse (${record.corrupt})`);
    const last = record.phases[record.phases.length - 1];
    if (last && !last.endedAt) throw new Failure(`the ${last.phase} phase of ${id} is still open; end it first: node tools/gloop/features.mjs phase ${id} ${last.phase} --end`);
    const branch = record.branch || `${ctx.prefix}${id}`;
    const startedAt = now();
    const tree = ctx.trees.find((w) => w.branch === branch);
    const hasBranch = git(ctx.main, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true });
    let note = 'nothing to remove: no worktree and no branch';
    if (tree || hasBranch) {
      const tool = path.join(ctx.main, 'tools', 'gloop', 'worktree.mjs');
      if (tree && fs.existsSync(tool)) {
        const r = spawnSync(process.execPath, [tool, 'rm', branch], { cwd: ctx.main, encoding: 'utf8' });
        process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || '');
        if (r.status !== 0) throw new Failure(`worktree.mjs rm ${branch} refused (above); nothing was recorded. Do not force it: look at what it names first.`);
      } else if (tree) {
        const r = spawnSync('git', ['worktree', 'remove', tree.path], { cwd: ctx.main, encoding: 'utf8' });
        if (r.status !== 0) throw new Failure(`git worktree remove ${tree.path} refused: ${(r.stderr || '').trim()}. Nothing was recorded; do not force it.`);
      }
      if (git(ctx.main, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })) {
        const r = spawnSync('git', ['branch', '-d', branch], { cwd: ctx.main, encoding: 'utf8' });
        if (r.status !== 0) throw new Failure(`git branch -d ${branch} refused: ${(r.stderr || '').trim()}. Nothing was recorded; never use -D.`);
      }
      spawnSync('git', ['worktree', 'prune'], { cwd: ctx.main });
      note = `removed ${[tree ? `worktree ${tree.path}` : '', hasBranch ? `branch ${branch}` : ''].filter(Boolean).join(' and ')}`;
    }
    record.phases.push({ phase: 'cleanup', startedAt, endedAt: now(), outcome: 'ok', headAtStart: null, note });
    writeRecord(ctx.main, record);
    console.log(`${id}: cleanup ended ok (${note}); the run record stays in .gloop/runs/${id}/`);
  });
}

function cmdResult(ctx, id, item, result, o) {
  return withRecordLock(ctx.main, id, () => cmdResultLocked(ctx, id, item, result, o));
}

function cmdResultLocked(ctx, id, item, result, o) {
  const f = ctx.byId.get(id);
  if (!f) throw new Failure(`unknown feature "${id}"`);
  if (!f.acceptance.some((a) => a.id === item)) throw new Failure(`feature ${id} has no acceptance item "${item}"`);
  if (!['pass', 'fail'].includes(result)) throw new UsageError('result must be pass or fail');
  const record = readRecord(ctx.main, id) || { schema: RUN_SCHEMA, id, branch: `${ctx.prefix}${id}`, worktree: null, phases: [], results: {}, findings: [] };
  const ref = o.ref || record.branch;
  const head = git(ctx.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true });
  record.results = record.results || {};
  record.results[item] = { result, head, at: now(), ...(o.note ? { note: o.note } : {}) };
  writeRecord(ctx.main, record);
  console.log(`${id}/${item}: ${result} recorded at ${head ? short(head) : 'the working tree'}`);
}

function cmdFindings(ctx, id, o) {
  return withRecordLock(ctx.main, id, () => cmdFindingsLocked(ctx, id, o));
}

function cmdFindingsLocked(ctx, id, o) {
  if (!ctx.byId.has(id)) throw new Failure(`unknown feature "${id}"`);
  const round = Number(o.round);
  if (!Number.isInteger(round) || round < 0) throw new UsageError('--round <n> is required (0 for the first review)');
  let list;
  try {
    list = JSON.parse(fs.readFileSync(o.from && o.from !== '-' ? o.from : 0, 'utf8'));
  } catch (e) {
    throw new Failure(`findings must be a JSON array: ${e.message}`);
  }
  if (!Array.isArray(list)) throw new Failure('findings must be a JSON array of {severity, where, problem, evidence?}');
  for (const x of list) {
    if (!['blocker', 'major', 'minor'].includes(x.severity) || !x.where || !x.problem) throw new Failure('each finding needs severity (blocker|major|minor), where and problem');
  }
  const record = readRecord(ctx.main, id) || { schema: RUN_SCHEMA, id, branch: `${ctx.prefix}${id}`, worktree: null, phases: [], results: {}, findings: [] };
  const by = o.by || null;
  record.findings = [...(record.findings || []).filter((x) => x.round !== round || x.by !== by), ...list.map((x) => ({ round, severity: x.severity, where: x.where, problem: x.problem, evidence: x.evidence || null, by }))];
  writeRecord(ctx.main, record);
  const rounds = [...new Set(record.findings.map((x) => x.round))].sort((a, b) => a - b);
  const md = ['# Review findings', '', `Feature ${id}. Written by \`features.mjs findings\`; the newest round is the open one.`, ''];
  for (const r of rounds.reverse()) {
    md.push(`## Round ${r}`, '');
    record.findings.filter((x) => x.round === r).forEach((x, i) => md.push(`${i + 1}. [${x.severity}] ${x.where}: ${x.problem}${x.evidence ? ` (evidence: ${x.evidence})` : ''}${x.by ? ` — ${x.by}` : ''}`));
    md.push('');
  }
  fs.writeFileSync(path.join(runDir(ctx.main, id), 'findings.md'), md.join('\n'));
  const inRound = record.findings.filter((x) => x.round === round);
  console.log(`${id}: ${list.length} finding(s) recorded for round ${round}${by ? ` by ${by}` : ''}, ${list.filter((x) => x.severity !== 'minor').length} blocking (round ${round} now holds ${inRound.length} from all reviewers, ${inRound.filter((x) => x.severity !== 'minor').length} blocking)`);
}

function cmdOwnerVerify(ctx, id, o) {
  const st = ctx.states.get(id);
  if (!st) throw new Failure(`unknown feature "${id}"`);
  if (!st.landed) throw new Failure(`${id} is not on the integration branch yet; the owner verifies what has landed`);
  if (Boolean(o.accepted) === Boolean(o['needs-fix'])) throw new UsageError('give exactly one of --accepted or --needs-fix');
  if (!o.words) throw new UsageError('--words "<what the owner said>" is required; this records the owner\'s answer, not yours');
  const entry = { id, outcome: o.accepted ? 'accepted' : 'needs-fix', words: o.words, commit: st.landed.commit, at: now() };
  fs.appendFileSync(path.join(ctx.root, 'features', 'owner-verify.jsonl'), `${JSON.stringify(entry)}\n`);
  console.log(`${id}: owner ${entry.outcome} at ${short(entry.commit)} (features/owner-verify.jsonl; commit it)`);
}

// Requests that are not features (a release, a deploy, a setup task) and stopped before they finished.
// Tracked, append-only: the next session sees what was asked for even when nothing else changed on disk.
const REQUESTS = path.join('features', 'requests.jsonl');
export function readRequests(root) {
  const file = path.join(root, REQUESTS);
  const byN = new Map();
  if (!fs.existsSync(file)) return [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim())) {
    let e;
    try { e = JSON.parse(line); } catch { throw new Failure(`${REQUESTS} has a line that does not parse: ${line.slice(0, 60)}`); }
    if (e.event === 'opened') byN.set(e.n, { ...e, open: true });
    else if (byN.has(e.n)) Object.assign(byN.get(e.n), { open: false, outcome: e.outcome, closedAt: e.at, closeNote: e.note || null });
  }
  return [...byN.values()].sort((a, b) => a.n - b.n);
}
const requestLine = (r) => `#${r.n} ${r.kind}: asked ${r.at.slice(0, 10)}: "${r.words}". Stopped: ${r.stopped}`;

function cmdRequest(ctx, sub, rest, o) {
  const all = readRequests(ctx.root);
  const append = (e) => { fs.mkdirSync(path.join(ctx.root, 'features'), { recursive: true }); fs.appendFileSync(path.join(ctx.root, REQUESTS), `${JSON.stringify(e)}\n`); };
  if (sub === 'list') {
    const rows = o.all ? all : all.filter((r) => r.open);
    if (o.json) console.log(JSON.stringify(rows, null, 2));
    else console.log(rows.length ? rows.map((r) => `${requestLine(r)}${r.open ? '' : ` [closed ${r.closedAt.slice(0, 10)}: ${r.outcome}${r.closeNote ? `, ${r.closeNote}` : ''}]`}`).join('\n') : 'no open requests');
    return;
  }
  if (sub === 'add') {
    if (rest.length) throw new UsageError('request add takes flags only');
    if (!REQUEST_KINDS.includes(o.kind)) throw new UsageError(`--kind must be one of ${REQUEST_KINDS.join(', ')}`);
    if (!o.words) throw new UsageError('--words "<what the owner asked for, in their words>" is required');
    if (!o.stopped) throw new UsageError('--stopped "<why it did not finish, and what it waits for>" is required');
    const n = Math.max(0, ...all.map((r) => r.n)) + 1;
    append({ event: 'opened', n, kind: o.kind, words: o.words, stopped: o.stopped, at: now() });
    console.log(`request #${n} recorded in ${REQUESTS} (commit it); every handoff shows it until: features.mjs request close ${n} --outcome done|withdrawn`);
    return;
  }
  if (sub === 'close') {
    const n = Number(rest[0]);
    const r = all.find((x) => x.n === n);
    if (rest.length !== 1 || !r) throw new Failure(`no request #${rest[0]}; see: features.mjs request list --all`);
    if (!r.open) throw new Failure(`request #${n} is already closed (${r.outcome})`);
    if (!['done', 'withdrawn'].includes(o.outcome)) throw new UsageError('--outcome must be done or withdrawn');
    append({ event: 'closed', n, outcome: o.outcome, ...(o.note ? { note: o.note } : {}), at: now() });
    console.log(`request #${n} closed: ${o.outcome} (commit ${REQUESTS})`);
    return;
  }
  throw new UsageError('expected request add|list|close');
}

// What someone saw (a screenshot, a short recording, a saved page) goes next to the plan and the findings.
function cmdEvidence(ctx, id, files, o) {
  return withRecordLock(ctx.main, id, () => {
    if (!ctx.byId.has(id)) throw new Failure(`unknown feature "${id}"`);
    if (!files.length) throw new UsageError('expected evidence <id> <file>…');
    const record = readRecord(ctx.main, id) || { schema: RUN_SCHEMA, id, branch: `${ctx.prefix}${id}`, worktree: null, phases: [], results: {}, findings: [] };
    if (record.corrupt) throw new Failure(`.gloop/runs/${id}/record.json does not parse (${record.corrupt})`);
    const dir = path.join(runDir(ctx.main, id), 'evidence');
    fs.mkdirSync(dir, { recursive: true });
    const head = branchHead(ctx.root, record.branch);
    record.evidence = record.evidence || [];
    for (const file of files) {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile() || fs.statSync(file).size === 0) throw new Failure(`${file}: not a file, or empty`);
      const name = path.basename(file);
      if (path.resolve(file) !== path.join(dir, name)) fs.copyFileSync(file, path.join(dir, name));
      record.evidence = record.evidence.filter((e) => e.file !== name);
      record.evidence.push({ file: name, head, at: now(), ...(o.item ? { item: o.item } : {}), ...(o.note ? { note: o.note } : {}) });
      console.log(`${id}: evidence ${path.join(dir, name)}`);
    }
    writeRecord(ctx.main, record);
  });
}

// Writes one manifest. The target is always inside <root>/features/. With { create: true } an existing file
// is never overwritten (flag wx), so a caller that removes "the file it just wrote" cannot remove an older one.
function writeFeature(root, f, { create = false } = {}) {
  const { file, ...body } = f;
  assertId(f.id);
  const dir = path.resolve(root, 'features');
  const target = path.resolve(root, file || path.join('features', `${f.id}.json`));
  if (!target.startsWith(dir + path.sep) || !target.endsWith('.json')) throw new Failure(`refused: ${path.relative(root, target)} is not a .json file inside features/`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.writeFileSync(target, `${JSON.stringify({ schema: FEATURE_SCHEMA, ...body }, null, 2)}\n`, { flag: create ? 'wx' : 'w' });
  } catch (e) {
    if (e.code === 'EEXIST') throw new Failure(`${path.relative(root, target)} already exists; nothing was written`);
    throw e;
  }
  return path.relative(root, target);
}

function ownFile(ctx, f) {
  const sharing = ctx.features.filter((x) => x.file === f.file).length;
  if (sharing > 1) throw new Failure(`${f.id} shares ${f.file} with other features; edit that file by hand, then run validate`);
  return path.join(ctx.root, f.file);
}

function cmdAdd(ctx, id, o) {
  assertId(id);
  if (ctx.byId.has(id)) throw new Failure(`feature "${id}" already exists in ${ctx.byId.get(id).file}`);
  if (!o.title || !(o.accept || []).length) throw new UsageError('add needs --title and at least one --accept "<item-id> | <layer>: <test> | <text>"');
  const acceptance = o.accept.map((raw) => {
    const parts = raw.split('|').map((s) => s.trim());
    if (parts.length < 3) throw new UsageError(`--accept "${raw}": expected "<item-id> | <layer>: <test> | <text>"`);
    // A last part that holds only spec item ids (AUTH-1, AUTH-2) says which spec items this item proves.
    const ids = parts.length > 3 ? parts[parts.length - 1].split(/[\s,]+/).filter(Boolean) : [];
    const spec = ids.length && ids.every((s) => SPEC_ID_RE.test(s)) ? ids : null;
    return { id: parts[0], text: parts.slice(2, spec ? -1 : undefined).join(' | '), test: parts[1], ...(spec ? { spec } : {}) };
  });
  // Without --order a new feature goes after everything that has one, so manifests added in the owner's
  // order are built in that order. Steps of 10 leave room to put one in between later.
  let order;
  if (o.order !== undefined) { order = Number(o.order); if (!Number.isInteger(order) || order < 0) throw new UsageError('--order takes a whole number, 0 or more'); }
  else order = Math.max(0, ...ctx.features.map((x) => (Number.isInteger(x.order) ? x.order : 0))) + 10;
  const f = { id, title: o.title, order, risk: o.risk || 'normal', dependsOn: o.depends || [], surfaces: o.surface || [], acceptance, ownerVerify: Boolean(o['owner-verify']) };
  const rel = writeFeature(ctx.root, f, { create: true });   // created here, so the rollback below removes only this
  const v = validateFeatures(ctx.root);
  if (v.errors.length) { fs.rmSync(path.join(ctx.root, rel)); throw new Failure(`not added:\n  ${v.errors.join('\n  ')}`); }
  console.log(`added ${rel}`);
  v.warnings.filter((w) => w.includes(`(${id})`)).forEach((w) => console.log(`warning: ${w}`));
}

function cmdSplit(ctx, id, o) {
  const f = ctx.byId.get(id);
  if (!f) throw new Failure(`unknown feature "${id}"`);
  if (ctx.states.get(id).status !== 'ready' && ctx.states.get(id).status !== 'blocked') throw new Failure(`${id} is ${ctx.states.get(id).status}; only a feature nobody has started can be split`);
  const into = (o.into || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (into.length < 2) throw new UsageError('split needs --into <id-a>,<id-b>[,…]');
  for (const n of into) if (ctx.byId.has(n) || !ID_RE.test(n)) throw new Failure(`"${n}" is taken or not a valid id`);
  const old = ownFile(ctx, f);
  const { file, ...body } = f;
  // The parts form a chain. The first inherits the dependencies and every acceptance item, for you to hand out.
  into.forEach((n, i) => writeFeature(ctx.root, {
    ...body, id: n, title: `${f.title} (part ${i + 1} of ${into.length})`,
    dependsOn: i === 0 ? f.dependsOn : [into[i - 1]],
    acceptance: i === 0 ? f.acceptance : [{ id: 'todo', text: `TODO: move the items that belong to ${n} here from ${into[0]}`, test: 'manual: TODO name the test' }],
  }, { create: true }));
  fs.rmSync(old);
  for (const other of ctx.features.filter((x) => x.id !== id && (x.dependsOn || []).includes(id))) {
    ownFile(ctx, other);
    writeFeature(ctx.root, { ...other, dependsOn: other.dependsOn.map((d) => (d === id ? into[into.length - 1] : d)) });
  }
  console.log(`split ${id} into ${into.join(', ')}; dependants now wait for ${into[into.length - 1]}.`);
  console.log('Hand out the acceptance items and titles, then run: node tools/gloop/features.mjs validate');
}

function cmdDefer(ctx, id, o) {
  const f = ctx.byId.get(id);
  if (!f) throw new Failure(`unknown feature "${id}"`);
  if (!o.reason) throw new UsageError('defer needs --reason "<why, and who decided>"');
  const st = ctx.states.get(id).status;
  if (st !== 'ready' && st !== 'blocked') throw new Failure(`${id} is ${st}; only a feature nobody has started can be deferred`);
  const dependants = ctx.features.filter((x) => (x.dependsOn || []).includes(id)).map((x) => x.id);
  if (dependants.length) throw new Failure(`${dependants.join(', ')} depend(s) on ${id}; defer or re-point them first`);
  const old = ownFile(ctx, f);
  const { file, ...body } = f;
  const backlog = path.join(ctx.root, 'features', 'backlog.md');
  const entry = `\n## Deferred: ${f.title} (${id})\n\nDeferred ${now().slice(0, 10)}: ${o.reason}\n\nTo bring it back, save this as \`features/${id}.json\`:\n\n\`\`\`json\n${JSON.stringify({ schema: FEATURE_SCHEMA, ...body }, null, 2)}\n\`\`\`\n`;
  fs.appendFileSync(backlog, entry);
  fs.rmSync(old);
  console.log(`deferred ${id}: manifest removed, entry added to features/backlog.md. Record the decision in docs/decisions.md in the same commit.`);
}

// A landing message (merge commit or PR body) must carry the checklist of every feature it lands.
export function checkMessage(ctx, text) {
  const ids = [...text.matchAll(/^Feature:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const problems = [];
  if (!ids.length) problems.push('no "Feature: <id>" trailer');
  for (const id of ids) {
    const f = ctx.byId.get(id);
    if (!f) { problems.push(`Feature: ${id} is not a manifest id`); continue; }
    for (const a of f.acceptance) {
      const line = text.split('\n').find((l) => l.includes(`] ${a.id}:`));
      if (!line) problems.push(`${id}: acceptance item ${a.id} is not in the checklist`);
      else if (!/\[x\]/i.test(line) && parseTest(a.test)?.layer !== 'manual') problems.push(`${id}: acceptance item ${a.id} is not ticked`);
      if (!text.includes(a.test)) problems.push(`${id}: the test for ${a.id} ("${a.test}") is not named`);
    }
  }
  if (!/^Stamp:\s*\S+/m.test(text)) problems.push('no "Stamp: <tree hash>" trailer (the tree the gates were green on)');
  return { ids, problems };
}

// ---------------------------------------------------------------- cli
const USAGE = `usage: node tools/gloop/features.mjs <command>

read:
  validate [--json]                      check every manifest under features/
  status [--json]                        derived status of every feature
  next [--json]                          the one feature to work on now, and why
  show <id> [--json]                     manifest, status and run record
  feature-status <id> [--ref <rev>] [--json]
                                         per acceptance item: test exists? last result?
  handoff [--since <ref>]                generated handoff; never saved to a file
  checklist <id>… [--ref <rev>] [--strict]
                                         acceptance checklist for a merge commit or PR body
  check-message <file>                   does a landing message carry every checklist?
  gates <id> [--ref <rev>] [--json]      the gates a review needs stamped on that tree (the non-device gates of the
                                         change and the gate of each item's test); exit 1 when one is missing
  run-dir <id>                           absolute path of the run directory (plan.md, findings.md)

write (run records, untracked):
  phase <id> <${PHASES.join('|')}> --start|--end [--outcome ok|fail|blocked|parked]
        [--note <text>] [--by <who>] [--branch <name>] [--worktree <path>]
                                         blocked = it waits on the owner's answer (the note is the question);
                                         parked = set aside for other work (--note says why, --by who); it
                                         stops nothing and is picked up with --start --note resumed
  result <id> <item-id> pass|fail [--ref <rev>] [--note <text>]
  findings <id> --round <n> [--from <file>|-] [--by <who>]   JSON array on stdin. Rounds count from 0: the
                                         first review is --round 0, the review after the first fix round is 1
  cleanup <id>                           after landing: remove the worktree and the merged branch, record the phase
  evidence <id> <file>… [--item <item-id>] [--note <text>]   copy screenshots into the run directory and record them

write (tracked; commit the change):
  owner-verify <id> --accepted|--needs-fix --words "<the owner's words>"
  add <id> --title <t> [--order <n>] [--risk low|normal|high] [--surface <s>]… [--depends <id>]…
        --accept "<item-id> | <layer>: <test> | <text>[ | <SPEC-1, SPEC-2>]"… [--owner-verify]
                                         without --order the feature goes after every ordered one
  split <id> --into <a>,<b>[,…]
  defer <id> --reason <text>
  request add --kind <${REQUEST_KINDS.join('|')}> --words "<the owner's words>" --stopped "<why, and what it waits for>"
  request close <n> --outcome done|withdrawn [--note <text>]
  request list [--all] [--json]          requests that are not features and stopped before they finished`;

function parse(argv, options) {
  try {
    return parseArgs({ args: argv, options: { json: { type: 'boolean' }, ...options }, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}

function need(positionals, n, what) {
  if (positionals.length !== n) throw new UsageError(`expected ${what}`);
}

export function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(USAGE); return 0; }
  const S = { type: 'string' };
  const B = { type: 'boolean' };
  const M = { type: 'string', multiple: true };
  switch (cmd) {
    case 'validate': {
      const { values, positionals } = parse(rest, {});
      need(positionals, 0, 'no arguments');
      const root = repoRoot();
      const v = validateFeatures(root);
      if (values.json) console.log(JSON.stringify({ ok: v.errors.length === 0, errors: v.errors, warnings: v.warnings, features: v.features.length }, null, 2));
      else {
        v.errors.forEach((e) => console.log(`error: ${e}`));
        v.warnings.forEach((w) => console.log(`warning: ${w}`));
        console.log(v.errors.length ? `${v.errors.length} error(s) in ${v.features.length} feature(s)` : `ok: ${v.features.length} feature(s)`);
      }
      return v.errors.length ? 1 : 0;
    }
    case 'run-dir': {
      const { positionals } = parse(rest, {});
      need(positionals, 1, 'run-dir <id>');
      const dir = runDir(mainCheckout(repoRoot()), positionals[0]);
      fs.mkdirSync(dir, { recursive: true });
      console.log(dir);
      return 0;
    }
    default:
  }
  const table = {
    status: {}, next: {}, show: {}, 'feature-status': { ref: S }, gates: { ref: S }, cleanup: {}, handoff: { since: S }, checklist: { ref: S, strict: B }, 'check-message': {},
    phase: { start: B, end: B, outcome: S, note: S, by: S, branch: S, worktree: S }, result: { ref: S, note: S }, findings: { round: S, from: S, by: S },
    'owner-verify': { accepted: B, 'needs-fix': B, words: S }, add: { title: S, order: S, risk: S, surface: M, depends: M, accept: M, 'owner-verify': B }, split: { into: S }, defer: { reason: S },
    evidence: { item: S, note: S }, request: { kind: S, words: S, stopped: S, outcome: S, note: S, all: B },
  };
  if (!table[cmd]) throw new UsageError(`unknown command "${cmd}"`);
  const { values, positionals } = parse(rest, table[cmd]);
  const writesManifest = ['add', 'split', 'defer'].includes(cmd);
  const ctx = collect();
  if (ctx.errors.length && !writesManifest) {
    ctx.errors.forEach((e) => console.error(`error: ${e}`));
    throw new Failure('the manifests do not validate; fix them first (features.mjs validate)');
  }
  switch (cmd) {
    case 'status':
      need(positionals, 0, 'no arguments');
      if (values.json) console.log(JSON.stringify({ integration: ctx.integ.name, features: statusRows(ctx).map(({ record, ...r }) => r) }, null, 2));
      else printStatus(ctx);
      return 0;
    case 'next': {
      need(positionals, 0, 'no arguments');
      const n = pickNext(ctx);
      if (values.json) console.log(JSON.stringify(n, null, 2));
      else {
        console.log(`${n.id ? `Next: ${n.id} (${n.status})` : 'Next: nothing to build'}\nWhy:  ${n.why}\nDo:   ${n.do}`);
        const open = readRequests(ctx.root).filter((r) => r.open);
        if (open.length) console.log(`Also open: ${open.length} request(s) that are not features (node tools/gloop/features.mjs request list)`);
      }
      return 0;
    }
    case 'show': {
      need(positionals, 1, 'show <id>');
      const f = ctx.byId.get(positionals[0]);
      if (!f) throw new Failure(`unknown feature "${positionals[0]}"`);
      const st = ctx.states.get(f.id);
      if (values.json) { console.log(JSON.stringify({ feature: f, state: st }, null, 2)); return 0; }
      console.log(`${f.id}: ${f.title}\nfile: ${f.file}   risk: ${f.risk}   surfaces: ${f.surfaces.join(', ')}   owner verifies: ${f.ownerVerify ? 'yes' : 'no'}`);
      console.log(`depends on: ${f.dependsOn.join(', ') || 'nothing'}${f.specRefs ? `\nspec: ${f.specRefs.join(', ')}` : ''}`);
      console.log(`status: ${st.status}${describe(st) ? ` — ${describe(st)}` : ''}\n\nacceptance:`);
      f.acceptance.forEach((a) => console.log(`  ${a.id}: ${a.text}\n      ${a.test}${a.spec ? `\n      spec: ${a.spec.join(', ')}` : ''}`));
      if (st.record) {
        console.log(`\nrun record (.gloop/runs/${f.id}/): branch ${st.record.branch}, worktree ${st.record.worktree ? `${st.record.worktree}${fs.existsSync(st.record.worktree) ? '' : ' (removed)'}` : 'none'}`);
        (st.record.phases || []).forEach((p) => console.log(`  ${p.phase.padEnd(7)} ${p.startedAt} -> ${p.endedAt ? `${p.endedAt} ${p.outcome}` : 'NEVER ENDED'}${p.note ? `  (${p.note})` : ''}`));
      }
      if (st.record && (st.record.evidence || []).length) {
        console.log('\nevidence (in the run directory, evidence/):');
        st.record.evidence.forEach((e) => console.log(`  ${e.file}  ${e.at}${e.item ? `  item ${e.item}` : ''}${e.note ? `  (${e.note})` : ''}`));
      }
      if (st.flight) console.log(`\nnext: ${st.flight.next}`);
      return 0;
    }
    case 'feature-status': {
      need(positionals, 1, 'feature-status <id>');
      const s = acceptanceStatus(ctx, positionals[0], values.ref);
      if (values.json) console.log(JSON.stringify(s, null, 2));
      else printFeatureStatus(s);
      return 0;
    }
    case 'gates': {
      // What a reviewer checks before reading the diff: the non-device gates of the change and the gate that holds
      // each acceptance item's test are stamped on the exact tree of the branch head.
      need(positionals, 1, 'gates <id>');
      const s = acceptanceStatus(ctx, positionals[0], values.ref);
      if (!s.gates && !s.stamp) throw new Failure(`cannot name the gates for ${s.id} (${s.ref}): this needs core's stamp.mjs, lib.mjs and gates.json, and a branch or commit to look at. stamp: ${s.stampWhy}`);
      const g = s.gates || { review: [], reviewMissing: [], missing: [], need: [], itemGates: {} };
      if (values.json) console.log(JSON.stringify({ id: s.id, ref: s.ref, head: s.head, ok: g.reviewMissing.length === 0, ...g }, null, 2));
      else {
        console.log(`${s.id} at ${s.ref}${s.head ? ` (${short(s.head)})` : ''}`);
        for (const i of s.items) console.log(`  item ${i.id}: ${i.manual ? 'manual check, no gate' : !i.exists ? `test does not exist yet (${i.where})` : `${i.gates.join(', ') || 'no gate selects its file'}${i.gatesMissing.length ? `   NOT stamped: ${i.gatesMissing.join(', ')}` : ''}`}`);
        console.log(`review needs: ${g.review.join(', ') || (s.stamp ? '(landed with its Stamp trailer)' : 'none')}`);
        console.log(g.reviewMissing.length ? `NOT stamped on this tree: ${g.reviewMissing.join(', ')}\nrun (the builder, not the reviewer): node tools/gloop/check.mjs --gate ${g.reviewMissing.join(' ')}` : 'stamp OK for a review: every one of them is green on this exact tree');
        const later = g.missing.filter((x) => !g.review.includes(x));
        if (later.length) console.log(`landing also needs: ${later.join(', ')} (the path rules in gates.json select them for the files this branch changed; simulator and emulator gates run in the land phase)`);
      }
      return g.reviewMissing.length || s.items.some((i) => !i.manual && !i.exists) ? 1 : 0;
    }
    case 'cleanup': need(positionals, 1, 'cleanup <id>'); cmdCleanup(ctx, positionals[0]); return 0;
    case 'handoff':
      need(positionals, 0, 'no arguments');
      console.log(handoff(ctx, values.since));
      return 0;
    case 'checklist': {
      if (!positionals.length) throw new UsageError('expected checklist <id>…');
      const parts = positionals.map((id) => checklist(ctx, id, values.ref));
      console.log(parts.map((p) => p.text).join('\n\n'));
      const open = parts.flatMap((p) => p.open);
      if (open.length) console.error(`not proven: ${open.join('; ')}`);
      for (const p of parts) if (p.gates && p.gates.missing.length) console.error(`gates not stamped on this tree: ${p.gates.missing.join(', ')}   run: node tools/gloop/check.mjs --gate ${p.gates.missing.join(' ')}`);
      return values.strict && open.length ? 1 : 0;
    }
    case 'check-message': {
      need(positionals, 1, 'check-message <file>');
      const r = checkMessage(ctx, fs.readFileSync(positionals[0], 'utf8'));
      r.problems.forEach((p) => console.log(`error: ${p}`));
      console.log(r.problems.length ? `${r.problems.length} problem(s); do not land with this message` : `ok: carries the checklist for ${r.ids.join(', ')}`);
      return r.problems.length ? 1 : 0;
    }
    case 'phase': need(positionals, 2, 'phase <id> <phase> --start|--end'); cmdPhase(ctx, positionals[0], positionals[1], values); return 0;
    case 'result': need(positionals, 3, 'result <id> <item-id> pass|fail'); cmdResult(ctx, positionals[0], positionals[1], positionals[2], values); return 0;
    case 'findings': need(positionals, 1, 'findings <id> --round <n>'); cmdFindings(ctx, positionals[0], values); return 0;
    case 'owner-verify': need(positionals, 1, 'owner-verify <id>'); cmdOwnerVerify(ctx, positionals[0], values); return 0;
    case 'add': need(positionals, 1, 'add <id>'); cmdAdd(ctx, positionals[0], values); return 0;
    case 'split': need(positionals, 1, 'split <id>'); cmdSplit(ctx, positionals[0], values); return 0;
    case 'defer': need(positionals, 1, 'defer <id>'); cmdDefer(ctx, positionals[0], values); return 0;
    case 'evidence': cmdEvidence(ctx, positionals[0], positionals.slice(1), values); return 0;
    case 'request': cmdRequest(ctx, positionals[0], positionals.slice(1), values); return 0;
    default: throw new UsageError(`unknown command "${cmd}"`);
  }
}

const invoked = process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  await loadCore();
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) { console.error(`features.mjs: ${e.message}\n${e.message.startsWith('unknown command') ? `\n${USAGE}` : '(every command and flag: node tools/gloop/features.mjs --help)'}`); process.exitCode = 2; }
    else if (e instanceof Failure) { console.error(`features.mjs: ${e.message}`); process.exitCode = 1; }
    else throw e;
  }
}
