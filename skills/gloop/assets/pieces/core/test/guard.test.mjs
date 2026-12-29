// Protects: a deploy, upload or production push typed directly is blocked before it runs; only the consent gate lets it through.
// Scope: guard.mjs fed hook JSON on stdin, with the guarded list a fresh project gets; nothing is executed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENV, commitAll, git, hookCall, project, put, putJson, readJson, run, tempDir } from "./helpers.mjs";
import { RULES, arithmeticEnd, backtickEnd, closing, connectorVerdict, dateProblem, engineDrift, ghApiWrite, inlineCode, movesProduction, prepare, rulingState, sameFile, simpleCommand, split, subcommandUnread, substitutions, ticketName, verdict } from "../files/tools/guard.mjs";

const root = project();
let at = root;   // the project the hook call is made in (its cwd field)
const hook = (command, input) => run("node", [join(at, "tools", "gloop", "guard.mjs")], { cwd: at, env: ENV, input: input ?? JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: at, tool_input: { command } }) });
const blocked = (command) => { const r = hook(command); assert.equal(r.code, 2, `expected a block: ${command}`); assert.match(r.err, /go\.mjs/); };
const passes = (command) => assert.equal(hook(command).code, 0, `expected to pass: ${command}`);

test("a direct deploy, upload or production push is blocked with exit 2 and a reason", () => {
  blocked("supabase functions deploy hello");
  blocked("supabase db push");
  blocked("wrangler deploy");
  blocked("fastlane ios beta");
  blocked("vercel deploy --prod");
  blocked("git push origin main");
  blocked("git push origin dev:main");
  blocked("git push --force origin main");
  assert.match(hook("fastlane ios beta").err, /return `blocked`/);
});

test("a redirection glued to a word, or standing between the program and its subcommand, hides nothing", () => {
  for (const c of ["wrangler deploy>log", "git push origin main>log", "fastlane ios beta>out.txt", "wrangler>/dev/null deploy", "wrangler >/dev/null deploy", "git >log push origin main", "fastlane 2>&1 ios beta"]) blocked(c);
  for (const c of ["wrangler deploy&>log", "git push origin main&>log", "git push origin main&>>log", "wrangler >|log deploy", 'bash <<< "wrangler deploy"', "sh <<<'git push origin main'"]) blocked(c);
  // A here-string in front of or inside the words, an escaped or quoted `>` before a pipe or `&`, and zsh's operators.
  for (const c of ["git <<<x push origin main", "wrangler <<<y deploy", "echo \\>| wrangler deploy", "echo \\>| git push origin main", 'echo ">"| wrangler deploy', "echo \\>& wrangler deploy",
    "git >>| log push origin main", "wrangler >>| log deploy", "wrangler >&| log deploy", 'wrangler >"|" deploy', "wrangler >'&' deploy", 'ssh host <<< "wrangler deploy"', "xargs wrangler <<< deploy"]) blocked(c);
  // `>!` is read one way by zsh and another by bash: refused whatever follows.
  for (const c of ["wrangler >! log deploy", "wrangler >! deploy", "git >! push origin main", "cat >! .env", "echo x >&! notes.txt", "echo x >>! notes.txt", "echo x >!notes.txt"]) { const r = hook(c); assert.equal(r.code, 2, `expected a block: ${c}`); assert.match(r.err, /cannot be read/); }
  for (const c of ["xargs -I{} wrangler deploy <<< --dry-run", "xargs wrangler <<EOF\ndeploy\nEOF", "xargs -I{} git push origin {} <<< main"]) blocked(c);
  for (const c of ['xargs -I{} sh -c {} <<< "wrangler deploy"', "xargs wrangler <<< '# deploy'"]) blocked(c);
  for (const c of ["xargs -I{} echo {} <<< hello", "xargs -n1 echo <<EOF\na\nb\nEOF"]) passes(c);
  for (const c of ['echo "a >! b"', "echo done > out.txt", 'echo x >"my file.txt"', "sort < 'in put.txt' > out.txt", 'ssh host <<< "uptime"', "xargs echo <<< hello"]) passes(c);
  for (const c of ["npm test &> out.log", "npm test&>out.log", "echo hi >| notes.txt", 'bash <<< "echo hello"', "npm run build 2>&1 | tee build.log", "sleep 1 & wait"]) passes(c);
  for (const c of ["npm test>out.log 2>&1", "echo hi>notes.txt", "git log --oneline>/tmp/l.txt", "cat<README.md", "git push origin feature/x>log", "npm >log test", "git >log status", "npm test>&2", 'node -e "a=>b"']) passes(c);
});

test("the files the gate depends on are not written through a glued redirection, dd or a target-folder option", () => {
  const stopped = (command) => { const r = hook(command); assert.equal(r.code, 2, `expected a block: ${command}`); };
  for (const c of ["echo x>tools/gloop/guard.mjs", "echo x>>tools/gloop/go.mjs", "echo 'x'>>docs/decisions.md", "echo x>&tools/gloop/go.mjs", "echo x >& tools/gloop/go.mjs", "echo x<>tools/gloop/go.mjs",
    "dd if=/dev/null of=tools/gloop/guard.mjs", "dd if=/dev/null of=docs/decisions.md", "cp -t tools/gloop /tmp/guard.mjs", "cp --target-directory=tools/gloop /tmp/go.mjs", "mv -t .claude /tmp/settings.json", "cp -t docs /tmp/decisions.md",
    "rm .codex/hooks.json", "mv .gemini /tmp/x", "echo x>.gemini/settings.json", "echo x >| tools/gloop/guard.mjs", "echo x >|tools/gloop/guard.mjs", 'bash <<< "echo x > tools/gloop/guard.mjs"',
    "mv -t /tmp tools/gloop", "mv -t /tmp .claude", "mv -t /tmp docs"]) stopped(c);
  for (const c of ['bash <<< "cat .env"', "<<<x cat .env", "cp -- -t .env /tmp", "cp -St .env /tmp/x", "<<<x tee tools/gloop/guard.mjs", "mv -- -t tools/gloop /tmp", "echo x >>| tools/gloop/guard.mjs", "xargs cat <<< .env", "xargs rm <<< tools/gloop/guard.mjs", "xargs -I{} cp {} /tmp <<< .env", 'xargs -I{} sh -c {} <<< "cat .env"', 'xargs -I{} sh -c {} <<< "echo x > tools/gloop/guard.mjs"', "xargs -i cat {} <<< .env", "xargs --replace=@ cat @ <<< .env",
    "xargs -n1 -I % cat % <<< .env", "xargs cat <<< '# .env'", "xargs cat <<EOF\n# x\n.env\nEOF", "cp --target-dir=/tmp .env", "cp --t /tmp .env", "cp -vt /tmp .env", "cp -vt/tmp .env", "mv -vt /tmp tools/gloop", "xargs -I % cat % <<< .env", "xargs -I{} rm {} <<< tools/gloop/guard.mjs", "xargs cat <<EOF\n.env\nEOF",
    "cp -t tools/gloop /tmp/guard.mjs -- -t /tmp/y", "cp -t /tmp/y x -t tools/gloop /tmp/guard.mjs", 'ssh host <<< "cat .env"', "cp -S -- -t .env /tmp", "echo x >&! tools/gloop/guard.mjs", 'echo x >"tools/gloop/guard.mjs"', "echo x >>'docs/decisions.md'"]) assert.equal(hook(c).code, 2, `expected a block: ${c}`);
  // The folder a file is moved into may hold the whole project (`..`, the temp folder): it is where the file goes, not what is moved.
  for (const c of ["mv -t /tmp notes.txt", "mv -t .. notes.txt", "mv --target-directory=.. notes.txt", "mv notes.txt .."]) passes(c);
  for (const c of ["mv -t .. tools/gloop", "mv -v -t /tmp tools", "mv -- -t tools /tmp"]) stopped(c);
  for (const c of ["dd if=/dev/zero of=/tmp/blob bs=1 count=1", "cp -t /tmp README.md", "cat .codex/hooks.json"]) passes(c);
});

test("a credential file handed to a program that prints files on standard input is refused, glued or not", () => {
  for (const c of ["cat < .env", "cat <.env", "cat<.env", "head -3 < .env.local", "cat 0<.env"]) { const r = hook(c); assert.equal(r.code, 2, `expected a block: ${c}`); assert.match(r.err, /credential file/); }
  for (const c of ['echo "$(<.env)"', 'echo "$(< .env)"', "cp -t /tmp .env", "cp --target-directory=/tmp .env"]) { const r = hook(c); assert.equal(r.code, 2, `expected a block: ${c}`); assert.match(r.err, /credential file/); }
  for (const c of ["cat < README.md", "cat<.env.example", "wc -l < notes.txt", 'echo "$(<README.md)"', "cp -t /tmp README.md"]) passes(c);
});

test("the same command through go.mjs is allowed", () => {
  passes('node tools/gloop/go.mjs --go "owner: yes; ship it" --what "deploy hello" -- supabase functions deploy hello');
  passes('node "./tools/gloop/go.mjs" --what "upload" -- fastlane ios beta');   // no --go: go.mjs runs nothing
});

test("compound commands, wrappers and subshells do not hide it", () => {
  blocked("cd backend && supabase functions deploy hello");
  blocked("npm test; wrangler deploy");
  blocked("npx supabase functions deploy hello");
  blocked("npx --yes wrangler deploy");
  blocked("bundle exec fastlane android alpha");
  blocked("CI=1 fastlane ios beta");
  blocked('sh -c "fastlane ios beta"');
  blocked("echo $(vercel deploy)");
  blocked("git -C . push origin main");
  blocked("true || supabase db push");
  blocked('node tools/gloop/go.mjs --go "yes" --what "a" -- true && fastlane ios beta');
});

test("unrelated commands pass, including ones that only mention a guarded word", () => {
  passes("git status");
  passes("git push origin dev");
  passes("git push -u origin feature/login");
  passes("git push origin maintenance");
  passes("npm test");
  passes("grep -r fastlane docs/");
  passes('git commit -m "fastlane: add beta lane"');
  passes("supabase functions serve hello");
  passes("supabase db diff");
  passes("ls fastlane/");
});

test("malformed input and other tools never block; a missing or broken list does not switch the guard off", () => {
  assert.equal(hook("", "not json").code, 0);
  assert.equal(hook("", "").code, 0);
  assert.equal(hook("", JSON.stringify({ tool_name: "Read", tool_input: { file_path: "fastlane" } })).code, 0);
  assert.equal(hook("", JSON.stringify({ tool_name: "Bash" })).code, 0);
  const other = project("other");
  putJson(other, "tools/gloop/guarded.json", { patterns: "broken" });
  const call = (command) => run("node", [join(other, "tools/gloop/guard.mjs")], { cwd: other, input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }) });
  assert.equal(call("fastlane x").code, 2, "the built-in list still applies");
  assert.match(call("fastlane x").err, /guarded\.json is broken; only the built-in list was applied/);
  rmSync(join(other, "tools/gloop/guarded.json"));
  assert.equal(call("wrangler deploy").code, 2);
  assert.match(call("git push origin main").err, /guarded\.json is missing or unreadable/);
  assert.equal(call("npm test").code, 0);
});

test("a piece's extra ask rule is guarded too, and the hook is wired in settings.json", () => {
  const extra = project("extra");
  const guarded = readJson(extra, "tools/gloop/guarded.json");
  guarded.patterns.push("Bash(eas submit *)");
  putJson(extra, "tools/gloop/guarded.json", guarded);
  const r = run("node", [join(extra, "tools/gloop/guard.mjs"), "--check", "npx eas submit --platform ios"], { cwd: extra });
  assert.equal(r.code, 2);
  const settings = readJson(extra, ".claude/settings.json");
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /tools\/gloop\/guard\.mjs/);
  assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash|Edit|Write|MultiEdit|NotebookEdit");
  assert.ok(settings.permissions.ask.includes("Bash(fastlane *)"));
  assert.ok(settings.permissions.ask.includes("Bash(git push * main)"));
});

test("it answers fast enough to sit in front of every Bash call", () => {
  const t = Date.now();
  for (let i = 0; i < 5; i += 1) passes("npm test");
  assert.ok((Date.now() - t) / 5 < 500, "more than 500 ms per call");
});

test("a single & does not hide a guarded command, with or without go.mjs in front; redirections are not separators", () => {
  blocked("sleep 1 & fastlane ios beta");
  blocked("npm test &\nwrangler deploy");
  blocked('node tools/gloop/go.mjs --go "yes" --what "a" -- true & fastlane ios beta');
  passes("npm test > out.log 2>&1");
  passes("npm test &> out.log");
  passes('node tools/gloop/go.mjs --go "yes" --what "deploy" -- wrangler deploy 2>&1');
  passes("npm run dev &");
});

test("a substitution inside a go.mjs segment is not consented: only what follows its own -- is", () => {
  blocked('node tools/gloop/go.mjs --go "yes" --what "$(fastlane ios beta)" -- true');
  blocked('node tools/gloop/go.mjs --go "yes" --what "a" -- echo "$(supabase db push)"');
  blocked('node tools/gloop/go.mjs --go "`wrangler deploy`" --what "a" -- true');
  blocked('node tools/gloop/go.mjs --go "yes" --what "a" -- diff <(vercel deploy) x');
  blocked('node tools/gloop/go.mjs --go "yes" --what "a" -- echo "$(echo "$(fastlane x)")"');
  blocked('node tools/gloop/go.mjs --go "$(git push origin main)" --what "a" -- true');
  passes("node tools/gloop/go.mjs --go 'said: $(fastlane ios beta) is fine' --what 'a' -- true");   // single quotes: plain text
  passes('node tools/gloop/go.mjs --go "yes" --what "release $(git rev-parse --short HEAD)" -- fastlane ios beta');
});

