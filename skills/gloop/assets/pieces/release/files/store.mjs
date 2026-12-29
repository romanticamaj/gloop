#!/usr/bin/env node
// gloop-engine release@0.1.0 — do not edit here; fix it in the gloop skill
// The procedure for running a store lane (a seat belt, not a lock: `fastlane` itself is on the guarded list, and
// what a lane can do at most is set by the role of the credential). Always called through the consent gate:
//   node tools/gloop/go.mjs --go "<owner's words>" --what "<action>" -- node tools/gloop/store.mjs <ios|android> <lane> [key:value…] [--hotfix]
// What it adds to plain `fastlane`:
//   - refuses unless go.mjs started exactly this command (exit 3): core's verifyGo, the same check every outward
//     script uses. Process names are not consulted;
//   - refuses a lane it does not know, any flag, and any lane argument the lane does not accept. Arguments are
//     read into a map: a key given twice is refused, so the file that is checked is the file that is sent. The
//     fastlane command line is rebuilt from that map; raw arguments are never forwarded;
//   - Play: `closed` uploads only to a track in release.closedTracks (default alpha). `production` is refused
//     whatever is configured: a production release is the owner's, in the Play Console;
//   - before a lane that uploads, runs release-check for that target and stops when it is red. A lane that only
//     distributes a build already uploaded (ios external) runs the same check except `not-released`, because
//     that build's commit usually carries the release tag by then;
//   - what is uploaded is what was checked: a build lane records commit, tree and the artifact's SHA-256 in
//     .gloop/store-builds.jsonl, also when the lane fails after the build. A lane that uploads an existing
//     file runs only when that file is in the record with the tree release-check just accepted;
//   - a build number names one artifact: the build lane is told the highest number this machine recorded for each
//     version (GLOOP_BUILD_FLOORS) and takes max(that, the store's latest) + 1, so a build whose upload failed
//     never shares its number with the next one;
//   - an upload is recorded apart from a build (.gloop/store-uploads.jsonl: number, SHA-256, tree), when an
//     upload lane finishes or when the read-only `ios confirm build:<n>` finds the number in the store. `ios
//     external` runs only for a number that is one artifact in the build record, built from the checked tree,
//     with its upload on record; a number recorded with two different SHA-256 is refused;
//   - runs fastlane in the platform directory; artifact paths (aab:, ipa:) must be absolute;
//   - records every `check` lane result in .gloop/store-checks.jsonl (read by release-summary).
// Lanes   ios:     check (read-only) · confirm build:<n> (read-only) · build · upload ipa:<abs> · beta ·
//                  beta_external changelog:"…" · external build:<n> changelog:"…"
//         android: check (read-only) · status (read-only) · build · internal aab:<abs> · closed aab:<abs> [track:<name>]
// Exit: the lane's exit code · 1 release-check red, artifact not from the checked tree, or tree moved · 2 usage · 3 not started by go.mjs.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { repoRoot, verifyGo } from "./lib.mjs";
import { isMain, loadProject, mainCheckout, sha256File, short, requestHint, readVersions, RELEASE_DEFAULTS } from "./release-lib.mjs";
import { collect, evaluate, render } from "./release-check.mjs";

