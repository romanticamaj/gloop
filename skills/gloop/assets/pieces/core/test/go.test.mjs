// Protects: the consent gate. Nothing runs without the owner's go, and every consented action is logged with its exit code.
// Scope: go.mjs with harmless local commands in temp git repos; no deploy, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENV, INSTALLER, SKILL, commitAll, goLine, hookCall, node, project, put, run, tempDir } from "./helpers.mjs";
import { TICKET_MS } from "../files/tools/guard.mjs";

const raw = (root) => readFileSync(join(root, "ops", "go-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const log = (root) => raw(root).filter((e) => "exit" in e);   // result entries; each has a start entry before it

test("without --go: prints what would run, exits 3, runs nothing, logs nothing", () => {
  const root = project();
  const r = node(root, "go.mjs", ["--what", "deploy the hello function", "--", "touch", "ran.txt"]);
  assert.equal(r.code, 3);
  assert.match(r.out, /NOT RUN/);
  assert.match(r.out, /deploy the hello function/);
  assert.match(r.out, /touch ran.txt/);
  assert.ok(!existsSync(join(root, "ran.txt")));
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")));
  assert.equal(node(root, "go.mjs", ["--go", "  ", "--what", "x", "--", "touch", "ran.txt"]).code, 3, "an empty go is no go");
});

test("with --go: runs the command and appends {id, at, what, go, cmd, exit}", () => {
  const root = project();
  const r = node(root, "go.mjs", ["--go", "owner: yes, deploy hello", "--what", "deploy the hello function", "--", "touch", "ran.txt"]);
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(join(root, "ran.txt")));
  const [entry] = log(root);
  assert.deepEqual(Object.keys(entry), ["id", "at", "pid", "what", "go", "cmd", "exit"]);
  assert.equal(entry.go, "owner: yes, deploy hello");
  assert.deepEqual(entry.cmd, ["touch", "ran.txt"]);
  assert.equal(entry.exit, 0);
  assert.ok(!Number.isNaN(Date.parse(entry.at)));
});

test("--go must be the first argument, so the permission rule `node tools/gloop/go.mjs --go *` always sees it", () => {
  const root = project();
  const r = node(root, "go.mjs", ["--what", "x", "--go", "yes", "--", "touch", "ran.txt"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /--go must be the first argument/);
  assert.ok(!existsSync(join(root, "ran.txt")));
  const ask = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8")).permissions.ask;
  for (const rule of ["Bash(node tools/gloop/go.mjs --go *)", "Bash(node ./tools/gloop/go.mjs --go *)", "Bash(node */tools/gloop/go.mjs --go *)"]) assert.ok(ask.includes(rule), `settings ask rule ${rule}`);
  const guarded = JSON.parse(readFileSync(join(root, "tools", "gloop", "guarded.json"), "utf8")).patterns;
  assert.ok(!guarded.some((p) => p.includes("go.mjs")), "the ask rule for go.mjs is the prompt, not a guarded command");
});

test("a failing command keeps its exit code, and the failure is logged", () => {
  const root = project();
  put(root, "nine.mjs", "process.exit(9);\n");
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "first", "--", "true"]).code, 0);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "second", "--", "node", "nine.mjs"]).code, 9);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "third", "--", "gloop-no-such-tool"]).code, 127);
  assert.deepEqual(log(root).map((e) => e.exit), [0, 9, 127]);
});

test("--rollout appends the step to the rollout file; the file must exist and lie under ops/rollouts/", () => {
  const root = project();
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "step 1", "--rollout", "ops/rollouts/none.md", "--", "true"]).code, 2);
  put(root, "ops/rollouts/2026-01-01-hello.md", "# hello rollout\n1. migrate\n2. deploy\n");
  assert.equal(node(root, "go.mjs", ["--go", "yes to step 1", "--what", "apply migration", "--rollout", "ops/rollouts/2026-01-01-hello.md", "--", "true"]).code, 0);
  assert.match(readFileSync(join(root, "ops/rollouts/2026-01-01-hello.md"), "utf8"), /go: "yes to step 1" · apply migration · `true` · exit 0/);
  assert.equal(log(root)[0].rollout, "ops/rollouts/2026-01-01-hello.md");
  // A path that leaves ops/rollouts/ would let one log line be appended to any file.
  const outside = join(tempDir(), "victim.md");
  writeFileSync(outside, "untouched\n");
  put(root, "README.md", "readme\n");
  for (const file of ["README.md", "ops/rollouts/../../README.md", outside, `../${outside.split("/").pop()}`]) {
    const r = node(root, "go.mjs", ["--go", "yes", "--what", "x", "--rollout", file, "--", "true"]);
    assert.equal(r.code, 2, file);
    assert.match(r.err, /under ops\/rollouts\//);
  }
  assert.equal(readFileSync(outside, "utf8"), "untouched\n");
  assert.equal(readFileSync(join(root, "README.md"), "utf8"), "readme\n");
});

