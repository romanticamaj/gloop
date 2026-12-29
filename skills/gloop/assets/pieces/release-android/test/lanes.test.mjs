// Protects: the Android lanes fail early (missing service account, relative aab path, unsigned build) and a draft is never reported as shipped.
// Scope: Fastfile and Appfile rendered into a temp project; lanes stop before any network call; no lane reaches Google Play.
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

function project(t, { androidPackage = "com.example.acme", slug = "acme" } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gloop-android-lanes-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "apps/android/fastlane"), { recursive: true });
  mkdirSync(join(root, "apps/android/app"), { recursive: true });
  mkdirSync(join(root, "creds"));
  for (const f of ["Fastfile", "Appfile"]) writeFileSync(join(root, "apps/android/fastlane", f), read(`files/fastlane/${f}`));
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ name: "Acme", slug, androidPackage }));
  writeFileSync(join(root, "apps/android/app/build.gradle.kts"), 'android {\n  defaultConfig {\n    versionCode = 3\n    versionName = "0.1.0"\n  }\n}\n');
  writeFileSync(join(root, "gloop.local.json"), JSON.stringify({ playServiceAccount: join(root, "creds/play.json"), androidKeyProperties: join(root, "creds/key.properties") }));
  return root;
}
function fastlane(root, ...args) {
  const env = { ...process.env, GLOOP_ROOT: root, GLOOP_MAIN: root, FASTLANE_SKIP_UPDATE_CHECK: "1", FASTLANE_OPT_OUT_USAGE: "1", FASTLANE_HIDE_CHANGELOG: "1", FASTLANE_DISABLE_COLORS: "1", CI: "1" };
  for (const k of ["GLOOP_PLAY_JSON_KEY", "GLOOP_ANDROID_KEY_PROPERTIES", "SUPPLY_JSON_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]) delete env[k];
  const r = spawnSync("fastlane", args, { cwd: join(root, "apps/android"), env, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("Fastfile and Appfile are valid Ruby", { skip: !has("ruby") && "ruby not installed" }, () => {
  for (const f of ["files/fastlane/Fastfile", "files/fastlane/Appfile"]) {
    const r = spawnSync("ruby", ["-c", join(PIECE, f)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test("nothing is rendered into Ruby: the lane files carry no installer placeholder, package name, account or home path", () => {
  for (const f of ["files/fastlane/Fastfile", "files/fastlane/Appfile"]) {
    const text = read(f);
    assert.doesNotMatch(text, /\{\{[A-Z_]+\}\}/, `${f}: a placeholder the installer would fill with an unchecked value`);
    assert.doesNotMatch(text, /package_name\("/, `${f}: a literal package name`);
  }
  for (const f of ["files/fastlane/Fastfile", "files/fastlane/Appfile", "files/app/release-signing.gradle", "piece.json"]) {
    const text = read(f);
    assert.doesNotMatch(text, /\/Users\/|\/home\/[a-z]/, `${f}: absolute home path`);
    assert.doesNotMatch(text, /@[\w-]+\.iam\.gserviceaccount\.com/, `${f}: a service account address`);
  }
  // the Gradle script keeps one placeholder, the slug, which the installer accepts only as [a-z][a-z0-9-]*
  assert.deepEqual([...new Set(read("files/app/release-signing.gradle").match(/\{\{[A-Z_]+\}\}/g))], ["{{APP_SLUG}}"]);
});

// The Appfile is plain Ruby with two fastlane calls; run it the way fastlane does (cwd = the fastlane directory).
function appfile(root) {
  const r = spawnSync("ruby", ["-e", "def package_name(x); puts \"PKG=#{x}\"; end; def json_key_file(x); puts \"KEY=#{x}\"; end; eval(File.read('Appfile'), binding, 'Appfile')"], { cwd: join(root, "apps/android/fastlane"), encoding: "utf8", env: { ...process.env, GLOOP_ROOT: "", GLOOP_MAIN: "", GLOOP_PLAY_JSON_KEY: "/elsewhere/key.json" } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
test("Appfile: package name and slug come from gloop.config.json and are refused unless they have the right shape", { skip: !has("ruby") && "ruby not installed" }, (t) => {
  let r = appfile(project(t));
  assert.match(r.out, /^PKG=com\.example\.acme$/m);
  assert.match(r.out, /^KEY=.*creds\/play\.json$/m, "one lookup order: gloop.local.json, then the per-app default; no environment override");
  for (const bad of ['com.example.acme")\nsystem("touch pwned', "com.example.acme\nputs 1", "com.exa mple", "nodots", "com.1x.y", 'a.b"; `id`; "', ""]) {
    r = appfile(project(t, { androidPackage: bad }));
    assert.notEqual(r.code, 0, JSON.stringify(bad));
    assert.match(r.out, /androidPackage in gloop\.config\.json is not a package name/);
    assert.doesNotMatch(r.out, /^PKG=/m);
  }
  for (const bad of ["../../etc", "Acme", "a b", "x\ny"]) {
    r = appfile(project(t, { slug: bad }));
    assert.notEqual(r.code, 0, JSON.stringify(bad));
    assert.match(r.out, /slug in gloop\.config\.json is not a slug/);
  }
});

test("every gloop.local.json key the lanes read is declared in piece.json; fastlane is a declared tool", () => {
  const piece = JSON.parse(read("piece.json"));
  const declared = piece.local.keys.map((k) => k.key);
  const used = [...`${read("files/fastlane/Fastfile")}${read("files/fastlane/Appfile")}`.matchAll(/(?:local_config|gloop_local)\["(\w+)"\]/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), [...declared].sort());
  assert.deepEqual(piece.tools.map((x) => x.name), ["fastlane"]);
});

test("safe defaults: draft only for first_release, no production lane, versionCode guard, report after upload", () => {
  const code = read("files/fastlane/Fastfile").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.match(code, /release_status: first \? "draft" : "completed"/);
  assert.deepEqual([...code.matchAll(/^\s+lane :(\w+)/gm)].map((m) => m[1]), ["check", "status", "build", "internal", "closed"]);
  assert.doesNotMatch(code, /track: "production"|lane :production/);
  assert.match(code, /if track\.downcase == "production"/, "the lane refuses the production track itself, not only store.mjs");
  assert.match(code, /unless locale\.match\?\(/, "the locale names a directory: it is checked before it is used in a path");
  assert.ok(code.indexOf("unless locale.match?(") < code.indexOf("File.join(meta, locale"));
  assert.doesNotMatch(code, /ENV\["GLOOP_(PLAY_JSON_KEY|ANDROID_KEY_PROPERTIES)"\]/);
  assert.match(code, /if used\.any\? && vc <= used\.max/);
  assert.match(code, /upload_to_play_store\([\s\S]*?\)\n\s+report_tracks\(vc\)/, "the track report follows every upload");
  assert.match(code, /when "draft" then "NOT SHIPPED/);
  assert.match(code, /when "completed" then "NOT CONFIRMED/);
  assert.doesNotMatch(code, /keytool|storePassword/, "the lanes never touch the keystore or its password");
});

test("signing script: reads key.properties outside the repo, says UNSIGNED when it is absent", () => {
  const g = read("files/app/release-signing.gradle");
  assert.match(g, /\.\{\{APP_SLUG\}\}\/android\/key\.properties/);
  assert.match(g, /findProperty\("gloop\.keyProperties"\)/);
  assert.match(g, /UNSIGNED RELEASE BUILD/);
  assert.doesNotMatch(g, /storePassword\s*=\s*["']/, "no literal password");
});

test("owner steps: keystore by the owner, closed-test clock, both signing keys for sign-in", () => {
  const piece = JSON.parse(read("piece.json"));
  const by = Object.fromEntries(piece.ownerSteps.map((s) => [s.id, s]));
  for (const id of ["play-app-created", "android-upload-keystore", "play-first-manual-aab", "play-service-account", "play-service-account-access", "play-closed-test-clock", "google-oauth-signing-keys"]) assert.ok(by[id], id);
  assert.match(by["android-upload-keystore"].why, /never creates, copies or reads/);
  assert.match(by["play-closed-test-clock"].text, /12 testers.*14 days/);
  assert.match(by["play-service-account"].text, /shared machine-level place.*or a copy/);
  assert.ok(by["play-app-created"].irreversible && by["play-first-manual-aab"].irreversible);
});

const needFastlane = { skip: !has("fastlane") && "fastlane not installed" };

test("fastlane lists the lanes (offline)", needFastlane, (t) => {
  const r = fastlane(project(t), "lanes");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([...r.out.matchAll(/----- fastlane android (\w+)/g)].map((m) => m[1]), ["check", "status", "build", "internal", "closed"]);
});

test("upload lanes fail early: missing service account, relative aab, unsigned", needFastlane, (t) => {
  const root = project(t);
  let r = fastlane(root, "android", "internal", "aab:/tmp/x.aab");
  assert.match(r.out, /Play service account file is missing: .*creds\/play\.json/);
  r = fastlane(root, "android", "status");
  assert.match(r.out, /Play service account file is missing/);
  writeFileSync(join(root, "creds/play.json"), "{}");          // presence only; never parsed before the checks below
  r = fastlane(root, "android", "closed", "aab:app/build/outputs/bundle/release/app-release.aab");
  assert.match(r.out, /aab: must be an ABSOLUTE path/);
  writeFileSync(join(root, "creds/app.aab"), "");
  r = fastlane(root, "android", "internal", `aab:${join(root, "creds/app.aab")}`);
  assert.match(r.out, /creds\/key\.properties: the bundle from the build lane is UNSIGNED and Play will reject it/);
  assert.doesNotMatch(r.out, /Step: upload_to_play_store/);
  r = fastlane(root, "android", "build");
  assert.match(r.out, /does not apply release-signing\.gradle/);
  // refused by the lane itself, before any file or network is touched
  r = fastlane(root, "android", "closed", `aab:${join(root, "creds/app.aab")}`, "track:production");
  assert.match(r.out, /track production is refused/);
  r = fastlane(root, "android", "internal", `aab:${join(root, "creds/app.aab")}`, "locale:../../../x", "changelog:hi");
  assert.match(r.out, /locale is not a locale/);
  assert.doesNotMatch(r.out, /Step: upload_to_play_store/);
});
