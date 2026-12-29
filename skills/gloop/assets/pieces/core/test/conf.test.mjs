// Protects: scripts read ports, device names and ids from the two config files, and a missing value stops the script instead of becoming an empty string.
// Scope: conf.mjs in temp git repos, main checkout and a worktree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { commitAll, node, project, putJson, sh } from "./helpers.mjs";

test("get prints config values, nested ones included, and local values with --local", () => {
  const root = project();
  putJson(root, "gloop.local.json", { fixturePort: 21234, iosSimPhone: "Acme iPhone", empty: null });
  assert.equal(node(root, "conf.mjs", ["get", "slug"]).out, "acme\n");
  assert.equal(node(root, "conf.mjs", ["get", "branches.production"]).out, "main\n");
  assert.equal(node(root, "conf.mjs", ["get", "--local", "fixturePort"]).out, "21234\n");
  assert.equal(sh(root, 'name="$(node tools/gloop/conf.mjs get --local iosSimPhone)" && echo "[${name}]"').out, "[Acme iPhone]\n");
});

test("a worktree reads the main checkout's local file", () => {
  const root = project();
  putJson(root, "gloop.local.json", { fixturePort: 21234 });
  commitAll(root, "chore: set up");
  node(root, "worktree.mjs", ["new", "w"]);
  assert.equal(node(join(root, ".gloop/worktrees/w"), "conf.mjs", ["get", "--local", "fixturePort"]).out, "21234\n");
});

test("a missing or empty key exits 1 and names the key; bad usage exits 2", () => {
  const root = project();
  putJson(root, "gloop.local.json", { empty: null });
  for (const args of [["get", "--local", "empty"], ["get", "--local", "nope"], ["get", "bundleId"], ["get", "slug.deeper"]]) {
    const r = node(root, "conf.mjs", args);
    assert.equal(r.code, 1);
    assert.match(r.err, new RegExp(`has no value for ${args[args.length - 1]}`));
    assert.equal(r.out, "");
  }
  assert.equal(node(root, "conf.mjs", ["get"]).code, 2);
  assert.equal(node(root, "conf.mjs", ["set", "a", "b"]).code, 2);
  assert.equal(node(root, "conf.mjs", ["get", "--global", "a"]).code, 2);
});
