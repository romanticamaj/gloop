#!/usr/bin/env node
// gloop-engine
// Consent gate for every deploy, upload, production push, secret change and paid action.
//   node tools/gloop/go.mjs --go "<the owner's words>" --what "<action>" [--cwd <dir>] [--rollout ops/rollouts/<file>] -- <cmd…>
// The consent itself is the permission prompt. When this line is the command of a Bash tool call, the guard hook
// answers "ask" and .claude/settings.json has an ask rule for `node tools/gloop/go.mjs --go …`, so the
// harness asks the owner. That is why --go must be the FIRST argument. The --go text is the record of what
// the owner said; it is committed with the log, so no secret and no personal detail goes into it.
// A go line that was not itself the tool call (a line inside a script file, a gate, `npm run`) was never shown
// to anyone: the hook leaves a one-use ticket for the line it saw, and without that ticket this script refuses
// (exit 3) unless a person runs it in a terminal.
// Without --go it prints what would run and exits 3; nothing runs and nothing is asked.
// With --go it appends a start entry {id, at, pid, what, go, cmd, sums} to ops/go-log.jsonl, runs the command with
// GLOOP_GO_ID=<id> and GLOOP_GO_KEY=<a key that is never written down>, then appends the result entry
// (same id, with `exit`), and one line to the rollout file.
// One go, one action: the command is one program with plain arguments. A shell (`sh -c`, `bash -lc`), `eval`,
// inline code (`node -e`, `python -c`), `xargs` and `find -exec` are refused; use --cwd instead of `cd … &&`.
// What reaches the log: the program, its subcommand words, plain positional words and the values of a short
// list of harmless flags. Every other value is written as ***. A secret value on the command line is refused
// outright, in every form this script can recognise; it cannot recognise all of them.
// Exit: the command's own exit code · 2 usage error or a refused form · 3 no --go, or no ticket.
// Subagents never run this script; they return `blocked` (docs/agent-rules.md).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, goSums, parseArgs, repoRoot } from "./lib.mjs";
import { GO_PREFIX, TICKET_MS, gitState, movesProduction, productionBranches, program, simpleCommand, ticketDir, ticketName } from "./guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const USAGE = 'usage: node tools/gloop/go.mjs --go "<owner\'s words>" --what "<action>" [--cwd <dir>] [--rollout ops/rollouts/<file>] -- <cmd…>';
const raw = process.argv.slice(2);
const args = parseArgs(raw, { "--go": "value", "--what": "value", "--rollout": "value", "--cwd": "value" }, USAGE);
if (args._.length) fail(`unexpected argument ${args._[0]} (the command goes after --)\n${USAGE}`);
if (!args.rest || !args.rest.length) fail(`no command given after --\n${USAGE}`);
if (!args.what || !args.what.trim()) fail(`--what is required: say what this does in plain words\n${USAGE}`);
if (args.go !== undefined && raw[0] !== "--go") fail(`--go must be the first argument, so the permission rule for \`node tools/gloop/go.mjs --go …\` matches and the owner is asked\n${USAGE}`);
const root = repoRoot();
const inside = (dir, path) => path === dir || path.startsWith(dir + sep);
if (args.rollout) {
  const file = resolve(root, args.rollout);
  if (!inside(join(root, "ops", "rollouts"), file)) fail(`--rollout must name a file under ops/rollouts/, got ${args.rollout}`);
  if (!existsSync(file)) fail(`rollout file ${args.rollout} does not exist; write the ordered steps first`);
}
let cwd = process.cwd();
if (args.cwd) {
  cwd = resolve(root, args.cwd);
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) fail(`--cwd ${args.cwd} is not a directory (it is read from the project root)`);
  if (!inside(realpathSync(root), realpathSync(cwd))) fail(`--cwd ${args.cwd} is outside the project`);
}
const rest = args.rest;

// ── one go, one action
const simple = simpleCommand(rest);
if (!simple.ok) fail(`refused: the command is ${simple.why}. One go covers one program with plain arguments, so the owner is asked about exactly what runs.\nRun each action through its own go.mjs call; use --cwd <dir> instead of \`cd <dir> && …\`.`);

