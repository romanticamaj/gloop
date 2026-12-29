#!/usr/bin/env node
// gloop-engine
// For shell scripts that change something outside this machine: was this script started by go.mjs for exactly
// this command line? The same check engine .mjs scripts import as verifyGo from lib.mjs.
//   node tools/gloop/verify-go.mjs <script-basename> [the script's own arguments…]
// In a shell script, before the first thing that changes anything and before any `cd`:
//   node "$(dirname "${0}")/verify-go.mjs" "$(basename "${0}")" "${@}" || exit 3
// Exit: 0 go.mjs started this command · 3 it did not (the reason and the command to use are on stderr) · 2 usage.
// This stops a script from running by mistake. It is not a boundary: the log is a file an agent can write.
import { fail, repoRoot, verifyGo } from "./lib.mjs";

const [script, ...args] = process.argv.slice(2);
if (!script || script.includes("/")) fail("usage: node tools/gloop/verify-go.mjs <script-basename> [arguments…]");
const go = verifyGo(repoRoot(), { script, args });
if (go.ok) process.exit(0);
process.stderr.write(`${script}: NOT RUN (${go.why}).\nThis changes something outside this machine and needs the owner's go:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "<action>" -- ${/\.sh$/.test(script) ? "bash" : "node"} tools/gloop/${script} ${args.join(" ")}\n`);
process.exit(3);
