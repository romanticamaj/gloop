#!/usr/bin/env node
// gloop-engine
// Lets coding agents other than Claude Code use the consent guard. Their hook calls are translated into the
// shape guard.mjs reads, guard.mjs judges them, and its answer is translated back.
//   node tools/gloop/agent-hook.mjs codex     PreToolUse hook in .codex/hooks.json
//   node tools/gloop/agent-hook.mjs gemini    BeforeTool hook in .gemini/settings.json
// What differs from Claude Code:
//   - These agents cannot be made to put a permission prompt in front of the owner from a hook. A go line
//     (`node tools/gloop/go.mjs --go …`) is therefore refused here, and the owner runs it in their own
//     terminal. The ticket guard.mjs wrote for the line is removed, so the line cannot run from the agent.
//   - Codex edits files with one patch for several files. Each file in the patch is judged on its own.
// Exit: 0 the call may go on · 2 blocked, the reason is on stderr · 1 this script could not do its work
// (both agents then let the call go on and show the error; the guard is a seat belt, not a lock).
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ticketDir } from "./guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const AGENTS = { codex: "Codex", gemini: "Gemini CLI" };

// ── one file of a Codex patch: {path, kind: "add"|"update"|"delete", lines, moveTo} ────────────────────────
export function patchFiles(patch) {
  const files = [];
  let current = null;
  for (const line of String(patch).split("\n")) {
    const head = /^\*\*\* (Add|Update|Delete) File: (.+?)\s*$/.exec(line);
    if (head) { current = { path: head[2], kind: head[1].toLowerCase(), lines: [], moveTo: null }; files.push(current); continue; }
    const move = /^\*\*\* Move to: (.+?)\s*$/.exec(line);
    if (move && current) { current.moveTo = move[1]; continue; }
    if (/^\*\*\* End Patch\s*$/.test(line)) { current = null; continue; }
    if (/^\*\*\* Begin Patch\s*$/.test(line) || /^\*\*\* End of File\s*$/.test(line)) continue;
    if (current) current.lines.push(line);
  }
  return files;
}

// The text of a file after its part of the patch, or null when the patch does not fit the file as it is.
export function patched(before, file) {
  if (file.kind === "delete") return "";
  if (file.kind === "add") return file.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1)).join("\n") + "\n";
  const text = before.split("\n");
  let from = 0;
  const hunks = [];
  let hunk = null;
  for (const line of file.lines) {
    if (line.startsWith("@@")) { hunk = []; hunks.push(hunk); continue; }
    if (!hunk) { hunk = []; hunks.push(hunk); }
    if (/^[ +-]/.test(line)) hunk.push(line);
    else if (line === "") hunk.push(" ");
  }
  for (const h of hunks) {
    const old = h.filter((l) => !l.startsWith("+")).map((l) => l.slice(1));
    const fresh = h.filter((l) => !l.startsWith("-")).map((l) => l.slice(1));
    if (!old.length) { text.splice(text.length && text[text.length - 1] === "" ? text.length - 1 : text.length, 0, ...fresh); continue; }
    let at = -1;
    for (let i = from; i + old.length <= text.length && at < 0; i += 1) if (old.every((l, j) => text[i + j] === l)) at = i;
    for (let i = from; i + old.length <= text.length && at < 0; i += 1) if (old.every((l, j) => text[i + j].trimEnd() === l.trimEnd())) at = i;
    if (at < 0) return null;
    text.splice(at, old.length, ...fresh);
    from = at + fresh.length;
  }
  return text.join("\n");
}