test("--cwd runs the command in a directory of the project, and refuses one outside it", () => {
  const root = project();
  put(root, "backend/workers/api/keep.txt", "x\n");
  const r = node(root, "go.mjs", ["--go", "yes", "--what", "deploy the worker", "--cwd", "backend/workers/api", "--", "touch", "here.txt"]);
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(join(root, "backend/workers/api/here.txt")));
  assert.equal(log(root)[0].cwd, "backend/workers/api");
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x", "--cwd", "..", "--", "touch", "escaped.txt"]).code, 2);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x", "--cwd", "no/such/dir", "--", "true"]).code, 2);
});

test("unknown flags, a missing --what and a missing command exit 2 and run nothing", () => {
  const root = project();
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x", "--yes", "--", "touch", "ran.txt"]).code, 2);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--", "touch", "ran.txt"]).code, 2);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x"]).code, 2);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x", "touch", "ran.txt"]).code, 2);
  assert.ok(!existsSync(join(root, "ran.txt")));
});

test("one go, one action. A shell, eval, inline code, xargs and find -exec are refused and nothing runs", () => {
  const root = project();
  put(root, "scripts/deploy.sh", "touch ran.txt\n");
  const many = [["sh", "-c", "touch ran.txt; touch ran2.txt"], ["bash", "-lc", "touch ran.txt"], ["/bin/bash", "-e", "-c", "touch ran.txt"], ["bash", "-o", "pipefail", "-c", "touch ran.txt"], ["zsh", "-c", "touch ran.txt"],
    ["env", "A=1", "sh", "-c", "touch ran.txt"], ["eval", "touch ran.txt"], ["node", "-e", "require('fs').writeFileSync('ran.txt','')"], ["python3", "-c", "open('ran.txt','w')"],
    ["xargs", "touch"], ["find", ".", "-name", "x", "-exec", "touch", "ran.txt", ";"], ["bash", "scripts/deploy.sh"], ["bash"], ["ssh", "host", "cd app && touch ran.txt"]];
  for (const cmd of many) {
    for (const go of [["--go", "owner: yes"], []]) {
      const r = node(root, "go.mjs", [...go, "--what", "several things", "--", ...cmd]);
      assert.equal(r.code, 2, cmd.join(" "));
      assert.match(r.err, /One go covers one program/);
    }
  }
  assert.ok(!existsSync(join(root, "ran.txt")));
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")), "nothing ran, nothing logged");
  // An engine script run by its interpreter, and a wrapper in front of one program, are one action.
  put(root, "tools/gloop/hello.sh", "#!/usr/bin/env bash\n# gloop-engine\ntouch ran-engine.txt\n");
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "engine script", "--", "bash", "tools/gloop/hello.sh"]).code, 0);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "wrapped", "--", "env", "CI=1", "nice", "touch", "ran-wrapped.txt"]).code, 0);
  assert.ok(existsSync(join(root, "ran-engine.txt")) && existsSync(join(root, "ran-wrapped.txt")));
});

