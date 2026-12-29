// Protects: the parity table check, the shared-vectors check and the one-sided-fix check.
// Scope: files/tools/gloop/parity.mjs against temporary directories and a temporary git repository.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { appSide, checkPr, checkTable, checkVectors, hasTestFunction, isTestPath } from "../files/tools/parity.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "../files/tools/parity.mjs");
const IOS_TEST = "apps/ios/AppUITests/HomeUITests.swift";
const AND_TEST = "apps/android/app/src/androidTest/kotlin/HomeTest.kt";

function project(rows, files = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "parity-test-")));
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  put(IOS_TEST, "final class HomeUITests: XCTestCase {\n  @MainActor\n  func testShowsToday() {}\n}\n");
  put(AND_TEST, "class HomeTest {\n  @Test fun showsToday() {}\n  @Test fun `shows a banner`() {}\n}\n");
  if (rows) put("docs/parity/behaviors.json", JSON.stringify({ behaviors: rows }));
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  return root;
}
const good = { id: "home.today", behavior: "Home shows today.", ios: `${IOS_TEST}#testShowsToday`, android: `${AND_TEST}#showsToday` };

test("a row whose tests exist on both platforms passes", () => {
  assert.deepEqual(checkTable(project([good])), { problems: [], rows: 1 });
});

test("renaming or deleting a test on one side is caught", () => {
  const r = checkTable(project([{ ...good, android: `${AND_TEST}#showsTodayRenamed` }]));
  assert.match(r.problems.join("\n"), /home\.today: android test showsTodayRenamed not found/);
  const gone = checkTable(project([{ ...good, ios: "apps/ios/AppUITests/Gone.swift#testX" }]));
  assert.match(gone.problems.join("\n"), /ios test file does not exist/);
});

test("a row needs both sides, or onlyOn with a reason", () => {
  const { ios, ...androidOnly } = good;
  assert.match(checkTable(project([androidOnly])).problems.join("\n"), /no ios test/);
  assert.deepEqual(checkTable(project([{ ...androidOnly, onlyOn: "android", reason: "system back gesture" }])).problems, []);
  assert.match(checkTable(project([{ ...androidOnly, onlyOn: "android" }])).problems.join("\n"), /come with a reason/);
  assert.match(checkTable(project([{ ...good, onlyOn: "android", reason: "x" }])).problems.join("\n"), /remove onlyOn/);
});

test("duplicate ids, missing sentence, wrong format and wrong directory are caught", () => {
  const r = checkTable(project([good, { ...good, behavior: "" }, { id: "x", behavior: "b", ios: IOS_TEST, android: `${IOS_TEST}#testShowsToday` }]));
  const text = r.problems.join("\n");
  assert.match(text, /id used twice/);
  assert.match(text, /needs "behavior"/);
  assert.match(text, /x: ios must be written <file>#<test function>/);
  assert.match(text, /x: android test must be under apps\/android\//);
});

test("a missing or broken table fails instead of passing empty", () => {
  assert.match(checkTable(project(null)).problems[0], /does not exist/);
  assert.match(checkTable(project(null, { "docs/parity/behaviors.json": "{" })).problems[0], /not valid JSON/);
});

test("test function lookup: Swift func, Kotlin fun, backtick names, no prefix matches", () => {
  assert.equal(hasTestFunction("  func testA() {", "testA"), true);
  assert.equal(hasTestFunction("@Test fun `shows a banner`() {", "shows a banner"), true);
  assert.equal(hasTestFunction("func testAB() {", "testA"), false);
  assert.equal(hasTestFunction("// testA()", "testA"), false);
});

test("every shared vector file must be read by a test on both platforms", () => {
  const vec = { "shared/vectors/days-between.json": "{}" };
  const swift = { "apps/ios/Packages/Domain/Tests/DomainTests/V.swift": 'let f = "shared/vectors/days-between.json"' };
  const kotlin = { "apps/android/domain/src/test/kotlin/V.kt": 'File(dir, "days-between.json")' };
  assert.deepEqual(checkVectors(project([good], { ...vec, ...swift, ...kotlin })), { problems: [], files: 1 });
  const r = checkVectors(project([good], { ...vec, ...swift }));
  assert.match(r.problems.join("\n"), /days-between\.json: no android test reads it/);
  // Naming the file in app code does not count; it has to be a test.
  const sneaky = checkVectors(project([good], { ...vec, ...swift, "apps/android/domain/src/main/kotlin/V.kt": '"days-between.json"' }));
  assert.equal(sneaky.problems.length, 1);
  assert.deepEqual(checkVectors(project([good])), { problems: [], files: 0 });
});

test("paths: which side a change belongs to", () => {
  assert.equal(appSide("apps/ios/App/HomeScreen.swift"), "ios");
  assert.equal(appSide("apps/ios/Packages/Domain/Sources/Domain/X.swift"), "ios");
  assert.equal(appSide("apps/android/app/src/main/kotlin/AppRoot.kt"), "android");
  assert.equal(appSide("apps/android/app/build/generated/X.kt"), null);
  assert.equal(appSide(IOS_TEST), null);
  assert.equal(appSide(AND_TEST), null);
  assert.equal(appSide("docs/parity/behaviors.json"), null);
  assert.equal(isTestPath("apps/ios/Packages/Domain/Tests/DomainTests/A.swift"), true);
  assert.equal(isTestPath("apps/android/domain/src/test/kotlin/A.kt"), true);
});

test("one-sided fix: blocked unless the table changed or a reason is given", () => {
  const ios = ["apps/ios/App/HomeScreen.swift", IOS_TEST];
  assert.equal(checkPr({ title: "fix(home): date wraps", body: "", changed: ios }).ok, false);
  assert.equal(checkPr({ title: "fix(home): date wraps", body: "", changed: [...ios, "docs/parity/behaviors.json"] }).ok, true);
  assert.equal(checkPr({ title: "fix: x", body: "text\nNo-Parity-Reason: SwiftUI-only gesture\n", changed: ios }).ok, true);
  assert.equal(checkPr({ title: "fix: x", body: "No-Parity-Reason:   ", changed: ios }).ok, false, "an empty reason is not a reason");
  assert.equal(checkPr({ title: "fix: x", body: "", changed: [...ios, "apps/android/app/src/main/kotlin/AppRoot.kt"] }).ok, true);
  assert.equal(checkPr({ title: "feat: new screen", body: "", changed: ios }).ok, true);
  assert.equal(checkPr({ title: "fix: test only", body: "", changed: [IOS_TEST] }).ok, true);
});

test("command line: check passes and fails with the right exit code; unknown input exits 2", () => {
  const ok = spawnSync(process.execPath, [SCRIPT, "check", "--root", project([good])], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /1 behaviours/);
  const bad = spawnSync(process.execPath, [SCRIPT, "check", "--root", project([{ ...good, ios: `${IOS_TEST}#testGone` }])], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^FAIL home\.today/m);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "check", "--bogus"]).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "frobnicate"]).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT]).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "check", "--base", "x"]).status, 2);
});

