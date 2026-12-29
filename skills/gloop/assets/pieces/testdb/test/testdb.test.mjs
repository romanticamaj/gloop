// Protects: testdb.sh target guard, migration order, red on failures and container cleanup.
// Scope: a fake docker on PATH records every call; no Docker, no network. The real run is described in references/backend.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILES = join(dirname(fileURLToPath(import.meta.url)), "..", "files");

const FAKE_DOCKER = `#!/bin/bash
# args: --context <ctx> <cmd> ...   or   context inspect <ctx> --format ...
echo "docker $*" >> "\${FAKE_LOG}"
if [ "$1" = "context" ]; then
  [ "$3" = "\${FAKE_CONTEXT:-testctx}" ] || exit 1
  echo "\${FAKE_ENDPOINT:-ssh://testhost}"; exit 0
fi
shift 2
case "$1" in
  inspect) [ -n "\${FAKE_LABELS:-}" ] || exit 1; echo "\${FAKE_LABELS}" ;;
  ps) printf '%s' "\${FAKE_PS:-}" ;;
  rm|run|rmi) exit 0 ;;
  images) [ -z "\${FAKE_IMAGES_FAIL:-}" ] || exit 1; printf '%s' "\${FAKE_IMAGES:-}" ;;
  pull) [ -z "\${FAKE_PULL_FAIL:-}" ] || exit 1 ;;
  logs) exit 0 ;;
  exec)
    case "$*" in
      *pg_isready*) exit 0 ;;
      *"select version from"*) printf '%s' "\${FAKE_APPLIED:-}"; exit 0 ;;
      *printenv*) echo "pw"; exit 0 ;;
    esac
    in="$(cat)"
    echo "STDIN<<\${in}>>" >> "\${FAKE_LOG}"
    if [ -n "\${FAKE_FAIL_ON:-}" ] && printf '%s' "\${in}" | grep -q "\${FAKE_FAIL_ON}"; then echo "psql:<stdin>:1: ERROR:  boom" >&2; exit 3; fi
    exit 0 ;;
esac
`;

function project({ local = {}, config = {}, migrations = {}, tests = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gloop-testdb-"));
  mkdirSync(join(root, "tools/gloop"), { recursive: true });
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "backend/supabase/migrations"), { recursive: true });
  mkdirSync(join(root, "backend/supabase/tests"), { recursive: true });
  copyFileSync(join(FILES, "testdb.sh"), join(root, "tools/gloop/testdb.sh"));
  copyFileSync(join(FILES, "testdb-bootstrap.sql"), join(root, "tools/gloop/testdb-bootstrap.sql"));
  writeFileSync(join(root, "bin/docker"), FAKE_DOCKER);
  chmodSync(join(root, "bin/docker"), 0o755);
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ slug: "acme", ...config }));
  if (local !== null) {
    writeFileSync(join(root, "gloop.local.json"), JSON.stringify({ dockerContext: "testctx", testdbAllowEndpoints: ["ssh://testhost"], ...local }));
  }
  for (const [n, s] of Object.entries(migrations)) writeFileSync(join(root, "backend/supabase/migrations", n), s);
  for (const [n, s] of Object.entries(tests)) writeFileSync(join(root, "backend/supabase/tests", n), s);
  return root;
}

