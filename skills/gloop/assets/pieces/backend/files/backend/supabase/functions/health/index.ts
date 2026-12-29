// Wiring only: real dependencies in, handler out. Keep logic in handler.ts.
// Deploy and verify: see docs in the gloop skill (references/backend.md); every deploy goes through tools/gloop/go.mjs.
import { makeHandler } from "./handler.ts";

const handle = makeHandler({
  now: () => Date.now(),
  allowedOrigins: () => Deno.env.get("ALLOWED_ORIGINS") ?? "",
});

Deno.serve(async (req) => {
  try {
    return await handle(req);
  } catch (e) {
    console.error("health", String(e).slice(0, 300));
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: { "content-type": "application/json; charset=utf-8" } });
  }
});
