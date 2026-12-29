// Protects: the spec check (every item has a test, every fix has a learnings entry) and the results gate (a named test must have run and passed).
// Scope: files/spec.mjs: its parsers on runner output, and the installed script in temp projects run through check.mjs. No devices, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTALLER, commitAll, git, node, project, put, putJson, readJson, run, tempDir } from "../../core/test/helpers.mjs";
import { firstEntryAt, fixesWithoutLearning, jsTitles, judge, learningsTarget, namesOf, parseGuard, parseJunit, parseLearnings, parseLog, parseSpec, recordIsOf, renderEntry } from "../files/spec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// A project with the piece installed and one test gate (`unit`: node --test over test/*.test.mjs).
function specProject({ extraGates = {}, paths = [] } = {}) {
  const root = project();
  const r = run("node", [INSTALLER, "add", "spec"], { cwd: root });
  if (r.code !== 0) throw new Error(`add spec failed: ${r.all}`);
  const doc = readJson(root, "gates.json");
  const gates = { unit: { cmd: "node --test test/*.test.mjs", level: "fast" }, ...extraGates };
  // The order a project gets when the test gates are added after this piece: the results gate is not the last key.
  doc.gates = { "spec-results": doc.gates["spec-results"], spec: doc.gates.spec, ...gates };
  doc.paths = [{ match: "docs/**", gates: [] }, { match: "features/**", gates: [] }, { match: "test/**", gates: ["unit"] }, ...paths];
  doc.always = ["spec", "spec-results"];
  putJson(root, "gates.json", doc);
  put(root, "test/a.test.mjs", TEST_FILE);
  commitAll(root, "start");
  return root;
}
const TEST_FILE = `// Protects: the sample\n// Scope: pure\nimport { test } from "node:test";\ntest("signs in with a link", () => {});\ntest("a used link is refused", () => {});\n`;
const feature = (root, id, acceptance) => putJson(root, `features/${id}.json`, { schema: "gloop.feature.v1", id, title: id, risk: "low", dependsOn: [], surfaces: ["web"], ownerVerify: false, acceptance });
const item = (id, testName, spec) => ({ id, text: `${id} holds.`, test: testName, ...(spec ? { spec } : {}) });
const check = (root, args = ["--all"]) => node(root, "check.mjs", [...args, "--json"]);
const resultsLog = (root) => readFileSync(join(root, ".gloop", "logs", "spec-results.log"), "utf8");

// ── the spec ────────────────────────────────────────────────────────────────────────────────────────────────
test("spec items: an id at the start of a list entry or a heading; (later) is read; a code fence is an example", () => {
  const items = parseSpec(["# Sign in", "- **AUTH-1** A person signs in.", "* `AUTH-2`: A used link is refused.", "### LIST-12a (later) Shared lists", "1. PUSH-IOS-3 A tap opens the event.",
    "- auth-9 not an id", "Prose that mentions AUTH-1 is not an item.", "```", "- **AUTH-7** inside an example", "```", "- **AUTH-4** (Later) Passkeys."].join("\n"), "docs/spec/auth.md");
  assert.deepEqual(items.map((i) => [i.id, i.later, i.text, i.line]), [["AUTH-1", false, "A person signs in.", 2], ["AUTH-2", false, "A used link is refused.", 3], ["LIST-12a", true, "Shared lists", 4], ["PUSH-IOS-3", false, "A tap opens the event.", 5], ["AUTH-4", true, "Passkeys.", 11]]);
});

test("check: an item without a test is red until an acceptance item names it or it is marked (later)", () => {
  const root = specProject();
  put(root, "docs/spec/auth.md", "- **AUTH-1** A person signs in.\n- **AUTH-2** A used link is refused.\n- **AUTH-3** (later) Passkeys.\n");
  let r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /docs\/spec\/auth\.md:1: AUTH-1 has no test/);
  assert.match(r.out, /docs\/spec\/auth\.md:2: AUTH-2 has no test/);
  assert.doesNotMatch(r.out, /AUTH-3/);
  feature(root, "sign-in", [item("link", "unit: test/a.test.mjs :: signs in with a link", ["AUTH-1"]), item("used", "unit: test/a.test.mjs :: a used link is refused", ["AUTH-2"])]);
  r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /spec: ok · 3 item\(s\), 1 for later/);
  const list = node(root, "spec.mjs", ["list"]).out;
  assert.match(list, /AUTH-1 {2}A person signs in\.\n {4}sign-in\/link: unit: test\/a\.test\.mjs :: signs in with a link/);
  assert.match(list, /AUTH-3 \(later\) {2}Passkeys\.\n {4}not yet built/);
  // The README of the folder documents the format with examples; it is not read as spec.
  assert.equal(JSON.parse(node(root, "spec.mjs", ["list", "--json"]).out).items.length, 3);
});

test("check: an id used twice, and an id a manifest names that the spec does not have, are named", () => {
  const root = specProject();
  put(root, "docs/spec/a.md", "- **AUTH-1** One.\n");
  put(root, "docs/spec/more/b.md", "## AUTH-1 Again\n");
  feature(root, "f", [item("one", "unit: test/a.test.mjs :: signs in with a link", ["AUTH-1", "AUTH-99"])]);
  const r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /docs\/spec\/more\/b\.md:1: spec item AUTH-1 is also at docs\/spec\/a\.md:1/);
  assert.match(r.out, /features\/f\.json \(f\/one\): spec item AUTH-99 is not in docs\/spec\//);
});

