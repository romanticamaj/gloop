// gloop-engine backend@0.1.0 — do not edit here; fix it in the gloop skill
// Static guards for the backend. Pure functions plus scan(root), used by backend/test/guards.test.mjs.
//   migrationProblems   file names, duplicate versions, order against applied versions, header and kind rules
//   nodeGlobalProblems  Node-only globals in edge function code (the edge runtime has no Buffer/process/require)
//   secretProblems      every env name a function reads is listed in its secrets.json, and nothing extra
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";

const MIGRATION = /^(\d{14})_[a-z0-9_]+\.sql$/;
const KINDS = ["additive", "expand", "contract", "destructive"];
// What an additive or expand migration may not contain. Matched against sqlCode(text): comments, string
// contents, quoted names and function bodies are gone before these run. A pattern check, not a SQL parser:
// MIGRATIONS.md lists what the reviewer still reads by eye.
const REFUSED = [
  /\bdrop\s+(?!default\b|not\s+null\b)[\w.]+/i,                 // every DROP: table, column (COLUMN is optional), policy, constraint, trigger, view, index, …
  /\btruncate\b/i,
  /\bdelete\s+from\b/i,
  /\brename\b(?:\s+(?:column|constraint|to)\b)?/i,            // every RENAME (COLUMN is optional)
  /\balter\s+(?:column\s+)?(?!table\s|type\s|column\s)\S+\s+(?:set\s+data\s+)?type\b/i,   // ALTER [COLUMN] x [SET DATA] TYPE
  /\bset\s+not\s+null\b/i,
  /\bdisable\s+row\s+level\s+security\b/i,
];

const validStamp = (v) => {
  const [y, mo, d, h, mi, s] = [v.slice(0, 4), v.slice(4, 6), v.slice(6, 8), v.slice(8, 10), v.slice(10, 12), v.slice(12, 14)].map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return y >= 2000 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && h < 24 && mi < 60 && s < 60;
};
/**
 * The SQL with everything that is not a statement keyword taken out, read left to right the way the server
 * reads it: line comments, block comments (they nest), string contents ('…' with '' and, in E'…', backslash
 * escapes), quoted names ("…") and dollar-quoted bodies ($tag$…$tag$). One exception: the body of a DO block
 * runs when the migration is applied, so it is kept and cleaned the same way. Anything left open (a string or
 * comment without its end) swallows the rest, as it does on the server.
 */
export function sqlCode(sql) {
  let out = "", i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === "-" && d === "-") { const e = sql.indexOf("\n", i); i = e === -1 ? n : e; continue; }
    if (c === "/" && d === "*") {
      let depth = 1; i += 2;
      while (i < n && depth) {
        if (sql[i] === "/" && sql[i + 1] === "*") { depth += 1; i += 2; }
        else if (sql[i] === "*" && sql[i + 1] === "/") { depth -= 1; i += 2; }
        else i += 1;
      }
      out += " "; continue;
    }
    if (c === "'") {
      const escapes = /(?<![\w$])e$/i.test(out);
      i += 1;
      while (i < n) {
        if (escapes && sql[i] === "\\") { i += 2; continue; }
        if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } i += 1; break; }
        i += 1;
      }
      out += "''"; continue;
    }
    if (c === '"') {
      i += 1;
      while (i < n) {
        if (sql[i] === '"') { if (sql[i + 1] === '"') { i += 2; continue; } i += 1; break; }
        i += 1;
      }
      out += "_q_"; continue;
    }
    if (c === "$" && !/[\w$]/.test(sql[i - 1] ?? "")) {
      const tag = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(sql.slice(i, i + 80))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const body = sql.slice(i + tag.length, end === -1 ? n : end);
        out += /\bdo(?:\s+language\s+\w+)?\s*$/i.test(out) ? ` ${sqlCode(body)} ` : "''";
        i = end === -1 ? n : end + tag.length;
        continue;
      }
    }
    out += c; i += 1;
  }
  return out;
}

/**
 * files: [{name, text}] of the migrations directory. appliedVersions: versions recorded as applied to production
 * (from the ledger; empty when there is no ledger yet). Returns a list of problems; empty means fine.
 */