test("a secret value on the command line is refused in every form, with or without --go, and never echoed", () => {
  const root = project();
  const value = "hunter2pw";
  const forms = [
    ["supabase", "secrets", "set", `API_KEY=${value}`], ["npx", "supabase", "secrets", "set", `API_KEY=${value}`, "OTHER=x"], ["/usr/local/bin/supabase", "secrets", "set", "S=1"],
    ["wrangler", "secret", "put", `API_KEY=${value}`], ["wrangler", "secret", "put", "NAME", value], ["vercel", "env", "add", `API_KEY=${value}`, "production"],
    ["gh", "secret", "set", "API", "--body", value], ["gh", "secret", "set", "API", "-b", value], ["gh", "secret", "set", "API", `--body=${value}`], ["gh", "secret", "set", "API", `-b${value}`], ["gh", "secret", "set", "API", value],
    ["vercel", "deploy", "-e", `DB_PASS=${value}`], ["vercel", "deploy", "--build-env", "PIN=1234", "-e", `API_TOKEN=${value}`], ["deployctl", "--token", value], ["deployctl", `--api-key=${value}`], ["supabase", "db", "push", "--password", value],
    ["curl", "-u", `admin:${value}`, "https://example.test/x"], ["curl", "-H", `X-Api-Key: ${value}`, "https://example.test/x"], ["curl", "-H", `Authorization: Bearer ${value}`, "https://example.test/x"], ["curl", `https://admin:${value}@example.test/x`],
    ["fastlane", "ios", "beta", `api_key:${value}`], ["fastlane", "ios", "beta", `app_specific_password:${value}`], ["echo", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
  ];
  for (const cmd of forms) {
    for (const go of [["--go", "owner: yes"], []]) {
      const r = node(root, "go.mjs", [...go, "--what", "set the API key", "--", ...cmd]);
      assert.equal(r.code, 2, cmd.join(" "));
      assert.match(r.err, /refused: a secret value is on the command line/);
      assert.ok(!r.all.includes(value) && !r.all.includes("ghp_abc"), `the value is not echoed back: ${cmd.join(" ")}`);
    }
  }
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")), "nothing ran, nothing logged");
});

test("names-only secret commands run, and the log holds program, subcommand, plain words and safe flag values; every other value is ***", () => {
  const root = project();
  const long = "Zx9Kq2Lm8Tn4Vb6Yc1Rd3Wf5Hg7Jp0SaQeUi";
  const sha = "0123456789abcdef0123456789abcdef01234567";
  put(root, "ops/rollouts/r.md", "# r\n");
  const bin = tempDir("gloop-fakebin-");
  for (const tool of ["supabase", "vercel", "wrangler", "deployctl"]) { writeFileSync(join(bin, tool), "#!/usr/bin/env bash\nexit 0\n"); chmodSync(join(bin, tool), 0o755); }
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const go = (what, cmd, extra = []) => { const r = node(root, "go.mjs", ["--go", "owner: yes", "--what", what, ...extra, "--", ...cmd], env); assert.equal(r.code, 0, r.all); return { r, entry: log(root).at(-1) }; };
  assert.deepEqual(go("set secrets from the env file", ["supabase", "secrets", "set", "--env-file", "ops/prod.env", "--project-ref", "abcdefghijklmnop"]).entry.cmd, ["supabase", "secrets", "set", "--env-file", "ops/prod.env", "--project-ref", "abcdefghijklmnop"]);
  assert.deepEqual(go("put a secret from stdin", ["wrangler", "secret", "put", "API_KEY"]).entry.cmd, ["wrangler", "secret", "put", "API_KEY"]);
  // -p is supabase's password flag and -t vercel's token flag: an unknown flag's value is never logged.
  assert.deepEqual(go("push", ["supabase", "db", "push", "-p", "hunter2pw"]).entry.cmd, ["supabase", "db", "push", "-p", "***"]);
  assert.deepEqual(go("deploy", ["vercel", "deploy", "--prod", "-t", "shortTok1", "--cwd", "web", "--meta", "a b"]).entry.cmd, ["vercel", "deploy", "--prod", "-t", "***", "--cwd", "web", "--meta", "***"]);
  const { r, entry } = go(`deploy with ${long}`, ["deployctl", "deploy", "MODE=dev", long, sha, "note with spaces and hunter2pw", `${sha}:refs/heads/main`, "--region", "eu", "--weird=hunter2pw"], ["--rollout", "ops/rollouts/r.md"]);
  assert.deepEqual(entry.cmd, ["deployctl", "deploy", "MODE=***", "***", sha, "***", `${sha}:refs/heads/main`, "--region", "eu", "--weird=***"]);
  assert.equal(entry.what, "deploy with ***");
  const tracked = readFileSync(join(root, "ops", "go-log.jsonl"), "utf8") + readFileSync(join(root, "ops/rollouts/r.md"), "utf8");
  for (const secret of [long, "hunter2pw", "shortTok1"]) { assert.ok(!tracked.includes(secret), `a tracked file holds ${secret}`); assert.ok(!r.err.includes(secret), `go.mjs printed ${secret}`); }
  // The dry run prints the same redacted line.
  const dry = node(root, "go.mjs", ["--what", "deploy", "--", "deployctl", "-t", "tok-123", `K=${long}`], env);
  assert.equal(dry.code, 3);
  assert.ok(!dry.all.includes("tok-123") && !dry.all.includes(long));
  assert.match(dry.out, /command: deployctl -t \*\*\* K=\*\*\*\n/);
});

test("the --go and --what text is scrubbed (tokens, URL passwords, e-mail addresses, phone numbers) and cut at 200 characters", () => {
  const root = project();
  const r = node(root, "go.mjs", ["--go", `owner said: yes, mail a.person@example.test or call +886 912 345 678, Bearer abc.def-ghi_123, token ghp_abcdefgh12345678, API_KEY=k3yvalue ${"long ".repeat(60)}`, "--what", "call https://admin:hunter2@example.test/hook on 2026-12-28", "--", "true"]);
  assert.equal(r.code, 0, r.all);
  const entry = log(root)[0];
  const tracked = readFileSync(join(root, "ops", "go-log.jsonl"), "utf8");
  for (const secret of ["a.person@example.test", "912 345 678", "abc.def-ghi_123", "ghp_abcdefgh12345678", "k3yvalue", "hunter2"]) { assert.ok(!tracked.includes(secret), `the log holds ${secret}`); assert.ok(!r.err.includes(secret), `go.mjs printed ${secret}`); }
  assert.equal(entry.what, "call https://***@example.test/hook on 2026-12-28", "a date is not a phone number; the user name of a URL goes too");
  assert.ok(entry.go.length <= 201);
  assert.match(entry.go, /^owner said: yes, mail \*\*\* or call \*\*\*, Bearer \*\*\*, token \*\*\*, API_KEY=\*\*\*/);
});

// The check a consented child makes: the one implementation, verifyGo in lib.mjs.
const CHILD = `
import { readFileSync } from "node:fs";
import { verifyGo } from "./tools/gloop/lib.mjs";
const go = verifyGo(process.cwd(), { script: "child.mjs", args: process.argv.slice(2) });
const last = JSON.parse(readFileSync("ops/go-log.jsonl", "utf8").trim().split("\\n").at(-1));
console.log(JSON.stringify({ ok: go.ok, why: go.why, id: process.env.GLOOP_GO_ID || null, keys: Object.keys(last) }));
process.exit(go.ok ? 0 : 3);
`;

test("a start entry {id, at, what, go, cmd, sums} is logged before the command runs, the child gets GLOOP_GO_ID, and the result entry carries the same id", () => {
  const root = project();
  put(root, "child.mjs", CHILD);
  const r = node(root, "go.mjs", ["--go", "owner: yes", "--what", "run the child", "--", "node", "child.mjs", "ios", "check"]);
  assert.equal(r.code, 0, r.all);
  const seen = JSON.parse(r.out.trim());
  assert.equal(seen.ok, true);
  assert.deepEqual(seen.keys, ["id", "at", "pid", "what", "go", "cmd", "sums"], "while the child runs, the last entry is the open start entry");
  const [start, end] = raw(root);
  assert.equal(raw(root).length, 2);
  assert.equal(start.id, seen.id);
  assert.ok(!("exit" in start));
  assert.deepEqual(start.cmd, ["node", "child.mjs", "ios", "check"]);
  assert.equal(end.id, start.id);
  assert.equal(end.exit, 0);
  assert.deepEqual([end.what, end.go, end.cmd], [start.what, start.go, start.cmd]);
  assert.match(start.id, /^[a-z0-9]+-[0-9a-f]{8}$/);
});

test("D2 verifyGo: the go covers exactly one command line, even when the logged cmd is redacted; a finished, missing, foreign or forged-by-env go is refused", () => {
  const root = project();
  put(root, "child.mjs", CHILD);
  // The argument is redacted in the log (it has a space), yet the child still recognises its own command line.
  const ok = node(root, "go.mjs", ["--go", "yes", "--what", "a", "--", "node", "child.mjs", "two words", "--flag", "v"]);
  assert.equal(ok.code, 0, ok.all);
  assert.deepEqual(raw(root)[0].cmd, ["node", "child.mjs", "***", "--flag", "***"]);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "b", "--", "node", "child.mjs", "two"]).code, 0);
  const entries = raw(root);
  assert.equal(new Set(entries.map((e) => e.id)).size, 2);
  const stale = entries[3].id;   // the second run's id: its entry is closed now
  const direct = (args, id) => run("node", ["child.mjs", ...args], { cwd: root, env: { ...ENV, GLOOP_GO_ID: id } });
  assert.equal(direct(["two"], stale).code, 3, "a finished go covers nothing more");
  assert.equal(direct(["two"], "").code, 3, "no id, no consent");
  // A go given for other arguments: an open entry for `child.mjs one` does not cover `child.mjs other`.
  put(root, "tools/gloop/wrap.sh", '#!/usr/bin/env bash\n# gloop-engine\nnode child.mjs other-args\n');
  const r = node(root, "go.mjs", ["--go", "yes", "--what", "c", "--", "bash", "tools/gloop/wrap.sh", "one"]);
  assert.equal(r.code, 3);
  assert.match(r.out, /given for another command line/);
  assert.equal(log(root).at(-1).exit, 3);
  // An inherited GLOOP_GO_ID from an outer shell is replaced, not passed on.
  const outer = node(root, "go.mjs", ["--go", "yes", "--what", "d", "--", "node", "child.mjs", "x"], { GLOOP_GO_ID: "forged" });
  assert.notEqual(JSON.parse(outer.out.trim()).id, "forged");
});