// ── the production branch moves through the release script, which checks what a raw push would skip
if (existsSync(join(HERE, "release-web.mjs"))) {
  let config = {};
  try { config = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8")); } catch { /* the default names apply */ }
  const moves = movesProduction(rest, productionBranches(config), (dir) => gitState(dir ? resolve(cwd, dir) : cwd));
  if (moves) fail(`refused: this would move the production branch without the release check (${moves}).\nRelease, hotfix and rollback go through the release script, which checks the stamp, the ledger and the commit first:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "<action>" -- node tools/gloop/release-web.mjs [--hotfix | --rollback <sha>]`);
}

// ── secrets: refuse inline values, never echo them
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIAL|AUTH|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|_KEY$|^KEY$)/i;
const SECRET_FLAG = /^--?(?:[a-z]+-)*(token|secret|password|passwd|api-?key|private-?key|client-secret)$/i;
// A token prefix anywhere in an argument (after a character that is not a letter or digit), not only at its start.
const TOKEN_PREFIX = /(?:^|[^A-Za-z0-9])(?:sk[-_]|pk[-_]|rk[-_]|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abeprs]-|sbp_|sb_secret_|eyJ|AKIA)[A-Za-z0-9_\-.=+/]{8,}/;
const USERINFO = /([a-z][a-z0-9+.-]*):\/\/([^\s/@]+)@/i;   // scheme://something@host
const LONG_MIXED = /^(?=[^/:]*[A-Za-z])(?=[^/:]*\d)[A-Za-z0-9_\-+=.]{32,}$/;
const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const isToken = (v) => TOKEN_PREFIX.test(v);                                  // refused
const maybeToken = (v) => isToken(v) || (LONG_MIXED.test(v) && !SHA.test(v));   // shown as ***
const cmd = program(rest) || { prog: "", args: [] };
const plainWords = cmd.args.filter((a, i) => !a.startsWith("-") && !(i > 0 && cmd.args[i - 1].startsWith("-") && !cmd.args[i - 1].includes("=")));
const sub = (...w) => w.every((x, i) => plainWords[i] === x);
const secretForm = cmd.prog === "supabase" && sub("secrets", "set") ? { name: "supabase secrets set", words: 2, how: "supabase secrets set --env-file <a file the owner names>" }
  : cmd.prog === "wrangler" && (sub("secret", "put") || sub("secret", "bulk")) ? { name: "wrangler secret put", words: 3, how: "wrangler secret put NAME   (the value comes on stdin)" }
  : cmd.prog === "gh" && (sub("secret", "set") || sub("variable", "set")) ? { name: "gh secret set", words: 3, how: "gh secret set NAME < <a file the owner names>" }
  : cmd.prog === "vercel" && sub("env", "add") ? { name: "vercel env add", words: 5, how: "vercel env add NAME <environment> < <a file the owner names>" }
  : null;