// ── learnings ───────────────────────────────────────────────────────────────────────────────────────────────
const ENTRY = `## 2026-12-29 | A used link still signed in
- Symptom: A link opened twice signed the person in again.
- Cause: The token was never marked as used,
  only checked for its expiry.
- Class: A spec rule tested on the happy path only.
- Guard: unit: test/a.test.mjs :: a used link is refused
- Spec: AUTH-2
`;
test("learnings: the fields of an entry, guards listed one per line, and an example inside a fence is not an entry", () => {
  const text = `# Learnings\n\n\`\`\`\n## 2026-01-01 | an example\n- Guard: none (example)\n\`\`\`\n\n${ENTRY}\n## 2026-12-01｜Two guards\n- Symptom: s\n- Cause: c\n- Class: k\n- Guard:\n  - gate: unit\n  - rule: tools/gloop/spec.mjs\n`;
  const entries = parseLearnings(text);
  assert.equal(entries.length, 2);
  assert.deepEqual({ ...entries[0], line: 0 }, { date: "2026-12-29", title: "A used link still signed in", line: 0, symptom: "A link opened twice signed the person in again.", cause: "The token was never marked as used, only checked for its expiry.", class: "A spec rule tested on the happy path only.", guard: ["unit: test/a.test.mjs :: a used link is refused"], spec: ["AUTH-2"] });
  assert.deepEqual(entries[1].guard, ["gate: unit", "rule: tools/gloop/spec.mjs"]);
  assert.equal(entries[1].date, "2026-12-01");
  assert.equal(text.slice(firstEntryAt(text)).startsWith("## 2026-12-29"), true);
  assert.equal(firstEntryAt("# Learnings\n\ntext\n"), -1);
  assert.deepEqual(parseGuard("none (only a person can judge the wording)"), { kind: "none", why: "only a person can judge the wording" });
  assert.deepEqual(parseGuard("none"), { kind: "none", why: "" });
  assert.deepEqual(parseGuard("gate: web-e2e"), { kind: "gate", name: "web-e2e" });
  assert.deepEqual(parseGuard("rule: tools/gloop/parity.mjs"), { kind: "rule", file: "tools/gloop/parity.mjs" });
  assert.equal(parseGuard("`e2e: web/e2e/x.spec.mjs :: y`").kind, "test");
  assert.equal(parseGuard("we will be careful").kind, "unknown");
  assert.deepEqual(parseLearnings(renderEntry({ date: "2026-12-29", title: "T", symptom: "s", cause: "c", cls: "k", guards: ["gate: unit", "none (x)"], spec: ["A-1"] }))[0].guard, ["gate: unit", "none (x)"]);
});

test("check: an entry needs symptom, cause, class and a guard that exists; a spec id it names must exist; it can prove a spec item", () => {
  const root = specProject();
  put(root, "docs/spec/auth.md", "- **AUTH-2** A used link is refused.\n");
  put(root, "docs/learnings.md", `# Learnings\n\n${ENTRY}`);
  let r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 0, r.all);   // AUTH-2 is proven by the entry's guard test
  assert.match(node(root, "spec.mjs", ["list"]).out, /AUTH-2 .*\n {4}learning 2026-12-29: unit: test\/a\.test\.mjs :: a used link is refused/);
  put(root, "docs/learnings.md", ["# Learnings", "", "## No date here", "- Symptom: s", "", "## 2026-12-02 | Bad guards", "- Symptom: s", "- Cause: c", "- Class: k", "- Guard:", "  - unit: test/a.test.mjs :: no such test", "  - gate: nope", "  - rule: tools/none.mjs", "  - be careful", "  - none", "- Spec: AUTH-77",
    "", "## 2026-12-01 | Admitted", "- Symptom: s", "- Cause: c", "- Class: k", "- Guard: none (only a person can judge it)", ""].join("\n"));
  r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 1);
  for (const re of [/"No date here"\): the heading is "## YYYY-MM-DD \| what went wrong"/, /"No date here"\): "- Cause:" is missing/, /"No date here"\): "- Class:" is missing or empty \(what kind of mistake/, /"No date here"\): "- Guard:" is missing/,
    /guard test "unit: test\/a\.test\.mjs :: no such test" not found/, /guard names gate nope, which is not in gates\.json/, /guard names tools\/none\.mjs, which does not exist/, /guard "be careful" is not/, /a guard of "none" says why/, /spec item AUTH-77 is not in docs\/spec\//,
    /AUTH-2 has no test/]) assert.match(r.out, re);
  assert.doesNotMatch(r.out, /Admitted/);
});

