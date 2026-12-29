// Protects: the iOS lanes exist under their names and fail early, naming the missing credential file, before any build or upload.
// Scope: Fastfile and Appfile rendered into a temp project; lanes stop at an empty credential directory; no lane reaches App Store Connect.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PIECE = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(PIECE, f), "utf8");
const has = (cmd) => spawnSync("which", [cmd]).status === 0;

function project(t, { bundleId = "com.example.acme" } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gloop-ios-lanes-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "apps/ios/fastlane"), { recursive: true });
  mkdirSync(join(root, "empty-asc"));
  for (const f of ["Fastfile", "Appfile"]) writeFileSync(join(root, "apps/ios/fastlane", f), read(`files/fastlane/${f}`));
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ name: "Acme", slug: "acme", bundleId }));
  writeFileSync(join(root, "apps/ios/project.yml"), 'name: App\n        MARKETING_VERSION: "0.1.0"\n        DEVELOPMENT_TEAM: ""\n');
  writeFileSync(join(root, "gloop.local.json"), JSON.stringify({ ascDir: join(root, "empty-asc") }));
  return root;
}
function fastlane(root, ...args) {
  const env = { ...process.env, GLOOP_ROOT: root, GLOOP_MAIN: root, FASTLANE_SKIP_UPDATE_CHECK: "1", FASTLANE_OPT_OUT_USAGE: "1", FASTLANE_HIDE_CHANGELOG: "1", FASTLANE_DISABLE_COLORS: "1", CI: "1" };
  for (const k of ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_PATH"]) delete env[k];
  const r = spawnSync("fastlane", args, { cwd: join(root, "apps/ios"), env, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("Fastfile and Appfile are valid Ruby", { skip: !has("ruby") && "ruby not installed" }, () => {
  for (const f of ["files/fastlane/Fastfile", "files/fastlane/Appfile"]) {
    const r = spawnSync("ruby", ["-c", join(PIECE, f)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test("nothing is rendered into Ruby: no installer placeholder, team id, key id, bundle id or home path in the lane files", () => {
  for (const f of ["files/fastlane/Fastfile", "files/fastlane/Appfile"]) {
    const text = read(f);
    assert.doesNotMatch(text, /\{\{[A-Z_]+\}\}/, `${f}: a placeholder the installer would fill with an unchecked value`);
    assert.doesNotMatch(text, /\/Users\/|\/home\/[a-z]/, `${f}: absolute home path`);
    assert.doesNotMatch(text, /AuthKey_[A-Z0-9]{10}\b/, `${f}: a key id`);
    assert.doesNotMatch(text, /["'][A-Z0-9]{10}["']/, `${f}: something that looks like a team or key id`);
    assert.doesNotMatch(text, /app_identifier\("/, `${f}: a literal bundle id`);
  }
});

// The Appfile is plain Ruby with one fastlane call; run it the way fastlane does (cwd = the fastlane directory).
function appfile(root, env = {}) {
  const r = spawnSync("ruby", ["-e", "def app_identifier(x); puts \"ID=#{x}\"; end; eval(File.read('Appfile'), binding, 'Appfile')"], { cwd: join(root, "apps/ios/fastlane"), encoding: "utf8", env: { ...process.env, GLOOP_ROOT: "", ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
test("Appfile: the bundle id is read from gloop.config.json and refused unless it has the shape of one", { skip: !has("ruby") && "ruby not installed" }, (t) => {
  let root = project(t);
  assert.match(appfile(root).out, /^ID=com\.example\.acme$/m);
  assert.match(appfile(root, { GLOOP_ROOT: root }).out, /^ID=com\.example\.acme$/m);
  for (const bad of ['com.example.acme")\nsystem("touch pwned', "com.example.acme\nputs 1", "com.exa mple", "nodots", "com..x", 'a.b"; `id`; "', ""]) {
    root = project(t, { bundleId: bad });
    const r = appfile(root);
    assert.notEqual(r.code, 0, JSON.stringify(bad));
    assert.match(r.out, /bundleId in gloop\.config\.json is not a bundle id/);
    assert.doesNotMatch(r.out, /^ID=/m);
  }
});

test("safe defaults: internal unless the lane is an external one; no lane creates an app, uploads a listing or submits for review", () => {
  const text = read("files/fastlane/Fastfile");
  const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /\b(produce|deliver|upload_to_app_store|submit_for_review:\s*true)\b/);
  assert.doesNotMatch(code, /o\[:external\]/, "no caller-supplied switch turns an internal lane into an external one");
  const lane = (name) => code.match(new RegExp(`lane :${name} do \\|o\\|\\n([\\s\\S]*?)\\n  end`))[1];
  for (const internal of ["upload", "beta"]) assert.doesNotMatch(lane(internal), /external/, internal);
  assert.match(lane("beta_external"), /group = check_external_ready\(o\)[^\n]*\n\s+build\(/, "inputs are checked before the long build");
  assert.match(lane("external"), /bn\.match\?\(\/\\A\\d\+\\z\/\)/, "the build is named, never 'latest'");
  assert.match(code, /first_upload_guard\(key, o\)/);
  assert.match(code, /ENV\[k\] = v if names\.include\?\(k\) && !v\.empty\? && ENV\[k\]\.to_s\.empty\?/, "environment wins over the env file");
  // the build result is written before the upload starts, so store.mjs can record a build whose upload then fails
  assert.ok(code.indexOf('File.write(result, JSON.generate(artifact:') < code.indexOf("private_lane :send_build"));
});

test("the Apple team id has one home: appleTeamId in gloop.local.json", () => {
  const code = read("files/fastlane/Fastfile").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /GLOOP_APPLE_TEAM_ID|DEVELOPMENT_TEAM:/);
  assert.match(code, /local_config\["appleTeamId"\]/);
  assert.match(code, /unless t\.match\?\(\/\\A\[A-Z0-9\]\{10\}\\z\/\)/);
});

test("every gloop.local.json key the lanes read is declared by a piece; the tools are declared", () => {
  const piece = JSON.parse(read("piece.json"));
  const declared = piece.local.keys.map((k) => k.key);
  const used = [...read("files/fastlane/Fastfile").matchAll(/local_config\["(\w+)"\]/g)].map((m) => m[1]);
  for (const k of new Set(used)) assert.ok(declared.includes(k) || k === "appleTeamId", `${k} is read but not declared (appleTeamId is declared by piece ios)`);
  assert.deepEqual(piece.tools.map((x) => x.name), ["fastlane", "xcodegen"]);
  assert.deepEqual(piece.gates.paths, [{ match: "release/**", gates: [] }], "the piece that installs release/testflight/ owns the rule for it");
  assert.ok(piece.files.some((f) => f.to.startsWith("release/")));
  assert.doesNotMatch(JSON.stringify(piece.ownerSteps), /App Manager or Admin/);
});

test("owner steps: the irreversible ones are marked and every step has a lead time", () => {
  const piece = JSON.parse(read("piece.json"));
  const ids = piece.ownerSteps.map((s) => s.id);
  for (const id of ["asc-api-key", "asc-app-record", "ios-first-version", "beta-review-contact"]) assert.ok(ids.includes(id), id);
  assert.deepEqual(piece.ownerSteps.filter((s) => s.irreversible).map((s) => s.id), ["asc-app-record", "ios-first-version"]);
  for (const s of piece.ownerSteps) assert.ok(s.leadTime && s.why, s.id);
  assert.equal(piece.platform, "macos");
});

// The two helpers are plain Ruby; they are cut out of the Fastfile and run without fastlane or the store.
test("build number: one more than both the store's latest and the highest number this machine recorded", { skip: !has("ruby") && "ruby not installed" }, () => {
  const text = read("files/fastlane/Fastfile");
  const cut = (name) => { const m = text.match(new RegExp(`^def ${name}\\b[\\s\\S]*?^end$`, "m")); assert.ok(m, name); return m[0]; };
  const ruby = (expr, env = {}) => spawnSync("ruby", ["-rjson", "-e", `module UI; def self.user_error!(m); raise m; end; end\n${cut("next_build_number")}\n${cut("recorded_floor")}\nbegin; puts((${expr}).inspect); rescue => e; puts "ERROR #{e.message}"; end`], { encoding: "utf8", env: { ...process.env, ...env } }).stdout.trim();
  // the store's latest is 2; build 3 was made here and its upload failed, so it is not in the store
  assert.equal(ruby('next_build_number(2, recorded_floor("0.1.0"))', { GLOOP_BUILD_FLOORS: '{"0.1.0":3}' }), "4", "3 is not handed to a second artifact");
  assert.equal(ruby('next_build_number(6, recorded_floor("0.1.0"))', { GLOOP_BUILD_FLOORS: '{"0.1.0":3}' }), "7");
  assert.equal(ruby('next_build_number(0, recorded_floor("0.2.0"))', { GLOOP_BUILD_FLOORS: '{"0.1.0":3}' }), "1", "another version has its own numbers");
  assert.equal(ruby('next_build_number(2, recorded_floor("0.1.0"))', { GLOOP_BUILD_FLOORS: "" }), "3", "nothing recorded yet");
  for (const bad of ["not json", '{"0.1.0":"3; rm"}', '{"0.1.0":[3]}']) assert.match(ruby('recorded_floor("0.1.0")', { GLOOP_BUILD_FLOORS: bad }), /^ERROR GLOOP_BUILD_FLOORS is not a map/, bad);
  const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /latest_testflight_build_number\([^)]*\)\s*\+\s*1/, "no lane numbers a build by the store's latest alone");
  assert.match(code, /bn = next_build_number\(latest_testflight_build_number\(.*\), recorded_floor\(version\)\)\.to_s/);
});

const needFastlane = { skip: !has("fastlane") && "fastlane not installed" };

test("fastlane lists exactly the seven lanes (offline)", needFastlane, (t) => {
  const r = fastlane(project(t), "lanes");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([...r.out.matchAll(/----- fastlane ios (\w+)/g)].map((m) => m[1]), ["check", "confirm", "build", "upload", "beta", "beta_external", "external"]);
});

test("a lane fails early and names the missing credential file, before any network call", needFastlane, (t) => {
  const root = project(t);
  for (const lane of ["build", "upload", "external", "confirm"]) {
    const r = fastlane(root, "ios", lane, ...(lane === "external" ? ["build:1", "changelog:x"] : lane === "confirm" ? ["build:1"] : []));
    assert.notEqual(r.code, 0);
    assert.match(r.out, /ASC_KEY_ID and ASC_ISSUER_ID not set\. Expected in .*empty-asc\/issuer\.env \(the file is missing\)/, lane);
    assert.doesNotMatch(r.out, /app_store_connect_api_key|Step: latest_testflight_build_number/, `${lane} must stop before the first store action`);
  }
  // key ids present by NAME but the private key file is not there: the message names the .p8 path
  writeFileSync(join(root, "empty-asc/issuer.env"), "export ASC_KEY_ID=TESTKEYID0\nexport ASC_ISSUER_ID=00000000-0000-0000-0000-000000000000\n");
  const r = fastlane(root, "ios", "build");
  assert.match(r.out, /private key file is missing: .*empty-asc\/private_keys\/AuthKey_TESTKEYID0\.p8/);
  // external distribution asks for its inputs before the build
  const b = fastlane(root, "ios", "beta_external");
  assert.match(b.out, /External testing needs changelog/);
  assert.doesNotMatch(b.out, /Step: build_app|xcodegen generate/);
});
