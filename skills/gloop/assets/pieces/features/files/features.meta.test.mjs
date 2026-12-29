// gloop-engine
// Protects: feature manifests stay valid and status stays derived (no stored status, no hand-written handoff).
// Scope: reads manifests and the list of tracked files; runs no gate. Part of the `meta` gate.
//
// Runs in the project's `meta` gate. It keeps the feature manifests honest:
// they validate, and nobody has added a stored status or a hand-written handoff.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadFeatures, validateFeatures } from '../features.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const STATUS_KEY = /"(status|state|done|passes|passed|verified|merged|complete|completed|progress)"\s*:/;

test('feature manifests validate (unique ids, dependencies exist, no cycles, every acceptance item names a test layer)', () => {
  const v = validateFeatures(ROOT);
  assert.deepEqual(v.errors, []);
});

test('no feature manifest stores a status: status is derived by features.mjs status', () => {
  const dir = path.join(ROOT, 'features');
  if (!fs.existsSync(dir)) return;
  const offenders = [];
  for (const f of loadFeatures(ROOT).features) {
    const text = fs.readFileSync(path.join(ROOT, f.file), 'utf8');
    if (STATUS_KEY.test(text)) offenders.push(f.file);
  }
  assert.deepEqual([...new Set(offenders)], [], 'remove the stored status; a stored status goes stale');
});

test('nobody keeps a hand-written handoff or progress file: features.mjs handoff generates it', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  const stale = tracked.filter((f) => /(^|\/)(handoff|progress|feature-checklist|task_plan)\.(md|json|jsonl)$/i.test(f));
  assert.deepEqual(stale, [], 'delete these; run `node tools/gloop/features.mjs handoff` instead');
});

test('run records are untracked', () => {
  const tracked = execFileSync('git', ['ls-files', '.gloop'], { cwd: ROOT, encoding: 'utf8' }).trim();
  assert.equal(tracked, '', '.gloop/ holds machine-local run records and stamps; it must be ignored');
});
