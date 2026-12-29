// Protects: a release goes out only from a committed tree whose stamp covers the planned gates, with a generated summary, and store lanes run only under go.mjs.
// Scope: release-plan, release-check, release-summary, release-web, version and store in temp git repos with a bare
// repository as the remote; a fake `fastlane` on PATH; core's real go.mjs; no network, no devices, no store.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(HERE, "..", "files");
// core's engine: next to ours in an installed project, in the sibling piece inside the skills repo
const CORE = [join(ENGINE), join(HERE, "..", "..", "core", "files", "tools")].find((d) => existsSync(join(d, "stamp.mjs")));
// The release scripts import core's lib.mjs from their own directory, as they do once installed. In the skills
// repo the two pieces live apart, so both are copied into one directory and imported from there.
const STAGE = realpathSync(mkdtempSync(join(tmpdir(), "gloop-release-engine-")));
process.on("exit", () => rmSync(STAGE, { recursive: true, force: true }));
for (const d of [CORE, ENGINE]) if (d) for (const f of readdirSync(d)) if (/\.(mjs|json)$/.test(f)) cpSync(join(d, f), join(STAGE, f));
const from = (f) => import(pathToFileURL(join(STAGE, f)).href);
const lib = await from("release-lib.mjs");
const core = await from("lib.mjs");
const { suggest, classify, runCommand } = await from("release-plan.mjs");
const { evaluate, parseStatusZ } = await from("release-check.mjs");
const { groupByFeature, consent, webAuto, rulingOf, dateProblem, storeBlockers, lastStoreCheck, ownerStepBlockers, ownerSteps, nightlyBlocker, pendingOwnerSteps } = await from("release-summary.mjs");
const { nextVersion, rewrite, tagMessage } = await from("version.mjs");
const { parse: parseStore, LANES, buildFloors, nextBuildNumber, artifactOfBuild, matchUpload } = await from("store.mjs");
const { pushArgv, parseCommand, MODES } = await from("release-web.mjs");

const GATES = {
  gates: {
    meta: { cmd: "true", level: "fast" },
    "web-unit": { cmd: "true", level: "fast" },
    "ios-unit": { cmd: "true", level: "fast" },
    "ios-ui": { cmd: "true", level: "device" },
  },
  paths: [
    { match: "web/**", gates: ["web-unit"] },
    { match: "apps/ios/**", gates: ["ios-unit", "ios-ui"] },
    { match: "docs/**", gates: [] },
    { match: "ops/**", gates: [] },
    { match: "tools/**", gates: ["meta"] },
    { match: "gates.json", gates: ["meta"] },
    { match: "gloop.config.json", gates: ["meta"] },
    { match: ".gitignore", gates: [] },
  ],
  always: ["meta"],
  unknown: "all",
};
const ALL = Object.keys(GATES.gates);
const REL = lib.RELEASE_DEFAULTS;

