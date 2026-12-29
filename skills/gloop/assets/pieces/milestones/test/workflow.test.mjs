// The Workflow script, run in a stand-in for the Workflow runtime: agent() answers come from a table.
// This checks the control flow (consent, no plan no build, fix rounds, one landing at a time, dependants
// of a failure). It does not prove the script runs in the real runtime; that needs Claude Code.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { PIECES } from '../../features/test/helpers.mjs';

const SOURCE = fs.readFileSync(path.join(PIECES, 'milestones', 'files', 'gloop-milestone.js'), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

const feature = (id, over = {}) => ({ id, title: id.toUpperCase(), risk: 'normal', dependsOn: [], branch: `feature-${id}`, rounds: 2, reviewers: ['verify'], resume: null, ownerVerify: false, ...over });
const preflight = (features, over = {}) => ({
  ok: true, problems: [], notes: [], integration: 'dev', milestone: { id: 'm1', killCriterion: 'K' },
  config: { land: 'agent', landing: 'merge', pushIntegration: false, budgetFloor: 1000, models: {}, featurePrefix: 'feature-' },
  features, skipped: [], merged: [], agents: { min: 4 * features.length, max: 8 * features.length + 2 }, exitCheck: true, ...over,
});

// answer(label, prompt, opts) -> value; default answers make everything pass first time.
async function run(args, answer = () => undefined, { remaining = Infinity, total = null } = {}) {
  const calls = [];
  let landing = 0;
  let maxLanding = 0;
  const agent = async (prompt, opts = {}) => {
    calls.push({ label: opts.label, prompt, opts });
    const isLand = opts.label.startsWith('land ');
    if (isLand) { landing += 1; maxLanding = Math.max(maxLanding, landing); }
    await new Promise((r) => setTimeout(r, isLand ? 5 : 1));
    if (isLand) landing -= 1;
    const given = answer(opts.label, prompt, opts);
    if (given !== undefined) return given;
    const kind = opts.label.split(' ')[0];
    return {
      preflight: null, plan: { verdict: 'ready', planFile: 'plan.md', issues: [] }, build: { status: 'done' }, fix: { status: 'done' },
      verify: { pass: true, findings: [] }, risk: { pass: true, findings: [] }, land: { status: 'merged', commit: 'abc' },
      exit: { status: 'exit_pending', criteria: [{ id: 'gates', status: 'met', evidence: 'ok' }] },
    }[kind];
  };
  const parallel = (thunks) => Promise.all(thunks.map((t) => t().catch(() => null)));
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow', SOURCE.replace(/^export const meta/, 'const meta'));
  const result = await fn(agent, parallel, null, () => {}, () => {}, args, { total, remaining: () => remaining, spent: () => 0 }, null);
  return { result, calls, labels: calls.map((c) => c.label), maxLanding };
}

test('without the owner\'s go and an agreed agent count the run spends nothing and says what to ask', async () => {
  for (const args of ['m1', { milestone: 'm1' }, { milestone: 'm1', go: 'go' }, { milestone: 'm1', agents: 10 }]) {
    const { result, calls } = await run(args);
    assert.equal(result.stopped, 'consent');
    assert.equal(calls.length, 0);
    assert.match(result.next, /milestones\.mjs preflight m1/);
  }
  await assert.rejects(run({}), /args\.milestone is required/);
});

test('a preflight that needs more agents than the owner agreed to stops before any feature starts', async () => {
  const { result, calls } = await run({ milestone: 'm1', go: 'go', agents: 5, preflight: preflight([feature('a')]) });
  assert.equal(result.stopped, 'consent');
  assert.match(result.next, /up to 10 agents; the owner agreed to 5/);
  assert.equal(calls.length, 0);
});

test('preflight comes from the script through one relay agent when the caller did not pass it; not ok stops the run', async () => {
  const { result, calls } = await run({ milestone: 'm1', go: 'go', agents: 50, features: ['a'] }, (label) => (label === 'preflight m1' ? preflight([], { ok: false, problems: ['dirty tree'] }) : undefined));
  assert.deepEqual(result, { milestone: 'm1', stopped: 'preflight', problems: ['dirty tree'], notes: [] });
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /node tools\/gloop\/milestones\.mjs preflight m1 --features a --json/);
  assert.match(calls[0].prompt, /do not check git yourself/);
});

