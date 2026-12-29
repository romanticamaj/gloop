// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// Release-only helpers for release-plan / release-check / release-summary / release-web / version / store.
// Glob matching, gate selection, the fix-commit rule and go verification are core's (tools/gloop/lib.mjs):
// this file must not grow a second copy of any of them. Nothing here talks to the network.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tryGit, mainRoot, readJson, loadConfig, matchAny, planGates, isInertPath, testPatterns } from "./lib.mjs";

/** Is this module the script being run? Compares real paths, so a project reached through a symlink still runs. */
export function isMain(url) {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url)); } catch { return false; }
}

export const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export const TARGETS = ["web", "ios", "android"];
export const LEVELS = ["full", "changes", "direct"];

export class UsageError extends Error {}

// ── git ─────────────────────────────────────────────────────────────────────
/** git in `root`. → stdout without surrounding whitespace; null with allowFail when git fails. */
export function git(root, args, { allowFail = false } = {}) {
  const r = tryGit(["-c", "core.quotepath=off", ...args], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  if (!r.ok) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(" ")}: ${r.err}`);
  }
  return r.out;
}
export const lines = (s) => (s || "").split("\n").map((x) => x.trim()).filter(Boolean);
export const resolveCommit = (root, ref) => git(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { allowFail: true }) || null;
export const treeOf = (root, ref) => git(root, ["rev-parse", `${ref}^{tree}`]);
export const isAncestor = (root, a, b) => tryGit(["merge-base", "--is-ancestor", a, b], { cwd: root }).ok;
// A release or deploy that stops short leaves a trace for the next session when the features piece is installed
// (its `request add`). The scripts only print the command: the owner's words are not theirs to write.
export const REQUEST_KINDS = { web: "release-web", ios: "release-ios", android: "release-android", backend: "backend-deploy" };
export function requestHint(root, kind, why) {
  if (!existsSync(join(root, "tools", "gloop", "features.mjs"))) return "";
  return `\n  This stopped before it finished. Record it so the next session sees it, and commit features/requests.jsonl:\n  node tools/gloop/features.mjs request add --kind ${kind} --words "<the owner's words>" --stopped "${why}"`;
}
export const short = (sha) => String(sha || "").slice(0, 8);
/** The main checkout (not a linked worktree): stamps and build records written there count for every worktree. */
export const mainCheckout = (root) => { try { return mainRoot(root); } catch { return root; } };

// ── project files ───────────────────────────────────────────────────────────
export const RELEASE_DEFAULTS = {
  // A full run older than this no longer vouches for the paths nobody listed (incident class: a regression that
  // slipped between path-selected runs and was only found at the next full run).
  fullMaxAgeDays: 7,
  // Changes here can break anything: project settings, dependencies, the gate table and the engine itself.
  fullPaths: [
    "gates.json", "tools/gloop/**", "**/package-lock.json", "**/Package.resolved", "**/Package.swift",
    "**/gradle/**", "**/settings.gradle", "**/settings.gradle.kts", "**/gradle.properties", "**/libs.versions.toml",
    "**/*.entitlements", "**/AndroidManifest.xml", "**/Info*.plist",
  ],
  // Which files cannot change what is built is decided by gates.json alone (a path whose rules select no gate):
  // there is no second list here. `directGates` are run on top of `always` for a "direct" release.
  directGates: [],
  // Which paths belong to which release target. A file under another target's paths is left out of this
  // target's plan (an app change does not make a website release wait for device gates). Files under no
  // target's paths (shared code, backend, tools) count for every target.
  targetPaths: { web: ["web/**"], ios: ["apps/ios/**"], android: ["apps/android/**"] },
  versionFiles: { ios: "apps/ios/project.yml", android: "apps/android/app/build.gradle.kts", web: "web/package.json" },
  laneDirs: { ios: "apps/ios", android: "apps/android" },
  storeCheckMaxAgeDays: 7,
  // The remote the release is pushed to and read from.
  remote: "origin",
  // false (default): a website release needs the owner's go like every other release. true is the owner's ruling,
  // recorded in docs/decisions.md and set in gloop.config.json by the owner's own hand (the installer's `set`
  // refuses this key): release-web.mjs then needs no go when every mechanical check is green.
  webAutoRelease: false,
  // Play closed-testing tracks the `closed` lane may upload to. `production` is refused whatever is listed here.
  closedTracks: ["alpha"],
};

export function loadProject(root) {
  const config = loadConfig(root) || {};
  const gates = readJson(join(root, "gates.json"), null);
  const rel = { ...RELEASE_DEFAULTS, ...(config.release || {}), testPaths: testPatterns(config) };
  rel.targetPaths = { ...RELEASE_DEFAULTS.targetPaths, ...((config.release || {}).targetPaths || {}) };
  rel.versionFiles = { ...RELEASE_DEFAULTS.versionFiles, ...((config.release || {}).versionFiles || {}) };
  rel.laneDirs = { ...RELEASE_DEFAULTS.laneDirs, ...((config.release || {}).laneDirs || {}) };
  const branches = { integration: "dev", production: "main", ...(config.branches || {}) };
  return { config, gates, rel, branches };
}

// ── path → gates: core's planner, in the shape the release plan uses ────────
/** → { gates:[names in gates.json order], unknown:[paths matched by no rule], all:boolean } */
export function selectGates(gatesJson, paths) {
  const plan = planGates(gatesJson, paths);
  return { gates: plan.gates.map((g) => g.name), unknown: plan.unknown, all: plan.unknown.length > 0 };
}

/** Every tracked path at a commit. */
export const trackedPaths = (root, commit) => lines(git(root, ["ls-tree", "-r", "--name-only", commit], { allowFail: true }));

/** Pure: the gates that cover one release target, selected by path the way check.mjs selects (core's planGates):
 *  `always`, the gates the target's own files select, and the gates that files under no target's paths select
 *  (backend, tools, fixtures: they count for every target). Left out is a gate that only ANOTHER target's own
 *  files select: an app's simulator gates say nothing about the website. A counted file that no rule matches
 *  selects every gate, as in check.mjs, except those left-out ones.
 *  paths: every tracked path. → { gates, leftOut, unknown } in the order of gates.json */
export function targetGates(gatesJson, paths, target, rel) {
  const all = Object.keys(gatesJson?.gates || {});
  const doc = { ...gatesJson, always: [] };
  const byRules = (ps) => {
    const unknown = planGates(doc, ps).unknown;
    const skip = new Set(unknown);
    return { gates: planGates(doc, ps.filter((p) => !skip.has(p))).gates.map((g) => g.name), unknown };
  };
  const ownOf = (t) => paths.filter((p) => matchAny(p, rel.targetPaths?.[t] || []));
  const targets = Object.keys(rel.targetPaths || {});
  const own = byRules(ownOf(target));
  const shared = byRules(paths.filter((p) => !targets.some((t) => matchAny(p, rel.targetPaths[t] || []))));
  const others = new Set(targets.filter((t) => t !== target).flatMap((t) => byRules(ownOf(t)).gates).filter((g) => !own.gates.includes(g)));
  const unknown = [...own.unknown, ...shared.unknown];
  const always = new Set(gatesJson?.always || []);
  const picked = new Set(unknown.length ? all : [...own.gates, ...shared.gates]);
  const gates = all.filter((g) => always.has(g) || (picked.has(g) && !others.has(g)));
  return { gates, leftOut: all.filter((g) => !gates.includes(g)), unknown };
}

// ── versions ────────────────────────────────────────────────────────────────
// The WHOLE changed line must be one of these, per surface. A line that merely contains the word "version"
// (a dependency, a script, `versionCode = computeIt()`) is a change to the build, not a version bump.
export const VERSION_LINES = {
  ios: [/^\s*MARKETING_VERSION:\s*"?\d+\.\d+\.\d+"?\s*$/, /^\s*CURRENT_PROJECT_VERSION:\s*"?\d{1,9}"?\s*$/],
  android: [/^\s*versionCode\s*=\s*\d{1,9}\s*$/, /^\s*versionName\s*=\s*"\d+\.\d+\.\d+"\s*$/],
  web: [/^\s*"version"\s*:\s*"\d+\.\d+\.\d+"\s*,?\s*$/],
};
/** `git diff -U0` text of one surface's version file: every changed line is exactly a version line of that
 *  surface, and each removed one is replaced (a bump changes a number; it never adds or deletes a line).
 *  Anything else, an unknown surface included, is not a version-only change. */
export function versionOnly(diff, surface) {
  const pats = Object.hasOwn(VERSION_LINES, surface ?? "") ? VERSION_LINES[surface] : null;
  if (!pats) return false;
  // Only lines inside a hunk count as changes; the file header (`--- a/…`, `+++ b/…`) comes before the first @@.
  // Telling them apart by position, not by their look, keeps a changed line that starts with "++ " from hiding.
  const ls = [];
  let inHunk = false;
  for (const l of (diff || "").split("\n")) {
    if (l.startsWith("diff --git ")) inHunk = false;
    else if (l.startsWith("@@")) inHunk = true;
    else if (inHunk && /^[+-]/.test(l)) ls.push(l);
  }
  const kind = (l) => pats.findIndex((p) => p.test(l.slice(1)));
  if (!ls.length || ls.some((l) => kind(l) < 0)) return false;
  const count = (sign) => pats.map((_, i) => ls.filter((l) => l[0] === sign && kind(l) === i).length);
  const plus = count("+"), minus = count("-");
  return plus.every((n, i) => n === minus[i] && n <= 1);
}
export const surfaceOf = (path, rel) => Object.entries(rel.versionFiles).find(([, f]) => f === path)?.[0] ?? null;
export const VERSION_PATTERNS = {
  ios: { version: /(MARKETING_VERSION:\s*")(\d+\.\d+\.\d+)(")/, build: null },
  android: { version: /(versionName\s*=\s*")(\d+\.\d+\.\d+)(")/, build: /(versionCode\s*=\s*)(\d+)()/ },
  web: { version: /("version"\s*:\s*")(\d+\.\d+\.\d+)(")/, build: null },
};
export function parseVersion(surface, text) {
  const p = VERSION_PATTERNS[surface];
  if (!p || text == null) return null;
  const v = text.match(p.version)?.[2] ?? null;
  const b = p.build ? text.match(p.build)?.[2] ?? null : null;
  return v ? { version: v, build: b === null ? null : Number(b) } : null;
}
/** Versions of every installed surface at a ref (or the working tree when ref is null). */
export function readVersions(root, rel, ref = null) {
  const out = {};
  for (const [surface, file] of Object.entries(rel.versionFiles)) {
    const text = ref ? git(root, ["show", `${ref}:${file}`], { allowFail: true }) : (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : null);
    const v = parseVersion(surface, text);
    if (v) out[surface] = { ...v, file };
  }
  return out;
}
/** A website without a "version" in package.json is tagged by its release date: ship/web/<YYYY.MM.DD>-<commit>. */
export const dateVersion = (date) => String(date).replace(/-/g, ".");
export function cmpVersion(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

// ── release tags: ship/<target>/<version>[-<build>] ─────────────────────────
export const tagName = (target, version, build) => `ship/${target}/${version}${build != null && build !== "" ? `-${build}` : ""}`;
export function parseTagNote(text) {
  const m = String(text || "").match(/^gates: (full|changes|direct|none)(?: green (\d{4}-\d{2}-\d{2}))?/m);
  const g = String(text || "").match(/^green: (.+)$/m);
  return { level: m?.[1] ?? null, date: m?.[2] ?? null, gates: g ? g[1].split(/[ ,]+/).filter(Boolean) : [] };
}
/** Release tags that are ancestors of head, newest first (by commit date, then name). */
export function releaseTags(root, head, target = null) {
  const pattern = target ? `ship/${target}/*` : "ship/*";
  return lines(git(root, ["tag", "-l", pattern, "--merged", head, "--sort=-creatordate"], { allowFail: true })).map((tag) => ({
    tag, target: tag.split("/")[1], commit: resolveCommit(root, tag),
    note: parseTagNote(git(root, ["tag", "-l", "--format=%(contents)", tag], { allowFail: true })),
  })).filter((t) => t.commit);
}

/** What "the last release" is for a target. web: the production branch. apps: the newest ship/<target>/ tag. */
export function lastRelease(root, target, head, branches, remote = "origin") {
  if (target === "web") {
    for (const ref of [`${remote}/${branches.production}`, branches.production]) {
      const c = resolveCommit(root, ref);
      if (c) return { commit: c, label: ref, kind: "production-branch" };
    }
    return null;
  }
  const tags = releaseTags(root, head, target);
  if (!tags.length) return null;
  // newest by ancestry: a tag that every other tag is an ancestor of
  let best = tags[0];
  for (const t of tags) if (t.commit !== best.commit && isAncestor(root, best.commit, t.commit)) best = t;
  return { commit: best.commit, label: best.tag, kind: "tag" };
}

// ── stamps (written by check.mjs: .gloop/stamps/<tree>.json) ─────────────
// check.mjs keeps them in the main checkout so every worktree sees them.
export function readStamps(root) {
  const dirs = [...new Set([join(mainCheckout(root), ".gloop", "stamps"), join(root, ".gloop", "stamps")])];
  const out = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (!f.endsWith(".json")) continue;
      try { const s = JSON.parse(readFileSync(join(d, f), "utf8")); if (s && s.tree) out.push(s); } catch { /* an unreadable stamp vouches for nothing */ }
    }
  }
  return out;
}
export const greenGates = (stamp) => Object.entries(stamp?.gates || {}).filter(([, v]) => v && v.ok === true).map(([k]) => k);
export const stampDate = (stamp) => Object.values(stamp?.gates || {}).map((v) => String(v?.at || "")).sort().at(-1)?.slice(0, 10) || null;
/** need:[gate] → the gates the stamp does not show green. */
export function missingGates(stamp, need) {
  const ok = new Set(greenGates(stamp));
  return need.filter((g) => !ok.has(g));
}

