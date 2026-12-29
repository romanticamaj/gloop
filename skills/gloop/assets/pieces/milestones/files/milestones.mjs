// gloop-engine
//
// Milestone manifests on top of feature manifests: validation, derived status, the run plan with its
// agent count, preflight derived from git, and the two stored facts (human-gate outcomes, exit evidence).
// Node >= 20, zero dependencies. Unknown flags exit 2.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { Failure, UsageError, collect, git, now, topoOrder } from './features.mjs';

export const MILESTONE_SCHEMA = 'gloop.milestone.v1';
const KEYS = ['schema', 'id', 'title', 'goal', 'prerequisites', 'humanGates', 'features', 'waves', 'exit', 'killCriterion'];
const STATUS_KEYS = ['status', 'state', 'done', 'exit_pending', 'exitPending', 'progress', 'complete', 'completed', 'merged', 'verified'];
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULTS = {
  order: [], land: 'agent', landing: 'merge', pushIntegration: false,
  maxRounds: { low: 1, normal: 2, high: 2 }, budgetFloor: 300000,
  models: { plan: null, build: null, verify: null, review: null, land: null },
  scheduledHealth: [],
};
const short = (sha) => (sha ? sha.slice(0, 8) : '');

export function settings(cfg) {
  const m = cfg.milestones || {};
  return { ...DEFAULTS, ...m, maxRounds: { ...DEFAULTS.maxRounds, ...(m.maxRounds || {}) }, models: { ...DEFAULTS.models, ...(m.models || {}) } };
}

// ---------------------------------------------------------------- manifests and stored facts
export function loadMilestones(root) {
  const dir = path.join(root, 'milestones');
  const list = [];
  const errors = [];
  if (!fs.existsSync(dir)) return { list, errors };
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const rel = `milestones/${name}`;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (data === null || typeof data !== 'object' || Array.isArray(data)) errors.push(`${rel}: must be a JSON object`);
      else list.push({ ...data, file: rel });
    } catch (e) {
      errors.push(`${rel}: does not parse: ${e.message}`);
    }
  }
  return { list, errors };
}