test("D2 bash helper: verify-go.mjs lets a shell script run only under its own go, with exactly its arguments", () => {
  const root = project();
  put(root, "tools/gloop/apply.sh", '#!/usr/bin/env bash\n# gloop-engine\nnode "$(dirname "${0}")/verify-go.mjs" "$(basename "${0}")" "${@}" || exit 3\ntouch "applied-${1}.txt"\n');
  for (const spelling of [["bash", "tools/gloop/apply.sh"], ["bash", "./tools/gloop/apply.sh"], ["sh", "tools/gloop/apply.sh"], ["bash", "-x", "tools/gloop/apply.sh"]]) {
    const r = run(spelling[0], [...spelling.slice(1), "001"], { cwd: root });
    assert.equal(r.code, 3, `${spelling.join(" ")} without a go`);
    assert.match(r.err, /NOT RUN/);
    assert.match(r.err, /go\.mjs --go/);
  }
  assert.ok(!existsSync(join(root, "applied-001.txt")));
  assert.equal(node(root, "go.mjs", ["--go", "owner: apply 001", "--what", "apply migration 001", "--", "bash", "tools/gloop/apply.sh", "001"]).code, 0);
  assert.ok(existsSync(join(root, "applied-001.txt")));
  // A forged id that is not in the log, and the finished id used again, do nothing.
  const done = raw(root)[0].id;
  for (const id of ["forged1", done]) assert.equal(run("bash", ["tools/gloop/apply.sh", "002"], { cwd: root, env: { ...ENV, GLOOP_GO_ID: id } }).code, 3);
  assert.ok(!existsSync(join(root, "applied-002.txt")));
  assert.equal(node(root, "verify-go.mjs", []).code, 2);
});