test('happy path: plan, build in a worktree, verify, land, exit; dependants wait; landings never overlap', async () => {
  const fs3 = [feature('a'), feature('b', { dependsOn: ['a'] }), feature('c'), feature('d', { risk: 'high', reviewers: ['verify', 'review'], ownerVerify: true })];
  const { result, labels, calls, maxLanding } = await run({ milestone: 'm1', go: 'yes, 40 is fine', agents: 40, preflight: preflight(fs3) });
  assert.deepEqual(Object.fromEntries(Object.entries(result.features).map(([k, v]) => [k, v.status])), { a: 'merged', b: 'merged', c: 'merged', d: 'merged' });
  assert.equal(maxLanding, 1, 'landing is serialised');
  assert.ok(labels.indexOf('plan b') > labels.indexOf('land a'), 'b starts only after a has merged');
  assert.ok(labels.includes('risk review d r0') && !labels.includes('risk review a r0'), 'the second reviewer runs for high risk only');
  assert.equal(labels[labels.length - 1], 'exit m1');
  assert.deepEqual(result.ownerVerify, ['d']);
  assert.equal(result.go, 'yes, 40 is fine');
  for (const c of calls) {
    assert.equal('isolation' in c.opts, false, `${c.label}: the feature has one named worktree, made by the project's helper, not a throwaway one`);
    assert.equal('model' in c.opts, false, 'no model unless the config names one');
    if (!/^(risk|exit)/.test(c.label)) assert.match(c.prompt, /features\.mjs phase \w+ (plan|build|verify|fix|land) --start/, `${c.label} records its phase`);
    assert.match(c.prompt, /never run tools\/gloop\/go\.mjs/);
  }
  const verify = calls.find((c) => c.label === 'verify a r0').prompt;
  assert.match(verify, /You do not rebuild and you do not run the gates again/);
  assert.match(verify, /features\.mjs gates a --ref feature-a`[^\n]*exits 0 only when every one of them is stamped/);
  const land = calls.find((c) => c.label === 'land a').prompt;
  assert.match(land, /check\.mjs --changed --base dev --level all/);
  assert.match(land, /checklist a --ref feature-a --strict/);
  assert.match(land, /features\.mjs cleanup a` \(after the land phase has ended/);
  assert.match(calls.find((c) => c.label === 'build a').prompt, /worktree\.mjs new feature-a/);
  assert.match(land, /Do not push\./);
});

test('no plan, no build; a decision for the owner holds that feature and its dependants, the rest goes on', async () => {
  const fs3 = [feature('a'), feature('b', { dependsOn: ['a'] }), feature('c'), feature('d')];
  const { result, labels } = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: preflight(fs3) }, (label) => {
    if (label === 'plan a') return { verdict: 'needs_decision', issues: ['item two contradicts item one'], question: 'Which wins?' };
    if (label === 'plan d') return null;
    return undefined;
  });
  assert.equal(result.features.a.status, 'needs_decision');
  assert.equal(result.features.b.status, 'skipped');
  assert.equal(result.features.c.status, 'merged');
  assert.equal(result.features.d.status, 'failed');
  assert.match(result.features.d.reason, /plan step returned nothing/);
  assert.deepEqual(result.needsOwner, [{ feature: 'a', question: 'Which wins?' }]);
  assert.ok(!labels.includes('build a') && !labels.includes('build d') && !labels.includes('plan b'));
  assert.ok(!labels.includes('exit m1'), 'no exit check when not everything merged');
  assert.equal(result.exit, null);
});

