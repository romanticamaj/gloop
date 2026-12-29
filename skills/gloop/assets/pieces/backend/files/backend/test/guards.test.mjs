// gloop-engine backend@0.1.0 — do not edit here; fix it in the gloop skill
// Protects: migration names, order and kind headers; edge code free of Node-only globals; every function's secrets.json equal to the env names it reads.
// Scope: static scan of backend/ with the rules in tools/gloop/backend-guards.mjs; no database, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scan } from "../../tools/gloop/backend-guards.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("node can import .ts handlers (Node >= 22.18)", () => {
  const [major, minor] = process.versions.node.split(".").map(Number);
  assert.ok(major > 22 || (major === 22 && minor >= 18), `Node ${process.versions.node} cannot run the function unit tests; use Node 22.18 or newer`);
});

test("backend guards: migrations, edge runtime globals, required secret names", () => {
  const { problems, counts } = scan(ROOT);
  assert.ok(counts.functions > 0 || counts.migrations > 0, "found no function and no migration; is the backend directory configured?");
  assert.deepEqual(problems, []);
});
