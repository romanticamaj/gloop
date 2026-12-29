// gloop-engine fixture@0.1.0 — do not edit here; fix it in the gloop skill
// A local stand-in for the backend: serves the files under fixtures/ at the backend's own paths, answers
// errors in the backend's own shape, and lets a test force a fault or a scenario. Node >= 20, no dependencies.
//
//   node tools/gloop/fixture-server.mjs serve  --port <n> [--host <addr>] [--root <dir>] [--delay-ms <n>] [--log]
//   node tools/gloop/fixture-server.mjs start  --port <n> [same options]   detached; prints "started <pid>" or "reused <pid>"
//   node tools/gloop/fixture-server.mjs stop   --port <n> [--root <dir>]   stops the server only if it serves this root
//   node tools/gloop/fixture-server.mjs status --port <n>
//
// The port is never built in: pass --port or set FIXTURE_PORT. Every runner (an agent, the pre-merge check,
// the nightly run) uses its own port so nobody tests against another checkout's fixtures.
//
// Routing:  GET /v1/items/42      -> fixtures/v1/items/42.json, else fixtures/v1/items/42/index.json
//           POST /v1/session      -> fixtures/v1/session.POST.json   (same for PUT, PATCH, DELETE)
//           a path with an extension is served as that file. The query string is ignored for routing.
//           Path segments beginning with "_" or "." are never served.
// Errors:   fixtures/_fixture.json names the backend's error bodies (see the seed file).
// Scenario: fixtures/_scenarios/<name>/ overlays the tree: a file there wins over the default one.
// Controls (exist only here, never in the real backend):
//   GET /__fixture/health                  {ok, root, pid, port, scenario, fault}
//   GET /__fixture/fault?code=<c>&count=N  the next N requests answer fault <c>; no code clears it
//   GET /__fixture/scenario?name=<n>       switch scenario until changed ("default" = none)
//   GET /__fixture/requests[?clear=1]      what the app sent: [{method, path, query, body}]
//   GET /__fixture/reset                   clear fault, scenario and the request record
//   request header x-fixture-fault: <c>    this request only
//   request header x-fixture-scenario: <n> this request only
import { createServer, request as httpRequest } from "node:http";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, "..", "..");
const TYPES = { ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".html": "text/html; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".pdf": "application/pdf" };
const DEFAULTS = {
  faults: {
    not_found: { status: 404, body: { error: "not_found" } },
    method_not_allowed: { status: 405, body: { error: "method_not_allowed" } },
    unauthorized: { status: 401, body: { error: "unauthorized" } },
    rate_limited: { status: 429, body: { error: "rate_limited" }, headers: { "retry-after": "60" } },
    internal: { status: 500, body: { error: "internal" } },
    unavailable: { status: 503, body: { error: "unavailable" } },
  },
  notFound: "not_found",
  methodNotAllowed: "method_not_allowed",
  faultExempt: [],
  headers: { "cache-control": "no-store" },
};

export function loadSettings(root) {
  const file = join(root, "_fixture.json");
  if (!existsSync(file)) return structuredClone(DEFAULTS);
  const own = JSON.parse(readFileSync(file, "utf8"));
  const merged = { ...structuredClone(DEFAULTS), ...own, faults: { ...DEFAULTS.faults, ...(own.faults || {}) } };
  for (const key of ["notFound", "methodNotAllowed"]) {
    if (!merged.faults[merged[key]]) throw new Error(`_fixture.json: ${key} names "${merged[key]}", which is not in faults`);
  }
  return merged;
}

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

// Maps a request to a file inside `base`, or null. Never leaves `base`.
export function resolveFile(base, pathname, method) {
  let parts;
  try { parts = pathname.split("/").filter(Boolean).map(decodeURIComponent); } catch { return null; }
  if (parts.length === 0) return null;
  if (parts.some((p) => p.startsWith("_") || p.startsWith(".") || p.includes("/") || p.includes("\\") || p.includes("\0"))) return null;
  const target = resolve(base, ...parts);
  if (!target.startsWith(resolve(base) + sep)) return null;
  const read = method === "GET" || method === "HEAD";
  const candidates = read
    ? (extname(target) ? [target] : [`${target}.json`, join(target, "index.json")])
    : [`${target}.${method}.json`];
  return candidates.find(isFile) || null;
}

export async function startFixtureServer({ port, host = "127.0.0.1", root = join(PROJECT_ROOT, "fixtures"), delayMs = 0, log = false } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("startFixtureServer: port is required");
  if (!existsSync(root)) throw new Error(`fixtures directory not found: ${root}`);
  root = realpathSync(root);
  const settings = loadSettings(root);
  const state = { fault: { code: null, count: 0 }, scenario: null, requests: [] };
  const scenarioDir = (name) => join(root, "_scenarios", name);
  const scenarioOk = (name) => /^[\w-]+$/.test(name) && existsSync(scenarioDir(name));

  // A request that cannot be read (a broken URL, a client that hangs up) gets an answer, never an exception
  // that takes the server down for the rest of the run.
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (log) console.log(`${req.method} ${req.url} -> error ${e && e.message}`);
      try { if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" }); res.end('{"error":"bad request"}'); } catch { /* the client is gone */ }
    });
  });
  const known = (code) => typeof code === "string" && Object.hasOwn(settings.faults, code);
  const local = (address) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address || "");
  async function handle(req, res) {
    const url = new URL(req.url, "http://fixture");
    const send = (status, body, headers = {}) => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      res.writeHead(status, { "content-type": TYPES[".json"], ...settings.headers, ...headers, "content-length": bytes.length });
      res.end(req.method === "HEAD" ? undefined : bytes);
      if (log) console.log(`${req.method} ${url.pathname}${url.search} -> ${status}`);
    };
    const fault = (code) => { const f = settings.faults[code]; send(f.status, f.body, f.headers || {}); };
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size <= 1024 * 1024) chunks.push(c); }
    const body = Buffer.concat(chunks).toString("utf8");

    if (url.pathname.startsWith("/__fixture/")) {
      // The control paths change what every later request gets and name a folder of this machine. When the
      // server listens beyond loopback (a real device loads its test data over the network), they still
      // answer this machine only.
      if (!local(req.socket.remoteAddress)) return send(403, { error: "control paths answer the machine the server runs on only" });
      const q = url.searchParams;
      switch (url.pathname.slice("/__fixture/".length)) {
        case "health":
          return send(200, { ok: true, root, pid: process.pid, port: server.address().port, scenario: state.scenario, fault: state.fault });
        case "fault": {
          const code = q.get("code");
          if (code && !known(code)) return send(400, { error: "unknown fault", known: Object.keys(settings.faults) });
          const count = Number(q.get("count") || 1);
          if (!Number.isInteger(count) || count < 1) return send(400, { error: "count must be a positive integer" });
          state.fault = code ? { code, count } : { code: null, count: 0 };
          return send(200, { ok: true, fault: state.fault });
        }
        case "scenario": {
          const name = q.get("name") || "default";
          if (name !== "default" && !scenarioOk(name)) return send(400, { error: "unknown scenario" });
          state.scenario = name === "default" ? null : name;
          return send(200, { ok: true, scenario: state.scenario });
        }
        case "requests": {
          const out = state.requests.slice();
          if (q.get("clear") === "1") state.requests.length = 0;
          return send(200, { requests: out });
        }
        case "reset":
          state.fault = { code: null, count: 0 }; state.scenario = null; state.requests.length = 0;
          return send(200, { ok: true });
        default:
          return send(404, { error: "unknown control" });
      }
    }

    state.requests.push({ method: req.method, path: url.pathname, query: url.search.slice(1), body });
    if (state.requests.length > 500) state.requests.shift();
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));

    const exempt = settings.faultExempt.includes(url.pathname);
    const headerFault = req.headers["x-fixture-fault"];
    if (headerFault) return known(headerFault) ? fault(headerFault) : send(400, { error: "unknown fault" });
    if (state.fault.code && !exempt) {
      const code = state.fault.code;
      if (--state.fault.count <= 0) state.fault = { code: null, count: 0 };
      return fault(code);
    }

    const headerScenario = req.headers["x-fixture-scenario"];
    if (headerScenario && headerScenario !== "default" && !scenarioOk(headerScenario)) return send(400, { error: "unknown scenario" });
    const scenario = headerScenario ? (headerScenario === "default" ? null : headerScenario) : state.scenario;
    const file = (scenario && resolveFile(scenarioDir(scenario), url.pathname, req.method)) || resolveFile(root, url.pathname, req.method);
    if (file) return send(200, readFileSync(file), { "content-type": TYPES[extname(file)] || "application/octet-stream" });
    // The path exists for another method: say so in the backend's words.
    const other = ["GET", "POST", "PUT", "PATCH", "DELETE"].some((m) => m !== req.method && resolveFile(root, url.pathname, m));
    return fault(other ? settings.methodNotAllowed : settings.notFound);
  }

  await new Promise((ok, fail) => { server.once("error", fail); server.listen(port, host, ok); });
  const close = () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); });
  return { server, port: server.address().port, root, close };
}

