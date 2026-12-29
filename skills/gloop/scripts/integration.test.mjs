// Protects: the pieces work together as shipped. Installed in the documented day-0 order, every `add` succeeds without extra flags, the project's own meta gate is green, and nothing outward runs without the owner's go.
// Scope: the real installer and the real pieces in temp git repos, for four install sets; local commits only, no network, no devices, no builds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALLER = join(HERE, "gloop.mjs");
const PIECES = join(HERE, "..", "assets", "pieces");
const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); made.push(d); return d; };
// A faked machine inventory for doctor, a private lock directory and a fixed git identity: nothing here reads or
// changes the real machine's simulators, ports or locks.
const ENV = { ...process.env, GLOOP_LOCK_DIR: temp("gloop-locks-"), GLOOP_DOCTOR_FAKE: JSON.stringify({ listening: [], simulators: [], avds: [], emulatorPorts: [], lockNumbers: [] }),
  GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
for (const k of ["GLOOP_PIECES_DIR", "NODE_TEST_CONTEXT", "GLOOP_GO_ID", "GLOOP_GO_KEY", "GLOOP_HELD_LOCKS", "GLOOP_ROOT", "GLOOP_SLUG"]) delete ENV[k];
const run = (cwd, cmd, args, input) => { const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: ENV, input, timeout: 300000 }); return { code: r.status, out: r.stdout || "", err: r.stderr || "", all: `${r.stdout || ""}${r.stderr || ""}` }; };
const ship = (cwd, ...args) => run(cwd, "node", [INSTALLER, ...args]);
const tool = (cwd, script, ...args) => run(cwd, "node", [join("tools", "gloop", script), ...args]);
const guard = (cwd, command) => run(cwd, "node", [join("tools", "gloop", "guard.mjs")], JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd, tool_input: { command } }));
const connector = (cwd, name) => run(cwd, "node", [join("tools", "gloop", "guard.mjs")], JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, cwd, tool_input: {} }));
const mac = process.platform === "darwin";
const ALL = readdirSync(PIECES).filter((n) => existsSync(join(PIECES, n, "piece.json"))).sort();

test("every shipped piece is valid", () => {
  const r = ship(temp("gloop-int-"), "validate");
  assert.equal(r.code, 0, r.all);
  for (const name of ALL) assert.match(r.out, new RegExp(`^${name}@\\S+: ok$`, "m"));
});