// Argument kinds. Every value is one argv word handed to fastlane without a shell.
const KIND = {
  bool: (v) => /^(true|false)$/.test(v) || "must be true or false",
  number: (v) => /^\d{1,9}$/.test(v) || "must be a number",
  path: (v) => (isAbsolute(v) && !/[\0\n\r]/.test(v)) || "must be an absolute path (fastlane runs in the platform directory)",
  name: (v) => /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/.test(v) || "must be a plain name (letters, digits, space, . _ -)",
  locale: (v) => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v) || "must be a locale such as en-US",
  text: (v) => (v.length <= 4000 && !/[\0-\x08\x0b-\x1f]/.test(v)) || "must be plain text (no control characters, at most 4000 characters)",
};
// kind: read (changes nothing) · confirm (asks the store whether a recorded build arrived, and records the answer)
// · build · upload (sends a new binary) · distribute (sends out a build already uploaded)
// keys: what the lane accepts. need: what it cannot run without. artifact: the key that names the file it sends.
export const LANES = {
  ios: {
    check: { kind: "read", keys: {} },
    confirm: { kind: "confirm", keys: { build: "number" }, need: ["build"] },
    build: { kind: "build", builds: true, keys: { first_upload: "bool", scheme: "name" } },
    upload: { kind: "upload", keys: { ipa: "path", changelog: "text", first_upload: "bool" }, need: ["ipa"], artifact: "ipa" },
    beta: { kind: "upload", builds: true, keys: { changelog: "text", first_upload: "bool", scheme: "name" } },
    beta_external: { kind: "upload", builds: true, keys: { changelog: "text", first_upload: "bool", scheme: "name", group: "name" }, need: ["changelog"] },
    external: { kind: "distribute", keys: { build: "number", changelog: "text", group: "name" }, need: ["build", "changelog"] },
  },
  android: {
    check: { kind: "read", keys: {} },
    status: { kind: "read", keys: {} },
    build: { kind: "build", builds: true, keys: {} },
    internal: { kind: "upload", keys: { aab: "path", changelog: "text", first_release: "bool", locale: "locale" }, need: ["aab"], artifact: "aab" },
    closed: { kind: "upload", keys: { aab: "path", changelog: "text", first_release: "bool", locale: "locale", track: "name" }, need: ["aab"], artifact: "aab" },
  },
};
const USAGE = "usage (always through go.mjs): node tools/gloop/store.mjs <ios|android> <lane> [key:value…] [--hotfix]\n"
  + Object.entries(LANES).map(([p, ls]) => `  ${p}: ${Object.entries(ls).map(([l, d]) => `${l}${Object.keys(d.keys).length ? ` [${Object.keys(d.keys).join(", ")}]` : ""}`).join(" · ")}`).join("\n");

/** Pure: → { platform, lane, kind, args:{key:value}, fastlane:[argv], artifact, build, builds, hotfix } or throws a usage message. */
export function parse(argv, { closedTracks = RELEASE_DEFAULTS.closedTracks } = {}) {
  const hotfix = argv.filter((a) => a === "--hotfix").length === 1;
  const rest = argv.filter((a) => a !== "--hotfix");
  if (argv.length - rest.length > 1) throw new Error("--hotfix is given once");
  const flag = rest.find((a) => a.startsWith("-"));
  if (flag) throw new Error(`unknown flag: ${flag}`);
  const [platform, lane, ...laneArgs] = rest;
  if (!Object.hasOwn(LANES, platform ?? "")) throw new Error(`unknown platform: ${platform ?? "(none)"}`);
  if (!Object.hasOwn(LANES[platform], lane ?? "")) throw new Error(`unknown ${platform} lane: ${lane ?? "(none)"}`);
  const def = LANES[platform][lane];
  const args = {};
  for (const a of laneArgs) {
    const m = a.match(/^([a-z_]+):(.*)$/s);
    if (!m) throw new Error(`lane arguments look like key:value, got: ${a}`);
    const [, k, v] = m;
    if (!Object.hasOwn(def.keys, k)) throw new Error(`${platform} ${lane} does not take ${k}: (it takes: ${Object.keys(def.keys).join(", ") || "no arguments"})`);
    if (Object.hasOwn(args, k)) throw new Error(`${k}: is given twice; which one is meant cannot be guessed`);
    const ok = KIND[def.keys[k]](v);
    if (ok !== true) throw new Error(`${k}: ${ok}`);
    args[k] = v;
  }
  for (const k of def.need || []) if (!args[k]) throw new Error(`${platform} ${lane} needs ${k}:<${def.keys[k] === "path" ? "absolute path" : def.keys[k] === "number" ? "build number" : "text"}>${def.keys[k] === "text" ? "" : " (the build lane prints it)"}`);
  if (platform === "android" && lane === "closed") {
    args.track ??= closedTracks[0] ?? "alpha";
    if (/^production$/i.test(args.track)) throw new Error("track:production is refused: a production release is created by the owner in the Play Console, never by a lane");
    if (!closedTracks.includes(args.track)) throw new Error(`track:${args.track} is not on the list of closed-testing tracks (release.closedTracks in gloop.config.json: ${closedTracks.join(", ") || "none"})`);
  }
  return {
    platform, lane, kind: def.kind, args, hotfix, builds: !!def.builds,
    fastlane: [platform, lane, ...Object.entries(args).map(([k, v]) => `${k}:${v}`)],
    artifact: def.artifact ? args[def.artifact] : null, build: args.build ?? null,
  };
}

