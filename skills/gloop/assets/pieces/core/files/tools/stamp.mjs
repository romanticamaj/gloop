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
if (args.need) {
  args.need = [...new Set(args.need.flatMap((g) => g.split(",")).map((g) => g.trim()).filter(Boolean))];
  for (const g of args.need) if (!doc.gates[g]) fail(`gate ${g} is not defined in gates.json`);
  need = args.need;
} else if (args.planBase) {
  if (!isCommit(args.planBase)) fail(`--plan-base ${args.planBase} is not a commit`);
  // Measured from where this commit left <ref>, as check.mjs --changed --base does.
  const from = changeBase(root, args.planBase, args.ref || "HEAD");
  const changed = git(["diff", "--name-only", "--no-renames", `${from}^{tree}`, tree], { cwd: root }).split("\n").filter(Boolean);
  need = planGates(doc, changed).gates.map((g) => g.name);
} else need = Object.keys(doc.gates);

const dir = join(mainRoot(root), ".gloop", "stamps");
const read = (file) => { try { return JSON.parse(readFileSync(join(dir, file), "utf8")); } catch { return null; } };
const covers = (stamp) => need.filter((g) => !(stamp && stamp.gates && stamp.gates[g] && stamp.gates[g].ok === true));

let used = null;
let missing = need;
const exact = existsSync(join(dir, `${tree}.json`)) ? read(`${tree}.json`) : null;
if (exact && exact.tree === tree) { used = { tree, carried: false }; missing = covers(exact); }
if (missing.length && existsSync(dir)) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== `${tree}.json`)) {
    const stamp = read(file);
    if (!stamp || !stamp.tree || covers(stamp).length) continue;
    const diff = tryGit(["diff", "--name-only", "--no-renames", stamp.tree, tree], { cwd: root });
    if (!diff.ok) continue;
    const paths = diff.out.split("\n").filter(Boolean);
    if (paths.length && selectsNoGates(doc, paths)) { used = { tree: stamp.tree, carried: true, differs: paths }; missing = []; break; }
  }
}

const ok = missing.length === 0;
if (args.json) console.log(JSON.stringify({ ok, tree, need, missing, stamp: used }, null, 2));
else if (ok) console.log(`stamp OK · tree ${tree.slice(0, 12)} · gates: ${need.join(", ") || "(none needed)"}${used && used.carried ? ` · carried from tree ${used.tree.slice(0, 12)} (only gate-free paths differ: ${used.differs.join(", ")})` : ""}`);
else console.log(`no stamp covers tree ${tree.slice(0, 12)} · missing: ${missing.join(", ")}\nrun: node tools/gloop/check.mjs --gate ${missing.join(" ")}`);
process.exit(ok ? 0 : 1);
