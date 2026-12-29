// Test helpers: a throwaway git repo with pieces installed the way the gloop installer does it
// (copy each `files[].from` to its `to`). No network, no devices.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PIECES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};

// Stand-in for core's stamp.mjs, same command line (design contract): exit 0 when a stamp file exists for
// the tree of --ref.
const FAKE_STAMP = `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const a = process.argv.slice(2);
if (a[0] !== 'verify') process.exit(2);
const ref = a.includes('--ref') ? a[a.indexOf('--ref') + 1] : 'HEAD';
const tree = execFileSync('git', ['rev-parse', ref + '^{tree}'], { encoding: 'utf8' }).trim();
const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
process.exit(fs.existsSync(common + '/../.gloop/stamps/' + tree + '.json') ? 0 : 1);
`;

export function installPiece(root, name) {
  const dir = path.join(PIECES, name);
  const piece = JSON.parse(fs.readFileSync(path.join(dir, 'piece.json'), 'utf8'));
  for (const f of piece.files) {
    const to = path.join(root, f.to);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(dir, f.from), to);
  }
  return piece;
}

export function makeRepo({ pieces = ['features'], integration = 'dev', config = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gloop-test-')));
  let clock = Date.parse('2026-01-05T09:00:00Z');
  const tick = () => { clock += 60_000; return new Date(clock).toISOString(); };
  const repo = {
    root,
    git: (...args) => execFileSync('git', args, { cwd: repo.cwd || root, env: { ...ENV, GIT_AUTHOR_DATE: tick(), GIT_COMMITTER_DATE: new Date(clock).toISOString() }, encoding: 'utf8' }).trim(),
    write: (rel, text, base = root) => { const p = path.join(base, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); },
    read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8'),
    feature: (f) => repo.write(`features/${f.id}.json`, `${JSON.stringify({ schema: 'gloop.feature.v1', risk: 'normal', dependsOn: [], surfaces: ['shared'], ownerVerify: false, ...f }, null, 2)}\n`),
    commit: (msg) => { repo.git('add', '-A'); repo.git('commit', '-q', '--allow-empty', '-m', msg); return repo.git('rev-parse', 'HEAD'); },
    tree: (ref = 'HEAD') => repo.git('rev-parse', `${ref}^{tree}`),
    // Commit so that the commit carries its own tree as the Stamp trailer, as a real landing does.
    land: (subject, id) => { repo.git('add', '-A'); const tree = repo.git('write-tree'); repo.git('commit', '-q', '--allow-empty', '-m', `${subject}\n\nFeature: ${id}\nStamp: ${tree}`); return repo.git('rev-parse', 'HEAD'); },
    stamp: (ref = 'HEAD') => repo.write(`.gloop/stamps/${repo.tree(ref)}.json`, '{}'),
    run: (script, args, { cwd = root, input, now = tick() } = {}) => {
      const r = spawnSync(process.execPath, [path.join(cwd, 'tools/gloop', script), ...args], { cwd, env: { ...ENV, GLOOP_NOW: now }, encoding: 'utf8', input });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    features: (args, opts) => repo.run('features.mjs', args, opts),
    milestones: (args, opts) => repo.run('milestones.mjs', args, opts),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
  repo.git('init', '-q', '-b', integration);
  repo.write('gloop.config.json', `${JSON.stringify({ branches: { integration, production: 'main' }, ...config }, null, 2)}\n`);
  repo.write('.gitignore', '.gloop/\n');
  repo.write('tools/gloop/stamp.mjs', FAKE_STAMP);
  for (const p of pieces) installPiece(root, p);
  repo.commit('chore: project skeleton');
  return repo;
}

export const item = (id, test, text = `Item ${id} holds.`) => ({ id, text, test });
