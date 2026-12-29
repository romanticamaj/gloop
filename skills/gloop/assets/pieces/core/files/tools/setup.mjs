#!/usr/bin/env node
// gloop-engine
// Reads and updates the owner-steps state in docs/setup.md: what only the owner can do, and what is done.
//   node tools/gloop/setup.mjs list [--json]              every step with its state
//   node tools/gloop/setup.mjs pending [--json]           steps still open (exit 0 either way); runs nothing,
//                                    it only prints each step's verify command
//   node tools/gloop/setup.mjs pending <id>… [--verify]   only these steps (so one step's verify runs alone)
//   node tools/gloop/setup.mjs pending --verify           also runs the verify commands: each is printed first,
//                                    must be on the read-only list in lib.mjs (verifyArgv: fixed forms, plus the
//                                    script + first-words pairs installed pieces declare), and runs without a shell. A passing one is shown as "verified, not yet marked done"; nothing
//                                    is ever marked by this command. It ends with one result line per step
//                                    checked: verified · not verified (why) · no read-only check exists.
//   node tools/gloop/setup.mjs done <id> [--date YYYY-MM-DD] [--note "<text>"]
//   node tools/gloop/setup.mjs add --json '<step>'        used by the installer; ignores an id that exists
// A step is one line between the owner-steps markers:
//   - [ ] `id` (piece) text · why: … · lead time: … · IRREVERSIBLE · verify: `read-only command`
//   - [x] `id` (piece) text · … · done 2026-01-31 · note: …
// Exit: 0 · 1 unknown step id · 2 usage error or docs/setup.md has no owner-steps section.
// Prevents: irreversible and long-lead owner tasks being discovered by failure; a new session asking again.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { fail, parseArgs, readOnlyPairs, repoRoot, today, verifyArgv } from "./lib.mjs";

const USAGE = "usage: node tools/gloop/setup.mjs list [--json] | pending [<id>…] [--json] [--verify] | done <id> [--date YYYY-MM-DD] [--note <text>] | add --json '<step>'";
const START = "<!-- gloop:owner-steps:start -->";
const END = "<!-- gloop:owner-steps:end -->";
const argv = process.argv.slice(2);
const command = argv[0];
if (!["list", "pending", "done", "add"].includes(command)) fail(USAGE);
const args = parseArgs(argv.slice(1), command === "add" ? { "--json": "value" } : command === "done" ? { "--date": "value", "--note": "value" } : command === "pending" ? { "--json": "bool", "--verify": "bool" } : { "--json": "bool" }, USAGE);

const file = join(repoRoot(), "docs", "setup.md");
if (!existsSync(file)) fail("docs/setup.md does not exist; run the gloop installer's init first");
const text = readFileSync(file, "utf8");
const a = text.indexOf(START);
const b = text.indexOf(END);
if (a < 0 || b < a) fail(`docs/setup.md has no owner-steps section (${START} … ${END})`);
const lines = text.slice(a + START.length, b).split("\n").filter((l) => l.trim());

const clean = (s) => String(s).replace(/\s+/g, " ").replace(/ · /g, " - ").trim();
function parse(line) {
  const m = line.match(/^- \[( |x)\] `([^`]+)`(?: \(([^)]*)\))? (.*)$/);
  if (!m) return null;
  const [text0, ...parts] = m[4].split(" · ");
  const step = { id: m[2], piece: m[3] || null, done: m[1] === "x", text: text0, why: null, leadTime: null, irreversible: false, verify: null, doneOn: null, note: null };
  for (const p of parts) {
    if (p.startsWith("why: ")) step.why = p.slice(5);
    else if (p.startsWith("lead time: ")) step.leadTime = p.slice(11);
    else if (p === "IRREVERSIBLE") step.irreversible = true;
    else if (p.startsWith("verify: ")) step.verify = p.slice(8).replace(/^`|`$/g, "");
    else if (p.startsWith("done ")) step.doneOn = p.slice(5);
    else if (p.startsWith("note: ")) step.note = p.slice(6);
  }
  return step;
}
function format(s) {
  const parts = [`- [${s.done ? "x" : " "}] \`${s.id}\`${s.piece ? ` (${s.piece})` : ""} ${clean(s.text)}`];
  if (s.why) parts.push(`why: ${clean(s.why)}`);
  if (s.leadTime) parts.push(`lead time: ${clean(s.leadTime)}`);
  if (s.irreversible) parts.push("IRREVERSIBLE");
  if (s.verify) parts.push(`verify: \`${clean(s.verify)}\``);
  if (s.done) parts.push(`done ${s.doneOn}`);
  if (s.note) parts.push(`note: ${clean(s.note)}`);
  return parts.join(" · ");
}
const steps = lines.map(parse);
if (steps.includes(null)) fail(`docs/setup.md: cannot read this owner step line:\n  ${lines[steps.indexOf(null)]}`);
const save = () => writeFileSync(file, `${text.slice(0, a + START.length)}\n${steps.map(format).join("\n")}${steps.length ? "\n" : ""}${text.slice(b)}`);

