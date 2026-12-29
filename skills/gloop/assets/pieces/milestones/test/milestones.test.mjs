// Self-tests of the milestones piece. Run inside the skills repo: node --test <this directory>

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { PIECES, item, makeRepo } from '../../features/test/helpers.mjs';

const json = (r) => { assert.equal(r.code, 0, r.err + r.out); return JSON.parse(r.out); };
const ok = item('one', 'unit: t.test.js');

const M1 = {
  schema: 'gloop.milestone.v1', id: 'm1', title: 'First', goal: 'A person can do the thing.',
  prerequisites: [], humanGates: [
    { id: 'copy', text: 'Approve the wording.', how: 'Read docs/copy.md.', blocks: 'build', features: ['c'] },
    { id: 'phone', text: 'Try it on a phone.', how: 'Install and tap through.', blocks: 'exit' },
  ],
  features: ['a', 'b', 'c', 'd'],
  exit: [{ id: 'gates', text: 'All gates green.', how: 'node tools/gloop/check.mjs --all' }, { id: 'real', text: 'Works on a phone.', how: 'Human gate phone.', gate: 'phone' }],
  killCriterion: 'Two fix rounds do not make the sync test deterministic.',
};

// m1: a <- b (high), c (low, held by gate copy), d (normal, depends on x which is outside and unmerged)
function sample(extra = {}) {
  const repo = makeRepo({ pieces: ['features', 'milestones'], ...extra });
  repo.write('tools/gloop/check.mjs', '// stand-in for core\n');
  repo.write('t.test.js', 'test\n');
  repo.feature({ id: 'a', title: 'A', acceptance: [ok] });
  repo.feature({ id: 'b', title: 'B', risk: 'high', dependsOn: ['a'], acceptance: [ok] });
  repo.feature({ id: 'c', title: 'C', risk: 'low', acceptance: [ok] });
  repo.feature({ id: 'x', title: 'X', acceptance: [ok] });
  repo.feature({ id: 'd', title: 'D', dependsOn: ['x'], acceptance: [ok] });
  repo.write('milestones/m1.json', JSON.stringify(M1, null, 2));
  repo.commit('docs: m1');
  return repo;
}

