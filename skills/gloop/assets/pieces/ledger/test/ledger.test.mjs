// Protects: ledger drift detection for functions, Workers, migrations and secret names, and the live function diff.
// Scope: throwaway git repositories and a fake supabase CLI; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILES = join(dirname(fileURLToPath(import.meta.url)), "..", "files");
const FN = "backend/supabase/functions";

function repo(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "gloop-ledger-"));
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  mkdirSync(join(root, "tools/gloop"), { recursive: true });
  copyFileSync(join(FILES, "ledger.mjs"), join(root, "tools/gloop/ledger.mjs"));
  copyFileSync(join(FILES, "fn-live-diff.sh"), join(root, "tools/gloop/fn-live-diff.sh"));
  put("gloop.config.json", JSON.stringify({ slug: "acme" }));
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "test");
  const commit = (msg = "c") => { git("add", "-A"); git("commit", "-q", "-m", msg, "--allow-empty"); };
  commit();
  const ledger = (...args) => {
    const r = spawnSync(process.execPath, [join(root, "tools/gloop/ledger.mjs"), ...args], { encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { root, put, commit, ledger, readLedger: () => JSON.parse(readFileSync(join(root, "ops/backend-deployed.json"), "utf8")) };
}

const BASE = {
  [`${FN}/hello/index.ts`]: 'import { handle } from "./handler.ts";\nDeno.serve(handle);\n',
  [`${FN}/hello/handler.ts`]: 'import { json } from "../_shared/http.ts";\nexport const handle = () => json(200, {});\n',
  [`${FN}/hello/secrets.json`]: '["HELLO_KEY"]\n',
  [`${FN}/_shared/http.ts`]: "export const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });\n",
  [`${FN}/_shared/unused.ts`]: "export const x = 1;\n",
  "backend/supabase/migrations/20260101120000_init.sql": "create table t (id int);\n",
  "backend/workers/edge/wrangler.toml": 'name = "acme-edge"\nmain = "src/index.js"\n\n[assets]\ndirectory = "./public"\n',
  "backend/workers/edge/src/index.js": 'import { route } from "./route";\nexport default { fetch: route };\n',
  "backend/workers/edge/src/route.js": "export const route = () => new Response('ok');\n",
  "backend/workers/edge/public/index.html": "<p>hi</p>\n",
};
const ALL = ["fn:hello", "worker:edge", "migration:20260101120000", "secret:HELLO_KEY"];

test("unknown arguments exit 2", () => {
  const r = repo(BASE);
  assert.equal(r.ledger("--frobnicate").code, 2);
  assert.equal(r.ledger("--check", "--list").code, 2);
  assert.equal(r.ledger("fn:hello").code, 2);
  assert.equal(r.ledger("--write").code, 2);
  assert.equal(r.ledger("--write", "fn:nope").code, 2);
  rmSync(r.root, { recursive: true });
});

test("--list names every function, worker, migration and required secret", () => {
  const r = repo(BASE);
  const out = r.ledger("--list");
  assert.equal(out.code, 0);
  assert.deepEqual(out.out.trim().split("\n"), ALL);
  rmSync(r.root, { recursive: true });
});

test("an empty repo is clean; a repo with unrecorded items is drift (exit 1)", () => {
  const empty = repo();
  assert.equal(empty.ledger().code, 0);
  rmSync(empty.root, { recursive: true });
  const r = repo(BASE);
  const out = r.ledger("--check");
  assert.equal(out.code, 1);
  for (const item of ALL) assert.match(out.out, new RegExp(`drift ${item}`));
  assert.deepEqual(r.ledger("--pending").out.trim().split("\n"), ALL);
  assert.equal(r.ledger("--pending").code, 0);
  rmSync(r.root, { recursive: true });
});

test("--write records items; check is then clean; the entry carries commit, files and rollout", () => {
  const r = repo({ ...BASE, "ops/rollouts/2026-01-01-init.md": "# rollout\n" });
  const w = r.ledger("--write", ...ALL, "--rollout", "ops/rollouts/2026-01-01-init.md");
  assert.equal(w.code, 0, w.out);
  assert.equal(r.ledger().code, 0);
  const l = r.readLedger();
  assert.deepEqual(l.fn.hello.files, [`${FN}/_shared/http.ts`, `${FN}/hello/handler.ts`, `${FN}/hello/index.ts`]);
  assert.match(l.fn.hello.commit, /^[0-9a-f]{7,}$/);
  assert.equal(l.fn.hello.rollout, "ops/rollouts/2026-01-01-init.md");
  assert.deepEqual(l.worker.edge.files, ["backend/workers/edge/public/index.html", "backend/workers/edge/src/index.js", "backend/workers/edge/src/route.js", "backend/workers/edge/wrangler.toml"]);
  assert.equal(l.migration["20260101120000"].name, "init");
  assert.deepEqual(Object.keys(l.secret.HELLO_KEY).sort(), ["commit", "rollout", "set_at"]);
  assert.equal(r.ledger("--write", "fn:hello", "--rollout", "ops/rollouts/none.md").code, 2);
  rmSync(r.root, { recursive: true });
});

test("a change in a shared file the function imports is drift; an unimported shared file is not", () => {
  const r = repo(BASE);
  r.ledger("--write", ...ALL);
  r.put(`${FN}/_shared/unused.ts`, "export const x = 2;\n");
  assert.equal(r.ledger().code, 0);
  r.put(`${FN}/_shared/http.ts`, "export const json = () => new Response('changed');\n");
  const out = r.ledger();
  assert.equal(out.code, 1);
  assert.match(out.out, /drift fn:hello/);
  assert.doesNotMatch(out.out, /worker:edge/);
  assert.equal(r.ledger("--pending").out.trim(), "fn:hello");
  rmSync(r.root, { recursive: true });
});

test("worker drift: source, wrangler.toml and static assets all count", () => {
  for (const [file, text] of [["src/route.js", "export const route = () => new Response('v2');\n"], ["wrangler.toml", 'name = "acme-edge"\nmain = "src/index.js"\n[vars]\nA = "1"\n[assets]\ndirectory = "./public"\n'], ["public/index.html", "<p>v2</p>\n"]]) {
    const r = repo(BASE);
    r.ledger("--write", ...ALL);
    r.put(`backend/workers/edge/${file}`, text);
    assert.match(r.ledger().out, /drift worker:edge/, file);
    rmSync(r.root, { recursive: true });
  }
});

test("migrations: new file, edited-after-apply and deleted-after-apply are each drift", () => {
  const r = repo(BASE);
  r.ledger("--write", ...ALL);
  r.put("backend/supabase/migrations/20260102120000_more.sql", "alter table t add column a int;\n");
  let out = r.ledger();
  assert.equal(out.code, 1);
  assert.match(out.out, /drift migration:20260102120000: more is not recorded as applied/);
  r.commit();
  r.ledger("--write", "migration:20260102120000");
  assert.equal(r.ledger().code, 0);
  r.put("backend/supabase/migrations/20260101120000_init.sql", "create table t (id bigint);\n");
  assert.match(r.ledger().out, /migration:20260101120000: the file was edited after it was applied/);
  rmSync(join(r.root, "backend/supabase/migrations/20260101120000_init.sql"));
  out = r.ledger("--json");
  assert.equal(out.code, 1);
  assert.deepEqual(JSON.parse(out.out).drift.map((d) => [d.item, d.why]), [["migration:20260101120000", "missing"]]);
  rmSync(r.root, { recursive: true });
});

test("a secret name added to a function's manifest is drift until recorded", () => {
  const r = repo(BASE);
  r.ledger("--write", ...ALL);
  r.put(`${FN}/hello/secrets.json`, '["HELLO_KEY", "NEW_KEY"]\n');
  const out = r.ledger();
  assert.equal(out.code, 1);
  assert.match(out.out, /drift secret:NEW_KEY: needed by fn:hello/);
  r.put(`${FN}/hello/secrets.json`, '["lower"]\n');
  assert.match(r.ledger().out, /must be a JSON array of secret NAMES/);
  rmSync(r.root, { recursive: true });
});

test("--write refuses uncommitted changes: the recorded commit must contain what was deployed", () => {
  const r = repo(BASE);
  r.put(`${FN}/hello/handler.ts`, 'import { json } from "../_shared/http.ts";\nexport const handle = () => json(201, {});\n');
  const out = r.ledger("--write", "fn:hello");
  assert.equal(out.code, 1);
  assert.match(out.out, /uncommitted changes/);
  r.commit();
  assert.equal(r.ledger("--write", "fn:hello").code, 0);
  rmSync(r.root, { recursive: true });
});

test("an import that resolves to no file fails closed", () => {
  const r = repo({ ...BASE, [`${FN}/hello/handler.ts`]: 'import { gone } from "../_shared/gone.ts";\nexport const handle = gone;\n' });
  const out = r.ledger();
  assert.equal(out.code, 1);
  assert.match(out.out, /resolves to no file/);
  rmSync(r.root, { recursive: true });
});

// ---- fn-live-diff.sh with a fake supabase CLI ----
const FAKE_SUPABASE = `#!/bin/bash
# supabase functions download <fn> --project-ref <ref> --use-api --workdir <dir>
echo "supabase $*" >> "\${FAKE_LOG}"
fn="$3"; while [ "$#" -gt 0 ]; do [ "$1" = "--workdir" ] && dir="$2"; shift; done
[ -d "\${FAKE_LIVE}/\${fn}" ] || exit 1
mkdir -p "\${dir}/supabase/functions"
cp -R "\${FAKE_LIVE}/\${fn}/." "\${dir}/supabase/functions/"
`;
function liveDiff(r, args, live, env = {}) {
  const bin = join(r.root, ".bin"), liveDir = join(r.root, ".live");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "supabase"), FAKE_SUPABASE);
  chmodSync(join(bin, "supabase"), 0o755);
  for (const [rel, text] of Object.entries(live)) { mkdirSync(dirname(join(liveDir, rel)), { recursive: true }); writeFileSync(join(liveDir, rel), text); }
  const res = spawnSync("/bin/bash", [join(r.root, "tools/gloop/fn-live-diff.sh"), ...args], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, FAKE_LOG: join(r.root, ".supabase.log"), FAKE_LIVE: liveDir, SUPABASE_PROJECT_REF: "testref", ...env },
  });
  return { code: res.status, out: res.stdout + res.stderr };
}
const LIVE_SAME = {
  "hello/hello/index.ts": BASE[`${FN}/hello/index.ts`],
  "hello/hello/handler.ts": BASE[`${FN}/hello/handler.ts`],
  "hello/_shared/http.ts": BASE[`${FN}/_shared/http.ts`],
};