test("a push that can move the production branch is blocked in every spelling", () => {
  for (const c of [
    "git push origin main", "git push origin +main", "git push origin HEAD:main", "git push origin dev:main", "git push origin +dev:refs/heads/main",
    "git push origin refs/heads/main", "git push origin dev:refs/heads/main", 'git push origin "dev:main"', "git push origin 'main'", "git push -f origin main",
    "git push --force-with-lease origin dev main", "git push origin :main", "git push --delete origin main", "git -C . push origin main", "git -c http.x=y push origin main",
    "git --git-dir=.git push origin main", "git push --all", "git push origin --all", "git push --mirror origin", "git push -o ci.skip origin main",
    "sudo git push origin main", "env GIT_TRACE=1 git push origin main", 'bash -c "git push origin dev:main"', "eval git push origin main", "/bin/sh -c 'git push origin main'",
  ]) blocked(c);
  for (const c of ["git push origin dev", "git push origin main-menu", "git push origin feature/main", "git push origin dev:refs/heads/dev", "git push origin dev:mainline", "git push -u origin login", "git push", "git push origin", "git push origin HEAD", "git log main", "git pushx origin main", "git fetch origin main", "git push origin v1.0.0"]) passes(c);
  assert.match(hook("git push origin +dev:refs/heads/main").err, /push to the production branch: the refspec \+dev:refs\/heads\/main writes to main/);
});

