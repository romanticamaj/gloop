// Protects: prod-migrations.sh applies only with the owner's go, only a file that is committed and pushed, and refuses a repo-internal link, wrong order and unverified applies.
// Scope: a temp git repo with a bare remote, core's real go.mjs and verify-go.mjs, a fake supabase CLI that keeps applied versions in a file; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, chmodSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILES = join(dirname(fileURLToPath(import.meta.url)), "..", "files");
// core's engine: next to ours in an installed project, in the sibling piece inside the skills repo
const CORE = [FILES, join(FILES, "..", "..", "core", "files", "tools")].find((d) => existsSync(join(d, "verify-go.mjs")));
// The fake keeps "production" in a text file of versions. A file containing "boom" fails, as a rolled-back transaction would.
const FAKE = `#!/bin/bash
echo "supabase $*" >> "\${FAKE_LOG}"
file=""; prev=""
for a in "$@"; do [ "\${prev}" = "-f" ] && file="\${a}"; prev="\${a}"; done
if [ -n "\${file}" ]; then
  cp "\${file}" "\${FAKE_STATE}.lastsql"
  grep -q boom "\${file}" && exit 1
  [ -n "\${FAKE_LIE:-}" ] && exit 0
  sed -n "s/.*values ('\\([0-9]*\\)'.*/\\1/p" "\${file}" >> "\${FAKE_STATE}"
  exit 0
fi
[ -n "\${FAKE_DOWN:-}" ] && exit 1
echo "version"; cat "\${FAKE_STATE}" 2>/dev/null
`;

// A go line as the harness runs it: every Bash call is shown to the guard hook first, and for a go line the hook
// leaves the one-use ticket that go.mjs takes.
const shellWord = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, "'\\''")}'`);
function goLine(root, goArgs, opts) {
  spawnSync(process.execPath, ["tools/gloop/guard.mjs"], { cwd: root, encoding: "utf8", input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: root, permission_mode: "default", tool_input: { command: `node tools/gloop/go.mjs ${goArgs.map(shellWord).join(" ")}` } }) });
  return spawnSync(process.execPath, ["tools/gloop/go.mjs", ...goArgs], opts);
}

function setup({ applied = [], migrations = {}, ledger = null, linkInside = false, local = undefined } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "gloop-prodmig-")));
  const root = join(base, "repo"), link = linkInside ? join(root, "linkdir") : join(base, "link");
  for (const d of [join(root, "tools/gloop"), join(root, "backend/supabase/migrations"), join(root, "ops"), join(base, "bin"), link]) mkdirSync(d, { recursive: true });
  for (const f of readdirSync(CORE)) if (/\.(mjs|json)$/.test(f)) copyFileSync(join(CORE, f), join(root, "tools/gloop", f));
  copyFileSync(join(FILES, "prod-migrations.sh"), join(root, "tools/gloop/prod-migrations.sh"));
  writeFileSync(join(base, "bin/supabase"), FAKE); chmodSync(join(base, "bin/supabase"), 0o755);
  writeFileSync(join(root, "gloop.config.json"), "{}");
  writeFileSync(join(root, ".gitignore"), "gloop.local.json\nlinkdir/\n");
  writeFileSync(join(root, "gloop.local.json"), JSON.stringify(local ?? { supabaseLinkDir: link }));
  for (const [n, s] of Object.entries(migrations)) writeFileSync(join(root, "backend/supabase/migrations", n), s);
  if (ledger) writeFileSync(join(root, "ops/backend-deployed.json"), JSON.stringify({ migration: Object.fromEntries(ledger.map((v) => [v, {}])) }));
  const state = join(base, "state");
  writeFileSync(state, applied.map((v) => `${v}\n`).join(""));
  const env0 = { PATH: `${join(base, "bin")}:${process.env.PATH}`, HOME: process.env.HOME, FAKE_LOG: join(base, "log"), FAKE_STATE: state };
  const git = (...a) => { const r = spawnSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); };
  // the migrations are committed on the integration branch and pushed, as the procedure requires
  spawnSync("git", ["init", "-q", "--bare", "-b", "dev", join(base, "origin.git")]);
  git("init", "-q", "-b", "dev"); git("remote", "add", "origin", join(base, "origin.git"));
  const land = (msg = "c") => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", msg); git("push", "-q", "origin", "dev"); };
  land();
  const out = (r) => ({ code: r.status, out: r.stdout + r.stderr });
  // without the consent gate
  const raw = (args, env = {}) => out(spawnSync("/bin/bash", [join(root, "tools/gloop/prod-migrations.sh"), ...args], { cwd: root, encoding: "utf8", env: { ...env0, ...env } }));
  // `apply` as the procedure runs it: through core's go.mjs
  const run = (args, env = {}) => (args[0] !== "apply" ? raw(args, env)
    : out(goLine(root, ["--go", "owner: apply it", "--what", `apply migration ${args[1]}`, "--", "bash", "tools/gloop/prod-migrations.sh", ...args], { cwd: root, encoding: "utf8", env: { ...env0, ...env } })));
  return { base, root, link, run, raw, git, land, state: () => readFileSync(state, "utf8").trim().split("\n").filter(Boolean), log: () => (existsSync(join(base, "log")) ? readFileSync(join(base, "log"), "utf8") : ""), lastSql: () => readFileSync(`${state}.lastsql`, "utf8") };
}
const M = { "20260101120000_a.sql": "create table a ();\n", "20260102120000_b.sql": "create table b ();\n", "20260103120000_c.sql": "create table c ();\n" };

