// gloop-engine android@0.1.0 — do not edit here; fix it in the gloop skill
// Reads the output of `adb shell am instrument -w -r` and decides the result. `am instrument` exits 0 when
// tests fail and when the app process crashes, so its exit code says nothing.
//   node apps/android/scripts/am-result.mjs <log> [--min <n>] [--label <text>] [--json]
// Exit 0: the run completed, at least --min tests executed (default 1), none failed. Exit 1 otherwise. 2: usage.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function parse(log) {
  const results = new Map(); // "Class.test" -> passed | failed | skipped | started
  const why = new Map();
  let current = {}, completed = false, problem = "";
  for (const raw of log.split("\n")) {
    const line = raw.replace(/\r$/, "");
    let m;
    if ((m = line.match(/^INSTRUMENTATION_STATUS: (\w+)=(.*)$/))) {
      if (m[1] === "class" || m[1] === "test" || m[1] === "stack") current[m[1]] = m[2];
    } else if ((m = line.match(/^INSTRUMENTATION_STATUS_CODE: (-?\d+)/))) {
      const code = Number(m[1]);
      if (current.class && current.test) {
        const key = `${current.class.split(".").pop()}.${current.test}`;
        if (code === 1) { if (!results.has(key)) results.set(key, "started"); }
        else if (code === 0) results.set(key, "passed");
        else if (code === -3 || code === -4) results.set(key, "skipped");
        else { results.set(key, "failed"); why.set(key, (current.stack || "").trim()); }
      }
      current = {};
    } else if ((m = line.match(/^INSTRUMENTATION_CODE: (-?\d+)/))) {
      completed = Number(m[1]) === -1;
    } else if ((m = line.match(/^INSTRUMENTATION_RESULT: shortMsg=(.*)$/)) || (m = line.match(/^INSTRUMENTATION_(?:FAILED|ABORTED): ?(.*)$/))) {
      problem = m[1].trim() || "instrumentation failed";
    }
  }
  const of = (state) => [...results].filter(([, s]) => s === state).map(([name]) => name);
  const failed = of("failed").map((name) => ({ name, why: why.get(name) || "" }));
  const executed = of("passed").length + failed.length;
  return { executed, passed: of("passed").length, failed, skipped: of("skipped"), hung: of("started"), completed: completed && !problem, problem };
}

function main(argv) {
  let file = null, min = 1, label = "tests", json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--min") min = Number(argv[++i]);
    else if (a === "--label") label = argv[++i];
    else if (a === "--json") json = true;
    else if (a.startsWith("-") || file !== null) return usage(`unknown argument: ${a}`);
    else file = a;
  }
  if (file === null || !Number.isInteger(min) || min < 0 || label === undefined) return usage("missing or invalid argument");
  let log;
  try { log = readFileSync(file, "utf8"); } catch { console.log(`${label}: no log at ${file}`); return 1; }
  const r = parse(log);
  const ok = r.completed && r.executed >= min && r.failed.length === 0 && r.hung.length === 0;
  if (json) { console.log(JSON.stringify({ ok, ...r })); return ok ? 0 : 1; }
  console.log(`${label}: executed ${r.executed}, passed ${r.passed}, failed ${r.failed.length}${r.skipped.length ? `, skipped ${r.skipped.length}` : ""}${r.hung.length ? `, never finished ${r.hung.length}` : ""}`);
  for (const f of r.failed) console.log(`  FAILED ${f.name}${f.why ? `: ${f.why.slice(0, 200)}` : ""}`);
  for (const name of r.hung) console.log(`  NEVER FINISHED ${name} (crashed, stuck or interrupted)`);
  if (!r.completed) console.log(`  RED: the run did not complete${r.problem ? `: ${r.problem}` : " (no INSTRUMENTATION_CODE: -1)"}`);
  if (r.executed < min) {
    console.log(`  RED: ${r.executed} tests executed, at least ${min} expected (a class filter that matches nothing looks like this). Last lines:`);
    for (const l of log.split("\n").map((l) => l.trim()).filter(Boolean).slice(-5)) console.log(`    ${l.slice(0, 200)}`);
  }
  return ok ? 0 : 1;
}
function usage(message) {
  console.error(`${message}\nusage: node am-result.mjs <log> [--min <n>] [--label <text>] [--json]`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