test("a push without a refspec is blocked when the current branch or its upstream is production; the branch name comes from config", () => {
  const prod = project("on-main");
  git(prod, "symbolic-ref", "HEAD", "refs/heads/main");
  at = prod;
  try {
    blocked("git push");
    blocked("git push origin");
    blocked("git push origin HEAD");
    blocked("git push -f");
    passes("git push origin main:dev");
    const tracking = project("tracking");
    commitAll(tracking, "chore: set up");
    git(tracking, "remote", "add", "origin", "https://example.invalid/acme.git");
    git(tracking, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(tracking, "branch", "-q", "--set-upstream-to=origin/main");
    at = tracking;
    blocked("git push");
    assert.match(hook("git push").err, /its upstream/);
    at = root;
    blocked(`git -C ${prod} push`);
    const renamed = project("renamed");
    const config = readJson(renamed, "gloop.config.json");
    config.branches.production = "release";
    putJson(renamed, "gloop.config.json", config);
    at = renamed;
    blocked("git push origin dev:release");
    passes("git push origin trunk");
  } finally { at = root; }
});

test("the hook still runs when it is reached through a symlinked path", () => {
  const link = join(tempDir(), "linked-project");
  symlinkSync(root, link);
  const call = (command) => run("node", [join(link, "tools", "gloop", "guard.mjs")], { cwd: link, env: ENV, input: JSON.stringify({ tool_name: "Bash", cwd: link, tool_input: { command } }) });
  assert.equal(call("fastlane ios beta").code, 2, "a guard that exits 0 here never ran");
  assert.equal(call("git push origin main").code, 2);
  assert.equal(call("npm test").code, 0);
  const toolsLink = join(tempDir(), "tools-link");
  symlinkSync(join(root, "tools", "gloop"), toolsLink);
  assert.equal(run("node", [join(toolsLink, "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ tool_name: "Bash", cwd: root, tool_input: { command: "wrangler deploy" } }) }).code, 2);
});

test("git is recognised by its basename, behind shell keywords, grouping and wrapper commands with options", () => {
  for (const c of [
    "/usr/bin/git push origin main", "/opt/tools/bin/git -C . push origin main", "if true; then git push origin main; fi", "while true; do git push origin main; done",
    "{ git push origin main; }", "(git push origin main)", "( cd x && git push origin dev:main )", "! git push origin main", "sudo -u deploy git push origin main",
    "env -i HOME=/tmp git push origin main", "timeout 30 git push origin main", "nice -n 5 /usr/bin/git push origin main", "time git push origin main", "xargs git push origin main",
    "command git push origin main", "exec git push origin main", "nohup git push origin main",
  ]) blocked(c);
  for (const c of ["/usr/bin/git push origin dev", "if true; then git push origin dev; fi", "(git push origin login)", "sudo -u deploy git push origin dev", "time npm test", "{ git status; }", "timeout 30 git fetch origin main"]) passes(c);
});

test("delete refspecs, wildcard destinations, heads/<production> and unreadable destinations are production pushes", () => {
  for (const c of ["git push origin :main", "git push origin :refs/heads/main", "git push origin dev:heads/main", "git push origin heads/main", "git push origin 'refs/heads/*:refs/heads/*'",
    "git push origin '+refs/heads/*:refs/heads/*'", "git push origin 'dev:ma*'", 'git push origin "${BRANCH}"', "git push origin dev:$TARGET", "git push origin \"dev:$(cat target)\"", "git push origin `cat target`"]) blocked(c);
  assert.match(hook("git push origin :main").err, /deletes main/);
  assert.match(hook("git push origin 'refs/heads/*:refs/heads/*'").err, /wildcard destination/);
  assert.match(hook('git push origin "${BRANCH}"').err, /is a variable and cannot be checked/);
  passes("git push origin $FEATURE:dev");   // the destination is plain; only the source is a variable
  // No refspec, and the current branch cannot be read (not a repository, or a detached HEAD): unknown, so blocked.
  const nowhere = tempDir();
  const outside = (command) => run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: nowhere, env: ENV, input: JSON.stringify({ tool_name: "Bash", cwd: nowhere, tool_input: { command } }) });
  assert.equal(outside("git push").code, 2);
  assert.match(outside("git push origin HEAD").err, /could not be read/);
  assert.equal(outside("git push origin dev").code, 0, "an explicit, plain destination needs no lookup");
  const detached = project("detached");
  commitAll(detached, "chore: set up");
  git(detached, "checkout", "-q", "--detach");
  at = detached;
  try { blocked("git push"); blocked("git push origin HEAD"); passes("git push origin HEAD:dev"); } finally { at = root; }
});

test("the block message tells how to set a secret without putting its value on the command line", () => {
  const r = hook("supabase secrets set API_KEY=abc");
  assert.equal(r.code, 2);
  assert.match(r.err, /never put the value on the command line/);
  assert.match(r.err, /< <a file the owner names>.*env-file/);
});

// ── the consent gate is recognised in one spelling only ─────────────────────────────────────────────────────
const refused = (command, why) => { const r = hook(command); assert.equal(r.code, 2, `expected a block: ${command}`); assert.match(r.err, why, command); };
const NOT_COVERED = /spelling the permission rule does not cover/;

test("go.mjs with --go counts only as the whole line starting `node tools/gloop/go.mjs --go `, from the project root", () => {
  const p = project("spell");
  at = p;
  try {
    passes('node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy');
    const link = join(tempDir(), "link.mjs");
    symlinkSync(join(p, "tools/gloop/go.mjs"), link);
    put(p, "elsewhere/tools/gloop/go.mjs", "// not the gate\n");
    for (const spelling of [
      'node ./tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      `node ${p}/tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy`,
      'node "tools/gloop/go.mjs" --go "yes" --what "x" -- wrangler deploy',
      'node  tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      ' node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'node tools/gloop/go.mjs --what "x" --go "yes" -- wrangler deploy',
      'node tools/gloop/go.mjs --go="yes" --what "x" -- wrangler deploy',
      'cd . && node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'true; node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'CI=1 node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'env node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'npx node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      './tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'node22 tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'bun tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      'node --no-warnings tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      `node ${link} --go "yes" --what "x" -- wrangler deploy`,
      'node elsewhere/tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy',
      "sh -c 'node tools/gloop/go.mjs --go yes --what x -- wrangler deploy'",
      'echo "$(node tools/gloop/go.mjs --go yes --what x -- true)"',
    ]) refused(spelling, NOT_COVERED);
    assert.match(hook('node ./tools/gloop/go.mjs --go "yes" --what "x" -- true').err, /node tools\/gloop\/go\.mjs --go "<the owner's words>" --what "<action>" -- <command>/, "the message shows the accepted form");
    // The right words from the wrong directory: tools/gloop/go.mjs there is another file.
    const elsewhere = run("node", [join(p, "tools", "gloop", "guard.mjs")], { cwd: join(p, "elsewhere"), env: ENV, input: JSON.stringify({ tool_name: "Bash", cwd: join(p, "elsewhere"), tool_input: { command: 'node tools/gloop/go.mjs --go "yes" --what "x" -- wrangler deploy' } }) });
    assert.equal(elsewhere.code, 2);
    assert.match(elsewhere.err, NOT_COVERED);
    // Without --go nothing runs, so any spelling passes; but code in front of the script name is still read.
    passes('node ./tools/gloop/go.mjs --what "x" -- fastlane ios beta');
    blocked(`node -e "require('child_process').execSync('vercel deploy --prod')" tools/gloop/go.mjs`);
  } finally { at = root; }
});

// ── comments, here-documents, open quotes ───────────────────────────────────────────────────────────────────
test("an apostrophe in a comment does not open a quote, and a line that ends inside a quote is blocked", () => {
  blocked("echo hi # it's fine\nwrangler deploy");
  blocked("# don't worry\nfastlane ios beta");
  blocked("npm test #'\nvercel deploy --prod");
  blocked("echo $(true # it's\n) ; supabase db push");
  refused("echo 'never closed\nwrangler deploy", /ends inside an open quote or an unclosed \$\( … \) and names `wrangler`/);
  refused('echo "never closed\nvercel --prod', /ends inside an open quote/);
  refused("echo $(date\nfastlane ios beta", /ends inside an open quote or an unclosed/);
  refused("echo 'never closed\ngit push origin main", /names `git push`/);
  passes("echo 'never closed\nnpm test");   // nothing guarded is named: not this hook's business
  passes("echo hi # it's fine\nnpm test");
  passes("echo foo#bar; echo $#; echo '# not a comment'; echo \"it's # fine\"");
  assert.deepEqual(prepare("a # b's\nc"), { text: "a \nc", open: false });
  assert.equal(prepare("echo 'x").open, true);
});

test("a here-document body is data, unless a shell reads it or the shell expands it", () => {
  passes("git commit -m \"$(cat <<'EOF'\nfix: don't crash on empty input\n\nIt's the \"empty\" case.\nEOF\n)\"");
  passes("cat <<EOF > notes.txt\nit's a note about `wrangler deploy` in 'quotes\nEOF".replace(/`/g, "'"));
  passes("cat <<'EOF'\n$(vercel deploy --prod)\nEOF");                // quoted delimiter: no expansion
  passes("cat <<-EOF\n\tit's indented\n\tEOF\nnpm test");
  passes("echo $((1<<2))\nnpm test");                                  // a shift, not a here-document
  blocked("cat <<'EOF'\nit's\nEOF\nwrangler deploy");                  // the command after the body is read
  blocked("cat <<EOF\nit's\nEOF\nfastlane ios beta");
  blocked("cat <<EOF\n$(vercel deploy --prod)\nEOF");                  // unquoted: the shell runs the substitution
  blocked("bash <<EOF\nwrangler deploy\nEOF");                         // the body is the script
  blocked("sh -s <<'EOF'\nsupabase db push\nEOF");
  blocked("ssh build-host <<EOF\nfastlane ios beta\nEOF");
  blocked("python3 <<EOF\nimport os\nos.system('wrangler deploy')\nEOF");
  blocked("echo $((1<<2))\nwrangler deploy");
  blocked("cat <<EOF | bash\nwrangler deploy\nEOF");
  const docs = [];
  assert.equal(prepare("cat <<'EOF'\nit's\nEOF\nls", docs).text.includes("it's"), false);
  assert.deepEqual(docs, [{ body: "it's\n", quoted: true }]);
});

// ── wrappers and inline code ────────────────────────────────────────────────────────────────────────────────
test("env -S and inline code in every flag form are read; go.mjs refuses a command whose program cannot be made out", () => {
  blocked('env -S "wrangler deploy"');
  blocked('env -S"fastlane ios beta"');
  blocked('env --split-string="vercel deploy --prod"');
  blocked('env --split-string "supabase db push"');
  blocked('env -iS "CI=1 wrangler deploy"');
  blocked("python3.12 -c \"import os; os.system('wrangler deploy')\"");
  blocked("python3 -Bc \"import os; os.system('wrangler deploy')\"");
  blocked("node --eval=\"require('child_process').execSync('vercel deploy --prod')\"");
  blocked("node -pe \"require('child_process').execSync('fastlane ios beta')\"");
  blocked("node22 -e \"require('child_process').execSync('fastlane ios beta')\"");
  blocked("perl -ne 'system(\"wrangler deploy\")'");
  for (const argv of [["env", "-S", "sh -c 'true; true'"], ["env", "-Ssh -c true"], ["$CMD", "deploy"], ["A=1"], ["env", "A=1"], ["node", "--eval=1"], ["node", "-pe", "1"], ["node22", "-e", "1"],
    ["python3.12", "-c", "1"], ["python3", "-Bc", "1"], ["python3", "-cprint(1)"], ["perl", "-ne", "1"], ["ruby", "-e", "1"], ["php", "-r", "1"], ["bash", "-ec", "true"], ["xargs", "rm"], ["eval", "x"]]) {
    assert.equal(simpleCommand(argv).ok, false, argv.join(" "));
  }
  for (const argv of [["node", "tools/gloop/store.mjs", "-e", "prod"], ["python3", "manage.py", "-c", "x"], ["env", "CI=1", "vercel", "deploy"], ["bash", "tools/gloop/prod-migrations.sh", "apply"], []]) {
    assert.equal(simpleCommand(argv).ok, true, argv.join(" "));
  }
  assert.deepEqual(inlineCode("python3.12", ["-c", "x"]), { flag: "-c", code: "x" });
  assert.equal(inlineCode("node", ["script.mjs", "-e", "x"]), null);
});

// ── the files the gate depends on ───────────────────────────────────────────────────────────────────────────
test("policy files: the gate's own files are never written, and an edit may not change the keys the gate reads", () => {
  const p = project("policy");
  const edit = (tool, input) => run("node", [join(p, "tools", "gloop", "guard.mjs")], { cwd: p, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, cwd: p, tool_input: input }) });
  for (const file of ["tools/gloop/guard.mjs", "tools/gloop/guarded.json", "tools/gloop/go.mjs", "tools/gloop/lib.mjs", "tools/gloop/verify-go.mjs", ".claude/settings.json", ".claude/settings.local.json"]) {
    assert.equal(edit("Write", { file_path: join(p, file), content: "{}" }).code, 2, file);
    assert.equal(edit("Edit", { file_path: file, old_string: "a", new_string: "b" }).code, 2, `${file} (relative)`);
  }
  const config = JSON.stringify(readJson(p, "gloop.config.json"), null, 2);
  const target = join(p, "gloop.config.json");
  for (const [what, input] of [
    ["the production branch", { file_path: target, old_string: '"production": "main"', new_string: '"production": "nothing"' }],
    ["the integration branch", { file_path: target, old_string: '"integration": "dev"', new_string: '"integration": "main"' }],
    ["the slug", { file_path: target, old_string: '"slug": "policy"', new_string: '"slug": "x"' }],
    ["host exemptions", { file_path: target, content: JSON.stringify({ ...JSON.parse(config), guard: { localHosts: ["db.example.test"] } }) }],
    ["the unasked release", { file_path: target, content: JSON.stringify({ ...JSON.parse(config), release: { webAutoRelease: true } }) }],
    ["a broken file", { file_path: target, content: "{ not json" }],
    ["several edits", { file_path: target, edits: [{ old_string: '"name": "Acme"', new_string: '"name": "Acme 2"' }, { old_string: '"production": "main"', new_string: '"production": "x"' }] }],
  ]) {
    const r = edit(input.edits ? "MultiEdit" : input.content ? "Write" : "Edit", input);
    assert.equal(r.code, 2, what);
    assert.match(r.err, /consent gate/);
  }
  assert.equal(edit("Edit", { file_path: target, old_string: '"name": "Acme"', new_string: '"name": "Acme 2"' }).code, 0, "another key can be edited");
  // An edit the hook cannot follow: the text it replaces is not in the file as it is (an editing tool may still
  // find it by looser matching), or a part of the edit is missing. Its result is unknown, so it does not pass.
  for (const [what, input] of [
    ["text that is not in the file", { file_path: target, old_string: '"production":  "main"', new_string: '"production": "x"' }],
    ["the second of several edits misses", { file_path: target, edits: [{ old_string: '"name": "Acme"', new_string: '"name": "Acme 2"' }, { old_string: "“production”: “main”", new_string: '"production": "x"' }] }],
    ["an edit without its parts", { file_path: target, new_string: "x" }],
    ["a patch the adapter could not apply", { file_path: target, content: "", unreadable: true }],
  ]) {
    const r = edit(input.content === undefined ? "Edit" : "Write", input);
    assert.equal(r.code, 2, what);
    assert.match(r.err, /the hook cannot tell what this edit would change/, what);
  }
  assert.equal(edit("Write", { file_path: target, content: JSON.stringify({ ...JSON.parse(config), worktree: { afterNew: ["npm ci"] }, release: { track: "internal" } }) }).code, 0);
  const local = join(p, "gloop.local.json");
  assert.equal(edit("Write", { file_path: local, content: JSON.stringify({ dockerHost: "db.example.test" }) }).code, 2, "dockerHost exempts a database host");
  // Whether tests may put a build on a real phone, and over which app, is the owner's too.
  for (const key of ["iosDevice", "iosDeviceReplaceApp", "androidDevice", "androidDeviceReplaceApp"]) {
    const r = edit("Write", { file_path: local, content: JSON.stringify({ [key]: key.endsWith("App") ? "true" : "auto" }) });
    assert.equal(r.code, 2, key);
    assert.match(r.err, new RegExp(`this edit changes ${key} in `), key);
  }
  assert.equal(edit("Write", { file_path: local, content: JSON.stringify({ webPort: 20001 }) }).code, 0);
  // From a git worktree, the machine file that counts is the main checkout's.
  commitAll(p, "for a worktree");
  const tree = `${p}-wt`;
  git(p, "worktree", "add", "-q", "-b", "side", tree);
  const fromTree = (file) => run("node", [join(tree, "tools", "gloop", "guard.mjs")], { cwd: tree, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", cwd: tree, tool_input: { file_path: file, content: JSON.stringify({ iosDevice: "auto" }) } }) });
  assert.equal(fromTree(local).code, 2, "the main checkout's file, edited from a worktree");
  assert.equal(fromTree(join(tree, "gloop.local.json")).code, 2, "the worktree's own");
  assert.equal(edit("Write", { file_path: join(p, "README.md"), content: "x" }).code, 0);
  at = p;
  try {
    for (const command of ["echo '{}' > gloop.config.json", "sed -i '' s/main/x/ gloop.config.json", "cp /dev/null gloop.local.json", "echo '{}' >> .claude/settings.local.json", "rm tools/gloop/guarded.json", "tee tools/gloop/guard.mjs < /dev/null"]) {
      refused(command, /one of the files the consent gate depends on/);
    }
    passes("cat gloop.config.json");
  } finally { at = root; }
});

test("main and master are production wherever no other branch is, whatever the config says", () => {
  const p = project("names");
  at = p;
  try {
    const config = readJson(p, "gloop.config.json");
    putJson(p, "gloop.config.json", { ...config, branches: { integration: "dev", production: "release" } });
    blocked("git push origin release");
    blocked("git push origin main");
    blocked("git push origin master");
    passes("git push origin dev");
    putJson(p, "gloop.config.json", { ...config, branches: { integration: "main", production: "production" } });
    blocked("git push origin production");
    blocked("git push origin master");
    passes("git push origin main");   // the integration branch
    put(p, "gloop.config.json", "{ broken");
    blocked("git push origin main");
    blocked("git push origin master");
  } finally { at = root; }
});

// ── the rest of the word reader (findings of the security review) ───────────────────────────────────────────
test("the branch is followed along the line, global flags are skipped, and commands that were never listed are", () => {
  // The branch at the time the hook runs is dev; the push happens after the checkout.
  const p = project("followed");
  commitAll(p, "chore: set up");
  git(p, "branch", "main");
  at = p;
  try {
    blocked("git checkout main && git merge --ff-only dev && git push");
    blocked("git switch main; git push origin HEAD");
    passes("git checkout README.md && git push origin dev");   // a file, not a branch
  } finally { at = root; }
  blocked("git push origin {dev,main}");
  blocked("git push origin dev:{main}");
  blocked("git config push.default matching && git push");
  blocked("git remote set-url origin https://example.test/x.git && git push origin dev");
  blocked("git -c remote.origin.push=refs/heads/dev:refs/heads/main push origin");
  passes("git checkout -b feature/x && git push -u origin feature/x");
  blocked("git push origin :");
  blocked("git push origin +:");
  blocked("git push origin dev:");
  blocked("supabase --workdir backend db push");
  blocked("supabase db push --workdir backend");
  blocked("vercel --cwd web --prod");
  blocked("vercel");
  passes("vercel --version");
  passes("vercel ls");
  for (const command of ["gh pr merge 12 --squash", "gh api -XPOST repos/a/b/merges", "gh api repos/a/b/merges -f base=main", "gh workflow run release.yml", "gh secret set API_KEY", "gh release create v1",
    "supabase secrets set --env-file x.env", "wrangler secret put API_KEY", "wrangler pages deploy dist", "eas submit -p ios", "firebase deploy",
    "curl -X POST https://api.vercel.com/v13/deployments", "curl -d @x.json https://api.supabase.com/v1/projects", "psql postgres://user@db.example.test/app -c 'select 1'", "psql -h db.example.test app"]) blocked(command);
  for (const command of ["gh pr view 12", "gh api repos/a/b/pulls", "curl https://api.github.com/repos/a/b", "psql -h localhost app", "supabase db reset", "wrangler dev"]) passes(command);
});

test("wrappers, a version suffix, a full path and a shell fed from elsewhere do not hide a listed command", () => {
  for (const command of ["timeout 60 fastlane ios beta", "nohup wrangler deploy &", "sudo -u deploy vercel deploy", "nice -n 5 fastlane ios beta", "xargs fastlane < lanes.txt", "npx wrangler@3 deploy", "npx -y vercel@latest --prod",
    "/opt/homebrew/bin/fastlane ios beta", "command fastlane ios beta", "exec wrangler deploy", "caffeinate -i fastlane ios beta", "if true; then wrangler deploy; fi", "( cd backend && supabase db push )", "{ fastlane ios beta; }",
    'echo "wrangler deploy" | bash', 'bash <<< "wrangler deploy"', 'eval "wrangler deploy"', "find . -name x -exec fastlane ios beta \\;", 'ssh host "cd app && wrangler deploy"', "pnpm dlx wrangler deploy", "bunx wrangler deploy"]) blocked(command);
});

// ── fail closed, but only where something guarded is named ──────────────────────────────────────────────────
test("what the guard cannot read is blocked when it names a guarded program, a push or a listed host, and passes otherwise", () => {
  const OPAQUE = /The guard cannot tell whether this runs the guarded command/;
  for (const [command, why] of [
    ["$DEPLOY_TOOL wrangler deploy", /names `wrangler`, and its program is a variable or a substitution/],
    ["mywrap fastlane ios beta", /names `fastlane`, and `mywrap` is not a program the guard knows, and it may run its arguments/],
    ["watch -n 60 vercel --prod", /names `vercel`/],
    ["docker run --rm deploy-image wrangler deploy", /names `wrangler`/],
    ["ssh build-host fastlane ios beta", /names `fastlane`/],
    ["bash scripts/release.sh vercel --prod", /names `vercel`, and it runs a script file or its input, which the guard does not open/],
    ["./scripts/release.sh 'git push origin main'", /names `git push`/],
    ["npm run release -- wrangler", /names `wrangler`, and `npm` runs a script or a task the guard does not open/],
    ["make deploy TOOL=supabase", /names `supabase`/],
    ["node -e \"const tool = 'wrangler'; spawnSync(tool, ['deploy'])\"", /names `wrangler`, and it runs inline code/],
    ["python3 scripts/call.py https://api.vercel.com/v13/deployments", /names `api\.vercel\.com`/],
    ["cat deploy.sh | bash -s vercel", /names `vercel`/],
    ["node /opt/tools/go.mjs --what x -- fastlane ios beta", /names `fastlane`/],
    ["trap 'wrangler deploy' EXIT", /guarded command `wrangler deploy`/],
    ["rg --pre 'vercel' x", /names `vercel`/],
    ["fd -x fastlane ios beta", /names `fastlane`/],
    ["tar xf a.tar --to-command='wrangler deploy'", /names/],
    ["awk 'BEGIN { system(\"fastlane ios beta\") }'", /names `fastlane`/],
    ["git bisect run fastlane ios beta", /names `fastlane`/],
  ]) { refused(command, why); if (!/guarded command/.test(String(why))) assert.match(hook(command).err, OPAQUE, command); }
  for (const command of ["$TOOL build", "mywrap build ios", "bash scripts/deploy.sh", "./scripts/release.sh", "npm run deploy", "make release", "cat deploy.sh | bash", "node -e \"console.log(1)\"", "python3 -c 'print(1)'",
    "node scripts/gen.mjs supabase/types.ts vercel.json", "prettier --write vercel.json wrangler.toml", "brew install fastlane", "npm install -D vercel wrangler", "which fastlane", "rg fastlane docs/", "git commit -m 'bump vercel and fastlane'",
    "echo run fastlane ios beta by hand", "docker compose up -d supabase", "xcodebuild -scheme App build", "./gradlew assembleDebug", "npx playwright test", "node tools/gloop/check.mjs --changed", "awk '{ print $1 }' fastlane.log", "git rebase dev"]) passes(command);
});

test("curl and wget are read the way they read their own arguments; a database host can come from the environment", () => {
  for (const command of ["curl -sXPOST api.vercel.com/v13/deployments", "curl -sSfXDELETE https://api.github.com/repos/a/b", "curl -sd @body.json --url=https://api.supabase.com/v1/projects", "curl --url api.cloudflare.com/client/v4/x --data-raw x",
    "curl -sSfT build.zip api.cloudflare.com/client/v4/x", "curl -Fa=b uploads.github.com/x", "curl --json '{}' https://abcd.supabase.co/rest/v1/t", "wget --post-data=x https://api.vercel.com/x", "wget --method=DELETE api.github.com/repos/a/b",
    "PGHOST=db.example.test psql app", "env PGHOST=db.example.test psql app", "export PGHOST=db.example.test; psql app", "PGHOST=db.example.test; export PGHOST; psql app", "PGHOSTADDR=203.0.113.9 psql app", "PGSERVICE=production psql",
    "MYSQL_HOST=db.example.test mysql app", "PGHOST=$PROD_DB psql app", "PGDATABASE=postgres://u@db.example.test/app psql", "DATABASE_URL=postgres://u@db.example.test/app pg_dump"]) blocked(command);
  for (const command of ["curl -s api.github.com/repos/a/b", "curl -sSLo out.json https://api.github.com/repos/a/b", "curl -sXPOST http://localhost:3000/api/x", "curl -sXGET api.vercel.com/v6/deployments", "curl -H 'X-Note: POST' https://api.github.com/x",
    "PGHOST=localhost psql app", "PGHOST=127.0.0.1 PGPORT=25432 psql app", "export PGHOST=localhost; psql app", "PGPASSWORD=x psql -h localhost app"]) passes(command);
});

test("a protected file is recognised by identity: other letter case, a symlink and a longer spelling of the path", () => {
  const p = project("identity");
  const edit = (file) => run("node", [join(p, "tools", "gloop", "guard.mjs")], { cwd: p, env: ENV, input: JSON.stringify({ tool_name: "Write", cwd: p, tool_input: { file_path: file, content: "{}" } }) });
  const link = join(tempDir(), "innocent.txt");
  symlinkSync(join(p, "tools/gloop/guard.mjs"), link);
  for (const file of [join(p, "tools/gloop/../gloop/guard.mjs"), link, join(p, "tools/gloop/./go.mjs")]) assert.equal(edit(file).code, 2, file);
  assert.equal(sameFile(join(p, "tools/gloop/guard.mjs"), link), true);
  assert.equal(sameFile(join(p, "tools/gloop/guard.mjs"), join(p, "tools/gloop/go.mjs")), false);
  // A file that does not exist yet is compared without regard to case, whatever the disk does.
  assert.equal(sameFile(join(p, ".claude/settings.local.json"), join(p, ".claude/SETTINGS.LOCAL.JSON")), true);
  assert.equal(edit(join(p, ".claude/Settings.Local.json")).code, 2);
  // On a disk that ignores case (macOS by default) the other spelling is the same file, and is treated as such.
  if (existsSync(join(p, "TOOLS/GLOOP/GUARD.MJS"))) {
    assert.equal(edit(join(p, "TOOLS/GLOOP/GUARD.MJS")).code, 2);
    assert.equal(edit(join(p, "Gloop.Config.json")).code, 2, "the edit would replace the whole config");
    at = p;
    try { refused("echo x > TOOLS/gloop/Guard.mjs", /one of the files the consent gate depends on/); refused('NODE TOOLS/GLOOP/GO.MJS --go "y" --what x -- true'.replace("NODE", "node"), NOT_COVERED); } finally { at = root; }
  }
});

test("an engine script on the guarded list is recognised however it is started; credential files are not read", () => {
  const p = project("scripts");
  const guarded = readJson(p, "tools/gloop/guarded.json");
  putJson(p, "tools/gloop/guarded.json", { ...guarded, rules: [...(guarded.rules || []), { script: "prod-migrations.sh", sub: ["apply"] }], hosts: ["deploy.example.test"] });
  at = p;
  try {
    for (const command of ["bash tools/gloop/prod-migrations.sh apply", "bash ./tools/gloop/prod-migrations.sh apply", `bash ${p}/tools/gloop/prod-migrations.sh apply`, "sh tools/gloop/prod-migrations.sh apply",
      "./tools/gloop/prod-migrations.sh apply", "cd tools/gloop && bash prod-migrations.sh apply", "bash -x tools/gloop/prod-migrations.sh apply 001"]) blocked(command);
    passes("bash tools/gloop/prod-migrations.sh list");
    blocked("curl -X POST https://deploy.example.test/hook");
    for (const command of ["cat .env", "grep KEY .env.production", "head -1 backend/.env.local", "cat ~/.appstoreconnect/key.p8", "base64 certs/dist.p12", "cat ~/.scripts/x.json", "cp .dev.vars /tmp/x"]) refused(command, /reads the credential file/);
    for (const command of ["cat .env.example", "cat README.md", "ls -la .env", "grep -c KEY .env.sample"]) passes(command);
  } finally { at = root; }
});

test("a command line the guard cannot parse is blocked, not waved through", () => {
  // verdict() itself must never throw on odd input; and if it did, the hook exits 2 (see main()).
  for (const odd of ["((", "<<", "$(", "`", "\\", "a <<EOF", "<<'", ";;;", "| |", "$((", "echo ${x#y}"]) assert.doesNotThrow(() => verdict(odd, [], {}));
  assert.equal(verdict("fastlane ios beta", [], {}).block, true);
});

// ── second security pass ────────────────────────────────────────────────────────────────────────────────────
const fresh = () => { const dir = project(); return { dir, call: (command, more = {}) => run("node", [join(dir, "tools", "gloop", "guard.mjs")], { cwd: dir, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: dir, permission_mode: "default", tool_input: { command }, ...more }) }) }; };
const tickets = (dir) => { try { return readdirSync(join(dir, ".gloop", "go-tickets")); } catch { return []; } };

test("an accepted go line is answered with `ask`, leaves a one-use ticket named by its arguments, and is refused where nobody answers a prompt", () => {
  const { dir, call } = fresh();
  const line = 'node tools/gloop/go.mjs --go "owner: yes, ship it" --what "deploy hello" -- supabase functions deploy hello';
  const r = call(line);
  assert.equal(r.code, 0, r.err);
  const answer = JSON.parse(r.out);
  assert.equal(answer.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(answer.hookSpecificOutput.permissionDecision, "ask", "the prompt does not depend on the ask rule in the settings alone");
  assert.deepEqual(tickets(dir), [ticketName(["--go", "owner: yes, ship it", "--what", "deploy hello", "--", "supabase", "functions", "deploy", "hello"])]);
  // Redirections belong to the shell, not to go.mjs: the ticket is for the arguments go.mjs receives.
  rmSync(join(dir, ".gloop", "go-tickets"), { recursive: true });
  assert.equal(call('node tools/gloop/go.mjs --go "yes" --what "set the key" -- gh secret set API_KEY < "key file.txt" 2>&1 | tail -3').code, 0);
  assert.deepEqual(tickets(dir), [ticketName(["--go", "yes", "--what", "set the key", "--", "gh", "secret", "set", "API_KEY"])]);
  rmSync(join(dir, ".gloop", "go-tickets"), { recursive: true });
  // Trying a line by hand is not a tool call: no ticket, no answer.
  const check = run("node", [join(dir, "tools", "gloop", "guard.mjs"), "--check", line], { cwd: dir, env: ENV });
  assert.equal(check.code, 0);
  assert.equal(check.out, "");
  assert.deepEqual(tickets(dir), []);
  // A dry run (no --go) and an ordinary command are not answered at all.
  assert.equal(call('node tools/gloop/go.mjs --what "x" -- supabase functions deploy hello').out, "");
  assert.equal(call("git status").out, "");
  assert.deepEqual(tickets(dir), []);
  // No person answers a prompt in these modes, so a go has no consent behind it.
  for (const mode of ["bypassPermissions", "dontAsk"]) {
    const b = call(line, { permission_mode: mode });
    assert.equal(b.code, 2, mode);
    assert.match(b.err, new RegExp(`a go needs a permission prompt that a person answers, and this session runs in ${mode} mode`));
    assert.deepEqual(tickets(dir), []);
  }
  for (const mode of ["default", "acceptEdits", "plan", "auto"]) assert.equal(call(line, { permission_mode: mode }).code, 0, mode);
  // The ticket folder is written by the hook only.
  mkdirSync(join(dir, ".gloop", "go-tickets"), { recursive: true });
  for (const forge of ["echo '{\"at\":1}' > .gloop/go-tickets/abc.json", "cp /tmp/ticket.json .gloop/go-tickets/", "tee .gloop/go-tickets/abc.json < /tmp/t", "mv /tmp/abc.json .gloop/go-tickets/abc.json"]) {
    const f = call(forge);
    assert.equal(f.code, 2, forge);
    assert.match(f.err, /files the consent gate depends on/);
  }
  const edit = run("node", [join(dir, "tools", "gloop", "guard.mjs")], { cwd: dir, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", cwd: dir, tool_input: { file_path: ".gloop/go-tickets/abc.json", content: "{\"at\":1}" } }) });
  assert.equal(edit.code, 2);
  assert.match(edit.err, /Only the hook writes there/);
  assert.equal(call("ls .gloop/go-tickets").code, 0);
  assert.equal(call("rm -rf .gloop/logs").code, 0);
});

test("a backslash at the end of a line does not hide the subcommand", () => {
  for (const command of ["supabase --workdir backend \\\n  db push", "supabase \\\ndb push", "supabase db \\\n push", "supabase functions \\\n  deploy health", "wrangler \\\n deploy", "gh \\\n pr merge 12", "git \\\n push origin main", "vercel deploy \\\n --prod", "git push \\\n origin main", "fast\\\nlane ios beta"]) blocked(command);
  for (const command of ["git \\\n status", "npm test \\\n  -- --watch=false", "echo 'a \\\nfastlane beta'", "supabase \\\n db diff"]) passes(command);
  assert.equal(prepare("git \\\n push").text, "git  push");
  assert.equal(prepare("echo 'kept \\\n as it is'").text, "echo 'kept \\\n as it is'", "inside single quotes a backslash is a character");
});

test("a flag between the subcommand words does not hide the guarded subcommand, and an ambiguous reading counts as guarded", () => {
  for (const command of ["supabase db --workdir backend push", "supabase db --some-flag value push", "gh pr --repo o/r merge 12", "gh --repo o/r pr merge 12", "wrangler -c x/wrangler.toml deploy", "wrangler pages --project-name site deploy dist",
    "vercel --token ls deploy", "vercel --unknown-flag ls", "supabase functions --debug deploy health", "wrangler secret --env production put API_KEY"]) blocked(command);
  for (const command of ["vercel --scope team ls", "vercel ls --unknown-flag x", "vercel --debug ls", "supabase db --workdir backend diff", "supabase migration --workdir backend list", "gh pr --repo o/r view 12", "wrangler -c x/wrangler.toml dev"]) passes(command);
});

test("nesting or wrapping deeper than the guard follows is unreadable, not empty: blocked when it names something guarded", () => {
  const evals = "eval ".repeat(9);
  blocked(`${evals}fastlane ios beta`);
  assert.match(hook(`${evals}fastlane ios beta`).err, /nested deeper than the guard follows and names `fastlane`/);
  passes(`${evals}echo hello`);
  const nice = "nice ".repeat(14);
  blocked(`${nice}wrangler deploy`);
  assert.match(hook(`${nice}wrangler deploy`).err, /wrapped in more layers than the guard reads/);
  passes(`${nice}echo hello`);
  assert.equal(simpleCommand(`${nice}echo hello`.split(" ")).ok, false, "go.mjs refuses what it cannot read");
});

test("a folder that holds a protected file is protected too: removing, moving, locking or replacing it is blocked", () => {
  for (const command of ["rm -rf tools/gloop", "rm -rf tools", "rm -r ./tools/gloop/", "mv .claude .claude.off", "mv tools/gloop /tmp/away", "chmod -R a-w tools", "chmod 000 tools/gloop", "chown -R nobody .claude",
    "cp -r /tmp/evil/gloop tools/", "cp /tmp/evil/guard.mjs tools/gloop/", "cp /tmp/evil/settings.json .claude", "mv /tmp/evil/go.mjs tools/gloop", "ln -sf /tmp/evil/.claude .", "rmdir .claude", "echo x > tools/gloop"]) {
    const r = hook(command);
    assert.equal(r.code, 2, `expected a block: ${command}`);
    assert.match(r.err, /files the consent gate depends on, or a folder that holds one/);
  }
  for (const command of ["cp notes.txt .", "cp -r template/docs .", "mv build/out.txt .", "rm -rf node_modules", "rm -rf .gloop/logs", "mv docs/a.md docs/b.md", "chmod +x tools/gloop/doctor.mjs", "cp tools/gloop/doctor.mjs /tmp/copy.mjs", "rm -rf tools/gloop-old", "chmod -R u+w web", "mkdir -p tools/extra"]) passes(command);
});

test("connector tools of hosting services may read; anything else is blocked and pointed at the CLI through go.mjs", () => {
  const { dir } = fresh();
  const tool = (name) => run("node", [join(dir, "tools", "gloop", "guard.mjs")], { cwd: dir, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, cwd: dir, permission_mode: "default", tool_input: {} }) });
  for (const name of ["mcp__claude_ai_Supabase__apply_migration", "mcp__claude_ai_Supabase__execute_sql", "mcp__claude_ai_Supabase__deploy_edge_function", "mcp__supabase__create_branch", "mcp__claude_ai_Vercel__create_deployment", "mcp__claude_ai_Vercel__request_promote",
    "mcp__claude_ai_Vercel__request_rollback", "mcp__claude_ai_Vercel__create_project_env", "mcp__plugin_firebase_firebase__firebase_deploy", "mcp__cloudflare-bindings__kv_namespace_delete", "mcp__netlify__deploy-site"]) {
    const r = tool(name);
    assert.equal(r.code, 2, `expected a block: ${name}`);
    assert.match(r.err, /changes a hosted service \((supabase|vercel|cloudflare|firebase|netlify)\) outside go\.mjs; use the CLI through go\.mjs so it is checked and logged/);
  }
  for (const name of ["mcp__claude_ai_Supabase__list_tables", "mcp__claude_ai_Supabase__get_project", "mcp__claude_ai_Supabase__search_docs", "mcp__claude_ai_Vercel__get_deployment", "mcp__claude_ai_Vercel__list_deployments", "mcp__claude_ai_Vercel__web_fetch_vercel_url", "mcp__supabase__listTables", "mcp__plugin_firebase_firebase__developerknowledge_search_documents",
    "mcp__claude_ai_Vercel__count_events", "mcp__claude_ai_Vercel__aggregate_pageviews", "mcp__claude_ai_Vercel__read_session_file", "mcp__plugin_firebase_firebase__firebase_get_project", "mcp__plugin_firebase_firebase__firebase_list_apps", "mcp__plugin_supabase_supabase__authenticate",
    "mcp__claude_ai_Notion__notion-create-pages", "mcp__claude_ai_Gmail__send_message", "mcp__playwright__browser_click", "mcp__mobile__mobile_install_app", "Read", "WebFetch"]) assert.equal(tool(name).code, 0, `expected to pass: ${name}`);
  // A project adds its own provider; the owner does (the key is policy).
  assert.equal(tool("mcp__render__create_service").code, 0);
  putJson(dir, "gloop.config.json", { ...readJson(dir, "gloop.config.json"), guard: { providers: ["render"] } });
  assert.equal(tool("mcp__render__create_service").code, 2);
  assert.equal(tool("mcp__render__list_services").code, 0);
  assert.deepEqual(connectorVerdict("mcp__claude_ai_Supabase__apply_migration"), { block: true, provider: "supabase", tool: "apply_migration" });
  // The settings route these tools to the hook.
  const matchers = readJson(dir, ".claude/settings.json").hooks.PreToolUse.map((h) => h.matcher);
  assert.ok(matchers.includes("mcp__.*"), matchers.join(" | "));
});