export function isVersionFile(path, rel) { return Object.values(rel.versionFiles).includes(path); }
/** A changed file that cannot change what is built: a version-line-only edit, or a path whose rules select no gate. */
export function isInertFile(f, gatesJson, rel) {
  if (isVersionFile(f.path, rel)) return versionOnly(f.diff, surfaceOf(f.path, rel));
  return isInertPath(gatesJson, f.path);
}

/** Does this changed path count for a release of `target`? */
export function forTarget(path, target, rel) {
  const mine = rel.targetPaths?.[target] || [];
  if (matchAny(path, mine)) return true;
  return !Object.entries(rel.targetPaths || {}).some(([t, globs]) => t !== target && matchAny(path, globs));
}

export function diffFiles(root, base, head, rel) {
  const names = git(root, ["diff", "--name-only", "--no-renames", `${base}..${head}`], { allowFail: true });
  if (names === null) return null;
  return lines(names).map((path) => ({
    path, diff: isVersionFile(path, rel) ? git(root, ["diff", "-U0", "--no-renames", `${base}..${head}`, "--", path]) : "",
  }));
}

// ── commits ─────────────────────────────────────────────────────────────────
/** Commits in base..head without merges, oldest first: [{sha, subject, body, files}] */
export function commitsBetween(root, base, head) {
  const range = base ? `${base}..${head}` : head;
  const raw = git(root, ["log", "--no-merges", "--reverse", "--name-only", "--format=%x1e%H%x1f%s%x1f%B%x1f", range]);
  return parseGitLog(raw);
}
export function parseGitLog(text) {
  return String(text || "").split("\x1e").filter((x) => x.trim()).map((rec) => {
    const [sha, subject, body, rest = ""] = rec.split("\x1f");
    return { sha: sha.trim(), subject: (subject || "").trim(), body: body || "", files: rest.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) };
  });
}
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