test('piece.json: files exist, engines carry the header (after `meta` or the frontmatter where the format owns line 1)', () => {
  const dir = path.join(PIECES, 'milestones');
  const piece = JSON.parse(fs.readFileSync(path.join(dir, 'piece.json'), 'utf8'));
  assert.deepEqual(piece.requires, ['core', 'features']);
  for (const f of piece.files) {
    const lines = fs.readFileSync(path.join(dir, f.from), 'utf8').split('\n');
    assert.equal(lines.slice(0, 2).some((l) => l.includes('gloop-engine')), f.kind === 'engine', f.from);
  }
  // The two formats that own their first line keep it: the Workflow runtime needs `export const meta`, a skill needs `---`.
  assert.match(fs.readFileSync(path.join(dir, 'files/gloop-milestone.js'), 'utf8'), /^export const meta = \{ \/\/ gloop-engine\n/);
  assert.match(fs.readFileSync(path.join(dir, 'files/skill/milestone-skill.md'), 'utf8'), /^---\n# gloop-engine\nname: gloop-milestone\n/);
  assert.ok(fs.readFileSync(path.join(dir, piece.agentsMd), 'utf8').split('\n').length <= 15);
});

test('status is derived through not_started, in_progress, exit_pending and done; evidence is the only stored fact', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  const status = () => json(repo.milestones(['status', 'm1', '--json']))[0];
  assert.equal(status().status, 'not_started');
  repo.features(['phase', 'a', 'plan', '--start']);
  assert.equal(status().status, 'in_progress');
  for (const id of ['x', 'a', 'b', 'c']) repo.land(`feat: ${id}`, id);
  assert.equal(status().status, 'in_progress');
  repo.commit('feat: d\n\nFeature: d');
  let s = status();
  assert.equal(s.status, 'exit_pending', 'all merged, d has no stamp');
  assert.deepEqual(s.notDone.map((x) => [x.id, x.status]), [['d', 'merged-unproven']]);
  repo.land('fix: d', 'd');
  assert.equal(status().status, 'exit_pending', 'exit criteria are open');
  assert.equal(repo.milestones(['record-exit', 'm1', 'gates', '--status', 'met']).code, 2, 'evidence is required');
  assert.equal(repo.milestones(['record-gate', 'm1', 'phone', '--outcome', 'passed']).code, 2, 'a person is named');
  assert.equal(repo.milestones(['record-exit', 'm1', 'gates', '--status', 'met', '--evidence', 'check --all: 4 gates ok']).code, 0);
  assert.equal(repo.milestones(['record-exit', 'm1', 'real', '--status', 'not_met', '--evidence', 'crashed on rename', '--by', 'owner']).code, 0);
  s = status();
  assert.equal(s.status, 'exit_pending');
  assert.deepEqual(s.exit.map((e) => e.status), ['met', 'not_met']);
  const r = repo.milestones(['record-exit', 'm1', 'real', '--status', 'met', '--evidence', 'renamed twice, reinstalled', '--by', 'owner']);
  assert.match(r.out, /Milestone is now done\./);
  assert.equal(status().status, 'done');
  const lines = repo.read('milestones/m1.evidence.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.id, l.outcome]), [['gates', 'met'], ['real', 'not_met'], ['real', 'met']], 'a failed check stays on record');
  assert.match(repo.milestones(['exit', 'm1']).out, /\| real: Works on a phone\. \| met \| renamed twice, reinstalled \(\d{4}-\d\d-\d\d, [0-9a-f]{8}, owner\) \|/);
  assert.doesNotMatch(repo.read('milestones/m1.json'), /"status"/);
});

test('plan: dependency order, gate-held and out-of-run features left out with the reason, agent count by risk', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  const p = json(repo.milestones(['plan', 'm1', '--json']));
  assert.deepEqual(p.features.map((f) => [f.id, f.risk, f.rounds, f.reviewers.join('+'), f.dependsOn.join()]), [['a', 'normal', 2, 'verify', ''], ['b', 'high', 2, 'verify+review', 'a']]);
  assert.deepEqual(p.skipped.map((s) => s.id), ['c', 'd']);
  assert.match(p.skipped[0].reason, /human gate "copy" is pending/);
  assert.match(p.skipped[1].reason, /dependencies neither merged nor in this run: x/);
  // a: plan+build+verify+land = 4, +2 rounds x (fix+verify) = 8. b: 5, +2 x 3 = 11. No exit check: c and d stay out.
  assert.deepEqual(p.agents, { min: 9, max: 20 });
  assert.equal(p.exitCheck, false);
  assert.deepEqual(p.exitGates.map((g) => g.id), ['phone']);
  assert.equal(p.features[0].branch, 'feature-a');
  const text = repo.milestones(['plan', 'm1']).out;
  assert.match(text, /Expected agents: 9 if every review passes first time, at most 20 with every fix round used\./);
  assert.match(text, /The owner must say go to this number before the run starts\./);

  repo.milestones(['record-gate', 'm1', 'copy', '--outcome', 'passed', '--by', 'owner', '--note', 'fine']);
  repo.land('feat: x', 'x');
  const q = json(repo.milestones(['plan', 'm1', '--json']));
  assert.deepEqual(q.features.map((f) => f.id), ['a', 'b', 'c', 'd']);
  assert.equal(q.exitCheck, true);
  assert.deepEqual(q.agents, { min: 9 + 4 + 4 + 1, max: 20 + 6 + 8 + 1 });
  const sub = json(repo.milestones(['plan', 'm1', '--features', 'b', '--json']));
  assert.deepEqual(sub.features, []);
  assert.match(sub.skipped[0].reason, /neither merged nor in this run: a/);
  assert.equal(repo.milestones(['plan', 'm1', '--features', 'x']).code, 1, 'x is not in m1');
});

test('plan with milestones.land = "main" counts no land agents', (t) => {
  const repo = sample({ config: { milestones: { land: 'main', maxRounds: { normal: 1 } } } });
  t.after(repo.cleanup);
  const p = json(repo.milestones(['plan', 'm1', '--json']));
  assert.equal(p.config.land, 'main');
  assert.deepEqual(p.agents, { min: 3 + 4, max: 3 + 2 + 4 + 6 + 1 });
});

test('preflight is derived from git: branch, dirty tree, prerequisites, resume notes, cleanup owed', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  let p = repo.milestones(['preflight', 'm1', '--json']);
  assert.equal(p.code, 0, p.out);
  assert.equal(JSON.parse(p.out).ok, true);
  assert.ok(JSON.parse(p.out).notes.some((n) => /no scheduled-run health check is configured/.test(n)));
  assert.match(JSON.parse(p.out).milestone.killCriterion, /^Two fix rounds/);

  repo.write('t.test.js', 'changed\n');
  repo.write('scratch.txt', 'x\n');
  repo.features(['phase', 'a', 'build', '--start']);
  repo.git('branch', 'feature-x');
  repo.git('checkout', '-q', '-b', 'side');
  const m = { ...M1, prerequisites: [{ text: 'X is in', features: ['x'] }, { text: 'm0 is finished', milestoneExit: 'm0' }] };
  repo.write('milestones/m1.json', JSON.stringify(m));
  repo.write('milestones/m0.json', JSON.stringify({ ...M1, id: 'm0', features: ['x'], humanGates: [], exit: [M1.exit[0]] }));
  p = repo.milestones(['preflight', 'm1', '--json']);
  assert.equal(p.code, 1);
  const { problems, notes } = JSON.parse(p.out);
  const has = (list, re) => assert.ok(list.some((x) => re.test(x)), `missing ${re}\n${list.join('\n')}`);
  has(problems, /the main checkout is on "side"; a run starts from the integration branch "dev"/);
  has(problems, /uncommitted change\(s\) to tracked files: .*t\.test\.js/);
  has(problems, /prerequisite "X is in": not merged: x/);
  has(problems, /prerequisite "m0 is finished": milestone m0 has not met its exit \(it is in_progress\)/);
  has(notes, /untracked file\(s\) in the main checkout/);
  has(notes, /a resumes: stopped inside build/);
  has(notes, /x \(another milestone or none\) is in flight: a branch exists but no phase was recorded/);
  assert.match(repo.milestones(['preflight', 'm1']).out, /PROBLEM: .*\n[\s\S]*preflight: 4 problem\(s\); do not start the run/);
});

