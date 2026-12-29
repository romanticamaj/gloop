#!/usr/bin/env node
// gloop-engine
// Prints one value so a bash script never hard-codes a port, a device name or an id.
//   node tools/gloop/conf.mjs get <key>            from gloop.config.json (dots reach into objects: branches.integration)
//   node tools/gloop/conf.mjs get --local <key>    from gloop.local.json in the main checkout
//   node tools/gloop/conf.mjs final <key>          like get, but exit 1 while the value is still the placeholder the
//                                                     installer wrote (an owner step's verify uses this). Change it with
//                                                     the installer: gloop.mjs set <key>=<value>
// Exit: 0 value printed · 1 the key is missing or empty (the message names it) · 2 usage error.
// A missing key is an error, never an empty string: a gate that cannot find its device must go red, not run
// against the default one.
import { fail, loadConfig, loadLocal, parseArgs, placeholderKeys, repoRoot } from "./lib.mjs";

const USAGE = "usage: node tools/gloop/conf.mjs get [--local] <key> | final <key>";
const args = parseArgs(process.argv.slice(2), { "--local": "bool" }, USAGE);
if (args._.length !== 2 || !["get", "final"].includes(args._[0]) || (args._[0] === "final" && args.local)) fail(USAGE);
const root = repoRoot();
const file = args.local ? "gloop.local.json" : "gloop.config.json";
let value = args.local ? loadLocal(root) : loadConfig(root);
for (const part of args._[1].split(".")) value = value !== null && typeof value === "object" ? value[part] : undefined;
if (value === undefined || value === null || value === "") fail(`${file} has no value for ${args._[1]}${args.local ? ". Run: node tools/gloop/doctor.mjs (add --allocate for ports and device names)" : ""}`, 1);
if (args._[0] === "final" && placeholderKeys(loadConfig(root)).includes(args._[1])) fail(`${args._[1]} is still the placeholder (${String(value)}). When the owner has chosen the real value: node <gloop skill>/scripts/gloop.mjs set ${args._[1]}=<value>`, 1);
console.log(typeof value === "object" ? JSON.stringify(value) : String(value));