const problems = [];
rest.forEach((a, i) => {
  const prev = rest[i - 1] || "";
  const assign = a.match(/^([A-Za-z_][A-Za-z0-9_.-]*)=(.+)$/s);
  if (assign && (secretForm || SECRET_NAME.test(assign[1]))) problems.push(`${assign[1]}=*** (a value on the command line)`);
  const flag = a.match(/^(--?[A-Za-z][A-Za-z0-9-]*)(?:=(.*))?$/s);
  if (flag && SECRET_FLAG.test(flag[1]) && (flag[2] !== undefined || (rest[i + 1] !== undefined && !rest[i + 1].startsWith("-")))) problems.push(`${flag[1]} *** (a credential flag with its value)`);
  if (secretForm && flag && /^(--body|-b|--value)$/.test(flag[1]) && (flag[2] !== undefined || rest[i + 1] !== undefined)) problems.push(`${flag[1]} *** (the secret's value as a flag)`);
  if (secretForm && /^-b.+/.test(a) && !a.startsWith("--")) problems.push("-b*** (the secret's value as a flag)");
  if (/^(-H|--header)$/.test(prev) && /authorization|token|key|secret|cookie|password/i.test(a)) problems.push(`${prev} *** (a credential header)`);
  if (/^(-H|--header=).*(authorization|token|key|secret|cookie|password)/i.test(a) && a.length > 2 && !/^(-H|--header)$/.test(a)) problems.push("a credential header");
  if (/^(-u|--user)$/.test(prev) && a.includes(":")) problems.push(`${prev} *** (user:password)`);
  const url = a.match(USERINFO);   // a token is often the user name: https://<token>@host. Only a bare ssh user is let through, and it is not logged.
  if (url && (url[2].includes(":") || !/^(ssh|git\+ssh|sftp|rsync)$/i.test(url[1]))) problems.push("a URL with a user name, password or token in front of the host");
  const lane = a.match(/^([A-Za-z_][A-Za-z0-9_]*):(.+)$/s);
  if (lane && !a.includes("://") && SECRET_NAME.test(lane[1])) problems.push(`${lane[1]}:*** (a lane argument named like a secret)`);
  if (isToken(a) || /\b(Bearer|Basic)\s+\S/.test(a)) problems.push("an argument that looks like a token");
});
if (secretForm && plainWords.filter((w) => !w.includes("=")).length > secretForm.words) problems.push(`a value after the secret's name (${secretForm.name} takes the name only)`);
if (problems.length) {
  fail(`refused: a secret value is on the command line: ${[...new Set(problems)].join("; ")}.\n`
    + "A value on the command line ends up in shell history, process lists and the committed log. Give the name only and\n"
    + `pass the value another way: stdin, an environment variable the owner set, or the tool's env-file form${secretForm ? `, for example:\n  ${secretForm.how}` : "."}\n`
    + "The agent does not open the file that holds the value.");
}

