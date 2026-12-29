// Logic of the health function. Everything from outside comes in through Deps, so this file runs unchanged
// in Node tests (backend/test/health.test.mjs) and in the edge runtime. No Deno.* and no Node globals here.
import { corsHeaders, json } from "../_shared/http.ts";

export interface Deps {
  now: () => number;
  allowedOrigins: () => string;
}

export function makeHandler(deps: Deps) {
  return async function handle(req: Request): Promise<Response> {
    const cors = corsHeaders(req.headers.get("origin"), deps.allowedOrigins());
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "GET") return json(405, { error: "method_not_allowed" }, cors);
    return json(200, { ok: true, function: "health", time: new Date(deps.now()).toISOString() }, cors);
  };
}
