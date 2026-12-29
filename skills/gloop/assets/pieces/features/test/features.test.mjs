// Self-tests of the features piece. Run inside the skills repo: node --test <this directory>

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { PIECES, item, makeRepo } from './helpers.mjs';

const json = (r) => { assert.equal(r.code, 0, r.err + r.out); return JSON.parse(r.out); };
const statusOf = (repo) => Object.fromEntries(json(repo.features(['status', '--json'])).features.map((f) => [f.id, f]));

// a (landed, proven) <- b (in flight) <- c (blocked); d (ready); e (landed, owner must look)
function sample() {
  const repo = makeRepo();
  repo.feature({ id: 'a', title: 'A', acceptance: [item('one', 'unit: test/a.test.js :: adds two numbers')] });
  repo.feature({ id: 'b', title: 'B', dependsOn: ['a'], acceptance: [item('one', 'unit: test/b.test.js :: first'), item('two', 'unit: test/b.test.js :: second')] });
  repo.feature({ id: 'c', title: 'C', dependsOn: ['b'], acceptance: [item('one', 'unit: test/c.test.js')] });
  repo.feature({ id: 'd', title: 'D', acceptance: [item('one', 'unit: d works end to end')] });
  repo.feature({ id: 'e', title: 'E', ownerVerify: true, acceptance: [item('one', 'manual: the owner reads the page before release')] });
  repo.commit('docs: features a to e');
  repo.write('test/a.test.js', "test('adds two numbers', () => {})\n");
  repo.land('feat: a', 'a');
  repo.write('e.txt', 'e\n');
  repo.land('feat: e', 'e');
  return repo;
}

test('piece.json: every file it names exists, engines carry the header, the Workflow-free piece needs only core', () => {
  const dir = path.join(PIECES, 'features');
  const piece = JSON.parse(fs.readFileSync(path.join(dir, 'piece.json'), 'utf8'));
  assert.equal(piece.name, 'features');
  assert.deepEqual(piece.requires, ['core']);
  // The installer stamps `<piece>@<version>` onto the line that carries the mark.
  for (const f of piece.files) {
    const text = fs.readFileSync(path.join(dir, f.from), 'utf8');
    assert.equal(text.split('\n').slice(0, 2).some((l) => l.includes('gloop-engine')), f.kind === 'engine', `${f.from}: engine files, and only they, carry the mark in their first two lines`);
  }
  assert.ok(fs.readFileSync(path.join(dir, piece.agentsMd), 'utf8').split('\n').length <= 15, 'AGENTS.md snippet is at most 15 lines');
});

test('status is derived: merged, awaiting the owner, in flight, blocked by a dependency, ready', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('branch', 'feature-b');
  assert.equal(repo.features(['phase', 'b', 'plan', '--start']).code, 0);
  const s = statusOf(repo);
  assert.equal(s.a.status, 'done');
  assert.equal(s.b.status, 'in-flight');
  assert.equal(s.c.status, 'blocked');
  assert.deepEqual(s.c.waiting, ['b']);
  assert.equal(s.d.status, 'ready');
  assert.equal(s.e.status, 'awaiting-owner');
  const text = repo.features(['status']).out;
  assert.match(text, /5 feature\(s\): /);
  assert.match(text, /^c\s+blocked\s+waits for b$/m);
});

test('a feature becomes done only through a commit on the integration branch; a trailer on a side branch does not count', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('checkout', '-q', '-b', 'feature-d');
  repo.write('d.test.js', "it('d works end to end')\n");
  repo.land('feat: d', 'd');
  repo.git('checkout', '-q', 'dev');
  assert.equal(statusOf(repo).d.status, 'in-flight', 'not merged yet');
  repo.git('merge', '-q', '--ff-only', 'feature-d');
  assert.equal(statusOf(repo).d.status, 'done');
});

test('merged without proof: a missing test or a stamp that is not the merged tree is reported, not called done', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.write('d.txt', 'no test here\n');
  repo.land('feat: d', 'd');
  let d = statusOf(repo).d;
  assert.equal(d.status, 'merged-unproven');
  assert.match(d.why.join(' '), /no test on the merged tree for: one/);

  repo.write('test/b.test.js', "test('first')\ntest('second')\n");
  repo.commit('feat: b\n\nFeature: b');
  assert.match(statusOf(repo).b.why.join(' '), /no "Stamp:" trailer/);
  repo.write('more.txt', 'x\n');
  repo.commit(`fix: b\n\nFeature: b\nStamp: ${repo.tree('HEAD~1')}`);
  const b = statusOf(repo).b;
  assert.equal(b.status, 'merged-unproven');
  assert.match(b.why.join(' '), /but the merged tree is/);
});

test('owner verify: needs-fix outranks new work, a new landing asks the owner again, accepted makes it done', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  assert.equal(repo.features(['owner-verify', 'e', '--accepted']).code, 2, 'the owner\'s words are required');
  assert.equal(repo.features(['owner-verify', 'd', '--accepted', '--words', 'ok']).code, 1, 'not landed yet');
  assert.equal(repo.features(['owner-verify', 'e', '--needs-fix', '--words', 'the title is wrong']).code, 0);
  repo.commit('docs: owner looked at e');
  assert.equal(statusOf(repo).e.status, 'needs-fix');
  const next = json(repo.features(['next', '--json']));
  assert.equal(next.id, 'e');
  assert.match(next.why, /Fixes go before new work/);
  repo.write('e.txt', 'e fixed\n');
  repo.land('fix: e title', 'e');
  assert.equal(statusOf(repo).e.status, 'awaiting-owner');
  repo.features(['owner-verify', 'e', '--accepted', '--words', 'good now']);
  assert.equal(statusOf(repo).e.status, 'done');
});

test('next: a feature in flight goes before a ready one; with nothing in flight the first ready one in dependency order', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.features(['owner-verify', 'e', '--accepted', '--words', 'ok']);
  assert.equal(json(repo.features(['next', '--json'])).id, 'b');
  assert.equal(json(repo.features(['next', '--json'])).status, 'ready');
  repo.features(['phase', 'd', 'plan', '--start']);
  const n = json(repo.features(['next', '--json']));
  assert.equal(n.id, 'd');
  assert.match(n.why, /Already started/);
});

