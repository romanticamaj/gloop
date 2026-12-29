// gloop-engine ios@0.1.0 — do not edit here; fix it in the gloop skill
// Reads an `xcodebuild test` or `swift test` log and answers three questions a gate needs:
// how many tests really executed, which failed and why, which started and never finished.
//   node apps/ios/scripts/xc-result.mjs <log> [--min <n>] [--label <text>] [--json]
// Exit 0: at least --min tests executed (default 1) and none failed or hung. Exit 1 otherwise. Exit 2: usage.
// "** TEST SUCCEEDED **" with zero executed tests is the case this exists for.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function parse(log) {
  const finished = new Map(); // "Class.test" -> "passed" | "failed"
  const started = [];
  const why = new Map();
  const crashed = [];
  for (const line of log.split("\n")) {
    let m;
    if ((m = line.match(/error: -\[\w+\.(\w+) (\w+)\] : (.*)$/))) {
      const key = `${m[1]}.${m[2]}`;
      if (!why.get(key)) why.set(key, m[3].trim());
    } else if ((m = line.match(/^\s*Test Case '-\[\w+\.(\w+) (\w+)\]' (started|passed|failed)/))) {
      const key = `${m[1]}.${m[2]}`;
      if (m[3] === "started") started.push(key);
      else if (finished.get(key) !== "failed") finished.set(key, m[3]);
    } else if ((m = line.match(/^\s*Test [Cc]ase '(\w+)\.(\w+)\(\)' (passed|failed)/))) {
      const key = `${m[1]}.${m[2]}`;
      if (finished.get(key) !== "failed") finished.set(key, m[3]);
    } else if ((m = line.match(/Test (?:"([^"]+)"|(\w+)\(.*?\)) (passed|failed) after/))) {
      // Swift Testing: `✔ Test name() passed after 0.001 seconds.`
      const key = m[1] || m[2];
      if (finished.get(key) !== "failed") finished.set(key, m[3]);
    } else if ((m = line.match(/Restarting after unexpected exit, crash, or test timeout in (\w+)\.(\w+)\(\)/))) {
      crashed.push(`${m[1]}.${m[2]}`);
    }
  }
  const failed = [...finished].filter(([, s]) => s === "failed").map(([name]) => ({ name, why: why.get(name) || "" }));
  for (const name of crashed) {
    if (!failed.some((f) => f.name === name)) failed.push({ name, why: "crashed or timed out (runner restarted)" });
    finished.set(name, "failed");
  }
  const hung = [...new Set(started)].filter((name) => !finished.has(name));
  return { executed: finished.size, passed: finished.size - failed.length, failed, hung };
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
  const ok = r.executed >= min && r.failed.length === 0 && r.hung.length === 0;
  if (json) { console.log(JSON.stringify({ ok, ...r })); return ok ? 0 : 1; }
  console.log(`${label}: executed ${r.executed}, passed ${r.passed}, failed ${r.failed.length}${r.hung.length ? `, never finished ${r.hung.length}` : ""}`);
  for (const f of r.failed) console.log(`  FAILED ${f.name}${f.why ? `: ${f.why.slice(0, 200)}` : ""}`);
  for (const name of r.hung) console.log(`  NEVER FINISHED ${name} (stuck, killed or interrupted)`);
  if (r.executed < min) {
    console.log(`  RED: ${r.executed} tests executed, at least ${min} expected. A filter that matches nothing, or a test file`);
    console.log("  missing from the generated project, looks exactly like this. Last lines of the log:");
    for (const l of log.split("\n").map((l) => l.trim()).filter(Boolean).slice(-5)) console.log(`    ${l.slice(0, 200)}`);
  }
  return ok ? 0 : 1;
}
function usage(message) {
  console.error(`${message}\nusage: node xc-result.mjs <log> [--min <n>] [--label <text>] [--json]`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exit(main(process.argv.slice(2)));
}