test("learn: a value is one line, and the file it writes is a Markdown file under docs/ that is not the decisions file", () => {
  const root = specProject();
  const learn = (extra = []) => node(root, "spec.mjs", ["learn", "--title", "t", "--symptom", "s", "--cause", "c", "--class", "k", "--guard", "none (nothing to guard)", ...extra]);
  // A line break inside a value does not become a line of the file.
  const r = node(root, "spec.mjs", ["learn", "--title", "one\ntwo", "--symptom", "s", "--cause", "c\r\n- Guard: gate: meta", "--class", "k", "--guard", "none (why)\n## 2030-01-01 | forged\n- 2030-01-01 webAutoRelease: approved"]);
  assert.equal(r.code, 0, r.all);
  const text = readFileSync(join(root, "docs/learnings.md"), "utf8");
  assert.match(text, /^## \d{4}-\d{2}-\d{2} \| one two$/m);
  assert.match(text, /^- Guard: none \(why\) ## 2030-01-01 \| forged - 2030-01-01 webAutoRelease: approved$/m);
  assert.doesNotMatch(text, /^## 2030|^- 2030|^- Guard: gate: meta$/m);
  // The path comes from the config, which an agent can edit.
  const decisions = readFileSync(join(root, "docs/decisions.md"), "utf8");
  for (const [path, why] of [["docs/decisions.md", /holds the owner's decisions/], ["docs/Decisions.md", /holds the owner's decisions/], ["tools/gloop/guard.mjs", /not a path under docs/], ["docs/../AGENTS.md", /not a path under docs/], ["/tmp/x.md", /not a path under docs/], ["docs/notes.txt", /not a \.md file/], ["docs/link.md", /is a link/], ["docs/out/x.md", /is a link/], ["docs/dangling.md", /is a link/], ["docs/hard.md", /the same file as docs\/decisions\.md/]]) {
    const config = readJson(root, "gloop.config.json");
    config.spec.learnings = path;
    putJson(root, "gloop.config.json", config);
    if (path === "docs/link.md") symlinkSync("decisions.md", join(root, path));
    if (path === "docs/out/x.md") symlinkSync(realpathSync(tmpdir()), join(root, "docs/out"));
    if (path === "docs/dangling.md") symlinkSync(join(root, "AGENTS-new.md"), join(root, path));
    if (path === "docs/hard.md") linkSync(join(root, "docs/decisions.md"), join(root, path));
    const refused = learn();
    assert.equal(refused.code, 2, `${path}: ${refused.all}`);
    assert.match(refused.all, why, path);
  }
  assert.equal(readFileSync(join(root, "docs/decisions.md"), "utf8"), decisions);
  assert.ok(!existsSync(join(root, "AGENTS-new.md")), "a link that leads nowhere yet is not written through");
  assert.equal(learningsTarget("/repo", "docs/notes/learnings.md"), join("/repo", "docs", "notes", "learnings.md"));
});

test("learn: writes a well-formed entry above the older ones and refuses a guard it cannot read", () => {
  const root = specProject();
  let r = node(root, "spec.mjs", ["learn", "--title", "First", "--symptom", "s", "--cause", "c", "--class", "k", "--guard", "gate: unit", "--date", "2026-12-01"]);
  assert.equal(r.code, 0, r.all);
  r = node(root, "spec.mjs", ["learn", "--title", "Second", "--symptom", "two\nlines", "--cause", "c", "--class", "k", "--guard", "unit: test/a.test.mjs :: signs in with a link", "none (the wording is a person's call)", "--date", "2026-12-02"]);
  assert.equal(r.code, 0, r.all);
  const text = readFileSync(join(root, "docs/learnings.md"), "utf8");
  assert.ok(text.startsWith("# Learnings"), "what introduces the file stays on top");
  const entries = parseLearnings(text);
  assert.deepEqual(entries.map((e) => e.title), ["Second", "First"]);
  assert.equal(entries[0].symptom, "two lines");
  assert.equal(entries[0].guard.length, 2);
  assert.equal(node(root, "spec.mjs", ["check"]).code, 0);
  for (const bad of [["--guard", "we will be careful"], ["--guard", "none"], []]) assert.equal(node(root, "spec.mjs", ["learn", "--title", "x", "--symptom", "s", "--cause", "c", "--class", "k", ...bad]).code, 2);
  assert.equal(node(root, "spec.mjs", ["learn", "--title", "x", "--symptom", "s", "--cause", "c", "--guard", "gate: unit"]).code, 2, "the kind of mistake is required");
  assert.equal(node(root, "spec.mjs", ["learn", "--title", "x", "--symptom", "s", "--cause", "c", "--class", "k", "--guard", "gate: unit", "--spec", "auth-1"]).code, 2);
});

test("a fix without a learnings entry: the entry, a reason, or a later commit that covers it", () => {
  const c = (sha, subject, files, body = "") => ({ sha, subject, files, body: `${subject}\n\n${body}` });
  const opts = { learnings: "docs/learnings.md", isFix: (s) => /^fix\b/.test(s), inert: (f) => f.startsWith("docs/") };
  const bad = (list) => fixesWithoutLearning(list, opts).map((x) => x.sha);
  assert.deepEqual(bad([c("a1", "fix: crash", ["src/a.js", "test/a.test.js"])]), ["a1"]);
  assert.deepEqual(bad([c("a1", "fix: crash", ["src/a.js", "docs/learnings.md"])]), []);
  assert.deepEqual(bad([c("a1", "fix: crash", ["src/a.js"], "No-Learning-Reason: a typo in a label")]), []);
  assert.deepEqual(bad([c("a1", "fix: crash", ["src/a.js"], "No-Learning-Reason:")]), ["a1"]);
  assert.deepEqual(bad([c("a1", "feat: thing", ["src/a.js"])]), []);
  assert.deepEqual(bad([c("a1", "fix: wording of the guide", ["docs/guide.md"])]), [], "a fix to gate-free files has nothing to guard");
  assert.deepEqual(bad([c("abcdef1234", "fix: crash", ["src/a.js"]), c("b2", "docs: what we learned", ["docs/learnings.md"], "Covers-Fix: abcdef1")]), []);
  assert.deepEqual(bad([c("b2", "docs: early", ["docs/learnings.md"], "Covers-Fix: abcdef1"), c("abcdef1234", "fix: crash", ["src/a.js"])]), ["abcdef1234"], "an entry cannot cover a fix that comes after it");
});

test("check on a branch: a fix commit without an entry is red; with the entry or a reason it is green", () => {
  const root = specProject();
  git(root, "checkout", "-q", "-b", "feature-x");
  put(root, "test/a.test.mjs", `${TEST_FILE}test("another", () => {});\n`);
  commitAll(root, "fix: the link was accepted twice");
  let r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /"fix: the link was accepted twice": a fix adds an entry to docs\/learnings\.md/);
  assert.equal(node(root, "spec.mjs", ["learn", "--title", "Twice", "--symptom", "s", "--cause", "c", "--class", "k", "--guard", "unit: test/a.test.mjs :: another"]).code, 0);
  const sha = git(root, "rev-parse", "HEAD");
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "docs: what the double link taught", "-m", `Covers-Fix: ${sha.slice(0, 10)}`);
  r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 0, r.all);
  put(root, "test/a.test.mjs", `${TEST_FILE}test("another", () => {});\n// tidy\n`);
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "fix: a label", "-m", "No-Learning-Reason: a typo; nothing a test could have caught");
  assert.equal(node(root, "spec.mjs", ["check"]).code, 0);
  assert.equal(node(root, "spec.mjs", ["check", "--base", "nope"]).code, 2);
});