test('a session that died mid-phase is reported at that phase, with the place to resume', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  const wt = `${repo.root}-wt-b`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  repo.git('worktree', 'add', '-q', '-b', 'feature-b', wt, 'dev');
  repo.features(['phase', 'b', 'plan', '--start', '--worktree', wt]);
  fs.writeFileSync(path.join(json({ code: 0, out: JSON.stringify(repo.features(['run-dir', 'b']).out.trim()), err: '' }), 'plan.md'), '# Plan\n1. first\n2. second\n');
  repo.features(['phase', 'b', 'plan', '--end']);
  repo.features(['phase', 'b', 'build', '--start', '--note', 'starting with item one']);
  // The builder wrote the first test, committed it, started on the second, and the session died.
  repo.cwd = wt;
  repo.write('test/b.test.js', "test('first', () => {})\n", wt);
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', 'test: b first (failing)\n\nFeature: b');
  repo.write('src/b.js', '// half written\n', wt);
  repo.cwd = null;
  repo.features(['result', 'b', 'one', 'pass']);

  const b = statusOf(repo).b;
  assert.equal(b.status, 'in-flight');
  assert.equal(b.flight.phase, 'build');
  assert.equal(b.flight.inside, true);
  assert.match(b.flight.where, /^stopped inside build \(started .*, never ended\)$/);
  assert.equal(b.flight.plan, true);
  assert.equal(b.flight.worktree, wt);
  assert.equal(b.flight.uncommitted, 1);
  assert.match(b.flight.next, /^If you did not start this phase in this session and no other session is working on it, take it over first \(`node tools\/gloop\/features\.mjs phase b build --start --note resumed`\)\. A reviewer or another subagent does not: the session that sent it records the phase\. Then resume the build, do not restart it/);
  assert.match(b.flight.next, /first item whose test does not exist yet/);
  assert.match(b.flight.next, /1 uncommitted file/);

  const fs1 = json(repo.features(['feature-status', 'b', '--json']));
  assert.equal(fs1.ref, 'branch feature-b');
  assert.deepEqual(fs1.items.map((i) => [i.id, i.exists, i.green]), [['one', true, true], ['two', false, false]]);
  assert.match(fs1.items[0].result, /^pass \(recorded at this head/);
  assert.match(fs1.items[1].where, /has no "second"/);

  // The same answer from inside the worktree: records live in the main checkout.
  const fromWt = json(repo.features(['status', '--json'], { cwd: wt })).features.find((f) => f.id === 'b');
  assert.equal(fromWt.flight.phase, 'build');

  // The next session takes over: starting a phase closes the dead one as abandoned, and the history keeps it.
  // After another commit the earlier pass is stale: reported as finished earlier, not as the place to continue.
  repo.cwd = wt;
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', 'wip: b\n\nFeature: b');
  repo.cwd = null;
  const text = repo.features(['feature-status', 'b']).out;
  assert.match(text, /2 of 2 item\(s\) not proven on this head\.\n {2}test not written yet: two {2}<- work continues here\n {2}passed at an earlier commit: one {2}\(not redone/);
  const take = repo.features(['phase', 'b', 'build', '--start', '--note', 'resumed']);
  assert.match(take.out, /b: the build phase left open since .* is closed as abandoned and stays in the history/);
  const rec = JSON.parse(repo.read('.gloop/runs/b/record.json'));
  assert.deepEqual(rec.phases.map((p) => [p.phase, p.outcome || null]), [['plan', 'ok'], ['build', 'abandoned'], ['build', null]]);
  repo.git('worktree', 'remove', '--force', wt);
});

test('between phases the next phase is named; a failed verify points at the findings', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('branch', 'feature-b');
  for (const [p, flag] of [['plan', '--start'], ['plan', '--end'], ['build', '--start'], ['build', '--end']]) assert.equal(repo.features(['phase', 'b', p, flag]).code, 0);
  assert.match(statusOf(repo).b.flight.next, /Next phase is verify/);
  repo.features(['phase', 'b', 'verify', '--start']);
  const findings = JSON.stringify([{ severity: 'major', where: 'src/b.js:3', problem: 'item two has no test', evidence: 'feature-status' }, { severity: 'minor', where: 'src/b.js:9', problem: 'name' }]);
  const r = repo.features(['findings', 'b', '--round', '0', '--by', 'verifier'], { input: findings });
  assert.match(r.out, /2 finding\(s\) recorded for round 0 by verifier, 1 blocking \(round 0 now holds 2 from all reviewers, 1 blocking\)/);
  repo.features(['phase', 'b', 'verify', '--end', '--outcome', 'fail']);
  const b = statusOf(repo).b;
  assert.equal(b.flight.openFindings, 1);
  assert.match(b.flight.next, /Verify failed with 1 open finding/);
  assert.match(repo.read('.gloop/runs/b/findings.md'), /1\. \[major\] src\/b\.js:3: item two has no test \(evidence: feature-status\) — verifier/);
  assert.equal(repo.features(['phase', 'b', 'land', '--end']).code, 1, 'cannot end a phase that is not open');
  assert.equal(repo.features(['phase', 'b', 'ship', '--start']).code, 2, 'unknown phase');
});

test('feature-status: a result recorded at an older head is stale; a stamp for the exact tree proves the tests green', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('checkout', '-q', '-b', 'feature-b');
  repo.write('test/b.test.js', "test('first')\ntest('second')\n");
  repo.commit('test: b\n\nFeature: b');
  repo.features(['result', 'b', 'one', 'pass']);
  repo.write('src/b.js', 'x\n');
  repo.commit('feat: b\n\nFeature: b');
  let s = json(repo.features(['feature-status', 'b', '--json']));
  assert.match(s.items[0].result, /^stale: pass recorded at/);
  assert.equal(s.items[0].green, false);
  assert.equal(s.stamp, false);
  repo.stamp('feature-b');
  s = json(repo.features(['feature-status', 'b', '--json']));
  assert.equal(s.stamp, true);
  assert.deepEqual(s.items.map((i) => i.green), [true, true]);
  assert.match(repo.features(['feature-status', 'b']).out, /All 2 item\(s\) proven\./);
  // Merged: the landing commit's own Stamp trailer is the proof, no local stamp file needed.
  const a = json(repo.features(['feature-status', 'a', '--json']));
  assert.match(a.ref, /^merged commit /);
  assert.match(a.items[0].result, /Stamp trailer/);
});

