#!/usr/bin/env node
// gloop-engine ledger@0.1.0 — do not edit here; fix it in the gloop skill
// The one way a function or a Worker is deployed, and the one way it is rolled back.
//   node tools/gloop/go.mjs --go "<owner's words>" --what "deploy function <name>" [--rollout ops/rollouts/<file>] -- node tools/gloop/backend-deploy.mjs fn <name>
//   … -- node tools/gloop/backend-deploy.mjs worker <name>
//   … -- node tools/gloop/backend-deploy.mjs fn <name> --at <rev>     deploy the source as it was at <rev> (the rollback)
//   node tools/gloop/backend-deploy.mjs fn|worker <name> [--at <rev>] --dry-run     every check, prints the command, deploys nothing
// What it adds to the bare CLI:
//   - refuses unless go.mjs started exactly this command (exit 3): core's verifyGo;
//   - deploys only source that is committed and on the remote: without --at, HEAD must be in a branch of the
//     release remote and the function's or Worker's directories must have no uncommitted file. So what runs in
//     production is always a commit someone else can see, and the ledger can name it;
//   - function: `supabase functions deploy <name> --project-ref <ref> --workdir <backend dir> --use-api`. The ref
//     comes from gloop.local.json (supabaseProjectRef), never from the command line; --workdir is the directory
//     that holds supabase/ (the repo is not linked, so the CLI must be told); --use-api bundles on the server, so
//     no Docker is needed. Whether a function checks the caller's JWT is decided by `verify_jwt` in
//     supabase/config.toml, which is in the repo and reviewed; this script never passes --no-verify-jwt;
//   - Worker: `wrangler deploy` in the Worker's directory;
//   - --at <rev>: checks out <rev> in a temporary detached worktree, deploys from there and removes it. The
//     checkout you work in is not touched. After a rollback the ledger is NOT written: `ledger.mjs --check` stays
//     red until the fix is deployed, which is the truth.
// Exit: the CLI's exit code · 1 refused · 2 usage · 3 not started by go.mjs.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, loadLocal, parseArgs, repoRoot, tryGit, verifyGo } from "./lib.mjs";

const USAGE = "usage (through go.mjs): node tools/gloop/backend-deploy.mjs fn|worker <name> [--at <rev>] [--dry-run]";
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const REF = /^[a-z0-9]{10,40}$/;

/** Pure: what to run and where. → { program, args, cwd (relative to the checkout), dirs:[paths that must be clean] } or throws. */
export function plan({ kind, name, config = {}, local = {} }) {
  if (!["fn", "worker"].includes(kind)) throw new Error(`unknown kind: ${kind ?? "(none)"} (fn or worker)`);
  if (!NAME.test(name ?? "")) throw new Error(`not a ${kind === "fn" ? "function" : "Worker"} name: ${name ?? "(none)"}`);
  const backend = config.backend || {};
  if (kind === "worker") {
    const dir = posix.join(backend.workersDir ?? "backend/workers", name);
    return { program: "wrangler", args: ["deploy"], cwd: dir, dirs: [dir], source: posix.join(dir, "wrangler.toml") };
  }
  const fnDir = (backend.functionsDir ?? "backend/supabase/functions").replace(/\/+$/, "");
  if (!/(^|\/)supabase\/functions$/.test(fnDir)) throw new Error(`backend.functionsDir is ${fnDir}: the supabase CLI only deploys from a directory named supabase/functions`);
  const workdir = posix.dirname(posix.dirname(fnDir)) || ".";
  const ref = local.supabaseProjectRef;
  if (typeof ref !== "string" || !REF.test(ref)) throw new Error("gloop.local.json: supabaseProjectRef is missing or is not a project ref (owner step in docs/setup.md); it is never passed on the command line");
  return {
    program: "supabase", args: ["functions", "deploy", name, "--project-ref", ref, "--workdir", workdir, "--use-api"], cwd: ".",
    dirs: [posix.dirname(fnDir)], source: posix.join(fnDir, name, "index.ts"),
  };
}