test("a command that cannot start still closes its entry; a refusal writes no entry at all", () => {
  const root = project();
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x", "--", "gloop-no-such-tool"]).code, 127);
  const [start, end] = raw(root);
  assert.equal(start.id, end.id);
  assert.equal(end.exit, 127);
  assert.equal(node(root, "go.mjs", ["--what", "x", "--", "true"]).code, 3);
  assert.equal(node(root, "go.mjs", ["--go", "yes", "--what", "x", "--", "supabase", "secrets", "set", "K=v"]).code, 2);
  assert.equal(raw(root).length, 2, "neither refusal added an entry");
});

const RELEASE = join(SKILL, "assets", "pieces", "release");
const releaseReady = existsSync(join(RELEASE, "files", "store.mjs")) && run("node", [INSTALLER, "validate", "release"], { cwd: tempDir() }).code === 0;
test("end to end with the release piece: store.mjs accepts the go that core's go.mjs hands over, and refuses without it", { skip: releaseReady ? false : "release piece not present or not valid" }, () => {
  const root = project();
  const add = run("node", [INSTALLER, "add", "release"], { cwd: root });
  assert.equal(add.code, 0, add.all);
  put(root, "apps/ios/fastlane/Fastfile", "# lanes\n");
  commitAll(root, "chore: lanes");
  const bin = tempDir("gloop-fakebin-");   // a stand-in fastlane that only records how it was called
  writeFileSync(join(bin, "fastlane"), `#!/usr/bin/env bash\necho "\${*}" >> "${join(bin, "calls.log")}"\nexit 0\n`);
  chmodSync(join(bin, "fastlane"), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const refused = run("node", ["tools/gloop/store.mjs", "ios", "check"], { cwd: root, env: { ...ENV, ...env } });
  assert.equal(refused.code, 3, refused.all);
  assert.ok(!existsSync(join(bin, "calls.log")), "nothing ran without a go");
  const r = node(root, "go.mjs", ["--go", "owner: check the keys", "--what", "read-only store check", "--", "node", "tools/gloop/store.mjs", "ios", "check"], env);
  assert.equal(r.code, 0, r.all);
  assert.match(readFileSync(join(bin, "calls.log"), "utf8"), /ios check|check/);
  const [start, end] = raw(root);
  assert.deepEqual(start.cmd, ["node", "tools/gloop/store.mjs", "ios", "check"]);
  assert.equal(end.id, start.id);
  assert.equal(end.exit, 0);
});

test("logging: a URL with anything in front of the host, a token prefix inside an argument, and a short flag with its value attached never reach the log", () => {
  const root = project();
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  for (const cmd of [["git", "clone", `https://${token}@example.test/x.git`], ["git", "clone", "https://deploytoken@example.test/x.git"], ["curl", "--url=https://user@example.test/x"], ["deployctl", "--remote", "https://user:pw@example.test"],
    ["deployctl", `note:${token}`], ["deployctl", "--header=X-Key: sk-live-12345678"], ["deployctl", "a=1,token=glpat-abcdefgh1234"], ["deployctl", `--auth=${token}`], ["deployctl", "prefix/sbp_abcdefgh12345678"]]) {
    for (const go of [["--go", "owner: yes"], []]) {
      const r = node(root, "go.mjs", [...go, "--what", "x", "--", ...cmd]);
      assert.equal(r.code, 2, cmd.join(" "));
      assert.match(r.err, /refused: a secret value is on the command line/);
      assert.ok(!r.all.includes(token) && !r.all.includes("deploytoken") && !r.all.includes("12345678"), `echoed: ${cmd.join(" ")}`);
    }
  }
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")));
  const bin = tempDir("gloop-fakebin-");
  for (const tool of ["deployctl", "xcodebuild", "gradle"]) { writeFileSync(join(bin, tool), "#!/usr/bin/env bash\nexit 0\n"); chmodSync(join(bin, tool), 0o755); }
  const run1 = (cmd) => { const r = node(root, "go.mjs", ["--go", "owner: yes", "--what", "x", "--", ...cmd], { PATH: `${bin}:${process.env.PATH}` }); assert.equal(r.code, 0, r.all); return { cmd: log(root).at(-1).cmd, all: r.all }; };
  // A bare ssh user is not a secret, but the address is not logged either.
  assert.deepEqual(run1(["deployctl", "push", "ssh://git@example.test/x.git"]).cmd, ["deployctl", "push", "***"]);
  // -pVALUE: a short flag with its value attached. Only the flag letter is logged, and the next word is not trusted.
  let r = run1(["deployctl", "-phunter2pw", "-Ukeyuser", "plainword", "-x", "--region", "eu"]);
  assert.deepEqual(r.cmd, ["deployctl", "-p***", "-U***", "***", "-x", "--region", "eu"]);
  assert.ok(!r.all.includes("hunter2pw") && !r.all.includes("keyuser"));
  r = run1(["gradle", "bundleRelease", "-Pandroid.injected.signing.store.password=hunter2pw", "-PversionCode=7"]);
  assert.deepEqual(r.cmd, ["gradle", "bundleRelease", "-P***", "-P***"]);
  assert.ok(!r.all.includes("hunter2pw"));
  // Single-dash flags that are whole words are known by name; their values show only when plain.
  assert.deepEqual(run1(["xcodebuild", "-scheme", "App", "-configuration", "Release", "-destination", "generic/platform=iOS", "-allowProvisioningUpdates", "-authenticationKeyID", "ABC123"]).cmd,
    ["xcodebuild", "-scheme", "App", "-configuration", "Release", "-destination", "***", "-allowProvisioningUpdates", "-a***", "***"]);
  const text = readFileSync(join(root, "ops", "go-log.jsonl"), "utf8");
  for (const secret of ["hunter2pw", "keyuser", "ABC123", "example.test"]) assert.ok(!text.includes(secret), `the log holds ${secret}`);
});

// ── second security pass ────────────────────────────────────────────────────────────────────────────────────
const direct = (root, args, env = {}) => run("node", [join(root, "tools", "gloop", "go.mjs"), ...args], { cwd: root, env: { ...ENV, ...env } });   // no hook call first

test("a go line the hook never saw does not run: from a script file, a gate or any other program it has no ticket", () => {
  const root = project();
  const args = ["--go", "owner said yes", "--what", "deploy health", "--", "touch", "ran.txt"];
  // The line inside a script file: the hook sees `bash rel.sh`, not the go line, and nobody is asked.
  put(root, "rel.sh", `${goLine(args)}\n`);
  assert.equal(hookCall(root, "bash rel.sh").code, 0, "the guard cannot see into the file");
  let r = run("bash", ["rel.sh"], { cwd: root, env: ENV });
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /NOT RUN · go\.mjs --go must be the command itself, not a line inside a script/);
  assert.match(r.err, /It was started by a bash that was running something else \(a script file or another command line\)/);
  assert.ok(!existsSync(join(root, "ran.txt")));
  // Started by a program that is not a shell: no ticket, so the same refusal.
  put(root, "runner.mjs", `import { spawnSync } from "node:child_process";\nconst r = spawnSync("node", ["tools/gloop/go.mjs", ...${JSON.stringify(args)}], { stdio: "inherit" });\nprocess.exit(r.status);\n`);
  r = run("node", ["runner.mjs"], { cwd: root, env: ENV });
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /The guard hook has not seen this exact line as a Bash tool call, so nobody was asked about it/);
  assert.match(r.err, /lasts only until the next tool call in this project/);
  assert.ok(!existsSync(join(root, "ran.txt")));
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")), "a refused line leaves no entry");
  // The same line as the tool call itself: the hook answers `ask` and leaves the ticket; go.mjs takes it.
  const asked = hookCall(root, goLine(args));
  assert.equal(JSON.parse(asked.out).hookSpecificOutput.permissionDecision, "ask");
  assert.equal(readdirSync(join(root, ".gloop", "go-tickets")).length, 1);
  r = direct(root, args);
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(join(root, "ran.txt")));
  assert.deepEqual(readdirSync(join(root, ".gloop", "go-tickets")), [], "the ticket is used up");
  // One ticket, one run: the script file cannot ride on the prompt that was answered.
  r = run("bash", ["rel.sh"], { cwd: root, env: ENV });
  assert.equal(r.code, 3);
  assert.equal(log(root).length, 1);
  // A ticket is for exactly these arguments.
  hookCall(root, goLine(args));
  r = direct(root, ["--go", "owner said yes", "--what", "deploy health", "--", "touch", "other.txt"]);
  assert.equal(r.code, 3);
  assert.ok(!existsSync(join(root, "other.txt")));
  // A ticket that waited longer than the limit is refused and removed; the same line is simply asked again.
  const ticket = join(root, ".gloop", "go-tickets", readdirSync(join(root, ".gloop", "go-tickets"))[0]);
  writeFileSync(ticket, `${JSON.stringify({ at: Date.now() - 3 * 60 * 1000, mode: "default" })}\n`);
  r = direct(root, args);
  assert.equal(r.code, 3);
  assert.match(r.err, /answered more than 2 minutes after it was asked\. Run the same line again/);
  assert.ok(!existsSync(ticket));
  // An empty or broken file in the folder is not a ticket.
  hookCall(root, goLine(args));
  writeFileSync(join(root, ".gloop", "go-tickets", readdirSync(join(root, ".gloop", "go-tickets"))[0]), "");
  assert.equal(direct(root, args).code, 3);
  // Refusals that need no ticket keep their own exit codes: a dry run is 3 with NOT RUN on stdout, a refused form is 2.
  assert.match(direct(root, ["--what", "x", "--", "touch", "ran2.txt"]).out, /NOT RUN · needs the owner's go/);
  assert.equal(direct(root, ["--go", "yes", "--what", "x", "--", "sh", "-c", "touch ran2.txt"]).code, 2);
  // Tickets do not pile up: every hook call clears what is left.
  const stale = join(root, ".gloop", "go-tickets", "stale.json");
  writeFileSync(stale, "{}");
  utimesSync(stale, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
  hookCall(root, goLine(args));
  assert.ok(!existsSync(stale));
});