// ── temp project ────────────────────────────────────────────────────────────
function sh(cwd, cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", ...opts });
  return { code: r.status, out: `${r.stdout || ""}`, err: `${r.stderr || ""}` };
}
// A go line as the harness runs it: every Bash call is shown to the guard hook first, and for a go line the hook
// leaves the one-use ticket that go.mjs takes. → the result of go.mjs
const shellWord = (a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, "'\\''")}'`);
function goLine(root, goArgs, opts = {}) {
  spawnSync(process.execPath, [join(root, "tools/gloop/guard.mjs")], { cwd: root, encoding: "utf8", input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: root, permission_mode: "default", tool_input: { command: `node tools/gloop/go.mjs ${goArgs.map(shellWord).join(" ")}` } }) });
  return sh(root, process.execPath, [join(root, "tools/gloop/go.mjs"), ...goArgs], opts);
}
function g(cwd, ...args) {
  const r = sh(cwd, "git", args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.err}`);
  return r.out.trim();
}
function write(root, file, text) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); }
function commit(root, msg, files = {}) {
  for (const [f, t] of Object.entries(files)) write(root, f, t);
  g(root, "add", "-A");
  g(root, "commit", "-q", "--allow-empty", "-m", msg);
  if (!files.__local && sh(root, "git", ["remote"]).out.includes("origin")) g(root, "push", "-q", "origin", "HEAD");
  return g(root, "rev-parse", "HEAD");
}
/** A commit that stays on this machine. */
function commitLocal(root, msg, files = {}) {
  for (const [f, t] of Object.entries(files)) write(root, f, t);
  g(root, "add", "-A");
  g(root, "commit", "-q", "--allow-empty", "-m", msg);
  return g(root, "rev-parse", "HEAD");
}
/** The production branch on the remote (and locally) points at `ref`. */
function prod(root, ref = "HEAD") {
  g(root, "push", "-q", "-f", "origin", `${g(root, "rev-parse", ref)}:refs/heads/main`);
  g(root, "branch", "-f", "main", ref);
  g(root, "fetch", "-q", "origin");
}
function project(t, { remote = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gloop-release-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  g(root, "init", "-q", "-b", "dev");
  g(root, "config", "user.email", "test@example.invalid");
  g(root, "config", "user.name", "Test");
  g(root, "config", "commit.gpgsign", "false");
  g(root, "config", "tag.gpgsign", "false");
  mkdirSync(join(root, "tools", "gloop"), { recursive: true });
  for (const f of readdirSync(STAGE)) cpSync(join(STAGE, f), join(root, "tools", "gloop", f));
  if (remote) {
    const bare = realpathSync(mkdtempSync(join(tmpdir(), "gloop-release-remote-")));
    t.after(() => rmSync(bare, { recursive: true, force: true }));
    g(bare, "init", "-q", "--bare", "-b", "dev");
    g(root, "remote", "add", "origin", bare);
  }
  commit(root, "chore: skeleton", {
    "gates.json": JSON.stringify(GATES, null, 2),
    "gloop.config.json": JSON.stringify({ name: "Acme", slug: "acme", bundleId: "com.acme.app", androidPackage: "com.acme.app", web: { url: "https://acme.example" }, branches: { integration: "dev", production: "main" } }, null, 2),
    ".gitignore": ".gloop/\ngloop.local.json\n",
    "web/package.json": '{\n  "name": "acme-web",\n  "version": "0.1.0"\n}\n',
    "web/index.js": "export const a = 1;\n",
    "apps/ios/project.yml": 'name: App\n        MARKETING_VERSION: "0.1.0"\n        CURRENT_PROJECT_VERSION: "1"\n',
    "apps/android/app/build.gradle.kts": 'android {\n  defaultConfig {\n    versionCode = 1\n    versionName = "0.1.0"\n  }\n}\n',
    "docs/setup.md": "# setup\n\n<!-- gloop:owner-steps:start -->\n<!-- gloop:owner-steps:end -->\n",
  });
  return root;
}
/** What check.mjs writes when these gates are green on the committed tree. */
function stamp(root, gates = ALL, at = new Date().toISOString()) {
  const tree = g(root, "rev-parse", "HEAD^{tree}");
  const body = { tree, head: g(root, "rev-parse", "HEAD"), gates: Object.fromEntries(gates.map((n) => [n, { ok: true, seconds: 1, at }])), level: "all" };
  write(root, `.gloop/stamps/${tree}.json`, JSON.stringify(body, null, 2));
  return tree;
}
const tool = (root, name, ...args) => sh(root, process.execPath, [join(root, "tools", "gloop", name), ...args]);

// ── pure functions ──────────────────────────────────────────────────────────
test("one implementation: globs, gate selection and the fix rule are core's, not copies", () => {
  for (const name of ["matchGlob", "matchAny", "globToRe", "untestedFixes", "featureOf", "verifyGo", "parseArgs", "FIX_RE"]) assert.equal(lib[name], undefined, `release-lib still has its own ${name}`);
  for (const paths of [["web/index.js"], ["apps/ios/App/A.swift", "docs/x.md"], ["docs/x.md"], ["unknown/file.txt"], []]) {
    assert.deepEqual(lib.selectGates(GATES, paths).gates, core.planGates(GATES, paths).gates.map((x) => x.name), `paths ${paths}`);
  }
  for (const f of readdirSync(ENGINE)) assert.doesNotMatch(readFileSync(join(ENGINE, f), "utf8"), /Tested-By|function globToRe|function verifyGo/, f);
});

test("release-plan: without a tree to read, a first release needs every gate", () => {
  const p = suggest({ base: null, files: [], gatesJson: GATES, rel: REL, today: "2030-01-10" });
  assert.equal(p.level, "full");
  assert.deepEqual(p.gates, ALL);
  assert.equal(runCommand(p), "node tools/gloop/check.mjs --all");
});

test("full scope is every gate that covers the target: a first website release does not wait for the apps' device gates", (t) => {
  const doc = {
    gates: Object.fromEntries(["meta", "commits", "ios-unit", "ios-ui-phone", "android-unit", "android-ui-phone", "web-unit", "web-e2e", "backend-unit", "testdb"].map((n) => [n, { cmd: "true", level: "fast" }])),
    paths: [
      { match: "tools/gloop/**", gates: ["meta"] }, { match: "gates.json", gates: ["meta"] }, { match: "docs/**", gates: [] },
      { match: "web/**", gates: ["web-unit", "web-e2e"] }, { match: "backend/**", gates: ["backend-unit"] }, { match: "backend/supabase/**", gates: ["testdb"] },
      { match: "fixtures/**", gates: ["ios-ui-phone", "android-ui-phone"] },
      { match: "apps/ios/**", gates: ["ios-unit", "ios-ui-phone"] }, { match: "apps/android/**", gates: ["android-unit", "android-ui-phone"] },
    ],
    always: ["meta", "commits"], unknown: "all",
  };
  const tree = ["gates.json", "tools/gloop/check.mjs", "docs/setup.md", "web/index.js", "backend/functions/a.ts", "backend/supabase/migrations/1.sql", "fixtures/v1/a.json", "apps/ios/App/A.swift", "apps/android/app/A.kt"];
  const web = lib.targetGates(doc, tree, "web", REL);
  assert.deepEqual(web.gates, ["meta", "commits", "web-unit", "web-e2e", "backend-unit", "testdb"], "its own gates, the shared backend's, the always-gates");
  assert.deepEqual(web.leftOut, ["ios-unit", "ios-ui-phone", "android-unit", "android-ui-phone"], "also not through fixtures/**: those gates are the apps'");
  assert.deepEqual(lib.targetGates(doc, tree, "ios", REL).gates, ["meta", "commits", "ios-unit", "ios-ui-phone", "backend-unit", "testdb"]);
  // a file no rule matches: every gate, as in check.mjs, except another target's own; inside another target's paths it does not count
  assert.deepEqual(lib.targetGates(doc, [...tree, "apps/ios/Unknown.xyz"], "web", REL).gates, web.gates);
  const odd = lib.targetGates(doc, [...tree, "Makefile"], "web", REL);
  assert.deepEqual([odd.gates, odd.unknown], [web.gates, ["Makefile"]]);
  assert.deepEqual(lib.targetGates({ ...doc, paths: doc.paths.filter((r) => r.match !== "backend/**") }, ["web/index.js", "backend/functions/a.ts"], "web", REL).gates, Object.keys(doc.gates), "no app in the tree: an unmatched file selects every gate");
  assert.deepEqual(lib.targetGates(GATES, ["web/index.js", "gates.json", "apps/ios/App/A.swift"], "web", REL).leftOut, ["ios-unit", "ios-ui"]);

  const p = suggest({ base: null, files: [], gatesJson: doc, rel: REL, today: "2030-01-10", full: web });
  assert.deepEqual([p.level, p.gates], ["full", web.gates]);
  assert.equal(runCommand(p), "node tools/gloop/check.mjs --gate meta commits web-unit web-e2e backend-unit testdb");
  assert.match(p.reasons.join("\n"), /full for this target is every gate that covers it \(6 of 10\); left out, because only another target's files select them: ios-unit, ios-ui-phone, android-unit, android-ui-phone/);

  // end to end: the stamp the website's first release needs, and the tag that records it
  const root = project(t);
  const plan = JSON.parse(tool(root, "release-plan.mjs", "--target", "web", "--json").out);
  assert.deepEqual([plan.level, plan.gates], ["full", ["meta", "web-unit"]]);
  stamp(root, ["meta", "web-unit"]);
  assert.equal(tool(root, "release-check.mjs", "--target", "web").code, 0, "green without ios-unit and ios-ui");
  assert.equal(tool(root, "release-check.mjs", "--target", "ios").code, 1, "the same stamp is not enough for the app");
  assert.equal(tool(root, "version.mjs", "tag", "--target", "web", "--gates", "full").code, 0);
  assert.equal(tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "full", "--build", "1").code, 1, "full for ios needs the ios gates");
});

const base = { commit: "a".repeat(40), label: "ship/ios/0.1.0-1" };
const fullGreen = { commit: "b".repeat(40), date: "2030-01-08" };
const green = { commit: "b".repeat(40), level: "full" };

test("release-plan: an ordinary change selects gates by path (changes)", () => {
  const files = [{ path: "web/index.js", diff: "" }, { path: "docs/a.md", diff: "" }];
  const p = suggest({ base, files, directFiles: files, greenAncestor: green, lastFullGreen: fullGreen, today: "2030-01-10", gatesJson: GATES, rel: REL });
  assert.equal(p.level, "changes");
  assert.deepEqual(p.gates, ["meta", "web-unit"]);
});

test("release-plan: a stale full run, a settings path or a non-version edit of a version file force full", () => {
  const files = [{ path: "web/index.js", diff: "" }];
  const common = { base, directFiles: files, greenAncestor: green, gatesJson: GATES, rel: REL, today: "2030-01-20" };
  assert.equal(suggest({ ...common, files, lastFullGreen: fullGreen }).level, "full", "12 days since the last full run");
  assert.equal(suggest({ ...common, files, lastFullGreen: null }).level, "full", "never ran full");
  const fresh = { ...common, today: "2030-01-09", lastFullGreen: fullGreen };
  assert.equal(suggest({ ...fresh, files: [{ path: "web/package-lock.json", diff: "" }] }).level, "full");
  assert.equal(suggest({ ...fresh, files: [{ path: "apps/ios/project.yml", diff: '+    DEVELOPMENT_TEAM: "X"' }] }).level, "full");
  assert.equal(suggest({ ...fresh, files: [{ path: "tools/gloop/check.mjs", diff: "" }] }).level, "full");
});

test("release-plan: only version lines and docs since a green commit is direct", () => {
  const files = [
    { path: "apps/android/app/build.gradle.kts", diff: "--- a/x\n+++ b/x\n@@ -14 +14 @@\n-    versionCode = 1\n+    versionCode = 2" },
    { path: "docs/release-notes.md", diff: "" },
  ];
  const o = { base, files, directFiles: files, lastFullGreen: fullGreen, today: "2030-01-09", gatesJson: GATES, rel: REL };
  const p = suggest({ ...o, greenAncestor: green });
  assert.equal(p.level, "direct");
  assert.deepEqual(p.gates, ["meta"]);
  assert.equal(suggest({ ...o, greenAncestor: null, directFiles: null }).level, "changes", "no green commit to lean on");
});

test("classify and versionOnly", () => {
  const d = (...ls) => ["diff --git a/f b/f", "--- a/f", "+++ b/f", "@@ -1 +1 @@", ...ls].join("\n");
  assert.ok(lib.versionOnly(d('-        MARKETING_VERSION: "0.1.0"', '+        MARKETING_VERSION: "0.2.0"'), "ios"));
  assert.ok(lib.versionOnly(d('-        CURRENT_PROJECT_VERSION: "1"', '+        CURRENT_PROJECT_VERSION: "2"'), "ios"));
  assert.ok(lib.versionOnly(d("-        versionCode = 1", "+        versionCode = 2", '-        versionName = "0.1.0"', '+        versionName = "0.2.0"'), "android"));
  assert.ok(lib.versionOnly(d('-  "version": "0.1.0",', '+  "version": "0.2.0",'), "web"));
  // a line that merely mentions a version word is a change to the build (each of these passed the old, unanchored pattern)
  for (const [surface, minus, plus] of [
    ["android", "        versionCode = 1", "        versionCode = 2; android.buildFeatures.buildConfig = false"],
    ["android", "        versionCode = 1", "        versionCode = computeVersionCode()"],
    ["android", '        versionName = "0.1.0"', '        versionName = "0.1.0" + System.getenv("X")'],
    ["android", '    implementation("a:b:1.0") // versionCode', '    implementation("evil:lib:9.9") // versionCode'],
    ["web", '    "left-pad": "1.0.0",', '    "left-pad": "9.9.9", "version": "1.0.0",'],
    ["web", '  "version": "0.1.0",', '  "version": "0.2.0", "scripts": {"postinstall": "x"},'],
    ["ios", '        MARKETING_VERSION: "0.1.0"', '        MARKETING_VERSION: "0.2.0", OTHER_SWIFT_FLAGS: "-DDEBUG"'],
    ["ios", '        OTHER: "CURRENT_PROJECT_VERSION"', '        OTHER: "x CURRENT_PROJECT_VERSION"'],
  ]) assert.ok(!lib.versionOnly(d(`-${minus}`, `+${plus}`), surface), `${surface}: ${plus}`);
  assert.ok(!lib.versionOnly(d('+        MARKETING_VERSION: "0.2.0"', "+        OTHER: 1"), "ios"));
  assert.ok(!lib.versionOnly(d('+        MARKETING_VERSION: "0.2.0"'), "ios"), "a version line added, none removed, is not a bump");
  assert.ok(!lib.versionOnly(d("-        versionCode = 1"), "android"), "a version line deleted is not a bump");
  assert.ok(!lib.versionOnly(d("-        versionCode = 1", "+        versionCode = 2"), "web"), "the pattern of another surface does not count");
  assert.ok(!lib.versionOnly(d("-        versionCode = 1", "+        versionCode = 2"), undefined), "an unknown surface is never version-only");
  assert.ok(!lib.versionOnly(d("-        versionCode = 1", "+        versionCode = 2", "++ sneaky()"), "android"), "a changed line that looks like a file header still counts");
  assert.ok(!lib.versionOnly("", "ios"));
  assert.equal(classify({ path: "web/index.js", diff: "" }, GATES, REL).tier, "changes");
  assert.equal(classify({ path: "docs/readme.md", diff: "" }, GATES, REL).tier, "direct", "gates.json alone says what cannot change the build");
  assert.equal(classify({ path: "README.md", diff: "" }, GATES, REL).tier, "changes", "no rule, no exemption");
});

test("versions: parse, rewrite, next, upward only", () => {
  const gradle = 'versionCode = 41\n    versionName = "1.2.3"\n';
  assert.deepEqual(lib.parseVersion("android", gradle), { version: "1.2.3", build: 41 });
  assert.deepEqual(lib.parseVersion("ios", 'MARKETING_VERSION: "0.1.0"'), { version: "0.1.0", build: null });
  assert.equal(lib.parseVersion("web", "{}"), null);
  assert.equal(rewrite("android", gradle, { build: 42 }), 'versionCode = 42\n    versionName = "1.2.3"\n');
  assert.equal(rewrite("android", gradle, { version: "1.3.0" }), 'versionCode = 41\n    versionName = "1.3.0"\n');
  assert.equal(nextVersion("0.9.4", "minor"), "0.10.0");
  assert.equal(nextVersion("0.9.4", "patch"), "0.9.5");
  assert.equal(nextVersion("0.9.4", "1.0.0"), "1.0.0");
  assert.throws(() => nextVersion("0.9.4", "0.9.4"), /greater/);
  assert.throws(() => nextVersion("0.10.0", "0.9.9"), /greater/);
  assert.throws(() => nextVersion("0.9.4", "1.0"), /x\.y\.z/);
});

test("tag annotation round-trips through parseTagNote", () => {
  const msg = tagMessage({ target: "ios", version: "0.1.0", build: 3, gates: "full", green: ["meta", "ios-ui"], date: "2030-01-09", note: "first" });
  assert.deepEqual(lib.parseTagNote(msg), { level: "full", date: "2030-01-09", gates: ["meta", "ios-ui"] });
  assert.equal(lib.parseTagNote(tagMessage({ target: "ios", version: "0.1.0", build: 4, gates: "direct", green: [], date: "2030-01-09" })).date, null);
  assert.equal(lib.tagName("android", "0.1.0", 7), "ship/android/0.1.0-7");
});

test("evaluate: every check blocks on its own", () => {
  const ok = {
    hotfix: false, head: "h".repeat(40), tree: "t".repeat(40), level: "changes", need: ["meta"], runCommand: "x",
    integrationRef: "origin/dev", onIntegration: true, productionRef: "origin/main", onProduction: false,
    baseLabel: "origin/main", commitCount: 2, alreadyReleased: false, dirty: [], localTree: "t".repeat(40),
    stamp: { ok: true }, ledger: { installed: true, ok: true }, untested: [],
    target: "ios", remote: "origin", remoteExists: true, pushed: true, placeholders: [], identifier: "com.acme.app",
  };
  assert.equal(evaluate(ok).ok, true);
  const blocked = (patch) => evaluate({ ...ok, ...patch }).checks.filter((c) => !c.ok).map((c) => c.id);
  assert.deepEqual(blocked({ onIntegration: false }), ["integration"]);
  assert.deepEqual(blocked({ alreadyReleased: true }), ["not-released"]);
  assert.deepEqual(blocked({ dirty: ["web/x.js"] }), ["clean"]);
  assert.deepEqual(blocked({ localTree: "u".repeat(40) }), ["local-tree"]);
  assert.deepEqual(blocked({ stamp: { ok: false, missing: ["meta"] } }), ["stamp"]);
  assert.deepEqual(blocked({ ledger: { installed: true, ok: false, detail: "fn:hello changed" } }), ["ledger"]);
  assert.deepEqual(blocked({ untested: [{ sha: "1".repeat(40), subject: "fix: x" }] }), ["fix-tests"]);
  assert.deepEqual(blocked({ ledger: { installed: false } }), []);
  assert.deepEqual(blocked({ hotfix: true, onIntegration: false, onProduction: true }), []);
  assert.deepEqual(blocked({ hotfix: true, onProduction: false }), ["integration"]);
  assert.deepEqual(blocked({ remoteExists: false, pushed: false, onIntegration: false }), ["remote", "integration", "pushed"], "a repository with no remote releases nothing");
  assert.deepEqual(blocked({ pushed: false }), ["pushed"]);
  assert.deepEqual(blocked({ placeholders: ["bundleId"], identifier: "com.example.acme" }), ["identifier"], "the installer's placeholder id never reaches a store");
  assert.deepEqual(blocked({ target: "android", placeholders: ["bundleId"] }), [], "another surface's placeholder does not block this one");
  assert.deepEqual(blocked({ target: "web", placeholders: ["bundleId", "androidPackage"] }), []);
});

test("parseStatusZ: NUL records, so renamed, quoted and oddly named paths are all listed", () => {
  assert.deepEqual(parseStatusZ(" M web/a.js\0?? web/new file.js\0D  web/old.js\0A  web/new\nline.js\0"), ["web/a.js", "web/new file.js", "web/old.js", "web/new\nline.js"]);
  assert.deepEqual(parseStatusZ(""), []);
});

test("release-plan: the command it prints runs the gates it lists", () => {
  assert.equal(runCommand({ level: "full", gates: ["meta", "web-unit"] }), "node tools/gloop/check.mjs --all");
  assert.equal(runCommand({ level: "changes", gates: ["meta", "web-unit"] }), "node tools/gloop/check.mjs --gate meta web-unit");
  assert.equal(runCommand({ level: "direct", gates: ["meta"] }), "node tools/gloop/check.mjs --gate meta");
});

test("summary: grouping, consent and store preconditions", () => {
  const c = (sha, subject, feature) => ({ sha, subject, body: feature ? `${subject}\n\nFeature: ${feature}\n` : subject, files: [] });
  assert.deepEqual(groupByFeature([c("1", "feat: a", "list"), c("2", "chore: b"), c("3", "fix: c", "list"), c("4", "feat: d", "login")]), [
    { feature: "list", items: [{ sha: "1", subject: "feat: a" }, { sha: "3", subject: "fix: c" }] },
    { feature: "login", items: [{ sha: "4", subject: "feat: d" }] },
    { feature: "(no Feature trailer)", items: [{ sha: "2", subject: "chore: b" }] },
  ]);
  // no path writes its own go. A website release is asked unless the owner's ruling is on record.
  const web = { target: "web", go: true, hotfix: false, ledgerInstalled: true, hasBackend: true };
  assert.match(consent(web), /ask the owner for a go.*webAutoRelease is not true.*go\.mjs --go .* -- node tools\/gloop\/release-web\.mjs release --expect <sha>$/, "default: asked");
  assert.match(consent({ ...web, head: "c".repeat(40) }), /--what "release website c{8}" -- node tools\/gloop\/release-web\.mjs release --expect c{40}$/, "the command names the commit");
  assert.match(consent({ ...web, autoWeb: true }), /ask the owner.*docs\/decisions\.md does not record/, "a config flag alone is not the owner's ruling");
  assert.match(consent({ ...web, autoWeb: true, rulingRecorded: true }), /no go and no prompt.*Run exactly this line, from the project root: `node tools\/gloop\/release-web\.mjs release --expect <sha>`.*refuses on any blocker.*A hotfix or a rollback still needs the owner's go/);
  assert.equal(webAuto({ ...web, autoWeb: true, rulingRecorded: true }).auto, true);
  assert.equal(webAuto({ ...web, autoWeb: true, rulingRecorded: true, hotfix: true }).auto, false);
  assert.equal(webAuto({ ...web, autoWeb: true, rulingRecorded: true, rollback: true }).auto, false);
  assert.equal(webAuto({ ...web, autoWeb: true, rulingRecorded: true, ledgerInstalled: false }).auto, false);
  assert.equal(webAuto({ ...web, autoWeb: "true", rulingRecorded: true }).auto, false, "only the boolean true");
  assert.match(consent({ ...web, hotfix: true, autoWeb: true, rulingRecorded: true }), /release-web\.mjs hotfix --expect <sha>$/);
  assert.match(consent({ target: "ios", go: true, hotfix: false, ledgerInstalled: true, hasBackend: true }), /owner's go in this session/);
  assert.match(consent({ target: "ios", go: false }), /do not ask/);
  for (const c of [consent(web), consent({ ...web, autoWeb: true, rulingRecorded: true })]) assert.doesNotMatch(c, /standing rule|git push/);
  assert.equal(nightlyBlocker("2030-01-09T03:00:00Z RED meta"), 'the last nightly check was red: "2030-01-09T03:00:00Z RED meta". Look at its report before releasing; a rerun that is green clears this');
  assert.equal(nightlyBlocker("2030-01-09 GREEN"), null);
  assert.deepEqual(pushArgv({ remote: "origin", sha: "abc", production: "main" }), ["push", "origin", "abc:refs/heads/main"]);
  assert.deepEqual(pushArgv({ remote: "origin", sha: "abc", production: "main", replace: "def" }), ["push", "--force-with-lease=refs/heads/main:def", "origin", "abc:refs/heads/main"]);

  const now = "2030-01-10";
  assert.deepEqual(storeBlockers({ target: "web", laneFile: false, lastCheck: null, maxAgeDays: 7, now }), []);
  assert.equal(storeBlockers({ target: "ios", laneFile: false, lastCheck: null, maxAgeDays: 7, now }).length, 2);
  assert.equal(storeBlockers({ target: "ios", laneFile: true, lastCheck: { at: "2030-01-09T00:00:00Z", exit: 0 }, maxAgeDays: 7, now }).length, 0);
  assert.match(storeBlockers({ target: "ios", laneFile: true, lastCheck: { at: "2030-01-09T00:00:00Z", exit: 1 }, maxAgeDays: 7, now })[0], /failed/);
  assert.match(storeBlockers({ target: "ios", laneFile: true, lastCheck: { at: "2029-12-01T00:00:00Z", exit: 0 }, maxAgeDays: 7, now })[0], /older/);
  const recs = [{ at: "2030-01-01", target: "ios", lane: "check", exit: 1 }, { at: "2030-01-02", target: "ios", lane: "check", exit: 0 }, { at: "2030-01-03", target: "android", lane: "check", exit: 1 }];
  assert.equal(lastStoreCheck(recs, "ios").exit, 0);
});

test("target paths: another surface's files do not count; shared files count for everyone", () => {
  assert.ok(lib.forTarget("web/index.js", "web", REL));
  assert.ok(!lib.forTarget("apps/ios/App/A.swift", "web", REL));
  assert.ok(lib.forTarget("apps/ios/App/A.swift", "ios", REL));
  assert.ok(lib.forTarget("backend/supabase/functions/hello/index.ts", "web", REL));
  assert.ok(lib.forTarget("shared/vectors/x.json", "android", REL));
  assert.ok(lib.forTarget("gates.json", "ios", REL));
});

test("summary: open owner steps of the release pieces are blockers", () => {
  const steps = [
    { id: "asc-app-record", piece: "release-ios", done: false, text: "Create the app record", leadTime: "15 minutes" },
    { id: "play-app-created", piece: "release-android", done: false, text: "Create the Play app" },
    { id: "git-remote", piece: "core", done: false, text: "Create the remote" },
  ];
  assert.deepEqual(ownerStepBlockers(steps, "ios"), ["owner step `asc-app-record` is not done: Create the app record (lead time: 15 minutes)", "owner step `git-remote` is not done: Create the remote"]);
  assert.equal(ownerStepBlockers(steps, "android").length, 2);
  assert.deepEqual(ownerStepBlockers(steps, "web"), ["owner step `git-remote` is not done: Create the remote"]);
  // the surface's own piece counts (a missing team id stops the archive); steps needed only later do not block
  const more = [...steps, { id: "ios-team-id", piece: "ios", done: false, text: "Give the team id" }, { id: "beta-review-contact", piece: "release-ios", done: false, text: "External contact" }, { id: "web-domain", piece: "web", done: false, text: "Domain" }];
  const o = ownerSteps(more, "ios");
  assert.deepEqual(o.blocking.map((x) => x.match(/`([^`]+)`/)[1]), ["asc-app-record", "git-remote", "ios-team-id"]);
  assert.deepEqual(o.later.map((x) => x.match(/`([^`]+)`/)[1]), ["beta-review-contact"]);
  assert.deepEqual(ownerSteps(more, "web").blocking.map((x) => x.match(/`([^`]+)`/)[1]), ["git-remote", "web-domain"], "no remote blocks every target");
  assert.deepEqual(ownerSteps([{ id: "android-system-image", piece: "android", done: false, text: "x" }, { id: "play-app-content", piece: "release-android", done: false, text: "y" }], "android"), { blocking: [], later: ["owner step `play-app-content` is not done: y"] });
});

