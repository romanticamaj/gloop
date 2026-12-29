#!/usr/bin/env node
// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// The last check before anything is released. Red means: do not release. Read the exit code, never pipe it.
//   node tools/gloop/release-check.mjs --target web|ios|android [--ref <rev>=HEAD] [--base <rev>] [--hotfix] [--json]
// Exit 0 only when all of these hold:
//   remote        the release remote (release.remote, default origin) exists. A release from a repository that
//                 lives on one machine is refused.
//   integration   the ref is on the integration branch AS PUSHED (the remote-tracking ref; run `git fetch` first).
//                 With --hotfix: the ref descends from the pushed production branch instead.
//   pushed        the ref is contained in a branch of the remote (a hotfix branch is pushed before it is released).
//   not-released  the ref is not already in the last release.
//   clean         the working tree has no uncommitted or untracked files (read from `git status -z`, so a renamed,
//                 quoted or oddly named file cannot hide). Files whose gates.json rules select no gate are ignored.
//   local-tree    the checkout is the tree being released (ledger and gate table are read from disk).
//   stamp         a stamp for exactly this tree covers every gate release-plan requires.
//   ledger        deployed backend equals the repo, when piece `ledger` is installed.
//   fix-tests     every `fix` commit since the last release touches a test, or carries `No-Test-Reason: <why>`,
//                 or is covered by a later test commit with `Covers-Fix: <sha>` (the rule is core's, shared with
//                 commit-check.mjs).
//   identifier    (ios, android) the bundle id / package name is the owner's choice, not the installer's placeholder.
// Exit: 0 may release · 1 blocked · 2 usage.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, repoRoot, isInertPath, untestedFixes, placeholderKeys } from "./lib.mjs";
import { isMain, TARGETS, loadProject, git, resolveCommit, treeOf, isAncestor, short, lines, commitsBetween } from "./release-lib.mjs";
import { planFromGit, runCommand } from "./release-plan.mjs";

const USAGE = "usage: release-check.mjs --target web|ios|android [--ref <rev>] [--base <rev>] [--hotfix] [--json]";
export const IDENTIFIER_KEYS = { ios: "bundleId", android: "androidPackage" };

/** Pure: `git status --porcelain=v1 -z --no-renames` output → paths. Records are NUL-separated "XY <path>". */
export function parseStatusZ(text) {
  return String(text || "").split("\0").filter((r) => r.length > 3).map((r) => r.slice(3));
}

