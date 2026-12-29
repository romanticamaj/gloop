#!/usr/bin/env node
// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// Which scope does this release need? Prints the scope, the reasons and the gates; runs nothing.
//   node tools/gloop/release-plan.mjs --target web|ios|android [--ref <rev>=HEAD] [--base <rev>] [--json]
// Levels (defined by the project's own gates.json, so they exist before any regression gate does):
//   full     every gate that covers this TARGET: `always`, the gates its own files select and the gates shared
//            files (backend, tools, fixtures) select, by the path rules of gates.json. A gate that only another
//            target's files select is left out: a website release does not wait for the apps' simulator gates.
//            Needed when: there is no earlier release of the target; no full green run in the last
//            `release.fullMaxAgeDays` days; a changed path is on `release.fullPaths` (project settings, dependencies,
//            the gate table, the engine); a version file changed by more than its version lines.
//   changes  the gates that gates.json selects for the paths changed since the last release, plus `always`.
//   direct   `always` plus `release.directGates`. Only when everything changed since a green commit is inert:
//            version lines, and paths whose gates.json rules select no gate (docs, ops records, release notes).
// "Level" here is the scope of a release run (full | changes | direct). It is not check.mjs's --level (fast | device | all).
// Run the gates with the command this script prints: `check.mjs --gate <the listed gates>` (`--all` only when the
// plan lists every gate), so the run never selects more than the plan lists.
// Exit: 0 printed a plan, 2 usage.
import { matchAny, parseArgs, repoRoot, today } from "./lib.mjs";
import {
  isMain, TARGETS, git, loadProject, resolveCommit, isAncestor, short, lastRelease, releaseTags,
  readStamps, greenGates, stampDate, diffFiles, selectGates, isVersionFile, versionOnly, surfaceOf, isInertFile, targetGates, trackedPaths,
  daysBetween, forTarget,
} from "./release-lib.mjs";

export function classify(f, gatesJson, rel) {
  if (isVersionFile(f.path, rel)) return versionOnly(f.diff, surfaceOf(f.path, rel)) ? { tier: "direct", why: "version line only" } : { tier: "full", why: "project settings" };
  if (matchAny(f.path, rel.fullPaths)) return { tier: "full", why: "settings, dependencies or gate machinery" };
  if (isInertFile(f, gatesJson, rel)) return { tier: "direct", why: "cannot change the build" };
  return { tier: "changes", why: "ordinary change" };
}

/**
 * Pure. in: { base:{commit,label}|null, files:[{path,diff}], directFiles:[…]|null, greenAncestor:{commit,level}|null,
 *            lastFullGreen:{commit,date}|null, today, gatesJson, rel }
 * out: { level, reasons:[…], gates:[…] }
 */
export function suggest(o) {
  const { gatesJson, rel } = o;
  const allGates = Object.keys(gatesJson?.gates || {});
  // o.full: { gates, leftOut, unknown } from targetGates; without it (no tree to read) full is every gate.
  const fullGates = o.full?.gates ?? allGates;
  const reasons = [];
  const asFull = () => {
    if (o.full?.leftOut?.length) reasons.push(`full for this target is every gate that covers it (${fullGates.length} of ${allGates.length}); left out, because only another target's files select them: ${o.full.leftOut.join(", ")}`);
    if (o.full?.unknown?.length) reasons.push(`no path rule matches ${o.full.unknown.slice(0, 3).join(", ")}${o.full.unknown.length > 3 ? ` (+${o.full.unknown.length - 3} more)` : ""}: every gate that is not another target's own is required`);
    return { level: "full", reasons, gates: fullGates, every: fullGates.length === allGates.length };
  };
  if (!o.base) {
    reasons.push("no earlier release to compare with: this is the first release");
    return asFull();
  }
  reasons.push(`compared with ${o.base.label} (${short(o.base.commit)}): ${o.files.length} file(s) changed that count for this target`);
  let full = false;
  if (!o.lastFullGreen) { reasons.push("no record of a full green run"); full = true; }
  else {
    const n = daysBetween(o.lastFullGreen.date, o.today);
    reasons.push(`last full green run: ${o.lastFullGreen.date} on ${short(o.lastFullGreen.commit)} (${n} day(s) ago)`);
    if (n > rel.fullMaxAgeDays) { reasons.push(`older than ${rel.fullMaxAgeDays} days`); full = true; }
  }
  const tiers = { full: [], direct: [], changes: [] };
  for (const f of o.files) { const c = classify(f, gatesJson, rel); tiers[c.tier].push(`${f.path} (${c.why})`); }
  if (tiers.full.length) { reasons.push(`full rule hit: ${tiers.full.slice(0, 8).join("; ")}${tiers.full.length > 8 ? `; +${tiers.full.length - 8} more` : ""}`); full = true; }
  if (full) return asFull();

  const df = o.directFiles ?? null;
  if (o.greenAncestor && df && df.every((f) => classify(f, gatesJson, rel).tier === "direct")) {
    reasons.push(`since the green commit ${short(o.greenAncestor.commit)} (${o.greenAncestor.level}) only inert files changed: ${df.map((f) => f.path).join(", ") || "(none)"}`);
    return { level: "direct", reasons, gates: [...new Set([...(gatesJson?.always || []), ...(rel.directGates || [])])] };
  }
  const sel = selectGates(gatesJson, o.files.filter((f) => classify(f, gatesJson, rel).tier !== "direct").map((f) => f.path));
  if (!tiers.changes.length) reasons.push("only inert files changed, but no green commit to compare with, so not direct");
  else reasons.push(`${tiers.changes.length} ordinary change(s); gates selected by path`);
  if (sel.all) reasons.push(`path(s) matched by no rule select every gate: ${sel.unknown.slice(0, 5).join(", ")}`);
  return { level: "changes", reasons, gates: sel.gates };
}

