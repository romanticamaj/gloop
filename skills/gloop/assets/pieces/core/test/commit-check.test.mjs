// Protects: a fix lands with the test that would have caught it, and every test file says what it protects.
// Scope: commit-check.mjs over commits made in temp git repos; no network, no hosting API (the PR title is passed in).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { commitAll, git, node, project, put } from "./helpers.mjs";

const HEADER = "// Protects: totals are rounded once.\n// Scope: pure function, no I/O.\n";
function ready() {
  const root = project();
  commitAll(root, "chore: set up");
  git(root, "checkout", "-q", "-b", "work");
  return root;
}

test("a fix commit without a test file is refused; with a test file it passes", () => {
  const root = ready();
  put(root, "src/total.mjs", "export const total = 1;\n");
  commitAll(root, "fix: rounding of totals");
  let r = node(root, "commit-check.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /"fix: rounding of totals": a fix touches a test file, or carries a No-Test-Reason trailer, or a later commit with a test carries Covers-Fix/);
  put(root, "src/total.test.mjs", `${HEADER}import "./total.mjs";\n`);
  put(root, "src/total.mjs", "export const total = 2;\n");
  commitAll(root, "fix(total): rounding again");
  r = node(root, "commit-check.mjs", ["--base", "HEAD~1"]);
  assert.equal(r.code, 0, r.out);
});

test("a No-Test-Reason trailer is the stated exception; other commit types are not checked", () => {
  const root = ready();
  put(root, "src/a.mjs", "1\n");
  commitAll(root, "fix: typo in a log line\n\nNo-Test-Reason: wording only, no behaviour change");
  put(root, "src/b.mjs", "1\n");
  commitAll(root, "feat: add b");
  put(root, "src/c.mjs", "1\n");
  commitAll(root, "fixture: add sample data");
  assert.equal(node(root, "commit-check.mjs").code, 0);
});

test("a PR titled fix needs a test somewhere in its range", () => {
  const root = ready();
  put(root, "src/a.mjs", "1\n");
  commitAll(root, "refactor: move a");
  assert.equal(node(root, "commit-check.mjs", ["--pr-title", "feat: move a"]).code, 0);
  assert.equal(node(root, "commit-check.mjs", ["--pr-title", "Fix: crash on start"]).code, 1);
  put(root, "tests/a.test.mjs", HEADER);
  commitAll(root, "test: cover a");
  assert.equal(node(root, "commit-check.mjs", ["--pr-title", "Fix: crash on start"]).code, 0);
});

test("a test file without the two header lines is refused, in a range and in a whole-repo scan", () => {
  const root = ready();
  put(root, "src/x.test.mjs", "import assert from 'node:assert';\n// Protects: too late, not at the top\n");
  commitAll(root, "test: x");
  let r = node(root, "commit-check.mjs");
  assert.equal(r.code, 1);
  assert.match(r.out, /src\/x\.test\.mjs: a test file starts with two comment lines/);
  assert.equal(node(root, "commit-check.mjs", ["--headers"]).code, 1);
  put(root, "src/x.test.mjs", "// Protects: x stays x\nimport assert from 'node:assert';\n");
  assert.equal(node(root, "commit-check.mjs", ["--headers"]).code, 1, "the second line must be a comment too");
  put(root, "src/x.test.mjs", "#!/usr/bin/env node\n// Protects: x stays x\n// Scope: unit only\n");
  put(root, "apps/android/app/src/test/XTest.kt", "// 保護：x 不變\n// 範圍：單元測試\n");
  assert.equal(node(root, "commit-check.mjs", ["--headers"]).code, 0);
});

test("--message-file checks the commit being made against the staged files (commit-msg hook)", () => {
  const root = ready();
  put(root, "src/a.mjs", "1\n");
  git(root, "add", "-A");
  put(root, ".gloop/msg", "fix: a\n# comment line from git\n");
  assert.equal(node(root, "commit-check.mjs", ["--message-file", join(root, ".gloop/msg")]).code, 1);
  put(root, ".gloop/msg", "fix: a\n\nNo-Test-Reason: config only\n");
  assert.equal(node(root, "commit-check.mjs", ["--message-file", join(root, ".gloop/msg")]).code, 0);
  put(root, "src/a.test.mjs", HEADER);
  git(root, "add", "-A");
  put(root, ".gloop/msg", "fix: a\n");
  assert.equal(node(root, "commit-check.mjs", ["--message-file", join(root, ".gloop/msg")]).code, 0);
});

test("a repo with no commits has nothing to check; unknown flags exit 2", () => {
  const root = project();
  assert.equal(node(root, "commit-check.mjs").code, 0);
  assert.equal(node(root, "commit-check.mjs", ["--strict"]).code, 2);
  assert.equal(node(root, "commit-check.mjs", ["--headers", "--base", "HEAD"]).code, 2);
  assert.equal(node(root, "commit-check.mjs", ["--base", "no-such-ref"]).code, 2);
});

test("a pushed fix is covered by a later commit that carries a test and Covers-Fix; a fix to files that select no gate needs none", () => {
  const root = ready();
  put(root, "src/total.mjs", "export const total = 1;\n");
  commitAll(root, "fix: rounding of totals");
  const sha = git(root, "rev-parse", "HEAD");
  put(root, "src/other.mjs", "1\n");
  commitAll(root, `chore: unrelated\n\nCovers-Fix: ${sha.slice(0, 10)}`);
  assert.equal(node(root, "commit-check.mjs").code, 1, "Covers-Fix without a test file covers nothing");
  put(root, "src/total.test.mjs", `${HEADER}import "./total.mjs";\n`);
  commitAll(root, `test: cover the rounding fix\n\nCovers-Fix: ${sha.slice(0, 10)}`);
  assert.equal(node(root, "commit-check.mjs").code, 0, node(root, "commit-check.mjs").out);
  // docs/** and ops/** select no gate in a fresh project: a fix there has nothing a test could cover.
  const docs = ready();
  put(docs, "docs/notes.md", "# notes\n");
  commitAll(docs, "fix: wording in the notes");
  assert.equal(node(docs, "commit-check.mjs").code, 0, node(docs, "commit-check.mjs").out);
  put(docs, "docs/more.md", "x\n"); put(docs, "src/a.mjs", "1\n");
  commitAll(docs, "fix: notes and code");
  assert.equal(node(docs, "commit-check.mjs").code, 1, "a fix that also touches code still needs a test");
});