test("store: lane table and argument rules", () => {
  assert.equal(parseStore(["ios", "check"]).kind, "read");
  assert.equal(parseStore(["ios", "beta", "changelog:hello world"]).kind, "upload");
  assert.equal(parseStore(["ios", "external", "build:7", "changelog:x"]).kind, "distribute");
  assert.equal(parseStore(["android", "internal", "aab:/abs/app.aab", "--hotfix"]).hotfix, true);
  assert.throws(() => parseStore(["android", "internal", "aab:app/build/app.aab"]), /absolute/);
  assert.throws(() => parseStore(["ios", "listing"]), /unknown ios lane/);
  assert.throws(() => parseStore(["ios", "create_app"]), /unknown ios lane/);
  assert.throws(() => parseStore(["ios", "constructor"]), /unknown ios lane/);
  assert.throws(() => parseStore(["web", "check"]), /unknown platform/);
  assert.throws(() => parseStore(["ios", "beta", "--force"]), /unknown flag/);
  assert.throws(() => parseStore(["ios", "beta", "oops"]), /key:value/);
  assert.equal(LANES.android.production, undefined, "there is no production lane");
});

test("store: arguments are a map; fastlane gets the map, never the raw words", () => {
  // the file that is checked is the file that is sent: a second aab: is refused, not forwarded
  assert.throws(() => parseStore(["android", "internal", "aab:/checked.aab", "aab:/other.aab"]), /aab: is given twice/);
  assert.throws(() => parseStore(["ios", "external", "build:7", "build:8", "changelog:x"]), /build: is given twice/);
  // only keys the lane accepts
  assert.throws(() => parseStore(["android", "internal", "aab:/a.aab", "track:production"]), /android internal does not take track:/);
  assert.throws(() => parseStore(["ios", "beta", "external:true"]), /ios beta does not take external:/, "external testers go through beta_external or external");
  assert.throws(() => parseStore(["ios", "upload", "ipa:/a.ipa", "api_key_path:/x.json"]), /does not take api_key_path:/);
  assert.throws(() => parseStore(["ios", "check", "verbose:true"]), /takes: no arguments/);
  // Play tracks: an allow-list, and production never
  assert.deepEqual(parseStore(["android", "closed", "aab:/a.aab"]).fastlane, ["android", "closed", "aab:/a.aab", "track:alpha"]);
  assert.throws(() => parseStore(["android", "closed", "aab:/a.aab", "track:production"]), /track:production is refused/);
  assert.throws(() => parseStore(["android", "closed", "aab:/a.aab", "track:Production"]), /track:production is refused/);
  assert.throws(() => parseStore(["android", "closed", "aab:/a.aab", "track:beta"]), /not on the list of closed-testing tracks/);
  assert.equal(parseStore(["android", "closed", "aab:/a.aab", "track:beta"], { closedTracks: ["alpha", "beta"] }).args.track, "beta");
  assert.throws(() => parseStore(["android", "closed", "aab:/a.aab", "track:production"], { closedTracks: ["production"] }), /refused/, "not even when someone lists it");
  // values are checked by kind
  assert.throws(() => parseStore(["android", "internal", "aab:/a.aab", "first_release:yes"]), /must be true or false/);
  assert.throws(() => parseStore(["android", "internal", "aab:/a.aab", "locale:en-US\nx"]), /locale/);
  assert.throws(() => parseStore(["ios", "external", "build:7", "changelog:x", "group:a\"; rm"]), /plain name/);
  assert.throws(() => parseStore(["ios", "beta_external"]), /needs changelog:/);
  assert.deepEqual(parseStore(["ios", "beta", "--hotfix", "changelog:a: b"]).fastlane, ["ios", "beta", "changelog:a: b"]);
});

// ── end to end in a temp repo with a bare remote ────────────────────────────
test("release-check: refuses without a stamp, passes with one, refuses when the tree moves on", (t) => {
  const root = project(t);
  commit(root, "feat(web): list\n\nFeature: list", { "web/index.js": "export const a = 2;\n", "web/tests/list.test.mjs": "// test\n" });
  let r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /BLOCKED stamp: no stamp for tree/);
  assert.match(r.out, /→ run: node tools\/gloop\/check\.mjs --gate meta web-unit\b/, "the website's first release does not wait for the apps' gates");
  assert.match(r.out, /scope full/, "first release: no production branch yet");
  assert.match(r.out, /RESULT: blocked/);

  stamp(root);
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /RESULT: may release \(this speaks for the tree only/);

  // a stamp that lacks a required gate is not enough
  commit(root, "feat(web): more", { "web/index.js": "export const a = 3;\n" });
  stamp(root, ["meta", "ios-unit", "ios-ui"]);
  r = tool(root, "release-check.mjs", "--target", "web", "--json");
  assert.equal(r.code, 1);
  assert.deepEqual(JSON.parse(r.out).checks.find((c) => c.id === "stamp").ok, false, "web-unit is missing; the apps' gates do not stand in for it");
});

