// gloop-engine parity@0.1.0 — do not edit here; fix it in the gloop skill
// Keeps two hand-written native apps from drifting apart. Node >= 20, no dependencies.
//
//   node tools/gloop/parity.mjs check [--root <dir>]
//       docs/parity/behaviors.json is well formed, every test it names exists on its platform, and every
//       file in shared/vectors/ is read by a unit test on both platforms.
//   node tools/gloop/parity.mjs pr [--base <ref>] [--root <dir>]
//       A fix that changes app code on one platform only must also change behaviors.json, or say why the
//       other platform is not affected with a line `No-Parity-Reason: <reason>`.
//       The title and body come from PR_TITLE and PR_BODY (CI), else from the commits in <base>..HEAD.
//       Default base: the merge base with origin/<branches.integration> (gloop.config.json; else dev),
//       then with the local branch of that name. With neither, there is nothing to compare and it passes.
// Exit 0 pass, 1 fail, 2 usage.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const TABLE = "docs/parity/behaviors.json";
export const VECTORS = "shared/vectors";
const SIDES = { ios: "apps/ios/", android: "apps/android/" };
const SKIP = new Set([".build", "build", "node_modules", "DerivedData", ".gradle", ".kotlin", ".git"]);

export const isTestPath = (rel) =>
  /^apps\/ios\/(.*\/)?Tests\/.*\.swift$/.test(rel) || /^apps\/ios\/[^/]*UITests\/.*\.swift$/.test(rel) ||
  /^apps\/android\/.*\/src\/(test|androidTest)\/.*\.kt$/.test(rel);
