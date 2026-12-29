#!/usr/bin/env node
// gloop installer. Lives in the skill, runs from a project root, needs Node 20+ and nothing else.
//   node <skill>/scripts/gloop.mjs init --name <Name> --slug <slug> [--surfaces ios,android,web,backend] [--set key=value …] [--force]
//   node <skill>/scripts/gloop.mjs add <piece> [--set key=value …] [--force]
//   node <skill>/scripts/gloop.mjs set <key>=<value> […]      change a config value later; re-renders the seed files that contain it
//   node <skill>/scripts/gloop.mjs upgrade [--dry-run]
//   node <skill>/scripts/gloop.mjs list
//   node <skill>/scripts/gloop.mjs validate [<piece>]
//   node <skill>/scripts/gloop.mjs doctor [doctor flags]
// Exit: 0 done · 1 refused (reason printed) · 2 usage error or an invalid piece.
// It never commits, never pushes and never reaches the network. The piece format is in references/pieces.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { CORE_READ_ONLY, LOCAL_SHAPES, OWNER_LOCAL_KEYS, SLUG_RE, shapeProblem, toolCheckArgv, verifyArgv } from "../assets/pieces/core/files/tools/lib.mjs";

const SKILL = dirname(dirname(fileURLToPath(import.meta.url)));
const PIECES = process.env.GLOOP_PIECES_DIR || join(SKILL, "assets", "pieces");
// Pieces carry hooks, permission rules and scripts: say so loudly when they do not come from this skill.
if (process.env.GLOOP_PIECES_DIR) process.stderr.write(`gloop: PIECES COME FROM ${PIECES} (GLOOP_PIECES_DIR is set), not from this skill. Unset it unless you meant that.\n`);
const ENGINE_NOTE = "— do not edit here; fix it in the gloop skill";
const LOCK = "tools/gloop/engine.lock.json";
const GUARDED = "tools/gloop/guarded.json";
const USAGE = `usage: node gloop.mjs init --name <Name> --slug <slug> [--surfaces a,b] [--set key=value …] [--force]
       node gloop.mjs add <piece> [--set key=value …] [--force]
       node gloop.mjs set <key>=<value> […]
       node gloop.mjs set --local <key>=<value> […]     a machine fact, into gloop.local.json
       node gloop.mjs upgrade [--dry-run]
       node gloop.mjs list | validate [<piece>] | doctor [flags]`;
const SURFACES = ["ios", "android", "web", "backend"];

const die = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code); };
const sha = (data) => createHash("sha256").update(data).digest("hex");
const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function write(root, rel, data, mode) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  if (mode) chmodSync(file, mode);
}
const writeJson = (root, rel, value) => write(root, rel, `${JSON.stringify(value, null, 2)}\n`);

function parse(argv, spec) {
  const out = { _: [], set: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("-")) { out._.push(a); continue; }
    if (!spec[a]) die(`unknown flag ${a}\n${USAGE}`, 2);
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (spec[a] === "bool") { out[key] = true; continue; }
    if (i + 1 >= argv.length) die(`flag ${a} needs a value\n${USAGE}`, 2);
    if (a === "--set") out.set.push(argv[i += 1]); else out[key] = argv[i += 1];
  }
  return out;
}

// ── piece format ──────────────────────────────────────────────────────────────────────────────────────────
// Settings files of coding agents other than Claude Code that a piece may merge into (JSON, same merge as .claude/settings.json).
const AGENT_FILES = [".codex/hooks.json", ".gemini/settings.json"];
const PIECE_KEYS = ["name", "version", "summary", "trigger", "requires", "platform", "files", "gates", "config", "local", "permissions", "settings", "agentFiles", "gitignore", "agentsMd", "ownerSteps", "after", "tools", "defaults", "readOnly", "guard"];
const ALLOC_TYPES = ["port", "simulator", "avd", "emulator-port"];

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === ".DS_Store") continue;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name))); else out.push(join(dir, e.name));
  }
  return out;
}
// One entry per file to install: a `from` that is a directory is copied recursively under `to`.
function expandFiles(dir, piece) {
  const out = [];
  for (const f of piece.files || []) {
    const src = join(dir, f.from);
    if (!existsSync(src)) continue;
    if (statSync(src).isDirectory()) for (const file of walk(src)) out.push({ src: file, to: join(f.to, relative(src, file)), kind: f.kind });
    else out.push({ src, to: f.to, kind: f.kind });
  }
  return out;
}
const engineHeaderLine = (text) => text.split("\n").slice(0, 2).findIndex((l) => l.includes("gloop-engine"));

// The readOnly pairs a piece's verify commands may use: core's, its own and those of the pieces it requires.
function pairsFor(dir, p, seen = new Set()) {
  const out = [...CORE_READ_ONLY, ...(Array.isArray(p.readOnly) ? p.readOnly.filter((x) => typeof x === "string") : [])];
  for (const need of Array.isArray(p.requires) ? p.requires : []) {
    if (seen.has(need) || typeof need !== "string" || !/^[a-z][a-z0-9-]*$/.test(need)) continue;
    seen.add(need);
    try { out.push(...pairsFor(join(dirname(dir), need), JSON.parse(readFileSync(join(dirname(dir), need, "piece.json"), "utf8")), seen)); } catch { /* reported by validate as a missing requirement */ }
  }
  return out;
}