test("fn-live-diff: equal download is green; a differing or extra live file is red", () => {
  const r = repo(BASE);
  r.ledger("--write", ...ALL);
  let out = liveDiff(r, [], LIVE_SAME);
  assert.equal(out.code, 0, out.out);
  assert.match(out.out, /same {2}hello: 3 file\(s\)/);
  out = liveDiff(r, [], { ...LIVE_SAME, "hello/_shared/http.ts": "export const json = 'old';\n" });
  assert.equal(out.code, 1);
  assert.match(out.out, /diff {2}hello: _shared\/http\.ts differs/);
  out = liveDiff(r, ["hello"], { ...LIVE_SAME, "hello/hello/extra.ts": "x\n" });
  assert.equal(out.code, 1);
  assert.match(out.out, /live has hello\/extra\.ts/);
  rmSync(r.root, { recursive: true });
});

test("fn-live-diff: missing ref, failed download and unknown flags are not green", () => {
  const r = repo(BASE);
  r.ledger("--write", ...ALL);
  assert.equal(liveDiff(r, ["--force"], LIVE_SAME).code, 2);
  let out = liveDiff(r, [], LIVE_SAME, { SUPABASE_PROJECT_REF: "" });
  assert.equal(out.code, 1);
  assert.match(out.out, /no project ref/);
  out = liveDiff(r, ["ghost"], LIVE_SAME);
  assert.equal(out.code, 1);
  assert.match(out.out, /download failed/);
  rmSync(r.root, { recursive: true });
});

