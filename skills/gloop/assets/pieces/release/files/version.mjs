#!/usr/bin/env node
// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// Version numbers across the installed surfaces, and the release tag.
//   node tools/gloop/version.mjs show [--ref <rev>] [--json]
//   node tools/gloop/version.mjs bump <x.y.z> | --minor | --patch    marketing version, same on every surface, upward only
//   node tools/gloop/version.mjs bump --build                        Android versionCode + 1 (nothing else)
//   node tools/gloop/version.mjs tag --target web|ios|android --gates full|changes|direct|none
//        [--ref <rev>=HEAD] [--base <rev>] [--build <n>] [--note "<text>"]
//        "full" is written only when the stamp for that tree shows every gate that covers the target; "changes" only when it shows every
//        gate the release plan for that commit and target needs (--base names the previous release when the
//        production branch has already moved to this commit).
// Policy: test builds only raise the build number; the marketing version moves when a store release is planned.
// The iOS build number is not in the repo: the upload lane takes the store's latest for the version + 1.
// A website whose package.json has no "version" is tagged by date: ship/web/<YYYY.MM.DD>-<commit>.
// The tag is ship/<target>/<version>[-<build>], annotated with which gates the stamp for that tree shows green.
// release-plan reads the annotation as the green record for the next release. An existing tag is never moved.
// Files are edited, never committed: commit the bump yourself (`release: x.y.z`).
// Exit: 0 done · 1 refused · 2 usage.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, repoRoot, today } from "./lib.mjs";
import { planFromGit } from "./release-plan.mjs";
import {
  isMain, TARGETS, UsageError, loadProject, git, resolveCommit, treeOf, short, readVersions, cmpVersion,
  VERSION_PATTERNS, tagName, readStamps, greenGates, dateVersion, targetGates, trackedPaths,
} from "./release-lib.mjs";

const USAGE = `usage: version.mjs show [--ref <rev>] [--json]
       version.mjs bump <x.y.z> | --minor | --patch | --build
       version.mjs tag --target web|ios|android --gates full|changes|direct|none [--ref <rev>] [--base <rev>] [--build <n>] [--note "<text>"]`;

/** Pure: next marketing version. */
export function nextVersion(current, how) {
  const [a, b, c] = current.split(".").map(Number);
  if (how === "minor") return `${a}.${b + 1}.0`;
  if (how === "patch") return `${a}.${b}.${c + 1}`;
  if (!/^\d+\.\d+\.\d+$/.test(how)) throw new UsageError(`version must look like x.y.z: ${how}`);
  if (cmpVersion(how, current) <= 0) throw new Error(`new version ${how} must be greater than the current ${current}`);
  return how;
}
/** Pure: replace the version (and optionally build) in one file's text. */
export function rewrite(surface, text, { version = null, build = null }) {
  const p = VERSION_PATTERNS[surface];
  let out = text;
  if (version !== null) out = out.replace(p.version, `$1${version}$3`);
  if (build !== null && p.build) out = out.replace(p.build, `$1${build}$3`);
  return out;
}
/** Pure: the annotation of a release tag. */
export function tagMessage({ target, version, build, gates, green, date, note }) {
  const L = [`${target} ${version}${build != null ? ` (build ${build})` : ""}`, ""];
  if (gates === "full" || gates === "changes") L.push(`gates: ${gates} green ${date}`);
  else L.push(`gates: ${gates}`);
  if (green.length) L.push(`green: ${green.join(" ")}`);
  if (note) L.push("", note);
  return L.join("\n");
}

function show(root, o) {
  const { rel } = loadProject(root);
  const v = readVersions(root, rel, o.ref || null);
  if (o.json) { console.log(JSON.stringify(v, null, 2)); return 0; }
  if (!Object.keys(v).length) { console.log("no version file found (release.versionFiles in gloop.config.json)"); return 1; }
  for (const [s, x] of Object.entries(v)) console.log(`${s.padEnd(8)} ${x.version}${x.build !== null ? ` (build ${x.build})` : ""}  ${x.file}`);
  const set = new Set(["ios", "android"].filter((k) => v[k]).map((k) => v[k].version));
  if (set.size > 1) console.log("WARNING: the app surfaces disagree on the marketing version");
  return 0;
}

function bump(root, o) {
  const { rel } = loadProject(root);
  const v = readVersions(root, rel);
  const how = [o.minor && "minor", o.patch && "patch", o.build && "build", o._[1]].filter(Boolean);
  if (how.length !== 1 || o._.length > 2) throw new UsageError("bump takes exactly one of <x.y.z>, --minor, --patch, --build");
  if (how[0] === "build") {
    const a = v.android;
    if (!a || a.build === null) { console.error("no Android versionCode found; the iOS build number is decided by the upload lane"); return 1; }
    const f = join(root, a.file);
    writeFileSync(f, rewrite("android", readFileSync(f, "utf8"), { build: a.build + 1 }));
    console.log(`android versionCode ${a.build} → ${a.build + 1} (${a.file}); the marketing version is unchanged`);
    return 0;
  }
  const apps = ["ios", "android"].filter((s) => v[s]);
  const surfaces = apps.length ? apps : Object.keys(v);
  if (!surfaces.length) { console.error("no version file found (release.versionFiles in gloop.config.json)"); return 1; }
  const current = surfaces.map((s) => v[s].version).sort(cmpVersion).at(-1);
  if (new Set(surfaces.map((s) => v[s].version)).size > 1) console.error(`note: surfaces disagree (${surfaces.map((s) => `${s} ${v[s].version}`).join(", ")}); all are set to the new version`);
  const next = nextVersion(current, how[0]);
  for (const s of surfaces) {
    const f = join(root, v[s].file);
    writeFileSync(f, rewrite(s, readFileSync(f, "utf8"), { version: next }));
  }
  console.log(`version ${current} → ${next} (${surfaces.map((s) => v[s].file).join(", ")})`);
  console.log("not committed: review the diff and commit it as `release: " + next + "`");
  return 0;
}

