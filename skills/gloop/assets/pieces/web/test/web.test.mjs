// Protects: prod-check fails closed, write-version identity, the ignored-build rule and e2e-gate argument handling.
// Scope: prod-check against a local server and a local bare remote; throwaway git repositories; no npm install, no browser.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PIECE = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "gloop-web-"));
const root = join(tmp, "project"), remote = join(tmp, "remote.git");
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "-q", "-m", msg); return git(root, "rev-parse", "HEAD"); };

let served = { status: 200, body: "{}", headers: {} };
let home = { status: 200, body: "<html><body><h1>Acme</h1></body></html>" };
let server, url, c1, c2, c3;
// A second local server stands for "another origin": prod-check must never send it a request.
let other, otherUrl;
const otherHits = [];

before(async () => {
  mkdirSync(root, { recursive: true });
  git(tmp, "init", "-q", "--bare", remote);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "user.name", "test");
  cpSync(join(PIECE, "files/web"), join(root, "web"), { recursive: true });
  cpSync(join(PIECE, "files/tools/prod-check.mjs"), join(root, "tools/gloop/prod-check.mjs"));
  put(".gitignore", "web/public/version.json\nweb/.next/\nweb/node_modules/\n");
  put("gloop.config.json", JSON.stringify({ slug: "acme", branches: { integration: "dev", production: "main" }, web: { smoke: [{ path: "/", status: 200, contains: "<h1>" }] } }));
  c1 = commit("site");
  put("backend/readme.md", "backend only\n");
  c2 = commit("backend only");
  put("web/app/page.js", "export default function Home() { return <h1>v2</h1>; }\n");
  c3 = commit("site change");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "origin", `${c2}:refs/heads/main`);
  server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    const hops = { "/old": "/", "/away": `${otherUrl}/landing`, "/away-relative": `//127.0.0.1:${other.address().port}/landing`, "/loop": "/loop" };
    const r = path === "/version.json" ? served : path === "/" ? home : hops[path] ? { status: 302, body: "", headers: { location: hops[path] } } : { status: 404, body: "no" };
    res.writeHead(r.status, { "content-type": "text/plain", "x-region": "test1", ...(r.headers || {}) });
    res.end(r.body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
  other = createServer((req, res) => { otherHits.push(req.url); res.writeHead(200, { "content-type": "text/plain" }); res.end("<h1>another origin</h1>"); });
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  otherUrl = `http://127.0.0.1:${other.address().port}`;
});
after(() => { server.close(); other.close(); rmSync(tmp, { recursive: true, force: true }); });

const prodCheck = (...args) => new Promise((done) => {
  execFile(process.execPath, [join(root, "tools/gloop/prod-check.mjs"), ...args], { encoding: "utf8" }, (err, stdout, stderr) => done({ code: err ? err.code : 0, out: stdout + stderr }));
});
// What a clean build of that commit writes: its own tree, and dirty false.
const version = (commitId, extra = {}) => ({ status: 200, body: JSON.stringify({ commit: commitId, built_at: "2026-01-02T03:04:05.000Z", tree: git(root, "rev-parse", `${commitId}^{tree}`), dirty: false, source: "git", ...extra }) });

test("prod-check: usage errors exit 2", async () => {
  assert.equal((await prodCheck()).code, 2);
  assert.equal((await prodCheck(url, "--force")).code, 2);
  assert.equal((await prodCheck(url, "--expect", "abc")).code, 2);
  assert.equal((await prodCheck("ftp://x")).code, 2);
  assert.equal((await prodCheck(url, url)).code, 2);
});

test("prod-check: live commit equal to the production branch head on the remote passes", async () => {
  served = version(c2);
  const r = await prodCheck(url);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /equals origin\/main/);
  assert.match(r.out, /ok {4}GET \/ 200/);
  assert.match(r.out, /prod-check: verified/);
});

test("prod-check: a different live commit fails closed", async () => {
  served = version(c3);
  const r = await prodCheck(url);
  assert.equal(r.code, 1);
  assert.match(r.out, /is not origin\/main/);
  assert.match(r.out, /NOT verified/);
});

test("prod-check: missing, malformed, commit-less or dirty version.json fails closed", async () => {
  for (const [s, pattern] of [
    [{ status: 404, body: "not found" }, /answered 404/],
    [{ status: 200, body: "<html>" }, /not JSON/],
    [{ status: 200, body: JSON.stringify({ commit: "unknown" }) }, /no usable commit/],
    [version(c2, { dirty: true }), /uncommitted files/],
  ]) {
    served = s;
    const r = await prodCheck(url);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, pattern);
  }
});

