// gloop-engine android@0.2.0 — do not edit here; fix it in the gloop skill
// Sums Gradle's JUnit XML reports. A Gradle run that is "up to date" or whose filter matches nothing exits 0
// with no tests; this makes that red.
//   node apps/android/scripts/junit-result.mjs [--min <n>] [--label <text>] [--json] <dir-or-xml>…
// Exit 0: at least --min tests executed (default 1) and none failed. Exit 1 otherwise. Exit 2: usage.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export function parseXml(xml) {
  const out = { tests: 0, skipped: 0, failed: [] };
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (name) => unescape((m[1].match(new RegExp(`\\b${name}="([^"]*)"`)) || [, ""])[1]);
    const body = m[3] || "";
    out.tests++;
    if (/<skipped\b/.test(body)) out.skipped++;
    const f = body.match(/<(?:failure|error)\b[^>]*>/);
    if (f) out.failed.push({ name: `${attr("classname").split(".").pop()}.${attr("name")}`, why: unescape((f[0].match(/\bmessage="([^"]*)"/) || [, ""])[1]) });
  }
  return out;
}

export function collect(paths) {
  const files = [];
  const walk = (p) => {
    if (!existsSync(p)) return;
    if (statSync(p).isDirectory()) for (const f of readdirSync(p)) walk(join(p, f));
    else if (p.endsWith(".xml")) files.push(p);
  };
  paths.forEach(walk);
  const total = { files: files.length, executed: 0, skipped: 0, failed: [] };
  for (const f of files) {
    const r = parseXml(readFileSync(f, "utf8"));
    total.executed += r.tests - r.skipped; total.skipped += r.skipped; total.failed.push(...r.failed);
  }
  return { ...total, passed: total.executed - total.failed.length };
}

function main(argv) {
  let min = 1, label = "tests", json = false;
  const paths = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--min") min = Number(argv[++i]);
    else if (a === "--label") label = argv[++i];
    else if (a === "--json") json = true;
    else if (a.startsWith("-")) return usage(`unknown argument: ${a}`);
    else paths.push(a);
  }
  if (paths.length === 0 || !Number.isInteger(min) || min < 0 || label === undefined) return usage("missing or invalid argument");
  const r = collect(paths);
  const ok = r.executed >= min && r.failed.length === 0;
  if (json) { console.log(JSON.stringify({ ok, ...r })); return ok ? 0 : 1; }
  console.log(`${label}: executed ${r.executed}, passed ${r.passed}, failed ${r.failed.length}${r.skipped ? `, skipped ${r.skipped}` : ""}`);
  for (const f of r.failed) console.log(`  FAILED ${f.name}${f.why ? `: ${f.why.slice(0, 200)}` : ""}`);
  if (r.executed < min) console.log(`  RED: ${r.executed} tests executed, at least ${min} expected (${r.files} report files found).`);
  return ok ? 0 : 1;
}
function usage(message) {
  console.error(`${message}\nusage: node junit-result.mjs [--min <n>] [--label <text>] [--json] <dir-or-xml>…`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
