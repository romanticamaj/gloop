// Protects: the health function's answers: method handling and the CORS allow-list, including preview origins.
// Scope: handler.ts and _shared/http.ts imported into Node (needs Node 22.18 or newer); the edge runtime itself is not exercised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHandler } from "../supabase/functions/health/handler.ts";
import { originAllowed } from "../supabase/functions/_shared/http.ts";

const handle = makeHandler({ now: () => Date.UTC(2026, 0, 2, 3, 4, 5), allowedOrigins: () => "https://acme.example, https://acme-*.preview.example" });
const call = (method, origin) => handle(new Request("https://fn.example/health", { method, headers: origin ? { origin } : {} }));

test("GET returns ok and the injected time", async () => {
  const res = await call("GET");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, function: "health", time: "2026-01-02T03:04:05.000Z" });
});

test("other methods are refused", async () => {
  assert.equal((await call("DELETE")).status, 405);
});

test("CORS: listed origins and preview origins are allowed, others get no header", async () => {
  assert.equal((await call("OPTIONS", "https://acme.example")).headers.get("access-control-allow-origin"), "https://acme.example");
  assert.equal((await call("GET", "https://acme-git-dev.preview.example")).headers.get("access-control-allow-origin"), "https://acme-git-dev.preview.example");
  assert.equal((await call("GET", "https://evil.example")).headers.get("access-control-allow-origin"), null);
  assert.equal(originAllowed("https://acme-x.evil.example", "https://acme-*.preview.example"), false);
  assert.equal(originAllowed(null, "https://acme.example"), false);
});
