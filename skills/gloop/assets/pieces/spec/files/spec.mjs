#!/usr/bin/env node
// gloop-engine spec@0.1.0 — do not edit here; fix it in the gloop skill
// The written spec, the tests that prove it, and what was learned when one of them was missing.
//
//   node tools/gloop/spec.mjs check [--base <ref>]
//       Every spec item (docs/spec/**.md) is proven by a named test or marked (later); every id used in a
//       feature manifest or in the learnings log exists; every learnings entry says what kind of mistake it
//       was and which test, gate or rule now guards against it, and that guard exists; every shared vector
//       file is read by a test; every fix commit since <base> (default: the integration branch) comes with a
//       learnings entry or says why not. Gate `spec`.
//   node tools/gloop/spec.mjs results [--json]
//       Reads what the test runners of this check run printed and wrote, and requires that every test named
//       by an acceptance item, a learnings entry or a vector file ran and passed in it. A test whose gate
//       did not run this time is listed as not checked. Runs as the last gate of check.mjs (gate
//       `spec-results`); by hand: node tools/gloop/check.mjs --gate <test gate> --gate spec-results
//   node tools/gloop/spec.mjs list [--json]
//       Every spec item with the tests that prove it.
//   node tools/gloop/spec.mjs learn --title <one line> --symptom <text> --cause <text> --class <text>
//                                   --guard <guard>… [--spec <ID>…] [--date YYYY-MM-DD]
//       Adds an entry at the top of the learnings log. A guard is a test ("unit: <file> :: <name>"),
//       "gate: <name>", "rule: <file>", or "none (<why nothing can check this>)".
// Exit: 0 ok · 1 a rule is broken · 2 usage error.
// Prevents: a spec paragraph nobody built a test for; a test that exists and never runs; the same kind of bug
// coming back because only the one instance was fixed.
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, statSync, writeSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SPEC_ID = "[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\\d+[a-z]?";
const ID_RE = new RegExp(`^${SPEC_ID}$`);
const DEFAULTS = { dir: "docs/spec", learnings: "docs/learnings.md", vectors: ["shared/vectors"], results: {} };
export const settings = (config) => ({ ...DEFAULTS, ...((config && config.spec) || {}) });

// The file `learn` writes. The path comes from gloop.config.json, which an agent can edit, so it is held to a
// Markdown file under docs/ that is not the decisions file and is reached through no link.
export function learningsTarget(root, path) {
  const parts = String(path || "").split("/");
  const bad = (why) => { throw new Error(`spec.learnings in gloop.config.json is "${path}": ${why}. The learnings file is a Markdown file under docs/, for example docs/learnings.md.`); };
  if (parts[0] !== "docs" || parts.length < 2 || parts.some((p) => !p || p === "." || p === "..") || /[\\\u0000-\u001f]/.test(path)) bad("it is not a path under docs/");
  if (!/\.md$/i.test(path)) bad("it is not a .md file");
  if (path.toLowerCase() === "docs/decisions.md") bad("docs/decisions.md holds the owner's decisions");
  // No part of the path is a link, whether it leads somewhere or not: a link is how a write under docs/ lands
  // in another file. The file must not be the decisions file under another name (a hard link) either.
  const info = (p) => { try { return lstatSync(p); } catch { return null; } };
  let at = root;
  for (const part of parts) {
    at = join(at, part);
    const st = info(at);
    if (st && st.isSymbolicLink()) bad(`${relative(root, at).split(sep).join("/")} is a link`);
    if (st && at !== join(root, ...parts) && !st.isDirectory()) bad(`${relative(root, at).split(sep).join("/")} is not a folder`);
  }
  const file = join(root, ...parts);
  const mine = info(file);
  const decisions = info(join(root, "docs", "decisions.md"));
  if (mine && !mine.isFile()) bad("it is not a file");
  if (mine && decisions && mine.dev === decisions.dev && mine.ino === decisions.ino) bad("it is the same file as docs/decisions.md");
  return file;
}