// Append-only, tracked. A failed check is recorded too; a new attempt is a new line; the last line per id wins.
export function loadEvidence(root, id) {
  const file = path.join(root, 'milestones', `${id}.evidence.jsonl`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

const latest = (evidence, kind, id) => evidence.filter((e) => e.kind === kind && e.id === id).pop() || null;

export function validateMilestones(root, loaded, featureIds) {
  const errors = [...loaded.errors];
  const owner = new Map();
  const ids = new Set();
  for (const m of loaded.list) {
    const at = m.file;
    for (const key of Object.keys(m)) {
      if (key === 'file') continue;
      if (STATUS_KEYS.includes(key)) errors.push(`${at}: stored status field "${key}" is not allowed; milestone status is derived (milestones.mjs status)`);
      else if (!KEYS.includes(key)) errors.push(`${at}: unknown key "${key}"`);
    }
    if (m.schema !== MILESTONE_SCHEMA) errors.push(`${at}: "schema" must be "${MILESTONE_SCHEMA}"`);
    if (typeof m.id !== 'string' || !ID_RE.test(m.id)) { errors.push(`${at}: "id" must be lowercase letters, digits and hyphens`); continue; }
    if (m.file !== `milestones/${m.id}.json`) errors.push(`${at}: the file must be named after its id (milestones/${m.id}.json)`);
    if (ids.has(m.id)) errors.push(`${at}: duplicate milestone id`);
    ids.add(m.id);
    for (const key of ['title', 'goal']) if (typeof m[key] !== 'string' || !m[key].trim()) errors.push(`${at}: "${key}" is required`);
    if (!('killCriterion' in m) || !(m.killCriterion === null || (typeof m.killCriterion === 'string' && m.killCriterion.trim()))) {
      errors.push(`${at}: "killCriterion" is required: a sentence that says when to stop and review the scope, or null`);
    }
    for (const key of ['prerequisites', 'humanGates', 'features', 'exit']) if (!Array.isArray(m[key])) errors.push(`${at}: "${key}" must be an array`);
    const feats = Array.isArray(m.features) ? m.features : [];
    if (!feats.length) errors.push(`${at}: a milestone has at least one feature`);
    for (const f of feats) {
      if (!featureIds.has(f)) errors.push(`${at}: feature "${f}" has no manifest under features/`);
      else if (owner.has(f) && owner.get(f) !== m.id) errors.push(`${at}: feature "${f}" is already in milestone ${owner.get(f)}`);
      else owner.set(f, m.id);
    }
    if (new Set(feats).size !== feats.length) errors.push(`${at}: "features" lists an id twice`);
    for (const [i, p] of (Array.isArray(m.prerequisites) ? m.prerequisites : []).entries()) {
      const ok = p && typeof p === 'object' && typeof p.text === 'string' && p.text.trim() && (Array.isArray(p.features) || typeof p.milestoneExit === 'string');
      if (!ok) errors.push(`${at} prerequisites[${i}]: needs "text" and "features": [ids that must be merged] or "milestoneExit": "<milestone id>", so a script can check it`);
      else for (const f of p.features || []) if (!featureIds.has(f)) errors.push(`${at} prerequisites[${i}]: unknown feature "${f}"`);
    }
    const seenGate = new Set();
    for (const [i, g] of (Array.isArray(m.humanGates) ? m.humanGates : []).entries()) {
      const where = `${at} humanGates[${i}]`;
      if (!g || !g.id || !g.text || !g.how) { errors.push(`${where}: needs id, text and how`); continue; }
      if (!['build', 'exit'].includes(g.blocks)) errors.push(`${where} (${g.id}): "blocks" must be "build" (settle before building) or "exit" (collect and continue)`);
      if (seenGate.has(g.id)) errors.push(`${where}: duplicate gate id "${g.id}"`);
      seenGate.add(g.id);
      for (const f of g.features || []) if (!feats.includes(f)) errors.push(`${where} (${g.id}): "features" names "${f}", which is not in this milestone`);
      for (const key of Object.keys(g)) if (!['id', 'text', 'how', 'blocks', 'features'].includes(key)) errors.push(`${where} (${g.id}): unknown key "${key}"; outcomes are recorded with milestones.mjs record-gate`);
    }
    const exit = Array.isArray(m.exit) ? m.exit : [];
    if (!exit.length) errors.push(`${at}: a milestone has at least one exit criterion`);
    const seenExit = new Set();
    for (const [i, e] of exit.entries()) {
      if (!e || !e.id || !e.text || !e.how) { errors.push(`${at} exit[${i}]: needs id, text and how`); continue; }
      if (seenExit.has(e.id)) errors.push(`${at} exit[${i}]: duplicate exit id "${e.id}"`);
      seenExit.add(e.id);
      for (const key of Object.keys(e)) if (!['id', 'text', 'how', 'gate'].includes(key)) errors.push(`${at} exit[${i}] (${e.id}): unknown key "${key}"; evidence is recorded with milestones.mjs record-exit`);
      if (e.gate && !seenGate.has(e.gate)) errors.push(`${at} exit[${i}] (${e.id}): "gate" names unknown human gate "${e.gate}"`);
    }
    if (m.waves !== undefined) {
      const flat = Array.isArray(m.waves) && m.waves.every(Array.isArray) ? m.waves.flat() : null;
      if (!flat) errors.push(`${at}: "waves" must be an array of arrays of feature ids`);
      else if ([...flat].sort().join() !== [...feats].sort().join()) errors.push(`${at}: "waves" must hold every feature of the milestone exactly once`);
    }
  }
  return { errors, owner };
}

function waveErrors(m, byId) {
  if (!Array.isArray(m.waves)) return [];
  const waveOf = new Map();
  m.waves.forEach((w, i) => Array.isArray(w) && w.forEach((id) => waveOf.set(id, i + 1)));
  const errors = [];
  for (const id of m.features) {
    for (const dep of (byId.get(id) || {}).dependsOn || []) {
      if (waveOf.has(dep) && waveOf.get(dep) >= waveOf.get(id)) errors.push(`${m.file}: ${id} (wave ${waveOf.get(id)}) depends on ${dep} (wave ${waveOf.get(dep)}); a dependency sits in an earlier wave`);
    }
  }
  return errors;
}

export function gather(cwd = process.cwd()) {
  const ctx = collect(cwd);
  const loaded = loadMilestones(ctx.root);
  const v = validateMilestones(ctx.root, loaded, new Set(ctx.byId.keys()));
  const errors = [...ctx.errors, ...v.errors];
  if (!v.errors.length) for (const m of loaded.list) errors.push(...waveErrors(m, ctx.byId));
  const cfg = settings(ctx.cfg);
  const order = [...cfg.order.filter((id) => loaded.list.some((m) => m.id === id)), ...loaded.list.map((m) => m.id).filter((id) => !cfg.order.includes(id))];
  const list = order.map((id) => loaded.list.find((m) => m.id === id));
  return { ctx, list, errors, cfg };
}

// ---------------------------------------------------------------- derived status
export function milestoneStatus(g, m) {
  const { ctx } = g;
  const evidence = loadEvidence(ctx.root, m.id);
  const states = m.features.map((id) => ctx.states.get(id));
  const merged = states.filter((s) => s.landed);
  const notDone = merged.filter((s) => s.status !== 'done');
  const gates = m.humanGates.map((gate) => {
    const last = latest(evidence, 'gate', gate.id);
    return { ...gate, outcome: last ? last.outcome : 'pending', last };
  });
  const exit = m.exit.map((e) => {
    const last = latest(evidence, 'exit', e.id);
    return { ...e, status: last ? last.outcome : 'pending', evidence: last ? last.evidence : null, last };
  });
  let status;
  if (merged.length === 0 && !states.some((s) => s.status === 'in-flight')) status = 'not_started';
  else if (merged.length < states.length) status = 'in_progress';
  else if (notDone.length === 0 && exit.every((e) => e.status === 'met')) status = 'done';
  else status = 'exit_pending';
  return {
    id: m.id, title: m.title, status,
    counts: { features: states.length, merged: merged.length, inFlight: states.filter((s) => s.status === 'in-flight').length },
    notDone: notDone.map((s) => ({ id: s.id, status: s.status, why: s.why })),
    gates, exit, killCriterion: m.killCriterion,
  };
}

function prerequisiteProblems(g, m) {
  const out = [];
  for (const p of m.prerequisites) {
    const missing = (p.features || []).filter((f) => !g.ctx.landed.has(f));
    if (missing.length) out.push(`prerequisite "${p.text}": not merged: ${missing.join(', ')}`);
    if (p.milestoneExit) {
      const other = g.list.find((x) => x.id === p.milestoneExit);
      if (!other) out.push(`prerequisite "${p.text}": unknown milestone ${p.milestoneExit}`);
      else if (milestoneStatus(g, other).status !== 'done') out.push(`prerequisite "${p.text}": milestone ${other.id} has not met its exit (it is ${milestoneStatus(g, other).status})`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- run plan
// What a run of this milestone would build, in which order, and how many agents that is.
export function runPlan(g, m, only) {
  const { ctx, cfg } = g;
  const st = milestoneStatus(g, m);
  const inMilestone = topoOrder(m.features.map((id) => ctx.byId.get(id)));
  for (const id of only || []) if (!m.features.includes(id)) throw new Failure(`feature "${id}" is not in milestone ${m.id}`);
  const openBuildGates = st.gates.filter((x) => x.blocks === 'build' && x.outcome !== 'passed');
  const features = [];
  const skipped = [];
  const chosen = new Set();
  for (const f of inMilestone) {
    const s = ctx.states.get(f.id);
    if (s.landed) continue;
    if (only && !only.includes(f.id)) continue;
    const gate = openBuildGates.find((x) => !x.features || x.features.includes(f.id));
    if (gate) { skipped.push({ id: f.id, reason: `human gate "${gate.id}" is ${gate.outcome}: ${gate.text}` }); continue; }
    const missing = f.dependsOn.filter((d) => !ctx.landed.has(d) && !chosen.has(d));
    if (missing.length) { skipped.push({ id: f.id, reason: `dependencies neither merged nor in this run: ${missing.join(', ')}` }); continue; }
    chosen.add(f.id);
    const rounds = cfg.maxRounds[f.risk];
    const reviewers = f.risk === 'high' ? ['verify', 'review'] : ['verify'];
    features.push({
      id: f.id, title: f.title, risk: f.risk, surfaces: f.surfaces, ownerVerify: f.ownerVerify,
      dependsOn: f.dependsOn.filter((d) => chosen.has(d)),
      branch: (s.record && s.record.branch) || `${ctx.prefix}${f.id}`,
      rounds, reviewers,
      resume: s.status === 'in-flight' ? s.flight.where : null,
    });
  }
  const landing = cfg.land === 'agent' ? 1 : 0;
  const min = features.reduce((n, f) => n + 2 + f.reviewers.length + landing, 0);
  const max = features.reduce((n, f) => n + 2 + f.reviewers.length + landing + f.rounds * (1 + f.reviewers.length), 0);
  const allMergedAfter = m.features.every((id) => ctx.landed.has(id) || chosen.has(id));
  return {
    milestone: { id: m.id, title: m.title, goal: m.goal, killCriterion: m.killCriterion },
    integration: ctx.integ.name,
    config: { land: cfg.land, landing: cfg.landing, pushIntegration: cfg.pushIntegration, budgetFloor: cfg.budgetFloor, models: cfg.models, featurePrefix: ctx.prefix },
    features, skipped,
    merged: m.features.filter((id) => ctx.landed.has(id)),
    // one preflight agent when the caller does not pass the preflight in, one exit agent when everything can merge
    agents: { min: min + (allMergedAfter ? 1 : 0), max: max + 1 + (allMergedAfter ? 1 : 0) },
    exitCheck: allMergedAfter,
    exitGates: st.gates.filter((x) => x.blocks === 'exit' && x.outcome !== 'passed').map(({ id, text, how }) => ({ id, text, how })),
  };
}

export function preflight(g, m, only) {
  const { ctx, cfg } = g;
  const problems = [];
  const notes = [];
  if (ctx.root !== ctx.main) problems.push(`run this from the main checkout (${ctx.main}), not from a worktree`);
  const branch = git(ctx.root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== ctx.integ.name) problems.push(`the main checkout is on "${branch}"; a run starts from the integration branch "${ctx.integ.name}"`);
  const dirty = git(ctx.root, ['status', '--porcelain']).split('\n').filter(Boolean);
  const tracked = dirty.filter((l) => !l.startsWith('??'));
  if (tracked.length) problems.push(`the working tree has ${tracked.length} uncommitted change(s) to tracked files: ${tracked.slice(0, 5).map((l) => l.slice(3)).join(', ')}`);
  if (dirty.length > tracked.length) notes.push(`${dirty.length - tracked.length} untracked file(s) in the main checkout; they are left alone`);
  if (!fs.existsSync(path.join(ctx.root, 'tools', 'gloop', 'check.mjs'))) problems.push('tools/gloop/check.mjs is missing: install the core piece with the gloop skill');
  problems.push(...prerequisiteProblems(g, m));
  const plan = runPlan(g, m, only);
  if (!plan.features.length && !plan.exitCheck) problems.push('nothing can be built: every remaining feature is held by a human gate or a missing dependency');
  // Checks that run on a schedule gate no merge, so nobody looks at them unless preflight does.
  for (const h of cfg.scheduledHealth) {
    const r = spawnSync('/bin/sh', ['-c', h.cmd], { cwd: ctx.root, encoding: 'utf8', timeout: 60_000 });
    if (r.status !== 0) problems.push(`scheduled run "${h.name}" is not healthy (\`${h.cmd}\` exited ${r.status ?? 'on timeout'}): ${((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-1)[0] || 'no output'}`);
    else notes.push(`scheduled run "${h.name}": healthy`);
  }
  if (!cfg.scheduledHealth.length) notes.push('no scheduled-run health check is configured (milestones.scheduledHealth); if the project has a nightly or scheduled CI, add one');
  for (const f of plan.features.filter((x) => x.resume)) notes.push(`${f.id} resumes: ${f.resume}`);
  for (const [id, s] of ctx.states) {
    if (s.landed && s.branch) notes.push(`cleanup owed: ${id} is merged but branch ${s.branch} still exists`);
    if (s.status === 'in-flight' && !m.features.includes(id)) notes.push(`${id} (another milestone or none) is in flight: ${s.flight.where}`);
  }
  return { ok: problems.length === 0, problems, notes, ...plan };
}

// ---------------------------------------------------------------- output
function printStatus(g, only, brief) {
  const list = only ? g.list.filter((m) => m.id === only) : g.list;
  if (only && !list.length) throw new Failure(`unknown milestone "${only}"`);
  if (!list.length) { console.log('- no milestone manifests'); return; }
  for (const m of list) {
    const s = milestoneStatus(g, m);
    console.log(`${brief ? '- ' : ''}${s.id}: ${s.title} — ${s.status} (${s.counts.merged} of ${s.counts.features} merged, ${s.counts.inFlight} in flight)`);
    const pad = brief ? '  - ' : '  ';
    for (const x of s.notDone) console.log(`${pad}feature ${x.id} is ${x.status}: ${x.why.join('; ')}`);
    for (const x of s.gates.filter((y) => y.outcome !== 'passed')) console.log(`${pad}human gate ${x.id} (blocks ${x.blocks}) ${x.outcome}: ${x.text} — how: ${x.how}`);
    for (const x of s.exit.filter((y) => y.status !== 'met')) console.log(`${pad}exit ${x.id} ${x.status}: ${x.text} — how: ${x.how}`);
    if (!brief) {
      for (const x of s.exit.filter((y) => y.status === 'met')) console.log(`  exit ${x.id} met: ${x.evidence} (${x.last.at.slice(0, 10)}, at ${short(x.last.head)})`);
      if (s.killCriterion) console.log(`  kill criterion: ${s.killCriterion}`);
    }
  }
}

function printPlan(p, pre) {
  console.log(`Milestone ${p.milestone.id}: ${p.milestone.title}`);
  console.log(`Goal: ${p.milestone.goal}`);
  console.log(`Integration branch: ${p.integration}   landing: ${p.config.landing} by ${p.config.land === 'agent' ? 'the land agent' : 'the main session'}\n`);
  console.log(`To build (${p.features.length}), in dependency order:`);
  for (const f of p.features) console.log(`  ${f.id}  [${f.risk}]  reviewers: ${f.reviewers.join(' + ')}, up to ${f.rounds} fix round(s)${f.dependsOn.length ? `  after ${f.dependsOn.join(', ')}` : ''}${f.resume ? `  RESUMES: ${f.resume}` : ''}`);
  if (p.merged.length) console.log(`Already merged (${p.merged.length}): ${p.merged.join(', ')}`);
  for (const s of p.skipped) console.log(`Not in this run: ${s.id}: ${s.reason}`);
  for (const x of p.exitGates) console.log(`Human gate for the exit (does not block building): ${x.id}: ${x.text}`);
  console.log(`\nExpected agents: ${p.agents.min} if every review passes first time, at most ${p.agents.max} with every fix round used.`);
  console.log('The owner must say go to this number before the run starts.');
  if (p.milestone.killCriterion) console.log(`Kill criterion: ${p.milestone.killCriterion}`);
  if (pre) {
    console.log('');
    pre.notes.forEach((n) => console.log(`note: ${n}`));
    pre.problems.forEach((x) => console.log(`PROBLEM: ${x}`));
    console.log(pre.ok ? 'preflight: ok' : `preflight: ${pre.problems.length} problem(s); do not start the run`);
  }
}

function record(g, m, entry) {
  const file = path.join(g.ctx.root, 'milestones', `${m.id}.evidence.jsonl`);
  const full = { ...entry, at: now(), head: git(g.ctx.root, ['rev-parse', g.ctx.integ.ref]) };
  fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
  console.log(`${m.id}: ${entry.kind} ${entry.id} recorded as ${entry.outcome} (milestones/${m.id}.evidence.jsonl; commit it). Milestone is now ${milestoneStatus(g, m).status}.`);
}

// ---------------------------------------------------------------- cli
const USAGE = `usage: node tools/gloop/milestones.mjs <command>

read:
  validate [--json]                         check every manifest under milestones/ (and features/)
  status [<milestone>] [--json] [--brief]   derived: not_started, in_progress, exit_pending, done
  next                                      the first milestone that is not done
  plan <milestone> [--features a,b] [--json]
                                            what a run would build, and the expected agent count
  preflight <milestone> [--features a,b] [--json]
                                            the plan plus the checks a run needs; exit 1 when not ok
  exit <milestone> [--json]                 exit criteria with their recorded evidence

write (tracked facts only the owner or a check supplies; commit the change):
  record-gate <milestone> <gate> --outcome passed|failed --by <who> [--note <text>]
  record-exit <milestone> <exit-id> --status met|not_met --evidence <text> [--by <who>]`;

function parse(argv, options) {
  try {
    return parseArgs({ args: argv, options: { json: { type: 'boolean' }, ...options }, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}

export function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(USAGE); return 0; }
  const S = { type: 'string' };
  const table = {
    validate: {}, status: { brief: { type: 'boolean' } }, next: {}, plan: { features: S }, preflight: { features: S }, exit: {},
    'record-gate': { outcome: S, by: S, note: S }, 'record-exit': { status: S, evidence: S, by: S },
  };
  if (!table[cmd]) throw new UsageError(`unknown command "${cmd}"`);
  const { values, positionals } = parse(rest, table[cmd]);
  const g = gather();
  if (cmd === 'validate') {
    if (positionals.length) throw new UsageError('validate takes no arguments');
    if (values.json) console.log(JSON.stringify({ ok: g.errors.length === 0, errors: g.errors, milestones: g.list.length }, null, 2));
    else {
      g.errors.forEach((e) => console.log(`error: ${e}`));
      console.log(g.errors.length ? `${g.errors.length} error(s)` : `ok: ${g.list.length} milestone(s), ${g.ctx.features.length} feature(s)`);
    }
    return g.errors.length ? 1 : 0;
  }
  if (g.errors.length) {
    g.errors.forEach((e) => console.error(`error: ${e}`));
    throw new Failure('the manifests do not validate; fix them first (milestones.mjs validate)');
  }
  const pick = (id) => {
    const m = g.list.find((x) => x.id === id);
    if (!m) throw new Failure(`unknown milestone "${id}" (have: ${g.list.map((x) => x.id).join(', ') || 'none'})`);
    return m;
  };
  const only = values.features ? values.features.split(',').map((s) => s.trim()).filter(Boolean) : null;
  switch (cmd) {
    case 'status':
      if (positionals.length > 1) throw new UsageError('expected status [<milestone>]');
      if (values.json) console.log(JSON.stringify((positionals[0] ? [pick(positionals[0])] : g.list).map((m) => milestoneStatus(g, m)), null, 2));
      else printStatus(g, positionals[0], values.brief);
      return 0;
    case 'next': {
      if (positionals.length) throw new UsageError('next takes no arguments');
      const m = g.list.find((x) => !['done', 'exit_pending'].includes(milestoneStatus(g, x).status));
      const pending = g.list.filter((x) => milestoneStatus(g, x).status === 'exit_pending').map((x) => x.id);
      console.log(m ? `Next milestone: ${m.id} (${milestoneStatus(g, m).status}). Run: node tools/gloop/milestones.mjs preflight ${m.id}` : 'Every milestone has all its features merged.');
      if (pending.length) console.log(`Exit pending (features merged, exit criteria open): ${pending.join(', ')}`);
      return 0;
    }
    case 'plan': {
      if (positionals.length !== 1) throw new UsageError('expected plan <milestone>');
      const p = runPlan(g, pick(positionals[0]), only);
      if (values.json) console.log(JSON.stringify(p, null, 2));
      else printPlan(p, null);
      return 0;
    }
    case 'preflight': {
      if (positionals.length !== 1) throw new UsageError('expected preflight <milestone>');
      const p = preflight(g, pick(positionals[0]), only);
      if (values.json) console.log(JSON.stringify(p, null, 2));
      else printPlan(p, p);
      return p.ok ? 0 : 1;
    }
    case 'exit': {
      if (positionals.length !== 1) throw new UsageError('expected exit <milestone>');
      const s = milestoneStatus(g, pick(positionals[0]));
      if (values.json) { console.log(JSON.stringify(s, null, 2)); return 0; }
      console.log(`${s.id}: ${s.status} (${s.counts.merged} of ${s.counts.features} features merged)\n`);
      console.log('| Exit criterion | Status | Evidence |\n|---|---|---|');
      for (const e of s.exit) console.log(`| ${e.id}: ${e.text} | ${e.status} | ${e.evidence ? `${e.evidence} (${e.last.at.slice(0, 10)}, ${short(e.last.head)}${e.last.by ? `, ${e.last.by}` : ''})` : `how: ${e.how}`} |`);
      return 0;
    }
    case 'record-gate': {
      if (positionals.length !== 2) throw new UsageError('expected record-gate <milestone> <gate>');
      const m = pick(positionals[0]);
      if (!m.humanGates.some((x) => x.id === positionals[1])) throw new Failure(`milestone ${m.id} has no human gate "${positionals[1]}"`);
      if (!['passed', 'failed'].includes(values.outcome)) throw new UsageError('--outcome must be passed or failed');
      if (!values.by) throw new UsageError('--by "<who settled it>" is required; a human gate is settled by a person');
      record(g, m, { kind: 'gate', id: positionals[1], outcome: values.outcome, by: values.by, note: values.note || null });
      return 0;
    }
    case 'record-exit': {
      if (positionals.length !== 2) throw new UsageError('expected record-exit <milestone> <exit-id>');
      const m = pick(positionals[0]);
      if (!m.exit.some((x) => x.id === positionals[1])) throw new Failure(`milestone ${m.id} has no exit criterion "${positionals[1]}"`);
      if (!['met', 'not_met'].includes(values.status)) throw new UsageError('--status must be met or not_met');
      if (!values.evidence) throw new UsageError('--evidence "<command and result, test name, or what was seen>" is required');
      record(g, m, { kind: 'exit', id: positionals[1], outcome: values.status, evidence: values.evidence, by: values.by || null });
      return 0;
    }
    default: throw new UsageError(`unknown command "${cmd}"`);
  }
}

const invoked = process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) { console.error(`milestones.mjs: ${e.message}\n\n${USAGE}`); process.exitCode = 2; }
    else if (e instanceof Failure) { console.error(`milestones.mjs: ${e.message}`); process.exitCode = 1; }
    else throw e;
  }
}
