// Protects: the list of things only the owner can do survives between sessions, with what is done and when.
// Scope: setup.mjs against docs/setup.md in temp git repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { node, project, put, putJson, readJson, tempDir } from "./helpers.mjs";

const STEP = { id: "app-record", piece: "ios", text: "Create the app record on the web.", why: "Scripted creation is blocked.", leadTime: "1 day", irreversible: true, verify: "ls docs" };

test("a fresh project lists the core owner steps as pending", () => {
  const root = project();
  const all = JSON.parse(node(root, "setup.mjs", ["list", "--json"]).out);
  assert.deepEqual(all.map((s) => s.id), ["git-remote", "branch-protection", "consent-prompts", "commit-email"]);
  assert.match(all[1].text, /cannot move it alone/);
  assert.match(all[1].verify, /^gh api repos\/\{owner\}\/\{repo\}\/branches\/main\/protection$/);
  assert.ok(all.every((s) => !s.done && s.piece === "core" && s.why && s.leadTime));
  const r = node(root, "setup.mjs", ["pending"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /4 pending of 4 owner step\(s\)/);
  assert.match(r.out, /verify: git remote get-url origin/);
});

test("add keeps every field, shows irreversibility, and ignores an id that is already listed", () => {
  const root = project();
  assert.match(node(root, "setup.mjs", ["add", "--json", JSON.stringify(STEP)]).out, /added owner step app-record/);
  assert.match(node(root, "setup.mjs", ["add", "--json", JSON.stringify({ ...STEP, text: "different" })]).out, /already listed/);
  const step = JSON.parse(node(root, "setup.mjs", ["list", "--json"]).out).find((s) => s.id === "app-record");
  assert.deepEqual(step, { id: "app-record", piece: "ios", done: false, text: STEP.text, why: STEP.why, leadTime: "1 day", irreversible: true, verify: "ls docs", doneOn: null, note: null });
  assert.match(node(root, "setup.mjs", ["pending"]).out, /app-record {2}\[IRREVERSIBLE\] {2}\[lead time: 1 day\]/);
});

test("done marks one step with a date and a note; the rest of docs/setup.md is untouched", () => {
  const root = project();
  const before = readFileSync(join(root, "docs/setup.md"), "utf8");
  assert.equal(node(root, "setup.mjs", ["done", "git-remote", "--date", "2026-02-03", "--note", "owner confirmed in chat"]).code, 0);
  const pending = JSON.parse(node(root, "setup.mjs", ["pending", "--json"]).out);
  assert.deepEqual(pending.map((s) => s.id), ["branch-protection", "consent-prompts", "commit-email"]);
  const done = JSON.parse(node(root, "setup.mjs", ["list", "--json"]).out)[0];
  assert.equal(done.doneOn, "2026-02-03");
  assert.equal(done.note, "owner confirmed in chat");
  const after = readFileSync(join(root, "docs/setup.md"), "utf8");
  assert.match(after, /- \[x\] `git-remote` \(core\) .* · done 2026-02-03 · note: owner confirmed in chat/);
  const outside = (t) => t.slice(0, t.indexOf("<!-- gloop:owner-steps:start -->")) + t.slice(t.indexOf("<!-- gloop:owner-steps:end -->"));
  assert.equal(outside(after), outside(before));
  assert.match(node(root, "setup.mjs", ["done", "commit-email"]).out, /marked done \d{4}-\d{2}-\d{2}: commit-email/);
});

test("an unknown id exits 1; bad usage, a bad date and a file without the section exit 2", () => {
  const root = project();
  assert.equal(node(root, "setup.mjs", ["done", "ghost"]).code, 1);
  assert.equal(node(root, "setup.mjs", ["done", "git-remote", "--date", "yesterday"]).code, 2);
  assert.equal(node(root, "setup.mjs", ["list", "--all"]).code, 2);
  assert.equal(node(root, "setup.mjs", ["finish", "git-remote"]).code, 2);
  assert.equal(node(root, "setup.mjs", ["add", "--json", "{not json"]).code, 2);
  assert.equal(node(root, "setup.mjs", ["add", "--json", '{"id":"Bad Id","text":"x"}']).code, 2);
  put(root, "docs/setup.md", "# no markers\n");
  assert.equal(node(root, "setup.mjs", ["list"]).code, 2);
});

const step = (id, verify) => JSON.stringify({ id, text: `Step ${id}.`, why: "w", leadTime: "none", irreversible: false, verify });

test("pending executes nothing by default: a verify command is only printed", () => {
  const root = project();
  // Written straight into the tracked file, as an edit or a merge would: it must never run by listing steps.
  const file = join(root, "docs/setup.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("<!-- gloop:owner-steps:end -->", "- [ ] `planted` (x) Looks harmless. · verify: `touch planted-ran.txt`\n<!-- gloop:owner-steps:end -->"));
  node(root, "setup.mjs", ["add", "--json", step("passes", "test -f docs/setup.md")]);
  for (const args of [["pending"], ["pending", "--json"], ["list"], ["list", "--json"]]) assert.equal(node(root, "setup.mjs", args).code, 0);
  assert.ok(!existsSync(join(root, "planted-ran.txt")), "listing steps ran a command from the markdown file");
  const r = node(root, "setup.mjs", ["pending"]);
  assert.match(r.out, /verify: touch planted-ran\.txt/);
  assert.ok(!/VERIFIED/.test(r.out));
  assert.equal(JSON.parse(node(root, "setup.mjs", ["pending", "--json"]).out).find((s) => s.id === "passes").verified, null);
});

test("pending --verify prints each command, runs allowed ones without a shell, refuses the rest, and marks nothing", () => {
  const root = project();
  const file = join(root, "docs/setup.md");
  const planted = ["- [ ] `planted-touch` (x) One. · verify: `touch planted-ran.txt`", "- [ ] `planted-chain` (x) Two. · verify: `test -f docs/setup.md; touch planted-ran.txt`", "- [ ] `planted-sub` (x) Three. · verify: `test -f $(touch planted-ran.txt)`",
    "- [ ] `planted-go` (x) Four. · verify: `node tools/gloop/go.mjs --go yes --what x -- touch planted-ran.txt`", "- [ ] `planted-redirect` (x) Five. · verify: `ls > planted-ran.txt`", "- [ ] `planted-locks` (x) Six. · verify: `bash tools/gloop/with-locks.sh a -- touch planted-ran.txt`"].join("\n");
  writeFileSync(file, readFileSync(file, "utf8").replace("<!-- gloop:owner-steps:end -->", `${planted}\n<!-- gloop:owner-steps:end -->`));
  node(root, "setup.mjs", ["add", "--json", step("passes", "test -f docs/setup.md")]);
  node(root, "setup.mjs", ["add", "--json", step("fails", "test -f no-such-file")]);
  node(root, "setup.mjs", ["add", "--json", step("quoted", "grep -n 'Owner steps' docs/setup.md")]);
  // A stand-in gh, so a verify that asks the hosting service never leaves this machine.
  const bin = tempDir("gloop-fakebin-");
  writeFileSync(join(bin, "gh"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
  const offline = { PATH: `${bin}:${process.env.PATH}` };
  const r = node(root, "setup.mjs", ["pending", "--verify"], offline);
  assert.equal(r.code, 0, r.all);
  assert.ok(!existsSync(join(root, "planted-ran.txt")), "a refused verify command ran");
  assert.match(r.err, /running \(passes\): test -f docs\/setup\.md/);
  assert.match(r.err, /not run \(planted-touch\): touch planted-ran\.txt\n {2}refused: `touch planted-ran\.txt` is not on the read-only list/);
  assert.match(r.err, /not run \(planted-chain\)[^\n]*\n {2}refused: contains ";"/);
  assert.match(r.err, /not run \(planted-sub\)[^\n]*\n {2}refused: contains "\$"/);
  assert.match(r.err, /not run \(planted-go\)/);
  assert.match(r.err, /not run \(planted-redirect\)[^\n]*\n {2}refused: contains ">"/);
  assert.match(r.err, /not run \(planted-locks\)/);
  assert.match(r.out, /VERIFIED, not yet marked done {2}passes/);
  assert.match(r.out, /VERIFIED, not yet marked done {2}quoted/);
  assert.match(r.out, /PENDING {7,}fails/);
  assert.match(r.out, /PENDING \(verify refused\) {2}planted-touch/);
  assert.match(r.out, /PENDING {7,}consent-prompts/, "a step without a verify command is never called verified");
  assert.match(r.out, /2 of them already pass their verify command; when the owner confirms: node tools\/gloop\/setup\.mjs done <id>/);
  const byId = Object.fromEntries(JSON.parse(node(root, "setup.mjs", ["pending", "--json", "--verify"], offline).out).map((s) => [s.id, s.verified]));
  assert.deepEqual([byId.passes, byId.fails, byId.quoted, byId["planted-touch"], byId["consent-prompts"], byId["git-remote"], byId["branch-protection"]], [true, false, true, false, null, false, false]);
  assert.match(readFileSync(file, "utf8"), /- \[ \] `passes`/, "verifying never marks a step done");
  assert.equal(node(root, "setup.mjs", ["list", "--verify"]).code, 2);
  assert.equal(node(root, "setup.mjs", ["pending", "--no-verify"]).code, 2);
});

test("add refuses a step whose verify command would be refused, and the installer refuses such a piece", () => {
  const root = project();
  for (const bad of ["touch x", "test -f a && ls", "git push origin main", "git config user.email someone", "git log --output=x", "gh api -X DELETE repos/a/b", "node -e 1", "node tools/gloop/go.mjs --go y --what w -- ls",
    "bash tools/gloop/watch.sh --name a --log b -- ls", "node tools/gloop/doctor.mjs --resume --clean", "bash scripts/anything.sh", "docker rm -f x", "git -C . rev-parse HEAD", "git -C /elsewhere status", "git ls-remote --upload-pack=touch origin", "git ls-remote --exec=x origin", "git ls-remote https://example.test/x.git", "git ls-remote --heads ../other",
    "git status --output=x", "gh api -XPOST repos/a/b", "gh api -XDELETE repos/a/b", "gh api repos/a/b -f x=1", "gh api repos/a/b -Fx=1", "gh api repos/a/b --input x.json", "gh api -sXPOST repos/a/b", "gh pr list -XPOST",
    "bash tools/gloop/testdb.sh status", "bash tools/gloop/prod-migrations.sh list", "node tools/gloop/stamp.mjs record", "node tools/gloop/setup.mjs done git-remote", "node tools/gloop/worktree.mjs rm x", "node tools/gloop/doctor.mjs --allocate", "node tools/gloop/doctor.mjs --resume --clean", "node tools/gloop/check.mjs --all", "node tools/gloop/commit-check.mjs",
    "node ../tools/gloop/doctor.mjs", "node /elsewhere/tools/gloop/doctor.mjs", "docker --context c exec x ls",
    // A listed form is matched whole: nothing that names another endpoint, profile, config file or directory rides along.
    "vercel whoami --cwd /elsewhere", "vercel whoami --token x", "wrangler whoami --config other.toml", "fastlane --version --verbose", "supabase projects list --workdir /elsewhere", "supabase migration list --db-url postgres://h/db",
    "supabase secrets list --project-ref abcd", "supabase functions list --profile other", "adb devices -s emulator-5554", "adb devices extra", "xcrun simctl list --set /elsewhere devices", "xcrun simctl list devices extra more", "xcodebuild -version -project x",
    "java -version -jar x.jar", "xcode-select -p -s /elsewhere", "docker ps -H tcp://198.51.100.7:2375", "docker ps --host tcp://198.51.100.7:2375", "docker --context c ps --config /elsewhere", "docker info --tlscacert x", "docker inspect",
    "docker inspect x --context other", "docker --context ../c ps", "docker --context", "docker version extra", "docker context ls extra", "docker context inspect a b", "docker images --config x", "docker -H tcp://198.51.100.7:2375 ps",
    "grep -r secret .", "ls `pwd`", "test -f 'unbalanced"]) {
    const r = node(root, "setup.mjs", ["add", "--json", step("bad", bad)]);
    assert.equal(r.code, 2, `accepted: ${bad}`);
    assert.match(r.err, /the verify command of step bad would be refused/);
  }
  for (const [i, good] of ["git remote get-url origin", "git config --local user.email", "git ls-remote --heads origin", "gh auth status", "gh api repos/acme/acme/branches/main/protection", "test -f ~/.acme/key.properties", "ls docs",
    "grep -n applicationId apps/android/app/build.gradle.kts", "node tools/gloop/doctor.mjs", "node tools/gloop/conf.mjs get slug", "node tools/gloop/stamp.mjs verify --need meta", "xcrun simctl list devices", "adb devices", "docker --context c ps -a", "docker context inspect c", "supabase projects list",
    "xcrun simctl list devices available -j", "adb devices -l", "docker ps --all --filter label=gloop.project=acme -q", "docker --context c inspect --format x acme_db", "docker images -q", "docker version", "docker info", "docker context ls -q",
    "supabase migration list --linked", "supabase functions list -o json", "vercel whoami", "wrangler whoami", "fastlane --version", "xcodebuild -version", "xcode-select -p", "java -version"].entries()) {
    assert.equal(node(root, "setup.mjs", ["add", "--json", step(`good-${i}`, good)]).code, 0, `refused: ${good}`);
  }
  assert.equal(JSON.parse(node(root, "setup.mjs", ["list", "--json"]).out).filter((s) => s.id.startsWith("good-")).length, 32);
});

test("an engine script is allowed in a verify command only as a script + first-words pair a piece declares", () => {
  const root = project();
  const step = (id, verify) => JSON.stringify({ id, piece: "demo", text: "x", why: "y", leadTime: "minutes", irreversible: false, verify });
  assert.equal(node(root, "setup.mjs", ["add", "--json", step("db", "bash tools/gloop/testdb.sh status")]).code, 2, "no installed piece declares the pair");
  const lock = readJson(root, "tools/gloop/engine.lock.json");
  lock.pieces.demo = { version: "0.1.0", files: {}, seeds: {}, localKeys: [], allocate: {}, readOnly: ["testdb.sh status", "version.mjs show"] };
  putJson(root, "tools/gloop/engine.lock.json", lock);
  assert.equal(node(root, "setup.mjs", ["add", "--json", step("db", "bash tools/gloop/testdb.sh status")]).code, 0);
  assert.equal(node(root, "setup.mjs", ["add", "--json", step("ver", "node tools/gloop/version.mjs show")]).code, 0);
  for (const bad of ["bash tools/gloop/testdb.sh up", "bash tools/gloop/testdb.sh status --apply", "bash tools/gloop/testdb.sh status --force", "node tools/gloop/version.mjs bump", "bash tools/gloop/testdb.sh", "bash scripts/testdb.sh status"]) {
    assert.equal(node(root, "setup.mjs", ["add", "--json", step("bad", bad)]).code, 2, `accepted: ${bad}`);
  }
  // A pair in the lock cannot name a runner of other commands.
  lock.pieces.demo.readOnly = ["go.mjs --go", "with-locks.sh x", "../x.sh y", 7];
  putJson(root, "tools/gloop/engine.lock.json", lock);
  for (const bad of ["node tools/gloop/go.mjs --go yes --what x -- ls", "bash tools/gloop/with-locks.sh x -- ls"]) assert.equal(node(root, "setup.mjs", ["add", "--json", step("bad", bad)]).code, 2, `accepted: ${bad}`);
});

test("pending <id> shows and verifies only that step; the setup file keeps no line that goes stale and says where the procedures are", () => {
  const root = project();
  node(root, "setup.mjs", ["add", "--json", step("passes", "test -f docs/setup.md")]);
  node(root, "setup.mjs", ["add", "--json", step("other", "test -f no-such-file")]);
  const r = node(root, "setup.mjs", ["pending", "passes", "--verify"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.err, /^running \(passes\): test -f docs\/setup\.md\n$/, "only the named step's verify command runs");
  assert.match(r.out, /VERIFIED, not yet marked done {2}passes/);
  // One plain result line per step checked: verified, not verified with the reason, or no check exists.
  assert.match(r.out, /^verify passes: verified \(the command exited 0\); not marked done$/m);
  assert.equal(r.out.split("\n").filter((l) => l.startsWith("verify ")).length, 1, "only the step that was checked gets a line");
  const failing = node(root, "setup.mjs", ["pending", "other", "consent-prompts", "passes", "--verify"]);
  assert.deepEqual(failing.out.split("\n").filter((l) => l.startsWith("verify ")), ["verify consent-prompts: no read-only check exists for this step; the owner confirms it",
    "verify passes: verified (the command exited 0); not marked done", "verify other: not verified (the command exited 1)"]);
  const file = join(root, "docs", "setup.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("<!-- gloop:owner-steps:end -->", "- [ ] `planted` (x) Looks harmless. · verify: `touch planted-ran.txt`\n- [ ] `gone` (x) A tool that is not there. · verify: `adb devices`\n<!-- gloop:owner-steps:end -->"));
  const mixed = node(root, "setup.mjs", ["pending", "planted", "gone", "--verify"], { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` });   // node and git, no adb
  assert.match(mixed.out, /^verify planted: not verified \(the command was refused and not run: .+\)$/m);
  assert.match(mixed.out, /^verify gone: not verified \(the command could not be started: ENOENT\)$/m);
  assert.ok(!existsSync(join(root, "planted-ran.txt")));
  assert.equal(node(root, "setup.mjs", ["pending", "passes"]).out.includes("verify passes:"), false, "no result line without --verify");
  const asJson = JSON.parse(node(root, "setup.mjs", ["pending", "other", "passes", "--json", "--verify"]).out);
  assert.deepEqual(asJson.map((x) => [x.id, x.verified, x.verifyResult]), [["passes", true, "verified (the command exited 0); not marked done"], ["other", false, "not verified (the command exited 1)"]]);
  assert.ok(!/git-remote|other/.test(r.out.split("\n").filter((l) => /^(PENDING|VERIFIED)/.test(l)).join("\n")));
  assert.deepEqual(JSON.parse(node(root, "setup.mjs", ["pending", "other", "passes", "--json"]).out).map((x) => x.id), ["passes", "other"]);
  const unknown = node(root, "setup.mjs", ["pending", "no-such-step"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /no owner step with id no-such-step/);
  assert.equal(node(root, "setup.mjs", ["list", "passes"]).code, 2);
  const text = readFileSync(join(root, "docs/setup.md"), "utf8");
  assert.ok(!/## Next command|Update this line/.test(text), "a line nobody updates");
  assert.match(text, /## What is next\n[\s\S]*setup\.mjs pending[\s\S]*features\.mjs handoff/);
  assert.match(text, /## Where the procedures are\n[\s\S]*`gloop-feature`[\s\S]*conf\.mjs get --local gloopSkill[\s\S]*not installed[\s\S]*features\.mjs handoff[\s\S]*docs\/agent-rules\.md/);
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /skills of the `gloop` plugin \(`gloop`, `gloop-feature`, `gloop-ship`\)[\s\S]*Where the procedures are/);
});