test("release-check: no remote, or a commit that was never pushed, is blocked (it said 'may release' before)", (t) => {
  const lonely = project(t, { remote: false });
  stamp(lonely);
  let r = tool(lonely, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /BLOCKED remote: this repository has no remote named origin/);
  assert.match(r.out, /BLOCKED integration/);
  assert.match(r.out, /BLOCKED pushed/);

  const root = project(t);
  stamp(root);
  assert.equal(tool(root, "release-check.mjs", "--target", "web").code, 0);
  commitLocal(root, "feat(web): only here", { "web/index.js": "export const a = 2;\n", "web/tests/a.test.mjs": "//\n" });
  stamp(root);
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /BLOCKED integration: \w+ is not on origin\/dev/, "the local branch has it; the pushed one does not");
  assert.match(r.out, /BLOCKED pushed: \w+ is in no branch of origin/);
  g(root, "push", "-q", "origin", "dev");
  assert.equal(tool(root, "release-check.mjs", "--target", "web").code, 0);
});

test("release-check: a staged rename, a quoted name and a placeholder id are all seen", (t) => {
  const root = project(t);
  stamp(root);
  // git status without -z prints a rename as "old -> new" and quotes odd names; both used to slip through
  g(root, "mv", "web/index.js", "web/renamed.js");
  let r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /BLOCKED clean: 2 uncommitted or untracked file\(s\): (web\/index\.js, web\/renamed\.js|web\/renamed\.js, web\/index\.js)/);
  g(root, "mv", "web/renamed.js", "web/index.js");
  write(root, "web/na\u00efve \"x\".js", "1\n");
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.match(r.out, /BLOCKED clean: 1 uncommitted or untracked file\(s\): web\/na\u00efve "x"\.js/);
  rmSync(join(root, "web/na\u00efve \"x\".js"));
  // a file hidden behind an arrow in its own name must not read as a rename into a gate-free path
  write(root, "web/a -> docs/x.md", "1\n");
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1, "it is under web/, whatever its name says");
  rmSync(join(root, "web/a -> docs"), { recursive: true });

  const cfg = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8"));
  commit(root, "chore: ids", { "gloop.config.json": JSON.stringify({ ...cfg, bundleId: "com.example.acme", placeholders: { bundleId: true } }, null, 2) });
  stamp(root);
  r = tool(root, "release-check.mjs", "--target", "ios");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /BLOCKED identifier: bundleId is still the installer's placeholder \(com\.example\.acme\)/);
  assert.equal(tool(root, "release-check.mjs", "--target", "android").code, 0, "android's id is real");
  assert.equal(tool(root, "release-check.mjs", "--target", "web").code, 0);
});

test("release-check: fix without a test, dirty tree, go-log edits, wrong branch, already released, unknown flag", (t) => {
  const root = project(t);
  stamp(root);
  prod(root);                                      // production = the skeleton, released with a full green run
  const fix = commit(root, "fix(web): crash on empty list", { "web/index.js": "export const a = 4;\n" });
  stamp(root);
  let r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /BLOCKED fix-tests: .*fix\(web\): crash on empty list/);
  assert.match(r.out, /scope changes/);
  assert.match(r.out, /ok {6}stamp/);

  commit(root, `test(web): empty list\n\nCovers-Fix: ${fix.slice(0, 10)}`, { "web/tests/empty.test.mjs": "// red before the fix\n" });
  stamp(root, ["meta", "web-unit"]);
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 0, r.out);

  appendFileSync(join(root, "docs/setup.md"), "edit\n");
  write(root, "ops/go-log.jsonl", "{}\n");
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 0, `gate-free paths do not block: ${r.out}`);
  write(root, "web/scratch.js", "1\n");
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1);
  assert.match(r.out, /BLOCKED clean: 1 uncommitted or untracked file\(s\): web\/scratch.js/);
  rmSync(join(root, "web/scratch.js"));
  g(root, "checkout", "-q", "--", "docs/setup.md");
  rmSync(join(root, "ops"), { recursive: true });

  g(root, "checkout", "-q", "-b", "feat/side");
  commit(root, "feat(web): side\n\nFeature: side", { "web/side.js": "1\n", "web/tests/side.test.mjs": "//\n" });
  stamp(root, ["meta", "web-unit"]);
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1);
  assert.match(r.out, /BLOCKED integration: .* is not on origin\/dev/);
  assert.match(r.out, /ok {6}pushed/);

  g(root, "checkout", "-q", "dev");
  prod(root);
  r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(r.code, 1);
  assert.match(r.out, /BLOCKED not-released: .*nothing to release/);

  assert.equal(tool(root, "release-check.mjs", "--target", "web", "--force").code, 2);
  assert.equal(tool(root, "release-check.mjs").code, 2);
  assert.equal(tool(root, "release-plan.mjs", "--target", "tv").code, 2);
});

test("release-plan: an app change does not make a website release wait for device gates", (t) => {
  const root = project(t);
  stamp(root);
  prod(root);
  commit(root, "feat(ios): screen\n\nFeature: screen", { "apps/ios/App/Screen.swift": "// s\n", "apps/ios/AppUITests/ScreenUITests.swift": "// t\n" });
  commit(root, "feat(web): page\n\nFeature: page", { "web/page.js": "1\n", "web/tests/page.test.mjs": "//\n" });
  const web = JSON.parse(tool(root, "release-plan.mjs", "--target", "web", "--json").out);
  assert.equal(web.level, "changes");
  assert.deepEqual(web.gates, ["meta", "web-unit"]);
  assert.deepEqual(web.files, ["web/page.js", "web/tests/page.test.mjs"]);
  const ios = JSON.parse(tool(root, "release-plan.mjs", "--target", "ios", "--json").out);
  assert.equal(ios.level, "full", "no ios release yet");
  const out = tool(root, "release-summary.mjs", "--target", "web").out;
  assert.match(out, /page\n {4}- feat\(web\): page/);
  assert.doesNotMatch(out, /feat\(ios\)/);
});

test("release-check --hotfix: from the pushed production branch, not from integration", (t) => {
  const root = project(t);
  stamp(root);
  prod(root);
  commit(root, "feat(web): unfinished\n\nFeature: big", { "web/big.js": "1\n" });
  g(root, "checkout", "-q", "-b", "hotfix/crash", "main");
  commitLocal(root, "fix(web): crash", { "web/index.js": "export const a = 9;\n", "web/tests/crash.test.mjs": "//\n" });
  stamp(root, ["meta", "web-unit"]);
  assert.equal(tool(root, "release-check.mjs", "--target", "web").code, 1, "not on integration");
  let r = tool(root, "release-check.mjs", "--target", "web", "--hotfix");
  assert.equal(r.code, 1, "the hotfix branch is pushed before it is released");
  assert.match(r.out, /BLOCKED pushed/);
  g(root, "push", "-q", "origin", "hotfix/crash");
  r = tool(root, "release-check.mjs", "--target", "web", "--hotfix");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /hotfix: .* descends from origin\/main/);
});

test("release-summary: generated text, feature groups, verdict, consent, and the copy left on disk", (t) => {
  const root = project(t);
  stamp(root);
  prod(root);
  commit(root, "feat(web): list\n\nFeature: list", { "web/index.js": "export const a = 5;\n", "web/tests/list.test.mjs": "//\n" });
  commit(root, "docs: notes", { "docs/notes.md": "n\n" });
  let r = tool(root, "release-summary.mjs", "--target", "web");
  assert.equal(r.code, 1);
  assert.match(r.out, /^RELEASE SUMMARY · web · generated /);
  assert.match(r.out, /Status: blocked by 1 item\(s\)/);
  assert.match(r.out, /Verdict: no go\n$/);
  assert.match(r.out, /Consent: no go: fix the blockers first/);

  stamp(root, ["meta", "web-unit"]);
  r = tool(root, "release-summary.mjs", "--target", "web");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Version: web 0\.1\.0 · commit [0-9a-f]{8}/);
  assert.match(r.out, /Production address: https:\/\/acme\.example/);
  assert.match(r.out, /Status: ready to ship/);
  assert.match(r.out, /Gate scope: changes/);
  assert.match(r.out, /Changes since origin\/main \(2 commit\(s\) that touch web or shared paths[^\n]*\):\n {2}list\n {4}- feat\(web\): list \([0-9a-f]{8}\)\n {2}\(no Feature trailer\)\n {4}- docs: notes/);
  assert.match(r.out, /Consent: ask the owner for a go in this session \(release\.webAutoRelease is not true/);
  assert.doesNotMatch(r.out, /standing rule|without asking/);
  assert.match(r.out, /Verdict: go\n$/);
  assert.equal(readFileSync(join(root, ".gloop/release/web.txt"), "utf8"), r.out, "a later session finds what was shown to the owner");

  r = tool(root, "release-summary.mjs", "--target", "web", "--blocker", "the owner has not seen the new page");
  assert.equal(r.code, 1);
  assert.match(r.out, /Blockers:\n {2}- the owner has not seen the new page/);

  // an app target with no lanes and no credential check is never "go", and says what is permanent
  r = tool(root, "release-summary.mjs", "--target", "ios");
  assert.equal(r.code, 1);
  assert.match(r.out, /piece release-ios is not installed/);
  assert.match(r.out, /credential check has never passed/);
  assert.match(r.out, /FIRST UPLOAD: the first uploaded build fixes this version train/);
  assert.match(r.out, /Version: ios 0\.1\.0 \(build number = the store's latest/);
});

test("release-summary fails closed: unreadable owner steps, no production address, a red night", (t) => {
  const root = project(t);
  stamp(root);
  assert.equal(tool(root, "release-summary.mjs", "--target", "web").code, 0, "baseline: go");
  assert.deepEqual(pendingOwnerSteps(root).error, null);

  // the owner-step list cannot be read: that is a blocker, not "no open steps"
  const setup = join(root, "tools/gloop/setup.mjs");
  const real = readFileSync(setup, "utf8");
  for (const [body, why] of [['process.exit(1);\n', /setup\.mjs pending exited 1/], ['console.log("not json");\n', /not JSON/], ['console.log(JSON.stringify({ ok: true }));\n', /did not print a list of steps/]]) {
    writeFileSync(setup, body);
    const r = tool(root, "release-summary.mjs", "--target", "web");
    assert.equal(r.code, 1, body);
    assert.match(r.out, /owner steps could not be read: /);
    assert.match(r.out, why);
    assert.match(r.out, /Verdict: no go/);
  }
  rmSync(setup);
  assert.match(tool(root, "release-summary.mjs", "--target", "web").out, /owner steps could not be read: tools\/gloop\/setup\.mjs is missing/);
  writeFileSync(setup, real);
  assert.equal(tool(root, "release-summary.mjs", "--target", "web").code, 0);

  // an open step that every release needs
  writeFileSync(setup, 'console.log(JSON.stringify([{ id: "git-remote", piece: "core", done: false, text: "Create the remote" }]));\n');
  assert.match(tool(root, "release-summary.mjs", "--target", "web").out, /owner step `git-remote` is not done/);
  writeFileSync(setup, real);

  write(root, ".gloop/nightly/nightly.log", "2030-01-08 GREEN\n2030-01-09 RED web-unit\n");
  let r = tool(root, "release-summary.mjs", "--target", "web");
  assert.equal(r.code, 1);
  assert.match(r.out, /the last nightly check was red/);
  rmSync(join(root, ".gloop/nightly"), { recursive: true });

  const cfg = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8"));
  for (const url of [undefined, "http://acme.example", "https://<address>  x"]) {
    commit(root, "chore: address", { "gloop.config.json": JSON.stringify({ ...cfg, web: { url } }, null, 2), "docs/n.md": `${url}\n` });
    stamp(root);
    r = tool(root, "release-summary.mjs", "--target", "web");
    assert.equal(r.code, 1, String(url));
    assert.match(r.out, /the production address is not recorded/);
  }
});

test("release-check: the ledger check is always ledger.mjs --check, never a command from the project's config", (t) => {
  const root = project(t);
  const marker = join(root, ".gloop", "config-command-ran");
  const cfg = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8"));
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ ...cfg, release: { ...(cfg.release || {}), ledgerCheck: ["touch", marker] } }, null, 2));
  mkdirSync(join(root, ".gloop"), { recursive: true });
  writeFileSync(join(root, "tools/gloop/ledger.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, ".gloop", "ledger-args"))}, process.argv.slice(2).join(" "));\nconsole.log("ledger: stand-in says drift");\nprocess.exit(1);\n`);
  const r = tool(root, "release-check.mjs", "--target", "web");
  assert.equal(existsSync(marker), false, "the command named in release.ledgerCheck was not run");
  assert.equal(readFileSync(join(root, ".gloop", "ledger-args"), "utf8"), "--check");
  assert.match(r.out + r.err, /BLOCKED ledger: deployed backend differs from the repo: ledger: stand-in says drift/);
  assert.equal("ledgerCheck" in lib.RELEASE_DEFAULTS, false, "the key is gone");
});

// ── release-web.mjs: the procedure that moves the production branch ─────────
const goTool = (root, words, what, script, args, env = {}) => goLine(root, ["--go", words, "--what", what, "--", "node", `tools/gloop/${script}`, ...args], { env: { ...process.env, GLOOP_GO_ID: "", ...env } });
const remoteHead = (root, branch) => sh(root, "git", ["ls-remote", "origin", `refs/heads/${branch}`]).out.split(/\s/)[0] || null;
const web = (root, mode, sha) => tool(root, "release-web.mjs", mode, "--expect", sha);
const goWeb = (root, words, mode, sha) => goTool(root, words, `${mode} website`, "release-web.mjs", [mode, "--expect", sha]);

test("release-web: the first word is the mode and the commit is named; the piece guards every acting form and not the dry run", (t) => {
  for (const argv of [[], ["--expect", "a".repeat(40), "release"], ["release"], ["release", "--expect"], ["release", "--expect", "main"], ["release", "--expect", "HEAD"],
    ["release", "--expect", "abc123"], ["release", "--expect", "a".repeat(40), "--dry-run"], ["--hotfix"], ["--rollback", "a".repeat(40)], ["--dry-run", "release"], ["push", "--expect", "a".repeat(40)]]) {
    assert.throws(() => parseCommand(argv), (e) => e.usage === true, argv.join(" ") || "(no arguments)");
  }
  assert.deepEqual(parseCommand(["hotfix", "--expect", "abcdef1"]), { mode: "hotfix", expect: "abcdef1", dryRun: false, hotfix: true });
  assert.deepEqual(parseCommand(["--dry-run", "--hotfix"]), { mode: "hotfix", expect: null, dryRun: true, hotfix: true });
  const root = project(t);
  assert.equal(tool(root, "release-web.mjs").code, 2, "no arguments: usage, nothing done");
  assert.equal(tool(root, "release-web.mjs", "--expect", g(root, "rev-parse", "HEAD"), "release").code, 2);

  const pieceFile = join(HERE, "..", "piece.json");   // only in the skills repo; an installed project has the rules in its settings
  if (!existsSync(pieceFile)) return;
  const piece = JSON.parse(readFileSync(pieceFile, "utf8"));
  // hotfix and rollback always ask. `release` has no static ask rule: an ask rule wins over the guard hook's
  // answer and would prompt even under the owner's standing ruling (release.webAutoRelease). The guard decides
  // that form by the key, so it is on the guard's list instead.
  for (const mode of ["hotfix", "rollback"]) assert.ok(piece.permissions.ask.includes(`Bash(node tools/gloop/release-web.mjs ${mode} *)`), `ask rule for ${mode}`);
  assert.ok(!piece.permissions.ask.some((r) => /release-web\.mjs release/.test(r)), "a static ask rule for release would defeat the owner's ruling");
  assert.deepEqual(piece.guard.rules, [{ script: "release-web.mjs", sub: ["release"] }]);
  assert.ok(!piece.permissions.ask.some((r) => /release-web\.mjs( \*)?\)$/.test(r)), "no rule for the bare script: it would also ask for (and the guard would block) the dry run");
  assert.ok(piece.readOnly.includes("release-web.mjs --dry-run"));
});