test('fix loop: bounded by the feature\'s rounds; pass=false without a finding blocks; minors become follow-ups', async () => {
  const major = { severity: 'major', where: 'x.js:1', problem: 'no test for item two' };
  const minor = { severity: 'minor', where: 'x.js:9', problem: 'name' };
  const fs3 = [feature('a'), feature('b', { rounds: 1, risk: 'low' }), feature('c')];
  const { result, labels, calls } = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: preflight(fs3) }, (label) => {
    if (label === 'verify a r0') return { pass: false, findings: [major, minor] };
    if (label === 'verify a r1') return { pass: true, findings: [minor] };
    if (label.startsWith('verify b')) return { pass: false, findings: [] };
    if (label === 'verify c r0') return null;
    if (label === 'fix c r1') return { status: 'blocked', blocker: 'needs a paid service' };
    return undefined;
  });
  assert.equal(result.features.a.status, 'merged');
  assert.equal(result.features.a.rounds, 1);
  assert.deepEqual(result.followUps, [{ feature: 'a', ...minor }]);
  assert.match(calls.find((c) => c.label === 'fix a r1').prompt, /1\. \[major\] x\.js:1: no test for item two/);
  assert.equal(result.features.b.status, 'failed');
  assert.equal(result.features.b.reason, 'findings remain after 1 fix round(s)');
  assert.match(result.features.b.findings[0].problem, /pass=false without a blocking finding/);
  assert.deepEqual(labels.filter((l) => / b /.test(`${l} `) || l.endsWith(' b') || l.includes(' b r')), ['plan b', 'build b', 'verify b r0', 'fix b r1', 'verify b r1']);
  assert.equal(result.features.c.status, 'failed');
  assert.equal(result.features.c.reason, 'needs a paid service');
  assert.ok(!labels.includes('land b') && !labels.includes('land c'));
});

test('a blocked landing fails the feature and skips what depends on it; land: false and milestones.land = "main" stop at verified', async () => {
  const fs3 = [feature('a'), feature('b', { dependsOn: ['a'] })];
  let r = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: preflight(fs3) }, (label) => (label === 'land a' ? { status: 'blocked', blocker: 'gate ios-ui red twice' } : undefined));
  assert.equal(r.result.features.a.reason, 'gate ios-ui red twice');
  assert.equal(r.result.features.b.status, 'skipped');
  r = await run({ milestone: 'm1', go: 'go', agents: 40, land: false, preflight: preflight([feature('a')]) });
  assert.equal(r.result.features.a.status, 'verified');
  assert.ok(!r.labels.some((l) => l.startsWith('land')));
  const pre = preflight([feature('a')]);
  pre.config.land = 'main';
  r = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: pre });
  assert.equal(r.result.features.a.status, 'verified');
});

test('budget floor defers a feature; models and pull-request landing come from the config', async () => {
  let r = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: preflight([feature('a')]) }, undefined, { total: 5000, remaining: 500 });
  assert.equal(r.result.features.a.status, 'deferred');
  assert.equal(r.calls.length, 0);
  const pre = preflight([feature('a')]);
  pre.config.models = { build: 'model-b', verify: 'model-v' };
  pre.config.landing = 'pr';
  r = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: pre });
  assert.equal(r.calls.find((c) => c.label === 'build a').opts.model, 'model-b');
  assert.equal(r.calls.find((c) => c.label === 'verify a r0').opts.model, 'model-v');
  assert.equal('model' in r.calls.find((c) => c.label === 'plan a').opts, false);
  assert.match(r.calls.find((c) => c.label === 'land a').prompt, /open a pull request against dev/);
});

test('a feature an earlier session left half built is told to resume, not restart', async () => {
  const { calls } = await run({ milestone: 'm1', go: 'go', agents: 40, preflight: preflight([feature('a', { resume: 'stopped inside build (started 2026-01-05T10:00:00Z, never ended)' })]) });
  assert.match(calls.find((c) => c.label === 'build a').prompt, /An earlier session worked on this feature and stopped: stopped inside build .* Do not start over\./);
  assert.match(calls.find((c) => c.label === 'build a').prompt, /If it exists, continue in it\./);
});
