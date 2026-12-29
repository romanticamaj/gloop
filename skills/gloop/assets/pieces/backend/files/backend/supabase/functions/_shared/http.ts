// Shared by every function. Pure: no Deno or Node globals, so Node can import it in unit tests.

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", ...headers },
  });
}

/** "https://a.example, https://*.b.example" → matcher. An empty list allows no browser origin. */
export function originAllowed(origin: string | null, allowList: string): boolean {
  if (!origin) return false;
  return allowList.split(",").map((s) => s.trim()).filter(Boolean).some((rule) => {
    if (!rule.includes("*")) return rule === origin;
    const pattern = rule.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9-]+");
    return new RegExp(`^${pattern}$`).test(origin);
  });
}

export function corsHeaders(origin: string | null, allowList: string): Record<string, string> {
  if (!originAllowed(origin, allowList)) return {};
  return {
    "access-control-allow-origin": origin as string,
    "access-control-allow-headers": "authorization, content-type, apikey",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    vary: "origin",
  };
}