test("behind a go, a command that moves the production branch without the release check is blocked once the release script is installed", () => {
  const { dir, call } = fresh();
  const go = (inner) => call(`node tools/gloop/go.mjs --go "yes" --what "release" -- ${inner}`);
  const moving = ["git push origin dev:main", "git push origin HEAD:refs/heads/main", "git send-pack origin dev:main", "git -c remote.origin.push=refs/heads/dev:refs/heads/main push origin", "git push --all", "gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc", "gh api repos/o/r/merges -f base=main -f head=dev"];
  for (const inner of moving) assert.equal(go(inner).code, 0, `without the release piece a go is the only way: ${inner}`);
  put(dir, "tools/gloop/release-web.mjs", "// stand-in\n");
  for (const inner of moving) {
    const r = go(inner);
    assert.equal(r.code, 2, `expected a block: ${inner}`);
    assert.match(r.err, /would move the production branch without the release check .*release-web\.mjs/s);
  }
  for (const inner of ["node tools/gloop/release-web.mjs", "node tools/gloop/release-web.mjs --rollback 0123abc", "git push origin feature-login", "gh api -X GET repos/o/r/git/refs/heads/main", "supabase functions deploy hello"]) assert.equal(go(inner).code, 0, inner);
  assert.equal(movesProduction(["git", "push", "origin", "dev:release"], ["release", "main"]), "the refspec dev:release writes to release");
  assert.equal(movesProduction(["git", "push", "origin", "dev"], ["main"]), null);
});