test("prod-check: an unreachable remote or a missing branch fails closed", async () => {
  served = version(c2);
  let r = await prodCheck(url, "--remote", "nowhere");
  assert.equal(r.code, 1);
  assert.match(r.out, /cannot read the expected commit/);
  r = await prodCheck(url, "--branch", "release");
  assert.equal(r.code, 1);
  assert.match(r.out, /cannot read the expected commit/);
});

test("prod-check: an unreachable site fails closed", async () => {
  const r = await prodCheck("http://127.0.0.1:9", "--expect", c2);
  assert.equal(r.code, 1);
  assert.match(r.out, /could not be read/);
});

test("prod-check: head ahead of live only in non-site paths passes; ahead in site paths fails", async () => {
  served = version(c1);
  let r = await prodCheck(url);   // remote main = c2 = c1 + backend-only change
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /only in paths that cannot change the site/);
  r = await prodCheck(url, "--expect", c3);   // c3 changes web/
  assert.equal(r.code, 1);
  assert.match(r.out, /site paths changed/);
  served = version(c3);
  r = await prodCheck(url, "--expect", c1);   // live is ahead of the expected commit
  assert.equal(r.code, 1);
  assert.match(r.out, /not an ancestor/);
});

test("prod-check: the smoke list is checked (status, body, header) and is GET only", async () => {
  served = version(c2);
  const cfgFile = join(root, "gloop.config.json");
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
  const withSmoke = (smoke) => writeFileSync(cfgFile, JSON.stringify({ ...cfg, web: { smoke } }));
  withSmoke([{ path: "/", header: { name: "x-region", contains: "test1" } }, { path: "/missing", status: 404 }]);
  assert.equal((await prodCheck(url, "--expect", c2)).code, 0);
  withSmoke([{ path: "/", header: { name: "x-region", contains: "other9" } }]);
  let r = await prodCheck(url, "--expect", c2);
  assert.equal(r.code, 1);
  assert.match(r.out, /header x-region is "test1"/);
  withSmoke([{ path: "/", method: "POST" }]);
  r = await prodCheck(url, "--expect", c2);
  assert.equal(r.code, 1);
  assert.match(r.out, /unknown key method/);
  home = { status: 500, body: "boom" };
  withSmoke([]);
  r = await prodCheck(url, "--expect", c2);
  assert.equal(r.code, 1);
  assert.match(r.out, /GET \/: status 500/);
  home = { status: 200, body: "<html><h1>x</h1></html>" };
  writeFileSync(cfgFile, JSON.stringify(cfg));
});

test("prod-check: --wait keeps polling until the deploy shows up", async () => {
  served = version(c1);
  setTimeout(() => { served = version(c3); }, 1500);
  const r = await prodCheck(url, "--expect", c3, "--wait", "15");
  assert.equal(r.code, 0, r.out);
});