test('preflight includes scheduled-run health, and refuses to run from a worktree or without the check runner', (t) => {
  const repo = sample({ config: { milestones: { scheduledHealth: [{ name: 'nightly', cmd: 'test -f .gloop/nightly-ok' }] } } });
  t.after(repo.cleanup);
  let p = JSON.parse(repo.milestones(['preflight', 'm1', '--json']).out);
  assert.equal(p.ok, false);
  assert.match(p.problems.join('\n'), /scheduled run "nightly" is not healthy \(`test -f \.gloop\/nightly-ok` exited 1\)/);
  repo.write('.gloop/nightly-ok', '');
  p = JSON.parse(repo.milestones(['preflight', 'm1', '--json']).out);
  assert.equal(p.ok, true);
  assert.ok(p.notes.includes('scheduled run "nightly": healthy'));

  const wt = `${repo.root}-wt`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  repo.git('worktree', 'add', '-q', '--detach', wt);
  assert.match(JSON.parse(repo.milestones(['preflight', 'm1', '--json'], { cwd: wt }).out).problems.join('\n'), /run this from the main checkout/);
  repo.git('worktree', 'remove', '--force', wt);
  repo.git('rm', '-q', 'tools/gloop/check.mjs');
  repo.commit('chore: drop check');
  assert.match(JSON.parse(repo.milestones(['preflight', 'm1', '--json']).out).problems.join('\n'), /check\.mjs is missing: install the core piece/);
});