function main(argv) {
  const o = parseArgs(argv, { "--at": "value", "--dry-run": "bool" }, USAGE);
  if (o._.length !== 2) { console.error(USAGE); return 2; }
  const [kind, name] = o._;
  const root = repoRoot();
  const say = (t) => console.error(`backend-deploy: ${t}`);
  let p;
  try { p = plan({ kind, name, config: loadConfig(root), local: loadLocal(root) }); }
  catch (e) { say(e.message); return /unknown kind|not a .* name/.test(e.message) ? 2 : 1; }
  const config = loadConfig(root);
  const remote = (config.release && config.release.remote) || "origin";
  const rev = tryGit(["rev-parse", "--verify", "-q", `${o.at || "HEAD"}^{commit}`], { cwd: root });
  if (!rev.ok) { say(`cannot resolve ${o.at || "HEAD"}`); return 1; }
  const commit = rev.out.trim();
  const short = commit.slice(0, 8);
  const onRemote = tryGit(["branch", "-r", "--contains", commit, "--list", `${remote}/*`], { cwd: root });
  if (!onRemote.ok || !onRemote.out.trim()) { say(`NOT RUN. ${short} is in no branch of ${remote}: push it first (then \`git fetch\`). Production never runs a commit that exists only on this machine.`); return 1; }
  if (!tryGit(["cat-file", "-e", `${commit}:${p.source}`], { cwd: root }).ok) { say(`NOT RUN. ${p.source} does not exist at ${short}`); return 1; }
  if (!o.at) {
    const st = spawnSync("git", ["-C", root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...p.dirs], { encoding: "utf8" });
    const dirty = st.status === 0 ? st.stdout.split("\0").filter((r) => r.length > 3).map((r) => r.slice(3)) : ["(git status failed)"];
    if (dirty.length) { say(`NOT RUN. Uncommitted or untracked files under ${p.dirs.join(", ")}: ${dirty.slice(0, 5).join(", ")}. What is deployed must be a commit.`); return 1; }
  }
  const refAt = p.args.indexOf("--project-ref") + 1;   // the ref is not a secret, but it is an account fact: not printed
  const shown = `${p.program} ${p.args.map((a, i) => (refAt > 0 && i === refAt ? "<ref>" : a)).join(" ")}`;
  if (o.dryRun) { console.log(`would deploy ${kind} ${name} from ${short}${o.at ? " (a temporary worktree)" : ""}: ${shown}   (in ${p.cwd})\n(--dry-run: nothing deployed)`); return 0; }
  const go = verifyGo(root, { script: "backend-deploy.mjs", args: argv });
  if (!go.ok) {
    say(`NOT RUN (${go.why}). A deploy changes production and needs the owner's go:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "${o.at ? "roll back" : "deploy"} ${kind === "fn" ? "function" : "Worker"} ${name}${o.at ? ` to ${short}` : ""}" -- node tools/gloop/backend-deploy.mjs ${argv.join(" ")}`);
    return 3;
  }
  let dir = root, temp = null;
  if (o.at) {
    temp = join(realpathSync(mkdtempSync(join(tmpdir(), "gloop-deploy-"))), "src");
    const w = tryGit(["worktree", "add", "-q", "--detach", temp, commit], { cwd: root });
    if (!w.ok) { say(`cannot check out ${short} into a temporary worktree: ${(w.err || "").trim().split("\n").at(-1)}`); rmSync(dirname(temp), { recursive: true, force: true }); return 1; }
    dir = temp;
  }
  try {
    console.error(`backend-deploy: ${kind} ${name} from ${short}: ${shown}`);
    let r = spawnSync(p.program, p.args, { cwd: join(dir, p.cwd), stdio: "inherit" });
    if (r.error && r.error.code === "ENOENT") r = spawnSync("npx", ["--no-install", p.program, ...p.args], { cwd: join(dir, p.cwd), stdio: "inherit" });
    if (r.error) { say(`could not start ${p.program}: ${r.error.message} (node tools/gloop/doctor.mjs lists the tools each piece needs)`); return 127; }
    const exit = r.status ?? 1;
    if (exit !== 0) { say(`the CLI exited ${exit}. Whether production changed is not known from here: run the read-only checks before anything else (bash tools/gloop/fn-live-diff.sh ${kind === "fn" ? name : ""}).`); return exit; }
    if (o.at) say(`rolled ${kind} ${name} back to ${short}. Do NOT write the ledger: \`node tools/gloop/ledger.mjs --check\` now reports ${kind}:${name} as changed and not deployed, and stays red until the fix is deployed. Verify: ${kind === "fn" ? "its health endpoint" : "its health route"}.`);
    else say(`deployed. Verify (${kind === "fn" ? `health endpoint; bash tools/gloop/fn-live-diff.sh ${name}` : "its health route"}), then record: node tools/gloop/ledger.mjs --write ${kind}:${name} [--rollout <file>]   and commit ops/backend-deployed.json`);
    return 0;
  } finally {
    if (temp) { tryGit(["worktree", "remove", "--force", temp], { cwd: root }); rmSync(dirname(temp), { recursive: true, force: true }); tryGit(["worktree", "prune"], { cwd: root }); }
  }
}

const isMain = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`backend-deploy: ${e.message}`); process.exit(1); }
}
