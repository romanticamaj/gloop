#!/usr/bin/env node
// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// The procedure for moving the production branch. It is a procedure, not a lock: what keeps another tool from
// moving the branch is protection on the remote and the permission prompt, not this file.
//   node tools/gloop/go.mjs --go "<owner's words>" --what "release website <sha>" -- node tools/gloop/release-web.mjs release --expect <sha>
//   … -- node tools/gloop/release-web.mjs hotfix --expect <sha>      release HEAD of a hotfix branch cut from production
//   … -- node tools/gloop/release-web.mjs rollback --expect <sha>    move production BACK to a commit that was live before
//   node tools/gloop/release-web.mjs --dry-run [--hotfix]            every check, no fetch, no push; prints the exact command
// The first word says what is done, and it is the first word so that the settings ask rules and the guard can tell
// an acting form from the dry run. --expect <sha> (the full id, or a short one that names one commit) is the commit
// production will point at afterwards. It is part of the command the owner approves: the go covers it, the
// permission prompt shows it, and the script refuses unless it is exactly the commit it is about to push.
// What it does, in order, and refuses (nothing pushed) when any step fails:
//   1. fetches the release remote (release.remote, default origin), so "pushed" is judged against the remote as it is now;
//   2. builds the release summary for HEAD: release-check (remote, pushed, integration, clean tree, stamp for exactly
//      this tree, ledger, fix rule) plus open owner steps and the recorded production address. Any blocker stops it;
//   3. HEAD must be the commit named by --expect (a commit that arrived after the owner said yes is not released);
//   4. consent. Default: it must have been started by go.mjs for exactly this command (exit 3 otherwise).
//      Only when `release.webAutoRelease` is true in gloop.config.json (off by default; the owner sets that
//      key by hand: `gloop.mjs set` refuses it and the guard refuses an Edit or Write that changes it) AND the
//      most recent ruling line in docs/decisions.md is exactly `YYYY-MM-DD webAutoRelease: approved`, with a real
//      date that is not after today, AND the engine files are the ones the installer wrote AND
//      this is `release` (not hotfix, not rollback) of a product whose backend is tracked by the ledger, it needs
//      no go: the checks above are the consent the owner agreed to. The guard hook then lets the direct line
//      `node tools/gloop/release-web.mjs release --expect <sha>` through without a prompt;
//   5. pushes `<sha>:refs/heads/<production>` itself (the full ref name also works when the branch does not exist
//      yet). Never forced; a rejected push means production has commits the integration branch lacks.
// rollback always needs a go, skips the release checks (the commit was released before: it must be an ancestor of
// the current production head) and pushes with --force-with-lease pinned to the head it replaces.
// A release that ran without a go is recorded in ops/go-log.jsonl as an `auto` line that quotes the ruling (it
// has no `go` field and can never stand in for one).
// Exit: 0 pushed (or dry run clean) · 1 refused or the push failed · 2 usage · 3 needs the owner's go.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, verifyGo } from "./lib.mjs";
import { engineDrift } from "./guard.mjs";
import { isMain, loadProject, git, resolveCommit, isAncestor, short, lines, requestHint } from "./release-lib.mjs";
import { build, format } from "./release-summary.mjs";

const USAGE = `usage: node tools/gloop/release-web.mjs release|hotfix|rollback --expect <sha>
       node tools/gloop/release-web.mjs --dry-run [--hotfix]
--expect names the commit production will point at afterwards (7 to 40 hex characters).
The acting forms run through: node tools/gloop/go.mjs --go "<owner's words>" --what "<action>" -- node tools/gloop/release-web.mjs …
Only \`release\` runs directly, and only under the owner's standing ruling (release.webAutoRelease set by hand, and the line "YYYY-MM-DD webAutoRelease: approved" in docs/decisions.md, dated today or earlier).`;
export const MODES = ["release", "hotfix", "rollback"];