test("release-web: refuses when red, needs a go, creates the production branch on a first release, then releases on top", (t) => {
  const root = project(t);
  const first = g(root, "rev-parse", "HEAD");
  // red summary: nothing moves, with or without a go
  let r = goWeb(root, "owner: ship the site", "release", first);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /BLOCKED stamp/);
  assert.match(r.err, /NOT RUN\. The summary above has 1 blocker\(s\); origin\/main was not moved/);
  assert.doesNotMatch(r.err, /features\.mjs/, "no features piece: no request line");
  assert.equal(remoteHead(root, "main"), null);

  stamp(root);
  // green, but no go: the message is the exact command, commit included
  r = web(root, "release", first);
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /NOT RUN \(.*not started by tools\/gloop\/go\.mjs/);
  assert.ok(r.err.includes(`go.mjs --go "<the owner's words>" --what "release website ${first.slice(0, 8)}" -- node tools/gloop/release-web.mjs release --expect ${first}`), r.err);
  assert.ok(r.err.includes(`Consent: ask the owner for a go in this session`) && r.err.includes(`-- node tools/gloop/release-web.mjs release --expect ${first}`), "the summary names the same command");
  assert.equal(remoteHead(root, "main"), null);
  r = tool(root, "release-web.mjs", "--dry-run");
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /dry run: would push \w+ to origin refs\/heads\/main\. Needs the owner's go/);
  assert.ok(r.err.includes(`node tools/gloop/release-web.mjs release --expect ${first}`));
  assert.equal(remoteHead(root, "main"), null);
  // a go for another command line is not a go for this one; nor is a go for another commit's command
  r = goTool(root, "owner: check", "plan", "release-plan.mjs", ["--target", "web"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(web(root, "release", first).code, 3);
  assert.equal(web(root, "release", "0".repeat(40)).code, 1, "a commit that does not exist");
  assert.equal(remoteHead(root, "main"), null);

  // the first release: the branch does not exist on the remote yet (`git push origin <sha>:main` fails there)
  assert.notEqual(sh(root, "git", ["push", "--dry-run", "origin", `${first}:main`]).code, 0, "the form the procedure used to document");
  r = goWeb(root, "owner: ship the site", "release", first);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /first release: the branch is created/);
  assert.match(r.err, new RegExp(`prod-check\\.mjs --configured --expect ${first} --wait 300`), "the address comes from web.url");
  assert.equal(remoteHead(root, "main"), first);

  // already released
  assert.equal(goWeb(root, "owner: again", "release", first).code, 1);

  // the next release, by a short id
  const second = commit(root, "feat(web): page\n\nFeature: page", { "web/page.js": "1\n", "web/tests/page.test.mjs": "//\n" });
  stamp(root, ["meta", "web-unit"]);
  r = goWeb(root, "owner: ship the page", "release", second.slice(0, 10));
  assert.equal(r.code, 0, r.err);
  assert.equal(remoteHead(root, "main"), second);
  assert.match(r.err, new RegExp(`version\\.mjs tag --target web --gates changes --base ${first.slice(0, 8)}`));
  const log = readFileSync(join(root, "ops/go-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(log.at(-1).exit, 0);
  assert.equal(log.at(-1).go, "owner: ship the page");
});

test("release-web: the go is for one commit; a commit that arrives after the owner said yes is not released", (t) => {
  const root = project(t);
  const approved = g(root, "rev-parse", "HEAD");
  stamp(root);
  // the owner saw the summary for `approved` and said yes; before the command runs, another commit lands and is green
  const later = commit(root, "feat(web): arrived later\n\nFeature: later", { "web/later.js": "1\n", "web/tests/later.test.mjs": "//\n" });
  stamp(root);
  assert.equal(tool(root, "release-web.mjs", "--dry-run").code, 0, "the later commit is green on its own");
  const r = goWeb(root, "owner: yes, release it", "release", approved);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, new RegExp(`NOT RUN\\. --expect names ${approved.slice(0, 8)}, but the commit that was checked and would be pushed is ${later.slice(0, 8)}`));
  assert.equal(remoteHead(root, "main"), null, "nothing moved");
  // and the go that was given for `approved` does not open the command for `later`
  assert.equal(web(root, "release", later).code, 3);
  assert.equal(remoteHead(root, "main"), null);
});

test("release-web: webAutoRelease runs without a go only with the owner's ruling on record, never for a hotfix or rollback", (t) => {
  const root = project(t);
  const cfg = JSON.parse(readFileSync(join(root, "gloop.config.json"), "utf8"));
  // The installer's record of the engine files (sha256), as engine.lock.json holds it in a real project.
  const engine = () => Object.fromEntries(readdirSync(join(root, "tools/gloop")).filter((f) => f.endsWith(".mjs")).map((f) => [`tools/gloop/${f}`, createHash("sha256").update(readFileSync(join(root, "tools/gloop", f))).digest("hex")]));
  const first = commit(root, "chore: auto release", { "gloop.config.json": JSON.stringify({ ...cfg, release: { webAutoRelease: true } }, null, 2), "tools/gloop/engine.lock.json": JSON.stringify({ pieces: { release: { files: engine() } } }) });
  stamp(root);
  let r = web(root, "release", first);
  assert.equal(r.code, 3, "the flag alone is not the ruling");
  assert.match(r.err, /docs\/decisions\.md does not record the owner's ruling \(one line, exactly `YYYY-MM-DD webAutoRelease: approved`, written by the owner\)/);
  // Only the exact form is a ruling: a mention, a sentence, a question or another word after the colon is not.
  for (const [i, text] of ["- webAutoRelease: to be decided.", "- 2025-01-01 webAutoRelease: the owner lets a green website release go out unasked.", "- 2025-01-01 webAutoRelease: approved?", "- 2025-01-01 webAutoRelease: approved for docs changes only",
    "- 2025-01-01 webautorelease: approved", "- 2025-01-01: webAutoRelease approved", "> quoted: 2025-01-01 webAutoRelease: approved"].entries()) {
    const head = commit(root, `docs: mention ${i}`, { "docs/decisions.md": `# Decisions\n${text}\n` });
    stamp(root);
    r = web(root, "release", head);
    assert.equal(r.code, 3, `taken as the ruling: ${text}`);
    assert.match(r.err, /does not record the owner's ruling/);
  }
  assert.equal(remoteHead(root, "main"), null);
  // A ruling records what the owner decided: a date that is not in the calendar, or one after today, is refused,
  // and such a line switches the ruling off even next to an older approval (`2027-01-01 … approved`).
  for (const [i, [text, problem]] of [["- 2025-13-45 webAutoRelease: approved", "is not a calendar date"], ["- 2025-02-30 webAutoRelease: approved", "is not a calendar date"],
    ["- 2025-01-01 webAutoRelease: approved\n- 2999-01-01 webAutoRelease: approved", "is dated after today \\(\\d{4}-\\d{2}-\\d{2}\\)"]].entries()) {
    const head = commit(root, `docs: refused date ${i}`, { "docs/decisions.md": `# Decisions\n${text}\n` });
    stamp(root);
    r = web(root, "release", head);
    assert.equal(r.code, 3, `taken as the ruling: ${text}`);
    assert.match(r.err, new RegExp(`release\\.webAutoRelease is true but a ruling line in docs/decisions\\.md is refused: \`${text.split("\n").at(-1).slice(2)}\` ${problem}`));
  }
  assert.equal(remoteHead(root, "main"), null);
  assert.equal(dateProblem("2026-06-01", "2026-06-01"), null, "today is not ahead");
  assert.equal(dateProblem("2026-06-02", "2026-06-01"), "is dated after today (2026-06-01)");
  assert.equal(dateProblem("2024-02-29", "2026-06-01"), null);
  assert.equal(dateProblem("2025-02-29", "2026-06-01"), "is not a calendar date");
  assert.equal(dateProblem("2025-00-10", "2026-06-01"), "is not a calendar date");
  assert.deepEqual(rulingOf("- 2025-01-01 webAutoRelease: approved\n- 2027-01-01 webAutoRelease: approved\n", "2026-12-29"), { date: "2027-01-01", state: "refused", line: "2027-01-01 webAutoRelease: approved", problem: "is dated after today (2026-12-29)" });
  assert.equal(rulingOf("- 2027-01-01 webAutoRelease: revoked\n- 2025-01-01 webAutoRelease: approved\n", "2026-12-29").state, "refused", "a revocation dated ahead does not quietly leave the approval standing");
  assert.equal(rulingOf("- 2026-12-29 webAutoRelease: approved\n", "2026-12-29").state, "approved");
  assert.equal(webAuto({ target: "web", go: true, ledgerInstalled: true, hasBackend: true, autoWeb: true, rulingRecorded: false, rulingRefused: "`2027-01-01 webAutoRelease: approved` is dated after today (2026-12-29)" }).auto, false);
  assert.deepEqual(rulingOf("- 2025-01-01 webAutoRelease: approved\n- 2025-02-01 webAutoRelease: revoked\n"), { date: "2025-02-01", state: "revoked", line: "2025-02-01 webAutoRelease: revoked" });
  assert.equal(rulingOf("- 2025-02-01 webAutoRelease: revoked\n- 2025-01-01 webAutoRelease: approved\n").state, "revoked", "the most recent date decides, wherever the line stands");
  assert.equal(rulingOf("2025-01-01 webAutoRelease: revoked\n2025-01-01 webAutoRelease: approved\n").state, "approved", "same date: the later line");
  assert.equal(rulingOf("* 2025-01-01 webAutoRelease: approved  \n").line, "2025-01-01 webAutoRelease: approved");
  assert.equal(rulingOf("nothing here\n"), null);
  // A later revocation wins over an approval: asked.
  let head = commit(root, "docs: approved, then revoked", { "docs/decisions.md": "# Decisions\n- 2025-01-01 webAutoRelease: approved\n- 2025-03-01 webAutoRelease: revoked\n" });
  stamp(root);
  r = web(root, "release", head);
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /the most recent ruling in docs\/decisions\.md revokes it \(`2025-03-01 webAutoRelease: revoked`\)/);
  // The ruling in its exact form again, but an engine file is not what the installer wrote: no automatic release.
  const ruling = "# Decisions\n- 2025-01-01 webAutoRelease: approved\n- 2025-03-01 webAutoRelease: revoked\n- 2025-04-01 webAutoRelease: approved\n";
  const plan = readFileSync(join(root, "tools/gloop/release-plan.mjs"), "utf8");
  head = commit(root, "docs: ruling, and an edited engine file", { "docs/decisions.md": ruling, "tools/gloop/release-plan.mjs": `${plan}\n// edited after install\n` });
  stamp(root);
  r = web(root, "release", head);
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /release\.webAutoRelease does not apply: an engine file differs from tools\/gloop\/engine\.lock\.json \(tools\/gloop\/release-plan\.mjs\)/);
  assert.match(tool(root, "release-web.mjs", "--dry-run").err, /Needs the owner's go \(release\.webAutoRelease does not apply: an engine file differs/);
  assert.equal(remoteHead(root, "main"), null);
  const ruled = commit(root, "chore: engine file as installed", { "tools/gloop/release-plan.mjs": plan });
  stamp(root);
  assert.equal(web(root, "release", first).code, 1, "also unasked, only the named commit goes out");
  assert.equal(remoteHead(root, "main"), null);
  r = web(root, "release", ruled);
  assert.equal(r.code, 0, r.err);
  assert.equal(remoteHead(root, "main"), ruled);
  const line = JSON.parse(readFileSync(join(root, "ops/go-log.jsonl"), "utf8").trim().split("\n").at(-1));
  assert.equal(line.auto, "release.webAutoRelease");
  assert.equal(line.ruling, "2025-04-01 webAutoRelease: approved", "the auto line cites the ruling it rests on");
  assert.equal("go" in line, false, "an auto line never stands in for a go");
  assert.equal(core.verifyGo(root, { script: "release-web.mjs", args: ["release", "--expect", ruled], id: line.id }).ok, false);

  // rollback: always asked; only to a commit that was live before; pinned to the head it replaces
  assert.equal(web(root, "rollback", first).code, 3);
  assert.equal(remoteHead(root, "main"), ruled);
  r = goWeb(root, "owner: roll back", "rollback", first);
  assert.equal(r.code, 0, r.err);
  assert.equal(remoteHead(root, "main"), first);
  g(root, "checkout", "-q", "-b", "side", first);
  const side = commit(root, "feat(web): side", { "web/side.js": "1\n" });
  r = goWeb(root, "owner: roll back", "rollback", side);
  assert.equal(r.code, 1);
  assert.match(r.err, /never sideways/);
  assert.equal(remoteHead(root, "main"), first);

  // hotfix: asked even with the ruling
  commitLocal(root, "chore: the go log");
  g(root, "checkout", "-q", "-b", "hotfix/x", first);
  const fix = commit(root, "fix(web): crash", { "web/index.js": "export const a = 9;\n", "web/tests/crash.test.mjs": "//\n" });
  stamp(root);
  r = web(root, "hotfix", fix);
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /a hotfix always needs the owner's go/);
  assert.ok(r.err.includes(`-- node tools/gloop/release-web.mjs hotfix --expect ${fix}`));
  assert.equal(goWeb(root, "owner: ship the fix", "hotfix", fix).code, 0);
  assert.equal(remoteHead(root, "main"), fix);
});

test("version: show, bump, bump --build, tag records the green gates and feeds the next plan", (t) => {
  const root = project(t);
  let r = tool(root, "version.mjs", "show");
  assert.match(r.out, /ios\s+0\.1\.0/);
  assert.match(r.out, /android\s+0\.1\.0 \(build 1\)/);

  r = tool(root, "version.mjs", "tag", "--target", "android", "--gates", "full");
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot record "full green"/);
  stamp(root);
  r = tool(root, "version.mjs", "tag", "--target", "android", "--gates", "full");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /tagged ship\/android\/0\.1\.0-1/);
  assert.match(g(root, "tag", "-l", "--format=%(contents)", "ship/android/0.1.0-1"), /gates: full green \d{4}-\d\d-\d\d\ngreen: meta web-unit ios-unit ios-ui/);
  assert.equal(tool(root, "version.mjs", "tag", "--target", "android", "--gates", "full").code, 1, "an existing tag is not moved");
  assert.equal(tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "none").code, 1, "ios needs --build");
  assert.equal(tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "none", "--build", "1").code, 0);

  assert.equal(tool(root, "version.mjs", "bump", "--build").code, 0);
  assert.match(readFileSync(join(root, "apps/android/app/build.gradle.kts"), "utf8"), /versionCode = 2\n\s+versionName = "0\.1\.0"/);
  commit(root, "release: 0.1.0 build 2");
  rmSync(join(root, ".gloop"), { recursive: true });        // stamps are local; the tag alone must carry the green record
  r = tool(root, "release-plan.mjs", "--target", "android", "--json");
  const plan = JSON.parse(r.out);
  assert.equal(plan.level, "direct", plan.reasons.join("\n"));
  assert.deepEqual(plan.gates, ["meta"]);

  r = tool(root, "version.mjs", "bump", "--minor");
  assert.equal(r.code, 0, r.err);
  assert.match(readFileSync(join(root, "apps/ios/project.yml"), "utf8"), /MARKETING_VERSION: "0\.2\.0"/);
  assert.match(readFileSync(join(root, "apps/android/app/build.gradle.kts"), "utf8"), /versionName = "0\.2\.0"/);
  assert.match(readFileSync(join(root, "web/package.json"), "utf8"), /"version": "0\.1\.0"/, "the site keeps its own version");
  assert.equal(tool(root, "version.mjs", "bump", "0.1.5").code, 1, "downward");
  assert.equal(tool(root, "version.mjs", "bump").code, 2);
  assert.equal(tool(root, "version.mjs", "bump", "--major").code, 2);
});