if (command === "list" || command === "pending") {
  if (args._.length && command !== "pending") fail(USAGE);
  for (const id of args._) if (!steps.some((s) => s.id === id)) fail(`no owner step with id ${id}`);
  const shown = command === "pending" ? steps.filter((s) => !s.done && (!args._.length || args._.includes(s.id))) : steps;
  if (command === "pending") for (const s of shown) {
    s.verified = null;
    if (!args.verify) continue;
    // verifyResult: the one plain line this step gets at the end of a --verify run.
    if (!s.verify) { s.verifyResult = "no read-only check exists for this step; the owner confirms it"; continue; }
    const v = verifyArgv(s.verify, { pairs: readOnlyPairs(repoRoot()) });
    if (v.problem) { s.verified = false; s.verifyRefused = v.problem; s.verifyResult = `not verified (the command was refused and not run: ${v.problem})`; process.stderr.write(`not run (${s.id}): ${s.verify}\n  refused: ${v.problem}\n`); continue; }
    process.stderr.write(`running (${s.id}): ${s.verify}\n`);
    const argv = v.argv.map((x) => (x === "~" || x.startsWith("~/") ? homedir() + x.slice(1) : x));
    const run = spawnSync(argv[0], argv.slice(1), { cwd: repoRoot(), stdio: "ignore", timeout: 20000, shell: false });
    s.verified = run.status === 0;
    s.verifyResult = s.verified ? "verified (the command exited 0); not marked done"
      : run.error && run.error.code === "ETIMEDOUT" ? "not verified (no answer from the command within 20 s)"
        : run.error ? `not verified (the command could not be started: ${run.error.code || run.error.message})`
          : `not verified (the command exited ${run.status === null ? `on signal ${run.signal}` : run.status})`;
  }
  if (args.json) console.log(JSON.stringify(shown, null, 2));
  else {
    for (const s of shown) console.log(`${s.done ? `done ${s.doneOn}` : s.verified ? "VERIFIED, not yet marked done" : s.verifyRefused ? "PENDING (verify refused)" : "PENDING      "}  ${s.id}${s.irreversible ? "  [IRREVERSIBLE]" : ""}${s.leadTime ? `  [lead time: ${s.leadTime}]` : ""}\n    ${s.text}${s.why ? `\n    why: ${s.why}` : ""}${s.verify ? `\n    verify: ${s.verify}` : ""}`);
    if (args.verify) for (const s of shown) console.log(`verify ${s.id}: ${s.verifyResult}`);
    console.log(`${steps.filter((s) => !s.done).length} pending of ${steps.length} owner step(s)`);
    const ready = shown.filter((s) => s.verified);
    if (ready.length) console.log(`${ready.length} of them already pass their verify command; when the owner confirms: node tools/gloop/setup.mjs done <id>`);
  }
} else if (command === "done") {
  if (args._.length !== 1) fail(USAGE);
  const date = args.date || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail("--date must be YYYY-MM-DD");
  const step = steps.find((s) => s.id === args._[0]);
  if (!step) fail(`no owner step with id ${args._[0]}; see: node tools/gloop/setup.mjs list`, 1);
  step.done = true; step.doneOn = date;
  if (args.note) step.note = args.note;
  save();
  console.log(`marked done ${date}: ${step.id}`);
} else {
  if (args._.length || !args.json) fail(USAGE);
  let s;
  try { s = JSON.parse(args.json); } catch (e) { fail(`add --json: not valid JSON: ${e.message}`); }
  if (!s.id || !/^[a-z0-9][a-z0-9-]*$/.test(s.id) || !s.text) fail("add --json: a step needs an id (lowercase, digits, '-') and text");
  if (s.verify) { const v = verifyArgv(s.verify, { pairs: readOnlyPairs(repoRoot()) }); if (v.problem) fail(`add --json: the verify command of step ${s.id} would be refused: ${v.problem}`); }
  if (steps.some((x) => x.id === s.id)) console.log(`owner step ${s.id} already listed`);
  else {
    steps.push({ id: s.id, piece: s.piece || null, done: false, text: s.text, why: s.why || null, leadTime: s.leadTime || null, irreversible: s.irreversible === true, verify: s.verify || null, doneOn: null, note: null });
    save();
    console.log(`added owner step ${s.id}`);
  }
}