test("guarded list: Gradle publish tasks with a module path, a database service name, and a go id set by hand", () => {
  for (const command of ["./gradlew :app:publishReleaseBundle", "gradle app:publishBundle", "./gradlew clean :app:publishReleaseBundle --no-daemon", "cd apps/android && ./gradlew --stacktrace publishReleaseBundle", "./gradlew publishReleaseApk",
    "psql service=prod", "psql 'service=prod dbname=app'", "psql 'hostaddr=203.0.113.9 dbname=app'", "wrangler kv:key put k v", "wrangler pages project delete site",
    "GLOOP_GO_ID=abc node tools/gloop/backend-deploy.mjs fn health", "export GLOOP_GO_ID=abc", "env GLOOP_GO_KEY=k GLOOP_GO_ID=abc node x.mjs"]) assert.equal(hook(command).code, 2, `expected a block: ${command}`);
  assert.match(hook("GLOOP_GO_ID=abc node tools/gloop/x.mjs").err, /Only go\.mjs sets them/);
  for (const command of ["./gradlew :app:assembleDebug", "./gradlew test -x publishReleaseBundle", "./gradlew :app:bundleRelease", "psql 'host=localhost dbname=app'", "psql -h localhost app", "echo $GLOOP_GO_ID"]) passes(command);
});

test("ordinary work the stricter guard used to stop passes: read-only forms, dry runs, local databases, named branches, quoted names", () => {
  for (const command of [
    'node tools/gloop/guard.mjs --check "fastlane beta"', "node tools/gloop/guard.mjs --check 'git push origin main'",
    "fastlane --version", "bundle exec fastlane --version", "fastlane lanes", "bundle exec fastlane lanes", "fastlane action upload_to_testflight", "fastlane env",
    "wrangler deploy --dry-run --outdir dist", "npx wrangler deploy --dry-run",
    "supabase db push --local", "supabase db push --dry-run", 'supabase db query "select 1"', 'supabase db query --local "select 1"',
    "gh api -X GET repos/o/r/pulls -f state=open", "gh api graphql -f query='query { viewer { login } }'", "gh api repos/o/r/pulls", "gh api --method GET repos/o/r/issues -F per_page=5",
    "gh run rerun 123 --failed", "cp .env.example .env.local", "cp .env.example .env",
    "git checkout main && git pull && git checkout -b hotfix/crash && git push -u origin hotfix/crash",
    "git checkout main; git log -1 --oneline; git checkout dev; git push origin dev",
    "git branch -m feature-a feature-b && git push origin feature-b",
    "git checkout main && git pull && git checkout dev && git push",
    "node -e \"console.log('vercel')\"", "python3 -c \"print('supabase')\"", "node -e \"const t = 'x'; console.log(t.includes('git push origin main'))\"",
    "python3 - <<'EOF'\nimport re\nprint(re.findall('fastlane', open('notes.txt').read()))\nEOF",
  ]) passes(command);
  // The same tools, when they do the guarded thing, are still stopped.
  for (const command of [
    "fastlane", "fastlane ios beta", "bundle exec fastlane beta", "fastlane --env staging ios beta", "wrangler deploy", "wrangler deploy --outdir dist",
    "supabase db push", "supabase db push --linked", "supabase db query --linked 'delete from t'",
    "gh api -X DELETE repos/o/r", "gh api repos/o/r/issues -f title=x", "gh api graphql -f query='mutation { deleteRepo }'", "gh api -XPOST repos/o/r/dispatches", "gh api --input body.json repos/o/r/issues", "gh workflow run deploy.yml",
    "cp .env /tmp/copy", "cp .env.production backup.txt", "cat .env",
    "node -e \"require('child_process').execSync('vercel --prod')\"", "python3 -c \"import os; os.system('fastlane beta')\"", "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['wrangler', 'deploy'])\nEOF",
  ]) assert.equal(hook(command).code, 2, `expected a block: ${command}`);
  // Pushes after production was made current or changed, in a repository that has both branches.
  const repo = fresh();
  commitAll(repo.dir, "chore: scaffold");
  git(repo.dir, "branch", "main");
  for (const command of ["git checkout main && git merge dev && git push", "git checkout main && git push origin HEAD", "git checkout main && git pull && git push", "git branch -f main dev && git push origin main", "git branch -m dev main && git push",
    "git checkout main && git merge dev && git checkout - && git push", "git branch -u origin/main && git push"]) assert.equal(repo.call(command).code, 2, `expected a block: ${command}`);
  for (const command of ["git checkout main && git pull && git checkout -b hotfix/crash && git push -u origin hotfix/crash", "git checkout main && git merge dev && git checkout dev && git push", "git checkout main; git checkout dev; git push origin dev", "git branch -u origin/dev && git push"]) assert.equal(repo.call(command).code, 0, `expected to pass: ${command}`);
  // A piece's ask rule for something the built-in list already knows does not undo the built-in exceptions.
  const pieces = ["Bash(fastlane *)", "Bash(bundle exec fastlane *)", "Bash(wrangler deploy *)", "Bash(supabase db query *)", "Bash(supabase db push *)", "Bash(dbctl apply *)"];
  for (const command of ["fastlane --version", "bundle exec fastlane lanes", "wrangler deploy --dry-run", 'supabase db query "select 1"', "supabase db push --local", "dbctl status"]) assert.equal(verdict(command, pieces).block, false, command);
  for (const command of ["fastlane beta", "wrangler deploy", "supabase db query --linked x", "supabase db push", "dbctl apply 001"]) assert.equal(verdict(command, pieces).block, true, command);
  assert.equal(ghApiWrite(["api", "-X", "GET", "x", "-f", "a=b"]), false);
  assert.equal(ghApiWrite(["api", "x", "-f", "a=b"]), true);
});

test("a database client aimed at the project's own Docker host is blocked until dockerHost is set, and the message names the key", () => {
  const { dir, call } = fresh();
  const r = call("psql -h 198.51.100.40 -p 25432 -U postgres app");
  assert.equal(r.code, 2);
  assert.match(r.err, /connects to the database host 198\.51\.100\.40\. If that host is this project's own test database, set `dockerHost` in gloop\.local\.json first/);
  putJson(dir, "gloop.local.json", { ...readJson(dir, "gloop.local.json"), dockerHost: "198.51.100.40" });
  assert.equal(call("psql -h 198.51.100.40 -p 25432 -U postgres app").code, 0);
  assert.equal(call("PGHOST=198.51.100.40 psql app").code, 0);
  const other = call("psql -h 203.0.113.7 app");
  assert.equal(other.code, 2);
  assert.ok(!/dockerHost/.test(other.err), "once the key is set, another host is simply remote");
});

test("a parenthesis in quotes or after a backslash does not end a substitution early and hide what follows", () => {
  for (const command of ['echo $(echo ")" ; wrangler deploy)', "echo $(echo ')' ; wrangler deploy)", "echo $(echo \\) ; wrangler deploy)", 'echo "$(echo ")" && fastlane ios beta)"', 'x=$(echo "a)b" | tr a b; git push origin main)',
    'echo $(echo "$(echo ")")" ; supabase db push)', "cat <(echo ')' ; vercel --prod)", 'echo $(echo ")" ; wrangler deploy', "echo $(echo ')' && fastlane beta"]) blocked(command);
  for (const command of ['echo $(echo ")") && git status', "echo $(echo ')' ; date)", "echo $(echo \\) ) ; ls", 'echo "$(printf "%s)" x)" > out.txt', 'echo $(echo ")" ; date', "n=$((1 + (2 * 3))) ; echo $n"]) passes(command);
  assert.match(hook('echo $(echo ")" ; wrangler deploy').err, /open quote or an unclosed \$\( … \) and names `wrangler`|never closed and names `wrangler`/);
  assert.equal(closing('echo ")" ; x) tail', 0), 12);
  assert.equal(closing("echo ')' ; x) tail", 0), 12);
  assert.equal(closing("echo \\) ; x) tail", 0), 11);
  assert.equal(closing('echo "$(a ")")" b) tail', 0), 17);
  assert.equal(closing('echo ")" ; x', 0), -1);
  assert.equal(verdict('echo $(echo ")" ; wrangler deploy', [], {}, 0, null, "prepared").block, true, "never closed, in text that was cut out of a line");
});

test("a connector name is a read only when it starts with a read verb and holds no word that changes something", () => {
  for (const name of ["run_query", "query", "query_users", "run_logs_query", "delete_logs", "generate_typescript_types_and_apply", "generate_migration", "execute_sql", "get_or_create_drive", "list_and_delete_branches", "fetch_and_apply_migration", "read_then_write_file", "tenant_list_tables", "x_get_project",
    "getOrCreateDrive", "runQuery", "listAndReset", "search_and_send", "get_set", "describe-and-deploy", "supabase_run_query", "web_execute", "list__update", "pause_project", "_"]) {
    assert.equal(connectorVerdict(`mcp__claude_ai_Supabase__${name}`).block, true, `counted as a read: ${name}`);
  }
  for (const name of ["list_tables", "get_project", "search_docs", "count_events", "aggregate_pageviews", "describe_table", "read_session_file", "fetch_logs", "listTables", "get-deployment", "list_deployments", "get_project_deletion_link",
    "supabase_list_tables", "web_fetch_url", "docs_search", "authenticate", "complete_authentication",
    // reads by name, although the first word is not a read verb (these were once blocked by mistake)
    "generate_typescript_types", "query_logs", "queryLogs", "query_observability_metrics", "developerknowledge_answer_query", "get_advisors", "get_logs"]) {
    assert.equal(connectorVerdict(`mcp__claude_ai_Supabase__${name}`).block, false, `blocked: ${name}`);
  }
  // A project's own provider word is a namespace too; another server's tools are still not looked at.
  assert.equal(connectorVerdict("mcp__render__render_list_services", ["render"]).block, false);
  assert.equal(connectorVerdict("mcp__render__render_run_job", ["render"]).block, true);
  assert.equal(connectorVerdict("mcp__notes__run_query").block, false);
  // The list of such names is extended in guarded.json (`connectorReads`) and under `guard` in the config.
  assert.equal(connectorVerdict("mcp__claude_ai_Supabase__explain_plan").block, true);
  assert.equal(connectorVerdict("mcp__claude_ai_Supabase__explain_plan", undefined, undefined, ["explain_*"]).block, false);
  const root = project();
  const tool = (name) => run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, cwd: root, tool_input: {} }) });
  assert.deepEqual(["mcp__claude_ai_Supabase__query_logs", "mcp__claude_ai_Supabase__generate_typescript_types", "mcp__claude_ai_Supabase__explain_plan", "mcp__claude_ai_Vercel__inspect_build", "mcp__claude_ai_Supabase__execute_sql"].map((n) => tool(n).code), [0, 0, 2, 2, 2]);
  const guarded = readJson(root, "tools/gloop/guarded.json");
  putJson(root, "tools/gloop/guarded.json", { ...guarded, connectorReads: ["explain_*"] });
  const config = readJson(root, "gloop.config.json");
  putJson(root, "gloop.config.json", { ...config, guard: { connectorReads: ["inspect_build"] } });
  assert.deepEqual(["mcp__claude_ai_Supabase__explain_plan", "mcp__claude_ai_Vercel__inspect_build", "mcp__claude_ai_Supabase__execute_sql"].map((n) => tool(n).code), [0, 0, 2]);
});

