// Protects: the Worker's routes: /health answers, unknown paths are 404, wrong methods are 405.
// Scope: handler.js imported into Node; the Workers runtime is not exercised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHandler } from "../src/handler.js";

const handle = makeHandler({ name: "acme-edge", now: () => Date.UTC(2026, 0, 2) });

test("GET /health answers ok", async () => {
  const res = await handle(new Request("https://edge.example/health"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, worker: "acme-edge", time: "2026-01-02T00:00:00.000Z" });
});

test("other paths are 404 and other methods on /health are 405", async () => {
  assert.equal((await handle(new Request("https://edge.example/nope"))).status, 404);
  assert.equal((await handle(new Request("https://edge.example/health", { method: "POST" }))).status, 405);
});