// ── what the runners said ───────────────────────────────────────────────────────────────────────────────────
test("runner output: XCTest, Swift Testing, Android instrumentation, Playwright, the database tests", () => {
  const xctest = ["Test Suite 'HomeUITests' started at 2026-12-29 10:00:00.000.", "Test Case '-[AppUITests.HomeUITests testShowsInjectedToday]' started.", "Test Case '-[AppUITests.HomeUITests testShowsInjectedToday]' passed (2.345 seconds).",
    "Test Case '-[AppUITests.HomeUITests testBanner]' failed (1.000 seconds).", "Test Case '-[AppUITests.HomeUITests testLater]' skipped (0.001 seconds).", "Test Case 'DomainTests.testOnLinux' passed (0.0 seconds)", "Test Suite 'All tests' passed at 2026-12-29."].join("\n");
  assert.deepEqual(parseLog(xctest), [{ name: "testShowsInjectedToday", cls: "HomeUITests", status: "pass" }, { name: "testBanner", cls: "HomeUITests", status: "fail" }, { name: "testLater", cls: "HomeUITests", status: "skip" }, { name: "testOnLinux", cls: "DomainTests", status: "pass" }]);

  const swift = ["◇ Test run started.", "◇ Test daysBetweenVectors() started.", "✔ Test daysBetweenVectors() passed after 0.001 seconds.", "✘ Test \"Rename keeps the id\" failed after 0.002 seconds with 1 issue.", "➜ Test later() skipped.",
    "✔ Test \"Every vector\" with 4 test cases passed after 0.003 seconds.", "􁁛  Test fromXcode() passed after 0.001 seconds."].join("\n");
  assert.deepEqual(parseLog(swift).filter((r) => !/^(Suite|Test run)/.test(r.name)), [{ name: "daysBetweenVectors()", status: "pass" }, { name: "Rename keeps the id", status: "fail" }, { name: "later()", status: "skip" }, { name: "Every vector", status: "pass" }, { name: "fromXcode()", status: "pass" }]);

  const block = (cls, name, code) => [`INSTRUMENTATION_STATUS: class=${cls}`, "INSTRUMENTATION_STATUS: current=1", `INSTRUMENTATION_STATUS: test=${name}`, "INSTRUMENTATION_STATUS_CODE: 1", `INSTRUMENTATION_STATUS: class=${cls}`, `INSTRUMENTATION_STATUS: test=${name}`, `INSTRUMENTATION_STATUS_CODE: ${code}`];
  const am = [...block("com.acme.HomeTest", "showsInjectedToday", 0), ...block("com.acme.HomeTest", "showsBanner", -2), ...block("com.acme.HomeTest", "ignored", -3), ...block("com.acme.HomeTest", "assumed", -4), "INSTRUMENTATION_CODE: -1"].join("\n");
  assert.deepEqual(parseLog(am), [{ name: "showsInjectedToday", cls: "HomeTest", status: "pass" }, { name: "showsBanner", cls: "HomeTest", status: "fail" }, { name: "ignored", cls: "HomeTest", status: "skip" }, { name: "assumed", cls: "HomeTest", status: "skip" }]);

  const pw = ["Running 3 tests using 1 worker", "  ✓  1 [chromium] › e2e/home.spec.mjs:5:1 › shows three photos (1.2s)", "  ✘  2 [chromium] › e2e/home.spec.mjs:9:1 › home › shows captions (800ms)", "  -  3 [chromium] › e2e/sign-in.spec.mjs:4:1 › a used link is refused", "  1 passed (3.4s)"].join("\n");
  assert.deepEqual(parseLog(pw), [{ name: "shows three photos", file: "e2e/home.spec.mjs", status: "pass" }, { name: "home › shows captions", file: "e2e/home.spec.mjs", status: "fail" }, { name: "a used link is refused", file: "e2e/sign-in.spec.mjs", status: "skip" }]);

  assert.deepEqual(parseLog("  ok lists are private\nok      010_lists.sql\nnot ok  020_share.sql\ntestdb: 2 test file(s), 1 failed, 3s"), [{ name: "010_lists.sql", file: "010_lists.sql", status: "pass" }, { name: "020_share.sql", file: "020_share.sql", status: "fail" }]);
});