// ── what the log and the screen may show
const BOOL_FLAGS = new Set(["--prod", "--prebuilt", "--yes", "-y", "--force", "--force-with-lease", "--dry-run", "--debug", "--verbose", "-v", "--no-verify-jwt", "--use-api", "--linked", "--local", "--remote", "--json", "--quiet", "-q", "--include-all", "--no-verify", "--tags", "--delete", "-u", "--set-upstream", "--atomic", "--hotfix", "--check", "--write", "--all"]);
const SAFE_VALUE_FLAGS = new Set(["--project-ref", "--workdir", "--cwd", "--target", "--ref", "--base", "--env", "--environment", "--track", "--name", "--config", "--prefix", "--env-file", "--file", "--branch", "--build", "--level", "--gates", "--hour", "--minute", "--rollback", "--expect", "--scope", "--region", "--compatibility-date", "--platform", "-scheme", "-workspace", "-project", "-configuration", "-sdk", "-archivePath", "-exportPath", "-exportOptionsPlist", "-derivedDataPath", "-resultBundlePath"]);
// Single-dash flags longer than two characters that are whole words. Any other one may be a short flag with its
// value attached (-ptoken), so it is logged as its first two characters and ***.
const SAFE_SINGLE = new Set(["-version", "-help", "-quiet", "-allowProvisioningUpdates", "-rf", "-la", "-al", "-lh", "-scheme", "-workspace", "-project", "-configuration", "-sdk", "-destination", "-archivePath", "-exportPath", "-exportOptionsPlist", "-derivedDataPath", "-resultBundlePath"]);
const PLAIN = /^[A-Za-z0-9_.@~+%][A-Za-z0-9._/@:+,~^%-]*$/;
const showable = (v) => PLAIN.test(v) && !maybeToken(v) && !USERINFO.test(v) && v.length <= 200;
function redact(list) {
  const out = [list[0]];
  const git = (program(list) || {}).prog === "git";
  for (let i = 1; i < list.length; i += 1) {
    const a = list[i];
    if (a === "--") { out.push(a); continue; }
    if (/^-[^-]/.test(a) && a.length > 2 && !SAFE_SINGLE.has(a.split("=")[0]) && !(git && /^-[A-Za-z]+$/.test(a))) {
      out.push(`${a.slice(0, 2)}***`);
      if (!git && list[i + 1] !== undefined && !list[i + 1].startsWith("-")) { out.push("***"); i += 1; }   // it may be this flag's value
      continue;
    }
    const flag = a.match(/^(--?[A-Za-z][A-Za-z0-9-]*)(?:=(.*))?$/s);
    if (flag) {
      if (flag[2] !== undefined) { out.push(`${flag[1]}=${SAFE_VALUE_FLAGS.has(flag[1]) && showable(flag[2]) ? flag[2] : "***"}`); continue; }
      out.push(flag[1]);
      const next = list[i + 1];
      if (next === undefined || next.startsWith("-") || BOOL_FLAGS.has(flag[1]) || (git && !["-o", "--push-option", "--repo", "--receive-pack", "--exec", "-c", "-C"].includes(flag[1]))) continue;
      out.push(SAFE_VALUE_FLAGS.has(flag[1]) && showable(next) ? next : "***");
      i += 1;
      continue;
    }
    const assign = a.match(/^([A-Za-z_][A-Za-z0-9_.-]*)=/);
    if (assign) { out.push(`${assign[1]}=***`); continue; }
    out.push(showable(a) ? a : "***");
  }
  return out;
}
// The owner's words and the description: tokens, `password: value` pairs, e-mail addresses and phone-like digit
// runs are removed, and the text is cut at 200 characters. It still is free text and is logged as written
// ("the password is …" is not recognised): no secret and no personal detail goes into it.
function scrubText(text) {
  const t = String(text)
    .replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+@/g, "$1***@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***")
    .replace(/(?<![A-Za-z0-9])(?:sk[-_]|pk[-_]|rk[-_]|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abeprs]-|sbp_|sb_secret_|eyJ|AKIA)[A-Za-z0-9_\-.=+/]{8,}/g, "***")
    .replace(/\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY)[A-Za-z0-9_]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s;&|"']+)/gi, "$1=***")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "***")
    .replace(/\+?\d[\d ().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 && !/^\d{4}-\d{2}-\d{2}/.test(m) ? "***" : m))
    .split(/(\s+)/).map((w) => (maybeToken(w.replace(/^["'(]+|["'),.;]+$/g, "")) ? "***" : w)).join("")
    .replace(/[\r\n]+/g, " ");
  return t.length > 200 ? `${t.slice(0, 200)}…` : t;
}
const safe = redact(rest);
args.what = scrubText(args.what);
if (args.go) args.go = scrubText(args.go);
const shown = safe.map((a) => (/^[\w@%+=:,./*-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(" ");
const where = args.cwd ? ` (in ${relative(root, cwd) || "."})` : "";
if (!args.go || !args.go.trim()) {
  console.log(`NOT RUN · needs the owner's go\n  what: ${args.what}\n  command: ${shown}${where}\nAsk the owner. When they say yes, run this again with --go "<their words>" as the first argument; the permission prompt that follows is the owner's consent.`);
  process.exit(3);
}

// ── was this line itself shown to the hook (and so to the owner)?
// The hook left a ticket named by these exact arguments. No ticket: this line ran from inside something else.
// A person at a terminal needs none: they typed the line themselves. A terminal that a coding agent opened for
// its own command is not that: the agent says so in the environment of what it runs, and such a run needs the
// ticket like any other.
const AGENT_ENV = ["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_TOOL_CALL_ID", "CODEX_SANDBOX", "GEMINI_CLI", "GEMINI_CLI_IN_SHELL", "CURSOR_AGENT", "OPENCODE", "AI_AGENT"];
const agentShell = AGENT_ENV.find((k) => process.env[k]);
if (agentShell || !(process.stdin.isTTY || (process.stdout.isTTY && process.stderr.isTTY))) {
  // The shell that started this process: when it is a shell with a command line or a script of its own, that
  // command line must hold the go line. `bash release.sh` does not, whatever tickets exist. A parent that is
  // not a shell (a harness or a test runner that starts programs directly) has no such line to read.
  const ps = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(process.ppid)], { encoding: "utf8", timeout: 5000 });
  const parent = ps.status === 0 ? (ps.stdout || "").trim() : "";
  if (!parent) console.error("note: the command line of the process that started go.mjs cannot be read on this machine (ps); that check was skipped, the ticket check was not.");
  else if (!parent.includes(GO_PREFIX)) {
    const words = parent.split(/\s+/);
    const shell = /^-?(?:sh|bash|zsh|dash|ksh|fish)$/.test(words[0].split("/").pop());
    if (shell && words.slice(1).some((w) => !w.startsWith("-") || /^-[a-z]*c[a-z]*$/.test(w))) {
      console.error(`NOT RUN · go.mjs --go must be the command itself, not a line inside a script\n  what: ${args.what}\n  command: ${shown}${where}\n`
        + `It was started by a ${words[0].split("/").pop().replace(/^-/, "")} that was running something else (a script file or another command line), so this line was not what the owner was shown.\nRun it as the whole command line, from the project root: node tools/gloop/go.mjs --go "…" --what "…" -- <command>`);
      process.exit(3);
    }
  }
  const ticket = join(ticketDir(join(HERE, "..", "..")), ticketName(raw));
  let seen = null;
  try { seen = JSON.parse(readFileSync(ticket, "utf8")); unlinkSync(ticket); } catch { seen = null; }
  const fresh = seen && typeof seen.at === "number" && Date.now() - seen.at <= TICKET_MS;
  if (!fresh) {
    console.error(`NOT RUN · go.mjs --go must be the command itself, not a line inside a script\n  what: ${args.what}\n  command: ${shown}${where}\n`
      + (seen ? `The permission prompt for this line was answered more than ${TICKET_MS / 60000} minutes after it was asked. Run the same line again.`
        : (agentShell ? `This run was started by a coding agent (${agentShell} is set), and a go is only run from an agent after the owner answered a permission prompt for it. In an agent that has no such prompt, the owner runs this line in their own terminal.\n` : "")
        + "The guard hook has not seen this exact line as a Bash tool call, so nobody was asked about it. Run it as the whole command line,\nfrom the project root, with literal arguments (no variables, substitutions or wildcards): node tools/gloop/go.mjs --go \"…\" --what \"…\" -- <command>\nA release script or gate does not contain go lines: it is what one go line runs, or the owner runs it in a terminal.\nIf it was the whole command line: the record of a go line lasts only until the next tool call in this project, so another call (a parallel agent's, for one) came between the prompt and this run. Run the same line again."));
    process.exit(3);
  }
}

// Two entries per action, joined by an id. The START entry (no `exit` field) is written before the command
// starts, so a run that is killed still leaves a trace, and the command can check that it was started here
// (verifyGo in lib.mjs): GLOOP_GO_ID is the id of the last, still open entry, `pid` is this process (which
// must still be running above the command), and `sums` holds keyed hashes of the real command line, which
// `cmd` no longer shows in full. The key goes to the command in GLOOP_GO_KEY and nowhere else.
const at = new Date().toISOString();
const id = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
const log = join(root, "ops", "go-log.jsonl");
const key = randomBytes(32).toString("hex");
const base0 = { id, at, pid: process.pid, what: args.what, go: args.go, cmd: safe, ...(args.cwd ? { cwd: relative(root, cwd) || "." } : {}), ...(args.rollout ? { rollout: args.rollout } : {}) };
mkdirSync(dirname(log), { recursive: true });
appendFileSync(log, `${JSON.stringify({ ...base0, sums: goSums(id, rest, key) })}\n`);
let logged = false;
function record(exit) {
  if (logged) return;
  logged = true;
  appendFileSync(log, `${JSON.stringify({ ...base0, at: new Date().toISOString(), exit })}\n`);
  if (args.rollout) appendFileSync(resolve(root, args.rollout), `\n- ${at} · go: "${args.go}" · ${args.what} · \`${shown}\` · exit ${exit}\n`);
}

console.error(`go: ${args.what}\n  ${shown}${where}`);
const child = spawn(rest[0], rest.slice(1), { cwd, stdio: "inherit", env: { ...process.env, GLOOP_GO_ID: id, GLOOP_GO_KEY: key } });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { child.kill(sig); });
child.on("error", (e) => { console.error(`go: could not start ${rest[0]}: ${e.message}`); record(127); process.exit(127); });
child.on("exit", (code, signal) => {
  const exit = code === null ? `signal ${signal}` : code;
  record(exit);
  console.error(`go: exit ${exit} · logged in ops/go-log.jsonl`);
  process.exit(code === null ? 1 : code);
});