/** Pure: → { mode, expect, dryRun, hotfix } or throws a usage message. The mode is the first word, always. */
export function parseCommand(argv) {
  const usage = (m) => Object.assign(new Error(m), { usage: true });
  if (argv[0] === "--dry-run") {
    const rest = argv.slice(1);
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--hotfix")) throw usage("--dry-run takes only --hotfix");
    return { mode: rest.length ? "hotfix" : "release", expect: null, dryRun: true, hotfix: rest.length === 1 };
  }
  if (!MODES.includes(argv[0])) throw usage(argv.length ? `the first word says what is done (release, hotfix or rollback), got: ${argv[0]}` : "nothing to do without a mode");
  if (argv.length !== 3 || argv[1] !== "--expect") throw usage(`${argv[0]} takes exactly: --expect <sha>`);
  if (!/^[0-9a-f]{7,40}$/.test(argv[2])) throw usage("--expect takes a commit id of 7 to 40 hex characters, not a branch or a tag (a name can move after the owner said yes)");
  return { mode: argv[0], expect: argv[2], dryRun: false, hotfix: argv[0] === "hotfix" };
}
/** The exact command for one mode and commit, as the owner will see it in the prompt. */
export const commandFor = (mode, sha) => `node tools/gloop/release-web.mjs ${mode} --expect ${sha}`;

/** Pure: the push that moves production. → argv for git */
export function pushArgv({ remote, sha, production, replace = null }) {
  const ref = `refs/heads/${production}`;
  return replace ? ["push", `--force-with-lease=${ref}:${replace}`, remote, `${sha}:${ref}`] : ["push", remote, `${sha}:${ref}`];
}