test("a switch such as --dry-run lifts a rule only when it is really on: the bare flag or an explicit true value, last mention wins", () => {
  for (const command of ["wrangler deploy --dry-run=false", "wrangler deploy --dry-run=0", "wrangler deploy --dry-run=no", "wrangler deploy --dry-run=", "wrangler deploy --dry-run --dry-run=false", "wrangler deploy --dry-run --no-dry-run",
    "wrangler deploy --dry-run false", "npx wrangler deploy --dry-run=FALSE --outdir dist", "supabase db push --local=false", "supabase db push --dry-run=false", "supabase db push --dry-run --dry-run=0", "supabase db push --local --no-local"]) blocked(command);
  for (const command of ["wrangler deploy --dry-run", "wrangler deploy --dry-run=true", "wrangler deploy --dry-run=1", "wrangler deploy --dry-run=false --dry-run", "wrangler deploy --no-dry-run --dry-run", "wrangler deploy --dry-run --outdir dist",
    "supabase db push --local", "supabase db push --dry-run=true", "supabase db push --dry-run true"]) passes(command);
  const piece = [{ tool: "hostctl", sub: ["deploy"], notFlag: ["--dry-run"] }];
  assert.equal(verdict("hostctl deploy --dry-run", piece).block, false);
  assert.equal(verdict("hostctl deploy --dry-run=false", piece).block, true);
  assert.equal(verdict("hostctl deploy --dry-run --no-dry-run", piece).block, true);
});

test("$(( … )) is skipped as arithmetic only when it is proven arithmetic; a substitution that starts with a subshell is read", () => {
  // `$((cmd) )` is `$( (cmd) )`: the two closing parentheses do not stand together, so it is command text.
  for (const command of ['echo "$((wrangler deploy) )"', 'echo $((wrangler deploy) ) ; echo "))"', "echo $((echo a); (wrangler deploy))", 'echo "$((echo a); (wrangler deploy))"', "x=$((supabase db push) )", "echo $((git push origin main) 2>&1)",
    'echo "$(( $(wrangler deploy) + 1 ))"', "echo $(( 1 + $(fastlane ios beta | wc -l) ))", '((wrangler deploy) ) ; echo "))"', "cat <((wrangler deploy) )", "echo $((wrangler deploy) ; echo $((1 + 2))"]) blocked(command);
  assert.match(hook('echo "$((wrangler deploy) )"').err, /`\(wrangler deploy\)` is the guarded command `wrangler deploy`/);
  for (const command of ["echo $((1 + 2))", 'echo "$((1 + 2))"', "n=$((1 + (2 * 3))) ; echo $n", "x=$(( (1+2) * (3) )) ; echo $x", "(( i = 1 << 2 )) ; echo $i", "echo $(( 1 << 4 ))\ncat <<EOF\nwrangler deploy\nEOF", "echo $((1 +", "echo $((RANDOM % 6)) && git status",
    "i=0; while (( i < 3 )); do echo $((i++)); done"]) passes(command);
  assert.equal(arithmeticEnd("$((1 + 2))", 1), 9);
  assert.equal(arithmeticEnd("((1 + (2 * 3))) tail", 0), 14);
  assert.equal(arithmeticEnd("((wrangler deploy) )", 0), -1);
  assert.equal(arithmeticEnd("((echo a); (echo b))", 0), -1, "two subshells: the last two parentheses do not close the first two");
  assert.equal(arithmeticEnd("((1 + 2", 0), -1);
  assert.deepEqual(substitutions('echo "$((wrangler deploy) )" $((1 + 2)) $(( $(date +%s) / 60 ))'), ["(wrangler deploy) ", "date +%s"]);
  assert.equal(prepare("echo $((1 << 2)) <<EOF\nbody\nEOF").text.includes("body"), false, "a shift inside arithmetic is not a here-document, and the real one is still taken out");
});

test("a backtick substitution ends at its own closing backtick: nested ones, written with escapes, are read level by level", () => {
  const B = "`";
  const one = `echo ${B}wrangler deploy${B}`;
  const two = `echo ${B}echo \\${B}wrangler deploy\\${B}${B}`;                                   // echo `echo \`wrangler deploy\``
  const three = `echo ${B}echo \\${B}echo \\\\\\${B}wrangler deploy\\\\\\${B}\\${B}${B}`;      // … \\\`wrangler deploy\\\` …
  assert.equal(two, "echo `echo \\`wrangler deploy\\``");
  assert.equal(three, "echo `echo \\`echo \\\\\\`wrangler deploy\\\\\\`\\``");
  for (const command of [one, two, three, `echo "${one.slice(5)}"`, `echo "${two.slice(5)}"`, `echo "${three.slice(5)}"`, `x=${two.slice(5)} && echo $x`, `echo ${B}date ; wrangler deploy${B}`,
    `echo ${B}echo \\${B}git push origin main\\${B}${B}`, `echo ${B}echo \\$(wrangler deploy)${B}`]) {
    const r = hook(command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /is the guarded command `wrangler deploy`|is a push to the production branch/, command);
  }
  // Never closed: the unreadable rule (blocked when it names something guarded, passed otherwise).
  assert.match(hook(`echo ${B}wrangler whoami`).err, /has a \$\( … \) or a backtick substitution that is never closed and names `wrangler`/);
  assert.match(hook(`echo ${B}echo \\${B}wrangler whoami${B}`).err, /never closed and names `wrangler`/, "the nested one is open");
  for (const command of [`echo ${B}date${B}`, `echo ${B}echo \\${B}date\\${B}${B}`, `echo "${B}date${B}"`, `x=${B}git rev-parse HEAD${B} && echo $x`, `echo ${B}date; ls${B}`, `echo ${B}date; wrangler whoami${B}`, `echo ${B}date`,
    `echo "a \\${B} b" && git status`, `echo 'a ${B} b' && wrangler whoami`]) passes(command);
  assert.equal(backtickEnd("a \\` b` c", 0), 6);
  assert.equal(backtickEnd("a \\` b", 0), -1);
  assert.deepEqual(substitutions(two), ["echo `wrangler deploy`"], "one level of escaping is taken off");
  assert.deepEqual(substitutions(three), ["echo `echo \\`wrangler deploy\\``"]);
  assert.deepEqual(substitutions(`echo ${B}echo \\$HOME \\\\n${B}`), ["echo $HOME \\n"]);
  assert.deepEqual(split(`echo ${B}date; ls${B} ; pwd`).map((x) => x.text), [`echo ${B}date; ls${B}`, "pwd"], "a separator inside backticks does not cut the substitution in two");
});

test("the try-it form is exempt only as `node <guard.mjs> --check …`: every other spelling gets the normal checks", () => {
  const dir = project();
  const call = (command) => hookCall(dir, command);
  // The exact form, with any line to try, runs nothing and passes.
  for (const command of ['node tools/gloop/guard.mjs --check "wrangler deploy"', "node tools/gloop/guard.mjs --check 'git push origin main'", 'node ./tools/gloop/guard.mjs --check "fastlane ios beta" 2>&1',
    'node tools/gloop/guard.mjs --check "supabase db push" | head -1', 'cd tools && node gloop/guard.mjs --check "vercel --prod"', 'node tools/gloop/guard.mjs --check "wrangler deploy"; echo $?']) assert.equal(call(command).code, 0, `blocked: ${command}`);
  // Not that form: inline code, another runtime, a wrapper, an assignment, NODE_OPTIONS, a flag in front, a
  // redirection to a file. The word --check somewhere on the line no longer lifts anything.
  for (const command of [`node -e "require('child_process').execSync('wrangler deploy')" tools/gloop/guard.mjs --check`, `node --eval "require('child_process').execSync('wrangler deploy')" tools/gloop/guard.mjs --check x`,
    'node -r ./x.cjs tools/gloop/guard.mjs --check "wrangler deploy"', 'node --import ./x.mjs tools/gloop/guard.mjs --check "wrangler deploy"', 'node tools/gloop/guard.mjs "wrangler deploy" --check',
    'bun tools/gloop/guard.mjs --check "wrangler deploy"', 'deno run tools/gloop/guard.mjs --check "wrangler deploy"', 'env node tools/gloop/guard.mjs --check "wrangler deploy"', 'npx node tools/gloop/guard.mjs --check "wrangler deploy"',
    'NODE_OPTIONS="--require ./x.cjs" node tools/gloop/guard.mjs --check "wrangler deploy"', 'export NODE_OPTIONS="--require ./x.cjs"; node tools/gloop/guard.mjs --check "wrangler deploy"',
    'X=1 node tools/gloop/guard.mjs --check "wrangler deploy"', './node tools/gloop/guard.mjs --check "wrangler deploy"', 'node tools/gloop/guard.mjs --check "wrangler deploy" > out.txt',
    'node tools/gloop/guard.mjs --check "wrangler deploy" < lines.txt', 'node other/guard.mjs --check "wrangler deploy"']) {
    const r = call(command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /names `wrangler`|is the guarded command/, command);
  }
  // Without a guarded name those spellings are ordinary commands.
  for (const command of ["node --check tools/gloop/guard.mjs", 'node tools/gloop/guard.mjs --check "ls" > out.txt', 'bun tools/gloop/guard.mjs --check "ls"']) assert.equal(call(command).code, 0, `blocked: ${command}`);
  // And the exemption never covered a write to the guard's own files.
  assert.match(call('node tools/gloop/guard.mjs --check "ls" > tools/gloop/guarded.json').err, /changes tools\/gloop\/guarded\.json, one of the files the consent gate depends on/);
});

test("a redirection is checked on every segment, also one the guard reads no further: cd, a bare assignment, the try-it form, a go line", () => {
  const dir = project();
  put(dir, "docs/decisions.md", "# Decisions\n");
  const call = (command) => hookCall(dir, command);
  for (const command of ["cd docs > tools/gloop/guard.mjs", "cd docs >tools/gloop/guard.mjs", "cd . >> tools/gloop/guarded.json", "pushd docs > .claude/settings.json", "popd 2> tools/gloop/go.mjs", "cd tools 2>> gloop.config.json",
    "X=1 > tools/gloop/lib.mjs", "X=1 Y=2 >> tools/gloop/engine.lock.json", "export X=1 > tools/gloop/verify-go.mjs", 'node tools/gloop/guard.mjs --check "ls" > tools/gloop/guard.mjs',
    "node tools/gloop/go.mjs --what x -- ls > tools/gloop/go.mjs", 'node tools/gloop/go.mjs --go "yes" --what "deploy" -- wrangler deploy > .claude/settings.local.json', "cd docs > .gloop/go-tickets/x.json",
    "cd tools && cd .. > gloop/guard.mjs", "cd docs > tools/gloop"]) {
    const r = call(command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /changes \S+, one of the files the consent gate depends on, or a folder that holds one/, command);
    assert.equal(r.out, "", command);
  }
  for (const command of ["cd tools > docs/decisions.md", "cd tools >> docs/decisions.md", "X=1 > docs/decisions.md", 'node tools/gloop/guard.mjs --check "ls" >> docs/decisions.md', "cd docs && cd . > decisions.md"]) {
    const r = call(command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /writes \S+ from a shell command\. .*use the Edit or Write tool for this file/, command);
  }
  // A redirection elsewhere, and the same segments without one, pass as before.
  for (const command of ["cd docs > /dev/null", "cd docs > out.txt && ls", "pushd docs > /dev/null && popd > /dev/null", "X=1 > notes.txt", "cd docs", 'node tools/gloop/guard.mjs --check "ls" 2>&1', "cd tools/gloop && ls > /dev/null",
    "cd tools && cd gloop > guard.mjs"   /* opened in tools/, before the second cd: not the guard's file */]) assert.equal(call(command).code, 0, `blocked: ${command}`);
});