test('handoff is generated: what landed, what is in flight and where, what waits on the owner, what is next', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.write('docs/setup.md', '# Setup\n- [x] Create the repository\n- [ ] Enrol in the developer program\n');
  const before = repo.commit('docs: setup');
  repo.write('d.test.js', "it('d works end to end')\n");
  repo.land('feat: d', 'd');
  repo.git('branch', 'feature-b');
  repo.features(['phase', 'b', 'plan', '--start']);
  repo.features(['phase', 'b', 'plan', '--end']);
  repo.features(['phase', 'b', 'build', '--start']);
  const h = repo.features(['handoff'], { now: '2026-02-01T00:00:00Z' });
  assert.equal(h.code, 0, h.err);
  assert.match(h.out, /^# Handoff\n\nGenerated 2026-02-01T00:00:00Z from git and run records/);
  assert.match(h.out, /## Last landed[^\n]*\n\n- d: D — [0-9a-f]{8} \d{4}-\d\d-\d\d — done\n- e: E — .* — awaiting-owner/);
  assert.match(h.out, /### b: B\n\n- Phase: stopped inside build \(started .*, never ended\)/);
  assert.match(h.out, /- Plan: not saved; open findings: 0/);
  assert.match(h.out, /- Acceptance: 0 of 2 proven; 0 of 2 have their test/);
  assert.match(h.out, /- Look at e \(E\)/);
  assert.match(h.out, /- Owner step Enrol in the developer program/);
  assert.match(h.out, /full text, reasons and verify commands: `node tools\/gloop\/setup\.mjs pending`/);
  assert.doesNotMatch(h.out, /Create the repository/);
  assert.match(h.out, /## Next\n\n- b: Already started/);
  assert.match(h.out, /Blocked: c \(waits for b\)/);
  const since = repo.features(['handoff', '--since', before]).out;
  assert.match(since, new RegExp(`## Landed since ${before}\\n\\n- d: D`));
  assert.doesNotMatch(since.split('## In flight')[0], /- e: E/);
  assert.equal(repo.features(['handoff', '--since', 'nope']).code, 1);
  assert.equal(repo.git('status', '--porcelain'), '', 'handoff writes nothing into the tree');
});

test('handoff lists cleanup owed for a merged feature whose branch is still there', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('branch', 'feature-a');
  assert.match(repo.features(['handoff']).out, /## Cleanup owed\n\n- a is merged but branch feature-a still exists/);
});

test('checklist names the tests; check-message refuses a landing message without every item, test and the Stamp', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('checkout', '-q', '-b', 'feature-b');
  repo.write('test/b.test.js', "test('first')\n");
  repo.commit('test: b\n\nFeature: b');
  let c = repo.features(['checklist', 'b', '--strict']);
  assert.equal(c.code, 1);
  assert.match(c.out, /- \[ \] one: Item one holds\.\n {2}- unit: test\/b\.test\.js :: first — not run/);
  assert.match(c.out, /- \[ \] two: .*\n {2}- unit: test\/b\.test\.js :: second — MISSING: test\/b\.test\.js has no "second"/);
  assert.match(c.err, /not proven: b\/one \(no stamp for this exact tree\); b\/two \(its test does not exist\)/);
  repo.write('test/b.test.js', "test('first')\ntest('second')\n");
  repo.commit('test: b second\n\nFeature: b');
  repo.stamp('HEAD');
  c = repo.features(['checklist', 'a', 'b', '--strict']);
  assert.equal(c.code, 0, c.err);
  assert.match(c.out, /## Acceptance \(a: A\)[\s\S]*## Acceptance \(b: B\)\n\n- \[x\] one/);
  const body = `feat: land b\n\n${repo.features(['checklist', 'b']).out}\nFeature: b\nStamp: ${repo.tree()}\n`;
  repo.write('.gloop/msg.txt', body);
  assert.equal(repo.features(['check-message', '.gloop/msg.txt']).code, 0);
  // A manual item may still be open at landing; it is shown unticked and does not block.
  const e = repo.features(['checklist', 'e', '--strict']);
  assert.equal(e.code, 0, e.err);
  assert.match(e.out, /- \[ \] one: .*\n {2}- manual: the owner reads the page before release — manual check, not done yet/);
  repo.write('.gloop/msg-e.txt', `fix: e\n\n${e.out}\nFeature: e\nStamp: ${repo.tree()}\n`);
  assert.equal(repo.features(['check-message', '.gloop/msg-e.txt']).code, 0);
  repo.write('.gloop/msg.txt', body.replace(/- \[x\] two[^\n]*\n[^\n]*\n/, '').replace(/^Stamp.*$/m, ''));
  const bad = repo.features(['check-message', '.gloop/msg.txt']);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /b: acceptance item two is not in the checklist/);
  assert.match(bad.out, /no "Stamp: <tree hash>" trailer/);
});

test('validate: every schema rule has its error', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  const ok = item('one', 'unit: x.test.js');
  repo.feature({ id: 'good', title: 'Good', acceptance: [ok] });
  assert.equal(repo.features(['validate']).out.trim(), 'ok: 1 feature(s)');
  repo.feature({ id: 'stored', title: 'S', status: 'done', acceptance: [{ ...ok, passes: true }] });
  repo.feature({ id: 'empty', title: 'E', acceptance: [] });
  repo.feature({ id: 'layer', title: 'L', acceptance: [item('one', 'vibes: x'), item('two', 'no layer here'), item('two', 'unit: y')] });
  repo.feature({ id: 'dep', title: 'D', dependsOn: ['ghost'], acceptance: [ok] });
  repo.feature({ id: 'x', title: 'X', dependsOn: ['z'], acceptance: [ok] });
  repo.feature({ id: 'y', title: 'Y', dependsOn: ['x'], acceptance: [ok] });
  repo.feature({ id: 'z', title: 'Z', dependsOn: ['y'], acceptance: [ok] });
  repo.feature({ id: 'shape', title: '', risk: 'huge', surfaces: [], ownerVerify: 'yes', extra: 1, specRefs: ['docs/none.md#H'], acceptance: [ok] });
  repo.feature({ id: 'claims', title: 'C', acceptance: [{ ...ok, spec: ['AUTH-1', 'LIST-12a'] }, { ...item('two', 'unit: y'), spec: ['auth-1'] }, { ...item('three', 'unit: z'), spec: [] }] });
  repo.write('features/twin.json', JSON.stringify({ schema: 'gloop.feature.v1', id: 'good', title: 'Twin', risk: 'low', dependsOn: [], surfaces: ['web'], ownerVerify: false, acceptance: [ok] }));
  repo.write('features/old.json', JSON.stringify({ id: 'old' }));
  repo.write('features/broken.json', '{');
  repo.feature({ id: 'big', title: 'Big', surfaces: ['ios', 'android'], acceptance: [1, 2, 3, 4, 5, 6].map((n) => item(`i${n}`, 'unit: x.test.js')) });
  const r = repo.features(['validate', '--json']);
  assert.equal(r.code, 1);
  const { errors, warnings } = JSON.parse(r.out);
  const has = (re) => assert.ok(errors.some((e) => re.test(e)), `missing error ${re}\n${errors.join('\n')}`);
  has(/stored\.json \(stored\): stored status field "status" is not allowed; status is derived/);
  has(/stored\.json \(stored\) acceptance\[0\]: stored status field "passes"/);
  has(/empty\.json \(empty\): at least one acceptance item is required/);
  has(/layer.*acceptance\[0\]: test layer "vibes" is not one of/);
  has(/layer.*acceptance\[1\]: "test" must be "<layer>: <file or test name>"/);
  has(/layer.*acceptance\[2\]: duplicate acceptance id "two"/);
  has(/\(dep\): depends on unknown feature "ghost"/);
  has(/dependency cycle: x -> z -> y -> x/);
  has(/\(shape\): "title" is required/);
  has(/\(shape\): "risk" must be one of low, normal, high/);
  has(/\(shape\): "surfaces" names at least one surface/);
  has(/\(shape\): "ownerVerify" must be true or false/);
  has(/\(shape\): unknown key "extra"/);
  has(/\(shape\): specRefs "docs\/none\.md#H": file not found/);
  has(/\(claims\) acceptance\[1\]: "spec" must be a list of spec item ids/);
  has(/\(claims\) acceptance\[2\]: "spec" must be a list of spec item ids/);
  assert.ok(!errors.some((e) => /\(claims\) acceptance\[0\]/.test(e)), 'well-formed spec ids are accepted');
  has(/twin\.json \(good\): duplicate id, also in features\/good\.json/);
  has(/old\.json: "schema" must be "gloop\.feature\.v1"/);
  has(/broken\.json: does not parse/);
  assert.ok(warnings.some((w) => /\(big\): 6 acceptance items/.test(w)));
  assert.ok(warnings.some((w) => /\(big\): covers ios and android/.test(w)));
  // Read commands refuse to derive anything from manifests that do not validate.
  assert.equal(repo.features(['status']).code, 1);
});

test('the project meta-test passes on a valid project and fails when someone stores a status or a handoff file', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  // NODE_TEST_CONTEXT is removed so the inner run reports its own exit code instead of joining this run.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const meta = () => spawnSync(process.execPath, ['--test', 'tools/gloop/test/features.meta.test.mjs'], { cwd: repo.root, encoding: 'utf8', env });
  assert.equal(meta().status, 0, meta().stdout);
  repo.write('docs/handoff.md', '# state\n');
  repo.commit('docs: handoff by hand');
  let r = meta();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /features\.mjs handoff/);
  repo.git('rm', '-q', 'docs/handoff.md');
  const f = JSON.parse(repo.read('features/d.json'));
  repo.write('features/d.json', JSON.stringify({ ...f, status: 'done' }));
  r = meta();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /stored status/);
});

