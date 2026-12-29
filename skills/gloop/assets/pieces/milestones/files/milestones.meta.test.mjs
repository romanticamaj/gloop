// gloop-engine
// Protects: milestone manifests stay valid, and the milestone Workflow script still parses, has no clock or random call and cannot deploy.
// Scope: reads manifests and the script text; starts no agent and runs no gate. Part of the `meta` gate.
//
// Runs in the project's `meta` gate: the milestone manifests validate and store no status, and the
// Workflow script still parses, uses no clock or random call, declares its phases and cannot deploy.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { gather } from '../milestones.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORKFLOW = path.join(ROOT, '.claude', 'workflows', 'gloop-milestone.js');
const SKILL = path.join(ROOT, '.claude', 'skills', 'gloop-milestone', 'SKILL.md');

test('milestone manifests validate (features exist, one milestone per feature, gates say what they block, exit criteria, kill criterion, waves follow dependencies)', () => {
  assert.deepEqual(gather(ROOT).errors, []);
});

test('no milestone manifest stores a status: it is derived by milestones.mjs status', () => {
  const dir = path.join(ROOT, 'milestones');
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.doesNotMatch(text, /"(status|state|done|exit_pending|exitPending|progress|completed?)"\s*:/, `${name}: remove the stored status`);
  }
});

test('the Workflow script parses and declares every phase it uses', () => {
  const source = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(source, /^export const meta = \{/, 'the runtime requires the script to begin with `export const meta`');
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  // Parse only: the body runs inside the Workflow runtime, which supplies these globals.
  assert.doesNotThrow(() => new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow', source.replace(/^export const meta/, 'const meta')));
  const declared = [...source.matchAll(/\{ title: '([^']+)'/g)].map((m) => m[1]);
  const used = new Set([...source.matchAll(/phase\('([^']+)'\)/g), ...source.matchAll(/phase: '([^']+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 0);
  for (const title of used) assert.ok(declared.includes(title), `phase "${title}" is declared in meta.phases`);
});

test('the Workflow script calls no clock and no random source (the runtime forbids them: they break resume)', () => {
  const source = fs.readFileSync(WORKFLOW, 'utf8');
  assert.doesNotMatch(source, /Date\.now\(|Math\.random\(|new Date\(\s*\)|performance\.now\(|crypto\.|randomUUID/);
  assert.doesNotMatch(source, /\brequire\(|\bimport\s*\(|^import\s/m, 'the runtime gives the script no module or file access');
});

test('the Workflow script cannot deploy, upload or push production, and tells every agent so', () => {
  const source = fs.readFileSync(WORKFLOW, 'utf8');
  for (const raw of [/supabase\s+(functions\s+deploy|db\s+push)/, /wrangler\s+(deploy|publish)/, /\bfastlane\b/, /vercel\s+(deploy|--prod)/, /go\.mjs\s+--go/, /git\s+push\s+\S*\s*(main|master|production)\b/, /gh\s+release/, /npm\s+publish/]) {
    assert.doesNotMatch(source, raw);
  }
  assert.match(source, /Never deploy, upload, publish or release anything, never push to the production branch, never run tools\/gloop\/go\.mjs/);
  const calls = [...source.matchAll(/\bagent\(\s*\n?\s*`([^`]*)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 7, 'every step is an agent() call with a template prompt');
  for (const prompt of calls) assert.ok(prompt.startsWith('${common}'), `an agent prompt does not begin with the shared rules: ${prompt.slice(0, 60)}`);
});

test('the Workflow script names no machine, account or model: those come from the config through preflight', () => {
  const source = fs.readFileSync(WORKFLOW, 'utf8');
  assert.doesNotMatch(source, /\/Users\/|\/home\/|[A-Z]:\\\\|\b\d{1,3}(\.\d{1,3}){3}\b/);
  assert.doesNotMatch(source, /model:\s*'[a-z]/, 'models come from milestones.models in gloop.config.json');
  assert.match(source, /milestones\.mjs preflight/);
  assert.match(source, /stopped: 'consent'/, 'the run needs the owner\'s go for the agent count');
});

test('the project skill and the script agree on who lands and on the script name', () => {
  const skill = fs.readFileSync(SKILL, 'utf8');
  assert.match(skill, /^---\n(#[^\n]*\n)?name: gloop-milestone\n/);
  assert.match(skill, /gloop-milestone/);
  assert.match(skill, /milestones\.land/, 'who merges is one config value read by both');
  assert.match(fs.readFileSync(WORKFLOW, 'utf8'), /CFG\.land === 'agent'/);
});