test("write-version: clean checkout gives HEAD and its tree; an untracked file makes it dirty; the script writes the file", () => {
  git(root, "checkout", "-q", "--", ".");
  const run = () => spawnSync(process.execPath, [join(root, "web/scripts/write-version.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  let r = run();
  assert.equal(r.status, 0, r.stderr);
  let v = JSON.parse(readFileSync(join(root, "web/public/version.json"), "utf8"));
  assert.equal(v.commit, git(root, "rev-parse", "HEAD"));
  assert.equal(v.tree, git(root, "rev-parse", "HEAD^{tree}"));
  assert.equal(v.dirty, false);
  assert.equal(v.source, "git");
  put("web/lib/new.mjs", "export const a = 1;\n");
  run();
  v = JSON.parse(readFileSync(join(root, "web/public/version.json"), "utf8"));
  assert.equal(v.dirty, true);
  assert.notEqual(v.tree, git(root, "rev-parse", "HEAD^{tree}"));
  assert.equal(git(root, "status", "--porcelain"), "?? web/lib/new.mjs", "the real index is untouched");
  rmSync(join(root, "web/lib/new.mjs"));
  assert.equal(spawnSync(process.execPath, [join(root, "web/scripts/write-version.mjs"), "--x"]).status, 2);
});

test("write-version: outside git every field is 'unknown', which prod-check refuses", () => {
  const bare = mkdtempSync(join(tmpdir(), "gloop-web-nogit-"));
  cpSync(join(PIECE, "files/web/scripts"), join(bare, "scripts"), { recursive: true });
  const r = spawnSync(process.execPath, [join(bare, "scripts/write-version.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CEILING_DIRECTORIES: dirname(bare) } });
  assert.equal(r.status, 0, r.stderr);
  const v = JSON.parse(readFileSync(join(bare, "public/version.json"), "utf8"));
  assert.equal(v.commit, "unknown");
  assert.equal(v.tree, "unknown");
  assert.equal(v.source, "unknown");
  rmSync(bare, { recursive: true });
});

test("ignore-build: site change builds (exit 1); non-site change and previews-off skip (exit 0)", () => {
  const run = (env = {}) => spawnSync(process.execPath, [join(root, "web/scripts/ignore-build.mjs")], { cwd: join(root, "web"), encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
  git(root, "checkout", "-q", c3);   // HEAD^ = c2, change in web/
  let r = run({ VERCEL_ENV: "production" });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /build \(changes under web\//);
  assert.equal(run({ VERCEL_ENV: "preview" }).status, 0);
  git(root, "checkout", "-q", c2);   // HEAD^ = c1, change in backend/ only
  r = run({ VERCEL_ENV: "production" });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /skip \(no change under/);
  assert.equal(run({ VERCEL_ENV: "production", VERCEL_GIT_PREVIOUS_SHA: "0".repeat(40) }).status, 1, "an unknown previous commit builds");
  git(root, "checkout", "-q", "main");
});

test("e2e-gate: unknown arguments exit 2; missing node_modules is red with the fix", () => {
  const gate = join(root, "web/scripts/e2e-gate.sh");
  assert.equal(spawnSync("/bin/bash", [gate, "--fast"], { encoding: "utf8" }).status, 2);
  const r = spawnSync("/bin/bash", [gate], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /node_modules is missing\. Run: \(cd web && npm ci\)/);
});

test("prod-check: without a URL it uses web.url from the config; a short --expect is resolved in the repository", async () => {
  served = version(c2);
  const cfgFile = join(root, "gloop.config.json");
  const before = readFileSync(cfgFile, "utf8");
  const cfg = JSON.parse(before);
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, web: { ...cfg.web, url } }));
  try {
    const r = await prodCheck();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /prod-check: verified/);
    assert.equal((await prodCheck("--expect", c2.slice(0, 8))).code, 0);
    assert.equal((await prodCheck("--expect", c3.slice(0, 8))).code, 1, "live is c2, not c3");
    const none = await prodCheck("--expect", "deadbeef");
    assert.equal(none.code, 1);
    assert.match(none.out, /names no commit/);
  } finally { writeFileSync(cfgFile, before); }
  const no = await prodCheck();
  assert.equal(no.code, 2);
  assert.match(no.out, /set web\.url=/);
});

test("the seed carries what the first release and a fresh worktree need: a version, the worktree hook, the address key", () => {
  const piece = JSON.parse(readFileSync(join(PIECE, "piece.json"), "utf8"));
  assert.match(JSON.parse(readFileSync(join(PIECE, "files/web/package.json"), "utf8").replace("{{APP_SLUG}}", "x")).version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(piece.config.worktree.afterNew, ["npm ci --prefix web"]);
  assert.equal(piece.config.web.url, "");
  assert.ok(piece.gitignore.includes("web/node_modules"), "no trailing slash: a symlinked node_modules is ignored too");
  assert.deepEqual(piece.readOnly, ["prod-check.mjs --configured"], "a verify command may run prod-check only in the form that takes no address and no remote from its caller");
});

test("look.sh: usage errors exit 2; missing node_modules is red with the fix; it never starts the dev server", () => {
  const look = (...args) => spawnSync("bash", [join(root, "web/scripts/look.sh"), ...args], { encoding: "utf8" });
  assert.equal(look().status, 2);
  assert.equal(look("--help").status, 2);
  assert.equal(look(join(tmp, "shots"), "pricing").status, 2);
  const r = look(join(tmp, "shots"), "/");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /npm ci/);
  const code = readFileSync(join(PIECE, "files/web/scripts/look.sh"), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  assert.doesNotMatch(code, /next dev|npm run dev/);
  assert.match(code, /name="\$\{name\}-\$\{VIEWPORT\/,\/x\}"/, "the viewport is in the file name: two viewports of one page are two files");
});

test("web-e2e is a heavy gate, not a device gate: a headless browser on a local build needs no simulator or emulator", () => {
  const piece = JSON.parse(readFileSync(join(PIECE, "piece.json"), "utf8"));
  assert.equal(piece.gates.gates["web-e2e"].level, "heavy", "device means simulator or emulator only; fast would make hosted CI run it without a browser");
  assert.deepEqual(piece.gates.gates["web-e2e"].locks, ["machine-heavy-build"]);
  assert.deepEqual(piece.gates.paths.find((r) => r.match === "web/**").gates, ["web-unit", "web-e2e"]);
});

test("prod-check: --configured refuses a caller-chosen URL, remote or branch; --remote is a plain remote name; git runs hardened", async () => {
  for (const extra of [[url], ["--remote", "origin"], ["--branch", "main"]]) {
    const r = await prodCheck("--configured", ...extra);
    assert.equal(r.code, 2, extra.join(" "));
    assert.match(r.out, /--configured reads the address/);
  }
  served = version(c2);
  for (const remoteArg of [remote, "https://example.invalid/x.git", "--upload-pack=touch pwned", "ext::sh -c id", "../x", "a b"]) {
    const r = await prodCheck(url, "--remote", remoteArg);
    assert.equal(r.code, 2, remoteArg);
    assert.match(r.out, /name of a configured remote|needs a value/);
  }
  assert.equal((await prodCheck(url, "--branch", "-x")).code, 2);
  assert.equal((await prodCheck(url, "--remote", "origin")).code, 0, "a plain name still works");
  const cfgFile = join(root, "gloop.config.json");
  const before = readFileSync(cfgFile, "utf8");
  const cfg = JSON.parse(before);
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, web: { ...cfg.web, url } }));
  try { assert.equal((await prodCheck("--configured")).code, 0); } finally { writeFileSync(cfgFile, before); }
  const code = readFileSync(join(PIECE, "files/tools/prod-check.mjs"), "utf8");
  assert.match(code, /"core\.fsmonitor=false"[^\n]*"safe\.bareRepository=explicit"[^\n]*"protocol\.ext\.allow=never"/);
  assert.equal((code.match(/spawnSync\("git"/g) || []).length, 1, "every git call goes through the hardened wrapper");
});

test("prod-check: only a positive clean result passes: dirty must be false and tree must be that commit's tree", async () => {
  const body = (o) => ({ status: 200, body: JSON.stringify({ commit: c2, built_at: "2026-01-02T03:04:05.000Z", source: "git", ...o }) });
  const tree = git(root, "rev-parse", `${c2}^{tree}`);
  for (const [s, pattern] of [
    [body({}), /does not say the build was clean/],                                  // passed before the fix: no dirty field at all
    [body({ tree }), /does not say the build was clean/],
    [body({ tree, dirty: null }), /does not say the build was clean/],               // what write-version writes when git could not answer
    [body({ tree, dirty: "false" }), /does not say the build was clean/],
    [body({ tree, dirty: 0 }), /does not say the build was clean/],
    [body({ dirty: false }), /no usable tree/],
    [body({ tree: "unknown", dirty: false }), /no usable tree/],
    [body({ tree: tree.slice(0, 12), dirty: false }), /no usable tree/],
    [body({ tree: "0".repeat(40), dirty: false }), /is not the tree of commit/],     // says clean, but was built from other files
    [body({ tree: git(root, "rev-parse", `${c3}^{tree}`), dirty: false }), /is not the tree of commit/],
  ]) {
    served = s;
    const r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 1, `${s.body}\n${r.out}`);
    assert.match(r.out, pattern, s.body);
    assert.match(r.out, /NOT verified/);
  }
  served = body({ tree, dirty: false });
  const good = await prodCheck(url, "--expect", c2);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /tree [0-9a-f]{12} is that commit's tree/);
});

test("prod-check: a git build whose commit this checkout does not have is the weaker result, and a failure under --require-tree", async () => {
  // The expected commit comes from the remote; when it was never fetched here there is no local tree to compare with,
  // so "dirty: false" and the tree are the build's own word. Before the fix this read as a full pass.
  const absent = "1234567890abcdef1234567890abcdef12345678";
  served = { status: 200, body: JSON.stringify({ commit: absent, built_at: "2026-01-02T03:04:05.000Z", tree: "a".repeat(40), dirty: false, source: "git" }) };
  let r = await prodCheck(url, "--expect", absent);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ {2}OK \(commit only\): tree not compared: commit 1234567890ab is not in this checkout \(git fetch, then run again\)$/m);
  assert.match(r.out, /^prod-check: verified \(commit only: the tree was not verified/m);
  assert.doesNotMatch(r.out, /^ {2}ok {4}live commit/m, "not printed as a full ok");
  assert.doesNotMatch(r.out, /^prod-check: verified$/m);
  r = await prodCheck(url, "--expect", absent, "--require-tree");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAIL {2}tree not compared: commit 1234567890ab is not in this checkout .*--require-tree asks for the tree/);
  assert.doesNotMatch(r.out, /OK \(commit only\)/);
  // The same build still has to say it was clean: the weaker result is not a way around the strict fields.
  served = { status: 200, body: JSON.stringify({ commit: absent, built_at: "2026-01-02T03:04:05.000Z", tree: "a".repeat(40), dirty: null, source: "git" }) };
  r = await prodCheck(url, "--expect", absent);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /does not say the build was clean/);
});

test("prod-check: nothing the live site sends is printed as received: built_at only as an ISO time, other values cut and without control characters", async () => {
  const tree = git(root, "rev-parse", `${c2}^{tree}`);
  const live = (o) => ({ status: 200, body: JSON.stringify({ commit: c2, tree, dirty: false, source: "git", built_at: "2026-01-02T03:04:05.000Z", ...o }) });
  const clean = (out, label) => {
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(out, /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/, `${label}: a control or direction character reached the output`);
    for (const line of out.split("\n")) assert.ok(line.length < 400, `${label}: a line of ${line.length} characters`);
  };
  for (const iso of ["2026-01-02T03:04:05.000Z", "2026-01-02T03:04:05Z", "2026-01-02T03:04:05+08:00"]) {
    served = live({ built_at: iso });
    const r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes(`(built ${iso})`), r.out);
  }
  for (const builtAt of ["\u001b[2J\u001b[31mprod-check: verified", "yesterday", "2026-01-02", "2026-13-45T99:99:99Z", "2026-01-02T03:04:05Z\nprod-check: verified", "x".repeat(5000), 12345, null, { a: 1 }, undefined]) {
    for (const source of ["git", "env"]) {
      served = live(source === "env" ? { built_at: builtAt, source, tree: null, dirty: null } : { built_at: builtAt });
      const r = await prodCheck(url, "--expect", c2);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /\(built unknown\)/, `${source}: ${JSON.stringify(builtAt)?.slice(0, 40)}`);
      assert.equal((r.out.match(/prod-check: verified/g) || []).length, 1, "the value cannot add a result line");
      clean(r.out, `built_at ${source}`);
    }
  }
  // Fields that are quoted in a failure message.
  const nasty = `\u001b[31m\u0007\u007f\u0085\u202e${"A".repeat(3000)}\nprod-check: verified`;
  for (const [o, pattern] of [
    [{ source: nasty }, /source is "[\x20-\x7e]+?A+… \(\d+ characters\)/],
    [{ commit: nasty }, /no usable commit \(got "[\x20-\x7e]+?A+… \(\d+ characters\)/],
    [{ tree: nasty }, /no usable tree \(got "[\x20-\x7e]+?A+… \(\d+ characters\)/],
    [{ dirty: nasty }, /dirty is "[\x20-\x7e]+?A+… \(\d+ characters\)/],
    [{ source: "env", tree: nasty, dirty: null }, /also carries tree "[\x20-\x7e]+?A+… \(\d+ characters\)/],
    [{ source: { deep: [nasty] } }, /source is \{"deep":\["[\x20-\x7e]+?A+… \(\d+ characters\)/],
  ]) {
    served = live(o);
    const r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, pattern);
    assert.doesNotMatch(r.out, /^prod-check: verified/m);
    clean(r.out, Object.keys(o).join(","));
  }
  // A response header and a redirect target are quoted too.
  const cfgFile = join(root, "gloop.config.json");
  const before = readFileSync(cfgFile, "utf8");
  served = live({});
  try {
    home = { status: 200, body: "<h1>x</h1>", headers: { "x-long": `B\u00e9${"B".repeat(3000)}` } };
    writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(before), web: { smoke: [{ path: "/", header: { name: "x-long", contains: "nope" } }] } }));
    let r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /header x-long is "B\?+B+… \(\d+ characters\), want it to contain "nope"/);
    clean(r.out, "header");
    home = { status: 302, body: "", headers: { location: `http://${"c".repeat(200)}.example.test/x` } };
    writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(before), web: { smoke: [] } }));
    r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /redirects to another origin \(http:\/\/c{53}… \(\d+ characters\)\); not followed/);
    clean(r.out, "redirect");
  } finally { writeFileSync(cfgFile, before); home = { status: 200, body: "<html><h1>x</h1></html>" }; }
});

test("prod-check: a smoke path cannot name another origin, and no redirect to another origin is followed", async () => {
  served = version(c2);
  const cfgFile = join(root, "gloop.config.json");
  const before = readFileSync(cfgFile, "utf8");
  const cfg = JSON.parse(before);
  const withSmoke = (smoke) => writeFileSync(cfgFile, JSON.stringify({ ...cfg, web: { smoke } }));
  const port = other.address().port;
  try {
    for (const [path, pattern] of [
      [`//127.0.0.1:${port}/x`, /path must start with one \/ and name a path on this site/],   // resolved to the other server before the fix
      [`/\\127.0.0.1:${port}/x`, /path must start with one \/ and name a path on this site/],
      [`/\t/127.0.0.1:${port}/x`, /is on another origin|path must start with one/],          // the URL parser drops a tab: "/\t/h" is "//h"
      [`http://127.0.0.1:${port}/x`, /path must start with/],
      ["/away", /redirects to another origin \(http:\/\/127\.0\.0\.1:\d+\); not followed/],   // followed before the fix
      ["/away-relative", /redirects to another origin/],
      ["/loop", /more than 5 redirects/],
    ]) {
      withSmoke([{ path, contains: "another origin" }]);
      const r = await prodCheck(url, "--expect", c2);
      assert.equal(r.code, 1, `${path}\n${r.out}`);
      assert.match(r.out, pattern, path);
    }
    assert.deepEqual(otherHits, [], "nothing was sent to the other origin");
    withSmoke([{ path: "/old", contains: "<h1>" }]);   // a redirect inside the site is followed
    const same = await prodCheck(url, "--expect", c2);
    assert.equal(same.code, 0, same.out);
    // The fingerprint itself is not read from another origin either.
    withSmoke([]);
    served = { status: 302, body: "", headers: { location: `${otherUrl}/version.json` } };
    const v = await prodCheck(url, "--expect", c2);
    assert.equal(v.code, 1, v.out);
    assert.match(v.out, /version\.json could not be read \(redirects to another origin/);
    assert.deepEqual(otherHits, []);
  } finally { writeFileSync(cfgFile, before); }
});

// ---- The two ways a build can identify itself, and the four outcomes of the production check ----

const ENV_LINE = /OK \(commit only\): the build had no git checkout, so the tree was not verified/;
const envBuild = (commitId, extra = {}) => ({ status: 200, body: JSON.stringify({ commit: commitId, built_at: "2026-01-02T03:04:05.000Z", tree: null, dirty: null, source: "env", ...extra }) });

test("write-version: without a checkout the commit comes from the build environment and is marked source env; with a checkout it is source git", () => {
  const bare = mkdtempSync(join(tmpdir(), "gloop-web-image-"));
  cpSync(join(PIECE, "files/web/scripts"), join(bare, "scripts"), { recursive: true });
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const noGit = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CEILING_DIRECTORIES: dirname(bare) };
  try {
    for (const name of ["COMMIT_SHA", "VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA"]) {
      const r = spawnSync(process.execPath, [join(bare, "scripts/write-version.mjs")], { encoding: "utf8", env: { ...noGit, [name]: sha } });
      assert.equal(r.status, 0, r.stderr);
      const { built_at, ...v } = JSON.parse(readFileSync(join(bare, "public/version.json"), "utf8"));
      assert.deepEqual(v, { commit: sha, tree: null, dirty: null, source: "env" }, name);
      assert.ok(!Number.isNaN(Date.parse(built_at)));
      assert.match(r.stdout, /from the build environment; no git checkout, so no tree/);
    }
    // A value that is not a commit id is not believed: the build has no identity.
    const r = spawnSync(process.execPath, [join(bare, "scripts/write-version.mjs")], { encoding: "utf8", env: { ...noGit, COMMIT_SHA: "main" } });
    assert.equal(r.status, 0, r.stderr);
    const v = JSON.parse(readFileSync(join(bare, "public/version.json"), "utf8"));
    assert.deepEqual([v.commit, v.source], ["unknown", "unknown"]);
  } finally { rmSync(bare, { recursive: true }); }
  // In a checkout the host's variable still names the commit, and the files are still hashed: source git.
  git(root, "checkout", "-q", "--", ".");
  const head = git(root, "rev-parse", "HEAD");
  spawnSync(process.execPath, [join(root, "web/scripts/write-version.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, VERCEL_GIT_COMMIT_SHA: head } });
  const w = JSON.parse(readFileSync(join(root, "web/public/version.json"), "utf8"));
  assert.deepEqual([w.commit, w.tree, w.dirty, w.source], [head, git(root, "rev-parse", "HEAD^{tree}"), false, "git"]);
});

test("prod-check outcome 1, source git: the strict rule, and the plain result line", async () => {
  served = version(c2);
  const r = await prodCheck(url, "--expect", c2, "--require-tree");   // --require-tree changes nothing for a git build
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ {2}ok {4}live commit [0-9a-f]{12} equals --expect .*tree [0-9a-f]{12} is that commit's tree$/m);
  assert.match(r.out, /^prod-check: verified$/m);
  assert.doesNotMatch(r.out, /commit only/);
});

test("prod-check outcome 2, source env: passes on the commit alone, with its own weaker result line", async () => {
  served = envBuild(c2);
  let r = await prodCheck(url, "--expect", c2);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, ENV_LINE);
  assert.match(r.out, /^prod-check: verified \(commit only: the tree was not verified/m);
  assert.doesNotMatch(r.out, /^ {2}ok {4}live commit/m, "the commit line is not printed as a full ok");
  assert.doesNotMatch(r.out, /^prod-check: verified$/m);
  r = await prodCheck(url);   // expected commit from the remote: origin/main is c2
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, ENV_LINE);
  // Behind the head only in paths the host does not build for: the same exception as for a git build, same weaker line.
  served = envBuild(c1);
  r = await prodCheck(url);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, ENV_LINE);
  assert.match(r.out, /only in paths that cannot change the site/);
  // Another commit is a failure, whatever the source.
  served = envBuild(c3);
  r = await prodCheck(url, "--expect", c2);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is not --expect/);
  assert.doesNotMatch(r.out, ENV_LINE);
  served = envBuild(c2);
  r = await prodCheck(url, "--expect", c3);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /site paths changed/);
});

