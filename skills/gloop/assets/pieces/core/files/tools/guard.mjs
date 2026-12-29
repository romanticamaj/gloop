#!/usr/bin/env node
// gloop-engine
// PreToolUse hook (wired in .claude/settings.json for Bash and the file-editing tools). A seat belt against accidents:
// it blocks a command line that contains a deploy, upload, secret change or production push unless that command
// runs through this project's `node tools/gloop/go.mjs`. It is NOT a boundary. The agent can edit this file,
// and a script, `npm run <x>`, `make <x>`, an alias or another program can start anything unseen. What really
// stops a wrong release is on the remote side (branch protection the agent's login cannot bypass, tokens with
// the least rights) and the permission prompt the harness shows when a `go.mjs --go` line is the command itself.
//
// A consented command is recognised in ONE spelling only: the whole command line starts with
// `node tools/gloop/go.mjs --go `, run from the project root. That is the text the ask rule in
// .claude/settings.json matches, so it is the spelling this hook accepts and answers with "ask".
// How it reads a command line: comments and here-document bodies are taken out first (a body fed to a shell is
// read as a command line of its own); a line that ends inside an open quote is blocked. Then split into segments on unquoted ; | & && || and newlines; per segment drop
// shell keywords, grouping, assignments and wrappers with their options (env, sudo, timeout, nice, nohup,
// caffeinate, arch, xcrun, xargs, time, command, exec, npx, bunx, pnpm, yarn, bun x, bundle exec, mise exec…);
// reduce the program to its basename without @version; then compare program + subcommand words (flags and
// their values skipped) with the guarded list: the built-in RULES below, plus tools/gloop/guarded.json
// (the installed pieces' ask rules, read as words, and their `guard` rules and hosts).
// `git push` is read from its own arguments (refspecs, --all, --mirror, no refspec on the production branch or
// with push.default=matching), and a checkout of, or merge into, the production branch earlier on the same line
// makes every later push on that line a production push.
// Exit 2 blocks and stderr is the reason; exit 0 lets it through. A missing or broken guarded.json does not
// switch the guard off: the built-in list still applies.
// For an accepted go line the hook also (a) answers with permissionDecision "ask", so the owner is prompted even
// if the ask rule were missing, (b) refuses when the session's permission_mode is bypassPermissions or dontAsk,
// where nobody answers a prompt, and (c) leaves a one-use ticket under .gloop/go-tickets/ that go.mjs takes:
// a go line inside a script file was never seen here, has no ticket, and does not run.
// Connector tools (mcp__…) of hosting services are let through for reading and blocked for everything else.
//   node tools/gloop/guard.mjs --check "<command line>"     try a command line by hand (same exit codes)
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// ── the guarded list (data) ───────────────────────────────────────────────────────────────────────────────
// {tool, sub?, needFlag?, anyFlag?, unless?} · {script, sub?}
//   sub       subcommand words that must follow the program, in this order (a trailing * matches a prefix)
//   needFlag  the rule applies only when one of these flags is present (a trailing * matches a prefix)
//   anyFlag   one of these flags anywhere is enough, whatever the subcommand
//   unless    default-deny: the tool is guarded unless its first words are one of these read-only forms
//   script    an engine script by basename, however it is started (bash x.sh, ./x.sh, an absolute path)
//   notFlag   the rule does not apply when one of these switches is on (--dry-run, --local): the bare flag or
//             =true/=1; `--dry-run=false`, `--no-dry-run` or a later repeat that switches it off leaves the rule on
//   anyWord   one of these words anywhere among the plain words is enough (Gradle tasks; `:app:` in front is ignored)
//   when      a named test of the arguments (ghApiWrite: the request changes something)
export const RULES = [
  // fastlane runs lanes, and a lane can upload: everything is guarded except what only lists or explains.
  { tool: "fastlane", unless: ["lanes", "list", "action", "actions", "env", "docs", "help", "search_plugins"] }, { tool: "altool", anyFlag: ["--upload-*"] }, { tool: "iTMSTransporter" }, { tool: "eas", sub: ["submit"] }, { tool: "eas", sub: ["update"] },
  { tool: "gradlew", anyWord: ["publish*"] }, { tool: "gradle", anyWord: ["publish*"] }, { tool: "firebase", sub: ["deploy"] },
  { tool: "gh", sub: ["pr", "merge"] }, { tool: "gh", sub: ["api"], when: "ghApiWrite" },
  { tool: "gh", sub: ["workflow", "run"] }, { tool: "gh", sub: ["secret", "set"] }, { tool: "gh", sub: ["secret", "delete"] }, { tool: "gh", sub: ["variable", "set"] }, { tool: "gh", sub: ["variable", "delete"] },
  { tool: "gh", sub: ["release", "create"] }, { tool: "gh", sub: ["release", "delete"] }, { tool: "gh", sub: ["repo", "edit"] }, { tool: "gh", sub: ["repo", "delete"] }, { tool: "gh", sub: ["repo", "sync"] },
  // vercel: the bare command and a directory argument both deploy, so everything is guarded except what only reads or works locally.
  { tool: "vercel", unless: ["whoami", "ls", "list", "inspect", "logs", "dev", "build", "link", "help", "env ls", "env list", "project ls", "project list", "projects ls", "domains ls", "domains inspect", "teams ls", "certs ls", "alias ls", "dns ls", "git ls", "bisect", "telemetry"] },
  { tool: "vercel", anyFlag: ["--prod", "--prebuilt"] },
  { tool: "supabase", sub: ["db", "push"], notFlag: ["--local", "--dry-run"] }, { tool: "supabase", sub: ["db", "reset"], needFlag: ["--linked", "--db-url"] }, { tool: "supabase", sub: ["migration", "up"], needFlag: ["--linked", "--db-url"] },
  { tool: "supabase", sub: ["migration", "repair"] }, { tool: "supabase", sub: ["migration", "squash"], needFlag: ["--linked", "--db-url"] },
  { tool: "supabase", sub: ["functions", "deploy"] }, { tool: "supabase", sub: ["functions", "delete"] }, { tool: "supabase", sub: ["secrets", "set"] }, { tool: "supabase", sub: ["secrets", "unset"] },
  { tool: "supabase", sub: ["config", "push"] }, { tool: "supabase", sub: ["storage", "rm"] }, { tool: "supabase", sub: ["storage", "cp"] }, { tool: "supabase", sub: ["storage", "mv"] },
  { tool: "supabase", sub: ["projects", "delete"] }, { tool: "supabase", sub: ["projects", "create"] }, { tool: "supabase", sub: ["branches", "delete"] }, { tool: "supabase", sub: ["branches", "create"] },
  { tool: "supabase", sub: ["db", "query"], needFlag: ["--linked", "--db-url"] }, { tool: "supabase", sub: ["db", "execute"], needFlag: ["--linked", "--db-url"] },
  { tool: "wrangler", sub: ["deploy"], notFlag: ["--dry-run"] }, { tool: "wrangler", sub: ["publish"] }, { tool: "wrangler", sub: ["delete"] }, { tool: "wrangler", sub: ["rollback"] }, { tool: "wrangler", sub: ["versions", "upload"] }, { tool: "wrangler", sub: ["versions", "deploy"] },
  { tool: "wrangler", sub: ["pages", "deploy"] }, { tool: "wrangler", sub: ["pages", "publish"] }, { tool: "wrangler", sub: ["d1", "execute"], needFlag: ["--remote"] }, { tool: "wrangler", sub: ["d1", "migrations", "apply"], needFlag: ["--remote"] },
  { tool: "wrangler", sub: ["secret", "put"] }, { tool: "wrangler", sub: ["secret", "bulk"] }, { tool: "wrangler", sub: ["secret", "delete"] },
  { tool: "wrangler", sub: ["kv", "key", "put"] }, { tool: "wrangler", sub: ["kv", "key", "delete"] }, { tool: "wrangler", sub: ["kv", "bulk", "put"] }, { tool: "wrangler", sub: ["kv", "bulk", "delete"] },
  { tool: "wrangler", sub: ["r2", "object", "put"] }, { tool: "wrangler", sub: ["r2", "object", "delete"] },
  { tool: "wrangler", sub: ["kv:key", "put"] }, { tool: "wrangler", sub: ["kv:key", "delete"] }, { tool: "wrangler", sub: ["pages", "project", "delete"] },
];
// Connector tools (`mcp__<server>__<tool>`) of services that host production: a server whose name contains one
// of these words may only be used to read. tools/gloop/guarded.json and `guard.providers` in the config add more.
export const PROVIDERS = ["supabase", "vercel", "cloudflare", "firebase", "netlify"];
// A read is a name whose first word (after the provider's own word or one of a few namespace words) is a read verb
// and that holds no word that changes something. `query` is not a read verb: for a database it runs SQL.
const CONNECTOR_READ = new Set(["get", "list", "search", "read", "count", "aggregate", "describe", "fetch"]);
const CONNECTOR_WRITE = new Set(["execute", "run", "delete", "update", "create", "set", "put", "apply", "deploy", "merge", "reset", "restore", "pause", "promote", "rollback", "write", "send"]);
const CONNECTOR_SPACE = ["web", "docs", "developerknowledge"];
// Names that read although their first word is not a read verb (logs, generated types, metrics, documentation).
// Patterns as below; tools/gloop/guarded.json (`connectorReads`) and `guard.connectorReads` in the config add more.
export const CONNECTOR_READS = ["generate_typescript_types", "query_logs", "query_observability_metrics", "developerknowledge_answer_query"];
function connectorRead(tool, providers, reads = CONNECTOR_READS) {
  if (/^(?:complete_)?authenticat(?:e|ion)$/i.test(tool)) return true;   // signing in to the service
  if ((reads || []).some((p) => typeof p === "string" && p && globWord(p, snake(tool)))) return true;
  const parts = tool.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const spaces = [...providers.filter((x) => typeof x === "string").map((x) => x.toLowerCase()), ...CONNECTOR_SPACE];
  const verb = parts.length > 1 && spaces.includes(parts[0]) ? parts[1] : parts[0];
  return CONNECTOR_READ.has(verb) && !parts.some((w) => CONNECTOR_WRITE.has(w));
}
// A code host is different: nearly all of its connector is ordinary work (issues, pull requests, reviews), so only
// the tools that merge or write to a branch directly, change what protects one, or start a workflow run (as
// `gh workflow run` does) are blocked. Patterns per
// server word, `*` for any run of characters; a name that reads (get_, list_, …) always passes.
// tools/gloop/guarded.json (`connectorTools`) and `guard.connectorTools` in the config add more.
export const CONNECTOR_TOOLS = { github: ["merge_*", "*_merge", "push_files", "create_or_update_file", "create_file", "update_file", "delete_file", "*_ref", "*_reference", "*branch_protection*", "*ruleset*",
  "run_workflow", "actions_run_trigger", "trigger_workflow*", "dispatch_workflow*", "*workflow_dispatch*", "*repository_dispatch*"] };
