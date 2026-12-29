// Protects: each piece of work gets an isolated checkout with its own index and the machine file linked, and finished worktrees do not pile up.
// Scope: worktree.mjs in temp git repos; hooks are plain shell commands; no builds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitAll, git, node, project, put, putJson, readJson, run, tempDir } from "./helpers.mjs";

function ready() {
  const root = project();
  const config = readJson(root, "gloop.config.json");
  config.worktree = { link: [".env.local", "missing.file"], afterNew: ["echo \"${GLOOP_WORKTREE_INDEX}\" > hook-ran.txt"], beforeRm: ["touch \"${GLOOP_ROOT_FOR_TEST}/before-rm-ran\""] };
  putJson(root, "gloop.config.json", config);
  writeFileSync(join(root, ".env.local"), "X=1\n");
  commitAll(root, "chore: set up");
  return root;
}

test("new: branch from the integration branch, linked machine files, own index, hooks run inside it", () => {
  const root = ready();
  const r = node(root, "worktree.mjs", ["new", "login"]);
  assert.equal(r.code, 0, r.all);
  const dir = join(root, ".gloop", "worktrees", "login");
  assert.equal(git(dir, "rev-parse", "--abbrev-ref", "HEAD"), "login");
  assert.ok(lstatSync(join(dir, "gloop.local.json")).isSymbolicLink());
  assert.ok(lstatSync(join(dir, ".env.local")).isSymbolicLink());
  assert.ok(!existsSync(join(dir, "missing.file")));
  assert.equal(readFileSync(join(dir, "hook-ran.txt"), "utf8").trim(), "1");
  assert.equal(node(dir, "worktree.mjs", ["index"]).out.trim(), "1");
  assert.equal(node(root, "worktree.mjs", ["index"]).out.trim(), "0");
  assert.equal(node(root, "worktree.mjs", ["new", "signup"]).code, 0);
  assert.equal(node(join(root, ".gloop", "worktrees", "signup"), "worktree.mjs", ["index"]).out.trim(), "2");
  assert.equal(git(root, "status", "--porcelain"), "", "worktrees do not show up as changes in the main checkout");
  assert.equal(node(root, "worktree.mjs", ["new", "login"]).code, 1, "a name is used once");
});

