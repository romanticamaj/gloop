// gloop-engine
// Protects: the project's own machinery (gate table, shell rules, AGENTS.md budget, consent guard, engine files).
// Scope: reads files and git metadata only; runs no gate, no device, no network. This is the `meta` gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listFiles, matchGlob, readJson, validateGates } from "../lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const files = listFiles(ROOT);
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const config = readJson(join(ROOT, "gloop.config.json"));
const gates = readJson(join(ROOT, "gates.json"));
const shells = files.filter((f) => f.endsWith(".sh"));
// Remove single-quoted spans (awk and perl programs) and comments before looking for shell variables.
const shellCode = (line) => (/^\s*#/.test(line) ? "" : line.replace(/'[^']*'/g, "''"));

test("gates.json is consistent: every gate is well formed and every gate a rule names exists", () => {
  assert.deepEqual(validateGates(gates), []);
});

test("every path rule in gates.json matches at least one file (a rule that matches nothing is a typo or a moved folder)", () => {
  const dead = gates.paths.filter((r) => !files.some((f) => matchGlob(r.match, f))).map((r) => r.match);
  assert.deepEqual(dead, []);
});

test("every script a gate command names exists", () => {
  const missing = [];
  for (const [name, g] of Object.entries(gates.gates)) {
    for (const m of g.cmd.matchAll(/(?:^|\s)(?:bash|node|sh)\s+(?!-)([\w./-]+\.(?:sh|mjs|js|cjs))/g)) if (!existsSync(join(ROOT, m[1]))) missing.push(`${name}: ${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test("bash 3.2 really reads a non-ASCII character after $var as part of the name (the reason for the next rule)", () => {
  const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "" };
  const braced = spawnSync("bash", ["-uc", 'v=x; echo "${v}（"'], { env, encoding: "utf8" });
  assert.equal(braced.stdout.trim(), "x（");
  const bare = spawnSync("bash", ["-uc", 'v=x; echo "$v（"'], { env, encoding: "utf8" });
  if (bare.status !== 0) assert.match(bare.stderr, /unbound variable/);   // newer bash is fine; the rule stays
});

test("every *.sh writes ${var}, never $var (bash 3.2 on macOS swallows a following non-ASCII character)", () => {
  const bad = [];
  for (const f of shells) {
    read(f).split("\n").forEach((line, i) => {
      if (/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(line)) bad.push(`${f}:${i + 1}: non-ASCII right after a bare variable: ${line.trim().slice(0, 90)}`);
      else if (!line.includes("lint:allow-bare-var") && /\$[A-Za-z_]/.test(shellCode(line))) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(bad, []);
});

test("every *.sh parses (bash -n)", () => {
  const bad = shells.filter((f) => spawnSync("bash", ["-n", join(ROOT, f)], { encoding: "utf8" }).status !== 0);
  assert.deepEqual(bad, []);
});

test("no script hard-codes a port or a home directory path (ports and names come from gloop.local.json)", () => {
  const scripts = files.filter((f) => /\.(sh|mjs|cjs|js|ts|rb|py)$/.test(f) || /(^|\/)(Fastfile|Appfile)$/.test(f)).filter((f) => !/(^|\/)node_modules\//.test(f));
  const port = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}\b|\bport\b["']?\s*[:=]\s*["']?\d{2,5}\b|--port[ =]\d{2,5}\b|\bemulator-\d{4}\b/i;
  const home = new RegExp(`/${"Users"}/[A-Za-z0-9._-]+/|/${"home"}/[A-Za-z0-9._-]+/|[A-Z]:\\\\${"Users"}\\\\`);
  const bad = [];
  for (const f of scripts) {
    read(f).split("\n").forEach((line, i) => {
      if (line.includes("lint:allow-literal")) return;
      if (port.test(line)) bad.push(`${f}:${i + 1}: hard-coded port: ${line.trim().slice(0, 90)}`);
      if (home.test(line)) bad.push(`${f}:${i + 1}: home directory path: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(bad, []);
});

test("AGENTS.md is within its size budget", () => {
  const budget = (config.agentsMd && config.agentsMd.maxLines) || 170;
  const lines = read("AGENTS.md").split("\n").length;
  assert.ok(lines <= budget, `AGENTS.md has ${lines} lines; the budget is ${budget}. Move detail into docs/ or turn a rule into a test.`);
});

test("every rule in AGENTS.md names what enforces it, or is marked unenforced with a date", () => {
  const bad = [];
  read("AGENTS.md").split("\n").forEach((line, i) => {
    if (!/^\s*[-*] /.test(line)) return;
    const enforced = line.match(/\[enforced: ([^\]]+)\]/);
    if (enforced) {
      for (const p of enforced[1].split(",").map((s) => s.trim().replace(/`/g, ""))) if (!existsSync(join(ROOT, p))) bad.push(`AGENTS.md:${i + 1}: enforcing file ${p} does not exist`);
    } else if (!/\[unenforced \d{4}-\d{2}-\d{2}\]/.test(line)) bad.push(`AGENTS.md:${i + 1}: add [enforced: <script or test path>] or [unenforced YYYY-MM-DD]: ${line.trim().slice(0, 70)}`);
  });
  assert.deepEqual(bad, []);
});

test("gloop.local.json is ignored by git (machine facts and account names stay off the remote)", () => {
  assert.equal(spawnSync("git", ["check-ignore", "-q", "gloop.local.json"], { cwd: ROOT }).status, 0);
  assert.ok(!spawnSync("git", ["ls-files", "gloop.local.json"], { cwd: ROOT, encoding: "utf8" }).stdout.trim(), "gloop.local.json is tracked; run git rm --cached");
});

test("gloop.config.json holds no machine facts", () => {
  const text = JSON.stringify(config);
  const home = new RegExp(`/${"Users"}/|/${"home"}/[a-z]`);
  assert.ok(!home.test(text), "a home directory path belongs in gloop.local.json");
  assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(text), "an IP address belongs in gloop.local.json");
});

test("the consent guard is wired: hook in .claude/settings.json, and every ask rule is in the guarded list", () => {
  const settings = readJson(join(ROOT, ".claude", "settings.json"));
  const hooks = JSON.stringify((settings.hooks && settings.hooks.PreToolUse) || []);
  assert.match(hooks, /tools\/gloop\/guard\.mjs/, "the PreToolUse hook for Bash must run tools/gloop/guard.mjs");
  const guarded = readJson(join(ROOT, "tools", "gloop", "guarded.json")).patterns;
  for (const pieceRule of readJson(join(ROOT, "tools", "gloop", "engine.lock.json")).guarded || []) {
    assert.ok(guarded.includes(pieceRule), `tools/gloop/guarded.json lost ${pieceRule}`);
    assert.ok(settings.permissions.ask.includes(pieceRule), `.claude/settings.json permissions.ask lost ${pieceRule}`);
  }
});

test("the consent guard is wired for Codex and Gemini CLI too", () => {
  const codex = JSON.stringify((readJson(join(ROOT, ".codex", "hooks.json")).hooks || {}).PreToolUse || []);
  assert.match(codex, /tools\/gloop\/agent-hook\.mjs\\" codex/, ".codex/hooks.json: the PreToolUse hook must run tools/gloop/agent-hook.mjs codex (the installer writes it: gloop.mjs upgrade)");
  const gemini = JSON.stringify((readJson(join(ROOT, ".gemini", "settings.json")).hooks || {}).BeforeTool || []);
  assert.match(gemini, /tools\/gloop\/agent-hook\.mjs\\" gemini/, ".gemini/settings.json: the BeforeTool hook must run tools/gloop/agent-hook.mjs gemini (the installer writes it: gloop.mjs upgrade)");
});

test("CLAUDE.md and GEMINI.md bring in AGENTS.md, so every agent reads the same rules", () => {
  for (const [file, line] of [["CLAUDE.md", /^@(?:\.\/)?AGENTS\.md\s*$/m], ["GEMINI.md", /^@(?:\.\/)?AGENTS\.md\s*$/m]]) {
    if (!existsSync(join(ROOT, file))) continue;   // without the file the agent reads AGENTS.md itself, or is not used here
    assert.match(read(file), line, `${file} must have a line of its own that imports AGENTS.md: @AGENTS.md in CLAUDE.md, @./AGENTS.md in GEMINI.md`);
  }
});

test("engine files are unedited (fix an engine script in the gloop skill, then upgrade)", () => {
  const lock = readJson(join(ROOT, "tools", "gloop", "engine.lock.json"));
  const bad = [];
  for (const [piece, info] of Object.entries(lock.pieces)) {
    for (const [file, hash] of Object.entries(info.files)) {
      if (!existsSync(join(ROOT, file))) bad.push(`${file} (${piece}): missing`);
      else if (createHash("sha256").update(readFileSync(join(ROOT, file))).digest("hex") !== hash) bad.push(`${file} (${piece}): edited locally`);
    }
    assert.equal(config.pieces[piece], info.version, `gloop.config.json pieces.${piece} and engine.lock.json disagree`);
  }
  assert.deepEqual(bad, []);
});

test("test files start with the two header lines (what they protect, then scope)", () => {
  const r = spawnSync("node", [join(ROOT, "tools", "gloop", "commit-check.mjs"), "--headers"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
});