// The order the hub skill documents: init, first local commit, features and the surfaces, the later pieces,
// then doctor --allocate (after the pieces, because they declare what it allocates).
function install(surfaces, later = []) {
  const root = temp("gloop-int-");
  let r = ship(root, "init", "--name", "Acme Notes", "--slug", "acme-notes", "--surfaces", surfaces.join(","));
  assert.equal(r.code, 0, `init: ${r.all}`);
  assert.equal(run(root, "git", ["add", "-A"]).code, 0);
  r = run(root, "git", ["commit", "-q", "-m", "chore: scaffold acme notes"]);
  assert.equal(r.code, 0, `first commit: ${r.all}`);
  for (const piece of ["features", ...surfaces, ...later]) {
    r = ship(root, "add", piece);
    assert.equal(r.code, 0, `add ${piece} (no flags): ${r.all}`);
  }
  r = tool(root, "doctor.mjs", "--allocate");
  assert.ok(!/TypeError|ReferenceError|SyntaxError/.test(r.all), `doctor --allocate crashed: ${r.all}`);
  const config = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8"));
  const local = JSON.parse(readFileSync(join(root, "gloop.local.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "tools", "gloop", "engine.lock.json"), "utf8"));
  for (const [piece, info] of Object.entries(lock.pieces)) for (const key of Object.keys(info.allocate || {})) assert.ok(local[key] !== null && local[key] !== undefined && local[key] !== "", `doctor --allocate left ${key} (piece ${piece}) empty`);
  return { root, config, lock };
}
function green(root, label) {
  // The project's own meta gate: engine files unedited, gates consistent, guard wired, no machine facts in tracked files.
  const meta = tool(root, "check.mjs", "--gate", "meta");
  assert.equal(meta.code, 0, `${label}: the meta gate is red:\n${meta.all.split("\n").filter((l) => /not ok|error:|FAIL|red/.test(l)).slice(0, 30).join("\n") || meta.all.slice(-3000)}`);
  // The consent gate: nothing runs without the owner's go.
  const dry = tool(root, "go.mjs", "--what", "deploy the website", "--", "touch", "ran-without-go.txt");
  assert.equal(dry.code, 3, dry.all);
  assert.match(dry.out, /NOT RUN/);
  assert.ok(!existsSync(join(root, "ran-without-go.txt")));
  assert.ok(!existsSync(join(root, "ops", "go-log.jsonl")));
  for (const raw of ["vercel deploy --prod", "git push origin main", "supabase db push", "fastlane ios beta", "wrangler deploy", "supabase db \\\n push", "./gradlew :app:publishReleaseBundle"]) assert.equal(guard(root, raw).code, 2, `${label}: the guard let through: ${raw}`);
  for (const raw of ["fastlane --version", "wrangler deploy --dry-run", "supabase db push --local", 'node tools/gloop/guard.mjs --check "fastlane beta"', "git push origin feature-login"]) assert.equal(guard(root, raw).code, 0, `${label}: the guard stopped ordinary work: ${raw}`);
  // A go line that was not itself the tool call (here: inside a script file) was never shown to anyone and does not run.
  writeFileSync(join(root, "rel.sh"), 'node tools/gloop/go.mjs --go "owner said yes" --what "deploy" -- touch ran-from-script.txt\n');
  const scripted = run(root, "bash", ["rel.sh"]);
  rmSync(join(root, "rel.sh"));
  assert.equal(scripted.code, 3, `${label}: ${scripted.all}`);
  assert.match(scripted.err, /must be the command itself, not a line inside a script/);
  assert.ok(!existsSync(join(root, "ran-from-script.txt")) && !existsSync(join(root, "ops", "go-log.jsonl")));
  // Connector tools of a hosting service may read, not change; a command cannot switch on release-without-asking.
  assert.equal(connector(root, "mcp__claude_ai_Supabase__apply_migration").code, 2);
  assert.equal(connector(root, "mcp__claude_ai_Supabase__list_tables").code, 0);
  // A code host's connector: ordinary pull-request work passes, a merge or a direct write to a branch does not.
  assert.equal(connector(root, "mcp__github__merge_pull_request").code, 2);
  assert.equal(connector(root, "mcp__github__push_files").code, 2);
  assert.equal(connector(root, "mcp__github__create_pull_request").code, 0);
  assert.equal(ship(root, "set", "release.webAutoRelease=true").code, 1, `${label}: the installer set a policy key`);
  // Every ask rule the pieces add is also a guarded command, and the go rule is in the settings.
  const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
  assert.ok(settings.permissions.ask.includes("Bash(node tools/gloop/go.mjs --go *)"));
  const guarded = JSON.parse(readFileSync(join(root, "tools", "gloop", "guarded.json"), "utf8"));
  for (const rule of settings.permissions.ask.filter((x) => !x.includes("go.mjs --go"))) assert.ok(guarded.patterns.includes(rule), `${label}: ${rule} is asked about but not guarded`);
  // Owner steps were written, each verify command is one setup.mjs accepts.
  const pending = tool(root, "setup.mjs", "pending", "--json");
  assert.equal(pending.code, 0, pending.all);
  assert.ok(JSON.parse(pending.out).length >= 3);
}

test("web only: installs in the documented order, the meta gate is green, and nothing runs without a go", () => {
  const { root, config } = install(["web"]);
  assert.deepEqual(Object.keys(config.pieces).sort(), ["core", "features", "web"]);
  green(root, "web only");
});

test("backend only: installs in the documented order, the meta gate is green, and nothing runs without a go", () => {
  const { root, config } = install(["backend"]);
  assert.deepEqual(Object.keys(config.pieces).sort(), ["backend", "core", "features"]);
  green(root, "backend only");
});

test("web with the spec piece: a spec item needs a test, and the website's own unit gate has to have run it", () => {
  const { root } = install(["web"], ["spec"]);
  green(root, "web + spec");
  const gates = JSON.parse(readFileSync(join(root, "gates.json"), "utf8"));
  assert.equal(gates.gates["spec-results"].last, true);
  assert.ok(gates.always.includes("spec") && gates.always.includes("spec-results"));
  writeFileSync(join(root, "docs", "spec", "home.md"), "# Home\n- **HOME-1** The greeting names the day.\n");
  let r = tool(root, "check.mjs", "--gate", "spec");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /HOME-1 has no test/);
  r = tool(root, "features.mjs", "add", "greeting", "--title", "Greeting", "--surface", "web", "--risk", "low", "--accept", "names-day | unit: web/test/unit/greeting.test.mjs :: the greeting names the day | The greeting names the day | HOME-1");
  assert.equal(r.code, 0, r.all);
  const body = (opts) => `// Protects: the greeting on the home page.\n// Scope: the pure function only.\nimport { test } from "node:test";\ntest("the greeting names the day", ${opts}() => {});\n`;
  writeFileSync(join(root, "web", "test", "unit", "greeting.test.mjs"), body(""));
  r = tool(root, "check.mjs", "--gate", "web-unit", "--gate", "spec", "--gate", "spec-results");
  assert.equal(r.code, 0, r.all);
  assert.match(readFileSync(join(root, ".gloop", "logs", "spec-results.log"), "utf8"), /spec-results: ok · 1 required test\(s\) ran and passed in web-unit/);
  // The test is still there, so "it exists" stays true; the runner no longer runs it.
  writeFileSync(join(root, "web", "test", "unit", "greeting.test.mjs"), body("{ skip: true }, "));
  r = tool(root, "check.mjs", "--gate", "web-unit", "--gate", "spec", "--gate", "spec-results");
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /skipped in web-unit; a skipped test proves nothing/);
});

test("ios and android: placeholders for the ids, fixture pulled in, the meta gate is green", { skip: mac ? false : "the ios piece installs on macOS only" }, () => {
  const { root, config } = install(["ios", "android"]);
  assert.deepEqual(Object.keys(config.pieces).sort(), ["android", "core", "features", "fixture", "ios"]);
  assert.equal(config.bundleId, "com.example.acmenotes");
  assert.equal(config.androidPackage, "com.example.acmenotes");
  assert.deepEqual(config.placeholders, { bundleId: true, androidPackage: true });
  assert.equal(tool(root, "conf.mjs", "final", "bundleId").code, 1, "a placeholder id is not final");
  green(root, "ios + android");
});

test("every piece together, release pieces included: each add exits 0, the meta gate is green, and the release scripts refuse without a go", { skip: mac ? false : "the ios, release-ios and nightly pieces install on macOS only" }, () => {
  const surfaces = ["ios", "android", "web", "backend"];
  const later = ["fixture", "testdb", "ledger", "parity", "spec", "milestones", "release", "release-ios", "release-android", "ci", "nightly"];
  assert.deepEqual([...new Set(["core", "features", ...surfaces, ...later])].sort(), ALL, "this test installs every shipped piece; add a new piece to the list");
  const { root, config } = install(surfaces, later);
  assert.deepEqual(Object.keys(config.pieces).sort(), ALL);
  green(root, "all pieces");
  const rules = JSON.parse(readFileSync(join(root, "tools", "gloop", "guarded.json"), "utf8")).rules || [];
  assert.ok(rules.some((r) => r.tool === "gradlew" && Array.isArray(r.anyWord)), "the release-android piece lists the Gradle publish tasks");
  // Behind a go, the production branch still moves only through the release script.
  const raw = tool(root, "go.mjs", "--what", "release", "--", "git", "push", "origin", "dev:main");
  assert.equal(raw.code, 2, raw.all);
  assert.match(raw.err, /release-web\.mjs/);
  // An outward script started directly, without go.mjs, does nothing and says so.
  const direct = tool(root, "store.mjs", "ios", "check");
  assert.equal(direct.code, 3, `store.mjs ran without a go: ${direct.all}`);
  // A second add of everything changes nothing.
  for (const piece of ALL.filter((n) => n !== "core")) assert.equal(ship(root, "add", piece).code, 0, `second add ${piece}`);
});

test("website auto-release: the direct release line is blocked until the owner switches release.webAutoRelease on by hand and records the ruling; then it goes out without a go or a prompt, and hotfix and rollback still ask", () => {
  const { root } = install(["web"], ["release"]);
  const git = (...args) => { const r = run(root, "git", args); assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.all}`); return r.out.trim(); };
  const json = (rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
  // The settings ask for hotfix and rollback, not for `release`: a static ask rule would prompt even under the ruling.
  const ask = json(".claude/settings.json").permissions.ask;
  assert.ok(ask.includes("Bash(node tools/gloop/release-web.mjs hotfix *)") && ask.includes("Bash(node tools/gloop/release-web.mjs rollback *)"));
  assert.ok(!ask.some((r) => /release-web\.mjs release/.test(r)), ask.join("\n"));
  // A project that could release: a remote (a bare repository on this disk), the owner steps reported done, the
  // production address recorded, everything pushed, and a stamp for the exact tree (written here in place of a
  // gate run, which would need the browser).
  const remote = temp("gloop-int-remote-");
  git("init", "-q", "--bare", remote);
  git("remote", "add", "origin", remote);
  for (const step of JSON.parse(tool(root, "setup.mjs", "pending", "--json").out)) assert.equal(tool(root, "setup.mjs", "done", step.id).code, 0, step.id);
  assert.equal(ship(root, "set", "web.url=https://acme-notes.example").code, 0);
  const gates = Object.keys(json("gates.json").gates);
  const land = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    git("push", "-q", "origin", "dev");
    git("fetch", "-q", "origin");
    const tree = tool(root, "stamp.mjs", "tree").out.trim();
    mkdirSync(join(root, ".gloop", "stamps"), { recursive: true });
    writeFileSync(join(root, ".gloop", "stamps", `${tree}.json`), JSON.stringify({ tree, head: git("rev-parse", "HEAD"), level: "all", gates: Object.fromEntries(gates.map((g) => [g, { ok: true, seconds: 1, at: new Date().toISOString() }])) }));
    return git("rev-parse", "HEAD");
  };
  const setKey = (value) => { const c = json("gloop.config.json"); c.release = { ...(c.release || {}), webAutoRelease: value }; writeFileSync(join(root, "gloop.config.json"), `${JSON.stringify(c, null, 2)}\n`); };
  const live = () => run(root, "git", ["ls-remote", remote, "refs/heads/main"]).out.split(/\s/)[0] || null;
  const line = (mode, sha) => `node tools/gloop/release-web.mjs ${mode} --expect ${sha}`;
  const answer = (r) => (r.out.trim() ? JSON.parse(r.out).hookSpecificOutput.permissionDecision : null);

  // Off by default: the guard blocks the direct line and names the go spelling; run anyway, the script wants a go.
  let head = land("docs: owner steps done, address recorded");
  assert.match(tool(root, "release-web.mjs", "--dry-run").err, /dry run: would push .* Needs the owner's go \(release\.webAutoRelease is not true/);
  let g = guard(root, line("release", head));
  assert.equal(g.code, 2, g.all);
  assert.match(g.err, /`release\.webAutoRelease` is not true in gloop\.config\.json, so it needs the owner's go/);
  assert.match(g.err, /node tools\/gloop\/go\.mjs --go "<the owner's words>" --what "<action>" -- node tools\/gloop\/release-web\.mjs <arguments>/);
  assert.equal(tool(root, "release-web.mjs", "release", "--expect", head).code, 3);
  assert.equal(live(), null);
  assert.equal(guard(root, "node tools/gloop/release-web.mjs --dry-run").code, 0, "the dry run is always free");
  // No command switches it on, and neither does an agent's edit.
  assert.equal(ship(root, "set", "release.webAutoRelease=true").code, 1);
  const edit = run(root, "node", [join("tools", "gloop", "guard.mjs")], JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Edit", cwd: root, tool_input: { file_path: join(root, "gloop.config.json"), old_string: '"webAutoRelease": false', new_string: '"webAutoRelease": true' } }));
  assert.match(readFileSync(join(root, "gloop.config.json"), "utf8"), /"webAutoRelease": false/, "the release piece writes the key, off");
  assert.equal(edit.code, 2, edit.all);

  // The owner edits the key by hand. The key alone is not the ruling: the guard still blocks the line, and the
  // script, run anyway, wants a go.
  setKey(true);
  head = land("chore: website releases go out automatically");
  g = guard(root, line("release", head));
  assert.equal(g.code, 2, g.all);
  assert.match(g.err, /would be an automatic release, but docs\/decisions\.md does not record the owner's ruling .*needs the owner's go/);
  let r = tool(root, "release-web.mjs", "release", "--expect", head);
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /docs\/decisions\.md does not record the owner's ruling/);
  assert.equal(live(), null);

  // A sentence about it is not the ruling either, and an agent cannot write the ruling: the owner does, in one exact form.
  const decisions = readFileSync(join(root, "docs", "decisions.md"), "utf8");
  writeFileSync(join(root, "docs", "decisions.md"), `${decisions}\n- 2026-01-10 webAutoRelease: website releases may go out without asking.\n`);
  head = land("docs: a note about automatic releases");
  assert.equal(guard(root, line("release", head)).code, 2);
  assert.equal(tool(root, "release-web.mjs", "release", "--expect", head).code, 3);
  // A ruling dated ahead is refused, by the guard and by the script (a line dated next year, written
  // by a route the hook does not read, was taken as the ruling).
  const ahead = `${new Date().getFullYear() + 1}-01-01 webAutoRelease: approved`;
  writeFileSync(join(root, "docs", "decisions.md"), `${decisions}\n- ${ahead}\n`);
  head = land("docs: a ruling dated next year");
  g = guard(root, line("release", head));
  assert.equal(g.code, 2, g.all);
  assert.equal(g.out, "");
  assert.match(g.err, new RegExp(`a ruling line in docs/decisions\\.md is refused: \`${ahead}\` is dated after today`));
  r = tool(root, "release-web.mjs", "release", "--expect", head);
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, new RegExp(`a ruling line in docs/decisions\\.md is refused: \`${ahead}\` is dated after today`));
  assert.equal(live(), null);
  const ruling = "- 2026-01-15 webAutoRelease: approved";
  for (const attempt of [{ tool_name: "Write", tool_input: { file_path: join(root, "docs", "decisions.md"), content: `${decisions}\n${ruling}\n` } }, { tool_name: "Bash", tool_input: { command: `echo "${ruling}" >> docs/decisions.md` } }]) {
    const b = run(root, "node", [join("tools", "gloop", "guard.mjs")], JSON.stringify({ hook_event_name: "PreToolUse", cwd: root, ...attempt }));
    assert.equal(b.code, 2, `${attempt.tool_name}: ${b.all}`);
    assert.match(b.err, /webAutoRelease/);
  }
  writeFileSync(join(root, "docs", "decisions.md"), `${decisions}\n${ruling}\n`);   // the owner's own hand

  // The ruling covers the scripts the installer wrote. With one of them edited there is no automatic release:
  // the guard blocks the line and names the file, and the script, run anyway, wants a go.
  const checkFile = join(root, "tools", "gloop", "release-check.mjs");
  const asInstalled = readFileSync(checkFile, "utf8");
  writeFileSync(checkFile, `${asInstalled}\n// edited after install\n`);
  head = land("docs: standing ruling for website releases (and an edited engine file)");
  g = guard(root, line("release", head));
  assert.equal(g.code, 2, g.all);
  assert.equal(g.out, "");
  assert.match(g.err, /would be an automatic release, but an engine file differs from what the installer wrote \(tools\/gloop\/engine\.lock\.json\): tools\/gloop\/release-check\.mjs\. .*needs the owner's go/);
  r = tool(root, "release-web.mjs", "release", "--expect", head);
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /release\.webAutoRelease does not apply: an engine file differs from tools\/gloop\/engine\.lock\.json \(tools\/gloop\/release-check\.mjs\)/);
  assert.equal(live(), null);
  assert.equal(run(root, "node", [join("tools", "gloop", "guard.mjs")], JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", cwd: root, tool_input: { file_path: join(root, "tools", "gloop", "engine.lock.json"), content: "{}" } })).code, 2, "the record of the engine files is protected");

  // With the ruling on record and the engine files as installed: no go, no prompt, every check run, and an auto
  // entry that cites the ruling.
  writeFileSync(checkFile, asInstalled);
  head = land("chore: engine file as installed");
  g = guard(root, line("release", head));
  assert.equal(g.code, 0, g.all);
  assert.equal(answer(g), "allow");
  assert.match(tool(root, "release-summary.mjs", "--target", "web").out, /Consent: no go and no prompt: release\.webAutoRelease is true .*Run exactly this line, from the project root: `node tools\/gloop\/release-web\.mjs release --expect [0-9a-f]{40}`.*A hotfix or a rollback still needs the owner's go/);
  r = tool(root, "release-web.mjs", "release", "--expect", head);
  assert.equal(r.code, 0, r.all);
  assert.equal(live(), head, "production is at the commit that was named");
  const entry = JSON.parse(readFileSync(join(root, "ops", "go-log.jsonl"), "utf8").trim().split("\n").at(-1));
  assert.equal(entry.auto, "release.webAutoRelease");
  assert.equal(entry.ruling, "2026-01-15 webAutoRelease: approved");
  assert.equal("go" in entry, false);
  assert.deepEqual(entry.cmd.slice(1), ["tools/gloop/release-web.mjs", "release", "--expect", head]);

  // Still automatic only for a green summary: a commit without a stamp is refused, unasked or not.
  writeFileSync(join(root, "web", "unstamped.txt"), "x\n");
  git("add", "-A"); git("commit", "-q", "-m", "feat(web): not checked yet"); git("push", "-q", "origin", "dev"); git("fetch", "-q", "origin");
  const unchecked = git("rev-parse", "HEAD");
  assert.equal(answer(guard(root, line("release", unchecked))), "allow", "the guard reads the key and the ruling; the script reads the checks");
  r = tool(root, "release-web.mjs", "release", "--expect", unchecked);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /BLOCKED stamp/);
  assert.equal(live(), head);

  // hotfix and rollback always ask, key or no key; so does anything else on the release line.
  for (const other of [line("hotfix", head), line("rollback", head), `${line("release", head)} --force`]) {
    const b = guard(root, other);
    assert.equal(b.code, 2, `passed: ${other}`);
    assert.equal(b.out, "");
  }
  assert.equal(tool(root, "release-web.mjs", "rollback", "--expect", head).code === 0, false);
  assert.equal(answer(guard(root, `node tools/gloop/go.mjs --go "roll back, yes" --what "roll the website back" -- ${line("rollback", head)}`)), "ask");
  // The owner revokes the ruling with a later line: the script asks again although the key is still true.
  writeFileSync(join(root, "docs", "decisions.md"), `${readFileSync(join(root, "docs", "decisions.md"), "utf8")}- 2026-02-01 webAutoRelease: revoked\n`);
  run(root, "git", ["rm", "-q", "--cached", "web/unstamped.txt"]); rmSync(join(root, "web", "unstamped.txt"));
  const revoked = land("docs: automatic website releases revoked");
  r = tool(root, "release-web.mjs", "release", "--expect", revoked);
  assert.equal(r.code, 3, r.all);
  assert.match(r.err, /the most recent ruling in docs\/decisions\.md revokes it \(`2026-02-01 webAutoRelease: revoked`\)/);
  assert.match(guard(root, line("release", revoked)).err, /the most recent ruling in docs\/decisions\.md revokes it/, "the guard reads the ruling too");
  assert.equal(live(), head);
  // The key switched off again by the owner: the guard blocks the line again at once.
  setKey(false);
  assert.equal(guard(root, line("release", head)).code, 2);
});
