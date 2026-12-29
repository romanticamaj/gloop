// Protects: "checked" means the exact tree. A stamp matches only the tree that was tested; only gate-free paths carry it forward.
// Scope: stamp.mjs against stamps written by check.mjs in temp git repos; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { commitAll, git, node, project, put, readJson, setGates } from "./helpers.mjs";

function checked() {
  const root = project();
  setGates(root, { meta: { cmd: "true" }, app: { cmd: "true" } }, { paths: [{ match: "docs/**", gates: [] }, { match: "ops/**", gates: [] }, { match: "app/**", gates: ["app"] }], always: ["meta"] });
  put(root, "app/main.txt", "v1\n");
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0);
  return root;
}

test("verify passes for the tree that was checked and fails after any code change", () => {
  const root = checked();
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0);
  put(root, "app/main.txt", "v2\n");
  const r = node(root, "stamp.mjs", ["verify"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /missing: meta, app/);
  put(root, "app/main.txt", "v1\n");
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0, "the same content is the same tree again");
});

test("an edit made right after a commit, same size, same second, still changes the tree", () => {
  const root = checked();
  commitAll(root, "feat: first");
  put(root, "app/main.txt", "v9\n");   // same length as v1; a cached index would call this unchanged
  assert.notEqual(node(root, "stamp.mjs", ["tree"]).out.trim(), git(root, "rev-parse", "HEAD^{tree}"));
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 1);
});

test("an untracked new file changes the tree; an ignored file does not", () => {
  const root = checked();
  put(root, ".gloop/scratch.txt", "ignored\n");
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0);
  put(root, "app/extra.txt", "new\n");
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 1);
});

test("--ref verifies a commit's tree: the stamp made before committing still counts, a later commit does not", () => {
  const root = checked();
  commitAll(root, "feat: first");
  assert.equal(node(root, "stamp.mjs", ["verify", "--ref", "HEAD"]).code, 0);
  put(root, "app/main.txt", "v3\n");
  commitAll(root, "feat: second");
  assert.equal(node(root, "stamp.mjs", ["verify", "--ref", "HEAD"]).code, 1);
  assert.equal(node(root, "stamp.mjs", ["verify", "--ref", "HEAD~1"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["tree", "--ref", "HEAD"]).out.trim(), git(root, "rev-parse", "HEAD^{tree}"));
});

test("a docs or ops change after the check carries the stamp forward; nothing else does", () => {
  const root = checked();
  put(root, "ops/go-log.jsonl", "{}\n");
  put(root, "docs/setup.md", "changed\n");
  const r = node(root, "stamp.mjs", ["verify", "--json"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(JSON.parse(r.out).stamp.carried, true);
  put(root, "unknown-area/file.txt", "x\n");
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 1, "a path without a rule never carries");
});

test("--need asks for specific gates; --plan-base asks for what the change selects", () => {
  const root = project();
  setGates(root, { meta: { cmd: "true" }, app: { cmd: "true" }, web: { cmd: "true" } }, { paths: [{ match: "app/**", gates: ["app"] }, { match: "web/**", gates: ["web"] }, { match: "gates.json", gates: [] }], always: ["meta"] });
  put(root, "app/a.txt", "1\n");
  put(root, "web/w.txt", "1\n");
  commitAll(root, "feat: base");
  put(root, "app/a.txt", "2\n");
  assert.equal(node(root, "check.mjs", ["--gate", "meta", "app"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 1, "web was not run");
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "meta", "app"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "web"]).code, 1);
  assert.equal(node(root, "stamp.mjs", ["verify", "--plan-base", "HEAD"]).code, 0, "the change touches app only");
  put(root, "web/w.txt", "2\n");
  assert.equal(node(root, "stamp.mjs", ["verify", "--plan-base", "HEAD"]).code, 1);
});

test("a red run leaves nothing to verify", () => {
  const root = project();
  setGates(root, { meta: { cmd: "exit 1" } });
  assert.equal(node(root, "check.mjs", ["--all"]).code, 1);
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 1);
});