test("version tag: a website whose package.json has no version is tagged by date and commit", (t) => {
  const root = project(t);
  const head = commit(root, "chore: the web seed has no version field", { "web/package.json": '{\n  "name": "acme-web",\n  "private": true\n}\n' });
  const r = tool(root, "version.mjs", "tag", "--target", "web", "--gates", "none");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`tagged ship/web/\\d{4}\\.\\d\\d\\.\\d\\d-${head.slice(0, 8)} `));
  assert.match(tool(root, "release-summary.mjs", "--target", "web").out, /Version: web \(no "version" in web\/package\.json: the release is identified by its commit and date\)/);
  g(root, "rm", "-q", "web/package.json");
  commit(root, "chore: no site");
  assert.equal(tool(root, "version.mjs", "tag", "--target", "web", "--gates", "none").code, 1, "no website at all is still an error");
});

// ── store.mjs ───────────────────────────────────────────────────────────────
function storeProject(t) {
  const root = project(t);
  const out = realpathSync(mkdtempSync(join(tmpdir(), "gloop-store-")));   // outside the repo: fake tools and artifacts
  t.after(() => rmSync(out, { recursive: true, force: true }));
  // a fake fastlane: records how it was called; a building lane writes an artifact and reports it as the real lanes do
  writeFileSync(join(out, "fastlane"), `#!/bin/bash
printf '%s|' "$(pwd)" >> "${join(out, "calls.log")}"; printf '%s ' "$@" >> "${join(out, "calls.log")}"; echo >> "${join(out, "calls.log")}"
if [ -n "\${GLOOP_BUILD_RESULT}" ] && [ -z "\${FAKE_NO_BUILD}" ]; then
  printf '%s' "\${FAKE_ARTIFACT_CONTENT:-bundle}" > "${join(out, "app.bin")}"
  printf '{"artifact":"%s","version":"0.1.0","build":"%s"}' "${join(out, "app.bin")}" "\${FAKE_BUILD:-7}" > "\${GLOOP_BUILD_RESULT}"
fi
printf '%s' "\${GLOOP_BUILD_FLOORS}" > "${join(out, "floors.json")}"
[ -n "\${FAKE_EDIT}" ] && echo "// edited during the build" >> "\${FAKE_EDIT}"
exit \${FAKE_FASTLANE_EXIT:-0}
`);
  chmodSync(join(out, "fastlane"), 0o755);
  commit(root, "chore: lanes", { "apps/ios/fastlane/Fastfile": "# lanes\n", "apps/android/fastlane/Fastfile": "# lanes\n" });
  const env = (extra = {}) => { const e = { ...process.env, PATH: `${out}:${process.env.PATH}`, ...extra }; if (!("GLOOP_GO_ID" in extra)) delete e.GLOOP_GO_ID; return e; };
  const STORE = join(root, "tools/gloop/store.mjs");
  return {
    root, out, artifact: join(out, "app.bin"),
    calls: () => (existsSync(join(out, "calls.log")) ? readFileSync(join(out, "calls.log"), "utf8").trim().split("\n").map((l) => l.trim()) : []),
    store: (a, extra) => sh(root, process.execPath, [STORE, ...a], { env: env(extra) }),
    viaGo: (words, a, extra) => goLine(root, ["--go", words, "--what", `store ${a[0]} ${a[1]}`, "--", "node", "tools/gloop/store.mjs", ...a], { env: env(extra) }),
    uploads: () => (existsSync(join(root, ".gloop/store-uploads.jsonl")) ? readFileSync(join(root, ".gloop/store-uploads.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
    floors: () => JSON.parse(readFileSync(join(out, "floors.json"), "utf8")),
    builds: () => (existsSync(join(root, ".gloop/store-builds.jsonl")) ? readFileSync(join(root, ".gloop/store-builds.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
    STORE,
  };
}

test("store consent: a parent process named go.mjs is not consent; only core's open go-log entry for exactly this command is", (t) => {
  const p = storeProject(t);
  let r = p.store(["ios", "beta"]);
  assert.equal(r.code, 3, r.err);
  assert.match(r.err, /NOT RUN \(.*not started by tools\/gloop\/go\.mjs/);
  assert.equal(p.store(["ios", "deliver"]).code, 2);

  // the spoof an earlier check accepted: any parent whose command line contains "go.mjs"
  mkdirSync(join(p.out, "spoof"));
  writeFileSync(join(p.out, "spoof", "go.mjs"), `import { spawnSync } from "node:child_process";\nconst r = spawnSync(process.argv[2], process.argv.slice(3), { stdio: "inherit" });\nprocess.exit(r.status ?? 1);\n`);
  r = sh(p.root, process.execPath, [join(p.out, "spoof", "go.mjs"), process.execPath, p.STORE, "ios", "check"], { env: { ...process.env, PATH: `${p.out}:${process.env.PATH}`, GLOOP_GO_ID: "" } });
  assert.equal(r.code, 3, "a parent called go.mjs proves nothing");
  assert.deepEqual(p.calls(), []);

  // What makes a go valid is core's verifyGo, tested in core. Here: this script asks it, for exactly its own command.
  assert.equal(p.store(["ios", "check"], { GLOOP_GO_ID: "made-up" }).code, 3, "an id nobody logged");
  assert.deepEqual(p.calls(), [], "fastlane never started");

  // through the real go.mjs
  r = p.viaGo("owner: check the keys", ["ios", "check"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(p.calls(), [`${join(p.root, "apps/ios")}|ios check`]);
  const used = JSON.parse(readFileSync(join(p.root, "ops/go-log.jsonl"), "utf8").trim().split("\n").at(-1)).id;
  assert.equal(p.store(["ios", "check"], { GLOOP_GO_ID: used }).code, 3, "a go that has finished covers no second run");
  r = p.store(["ios", "beta", "first_upload:true"], { GLOOP_GO_ID: used });
  assert.equal(r.code, 3, "a go for the read-only check is not a go for the upload");
  assert.equal(p.calls().length, 1);
  assert.equal(sh(p.root, process.execPath, [join(p.root, "tools/gloop/go.mjs"), "--what", "x", "--", "node", "tools/gloop/store.mjs", "ios", "check"]).code, 3, "go.mjs without --go runs nothing");
  assert.equal(p.calls().length, 1);
});

test("a release that stops short names the request record when the features piece is installed; a dry run does not", (t) => {
  const root = project(t);
  writeFileSync(join(root, "tools/gloop/features.mjs"), "// stand-in: only its presence is read\n");
  let r = goWeb(root, "owner: ship the site", "release", g(root, "rev-parse", "HEAD"));
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /features\.mjs request add --kind release-web --words "<the owner's words>" --stopped "\d+ blocker\(s\) in the release summary"/);
  r = tool(root, "release-web.mjs", "--dry-run");
  assert.equal(r.code, 1, r.err);
  assert.doesNotMatch(r.err, /request add/, "a dry run is a look, not a request that stopped");

  // no remote at all: the dry run still lists every blocker (it printed one line about the remote and nothing else)
  const lonely = project(t, { remote: false });
  writeFileSync(join(lonely, "tools/gloop/features.mjs"), "// stand-in\n");
  r = tool(lonely, "release-web.mjs", "--dry-run");
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /BLOCKED remote: this repository has no remote named origin/);
  assert.match(r.err, /BLOCKED stamp/);
  assert.match(r.err, /Blockers[^\n]*\n(  - [^\n]*\n){3,}/, "the blocker list, not one line");
  assert.match(r.err, /dry run: NOT RUN\. The summary above has \d+ blocker\(s\)/);
  assert.doesNotMatch(r.err, /request add/);
  r = goWeb(lonely, "owner: ship the site", "release", g(lonely, "rev-parse", "HEAD"));
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /BLOCKED remote/);
  assert.match(r.err, /features\.mjs request add --kind release-web/, "a real request that stopped is recorded, also without a remote");

  const p = storeProject(t);
  writeFileSync(join(p.root, "tools/gloop/features.mjs"), "// stand-in\n");
  r = p.viaGo("owner: ship it", ["ios", "beta", "changelog:first build"]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /features\.mjs request add --kind release-ios --words "<the owner's words>" --stopped "release-check is red for ios beta"/);
});

test("store: a red release-check stops an upload before fastlane starts; a green one uploads and records the build", (t) => {
  const p = storeProject(t);
  let r = p.viaGo("owner: check the keys", ["ios", "check"]);
  assert.equal(r.code, 0, r.err);
  const rec = JSON.parse(readFileSync(join(p.root, ".gloop/store-checks.jsonl"), "utf8").trim());
  assert.deepEqual([rec.target, rec.lane, rec.exit], ["ios", "check", 0]);

  r = p.viaGo("owner: ship it", ["ios", "beta", "changelog:first build"]);
  assert.equal(r.code, 1, "no stamp → release-check red → no upload");
  assert.match(r.err, /BLOCKED stamp/);
  assert.match(r.err, /release-check is red; ios beta was not started/);
  assert.equal(p.calls().length, 1, "fastlane was not called for the upload");

  const tree = stamp(p.root);
  r = p.viaGo("owner: ship it", ["ios", "beta", "changelog:first build"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(p.calls().at(-1), `${join(p.root, "apps/ios")}|ios beta changelog:first build`);
  const b = p.builds();
  assert.deepEqual([b.length, b[0].target, b[0].lane, b[0].tree, b[0].build, b[0].commit, b[0].exit], [1, "ios", "beta", tree, "7", g(p.root, "rev-parse", "HEAD"), 0]);
  assert.match(b[0].sha256, /^[0-9a-f]{64}$/);

  // a duplicate key never reaches fastlane, with a go or without
  r = p.viaGo("owner: upload", ["android", "internal", `aab:${p.artifact}`, "aab:/somewhere/else.aab"]);
  assert.equal(r.code, 2, r.err);
  assert.match(r.err, /aab: is given twice/);
  r = p.viaGo("owner: upload", ["android", "closed", `aab:${p.artifact}`, "track:production"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /track:production is refused/);
  assert.equal(p.calls().length, 2);
});

test("store: a build number names one artifact (the number choice, and what the records must show before a build is sent out)", () => {
  const b = (build, sha256, more = {}) => ({ target: "ios", version: "0.1.0", build: String(build), sha256, tree: "t1", commit: "c1", ...more });
  // the number choice: the store's latest + 1 would hand build 3's number to the next artifact when 3 never arrived
  assert.deepEqual(buildFloors([b(1, "a"), b(3, "c"), b(2, "b"), b(9, "z", { target: "android" }), b(5, "e", { version: "0.2.0" }), b("x", "bad"), { target: "ios", build: "7" }], "ios"), { "0.1.0": 3, "0.2.0": 5 });
  assert.equal(nextBuildNumber(2, 3), 4, "the store has 2, this machine already made 3 (its upload failed): the next is 4, not 3 again");
  assert.equal(nextBuildNumber(6, 3), 7, "the store is ahead (another machine uploaded)");
  assert.equal(nextBuildNumber(0, undefined), 1);

  assert.equal(artifactOfBuild([b(3, "c"), b(3, "c")], { target: "ios", version: "0.1.0", build: "3" }).ok, true, "the same artifact recorded twice is one artifact");
  const two = artifactOfBuild([b(3, "c"), b(3, "d")], { target: "ios", version: "0.1.0", build: "3" });
  assert.equal(two.ok, false);
  assert.match(two.why, /build 3 of 0\.1\.0 is recorded with 2 different artifacts/);
  assert.equal(artifactOfBuild([b(3, "c", { version: "0.2.0" })], { target: "ios", version: "0.1.0", build: "3" }).ok, false, "the same number in another version is another build");

  const q = { target: "ios", version: "0.1.0", build: "3", tree: "t1" };
  const up = (more = {}) => ({ target: "ios", version: "0.1.0", build: "3", sha256: "c", tree: "t1", at: "2030-01-01", by: "confirm", ...more });
  assert.match(matchUpload([b(3, "c")], [], q).why, /no confirmed upload is on record for build 3 of 0\.1\.0/);
  assert.equal(matchUpload([b(3, "c")], [up()], q).ok, true);
  assert.equal(matchUpload([b(3, "c")], [up({ sha256: "other" })], q).ok, false, "an upload record for another artifact");
  assert.equal(matchUpload([b(3, "c")], [up({ tree: "t2" })], q).ok, false, "an upload record for another tree");
  assert.equal(matchUpload([b(3, "c")], [up({ build: "4" })], q).ok, false);
  assert.match(matchUpload([b(3, "c")], [up()], { ...q, tree: "t9" }).why, /was built from tree t1 .*the tree that was checked is t9/);
  assert.match(matchUpload([b(3, "c"), b(3, "d")], [up()], q).why, /2 different artifacts/, "two artifacts under one number: refused even with an upload on record");
  assert.match(matchUpload([], [up()], q).why, /not in the build record/, "an upload record alone proves nothing");
});

test("store: a lane that fails after the build leaves the build but no upload; external needs the upload confirmed", (t) => {
  const p = storeProject(t);
  stamp(p.root);
  // the lane built, and failed afterwards (the upload itself, or the wait for Apple's processing)
  let r = p.viaGo("owner: ship it", ["ios", "beta", "changelog:x"], { FAKE_FASTLANE_EXIT: "1", FAKE_BUILD: "3" });
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /THE LANE FAILED \(exit 1\) AFTER THE BUILD.*no upload is recorded.*ios confirm build:3/);
  assert.deepEqual(p.builds().map((b) => [b.build, b.exit]), [["3", 1]]);
  assert.deepEqual(p.uploads(), [], "a failed lane confirms no upload");
  // a lane that failed before building records nothing; and it was told which numbers are taken
  r = p.viaGo("owner: ship it", ["ios", "beta", "changelog:x"], { FAKE_FASTLANE_EXIT: "1", FAKE_NO_BUILD: "1" });
  assert.equal(r.code, 1);
  assert.equal(p.builds().length, 1);
  assert.deepEqual(p.floors(), { "0.1.0": 3 }, "the next build lane cannot reuse 3 for another artifact");

  // sending it out by number is refused: nothing shows that the store holds this artifact
  const calls = p.calls().length;
  r = p.viaGo("owner: send build 3 to the external testers", ["ios", "external", "build:3", "changelog:what to test"]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /NOT RUN\. no confirmed upload is on record for build 3 of 0\.1\.0.*ios confirm build:3/);
  assert.equal(p.calls().length, calls, "fastlane was not started");

  // the read-only confirm lane asks the store; only a yes is recorded
  r = p.viaGo("owner: check whether 3 arrived", ["ios", "confirm", "build:3"], { FAKE_FASTLANE_EXIT: "1" });
  assert.equal(r.code, 1);
  assert.deepEqual(p.uploads(), []);
  assert.equal(p.viaGo("owner: check whether 9 arrived", ["ios", "confirm", "build:9"]).code, 1, "a number this machine never built cannot be confirmed");
  r = p.viaGo("owner: check whether 3 arrived", ["ios", "confirm", "build:3"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(p.calls().at(-1), `${join(p.root, "apps/ios")}|ios confirm build:3`);
  assert.deepEqual(p.uploads().map((u) => [u.build, u.sha256, u.tree]), [["3", p.builds()[0].sha256, p.builds()[0].tree]]);

  // the release procedure tags the uploaded commit; external distribution comes after
  assert.equal(tool(p.root, "version.mjs", "tag", "--target", "ios", "--gates", "full", "--build", "3").code, 0);
  r = p.viaGo("owner: upload again", ["ios", "beta", "changelog:x"]);
  assert.equal(r.code, 1, "a NEW upload of a released commit is still refused");
  assert.match(r.err, /BLOCKED not-released/);
  r = p.viaGo("owner: send build 3 to the external testers", ["ios", "external", "build:3", "changelog:what to test"]);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /not-released/);
  assert.equal(p.calls().at(-1), `${join(p.root, "apps/ios")}|ios external build:3 changelog:what to test`);

  // one number, two artifacts (a lane file that still numbers by the store's latest): neither confirm nor external
  appendFileSync(join(p.root, ".gloop/store-builds.jsonl"), `${JSON.stringify({ ...p.builds()[0], sha256: "f".repeat(64), at: "later" })}\n`);
  r = p.viaGo("owner: send build 3", ["ios", "external", "build:3", "changelog:x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /build 3 of 0\.1\.0 is recorded with 2 different artifacts/);
  assert.equal(p.viaGo("owner: confirm 3", ["ios", "confirm", "build:3"]).code, 1);
  assert.equal(p.calls().at(-1), `${join(p.root, "apps/ios")}|ios external build:3 changelog:what to test`, "fastlane was not started again");
});

test("store: a distribute lane keeps the other checks", (t) => {
  const p = storeProject(t);
  stamp(p.root);
  assert.equal(p.viaGo("owner: ship it", ["ios", "beta", "changelog:x"], { FAKE_BUILD: "3" }).code, 0);
  assert.deepEqual(p.uploads().map((u) => [u.build, u.by]), [["3", "beta (the lane finished)"]], "an upload lane that finished is a confirmed upload");
  write(p.root, "apps/ios/App/Dirty.swift", "// x\n");
  const r = p.viaGo("owner: send build 3", ["ios", "external", "build:3", "changelog:x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /BLOCKED clean/);
});

test("store: what is uploaded is what was checked (build record: commit, tree, SHA-256)", (t) => {
  const p = storeProject(t);
  assert.equal(parseStore(["android", "internal", `aab:${p.artifact}`]).artifact, p.artifact);
  assert.throws(() => parseStore(["android", "internal"]), /needs aab:/);
  assert.throws(() => parseStore(["android", "closed", "changelog:x"]), /needs aab:/);
  assert.throws(() => parseStore(["ios", "upload"]), /needs ipa:/);
  assert.throws(() => parseStore(["ios", "upload", "ipa:build/App.ipa"]), /absolute/);
  assert.throws(() => parseStore(["ios", "external", "changelog:x"]), /needs build:/);
  assert.throws(() => parseStore(["ios", "external", "build:latest", "changelog:x"]), /must be a number/);

  // a file nobody recorded
  const treeA = stamp(p.root);
  writeFileSync(p.artifact, "built somewhere else");
  let r = p.viaGo("owner: upload", ["android", "internal", `aab:${p.artifact}`]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /NOT RUN\. artifact [0-9a-f]{12} is not in the build record/);
  assert.equal(p.calls().length, 0);

  // a build from uncommitted files is refused; a build from the committed tree is recorded
  writeFileSync(join(p.root, "apps/android/app/build.gradle.kts"), readFileSync(join(p.root, "apps/android/app/build.gradle.kts"), "utf8") + "// local edit\n");
  r = p.viaGo("owner: build", ["android", "build"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /made from a committed tree/);
  g(p.root, "checkout", "--", "apps/android/app/build.gradle.kts");
  r = p.viaGo("owner: build", ["android", "build"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(p.builds().map((b) => [b.target, b.lane, b.tree]), [["android", "build", treeA]]);

  // that file, from that tree: uploaded
  r = p.viaGo("owner: upload", ["android", "internal", `aab:${p.artifact}`]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /was built from the checked tree/);
  assert.equal(p.calls().at(-1), `${join(p.root, "apps/android")}|android internal aab:${p.artifact}`);
  const uploads = p.calls().length;

  // the file changed after the build
  writeFileSync(p.artifact, "bundle, swapped");
  r = p.viaGo("owner: upload", ["android", "internal", `aab:${p.artifact}`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not in the build record/);
  writeFileSync(p.artifact, "bundle");

  // the checked tree moved on: the old artifact no longer matches what release-check accepted
  commit(p.root, "feat(android): new screen", { "apps/android/app/New.kt": "class New\n", "apps/android/app/NewTest.kt": "class NewTest\n" });
  const treeB = stamp(p.root);
  r = p.viaGo("owner: upload", ["android", "internal", `aab:${p.artifact}`]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, new RegExp(`was built from tree ${treeA.slice(0, 8)} .*but the tree that was checked is ${treeB.slice(0, 8)}`));
  assert.equal(p.calls().length, uploads, "nothing was uploaded");

  // a build number is checked the same way (ios external)
  r = p.viaGo("owner: send to external testers", ["ios", "external", "build:7", "changelog:x"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /build 7 of 0\.1\.0 is not in the build record/);
  r = p.viaGo("owner: ship it", ["ios", "beta"], { FAKE_BUILD: "7" });
  assert.equal(r.code, 0, r.err);
  r = p.viaGo("owner: send to external testers", ["ios", "external", "build:7", "changelog:x"]);
  assert.equal(r.code, 0, r.err);
  commit(p.root, "feat(ios): more", { "apps/ios/App/More.swift": "// more\n", "apps/ios/AppTests/MoreTests.swift": "// test\n" });
  stamp(p.root);
  r = p.viaGo("owner: send to external testers", ["ios", "external", "build:7", "changelog:x"]);
  assert.equal(r.code, 1, "build 7 belongs to the earlier tree");
  assert.match(r.err, /build 7 was built from tree/);

  // the tree moves while a build runs: not recorded
  const before = p.builds().length;
  r = p.viaGo("owner: build", ["android", "build"], { FAKE_EDIT: join(p.root, "apps/android/app/New.kt") });
  assert.equal(r.code, 1);
  assert.match(r.err, /THE TREE CHANGED DURING android build/);
  assert.equal(p.builds().length, before);
});

test("green records: another target's tag is no baseline, `changes` or `full`; a stamp with every gate green is", async (t) => {
  const { greenRecords, planFromGit } = await from("release-plan.mjs");
  const root = project(t);
  prod(root);                                                  // the site as released
  const b = commit(root, "feat(web): new page", { "web/index.js": "export const a = 2;\n", "web/index.test.js": "// test\n" });
  // an iOS release was tagged here: only the gates the iOS change selected had run
  g(root, "tag", "-a", "ship/ios/0.1.0-1", "-m", "ios 0.1.0 (1)\n\ngates: changes green 2030-01-01\ngreen: meta ios-unit ios-ui");
  const head = commit(root, "docs: notes", { "docs/notes.md": "notes\n" });
  assert.deepEqual(greenRecords(root, head, GATES, "web"), [], "web-unit never ran at that tag");
  assert.deepEqual(greenRecords(root, head, GATES, "ios").map((r) => [r.commit, r.level]), [[b, "changes"]]);
  const plan = planFromGit(root, { target: "web", now: "2030-01-02" });
  assert.notEqual(plan.level, "direct", "the web change since main was never tested, so docs-only-since-the-ios-tag must not make it direct");
  assert.ok(plan.gates.includes("web-unit"));
  // "full" is every gate that covers the tagged target, so another target's full tag says nothing about the website
  g(root, "tag", "-a", "ship/android/0.1.0-1", b, "-m", "android 0.1.0 (1)\n\ngates: full green 2030-01-01\ngreen: meta");
  assert.deepEqual(greenRecords(root, head, GATES, "web"), []);
  assert.deepEqual(greenRecords(root, head, GATES, "android").map((r) => [r.commit, r.level, r.src]), [[b, "full", "ship/android/0.1.0-1"]]);
  // a stamp that shows every gate green on a committed tree counts for every target
  g(root, "checkout", "-q", b); stamp(root); g(root, "checkout", "-q", "-");
  assert.deepEqual(greenRecords(root, head, GATES, "web").map((r) => [r.commit, r.level, r.src]), [[b, "full", "stamp"]]);
});

test("version tag: `changes green` is written only when the stamp shows every gate the plan for that commit and target needs", (t) => {
  const root = project(t);
  stamp(root);
  assert.equal(tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "full", "--build", "1").code, 0);
  commit(root, "feat(ios): settings", { "apps/ios/App/Settings.swift": "// s\n", "apps/ios/AppTests/SettingsTests.swift": "// t\n" });
  stamp(root, ["meta"]);                                       // some stamp exists, but not the planned gates
  let r = tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "changes", "--build", "2");
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /cannot record "changes green": the plan for ios at \w+ \(level changes\) needs meta, ios-unit, ios-ui; the stamp for tree \w+ lacks ios-unit, ios-ui/);
  assert.equal(g(root, "tag", "-l", "ship/ios/0.1.0-2"), "");
  stamp(root, ["meta", "ios-unit", "ios-ui"]);
  r = tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "changes", "--build", "2");
  assert.equal(r.code, 0, r.err);
  assert.match(g(root, "tag", "-l", "--format=%(contents)", "ship/ios/0.1.0-2"), /gates: changes green/);

  // web: once the production branch points at the commit, the plan needs the previous release named
  const prev = g(root, "rev-parse", "HEAD");
  commit(root, "feat(web): page", { "web/index.js": "export const a = 3;\n", "web/index.test.js": "// t\n" });
  stamp(root, ["meta"]);
  prod(root);
  r = tool(root, "version.mjs", "tag", "--target", "web", "--gates", "changes");
  assert.equal(r.code, 1);
  assert.match(r.err, /Pass --base <the previous release commit>/);
  r = tool(root, "version.mjs", "tag", "--target", "web", "--gates", "changes", "--base", prev);
  assert.equal(r.code, 1);
  assert.match(r.err, /lacks web-unit/);
  stamp(root, ["meta", "web-unit"]);
  assert.equal(tool(root, "version.mjs", "tag", "--target", "web", "--gates", "changes", "--base", prev).code, 0);
});

test("release-check: a gate for a real device is not needed for a release, and a red run of it stops the release", (t) => {
  const root = project(t);
  const gates = JSON.parse(JSON.stringify(GATES));
  gates.gates["ios-ui-device"] = { cmd: "true", level: "device", when: "false" };
  gates.paths.find((p) => p.match === "apps/ios/**").gates.push("ios-ui-device");
  commit(root, "feat(ios): a screen\n\nFeature: screen", { "gates.json": JSON.stringify(gates, null, 2), "apps/ios/App/A.swift": "// a\n", "apps/ios/AppTests/ATests.swift": "// test\n" });
  const stampCheck = () => { const r = tool(root, "release-check.mjs", "--target", "ios", "--json"); return JSON.parse(r.out).checks.find((c) => c.id === "stamp"); };
  const plan = tool(root, "release-plan.mjs", "--target", "ios");
  assert.match(plan.out, /Gates required \(\d+\): (?!.*ios-ui-device).*ios-ui\b/);
  assert.match(plan.out, /Not required, run when what they test on is there \(1\): ios-ui-device; a red run of one stops the release/);
  const tree = stamp(root);   // every gate but the device one: no phone was attached
  assert.equal(stampCheck().ok, true, "the release does not wait for a phone");
  const file = join(root, ".gloop/stamps", `${tree}.json`);
  const body = JSON.parse(readFileSync(file, "utf8"));
  body.gates["ios-ui-device"] = { ok: false, at: new Date().toISOString() };
  write(root, `.gloop/stamps/${tree}.json`, JSON.stringify(body));
  assert.equal(stampCheck().ok, false, "it ran on this tree and was red");
  const tagged = tool(root, "version.mjs", "tag", "--target", "ios", "--gates", "full", "--build", "7");
  assert.equal(tagged.code, 1, tagged.out + tagged.err);
  assert.match(tagged.err, /cannot record "full green" for ios: ios-ui-device ran on this tree and was red/);
  body.gates["ios-ui-device"] = { ok: true, seconds: 1, at: new Date().toISOString() };
  write(root, `.gloop/stamps/${tree}.json`, JSON.stringify(body));
  assert.equal(stampCheck().ok, true);
});