// A command given as a list of words: the script of `bash -lc "<script>"`, or the words quoted and joined.
export function commandLine(command) {
  if (!Array.isArray(command)) return command;
  const words = command.map(String);
  if (words.length === 3 && /^(?:.*\/)?(?:sh|bash|zsh|dash)$/.test(words[0]) && /^-[a-z]*c$/.test(words[1])) return words[2];
  return words.map((w) => (/^[A-Za-z0-9_@%+=:,.\/-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`)).join(" ");
}

// ── the agent's call, as the calls guard.mjs reads ─────────────────────────────────────────────────────────
export function translate(agent, call) {
  const input = call.tool_input && typeof call.tool_input === "object" ? call.tool_input : {};
  const cwd = typeof call.cwd === "string" && call.cwd ? call.cwd : process.cwd();
  const base = { hook_event_name: "PreToolUse", cwd, permission_mode: typeof call.permission_mode === "string" ? call.permission_mode : undefined };
  const name = String(call.tool_name || "");
  if (agent === "codex") {
    if (name === "Bash") return [{ ...base, tool_name: "Bash", tool_input: { command: commandLine(input.command) } }];
    if (name === "apply_patch" || name === "Edit" || name === "Write") {
      const text = typeof input.command === "string" ? input.command : typeof input.patch === "string" ? input.patch : typeof input.input === "string" ? input.input : "";
      return patchFiles(text).flatMap((f) => {
        const target = resolve(cwd, f.path);
        let before = "";
        try { before = readFileSync(target, "utf8"); } catch { /* a new file */ }
        const after = patched(before, f);
        // A patch this script cannot apply is judged as an edit that empties the file: harmless for an ordinary
        // file, refused for a file whose content the consent gate reads.
        const content = after === null ? "" : after;
        if (!f.moveTo) return [{ ...base, tool_name: "Write", tool_input: { file_path: target, content } }];
        // A move takes the file away from its old path and writes it at the new one.
        return [{ ...base, tool_name: "Write", tool_input: { file_path: target, content: "" } }, { ...base, tool_name: "Write", tool_input: { file_path: resolve(cwd, f.moveTo), content } }];
      });
    }
    if (name.startsWith("mcp__")) return [{ ...base, tool_name: name, tool_input: input }];
    return [];
  }
  if (agent === "gemini") {
    if (name === "run_shell_command") return [{ ...base, cwd: typeof input.dir_path === "string" && input.dir_path ? resolve(cwd, input.dir_path) : cwd, tool_name: "Bash", tool_input: { command: input.command } }];
    if (name === "write_file") return [{ ...base, tool_name: "Write", tool_input: { file_path: input.file_path, content: input.content } }];
    if (name === "replace") return [{ ...base, tool_name: "Edit", tool_input: { file_path: input.file_path, old_string: input.old_string, new_string: input.new_string, replace_all: input.allow_multiple === true } }];
    if (name.startsWith("mcp_")) {
      const ctx = call.mcp_context && typeof call.mcp_context === "object" ? call.mcp_context : null;
      const rest = name.slice(4);
      const cut = rest.indexOf("_");
      const server = ctx && ctx.server_name ? ctx.server_name : cut < 0 ? rest : rest.slice(0, cut);
      const tool = ctx && ctx.tool_name ? ctx.tool_name : cut < 0 ? "" : rest.slice(cut + 1);
      return [{ ...base, tool_name: `mcp__${server}__${tool}`, tool_input: input }];
    }
    return [];
  }
  return [];
}

function clearTickets() {
  let names = [];
  try { names = readdirSync(ticketDir(ROOT)); } catch { return; }
  for (const f of names) { try { unlinkSync(join(ticketDir(ROOT), f)); } catch { /* already gone */ } }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const agent = process.argv[2];
  if (!AGENTS[agent] || process.argv.length !== 3) { process.stderr.write("usage: node tools/gloop/agent-hook.mjs codex|gemini   (hook JSON on stdin)\n"); process.exit(1); }
  let call;
  try { call = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }   // not a hook call this script can read: nothing to judge
  let calls;
  try { calls = translate(agent, call); } catch (e) { process.stderr.write(`tools/gloop/agent-hook.mjs: ${e.message}\n`); process.exit(1); }
  for (const one of calls) {
    const r = spawnSync(process.execPath, [join(HERE, "guard.mjs")], { input: JSON.stringify(one), encoding: "utf8", cwd: one.cwd, timeout: 30000 });
    if (r.status === 2) { process.stderr.write(r.stderr || "Blocked by tools/gloop/guard.mjs.\n"); process.exit(2); }
    if (r.status !== 0) { clearTickets(); process.stderr.write(`tools/gloop/agent-hook.mjs: guard.mjs did not finish (${r.error ? r.error.message : `exit ${r.status}`}).\n${r.stderr || ""}`); process.exit(1); }
    let decision = null;
    try { decision = JSON.parse(r.stdout).hookSpecificOutput.permissionDecision; } catch { decision = null; }
    if (decision === "ask") {
      // guard.mjs accepted a go line and asked for a permission prompt. This agent has none a hook can raise.
      clearTickets();
      process.stderr.write(`Blocked by tools/gloop/agent-hook.mjs: a go is not run from ${AGENTS[agent]}. A hook cannot put a permission prompt in front of the owner here, so nobody would have been asked.\n`
        + "Give the owner this exact line to run in their own terminal, from the project root, and wait for them to say it finished:\n"
        + `  ${String(one.tool_input.command).trim()}\n`
        + "Then read the result in ops/go-log.jsonl and go on with the step after the go. Do not look for another way to run it.\n");
      process.exit(2);
    }
  }
  if (agent === "gemini") process.stdout.write('{"decision":"allow"}\n');
  process.exit(0);
}