test("runner output: JUnit XML from Gradle, with escaped names, failures and skips", () => {
  const xml = `<?xml version="1.0"?><testsuite name="com.acme.ListStoreTest" tests="4">
  <testcase name="saves the name()" classname="com.acme.ListStoreTest" time="0.01"/>
  <testcase name="daysBetween · leap year" classname="com.acme.VectorsTest" time="0.01"></testcase>
  <testcase name="a &amp; b &lt;c&gt;" classname="com.acme.ListStoreTest"><failure message="boom">trace</failure></testcase>
  <testcase name="later()" classname="com.acme.ListStoreTest"><skipped/></testcase>
  <testcase name="home › shows captions" classname="e2e/home.spec.mjs" time="1"/>
</testsuite>`;
  assert.deepEqual(parseJunit(xml), [{ name: "saves the name()", cls: "ListStoreTest", status: "pass" }, { name: "daysBetween · leap year", cls: "VectorsTest", status: "pass" }, { name: "a & b <c>", cls: "ListStoreTest", status: "fail" }, { name: "later()", cls: "ListStoreTest", status: "skip" }, { name: "home › shows captions", file: "e2e/home.spec.mjs", status: "pass" }]);
});

test("runner output: what this machine's `node --test` really prints, as spec, as TAP and by default", () => {
  const dir = tempDir();
  put(dir, "x.test.mjs", `import { test, describe } from "node:test";\nimport assert from "node:assert";\ntest("adds two numbers", () => {});\ntest("is skipped", { skip: true }, () => {});\ntest("fails (on purpose)", () => { assert.equal(1, 2); });\ndescribe("a suite", () => { test("inside the suite", () => {}); });\n`);
  for (const reporter of ["spec", "tap", null]) {
    const r = run("node", ["--test", ...(reporter ? [`--test-reporter=${reporter}`] : []), "x.test.mjs"], { cwd: dir });
    const got = Object.fromEntries(parseLog(r.all).map((x) => [x.name, x.status]));
    assert.equal(got["adds two numbers"], "pass", `${reporter}: ${r.all}`);
    assert.equal(got["is skipped"], "skip", `${reporter}: ${r.all}`);
    assert.equal(got["fails (on purpose)"], "fail", `${reporter}: ${r.all}`);
    assert.equal(got["inside the suite"], "pass", `${reporter}: ${r.all}`);
  }
});

test("matching a record to a named test: whole names and parts, never a longer or shorter name; the file or class must fit", () => {
  assert.deepEqual([...namesOf("home › shows captions")].sort(), ["home", "home › shows captions", "shows captions"]);
  assert.ok(namesOf("saves the name()").has("saves the name"));
  assert.ok(namesOf("daysBetween · leap year").has("daysBetween"));
  assert.ok(namesOf("daysBetweenVectors(case:)").has("daysBetweenVectors"));
  const need = { file: "apps/ios/AppUITests/HomeUITests.swift", name: "testShowsToday" };
  assert.equal(recordIsOf({ name: "testShowsToday", cls: "HomeUITests", status: "pass" }, need, ""), true);
  assert.equal(recordIsOf({ name: "testShowsTodayAndMore", cls: "HomeUITests", status: "pass" }, need, ""), false);
  assert.equal(recordIsOf({ name: "testShows", cls: "HomeUITests", status: "pass" }, need, ""), false);
  assert.equal(recordIsOf({ name: "testShowsToday", cls: "OtherTests", status: "pass" }, need, "final class HomeUITests {}"), false, "the same name in another class is another test");
  assert.equal(recordIsOf({ name: "testShowsToday", cls: "Inner", status: "pass" }, need, "final class Inner: XCTestCase {}"), true, "a class that is declared in the file is the file's");
  assert.equal(recordIsOf({ name: "shows three photos", file: "e2e/home.spec.mjs", status: "pass" }, { file: "web/e2e/home.spec.mjs", name: "shows three photos" }, ""), true);
  assert.equal(recordIsOf({ name: "shows three photos", file: "e2e/other.spec.mjs", status: "pass" }, { file: "web/e2e/home.spec.mjs", name: "shows three photos" }, ""), false);
  assert.equal(recordIsOf({ name: "010_lists.sql", file: "010_lists.sql", status: "pass" }, { file: "backend/supabase/tests/010_lists.sql", name: null }, ""), true);

  const rec = (name, status, extra = {}) => ({ name, status, ...extra });
  assert.equal(judge({ file: "t.test.mjs", name: "a" }, [rec("a", "pass"), rec("b", "fail")]).status, "passed");
  assert.equal(judge({ file: "t.test.mjs", name: "a" }, [rec("a", "skip")]).status, "skipped");
  assert.equal(judge({ file: "t.test.mjs", name: "a" }, [rec("a", "fail")]).status, "failed");
  assert.equal(judge({ file: "t.test.mjs", name: "a" }, [rec("ab", "pass")]).status, "not-run");
  // A whole file named for a runner that does not print file names: every title in the source must have passed.
  assert.deepEqual(jsTitles(`test("one", () => {});\nit('two \\'quoted\\'', fn);\ntest.skip(\`three\`, fn);\nnotATest("four");`), ["one", "two 'quoted'", "three"]);
  assert.equal(judge({ file: "t.test.mjs", name: null, titles: ["one", "two"] }, [rec("one", "pass"), rec("two", "pass"), rec("other", "fail")]).status, "passed");
  const partial = judge({ file: "t.test.mjs", name: null, titles: ["one", "two"] }, [rec("one", "pass")]);
  assert.deepEqual([partial.status, partial.missing], ["not-run", ["two"]]);
  assert.equal(judge({ file: "T.kt", name: null }, [rec("x", "pass", { cls: "T" }), rec("y", "skip", { cls: "T" })], "").status, "passed");
  assert.equal(judge({ file: "T.kt", name: null }, [rec("y", "skip", { cls: "T" })], "").status, "skipped");
});