/** Which app a changed path belongs to; null for tests, docs, build output and everything else. */
export const appSide = (rel) =>
  isTestPath(rel) || /(^|\/)build\//.test(rel) ? null
    : /^apps\/ios\/.*\.swift$/.test(rel) ? "ios"
    : /^apps\/android\/.*\.kt$/.test(rel) ? "android"
    : null;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const hasTestFunction = (source, name) =>
  new RegExp(`\\b(?:func|fun)\\s+\`?${escapeRe(name)}\`?\\s*\\(`).test(source);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (SKIP.has(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

export function checkTable(root) {
  const problems = [];
  const file = join(root, TABLE);
  if (!existsSync(file)) return { problems: [`${TABLE} does not exist`], rows: 0 };
  let table;
  try { table = JSON.parse(readFileSync(file, "utf8")); } catch (e) { return { problems: [`${TABLE} is not valid JSON: ${e.message}`], rows: 0 }; }
  if (!Array.isArray(table.behaviors)) return { problems: [`${TABLE}: "behaviors" must be an array`], rows: 0 };
  const seen = new Set();
  for (const [i, row] of table.behaviors.entries()) {
    const id = typeof row.id === "string" && row.id ? row.id : `row ${i + 1}`;
    if (id.startsWith("row ")) problems.push(`${id}: needs an id`);
    if (seen.has(id)) problems.push(`${id}: id used twice`);
    seen.add(id);
    if (typeof row.behavior !== "string" || !row.behavior.trim()) problems.push(`${id}: needs "behavior", one sentence a user would recognise`);
    let sides = ["ios", "android"];
    if (row.onlyOn !== undefined) {
      if (!SIDES[row.onlyOn] || typeof row.reason !== "string" || !row.reason.trim()) {
        problems.push(`${id}: onlyOn must be "ios" or "android" and come with a reason`); continue;
      }
      const other = row.onlyOn === "ios" ? "android" : "ios";
      if (row[other]) problems.push(`${id}: onlyOn ${row.onlyOn} but a ${other} test is named; remove onlyOn`);
      sides = [row.onlyOn];
    }
    for (const side of sides) {
      const ref = row[side];
      if (typeof ref !== "string" || !ref) { problems.push(`${id}: no ${side} test (write onlyOn and a reason if the behaviour exists on one platform only)`); continue; }
      const [path, fn, extra] = ref.split("#");
      if (!path || !fn || extra !== undefined) { problems.push(`${id}: ${side} must be written <file>#<test function>`); continue; }
      if (!path.startsWith(SIDES[side])) { problems.push(`${id}: ${side} test must be under ${SIDES[side]} (${path})`); continue; }
      if (!existsSync(join(root, path))) { problems.push(`${id}: ${side} test file does not exist: ${path}`); continue; }
      if (!hasTestFunction(readFileSync(join(root, path), "utf8"), fn)) problems.push(`${id}: ${side} test ${fn} not found in ${path}`);
    }
  }
  return { problems, rows: table.behaviors.length };
}

export function checkVectors(root) {
  const dir = join(root, VECTORS);
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  if (names.length === 0) return { problems: [], files: 0 };
  const tests = { ios: [], android: [] };
  for (const side of Object.keys(SIDES)) {
    for (const p of walk(join(root, SIDES[side]))) {
      const rel = p.slice(root.length + 1).split("\\").join("/");
      if (isTestPath(rel)) tests[side].push(readFileSync(p, "utf8"));
    }
  }
  const problems = [];
  for (const name of names) {
    try { JSON.parse(readFileSync(join(dir, name), "utf8")); } catch (e) { problems.push(`${VECTORS}/${name} is not valid JSON: ${e.message}`); continue; }
    for (const side of Object.keys(SIDES)) {
      if (!tests[side].some((source) => source.includes(name))) problems.push(`${VECTORS}/${name}: no ${side} test reads it (a test under ${SIDES[side]} must name the file)`);
    }
  }
  return { problems, files: names.length };
}

export function checkPr({ title, body, changed }) {
  if (!/^fix\b/i.test(title.trim())) return { ok: true, message: `not a fix (${title.trim() || "no title"}); nothing to check` };
  const sides = new Set(changed.map(appSide).filter(Boolean));
  if (sides.size !== 1) return { ok: true, message: sides.size === 2 ? "fix changes both apps" : "fix changes no app code" };
  const [only] = sides, other = only === "ios" ? "Android" : "iOS";
  const reason = body.match(/No-Parity-Reason:\s*(\S.*)/);
  if (reason) return { ok: true, message: `fix changes ${only} only; reason given: ${reason[1].trim()}` };
  if (changed.includes(TABLE)) return { ok: true, message: `fix changes ${only} only and updates ${TABLE}` };
  return { ok: false, message: [
    `This fix changes ${only} app code only. Do one of these:`,
    `  1. Check whether ${other} has the same bug. If it has, fix it there too, add one test per platform, and add a row to ${TABLE}.`,
    `  2. If ${other} already has a test for this behaviour, add the row that pairs the two tests to ${TABLE}.`,
    `  3. If the behaviour exists on ${only} only, add a line to the description: No-Parity-Reason: <why>`,
  ].join("\n") };
}

function git(root, args) { return execFileSync("git", args, { cwd: root, encoding: "utf8" }); }

function main(argv) {
  const command = argv[0];
  let root = process.cwd(), base = null;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root" && i + 1 < argv.length) root = resolve(argv[++i]);
    else if (a === "--base" && i + 1 < argv.length && command === "pr") base = argv[++i];
    else return usage(`unknown argument: ${a}`);
  }
  if (command === "check") {
    const table = checkTable(root), vectors = checkVectors(root);
    const problems = [...table.problems, ...vectors.problems];
    if (problems.length) { for (const p of problems) console.log(`FAIL ${p}`); return 1; }
    console.log(`parity: ${table.rows} behaviours, every named test exists; ${vectors.files} shared vector files, each read by both platforms`);
    return 0;
  }
  if (command === "pr") {
    if (!base) {
      let branch = "dev";
      try { branch = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8")).branches?.integration || branch; } catch { /* default */ }
      for (const ref of [`origin/${branch}`, branch]) {
        try { base = git(root, ["merge-base", "HEAD", ref]).trim(); break; } catch { /* try the next */ }
      }
      if (!base) { console.log("parity pr: no integration branch to compare with; nothing to check"); return 0; }
    }
    let title = process.env.PR_TITLE, body = process.env.PR_BODY ?? "", changed;
    try {
      changed = git(root, ["diff", "--name-only", `${base}...HEAD`]).split("\n").filter(Boolean);
      if (title === undefined) {
        const subjects = git(root, ["log", "--format=%s", `${base}..HEAD`]).split("\n").filter(Boolean);
        title = subjects.find((s) => /^fix\b/i.test(s)) ?? subjects[0] ?? "";
        body = git(root, ["log", "--format=%B", `${base}..HEAD`]);
      }
    } catch (e) {
      console.log(`FAIL cannot compare with ${base}: ${String(e.stderr || e.message).trim().split("\n")[0]}`);
      return 1;
    }
    const r = checkPr({ title, body, changed });
    console.log(r.ok ? `parity pr: ${r.message}` : `FAIL ${r.message}`);
    return r.ok ? 0 : 1;
  }
  return usage(command ? `unknown command: ${command}` : "missing command");
}
function usage(message) {
  console.error(`${message}\nusage: node parity.mjs check [--root <dir>] | pr [--base <ref>] [--root <dir>]`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