test("a go left open by a killed go.mjs cannot be replayed: the go.mjs that wrote the entry must be running above the command", async () => {
  const root = project();
  put(root, "child.mjs", CHILD);
  put(root, "slow.mjs", 'import { writeFileSync } from "node:fs";\nwriteFileSync("env.json", JSON.stringify({ id: process.env.GLOOP_GO_ID, key: process.env.GLOOP_GO_KEY, pid: process.pid }));\nsetTimeout(() => {}, 60000);\n');
  const args = ["--go", "yes deploy", "--what", "slow deploy", "--", "node", "slow.mjs", "ios", "check"];
  hookCall(root, goLine(args));
  const go = spawn("node", [join(root, "tools", "gloop", "go.mjs"), ...args], { cwd: root, env: ENV, stdio: "ignore" });
  for (let n = 0; n < 100 && !existsSync(join(root, "env.json")); n += 1) await new Promise((r) => setTimeout(r, 100));
  const seen = JSON.parse(readFileSync(join(root, "env.json"), "utf8"));
  const start = raw(root).at(-1);
  assert.equal(start.pid, go.pid, "the start entry names the go.mjs process");
  assert.ok(!("exit" in start));
  go.kill("SIGKILL");
  try { process.kill(seen.pid, "SIGKILL"); } catch { /* already gone */ }
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!("exit" in raw(root).at(-1)), "the entry stays open: go.mjs was killed");
  // Everything the first run had: the id, the key, the same script name and arguments. Still refused.
  put(root, "slow.mjs", CHILD.replace('script: "child.mjs"', 'script: "slow.mjs"'));
  const replay = run("node", ["slow.mjs", "ios", "check"], { cwd: root, env: { ...ENV, GLOOP_GO_ID: seen.id, GLOOP_GO_KEY: seen.key } });
  assert.equal(replay.code, 3, replay.all);
  assert.match(JSON.parse(replay.out.trim()).why, /the go\.mjs that wrote that entry is not running as a parent of this command/);
  // An entry without a pid (written by hand, or by an older go.mjs) is refused the same way.
  const lines = readFileSync(join(root, "ops", "go-log.jsonl"), "utf8").trim().split("\n");
  const noPid = JSON.parse(lines.at(-1)); delete noPid.pid;
  writeFileSync(join(root, "ops", "go-log.jsonl"), `${[...lines.slice(0, -1), JSON.stringify(noPid)].join("\n")}\n`);
  assert.equal(run("node", ["slow.mjs", "ios", "check"], { cwd: root, env: { ...ENV, GLOOP_GO_ID: seen.id, GLOOP_GO_KEY: seen.key } }).code, 3);
});