function main(argv) {
  let o;
  try { o = parseCommand(argv); } catch (e) { if (!e.usage) throw e; console.error(`release-web: ${e.message}\n${USAGE}`); return 2; }
  const root = repoRoot();
  const { rel, branches } = loadProject(root);
  const remote = rel.remote, production = branches.production;
  const say = (t) => console.error(`release-web: ${t}`);
  const needGo = (why, what, sha) => {
    const g = verifyGo(root, { script: "release-web.mjs", args: argv });
    if (g.ok) return true;
    say(`NOT RUN (${g.why}). ${why}\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "${what} ${short(sha)}" -- ${commandFor(o.mode, sha)}`);
    return false;
  };
  // No remote: nothing can go out, but the summary below still runs and lists it with every other blocker.
  const hasRemote = lines(git(root, ["remote"], { allowFail: true })).includes(remote);
  if (!hasRemote && o.mode === "rollback") { say(`this repository has no remote named ${remote}; there is nothing to roll back (owner step git-remote)`); return 1; }
  if (hasRemote && !o.dryRun) {
    const f = spawnSync("git", ["-C", root, "fetch", "-q", remote], { encoding: "utf8" });
    if (f.status !== 0) { say(`git fetch ${remote} failed, so what is pushed cannot be known: ${(f.stderr || "").trim().split("\n").at(-1)}`); return 1; }
  }
  const live = resolveCommit(root, `refs/remotes/${remote}/${production}`);
  // --expect is resolved once, here; everything below compares full ids.
  const expected = o.expect ? resolveCommit(root, o.expect) : null;
  if (o.expect && !expected) { say(`--expect ${o.expect} names no commit in this repository, or more than one (give more characters)`); return 1; }

  if (o.mode === "rollback") {
    const target = expected;
    if (!live) { say(`${remote}/${production} does not exist: nothing is released, so nothing can be rolled back`); return 1; }
    if (target === live) { say(`${remote}/${production} is already at ${short(target)}`); return 1; }
    if (!isAncestor(root, target, live)) { say(`${short(target)} is not an ancestor of ${remote}/${production} (${short(live)}): a rollback goes to a commit that was live before, never sideways`); return 1; }
    if (!needGo("A rollback always needs the owner's go:", "roll the website back to", target)) return 3;
    say(`rolling ${remote}/${production} back from ${short(live)} to ${short(target)} (force-with-lease pinned to ${short(live)})`);
    const r = spawnSync("git", ["-C", root, ...pushArgv({ remote, sha: target, production, replace: live })], { stdio: "inherit" });
    if (r.status !== 0) { say("the push failed; production was not moved (someone else moved it meanwhile, or the remote refuses force pushes: then use the host's promote-previous-deployment instead)"); return 1; }
    say(`production is at ${short(target)}. The integration branch still contains ${short(live)}: revert or fix it there before the next release, or the next release puts it back.`);
    return 0;
  }

  const s = build(root, { target: "web", hotfix: o.hotfix });
  console.error(format(s));
  if (s.blockers.length) {
    say(`${o.dryRun ? "dry run: " : ""}NOT RUN. The summary above has ${s.blockers.length} blocker(s); ${remote}/${production} was not moved.${o.dryRun ? "" : requestHint(root, "release-web", `${s.blockers.length} blocker(s) in the release summary`)}`);
    return 1;
  }
  // An automatic release runs these scripts with nobody asked, so it runs only when they are the files the
  // installer wrote. The guard hook checks the same; this is for where the hook is not running.
  const drift = s.auto.auto ? engineDrift(root) : [];
  const auto = s.auto.auto && drift.length === 0;
  const why = drift.length ? `release.webAutoRelease does not apply: ${drift.length === 1 ? "an engine file differs" : `${drift.length} engine files differ`} from tools/gloop/engine.lock.json (${drift.slice(0, 6).join(", ")}${drift.length > 6 ? ", …" : ""}); \`gloop.mjs upgrade\` puts them back` : s.auto.why;
  if (o.dryRun) {
    say(`dry run: would push ${short(s.head)} to ${remote} refs/heads/${production}. ${auto ? `No go needed: ${why}.` : `Needs the owner's go (${why}).`}\n  ${commandFor(o.mode, s.head)}`);
    return 0;
  }
  // What is pushed is what was named when the owner said yes: a commit that arrived since then is not released.
  if (expected !== s.head) {
    say(`NOT RUN. --expect names ${short(expected)}, but the commit that was checked and would be pushed is ${short(s.head)}. The go was given for another commit: show the owner the summary for ${short(s.head)} and ask again.`);
    return 1;
  }
  if (!auto && !needGo(`A website release needs the owner's go (${why}):`, o.hotfix ? "hotfix website" : "release website", s.head)) return 3;

  say(`pushing ${short(s.head)} to ${remote} refs/heads/${production}${live ? ` (was ${short(live)})` : " (first release: the branch is created)"}`);
  const r = spawnSync("git", ["-C", root, ...pushArgv({ remote, sha: s.head, production })], { stdio: "inherit" });
  const exit = r.status ?? 1;
  if (auto) {
    try {
      mkdirSync(join(root, "ops"), { recursive: true });
      appendFileSync(join(root, "ops", "go-log.jsonl"), `${JSON.stringify({ id: `auto-${Date.now().toString(36)}`, at: new Date().toISOString(), what: `release website ${short(s.head)}`, auto: "release.webAutoRelease", ruling: s.auto.ruling || null, cmd: ["node", "tools/gloop/release-web.mjs", ...argv], exit })}\n`);
    } catch (e) { say(`could not write ops/go-log.jsonl: ${e.message}`); }
  }
  if (exit !== 0) {
    say(`the push failed; production was not moved. A rejected push means ${remote}/${production} has commits this commit lacks (a hotfix that was not merged back): merge it into the integration branch and start again. Never force.`);
    return 1;
  }
  say(`released ${short(s.head)}. Now verify, then record:`);
  // --configured reads web.url and the production branch from the project (and always asks origin).
  console.error(`  node tools/gloop/prod-check.mjs ${remote === "origin" ? "--configured" : `${s.url} --remote ${remote}`} --expect ${s.head} --wait 300`);
  console.error(`  node tools/gloop/version.mjs tag --target web --gates ${s.level}${live ? ` --base ${short(live)}` : ""}`);
  return 0;
}

if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`release-web: ${e.message}`); process.exit(1); }
}