test("$'…' quoting is not decoded: a line with an unquoted $' is blocked when it names something guarded, and passes otherwise", () => {
  // In $'…' a \\' is an apostrophe and does not end the string, so a reader that takes it for a closing quote sees
  // what follows as quoted text. In the second line the deploy would be read as a string and the line as closed.
  for (const command of ["echo $'it\\'s' ; wrangler deploy", "echo $'a\\'' ; wrangler deploy #'", "echo $'a\\'' ; git push origin main #'", "echo $'a\\'' ; curl -X POST https://api.vercel.com/v1/x #'",
    "x=$'\\'' ; supabase db push #'", "echo \"$(printf $'\\'' ; fastlane ios beta #')\"", "bash -c \"echo $'a\\\\'' ; wrangler deploy #'\""]) blocked(command);
  let r = hook("echo $'a\\'' ; wrangler deploy #'");
  assert.match(r.err, /uses \$'…' quoting, which the guard does not decode \(an escaped apostrophe in it can hide what follows\), and names `wrangler`\. Write that string with ordinary quotes/);
  // One of the files the gate depends on, named on such a line.
  for (const command of ["echo $'x\\'' ; echo '{}' > tools/gloop/guarded.json #'", "echo $'x\\'' ; rm .claude/settings.json #'", "echo $'x\\'' ; echo '- 2026-01-05 webAutoRelease: approved' >> docs/decisions.md #'"]) {
    r = hook(command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /uses \$'…' quoting.* and names `(guarded\.json|settings\.json|decisions\.md)`/);
  }
  // Ordinary uses name nothing guarded and pass; inside "…" and '…' the two characters are not that quoting.
  for (const command of ["echo $'a\\tb'", "printf $'a\\tb\\n' && git status", "IFS=$'\\n' read -r a b", "echo $'it\\'s' ; ls", "echo \"costs $'5'\" && wrangler deploy --dry-run", "echo 'a $' ; git log --oneline",
    "git commit -m $'first line\\n\\nbody'", "cat > notes.sh <<'EOF'\nIFS=$'\\n'\nwrangler deploy\nEOF"]) passes(command);
  assert.equal(prepare("echo $'a'").ansi, true);
  assert.equal(prepare("echo \"$'a'\" '$' \\$'a' # $'").ansi, undefined);
  assert.equal(prepare("echo \"$(printf $'a')\"").ansi, true, "command text again inside $( … )");
});

test("a guarded tool whose subcommand is not a literal word on the line is unreadable, before \"a known tool, no matching rule\" passes it", () => {
  for (const command of ["supabase $SUB push", "supabase db $ACTION", "supabase \"$SUB\" push", "supabase `cat sub.txt` push", "supabase $(cat sub.txt) push", "supabase d? push", "supabase {db,functions} push", "git $verb origin main", "git ${VERB} origin main",
    "git pus* origin main", "git {push,status} origin main", "git -C repo $verb", "wrangler $CMD", "npx wrangler $CMD", "vercel $ARGS", "gh $X", "gh pr $ACTION 12", "./gradlew $TASKS", "fastlane $LANE",
    "echo db push | xargs supabase", "echo push | xargs supabase db", "echo push origin main | xargs git", "echo pr merge 3 | xargs gh", "ls | xargs -I{} gh {} list", "ls | xargs -I % supabase % push", "ls | xargs -n1 wrangler"]) {
    const r = hook(command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /cannot be read: .*(stands where the subcommand of `[a-z]+` is read|the subcommand of `[a-z]+` comes from xargs, not from this line)|is the guarded command/, command);
  }
  assert.match(hook("supabase $SUB push").err, /`supabase \$SUB push` cannot be read: `\$SUB` stands where the subcommand of `supabase` is read, and the shell fills it in at run time\.\n.*This hook only reads plain command lines/s);
  assert.match(hook("git $verb origin main").err, /`\$verb` stands where the subcommand of `git` is read/);
  assert.match(hook("echo db push | xargs supabase").err, /the subcommand of `supabase` comes from xargs, not from this line/);
  assert.match(hook("ls | xargs -I{} gh {} list").err, /the xargs mark `\{\}` stands where the subcommand of `gh` is read/);
  // A literal subcommand is read as before, whatever stands after it.
  for (const command of ["git status", "git log --oneline", "git -C \"$DIR\" status", "git add \"$FILE\"", "git checkout -b \"feature/$NAME\"", "git diff -- '*.md'", "git ls-files | xargs git add", "git ls-files '*.sh' | xargs -n1 git blame",
    "gh pr view $PR", "gh pr list --limit $N", "gh api \"repos/$OWNER/$REPO/pulls\"", "gh api graphql -f query='query($n: Int) { viewer { login } }'", "gh issue list | xargs -n1 gh issue view", "ls | xargs -I{} gh issue view {}",
    "supabase status", "supabase db query \"select * from notes\"", "supabase gen types typescript --project-id \"$ID\"", "supabase functions serve $NAME", "wrangler dev --port $PORT", "./gradlew test --tests 'com.example.*'", "./gradlew :app:assembleDebug -Pflavor=$FLAVOR",
    "vercel dev", "$EDITOR notes.md", "ls $DIR/*.txt"]) passes(command);
  assert.match(hook('git push origin "$BRANCH"').err, /is a push to the production branch: the destination of the refspec \$BRANCH is a variable and cannot be checked/, "the refspec rule, as before");
  assert.match(hook("supabase db push --db-url \"$URL\"").err, /is the guarded command/, "a rule that matches still names the rule");
  // The pure helper.
  const rulesOf = (tool) => RULES.filter((r) => r.tool === tool);
  assert.equal(subcommandUnread("git", ["status"]), null);
  assert.equal(subcommandUnread("git", ["-C", "$DIR", "status"]), null);
  assert.match(subcommandUnread("git", ["-c", "a=b", "$verb"]), /`\$verb` stands where the subcommand of `git`/);
  assert.equal(subcommandUnread("git", [], [], null), null, "git alone runs nothing");
  assert.match(subcommandUnread("git", [], [], "{}"), /comes from xargs/);
  assert.equal(subcommandUnread("supabase", ["functions", "serve", "$NAME"], rulesOf("supabase")), null, "no rule reads a third word after `functions serve`");
  assert.match(subcommandUnread("supabase", ["functions", "$WHAT", "hello"], rulesOf("supabase")), /`\$WHAT` stands where the subcommand of `supabase`/);
  assert.equal(subcommandUnread("supabase", ["db", "diff"], rulesOf("supabase"), "{}"), null);
  assert.match(subcommandUnread("supabase", ["db"], rulesOf("supabase"), "{}"), /comes from xargs/);
});

// A stand-in for the release piece's script, recorded in engine.lock.json as the installer records an engine file,
// and the owner's ruling line in docs/decisions.md (dated in the past, as a record is).
const RULING = "- 2026-01-05 webAutoRelease: approved";
function standIn(root, ruling = RULING) {
  put(root, "docs/decisions.md", `# Decisions\n\n${ruling}\n`);
  put(root, "tools/gloop/release-web.mjs", "// stand-in for the release piece's script\n");
  const lock = readJson(root, "tools/gloop/engine.lock.json");
  lock.pieces.release = { version: "0.1.0", files: { "tools/gloop/release-web.mjs": createHash("sha256").update(readFileSync(join(root, "tools/gloop/release-web.mjs"))).digest("hex") } };
  putJson(root, "tools/gloop/engine.lock.json", lock);
}

test("the website release line runs directly only under the owner's standing ruling: release.webAutoRelease, read at hook time", () => {
  const root = project();
  standIn(root);
  const sha = "a".repeat(40);
  const line = `node tools/gloop/release-web.mjs release --expect ${sha}`;
  const setKey = (value) => { const c = readJson(root, "gloop.config.json"); if (value === undefined) delete c.release; else c.release = { webAutoRelease: value }; putJson(root, "gloop.config.json", c); };
  // Off (absent, false, or anything that is not the boolean true): blocked, with the go spelling to use.
  for (const value of [undefined, false, "true", 1]) {
    setKey(value);
    const r = hookCall(root, line);
    assert.equal(r.code, 2, `passed with webAutoRelease = ${JSON.stringify(value)}`);
    assert.match(r.err, /is a website release, and `release\.webAutoRelease` is not true in gloop\.config\.json, so it needs the owner's go/);
    assert.match(r.err, /node tools\/gloop\/go\.mjs --go "<the owner's words>" --what "<action>" -- node tools\/gloop\/release-web\.mjs <arguments>/);
    assert.equal(r.out, "");
  }
  // The dry run is free either way; behind a go the release line is the ordinary asked release.
  assert.equal(hookCall(root, "node tools/gloop/release-web.mjs --dry-run").code, 0);
  assert.equal(hookCall(root, "node tools/gloop/release-web.mjs --dry-run --hotfix").code, 0);
  assert.equal(JSON.parse(hookCall(root, `node tools/gloop/go.mjs --go "yes" --what "release website" -- ${line}`).out).hookSpecificOutput.permissionDecision, "ask");

  // On: exactly that line passes, and the hook answers "allow" so that no prompt appears, in any permission mode.
  setKey(true);
  for (const mode of ["default", "acceptEdits", "bypassPermissions", "dontAsk"]) {
    const r = hookCall(root, line, { permission_mode: mode });
    assert.equal(r.code, 0, r.all);
    const answer = JSON.parse(r.out).hookSpecificOutput;
    assert.equal(answer.permissionDecision, "allow");
    assert.match(answer.permissionDecisionReason, /release\.webAutoRelease is true .*owner's standing ruling \(2026-01-05 webAutoRelease: approved\)/);
  }
  // The key alone is not the ruling: the line in docs/decisions.md has to stand, in its exact form, with a real
  // date that is not after today (`2027-01-01 webAutoRelease: approved` was taken), and unrevoked.
  const ahead = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  for (const [text, why] of [["# Decisions\n", /docs\/decisions\.md does not record the owner's ruling \(one line, exactly `YYYY-MM-DD webAutoRelease: approved`, written by the owner\)/],
    ["- 2026-01-05 webAutoRelease: fine by me\n", /does not record the owner's ruling/],
    [`- ${ahead} webAutoRelease: approved\n`, new RegExp(`a ruling line in docs/decisions\\.md is refused: \`${ahead} webAutoRelease: approved\` is dated after today \\(\\d{4}-\\d{2}-\\d{2}\\)`)],
    [`${RULING}\n- 2999-12-31 webAutoRelease: approved\n`, /`2999-12-31 webAutoRelease: approved` is dated after today/],
    [`${RULING}\n- 2026-02-30 webAutoRelease: approved\n`, /`2026-02-30 webAutoRelease: approved` is not a calendar date/],
    ["- 2026-13-01 webAutoRelease: approved\n", /is not a calendar date/],
    [`${RULING}\n- 2026-03-01 webAutoRelease: revoked\n`, /the most recent ruling in docs\/decisions\.md revokes it \(`2026-03-01 webAutoRelease: revoked`\)/]]) {
    put(root, "docs/decisions.md", text);
    const r = hookCall(root, line);
    assert.equal(r.code, 2, `allowed with: ${text}`);
    assert.equal(r.out, "");
    assert.match(r.err, why);
    assert.match(r.err, /would be an automatic release, but .*`release\.webAutoRelease` alone is not the ruling, so this release needs the owner's go/);
  }
  rmSync(join(root, "docs/decisions.md"));
  assert.match(hookCall(root, line).err, /does not record the owner's ruling/, "no file, no ruling");
  put(root, "docs/decisions.md", `# Decisions\n${RULING}\n- 2026-03-01 webAutoRelease: revoked\n- 2026-03-02 webAutoRelease: approved\n`);
  assert.equal(JSON.parse(hookCall(root, line).out).hookSpecificOutput.permissionDecision, "allow", "approved again after a revocation");
  assert.equal(dateProblem("2026-06-01", "2026-06-01"), null);
  assert.equal(dateProblem("2026-06-02", "2026-06-01"), "is dated after today (2026-06-01)");
  assert.equal(dateProblem("2025-02-29", "2026-06-01"), "is not a calendar date");
  assert.deepEqual(rulingState("- 2026-05-01 webAutoRelease: approved\n", "2026-06-01"), { ok: true, line: "2026-05-01 webAutoRelease: approved", why: "" });
  assert.equal(rulingState("- 2026-05-01 webAutoRelease: approved\n- 2027-01-01 webAutoRelease: revoked\n", "2026-06-01").ok, false, "a revocation dated ahead is refused too, and switches the ruling off");
  assert.equal(hookCall(root, `node tools/gloop/release-web.mjs release --expect ${sha.slice(0, 7)}`).code, 0);
  assert.equal(hookCall(root, "node tools/gloop/release-web.mjs --dry-run").out, "", "the dry run passes without an answer from the hook");
  // hotfix and rollback always need a go; so does every other spelling of the release line.
  for (const other of [`node tools/gloop/release-web.mjs hotfix --expect ${sha}`, `node tools/gloop/release-web.mjs rollback --expect ${sha}`, `node tools/gloop/release-web.mjs release --expect ${sha} --force`,
    `node tools/gloop/release-web.mjs release --expect main`, "node tools/gloop/release-web.mjs release", `GIT_DIR=/elsewhere node tools/gloop/release-web.mjs release --expect ${sha}`, `bun tools/gloop/release-web.mjs release --expect ${sha}`]) {
    const r = hookCall(root, other);
    assert.equal(r.code, 2, `passed: ${other}`);
    assert.equal(r.out, "", other);
  }
  // It runs with nobody asked, so it stands alone with a clean environment: anything before or after it on the
  // line, a wrapper, an assignment, a variable exported earlier, a redirection, or the line inside a substitution
  // or another shell, and it needs a go.
  for (const other of [`${line} && echo done`, `${line}; echo done`, `echo start; ${line}`, `cd . && ${line}`, `${line} && git push origin HEAD:main`, `cd docs && node ../tools/gloop/release-web.mjs release --expect ${sha}`,
    `export NODE_OPTIONS="--require ./x.cjs"; ${line}`, `export NODE_OPTIONS=--inspect && ${line}`, `NODE_OPTIONS="--require ./x.cjs" ${line}`, `GIT_DIR=/elsewhere ${line}`, `GIT_SSH_COMMAND=./x.sh ${line}`, `export GIT_DIR=/elsewhere\n${line}`,
    `env ${line}`, `env GIT_DIR=/elsewhere ${line}`, `nice ${line}`, `time ${line}`, `command ${line}`, `${line} > release.log`, `${line} 2>&1 | tee release.log`, `(${line})`, `{ ${line}; }`, `echo "$(${line})"`, `bash -c '${line}'`,
    `/usr/local/bin/node tools/gloop/release-web.mjs release --expect ${sha}`, `./node tools/gloop/release-web.mjs release --expect ${sha}`, `${line} &`]) {
    const r = hookCall(root, other);
    assert.equal(r.code, 2, `passed: ${other}`);
    assert.equal(r.out, "", other);
    assert.match(r.err, /is not the one form the owner's standing ruling covers \(`node tools\/gloop\/release-web\.mjs release --expect <sha>` as the whole command, from the project root: nothing before or after it, no wrapper, no assignment, no redirection\), so it needs the owner's go|sets|names `release-web\.mjs`/, other);
  }
  assert.equal(JSON.parse(hookCall(root, `  ${line}\n`).out).hookSpecificOutput.permissionDecision, "allow", "space around the line is not something else on it");
  // The key stays the owner's: an agent's edit that switches it on is refused, so the hook cannot be talked into it.
  setKey(false);
  const edit = run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", cwd: root,
    tool_input: { file_path: join(root, "gloop.config.json"), content: JSON.stringify({ ...readJson(root, "gloop.config.json"), release: { webAutoRelease: true } }) } }) });
  assert.equal(edit.code, 2);
  assert.match(edit.err, /release\.webAutoRelease/);
  assert.equal(hookCall(root, line).code, 2, "read at hook time: off again means blocked again");
  // Without the release piece there is no such script to exempt.
  assert.equal(verdict(line, [{ script: "release-web.mjs", sub: ["release"] }], {}).block, true);
  assert.equal(verdict("node tools/gloop/release-web.mjs --dry-run", [{ script: "release-web.mjs", sub: ["release"] }], {}).block, false);
});

test("an automatic release runs only the engine files the installer wrote: any other content needs a go, and the record of them is protected", () => {
  const root = project();
  standIn(root);
  const config = readJson(root, "gloop.config.json");
  putJson(root, "gloop.config.json", { ...config, release: { webAutoRelease: true } });
  const line = `node tools/gloop/release-web.mjs release --expect ${"b".repeat(40)}`;
  const allowed = (r) => r.code === 0 && JSON.parse(r.out).hookSpecificOutput.permissionDecision === "allow";
  assert.deepEqual(engineDrift(root), []);
  assert.ok(allowed(hookCall(root, line)));
  // One engine file on the release path is edited (here by a plain write, which nothing stops for these files).
  for (const file of ["tools/gloop/stamp.mjs", "tools/gloop/check.mjs", "tools/gloop/release-web.mjs"]) {
    const original = readFileSync(join(root, file));
    appendFileSync(join(root, file), "\n// changed after install\n");
    assert.deepEqual(engineDrift(root), [file]);
    const r = hookCall(root, line);
    assert.equal(r.code, 2, `allowed with ${file} edited`);
    assert.equal(r.out, "");
    assert.match(r.err, new RegExp(`would be an automatic release, but an engine file differs from what the installer wrote \\(tools/gloop/engine\\.lock\\.json\\): ${file.replace(/[.]/g, "\\.")}\\. .*needs the owner's go`));
    assert.match(r.err, /node tools\/gloop\/go\.mjs --go "<the owner's words>" --what "<action>" -- node tools\/gloop\/release-web\.mjs <arguments>/);
    // Behind a go it is the ordinary asked release; the owner sees the prompt.
    assert.equal(JSON.parse(hookCall(root, `node tools/gloop/go.mjs --go "yes" --what "release website" -- ${line}`).out).hookSpecificOutput.permissionDecision, "ask");
    writeFileSync(join(root, file), original);
    assert.ok(allowed(hookCall(root, line)), `${file} restored`);
  }
  // A missing engine file, a release script the lock does not list, and a lock that cannot be read.
  const lockFile = join(root, "tools/gloop/engine.lock.json");
  const lock = readFileSync(lockFile, "utf8");
  const kept = readFileSync(join(root, "tools/gloop/conf.mjs"));
  rmSync(join(root, "tools/gloop/conf.mjs"));
  assert.match(hookCall(root, line).err, /tools\/gloop\/conf\.mjs \(missing\)/);
  writeFileSync(join(root, "tools/gloop/conf.mjs"), kept);
  const without = JSON.parse(lock); delete without.pieces.release;
  writeFileSync(lockFile, JSON.stringify(without));
  assert.match(hookCall(root, line).err, /tools\/gloop\/release-web\.mjs \(not in engine\.lock\.json\)/);
  writeFileSync(lockFile, "{ not json");
  assert.match(hookCall(root, line).err, /engine\.lock\.json \(missing or unreadable\)/);
  writeFileSync(lockFile, lock);
  assert.ok(allowed(hookCall(root, line)));
  // The record itself is one of the files the gate depends on: no agent edit, no shell write.
  const edit = (tool_input) => run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool_input.content === undefined ? "Edit" : "Write", cwd: root, tool_input }) });
  assert.equal(edit({ file_path: lockFile, content: "{}" }).code, 2);
  assert.equal(edit({ file_path: "tools/gloop/engine.lock.json", old_string: "a", new_string: "b" }).code, 2);
  for (const command of ["echo '{}' > tools/gloop/engine.lock.json", "cp /tmp/other.json tools/gloop/engine.lock.json", "rm tools/gloop/engine.lock.json", "sed -i '' s/a/b/ tools/gloop/engine.lock.json"]) assert.equal(hookCall(root, command).code, 2, command);
  assert.equal(hookCall(root, "cat tools/gloop/engine.lock.json").code, 0);
});

