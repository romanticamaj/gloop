#!/usr/bin/env node
// gloop-engine ci@0.1.0 — do not edit here; fix it in the gloop skill
// Which gates a hosted Linux runner can vouch for, and runs them through check.mjs.
//   node tools/gloop/ci-gates.mjs [--plan] [--json]
// Runs: every gate in gates.json with level "fast", except gates that need macOS and gates named in
// gloop.config.json `ci.skip` (for example a gate that needs this machine's Docker context).
// Left out, and why, is printed every time: a gate CI does not run is vouched for by the local stamp, which is
// checked at landing and at release (release-check.mjs), never by CI.
// Exit: check.mjs's exit code · 2 usage.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Pure. → { run:[names], left:[{name, why}] } */
export function select(gatesJson, config = {}) {
  const skip = new Set((config.ci && config.ci.skip) || []);
  const run = [], left = [];
  for (const [name, g] of Object.entries(gatesJson.gates || {})) {
    if (skip.has(name)) left.push({ name, why: "listed in ci.skip (needs something only the owner's machine has)" });
    else if (g.level !== "fast") left.push({ name, why: `level ${g.level}: needs a device or a long build; the local stamp vouches for it` });
    else if (g.platform === "macos") left.push({ name, why: "needs macOS; the local stamp vouches for it" });
    else run.push(name);
  }
  return { run, left };
}

function main(argv) {
  const bad = argv.filter((a) => !["--plan", "--json"].includes(a));
  if (bad.length) { console.error(`ci-gates: unknown argument ${bad[0]}\nusage: node tools/gloop/ci-gates.mjs [--plan] [--json]`); return 2; }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const read = (f, fallback) => (existsSync(join(root, f)) ? JSON.parse(readFileSync(join(root, f), "utf8")) : fallback);
  const gatesJson = read("gates.json", null);
  if (!gatesJson) { console.error("ci-gates: gates.json not found"); return 2; }
  const plan = select(gatesJson, read("gloop.config.json", {}));
  if (argv.includes("--json") && argv.includes("--plan")) { console.log(JSON.stringify(plan, null, 2)); return 0; }
  console.error(`ci-gates: running ${plan.run.length} gate(s): ${plan.run.join(", ") || "(none)"}`);
  for (const l of plan.left) console.error(`ci-gates: not run here: ${l.name} (${l.why})`);
  if (argv.includes("--plan")) return 0;
  if (!plan.run.length) { console.error("ci-gates: no gate can run on this runner"); return 1; }
  const r = spawnSync(process.execPath, [join(root, "tools", "gloop", "check.mjs"), "--gate", ...plan.run, ...(argv.includes("--json") ? ["--json"] : [])], { cwd: root, stdio: "inherit" });
  return r.status ?? 1;
}

const isMain = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exit(main(process.argv.slice(2)));