/** Pure: facts → { ok, checks:[{id, ok, detail, fix}] } */
export function evaluate(f) {
  const checks = [];
  const add = (id, ok, detail, fix = null) => checks.push({ id, ok, detail, fix: ok ? null : fix });

  add("remote", f.remoteExists === true,
    f.remoteExists ? `remote ${f.remote} exists` : `this repository has no remote named ${f.remote}: nothing here is pushed anywhere`,
    "owner step `git-remote`: create the repository, add it as the remote, push the integration branch");
  if (f.hotfix) {
    add("integration", f.onProduction === true,
      f.onProduction ? `hotfix: ${short(f.head)} descends from ${f.productionRef}` : `hotfix: ${short(f.head)} does not descend from ${f.productionRef || "the pushed production branch"}`,
      "branch the hotfix from the production branch head");
  } else {
    add("integration", f.onIntegration === true,
      f.onIntegration ? `${short(f.head)} is on ${f.integrationRef}` : `${short(f.head)} is not on ${f.integrationRef || "the pushed integration branch"}`,
      "land it on the integration branch and push (then `git fetch`); a commit that exists only on this machine is not released");
  }
  add("pushed", f.pushed === true,
    f.pushed ? `${short(f.head)} is on the remote` : `${short(f.head)} is in no branch of ${f.remote}: it exists only on this machine`,
    "push the branch that holds it, then `git fetch`");
  add("not-released", !f.alreadyReleased,
    f.alreadyReleased ? `${short(f.head)} is already in ${f.baseLabel}: nothing to release` : f.baseLabel ? `${f.commitCount} commit(s) since ${f.baseLabel}` : "first release",
    "name a newer commit on the integration branch");
  add("clean", f.dirty.length === 0,
    f.dirty.length ? `${f.dirty.length} uncommitted or untracked file(s): ${f.dirty.slice(0, 5).join(", ")}`
      : `working tree clean${f.dirtyGateFree?.length ? ` (ignoring ${f.dirtyGateFree.length} gate-free file(s) such as ${f.dirtyGateFree[0]})` : ""}`,
    "commit or remove them, then run the gates again");
  add("local-tree", f.localTree === f.tree,
    f.localTree === f.tree ? "checkout is the tree being released" : `checkout tree ${short(f.localTree)} is not the tree being released ${short(f.tree)}`,
    "check out the ref being released; the ledger and gate table are read from disk");
  if (f.stamp.error) add("stamp", false, f.stamp.error, "install piece `core` with the gloop skill");
  else add("stamp", f.stamp.ok === true,
    f.stamp.ok ? `stamp covers scope ${f.level}: ${f.need.join(", ") || "(no gate required)"}${f.stamp.carried ? " (carried over gate-free paths)" : ""}`
      : `no stamp for tree ${short(f.tree)} covers scope ${f.level}; missing: ${(f.stamp.missing || f.need).join(", ")}`,
    `run: ${f.runCommand}`);
  if (!f.ledger.installed) add("ledger", true, "piece `ledger` not installed: nothing deployed is tracked yet");
  else add("ledger", f.ledger.ok === true,
    f.ledger.ok ? "deployed backend equals the repo" : `deployed backend differs from the repo: ${f.ledger.detail || "see ledger check"}`,
    "deploy what is pending (gloop-ship, backend deploy) and record it in the ledger, then commit the ledger. Recording without deploying makes this line lie");
  add("fix-tests", f.untested.length === 0,
    f.untested.length ? f.untested.map((c) => `${short(c.sha)} ${c.subject}`).join("; ") : "every fix commit touches a test or says why not",
    "add a test that was red before the fix (a new commit with `Covers-Fix: <sha>` if the fix is already pushed), or the trailer `No-Test-Reason: <why>`");
  if (IDENTIFIER_KEYS[f.target]) {
    const key = IDENTIFIER_KEYS[f.target];
    const placeholder = (f.placeholders || []).includes(key);
    add("identifier", !placeholder,
      placeholder ? `${key} is still the installer's placeholder (${f.identifier || "?"}): the first upload would make it permanent` : `${key} is ${f.identifier || "set"}`,
      `the owner chooses the real id, then: node <gloop skill>/scripts/gloop.mjs set ${key}=<id>`);
  }
  return { ok: checks.every((c) => c.ok), checks };
}