// ---- command line ----

function get(port, path, timeoutMs = 1500) {
  return new Promise((done) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, timeout: timeoutMs }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c)).on("end", () => { try { done(JSON.parse(text)); } catch { done({ notFixture: true }); } });
    });
    req.on("timeout", () => req.destroy()).on("error", () => done(null)).end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const known = new Set(["serve", "start", "stop", "status"]);
  const o = { command: "serve", port: process.env.FIXTURE_PORT ? Number(process.env.FIXTURE_PORT) : null, host: "127.0.0.1",
    root: join(PROJECT_ROOT, "fixtures"), delayMs: Number(process.env.FIXTURE_DELAY_MS || 0), log: false };
  let i = 0;
  if (argv[0] && !argv[0].startsWith("-")) {
    if (!known.has(argv[0])) throw new Error(`unknown command: ${argv[0]}`);
    o.command = argv[i++];
  }
  for (; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === "--port") o.port = Number(value());
    else if (a === "--host") o.host = value();
    else if (a === "--root") o.root = resolve(value());
    else if (a === "--delay-ms") o.delayMs = Number(value());
    else if (a === "--log") o.log = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error("no port: pass --port <n> or set FIXTURE_PORT (there is no default on purpose)");
  if (!Number.isInteger(o.delayMs) || o.delayMs < 0) throw new Error("--delay-ms must be a non-negative integer");
  return o;
}

