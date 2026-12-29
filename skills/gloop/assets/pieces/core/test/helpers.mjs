// Shared by the core self-tests: builds a real project in a temp directory with the installer.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
export const INSTALLER = join(SKILL, "scripts", "gloop.mjs");
const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

export function tempDir(prefix = "gloop-test-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}
// Every test gets its own lock directory so nothing touches the machine-wide one.
export const LOCKS = tempDir("gloop-locks-");
export const ENV = { ...process.env, GLOOP_MIN_FREE_GB: "1", GLOOP_LOCK_DIR: LOCKS, GLOOP_WATCH_POLL: "1", GLOOP_LOCK_POLL: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
delete ENV.GLOOP_HELD_LOCKS; delete ENV.GLOOP_ROOT; delete ENV.GLOOP_SLUG; delete ENV.NODE_TEST_CONTEXT; delete ENV.GLOOP_GO_ID; delete ENV.GLOOP_GO_KEY;

export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: ENV, ...opts });
  return { code: r.status, out: r.stdout || "", err: r.stderr || "", all: `${r.stdout || ""}${r.stderr || ""}` };
}
export const sh = (root, script, env = {}) => run("bash", ["-c", script], { cwd: root, env: { ...ENV, ...env } });
// A Bash tool call as the guard hook receives it. → {code, out, err}; out holds the hook's JSON answer, if any.
export const hookCall = (root, command, more = {}) => run("node", [join(root, "tools", "gloop", "guard.mjs")], { cwd: root, env: ENV, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: root, permission_mode: "default", tool_input: { command }, ...more }) });
const quote = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, "'\\''")}'`);
// The go line for these arguments, as an agent would type it.
export const goLine = (args) => `node tools/gloop/go.mjs ${args.map(quote).join(" ")}`;
// Runs an engine script. A `go.mjs --go …` call is first shown to the hook, as the harness would, so it has its ticket.
export const node = (root, script, args = [], env = {}) => {
  if (script === "go.mjs" && args[0] === "--go") hookCall(root, goLine(args));
  return run("node", [join(root, "tools", "gloop", script), ...args], { cwd: root, env: { ...ENV, ...env } });
};
export const git = (root, ...args) => { const r = run("git", args, { cwd: root }); if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err}`); return r.out.trim(); };

export function project(slug = "acme") {
  const root = tempDir();
  const r = run("node", [INSTALLER, "init", "--name", "Acme", "--slug", slug], { cwd: root });
  if (r.code !== 0) throw new Error(`init failed: ${r.all}`);
  return root;
}
export const commitAll = (root, message) => { git(root, "add", "-A"); git(root, "commit", "-q", "-m", message); };
export const readJson = (root, rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
export function put(root, rel, text) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); }
export const putJson = (root, rel, value) => put(root, rel, `${JSON.stringify(value, null, 2)}\n`);
// Replace the project's gates with test gates. Each value is {cmd, …}; level defaults to fast.
export function setGates(root, gates, extra = {}) {
  const doc = { gates: {}, paths: [{ match: "docs/**", gates: [] }, { match: "ops/**", gates: [] }], always: [], unknown: "all", ...extra };
  for (const [name, g] of Object.entries(gates)) doc.gates[name] = { level: "fast", ...g };
  putJson(root, "gates.json", doc);
}
export const count = (root, rel) => { try { return readFileSync(join(root, rel), "utf8").split("\n").filter(Boolean).length; } catch { return 0; } };