test("usage errors exit 2", () => {
  const s = setup();
  for (const args of [[], ["push"], ["apply"], ["apply", "2026"], ["apply", "20260101120000", "--force"], ["list", "x"]]) assert.equal(s.raw(args).code, 2, args.join(" "));
  rmSync(s.base, { recursive: true });
});

test("no link directory, or one inside the repo, is refused before the CLI is called", () => {
  let s = setup({ local: {} });
  let r = s.run(["list"]);
  assert.equal(r.code, 1); assert.match(r.out, /no "supabaseLinkDir"/); assert.equal(s.log(), "");
  rmSync(s.base, { recursive: true });
  s = setup({ linkInside: true });
  r = s.run(["apply", "20260101120000"]);
  assert.equal(r.code, 1); assert.match(r.out, /inside the repo/); assert.equal(s.log(), "");
  rmSync(s.base, { recursive: true });
});

test("list: agreement is exit 0; an unapplied file or an unrecorded version is exit 1", () => {
  let s = setup({ applied: ["20260101120000"], migrations: { "20260101120000_a.sql": M["20260101120000_a.sql"] }, ledger: ["20260101120000"] });
  let r = s.run(["list"]);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /same {2}20260101120000 {2}production:applied {2}repo:file {2}ledger:recorded/);
  rmSync(s.base, { recursive: true });
  s = setup({ applied: ["20260101120000", "20260102120000"], migrations: M, ledger: ["20260101120000"] });
  r = s.run(["list"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /DIFF {2}20260102120000 {2}production:applied {2}repo:file {2}ledger:-/);
  assert.match(r.out, /DIFF {2}20260103120000 {2}production:- {2}repo:file {2}ledger:-/);
  assert.equal(s.run(["list"], { FAKE_DOWN: "1" }).code, 1);
  rmSync(s.base, { recursive: true });
});