test("the sums in the committed log are keyed: a redacted value cannot be tested against them, and the key is never written down", () => {
  const root = project();
  put(root, "child.mjs", CHILD);
  put(root, "envdump.mjs", 'console.log(JSON.stringify({ key: process.env.GLOOP_GO_KEY || null }));\n');
  const r = node(root, "go.mjs", ["--go", "yes", "--what", "push the schema", "--", "node", "envdump.mjs", "-p", "hunter2pw"]);
  assert.equal(r.code, 0, r.all);
  const { key } = JSON.parse(r.out.trim());
  assert.match(key, /^[0-9a-f]{64}$/, "the command gets the key in its environment");
  const text = readFileSync(join(root, "ops", "go-log.jsonl"), "utf8");
  assert.ok(!text.includes(key), "the key is not in the log");
  assert.ok(!text.includes("hunter2pw"));
  const start = raw(root)[0];
  const argv = ["node", "envdump.mjs", "-p", "hunter2pw"];
  const body = (i) => `${start.id}\0${JSON.stringify([argv[i].split("/").pop(), ...argv.slice(i + 1)])}`;
  for (let i = 0; i < argv.length; i += 1) {
    assert.ok(!start.sums.includes(createHash("sha256").update(body(i)).digest("hex")), "a plain hash of the id and the arguments would let anyone test a guess");
    assert.ok(!start.sums.includes(createHmac("sha256", "").update(body(i)).digest("hex")));
    assert.ok(start.sums.includes(createHmac("sha256", key).update(body(i)).digest("hex")), "with the key the command recognises its own line");
  }
  // Two runs of the same line give different sums (a fresh key and id each time).
  node(root, "go.mjs", ["--go", "yes", "--what", "push the schema", "--", "node", "envdump.mjs", "-p", "hunter2pw"]);
  assert.notDeepEqual(raw(root)[2].sums, start.sums);
  // Without the key in its environment a command is not covered, even with the right id.
  const ok = node(root, "go.mjs", ["--go", "yes", "--what", "a", "--", "node", "child.mjs", "x"]);
  assert.equal(JSON.parse(ok.out.trim()).ok, true);
  put(root, "tools/gloop/nokey.sh", '#!/usr/bin/env bash\n# gloop-engine\nenv -u GLOOP_GO_KEY node child.mjs x\n');
  const nokey = node(root, "go.mjs", ["--go", "yes", "--what", "b", "--", "bash", "tools/gloop/nokey.sh", "x"]);
  assert.equal(nokey.code, 3);
  assert.match(nokey.out, /GLOOP_GO_KEY is not set/);
});