test('add, split and defer keep the manifests valid', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  let r = repo.features(['add', 'f', '--title', 'F', '--risk', 'high', '--surface', 'web', '--depends', 'd', '--accept', 'one | e2e: web/e2e/f.spec.ts | The page loads | with a pipe', '--owner-verify']);
  assert.equal(r.code, 0, r.err);
  const f = JSON.parse(repo.read('features/f.json'));
  assert.deepEqual(f.acceptance, [{ id: 'one', text: 'The page loads | with a pipe', test: 'e2e: web/e2e/f.spec.ts' }]);
  assert.equal(f.ownerVerify, true);
  r = repo.features(['add', 'f2', '--title', 'F2', '--surface', 'web', '--accept', 'one | unit: f2 | Signs in | with a pipe | AUTH-1, AUTH-2', '--accept', 'two | unit: f2b | Ends with words | not ids']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(repo.read('features/f2.json')).acceptance, [{ id: 'one', text: 'Signs in | with a pipe', test: 'unit: f2', spec: ['AUTH-1', 'AUTH-2'] }, { id: 'two', text: 'Ends with words | not ids', test: 'unit: f2b' }]);
  assert.match(repo.features(['show', 'f2']).out, /spec: AUTH-1, AUTH-2/);
  r = repo.features(['add', 'g', '--title', 'G', '--surface', 'web', '--depends', 'ghost', '--accept', 'one | unit: g | G']);
  assert.equal(r.code, 1);
  assert.match(r.err, /depends on unknown feature "ghost"/);
  assert.ok(!fs.existsSync(path.join(repo.root, 'features/g.json')), 'a refused feature is not left behind');

  assert.equal(repo.features(['split', 'a', '--into', 'a1,a2']).code, 1, 'a landed feature cannot be split');
  r = repo.features(['split', 'b', '--into', 'b-ios,b-android']);
  assert.equal(r.code, 0, r.err);
  assert.ok(!fs.existsSync(path.join(repo.root, 'features/b.json')));
  assert.deepEqual(JSON.parse(repo.read('features/b-ios.json')).dependsOn, ['a']);
  assert.deepEqual(JSON.parse(repo.read('features/b-android.json')).dependsOn, ['b-ios']);
  assert.deepEqual(JSON.parse(repo.read('features/c.json')).dependsOn, ['b-android']);
  assert.equal(repo.features(['validate']).code, 0);

  assert.equal(repo.features(['defer', 'd', '--reason', 'x']).code, 1, 'f depends on d');
  assert.equal(repo.features(['defer', 'f']).code, 2, 'a reason is required');
  r = repo.features(['defer', 'f', '--reason', 'Decided by the owner: after launch']);
  assert.equal(r.code, 0, r.err);
  assert.ok(!fs.existsSync(path.join(repo.root, 'features/f.json')));
  assert.match(repo.read('features/backlog.md'), /## Deferred: F \(f\)\n\nDeferred \d{4}-\d\d-\d\d: Decided by the owner: after launch[\s\S]*"id": "f"/);
  assert.equal(repo.features(['validate']).code, 0);
});