test("fn-live-diff: a function changed in the repo and not deployed yet is left to the ledger", () => {
  const r = repo(BASE);
  r.ledger("--write", ...ALL);
  assert.equal(liveDiff(r, ["--list"], {}).out.trim(), "hello");
  r.put(`${FN}/hello/handler.ts`, 'import { json } from "../_shared/http.ts";\nexport const handle = () => json(202, {});\n');
  assert.equal(liveDiff(r, ["--list"], {}).out.trim(), "");
  const out = liveDiff(r, [], LIVE_SAME);
  assert.equal(out.code, 0);
  assert.match(out.out, /later hello/);
  rmSync(r.root, { recursive: true });
});

// ── backend-deploy.mjs: the one deploy (and rollback) command ───────────────
import { existsSync as exists, readdirSync as ls, realpathSync as real } from "node:fs";
import { pathToFileURL } from "node:url";
const CORE = [FILES, join(FILES, "..", "..", "core", "files", "tools")].find((d) => exists(join(d, "verify-go.mjs")));

// A go line as the harness runs it: every Bash call is shown to the guard hook first, and for a go line the hook
// leaves the one-use ticket that go.mjs takes.
const shellWord = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, "'\\''")}'`);
function goLine(root, goArgs, opts) {
  spawnSync(process.execPath, ["tools/gloop/guard.mjs"], { cwd: root, encoding: "utf8", input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: root, permission_mode: "default", tool_input: { command: `node tools/gloop/go.mjs ${goArgs.map(shellWord).join(" ")}` } }) });
  return spawnSync(process.execPath, ["tools/gloop/go.mjs", ...goArgs], opts);
}