test("unknown flags and commands exit 2", () => {
  const root = checked();
  assert.equal(node(root, "stamp.mjs", ["verify", "--force"]).code, 2);
  assert.equal(node(root, "stamp.mjs", ["write"]).code, 2);
  assert.equal(node(root, "stamp.mjs", []).code, 2);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "ghost"]).code, 2);
  assert.equal(node(root, "stamp.mjs", ["verify", "--ref", "no-such-ref"]).code, 2);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "meta", "--plan-base", "HEAD"]).code, 2);
});

test("--need takes gates separated by spaces or by commas, and still refuses a name that is not a gate", () => {
  const root = project();
  setGates(root, { meta: { cmd: "true" }, app: { cmd: "true" }, web: { cmd: "true" } }, { always: ["meta", "app", "web"] });
  commitAll(root, "feat: base");
  assert.equal(node(root, "check.mjs", ["--gate", "meta", "app"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "meta,app"]).code, 0, "the comma form the release procedure writes");
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "meta, app"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "meta", "app"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "meta,web"]).code, 1, "web was not run");
  const r = node(root, "stamp.mjs", ["verify", "--need", "meta,nope"]);
  assert.notEqual(r.code, 0);
  assert.match(r.all, /nope/);
});

test("a gate marked last counts only for the gate runs it judged: a gate run apart from it, or again after it, is not covered", () => {
  const root = project();
  setGates(root, { judge: { cmd: "true", last: true }, unit: { cmd: "true" }, ui: { cmd: "true", level: "device" } });
  const tree = node(root, "stamp.mjs", ["tree"]).out.trim();
  const stamp = () => readJson(root, `.gloop/stamps/${tree}.json`);
  assert.equal(node(root, "check.mjs", ["--all", "--level", "fast"]).code, 0);
  assert.deepEqual(Object.keys(stamp().gates.judge.judged), ["unit"]);
  assert.equal(stamp().gates.judge.judged.unit, stamp().gates.unit.at);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "unit", "judge"]).code, 0);
  // Another gate goes green in a run of its own: the stamp has it, the last gate never saw it.
  assert.equal(node(root, "check.mjs", ["--gate", "ui"]).code, 0);
  let r = node(root, "stamp.mjs", ["verify", "--json"]);
  assert.equal(r.code, 1);
  assert.deepEqual([JSON.parse(r.out).missing, JSON.parse(r.out).notJudged], [["judge"], { judge: ["ui"] }]);
  assert.match(node(root, "stamp.mjs", ["verify"]).out, /judge was green, but it did not judge this run of ui[^\n]*\nrun: node tools\/gloop\/check\.mjs --gate judge unit ui/);
  // A check with the two of them: the list is that run's, and what an earlier run judged is not added to it
  // (two runs that each left something to the other give no verdict over both).
  assert.equal(node(root, "check.mjs", ["--gate", "ui", "judge"]).code, 0);
  assert.deepEqual(Object.keys(stamp().gates.judge.judged), ["ui"]);
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "ui", "judge"]).code, 0);
  r = node(root, "stamp.mjs", ["verify", "--json"]);
  assert.deepEqual(JSON.parse(r.out).notJudged, { judge: ["unit"] });
  // One run of everything is the verdict over everything.
  assert.equal(node(root, "check.mjs", ["--all"]).code, 0);
  assert.equal(node(root, "stamp.mjs", ["verify"]).code, 0);
  // A gate run again alone has a newer result than the judged one.
  assert.equal(node(root, "check.mjs", ["--gate", "unit"]).code, 0);
  r = node(root, "stamp.mjs", ["verify", "--json"]);
  assert.deepEqual(JSON.parse(r.out).notJudged, { judge: ["unit"] });
  assert.equal(node(root, "stamp.mjs", ["verify", "--need", "ui", "judge"]).code, 0, "the other gate's judged run still stands");
});