/** Green records: release tag notes and stamps on disk. → [{commit, date, level, src}] (ancestors of head only) */
export function greenRecords(root, head, gatesJson, target = null) {
  const all = Object.keys(gatesJson?.gates || {});
  const out = [];
  for (const t of releaseTags(root, head)) {
    if (!t.note.date) continue;
    // A tag records what ran for ITS target: "full" every gate that covers that target, "changes" the gates that
    // target's change selected. Neither says anything about another target's files, so a tag counts for its own
    // target only. A stamp that shows every gate green (below) counts for every target.
    if (["full", "changes"].includes(t.note.level) && target && t.target === target) out.push({ commit: t.commit, date: t.note.date, level: t.note.level, src: t.tag });
  }
  for (const s of readStamps(root)) {
    const c = s.head && resolveCommit(root, s.head);
    if (!c || !isAncestor(root, c, head)) continue;
    if (git(root, ["rev-parse", `${c}^{tree}`], { allowFail: true }) !== s.tree) continue;   // a stamp of uncommitted files vouches for no commit
    // Only a stamp that shows every gate green is a green record. A partial stamp does not say that the gates
    // that commit needed were the ones that ran; a release tag does (it is written after release-check passed).
    // The head's own stamp is left out so the level describes the change; release-check accepts that stamp anyway.
    if (c === head) continue;
    const ok = new Set(greenGates(s));
    if (!all.length || !all.every((g) => ok.has(g))) continue;
    out.push({ commit: c, date: stampDate(s) || "1970-01-01", level: "full", src: "stamp" });
  }
  return out;
}

export function planFromGit(root, { target, ref = "HEAD", base = null, now = today() } = {}) {
  const { gates: gatesJson, rel, branches } = loadProject(root);
  if (!gatesJson) throw new Error("gates.json not found: install piece `core` with the gloop skill");
  const head = resolveCommit(root, ref);
  if (!head) throw new Error(`cannot resolve ${ref}`);
  let b = null;
  if (base) {
    const c = resolveCommit(root, base);
    if (!c) throw new Error(`cannot resolve --base ${base}`);
    b = { commit: c, label: base, kind: "given" };
  } else b = lastRelease(root, target, head, branches, rel.remote);
  const green = greenRecords(root, head, gatesJson, target);
  let greenAncestor = null;
  for (const g of green) if (!greenAncestor || isAncestor(root, greenAncestor.commit, g.commit)) greenAncestor = g;
  const lastFullGreen = green.filter((g) => g.level === "full").sort((x, y) => x.date.localeCompare(y.date)).at(-1) ?? null;
  const mine = (fs) => (fs ? fs.filter((f) => forTarget(f.path, target, rel)) : fs);
  const files = b ? mine(diffFiles(root, b.commit, head, rel) ?? []) : [];
  const directFiles = greenAncestor ? mine(diffFiles(root, greenAncestor.commit, head, rel)) : null;
  const s = suggest({ base: b, files, directFiles, greenAncestor, lastFullGreen, today: now, gatesJson, rel, full: targetGates(gatesJson, trackedPaths(root, head), target, rel) });
  // A gate with a `when` probe (a real device that may not be attached) is not required for a release. It is
  // listed apart: release-check asks the stamp whether its newest run was red.
  const probed = (g) => Boolean(gatesJson?.gates?.[g]?.when);
  return { target, head, base: b, ...s, gates: s.gates.filter((g) => !probed(g)), probed: s.gates.filter(probed), files: files.map((f) => f.path) };
}

/** The command that runs exactly the gates the plan lists (never `--changed`, which would select by every changed
 *  path and pull in another target's gates). */
export function runCommand(plan) {
  if (plan.level === "full" && plan.every !== false) return "node tools/gloop/check.mjs --all";
  return plan.gates.length ? `node tools/gloop/check.mjs --gate ${plan.gates.join(" ")}` : "(no gate to run; the earlier green run is carried forward)";
}

export function render(plan) {
  const out = [`Release plan for ${plan.target} at ${short(plan.head)}: scope ${plan.level}`];
  for (const r of plan.reasons) out.push(`  - ${r}`);
  out.push(`Gates required (${plan.gates.length}): ${plan.gates.join(", ") || "(none)"}`);
  if (plan.probed?.length) out.push(`Not required, run when what they test on is there (${plan.probed.length}): ${plan.probed.join(", ")}; a red run of one stops the release`);
  out.push(`Run: ${runCommand(plan)}`);
  out.push("Then: node tools/gloop/release-check.mjs --target " + plan.target);
  return out.join("\n");
}

const USAGE = "usage: release-plan.mjs --target web|ios|android [--ref <rev>] [--base <rev>] [--json]";
function main(argv) {
  const o = parseArgs(argv, { "--target": "value", "--ref": "value", "--base": "value", "--json": "bool" }, USAGE);
  if (o._.length || !TARGETS.includes(o.target)) { console.error(USAGE); return 2; }
  const plan = planFromGit(repoRoot(), { target: o.target, ref: o.ref || "HEAD", base: o.base });
  console.log(o.json ? JSON.stringify(plan, null, 2) : render(plan));
  return 0;
}

if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`release-plan: ${e.message}`); process.exit(1); }
}