test('unknown flags and commands exit 2; a missing integration branch is a plain error', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  assert.equal(repo.features(['status', '--force']).code, 2);
  assert.equal(repo.features(['frobnicate']).code, 2);
  assert.equal(repo.features(['show']).code, 2);
  assert.equal(repo.features(['show', 'nope']).code, 1);
  assert.equal(repo.features([]).code, 0);
  repo.write('gloop.config.json', JSON.stringify({ branches: { integration: 'trunk' } }));
  const r = repo.features(['status']);
  assert.equal(r.code, 1);
  assert.match(r.err, /integration branch "trunk" does not exist/);
});

test('day 0: in a repository without any commit, manifests can be added and nothing counts as landed', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  fs.rmSync(path.join(repo.root, '.git'), { recursive: true });
  repo.git('init', '-q', '-b', 'dev');
  const r = repo.features(['add', 'first', '--title', 'First', '--surface', 'web', '--accept', 'one | unit: first works | It works.']);
  assert.equal(r.code, 0, r.err);
  assert.match(repo.features(['status']).out, /Integration branch: dev @ no commit yet\n1 feature\(s\): 1 ready/);
  assert.match(repo.features(['handoff']).out, /## Next\n\n- first: /);
});

test('next respects the owner\'s order: add numbers manifests in the order they were added; an explicit order wins over the file name', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  // The owner asked for the notes list first and the landing page later; alphabetically "landing" sorts first.
  for (const id of ['notes-list', 'landing-benefits', 'about']) assert.equal(repo.features(['add', id, '--title', id, '--surface', 'web', '--accept', `one | unit: ${id} | works`]).code, 0);
  assert.deepEqual(['notes-list', 'landing-benefits', 'about'].map((id) => JSON.parse(repo.read(`features/${id}.json`)).order), [10, 20, 30]);
  repo.commit('docs: cut');
  const n = json(repo.features(['next', '--json']));
  assert.equal(n.id, 'notes-list');
  assert.match(n.why, /order 10 is the lowest/);
  // The owner moves one to the front; a manifest without an order goes last.
  assert.equal(repo.features(['add', 'urgent', '--title', 'U', '--order', '5', '--surface', 'web', '--accept', 'one | unit: u | works']).code, 0);
  repo.feature({ id: 'aaa-unordered', title: 'no order', acceptance: [item('one', 'unit: x')] });
  assert.equal(json(repo.features(['next', '--json'])).id, 'urgent');
  // A dependency still goes first whatever the numbers say: a blocked feature is never "ready".
  repo.feature({ id: 'zz-first-by-number', title: 'z', order: 1, dependsOn: ['about'], acceptance: [item('one', 'unit: z')] });
  assert.equal(json(repo.features(['next', '--json'])).id, 'urgent');
  repo.feature({ id: 'bad', title: 'b', order: -1, acceptance: [item('one', 'unit: b')] });
  assert.match(repo.features(['validate']).out, /"order" must be a whole number/);
  assert.equal(repo.features(['add', 'x', '--title', 'X', '--order', 'soon', '--surface', 'web', '--accept', 'one | unit: x | w']).code, 2);
});

test('phase --worktree: a relative path means the main checkout, also when the command runs inside the worktree', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('worktree', 'add', '-q', '.gloop/worktrees/feature-d', '-b', 'feature-d');
  const wt = path.join(repo.root, '.gloop/worktrees/feature-d');
  const r = repo.features(['phase', 'd', 'build', '--start', '--branch', 'feature-d', '--worktree', '.gloop/worktrees/feature-d'], { cwd: wt });
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(repo.read('.gloop/runs/d/record.json')).worktree, wt);
  assert.match(repo.features(['handoff']).out, /Worktree: .*feature-d \(exists/);
});

