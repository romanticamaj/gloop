// Protects: the fixture server's routing, error shape, fault and scenario controls, path safety and clean stop.
// Scope: files/tools/gloop/fixture-server.mjs, in-process and as a child process. No network beyond loopback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { connect, createServer } from "node:net";
import { startFixtureServer, resolveFile, loadSettings } from "../files/tools/fixture-server.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "../files/tools/fixture-server.mjs");

function makeRoot() {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "fixture-test-"))), "fixtures");
  mkdirSync(root);
  const put = (rel, body) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), typeof body === "string" ? body : JSON.stringify(body)); };
  put("v1/hello.json", { message: "hi" });
  put("v1/items/index.json", { items: [1, 2] });
  put("v1/items/42.json", { id: 42 });
  put("v1/session.POST.json", { token: "t" });
  put("v1/config.json", { flag: true });
  put("static/note.txt", "plain");
  put("_scenarios/maintenance/v1/hello.json", { message: "back soon" });
  put("_fixture.json", { faults: { teapot: { status: 418, body: { code: "teapot" }, headers: { "x-brew": "no" } } }, faultExempt: ["/v1/config"] });
  put("_secret.json", { no: 1 });
  return root;
}
async function withServer(fn, extra = {}) {
  const root = makeRoot();
  const s = await startFixtureServer({ port: 0, root, ...extra });
  const base = `http://127.0.0.1:${s.port}`;
  try { await fn(base, root); } finally { await s.close(); }
}
const json = async (url, init) => { const r = await fetch(url, init); return { status: r.status, body: await r.json(), headers: r.headers }; };
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });

test("serves files at the backend's paths, byte for byte", async () => {
  await withServer(async (base) => {
    assert.deepEqual((await json(`${base}/v1/hello`)).body, { message: "hi" });
    assert.deepEqual((await json(`${base}/v1/items`)).body, { items: [1, 2] });
    assert.deepEqual((await json(`${base}/v1/items/42?x=1`)).body, { id: 42 });
    const r = await fetch(`${base}/static/note.txt`);
    assert.equal(r.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await r.text(), "plain");
  });
});

test("missing path and wrong method answer in the backend's error shape", async () => {
  await withServer(async (base) => {
    const missing = await json(`${base}/v1/nope`);
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body, { error: "not_found" });
    const wrong = await json(`${base}/v1/hello`, { method: "POST" });
    assert.equal(wrong.status, 405);
    assert.deepEqual(wrong.body, { error: "method_not_allowed" });
    assert.deepEqual((await json(`${base}/v1/session`, { method: "POST", body: "{}" })).body, { token: "t" });
  });
});

test("underscore, dot and traversal paths are never served", async () => {
  await withServer(async (base, root) => {
    for (const p of ["/_secret", "/_fixture", "/_scenarios/maintenance/v1/hello", "/v1/%2e%2e/_secret", "/v1/..%2f..%2fetc/passwd", "/.git/config", "/%E0%A4%A"]) {
      assert.equal((await fetch(`${base}${p}`)).status, 404, p);
    }
    assert.equal(resolveFile(root, "/../" + root.split("/").pop() + "/v1/hello", "GET"), null);
  });
});

test("sticky fault answers the next N requests, skips exempt paths, then clears", async () => {
  await withServer(async (base) => {
    assert.equal((await json(`${base}/__fixture/fault?code=internal&count=2`)).status, 200);
    assert.equal((await json(`${base}/v1/config`)).status, 200, "exempt path is not consumed");
    assert.equal((await json(`${base}/v1/hello`)).status, 500);
    assert.deepEqual((await json(`${base}/v1/hello`)).body, { error: "internal" });
    assert.equal((await json(`${base}/v1/hello`)).status, 200);
    assert.equal((await json(`${base}/__fixture/fault?code=bogus`)).status, 400);
  });
});

test("project-defined fault and one-request header fault", async () => {
  await withServer(async (base) => {
    const r = await json(`${base}/v1/hello`, { headers: { "x-fixture-fault": "teapot" } });
    assert.equal(r.status, 418);
    assert.deepEqual(r.body, { code: "teapot" });
    assert.equal(r.headers.get("x-brew"), "no");
    assert.equal((await json(`${base}/v1/hello`)).status, 200, "header fault does not stick");
    assert.equal((await json(`${base}/v1/hello`, { headers: { "x-fixture-fault": "bogus" } })).status, 400);
  });
});

test("scenario overlays files: sticky, per request, and reset", async () => {
  await withServer(async (base) => {
    assert.deepEqual((await json(`${base}/v1/hello`, { headers: { "x-fixture-scenario": "maintenance" } })).body, { message: "back soon" });
    assert.deepEqual((await json(`${base}/v1/hello`)).body, { message: "hi" });
    await json(`${base}/__fixture/scenario?name=maintenance`);
    assert.deepEqual((await json(`${base}/v1/hello`)).body, { message: "back soon" });
    assert.deepEqual((await json(`${base}/v1/items/42`)).body, { id: 42 }, "paths the scenario does not override fall through");
    assert.equal((await json(`${base}/__fixture/scenario?name=nope`)).status, 400);
    await json(`${base}/__fixture/reset`);
    assert.deepEqual((await json(`${base}/v1/hello`)).body, { message: "hi" });
  });
});