function validatePiece(dir) {
  const errors = [];
  const file = join(dir, "piece.json");
  if (!existsSync(file)) return { piece: null, errors: ["piece.json is missing"] };
  let p;
  try { p = JSON.parse(readFileSync(file, "utf8")); } catch (e) { return { piece: null, errors: [`piece.json is not valid JSON: ${e.message}`] }; }
  const str = (k) => { if (typeof p[k] !== "string" || !p[k].trim()) errors.push(`${k}: required, a non-empty string`); };
  const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string" && s);
  for (const k of Object.keys(p)) if (!PIECE_KEYS.includes(k)) errors.push(`${k}: unknown key (allowed: ${PIECE_KEYS.join(", ")})`);
  for (const k of ["name", "version", "summary", "trigger"]) str(k);
  if (typeof p.name === "string" && p.name !== dir.split("/").pop()) errors.push(`name: "${p.name}" must equal its folder name "${dir.split("/").pop()}"`);
  if (typeof p.name === "string" && !/^[a-z][a-z0-9-]*$/.test(p.name)) errors.push("name: lowercase letters, digits and '-'");
  if (typeof p.version === "string" && !/^\d+\.\d+\.\d+$/.test(p.version)) errors.push(`version: "${p.version}" must be MAJOR.MINOR.PATCH`);
  if (p.requires !== undefined && !strings(p.requires) && !(Array.isArray(p.requires) && !p.requires.length)) errors.push("requires: an array of piece names");
  if (p.platform !== undefined && !["any", "macos"].includes(p.platform)) errors.push('platform: "any" or "macos"');
  if (!Array.isArray(p.files)) errors.push("files: required, an array (may be empty)");
  else p.files.forEach((f, i) => {
    if (!isObject(f)) { errors.push(`files[${i}]: an object {from, to, kind}`); return; }
    for (const k of Object.keys(f)) if (!["from", "to", "kind"].includes(k)) errors.push(`files[${i}].${k}: unknown key`);
    if (typeof f.from !== "string" || !f.from) errors.push(`files[${i}].from: required`);
    else if (f.from.startsWith("/") || f.from.split("/").includes("..")) errors.push(`files[${i}].from: a path inside the piece folder`);
    else if (!existsSync(join(dir, f.from))) errors.push(`files[${i}].from: ${f.from} does not exist in the piece`);
    if (typeof f.to !== "string" || !f.to) errors.push(`files[${i}].to: required`);
    else if (f.to.startsWith("/") || f.to.split("/").includes("..")) errors.push(`files[${i}].to: a path inside the project (no leading /, no ..)`);
    if (!["engine", "seed"].includes(f.kind)) errors.push(`files[${i}].kind: "engine" or "seed"`);
  });
  if (!errors.length) {
    const seen = new Map();
    for (const f of expandFiles(dir, p)) {
      if (seen.has(f.to)) errors.push(`files: ${f.to} is written twice (${relative(dir, seen.get(f.to))} and ${relative(dir, f.src)})`);
      seen.set(f.to, f.src);
      if (f.kind !== "engine") continue;
      if (/\{\{[A-Z][A-Z0-9_]*\}\}/.test(f.to)) errors.push(`files: engine file ${f.to} must not have a placeholder in its path`);
      if (engineHeaderLine(readFileSync(f.src, "utf8")) < 0) errors.push(`files: engine file ${relative(dir, f.src)} needs a comment containing "gloop-engine" on line 1 (line 2 after a shebang); files that cannot carry a comment are seeds`);
    }
  }
  if (p.gates !== undefined) {
    if (!isObject(p.gates)) errors.push("gates: an object {gates, paths, always}");
    else {
      for (const k of Object.keys(p.gates)) if (!["gates", "paths", "always"].includes(k)) errors.push(`gates.${k}: unknown key`);
      for (const [name, g] of Object.entries(p.gates.gates || {})) {
        if (!isObject(g) || typeof g.cmd !== "string" || !g.cmd) errors.push(`gates.gates.${name}.cmd: required`);
        if (!isObject(g) || !["fast", "heavy", "device"].includes(g.level)) errors.push(`gates.gates.${name}.level: "fast", "heavy" or "device"`);
      }
      (p.gates.paths || []).forEach((r, i) => { if (!isObject(r) || typeof r.match !== "string" || !Array.isArray(r.gates)) errors.push(`gates.paths[${i}]: an object {match, gates: []}`); });
      if (p.gates.paths !== undefined && !Array.isArray(p.gates.paths)) errors.push("gates.paths: an array");
      if (p.gates.always !== undefined && !strings(p.gates.always)) errors.push("gates.always: an array of gate names");
    }
  }
  for (const k of ["config", "settings"]) if (p[k] !== undefined && !isObject(p[k])) errors.push(`${k}: an object`);
  if (p.agentFiles !== undefined) {
    if (!isObject(p.agentFiles)) errors.push("agentFiles: an object {<settings file>: {…}}");
    else for (const [rel, v] of Object.entries(p.agentFiles)) {
      if (!AGENT_FILES.includes(rel)) errors.push(`agentFiles: ${JSON.stringify(rel)} is not one of ${AGENT_FILES.join(", ")}`);
      if (!isObject(v)) errors.push(`agentFiles.${rel}: an object`);
    }
  }
  if (p.local !== undefined) {
    if (!isObject(p.local)) errors.push("local: an object {keys, allocate}");
    else {
      for (const k of Object.keys(p.local)) if (!["keys", "allocate"].includes(k)) errors.push(`local.${k}: unknown key`);
      if (p.local.keys !== undefined && !Array.isArray(p.local.keys)) errors.push("local.keys: an array of key names or {key, shape, optional, why, step, probe} objects");
      else (p.local.keys || []).forEach((k, i) => {
        if (typeof k === "string") { if (!/^[A-Za-z][A-Za-z0-9]*$/.test(k)) errors.push(`local.keys[${i}]: a key name is letters and digits`); return; }
        if (!isObject(k) || typeof k.key !== "string" || !/^[A-Za-z][A-Za-z0-9]*$/.test(k.key)) { errors.push(`local.keys[${i}]: a key name, or an object with "key"`); return; }
        for (const f of Object.keys(k)) if (!["key", "shape", "optional", "why", "step", "probe"].includes(f)) errors.push(`local.keys[${i}].${f}: unknown key`);
        if (k.shape !== undefined && !LOCAL_SHAPES.includes(k.shape)) errors.push(`local.keys[${i}].shape: one of ${LOCAL_SHAPES.join(", ")}`);
        if (k.optional !== undefined && typeof k.optional !== "boolean") errors.push(`local.keys[${i}].optional: true or false`);
        for (const f of ["why", "step"]) if (k[f] !== undefined && (typeof k[f] !== "string" || !k[f])) errors.push(`local.keys[${i}].${f}: a non-empty string`);
        if (k.probe !== undefined && !(isObject(k.probe) && typeof k.probe.portKey === "string" && k.shape === "host")) errors.push(`local.keys[${i}].probe: {portKey: "<local key>"} on a key of shape "host"`);
      });
      for (const [k, spec] of Object.entries(p.local.allocate || {})) if (!isObject(spec) || !ALLOC_TYPES.includes(spec.type)) errors.push(`local.allocate.${k}.type: one of ${ALLOC_TYPES.join(", ")}`);
    }
  }
  if (p.permissions !== undefined) {
    if (!isObject(p.permissions)) errors.push("permissions: an object {allow, ask, deny}");
    else for (const [k, v] of Object.entries(p.permissions)) {
      if (!["allow", "ask", "deny"].includes(k)) errors.push(`permissions.${k}: unknown key`);
      else if (!Array.isArray(v) || !v.every((s) => typeof s === "string" && /^[A-Za-z_]+(\(.+\))?$/.test(s))) errors.push(`permissions.${k}: an array of rules such as "Bash(fastlane *)"`);
    }
  }
  if (p.gitignore !== undefined && !strings(p.gitignore)) errors.push("gitignore: an array of lines");
  if (p.agentsMd !== undefined) {
    if (typeof p.agentsMd !== "string" || !existsSync(join(dir, p.agentsMd))) errors.push("agentsMd: a file inside the piece folder");
    else {
      const lines = readFileSync(join(dir, p.agentsMd), "utf8").trimEnd().split("\n");
      if (lines.length > 15) errors.push(`agentsMd: ${lines.length} lines; the limit is 15`);
      lines.forEach((l, i) => { if (/^\s*[-*] /.test(l) && !/\[enforced: [^\]]+\]|\[unenforced \d{4}-\d{2}-\d{2}\]|\[unenforced \{\{TODAY\}\}\]/.test(l)) errors.push(`agentsMd line ${i + 1}: a rule line ends with [enforced: <path>] or [unenforced YYYY-MM-DD]`); });
    }
  }
  if (p.ownerSteps !== undefined) {
    if (!Array.isArray(p.ownerSteps)) errors.push("ownerSteps: an array");
    else p.ownerSteps.forEach((s, i) => {
      if (!isObject(s)) { errors.push(`ownerSteps[${i}]: an object`); return; }
      if (typeof s.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(s.id)) errors.push(`ownerSteps[${i}].id: lowercase letters, digits and '-'`);
      for (const k of ["text", "why", "leadTime"]) if (typeof s[k] !== "string" || !s[k]) errors.push(`ownerSteps[${i}].${k}: required`);
      if (typeof s.irreversible !== "boolean") errors.push(`ownerSteps[${i}].irreversible: true or false`);
      if (!(s.verify === null || (typeof s.verify === "string" && s.verify))) errors.push(`ownerSteps[${i}].verify: a read-only command, or null`);
      else if (s.verify !== null) { const v = verifyArgv(s.verify, { pairs: pairsFor(dir, p) }); if (v.problem) errors.push(`ownerSteps[${i}].verify (${s.id}): ${v.problem.split(". Allowed:")[0]} (the allowed forms are listed in references/pieces.md; use null when no read-only check exists)`); }
    });
  }
  if (p.after !== undefined && !strings(p.after)) errors.push("after: an array of commands");
  if (p.tools !== undefined) {
    if (!Array.isArray(p.tools)) errors.push("tools: an array of {name, check, why}");
    else p.tools.forEach((t, i) => {
      if (!isObject(t)) { errors.push(`tools[${i}]: an object {name, check, why}`); return; }
      for (const k of Object.keys(t)) if (!["name", "check", "why", "optional", "platform", "verified", "npx", "install"].includes(k)) errors.push(`tools[${i}].${k}: unknown key`);
      if (typeof t.name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(t.name)) errors.push(`tools[${i}].name: required, a plain tool name`);
      if (typeof t.why !== "string" || !t.why) errors.push(`tools[${i}].why: required`);
      const c = toolCheckArgv(t.check);
      if (c.problem) errors.push(`tools[${i}].check: ${c.problem} (it is run without a shell and must only read)`);
      for (const k of ["optional", "npx"]) if (t[k] !== undefined && typeof t[k] !== "boolean") errors.push(`tools[${i}].${k}: true or false`);
      if (t.platform !== undefined && !["any", "macos"].includes(t.platform)) errors.push(`tools[${i}].platform: "any" or "macos"`);
      for (const k of ["verified", "install"]) if (t[k] !== undefined && (typeof t[k] !== "string" || /[\n\r]/.test(t[k]))) errors.push(`tools[${i}].${k}: one line of text`);
    });
  }
  if (p.defaults !== undefined) {
    if (!isObject(p.defaults)) errors.push("defaults: an object {<configKey>: {value, placeholder}}");
    else for (const [k, d] of Object.entries(p.defaults)) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(k) || RESERVED_KEYS.includes(k)) errors.push(`defaults.${k}: a top-level config key in camelCase (not ${RESERVED_KEYS.join(", ")})`);
      if (!isObject(d) || typeof d.value !== "string" || !d.value) errors.push(`defaults.${k}.value: required, a string (placeholders such as {{APP_SLUG_COMPACT}} are allowed)`);
      else if (d.placeholder !== undefined && typeof d.placeholder !== "boolean") errors.push(`defaults.${k}.placeholder: true or false`);
      if (isObject(d)) for (const f of Object.keys(d)) if (!["value", "placeholder"].includes(f)) errors.push(`defaults.${k}.${f}: unknown key`);
    }
  }
  if (p.readOnly !== undefined) {
    const engine = Array.isArray(p.files) && !errors.some((e) => e.startsWith("files")) ? expandFiles(dir, p).filter((f) => f.kind === "engine").map((f) => f.to) : [];
    if (!strings(p.readOnly)) errors.push('readOnly: an array of "<script> [first words]" strings');
    else p.readOnly.forEach((pair, i) => {
      if (!/^[A-Za-z0-9_-]+\.(mjs|sh)( [A-Za-z0-9_:.=-]+)*$/.test(pair)) errors.push(`readOnly[${i}]: "<script>.mjs|.sh" followed by the plain words its arguments start with`);
      else if (!engine.includes(`tools/gloop/${pair.split(" ")[0]}`)) errors.push(`readOnly[${i}]: ${pair.split(" ")[0]} is not an engine file this piece installs under tools/gloop/`);
      else if (pair.split(" ").slice(1).some((w) => ["--go", "--write", "--clean", "--kill", "--allocate", "--force", "--fix", "--apply", "--verify"].includes(w.split("=")[0]))) errors.push(`readOnly[${i}]: ${pair} names a flag that changes something`);
    });
  }
  if (p.guard !== undefined) {
    if (!isObject(p.guard)) errors.push("guard: an object {rules, hosts, providers, connectorTools, connectorReads}");
    else {
      for (const k of Object.keys(p.guard)) if (!["rules", "hosts", "providers", "connectorTools", "connectorReads"].includes(k)) errors.push(`guard.${k}: unknown key`);
      if (p.guard.connectorReads !== undefined && !(Array.isArray(p.guard.connectorReads) && p.guard.connectorReads.length > 0 && p.guard.connectorReads.every((x) => typeof x === "string" && /^[a-z0-9_*]{2,60}$/.test(x) && /[a-z0-9]{3}/.test(x)))) errors.push('guard.connectorReads: an array of connector tool names that only read ("query_logs"), lowercase with _, * for any run of characters');
      if (p.guard.connectorTools !== undefined && !(isObject(p.guard.connectorTools) && Object.entries(p.guard.connectorTools).every(([word, list]) => /^[a-z0-9][a-z0-9-]{2,30}$/.test(word) && Array.isArray(list) && list.length > 0 && list.every((x) => typeof x === "string" && /^[a-z0-9_*]{2,60}$/.test(x) && /[a-z0-9]/.test(x))))) errors.push('guard.connectorTools: {"<word in a connector server\'s name>": ["<tool name, lowercase with _, * for any run of characters>", …]}');
      if (p.guard.providers !== undefined && !(Array.isArray(p.guard.providers) && p.guard.providers.every((x) => typeof x === "string" && /^[a-z0-9][a-z0-9-]{2,30}$/.test(x)))) errors.push('guard.providers: an array of lowercase words found in a connector server\'s name ("supabase")');
      const words = (v) => Array.isArray(v) && v.length > 0 && v.every((w) => typeof w === "string" && /^[A-Za-z0-9@._:*=-]+$/.test(w));
      if (p.guard.rules !== undefined && !Array.isArray(p.guard.rules)) errors.push("guard.rules: an array");
      else (p.guard.rules || []).forEach((r, i) => {
        if (!isObject(r) || (typeof r.tool !== "string") === (typeof r.script !== "string")) { errors.push(`guard.rules[${i}]: an object with either "tool" or "script"`); return; }
        for (const k of Object.keys(r)) if (!["tool", "script", "sub", "needFlag", "anyFlag", "notFlag", "anyWord", "unless"].includes(k)) errors.push(`guard.rules[${i}].${k}: unknown key`);
        if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(r.tool || r.script)) errors.push(`guard.rules[${i}]: a plain program or script name`);
        for (const k of ["sub", "needFlag", "anyFlag", "notFlag", "anyWord"]) if (r[k] !== undefined && !words(r[k])) errors.push(`guard.rules[${i}].${k}: an array of words`);
        if (r.unless !== undefined && !(Array.isArray(r.unless) && r.unless.every((u) => typeof u === "string" && /^[a-z0-9-]+( [a-z0-9-]+)*$/.test(u)))) errors.push(`guard.rules[${i}].unless: an array of read-only subcommands such as "env ls"`);
      });
      if (p.guard.hosts !== undefined && !(Array.isArray(p.guard.hosts) && p.guard.hosts.every((h) => typeof h === "string" && /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)))) errors.push('guard.hosts: an array of host names ("api.example.com" or "*.example.com")');
    }
  }
  return { piece: p, errors };
}

