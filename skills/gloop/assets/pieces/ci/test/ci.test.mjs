// Protects: CI runs only gates a hosted Linux runner can vouch for, and the workflow never puts pull-request code on a self-hosted or macOS runner.
// Scope: gate selection, the workflow file parsed as YAML, ci-gates.mjs with the core runner in a temp git repo; no GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { select } from "../files/ci-gates.mjs";

const PIECE = join(dirname(fileURLToPath(import.meta.url)), "..");
const CORE = join(PIECE, "..", "core", "files", "tools");
const has = (cmd) => spawnSync("which", [cmd]).status === 0;
const GATES = {
  gates: {
    meta: { cmd: "true", level: "fast" },
    "web-unit": { cmd: "true", level: "fast" },
    "android-unit": { cmd: "true", level: "fast", locks: ["machine-heavy-build"] },
    "ios-unit": { cmd: "true", level: "fast", platform: "macos" },
    "ios-ui-phone": { cmd: "true", level: "device", platform: "macos" },
    "web-e2e": { cmd: "true", level: "heavy" },
    testdb: { cmd: "false", level: "fast" },
  },
  paths: [], always: ["meta"], unknown: "all",
};

test("select: fast gates that need neither macOS nor the owner's machine", () => {
  const p = select(GATES, { ci: { skip: ["testdb"] } });
  assert.deepEqual(p.run, ["meta", "web-unit", "android-unit"]);
  assert.deepEqual(p.left.map((l) => l.name), ["ios-unit", "ios-ui-phone", "web-e2e", "testdb"]);
  assert.match(p.left.find((l) => l.name === "ios-ui-phone").why, /local stamp vouches/);
  assert.deepEqual(select(GATES).run, ["meta", "web-unit", "android-unit", "testdb"], "nothing is skipped silently without ci.skip");
});

test("workflow: parses; ubuntu only; pull_request never reaches a self-hosted or macOS runner; read-only token; no secrets", { skip: !has("ruby") && "ruby not installed (YAML parser)" }, () => {
  const file = join(PIECE, "files", "gloop-ci.yml");
  const r = spawnSync("ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.load_file(ARGV[0]))", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const wf = JSON.parse(r.stdout);
  const on = wf.on ?? wf.true;                     // YAML 1.1 reads the key `on` as boolean true
  assert.deepEqual(Object.keys(on).sort(), ["pull_request", "push"]);
  assert.deepEqual(wf.permissions, { contents: "read" });
  for (const [name, job] of Object.entries(wf.jobs)) assert.equal(job["runs-on"], "ubuntu-latest", name);
  const steps = wf.jobs["fast-gates"].steps;
  assert.equal(steps[0].with["fetch-depth"], 0, "commit-check needs the history");
  assert.ok(steps.some((s) => s.run === "node tools/gloop/ci-gates.mjs"));
  const pr = steps.find((s) => /commit-check\.mjs/.test(s.run || ""));
  assert.match(pr.run, /--pr-title "\$PR_TITLE"/, "the title reaches the script through the environment, never by interpolation into the shell");
  const text = readFileSync(file, "utf8");
  const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /self-hosted|macos-|pull_request_target|secrets\./);
  assert.doesNotMatch(code, /run:.*\$\{\{/, "no expression is expanded inside a shell line");
  assert.match(text, /never serve\n?#? ?`pull_request`|must never serve/);
});

test("ci-gates.mjs: plans, rejects unknown flags, runs the selected gates through check.mjs", { skip: !existsSync(join(CORE, "check.mjs")) && "core piece not present" }, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gloop-ci-")));
  const locks = realpathSync(mkdtempSync(join(tmpdir(), "gloop-ci-locks-")));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(locks, { recursive: true, force: true }); });
  const env = { ...process.env, GLOOP_LOCK_DIR: locks, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
  delete env.NODE_TEST_CONTEXT;
  const run = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: root, env, encoding: "utf8" }); return { code: r.status, all: `${r.stdout}${r.stderr}` }; };
  mkdirSync(join(root, "tools/gloop"), { recursive: true });
  for (const f of readdirSync(CORE)) if (/\.(mjs|sh)$/.test(f)) cpSync(join(CORE, f), join(root, "tools/gloop", f));
  cpSync(join(PIECE, "files/ci-gates.mjs"), join(root, "tools/gloop/ci-gates.mjs"));
  writeFileSync(join(root, "gates.json"), JSON.stringify(GATES, null, 2));
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ slug: "acme", ci: { skip: ["testdb"] } }));
  writeFileSync(join(root, ".gitignore"), ".gloop/\n");
  run("git", ["init", "-q", "-b", "dev"]); run("git", ["add", "-A"]); run("git", ["commit", "-q", "-m", "chore: skeleton"]);

  let r = run("node", ["tools/gloop/ci-gates.mjs", "--plan"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /running 3 gate\(s\): meta, web-unit, android-unit/);
  assert.match(r.all, /not run here: testdb \(listed in ci\.skip/);
  assert.equal(run("node", ["tools/gloop/ci-gates.mjs", "--all"]).code, 2);
  r = run("node", ["tools/gloop/ci-gates.mjs"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /check: GREEN · 3 gate\(s\)/);

  const g = JSON.parse(readFileSync(join(root, "gates.json"), "utf8"));
  g.gates["web-unit"].cmd = "false";
  writeFileSync(join(root, "gates.json"), JSON.stringify(g, null, 2));
  r = run("node", ["tools/gloop/ci-gates.mjs"]);
  assert.equal(r.code, 1, "a red gate fails the job");
});