test("apply: runs the file and the version insert in one transaction, then confirms the version is listed", () => {
  const s = setup({ applied: ["20260101120000"], migrations: M });
  const r = s.run(["apply", "20260102120000"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.state(), ["20260101120000", "20260102120000"]);
  assert.match(s.lastSql(), /^begin;\ncreate table b \(\);\n\ninsert into supabase_migrations\.schema_migrations \(version, name\) values \('20260102120000', 'b'\);\ncommit;\n$/);
  assert.match(s.log(), new RegExp(`db query --linked --workdir ${s.link.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`.replace("/var/", "(/private)?/var/")));
  assert.match(r.out, /ledger\.mjs --write migration:20260102120000/);
  rmSync(s.base, { recursive: true });
});

test("apply refuses: skipping an earlier file, going back in time; already applied is a no-op", () => {
  let s = setup({ applied: ["20260101120000"], migrations: M });
  let r = s.run(["apply", "20260103120000"]);
  assert.equal(r.code, 1); assert.match(r.out, /20260102120000 comes first/);
  assert.deepEqual(s.state(), ["20260101120000"]);
  r = s.run(["apply", "20260101120000"]);
  assert.equal(r.code, 0); assert.match(r.out, /already applied/);
  rmSync(s.base, { recursive: true });
  s = setup({ applied: ["20260103120000"], migrations: M });
  r = s.run(["apply", "20260102120000"]);
  assert.equal(r.code, 1); assert.match(r.out, /sorts before 20260103120000/);
  r = s.run(["apply", "20260109120000"]);
  assert.equal(r.code, 1); assert.match(r.out, /no migration file/);
  rmSync(s.base, { recursive: true });
});

test("apply: a failing statement and a success that did not record the version are both red", () => {
  const s = setup({ migrations: { "20260101120000_a.sql": "select boom;\n" } });
  let r = s.run(["apply", "20260101120000"]);
  assert.equal(r.code, 1); assert.match(r.out, /apply failed/);
  writeFileSync(join(s.root, "backend/supabase/migrations/20260101120000_a.sql"), "select 1;\n");
  s.land("fix the migration");
  r = s.run(["apply", "20260101120000"], { FAKE_LIE: "1" });
  assert.equal(r.code, 1); assert.match(r.out, /is not in the applied list/);
  rmSync(s.base, { recursive: true });
});

test("apply verifies its own go: run directly, or under a go given for something else, it exits 3 before the CLI is touched", () => {
  const s = setup({ applied: ["20260101120000"], migrations: M });
  let r = s.raw(["apply", "20260102120000"]);
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /prod-migrations\.sh: NOT RUN \(.*not started by tools\/gloop\/go\.mjs/);
  assert.match(r.out, /go\.mjs --go "<the owner's words>" --what "<action>" -- bash tools\/gloop\/prod-migrations\.sh apply 20260102120000/);
  assert.equal(s.log(), "", "not even the read of applied versions ran");
  // a go for another version is not a go for this one
  const go = spawnSync(process.execPath, ["tools/gloop/go.mjs", "--go", "owner: apply b", "--what", "apply b", "--", "bash", "-c", "true"], { cwd: s.root, encoding: "utf8" });
  assert.notEqual(go.status, 0, "go.mjs itself refuses a shell");
  const id = "forged";
  writeFileSync(join(s.root, "ops/go-log.jsonl"), `${JSON.stringify({ id, at: "x", what: "apply", go: "owner: yes", cmd: ["bash", "tools/gloop/prod-migrations.sh", "apply", "20260103120000"], sums: [] })}\n`);
  r = s.raw(["apply", "20260102120000"], { GLOOP_GO_ID: id });
  assert.equal(r.code, 3, `a log entry for another version opens nothing (what makes a go valid is core's verifyGo, tested there): ${r.out}`);
  assert.deepEqual(s.state(), ["20260101120000"]);
  // list needs no go
  assert.notEqual(s.raw(["list"]).code, 3);
  rmSync(s.base, { recursive: true });
});

test("apply refuses a migration that is not the committed, pushed file, and a file name that could carry SQL", () => {
  const s = setup({ applied: ["20260101120000"], migrations: M });
  const dir = join(s.root, "backend/supabase/migrations");
  // untracked
  writeFileSync(join(dir, "20260104120000_d.sql"), "drop table a;\n");
  s.state();
  let r = s.run(["apply", "20260102120000"]);
  assert.equal(r.code, 0, r.out);
  r = s.run(["apply", "20260103120000"]);
  assert.equal(r.code, 0, r.out);
  r = s.run(["apply", "20260104120000"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /20260104120000_d\.sql is not tracked by git/);
  // committed here, never pushed
  s.git("add", "-A"); s.git("commit", "-q", "-m", "local only");
  r = s.run(["apply", "20260104120000"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /is not on origin\/dev/);
  s.git("push", "-q", "origin", "dev");
  // pushed, then edited in the working tree
  writeFileSync(join(dir, "20260104120000_d.sql"), "drop table a; drop table b;\n");
  r = s.run(["apply", "20260104120000"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /differs from its committed version/);
  // committed again but the push is missing: the local variant is not what was pushed
  s.git("commit", "-qam", "local variant");
  r = s.run(["apply", "20260104120000"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /is not the same file as on origin\/dev/);
  assert.deepEqual(s.state(), ["20260101120000", "20260102120000", "20260103120000"], "nothing reached production");
  s.git("push", "-q", "origin", "dev");
  assert.equal(s.run(["apply", "20260104120000"]).code, 0);

  // the name is written into an SQL statement: only [a-z0-9_]
  for (const bad of ["20260105120000_x'); drop table t; --.sql", "20260105120000_Upper.sql", "20260105120000_a b.sql", "20260105120000_.sql"]) {
    writeFileSync(join(dir, bad), "select 1;\n");
    s.land(`add ${bad.length}`);
    r = s.run(["apply", "20260105120000"]);
    assert.equal(r.code, 1, `${bad}: ${r.out}`);
    assert.match(r.out, /the migration file name must be <version>_<lower-case letters, digits, underscores>\.sql/);
    rmSync(join(dir, bad));
  }
  assert.equal(s.state().length, 4);
  rmSync(s.base, { recursive: true });
});
