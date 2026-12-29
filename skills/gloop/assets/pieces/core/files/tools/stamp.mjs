#!/usr/bin/env node
// gloop-engine
// Answers "was exactly this tree checked?". check.mjs writes .gloop/stamps/<tree>.json in the main checkout.
//   node tools/gloop/stamp.mjs verify                       the files on disk, every gate in gates.json
//   node tools/gloop/stamp.mjs verify --ref <rev>           the tree of a commit
//   node tools/gloop/stamp.mjs verify --need <gate>…        only these gates are required; separate them with
//                                                              spaces or commas (--need meta commits  ·  --need meta,commits)
//   node tools/gloop/stamp.mjs verify --plan-base <ref>     the gates the change since <ref> selects (measured
//                                                              from where this commit left <ref>)
//   node tools/gloop/stamp.mjs tree [--ref <rev>]           print the tree hash
// A stamp for another tree counts only when every path that differs is covered by path rules that select no
// gate (docs/**, ops/**), so a go-log entry or a doc edit does not void a check.
// A gate with a `when` probe (it tests on something that may not be attached) is needed only when --need names
// it, or when the stamp says it ran on this tree and was red: on a machine without that thing it cannot run,
// and a red run of it is not undone by taking the thing away.
// Exit: 0 covered · 1 not covered · 2 usage error.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { changeBase, fail, git, loadGates, mainRoot, parseArgs, planGates, repoRoot, selectsNoGates, treeHash, treeOfRef, tryGit } from "./lib.mjs";

const USAGE = "usage: node tools/gloop/stamp.mjs verify [--ref <rev>] [--need <gate>… | --plan-base <ref>] [--json]\n       node tools/gloop/stamp.mjs tree [--ref <rev>]";
const args = parseArgs(process.argv.slice(2), { "--ref": "value", "--need": "list", "--plan-base": "value", "--json": "bool" }, USAGE);
const [command, ...extra] = args._;
if (!["verify", "tree"].includes(command) || extra.length) fail(USAGE);
if (args.need && args.planBase) fail(`use --need or --plan-base, not both\n${USAGE}`);

const root = repoRoot();
const isCommit = (ref) => tryGit(["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd: root }).ok;
if (args.ref && !isCommit(args.ref)) fail(`--ref ${args.ref} is not a commit`);
const tree = args.ref ? treeOfRef(root, args.ref) : treeHash(root);
if (command === "tree") { console.log(tree); process.exit(0); }

const doc = loadGates(root);
let need;
let probed = [];   // gates with a `when` probe that the request covers: needed only where a stamp says they were red
if (args.need) {
  args.need = [...new Set(args.need.flatMap((g) => g.split(",")).map((g) => g.trim()).filter(Boolean))];
  for (const g of args.need) if (!doc.gates[g]) fail(`gate ${g} is not defined in gates.json`);
  need = args.need;
} else if (args.planBase) {
  if (!isCommit(args.planBase)) fail(`--plan-base ${args.planBase} is not a commit`);
  // Measured from where this commit left <ref>, as check.mjs --changed --base does.
  const from = changeBase(root, args.planBase, args.ref || "HEAD");
  const changed = git(["diff", "--name-only", "--no-renames", `${from}^{tree}`, tree], { cwd: root }).split("\n").filter(Boolean);
  const planned = planGates(doc, changed).gates.map((g) => g.name);
  need = planned.filter((g) => !doc.gates[g].when);
  probed = planned.filter((g) => doc.gates[g].when);
} else { need = Object.keys(doc.gates).filter((g) => !doc.gates[g].when); probed = Object.keys(doc.gates).filter((g) => doc.gates[g].when); }

const dir = join(mainRoot(root), ".gloop", "stamps");
const read = (file) => { try { return JSON.parse(readFileSync(join(dir, file), "utf8")); } catch { return null; } };
// A gate marked last (gates.json) judges the other gates of its run, so its green counts only for the runs it
// saw: each other needed gate must be in its `judged` list with the time that gate's entry has now.
const unjudged = (stamp, g) => (doc.gates[g].last === true
  ? need.filter((n) => n !== g && doc.gates[n].last !== true && stamp.gates[n] && stamp.gates[n].ok === true && !((stamp.gates[g].judged || {})[n] === stamp.gates[n].at))
  : []);
const wasRed = (stamp) => probed.filter((g) => stamp && stamp.gates && stamp.gates[g] && stamp.gates[g].ok === false);
const covers = (stamp) => [...need, ...wasRed(stamp)].filter((g) => !(stamp && stamp.gates && stamp.gates[g] && stamp.gates[g].ok === true && !unjudged(stamp, g).length));

let used = null;
let missing = need;
const exact = existsSync(join(dir, `${tree}.json`)) ? read(`${tree}.json`) : null;
let apart = [];
if (exact && exact.tree === tree) {
  used = { tree, carried: false }; missing = covers(exact);
  apart = missing.filter((g) => exact.gates && exact.gates[g] && exact.gates[g].ok === true).map((g) => ({ gate: g, notJudged: unjudged(exact, g) }));
}
if (missing.length && existsSync(dir)) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== `${tree}.json`)) {
    const stamp = read(file);
    if (!stamp || !stamp.tree || covers(stamp).length) continue;
    const diff = tryGit(["diff", "--name-only", "--no-renames", stamp.tree, tree], { cwd: root });
    if (!diff.ok) continue;
    const paths = diff.out.split("\n").filter(Boolean);
    if (paths.length && selectsNoGates(doc, paths)) { used = { tree: stamp.tree, carried: true, differs: paths }; missing = []; apart = []; break; }
  }
}

const ok = missing.length === 0;
// What to run: a gate that judges others gives its verdict over the gates of one run, so all that are needed
// run in one check.
const rerun = apart.length ? need : missing;
const apartNote = apart.map((a) => `\n${a.gate} was green, but it did not judge this run of ${a.notJudged.join(", ")}: it runs last and judges the gates of its own run, so the needed gates run in one check.`).join("");
if (args.json) console.log(JSON.stringify({ ok, tree, need, missing, ...(apart.length ? { notJudged: Object.fromEntries(apart.map((a) => [a.gate, a.notJudged])) } : {}), stamp: used }, null, 2));
else if (ok) console.log(`stamp OK · tree ${tree.slice(0, 12)} · gates: ${need.join(", ") || "(none needed)"}${used && used.carried ? ` · carried from tree ${used.tree.slice(0, 12)} (only gate-free paths differ: ${used.differs.join(", ")})` : ""}`);
else console.log(`no stamp covers tree ${tree.slice(0, 12)} · missing: ${missing.join(", ")}${apartNote}\nrun: node tools/gloop/check.mjs --gate ${rerun.join(" ")}`);
process.exit(ok ? 0 : 1);