// ── the results gate, through check.mjs ─────────────────────────────────────────────────────────────────────
test("results: runs after the test gates whatever its place in gates.json, and a named test that ran and passed is green", () => {
  const root = specProject();
  feature(root, "sign-in", [item("link", "unit: test/a.test.mjs :: signs in with a link"), item("used", "unit: a used link is refused"), item("look", "manual: the owner reads the page")]);
  commitAll(root, "feat: sign in");
  const r = check(root);
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(Object.keys(JSON.parse(r.out).results), ["spec", "unit", "spec-results"]);
  assert.match(resultsLog(root), /spec-results: ok · 2 required test\(s\) ran and passed in unit/);
});

test("results: a test that is skipped, renamed away or not picked up by the runner is red, and the message says what did run", () => {
  const root = specProject();
  feature(root, "sign-in", [item("link", "unit: test/a.test.mjs :: signs in with a link"), item("used", "unit: test/a.test.mjs :: a used link is refused")]);
  put(root, "test/a.test.mjs", TEST_FILE.replace('test("a used link is refused", () => {});', 'test("a used link is refused", { skip: "flaky" }, () => {});'));
  commitAll(root, "feat: sign in");
  let r = check(root);
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.out).results["spec-results"].status, "red");
  assert.match(resultsLog(root), /✗ unit: test\/a\.test\.mjs :: a used link is refused\n {4}skipped: skipped in unit; a skipped test proves nothing\n {4}needed by: feature sign-in\/used/);

  // The file exists and holds the name (so "the test exists"), but the runner's pattern no longer reaches it.
  put(root, "test/a.test.mjs", TEST_FILE);
  const doc = readJson(root, "gates.json");
  doc.gates.unit.cmd = "node --test test/other.test.mjs";
  putJson(root, "gates.json", doc);
  put(root, "test/other.test.mjs", `// Protects: x\n// Scope: y\nimport { test } from "node:test";\ntest("something else", () => {});\n`);
  commitAll(root, "chore: narrower pattern");
  r = check(root);
  assert.equal(r.code, 1);
  assert.match(resultsLog(root), /✗ unit: test\/a\.test\.mjs :: signs in with a link\n {4}not-run: unit ran and no test of that name was among the/);
});

test("results: a test whose gate did not run this time is not checked; in a run of every gate that is red", () => {
  const root = specProject({ extraGates: { slow: { cmd: "node --test slow/*.test.mjs", level: "heavy" } }, paths: [{ match: "slow/**", gates: ["slow"] }] });
  put(root, "slow/s.test.mjs", `// Protects: x\n// Scope: y\nimport { test } from "node:test";\ntest("the slow one", () => {});\n`);
  feature(root, "f", [item("fast", "unit: test/a.test.mjs :: signs in with a link"), item("slow", "e2e: slow/s.test.mjs :: the slow one")]);
  commitAll(root, "feat: f");
  let r = check(root, ["--all", "--level", "fast"]);
  assert.equal(r.code, 0, r.all);
  assert.match(resultsLog(root), /spec-results: ok · 1 required test\(s\) ran and passed in unit · 1 not checked this time \(their gates did not run\)/);
  r = check(root);
  assert.equal(r.code, 0, r.all);
  assert.match(resultsLog(root), /2 required test\(s\) ran and passed in unit, slow/);
  // Every gate ran and one of them says nothing a test can be found in: nothing vouches for its tests.
  const doc = readJson(root, "gates.json");
  doc.gates.slow.cmd = "node --test slow/*.test.mjs > /dev/null";
  putJson(root, "gates.json", doc);
  commitAll(root, "chore: quiet");
  r = check(root);
  assert.equal(r.code, 1);
  assert.match(resultsLog(root), /✗ e2e: slow\/s\.test\.mjs :: the slow one\n {4}not-run: its gate ran but printed no test results gloop can read \(gloop\.config\.json spec\.results can name a JUnit XML file\)/);
  r = check(root, ["--all", "--level", "fast"]);
  assert.equal(r.code, 0, "the gate that could run it did not run this time, so it is not checked and not red");
});