export function migrationProblems(files, appliedVersions = []) {
  const out = [], seen = new Map();
  const lastApplied = [...appliedVersions].sort().at(-1) ?? "";
  for (const { name, text } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (name.startsWith(".")) continue;
    const m = MIGRATION.exec(name);
    if (!m) { out.push(`${name}: file name must be <14-digit version>_<lower_snake_name>.sql`); continue; }
    const version = m[1];
    if (!validStamp(version)) out.push(`${name}: version ${version} is not a real UTC timestamp (YYYYMMDDHHMMSS)`);
    if (seen.has(version)) out.push(`${name}: version ${version} is already used by ${seen.get(version)}; take the next free one`);
    else seen.set(version, name);
    if (!appliedVersions.includes(version) && lastApplied && version < lastApplied) {
      out.push(`${name}: version sorts before ${lastApplied}, which is already applied to production; rename it to a later version`);
    }
    if (text === undefined) continue;
    const header = text.split("\n").slice(0, 12).filter((l) => l.startsWith("--")).join("\n");
    const kind = /^--\s*kind:\s*(\S+)/m.exec(header)?.[1];
    if (!KINDS.includes(kind)) { out.push(`${name}: header needs "-- kind: ${KINDS.join("|")}"`); continue; }
    if (!/^--\s*old-clients:\s*\S/m.test(header)) out.push(`${name}: header needs "-- old-clients: <why the oldest app version in use keeps working>"`);
    if (kind === "destructive") {
      if (!/^--\s*ruling:\s*\S/m.test(header)) out.push(`${name}: a destructive migration needs "-- ruling: <the owner's words, date>"`);
      if (!/^--\s*restore:\s*\S/m.test(header)) out.push(`${name}: a destructive migration needs "-- restore: <how to get the data back>"`);
    }
    if (kind === "contract" && !/^--\s*after:\s*\S/m.test(header)) out.push(`${name}: a contract migration needs "-- after: <what shipped and when>"`);
    if (kind === "additive" || kind === "expand") {
      const code = sqlCode(text);
      const hit = REFUSED.map((re) => re.exec(code)).filter(Boolean).sort((a, b) => a.index - b.index)[0];
      if (hit) out.push(`${name}: "${hit[0].replace(/\s+/g, " ")}" is not allowed in a ${kind} migration; use expand then contract, or mark it destructive with a ruling`);
    }
  }
  return out;
}