const snake = (tool) => tool.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_");
const globWord = (pattern, word) => new RegExp(`^${pattern.toLowerCase().split("*").map((x) => x.replace(/[^a-z0-9_]/g, "\\$&")).join(".*")}$`).test(word);
// → {block, provider, tool}. Tools of other servers are none of this hook's business.
export function connectorVerdict(toolName, providers = PROVIDERS, tools = CONNECTOR_TOOLS, reads = CONNECTOR_READS) {
  const m = String(toolName).match(/^mcp__(.+?)__(.+)$/s);
  if (!m) return { block: false };
  for (const [word, patterns] of Object.entries(tools || {})) {
    if (!word || !Array.isArray(patterns) || !m[1].toLowerCase().includes(word.toLowerCase()) || connectorRead(m[2], [word], reads)) continue;
    if (patterns.some((p) => typeof p === "string" && p && globWord(p, snake(m[2])))) return { block: true, provider: word.toLowerCase(), tool: m[2] };
  }
  const provider = providers.find((x) => typeof x === "string" && x && m[1].toLowerCase().includes(x.toLowerCase()));
  if (!provider || connectorRead(m[2], providers, reads)) return { block: false };
  return { block: true, provider, tool: m[2] };
}
// curl/wget with a write method or data to one of these hosts (a leading *. matches any subdomain).
export const HOSTS = ["api.vercel.com", "api.supabase.com", "api.cloudflare.com", "api.github.com", "*.supabase.co", "uploads.github.com"];
const DB_CLIENTS = new Set(["psql", "pg_restore", "pg_dump", "pg_dumpall", "mysql", "mysqldump", "mongosh", "mongo", "redis-cli"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", "host.docker.internal"]);
const READERS = new Set(["cat", "less", "more", "head", "tail", "grep", "egrep", "rg", "base64", "xxd", "od", "hexdump", "strings", "open", "cp", "bat", "nl", "awk", "sed", "cut", "source", ".", "pbcopy"]);
const WRITERS = new Set(["rm", "mv", "cp", "tee", "truncate", "chmod", "chown", "ln", "dd", "install", "unlink", "rmdir"]);
// Does inline code start another program? Without one of these, a tool name in it is a word in a string.
const RUNS = /child_process|\bexec|\bspawn|\bsystem\b|popen|subprocess|`|%x|\bsh\b|Deno\.|Bun\.|\$\(|\bos\./i;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
// Interpreters that take code on the command line. short: the letters that mean "code follows" · long: the
// long forms · stop: short flags whose value is attached, so the letters after them are not flags.
const INLINE = {
  node: { short: "ep", long: ["--eval", "--print"], stop: "r" }, bun: { short: "ep", long: ["--eval", "--print"], stop: "r" },
  python: { short: "c", long: [], stop: "WXmQ" }, pypy: { short: "c", long: [], stop: "WXmQ" }, ruby: { short: "e", long: [], stop: "rIEKCFx0" },
  perl: { short: "eE", long: [], stop: "MmIFCDx0" }, osascript: { short: "e", long: [], stop: "ls" }, php: { short: "r", long: ["--run"], stop: "dcfzBREF" },
};
const JS_RUNNERS = new Set(["node", "bun", "deno", "tsx", "ts-node"]);
// python3.12 → python · node22 → node · nodejs → node
const interpreter = (prog) => { const n = String(prog).replace(/[\d.]+$/, ""); return n === "nodejs" ? "node" : n; };
// The code an interpreter is handed on its command line: `-e code`, `-ecode`, `--eval=code`, `-pe code`, `-Bc code`.
// → {flag, code} or null.
export function inlineCode(prog, args) {
  const spec = Object.hasOwn(INLINE, interpreter(prog)) ? INLINE[interpreter(prog)] : null;
  if (!spec) return null;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--") return null;
    if (!a.startsWith("-") || a === "-") { if (i === 0 || !args[i - 1].startsWith("-") || args[i - 1].includes("=")) return null; continue; }   // the script file: what follows are its own arguments
    if (a.startsWith("--")) {
      const name = a.split("=")[0];
      if (spec.long.includes(name)) return { flag: name, code: a.includes("=") ? a.slice(name.length + 1) : args[i + 1] || "" };
      continue;
    }
    for (let k = 1; k < a.length; k += 1) {
      // `-ecode` and `-pe code` look the same from here, so both the rest of the word and the next word count as code.
      if (spec.short.includes(a[k])) return { flag: `-${a[k]}`, code: `${a.slice(k + 1).replace(/^=/, "")} ${args[i + 1] || ""}`.trim() };
      if (spec.stop.includes(a[k])) break;
    }
  }
  return null;
}
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "(", "}", ")", "time", "fi", "done", "function"]);
// values: flags whose value is the next word · skip: leading positionals that belong to the wrapper ·
// sub: words that select "run a program" · need: without one of `sub` this is not a wrapper
const WRAPPERS = {
  sudo: { values: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"] }, doas: { values: ["-u", "-C"] }, env: { values: ["-u", "-C", "-P", "-S"], assigns: true },
  command: {}, exec: { values: ["-a"] }, builtin: {}, time: {}, nohup: {}, nice: { values: ["-n"] }, ionice: { values: ["-c", "-n", "-p"] },
  timeout: { values: ["-k", "-s", "--kill-after", "--signal"], skip: 1 }, gtimeout: { values: ["-k", "-s", "--kill-after", "--signal"], skip: 1 },
  caffeinate: { values: ["-t", "-w"] }, stdbuf: { values: ["-i", "-o", "-e"] }, setsid: {}, arch: { values: ["-e"] }, xcrun: { values: ["--sdk", "--toolchain"] },
  xargs: { values: ["-I", "-n", "-P", "-L", "-s", "-E", "-d", "-a", "-J", "-R", "-S"] }, npx: { values: ["-p", "--package"] }, bunx: { values: ["-p", "--package"] },
  pnpm: { sub: ["dlx", "exec"], values: ["--filter", "-F", "-C", "--dir"] }, yarn: { sub: ["dlx", "exec"], values: ["--cwd"] }, bun: { sub: ["x"], need: true },
  bundle: { sub: ["exec"], need: true }, mise: { sub: ["exec", "x"], need: true }, rbenv: { sub: ["exec"], need: true }, asdf: { sub: ["exec"], need: true }, op: { sub: ["run"], need: true }, dotenv: { values: ["-e", "-f"] },
};
const GIT_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix", "--config-env"]);
const PUSH_VALUE_FLAGS = new Set(["--repo", "-o", "--push-option", "--receive-pack", "--exec"]);
const basename = (w) => w.split("/").pop();
// Do two paths name the same file? By identity (device + inode), so another spelling, a symlink or other letter
// case on a case-insensitive disk does not make a protected file look like a different one. A file that does not
// exist yet is compared by the real path of its directory and its name, without regard to case.
const realish = (path) => { try { return realpathSync(path); } catch { try { return join(realpathSync(dirname(path)), basename(path)); } catch { return path; } } };
export function sameFile(a, b) {
  if (!a || !b) return false;
  try { const x = statSync(a); const y = statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { /* one of them is not there yet */ }
  return realish(a).toLowerCase() === realish(b).toLowerCase();
}
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Programs that only read, write or list data: a guarded word among their arguments is a word, not a command.
const INERT = new Set(("echo printf cat head tail less more grep egrep fgrep rg ag ack ls tree fd find wc sort uniq cut tr sed awk jq yq diff cmp comm tee touch mkdir rmdir rm mv cp ln chmod chown stat file du df basename dirname realpath readlink test [ [[ true false : pwd export unset set local declare typeset readonly alias unalias "
  + "which type whereis whence hash man help brew apt apt-get pip pip3 pipx gem git code pbcopy pbpaste kill pkill pgrep killall ps lsof tar zip unzip gzip gunzip date sleep wait read mktemp trap return exit shasum md5 sha256sum xxd od hexdump strings base64 column open eval cd pushd popd").split(" "));
// Inert for these first words only: `npm install x` names a package, `npm run x` runs a script nobody here reads.
const INERT_SUB = {
  npm: ["install", "i", "add", "ci", "uninstall", "remove", "rm", "ls", "list", "view", "info", "outdated", "update", "why", "audit", "link", "dedupe", "prune", "init", "config", "pack", "version"],
  pnpm: ["install", "i", "add", "remove", "rm", "ls", "list", "outdated", "update", "up", "why", "audit", "link", "dedupe", "prune", "init", "config", "store"],
  yarn: ["install", "add", "remove", "list", "info", "outdated", "upgrade", "up", "why", "audit", "link", "dedupe", "init", "config"],
  bun: ["install", "i", "add", "remove", "rm", "outdated", "update", "link", "init", "pm"],
  docker: ["ps", "images", "pull", "build", "buildx", "logs", "stop", "start", "restart", "rm", "rmi", "inspect", "context", "version", "info", "network", "volume", "compose", "cp", "system", "login", "logout", "tag"],
  podman: ["ps", "images", "pull", "build", "logs", "stop", "start", "restart", "rm", "rmi", "inspect", "version", "info", "network", "volume", "compose", "cp", "system"],
  go: ["get", "install", "mod", "list", "version", "env", "fmt", "vet", "doc"], cargo: ["add", "install", "search", "remove", "update", "fmt", "doc", "tree"],
};
const HTTP_CLIENTS = new Set(["curl", "wget", "http", "https", "xh"]);
// Forms in which an otherwise inert program runs a command: then it is read as a program the guard does not know.
const NOT_INERT_WHEN = { rg: /^--pre(=|$)/, fd: /^(-x|-X|--exec|--exec-batch)$/, tar: /^--(to-command|checkpoint-action|use-compress-program)(=|$)|^-I$/, awk: /system\s*\(|\|\s*getline|\|\s*"/, git: /^(bisect|submodule|filter-branch|rebase)$/ };
const mentionCache = new Map();
// Does this text name a guarded program as a word of its own (after a space, a quote or shell punctuation, with or
// without a directory in front; `vercel.json`, `supabase/functions` and `fastlane-notes` do not count), a push,
// or one of the listed hosts? → the name, or null.
export function mentions(text, tools, hosts = []) {
  for (const name of tools) {
    if (!mentionCache.has(name)) mentionCache.set(name, new RegExp(`(?:^|[\\s'"\`;|&()=,\\[{])(?:[^\\s'"\`]*/)?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:@[^\\s'"\`/]*)?(?=$|[\\s'"\`;|&(),\\]}])`));
    if (mentionCache.get(name).test(text)) return name;
  }
  if (/(?:^|[\s'"`;|&(])git(?:\s+-[^\s]+(?:\s+[^\s-][^\s]*)?)*\s+push(?=$|[\s'"`;|&)])/.test(text)) return "git push";
  const low = text.toLowerCase();
  for (const h of hosts) if (low.includes(h.replace(/^\*\./, "."))) return h;
  return null;
}
const flagName = (x) => x.split("=")[0];

// ── reading a command line ────────────────────────────────────────────────────────────────────────────────
// First pass over a whole command line: take out what the shell does not run as written.
//   comments        from an unquoted `#` at the start of a word to the end of the line (an apostrophe in a comment
//                   would otherwise open a quote and hide the rest of the line)
//   continuations   a backslash at the end of a line joins it to the next (outside single quotes)
//   here-documents  `<<WORD` … `WORD`: the body is data, not command text. The operator is replaced by the marker
//                   `<<<@heredoc:N`, and docs[N] = {body, quoted} so the caller can read a body that is fed to a shell
// → {text, open, ansi?}. open: the line ends inside a quote, an unclosed $( … ) or (( … )); the rest cannot be read.
// ansi: command text holds an unquoted `$'`. Nothing here decodes `$'…'`, where `\'` is an apostrophe and does not
// end the string, so every quote after it may be read wrongly: the caller applies the unreadable rule.
export function prepare(command, docs = []) {
  let out = "";
  let ansi = false;
  const stack = ["n"];   // n: command text · d: inside "…" · s: inside '…'
  const parens = [];     // one counter per $( … ) that is open
  let pending = [];
  let open = false;
  let i = 0;
  const wordStart = () => out === "" || /[\s;|&(]$/.test(out);
  while (i < command.length) {
    const c = command[i];
    const mode = stack[stack.length - 1];
    if (mode === "s") { out += c; i += 1; if (c === "'") stack.pop(); continue; }
    if (c === "\\" && command[i + 1] === "\n") { i += 2; continue; }   // a continuation line: the shell joins it, so do we
    if (c === "\\") { out += c + (command[i + 1] ?? ""); i += 2; continue; }
    if (c === "$" && command[i + 1] === "(" && command[i + 2] === "(") {   // $(( … )): copied through when it is arithmetic
      const end = arithmeticEnd(command, i + 1);
      if (end >= 0) { out += command.slice(i, end + 1); i = end + 1; continue; }
    }
    const subst = c === "$" && command[i + 1] === "(";   // also `$((cmd) )`: a substitution that starts with a subshell
    if (mode === "d") {
      if (c === '"') stack.pop();
      else if (subst) { stack.push("n"); parens.push(1); out += "$("; i += 2; continue; }
      out += c; i += 1; continue;
    }
    if (c === "$" && command[i + 1] === "'") ansi = true;
    if (c === "'") { stack.push("s"); out += c; i += 1; continue; }
    if (c === '"') { stack.push("d"); out += c; i += 1; continue; }
    if (c === "#" && wordStart()) { while (i < command.length && command[i] !== "\n") i += 1; continue; }
    if (subst) { stack.push("n"); parens.push(1); out += "$("; i += 2; continue; }
    if (c === "(" && command[i + 1] === "(" && wordStart()) {   // (( … )) arithmetic: `<<` in it is a shift. `((cmd) )` is two subshells
      const end = arithmeticEnd(command, i);
      if (end >= 0) { out += command.slice(i, end + 1); i = end + 1; continue; }
      if (closing(command, i + 1) < 0) { open = true; out += command.slice(i); break; }
    }
    if (c === "(" && parens.length) parens[parens.length - 1] += 1;
    if (c === ")" && parens.length) { parens[parens.length - 1] -= 1; if (parens[parens.length - 1] === 0) { parens.pop(); stack.pop(); } }
    if (c === "<" && command[i + 1] === "<" && command[i + 2] !== "<" && command[i - 1] !== "<") {
      let j = i + 2;
      const strip = command[j] === "-";
      if (strip) j += 1;
      while (command[j] === " " || command[j] === "\t") j += 1;
      let delim = "";
      let quoted = false;
      for (; j < command.length && !/[\s;|&()<>]/.test(command[j]); j += 1) {
        const q = command[j];
        if (q === "'" || q === '"') { const end = command.indexOf(q, j + 1); quoted = true; if (end < 0) { delim += command.slice(j + 1); j = command.length; break; } delim += command.slice(j + 1, end); j = end; }
        else if (q === "\\") { quoted = true; delim += command[j += 1] || ""; }
        else delim += q;
      }
      if (delim) { pending.push({ id: docs.length, delim, strip }); out += ` <<<@heredoc:${docs.length} `; docs.push({ body: "", quoted }); i = j; continue; }
    }
    if (c === "\n" && pending.length) {
      out += c; i += 1;
      for (const doc of pending) {
        let body = "";
        while (i < command.length) {
          const end = command.indexOf("\n", i);
          const line = command.slice(i, end < 0 ? command.length : end);
          i = end < 0 ? command.length : end + 1;
          if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delim) break;
          body += `${line}\n`;
        }
        docs[doc.id].body = body;
      }
      pending = [];
      continue;
    }
    out += c; i += 1;
  }
  return ansi ? { text: out, open: open || stack.length > 1, ansi: true } : { text: out, open: open || stack.length > 1 };
}

// Where does the substitution that starts at `from` (just after its opening parenthesis) end? Read the way the
// shell reads it: a parenthesis inside '…' or "…" or after a backslash is a character, and a `$(` inside "…"
// opens command text again. → the index of the closing parenthesis, or -1 when there is none.
// Where does the backtick substitution that starts after `from` end? A backslash takes the next character with it,
// so an escaped backtick (a nested substitution) does not end it. → the index of the closing backtick, or -1.
export function backtickEnd(text, from) {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === "\\") { i += 1; continue; }
    if (text[i] === "`") return i;
  }
  return -1;
}
// The text the shell runs for a backtick substitution: one level of escaping taken off (\` \$ \\), so that a nested
// substitution written \`…\` is found when this text is read in its turn.
const backtickBody = (text) => text.replace(/\\([`$\\])/g, "$1");
// Is the `((` at `at` arithmetic, `(( … ))` or the tail of `$(( … ))`? Only when it is proven: the parenthesis that
// closes the first one stands right after the one that closes the second. `$((cmd) )` and `$((a); (b))` are not:
// they are a substitution that starts with a subshell, and their text is command text. → the index of the last
// parenthesis, or -1.
export function arithmeticEnd(text, at) {
  if (text[at] !== "(" || text[at + 1] !== "(") return -1;
  const end = closing(text, at + 1);
  return end > 0 && text[end - 1] === ")" && closing(text, at + 2) === end - 1 ? end : -1;
}
export function closing(text, from) {
  const stack = ["n"];   // n: command text · d: inside "…" · s: inside '…'
  const depth = [1];     // open parentheses, one counter per level of command text
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    const mode = stack[stack.length - 1];
    if (mode === "s") { if (c === "'") stack.pop(); continue; }
    if (c === "\\") { i += 1; continue; }
    if (mode === "d") {
      if (c === '"') stack.pop();
      else if (c === "$" && text[i + 1] === "(") { stack.push("n"); depth.push(1); i += 1; }
      continue;
    }
    if (c === "'") { stack.push("s"); continue; }
    if (c === '"') { stack.push("d"); continue; }
    if (c === "(") { depth[depth.length - 1] += 1; continue; }
    if (c === ")") {
      depth[depth.length - 1] -= 1;
      if (depth[depth.length - 1] > 0) continue;
      depth.pop();
      if (!depth.length) return i;
      stack.pop();
    }
  }
  return -1;
}

// Split on && || ; | & and newlines, outside quotes. Redirections (2>&1, &>, <&) are not separators.
// → [{text, sep}] where sep is the separator in front of the segment ("" for the first).
export function split(command) {
  const out = [];
  let cur = "";
  let sep = "";
  let quote = null;
  let opAt = -2;   // where the last unquoted, unescaped < or > stands: `\>|` and `">"&` are not redirections
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote) { cur += c; if (c === "\\" && quote === '"') cur += command[i += 1] || ""; else if (c === quote) quote = null; continue; }
    if (c === "#" && (cur === "" || /[\s(]$/.test(cur))) { while (i + 1 < command.length && command[i + 1] !== "\n") i += 1; continue; }   // a comment
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === "\\") { cur += c + (command[i += 1] || ""); continue; }
    if (c === "$" && command[i + 1] === "(") {   // keep a substitution whole: its content is checked on its own
      const end = closing(command, i + 2);
      if (end < 0) { cur += command.slice(i); break; }   // never closed: the rest stays in this segment, which is then unreadable
      cur += command.slice(i, end + 1); i = end; continue;
    }
    if (c === "`") {   // the same for a backtick substitution, so that a `;` inside it does not cut it in two
      const end = backtickEnd(command, i + 1);
      if (end < 0) { cur += command.slice(i); break; }
      cur += command.slice(i, end + 1); i = end; continue;
    }
    const redirect = c === "&" && (command[i + 1] === ">" || opAt === i - 1);
    const clobber = c === "|" && command[i + 1] !== "|" && ((opAt === i - 1 && command[i - 1] === ">") || (opAt === i - 2 && command[i - 2] === ">" && command[i - 1] === "&"));   // `>| file` and zsh's `>>| file` write the file; they are not pipes
    if (c === ";" || c === "\n" || (c === "|" && !clobber) || (c === "&" && !redirect)) {
      out.push({ text: cur, sep });
      cur = ""; sep = c;
      if ((c === "|" || c === "&") && command[i + 1] === c) { sep = c + c; i += 1; }
      continue;
    }
    if (c === ">" || c === "<") opAt = i;
    cur += c;
  }
  out.push({ text: cur, sep });
  return out.map((s) => ({ text: s.text.trim(), sep: s.sep })).filter((s) => s.text);
}
export const segments = (command) => split(command).map((s) => s.text);

// What the shell runs before the command itself: the contents of $( … ), ` … `, <( … ) and >( … ).
// Single quotes switch substitution off; double quotes do not. flags.open is set when one is never closed.
export function substitutions(text, flags = {}) {
  const out = [];
  let single = false;
  let double = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (single) { if (c === "'") single = false; continue; }
    if (c === "\\") { i += 1; continue; }
    if (c === '"') { double = !double; continue; }
    if (c === "#" && !double && (i === 0 || /[\s;|&(]/.test(text[i - 1]))) { while (i + 1 < text.length && text[i + 1] !== "\n") i += 1; continue; }   // a comment
    if (c === "'" && double) continue;   // an apostrophe inside "…" is a character
    if (c === "'") { single = true; continue; }
    if (c === "`") {
      const end = backtickEnd(text, i + 1);
      if (end < 0) { flags.open = true; out.push(backtickBody(text.slice(i + 1))); break; }   // never closed: the unreadable rule
      out.push(backtickBody(text.slice(i + 1, end)));
      i = end; continue;
    }
    if ((c === "$" || c === "<" || c === ">") && text[i + 1] === "(") {
      // $(( … )) is arithmetic only when it is proven so; what stands inside it is still read by this loop.
      if (c === "$" && text[i + 2] === "(" && arithmeticEnd(text, i + 1) >= 0) continue;
      const end = closing(text, i + 2);
      if (end < 0) { flags.open = true; out.push(text.slice(i + 2)); break; }
      out.push(text.slice(i + 2, end));   // what is nested inside is found when this text is read in its turn
      i = end;
    }
  }
  return out;
}

// Shell words with quotes removed. Good enough to read a command; not a shell.
// bare (optional): gets one boolean per word, true when the word starts with an unquoted character (only such a
// word can be a redirection operator).
export function words(segment, bare = null) {
  const out = [];
  let cur = "";
  let has = false;
  let quote = null;
  let first = null;   // was the first character of the current word quoted or escaped?
  const push = () => { out.push(cur); if (bare) bare.push(first === false); };
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (quote) { if (c === quote) quote = null; else if (c === "\\" && quote === '"') cur += segment[i += 1] || ""; else cur += c; continue; }
    if (c === "#" && !has && cur === "") { while (i + 1 < segment.length && segment[i + 1] !== "\n") i += 1; continue; }   // a comment
    // A redirection operator ends where quoting starts: in `>"|" x` the file is `|`, and `x` is an argument.
    if ((c === "'" || c === '"' || c === "\\") && !has && /^(?:\d+|&)?[<>]+[&|!]?$/.test(cur)) { push(); cur = ""; first = null; }
    if (c === "'" || c === '"') { quote = c; has = true; if (first === null) first = true; continue; }
    if (c === "\\") { cur += segment[i += 1] || ""; has = true; if (first === null) first = true; continue; }
    if (/\s/.test(c)) { if (has || cur) push(); cur = ""; has = false; first = null; continue; }
    // An unquoted < or > ends the word in front of it, as in a shell (`deploy>log` is `deploy` and `>log`),
    // unless that word is only the start of the operator itself: a file descriptor, `&`, or more of < and >.
    if ((c === ">" || c === "<") && (has || !/^(?:\d+|&)?[<>]*$/.test(cur))) { push(); cur = ""; has = false; first = null; }
    if (c === "&" && segment[i + 1] === ">" && (has || cur)) { push(); cur = ""; has = false; first = null; }   // `deploy&>log`
    if (first === null) first = false;
    cur += c;
  }
  if (has || cur) push();
  return out;
}
// What xargs makes of its input: blanks and newlines separate items, quotes and backslashes are removed, and
// `#`, `<`, `>`, `&` are ordinary characters. → {items, lines} (lines: one item per input line, as in replace mode).
export function xargsInput(text) {
  const read = (chunk, byLine) => {
    const out = [];
    let cur = "";
    let has = false;
    let quote = null;
    for (let i = 0; i < chunk.length; i += 1) {
      const c = chunk[i];
      if (quote) { if (c === quote) quote = null; else cur += c; continue; }
      if (c === "'" || c === '"') { quote = c; has = true; continue; }
      if (c === "\\") { cur += chunk[i += 1] || ""; has = true; continue; }
      if (c === "\n" || (!byLine && /\s/.test(c))) { if (has || cur.trim()) out.push(byLine ? cur.trim() : cur); cur = ""; has = false; continue; }
      cur += c;
    }
    if (has || cur.trim()) out.push(byLine ? cur.trim() : cur);
    return out;
  };
  return { items: read(text, false), lines: read(text, true) };
}
// A word that is a redirection, in bash's and zsh's spellings (`>|`, `>>|`, `>!`, `>&|`, `>>&`); [1] is its target when glued on.
const REDIRECT = /^(?:\d+|&)?(?:<<<|<&|<>|<|>>?(?:&[|!]|[|!&])?)(.*)$/s;
// The words a program receives: redirections (`2>&1`, `> file`, `< file`, here-document markers) taken out.
export function withoutRedirects(w, bare) {
  const out = [];
  for (let i = 0; i < w.length; i += 1) {
    const m = bare[i] ? w[i].match(REDIRECT) : null;
    if (!m) { out.push(w[i]); continue; }
    if (m[1] === "") i += 1;   // the target is the next word
  }
  return out;
}

// The program a segment really runs. → {prog, args, via:[wrappers], unreadable?} or null (nothing runs).
const trimEnds = (x) => x.replace(/^[({]+(?=.)/, "").replace(/(?<=.)[)};]+$/, "");
export function program(w0) {
  let w = w0.map(trimEnds);
  const via = [];
  const assigns = [];   // NAME=value words in front of the program, and those handed to `env`
  for (let guard = 0; guard < 12; guard += 1) {
    while (w.length && (KEYWORDS.has(w[0]) || ASSIGN.test(w[0]) || /\(\)$/.test(w[0]))) { if (ASSIGN.test(w[0])) assigns.push(w[0]); w = w.slice(1); }
    if (!w.length) return null;
    const name = basename(w[0]).replace(/(?<=.)@[^/]*$/, "");
    const spec = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : null;
    if (!spec) return { prog: name, raw: w[0], args: w.slice(1), via, assigns, unreadable: /^[$`]/.test(w[0]) && !/\/[A-Za-z0-9._-]+$/.test(w[0]) };
    let i = 1;
    if (name === "command" && /^-[vV]$/.test(w[1] || "")) return null;   // a lookup, nothing runs
    if (name === "npx" || name === "bunx") { const c = w.findIndex((x, k) => k > 0 && (x === "-c" || x === "--call")); if (c > 0 && w[c + 1]) return { prog: "sh", raw: "sh", args: ["-c", w[c + 1]], via: [...via, name], assigns }; }
    let positional = spec.skip || 0;
    let sub = false;
    let respelled = null;
    for (; i < w.length; i += 1) {
      const x = w[i];
      if (x === "--") { i += 1; break; }
      if (name === "env") {   // env -S "prog args" · -S"prog args" · --split-string=… · -iS …: the operand is the command line
        const m = x.match(/^--split-string(?:=(.*))?$/s) || x.match(/^-[A-Za-z0-9]*?S(.*)$/s);
        if (m && !/^-[A-Za-z0-9]*[uCP]/.test(x.startsWith("--") ? "" : x.slice(0, x.indexOf("S")))) {
          const operand = m[1] !== undefined && m[1] !== "" ? m[1].replace(/^=/, "") : w[i + 1] || "";
          respelled = [...words(operand), ...w.slice(m[1] !== undefined && m[1] !== "" ? i + 1 : i + 2)];
          break;
        }
      }
      if (x.startsWith("-") && x.length > 1) { if ((spec.values || []).includes(x)) i += 1; continue; }
      if (spec.assigns && ASSIGN.test(x)) { assigns.push(x); continue; }
      if (spec.sub && !sub && spec.sub.includes(x)) { sub = true; continue; }
      if (positional > 0) { positional -= 1; continue; }
      break;
    }
    if (spec.need && !sub) return { prog: name, raw: w[0], args: w.slice(1), via, assigns, unreadable: false };
    via.push(name);
    w = respelled || w.slice(i);
  }
  return { prog: "", raw: w[0] || "", args: w.slice(1), via, assigns, unreadable: true };   // more wrappers than this reads: not "nothing runs"
}

// Flags of the guarded tools that take a value (the word after them is never a subcommand) and flags that never
// take one (the word after them always is). A word after any other flag may be either: both readings are tried.
const TOOL_VALUES = {
  vercel: ["--cwd", "--scope", "-S", "--token", "-t", "--local-config", "-A", "--global-config", "-Q", "--team", "-T"],
  supabase: ["--workdir", "--project-ref", "--profile", "--dns-resolver", "--network-id", "-o", "--output", "--db-url", "-p", "--password", "-s", "--schema", "--env-file"],
  wrangler: ["-c", "--config", "-e", "--env", "--cwd", "--name", "--outdir", "--compatibility-date", "--env-file"],
  gh: ["-R", "--repo", "--hostname", "-q", "--jq", "-t", "--template", "-H", "--header", "-X", "--method", "-f", "-F", "--field", "--raw-field", "--input", "--cache", "-b", "--body", "-r", "--ref"],
  fastlane: ["--env"], firebase: ["--project", "-P", "--only", "--except", "--config", "-c", "--token"],
  gradlew: ["-p", "--project-dir", "-b", "--build-file", "-c", "--settings-file", "-g", "--gradle-user-home", "-I", "--init-script", "--max-workers", "-x", "--exclude-task"],
};
TOOL_VALUES.gradle = TOOL_VALUES.gradlew;
const TOOL_BOOLS = {
  vercel: ["--debug", "-d", "--yes", "-y", "--no-color", "--force", "-f", "--prod", "--prebuilt"],
  supabase: ["--debug", "--yes", "--linked", "--local", "--dry-run", "--include-all", "--include-roles", "--include-seed", "--no-verify-jwt", "--use-api", "--experimental", "--create-ticket"],
  wrangler: ["--dry-run", "--minify", "--keep-vars", "--remote", "--local", "--yes", "-y"],
  gh: ["--paginate", "--squash", "--merge", "--rebase", "--auto", "--delete-branch", "-d", "--admin", "--failed", "--debug", "--web", "-w", "-i", "--include", "--silent", "--verbose"],
  fastlane: ["--verbose", "--capture_output", "--troubleshoot"],
  gradlew: ["--info", "--debug", "--stacktrace", "--no-daemon", "--daemon", "--offline", "-q", "--quiet", "--continue", "--parallel", "--scan", "-i", "-d", "-s"],
};
TOOL_BOOLS.gradle = TOOL_BOOLS.gradlew;
// Positional words: a word right after a flag (no `=`) may be that flag's value, unless the tables above say.
function positionals(args, prog = "") {
  const values = Object.hasOwn(TOOL_VALUES, prog) ? TOOL_VALUES[prog] : [];
  const bools = Object.hasOwn(TOOL_BOOLS, prog) ? TOOL_BOOLS[prog] : [];
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith("-") && args[i].length > 1) continue;
    const prev = i > 0 ? args[i - 1] : "";
    const afterFlag = prev.startsWith("-") && prev.length > 1 && !prev.includes("=");
    if (afterFlag && values.includes(prev)) continue;
    out.push({ word: args[i], maybeValue: afterFlag && !bools.includes(prev) });
  }
  return out;
}
const wordMatch = (pattern, word) => (pattern.endsWith("*") ? word.startsWith(pattern.slice(0, -1)) : word === pattern);
const hasFlag = (args, list) => args.some((a) => a.startsWith("-") && list.some((f) => wordMatch(f, flagName(a)) || wordMatch(f, a)));
// Is a switch such as --dry-run really on? Only the bare flag or an explicit true value counts, and the last
// mention decides: `--dry-run=false`, `--dry-run 0`, `--no-dry-run` or a later repeat that switches it off is off.
function flagOn(args, list) {
  let on = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (!a.startsWith("-")) continue;
    const name = flagName(a);
    if (name.startsWith("--no-") && list.some((f) => wordMatch(f, `--${name.slice(5)}`))) { on = false; continue; }
    if (!list.some((f) => wordMatch(f, name))) continue;
    if (a.includes("=")) on = /^(?:true|1)$/i.test(a.slice(a.indexOf("=") + 1));
    else on = !(i + 1 < args.length && !args[i + 1].startsWith("-") && /^(?:false|0|no|off)$/i.test(args[i + 1]));
  }
  return on;
}
// Is there a reading of the positionals that starts with `sub`? A possible flag value may be skipped, a plain word
// may not. So `db --flag x push` is `db push`, and an ambiguous line counts as the guarded command.
function startsWithSub(pos, sub) {
  const from = (i, k) => (k === sub.length ? true : i >= pos.length ? false : (wordMatch(sub[k], pos[i].word) && from(i + 1, k + 1)) || (pos[i].maybeValue && from(i + 1, k)));
  return from(0, 0);
}
// Does `test` hold for every reading (each possible flag value kept as a word, or dropped)? Used where a wrong
// guess would let something through: more readings than this checks count as "no".
function everyReading(pos, test) {
  const maybe = pos.map((x, i) => (x.maybeValue ? i : -1)).filter((i) => i >= 0);
  if (maybe.length > 8) return false;
  for (let mask = 0; mask < 2 ** maybe.length; mask += 1) {
    if (!test(pos.filter((x, i) => !x.maybeValue || !(mask & (1 << maybe.indexOf(i)))).map((x) => x.word))) return false;
  }
  return true;
}
// `gh api`: does the request change something? An explicit method decides; fields or a body make it a POST, except
// a GraphQL request whose query is a query.
export function ghApiWrite(args) {
  let method = null;
  let input = false;
  const fields = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    const long = a.match(/^--(method|field|raw-field|input)(?:=(.*))?$/s);
    const short = !a.startsWith("--") && a.match(/^-[A-Za-z]*?([XfF])(.*)$/s);
    const name = long ? long[1] : short ? short[1] : null;
    if (!name) continue;
    let value = long ? long[2] : short[2] || undefined;
    if (value === undefined) { value = args[i + 1] ?? ""; i += 1; }
    if (name === "method" || name === "X") method = value.replace(/^=/, "").toUpperCase();
    else if (name === "input") input = true;
    else fields.push(value);
  }
  if (method) return !["GET", "HEAD"].includes(method);
  if (input) return true;
  if (!fields.length) return false;
  if (positionals(args, "gh").some((x) => x.word === "graphql")) { const q = fields.find((f) => /^query=/.test(f)); return !q || !/^query=\s*(query\b|\{)/.test(q) || /\bmutation\b/.test(q); }
  return true;
}
export function ruleMatches(rule, prog, args) {
  if (rule.script) {
    let rest = null;
    if (prog === rule.script) rest = args;
    else if (SHELLS.has(prog) || Object.hasOwn(INLINE, interpreter(prog)) || JS_RUNNERS.has(interpreter(prog))) { const i = args.findIndex((a) => !a.startsWith("-")); if (i >= 0 && basename(args[i]) === rule.script) rest = args.slice(i + 1); }
    if (!rest) return false;
    return !rule.sub || startsWithSub(positionals(rest), rule.sub);
  }
  if (rule.tool !== prog) return false;
  if (rule.notFlag && flagOn(args, rule.notFlag)) return false;
  if (rule.anyFlag) return hasFlag(args, rule.anyFlag);
  const pos = positionals(args, prog);
  if (rule.anyWord) return pos.some((x) => rule.anyWord.some((w) => wordMatch(w, x.word.split(":").pop())));
  if (rule.needFlag && !hasFlag(args, rule.needFlag)) return false;
  if (rule.when === "ghApiWrite" && !ghApiWrite(args)) return false;
  if (rule.unless) {
    // Default-deny: read-only only when every reading starts with a read-only form (or nothing but a version flag).
    const version = args.some((a) => ["--version", "-v", "-V", "--help", "-h"].includes(a));
    return !everyReading(pos, (w) => (w.length ? rule.unless.some((u) => u.split(" ").every((x, k) => w[k] === x)) : version));
  }
  return !rule.sub || startsWithSub(pos, rule.sub);
}
const describe = (rule) => (rule.script ? `${rule.script}${rule.sub ? ` ${rule.sub.join(" ")}` : ""}` : `${rule.tool}${rule.sub ? ` ${rule.sub.join(" ")}` : ""}${rule.needFlag ? ` with ${rule.needFlag.join(" or ")}` : ""}${rule.anyFlag ? ` ${rule.anyFlag.join(" or ")}` : ""}${rule.anyWord ? ` ${rule.anyWord.join(" or ")}` : ""}${rule.when === "ghApiWrite" ? " with a method, fields or a body that change something" : ""}${rule.unless ? " (anything but its read-only subcommands)" : ""}`);

// "Bash(supabase db reset --linked *)" → a word rule. git push rules and the go.mjs ask rule give null.
export function patternToRule(pattern) {
  const body = String(pattern).replace(/^Bash\(/, "").replace(/\)$/, "").replace(/:\*$/, " *").trim();
  const p = program(body.split(/\s+/).filter((x) => x !== "*"));
  if (!p || !p.prog || p.prog === "git") return null;
  const firstPath = p.args.find((a) => !a.startsWith("-"));
  if ((SHELLS.has(p.prog) || p.prog === "node") && firstPath && /\.(sh|mjs|js|cjs|rb|py)$/.test(firstPath)) {
    if (basename(firstPath) === "go.mjs") return null;
    const rest = p.args.slice(p.args.indexOf(firstPath) + 1);
    return { script: basename(firstPath), ...(rest.filter((a) => !a.startsWith("-")).length ? { sub: rest.filter((a) => !a.startsWith("-")) } : {}) };
  }
  if (/\.(sh|mjs)$/.test(p.prog)) return p.prog === "go.mjs" ? null : { script: p.prog, ...(p.args.length ? { sub: p.args.filter((a) => !a.startsWith("-")) } : {}) };
  const sub = p.args.filter((a) => !a.startsWith("-"));
  const flags = p.args.filter((a) => a.startsWith("-"));
  if (!sub.length && flags.length) return { tool: p.prog, anyFlag: flags };
  return { tool: p.prog, ...(sub.length ? { sub } : {}), ...(flags.length ? { needFlag: flags } : {}) };
}

// ── git ───────────────────────────────────────────────────────────────────────────────────────────────────
// A word the shell rewrites before the program gets it: a variable, a substitution, a glob, a brace expansion.
const SHELL_MADE = /[$`*?]|\[[^\]\s]+\]|\{[^{}\s]*(?:,|\.\.)[^{}\s]*\}/;
// For a guarded tool (git, and every tool that has rules): does a word that is not literal stand where the
// subcommand is read, or does xargs supply the subcommand? Then no rule can be matched against the line, and
// "a known tool, no matching rule" would let it through. → what is wrong, or null.
//   args: the words as written (program() takes brackets off the ends of a word, which would undo `{a,b}`)
//   toolRules: the rules of this tool · xargs: null, or the replace mark of the xargs in front ("{}" by default)
export function subcommandUnread(prog, args, toolRules = [], xargs = null) {
  const made = (x) => SHELL_MADE.test(x) || Boolean(xargs && x.includes(xargs));
  const say = (x) => (SHELL_MADE.test(x) ? `\`${x.slice(0, 40)}\` stands where the subcommand of \`${prog}\` is read, and the shell fills it in at run time`
    : `the xargs mark \`${xargs}\` stands where the subcommand of \`${prog}\` is read, and xargs fills it in at run time`);
  if (prog === "git") {
    const g = gitParts(args);
    if (g.sub && made(g.sub)) return say(g.sub);
    return xargs !== null && !g.sub ? "the subcommand of `git` comes from xargs, not from this line" : null;
  }
  // A word after a flag may be that flag's value; it counts here only when it holds a variable or a substitution.
  const cand = positionals(args, prog).filter((x) => !x.maybeValue || /[$`]/.test(x.word)).map((x) => x.word);
  const longer = (n) => toolRules.some((r) => r.sub && r.sub.length > n && r.sub.slice(0, n).every((s, k) => wordMatch(s, cand[k])));
  const i = cand.findIndex(made);
  if (i === 0 || (i > 0 && longer(i))) return say(cand[i]);
  if (xargs !== null && i < 0 && (cand.length === 0 || longer(cand.length))) return `the subcommand of \`${prog}\` comes from xargs, not from this line`;
  return null;
}
function gitParts(args) {
  let i = 0;
  let dir = null;
  const cfg = [];
  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "-C") dir = args[i + 1] || null;
    if (args[i] === "-c") cfg.push(args[i + 1] || "");
    i += GIT_VALUE_FLAGS.has(args[i]) ? 2 : 1;
  }
  return { dir, cfg, sub: args[i] || null, rest: args.slice(i + 1) };
}
const names = (ref) => ref.replace(/^(?:refs\/)?heads\//, "");
const RISKY_CONFIG = /^(alias\.|remote\.[^.]*\.(push|pushurl|url)|push\.default|branch\.[^.]*\.(merge|remote|pushremote)|url\.|remote\.pushdefault)/i;

// A push that can move the production branch. `here()` answers {branch, upstream, pushDefault, remotePush} or {}.
// A destination that cannot be read (a variable, a wildcard, an unknown current branch) is treated as production.
function pushReason(rest, prod, here) {
  const all = [].concat(prod);
  const production = all[0];
  const isProd = (name) => all.includes(name);
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === "--all" || a === "--mirror" || a === "--branches") return `\`git push ${a}\` pushes every branch, ${production} included`;
    if (a === "--") { positional.push(...rest.slice(i + 1)); break; }
    if (a.startsWith("-")) { if (PUSH_VALUE_FLAGS.has(a)) i += 1; continue; }
    positional.push(a);
  }
  let refspecs = positional.slice(1);
  if (!refspecs.length) {
    const { branch, upstream, pushDefault, remotePush } = here();
    if (pushDefault === "matching") return "no refspec was given and push.default is matching, which pushes every branch with the same name on the remote";
    if (remotePush && remotePush.length) refspecs = remotePush;
    else {
      if (!branch) return "no refspec was given and the current branch could not be read, so the destination is unknown";
      if (isProd(branch)) return `the current branch is ${branch}`;
      if (upstream && isProd(names(upstream.replace(/^[^/]+\//, "")))) return `the current branch pushes to ${names(upstream.replace(/^[^/]+\//, ""))} (its upstream)`;
      return null;
    }
  }
  for (const raw of refspecs) {
    const spec = raw.replace(/^\+/, "");
    if (spec === ":") return `the refspec ${raw} pushes every matching branch, ${production} included`;
    let dst = spec.includes(":") ? spec.slice(spec.lastIndexOf(":") + 1) : spec;
    if (spec.includes(":") && dst === "") return `the refspec ${raw} has an empty destination, so the destination cannot be checked`;
    if (dst === "HEAD" || dst === "@") { dst = here().branch; if (!dst) return `the refspec ${raw} depends on the current branch, which could not be read`; }
    if (/[$`]/.test(dst)) return `the destination of the refspec ${raw} is a variable and cannot be checked`;
    if (/[{},]/.test(raw)) return `the refspec ${raw} is expanded by the shell (braces), so its destinations cannot be checked`;
    if (/[*?[]/.test(dst)) return `the refspec ${raw} has a wildcard destination, which can include ${production}`;
    if (isProd(names(dst))) return spec.startsWith(":") ? `the refspec ${raw} deletes ${names(dst)}` : `the refspec ${raw} writes to ${names(dst)}`;
  }
  return null;
}
// Kept for callers and tests that hand over one segment: null, or why this is a production push.
export function productionPush(segment, production, current) {
  const p = program(words(segment));
  if (!p || p.prog !== "git") return null;
  const g = gitParts(p.args);
  if (g.sub !== "push") return null;
  if (p.via.includes("xargs")) return "its arguments come from xargs and cannot be read";
  return pushReason(g.rest, production, () => current(g.dir) || {});
}

// ── other readers ─────────────────────────────────────────────────────────────────────────────────────────
const hostOf = (text) => { const m = String(text).match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s]+)/i); return m ? m[1].toLowerCase() : null; };
const hostListed = (host, list) => list.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) : host === h));
// Short options of curl that take a value (the rest of the cluster, or the next word).
const CURL_VALUE = "XdFTHouAebcmwxKErCyYzEDQtPhU";
function httpWrite(prog, args, hosts) {
  if (!HTTP_CLIENTS.has(prog)) return null;
  const schemeless = (a) => { const m = String(a).match(/^(?:[^@/\s]*@)?([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::\d+)?(?:[/?#]|$)/); return m ? m[1].toLowerCase() : null; };
  const targets = [];
  let verb = null;
  let data = false;
  const value = (flag, v) => {
    if (/^(-X|--request|--method)$/.test(flag)) verb = String(v).toUpperCase();
    else if (/^(-d|-F|-T|--data|--data-[a-z-]+|--json|--form|--form-string|--upload-file|--post-data|--post-file|--body-data|--body-file)$/.test(flag)) data = true;
    else if (flag === "--url") targets.push(v);
  };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      const takes = /^--(request|method|data|data-[a-z-]+|json|form|form-string|upload-file|post-data|post-file|body-data|body-file|url)$/.test(name);
      if (eq > 0) value(name, a.slice(eq + 1)); else if (takes) { value(name, args[i + 1] || ""); i += 1; }
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {   // a cluster: -sSfXPOST, -sd @body, -sT file
      for (let k = 1; k < a.length; k += 1) {
        if (!CURL_VALUE.includes(a[k])) continue;
        const rest = a.slice(k + 1);
        value(`-${a[k]}`, rest || args[i + 1] || "");
        if (!rest) i += 1;
        break;
      }
      continue;
    }
    if (["http", "https", "xh"].includes(prog) && /^(POST|PUT|PATCH|DELETE)$/i.test(a)) { verb = a.toUpperCase(); continue; }
    if (["http", "https", "xh"].includes(prog) && /^[^=:@\s]+(:=|=|@)/.test(a) && !a.includes("://")) { data = true; continue; }   // httpie body fields
    targets.push(a);
  }
  const target = targets.map((t) => hostOf(t) || schemeless(t)).find((h) => h && hostListed(h, hosts));
  if (!target) return null;
  if ((verb && !["GET", "HEAD", "OPTIONS"].includes(verb)) || data) return `sends a write request to ${target}`;
  return null;
}
const DB_ENV = ["PGHOST", "PGHOSTADDR", "PGSERVICE", "MYSQL_HOST", "DATABASE_URL", "PGDATABASE"];
function remoteDatabase(prog, args, localHosts, env = {}) {
  if (!DB_CLIENTS.has(prog)) return null;
  const local = (h) => LOCAL_HOSTS.has(h) || localHosts.includes(h) || h.startsWith("/");
  for (const name of DB_ENV) {
    if (!Object.hasOwn(env, name)) continue;
    const v = String(env[name]);
    if (/[$`]/.test(v)) return `gets its database address from ${name}, set to a value that cannot be read`;
    if (name === "PGSERVICE") return `connects to the service named in PGSERVICE, whose host the guard cannot read`;
    if (name === "DATABASE_URL" || name === "PGDATABASE") { const h = hostOf(v); if (h && !local(h)) return `connects to the database at ${h} (from ${name})`; continue; }
    if (v && !v.split(",").every((h) => local(h.trim().toLowerCase()))) return `connects to the database host in ${name}`;
  }
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (/[$`]/.test(a) && (/URL|URI|DSN|DATABASE|HOST|CONN/i.test(a) || i === 0 || /^(-h|--host|-d|--dbname|--uri|-u)$/.test(args[i - 1] || ""))) return "is given a database address in a variable, which cannot be checked";
    const url = hostOf(a);
    if (url && !local(url)) return `connects to the database at ${url}`;
    const flagged = /^(-h|--host)$/.test(args[i - 1] || "") ? a : (a.match(/^--host=(.+)$/) || a.match(/^-h(.+)$/) || [])[1];
    if (flagged && prog !== "redis-cli" && !local(flagged.toLowerCase())) return `connects to the database host ${flagged}`;
    if (flagged && prog === "redis-cli" && /^(-h)$/.test(args[i - 1] || "") && !local(flagged.toLowerCase())) return `connects to the host ${flagged}`;
    const kv = a.match(/\bhost(?:addr)?=([^\s]+)/);
    if (kv && !local(kv[1].toLowerCase())) return `connects to the database host ${kv[1]}`;
    const service = a.match(/(?:^|\s)service=([^\s]+)/);
    if (service) return `connects to the service ${service[1]} (a connection service file names the host, which the guard cannot read)`;
  }
  return null;
}
// `cp -t <dir> a b`, `mv --target-directory=<dir> a`: the folder is named first and every other word is a source.
// Every word that could be that folder is returned (`--` and options that take a value are not followed), so
// callers use the list only to judge more words and more places, never fewer.
function targetDirs(args) {
  const out = [];
  args.forEach((a, k) => {
    const long = /^--t[a-z-]*(?:=(.*))?$/s.exec(a);   // --target-directory and its abbreviations
    if (long) { if (long[1]) out.push(long[1]); else if (long[1] === undefined && args[k + 1]) out.push(args[k + 1]); return; }
    if (/^--/.test(a)) return;
    const short = /^-[a-zA-Z]*?t(.*)$/s.exec(a);       // -t <dir>, -t<dir>, and a t inside a cluster of short options
    if (short) { if (short[1]) out.push(short[1]); if (args[k + 1]) out.push(args[k + 1]); }
  });
  return [...new Set(out)];
}
// The one spelling where the folder is certain: the option is the first word after the program (`mv -t <dir> a b`).
function sureTargetDir(args) {
  const a = args[0] || "";
  const m = /^--target-directory=(.+)$/s.exec(a);
  return m ? m[1] : (a === "-t" || a === "--target-directory") && args[1] ? args[1] : /^-t.+/.test(a) ? a.slice(2) : null;
}
const CREDENTIAL = /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$|\.(p8|p12|pem|jks|keystore|mobileprovision)$|(^|\/)key\.properties$|service-account[^/]*\.json$|(^|\/)\.dev\.vars$|(^|\/)\.npmrc$|(^|\/)\.appstoreconnect\/|(^|\/)\.playstore\/|(^|\/)\.play\/.*\.json$/;
function credentialRead(prog, args, slug) {
  if (!READERS.has(prog)) return null;
  const own = slug ? new RegExp(`(^|/)\\.${slug.replace(/[^a-z0-9-]/g, "")}/`) : null;
  let files = args.filter((a) => !a.startsWith("-"));
  if (prog === "cp" && files.length >= 2 && !targetDirs(args).length) files = files.slice(0, -1);   // the last word is where the copy goes: `cp .env.example .env.local` reads the example
  const hit = files.find((a) => CREDENTIAL.test(a) || (own && own.test(a)));
  return hit ? `reads the credential file ${hit}` : null;
}
// Redirect targets of a segment: `> f`, `>> f`, `2> f`, `>| f`, `&> f`.
function redirectTargets(w) {
  const out = [];
  w.forEach((x, i) => { const m = x.match(/^(?:\d+|&)?(?:<>|>>?(?:&[|!]|[|!])?)(.*)$/); if (m) out.push(m[1] && m[1] !== "&" ? m[1] : w[i + 1] || ""); });
  return out.filter(Boolean);
}

const LITERAL = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`]*)`/g;

// ── tickets: "the hook saw this exact go line" ───────────────────────────────────────────────────────────
// When the hook accepts a go line it leaves a one-use ticket named by a hash of the arguments go.mjs will get.
// go.mjs --go takes and deletes the ticket, and refuses without one unless a person runs it in a terminal. So a
// go line inside a script file, which no hook and no permission prompt ever saw, does not run.
// A ticket is a file an agent could write by hand, like the log: this stops mistakes, not forgery.
// A ticket belongs to the one tool call it was written for: every hook call first removes whatever is left (a
// ticket whose prompt was denied, or that was never spent), so nothing later can use it, and it lasts two minutes.
// Do the engine files under tools/gloop/ still have the content the installer wrote (sha256 in
// engine.lock.json)? → the paths that differ, are missing, or are not listed although `need` names them.
// An automatic release runs these files with nobody asked, so it runs only when they are what was installed.
export function engineDrift(root, need = ["tools/gloop/release-web.mjs"]) {
  let lock;
  try { lock = JSON.parse(readFileSync(join(root, "tools", "gloop", "engine.lock.json"), "utf8")); } catch { return ["tools/gloop/engine.lock.json (missing or unreadable)"]; }
  const listed = {};
  for (const info of Object.values((lock && lock.pieces) || {})) for (const [rel, want] of Object.entries((info && info.files) || {})) if (rel.startsWith("tools/gloop/")) listed[rel] = want;
  const out = need.filter((rel) => !Object.hasOwn(listed, rel)).map((rel) => `${rel} (not in engine.lock.json)`);
  for (const [rel, want] of Object.entries(listed)) {
    let have = null;
    try { have = createHash("sha256").update(readFileSync(join(root, rel))).digest("hex"); } catch { /* gone */ }
    if (have !== want) out.push(have === null ? `${rel} (missing)` : rel);
  }
  return out.sort();
}
// The owner's standing ruling for automatic website releases is one line in docs/decisions.md, in exactly this
// form; the most recent one decides. Any line that names the key is the owner's to write.
export const RULING_FORM = "YYYY-MM-DD webAutoRelease: approved";
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Pure: what is wrong with the date of a ruling line (both YYYY-MM-DD)? A date that is not in the calendar, or one
 *  after today: a ruling is a record of something the owner decided, so it cannot be dated ahead. → text or null */
export function dateProblem(date, today = localDay()) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) return "is not a calendar date";
  return date > today ? `is dated after today (${today})` : null;
}
/** Pure: does the text of docs/decisions.md carry the owner's ruling? The most recent ruling line decides (later
 *  date; same date: the later line), and one line with a refused date switches the ruling off until the owner
 *  corrects it. The same rule as rulingOf in the release piece's release-summary.mjs. → { ok, why, line } */
export function rulingState(text, today = localDay()) {
  let best = null;
  for (const raw of String(text == null ? "" : text).split("\n")) {
    const m = raw.match(/^\s*(?:[-*]\s+)?(\d{4}-\d{2}-\d{2}) webAutoRelease: (approved|revoked)\s*$/);
    if (!m) continue;
    const line = `${m[1]} webAutoRelease: ${m[2]}`;
    const problem = dateProblem(m[1], today);
    if (problem) return { ok: false, line, why: `a ruling line in docs/decisions.md is refused: \`${line}\` ${problem}` };
    if (!best || m[1] >= best.date) best = { date: m[1], state: m[2], line };
  }
  if (!best) return { ok: false, line: null, why: `docs/decisions.md does not record the owner's ruling (one line, exactly \`${RULING_FORM}\`, written by the owner)` };
  if (best.state !== "approved") return { ok: false, line: best.line, why: `the most recent ruling in docs/decisions.md revokes it (\`${best.line}\`)` };
  return { ok: true, line: best.line, why: "" };
}
const rulingLines = (text) => String(text).split("\n").filter((l) => /webautorelease/i.test(l)).map((l) => l.trim());
export const AUTO_RELEASE = /^node tools\/gloop\/release-web\.mjs release --expect [0-9a-f]{7,40}$/;
export const TICKET_MS = 2 * 60 * 1000;    // from the prompt appearing to go.mjs starting
export const ticketDir = (root) => join(root, ".gloop", "go-tickets");
export const ticketName = (argv) => `${createHash("sha256").update(JSON.stringify(argv.map(String))).digest("hex").slice(0, 40)}.json`;
function clearTickets(root) {
  let names = [];
  try { names = readdirSync(ticketDir(root)); } catch { return; }   // no folder yet: nothing to clear
  for (const f of names) { try { unlinkSync(join(ticketDir(root), f)); } catch { /* go.mjs took it just now */ } }
}
function writeTicket(root, argv, mode) {
  const dir = ticketDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, ticketName(argv)), `${JSON.stringify({ at: Date.now(), mode: mode || null })}\n`, { mode: 0o600 });
}

// The production branch, and the names that mean production wherever no other branch has that role.
export function productionBranches(config = {}) {
  const b = config.branches || {};
  const production = (typeof b.production === "string" && b.production) || "main";
  const integration = typeof b.integration === "string" && b.integration !== production ? b.integration : null;
  return [...new Set([production, ...["main", "master"].filter((x) => x !== integration)])];
}
// What git would do with a push from this directory: {branch, upstream, pushDefault, remotePush}.
export function gitState(at) {
  const ask = (args) => { const r = spawnSync("git", args, { cwd: at, encoding: "utf8", timeout: 5000 }); return r.status === 0 ? r.stdout.trim() : null; };
  const branch = ask(["symbolic-ref", "--short", "-q", "HEAD"]);
  const remote = (branch && ask(["config", "--get", `branch.${branch}.pushRemote`])) || ask(["config", "--get", "remote.pushDefault"]) || (branch && ask(["config", "--get", `branch.${branch}.remote`])) || "origin";
  const remotePush = (ask(["config", "--get-all", `remote.${remote}.push`]) || "").split("\n").filter(Boolean);
  return { branch, upstream: ask(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]), pushDefault: ask(["config", "--get", "push.default"]), remotePush };
}
// Does this one command move a production branch on the remote? → why, or null. Used for the command behind a go:
// the release script checks the stamp, the ledger and the commit, and a raw push or API call would skip all three.
// Not read: `gh pr merge` (its base branch is on the remote), an alias, a script.
export function movesProduction(argv, prods, here = () => ({})) {
  const p = program(argv);
  if (!p) return null;
  const all = [].concat(prods);
  if (p.prog === "git") {
    const g = gitParts(p.args);
    const risky = g.cfg.find((c) => RISKY_CONFIG.test(c));
    if (risky) return `it passes git the setting ${risky.split("=")[0]}, which can send the push somewhere else`;
    if (g.sub === "push") return pushReason(g.rest, all, () => here(g.dir) || {});
    if (g.sub === "send-pack") return "git send-pack writes branches on the remote directly";
    if ((g.sub === "subtree" || g.sub === "lfs") && g.rest[0] === "push" && g.rest.some((a) => all.includes(names(a.replace(/^\+/, "").split(":").pop())) || /[$`*]/.test(a))) return `git ${g.sub} push names ${all[0]}`;
  }
  if (p.prog === "gh" && positionals(p.args, "gh").some((x) => x.word === "api") && ghApiWrite(p.args)) {
    const hit = p.args.find((a) => !a.startsWith("-") && (/(^|\/)merges$/.test(a) || all.some((b) => a.includes(`git/refs/heads/${b}`) || a.includes(`/branches/${b}`))));
    if (hit) return `it writes to ${hit} through the GitHub API`;
  }
  return null;
}
// The one spelling of a consented command that the permission rule in .claude/settings.json covers.
export const GO_PREFIX = "node tools/gloop/go.mjs --go ";

// ── verdict ───────────────────────────────────────────────────────────────────────────────────────────────
// ctx: { production, cwd, goPath, protectedFiles, releaseWeb, hosts, localHosts, slug, current(dir, cwd) }.
// patterns: ask rules ("Bash(…)") and/or rule objects. → {block, reason, segment, kind}
// kind: "go" (needs the owner's go) · "unreadable" (spell it so it can be read) · "protected" · "credential"
export function verdict(command, patterns = [], ctx = {}, depth = 0, state = null, mode = "fresh") {
  // A piece's rule for a tool and subcommand the built-in list already knows is dropped: the built-in rule
  // carries the exceptions (--dry-run, --local, the read-only forms) that an ask rule cannot express.
  const known = (r) => r.tool && RULES.some((b) => b.tool === r.tool && (b.unless || (b.sub && r.sub && b.sub.join(" ") === r.sub.join(" ") && (b.notFlag || b.needFlag || b.when))));
  const rules = [...RULES, ...patterns.map((p) => (typeof p === "string" ? patternToRule(p) : p)).filter(Boolean).filter((r) => !known(r))];
  const prods = [...new Set([ctx.production || "main", ...["main", "master"].filter((b) => b !== ctx.integration)])];
  const production = prods[0];
  const isProd = (name) => prods.includes(name);
  const hosts = [...HOSTS, ...(ctx.hosts || [])];
  const st = state || { cwd: ctx.cwd || null, cwdKnown: true, branch: undefined, touchedProduction: null, gitChanged: null, docs: [], env: {} };
  if (!st.docs) st.docs = [];
  if (!st.env) st.env = {};
  const toolNames = [...new Set(rules.flatMap((r) => (r.tool ? [r.tool] : r.script ? [r.script] : [])))];
  const ruleTools = new Set(rules.filter((r) => r.tool).map((r) => r.tool));
  // What the parser cannot read is blocked only when the text also names a guarded program, a push or a listed
  // host; otherwise it passes, so ordinary work is not stopped (see "What the guard does not catch").
  const named = (text) => mentions(text, toolNames, hosts);
  const setEnv = (word) => { const eq = word.indexOf("="); st.env[word.slice(0, eq)] = word.slice(eq + 1); };
  const block = (segment, reason, kind = "go") => ({ block: true, reason, segment, kind });
  // Deeper nesting than this follows is not "nothing there": the unreadable rule applies.
  if (depth > 6) return named(command) ? block(command.trim().split("\n")[0], `is nested deeper than the guard follows and names \`${named(command)}\``, "opaque") : { block: false };
  let accepted = null;   // the arguments of an accepted go line (top level only)
  // mode: "fresh" a command line as the shell gets it · "prepared" text cut out of a line that was already prepared
  // (a substitution) · "literal" a string taken out of program code, where an open quote means nothing
  const pre = mode === "prepared" ? { text: command, open: false } : prepare(command, st.docs);
  if (pre.open && mode === "fresh" && named(command)) return block(command.trim().split("\n")[0], `ends inside an open quote or an unclosed $( … ) and names \`${named(command)}\`, so the guard cannot tell what runs`, "opaque");
  if (pre.ansi) {
    // $'…' quoting is not decoded here, so what follows it may be read as quoted when it is not. The unreadable
    // rule: blocked when the raw text names something guarded (a program, a push, a listed host, one of the files
    // the gate depends on), passed otherwise.
    const file = [...(ctx.protectedFiles || []), ...(ctx.decisionsFile ? [ctx.decisionsFile] : []), ...(ctx.ticketDir ? [ctx.ticketDir] : [])].map((f) => basename(f)).find((b) => b && command.includes(b));
    const name = named(command) || file;
    if (name) return block(command.trim().split("\n")[0], `uses $'…' quoting, which the guard does not decode (an escaped apostrophe in it can hide what follows), and names \`${name}\`. Write that string with ordinary quotes`, "opaque");
  }
  const parts = split(pre.text);
  for (let n = 0; n < parts.length; n += 1) {
    const seg = parts[n].text;
    // Substitutions run before anything else in the segment, go.mjs or not, so they are checked first.
    const subs = {};
    for (const inner of substitutions(seg, subs)) { const v = verdict(inner, patterns, ctx, depth + 1, { ...st }, "prepared"); if (v.block) return v; }
    if (subs.open && named(seg)) return block(seg, `has a $( … ) or a backtick substitution that is never closed and names \`${named(seg)}\`, so the guard cannot tell what runs`, "opaque");
    // Here-documents of this segment: an unquoted body is expanded by the shell, so its substitutions run too.
    const docs = [];
    const bare0 = [];
    const w0 = words(seg, bare0);
    const bare = [];
    const w = w0.filter((x, k) => { const m = x.match(/^<<<@heredoc:(\d+)$/); if (m && st.docs[Number(m[1])]) docs.push(st.docs[Number(m[1])]); if (!m) bare.push(bare0[k]); return !m; });
    for (const doc of docs) if (!doc.quoted) for (const inner of substitutions(doc.body)) { const v = verdict(inner, patterns, ctx, depth + 1, { ...st }); if (v.block) return v; }
    const at = (path) => (st.cwdKnown && st.cwd && !/[$`~*?]/.test(path) ? resolve(st.cwd, path) : isAbsolute(path) && !/[$`*?]/.test(path) ? path : path.startsWith("~/") ? join(homedir(), path.slice(2)) : null);
    // The guard's own files and the consent record, and docs/decisions.md (the owner's standing ruling).
    const real = (path) => realish(path).toLowerCase();
    const tickets = ctx.ticketDir ? `${real(ctx.ticketDir)}/` : null;
    // A protected file, or anything inside the ticket folder.
    const prot = (path) => { const a = path && at(path); return Boolean(a) && (ctx.protectedFiles.some((f) => sameFile(a, f)) || Boolean(tickets && `${real(a)}/`.startsWith(tickets))); };
    // A folder that holds a protected file: removing, moving or locking it does the same as doing it to the file.
    const above = (path) => { const a = path && at(path); if (!a) return false; const dir = `${real(a)}/`; return ctx.protectedFiles.some((f) => real(f).startsWith(dir)); };
    // docs/decisions.md itself, or a folder that holds it.
    const isIt = (path) => { const a = path && at(path); return Boolean(a) && (sameFile(a, ctx.decisionsFile) || real(ctx.decisionsFile).startsWith(`${real(a)}/`)); };
    const protectedBlock = (hit) => block(seg, `changes ${hit}, one of the files the consent gate depends on, or a folder that holds one. The gloop installer changes the files under tools/gloop/ (add, upgrade); \`gloop.mjs set\` changes the ordinary keys of gloop.config.json; doctor.mjs --allocate fills gloop.local.json. The owner changes the files under .claude/ and the keys the gate reads as policy (branches, guard, slug, release.webAutoRelease, release.closedTracks, dockerHost) by hand`, "protected");
    const decisionsBlock = (d) => block(seg, `writes ${d} from a shell command. docs/decisions.md holds the owner's standing ruling for automatic website releases (\`${RULING_FORM}\`), so this hook has to see what changes: use the Edit or Write tool for this file. A line that names webAutoRelease is the owner's to write`, "protected");
    // A redirection is opened by the shell whatever the program is, and before it runs (`cd x > file` empties the
    // file), so its target is checked here, once per segment, before anything below goes on to the next segment.
    if (ctx.protectedFiles && ctx.protectedFiles.length) {
      // `>&file` writes the file too; `>&2` and `>&-` name a descriptor and are left as they are.
      const targets = redirectTargets(w).map((t) => (/^&(?:\d+|-)$/.test(t) ? t : t.replace(/^&/, "")));
      const d = ctx.decisionsFile ? targets.find(isIt) : null;
      if (d) return decisionsBlock(d);
      const hit = targets.find((t) => prot(t) || above(t));
      if (hit) return protectedBlock(hit);
    }
    // The program is read from the words it receives: a redirection may stand anywhere (`tool >log deploy`).
    // zsh reads `>! file` as one operator and its file; bash reads `!` as the file and the next word as an argument.
    if (w.some((x, k) => bare[k] && /^(?:\d+|&)?>>?&?!/.test(x))) return block(seg, "cannot be read: it uses the redirection `>!`, which zsh and bash read differently, so the guard cannot tell which word is the file. Write `>` or `>|`", "unreadable");
    const wr = withoutRedirects(w, bare);
    // A here-string is the text a shell is given to run: kept aside for the readers below (a shell, ssh, xargs).
    const hereStrings = [];
    w.forEach((x, k) => { const m = bare[k] ? x.match(/^\d*<<<(.*)$/s) : null; if (m && (m[1] || w[k + 1])) hereStrings.push(m[1] || w[k + 1]); });
    // A file handed over on standard input (`cat < .env`, `cat<.env`, `$(<.env)`) is read like one named as an argument.
    const inputs = [];
    w.forEach((x, k) => { const m = bare[k] ? x.match(/^\d*<>?(?![<&])(.*)$/s) : null; if (m && (m[1] || w[k + 1])) inputs.push(m[1] || w[k + 1]); });
    const p = program(wr);
    if (!p) {
      const cred = inputs.length ? credentialRead("cat", inputs, ctx.slug) : null;   // `$(<file)` prints the file with no program at all
      if (cred) return block(seg, cred, "credential");
      for (const x of w) if (ASSIGN.test(x)) setEnv(x);
      continue;
    }   // NAME=value alone: remembered for the rest of the line
    const { prog, args } = p;
    // xargs turns its input into arguments. A here-string or here-document it is fed is judged as further readings
    // of the line (the words appended; with -I, -J or --replace also each word put where the mark stands), on top
    // of the line as written, so the input can add a reason to block and never take one away.
    if (p.via.includes("xargs")) {
      const fed = [...hereStrings, ...docs.map((d) => d.body)].map(xargsInput);
      const items = fed.flatMap((f) => f.items);
      if (items.length) {
        const quoted = (x) => `'${x.replace(/'/g, "'\\''")}'`;
        // Every mark that could be meant: `{}`, and what -I, -J, -i or --replace (also shortened) is given.
        const marks = new Set(["{}"]);
        wr.forEach((x, n) => {
          const long = /^--r[a-z-]*(?:=(.*))?$/s.exec(x);
          if (long) { if (long[1]) marks.add(long[1]); return; }
          const short = /^-[a-zA-Z]*?[IJi](.*)$/s.exec(x);
          if (short && !x.startsWith("--")) { if (short[1]) marks.add(short[1]); if (wr[n + 1]) marks.add(wr[n + 1]); }
        });
        const readings = [[...wr, ...items]];
        for (const mark of marks) {
          if (!mark || !wr.some((x) => x.includes(mark))) continue;
          for (const h of new Set([...fed.flatMap((f) => f.lines), ...items])) readings.push(wr.map((x) => x.split(mark).join(h)));
        }
        if (readings.length > 400) return block(seg, "cannot be read: xargs is fed more input than the guard reads", "unreadable");
        for (const r of readings) { const v = verdict(r.map(quoted).join(" "), patterns, ctx, depth + 1, { ...st }); if (v.block) return v; }
      }
    }
    if (["export", "declare", "typeset", "readonly", "local"].includes(prog)) for (const x of args) if (ASSIGN.test(x)) setEnv(x);
    if ([...(p.assigns || []), ...(["export", "declare", "typeset", "readonly", "local", "env"].includes(prog) ? args : [])].some((x) => /^GLOOP_GO_(ID|KEY)=/.test(x))) return block(seg, "sets GLOOP_GO_ID or GLOOP_GO_KEY by hand. Only go.mjs sets them, for the one command it starts", "unreadable");
    let fedBy = "";
    let inlineText = "";   // code handed to an interpreter on the line or by a here-document

    if (prog === "cd" || prog === "pushd" || prog === "popd") {
      const target = args.find((a) => !a.startsWith("-"));
      const next = prog !== "popd" && target && target !== "-" ? at(target) : null;
      if (next) st.cwd = next; else st.cwdKnown = false;
      st.branch = undefined;
      continue;
    }

    // The documented way to try a line: `node tools/gloop/guard.mjs --check "<line>"`. It runs nothing. Only
    // that exact form is let through here: `node` itself, no wrapper, no assignment in front and no NODE_OPTIONS
    // set earlier on the line (it can make node load other code), the guard's path as the first argument,
    // `--check` as the second, and no redirection to a file. Every other spelling gets the normal checks.
    if (ctx.guardPath && p.raw === "node" && !p.via.length && !(p.assigns || []).length && !Object.hasOwn(st.env, "NODE_OPTIONS") && args.length >= 2 && !args[0].startsWith("-") && args[1] === "--check"
      && !redirectTargets(w).some((t) => !/^&(?:\d|-)$/.test(t)) && withoutRedirects(w, bare).length >= w.length - w.filter((x, k) => bare[k] && /^\d?>&(?:\d|-)$/.test(x)).length) {
      const path = at(args[0]);
      if (path && sameFile(path, ctx.guardPath)) continue;
    }

    // The website release script, run directly (not behind go.mjs). `--dry-run` changes nothing and is free.
    // `release --expect <sha>` in exactly this form is free only under the owner's standing ruling: the key
    // release.webAutoRelease is true in gloop.config.json (a key `gloop.mjs set` refuses and this hook keeps
    // the editing tools from changing), the dated ruling stands in docs/decisions.md, and the engine files are as
    // installed. The script then still runs every release check. Otherwise it needs a go, and hotfix and rollback
    // always do.
    if (ctx.releaseWebPath && JS_RUNNERS.has(interpreter(prog))) {
      const f = args.findIndex((a) => !a.startsWith("-"));
      const path = f >= 0 ? at(args[f]) : null;
      if (path && sameFile(path, ctx.releaseWebPath) && (args[f + 1] === "hotfix" || args[f + 1] === "rollback")) return block(seg, `is a website ${args[f + 1]}, which always needs the owner's go (\`release.webAutoRelease\` never covers it)`, "release");
      if (path && sameFile(path, ctx.releaseWebPath) && args[f + 1] === "release") {
        // It runs with nobody asked, so it stands alone: the whole command is that one line (nothing before or
        // after it, no redirection), `node` itself with no wrapper, no assignment in front, nothing exported
        // earlier, not inside a substitution or another shell.
        const alone = depth === 0 && mode === "fresh" && parts.length === 1 && AUTO_RELEASE.test(command.trim()) && !Object.keys(st.env).length;
        const exact = alone && p.raw === "node" && !p.via.length && f === 0 && args.length === 4 && args[2] === "--expect" && /^[0-9a-f]{7,40}$/.test(args[3]) && !(p.assigns || []).length;
        if (exact && ctx.webAutoRelease === true) {
          const drift = typeof ctx.engineDrift === "function" ? ctx.engineDrift() : [];
          if (drift.length) return block(seg, `would be an automatic release, but ${drift.length === 1 ? "an engine file differs" : `${drift.length} engine files differ`} from what the installer wrote (tools/gloop/engine.lock.json): ${drift.slice(0, 6).join(", ")}${drift.length > 6 ? ", …" : ""}. The owner's standing ruling covers the installed scripts, not edited ones, so this release needs the owner's go (\`gloop.mjs upgrade\` puts the files back)`, "release");
          const ruling = typeof ctx.ruling === "function" ? ctx.ruling() : null;
          if (ruling && !ruling.ok) return block(seg, `would be an automatic release, but ${ruling.why}. \`release.webAutoRelease\` alone is not the ruling, so this release needs the owner's go`, "release");
          continue;
        }
        return block(seg, ctx.webAutoRelease === true
          ? "is not the one form the owner's standing ruling covers (`node tools/gloop/release-web.mjs release --expect <sha>` as the whole command, from the project root: nothing before or after it, no wrapper, no assignment, no redirection), so it needs the owner's go"
          : "is a website release, and `release.webAutoRelease` is not true in gloop.config.json, so it needs the owner's go (only the owner switches that key on, by hand, with a dated ruling in docs/decisions.md)", "release");
      }
    }

    // go.mjs, the consent gate. A script is the gate when its name is go.mjs or it resolves to this project's
    // go.mjs (a symlink, another spelling of the path), run by a JavaScript runtime or directly.
    const isGate = (a) => { if (basename(a).toLowerCase() === "go.mjs") return true; if (!ctx.goPath || !a.includes("/")) return false; const path = at(a); return Boolean(path) && sameFile(path, ctx.goPath); };
    const dd0 = args.indexOf("--");
    const head = dd0 >= 0 ? args.slice(0, dd0) : args;
    if (isGate(p.raw) || (JS_RUNNERS.has(interpreter(prog)) && head.some((a) => !a.startsWith("-") && isGate(a)))) {
      if (args.some((a) => a === "--go" || a.startsWith("--go="))) {
        // The harness asks the owner only when the command line matches the ask rule, and that rule is a prefix of
        // the whole line. So exactly one spelling counts: first thing on the line, from the project root.
        const here = !ctx.goPath || (st.cwdKnown && Boolean(st.cwd) && sameFile(resolve(st.cwd, "tools/gloop/go.mjs"), ctx.goPath));
        if (depth !== 0 || n !== 0 || mode !== "fresh" || !command.startsWith(GO_PREFIX) || !here) {
          return block(seg, `runs go.mjs with --go in a spelling the permission rule does not cover, so the owner would not be asked. One form is accepted: the whole command line starts with exactly \`${GO_PREFIX}"<the owner's words>" --what "<action>" -- <command>\`, run from the project root, with nothing in front of it and nothing chained before it`, "unreadable");
        }
        const dd = args.indexOf("--", 3);   // args: go.mjs --go <words> …
        const inner = dd >= 0 ? args.slice(dd + 1) : [];
        const simple = simpleCommand(inner);
        if (inner.length && !simple.ok) return block(seg, `puts ${simple.why} behind go.mjs; one go covers one program with plain arguments`, "unreadable");
        const moves = ctx.releaseWeb ? movesProduction(inner, prods, (dir) => (ctx.current ? ctx.current(dir, st.cwd) : {}) || {}) : null;
        if (moves) return block(seg, `would move the production branch without the release check (${moves}). Use tools/gloop/release-web.mjs, which checks the stamp, the ledger and the commit before it pushes`, "release");
        accepted = withoutRedirects(w, bare).slice(2);   // what go.mjs receives after `node tools/gloop/go.mjs`
        continue;
      }
      // Without --go, this project's go.mjs runs nothing. Anything else named go.mjs is a script like any other.
      const own = !ctx.goPath || [p.raw, ...head].some((a) => { const path = !a.startsWith("-") && at(a); return Boolean(path) && sameFile(path, ctx.goPath); });
      if (own && !inlineCode(prog, args)) continue;
    }

    // The guard's own files and the consent record, written by a program (redirections were checked above).
    if (ctx.protectedFiles && ctx.protectedFiles.length) {
      const plain = args.filter((a) => !a.startsWith("-"));
      const inPlace = (prog === "sed" || prog === "perl") && args.some((a) => /^-[a-zA-Z]*i/.test(a));
      let hit = null;
      if (WRITERS.has(prog) || inPlace) hit = plain.find(prot);
      // `dd of=<file>` names what it writes inside a word; `cp -t <dir> …` names the folder before the files.
      const ofs = prog === "dd" ? args.map((a) => /^of=(.+)$/s.exec(a)).filter(Boolean).map((m) => m[1]) : [];
      if (!hit) hit = ofs.find((x) => prot(x) || above(x));
      const intoDirs = ["cp", "mv", "ln", "install"].includes(prog) ? targetDirs(args) : [];
      const landsIn = (test) => { for (const dir of intoDirs) { const x = plain.filter((y) => y !== dir).map((src) => join(dir, basename(src.replace(/\/+$/, "")))).find(test); if (x) return x; } return null; };
      // What a mv takes away. With a target-folder option every word is judged, the folder too, unless the folder is certain.
      const sureDir = sureTargetDir(args);
      const moved = sureDir ? plain.filter((x) => x !== sureDir) : intoDirs.length ? plain : plain.slice(0, -1);
      if (!hit) hit = landsIn((x) => prot(x) || above(x));
      if (!hit && ["rm", "rmdir", "chmod", "chown", "unlink"].includes(prog)) hit = plain.find(above);
      if (!hit && prog === "mv") hit = moved.find(above);
      if (!hit && !sureDir && ["cp", "mv", "ln", "install"].includes(prog) && plain.length >= 2) {   // into a folder: the file lands under its own name
        const into = plain[plain.length - 1];
        hit = plain.slice(0, -1).map((src) => join(into, basename(src.replace(/\/+$/, "")))).find((x) => prot(x) || above(x));
      }
      if (!hit && ctx.decisionsFile) {
        // docs/decisions.md holds the owner's standing ruling. A shell command that writes it cannot be read line
        // by line, so the file is written with the Edit or Write tool, where this hook sees what changes.
        let d = null;
        const exactly = (path) => { const a = path && at(path); return Boolean(a) && sameFile(a, ctx.decisionsFile); };
        if (!d && ["rm", "unlink", "rmdir"].includes(prog)) d = plain.find(isIt);
        if (!d && prog === "mv") d = moved.find(isIt);
        if (!d && (inPlace || ["tee", "truncate"].includes(prog))) d = plain.find(exactly);
        if (!d) d = ofs.find(exactly);
        if (!d) d = landsIn(exactly);
        if (!d && ["cp", "mv", "ln", "install"].includes(prog) && plain.length >= 2) d = [plain[plain.length - 1], ...plain.slice(0, -1).map((src) => join(plain[plain.length - 1], basename(src.replace(/\/+$/, ""))))].find((x) => { const a = at(x); return Boolean(a) && sameFile(a, ctx.decisionsFile); });
        if (d) return decisionsBlock(d);
      }
      if (hit) return protectedBlock(hit);
    }

    // A guarded tool whose subcommand is not on the line as a literal word: no rule can be matched, so it is
    // unreadable, and blocked before "a known tool, no matching rule" would pass it.
    if (prog === "git" || ruleTools.has(prog)) {
      let mark = null;
      if (p.via.includes("xargs")) { const k = w.findIndex((x) => /^(?:-[IJ]|--replace(?:=|$))/.test(x)); mark = k < 0 ? "{}" : /^-[IJ]./.test(w[k]) ? w[k].slice(2) : w[k].startsWith("--replace=") ? w[k].slice(10) : w[k] === "--replace" ? "{}" : w[k + 1] || "{}"; }
      const written = args.map((a, k) => { const raw = wr[wr.length - args.length + k]; return raw !== undefined && trimEnds(raw) === a ? raw : a; });
      const unread = subcommandUnread(prog, written, rules.filter((r) => r.tool === prog), mark);
      if (unread) return block(seg, `cannot be read: ${unread}`, "unreadable");
    }

    if (prog === "git") {
      const g = gitParts(args);
      if (g.cfg.some((c) => RISKY_CONFIG.test(c))) return block(seg, `passes git a -c setting (${g.cfg.find((c) => RISKY_CONFIG.test(c)).split("=")[0]}) that changes what a later word means, so the command cannot be read`, "unreadable");
      const here = () => {
        if (st.branch !== undefined && !g.dir) return st.branch === null ? {} : { branch: st.branch };
        if (!st.cwdKnown && !g.dir) return {};
        return (ctx.current ? ctx.current(g.dir, st.cwd) : null) || {};
      };
      if (g.sub === "push") {
        if (p.via.includes("xargs")) return block(seg, "is a git push whose arguments come from xargs and cannot be read");
        // Refspecs written out are read as they are. Without one, the push follows the current branch, so a line
        // that made production current or changed it earlier counts, unless another branch was checked out since.
        const named2 = g.rest.filter((a, k) => !a.startsWith("-") && !PUSH_VALUE_FLAGS.has(g.rest[k - 1] || "")).length >= 2;
        const moved = typeof st.branch === "string" && !isProd(st.branch);
        const why = st.gitChanged ? `earlier on this line ${st.gitChanged}, so where this push goes cannot be read` : pushReason(g.rest, prods, here) || (st.touchedProduction && !named2 && !moved ? `earlier on this line ${st.touchedProduction}` : null);
        if (why) return block(seg, `is a push to the production branch: ${why}`);
      } else if (g.sub === "send-pack" || (g.sub === "subtree" && g.rest[0] === "push") || (g.sub === "lfs" && g.rest[0] === "push")) {
        if (g.sub === "send-pack" || g.rest.some((a) => isProd(names(a.replace(/^\+/, "").split(":").pop())) || /[$`*]/.test(a))) return block(seg, `is a push that can move ${production} (git ${g.sub})`);
      } else if (g.sub === "checkout" || g.sub === "switch") {
        const rest = g.rest.filter((a) => a !== "--");
        const create = rest.findIndex((a) => /^(-b|-B|-c|-C|--orphan|--create|--force-create)$/.test(a));
        const target = create >= 0 ? rest[create + 1] : rest.find((a) => !a.startsWith("-"));
        const pathsOnly = g.rest.includes("--") && g.rest.indexOf("--") === 0;
        if (!pathsOnly) {
          if (!target || /[$`]/.test(target) || target === "-" || rest.includes("--detach")) st.branch = null;
          else if (create < 0 && ctx.isBranch && !ctx.isBranch(names(target), g.dir, st.cwd)) { /* a path, not a branch: the current branch stays */ }
          else { st.branch = names(target); if (isProd(st.branch)) st.touchedProduction = `\`${seg.slice(0, 60)}\` makes ${st.branch} the current branch`; }
        }
      } else if (g.sub === "merge" || g.sub === "rebase" || g.sub === "reset" || g.sub === "pull" || g.sub === "cherry-pick" || g.sub === "commit") {
        const cur = here().branch;
        if (isProd(cur) && g.sub !== "pull") st.touchedProduction = `\`${seg.slice(0, 60)}\` changes ${production}`;
      } else if (g.sub === "branch" && g.rest.some((a) => /^(-f|--force|-M|-m|-u|--set-upstream-to(=.*)?|-C)$/.test(a))) {
        if (g.rest.some((a) => isProd(names(a.replace(/^[^/]+\//, ""))) || isProd(names(a)) || (/^--set-upstream-to=/.test(a) && isProd(names(a.split("=")[1].replace(/^[^/]+\//, "")))))) { st.touchedProduction = `\`${seg.slice(0, 60)}\` moves or renames ${production}, or makes it the upstream`; st.branch = null; }
        else if (g.rest.some((a) => /[$`*?]/.test(a))) st.gitChanged = `\`${seg.slice(0, 60)}\` changed a branch`;
        else if (!g.rest.some((a) => /^(-u|--set-upstream-to(=.*)?)$/.test(a))) st.branch = null;   // a rename or a forced move between other branches: the current branch may have a new name
      } else if (g.sub === "update-ref" && g.rest.some((a) => isProd(names(a)))) {
        st.touchedProduction = `\`${seg.slice(0, 60)}\` moves ${production}`;
      } else if (g.sub === "config" && g.rest.some((a) => RISKY_CONFIG.test(a)) && g.rest.filter((a) => !a.startsWith("-")).length >= 2) {
        st.gitChanged = `\`${seg.slice(0, 60)}\` changed git's push or alias settings`;
      } else if (g.sub === "remote" && ["set-url", "add", "rename", "set-branches"].includes(g.rest[0])) {
        st.gitChanged = `\`${seg.slice(0, 60)}\` changed a remote`;
      }
    }

    const hit = rules.find((r) => ruleMatches(r, prog, args));
    if (hit) return block(seg, `is the guarded command \`${describe(hit)}\``);
    const http = httpWrite(prog, args, hosts);
    if (http) return block(seg, http);
    const db = remoteDatabase(prog, args, ctx.localHosts || [], { ...st.env, ...Object.fromEntries((p.assigns || []).map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)])) });
    if (db) return block(seg, ctx.dockerHostUnset ? `${db}. If that host is this project's own test database, set \`dockerHost\` in gloop.local.json first (\`node tools/gloop/doctor.mjs\` names the keys that are missing); that host then counts as local` : db);
    const cred = credentialRead(prog, [...inputs, ...args], ctx.slug);
    if (cred) return block(seg, cred, "credential");

    // Places where another command line hides: sh -c, here-strings, eval, a pipe into a shell, ssh, find -exec,
    // and string literals in an inline interpreter.
    if (SHELLS.has(prog)) {
      const c = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a) && !a.startsWith("--"));
      const script = args.some((a) => !a.startsWith("-"));   // bash file.sh <<EOF: the body is the script's input
      const inline = c >= 0 ? args[c + 1] : hereStrings.length ? hereStrings.join("\n") : (docs.length && !script ? docs.map((d) => d.body).join("\n") : null);
      if (inline) { const v = verdict(inline, patterns, ctx, depth + 1, st); if (v.block) return v; }
      else if (parts[n].sep === "|" && !args.some((a) => !a.startsWith("-"))) {
        const prev = n > 0 ? program(words(parts[n - 1].text)) : null;
        if (prev && (prev.prog === "echo" || prev.prog === "printf")) { const v = verdict(prev.args.filter((a) => !/^-[neE]+$/.test(a)).join(" ").replace(/\\n/g, "\n"), patterns, ctx, depth + 1, st); if (v.block) return v; }
        else {
          // A shell fed by a pipe. From a here-document on the line (cat <<EOF | sh), the body is the script; from
          // anything else, what it runs is not on this line.
          fedBy = n > 0 ? parts[n - 1].text : "";
          const bodies = [...fedBy.matchAll(/<<<@heredoc:(\d+)/g)].map((m) => st.docs[Number(m[1])]).filter(Boolean).map((d) => d.body);
          if (bodies.length) { const v = verdict(bodies.join("\n"), patterns, ctx, depth + 1, st); if (v.block) return v; }
        }
      }
    } else if (prog === "eval") { const v = verdict(args.join(" "), patterns, ctx, depth + 1, st); if (v.block) return v; }
    else if (prog === "trap" && args[0] && !args[0].startsWith("-")) { const v = verdict(args[0], patterns, ctx, depth + 1, st); if (v.block) return v; }   // trap '<command>' EXIT
    else if (prog === "ssh") { for (const a of [...args.filter((x) => /\s/.test(x)), ...hereStrings, ...docs.map((d) => d.body)]) { const v = verdict(a, patterns, ctx, depth + 1, { ...st, cwdKnown: false, branch: null }); if (v.block) return v; } }
    else if (prog === "find") {
      for (let i = 0; i < args.length; i += 1) if (/^-(exec|execdir|ok|okdir)$/.test(args[i])) { const end = args.findIndex((a, k) => k > i && (a === ";" || a === "+")); const v = verdict(args.slice(i + 1, end < 0 ? undefined : end).map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(" "), patterns, ctx, depth + 1, st); if (v.block) return v; }
    } else if (Object.hasOwn(INLINE, interpreter(prog))) {
      const code = inlineCode(prog, args);
      const fed = !code && !args.some((a) => !a.startsWith("-")) ? docs.map((d) => d.body).join("\n") : "";   // python3 - <<EOF … EOF
      inlineText = (code && code.code) || fed;
      // Strings in code are command lines only when the code can start a program at all.
      if (RUNS.test(inlineText)) for (const m of inlineText.matchAll(LITERAL)) { const v = verdict(m[1] ?? m[2] ?? m[3] ?? "", patterns, ctx, depth + 1, st, "literal"); if (v.block) return v; }
    }

    // What cannot be read: a variable as the program, inline code, a script file or task nobody here opens, a
    // program this file does not know (it may run its arguments). Blocked only when it also names something guarded.
    const inert = () => { if (!Object.hasOwn(INERT_SUB, prog)) return false; const first = positionals(args).find((x) => !x.maybeValue); return Boolean(first) && INERT_SUB[prog].includes(first.word); };
    const runsFile = SHELLS.has(prog) || Object.hasOwn(INLINE, interpreter(prog)) || JS_RUNNERS.has(interpreter(prog)) || p.raw.includes("/") || /\.(sh|bash|zsh|mjs|cjs|js|ts|py|rb|pl|php)$/.test(prog);
    const quiet = Boolean(inlineText) && !RUNS.test(inlineText);   // code that starts no program: a tool name in it is a word
    const why = p.unreadable ? (prog ? "its program is a variable or a substitution, which the guard cannot read" : "it is wrapped in more layers than the guard reads")
      : quiet || ruleTools.has(prog) || rules.some((r) => r.script && ruleMatches({ script: r.script }, prog, args)) || (INERT.has(prog) && !(NOT_INERT_WHEN[prog] && args.some((a) => NOT_INERT_WHEN[prog].test(a)))) || DB_CLIENTS.has(prog) || HTTP_CLIENTS.has(prog) || inert() ? null
        : inlineCode(prog, args) ? "it runs inline code, which the guard reads only as far as its quoted strings"
          : runsFile ? "it runs a script file or its input, which the guard does not open"
            : Object.hasOwn(INERT_SUB, prog) || ["make", "just", "task", "rake"].includes(prog) ? `\`${prog}\` runs a script or a task the guard does not open`
              : `\`${prog}\` is not a program the guard knows, and it may run its arguments`;
    if (why) {
      const name = named([fedBy, seg, ...docs.map((d) => d.body)].join("\n"));
      if (name) return block(seg, `names \`${name}\`, and ${why}`, "opaque");
    }
  }
  return accepted ? { block: false, go: accepted } : { block: false };
}

// One go, one action: is this argv one program with plain arguments? → {ok, why}
export function simpleCommand(argv) {
  const p = program(argv);
  if (!p) return argv.length ? { ok: false, why: "a command line whose program cannot be made out" } : { ok: true };
  const { prog, args } = p;
  if (p.unreadable || !prog) return { ok: false, why: "a command whose program is a variable or a substitution" };
  if (prog === "eval") return { ok: false, why: "`eval`" };
  if (p.via.includes("xargs")) return { ok: false, why: "`xargs` (its arguments are not on the command line)" };
  if (SHELLS.has(prog)) {
    if (args.some((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a)) || args.some((a) => a.startsWith("<<<"))) return { ok: false, why: `a shell command line (\`${prog} -c\`)` };
    const file = args.find((a) => !a.startsWith("-"));
    if (!file) return { ok: false, why: `a shell that reads its commands from somewhere else (\`${prog}\`)` };
    if (!/(^|\/)tools\/gloop\/[A-Za-z0-9._-]+\.sh$/.test(file)) return { ok: false, why: `a script file that is not an engine script under tools/gloop/ (\`${prog} ${file}\`)` };
  }
  const code = inlineCode(prog, args);
  if (code) return { ok: false, why: `inline code (\`${prog} ${code.flag}\`)` };
  if (prog === "find" && args.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a))) return { ok: false, why: "`find -exec`" };
  if (prog === "ssh" && args.some((a) => /\s/.test(a))) return { ok: false, why: "a command line run over ssh" };
  return { ok: true };
}

const HELP = {
  go: 'This needs the owner\'s go. Ask the owner, then run it as the whole command line, from the project root:\n  node tools/gloop/go.mjs --go "<the owner\'s words>" --what "<action>" -- <command>\n'
    + "Setting a secret: never put the value on the command line. Give the name only and pass the value with `< <a file the owner names>` at the end of the go line, or use the tool's env-file form; go.mjs refuses inline values.\n"
    + "A subagent does not ask and does not run go.mjs: stop and return `blocked` with the command you needed.\n",
  release: 'Ask the owner, then: node tools/gloop/go.mjs --go "<the owner\'s words>" --what "<action>" -- node tools/gloop/release-web.mjs <arguments>\nA subagent returns `blocked`.\n',
  unreadable: "This hook only reads plain command lines. Write the command so the program and its arguments are literal words (and run a deploy, upload or production push through go.mjs).\n",
  protected: "Ask the owner if this change is really wanted.\n",
  opaque: "The guard cannot tell whether this runs the guarded command. If it does: ask the owner, then run the guarded command itself, as its own command line, through go.mjs:\n  node tools/gloop/go.mjs --go \"<the owner's words>\" --what \"<action>\" -- <command>\nIf it does not, tell the owner what you were running. A subagent returns `blocked`.\n",
  credential: "Credential files are never opened, printed or copied by an agent. To learn which names a file defines, ask the owner. A subagent returns `blocked`.\n",
};

function main() {
  let command;
  let cwd = process.cwd();
  let fileTarget = null;
  let fileEdit = {};
  let hook = false;        // a real hook call (not --check): only then is a ticket written
  let permissionMode = null;
  let connector = null;    // an mcp__… tool name
  const argv = process.argv.slice(2);
  if (argv[0] === "--check" && argv.length === 2) command = argv[1];
  else if (argv.length) { process.stderr.write('usage: node tools/gloop/guard.mjs [--check "<command line>"]\n'); process.exit(1); }
  else {
    try {
      const call = JSON.parse(readFileSync(0, "utf8"));
      if (typeof call.cwd === "string" && existsSync(call.cwd)) cwd = call.cwd;
      hook = true;
      permissionMode = typeof call.permission_mode === "string" ? call.permission_mode : null;
      if (call.tool_name && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(call.tool_name)) { fileTarget = (call.tool_input && (call.tool_input.file_path || call.tool_input.notebook_path)) || ""; fileEdit = call.tool_input || {}; }
      else if (typeof call.tool_name === "string" && call.tool_name.startsWith("mcp__")) connector = call.tool_name;
      else if (call.tool_name && call.tool_name !== "Bash") process.exit(0);
      else command = call.tool_input && call.tool_input.command;
    } catch { process.exit(0); }   // not a hook call this script can read: nothing to judge
  }
  const root = join(HERE, "..", "..");
  if (hook) clearTickets(root);   // before judging this call: an unspent ticket is only for the call that wrote it
  // What the consent gate depends on. The first group is never written by an agent. The two project files are
  // ordinary configuration except for the keys this hook reads as policy (POLICY): an edit may not change those.
  const localPolicy = ["dockerHost", "iosDevice", "iosDeviceReplaceApp", "androidDevice", "androidDeviceReplaceApp"];
  const policyFiles = { [join(root, "gloop.config.json")]: ["branches", "guard", "slug", "release.webAutoRelease", "release.closedTracks"], [join(root, "gloop.local.json")]: localPolicy };
  // In a git worktree the machine file that counts is the main checkout's (the worktree links to it, and the
  // scripts read the owner's keys from there): it is protected from here as well.
  {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|NAMESPACE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/.test(k)));
    const r = spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-prefix"], { encoding: "utf8", env });
    const [common, prefix = ""] = r.status === 0 ? r.stdout.split("\n") : [];
    if (common && isAbsolute(common)) policyFiles[join(dirname(common), prefix, "gloop.local.json")] = localPolicy;
  }
  const fixedFiles = ["guard.mjs", "guarded.json", "go.mjs", "lib.mjs", "verify-go.mjs", "agent-hook.mjs", "engine.lock.json"].map((f) => join(HERE, f)).concat(join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json"), join(root, ".codex", "hooks.json"), join(root, ".gemini", "settings.json"));
  const protectedFiles = [...fixedFiles, ...Object.keys(policyFiles)];
  const decisionsFile = join(root, "docs", "decisions.md");
  if (fileTarget !== null) {
    const target = fileTarget ? resolve(cwd, fileTarget) : "";
    const stop = (why) => { process.stderr.write(`Blocked by tools/gloop/guard.mjs: ${why}\n${HELP.protected}`); process.exit(2); };
    if (target && fixedFiles.some((f) => sameFile(f, target))) stop(`${fileTarget} is one of the files the consent gate depends on. The gloop installer changes the files under tools/gloop/ (add, upgrade); the owner changes the agent settings files (.claude/, .codex/hooks.json, .gemini/settings.json).`);
    if (target && `${realish(target).toLowerCase()}/`.startsWith(`${realish(ticketDir(root)).toLowerCase()}/`)) stop(`${fileTarget} is in the folder where this hook records the go lines it saw. Only the hook writes there.`);
    // The file as it is, and as it would be after this edit.
    const edited = (file) => {
      let before = "";
      try { before = readFileSync(file, "utf8"); } catch { /* a new file */ }
      let after = before;
      // `missed`: the result of the edit is not known here. The text it replaces is not in the file as it is
      // (the editing tool may still find it, by its own looser matching), a part of it is missing, or the
      // agent's adapter could not apply the patch (`unreadable`). For the files below that is a refusal.
      let missed = fileEdit.unreadable === true;
      const apply = (e) => {
        if (!e || typeof e.old_string !== "string" || typeof e.new_string !== "string" || !after.includes(e.old_string)) { missed = true; return; }
        after = e.replace_all ? after.split(e.old_string).join(e.new_string) : after.replace(e.old_string, () => e.new_string);
      };
      if (typeof fileEdit.content === "string") after = fileEdit.content;
      else if (Array.isArray(fileEdit.edits)) fileEdit.edits.forEach(apply);
      else apply(fileEdit);
      return { before, after, missed };
    };
    const unknownEdit = `the hook cannot tell what this edit would change in ${fileTarget}: the text it replaces is not in the file as it is now, or the patch does not fit it. Parts of this file are the owner's to change, so an edit the hook cannot follow does not pass. Read the file again and repeat the edit with its exact current text.`;
    if (target && sameFile(decisionsFile, target)) {
      // docs/decisions.md is the agent's to write, except the lines that name the auto-release key: those are the
      // owner's standing ruling (or its revocation), and adding, changing or removing one is the owner's act.
      const { before, after, missed } = edited(decisionsFile);
      if (missed) stop(unknownEdit);
      if (JSON.stringify(rulingLines(before)) !== JSON.stringify(rulingLines(after))) stop(`this edit adds, changes or removes a line that names webAutoRelease in ${fileTarget}. That line is the owner's standing ruling for automatic website releases; the owner writes it by hand, in exactly this form: \`${RULING_FORM}\` (or \`… webAutoRelease: revoked\`). Every other line of the file can be edited.`);
      process.exit(0);
    }
    const policy = Object.keys(policyFiles).find((f) => sameFile(f, target));
    if (target && policy) {
      // Compare the policy keys only.
      const { before, after, missed } = edited(policy);
      if (missed) stop(unknownEdit);
      const parse = (text) => { try { const v = JSON.parse(text); return v && typeof v === "object" ? v : null; } catch { return null; } };
      const was = before.trim() ? parse(before) : {};
      const will = parse(after);
      const pick = (doc, key) => JSON.stringify(key.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), doc) ?? null);
      if (!will) stop(`this edit would leave ${fileTarget} unreadable as JSON, and the consent gate reads it.`);
      const changed = policyFiles[policy].filter((k) => pick(was || {}, k) !== pick(will, k));
      if (changed.length) stop(`this edit changes ${changed.join(", ")} in ${fileTarget}. The consent gate reads ${changed.length > 1 ? "these keys" : "that key"} (which branch is production, which hosts count as local, whether a release may run unasked, which store tracks are closed, whether tests may install on a real device), so the owner changes ${changed.length > 1 ? "them" : "it"}. Every other key in the file can be edited.`);
    }
    process.exit(0);
  }
  if (connector === null && (typeof command !== "string" || !command)) process.exit(0);
  // The list: built-in rules always; the pieces' rules when the file is readable.
  let patterns = [];
  let hosts = [];
  let providers = [];
  let connectorTools = {};
  let connectorReads = [];
  let note = "";
  try {
    const doc = JSON.parse(readFileSync(join(HERE, "guarded.json"), "utf8"));
    if (Array.isArray(doc.patterns)) patterns = doc.patterns.filter((p) => typeof p === "string");
    if (Array.isArray(doc.rules)) patterns.push(...doc.rules.filter((r) => r && typeof r === "object" && (typeof r.tool === "string" || typeof r.script === "string")));
    if (Array.isArray(doc.hosts)) hosts = doc.hosts.filter((h) => typeof h === "string");
    if (Array.isArray(doc.providers)) providers = doc.providers.filter((h) => typeof h === "string");
    if (doc.connectorTools && typeof doc.connectorTools === "object" && !Array.isArray(doc.connectorTools)) connectorTools = doc.connectorTools;
    if (Array.isArray(doc.connectorReads)) connectorReads = doc.connectorReads.filter((h) => typeof h === "string");
    if (!Array.isArray(doc.patterns)) note = "tools/gloop/guarded.json is broken; only the built-in list was applied. ";
  } catch { note = "tools/gloop/guarded.json is missing or unreadable; only the built-in list was applied. "; }
  const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
  const config = readJson(join(root, "gloop.config.json"));
  const production = (config.branches && typeof config.branches.production === "string" && config.branches.production) || "main";
  const integration = (config.branches && typeof config.branches.integration === "string" && config.branches.integration) || null;
  const local = readJson(join(root, "gloop.local.json"));
  const guardConf = config.guard && typeof config.guard === "object" ? config.guard : {};
  if (connector !== null) {
    // A connector of a hosting service changes production without go.mjs, its log or its checks. Reading is fine.
    // Tool lists per server word: the built-in one, the pieces' (guarded.json) and the project's, added together.
    const tools = {};
    for (const src of [CONNECTOR_TOOLS, connectorTools, guardConf.connectorTools && typeof guardConf.connectorTools === "object" && !Array.isArray(guardConf.connectorTools) ? guardConf.connectorTools : {}]) {
      for (const [word, list] of Object.entries(src)) if (Array.isArray(list)) tools[word.toLowerCase()] = [...(tools[word.toLowerCase()] || []), ...list.filter((x) => typeof x === "string")];
    }
    const c = connectorVerdict(connector, [...PROVIDERS, ...providers, ...(Array.isArray(guardConf.providers) ? guardConf.providers : [])], tools,
      [...CONNECTOR_READS, ...connectorReads, ...(Array.isArray(guardConf.connectorReads) ? guardConf.connectorReads.filter((x) => typeof x === "string") : [])]);
    if (!c.block) process.exit(0);
    process.stderr.write(`Blocked by tools/gloop/guard.mjs: \`${connector}\` changes a hosted service (${c.provider}) outside go.mjs; use the CLI through go.mjs so it is checked and logged:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "<action>" -- <command>\nReading through the connector (get, list, search, read, count, describe, and the log and type reads on the guard's list) is not blocked. A subagent returns \`blocked\`.\n`);
    process.exit(2);
  }
  const current = (dir, base) => gitState(dir ? resolve(base || cwd, dir) : base || cwd);
  const isBranch = (name, dir, base) => {
    const at = dir ? resolve(base || cwd, dir) : base || cwd;
    const r = spawnSync("git", ["for-each-ref", "--format=%(refname)", `refs/heads/${name}`, `refs/remotes/*/${name}`], { cwd: at, encoding: "utf8", timeout: 5000 });
    return r.status !== 0 || Boolean(r.stdout.trim());
  };
  const ctx = {
    production, integration: integration === production ? null : integration, cwd, current, isBranch, goPath: join(HERE, "go.mjs"), guardPath: join(HERE, "guard.mjs"), protectedFiles, ticketDir: ticketDir(root), releaseWeb: existsSync(join(HERE, "release-web.mjs")),
    releaseWebPath: existsSync(join(HERE, "release-web.mjs")) ? join(HERE, "release-web.mjs") : null,
    webAutoRelease: Boolean(config.release && typeof config.release === "object" && config.release.webAutoRelease === true),   // read now, at hook time
    engineDrift: () => engineDrift(root), decisionsFile,
    ruling: () => { let text = ""; try { text = readFileSync(decisionsFile, "utf8"); } catch { /* no file: no ruling */ } return rulingState(text); },
    dockerHostUnset: !(typeof local.dockerHost === "string" && local.dockerHost),
    hosts: [...hosts, ...(Array.isArray(guardConf.hosts) ? guardConf.hosts : [])].filter((h) => typeof h === "string"),
    localHosts: [local.dockerHost, ...(Array.isArray(guardConf.localHosts) ? guardConf.localHosts : [])].filter((h) => typeof h === "string"),
    slug: typeof config.slug === "string" ? config.slug : "",
  };
  let v;
  try { v = verdict(command, patterns, ctx); } catch (e) {
    // Fail closed: a command this hook cannot parse is not waved through.
    process.stderr.write(`Blocked by tools/gloop/guard.mjs: the command line could not be read (${e.message}). Write it more plainly, or split it into separate commands.\n`);
    process.exit(2);
  }
  if (v.block) {
    process.stderr.write(`Blocked by tools/gloop/guard.mjs: \`${v.segment.slice(0, 160)}\` ${v.reason}.\n${note}${HELP[v.kind] || HELP.go}`);
    process.exit(2);
  }
  // The owner's standing ruling for website releases: the whole command is the one exact line, from the project
  // root. Answer "allow", so that no prompt stands between the mechanical checks and the release the owner
  // asked to be automatic. (A deny or ask rule in the settings would still win; the release piece ships none
  // for this form.) Anything else on the line: no answer from here, the harness decides as usual.
  if (hook && ctx.webAutoRelease === true && ctx.releaseWebPath && typeof command === "string" && AUTO_RELEASE.test(command.trim()) && sameFile(cwd, root)) {
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: `gloop: release.webAutoRelease is true in gloop.config.json and docs/decisions.md carries the owner's standing ruling (${ctx.ruling().line}); release-web.mjs runs every release check itself and refuses on any blocker.` } })}\n`);
    process.exit(0);
  }
  if (v.go && hook) {
    // An accepted go line. Nobody answers a prompt in these two modes, so the go has no consent behind it.
    if (permissionMode === "bypassPermissions" || permissionMode === "dontAsk") {
      process.stderr.write(`Blocked by tools/gloop/guard.mjs: a go needs a permission prompt that a person answers, and this session runs in ${permissionMode} mode. Leave that mode, or have the owner run the line in a terminal.\nA subagent returns \`blocked\`.\n`);
      process.exit(2);
    }
    try { writeTicket(root, v.go, permissionMode); } catch (e) {
      process.stderr.write(`Blocked by tools/gloop/guard.mjs: could not record this go line under .gloop/go-tickets/ (${e.message}), and go.mjs would refuse it.\n`);
      process.exit(2);
    }
    // Ask through the hook as well, so the prompt does not depend on the ask rule in the settings alone.
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "gloop go: this runs a deploy, upload, secret change or release. Approving it is the owner's consent for this one command." } })}\n`);
  }
  process.exit(0);
}
// Run as a script (not imported by a test)? Compare real paths: a hook reached through a symlinked directory
// must still run. When the paths cannot be resolved, run.
function isEntry() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return true; }
}
if (isEntry()) main();