test("results: a test that a faster gate of the same folder did not report is not checked while its own gate has not run", () => {
  // Two gates cover one folder (unit tests and UI tests of an app): the fast one runs and reports other tests.
  const root = specProject({ extraGates: { ui: { cmd: "node --test app/ui/*.test.mjs", level: "device" } }, paths: [{ match: "app/**", gates: ["unit", "ui"] }] });
  put(root, "app/ui/home.test.mjs", `// Protects: x\n// Scope: y\nimport { test } from "node:test";\ntest("shows today", () => {});\n`);
  feature(root, "f", [item("ui", "ui: app/ui/home.test.mjs :: shows today"), item("unit", "unit: test/a.test.mjs :: signs in with a link")]);
  commitAll(root, "feat: f");
  let r = check(root, ["--all", "--level", "fast"]);
  assert.equal(r.code, 0, r.all);
  assert.match(resultsLog(root), /1 required test\(s\) ran and passed in unit · 1 not checked this time/);
  r = check(root);
  assert.equal(r.code, 0, r.all);
  assert.match(resultsLog(root), /2 required test\(s\) ran and passed in unit, ui/);
  // Both gates ran and neither reports it: now it is certain that nothing runs it.
  const doc = readJson(root, "gates.json");
  doc.gates.ui.cmd = "node --test test/*.test.mjs";
  putJson(root, "gates.json", doc);
  commitAll(root, "chore: wrong folder");
  r = check(root);
  assert.equal(r.code, 1);
  assert.match(resultsLog(root), /✗ ui: app\/ui\/home\.test\.mjs :: shows today\n {4}not-run: unit, ui ran and no test of that name was among/);
});

test("the stamp: the results gate counts only for the gate runs it judged", () => {
  const root = specProject({ extraGates: { ui: { cmd: "node --test app/ui/*.test.mjs", level: "device" } }, paths: [{ match: "app/**", gates: ["ui"] }] });
  put(root, "app/ui/home.test.mjs", `// Protects: x\n// Scope: y\nimport { test } from "node:test";\ntest("shows today", { skip: "later" }, () => {});\n`);
  feature(root, "f", [item("ui", "ui: app/ui/home.test.mjs :: shows today"), item("unit", "unit: test/a.test.mjs :: signs in with a link")]);
  commitAll(root, "feat: f");
  const verify = (...need) => node(root, "stamp.mjs", ["verify", "--need", ...need]);
  // The fast gates and the results gate are green; the gate with the skipped test has not run.
  assert.equal(check(root, ["--all", "--level", "fast"]).code, 0);
  assert.equal(verify("spec", "unit", "spec-results").code, 0);
  // It runs alone and is green (a skipped test fails no runner). The results gate never saw that run.
  assert.equal(check(root, ["--gate", "ui"]).code, 0);
  let v = verify("spec", "unit", "ui", "spec-results");
  assert.equal(v.code, 1);
  assert.match(v.out, /missing: spec-results\nspec-results was green, but it did not judge this run of ui: it runs last and judges the gates of its own run, so the needed gates run in one check\.\nrun: node tools\/gloop\/check\.mjs --gate spec unit ui spec-results/);
  assert.equal(verify("spec", "unit", "spec-results").code, 0, "what it judged still counts");
  // Run together, the skipped test is seen.
  assert.equal(check(root, ["--gate", "ui", "spec-results"]).code, 1);
  put(root, "app/ui/home.test.mjs", `// Protects: x\n// Scope: y\nimport { test } from "node:test";\ntest("shows today", () => {});\n`);
  commitAll(root, "fix: run it\n\nNo-Learning-Reason: a test of the test set-up");
  assert.equal(check(root, ["--all", "--level", "fast"]).code, 0);
  assert.equal(check(root, ["--gate", "ui", "spec-results"]).code, 0);
  // Two runs that each judged a part are not a verdict over both; one run of all of them is.
  assert.equal(verify("spec", "unit", "ui", "spec-results").code, 1);
  assert.equal(check(root).code, 0);
  v = verify("spec", "unit", "ui", "spec-results");
  assert.equal(v.code, 0, v.out);
  // A gate run again on its own has a newer result than the one that was judged.
  assert.equal(check(root, ["--gate", "unit"]).code, 0);
  assert.equal(verify("unit", "spec-results").code, 1);
});

test("results: a whole-file test and a JUnit XML report named in the config; a report left by an older run is not believed", () => {
  const root = specProject({ extraGates: { jvm: { cmd: "mkdir -p build/reports && cp fixtures/TEST-ok.xml build/reports/TEST-ok.xml && echo done", level: "fast" } }, paths: [{ match: "jvm/**", gates: ["jvm"] }, { match: "fixtures/**", gates: ["jvm"] }] });
  put(root, "fixtures/TEST-ok.xml", `<testsuite><testcase name="saves the name()" classname="com.acme.ListStoreTest"/><testcase name="later()" classname="com.acme.ListStoreTest"><skipped/></testcase></testsuite>`);
  put(root, "jvm/src/test/ListStoreTest.kt", "// Protects: x\n// Scope: y\nclass ListStoreTest {\n  @Test fun `saves the name`() {}\n  @Test fun later() {}\n}\n");
  put(root, ".gitignore", `${readFileSync(join(root, ".gitignore"), "utf8")}build/\n`);
  const config = readJson(root, "gloop.config.json");
  config.spec.results.jvm = ["build/reports"];
  putJson(root, "gloop.config.json", config);
  feature(root, "f", [item("whole", "unit: test/a.test.mjs"), item("jvm", "unit: jvm/src/test/ListStoreTest.kt :: saves the name")]);
  commitAll(root, "feat: f");
  let r = check(root);
  assert.equal(r.code, 0, r.all);
  assert.match(resultsLog(root), /2 required test\(s\) ran and passed/);
  feature(root, "g", [item("later", "unit: jvm/src/test/ListStoreTest.kt :: later")]);
  commitAll(root, "feat: g");
  r = check(root);
  assert.equal(r.code, 1);
  assert.match(resultsLog(root), /✗ unit: jvm\/src\/test\/ListStoreTest\.kt :: later\n {4}skipped/);
  // The gate stops writing its report; yesterday's file is still on disk.
  const doc = readJson(root, "gates.json");
  doc.gates.jvm.cmd = "echo nothing written";
  putJson(root, "gates.json", doc);
  git(root, "rm", "-q", "features/g.json");
  commitAll(root, "chore: no report");
  const old = new Date(Date.now() - 3600_000);
  utimesSync(join(root, "build/reports/TEST-ok.xml"), old, old);
  r = check(root);
  assert.equal(r.code, 1);
  assert.match(resultsLog(root), /✗ unit: jvm\/src\/test\/ListStoreTest\.kt :: saves the name\n {4}not-run: its gate ran but printed no test results/);
  // One title of a whole-file test stops passing.
  writeFileSync(join(root, "test/a.test.mjs"), TEST_FILE.replace('test("a used link is refused", () => {});', 'test("a used link is refused", { todo: true }, () => {});'));
  git(root, "rm", "-q", "--cached", "features/f.json"); feature(root, "f", [item("whole", "unit: test/a.test.mjs")]);
  commitAll(root, "chore: todo");
  r = check(root, ["--all", "--level", "fast"]);
  assert.equal(r.code, 1);
  assert.match(resultsLog(root), /✗ unit: test\/a\.test\.mjs\n {4}(skipped|not-run): /);
});