test("records what the app sent", async () => {
  await withServer(async (base) => {
    await fetch(`${base}/v1/session?a=1`, { method: "POST", body: '{"user":"u"}' });
    const { body } = await json(`${base}/__fixture/requests?clear=1`);
    assert.deepEqual(body.requests, [{ method: "POST", path: "/v1/session", query: "a=1", body: '{"user":"u"}' }]);
    assert.deepEqual((await json(`${base}/__fixture/requests`)).body.requests, []);
  });
});

test("health names the root and pid, so a caller can tell whose server answers", async () => {
  await withServer(async (base, root) => {
    const { body } = await json(`${base}/__fixture/health`);
    assert.equal(body.root, root);
    assert.equal(body.pid, process.pid);
  });
});

test("settings: a notFound name that is not a fault is rejected", () => {
  const root = makeRoot();
  writeFileSync(join(root, "_fixture.json"), JSON.stringify({ notFound: "missing" }));
  assert.throws(() => loadSettings(root), /notFound/);
});

test("command line: no port, unknown flag and unknown command exit 2", () => {
  const env = { ...process.env }; delete env.FIXTURE_PORT;
  assert.equal(spawnSync(process.execPath, [SCRIPT, "serve"], { env }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "serve", "--port", "1234", "--bogus"], { env }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "dance", "--port", "1234"], { env }).status, 2);
});

test("no port number is written into the script", async () => {
  const { readFileSync } = await import("node:fs");
  const code = readFileSync(SCRIPT, "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.equal(/\b(port|PORT)\s*[:=]\s*\d{2,5}\b/.test(code), false);
});

test("serve stops cleanly on SIGTERM: exit 0 and the port is free", async () => {
  const root = makeRoot(), port = await freePort();
  const child = spawn(process.execPath, [SCRIPT, "serve", "--port", String(port), "--root", root], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => child.stdout.once("data", ok));
  // An idle keep-alive connection must not keep the process alive after SIGTERM.
  const idle = connect(port, "127.0.0.1");
  await new Promise((ok) => idle.once("connect", ok));
  idle.on("error", () => {});
  child.kill("SIGTERM");
  const code = await new Promise((ok) => child.on("exit", ok));
  idle.destroy();
  assert.equal(code, 0);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/hello`));
});

test("start is idempotent, refuses another checkout's port, and stop only stops its own", async () => {
  const root = makeRoot(), other = makeRoot(), port = await freePort();
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args, "--port", String(port)], { encoding: "utf8" });
  try {
    const first = run("start", "--root", root);
    assert.match(first.stdout, /^started \d+/, first.stderr);
    assert.match(run("start", "--root", root).stdout, /^reused \d+/);
    const foreign = run("start", "--root", other);
    assert.equal(foreign.status, 1);
    assert.match(foreign.stderr, /another checkout/);
    assert.equal(run("stop", "--root", other).status, 1, "does not stop a server that serves another root");
    assert.equal(run("status", "--root", root).status, 0);
  } finally {
    assert.match(run("stop", "--root", root).stdout, /stopped|not running/);
  }
  assert.equal(run("status", "--root", root).status, 1);
});

test("a request the server cannot read gets an answer and the server stays up: a fault named like an object's own machinery, a URL that is none", async () => {
  await withServer(async (base) => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      assert.equal((await json(`${base}/v1/hello`, { headers: { "x-fixture-fault": name } })).status, 400, name);
      assert.equal((await json(`${base}/__fixture/fault?code=${name}`)).status, 400, name);
    }
    const port = Number(new URL(base).port);
    const answer = await new Promise((done) => {
      const socket = connect(port, "127.0.0.1", () => socket.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
      let text = "";
      socket.on("data", (d) => { text += d; }).on("close", () => done(text)).on("error", () => done(text));
    });
    assert.match(answer, /^HTTP\/1\.1 400 /);
    assert.equal((await json(`${base}/v1/hello`)).status, 200, "still serving");
  });
});

test("listening beyond loopback (a real device loads test data over the network): files are served there, the control paths answer this machine only", async (t) => {
  const mine = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal);
  if (!mine) return t.skip("this machine has no network address besides loopback");
  await withServer(async (base) => {
    const port = new URL(base).port;
    const outside = `http://${mine.address}:${port}`;
    assert.equal((await json(`${outside}/v1/hello`)).status, 200);
    for (const path of ["health", "fault?code=teapot", "scenario?name=maintenance", "requests", "reset"]) {
      const r = await json(`${outside}/__fixture/${path}`);
      assert.equal(r.status, 403, path);
      assert.ok(!JSON.stringify(r.body).includes("fixtures"), "no folder of this machine is named to another one");
    }
    assert.equal((await json(`${base}/__fixture/health`)).body.fault.code, null, "nothing was changed from outside");
    assert.equal((await json(`${base}/__fixture/health`)).status, 200);
  }, { host: "0.0.0.0" });
});