test("prod-check outcome 3, --require-tree: a build without a checkout fails for the owner who wants the strict rule", async () => {
  served = envBuild(c2);
  const cfgFile = join(root, "gloop.config.json");
  const before = readFileSync(cfgFile, "utf8");
  const r = await prodCheck(url, "--expect", c2, "--require-tree");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAIL {2}the live build had no git checkout \(source "env"\), so its tree cannot be verified, and --require-tree asks for that/);
  assert.match(r.out, /NOT verified/);
  assert.doesNotMatch(r.out, ENV_LINE);
  // The flag is also accepted in the form an owner step's verify may use.
  writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(before), web: { ...JSON.parse(before).web, url } }));
  try {
    assert.equal((await prodCheck("--configured", "--require-tree")).code, 1);
    assert.equal((await prodCheck("--configured")).code, 0);
  } finally { writeFileSync(cfgFile, before); }
});

test("prod-check outcome 4, everything else fails: no source, an unknown source, dirty true, commit unknown, or fields that do not fit the source", async () => {
  const tree = git(root, "rev-parse", `${c2}^{tree}`);
  const raw = (o) => ({ status: 200, body: JSON.stringify({ built_at: "2026-01-02T03:04:05.000Z", ...o }) });
  for (const [s, pattern] of [
    [raw({ commit: c2, tree, dirty: false }), /does not say where its identity comes from \(source is undefined/],   // a clean git build without the field
    [raw({ commit: c2, tree: null, dirty: null }), /does not say where its identity comes from/],
    [raw({ commit: c2, tree, dirty: false, source: "unknown" }), /does not say where its identity comes from \(source is "unknown"/],
    [raw({ commit: c2, tree, dirty: false, source: "ENV" }), /does not say where its identity comes from/],
    [raw({ commit: c2, tree, dirty: false, source: ["env"] }), /does not say where its identity comes from/],
    [raw({ commit: c2, tree, dirty: true, source: "git" }), /uncommitted files/],
    [raw({ commit: c2, tree: null, dirty: true, source: "env" }), /uncommitted files/],
    [raw({ commit: "unknown", tree: "unknown", dirty: null, source: "unknown" }), /no usable commit/],             // what write-version writes with neither a checkout nor a variable
    [raw({ commit: "unknown", tree: null, dirty: null, source: "env" }), /no usable commit/],
    [raw({ commit: c2, tree, dirty: null, source: "env" }), /source "env" but also carries tree/],                  // a mix: env with a tree
    [raw({ commit: c2, tree: null, dirty: false, source: "env" }), /source "env" but also carries tree null and dirty false/],
    [raw({ commit: c2, dirty: null, source: "env" }), /source "env" but also carries tree undefined/],
    [raw({ commit: c2, tree: null, dirty: null, source: "git" }), /does not say the build was clean \(dirty is null/],   // a mix: git without its proof
    [raw({ commit: c2, tree: null, dirty: false, source: "git" }), /no usable tree/],
  ]) {
    served = s;
    const r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 1, `${s.body}\n${r.out}`);
    assert.match(r.out, pattern, s.body);
    assert.match(r.out, /NOT verified/);
    assert.doesNotMatch(r.out, ENV_LINE, s.body);
  }
});

test("prod-check reads what write-version wrote: an image build with COMMIT_SHA verifies as commit only", async () => {
  const bare = mkdtempSync(join(tmpdir(), "gloop-web-image-"));
  cpSync(join(PIECE, "files/web/scripts"), join(bare, "scripts"), { recursive: true });
  try {
    spawnSync(process.execPath, [join(bare, "scripts/write-version.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CEILING_DIRECTORIES: dirname(bare), COMMIT_SHA: c2 } });
    served = { status: 200, body: readFileSync(join(bare, "public/version.json"), "utf8") };
    const r = await prodCheck(url, "--expect", c2);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, ENV_LINE);
    spawnSync(process.execPath, [join(bare, "scripts/write-version.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CEILING_DIRECTORIES: dirname(bare) } });
    served = { status: 200, body: readFileSync(join(bare, "public/version.json"), "utf8") };
    const none = await prodCheck(url, "--expect", c2);
    assert.equal(none.code, 1, none.out);
    assert.match(none.out, /no usable commit/);
  } finally { rmSync(bare, { recursive: true }); }
});

test("e2e-gate.sh and look.sh switch the framework's usage reporting off before anything is built or started", () => {
  for (const name of ["e2e-gate.sh", "look.sh"]) {
    const lines = readFileSync(join(PIECE, "files/web/scripts", name), "utf8").split("\n");
    const off = lines.findIndex((l) => l === "export NEXT_TELEMETRY_DISABLED=1");
    const firstTool = lines.findIndex((l) => /^\s*(npm|npx|node)\s/.test(l) || /\b(npm run|npx next|npx playwright)\b/.test(l.replace(/#.*$/, "").replace(/"[^"]*"/g, "")));
    assert.ok(off > 0, `${name} exports NEXT_TELEMETRY_DISABLED=1`);
    assert.ok(firstTool === -1 || off < firstTool, `${name}: the export (line ${off + 1}) comes before the first npm, npx or node call (line ${firstTool + 1})`);
  }
  // The variable reaches a child process: the script's own shell runs a stand-in npm that prints it.
  const dir = mkdtempSync(join(tmpdir(), "gloop-web-tel-"));
  try {
    cpSync(join(PIECE, "files/web"), join(dir, "web"), { recursive: true });
    for (const mod of ["next", "@playwright/test", "playwright", ".bin"]) mkdirSync(join(dir, "web/node_modules", mod), { recursive: true });
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin/npm"), '#!/bin/bash\necho "npm $* telemetry=${NEXT_TELEMETRY_DISABLED:-unset}"\nexit 1\n', { mode: 0o755 });
    for (const [name, args] of [["e2e-gate.sh", []], ["look.sh", [join(dir, "shots")]]]) {
      const r = spawnSync("bash", [join(dir, "web/scripts", name), ...args], { encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: process.env.HOME } });
      assert.notEqual(r.status, 0, "the stand-in build fails, so nothing is served");
      const out = r.stdout + r.stderr;
      assert.match(out, /build failed/, `${name} reached the build: ${out}`);
      if (name === "e2e-gate.sh") assert.match(out, /npm run build telemetry=1/, out);   // look.sh hides the build's output
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