test("a check inside a worktree stamps where the main checkout can see it", () => {
  const root = ready();
  node(root, "worktree.mjs", ["new", "login"]);
  const dir = join(root, ".gloop", "worktrees", "login");
  git(dir, "rm", "-q", "hook-ran.txt", "--cached", "--ignore-unmatch");
  writeFileSync(join(dir, "feature.txt"), "x\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "feat: login");
  assert.equal(node(dir, "check.mjs", ["--all"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--ref", "login"]).code, 0);
});

test("rm refuses uncommitted changes and unmerged branches; after the merge it removes worktree and branch", () => {
  const root = ready();
  node(root, "worktree.mjs", ["new", "login"]);
  const dir = join(root, ".gloop", "worktrees", "login");
  let r = node(root, "worktree.mjs", ["rm", "login"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /uncommitted changes/);   // hook-ran.txt
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "feat: login");
  r = node(root, "worktree.mjs", ["rm", "login"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not merged into dev/);
  const list = JSON.parse(node(root, "worktree.mjs", ["list", "--json"]).out);
  assert.deepEqual(list.map((w) => [w.name, w.branch, w.dirty, w.merged, w.index]), [["login", "login", false, false, 1]]);
  // The plain listing prints each worktree's absolute path: a reviewer's brief names it.
  const plain = node(root, "worktree.mjs", ["list"]).out.split("\n")[0];
  assert.ok(plain.startsWith(`login  path ${list[0].path}  branch login  clean  not merged`), plain);
  assert.ok(list[0].path.startsWith("/") && list[0].path.endsWith("/.gloop/worktrees/login") && existsSync(list[0].path));
  git(root, "merge", "-q", "--no-ff", "-m", "merge login", "login");
  r = node(root, "worktree.mjs", ["rm", "login"], { GLOOP_ROOT_FOR_TEST: root });
  assert.equal(r.code, 0, r.all);
  assert.ok(!existsSync(dir));
  assert.ok(existsSync(join(root, "before-rm-ran")));
  assert.equal(git(root, "branch", "--list", "login"), "");
});

test("rm --force removes unfinished work but keeps its branch", () => {
  const root = ready();
  node(root, "worktree.mjs", ["new", "spike"]);
  const dir = join(root, ".gloop", "worktrees", "spike");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "feat: spike");
  writeFileSync(join(dir, "more.txt"), "uncommitted\n");
  const r = node(root, "worktree.mjs", ["rm", "spike", "--force"], { GLOOP_ROOT_FOR_TEST: root });
  assert.equal(r.code, 0, r.all);
  assert.match(git(root, "branch", "--list", "spike"), /spike/);
});

test("unknown flags, commands and names exit 2; an unknown worktree exits 1", () => {
  const root = ready();
  assert.equal(node(root, "worktree.mjs", ["new", "x", "--fast"]).code, 2);
  assert.equal(node(root, "worktree.mjs", ["create", "x"]).code, 2);
  assert.equal(node(root, "worktree.mjs", ["new", "../escape"]).code, 2);
  assert.equal(node(root, "worktree.mjs", ["new"]).code, 2);
  assert.equal(node(root, "worktree.mjs", ["rm", "ghost"]).code, 1);
});

test("rm and list keep a worktree that is somebody's: an open run record, a process inside it, or new and unused", async () => {
  const root = ready();
  const tree = (name) => join(root, ".gloop", "worktrees", name);
  const finished = (name) => {   // committed, merged, clean: by the old rule it could be removed
    assert.equal(node(root, "worktree.mjs", ["new", name]).code, 0);
    git(tree(name), "add", "-A"); git(tree(name), "commit", "-q", "-m", `feat: ${name}`);
    git(root, "merge", "-q", "--no-ff", "-m", `merge ${name}`, name);
  };
  const keep = (name) => JSON.parse(node(root, "worktree.mjs", ["list", "--json"]).out).find((w) => w.name === name).keep;
  // 1. new and unused: another session made it a moment ago and has not committed yet.
  assert.equal(node(root, "worktree.mjs", ["new", "fresh"]).code, 0);
  rmSync(join(tree("fresh"), "hook-ran.txt"), { force: true });
  let r = node(root, "worktree.mjs", ["rm", "fresh"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /worktree fresh is kept: new and unused \(created less than a day ago, no commit yet\)/);
  assert.ok(existsSync(tree("fresh")));
  // Older than a day and still without a commit: nobody's.
  const meta = JSON.parse(readFileSync(join(tree("fresh"), ".gloop", "worktree.json"), "utf8"));
  writeFileSync(join(tree("fresh"), ".gloop", "worktree.json"), JSON.stringify({ ...meta, created: new Date(Date.now() - 2 * 86400000).toISOString() }));
  assert.equal(keep("fresh"), null);
  // No recorded age (made by another tool): not known to be unused.
  writeFileSync(join(tree("fresh"), ".gloop", "worktree.json"), JSON.stringify({ name: "fresh", index: meta.index }));
  assert.match(keep("fresh"), /no commit yet and its age is not recorded/);
  // 2. an open phase in a feature's run record.
  finished("billing");
  put(root, ".gloop/runs/billing-page/record.json", JSON.stringify({ schema: 1, id: "billing-page", branch: "billing", worktree: tree("billing"), phases: [{ phase: "spec", startedAt: "x", endedAt: "y" }, { phase: "build", startedAt: "x" }] }));
  r = node(root, "worktree.mjs", ["rm", "billing"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /kept: feature billing-page has an open phase in its run record/);
  put(root, ".gloop/runs/billing-page/record.json", "{ broken");
  assert.match(keep("billing"), /a run record could not be read/);
  put(root, ".gloop/runs/billing-page/record.json", JSON.stringify({ schema: 1, id: "billing-page", branch: "billing", phases: [{ phase: "build", startedAt: "x", endedAt: "y" }] }));
  assert.equal(keep("billing"), null, "every phase ended: the record no longer holds it");
  // 3. a live process whose working directory is inside it.
  finished("busy");
  mkdirSync(join(tree("busy"), "sub"), { recursive: true });
  const sleeper = spawn("sleep", ["60"], { cwd: join(tree("busy"), "sub"), stdio: "ignore" });
  try {
    r = node(root, "worktree.mjs", ["rm", "busy"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /kept: a running process \(pid \d+\) is working inside it/);
    assert.match(node(root, "worktree.mjs", ["list"]).out, /busy .*KEPT: a running process/);
  } finally { sleeper.kill("SIGKILL"); }
  await new Promise((done) => sleeper.once("exit", done));
  // The session that owns it says so.
  assert.equal(node(root, "worktree.mjs", ["rm", "billing"], { GLOOP_ROOT_FOR_TEST: root }).code, 0);
  assert.equal(node(root, "worktree.mjs", ["rm", "fresh", "--force"], { GLOOP_ROOT_FOR_TEST: root }).code, 0);
});

test("prepare links machine files and runs worktree.afterNew in a worktree another tool made; a link path outside the project is refused", () => {
  const root = ready();
  const config = readJson(root, "gloop.config.json");
  putJson(root, "gloop.config.json", { ...config, worktree: { ...(config.worktree || {}), afterNew: ["touch prepared.txt"] } });
  commitAll(root, "chore: afterNew");
  const dir = join(tempDir(), "elsewhere");
  git(root, "worktree", "add", "-q", "-b", "elsewhere", dir);
  const r = run("node", ["tools/gloop/worktree.mjs", "prepare"], { cwd: dir });
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(join(dir, "prepared.txt")), "afterNew ran inside the worktree");
  assert.ok(existsSync(join(dir, "gloop.local.json")), "the machine file is linked");
  assert.match(node(root, "worktree.mjs", ["prepare"]).out, /this is the main checkout/);
  putJson(root, "gloop.config.json", { ...config, worktree: { link: ["../outside.txt"] } });
  const bad = node(root, "worktree.mjs", ["new", "escape"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /is not a path inside the project/);
});