const buildsFile = (root) => join(mainCheckout(root), ".gloop", "store-builds.jsonl");
export function readBuilds(root) {
  try { return readFileSync(buildsFile(root), "utf8").split("\n").filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}

/** Pure: is the thing about to be sent a recorded build of the checked tree? Give sha256 (a file) or build (a number).
 *  → { ok, why } */
export function matchBuild(entries, { target, tree, sha256 = null, build = null }) {
  const same = entries.filter((e) => e.target === target && (sha256 ? e.sha256 === sha256 : String(e.build) === String(build)));
  const what = sha256 ? `artifact ${sha256.slice(0, 12)}` : `build ${build}`;
  if (!same.length) return { ok: false, why: `${what} is not in the build record: it was not built by the ${target} build lane on this machine` };
  if (!same.some((e) => e.tree === tree)) return { ok: false, why: `${what} was built from tree ${short(same.at(-1).tree)} (commit ${short(same.at(-1).commit)}), but the tree that was checked is ${short(tree)}: build again from this commit, or check out the commit it was built from` };
  return { ok: true, why: `${what} was built from the checked tree ${short(tree)}` };
}

// Confirmed uploads are kept apart from builds: a build says "this artifact was made from this tree", an upload
// says "the store took it". A lane that failed after building leaves the first without the second.
const uploadsFile = (root) => join(mainCheckout(root), ".gloop", "store-uploads.jsonl");
const readJsonl = (file) => { try { return readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
export const readUploads = (root) => readJsonl(uploadsFile(root));

/** Pure: the highest build number this machine has recorded per version, builds and uploads together.
 *  The build lane takes max(store's latest, this) + 1, so a number is never given to a second artifact.
 *  → { "<version>": n } */
export function buildFloors(entries, target) {
  const out = {};
  for (const e of entries) {
    const n = Number(e?.build);
    if (e?.target !== target || typeof e.version !== "string" || !Number.isInteger(n) || n < 0) continue;
    out[e.version] = Math.max(out[e.version] ?? 0, n);
  }
  return out;
}
/** Pure, the same rule the Fastfile applies (next_build_number). */
export const nextBuildNumber = (storeLatest, floor) => Math.max(Number(storeLatest) || 0, Number(floor) || 0) + 1;

/** Pure: which single artifact is build <n> of <version>? → { ok, entry, why }. Refuses a number that was recorded
 *  with more than one SHA-256: then nobody can say which of them the store holds. */
export function artifactOfBuild(builds, { target, version, build }) {
  const same = builds.filter((e) => e.target === target && String(e.build) === String(build) && (e.version ?? null) === (version ?? null));
  const what = `build ${build}${version ? ` of ${version}` : ""}`;
  if (!same.length) return { ok: false, entry: null, why: `${what} is not in the build record: it was not built by the ${target} build lane on this machine` };
  const sums = [...new Set(same.map((e) => e.sha256))];
  if (sums.length > 1) return { ok: false, entry: null, why: `${what} is recorded with ${sums.length} different artifacts (sha256 ${sums.map((x) => String(x).slice(0, 12)).join(", ")}): which one the store holds cannot be known from here. Do not distribute it; build again (the new build gets a new number)` };
  return { ok: true, entry: same.at(-1), why: `${what} is one artifact, sha256 ${String(sums[0]).slice(0, 12)}` };
}
/** Pure: may build <n> be sent out? Only when its upload is on record for the same artifact and the checked tree. */
export function matchUpload(builds, uploads, { target, version, build, tree }) {
  const a = artifactOfBuild(builds, { target, version, build });
  if (!a.ok) return { ok: false, why: a.why };
  if (a.entry.tree !== tree) return { ok: false, why: `build ${build} was built from tree ${short(a.entry.tree)} (commit ${short(a.entry.commit)}), but the tree that was checked is ${short(tree)}: check out the commit it was built from` };
  const up = uploads.find((u) => u.target === target && String(u.build) === String(build) && (u.version ?? null) === (version ?? null) && u.sha256 === a.entry.sha256 && u.tree === tree);
  if (!up) return { ok: false, why: `no confirmed upload is on record for build ${build}${version ? ` of ${version}` : ""} (sha256 ${String(a.entry.sha256).slice(0, 12)}): the build exists here, but nothing shows the store took it. Ask the store with the read-only lane \`${target} confirm build:${build}\` (through go.mjs); it records the answer` };
  return { ok: true, why: `build ${build} is one artifact (sha256 ${String(a.entry.sha256).slice(0, 12)}), built from the checked tree ${short(tree)}, upload confirmed ${up.at} by ${up.by}` };
}
const recordUpload = (root, e) => appendFileSync(uploadsFile(root), `${JSON.stringify(e)}\n`);

function main(argv) {
  const root = repoRoot();
  const { rel } = loadProject(root);
  let p;
  try { p = parse(argv, { closedTracks: Array.isArray(rel.closedTracks) ? rel.closedTracks.map(String) : RELEASE_DEFAULTS.closedTracks }); }
  catch (e) { console.error(`store: ${e.message}\n${USAGE}`); return 2; }
  const go = verifyGo(root, { script: "store.mjs", args: argv });
  if (!go.ok) {
    console.error(`store: NOT RUN (${go.why}). Store lanes run only through the consent gate:\n  node tools/gloop/go.mjs --go "<the owner's words>" --what "${p.platform} ${p.lane}" -- node tools/gloop/store.mjs ${argv.join(" ")}`);
    return 3;
  }
  const main = mainCheckout(root);
  const dir = join(root, rel.laneDirs[p.platform] || "");
  if (!existsSync(join(dir, "fastlane", "Fastfile"))) {
    console.error(`store: ${rel.laneDirs[p.platform]}/fastlane/Fastfile is missing: install piece release-${p.platform} with the gloop skill`);
    return 2;
  }
  let facts = null;
  const version = readVersions(root, rel)[p.platform]?.version ?? null;
  let confirming = null;
  if (p.kind === "confirm") {
    // Read-only at the store. What it may confirm is fixed before it asks: one recorded artifact for this number.
    const a = artifactOfBuild(readBuilds(root), { target: p.platform, version, build: p.build });
    if (!a.ok) { console.error(`store: NOT RUN. ${a.why}.`); return 1; }
    confirming = a.entry;
    console.error(`store: ${a.why}`);
  }
  if (p.kind !== "read" && p.kind !== "confirm") {
    facts = collect(root, { target: p.platform, hotfix: p.hotfix });
    const full = evaluate(facts);
    if (p.kind === "upload" || p.kind === "distribute") {
      // A build that is already uploaded is not "a new release": its commit may carry the release tag by now.
      const checks = p.kind === "distribute" ? full.checks.filter((c) => c.id !== "not-released") : full.checks;
      const result = { ok: checks.every((c) => c.ok), checks };
      console.error(render(facts, result));
      if (!result.ok) { console.error(`store: NOT RUN. release-check is red; ${p.platform} ${p.lane} was not started.${requestHint(root, `release-${p.platform}`, `release-check is red for ${p.platform} ${p.lane}`)}`); return 1; }
    } else {
      // a build is recorded against a tree, so it must come from a committed one
      const bad = full.checks.filter((c) => ["clean", "local-tree"].includes(c.id) && !c.ok);
      if (bad.length) { console.error(`store: NOT RUN. A build is recorded with its commit, so it is made from a committed tree:\n${bad.map((c) => `  ${c.id}: ${c.detail}`).join("\n")}`); return 1; }
    }
  }
  if ((p.kind === "upload" || p.kind === "distribute") && !p.builds) {
    let m;
    if (p.artifact) {
      if (!existsSync(p.artifact)) { console.error(`store: NOT RUN. File not found: ${p.artifact}`); return 1; }
      m = matchBuild(readBuilds(root), { target: p.platform, tree: facts.tree, sha256: sha256File(p.artifact) });
    } else m = matchUpload(readBuilds(root), readUploads(root), { target: p.platform, version, build: p.build, tree: facts.tree });
    if (!m.ok) { console.error(`store: NOT RUN. ${m.why}.`); return 1; }
    console.error(`store: ${m.why}`);
  }
  const resultFile = join(main, ".gloop", `store-build-result-${process.pid}.json`);
  mkdirSync(join(main, ".gloop"), { recursive: true });
  rmSync(resultFile, { force: true });
  const r = spawnSync("fastlane", p.fastlane, {
    cwd: dir, stdio: "inherit",
    env: { ...process.env, FASTLANE_SKIP_UPDATE_CHECK: "1", FASTLANE_HIDE_CHANGELOG: "1", GLOOP_ROOT: root, GLOOP_MAIN: main, GLOOP_BUILD_RESULT: p.builds ? resultFile : "", GLOOP_BUILD_FLOORS: JSON.stringify(buildFloors([...readBuilds(root), ...readUploads(root)], p.platform)) },
  });
  const exit = r.error ? 127 : r.status ?? 1;
  if (r.error) console.error(`store: could not start fastlane: ${r.error.message}${r.error.code === "ENOENT" ? " (fastlane is not on PATH: node tools/gloop/doctor.mjs lists the tools each piece needs)" : ""}`);
  if (p.lane === "check") appendFileSync(join(main, ".gloop", "store-checks.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), target: p.platform, lane: "check", exit })}\n`);
  if (p.builds) {
    // The build is recorded whenever the lane reported one, also when the lane then failed: the artifact exists
    // and may already be uploaded (a wait for processing that timed out), and the next lane needs the record.
    let built = null;
    try { built = JSON.parse(readFileSync(resultFile, "utf8")); } catch { /* the lane did not report */ }
    rmSync(resultFile, { force: true });
    const after = collect(root, { target: p.platform, hotfix: p.hotfix });
    const moved = after.head !== facts.head || after.tree !== facts.tree || evaluate(after).checks.some((c) => ["clean", "local-tree"].includes(c.id) && !c.ok);
    if (moved) {
      console.error(`store: THE TREE CHANGED DURING ${p.platform} ${p.lane} (was ${short(facts.tree)}). The build is not recorded as a build of a checked tree${p.kind === "upload" ? "; it may HAVE been uploaded: tell the owner, and do not distribute it further" : "; build again"}.`);
      return exit || 1;
    }
    if (!built || !built.artifact || !existsSync(built.artifact)) {
      if (exit === 0) { console.error("store: the lane finished but reported no artifact, so the build is not recorded and cannot be uploaded by a later lane"); return 1; }
      console.error("store: the lane failed before it produced a build; nothing is recorded");
      return exit;
    }
    const entry = { at: new Date().toISOString(), target: p.platform, lane: p.lane, exit, commit: facts.head, tree: facts.tree, artifact: built.artifact, sha256: sha256File(built.artifact), version: built.version ?? null, build: built.build ?? null };
    appendFileSync(buildsFile(root), `${JSON.stringify(entry)}\n`);
    console.error(`store: recorded ${p.platform} build ${entry.build ?? ""} · commit ${short(entry.commit)} · tree ${short(entry.tree)} · sha256 ${entry.sha256.slice(0, 12)} · ${entry.artifact}`);
    if (exit !== 0) console.error(`store: THE LANE FAILED (exit ${exit}) AFTER THE BUILD. Whether build ${entry.build ?? "?"} reached the store is not known from here, and no upload is recorded. Do not upload again on a guess${p.platform === "ios" ? `: ask the store with \`ios confirm build:${entry.build ?? "<n>"}\`; when it is there, send it out with \`ios external build:${entry.build ?? "<n>"}\`` : ": run the read-only status lane first"}.`);
    else if (p.kind === "upload") {
      recordUpload(root, { at: new Date().toISOString(), target: p.platform, by: `${p.lane} (the lane finished)`, build: entry.build, version: entry.version, sha256: entry.sha256, tree: entry.tree, commit: entry.commit });
      console.error(`store: recorded the upload of ${p.platform} build ${entry.build ?? ""} (sha256 ${entry.sha256.slice(0, 12)})`);
    }
  } else if (exit === 0 && p.kind === "upload" && p.artifact) {
    // an artifact lane: the file was matched against the build record before the lane ran
    const sum = sha256File(p.artifact);
    const b = readBuilds(root).filter((e) => e.target === p.platform && e.sha256 === sum && e.tree === facts.tree).at(-1);
    if (b) {
      recordUpload(root, { at: new Date().toISOString(), target: p.platform, by: `${p.lane} (the lane finished)`, build: b.build, version: b.version, sha256: sum, tree: b.tree, commit: b.commit });
      console.error(`store: recorded the upload of ${p.platform} build ${b.build ?? ""} (sha256 ${sum.slice(0, 12)})`);
    }
  } else if (exit === 0 && confirming) {
    recordUpload(root, { at: new Date().toISOString(), target: p.platform, by: "confirm (the store lists this build number)", build: confirming.build, version: confirming.version, sha256: confirming.sha256, tree: confirming.tree, commit: confirming.commit });
    console.error(`store: recorded that the store holds ${p.platform} build ${confirming.build} (sha256 ${String(confirming.sha256).slice(0, 12)}, tree ${short(confirming.tree)}). It can now be sent out with \`external build:${confirming.build}\` from that commit.`);
  } else if (confirming) console.error(`store: build ${confirming.build} was not confirmed; nothing is recorded.`);
  rmSync(resultFile, { force: true });
  return exit;
}

if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`store: ${e.message}`); process.exit(1); }
}