test('validate: every schema rule has its error', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  assert.equal(repo.milestones(['validate']).out.trim(), 'ok: 1 milestone(s), 5 feature(s)');
  const w = (id, over) => repo.write(`milestones/${id}.json`, JSON.stringify({ ...M1, id, humanGates: [], features: ['x'], exit: [M1.exit[0]], ...over }));
  w('stored', { status: 'done', features: ['a'] });
  w('shape', { title: '', features: [], exit: [], killCriterion: undefined, extra: 1 });
  w('ghost', { features: ['nope'] });
  w('gate', { humanGates: [{ id: 'g', text: 't', how: 'h' }, { id: 'h', text: 't', how: 'h', blocks: 'exit', outcome: 'passed' }, { id: 'i', text: 't' }], exit: [{ id: 'e', text: 't', how: 'h', gate: 'zz' }, { id: 'f', text: 't' }] });
  w('pre', { prerequisites: ['M0 is done'] });
  w('wave', { features: ['a', 'b'], waves: [['b'], ['a']] });
  w('wave2', { features: ['c', 'd'], waves: [['c']] });
  repo.write('milestones/misnamed.json', JSON.stringify({ ...M1, id: 'other', features: ['x'] }));
  repo.write('milestones/broken.json', '{');
  const r = repo.milestones(['validate', '--json']);
  assert.equal(r.code, 1);
  const { errors } = JSON.parse(r.out);
  const has = (re) => assert.ok(errors.some((e) => re.test(e)), `missing error ${re}\n${errors.join('\n')}`);
  has(/stored\.json: stored status field "status" is not allowed; milestone status is derived/);
  has(/stored\.json: feature "a" is already in milestone m1/);
  has(/shape\.json: "title" is required/);
  has(/shape\.json: a milestone has at least one feature/);
  has(/shape\.json: a milestone has at least one exit criterion/);
  has(/shape\.json: "killCriterion" is required/);
  has(/shape\.json: unknown key "extra"/);
  has(/ghost\.json: feature "nope" has no manifest under features\//);
  has(/gate\.json humanGates\[0\] \(g\): "blocks" must be "build"/);
  has(/gate\.json humanGates\[1\] \(h\): unknown key "outcome"; outcomes are recorded with milestones\.mjs record-gate/);
  has(/gate\.json humanGates\[2\]: needs id, text and how/);
  has(/gate\.json exit\[0\] \(e\): "gate" names unknown human gate "zz"/);
  has(/gate\.json exit\[1\]: needs id, text and how/);
  has(/pre\.json prerequisites\[0\]: needs "text" and "features"/);
  has(/wave2\.json: "waves" must hold every feature of the milestone exactly once/);
  has(/misnamed\.json: the file must be named after its id \(milestones\/other\.json\)/);
  has(/broken\.json: does not parse/);
  assert.equal(repo.milestones(['status']).code, 1, 'nothing is derived from manifests that do not validate');
  for (const f of fs.readdirSync(path.join(repo.root, 'milestones'))) if (!['m1.json', 'wave.json', 'README.md'].includes(f)) fs.rmSync(path.join(repo.root, 'milestones', f));
  repo.write('milestones/m1.json', JSON.stringify({ ...M1, features: ['c', 'd'], humanGates: [M1.humanGates[1]] }));
  const again = JSON.parse(repo.milestones(['validate', '--json']).out).errors;
  assert.deepEqual(again, ['milestones/wave.json: b (wave 1) depends on a (wave 2); a dependency sits in an earlier wave']);
});

test('status --brief feeds the generated handoff with pending human gates and exit items', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  const h = repo.features(['handoff']).out;
  assert.match(h, /## Milestones and human gates\n\n- m1: First — not_started \(0 of 4 merged, 0 in flight\)\n {2}- human gate copy \(blocks build\) pending: Approve the wording\. — how: Read docs\/copy\.md\.\n {2}- human gate phone \(blocks exit\) pending/);
  assert.match(h, / {2}- exit gates pending: All gates green\./);
  assert.match(repo.milestones(['next']).out, /Next milestone: m1 \(not_started\)\. Run: node tools\/gloop\/milestones\.mjs preflight m1/);
});

test('the project meta-test passes on the installed piece and fails on a stored status', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const meta = () => spawnSync(process.execPath, ['--test', 'tools/gloop/test/milestones.meta.test.mjs'], { cwd: repo.root, encoding: 'utf8', env });
  const first = meta();
  assert.equal(first.status, 0, first.stdout);
  assert.match(first.stdout, /# pass 7/);
  repo.write('milestones/m1.json', JSON.stringify({ ...M1, status: 'exit_pending' }));
  const r = meta();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /stored status/);
});

test('unknown flags and commands exit 2', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  assert.equal(repo.milestones(['status', '--force']).code, 2);
  assert.equal(repo.milestones(['run']).code, 2);
  assert.equal(repo.milestones(['plan']).code, 2);
  assert.equal(repo.milestones(['plan', 'm9']).code, 1);
  assert.equal(repo.milestones([]).code, 0);
});
