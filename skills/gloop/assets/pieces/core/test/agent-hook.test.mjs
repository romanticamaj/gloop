// Protects: in Codex and Gemini CLI a deploy typed directly is blocked like in Claude Code, and a go line cannot run from the agent, because those agents have no permission prompt a hook can raise.
// Scope: agent-hook.mjs fed the hook JSON each agent documents, in a fresh project; nothing is executed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ENV, project, readJson, run } from "./helpers.mjs";
import { commandLine, patchFiles, patched, translate } from "../files/tools/agent-hook.mjs";

const root = project();
const hook = (agent, call) => run("node", [join(root, "tools", "gloop", "agent-hook.mjs"), agent], { cwd: root, env: ENV, input: JSON.stringify({ cwd: root, ...call }) });
const codex = (command, extra = {}) => hook("codex", { hook_event_name: "PreToolUse", tool_name: "Bash", permission_mode: "default", model: "m", turn_id: "t", tool_use_id: "u", tool_input: { command }, ...extra });
const gemini = (command) => hook("gemini", { hook_event_name: "BeforeTool", tool_name: "run_shell_command", tool_input: { command, description: "x" } });
const patch = (body) => hook("codex", { hook_event_name: "PreToolUse", tool_name: "apply_patch", permission_mode: "default", tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch\n` } });
const GO = 'node tools/gloop/go.mjs --go "yes" --what "deploy hello" -- supabase functions deploy hello';
const tickets = () => { try { return readdirSync(join(root, ".gloop", "go-tickets")).length; } catch { return 0; } };

test("the installer wires the hook for both agents", () => {
  assert.match(JSON.stringify(readJson(root, ".codex/hooks.json")), /agent-hook\.mjs\\" codex/);
  assert.match(JSON.stringify(readJson(root, ".gemini/settings.json")), /agent-hook\.mjs\\" gemini/);
  assert.ok(existsSync(join(root, "CLAUDE.md")) && existsSync(join(root, "GEMINI.md")));
});

test("Codex: a direct deploy is blocked with exit 2 and a reason on stderr; an ordinary command passes silently", () => {
  const r = codex("fastlane ios beta");
  assert.equal(r.code, 2);
  assert.match(r.err, /Blocked by tools\/gloop\/guard\.mjs/);
  for (const c of ["supabase db push", "git push origin main", "cd backend && wrangler deploy", "vercel deploy --prod"]) assert.equal(codex(c).code, 2, c);
  const ok = codex("npm test");
  assert.equal(ok.code, 0);
  assert.equal(ok.out, "", "Codex reads stdout as a hook answer: nothing is printed for a call that may go on");
  assert.equal(codex("git push origin feature/x").code, 0);
});

test("Codex: a command given as a list of words is read too", () => {
  assert.equal(codex(["bash", "-lc", "fastlane ios beta"]).code, 2);
  assert.equal(codex(["fastlane", "ios", "beta"]).code, 2);
  assert.equal(codex(["git", "status"]).code, 0);
  assert.equal(commandLine(["echo", "a b"]), "echo 'a b'");
  assert.equal(commandLine("npm test"), "npm test");
});

test("a go line is refused in both agents, the owner is given the line, and no ticket is left behind", () => {
  for (const r of [codex(GO), gemini(GO)]) {
    assert.equal(r.code, 2);
    assert.match(r.err, /a go is not run from (Codex|Gemini CLI)/);
    assert.match(r.err, /run in their own terminal/);
    assert.ok(r.err.includes(GO), "the exact line is shown");
    assert.equal(tickets(), 0, "go.mjs finds no ticket, so the line cannot run from the agent");
  }
});

test("go.mjs itself refuses the line an agent was refused, also when the agent gives its commands a terminal", () => {
  codex(GO);
  const noAgent = Object.fromEntries(Object.entries(ENV).filter(([k]) => !/^(CLAUDECODE|CODEX_|GEMINI_CLI|CURSOR_AGENT|OPENCODE|AI_AGENT)/.test(k)));
  const r = run("node", ["tools/gloop/go.mjs", "--go", "yes", "--what", "deploy hello", "--", "supabase", "functions", "deploy", "hello"], { cwd: root, env: { ...noAgent, CODEX_THREAD_ID: "t1" } });
  assert.equal(r.code, 3);
  assert.match(r.err, /started by a coding agent \(CODEX_THREAD_ID is set\)/);
  assert.match(r.err, /the owner runs this line in their own terminal/);
});

test("Codex: a patch is judged file by file", () => {
  assert.equal(patch("*** Add File: src/a.txt\n+hello").code, 0);
  assert.equal(patch('*** Update File: gloop.config.json\n@@\n-  "name": "Acme",\n+  "name": "Acme Two",').code, 0, "an ordinary key of the config can change");
  const policy = patch('*** Update File: gloop.config.json\n@@\n-    "production": "main"\n+    "production": "trunk"');
  assert.equal(policy.code, 2);
  assert.match(policy.err, /this edit changes branches/);
  for (const f of ["tools/gloop/guard.mjs", "tools/gloop/go.mjs", "tools/gloop/agent-hook.mjs", ".codex/hooks.json", ".gemini/settings.json", ".claude/settings.json"]) {
    assert.equal(patch(`*** Update File: ${f}\n@@\n-x\n+y`).code, 2, f);
    assert.equal(patch(`*** Delete File: ${f}`).code, 2, `delete ${f}`);
  }
  assert.equal(patch("*** Add File: src/b.txt\n+one\n*** Update File: tools/gloop/guard.mjs\n@@\n-x\n+y").code, 2, "one protected file in a patch of several stops the patch");
  assert.equal(patch("*** Update File: gloop.config.json\n*** Move to: old.json\n@@\n context").code, 2, "moving the config away empties the path the consent gate reads");
  assert.equal(patch('*** Update File: gloop.config.json\n@@\n-  "no such line": 1,\n+  "x": 2,').code, 2, "a patch that does not fit a file the consent gate reads is refused");
  assert.equal(patch("*** Update File: docs/decisions.md\n@@\n+2026-01-01 webAutoRelease: approved").code, 2, "the owner's ruling line is the owner's to write");
  assert.equal(patch("*** Update File: docs/decisions.md\n@@\n+- 2026-01-01 we use Postgres").code, 0);
  // A patch the hook cannot apply to the file as it is has an unknown result: refused where the owner's lines live.
  const unknown = patch("*** Update File: docs/decisions.md\n@@\n-a line that is not in the file\n+2026-01-01 webAutoRelease: approved");
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /the hook cannot tell what this edit would change/);
  assert.equal(patch("*** Update File: AGENTS.md\n@@\n-a line that is not in the file\n+x").code, 0, "an ordinary file is not held to that");
});

test("Codex: a patch whose file markers the hook cannot read does not pass", () => {
  // Markers are read with the blanks around them removed, as the patch tool reads them.
  assert.equal(patch("  *** Update File: tools/gloop/guard.mjs\n@@\n-x\n+y").code, 2, "an indented marker still names its file");
  // Inside a file's section an indented marker is either the next file or a context line of this one, depending
  // on who reads it. The hook does not pick: the patch is refused.
  for (const inside of [" *** Update File: docs/other.md", " *** Move to: docs/elsewhere.md", " *** End Patch", "\t*** Delete File: tools/gloop/guard.mjs", " *** End of File"]) {
    const r = patch(`*** Update File: docs/decisions.md\n@@\n${inside}\n+2026-01-01 webAutoRelease: approved`);
    assert.equal(r.code, 2, inside);
    assert.match(r.err, /looks like a patch marker and that the hook cannot read for certain/, inside);
  }
  assert.equal(patch("*** Add File: src/a.txt\n+one\n *** Update File: tools/gloop/guard.mjs\n@@\n-x\n+y").code, 2);
  assert.equal(patch("*** Update File: tools/gloop/guard.mjs   \n@@\n-x\n+y").code, 2);
  assert.deepEqual(patchFiles("\t*** Add File: a.txt \n+one").map((f) => [f.kind, f.path]), [["add", "a.txt"]]);
  for (const body of ["*** update file: tools/gloop/guard.mjs\n@@\n-x\n+y", "*** Add File: src/a.txt\n+one\n***Update File: tools/gloop/guard.mjs\n@@\n-x\n+y", "*** Add File: src/a.txt\n+one\n*** Move To: tools/gloop/guard.mjs"]) {
    const r = patch(body);
    assert.equal(r.code, 2, body);
    assert.match(r.err, /looks like a patch marker and that the hook cannot read for certain|names no file in a form the hook can read/);
  }
  const none = patch("@@\n-x\n+y");
  assert.equal(none.code, 2);
  assert.match(none.err, /names no file in a form the hook can read/);
  assert.deepEqual(patchFiles("*** Add File: a.txt\n+*** not a marker, a line of the file").stray, []);
});

test("the patch reader: files, kinds, moves and the text after the patch", () => {
  const files = patchFiles("*** Begin Patch\n*** Add File: a.txt\n+one\n+two\n*** Update File: b.txt\n*** Move to: c.txt\n@@ fn\n keep\n-old\n+new\n*** Delete File: d.txt\n*** End Patch");
  assert.deepEqual(files.map((f) => [f.path, f.kind, f.moveTo]), [["a.txt", "add", null], ["b.txt", "update", "c.txt"], ["d.txt", "delete", null]]);
  assert.equal(patched("", files[0]), "one\ntwo\n");
  assert.equal(patched("top\nkeep\nold\nend\n", files[1]), "top\nkeep\nnew\nend\n");
  assert.equal(patched("nothing like it\n", files[1]), null);
  assert.equal(patched("x\n", files[2]), "");
});

test("Gemini CLI: shell, file and connector calls are translated and judged", () => {
  const blocked = gemini("vercel deploy --prod");
  assert.equal(blocked.code, 2);
  assert.match(blocked.err, /Blocked by tools\/gloop\/guard\.mjs/);
  const ok = gemini("git status");
  assert.equal(ok.code, 0);
  assert.deepEqual(JSON.parse(ok.out), { decision: "allow" });
  assert.equal(hook("gemini", { tool_name: "write_file", tool_input: { file_path: join(root, "tools/gloop/guard.mjs"), content: "x" } }).code, 2);
  assert.equal(hook("gemini", { tool_name: "write_file", tool_input: { file_path: join(root, "src/a.txt"), content: "x" } }).code, 0);
  assert.equal(hook("gemini", { tool_name: "replace", tool_input: { file_path: join(root, "gloop.config.json"), old_string: '"production": "main"', new_string: '"production": "trunk"' } }).code, 2);
  assert.equal(hook("gemini", { tool_name: "replace", tool_input: { file_path: join(root, "gloop.config.json"), old_string: '"name": "Acme"', new_string: '"name": "Acme Two"' } }).code, 0);
  assert.equal(hook("gemini", { tool_name: "mcp_supabase_apply_migration", tool_input: {} }).code, 2);
  assert.equal(hook("gemini", { tool_name: "mcp_supabase_list_tables", tool_input: {} }).code, 0);
  assert.equal(hook("gemini", { tool_name: "mcp_my_server_deploy", mcp_context: { server_name: "vercel", tool_name: "create_deployment" }, tool_input: {} }).code, 2, "the server and tool names the agent reports are used when it gives them");
  assert.equal(hook("gemini", { tool_name: "read_file", tool_input: { file_path: "x" } }).code, 0);
});

test("Codex: connector tools keep their names; other tools are not judged", () => {
  assert.equal(hook("codex", { tool_name: "mcp__supabase__execute_sql", tool_input: {} }).code, 2);
  assert.equal(hook("codex", { tool_name: "mcp__supabase__list_tables", tool_input: {} }).code, 0);
  assert.equal(hook("codex", { tool_name: "update_plan", tool_input: {} }).code, 0);
  assert.deepEqual(translate("codex", { tool_name: "update_plan" }), []);
});

test("a call that is not hook JSON, or an unknown agent name, never blocks by accident", () => {
  assert.equal(run("node", [join(root, "tools", "gloop", "agent-hook.mjs"), "codex"], { cwd: root, env: ENV, input: "not json" }).code, 0);
  assert.equal(run("node", [join(root, "tools", "gloop", "agent-hook.mjs"), "someone"], { cwd: root, env: ENV, input: "{}" }).code, 1);
});