function tag(root, o) {
  if (!TARGETS.includes(o.target)) throw new UsageError("tag needs --target web|ios|android");
  if (!["full", "changes", "direct", "none"].includes(o.gates)) throw new UsageError("tag needs --gates full|changes|direct|none");
  const { rel, gates: gatesJson } = loadProject(root);
  const commit = resolveCommit(root, o.ref || "HEAD");
  if (!commit) { console.error(`cannot resolve ${o.ref}`); return 1; }
  let v = readVersions(root, rel, commit)[o.target];
  if (!v && o.target === "web" && git(root, ["cat-file", "-e", `${commit}:${rel.versionFiles.web}`], { allowFail: true }) !== null) v = { version: dateVersion(today()), build: null };
  if (!v) { console.error(`no version for ${o.target} at ${short(commit)} (${rel.versionFiles[o.target]})`); return 1; }
  let build = o.build ?? v.build;
  if (o.target === "ios" && build == null) { console.error("ios: pass --build <n>, the build number the upload lane printed"); return 1; }
  if (o.target === "web" && build == null) build = short(commit);
  if (build != null && !/^[\w.]+$/.test(String(build))) throw new UsageError(`--build must be letters, digits, dots: ${build}`);
  const name = tagName(o.target, v.version, build);
  if (resolveCommit(root, `refs/tags/${name}`)) { console.error(`tag ${name} already exists (${short(resolveCommit(root, `refs/tags/${name}`))}); it is not moved`); return 1; }

  // what the stamp for exactly this tree shows green
  const tree = treeOf(root, commit);
  const green = [...new Set(readStamps(root).filter((s) => s.tree === tree).flatMap(greenGates))];
  // A gate with a `when` probe (a real device) is not needed for the claim, but a red run of one contradicts it:
  // the same rule as release-check, asked of stamp.mjs.
  const probedOf = (names) => names.filter((g) => gatesJson.gates[g]?.when);
  const redProbed = (names) => {
    if (!names.length) return [];
    const r = spawnSync(process.execPath, [join(root, "tools", "gloop", "stamp.mjs"), "verify", "--ref", commit, "--json", "--when-ran", ...names], { cwd: root, encoding: "utf8" });
    try { return JSON.parse(r.stdout).missing || []; } catch { return names; }
  };
  if (o.gates === "full") {
    // full for a target = every gate that covers it (release-plan's rule), read from the tree being tagged
    const red = redProbed(probedOf(targetGates(gatesJson, trackedPaths(root, commit), o.target, rel).gates));
    if (red.length) { console.error(`cannot record "full green" for ${o.target}: ${red.join(", ")} ran on this tree and was red`); return 1; }
    const missing = targetGates(gatesJson, trackedPaths(root, commit), o.target, rel).gates.filter((g) => !gatesJson.gates[g]?.when && !green.includes(g));
    if (missing.length) { console.error(`cannot record "full green" for ${o.target}: the stamp for tree ${short(tree)} lacks ${missing.join(", ")}`); return 1; }
  }
  if (o.gates === "changes") {
    // "changes green" is a claim that the gates this release needed were green: recompute the plan and compare.
    let plan;
    try { plan = planFromGit(root, { target: o.target, ref: commit, base: o.base || null }); }
    catch (e) { console.error(`cannot record "changes green": ${e.message}`); return 1; }
    if (plan.base && plan.base.commit === commit) {
      console.error(`cannot record "changes green": ${plan.base.label} already points at ${short(commit)}, so the plan of this release cannot be recomputed. Pass --base <the previous release commit>.`);
      return 1;
    }
    const red = redProbed(plan.probed || []);
    if (red.length) { console.error(`cannot record "changes green": ${red.join(", ")} ran on this tree and was red`); return 1; }
    const missing = plan.gates.filter((g) => !green.includes(g));
    if (missing.length) { console.error(`cannot record "changes green": the plan for ${o.target} at ${short(commit)} (level ${plan.level}) needs ${plan.gates.join(", ")}; the stamp for tree ${short(tree)} lacks ${missing.join(", ")}`); return 1; }
  }
  const msg = tagMessage({ target: o.target, version: v.version, build, gates: o.gates, green, date: today(), note: o.note });
  const r = spawnSync("git", ["-C", root, "tag", "-a", name, commit, "-m", msg], { encoding: "utf8" });
  if (r.status !== 0) { console.error(r.stderr.trim()); return 1; }
  console.log(`tagged ${name} → ${short(commit)}\n${msg.split("\n").filter((l) => /^(gates|green):/.test(l)).join("\n")}`);
  console.log(`not pushed: git push origin refs/tags/${name}`);
  return 0;
}

function main(argv) {
  const o = parseArgs(argv, { "--ref": "value", "--json": "bool", "--minor": "bool", "--patch": "bool", "--build": argv[0] === "tag" ? "value" : "bool", "--target": "value", "--gates": "value", "--note": "value", "--base": "value" }, USAGE);
  const root = repoRoot();
  if (o._[0] === "show" && o._.length === 1) return show(root, o);
  if (o._[0] === "bump") return bump(root, o);
  if (o._[0] === "tag" && o._.length === 1) return tag(root, o);
  throw new UsageError("unknown command");
}

if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); }
  catch (e) { if (e instanceof UsageError) { console.error(`${e.message}\n${USAGE}`); process.exit(2); } console.error(`version: ${e.message}`); process.exit(1); }
}