// ── the spec ────────────────────────────────────────────────────────────────────────────────────────────────
// An item is a list entry or a heading that starts with an id: "- **AUTH-1** A person can …", "### AUTH-2 (later) …".
// Text inside a code fence is an example, not an item.
const ITEM_RE = new RegExp(`^\\s*(?:[-*+]|\\d+[.)]|#{1,6})\\s+(?:\\*\\*|__|\`)?(${SPEC_ID})(?:\\*\\*|__|\`)?[:.]?\\s*(.*)$`);
export function parseSpec(text, file = "") {
  const items = [];
  let fence = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const f = line.match(/^\s*(```+|~~~+)/);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence) return;
    const m = line.match(ITEM_RE);
    if (!m) return;
    const later = /^\((?:later|deferred)\)/i.test(m[2]);
    items.push({ id: m[1], text: m[2].replace(/^\((?:later|deferred)\)\s*/i, "").trim(), later, file, line: i + 1 });
  });
  return items;
}

function walk(dir, keep) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full, keep);
    return keep(name) ? [full] : [];
  });
}
const rel = (root, full) => relative(root, full).split(sep).join("/");

export function loadSpec(root, cfg) {
  const files = walk(join(root, cfg.dir), (name) => name.endsWith(".md") && name.toLowerCase() !== "readme.md");
  return files.flatMap((full) => parseSpec(readFileSync(full, "utf8"), rel(root, full)));
}

// ── the learnings log ───────────────────────────────────────────────────────────────────────────────────────
// ## 2026-12-29 | One line that names what went wrong
// - Symptom: …      - Cause: …      - Class: …      - Guard: <one per line, at least one>      - Spec: AUTH-3, AUTH-4
const FIELDS = ["symptom", "cause", "class", "guard", "spec"];
export function parseLearnings(text) {
  const entries = [];
  let cur = null;
  let field = null;
  let fence = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const f = line.match(/^\s*(```+|~~~+)/);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return; }
    if (fence) return;
    const h = line.match(/^##\s+(.*)$/);
    if (h) {
      const m = h[1].match(/^(\d{4}-\d{2}-\d{2})\s*[|｜]\s*(.*)$/);
      cur = { date: m ? m[1] : null, title: (m ? m[2] : h[1]).trim(), line: i + 1, symptom: "", cause: "", class: "", guard: [], spec: [] };
      entries.push(cur);
      field = null;
      return;
    }
    if (!cur) return;
    const b = line.match(/^\s*[-*+]\s+\**([A-Za-z]+)\**\s*[:：]\**\s*(.*)$/);
    if (b && FIELDS.includes(b[1].toLowerCase())) {
      field = b[1].toLowerCase();
      const value = b[2].trim();
      if (field === "guard") { if (value) cur.guard.push(value); }
      else if (field === "spec") cur.spec.push(...value.split(/[\s,]+/).filter(Boolean));
      else cur[field] = value;
      return;
    }
    // A longer answer may continue on the next lines; further guards may be listed as sub-bullets.
    const more = line.match(/^\s{2,}(?:[-*+]\s+)?(\S.*)$/);
    if (more && field === "guard") cur.guard.push(more[1].trim());
    else if (more && field && field !== "spec") cur[field] = `${cur[field]} ${more[1].trim()}`.trim();
    else if (line.trim() && !more) field = null;
  });
  return entries;
}

