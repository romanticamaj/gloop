// Wiring only. Keep logic in handler.js.
import { makeHandler } from "./handler.js";

export default {
  async fetch(request, env) {
    const handle = makeHandler({ name: "acme-edge", now: () => Date.now(), env });
    try {
      return await handle(request);
    } catch (e) {
      console.error("worker", String(e).slice(0, 300));
      return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: { "content-type": "application/json; charset=utf-8" } });
    }
  },
};