async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) {
    console.error(`${e.message}\nusage: node fixture-server.mjs [serve|start|stop|status] --port <n> [--host <addr>] [--root <dir>] [--delay-ms <n>] [--log]`);
    return 2;
  }
  const mine = existsSync(o.root) ? realpathSync(o.root) : o.root;
  if (o.command === "serve") {
    let running;
    try { running = await startFixtureServer(o); } catch (e) { console.error(`fixture server: ${e.message}`); return 1; }
    console.log(`fixture server: http://${o.host}:${running.port} serving ${running.root} (pid ${process.pid})`);
    const stop = () => running.close().then(() => process.exit(0));
    process.on("SIGTERM", stop).on("SIGINT", stop);
    return null; // keep running
  }
  const health = await get(o.port, "/__fixture/health");
  if (o.command === "status") {
    if (!health) { console.log("not running"); return 1; }
    if (health.notFixture) { console.log(`port ${o.port} is in use by something that is not a fixture server`); return 1; }
    console.log(`running pid ${health.pid} root ${health.root}${health.root === mine ? "" : " (ANOTHER checkout)"}`);
    return 0;
  }
  if (o.command === "stop") {
    if (!health) { console.log("not running"); return 0; }
    if (health.notFixture || health.root !== mine) { console.error(`port ${o.port} is not this checkout's fixture server; left alone`); return 1; }
    try { process.kill(health.pid, "SIGTERM"); } catch { /* already gone */ }
    for (let n = 0; n < 50; n++) { if (!(await get(o.port, "/__fixture/health", 300))) { console.log("stopped"); return 0; } await sleep(100); }
    console.error(`pid ${health.pid} did not stop within 5 s`); return 1;
  }
  // start
  if (health) {
    if (health.notFixture) { console.error(`port ${o.port} is in use by something that is not a fixture server; choose another port`); return 1; }
    if (health.root !== mine) { console.error(`port ${o.port} already serves ${health.root}, another checkout's fixtures; choose another port`); return 1; }
    console.log(`reused ${health.pid}`); return 0;
  }
  const logDir = join(dirname(mine), ".gloop", "logs");
  mkdirSync(logDir, { recursive: true });
  const out = openSync(join(logDir, `fixture-${o.port}.log`), "a");
  const args = [fileURLToPath(import.meta.url), "serve", "--port", String(o.port), "--host", o.host, "--root", o.root, "--delay-ms", String(o.delayMs), "--log"];
  const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", out, out] });
  child.unref();
  for (let n = 0; n < 50; n++) {
    const h = await get(o.port, "/__fixture/health", 300);
    if (h && h.root === mine) { console.log(`started ${h.pid}`); return 0; }
    await sleep(100);
  }
  console.error(`fixture server did not answer on port ${o.port} within 5 s; see ${join(logDir, `fixture-${o.port}.log`)}`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const code = await main(process.argv.slice(2));
  if (code !== null) process.exit(code);
}