export function collect(root, { target, ref = "HEAD", base = null, hotfix = false } = {}) {
  const { config, gates: gatesJson, rel, branches } = loadProject(root);
  const plan = planFromGit(root, { target, ref, base });
  const head = plan.head, tree = treeOf(root, head);

  const remote = rel.remote;
  const remoteExists = lines(git(root, ["remote"], { allowFail: true })).includes(remote);
  // Only the remote-tracking refs count: a local branch says nothing about what is pushed.
  const tracking = (branch) => (remoteExists && resolveCommit(root, `refs/remotes/${remote}/${branch}`) ? `${remote}/${branch}` : null);
  const integrationRef = tracking(branches.integration);
  const productionRef = tracking(branches.production);
  const pushed = remoteExists && lines(git(root, ["branch", "-r", "--contains", head, "--list", `${remote}/*`], { allowFail: true })).length > 0;

  const baseCommit = plan.base?.commit ?? null;
  const commits = commitsBetween(root, baseCommit, head);

  // stamp: the contract is stamp.mjs verify; this script does not re-implement it
  let stamp;
  const stampScript = join(root, "tools", "gloop", "stamp.mjs");
  if (!existsSync(stampScript)) stamp = { error: "tools/gloop/stamp.mjs is missing" };
  else if (!plan.gates.length && !plan.probed?.length) stamp = { ok: true, missing: [] };
  else {
    const r = spawnSync(process.execPath, [stampScript, "verify", "--ref", head, "--json", "--need", ...plan.gates, ...(plan.probed?.length ? ["--when-ran", ...plan.probed] : [])], { cwd: root, encoding: "utf8" });
    try { const j = JSON.parse(r.stdout); stamp = { ok: r.status === 0 && j.ok === true, missing: j.missing || [], carried: !!(j.stamp && j.stamp.carried) }; }
    catch { stamp = { ok: false, missing: plan.gates, detail: (r.stderr || r.stdout || "").trim().split("\n").at(-1) }; }
  }

  let ledger = { installed: false };
  if (existsSync(join(root, "tools", "gloop", "ledger.mjs"))) {
    // Always this script with this argument: what the check runs is never taken from the project's config.
    const r = spawnSync(process.execPath, [join(root, "tools", "gloop", "ledger.mjs"), "--check"], { cwd: root, encoding: "utf8" });
    const out = lines(`${r.stdout || ""}\n${r.stderr || ""}`);
    ledger = { installed: true, ok: r.status === 0, detail: out.slice(-6).join(" | ").slice(0, 400) };
  }

  // NUL records and no rename pairing: every path that differs is listed under its own name. A failing or
  // unreadable status is "dirty", never "clean".
  const st = spawnSync("git", ["-c", "core.quotepath=off", "-C", root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const dirtyAll = st.status === 0 ? parseStatusZ(st.stdout) : ["(git status failed: the working tree could not be read)"];
  const gateFree = (p) => isInertPath(gatesJson, p);
  const { level, gates: need } = plan;
  const idKey = IDENTIFIER_KEYS[target];
  return {
    target, hotfix, head, tree, level, need, plan,
    runCommand: runCommand(plan),
    remote, remoteExists, pushed,
    integrationRef, onIntegration: !!integrationRef && isAncestor(root, head, integrationRef),
    productionRef, onProduction: !!productionRef && isAncestor(root, resolveCommit(root, productionRef), head) && resolveCommit(root, productionRef) !== head,
    baseLabel: plan.base?.label ?? null, baseCommit, commitCount: commits.length,
    alreadyReleased: !!baseCommit && isAncestor(root, head, baseCommit),
    // a go-log line or a doc edit made during the release (paths whose rules select no gate) does not block
    dirty: dirtyAll.filter((p) => !gateFree(p)), dirtyGateFree: dirtyAll.filter(gateFree),
    localTree: treeOf(root, "HEAD"),
    stamp, ledger, commits,
    untested: untestedFixes(commits, { testPatterns: rel.testPaths, inert: (p) => isInertPath(gatesJson, p) }),
    placeholders: placeholderKeys(config), identifier: idKey ? config[idKey] ?? null : null,
  };
}

export function render(facts, result) {
  const out = [`release-check ${facts.target}${facts.hotfix ? " (hotfix)" : ""} · ${short(facts.head)} · tree ${short(facts.tree)} · scope ${facts.level}`];
  for (const c of result.checks) {
    out.push(`  ${c.ok ? "ok     " : "BLOCKED"} ${c.id}: ${c.detail}`);
    if (!c.ok && c.fix) out.push(`          → ${c.fix}`);
  }
  out.push(result.ok ? "RESULT: may release (this speaks for the tree only; it is not the summary's verdict and not the owner's go)" : "RESULT: blocked, do not release");
  return out.join("\n");
}

function main(argv) {
  const o = parseArgs(argv, { "--target": "value", "--ref": "value", "--base": "value", "--hotfix": "bool", "--json": "bool" }, USAGE);
  if (o._.length || !TARGETS.includes(o.target)) { console.error(USAGE); return 2; }
  const facts = collect(repoRoot(), { target: o.target, ref: o.ref || "HEAD", base: o.base, hotfix: o.hotfix });
  const result = evaluate(facts);
  if (o.json) console.log(JSON.stringify({ ok: result.ok, target: facts.target, head: facts.head, tree: facts.tree, level: facts.level, need: facts.need, checks: result.checks }, null, 2));
  else console.log(render(facts, result));
  return result.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`release-check: ${e.message}`); process.exit(1); }
}