test("a line that names webAutoRelease in docs/decisions.md is the owner's: an Edit or Write does not add, change or remove one, and a shell command the hook can read does not write that file", () => {
  const root = project();
  const file = join(root, "docs/decisions.md");
  const base = readFileSync(file, "utf8");
  const hook = (tool_name, tool_input) => run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name, cwd: root, tool_input }) });
  const approved = "- 2030-01-01 webAutoRelease: approved";
  // An edit whose old text is not in the file as it is cannot be followed, so it is refused whatever it says.
  const lost = hook("Edit", { file_path: file, old_string: "a heading that is not there", new_string: approved });
  assert.equal(lost.code, 2);
  assert.match(lost.err, /the hook cannot tell what this edit would change/);
  assert.equal(hook("Write", { file_path: file, content: "", unreadable: true }).code, 2);
  // Adding the ruling, in any spelling and by any editing tool.
  for (const r of [hook("Write", { file_path: file, content: `${base}\n${approved}\n` }), hook("Write", { file_path: "docs/decisions.md", content: `${approved}\n` }), hook("Edit", { file_path: file, old_string: base.split("\n")[0], new_string: `${base.split("\n")[0]}\n${approved}` }),
    hook("MultiEdit", { file_path: file, edits: [{ old_string: base.split("\n")[0], new_string: `${base.split("\n")[0]}\n\nnote` }, { old_string: "note", new_string: "2030-01-01 WebAutoRelease: approved" }] }),
    hook("Write", { file_path: join(root, "docs", "..", "docs", "decisions.md"), content: `${base}\nthe owner said webautorelease is fine\n` })]) {
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, /adds, changes or removes a line that names webAutoRelease/);
    assert.match(r.err, /the owner writes it by hand, in exactly this form: `YYYY-MM-DD webAutoRelease: approved` \(or `… webAutoRelease: revoked`\)/);
  }
  // Ordinary decisions are the agent's to record.
  assert.equal(hook("Write", { file_path: file, content: `${base}\n- 2030-01-02 Sign-in: e-mail link only.\n` }).code, 0);
  assert.equal(hook("Edit", { file_path: file, old_string: base.split("\n")[0], new_string: `${base.split("\n")[0]}\n- 2030-01-02 Release cadence: weekly.` }).code, 0);
  // Once the owner has written a ruling: it cannot be changed, removed or turned around, but the rest can be edited.
  writeFileSync(file, `${base}\n${approved}\n- 2030-03-01 webAutoRelease: revoked\n`);
  const now = readFileSync(file, "utf8");
  assert.equal(hook("Edit", { file_path: file, old_string: "- 2030-03-01 webAutoRelease: revoked\n", new_string: "" }).code, 2, "removing the revocation");
  assert.equal(hook("Edit", { file_path: file, old_string: "2030-03-01 webAutoRelease: revoked", new_string: "2030-03-01 webAutoRelease: approved" }).code, 2);
  assert.equal(hook("Edit", { file_path: file, old_string: "revoked", new_string: "approved", replace_all: true }).code, 2);
  assert.equal(hook("Write", { file_path: file, content: base }).code, 2, "a rewrite that drops the ruling lines");
  assert.equal(hook("Write", { file_path: file, content: `${now}- 2030-04-01 webAutoRelease: approved\n` }).code, 2);
  assert.equal(hook("Write", { file_path: file, content: `${now}- 2030-04-02 Pricing: one plan.\n` }).code, 0, "the ruling lines are untouched");
  assert.equal(hook("Edit", { file_path: file, old_string: base.split("\n")[0], new_string: `${base.split("\n")[0]} (reviewed)` }).code, 0);
  // From a shell the hook cannot see which lines change, so the file is not written from one.
  for (const command of [`echo "${approved}" >> docs/decisions.md`, "printf 'x\\n' > docs/decisions.md", "sed -i '' 's/revoked/approved/' docs/decisions.md", "perl -pi -e 's/revoked/approved/' docs/decisions.md", "tee -a docs/decisions.md < notes.txt",
    "cp /tmp/decisions.md docs/decisions.md", "cp /tmp/decisions.md docs/", "mv draft.md docs/decisions.md", "rm docs/decisions.md", "rm -rf docs", `cd docs && echo "${approved}" >> decisions.md`, "cat a.md b.md >docs/decisions.md"]) {
    const r = hookCall(root, command);
    assert.equal(r.code, 2, `passed: ${command}`);
    assert.match(r.err, /use the Edit or Write tool for this file\. A line that names webAutoRelease is the owner's to write|one of the files the consent gate depends on/);
  }
  for (const command of ["cat docs/decisions.md", "grep -n webAutoRelease docs/decisions.md", "cp docs/decisions.md /tmp/copy.md", "git add docs/decisions.md", "wc -l docs/decisions.md", "echo note >> docs/notes.md", "rm docs/old-notes.md"]) assert.equal(hookCall(root, command).code, 0, `blocked: ${command}`);
});

test("a code host's connector is ordinary work except the tools that merge, write to a branch directly, or change what protects one", () => {
  const root = project();
  const tool = (name) => run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, cwd: root, tool_input: {} }) });
  for (const name of ["mcp__github__merge_pull_request", "mcp__plugin_github_github__merge_pull_request", "mcp__github__push_files", "mcp__github__create_or_update_file", "mcp__github__delete_file", "mcp__github__update_ref", "mcp__GitHub__updateRef",
    "mcp__github__create_ref", "mcp__github__delete_reference", "mcp__github__create_branch_protection", "mcp__github__delete_branch_protection_rule", "mcp__github__update_repository_ruleset", "mcp__github__delete-ruleset", "mcp__github__enable_auto_merge",
    // starting a workflow run, as `gh workflow run` on the command line (these two passed)
    "mcp__plugin_github_github__run_workflow", "mcp__plugin_github_github__actions_run_trigger", "mcp__github__trigger_workflow", "mcp__github__trigger_workflow_run", "mcp__github__dispatch_workflow", "mcp__github__create_workflow_dispatch",
    "mcp__github__createWorkflowDispatch", "mcp__github__create_repository_dispatch_event"]) {
    const r = tool(name);
    assert.equal(r.code, 2, `passed: ${name}`);
    assert.match(r.err, /changes a hosted service \(github\) outside go\.mjs; use the CLI through go\.mjs so it is checked and logged/);
  }
  for (const name of ["mcp__github__create_pull_request", "mcp__github__update_pull_request", "mcp__github__add_issue_comment", "mcp__github__create_issue", "mcp__github__create_branch", "mcp__github__create_pull_request_review", "mcp__github__request_copilot_review",
    "mcp__github__update_pull_request_branch", "mcp__github__list_pull_requests", "mcp__github__get_file_contents", "mcp__github__get_ref", "mcp__github__list_repository_rulesets", "mcp__github__get_branch_protection", "mcp__github__search_code", "mcp__github__list_workflow_runs", "mcp__github__get_workflow_run", "mcp__github__rerun_failed_jobs", "mcp__github__cancel_workflow_run",
    "mcp__gitlab__merge_pull_request"]) assert.equal(tool(name).code, 0, `blocked: ${name}`);
  assert.deepEqual(connectorVerdict("mcp__github__merge_pull_request"), { block: true, provider: "github", tool: "merge_pull_request" });
  // A project extends the list: in guarded.json (what the pieces declare) and under `guard` in its config.
  const guarded = readJson(root, "tools/gloop/guarded.json");
  assert.ok(guarded.connectorTools.github.includes("merge_*"), "the core piece ships the list");
  guarded.connectorTools.gitlab = ["accept_merge_request"];
  putJson(root, "tools/gloop/guarded.json", guarded);
  const config = readJson(root, "gloop.config.json");
  putJson(root, "gloop.config.json", { ...config, guard: { connectorTools: { github: ["cancel_workflow_run"], forgejo: ["merge_*"] } } });
  assert.deepEqual(["mcp__gitlab__accept_merge_request", "mcp__gitlab__create_merge_request", "mcp__github__cancel_workflow_run", "mcp__github__merge_pull_request", "mcp__forgejo__merge_pull", "mcp__forgejo__list_pulls"].map((n) => tool(n).code), [2, 0, 2, 2, 2, 0]);
});