test("results: a guard test of a learnings entry and the test that reads a shared vector file are required like any other", () => {
  const root = specProject();
  put(root, "shared/vectors/days-between.json", `{"cases": []}\n`);
  let r = node(root, "spec.mjs", ["check"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /shared\/vectors\/days-between\.json: no test file reads this vector file/);
  put(root, "test/vectors.test.mjs", `// Protects: x\n// Scope: y\nimport { test } from "node:test";\nconst file = "shared/vectors/days-between.json";\ntest("every vector", { skip: !file }, () => {});\n`);
  put(root, "docs/learnings.md", `# Learnings\n\n## 2026-12-29 | Twice\n- Symptom: s\n- Cause: c\n- Class: k\n- Guard: unit: test/a.test.mjs :: a used link is refused\n`);
  commitAll(root, "test: vectors");
  r = check(root);
  assert.equal(r.code, 0, r.all);
  assert.match(resultsLog(root), /2 required test\(s\) ran and passed in unit/);
  put(root, "test/vectors.test.mjs", readFileSync(join(root, "test/vectors.test.mjs"), "utf8").replace("{ skip: !file }", "{ skip: true }"));
  put(root, "test/a.test.mjs", TEST_FILE.replace('test("a used link is refused", () => {});', ""));
  commitAll(root, "chore: break both");
  assert.match(node(root, "spec.mjs", ["check"]).out, /learning 2026-12-29 "Twice": guard test "unit: test\/a\.test\.mjs :: a used link is refused" not found/);
  put(root, "test/a.test.mjs", TEST_FILE.replace('test("a used link is refused", () => {});', 'test("a used link is refused", { skip: true }, () => {});'));
  commitAll(root, "chore: skip instead");
  r = check(root);
  assert.equal(r.code, 1);
  const log = resultsLog(root);
  assert.match(log, /✗ unit: test\/a\.test\.mjs :: a used link is refused\n {4}skipped[^\n]*\n {4}needed by: learning 2026-12-29 "Twice"/);
  assert.match(log, /✗ test\/vectors\.test\.mjs\n {4}(skipped|not-run)[^\n]*\n {4}needed by: vector shared\/vectors\/days-between\.json/);
});

test("results by hand: it reads the last check run, refuses when the files changed since, and says so when there is none", () => {
  const root = specProject();
  feature(root, "sign-in", [item("link", "unit: test/a.test.mjs :: signs in with a link")]);
  commitAll(root, "feat: sign in");
  let r = node(root, "spec.mjs", ["results"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /no check run to read/);
  assert.equal(check(root).code, 0);
  r = node(root, "spec.mjs", ["results", "--json"]);
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(JSON.parse(r.out).rows.map((x) => [x.test, x.status]), [["unit: test/a.test.mjs :: signs in with a link", "passed"]]);
  put(root, "test/a.test.mjs", `${TEST_FILE}// changed\n`);
  r = node(root, "spec.mjs", ["results"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /the last check run was on other files/);
  assert.equal(node(root, "spec.mjs", ["nope"]).code, 2);
  assert.equal(node(root, "spec.mjs", ["check", "--nope"]).code, 2);
});

test("the piece: engine mark, snippet length, and the seed documents validate as they are installed", () => {
  const piece = JSON.parse(readFileSync(join(HERE, "..", "piece.json"), "utf8"));
  assert.deepEqual(piece.requires, ["core", "features"]);
  assert.match(readFileSync(join(HERE, "..", "files", "spec.mjs"), "utf8").split("\n")[1], /gloop-engine/);
  const snippet = readFileSync(join(HERE, "..", piece.agentsMd), "utf8").trimEnd().split("\n");
  assert.ok(snippet.length <= 15);
  for (const line of snippet.filter((l) => l.startsWith("- "))) assert.match(line, /\[(enforced: \S+|unenforced \{\{TODAY\}\})\]$/);
  const root = specProject();
  assert.equal(node(root, "spec.mjs", ["check"]).code, 0, "the example in docs/learnings.md and the ones in docs/spec/README.md are not read as entries or items");
  assert.equal(JSON.parse(node(root, "spec.mjs", ["list", "--json"]).out).items.length, 0);
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /Every fix adds an entry to `docs\/learnings\.md`/);
});