// Where the first entry starts (an example inside a code fence is not one). -1: no entry yet.
export function firstEntryAt(text) {
  let fence = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const f = line.match(/^\s*(```+|~~~+)/);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; }
    else if (!fence && /^## /.test(line)) return at;
    at += line.length + 1;
  }
  return -1;
}

// A guard is what now stops this kind of mistake: a test, a gate, a rule file, or an admitted "none".
export function parseGuard(text) {
  const t = String(text).replace(/^`|`$/g, "").trim();
  let m = t.match(/^none\b\s*[(:—–-]?\s*(.*?)\)?$/i);
  if (m) return { kind: "none", why: m[1].trim() };
  m = t.match(/^gate:\s*(\S+)$/i);
  if (m) return { kind: "gate", name: m[1] };
  m = t.match(/^rule:\s*(\S.*)$/i);
  if (m) return { kind: "rule", file: m[1].trim() };
  m = t.match(/^([a-z][a-z0-9-]*):\s*(\S.*)$/);
  if (m) return { kind: "test", test: t };
  return { kind: "unknown", text: t };
}

export function renderEntry({ date, title, symptom, cause, cls, guards, spec }) {
  const lines = [`## ${date} | ${title}`, `- Symptom: ${symptom}`, `- Cause: ${cause}`, `- Class: ${cls}`];
  if (guards.length === 1) lines.push(`- Guard: ${guards[0]}`);
  else { lines.push("- Guard:"); for (const g of guards) lines.push(`  - ${g}`); }
  if (spec && spec.length) lines.push(`- Spec: ${spec.join(", ")}`);
  return `${lines.join("\n")}\n`;
}

// ── what the test runners said ──────────────────────────────────────────────────────────────────────────────
// Each record: {name, cls?, file?, status: pass|fail|skip}. One parser reads every line format gloop's own
// gates produce; anything else is read from JUnit XML (most runners can write it).
const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
export function parseJunit(xml) {
  const out = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (name) => { const a = m[1].match(new RegExp(`\\b${name}="([^"]*)"`)); return a ? unxml(a[1]) : ""; };
    const body = m[3] || "";
    const status = /<(?:failure|error)\b/.test(body) ? "fail" : /<skipped\b/.test(body) ? "skip" : "pass";
    const cls = attr("classname");
    const file = attr("file");
    // Playwright and some JS runners put the file in classname.
    out.push({ name: attr("name"), ...(cls ? (/[\\/]|\.(?:m?[jt]sx?|py|rb|go)$/.test(cls) ? { file: cls } : { cls: cls.split(".").pop() }) : {}), ...(file ? { file } : {}), status });
  }
  return out;
}

const DURATION = /\s+\((?:\d[\d.,]*\s*(?:ms|s|m|min|seconds?))+\)\s*$/;
export function parseLog(text) {
  const out = [];
  let inst = null;   // an `am instrument -r` status block
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, "");
    let m;
    // XCTest (xcodebuild, swift test): Test Case '-[Module.Class testName]' passed (0.012 seconds).
    if ((m = line.match(/^\s*Test Case '-\[(\S+)\s+(\S+)\]' (passed|failed|skipped)\b/)) || (m = line.match(/^\s*Test Case '([^'.]+)\.([^']+)' (passed|failed|skipped)\b/))) {
      out.push({ name: m[2], cls: m[1].split(".").pop(), status: m[3] === "passed" ? "pass" : m[3] === "failed" ? "fail" : "skip" });
      continue;
    }
    // Swift Testing: ✔ Test "Display name" passed after 0.001 seconds. · ✘ Test name() failed after … · Test name() skipped
    if ((m = line.match(/^\S*\s*Test (?!Case |Suite |run )(.+?) (passed|failed|skipped)(?: after\b|[.:]|$| with\b)/))) {
      out.push({ name: m[1].replace(/ with \d+ test cases?$/, "").replace(/^"(.*)"$/, "$1"), status: m[2] === "passed" ? "pass" : m[2] === "failed" ? "fail" : "skip" });
      continue;
    }
    // am instrument -r
    if ((m = line.match(/^INSTRUMENTATION_STATUS: (class|test)=(.*)$/))) { inst = inst || {}; inst[m[1]] = m[2].trim(); continue; }
    if ((m = line.match(/^INSTRUMENTATION_STATUS_CODE: (-?\d+)/))) {
      const code = Number(m[1]);
      if (inst && inst.test && code !== 1) out.push({ name: inst.test, cls: (inst.class || "").split(".").pop(), status: code === 0 ? "pass" : code === -3 || code === -4 ? "skip" : "fail" });
      if (code !== 1) inst = null;
      continue;
    }
    // TAP (node --test when its output is not a terminal): ok 1 - name · not ok 2 - name · ok 3 - name # SKIP
    if ((m = line.match(/^\s*(not ok|ok)\s+\d+\s+-\s+(.*?)(?:\s+#\s*(SKIP|TODO)\b.*)?$/i))) {
      out.push({ name: m[2].trim(), status: m[3] ? "skip" : m[1] === "ok" ? "pass" : "fail" });
      continue;
    }
    // Database tests (testdb.sh): "ok      010_lists.sql" · "not ok  010_lists.sql"
    if ((m = line.match(/^(not ok|ok)\s+(\S+\.sql)$/))) { out.push({ name: m[2], file: m[2], status: m[1] === "ok" ? "pass" : "fail" }); continue; }
    // Playwright list reporter: ✓  1 [chromium] › e2e/home.spec.mjs:5:1 › shows three photos (1.2s)
    if ((m = line.match(/^\s*(✓|✔|ok|✘|✗|x|-)\s+\d+\s+(?:\[[^\]]*\]\s+›\s+)?(\S+?):\d+:\d+\s+›\s+(.*)$/))) {
      out.push({ name: m[3].replace(DURATION, "").trim(), file: m[2], status: ["✓", "✔", "ok"].includes(m[1]) ? "pass" : m[1] === "-" ? "skip" : "fail" });
      continue;
    }
    // node --test spec reporter: ✔ name (1.2ms) · ✖ name (…) · ﹣ name (…) # SKIP
    if ((m = line.match(/^\s*(✔|✓|✖|✗|﹣)\s+(.*?)(\s+#\s*(?:SKIP|TODO)\b.*)?$/))) {
      const name = m[2].replace(DURATION, "").trim();
      if (name && !/^failing tests:?$/.test(name)) out.push({ name, status: m[1] === "﹣" || m[3] ? "skip" : m[1] === "✔" || m[1] === "✓" ? "pass" : "fail" });
    }
  }
  return out;
}

// The names a runner's record can be asked for: the whole name, each part of "suite › test", and the name
// without its argument list or its parameter case ("daysBetween · leap year", "saves the name()").
export function namesOf(recordName) {
  const out = new Set();
  const add = (s) => { const t = s.trim(); if (!t) return; out.add(t); out.add(t.replace(/\s*\([^()]*\)\s*$/, "").trim()); out.add(t.replace(/\s*\[[^\][]*\]\s*$/, "").trim()); };
  add(recordName);
  for (const part of recordName.split(/\s+[›>·]\s+|::/)) add(part);
  out.delete("");
  return out;
}
const stem = (file) => basename(file).replace(/\.[^.]+$/, "");
const sameFile = (a, b) => { const x = a.split("\\").join("/"); const y = b.split("\\").join("/"); return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`); };

// Is this record a run of the required test? `body` is the source of the test file, when it could be read.
export function recordIsOf(record, need, body) {
  if (need.file) {
    if (record.file) { if (!sameFile(record.file, need.file)) return false; }
    else if (record.cls) { if (record.cls !== stem(need.file) && !(body && new RegExp(`\\b${record.cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(body))) return false; }
  }
  if (!need.name) return Boolean(record.file || record.cls) || Boolean(need.titles && need.titles.some((t) => namesOf(record.name).has(t)));
  return namesOf(record.name).has(need.name) || namesOf(record.name).has(need.name.replace(/\s*\([^()]*\)\s*$/, ""));
}

// Test titles in a JavaScript or TypeScript test file, for runners whose output does not say which file a
// test is in: test("name", …), it('name', …).
export function jsTitles(body) {
  return [...body.matchAll(/\b(?:test|it)(?:\.only|\.skip|\.todo)?\s*\(\s*(["'`])((?:\\.|(?!\1).)+)\1/g)].map((m) => m[2].replace(/\\(.)/g, "$1"));
}

export function judge(need, records, body) {
  const mine = records.filter((r) => recordIsOf(r, need, body));
  if (!mine.length) return { status: "not-run", records: [] };
  if (mine.some((r) => r.status === "fail")) return { status: "failed", records: mine };
  if (!need.name && need.titles && need.titles.length && !mine.some((r) => r.file || r.cls)) {
    // Whole file, known only by its titles: every title must have passed.
    const missing = need.titles.filter((t) => !mine.some((r) => r.status === "pass" && namesOf(r.name).has(t)));
    if (missing.length) return { status: mine.some((r) => r.status === "skip") ? "skipped" : "not-run", records: mine, missing };
    return { status: "passed", records: mine };
  }
  if (!mine.some((r) => r.status === "pass")) return { status: "skipped", records: mine };
  if (need.name && mine.some((r) => r.status === "skip") && !mine.some((r) => r.status === "pass" && namesOf(r.name).has(need.name))) return { status: "skipped", records: mine };
  return { status: "passed", records: mine };
}

// ── putting it together ─────────────────────────────────────────────────────────────────────────────────────
async function deps() {
  const here = dirname(fileURLToPath(import.meta.url));
  const load = async (name) => { const file = join(here, name); if (!existsSync(file)) return null; return import(pathToFileURL(file).href); };
  const core = await load("lib.mjs");
  const features = await load("features.mjs");
  if (!core) { console.error("spec.mjs: tools/gloop/lib.mjs is missing; this script runs inside a gloop project"); process.exit(2); }
  if (!features) { console.error("spec.mjs: tools/gloop/features.mjs is missing; add the features piece"); process.exit(2); }
  return { core, features };
}

// Every test something relies on: {test, file, name, from: ["feature list-rename/saves", "learning 2026-12-29 …"], exists, manual}
function requiredTests(root, cfg, d, featureList, learnings) {
  const byTest = new Map();
  const want = (test, from, spec = []) => {
    const key = test.trim();
    if (!byTest.has(key)) {
      const parsed = d.features.parseTest(key);
      const found = d.features.testExists(root, null, key);
      // "<layer>: <test name>" names no file: the test is looked for by its name in every gate that reported.
      const nameOnly = Boolean(parsed && !parsed.name && found.file && found.file !== parsed.file);
      byTest.set(key, { test: key, layer: parsed ? parsed.layer : null, name: parsed && parsed.name ? parsed.name : nameOnly ? parsed.target : null, file: nameOnly ? null : found.file || null, exists: found.exists, manual: Boolean(found.manual), why: found.why, from: [], spec: [] });
    }
    const t = byTest.get(key);
    t.from.push(from);
    for (const id of spec) if (!t.spec.includes(id)) t.spec.push(id);
  };
  for (const f of featureList) for (const a of f.acceptance || []) if (typeof a.test === "string") want(a.test, `feature ${f.id}/${a.id}`, Array.isArray(a.spec) ? a.spec : []);
  for (const e of learnings) for (const g of e.guard.map(parseGuard)) if (g.kind === "test") want(g.test, `learning ${e.date || "?"} "${e.title}"`, e.spec);
  return [...byTest.values()];
}

// Vector files and the test files that read them (by file name).
function vectorReaders(root, cfg, d) {
  const config = d.core.loadConfig(root);
  const patterns = d.core.testPatterns(config);
  const files = cfg.vectors.flatMap((dir) => walk(join(root, dir), (name) => name.endsWith(".json")).map((full) => rel(root, full)));
  if (!files.length) return [];
  const tests = d.core.listFiles(root).filter((f) => d.core.matchAny(f, patterns) && !cfg.vectors.some((dir) => f.startsWith(`${dir}/`)));
  const bodies = new Map(tests.map((f) => { try { return [f, readFileSync(join(root, f), "utf8")]; } catch { return [f, ""]; } }));
  return files.map((vector) => ({ vector, readers: tests.filter((f) => bodies.get(f).includes(basename(vector))) }));
}

function collect(root, d) {
  const config = d.core.loadConfig(root);
  const cfg = settings(config);
  const loaded = d.features.loadFeatures(root);
  const items = loadSpec(root, cfg);
  const logFile = join(root, cfg.learnings);
  const learnings = existsSync(logFile) ? parseLearnings(readFileSync(logFile, "utf8")) : [];
  const tests = requiredTests(root, cfg, d, loaded.features, learnings);
  return { config, cfg, loaded, items, learnings, tests, vectors: vectorReaders(root, cfg, d), hasLog: existsSync(logFile) };
}

export function checkStatic(root, d, state) {
  const { cfg, loaded, items, learnings, tests, vectors } = state;
  const problems = [];
  const notes = [];
  const byId = new Map();
  for (const it of items) {
    if (byId.has(it.id)) problems.push(`${it.file}:${it.line}: spec item ${it.id} is also at ${byId.get(it.id).file}:${byId.get(it.id).line}; an id names one item`);
    else byId.set(it.id, it);
  }
  // Who proves what.
  const proof = new Map([...byId.keys()].map((id) => [id, []]));
  for (const f of loaded.features) for (const a of f.acceptance || []) for (const id of Array.isArray(a.spec) ? a.spec : []) {
    if (!byId.has(id)) problems.push(`${f.file} (${f.id}/${a.id}): spec item ${id} is not in ${cfg.dir}/`);
    else proof.get(id).push({ by: `${f.id}/${a.id}`, test: a.test });
  }
  const gates = (() => { try { return d.core.loadGates(root).gates; } catch { return {}; } })();
  for (const e of learnings) {
    const at = `${cfg.learnings}:${e.line} ("${e.title}")`;
    if (!e.date) problems.push(`${at}: the heading is "## YYYY-MM-DD | what went wrong"`);
    for (const key of ["symptom", "cause", "class"]) if (!e[key]) problems.push(`${at}: "- ${key[0].toUpperCase()}${key.slice(1)}:" is missing or empty${key === "class" ? " (what kind of mistake this was, so the guard can cover more than this one case)" : ""}`);
    if (!e.guard.length) problems.push(`${at}: "- Guard:" is missing; name the test, gate or rule that now stops this kind of mistake, or "none (<why nothing can check it>)"`);
    for (const g of e.guard.map(parseGuard)) {
      if (g.kind === "unknown") problems.push(`${at}: guard "${g.text}" is not "<layer>: <file> :: <test>", "gate: <name>", "rule: <file>" or "none (<why>)"`);
      else if (g.kind === "none" && !g.why) problems.push(`${at}: a guard of "none" says why nothing can check it`);
      else if (g.kind === "none") notes.push(`${at}: no guard (${g.why})`);
      else if (g.kind === "gate" && !gates[g.name]) problems.push(`${at}: guard names gate ${g.name}, which is not in gates.json`);
      else if (g.kind === "rule" && !existsSync(join(root, g.file))) problems.push(`${at}: guard names ${g.file}, which does not exist`);
    }
    const guardTests = e.guard.map(parseGuard).filter((g) => g.kind === "test");
    for (const id of e.spec) {
      if (!ID_RE.test(id) || !byId.has(id)) problems.push(`${at}: spec item ${id} is not in ${cfg.dir}/`);
      else for (const g of guardTests) proof.get(id).push({ by: `learning ${e.date}`, test: g.test });
    }
  }
  // A test a learning relies on has to exist: the fix it belongs to has landed. A feature's test may still be ahead.
  for (const t of tests) if (!t.exists && !t.manual && t.from.some((f) => f.startsWith("learning "))) problems.push(`${t.from.find((f) => f.startsWith("learning "))}: guard test "${t.test}" not found (${t.why})`);
  for (const it of byId.values()) {
    if (it.later) continue;
    if (!proof.get(it.id).length) problems.push(`${it.file}:${it.line}: ${it.id} has no test: no acceptance item and no learnings entry names it. Give it to a feature ("spec": ["${it.id}"] on the acceptance item that proves it), or mark it (later) in the spec`);
  }
  for (const v of vectors) if (!v.readers.length) problems.push(`${v.vector}: no test file reads this vector file (none mentions ${basename(v.vector)})`);
  return { problems, notes, proof, byId };
}

// Fix commits since <base> that neither touch the learnings log nor say why (No-Learning-Reason), unless a
// later commit that touches the log carries Covers-Fix: <sha>, or the fix touches only gate-free paths.
export function fixesWithoutLearning(commits, { learnings, isFix, inert = () => false }) {
  const covered = [];
  commits.forEach((c, i) => {
    if (!(c.files || []).includes(learnings)) return;
    for (const m of String(c.body || "").matchAll(/^Covers-Fix:[ \t]*([0-9a-f]{7,40})\b/gim)) covered.push({ prefix: m[1].toLowerCase(), at: i });
  });
  return commits.filter((c, i) => isFix(c.subject)
    && !(c.files || []).includes(learnings)
    && !/^No-Learning-Reason:[ \t]*\S/im.test(String(c.body || ""))
    && !((c.files || []).length > 0 && c.files.every((f) => inert(f)))
    && !covered.some((x) => x.at > i && String(c.sha).toLowerCase().startsWith(x.prefix)));
}

function checkFixes(root, d, state, baseArg) {
  const { core } = d;
  if (!core.tryGit(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: root }).ok) return [];
  let base = baseArg;
  if (base && !core.tryGit(["rev-parse", "--verify", "-q", `${base}^{commit}`], { cwd: root }).ok) core.fail(`--base ${base} is not a commit`);
  if (!base) { const found = core.integrationBase(root, state.config); base = found && found.base; }
  if (!base) return [];
  const doc = (() => { try { return core.loadGates(root); } catch { return null; } })();
  const inert = (f) => Boolean(doc) && core.isInertPath(doc, f);
  const shas = core.git(["rev-list", "--no-merges", `${base}..HEAD`], { cwd: root }).split("\n").filter(Boolean).reverse();
  const commits = shas.map((sha) => {
    const body = core.git(["log", "-1", "--format=%B", sha], { cwd: root });
    return { sha, subject: body.split("\n")[0], body, files: core.git(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", sha], { cwd: root }).split("\n").filter(Boolean) };
  });
  return fixesWithoutLearning(commits, { learnings: state.cfg.learnings, isFix: core.isFixSubject, inert })
    .map((c) => `${c.sha.slice(0, 10)} "${c.subject}": a fix adds an entry to ${state.cfg.learnings} (node tools/gloop/spec.mjs learn …), or carries "No-Learning-Reason: <why there is nothing to learn>", or a later commit with the entry carries Covers-Fix: ${c.sha.slice(0, 10)}`);
}

// What the gates of this check run left behind, as records per gate.
function readRun(root, d, cfg) {
  const runFile = process.env.GLOOP_RUN || join(root, ".gloop", "logs", "run.json");
  if (!existsSync(runFile)) return null;
  const run = JSON.parse(readFileSync(runFile, "utf8"));
  const me = process.env.GLOOP_GATE || "";
  const doc = d.core.loadGates(root);
  const gates = {};
  for (const [name, g] of Object.entries(run.gates || {})) {
    // A gate that judges the others (this one) reports no tests of its own.
    if (name === me || g.status !== "green" || (doc.gates[name] && doc.gates[name].last)) continue;
    const from = Date.parse(g.startedAt) - 2000;   // file times may be rounded down to the second
    const sources = [];
    const records = [];
    const read = (full) => {
      let st;
      try { st = statSync(full); } catch { return; }
      if (!st.isFile()) return;
      if (st.mtimeMs < from) { sources.push({ file: rel(root, full), stale: true }); return; }
      const text = readFileSync(full, "utf8");
      const found = extname(full) === ".xml" ? parseJunit(text) : parseLog(text);
      sources.push({ file: rel(root, full), records: found.length });
      records.push(...found);
    };
    if (g.log) read(g.log);
    for (const pattern of (cfg.results && cfg.results[name]) || []) {
      const full = join(root, pattern);
      if (existsSync(full) && statSync(full).isDirectory()) for (const f of walk(full, (n) => n.endsWith(".xml") || n.endsWith(".log") || n.endsWith(".txt"))) read(f);
      else if (!/[*?]/.test(pattern)) read(full);
      else {
        // A pattern: walk from its last directory without a wildcard.
        const parts = pattern.split("/");
        const fixed = [];
        while (parts.length && !/[*?]/.test(parts[0])) fixed.push(parts.shift());
        const start = join(root, ...fixed);
        for (const f of walk(start, () => true)) if (d.core.matchGlob(pattern, rel(root, f))) read(f);
      }
    }
    gates[name] = { records, sources };
  }
  return { run, gates, me };
}

export function checkResults(root, d, state, seen) {
  const { core } = d;
  const doc = core.loadGates(root);
  const ran = Object.keys(seen.gates);
  const reporting = ran.filter((g) => seen.gates[g].records.length > 0);
  // A gate with a `when` probe that did not run (no phone attached) could not have run anything this time.
  const others = Object.keys(doc.gates).filter((g) => g !== seen.me && !doc.gates[g].last && (!doc.gates[g].when || ran.includes(g)));
  const full = others.every((g) => ran.includes(g) || (doc.gates[g].platform === "macos" && process.platform !== "darwin"));
  const needs = state.tests.filter((t) => t.exists && !t.manual).map((t) => ({ ...t }));
  for (const v of state.vectors) for (const reader of v.readers) {
    const have = needs.find((n) => n.file === reader && !n.name);
    if (have) have.from.push(`vector ${v.vector}`);
    else needs.push({ test: reader, file: reader, name: null, exists: true, manual: false, from: [`vector ${v.vector}`], spec: [] });
  }
  // The gates that can run a test: those the path rules name for its file. A test known by name only, or a
  // file no rule covers, may be run by any gate.
  const gatesOf = (file) => {
    const rules = file ? doc.paths.filter((r) => core.matchGlob(r.match, file)) : [];
    return rules.length ? others.filter((g) => rules.some((r) => r.gates.includes(g))) : others;
  };
  const rows = needs.map((need) => {
    const candidates = gatesOf(need.file);
    const here = candidates.filter((g) => reporting.includes(g));
    const idle = candidates.filter((g) => !ran.includes(g));
    let body = null;
    if (need.file) { try { body = readFileSync(join(root, need.file), "utf8"); } catch { body = null; } }
    const titles = !need.name && body && /\.(?:m?[jt]sx?)$/.test(need.file) ? jsTitles(body) : null;
    const records = here.flatMap((g) => seen.gates[g].records.map((r) => ({ ...r, gate: g })));
    const verdict = judge({ file: need.file, name: need.name, titles }, records, body);
    // Nothing of it among what was reported, and a gate that could run it did not run: not judged this time.
    if (!verdict.records.length && idle.length) {
      return { ...need, status: "unchecked", gates: candidates, why: here.length ? `not among the tests ${here.join(", ")} reported, and ${idle.join(", ")} did not run this time` : `none of its gates ran this time (${candidates.join(", ")})` };
    }
    const row = { ...need, status: verdict.status, gates: here };
    if (verdict.status === "not-run") {
      // Every gate that could run it ran.
      const near = records.filter((r) => recordIsOf(r, { file: need.file, name: null, titles }, body)).map((r) => r.name);
      if (!candidates.length) row.why = "no gate covers this file (gates.json paths), so nothing runs it";
      else if (!here.length) row.why = "its gate ran but printed no test results gloop can read (gloop.config.json spec.results can name a JUnit XML file)";
      else row.why = verdict.missing ? `these tests of the file did not pass in ${here.join(", ")}: ${verdict.missing.join("; ")}` : `${here.join(", ")} ran and no test of that name was among the ${records.length} it reported${near.length ? `; the file's tests that did run: ${[...new Set(near)].slice(0, 6).join("; ")}` : ""}`;
    } else if (verdict.status === "skipped") row.why = `skipped in ${[...new Set(verdict.records.map((r) => r.gate))].join(", ")}; a skipped test proves nothing`;
    else if (verdict.status === "failed") row.why = `failed in ${[...new Set(verdict.records.filter((r) => r.status === "fail").map((r) => r.gate))].join(", ")}`;
    return row;
  });
  // A test that was not checked is no problem for this run: check.mjs records which gates this gate judged,
  // and stamp.mjs verify asks for a run that judged the gates it needs.
  const problems = rows.filter((r) => ["not-run", "skipped", "failed"].includes(r.status));
  const unchecked = rows.filter((r) => r.status === "unchecked");
  return { rows, problems, full, ran, reporting, passed: rows.filter((r) => r.status === "passed").length, unchecked: unchecked.length };
}

const USAGE = `usage: node tools/gloop/spec.mjs check [--base <ref>] [--json]
       node tools/gloop/spec.mjs results [--json]
       node tools/gloop/spec.mjs list [--json]
       node tools/gloop/spec.mjs learn --title <one line> --symptom <text> --cause <text> --class <text> --guard <guard>… [--spec <ID>…] [--date YYYY-MM-DD]`;

async function main(argv) {
  const d = await deps();
  const { core } = d;
  const command = argv[0];
  if (!["check", "results", "list", "learn"].includes(command)) core.fail(USAGE);
  const flags = command === "check" ? { "--base": "value", "--json": "bool" }
    : command === "learn" ? { "--title": "value", "--symptom": "value", "--cause": "value", "--class": "value", "--guard": "list", "--spec": "list", "--date": "value" }
      : { "--json": "bool" };
  const args = core.parseArgs(argv.slice(1), flags, USAGE);
  if (args._.length) core.fail(`unexpected argument ${args._[0]}\n${USAGE}`);
  const root = core.repoRoot();

  if (command === "learn") {
    const cfg = settings(core.loadConfig(root));
    for (const k of ["title", "symptom", "cause", "class"]) if (!args[k] || !String(args[k]).trim()) core.fail(`learn needs --${k}\n${USAGE}`);
    // Every field is one line without control characters: a line break inside a value would start a line of
    // its own in the file.
    const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
    const guards = (args.guard || []).map(oneLine).filter(Boolean);
    if (!guards.length) core.fail(`learn needs at least one --guard: "<layer>: <file> :: <test>", "gate: <name>", "rule: <file>" or "none (<why>)"`);
    for (const g of guards) { const p = parseGuard(g); if (p.kind === "unknown" || (p.kind === "none" && !p.why)) core.fail(`--guard "${g}" is not "<layer>: <file> :: <test>", "gate: <name>", "rule: <file>" or "none (<why>)"`); }
    const spec = (args.spec || []).flatMap((s) => s.split(/[\s,]+/)).filter(Boolean);
    for (const id of spec) if (!ID_RE.test(id)) core.fail(`--spec ${id} is not a spec item id such as AUTH-1`);
    const date = args.date || core.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) core.fail("--date is YYYY-MM-DD");
    const entry = renderEntry({ date, title: oneLine(args.title), symptom: oneLine(args.symptom), cause: oneLine(args.cause), cls: oneLine(args.class), guards, spec });
    let file;
    try { file = learningsTarget(root, cfg.learnings); } catch (e) { core.fail(e.message); }
    // Open first, then judge what was opened and read and write through that one descriptor, so a link or
    // another file put at the path between the check above and here is not what gets written.
    mkdirSync(dirname(file), { recursive: true });
    const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
    try {
      const st = fstatSync(fd);
      const same = (x, y) => x && y && x.dev === y.dev && x.ino === y.ino;
      const info = (path) => { try { return lstatSync(path); } catch { return null; } };
      const inDocs = (() => { try { const docs = realpathSync(join(root, "docs")); const dir = realpathSync(dirname(file)); return dir === docs || dir.startsWith(docs + sep); } catch { return false; } })();
      if (!st.isFile() || st.nlink !== 1 || same(st, info(join(root, "docs", "decisions.md"))) || !same(st, info(file)) || !inDocs) core.fail(`${cfg.learnings} is not a plain file of its own inside docs/ (a link, a second name of another file, or it changed while this ran); nothing was written.`);
      const old = st.size ? readFileSync(fd, "utf8") : "# Learnings\n";
      // Newest first: the entry goes above the first existing one, below whatever introduces the file.
      const at = firstEntryAt(old);
      const next = at < 0 ? `${old.replace(/\s*$/, "\n")}\n${entry}` : `${old.slice(0, at)}${entry}\n${old.slice(at)}`;
      ftruncateSync(fd, 0);
      writeSync(fd, next, 0);
    } finally { closeSync(fd); }
    console.log(`added to ${cfg.learnings}:\n${entry}`);
    return 0;
  }

  const state = collect(root, d);
  if (state.loaded.errors.length) { console.log(`spec: the feature manifests do not load:\n  ${state.loaded.errors.join("\n  ")}`); return 1; }
  const stat = checkStatic(root, d, state);

  if (command === "list") {
    const rows = [...stat.byId.values()].map((it) => ({ id: it.id, text: it.text, later: it.later, at: `${it.file}:${it.line}`, provenBy: stat.proof.get(it.id) }));
    if (args.json) { console.log(JSON.stringify({ items: rows, learnings: state.learnings.length }, null, 2)); return 0; }
    if (!rows.length) console.log(`no spec items in ${state.cfg.dir}/ (an item is a list entry or heading that starts with an id such as AUTH-1)`);
    for (const r of rows) {
      console.log(`${r.id}${r.later ? " (later)" : ""}  ${r.text}`);
      if (!r.provenBy.length) console.log(r.later ? "    not yet built" : "    NO TEST");
      for (const p of r.provenBy) console.log(`    ${p.by}: ${p.test}`);
    }
    console.log(`${rows.length} item(s), ${rows.filter((r) => !r.later && !r.provenBy.length).length} without a test, ${rows.filter((r) => r.later).length} for later · ${state.learnings.length} learnings entr${state.learnings.length === 1 ? "y" : "ies"}`);
    return 0;
  }

  if (command === "check") {
    const problems = [...stat.problems, ...checkFixes(root, d, state, args.base)];
    if (args.json) console.log(JSON.stringify({ ok: !problems.length, problems, notes: stat.notes, items: stat.byId.size, learnings: state.learnings.length }, null, 2));
    else if (problems.length) console.log(`spec: ${problems.length} problem(s)\n  ${problems.join("\n  ")}`);
    else console.log(`spec: ok · ${stat.byId.size} item(s), ${[...stat.byId.values()].filter((i) => i.later).length} for later · ${state.learnings.length} learnings entr${state.learnings.length === 1 ? "y" : "ies"}${stat.notes.length ? ` · ${stat.notes.length} without a guard` : ""}`);
    return problems.length ? 1 : 0;
  }

  // results
  const seen = readRun(root, d, state.cfg);
  // By hand, after a check: what that run left is about the tree it ran on.
  if (seen && !process.env.GLOOP_RUN && seen.run.tree !== core.treeHash(root)) { console.log("spec-results: the last check run was on other files than the ones here now. Run the check again:\n  node tools/gloop/check.mjs"); return 1; }
  if (!seen) { console.log("spec-results: no check run to read (.gloop/logs/run.json is missing). Run it as part of a check:\n  node tools/gloop/check.mjs --gate <test gate> --gate spec-results"); return 1; }
  const res = checkResults(root, d, state, seen);
  if (args.json) console.log(JSON.stringify({ ok: !res.problems.length, full: res.full, gatesRead: res.reporting, rows: res.rows.map(({ test, status, why, from, gates }) => ({ test, status, why: why || null, from, gates })) }, null, 2));
  else {
    for (const r of res.problems) console.log(`✗ ${r.test}\n    ${r.status === "unchecked" ? "not checked" : r.status}: ${r.why}\n    needed by: ${r.from.join("; ")}`);
    const tail = `${res.passed} required test(s) ran and passed in ${res.reporting.join(", ") || "no gate"}${res.unchecked ? ` · ${res.unchecked} not checked this time (their gates did not run)` : ""}`;
    console.log(res.problems.length ? `spec-results: ${res.problems.length} problem(s) · ${tail}` : `spec-results: ok · ${tail}`);
  }
  return res.problems.length ? 1 : 0;
}

const invoked = process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exitCode = await main(process.argv.slice(2));
