// Logic of the Worker. No Worker globals beyond Request/Response/URL, so Node can test it.
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export function makeHandler(deps) {
  return async function handle(request) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
      return json(200, { ok: true, worker: deps.name, time: new Date(deps.now()).toISOString() });
    }
    return json(404, { error: "not_found" });
  };
}