test("command line: pr reads the commits between base and HEAD", () => {
  const root = project([good]);
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
  delete env.PR_TITLE; delete env.PR_BODY;
  const git = (...args) => { const r = spawnSync("git", args, { cwd: root, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  git("init", "-q", "-b", "dev"); git("add", "-A"); git("commit", "-q", "-m", "chore: start");
  git("checkout", "-q", "-b", "fix/date");
  mkdirSync(join(root, "apps/ios/App"), { recursive: true });
  writeFileSync(join(root, "apps/ios/App/HomeScreen.swift"), "// changed\n");
  git("add", "-A"); git("commit", "-q", "-m", "fix(home): date wraps on small phones");
  const run = (extraEnv = {}) => spawnSync(process.execPath, [SCRIPT, "pr", "--base", "dev", "--root", root], { env: { ...env, ...extraEnv }, encoding: "utf8" });
  const blocked = run();
  assert.equal(blocked.status, 1, blocked.stdout);
  assert.match(blocked.stdout, /changes ios app code only/);
  assert.equal(run({ PR_TITLE: "fix: date", PR_BODY: "No-Parity-Reason: iOS Dynamic Type only" }).status, 0);
  git("commit", "-q", "--allow-empty", "-m", "docs: note\n\nNo-Parity-Reason: iOS Dynamic Type only");
  assert.equal(run().status, 0);
  const byDefault = spawnSync(process.execPath, [SCRIPT, "pr", "--root", root], { env, encoding: "utf8" });
  assert.equal(byDefault.status, 0, "default base is the merge base with the integration branch");
  git("branch", "-m", "dev", "trunk");
  const none = spawnSync(process.execPath, [SCRIPT, "pr", "--root", root], { env, encoding: "utf8" });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /nothing to check/);
  const unknown = spawnSync(process.execPath, [SCRIPT, "pr", "--base", "no-such-ref", "--root", root], { env, encoding: "utf8" });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, /cannot compare/);
});

test("the seed table and vectors shipped with the piece are valid JSON and well formed", () => {
  const table = JSON.parse(readFileSync(join(HERE, "../files/docs/parity/behaviors.json"), "utf8"));
  assert.equal(table.behaviors.length, 1);
  for (const side of ["ios", "android"]) assert.match(table.behaviors[0][side], /^apps\/(ios|android)\/.+#\w+$/);
  const vectors = JSON.parse(readFileSync(join(HERE, "../files/shared/vectors/days-between.json"), "utf8"));
  assert.ok(vectors.cases.length >= 10);
  for (const c of vectors.cases) assert.ok(typeof c.name === "string" && "expect" in c && typeof c.from === "string" && typeof c.to === "string");
});
