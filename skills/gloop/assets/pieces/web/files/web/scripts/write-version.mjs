// gloop-engine web@0.1.0 — do not edit here; fix it in the gloop skill
// Writes public/version.json = {commit, built_at, tree, dirty, source}: the fingerprint the post-deploy check
// compares with the production branch head. `npm run build` and `npm run dev` both run it first, so no build
// mode skips it.
//   commit  the host's commit variable when there is one, else `git rev-parse HEAD`
//   tree    hash of exactly what is on disk (tracked and untracked, minus ignored), the same hash check stamps use
//   dirty   true when the files on disk differ from the commit
//   source  where the identity comes from:
//           "git"      a git checkout answered. prod-check then wants dirty false and the commit's tree.
//           "env"      no checkout (an image build, an upload without .git): the commit is the build
//                      environment's word alone, tree and dirty are null. prod-check can verify the commit only.
//           "unknown"  neither: commit is "unknown" and the production check fails closed.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const COMMIT_ENV = ["VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA", "WORKERS_CI_COMMIT_SHA", "GITHUB_SHA", "COMMIT_SHA"];

export function buildIdentity(webDir, env = process.env, now = new Date()) {
  const git = (args, extraEnv) => execFileSync("git", args, { cwd: webDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...env, ...extraEnv } }).trim();
  const attempt = (fn) => { try { return fn() || "unknown"; } catch { return "unknown"; } };
  const fromEnv = COMMIT_ENV.map((k) => env[k]).find((v) => /^[0-9a-f]{40}$/.test(v || ""));
  const checkout = attempt(() => git(["rev-parse", "--show-toplevel"])) !== "unknown";
  if (!checkout) {
    // Nothing on disk can be compared with a commit. Say so instead of guessing: null is "not known", never "clean".
    if (fromEnv) return { commit: fromEnv, built_at: now.toISOString(), tree: null, dirty: null, source: "env" };
    return { commit: "unknown", built_at: now.toISOString(), tree: "unknown", dirty: null, source: "unknown" };
  }
  const commit = fromEnv || attempt(() => git(["rev-parse", "HEAD"]));
  const tree = attempt(() => {
    const root = git(["rev-parse", "--show-toplevel"]);
    const dir = mkdtempSync(join(tmpdir(), "version-index-"));
    try {
      // An empty temporary index: every file is hashed from its content, the same way check.mjs computes a stamp's tree.
      const index = join(dir, "index");
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore", env: { ...env, GIT_INDEX_FILE: index } });
      return execFileSync("git", ["write-tree"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...env, GIT_INDEX_FILE: index } }).trim();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const headTree = attempt(() => git(["rev-parse", "HEAD^{tree}"]));
  return { commit, built_at: now.toISOString(), tree, dirty: tree === "unknown" || headTree === "unknown" ? null : tree !== headTree, source: "git" };
}

export function writeVersion(webDir, env = process.env) {
  const identity = buildIdentity(webDir, env);
  mkdirSync(join(webDir, "public"), { recursive: true });
  writeFileSync(join(webDir, "public", "version.json"), `${JSON.stringify(identity)}\n`);
  return identity;
}

// Run as a script (not imported). realpath: the project may sit behind a symlink.
const invoked = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : "";
if (import.meta.url === invoked) {
  if (process.argv.length > 2) { console.error(`write-version: unknown argument: ${process.argv[2]}`); process.exit(2); }
  const v = writeVersion(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  console.log(`version.json: commit ${v.commit.slice(0, 12)} ${v.source === "env" ? "from the build environment; no git checkout, so no tree" : `tree ${v.tree.slice(0, 12)}${v.dirty ? " (dirty)" : ""}`}`);
}