const available = () => (existsSync(PIECES) ? readdirSync(PIECES, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []);
function loadPiece(name) {
  const dir = join(PIECES, name);
  if (!existsSync(dir)) die(`no piece named ${name}. Available: ${available().join(", ") || "(none)"}`);
  const { piece, errors } = validatePiece(dir);
  if (errors.length) die(`piece ${name} is invalid:\n  ${errors.join("\n  ")}`, 2);
  return { dir, piece };
}

// ── placeholders ──────────────────────────────────────────────────────────────────────────────────────────
const today = () => { const d = new Date(); const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
// ── values that end up in file contents, paths, labels and commands ──────────────────────────────────────
// They are substituted into Ruby, YAML, Gradle, JSON and Markdown, so they may not carry anything that ends a
// string or a comment: no control characters, no newline, no quotes, no shell or template metacharacters.
const RESERVED_KEYS = ["name", "slug", "surfaces", "branches", "pieces", "placeholders", "__proto__", "constructor", "prototype"];
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59}$/u;
const ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const GENERIC_RE = /^[^\x00-\x1f\x7f"'`$\\<>|;&{}]{0,200}$/u;
function valueProblem(key, value) {
  if (typeof value === "boolean" || typeof value === "number") return null;
  if (typeof value !== "string") return "must be a string, a number or true/false";
  if (/[\x00-\x1f\x7f]/.test(value)) return "contains a control character or a line break";
  if (key === "slug") return SLUG_RE.test(value) ? null : "lowercase letters, digits and '-', starting with a letter, at most 63 characters";
  if (key === "name") return NAME_RE.test(value) ? null : "letters, digits, spaces and . _ - only, 1 to 60 characters, starting with a letter or digit";
  if (key === "bundleId" || key === "androidPackage") return ID_RE.test(value) && value.length <= 155 ? null : "a reverse-DNS identifier such as com.example.app (letters, digits, '_' and dots)";
  if (key.startsWith("branches.")) return spawnSync("git", ["check-ref-format", "--branch", value], { encoding: "utf8" }).status === 0 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) ? null : "not a valid branch name";
  return GENERIC_RE.test(value) ? null : "at most 200 characters and none of \" ' ` $ \\ < > | ; & { }";
}
// Keys the consent gate reads as policy: which branch is production, which hosts and connectors are exempt,
// whether a release may run unasked, which store tracks count as closed. The installer sets none of them; the owner edits
// gloop.config.json by hand (the guard hook does not let an agent make that edit).
const POLICY_WHY = "the consent gate reads this key as policy, so the installer does not set it: the owner edits gloop.config.json by hand";
const policyKey = (key, atInit = false) => key === "guard" || key.startsWith("guard.") || key === "release" || key === "release.webAutoRelease" || key === "release.closedTracks" || (!atInit && (key === "branches" || key.startsWith("branches.")));
function keyProblem(key, atInit = false) {
  const parts = key.split(".");
  if (policyKey(key, atInit)) return POLICY_WHY;
  if (!parts.every((k) => /^[A-Za-z][A-Za-z0-9]*$/.test(k))) return "a key is letters and digits, with dots between levels (for example web.url)";
  if (parts.some((k) => ["__proto__", "constructor", "prototype"].includes(k))) return "not a config key";
  if (["slug", "pieces", "placeholders"].includes(parts[0])) return `${parts[0]} cannot be set this way${parts[0] === "slug" ? " (the slug is in paths, labels and container names; it is fixed at init)" : ""}`;
  return null;
}
// Every string in a config that came from disk (a cloned repository's file is input, not trusted text).
function checkConfig(config) {
  for (const key of ["slug", "name"]) if (config[key] !== undefined) { const why = valueProblem(key, config[key]); if (why) die(`gloop.config.json: ${key} is not usable: ${why}`, 2); }
  for (const [k, v] of Object.entries(config.branches || {})) { const why = valueProblem(`branches.${k}`, v); if (why) die(`gloop.config.json: branches.${k} is not usable: ${why}`, 2); }
}
const insideProject = (rel) => { const n = normalize(rel); return Boolean(rel) && !n.startsWith("/") && !/^[A-Za-z]:/.test(n) && !n.split(/[\\/]/).includes(".."); };

function lookup(key, config, local) {
  const special = { APP_NAME: config.name, APP_SLUG: config.slug, APP_SLUG_COMPACT: typeof config.slug === "string" ? config.slug.replace(/-/g, "") : undefined, TODAY: today(), SURFACES: (config.surfaces || []).join(", ") || "none yet", INTEGRATION_BRANCH: config.branches && config.branches.integration, PRODUCTION_BRANCH: config.branches && config.branches.production };
  if (special[key] !== undefined) return special[key];
  const camel = key.toLowerCase().replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  for (const source of [config, local || {}]) if (["string", "number"].includes(typeof source[camel])) return String(source[camel]);
  return undefined;
}
function render(text, config, local, missing) {
  return text.replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (all, key) => {
    const v = lookup(key, config, local);
    if (v === undefined) { missing.add(key); return all; }
    const why = valueProblem(camelOf(key), v);
    if (why && !["TODAY", "SURFACES"].includes(key)) die(`the value for {{${key}}} cannot be written into project files: ${why}`, 2);
    return v;
  });
}
const deepRender = (v, c, l, m) => (typeof v === "string" ? render(v, c, l, m) : Array.isArray(v) ? v.map((x) => deepRender(x, c, l, m)) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepRender(x, c, l, m)])) : v);
const camelOf = (key) => key.toLowerCase().replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