// Comments and string contents removed, so a mention of Buffer in a comment is not a hit.
const tsCode = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
const NODE_GLOBALS = [
  { name: "Buffer", use: /(?<![\w$.])Buffer\s*[.(]/, ok: /import\s*\{[^}]*\bBuffer\b[^}]*\}\s*from\s*["']node:buffer["']/ },
  { name: "process", use: /(?<![\w$.])process\s*\./, ok: /import\s+(?:process|\{[^}]*\})\s*from\s*["']node:process["']/ },
  { name: "require()", use: /(?<![\w$.])require\s*\(/, ok: null },
  { name: "__dirname", use: /(?<![\w$.])__dirname\b/, ok: null },
  { name: "__filename", use: /(?<![\w$.])__filename\b/, ok: null },
  { name: "global", use: /(?<![\w$.])global\s*\./, ok: null },
];
/** Problems for one edge source file. */
export function nodeGlobalProblems(rel, source) {
  const body = tsCode(source), out = [];
  for (const g of NODE_GLOBALS) {
    if (!g.use.test(body)) continue;
    if (g.ok && g.ok.test(source)) continue;
    out.push(`${rel}: uses ${g.name}, which the edge runtime does not define${g.ok ? `; import it from node:${g.name.toLowerCase()} in this file` : "; use a web API instead"}`);
  }
  return out;
}

const PLATFORM_ENV = /^(SUPABASE_|SB_|DENO_)/;
/** Literal names read through Deno.env.get("NAME"), and whether any read uses a non-literal name. */
export function envNames(source) {
  const body = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const names = new Set();
  let dynamic = false;
  for (const m of body.matchAll(/Deno\.env\.get\(\s*([^)]*?)\s*\)/g)) {
    const lit = /^["']([A-Za-z_][A-Za-z0-9_]*)["']$/.exec(m[1]);
    if (lit) names.add(lit[1]); else dynamic = true;
  }
  return { names: [...names].sort(), dynamic };
}
/** used: names the function's code reads. manifest: parsed secrets.json, or undefined when the file is missing. */
export function secretProblems(fn, used, manifest, dynamic = false) {
  const out = [];
  const needed = used.filter((n) => !PLATFORM_ENV.test(n));
  if (dynamic) out.push(`${fn}: Deno.env.get is called with a computed name; use a literal so the required names can be listed`);
  if (manifest === undefined) { out.push(`${fn}: secrets.json is missing; list the env names the function needs (an empty array when none)`); return out; }
  if (!Array.isArray(manifest) || manifest.some((n) => typeof n !== "string")) { out.push(`${fn}: secrets.json must be a JSON array of names`); return out; }
  for (const n of needed) if (!manifest.includes(n)) out.push(`${fn}: reads ${n} but secrets.json does not list it; a deploy without it fails at run time`);
  for (const n of manifest) if (!needed.includes(n)) out.push(`${fn}: secrets.json lists ${n} but the code does not read it`);
  return out;
}

function importsOf(src) {
  const out = [];
  const re = /(?:import|export)\s[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\s*["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
  for (const m of src.matchAll(re)) out.push(m[1] || m[2] || m[3]);
  return out;
}

/** Run every guard against a project. Returns {problems, counts}. */
export function scan(root) {
  const config = existsSync(join(root, "gloop.config.json")) ? JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8")) : {};
  const fnDir = config.backend?.functionsDir ?? "backend/supabase/functions";
  const migDir = config.backend?.migrationsDir ?? "backend/supabase/migrations";
  const abs = (rel) => join(root, rel);
  const isDir = (rel) => existsSync(abs(rel)) && statSync(abs(rel)).isDirectory();
  const problems = [];

  const ledgerFile = abs("ops/backend-deployed.json");
  const applied = existsSync(ledgerFile) ? Object.keys(JSON.parse(readFileSync(ledgerFile, "utf8")).migration || {}) : [];
  const migrations = isDir(migDir) ? readdirSync(abs(migDir)).map((name) => ({ name, text: name.endsWith(".sql") ? readFileSync(abs(`${migDir}/${name}`), "utf8") : undefined })) : [];
  problems.push(...migrationProblems(migrations, applied));

  const walk = (rel) => readdirSync(abs(rel)).flatMap((n) => (isDir(`${rel}/${n}`) ? walk(`${rel}/${n}`) : [`${rel}/${n}`]));
  const sources = isDir(fnDir) ? walk(fnDir).filter((f) => /\.(ts|js|mjs)$/.test(f)) : [];
  for (const f of sources) problems.push(...nodeGlobalProblems(f, readFileSync(abs(f), "utf8")));

  const functions = isDir(fnDir) ? readdirSync(abs(fnDir)).filter((n) => !n.startsWith("_") && existsSync(abs(`${fnDir}/${n}/index.ts`))) : [];
  for (const fn of functions) {
    const seen = new Set(), stack = [`${fnDir}/${fn}/index.ts`], names = new Set();
    let dynamic = false;
    while (stack.length) {
      const f = stack.pop();
      if (seen.has(f) || !existsSync(abs(f))) continue;
      seen.add(f);
      const src = readFileSync(abs(f), "utf8");
      const e = envNames(src);
      e.names.forEach((n) => names.add(n));
      dynamic ||= e.dynamic;
      for (const rel of importsOf(src)) stack.push(posix.normalize(posix.join(posix.dirname(f), rel)));
    }
    if (!existsSync(abs(`${fnDir}/${fn}/handler.ts`))) problems.push(`${fn}: no handler.ts; keep logic out of index.ts so Node can test it`);
    const manifestFile = abs(`${fnDir}/${fn}/secrets.json`);
    let manifest;
    if (existsSync(manifestFile)) { try { manifest = JSON.parse(readFileSync(manifestFile, "utf8")); } catch { manifest = null; } }
    problems.push(...secretProblems(fn, [...names].sort(), manifest, dynamic));
  }
  return { problems, counts: { migrations: migrations.filter((m) => m.name.endsWith(".sql")).length, sources: sources.length, functions: functions.length } };
}