function run(root, args, env = {}) {
  const log = join(root, "docker.log");
  const r = spawnSync("bash", [join(root, "tools/gloop/testdb.sh"), ...args], {
    encoding: "utf8",
    env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, HOME: process.env.HOME, FAKE_LOG: log, FAKE_LABELS: "1/acme", ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr, log: existsSync(log) ? readFileSync(log, "utf8") : "" };
}
const touched = (log) => /docker --context \S+ (exec|run|rm)/.test(log);

test("unknown command and extra arguments exit 2", () => {
  const root = project();
  assert.equal(run(root, ["nuke"]).code, 2);
  assert.equal(run(root, ["migrate", "--force"]).code, 2);
  assert.equal(run(root, []).code, 2);
  rmSync(root, { recursive: true });
});

test("missing gloop.local.json or dockerContext is red with the key name, never a skip", () => {
  let root = project({ local: null });
  let r = run(root, ["run"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /gloop\.local\.json not found/);
  rmSync(root, { recursive: true });
  root = project({ local: { dockerContext: "" } });
  r = run(root, ["run"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /no "dockerContext"/);
  assert.equal(touched(r.log), false);
  rmSync(root, { recursive: true });
});

test("a context that does not exist is red", () => {
  const root = project();
  const r = run(root, ["up"], { FAKE_CONTEXT: "other" });
  assert.equal(r.code, 1);
  assert.match(r.out, /does not exist on this machine/);
  assert.equal(touched(r.log), false);
  rmSync(root, { recursive: true });
});

test("endpoint outside the allow-list: every command refuses before touching a container", () => {
  const root = project({ local: { testdbAllowEndpoints: ["ssh://somewhere-else"] } });
  for (const cmd of ["run", "up", "migrate", "test", "psql", "applied", "down"]) {
    const r = run(root, [cmd]);
    assert.equal(r.code, 1, cmd);
    assert.match(r.out, /not in testdbAllowEndpoints/, cmd);
    assert.equal(touched(r.log), false, cmd);
  }
  rmSync(root, { recursive: true });
});

test("no allow-list at all refuses", () => {
  const root = project({ local: { testdbAllowEndpoints: undefined } });
  const r = run(root, ["migrate"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /no testdbAllowEndpoints/);
  rmSync(root, { recursive: true });
});

test("an endpoint that looks like a hosted database is refused even when allow-listed", () => {
  const ep = "tcp://db.abcdefgh.supabase.co:5432";
  const root = project({ local: { testdbAllowEndpoints: [ep] } });
  const r = run(root, ["migrate"], { FAKE_ENDPOINT: ep });
  assert.equal(r.code, 1);
  assert.match(r.out, /hosted database provider/);
  assert.equal(touched(r.log), false);
  rmSync(root, { recursive: true });
});

test("a container without the gloop labels is refused", () => {
  const root = project({ migrations: { "20260101120000_a.sql": "select 1;" } });
  const r = run(root, ["migrate"], { FAKE_LABELS: "/" });
  assert.equal(r.code, 1);
  assert.match(r.out, /does not carry the gloop test labels/);
  assert.equal(/ exec /.test(r.log), false);
  rmSync(root, { recursive: true });
});

test("migrate applies unapplied files in version order and records each version", () => {
  const root = project({
    migrations: {
      "20260103120000_c.sql": "select 'c';",
      "20260101120000_a.sql": "select 'a';",
      "20260102120000_b.sql": "select 'b';",
    },
  });
  const r = run(root, ["migrate"], { FAKE_APPLIED: "20260101120000\n" });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /applied 20260101120000_a/);
  const order = [...r.out.matchAll(/applied (\d{14})_/g)].map((m) => m[1]);
  assert.deepEqual(order, ["20260102120000", "20260103120000"]);
  assert.match(r.log, /select 'b';[\s\S]*values \('20260102120000', 'b'\); commit;/);
  assert.match(r.out, /2 applied/);
  rmSync(root, { recursive: true });
});

test("a failing migration stops the run with exit 1", () => {
  const root = project({ migrations: { "20260101120000_a.sql": "select broken;", "20260102120000_b.sql": "select 'b';" } });
  const r = run(root, ["migrate"], { FAKE_FAIL_ON: "broken" });
  assert.equal(r.code, 1);
  assert.match(r.out, /migration failed: 20260101120000_a\.sql/);
  assert.doesNotMatch(r.out, /applied 20260102120000/);
  rmSync(root, { recursive: true });
});

test("a migration file without a 14-digit version is an error", () => {
  const root = project({ migrations: { "2026_a.sql": "select 1;" } });
  const r = run(root, ["migrate"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /14-digit version/);
  rmSync(root, { recursive: true });
});

test("test: zero files is red; a failing file is red and named; each file is wrapped in begin/rollback", () => {
  let root = project();
  let r = run(root, ["test"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /no SQL test files/);
  rmSync(root, { recursive: true });
  root = project({ tests: { "010_ok.sql": "select 1;", "020_bad.sql": "select wrong_policy;" } });
  r = run(root, ["test"], { FAKE_FAIL_ON: "wrong_policy" });
  assert.equal(r.code, 1);
  assert.match(r.out, /ok {6}010_ok\.sql/);
  assert.match(r.out, /not ok {2}020_bad\.sql/);
  assert.match(r.out, /2 test file\(s\), 1 failed/);
  assert.match(r.log, /STDIN<<begin;\nselect 1;\n+rollback;>>/);
  rmSync(root, { recursive: true });
});

test("down removes only containers found by name prefix and both labels", () => {
  const root = project();
  const r = run(root, ["down"], { FAKE_PS: "abc123\n" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /ps -aq --filter name=\^acme_testdb --filter label=gloop\.testdb=1 --filter label=gloop\.project=acme/);
  assert.match(r.log, /rm -f -v abc123/);
  const none = run(project(), ["down"]);
  assert.doesNotMatch(none.log, / rm /);
  rmSync(root, { recursive: true });
});

test("run removes the container in its exit trap when a migration fails", () => {
  const root = project({ migrations: { "20260101120000_a.sql": "select broken;" } });
  const r = run(root, ["run"], { FAKE_FAIL_ON: "broken", FAKE_PS: "abc123\n" });
  assert.equal(r.code, 1);
  const lines = r.log.split("\n").filter((l) => l.startsWith("docker "));
  assert.match(lines.at(-1), /rm -f -v abc123/);
  assert.match(r.log, / run -d --name acme_testdb --label gloop\.testdb=1 --label gloop\.project=acme /);
  rmSync(root, { recursive: true });
});

test("the published port and image come from the local and config files", () => {
  const root = project({ local: { testdbPort: 25999 }, config: { testdb: { image: "example/pg:1" } } });
  const r = run(root, ["up"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /-p 25999:5432 .*example\/pg:1/);
  rmSync(root, { recursive: true });
});

test("in a git worktree the machine file is read from the main checkout", () => {
  const root = project({ migrations: { "20260101120000_a.sql": "select 1;" } });
  const g = (...a) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@example.test"); g("config", "user.name", "t");
  writeFileSync(join(root, ".gitignore"), "gloop.local.json\ndocker.log\n");
  g("add", "-A"); g("commit", "-q", "-m", "c");
  const wt = `${root}-wt`;
  assert.equal(g("worktree", "add", "-q", wt).status, 0);
  assert.equal(existsSync(join(wt, "gloop.local.json")), false);
  const r = spawnSync("bash", [join(wt, "tools/gloop/testdb.sh"), "migrate"], {
    encoding: "utf8",
    env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, HOME: process.env.HOME, FAKE_LOG: join(root, "docker.log"), FAKE_LABELS: "1/acme" },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /applied 20260101120000_a\.sql/);
  rmSync(wt, { recursive: true }); rmSync(root, { recursive: true });
});

test("status says what it checked; a dockerHost that is an ssh alias, a URL or unresolvable is red in status and url", () => {
  const bare = project();
  const s = run(bare, ["status"]);
  assert.equal(s.code, 0, s.out);
  assert.match(s.out, /context testctx is on the allow-list/);
  assert.match(s.out, /no test container of this project exists/);
  assert.ok(!touched(s.log), "status changes nothing");
  const good = project({ local: { dockerHost: "127.0.0.1", testdbPort: 25432 } });
  assert.match(run(good, ["status"], { FAKE_PS: "acme_testdb\tpostgres:17-alpine\tUp 2 seconds\n" }).out, /dockerHost 127\.0\.0\.1 resolves; published port 25432\nacme_testdb/);
  assert.match(run(good, ["url"]).out, /^postgresql:\/\/postgres:pw@127\.0\.0\.1:25432\/postgres/);
  for (const [host, why] of [["no-such-alias.invalid", /does not resolve.*ssh -G <alias>/], ["ssh://testhost", /bare DNS name or IP address/], ["me@10.0.0.2", /bare DNS name or IP address/], ["10.0.0.2:5432", /bare DNS name or IP address/]]) {
    const root = project({ local: { dockerHost: host, testdbPort: 25432 } });
    const st = run(root, ["status"]);
    assert.equal(st.code, 1, host);
    assert.match(st.out, why);
    const u = run(root, ["url"]);
    assert.equal(u.code, 1, host);
    assert.doesNotMatch(u.out, /postgresql:\/\//);
    rmSync(root, { recursive: true });
  }
  rmSync(bare, { recursive: true }); rmSync(good, { recursive: true });
});

test("purge removes this project's containers, and the image only when this project's up pulled it; only on an allowed endpoint", () => {
  const root = project({ config: { testdb: { image: "postgres:17-alpine" } } });
  const marker = join(root, ".gloop/testdb/pulled-images");
  const rmi = (log) => (log.match(/ rmi /g) || []).length;
  // The image was on the Docker host before this project: up pulls nothing, purge removes the containers and keeps the image.
  let r = run(root, ["up"], { FAKE_IMAGES: "sha256:abc\n" });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.log, / pull /);
  assert.ok(!existsSync(marker), "nothing is recorded for an image that was already there");
  r = run(root, ["purge"], { FAKE_PS: "abc123\n", FAKE_IMAGES: "sha256:abc\n" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /docker --context testctx rm -f -v abc123/);
  assert.equal(rmi(r.log), 0, "a shared image is not removed");   // before the fix: rmi postgres:17-alpine
  assert.match(r.out, /image postgres:17-alpine kept: this project did not pull it to context testctx/);
  // The image is not on the host: up pulls it and records that, purge then removes it and forgets the record.
  r = run(root, ["up"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /docker --context testctx pull postgres:17-alpine/);
  assert.match(r.out, /pulled postgres:17-alpine to context testctx \(recorded: purge will remove it\)/);
  assert.equal(readFileSync(marker, "utf8"), "ssh://testhost postgres:17-alpine\n");
  run(root, ["up"]);
  assert.equal(readFileSync(marker, "utf8"), "ssh://testhost postgres:17-alpine\n", "one line, however often it is pulled");
  // The record is for one endpoint and one image: another image on the same host is not ours.
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ slug: "acme", testdb: { image: "postgres:16-alpine" } }));
  r = run(root, ["purge"], { FAKE_IMAGES: "sha256:def\n" });
  assert.equal(rmi(r.log), 0);
  assert.match(r.out, /image postgres:16-alpine kept/);
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ slug: "acme", testdb: { image: "postgres:17-alpine" } }));
  const refused = run(root, ["purge"], { FAKE_ENDPOINT: "ssh://elsewhere", FAKE_IMAGES: "sha256:abc\n" });
  assert.equal(refused.code, 1);
  assert.equal(rmi(refused.log), 0, "nothing was removed on the endpoint that is not allowed");
  r = run(root, ["purge"], { FAKE_IMAGES: "sha256:abc\n" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.log, /docker --context testctx rmi postgres:17-alpine/);
  assert.match(r.out, /removed image postgres:17-alpine from context testctx \(this project pulled it\)/);
  assert.equal(readFileSync(marker, "utf8"), "", "the record is gone with the image");
  r = run(root, ["purge"], { FAKE_IMAGES: "sha256:abc\n" });
  assert.equal(rmi(r.log), 1, "a second purge does not remove an image somebody else pulled since");
  assert.match(r.out, /kept/);
  // It cannot ask the host: an error, never a guess in either direction.
  r = run(root, ["purge"], { FAKE_IMAGES_FAIL: "1" });
  assert.equal(r.code, 1);
  assert.match(r.out, /cannot list images/);
  r = run(root, ["up"], { FAKE_PULL_FAIL: "1" });
  assert.equal(r.code, 1);
  assert.match(r.out, /docker pull failed/);
  assert.equal(readFileSync(marker, "utf8"), "", "a failed pull records nothing");
  rmSync(root, { recursive: true });
});