// Existing values win; objects merge key by key; arrays gain the entries they do not have yet.
function mergeDefaults(target, defaults) {
  for (const [k, v] of Object.entries(defaults)) {
    if (target[k] === undefined) target[k] = structuredClone(v);
    else if (isObject(target[k]) && isObject(v)) mergeDefaults(target[k], v);
    else if (Array.isArray(target[k]) && Array.isArray(v)) for (const item of v) if (!target[k].some((x) => JSON.stringify(x) === JSON.stringify(item))) target[k].push(structuredClone(item));
  }
  return target;
}
function setPath(obj, assignment, atInit = false) {
  const eq = assignment.indexOf("=");
  if (eq < 1) die(`--set takes key=value, got ${assignment.slice(0, 40)}`, 2);
  const key = assignment.slice(0, eq);
  const raw = assignment.slice(eq + 1);
  const badKey = keyProblem(key, atInit);
  if (badKey) die(`--set ${key.slice(0, 40)}: ${badKey}`, 2);
  const badValue = valueProblem(key, raw);
  if (badValue) die(`--set ${key}: the value is not usable: ${badValue}`, 2);
  const keys = key.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) { if (!Object.hasOwn(o, k) || !isObject(o[k])) o[k] = {}; o = o[k]; }
  o[keys[keys.length - 1]] = raw === "true" ? true : raw === "false" ? false : raw;
  if (isObject(obj.placeholders) && Object.hasOwn(obj.placeholders, key)) delete obj.placeholders[key];
  return key;
}
function engineText(text, piece) {
  const lines = text.split("\n");
  const i = engineHeaderLine(text);
  const closer = (lines[i].match(/\s*(-->|\*\/)\s*$/) || [""])[0];
  lines[i] = `${lines[i].slice(0, lines[i].indexOf("gloop-engine"))}gloop-engine ${piece.name}@${piece.version} ${ENGINE_NOTE}${closer}`;
  return lines.join("\n");
}
function showDiff(currentFile, newContent, label) {
  const dir = mkdtempSync(join(tmpdir(), "gloop-diff-"));
  const next = join(dir, "new");
  writeFileSync(next, newContent);
  const r = spawnSync("git", ["diff", "--no-index", "--no-color", "--", currentFile, next], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  console.log(`--- ${label}: yours (-) against the piece (+)`);
  console.log((r.stdout || "").split("\n").slice(4).join("\n").trimEnd() || "(no textual difference)");
}

// ── install one piece ─────────────────────────────────────────────────────────────────────────────────────
// mode "add": engine files that exist are left alone. mode "upgrade": engine files are replaced.
function plan(root, name, mode) {
  const { dir, piece } = loadPiece(name);
  const config = readJson(join(root, "gloop.config.json"), null);
  if (!config) die("gloop.config.json not found. Run this from the project root, after `init`.");
  checkConfig(config);
  // A value the piece needs and nobody chose yet gets the piece's default; a placeholder default is marked, so
  // owner steps and the release check can tell it from a decision.
  for (const [key, d] of Object.entries(piece.defaults || {})) {
    if (config[key] !== undefined && config[key] !== null && config[key] !== "") continue;
    const value = render(d.value, config, {}, new Set());
    const why = /\{\{/.test(value) ? "its default has a placeholder that is not set" : valueProblem(key, value);
    if (why) die(`piece ${name}: the default for ${key} is not usable: ${why}`, 2);
    config[key] = value;
    if (d.placeholder) { config.placeholders = isObject(config.placeholders) ? config.placeholders : {}; config.placeholders[key] = true; }
  }
  mergeDefaults(config, deepRender(piece.config || {}, config, {}, new Set()));
  const local = readJson(join(root, "gloop.local.json"), {});
  const missing = new Set();
  const files = expandFiles(dir, piece).map((f) => {
    const raw = readFileSync(f.src);
    const binary = raw.includes(0);
    const to = render(f.to, config, local, missing);
    if (!insideProject(to)) die(`piece ${name}: the file target ${JSON.stringify(to)} leaves the project after its placeholders are filled in`, 2);
    const content = binary ? raw : Buffer.from(f.kind === "engine" ? engineText(raw.toString("utf8"), piece) : render(raw.toString("utf8"), config, local, missing));
    return { to, kind: f.kind, content, source: sha(raw), mode: statSync(f.src).mode & 0o777 };
  });
  const rendered = {
    gates: piece.gates || {},
    permissions: deepRender(piece.permissions || {}, config, local, missing),
    settings: deepRender(piece.settings || {}, config, local, missing),
    agentFiles: deepRender(piece.agentFiles || {}, config, local, missing),
    agentsMd: piece.agentsMd ? render(readFileSync(join(dir, piece.agentsMd), "utf8").trimEnd(), config, local, missing) : null,
    ownerSteps: deepRender(piece.ownerSteps || [], config, local, missing),
    after: deepRender(piece.after || [], config, local, missing),
  };
  if (missing.size) die(`piece ${name} needs values that are not set: ${[...missing].map((k) => `{{${k}}}`).join(", ")}\nSet them with: ${[...missing].map((k) => `--set ${camelOf(k)}=<value>`).join(" ")}`);
  return { piece, config, files, rendered, mode };
}

function apply(root, p, dryRun) {
  const { piece, config, files, rendered, mode } = p;
  const lock = readJson(join(root, LOCK), { pieces: {}, guarded: [] });
  if (!isObject(lock.pieces)) lock.pieces = {};
  const recorded = Object.hasOwn(lock.pieces, piece.name) && isObject(lock.pieces[piece.name]) ? lock.pieces[piece.name] : {};
  const before = { files: isObject(recorded.files) ? recorded.files : {}, seeds: isObject(recorded.seeds) ? recorded.seeds : {} };
  const keySpecs = ((piece.local && piece.local.keys) || []).map((k) => (typeof k === "string" ? { key: k } : k));
  const entry = { version: piece.version, files: {}, seeds: {}, localKeys: keySpecs.filter((k) => !k.optional).map((k) => k.key), allocate: (piece.local && piece.local.allocate) || {},
    ...(keySpecs.some((k) => Object.keys(k).length > 1) ? { localSpecs: Object.fromEntries(keySpecs.filter((k) => Object.keys(k).length > 1).map(({ key, ...spec }) => [key, spec])) } : {}),
    ...(piece.tools && piece.tools.length ? { tools: piece.tools } : {}), ...(piece.readOnly && piece.readOnly.length ? { readOnly: piece.readOnly } : {}) };
  const did = [];
  const note = (text) => { did.push(text); console.log(`  ${text}`); };

  for (const f of files) {
    const dest = join(root, f.to);
    const hash = sha(f.content);
    if (f.kind === "engine") {
      entry.files[f.to] = hash;
      if (!existsSync(dest)) { note(`engine  + ${f.to}`); if (!dryRun) write(root, f.to, f.content, f.mode); }
      else if (sha(readFileSync(dest)) === hash) { /* already current */ }
      else if (mode === "upgrade") { note(`engine  ~ ${f.to}`); if (!dryRun) write(root, f.to, f.content, f.mode); }
      else { entry.files[f.to] = before.files[f.to] || hash; console.log(`  engine  ! ${f.to} differs from the piece and was left alone (edited locally, or from another version)`); }
    } else {
      entry.seeds[f.to] = f.source;   // hash of the piece's template, so a later version can be told apart
      if (!existsSync(dest)) { note(`seed    + ${f.to}`); if (!dryRun) write(root, f.to, f.content, f.mode); }
      else if (mode === "upgrade" && before.seeds[f.to] && before.seeds[f.to] !== f.source) {
        console.log(`  seed    = ${f.to} is yours and was not touched. The piece's version changed; merge by hand if you want it:`);
        showDiff(dest, f.content, f.to);
      }
    }
  }
  // engine.lock.json is a file in the project: a path it names is removed only when it stays inside the
  // project and the file there really is an engine file of this piece (its header says so).
  for (const old of Object.keys(before.files || {})) {
    if (entry.files[old]) continue;
    const target = resolve(root, old);
    if (!insideProject(old) || !(target + sep).startsWith(root + sep) || old.split("/")[0] === ".git") { console.log(`  engine  ! ${JSON.stringify(old)} is listed in engine.lock.json but is not a path inside this project; ignored`); continue; }
    if (!existsSync(target) || !statSync(target).isFile()) continue;
    const headLines = readFileSync(target, "utf8").split("\n").slice(0, 2).join("\n");
    if (!headLines.includes(`gloop-engine ${piece.name}@`)) { console.log(`  engine  ! ${old} is listed in engine.lock.json but does not carry the ${piece.name} engine header; left alone`); continue; }
    note(`engine  - ${old} (no longer part of ${piece.name})`);
    if (!dryRun) rmSync(target);
  }

  // gates.json: the project owns it; a piece only adds what is missing.
  const gates = readJson(join(root, "gates.json"), { gates: {}, paths: [], always: [], unknown: "all" });
  const gatesBefore = JSON.stringify(gates);
  for (const [g, def] of Object.entries(rendered.gates.gates || {})) if (!gates.gates[g]) gates.gates[g] = def;
  for (const rule of rendered.gates.paths || []) {
    const have = gates.paths.find((r) => r.match === rule.match);
    if (!have) gates.paths.push(structuredClone(rule)); else for (const g of rule.gates) if (!have.gates.includes(g)) have.gates.push(g);
  }
  for (const g of rendered.gates.always || []) if (!gates.always.includes(g)) gates.always.push(g);
  if (JSON.stringify(gates) !== gatesBefore) { note("gates.json: merged the piece's gates and path rules"); if (!dryRun) writeJson(root, "gates.json", gates); }

  // .claude/settings.json and the guarded command list read by guard.mjs.
  const settings = readJson(join(root, ".claude", "settings.json"), {});
  const settingsBefore = JSON.stringify(settings);
  mergeDefaults(settings, { ...rendered.settings, ...(Object.keys(rendered.permissions).length ? { permissions: rendered.permissions } : {}) });
  if (JSON.stringify(settings) !== settingsBefore) { note(".claude/settings.json: merged permissions and settings"); if (!dryRun) writeJson(root, ".claude/settings.json", settings); }
  // The same guard for the other coding agents: their own settings files, merged the same way.
  for (const [rel, wanted] of Object.entries(rendered.agentFiles)) {
    const current = readJson(join(root, rel), {});
    const was = JSON.stringify(current);
    mergeDefaults(current, wanted);
    if (JSON.stringify(current) !== was) { note(`${rel}: merged the guard hook`); if (!dryRun) writeJson(root, rel, current); }
  }
  // The guard's list: every ask rule except the one for go.mjs itself (that rule is the consent prompt, not a
  // guarded command), plus the piece's own guard rules and hosts.
  const ask = (rendered.permissions.ask || []).filter((rule) => !/tools\/gloop\/go\.mjs/.test(rule));
  const guarded = readJson(join(root, GUARDED), { patterns: [] });
  if (!Array.isArray(guarded.patterns)) guarded.patterns = [];
  if (!Array.isArray(lock.guarded)) lock.guarded = [];
  const guardedBefore = JSON.stringify(guarded);
  for (const rule of ask) { if (!guarded.patterns.includes(rule)) guarded.patterns.push(rule); if (!lock.guarded.includes(rule)) lock.guarded.push(rule); }
  const extra = piece.guard || {};
  for (const [key, list] of [["rules", extra.rules || []], ["hosts", extra.hosts || []], ["providers", extra.providers || []], ["connectorReads", extra.connectorReads || []]]) {
    if (!list.length) continue;
    if (!Array.isArray(guarded[key])) guarded[key] = [];
    for (const item of list) if (!guarded[key].some((x) => JSON.stringify(x) === JSON.stringify(item))) guarded[key].push(structuredClone(item));
  }
  for (const [word, list] of Object.entries(extra.connectorTools || {})) {
    if (!isObject(guarded.connectorTools)) guarded.connectorTools = {};
    if (!Array.isArray(guarded.connectorTools[word])) guarded.connectorTools[word] = [];
    for (const item of list) if (!guarded.connectorTools[word].includes(item)) guarded.connectorTools[word].push(item);
  }
  if (JSON.stringify(guarded) !== guardedBefore || (ask.length && !existsSync(join(root, GUARDED)))) { note(`${GUARDED}: ${ask.length + (extra.rules || []).length} command rule(s) need the owner's go`); if (!dryRun) writeJson(root, GUARDED, guarded); }

  if (piece.gitignore && piece.gitignore.length) {
    const current = existsSync(join(root, ".gitignore")) ? readFileSync(join(root, ".gitignore"), "utf8") : "";
    const have = new Set(current.split("\n").map((l) => l.trim()));
    const add = piece.gitignore.filter((l) => !have.has(l.trim()));
    if (add.length) { note(`.gitignore: + ${add.length} line(s)`); if (!dryRun) write(root, ".gitignore", `${current}${current && !current.endsWith("\n") ? "\n" : ""}# gloop: ${piece.name}\n${add.join("\n")}\n`); }
  }

  if (rendered.agentsMd !== null) {
    const START = "<!-- gloop:pieces:start -->";
    const END = "<!-- gloop:pieces:end -->";
    let text = existsSync(join(root, "AGENTS.md")) ? readFileSync(join(root, "AGENTS.md"), "utf8") : "";
    const original = text;
    if (!text.includes(START) || !text.includes(END)) text = `${text}${text && !text.endsWith("\n") ? "\n" : ""}\n## Installed pieces\n${START}\n${END}\n`;
    const block = `<!-- piece:${piece.name} -->\n${rendered.agentsMd}\n<!-- /piece:${piece.name} -->`;
    const existing = new RegExp(`<!-- piece:${piece.name} -->[\\s\\S]*?<!-- /piece:${piece.name} -->`);
    if (existing.test(text)) { if (mode === "upgrade") text = text.replace(existing, () => block); }
    else text = text.replace(END, () => `${block}\n${END}`);
    if (text !== original) { note(`AGENTS.md: ${piece.name} section in the pieces block`); if (!dryRun) write(root, "AGENTS.md", text); }
  }

  const localFile = join(root, "gloop.local.json");
  const local = readJson(localFile, {});
  const wanted = [...entry.localKeys, ...Object.keys(entry.allocate)];
  const fresh = [...wanted, ...keySpecs.filter((k) => k.optional).map((k) => k.key)].filter((k) => !(k in local));
  // Where this skill is on this machine, so a later session can resolve `<skill>` in a printed command without
  // searching the disk: node tools/gloop/conf.mjs get --local gloopSkill. Refreshed on every installer run.
  const moved = local.gloopSkill !== SKILL;
  if (moved) local.gloopSkill = SKILL;
  if (fresh.length || !existsSync(localFile)) { for (const k of fresh) local[k] = null; note(`gloop.local.json: ${fresh.length ? `added empty key(s) ${fresh.join(", ")}` : "created"}`); }
  if ((fresh.length || moved || !existsSync(localFile)) && !dryRun) writeJson(root, "gloop.local.json", local);

  config.pieces = config.pieces || {};
  const configFile = join(root, "gloop.config.json");
  config.pieces[piece.name] = piece.version;
  lock.pieces[piece.name] = entry;
  if (!dryRun) {
    if (JSON.stringify(readJson(configFile, {})) !== JSON.stringify(config)) { writeJson(root, "gloop.config.json", config); did.push("config"); }
    if (JSON.stringify(readJson(join(root, LOCK), {})) !== JSON.stringify(lock)) { writeJson(root, LOCK, lock); did.push("lock"); }
  }
  // Owner steps go in last: setup.mjs checks each verify command against the pairs in the lock just written.
  const setup = join(root, "tools", "gloop", "setup.mjs");
  for (const step of rendered.ownerSteps) {
    if (dryRun || !existsSync(setup) || !existsSync(join(root, "docs", "setup.md"))) { if (dryRun) console.log(`  owner step ${step.id} (added if not listed)`); else console.log(`  ! owner step ${step.id} not recorded: docs/setup.md or tools/gloop/setup.mjs is missing`); continue; }
    const r = spawnSync("node", [setup, "add", "--json", JSON.stringify({ ...step, piece: piece.name })], { cwd: root, encoding: "utf8" });
    if (r.status !== 0) die(`could not record owner step ${step.id}: ${(r.stderr || r.stdout).trim()}`);
    if (/^added/.test(r.stdout)) note(`docs/setup.md: owner step ${step.id}`);
  }

  return { did, missingLocal: wanted.filter((k) => local[k] === null || local[k] === undefined || local[k] === ""), allocatable: Object.keys(entry.allocate), after: rendered.after };
}

function addPiece(root, name, opts, chain = []) {
  if (chain.includes(name)) die(`pieces require each other in a circle: ${[...chain, name].join(" → ")}`, 2);
  const { piece } = loadPiece(name);
  if (piece.platform === "macos" && process.platform !== "darwin" && !opts.force) die(`piece ${name} needs macOS. Use --force to install its files anyway.`);
  const installed = () => readJson(join(root, "gloop.config.json"), {}).pieces || {};
  for (const need of piece.requires || []) if (!installed()[need]) addPiece(root, need, opts, [...chain, name]);
  const have = installed()[name];
  if (have && have !== piece.version) { console.log(`${name}@${have} is installed and the skill has ${piece.version}. Run: upgrade`); return; }
  console.log(`${have ? "checking" : "installing"} ${name}@${piece.version}`);
  const result = apply(root, plan(root, name, "add"), false);
  if (!result.did.length) console.log(`  ${name}@${piece.version} is already installed; nothing changed`);
  if (result.missingLocal.length) {
    console.log(`  gloop.local.json still needs: ${result.missingLocal.join(", ")}`);
    if (result.missingLocal.some((k) => result.allocatable.includes(k))) console.log("  ports and device names can be chosen for you: node tools/gloop/doctor.mjs --allocate");
  }
  if (result.after.length) console.log(`  prove it works:\n${result.after.map((c) => `    ${c}`).join("\n")}`);
}

// ── commands ──────────────────────────────────────────────────────────────────────────────────────────────
const cmpVersion = (a, b) => { const x = a.split(".").map(Number); const y = b.split(".").map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

function init(argv) {
  const args = parse(argv, { "--name": "value", "--slug": "value", "--surfaces": "value", "--set": "value", "--force": "bool" });
  if (args._.length) die(`unexpected argument ${args._[0]}\n${USAGE}`, 2);
  if (!args.name || !args.slug) die(`init needs --name and --slug\n${USAGE}`, 2);
  for (const [key, value] of [["slug", args.slug], ["name", args.name]]) { const why = valueProblem(key, value); if (why) die(`--${key}: ${why}`, 2); }
  const surfaces = args.surfaces ? args.surfaces.split(",").map((s) => s.trim()).filter(Boolean) : [];
  for (const s of surfaces) if (!SURFACES.includes(s)) die(`--surfaces: unknown surface ${s} (known: ${SURFACES.join(", ")})`, 2);
  const root = process.cwd();
  if (existsSync(join(root, "gloop.config.json"))) die("gloop.config.json already exists here. Use `add <piece>` or `upgrade`.");
  // What a skills installer or a coding agent leaves in a new folder does not make it an existing project.
  const others = readdirSync(root).filter((n) => ![".git", ".DS_Store", ".agents", ".claude", ".codex", ".gemini", ".cursor", ".opencode", "skills-lock.json"].includes(n));
  if (others.length && !args.force) die(`this directory is not empty (${others.slice(0, 5).join(", ")}${others.length > 5 ? ", …" : ""}). Use --force to set gloop up in an existing project; existing files are never overwritten.`);
  const config = { name: args.name, slug: args.slug, surfaces, branches: { integration: "dev", production: "main" }, pieces: {} };
  for (const s of args.set) setPath(config, s, true);   // branch names may be chosen here, before anything exists
  if (!existsSync(join(root, ".git"))) {
    const r = spawnSync("git", ["init", "-q", "-b", config.branches.integration], { cwd: root, encoding: "utf8" });
    if (r.status !== 0) die(`git init failed: ${r.stderr}`);
    console.log(`git init (branch ${config.branches.integration})`);
  }
  writeJson(root, "gloop.config.json", config);
  addPiece(root, "core", { force: args.force });
  // The same order as steps 2 to 6 and the checks of the gloop skill (SKILL.md): doctor comes after the pieces,
  // because the pieces declare what it checks and allocates.
  const adds = ["features", ...surfaces].map((p) => `add ${p}`).join(" · ");
  console.log(`\n${args.name} is set up. Nothing was committed.\nNext, in this order:\n`
    + "  1. Write the intake answers, dated, into docs/decisions.md (with the Edit tool) and the product paragraph at the top of AGENTS.md.\n"
    + `  2. First local commit, once the owner says yes (nothing is pushed):  git add -A && git commit -m ${JSON.stringify(`chore: scaffold ${args.name}`)}\n`
    + `  3. Install the day-0 pieces:  node <skill>/scripts/gloop.mjs ${adds}${surfaces.length ? "" : " (then `add` each surface the product has: ios, android, web, backend)"}\n`
    + "  4. node tools/gloop/doctor.mjs --allocate\n"
    + "  5. node tools/gloop/setup.mjs pending\n"
    + "  6. node tools/gloop/check.mjs --all\n"
    + "<skill> is this skill's folder: node tools/gloop/conf.mjs get --local gloopSkill\nSetup state and decisions: docs/setup.md");
}

function add(argv) {
  const args = parse(argv, { "--set": "value", "--force": "bool" });
  if (args._.length !== 1) die(`add takes one piece name\n${USAGE}`, 2);
  const root = process.cwd();
  const configFile = join(root, "gloop.config.json");
  if (!existsSync(configFile)) die("gloop.config.json not found. Run this from the project root, after `init`.");
  if (args.set.length) { const config = readJson(configFile); for (const s of args.set) setPath(config, s); writeJson(root, "gloop.config.json", config); }
  addPiece(root, args._[0], { force: args.force });
}

// Change a config value after pieces were installed. Seed files belong to the project, so they are not
// rendered again; the old value is replaced by the new one in the seed files whose template uses the key, and
// in the three generated files that can quote it. Only keys a piece declares under `defaults` are rendered
// into files and changeable this way; a key no template uses is simply written.
// Machine facts (a Docker context, a credential's location, a port) go into the untracked gloop.local.json.
// Only keys a piece declares, in the shape it declares; names are printed, values never.
const LOCAL_POLICY = OWNER_LOCAL_KEYS;
function setLocal(argv) {
  if (!argv.length || argv.some((a) => a.startsWith("-") || a.indexOf("=") < 1)) die(`set --local takes one or more key=value\n${USAGE}`, 2);
  const root = process.cwd();
  const config = readJson(join(root, "gloop.config.json"), null);
  if (!config) die("gloop.config.json not found. Run this from the project root.");
  checkConfig(config);
  const declared = {};   // key → { shape, piece, installed }
  for (const name of available()) {
    const { piece, errors } = validatePiece(join(PIECES, name));
    if (errors.length || !piece) continue;   // a broken piece declares nothing here; `validate` reports it
    const installed = Boolean(config.pieces && config.pieces[name]);
    const put = (key, shape) => { if (!declared[key] || (installed && !declared[key].installed)) declared[key] = { shape, piece: name, installed }; };
    for (const k of (piece.local && piece.local.keys) || []) put(typeof k === "string" ? k : k.key, typeof k === "string" ? undefined : k.shape);
    for (const [k, spec] of Object.entries((piece.local && piece.local.allocate) || {})) put(k, spec.type === "port" ? "port" : "string");
  }
  const file = join(root, "gloop.local.json");
  const local = readJson(file, {});
  if (!isObject(local)) die("gloop.local.json is not a JSON object; fix it by hand first.");
  const notes = [];
  for (const assignment of argv) {
    const key = assignment.slice(0, assignment.indexOf("="));
    const raw = assignment.slice(assignment.indexOf("=") + 1);
    if (LOCAL_POLICY.includes(key)) die(`set --local ${key}: ${key === "dockerHost" ? "the guard reads this key as policy (a database at this address counts as local)" : "this key is the owner's decision (it lets tests install a build on a real device)"}, so the installer does not set it: the owner edits gloop.local.json by hand.`);
    const spec = Object.hasOwn(declared, key) ? declared[key] : null;
    if (!spec) die(`set --local ${key.slice(0, 40)}: no piece declares this key. Keys of the installed pieces: ${Object.keys(declared).filter((k) => declared[k].installed).sort().join(", ") || "(none)"}. \`list\` shows every piece; \`node tools/gloop/doctor.mjs\` names the keys that are missing.`);
    if (/[\x00-\x1f\x7f]/.test(raw) || raw.length > 500) die(`set --local ${key}: the value contains a control character or is longer than 500 characters`, 2);
    const value = spec.shape === "port" && /^[0-9]+$/.test(raw) ? Number(raw) : spec.shape === "list" ? raw.split(",").map((x) => x.trim()).filter(Boolean) : raw;
    const problem = shapeProblem(spec.shape || "string", value);
    if (problem) die(`set --local ${key}: ${problem}${spec.shape === "list" ? " (give the items separated by commas)" : ""}`, 2);
    notes.push(`${key}: ${local[key] === null || local[key] === undefined || local[key] === "" ? "set" : "changed"}${spec.installed ? "" : ` (a key of the piece ${spec.piece}, which is not installed yet; it is kept for when it is)`}`);
    local[key] = value;
  }
  writeJson(root, "gloop.local.json", local);
  for (const n of notes) console.log(n);
  console.log("gloop.local.json is this machine's file and stays untracked. Check it with: node tools/gloop/doctor.mjs");
}

function set(argv) {
  if (argv[0] === "--local") return setLocal(argv.slice(1));
  if (!argv.length || argv.some((a) => a.startsWith("-") || a.indexOf("=") < 1)) die(`set takes one or more key=value\n${USAGE}`, 2);
  const root = process.cwd();
  const config = readJson(join(root, "gloop.config.json"), null);
  if (!config) die("gloop.config.json not found. Run this from the project root.");
  checkConfig(config);
  const installed = Object.keys(config.pieces || {}).filter((n) => existsSync(join(PIECES, n))).map((n) => loadPiece(n));
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const assignment of argv) {
    const key = assignment.slice(0, assignment.indexOf("="));
    const top = key.split(".")[0];
    if (policyKey(key)) die(`set ${key}: ${POLICY_WHY}.${top === "branches" ? " Branch names are also in file names, history and rendered rules: change those with `git grep`, then run check.mjs --all." : ""}`);
    if (["name", "surfaces", "branches"].includes(top)) die(`set ${key}: this value is in file names, device names, branch history and commands written at install time; it cannot be changed by this command. Edit gloop.config.json and the files that quote it by hand, then run check.mjs --all.${top === "branches" ? " The owner makes this edit: the consent hook does not let an agent change which branch is production." : ""}`);
    const placeholder = key.replace(/([A-Z])/g, "_$1").toUpperCase();
    const token = `{{${placeholder}}}`;
    const users = [];   // seed files whose template contains the placeholder
    let declared = false;
    for (const { dir, piece } of installed) {
      if (piece.defaults && Object.hasOwn(piece.defaults, key)) declared = true;
      const text = JSON.stringify({ p: piece.permissions, s: piece.settings, f: piece.agentFiles, o: piece.ownerSteps, a: piece.after });
      if (text.includes(token)) users.push({ piece: piece.name, to: null });
      for (const f of expandFiles(dir, piece)) {
        const rawFile = readFileSync(f.src);
        if (f.kind === "seed" && !rawFile.includes(0) && (rawFile.toString("utf8").includes(token) || f.to.includes(token))) users.push({ piece: piece.name, to: f.to, inPath: f.to.includes(token) });
      }
    }
    const old = key.includes(".") ? undefined : config[key];
    if (users.length && !declared) die(`set ${key}: installed pieces write this value into files (${[...new Set(users.map((u) => u.piece))].join(", ")}) and none of them declares it changeable. Edit the files by hand.`);
    if (users.some((u) => u.inPath)) die(`set ${key}: the value is part of a file path (${users.find((u) => u.inPath).to}); move the files by hand, then edit gloop.config.json.`);
    const before = JSON.stringify(config);
    setPath(config, assignment);
    const next = key.includes(".") ? undefined : config[key];
    console.log(`${key}: ${old === undefined ? "set" : `${old} → ${next}`}`);
    if (users.length && typeof old === "string" && old && old !== next) {
      const missing = new Set();
      const find = new RegExp(`(?<![A-Za-z0-9_.])${escape(old)}(?![A-Za-z0-9_-])`, "g");
      const targets = [...new Set([...users.filter((u) => u.to).map((u) => render(u.to, { ...config, [key]: old }, {}, missing)), "AGENTS.md", "docs/setup.md", ".claude/settings.json", ...AGENT_FILES])];
      for (const rel of targets) {
        const file = join(root, rel);
        if (!insideProject(rel) || !existsSync(file)) continue;
        const text = readFileSync(file, "utf8");
        const count = (text.match(find) || []).length;
        if (count) { writeFileSync(file, text.replace(find, () => String(next))); console.log(`  ${rel}: ${count} occurrence(s) replaced`); }
        else if (users.some((u) => u.to && render(u.to, { ...config, [key]: old }, {}, missing) === rel)) console.log(`  ! ${rel}: the piece's template uses ${token} but the old value was not found here; check this file by hand`);
      }
    }
    if (JSON.stringify(config) !== before) writeJson(root, "gloop.config.json", config);
  }
  console.log("Run: node tools/gloop/check.mjs --all   then review and commit the change.");
}

function upgrade(argv) {
  const args = parse(argv, { "--dry-run": "bool" });
  if (args._.length) die(`upgrade takes no piece name; it upgrades every installed piece\n${USAGE}`, 2);
  const root = process.cwd();
  const config = readJson(join(root, "gloop.config.json"), null);
  if (!config) die("gloop.config.json not found. Run this from the project root.");
  const lock = readJson(join(root, LOCK), { pieces: {} });
  let refused = 0;
  let changed = 0;
  for (const [name, have] of Object.entries(config.pieces || {})) {
    if (!existsSync(join(PIECES, name))) { console.log(`${name}@${have}: not in this skill any more; left alone`); continue; }
    const { piece } = loadPiece(name);
    if (cmpVersion(piece.version, have) <= 0) { console.log(`${name}@${have}: up to date`); continue; }
    const p = plan(root, name, "upgrade");
    const recorded = (lock.pieces[name] && lock.pieces[name].files) || {};
    const edited = Object.entries(recorded).filter(([file, hash]) => existsSync(join(root, file)) && sha(readFileSync(join(root, file))) !== hash).map(([file]) => file);
    // An engine file that was never recorded but exists with other content is treated as edited too.
    for (const f of p.files) if (f.kind === "engine" && !recorded[f.to] && existsSync(join(root, f.to)) && sha(readFileSync(join(root, f.to))) !== sha(f.content)) edited.push(f.to);
    if (edited.length) {
      refused += 1;
      console.log(`${name}@${have} → ${piece.version}: REFUSED. These engine files were edited in the project:`);
      for (const file of edited) { const next = p.files.find((f) => f.to === file); if (next) showDiff(join(root, file), next.content, file); else console.log(`--- ${file}: edited, and removed in ${piece.version}`); }
      console.log("  Move the fix into the gloop skill (or restore the file with git), then run upgrade again.");
      continue;
    }
    for (const need of piece.requires || []) if (!config.pieces[need]) { if (args.dryRun) console.log(`  would install required piece ${need}`); else addPiece(root, need, {}); }
    console.log(`${name}@${have} → ${piece.version}${args.dryRun ? " (dry run, nothing written)" : ""}`);
    const result = apply(root, plan(root, name, "upgrade"), Boolean(args.dryRun));
    changed += 1;
    if (!args.dryRun && result.missingLocal.length) console.log(`  gloop.local.json still needs: ${result.missingLocal.join(", ")}`);
    if (!args.dryRun && result.after.length) console.log(`  prove it works:\n${result.after.map((c) => `    ${c}`).join("\n")}`);
  }
  if (!changed && !refused) console.log("nothing to upgrade");
  if (changed && !args.dryRun) console.log("\nUpgraded. Run: node tools/gloop/check.mjs --all   then review and commit the change.");
  process.exit(refused ? 1 : 0);
}

function list(argv) {
  if (argv.length) die(`list takes no arguments\n${USAGE}`, 2);
  const installed = readJson(join(process.cwd(), "gloop.config.json"), {}).pieces || {};
  let bad = 0;
  for (const name of available()) {
    const { piece, errors } = validatePiece(join(PIECES, name));
    if (errors.length) { bad += 1; console.log(`${name}  INVALID\n    ${errors.join("\n    ")}`); continue; }
    const have = installed[name];
    const state = !have ? "not installed" : have === piece.version ? `installed ${have}` : `installed ${have}, upgrade available`;
    console.log(`${name}@${piece.version}  [${state}]${piece.platform === "macos" ? "  (macOS)" : ""}\n    ${piece.summary}\n    trigger: ${piece.trigger}${(piece.requires || []).length ? `\n    requires: ${piece.requires.join(", ")}` : ""}`);
  }
  if (!available().length) console.log("no pieces found");
  process.exit(bad ? 2 : 0);
}

function validate(argv) {
  if (argv.length > 1) die(USAGE, 2);
  const names = argv.length ? argv : available();
  let bad = 0;
  for (const name of names) {
    if (!existsSync(join(PIECES, name))) { bad += 1; console.log(`${name}: no such piece`); continue; }
    const { piece, errors } = validatePiece(join(PIECES, name));
    for (const need of (piece && piece.requires) || []) if (!existsSync(join(PIECES, need, "piece.json"))) errors.push(`requires: piece ${need} does not exist`);
    if (errors.length) { bad += 1; console.log(`${name}: INVALID\n  ${errors.join("\n  ")}`); } else console.log(`${name}@${piece.version}: ok`);
  }
  process.exit(bad ? 2 : 0);
}

function doctor(argv) {
  const local = join(process.cwd(), "tools", "gloop", "doctor.mjs");
  const script = existsSync(local) ? local : join(PIECES, "core", "files", "tools", "doctor.mjs");
  process.exit(spawnSync("node", [script, ...argv], { stdio: "inherit" }).status ?? 1);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { init, add, set, upgrade, list, validate, doctor };
if (!commands[command]) die(USAGE, 2);
commands[command](rest);