test("with the release script installed, go.mjs itself refuses a command that moves the production branch without the release check", () => {
  const root = project();
  commitAll(root, "chore: scaffold");
  const moving = [["git", "push", "origin", "dev:main"], ["git", "send-pack", "origin", "dev:main"], ["git", "-c", "remote.origin.push=refs/heads/dev:refs/heads/main", "push", "origin"], ["git", "push", "--all"],
    ["gh", "api", "-X", "PATCH", "repos/o/r/git/refs/heads/main", "-f", "sha=abc"], ["gh", "api", "repos/o/r/merges", "-f", "base=main", "-f", "head=dev"]];
  for (const cmd of moving) assert.equal(direct(root, ["--what", "release", "--", ...cmd]).code, 3, `without the release piece it is an ordinary dry run: ${cmd.join(" ")}`);
  put(root, "tools/gloop/release-web.mjs", "// stand-in\n");
  for (const cmd of moving) {
    const r = node(root, "go.mjs", ["--go", "yes", "--what", "release", "--", ...cmd]);
    assert.equal(r.code, 2, cmd.join(" "));
    assert.match(r.err, /refused: this would move the production branch without the release check .*node tools\/gloop\/release-web\.mjs \[--hotfix \| --rollback <sha>\]/s);
  }
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")));
  for (const cmd of [["git", "push", "origin", "feature-login"], ["git", "push", "origin", "dev"], ["gh", "api", "repos/o/r/git/refs/heads/main"], ["node", "tools/gloop/release-web.mjs"]]) assert.equal(direct(root, ["--what", "x", "--", ...cmd]).code, 3, cmd.join(" "));
});

test("the go text: a `password: value` pair is removed even without a name in front of the word", () => {
  const root = project();
  const r = node(root, "go.mjs", ["--go", "my password: hunter2pw, token=abcd1234efgh", "--what", "the KEY: hunter2pw", "--", "true"]);
  assert.equal(r.code, 0, r.all);
  const text = readFileSync(join(root, "ops", "go-log.jsonl"), "utf8");
  assert.ok(!text.includes("hunter2pw") && !text.includes("abcd1234efgh"), text);
});

test("a ticket is only for the tool call it was written for: a denied prompt leaves nothing a later script can spend", () => {
  const root = project();
  const args = ["--go", "owner said yes", "--what", "deploy health", "--", "touch", "ran.txt"];
  const tickets = () => { try { return readdirSync(join(root, ".gloop", "go-tickets")); } catch { return []; } };
  put(root, "rel.sh", `${goLine(args)}\n`);
  put(root, "runner.mjs", `import { spawnSync } from "node:child_process";\nprocess.exit(spawnSync("node", ["tools/gloop/go.mjs", ...${JSON.stringify(args)}], { stdio: "inherit" }).status);\n`);
  // The owner says no to the prompt: go.mjs never starts and the ticket is still there …
  assert.equal(JSON.parse(hookCall(root, goLine(args)).out).hookSpecificOutput.permissionDecision, "ask");
  assert.equal(tickets().length, 1);
  // … until the very next tool call, whatever it is: its hook call removes the ticket before anything runs.
  assert.equal(hookCall(root, "node runner.mjs").code, 0);
  assert.deepEqual(tickets(), [], "the ticket of the denied prompt outlived the next tool call");
  let r = run("node", ["runner.mjs"], { cwd: root, env: ENV });
  assert.equal(r.code, 3, r.all);
  assert.ok(!existsSync(join(root, "ran.txt")));
  // The same for a call of another kind (a file edit, a connector tool) and for a blocked command.
  for (const next of [{ tool_name: "Write", tool_input: { file_path: join(root, "notes.txt"), content: "x" } }, { tool_name: "mcp__claude_ai_Supabase__list_tables", tool_input: {} }, { tool_name: "Bash", tool_input: { command: "wrangler deploy" } }]) {
    hookCall(root, goLine(args));
    assert.equal(tickets().length, 1);
    run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", cwd: root, ...next }) });
    assert.deepEqual(tickets(), [], `left after ${next.tool_name}`);
  }
  // --check is not a hook call: it neither writes nor clears.
  hookCall(root, goLine(args));
  run("node", [join(root, "tools", "gloop", "guard.mjs"), "--check", "ls"], { cwd: root, env: ENV });
  assert.equal(tickets().length, 1);
  // Even with a live ticket, a shell that runs a script file is not the go line: refused, and the ticket is not spent.
  r = run("bash", ["rel.sh"], { cwd: root, env: ENV });
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /started by a bash that was running something else/);
  assert.ok(!existsSync(join(root, "ran.txt")));
  assert.equal(tickets().length, 1);
  // A shell whose command line is the go line itself is what the harness starts: it runs.
  hookCall(root, goLine(args));
  r = run("bash", ["-c", `${goLine(args)}; true`], { cwd: root, env: ENV });
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(join(root, "ran.txt")));
  assert.equal(TICKET_MS, 2 * 60 * 1000);
});