test('a request that is not a feature and stopped leaves a trace: the handoff and next show it until it is closed', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  assert.doesNotMatch(repo.features(['handoff']).out, /Requests that stopped/);
  assert.equal(repo.features(['request', 'add', '--kind', 'release-web', '--words', 'put the site live']).code, 2, 'the reason it stopped is required');
  assert.equal(repo.features(['request', 'add', '--kind', 'party', '--words', 'x', '--stopped', 'y']).code, 2);
  let r = repo.features(['request', 'add', '--kind', 'release-web', '--words', 'put the site live', '--stopped', 'release summary said no go: 6 owner steps open (web-hosting-project first)']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /request #1 recorded in features\/requests\.jsonl/);
  repo.features(['request', 'add', '--kind', 'release-ios', '--words', 'TestFlight please', '--stopped', 'asc-api-key is open']);
  const h = repo.features(['handoff']).out;
  assert.match(h, /## Requests that stopped before they finished \(not features\)/);
  assert.match(h, /#1 release-web: asked \d{4}-\d\d-\d\d: "put the site live"\. Stopped: release summary said no go/);
  assert.match(h, /#2 release-ios/);
  assert.match(repo.features(['next']).out, /Also open: 2 request\(s\) that are not features/);
  assert.equal(repo.features(['request', 'close', '1', '--outcome', 'shipped']).code, 2);
  assert.equal(repo.features(['request', 'close', '1', '--outcome', 'done', '--note', 'live at 1a2b3c4']).code, 0);
  assert.equal(repo.features(['request', 'close', '1', '--outcome', 'done']).code, 1, 'closing twice is refused');
  assert.equal(repo.features(['request', 'close', '9', '--outcome', 'done']).code, 1);
  assert.doesNotMatch(repo.features(['handoff']).out, /#1 release-web/);
  assert.match(repo.features(['request', 'list']).out, /^#2 release-ios/);
  assert.match(repo.features(['request', 'list', '--all']).out, /#1 release-web.*\[closed .*: done, live at 1a2b3c4\]/);
  // The file is tracked and the project meta-test accepts it.
  repo.commit('docs: requests');
  const meta = spawnSync(process.execPath, ['--test', path.join(repo.root, 'tools/gloop/test/features.meta.test.mjs')], { cwd: repo.root, encoding: 'utf8' });
  assert.equal(meta.status, 0, meta.stdout);
});

test('evidence: screenshots are copied into the run directory and listed with the feature', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.write('shot/phone.png', 'PNG');
  repo.write('shot/empty.png', '');
  const r = repo.features(['evidence', 'd', path.join(repo.root, 'shot/phone.png'), '--item', 'one', '--note', 'home, light']);
  assert.equal(r.code, 0, r.err);
  assert.equal(repo.read('.gloop/runs/d/evidence/phone.png'), 'PNG');
  assert.match(repo.features(['show', 'd']).out, /evidence \(in the run directory, evidence\/\):\n  phone\.png .* item one  \(home, light\)/);
  assert.equal(repo.features(['evidence', 'd', path.join(repo.root, 'shot/empty.png')]).code, 1);
  assert.equal(repo.features(['evidence', 'd']).code, 2);
  assert.equal(repo.features(['evidence', 'ghost', path.join(repo.root, 'shot/phone.png')]).code, 1);
});

test('an id never becomes a path outside the project: add, run-dir and every run-record command refuse it before writing', () => {
  const repo = sample();
  const outside = path.join(repo.root, '..', `escaped-${path.basename(repo.root)}.json`);
  const before = fs.readdirSync(path.join(repo.root, 'features')).sort();
  for (const id of ['../../escaped', `../../escaped-${path.basename(repo.root)}`, '/tmp/x', 'A', 'a/b', '..', 'a b', '-x']) {
    const r = repo.features(['add', id, '--title', 'T', '--accept', 'one | unit: t.js | it works']);
    assert.notEqual(r.code, 0, id);
    assert.match(r.err, /not a feature id|unknown|usage/i, id);
  }
  assert.ok(!fs.existsSync(outside), 'nothing was written outside features/');
  assert.deepEqual(fs.readdirSync(path.join(repo.root, 'features')).sort(), before, 'and nothing inside either');
  for (const args of [['run-dir', '../../../escaped-run'], ['phase', '../x', 'plan', '--start'], ['evidence', '../x', 'e.txt'], ['split', 'd', '--into', '../p,q']]) {
    const r = repo.features(args);
    assert.notEqual(r.code, 0, args.join(' '));
  }
  assert.ok(!fs.existsSync(path.join(repo.root, '..', 'escaped-run')) && !fs.existsSync(path.join(repo.root, '.gloop', 'escaped-run')));
});

test('add never overwrites or deletes a manifest that was there before', () => {
  const repo = sample();
  // A hand-written file that holds another id: byId does not know "zed", the file name is taken.
  const file = path.join(repo.root, 'features', 'zed.json');
  fs.writeFileSync(file, fs.readFileSync(path.join(repo.root, 'features', 'd.json'), 'utf8'));
  const text = fs.readFileSync(file, 'utf8');
  const r = repo.features(['add', 'zed', '--title', 'Z', '--accept', 'one | unit: t.js | it works']);
  assert.equal(r.code, 1);
  assert.match(r.err, /already exists; nothing was written/);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the older file is untouched, and the rollback did not remove it');
});

// The next tests use core's real check.mjs, stamp.mjs and worktree.mjs next to features.mjs.
function coreRepo() {
  const repo = makeRepo({ config: { slug: 'acme', name: 'Acme' } });
  const tools = path.join(PIECES, 'core', 'files', 'tools');
  for (const f of fs.readdirSync(tools)) if (fs.statSync(path.join(tools, f)).isFile()) fs.copyFileSync(path.join(tools, f), path.join(repo.root, 'tools', 'gloop', f));
  const gate = (level) => ({ cmd: 'node -e 0', level, stallSec: 60, maxSec: 120 });
  repo.write('gates.json', `${JSON.stringify({
    gates: { 'fast-a': gate('fast'), 'page-e2e': gate('heavy'), 'ui-a': gate('device'), 'ui-b': gate('device') },
    paths: [
      { match: 'src/**', gates: ['fast-a'] }, { match: 'test/**', gates: ['fast-a'] }, { match: 'page/**', gates: ['fast-a', 'page-e2e'] },
      { match: 'ui/**', gates: ['fast-a', 'ui-a', 'ui-b'] }, { match: 'uitest/a/**', gates: ['ui-a'] },
      { match: 'features/**', gates: [] }, { match: 'tools/**', gates: [] }, { match: 'gates.json', gates: [] }, { match: '.gitignore', gates: [] }, { match: 'gloop.config.json', gates: [] },
    ],
    always: [], unknown: 'all',
  }, null, 2)}\n`);
  repo.write('gloop.local.json', '{}\n');
  repo.write('.gitignore', '.gloop/\ngloop.local.json\n');
  repo.feature({ id: 'x', title: 'X', acceptance: [item('one', 'unit: test/x.test.js :: adds'), item('page', 'e2e: page/x.spec.js'), item('screen', 'ui: uitest/a/x.ui.js'), item('look', 'manual: the owner reads it')] });
  repo.commit('docs: feature x');
  return repo;
}

test('gates are named: the review needs the non-device gates of the change and the gate of each item\'s test; feature-status and the checklist say which are stamped', (t) => {
  const repo = coreRepo();
  t.after(repo.cleanup);
  const made = repo.run('worktree.mjs', ['new', 'feature-x']);
  assert.equal(made.code, 0, made.err + made.out);
  const wt = path.join(repo.root, '.gloop', 'worktrees', 'feature-x');
  repo.write('src/x.js', 'export const add = (a, b) => a + b;\n', wt);
  repo.write('test/x.test.js', "test('adds', () => {})\n", wt);
  repo.write('page/x.spec.js', '// page\n', wt);
  repo.write('ui/screen.js', '// screen\n', wt);
  repo.write('uitest/a/x.ui.js', '// ui test\n', wt);
  repo.cwd = wt; repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'feat: x\n\nFeature: x'); repo.cwd = null;
  const check = (...gates) => repo.run('check.mjs', gates.flatMap((g) => ['--gate', g]), { cwd: wt });

  // Nothing stamped yet: every missing gate is named, with its level.
  let g = repo.features(['gates', 'x', '--ref', 'feature-x']);
  assert.equal(g.code, 1, g.out + g.err);
  assert.match(g.out, /review needs: fast-a, page-e2e, ui-a\n/, 'ui-b is a device gate that holds no item test: landing only');
  assert.match(g.out, /NOT stamped on this tree: fast-a, page-e2e, ui-a/);
  assert.match(g.out, /landing also needs: ui-b/);

  // The old review check (fast gates only) passed here although neither the page test nor the screen test had run.
  assert.equal(check('fast-a').code, 0);
  g = repo.features(['gates', 'x', '--ref', 'feature-x']);
  assert.match(g.out, /NOT stamped on this tree: page-e2e, ui-a/, 'a heavy gate is needed before review');
  assert.equal(check('fast-a', 'page-e2e').code, 0);
  g = repo.features(['gates', 'x', '--ref', 'feature-x']);
  assert.equal(g.code, 1);
  assert.match(g.out, /item screen: ui-a {3}NOT stamped: ui-a/);
  assert.match(g.out, /NOT stamped on this tree: ui-a\nrun \(the builder, not the reviewer\): node tools\/gloop\/check\.mjs --gate ui-a/);

  let s = repo.features(['feature-status', 'x', '--ref', 'feature-x']);
  assert.match(s.out, /stamp: stamped on this exact tree: fast-a, page-e2e · not stamped: ui-a \(device\), ui-b \(device\)/, 'never just "no stamp"');
  assert.match(s.out, /\[x\] one:[^]*?result: green \(fast-a stamped on this exact tree\)/);
  assert.match(s.out, /\[x\] page:[^]*?result: green \(fast-a, page-e2e stamped on this exact tree\)/);
  assert.match(s.out, /\[ \] screen:[^]*?result: not run; its gate ui-a is not stamped on this tree/);
  assert.match(s.out, /gates still needed at landing: ui-b/);
  let c = repo.features(['checklist', 'x', '--ref', 'feature-x', '--strict']);
  assert.equal(c.code, 1);
  assert.match(c.err, /not proven: x\/screen \(gate ui-a is not stamped on this tree\)/);
  assert.match(c.err, /gates not stamped on this tree: ui-a, ui-b {3}run: node tools\/gloop\/check\.mjs --gate ui-a ui-b/);

  // The builder runs the gate that holds the item's test: the review check passes; landing still needs ui-b.
  assert.equal(check('fast-a', 'page-e2e', 'ui-a').code, 0);
  g = repo.features(['gates', 'x', '--ref', 'feature-x']);
  assert.equal(g.code, 0, g.out);
  assert.match(g.out, /stamp OK for a review/);
  assert.match(g.out, /landing also needs: ui-b/);
  c = repo.features(['checklist', 'x', '--ref', 'feature-x', '--strict']);
  assert.equal(c.code, 0, c.err);
  assert.match(c.err, /gates not stamped on this tree: ui-b/, 'the checklist is complete, and it still says what landing lacks');
  assert.equal(JSON.parse(repo.features(['gates', 'x', '--ref', 'feature-x', '--json']).out).ok, true);
});

test('the documented sequence from worktree to cleanup works end to end without --force', (t) => {
  const repo = coreRepo();
  t.after(repo.cleanup);
  const ok = (r) => { assert.equal(r.code, 0, r.err + r.out); return r; };
  ok(repo.features(['phase', 'x', 'plan', '--start'])); ok(repo.features(['phase', 'x', 'plan', '--end']));
  ok(repo.run('worktree.mjs', ['new', 'feature-x']));
  const wt = path.join(repo.root, '.gloop', 'worktrees', 'feature-x');
  ok(repo.features(['phase', 'x', 'build', '--start'], { cwd: wt }));
  repo.write('test/x.test.js', "test('adds', () => {})\n", wt);
  repo.write('page/x.spec.js', '// page\n', wt);
  repo.write('uitest/a/x.ui.js', '// ui test\n', wt);
  repo.cwd = wt; repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'feat: x\n\nFeature: x'); repo.cwd = null;
  ok(repo.run('check.mjs', ['--changed', '--base', 'dev', '--level', 'heavy'], { cwd: wt }));
  ok(repo.features(['phase', 'x', 'build', '--end'], { cwd: wt }));
  ok(repo.features(['phase', 'x', 'verify', '--start']));
  assert.equal(repo.features(['gates', 'x', '--ref', 'feature-x']).code, 1, 'the item whose test lives in a device gate is not covered by the build check');
  ok(repo.run('check.mjs', ['--changed', '--base', 'dev', '--level', 'all'], { cwd: wt }));
  ok(repo.features(['gates', 'x', '--ref', 'feature-x']));
  ok(repo.features(['phase', 'x', 'verify', '--end', '--outcome', 'ok']));
  ok(repo.features(['phase', 'x', 'land', '--start']));
  ok(repo.run('stamp.mjs', ['verify', '--ref', 'HEAD', '--plan-base', 'dev'], { cwd: wt }));
  const list = ok(repo.features(['checklist', 'x', '--ref', 'feature-x', '--strict'])).out;
  const msg = path.join(repo.root, '.gloop', 'runs', 'x', 'landing.txt');
  fs.writeFileSync(msg, `feat: X (x)\n\n${list}\nFeature: x\nStamp: ${repo.tree('feature-x')}\n`);
  assert.match(ok(repo.features(['check-message', msg])).out, /ok/);
  repo.git('merge', '-q', '--no-ff', '-F', msg, 'feature-x');
  assert.equal(repo.tree('HEAD'), repo.tree('feature-x'));
  ok(repo.features(['phase', 'x', 'land', '--end']));
  assert.match(repo.features(['handoff']).out, /## Cleanup owed\n\n- x is merged but branch feature-x still exists/);

  // The order that used to be documented: with the cleanup phase open, core keeps the worktree.
  ok(repo.features(['phase', 'x', 'cleanup', '--start']));
  const kept = repo.run('worktree.mjs', ['rm', 'feature-x']);
  assert.equal(kept.code, 1);
  assert.match(kept.out + kept.err, /open phase/);
  const refused = repo.features(['cleanup', 'x']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /the cleanup phase of x is still open; end it first/);
  ok(repo.features(['phase', 'x', 'cleanup', '--end']));

  // The documented order: one command after the land phase has ended.
  const done = ok(repo.features(['cleanup', 'x']));
  assert.match(done.out, /x: cleanup ended ok \(removed worktree .*feature-x and branch feature-x\)/);
  assert.ok(!fs.existsSync(wt), 'the worktree is gone');
  assert.throws(() => repo.git('rev-parse', '--verify', '--quiet', 'refs/heads/feature-x'), 'the branch is gone');
  const record = JSON.parse(repo.read('.gloop/runs/x/record.json'));
  const last = record.phases[record.phases.length - 1];
  assert.deepEqual([last.phase, last.outcome, Boolean(last.endedAt)], ['cleanup', 'ok', true]);
  assert.doesNotMatch(repo.features(['handoff']).out, /Cleanup owed/);
  assert.match(ok(repo.features(['cleanup', 'x'])).out, /nothing to remove/, 'safe to repeat');
  const early = repo.features(['cleanup', 'nope']);
  assert.equal(early.code, 1);
});

test('status follows the owner\'s order; a high-risk feature without the owner\'s look is a warning', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  repo.feature({ id: 'later', title: 'Later', order: 20, acceptance: [item('one', 'unit: a works')] });
  repo.feature({ id: 'first', title: 'First', order: 10, risk: 'high', acceptance: [item('one', 'unit: b works')] });
  repo.feature({ id: 'unordered', title: 'U', acceptance: [item('one', 'unit: c works')] });
  repo.commit('docs: features');
  const rows = repo.features(['status']).out.split('\n').filter((l) => /^(first|later|unordered)\s/.test(l)).map((l) => l.split(/\s+/)[0]);
  assert.deepEqual(rows, ['first', 'later', 'unordered']);
  assert.match(repo.features(['validate']).out, /warning: .*\(first\): risk is high but ownerVerify is not true/);
});

test('parking is its own outcome: the handoff says who parked it, why and how to pick it up, and it stops no other work', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  repo.git('branch', 'feature-b', 'dev');
  repo.features(['phase', 'b', 'build', '--start']);
  // The reason is required, and --by belongs to parking only.
  let r = repo.features(['phase', 'b', 'build', '--end', '--outcome', 'parked']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--outcome parked needs --note/);
  assert.equal(repo.features(['phase', 'b', 'build', '--end', '--outcome', 'ok', '--by', 'x']).code, 2);
  r = repo.features(['phase', 'b', 'build', '--end', '--outcome', 'parked', '--note', 'the owner asked for a website release first', '--by', 'the session of 1 February']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /b: build ended parked/);

  const b = statusOf(repo).b;
  assert.equal(b.status, 'in-flight');
  assert.equal(b.flight.parked, true);
  assert.match(b.flight.where, /^build parked at \S+ by the session of 1 February \(not dead, not waiting on the owner\)$/);
  assert.match(b.flight.next, /^Parked by the session of 1 February at \S+: the owner asked for a website release first\. This is not waiting on the owner and stops no other work\. Pick it up when that reason is gone: `node tools\/gloop\/features\.mjs phase b build --start --note resumed`/);
  assert.doesNotMatch(b.flight.next, /needs the owner's answer/);   // what a parked feature said before the fix

  const h = repo.features(['handoff']).out;
  assert.match(h, /- Phase: build parked at /);
  assert.match(h, /- Next: Parked by the session of 1 February/);
  assert.doesNotMatch(h, /needs the owner's answer before any work continues/);
  // next: the parked feature is offered for picking up, and the next ready one is named for the case that the reason still holds.
  const n = json(repo.features(['next', '--json']));
  assert.equal(n.id, 'b');
  assert.equal(n.parked, true);
  assert.match(n.why, /It was parked, not blocked/);
  assert.match(n.do, /If the reason for parking still holds, work on the next ready feature instead: d /);
  // Work that is really going on comes before a parked feature.
  repo.git('branch', 'feature-d', 'dev');
  repo.features(['phase', 'd', 'plan', '--start']);
  assert.equal(json(repo.features(['next', '--json'])).id, 'd');
  repo.features(['phase', 'd', 'plan', '--end', '--outcome', 'parked', '--note', 'waiting for the design']);
  // Picking it up: a new phase entry; the parked one stays in the history and nothing is called abandoned.
  r = repo.features(['phase', 'b', 'build', '--start', '--note', 'resumed']);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /abandoned/);
  const again = statusOf(repo).b;
  assert.equal(again.flight.parked, false);
  assert.match(again.flight.where, /^stopped inside build/);
  assert.match(repo.features(['show', 'b']).out, /build {3}\S+ -> \S+ parked {2}\(the owner asked for a website release first\)/);
  // A feature that waits on the owner still says so.
  repo.features(['phase', 'b', 'build', '--end', '--outcome', 'blocked', '--note', 'which currency?']);
  assert.match(statusOf(repo).b.flight.next, /build ended blocked: resumed; which currency\?\. This needs the owner's answer/);
  // A record written by the earlier text (blocked with a note "parked: …") reads as parked too.
  repo.features(['phase', 'b', 'build', '--start', '--note', 'resumed']);
  repo.features(['phase', 'b', 'build', '--end', '--outcome', 'blocked', '--note', 'parked: release came first']);
  const old = statusOf(repo).b;
  assert.equal(old.flight.parked, true);
  assert.match(old.flight.next, /^Parked at \S+: release came first\. This is not waiting on the owner/);
});

test('small aids: round 0 is in the usage, a usage error prints one pointer instead of the whole usage, the handoff says which dates are UTC', (t) => {
  const repo = sample();
  t.after(repo.cleanup);
  const help = repo.features(['--help']).out;
  assert.match(help, /findings <id> --round <n>.*Rounds count from 0: the\n\s+first review is --round 0/);
  assert.match(help, /--outcome ok\|fail\|blocked\|parked/);
  let r = repo.features(['add', 'x']);
  assert.equal(r.code, 2);
  assert.match(r.err, /add needs --title/);
  assert.match(r.err, /\(every command and flag: node tools\/gloop\/features\.mjs --help\)/);
  assert.ok(r.err.split('\n').length < 6, 'not the whole usage for one missing flag');
  r = repo.features(['frobnicate']);
  assert.equal(r.code, 2);
  assert.match(r.err, /unknown command "frobnicate"[\s\S]*feature-status <id>/, 'an unknown command still gets the list');
  r = repo.features(['findings', 'b']);
  assert.match(r.err, /--round <n> is required \(0 for the first review\)/);
  const h = repo.features(['handoff'], { GLOOP_NOW: '2026-02-01T00:00:00Z' }).out;
  assert.match(h, /^Dates: times ending in Z and the dates of requests are UTC \(now 20\d\d-\d\d-\d\d \d\d:\d\d UTC[+-]\d\d:\d\d on this machine\); the dates of commits and owner steps are this machine's local dates\.$/m);
});