function deployRepo() {
  const base = real(mkdtempSync(join(tmpdir(), "gloop-deploy-test-")));
  const root = join(base, "repo");
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  mkdirSync(join(root, "tools/gloop"), { recursive: true }); mkdirSync(join(base, "bin"));
  for (const f of ls(CORE)) if (/\.(mjs|json)$/.test(f)) copyFileSync(join(CORE, f), join(root, "tools/gloop", f));
  copyFileSync(join(FILES, "backend-deploy.mjs"), join(root, "tools/gloop/backend-deploy.mjs"));
  put("gloop.config.json", JSON.stringify({ slug: "acme", branches: { integration: "dev", production: "main" } }));
  put(".gitignore", "gloop.local.json\n");
  put("gloop.local.json", JSON.stringify({ supabaseProjectRef: "abcdefghijklmnopqrst" }));
  for (const [rel, text] of Object.entries(BASE)) put(rel, text);
  // stand-ins: record how they were called and what the function source was at that moment
  for (const tool of ["supabase", "wrangler"]) {
    writeFileSync(join(base, "bin", tool), `#!/bin/bash\necho "${tool} $* | cwd=$(pwd) | go=\${GLOOP_GO_ID:+set}" >> "${join(base, "calls.log")}"\n[ "${tool}" = supabase ] && { [ -f "backend/supabase/functions/$3/index.ts" ] || { echo "entrypoint path does not exist" >&2; exit 1; }; head -1 "backend/supabase/functions/$3/index.ts" >> "${join(base, "deployed.log")}"; }\nexit \${FAKE_EXIT:-0}\n`);
    chmodSync(join(base, "bin", tool), 0o755);
  }
  const env = { ...process.env, PATH: `${join(base, "bin")}:${process.env.PATH}`, GLOOP_GO_ID: "" };
  const git = (...a) => { const r = spawnSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
  spawnSync("git", ["init", "-q", "--bare", "-b", "dev", join(base, "origin.git")]);
  git("init", "-q", "-b", "dev"); git("remote", "add", "origin", join(base, "origin.git"));
  const land = (msg = "c") => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", msg); git("push", "-q", "origin", "dev"); return git("rev-parse", "HEAD"); };
  const out = (r) => ({ code: r.status, out: r.stdout + r.stderr });
  const raw = (...args) => out(spawnSync(process.execPath, ["tools/gloop/backend-deploy.mjs", ...args], { cwd: root, encoding: "utf8", env }));
  const viaGo = (args, extra = {}) => out(goLine(root, ["--go", "owner: deploy it", "--what", `deploy ${args.join(" ")}`, "--", "node", "tools/gloop/backend-deploy.mjs", ...args], { cwd: root, encoding: "utf8", env: { ...env, ...extra } }));
  const read = (f) => (exists(join(base, f)) ? readFileSync(join(base, f), "utf8").trim().split("\n") : []);
  return { base, root, put, git, land, raw, viaGo, calls: () => read("calls.log"), deployed: () => read("deployed.log") };
}

test("backend-deploy: the function command is the form that works from the project root, and the ref never comes from the command line", async () => {
  const { plan } = await import(pathToFileURL(join(deployRepoOnce().root, "tools/gloop/backend-deploy.mjs")).href);
  assert.deepEqual(plan({ kind: "fn", name: "hello", config: {}, local: { supabaseProjectRef: "abcdefghijklmnopqrst" } }).args, ["functions", "deploy", "hello", "--project-ref", "abcdefghijklmnopqrst", "--workdir", "backend", "--use-api"]);
  assert.doesNotMatch(plan({ kind: "fn", name: "hello", config: {}, local: { supabaseProjectRef: "abcdefghijklmnopqrst" } }).args.join(" "), /no-verify-jwt/);
  assert.deepEqual(plan({ kind: "worker", name: "edge", config: {} }), { program: "wrangler", args: ["deploy"], cwd: "backend/workers/edge", dirs: ["backend/workers/edge"], source: "backend/workers/edge/wrangler.toml" });
  assert.throws(() => plan({ kind: "fn", name: "hello", config: {}, local: {} }), /supabaseProjectRef is missing/);
  assert.throws(() => plan({ kind: "fn", name: "hello", config: {}, local: { supabaseProjectRef: "x --debug" } }), /not a project ref/);
  assert.throws(() => plan({ kind: "fn", name: "../x", config: {}, local: {} }), /not a function name/);
  assert.throws(() => plan({ kind: "fn", name: "--all", config: {}, local: {} }), /not a function name/);
  assert.throws(() => plan({ kind: "db", name: "x" }), /unknown kind/);
  assert.throws(() => plan({ kind: "fn", name: "hello", config: { backend: { functionsDir: "api/fns" } }, local: { supabaseProjectRef: "abcdefghijklmnopqrst" } }), /only deploys from a directory named supabase\/functions/);
});
let once = null;
function deployRepoOnce() { once ??= deployRepo(); return once; }
process.on("exit", () => { if (once) rmSync(once.base, { recursive: true, force: true }); });

test("backend-deploy: needs the owner's go, deploys only committed and pushed source, and rolls back from a temporary worktree", () => {
  const s = deployRepo();
  const first = s.land("backend");
  // no go: refused, the CLI is not started; --dry-run shows the command without the ref
  let r = s.raw("fn", "hello");
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /NOT RUN \(.*not started by tools\/gloop\/go\.mjs/);
  r = s.raw("fn", "hello", "--dry-run");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /would deploy fn hello from \w{8}: supabase functions deploy hello --project-ref <ref> --workdir backend --use-api/);
  assert.deepEqual(s.calls(), []);
  assert.equal(s.raw("fn").code, 2);
  assert.equal(s.raw("fn", "hello", "--no-verify-jwt").code, 2, "no flag is passed through to the CLI");

  // with a go: the CLI runs from the project root and finds the function (the bare documented form did not)
  r = s.viaGo(["fn", "hello"]);
  assert.equal(r.code, 0, r.out);
  assert.match(s.calls()[0], new RegExp(`^supabase functions deploy hello --project-ref abcdefghijklmnopqrst --workdir backend --use-api \\| cwd=${s.root} \\| go=set$`));
  assert.match(r.out, /ledger\.mjs --write fn:hello/);
  r = s.viaGo(["worker", "edge"]);
  assert.equal(r.code, 0, r.out);
  assert.match(s.calls()[1], new RegExp(`^wrangler deploy \\| cwd=${s.root}/backend/workers/edge `));

  // uncommitted source, and a commit that was never pushed, are refused
  s.put(`${FN}/hello/index.ts`, "// v2\nDeno.serve(() => new Response('2'));\n");
  r = s.viaGo(["fn", "hello"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Uncommitted or untracked files under backend\/supabase: backend\/supabase\/functions\/hello\/index\.ts/);
  s.git("commit", "-qam", "v2");
  r = s.viaGo(["fn", "hello"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /is in no branch of origin/);
  s.git("push", "-q", "origin", "dev");
  assert.equal(s.viaGo(["fn", "hello"]).code, 0);
  assert.equal(s.viaGo(["fn", "nope"]).code, 1, "a function that does not exist at that commit");
  assert.equal(s.calls().length, 3);

  // rollback: the source of the earlier commit is what the CLI sees; the checkout is untouched; no ledger advice
  r = s.viaGo(["fn", "hello", "--at", first]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /rolled fn hello back to \w{8}\. Do NOT write the ledger/);
  assert.deepEqual(s.deployed().slice(-2), ["// v2", 'import { handle } from "./handler.ts";']);
  assert.doesNotMatch(s.calls().at(-1), new RegExp(`cwd=${s.root} `), "it ran in the temporary worktree");
  assert.equal(readFileSync(join(s.root, FN, "hello/index.ts"), "utf8").split("\n")[0], "// v2");
  assert.equal(s.git("worktree", "list").split("\n").length, 1, "the temporary worktree is gone");
  // a failing CLI is reported with its exit code
  r = s.viaGo(["fn", "hello"], { FAKE_EXIT: "4" });
  assert.equal(r.code, 4);
  assert.match(r.out, /Whether production changed is not known from here/);
  rmSync(s.base, { recursive: true });
});
