// Protects: the iOS device and test-runner scripts' decisions (own simulator only, regenerate first, zero tests is red).
// Scope: files/scripts/* run against stub xcrun, xcodegen, xcodebuild and swift on PATH. No simulator, no Xcode build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { parse } from "../files/scripts/xc-result.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "../files/scripts");
const FIXTURE = join(HERE, "../../fixture/files");
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });

const DEVICES = {
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
      { name: "Acme iPhone", udid: "UDID-OURS", state: "Shutdown", isAvailable: true },
      { name: "Acme iPhone Other", udid: "UDID-NEIGHBOUR", state: "Booted", isAvailable: true },
      { name: "Other iPad", udid: "UDID-FOREIGN", state: "Booted", isAvailable: true },
    ],
  },
};
const TYPES = { devicetypes: [
  { name: "iPhone 16 Pro", identifier: "type.iPhone-16-Pro", minRuntimeVersionString: "18.0.0" },
  { name: "iPhone 17 Pro", identifier: "type.iPhone-17-Pro", minRuntimeVersionString: "26.0.0" },
  { name: "iPhone 17 Pro Max", identifier: "type.iPhone-17-Pro-Max", minRuntimeVersionString: "26.0.0" },
  { name: "iPad Pro 11-inch (M4)", identifier: "type.iPad-Pro-11-M4", minRuntimeVersionString: "17.4.0" },
  { name: "iPad Pro 11-inch (M5)", identifier: "type.iPad-Pro-11-M5", minRuntimeVersionString: "26.0.0" },
] };
const RUNTIMES = { runtimes: [
  { name: "iOS 18.2", identifier: "runtime.iOS-18-2", version: "18.2", isAvailable: true },
  { name: "iOS 26.3", identifier: "runtime.iOS-26-3", version: "26.3.1", isAvailable: true },
  { name: "watchOS 30.0", identifier: "runtime.watchOS-30", version: "30.0", isAvailable: true },
] };

// A throwaway project: the scripts, a local file, the fixture piece, and stubs first on PATH that log every call.
function project({ local = { iosSimPhone: "Acme iPhone", iosSimTablet: "Acme iPad" }, xcodebuild = "", xcodebuildExit = 0, swift = "", swiftExit = 0 } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ios-scripts-test-")));
  cpSync(SCRIPTS, join(root, "apps/ios/scripts"), { recursive: true });
  cpSync(join(FIXTURE, "tools"), join(root, "tools/gloop"), { recursive: true });
  cpSync(join(FIXTURE, "fixtures"), join(root, "fixtures"), { recursive: true });
  mkdirSync(join(root, "apps/ios/Packages/Domain"), { recursive: true });
  writeFileSync(join(root, "apps/ios/Packages/Domain/Package.swift"), "// stub\n");
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ name: "Acme", slug: "acme" }));
  if (local) writeFileSync(join(root, "gloop.local.json"), JSON.stringify(local));
  const bin = join(root, "stub-bin");
  mkdirSync(bin);
  const calls = join(root, "calls.log");
  const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${calls}"\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  writeFileSync(join(root, "devices.json"), JSON.stringify(DEVICES));
  writeFileSync(join(root, "types.json"), JSON.stringify(TYPES));
  writeFileSync(join(root, "runtimes.json"), JSON.stringify(RUNTIMES));
  writeFileSync(join(root, "xcodebuild.out"), xcodebuild);
  writeFileSync(join(root, "swift.out"), swift);
  stub("xcrun", `
    case "$*" in
      "simctl list devices -j") cat "${root}/devices.json" ;;
      "simctl list devicetypes -j") cat "${root}/types.json" ;;
      "simctl list runtimes -j") cat "${root}/runtimes.json" ;;
      "simctl create "*) echo "UDID-NEW" ;;
      "simctl io "*" screenshot "*) printf 'PNGDATA' > "$5" ;;
    esac`);
  stub("xcodegen", "exit 0");
  stub("xcodebuild", `cat "${root}/xcodebuild.out"; exit ${xcodebuildExit}`);
  stub("swift", `cat "${root}/swift.out"; exit ${swiftExit}`);
  const run = (script, args = [], env = {}) => spawnSync("bash", [join(root, "apps/ios/scripts", script), ...args], {
    encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, GLOOP_MIN_FREE_GB: "0", ...env },
  });
  const log = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { root, run, log };
}

test("xc-result: counts executed tests, names failures with their first error, and spots a test that never finished", () => {
  const r = parse([
    "Test Case '-[AppUITests.HomeUITests testShowsInjectedToday]' started.",
    "Test Case '-[AppUITests.HomeUITests testShowsInjectedToday]' passed (3.1 seconds).",
    "Test Case '-[AppUITests.HomeUITests testB]' started.",
    "/p/HomeUITests.swift:12: error: -[AppUITests.HomeUITests testB] : XCTAssertEqual failed: (\"a\") is not equal to (\"b\")",
    "Test Case '-[AppUITests.HomeUITests testB]' failed (1.0 seconds).",
    "Test Case '-[AppUITests.BackendUITests testC]' started.",
    "✔ Test daysBetween() passed after 0.001 seconds.",
  ].join("\n"));
  assert.equal(r.executed, 3);
  assert.equal(r.passed, 2);
  assert.deepEqual(r.failed, [{ name: "HomeUITests.testB", why: 'XCTAssertEqual failed: ("a") is not equal to ("b")' }]);
  assert.deepEqual(r.hung, ["BackendUITests.testC"]);
});

test("xc-result: a run that printed success but executed nothing is red; unknown flags exit 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "xc-result-")), log = join(dir, "log");
  writeFileSync(log, "Executed 0 tests, with 0 failures\n** TEST SUCCEEDED **\n");
  const cli = (...args) => spawnSync(process.execPath, [join(SCRIPTS, "xc-result.mjs"), ...args], { encoding: "utf8" });
  const zero = cli(log);
  assert.equal(zero.status, 1);
  assert.match(zero.stdout, /executed 0, passed 0, failed 0/);
  assert.match(zero.stdout, /RED: 0 tests executed/);
  assert.equal(cli(log, "--min", "0").status, 0);
  assert.equal(cli(log, "--bogus").status, 2);
  assert.equal(cli().status, 2);
  assert.equal(cli(join(dir, "missing")).status, 1);
});

test("sim.sh: refuses to run without a configured name, and rejects unknown arguments", () => {
  const p = project({ local: {} });
  const r = p.run("sim.sh", ["phone"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /iosSimPhone is not set/);
  assert.deepEqual(p.log(), [], "nothing was asked of simctl");
  assert.equal(project().run("sim.sh", ["watch"]).status, 2);
  assert.equal(project().run("sim.sh", ["phone", "explode"]).status, 2);
});

test("sim.sh: boots the existing device with exactly the configured name and prints its UDID", () => {
  const p = project();
  const r = p.run("sim.sh", ["phone"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "UDID-OURS");
  const calls = p.log().join("\n");
  assert.match(calls, /simctl boot UDID-OURS/);
  assert.doesNotMatch(calls, /simctl create/);
  assert.doesNotMatch(calls, /UDID-NEIGHBOUR|UDID-FOREIGN/);
});

test("sim.sh: creates the missing device with the newest matching type and the newest iOS runtime", () => {
  const p = project();
  const r = p.run("sim.sh", ["tablet"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "UDID-NEW");
  assert.ok(p.log().includes("xcrun simctl create Acme iPad type.iPad-Pro-11-M5 runtime.iOS-26-3"), p.log().join("\n"));
  assert.ok(p.log().includes("xcrun simctl boot UDID-NEW"));
});

test("sim.sh: shutdown and delete touch only this project's device; udid fails when it does not exist", () => {
  const p = project();
  assert.equal(p.run("sim.sh", ["phone", "delete"]).status, 0);
  assert.equal(p.run("sim.sh", ["phone", "shutdown"]).status, 0);
  const calls = p.log().filter((l) => /simctl (delete|shutdown|erase)/.test(l));
  assert.deepEqual(calls, ["xcrun simctl delete UDID-OURS"], "a device that is already shut down is not shut down again");
  assert.equal(p.run("sim.sh", ["tablet", "udid"]).status, 1);
  assert.equal(p.run("sim.sh", ["phone", "udid"]).stdout.trim(), "UDID-OURS");
});

test("ui-test.sh: regenerates the project, uses the own simulator and the shared DerivedData, and stops its fixture server", async () => {
  const port = String(await freePort());
  const p = project({ xcodebuild: "Test Case '-[AppUITests.HomeUITests testShowsInjectedToday]' passed (2.0 seconds).\n** TEST SUCCEEDED **\n" });
  const r = p.run("ui-test.sh", ["phone", "-only", "HomeUITests"], { FIXTURE_PORT: port });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ios-ui phone: executed 1, passed 1, failed 0/);
  const calls = p.log();
  const gen = calls.findIndex((l) => l.startsWith("xcodegen generate")), build = calls.findIndex((l) => l.startsWith("xcodebuild test"));
  assert.ok(gen >= 0 && gen < build, "xcodegen runs before xcodebuild");
  assert.match(calls[build], /-destination platform=iOS Simulator,id=UDID-OURS/);
  assert.match(calls[build], new RegExp(`-derivedDataPath ${p.root}/Library/Developer/Xcode/DerivedData/acme-shared`));
  assert.match(calls[build], /-only-testing:AppUITests\/HomeUITests$/);
  const status = spawnSync(process.execPath, [join(p.root, "tools/gloop/fixture-server.mjs"), "status", "--port", port], { encoding: "utf8" });
  assert.match(status.stdout, /not running/, "the fixture server it started is stopped again");
});

test("ui-test.sh: zero executed tests is red even when xcodebuild exits 0", async () => {
  const p = project({ xcodebuild: "Executed 0 tests, with 0 failures (0 unexpected) in 0.000 seconds\n** TEST SUCCEEDED **\n" });
  const r = p.run("ui-test.sh", ["phone", "-only", "NoSuchClass"], { FIXTURE_PORT: String(await freePort()) });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /RED: 0 tests executed/);
});

test("ui-test.sh: a failed test is red and named; a missing fixture port and bad arguments are refused", async () => {
  const failing = project({ xcodebuildExit: 65, xcodebuild: [
    "Test Case '-[AppUITests.HomeUITests testA]' passed (1.0 seconds).",
    "/x/HomeUITests.swift:9: error: -[AppUITests.HomeUITests testB] : XCTAssertTrue failed",
    "Test Case '-[AppUITests.HomeUITests testB]' failed (1.0 seconds).", "** TEST FAILED **", ""].join("\n") });
  const r = failing.run("ui-test.sh", ["tablet"], { FIXTURE_PORT: String(await freePort()) });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /executed 2, passed 1, failed 1/);
  assert.match(r.stdout, /FAILED HomeUITests\.testB: XCTAssertTrue failed/);
  const noPort = project().run("ui-test.sh", ["phone"], { FIXTURE_PORT: "" });
  assert.equal(noPort.status, 1);
  assert.match(noPort.stdout, /fixturePortIos is not set/);
  assert.equal(project().run("ui-test.sh", ["watch"]).status, 2);
  assert.equal(project().run("ui-test.sh", ["phone", "--fast"]).status, 2);
  assert.equal(project().run("ui-test.sh", ["phone", "-only"]).status, 2);
});

test("unit.sh: red when swift test fails, red when zero tests ran, green otherwise", () => {
  const ok = project({ swift: "Test Case '-[DomainTests.DaysBetweenTests testA]' passed (0.001 seconds).\n" }).run("unit.sh");
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /ios-unit Domain: executed 1, passed 1, failed 0/);
  const zero = project({ swift: "Executed 0 tests\n" }).run("unit.sh");
  assert.equal(zero.status, 1);
  const red = project({ swiftExit: 1, swift: "Test Case '-[DomainTests.DaysBetweenTests testA]' failed (0.001 seconds).\n" }).run("unit.sh");
  assert.equal(red.status, 1);
  assert.match(red.stdout, /FAILED DaysBetweenTests\.testA/);
  assert.equal(project().run("unit.sh", ["--all"]).status, 2);
});

test("the skeleton's two source trees declare the same accessibility ids and the same launch-argument names", () => {
  const swift = readFileSync(join(HERE, "../files/app/Packages/Domain/Sources/Domain/A11yID.swift"), "utf8");
  const kotlin = readFileSync(join(HERE, "../../android/files/app/domain/src/main/kotlin/A11yID.kt"), "utf8");
  const ids = (text, re) => [...text.matchAll(re)].map((m) => `${m[1]}=${m[2]}`).sort();
  assert.deepEqual(ids(swift, /static let (\w+) = "\\\(AppNamespace\.id\)(\.[\w.]+)"/g), ids(kotlin, /const val (\w+) = "\$\{AppNamespace\.ID\}(\.[\w.]+)"/g));
  const names = (text) => text.match(/names = (?:listOf\()?\[?([^\])\n]+)/)[1].replace(/\s/g, "");
  assert.equal(names(readFileSync(join(HERE, "../files/app/Packages/Domain/Sources/Domain/LaunchConfig.swift"), "utf8")),
    names(readFileSync(join(HERE, "../../android/files/app/domain/src/main/kotlin/LaunchConfig.kt"), "utf8")));
});

test("sim.sh launch and screenshot: only on this project's booted simulator, with the app's own bundle id", () => {
  const booted = structuredClone(DEVICES);
  booted.devices["com.apple.CoreSimulator.SimRuntime.iOS-26-0"][0].state = "Booted";
  const p = project();
  writeFileSync(join(p.root, "devices.json"), JSON.stringify(booted));
  writeFileSync(join(p.root, "apps/ios/project.yml"), "targets:\n  App:\n    settings:\n      base:\n        PRODUCT_BUNDLE_IDENTIFIER: com.acme.app\n  AppUITests:\n    settings:\n      base:\n        PRODUCT_BUNDLE_IDENTIFIER: com.acme.app.uitests\n");
  const launch = p.run("sim.sh", ["phone", "launch", "-acme_RESET", "YES", "-acme_TODAY", "2026-01-15"]);
  assert.equal(launch.status, 0, launch.stderr);
  assert.ok(p.log().includes("xcrun simctl launch --terminate-running-process UDID-OURS com.acme.app -acme_RESET YES -acme_TODAY 2026-01-15"), p.log().join("\n"));
  const shot = p.run("sim.sh", ["phone", "screenshot", join(p.root, "out/home.png")]);
  assert.equal(shot.status, 0, shot.stderr);
  assert.equal(readFileSync(join(p.root, "out/home.png"), "utf8"), "PNGDATA");
  assert.equal(p.run("sim.sh", ["phone", "screenshot"]).status, 2);
  assert.ok(p.log().filter((l) => /simctl (launch|io)/.test(l)).every((l) => l.includes("UDID-OURS")), "no other device was touched");
  // Not booted: refuse, do not boot as a side effect.
  const cold = project();
  assert.equal(cold.run("sim.sh", ["phone", "screenshot", "x.png"]).status, 1);
  assert.equal(cold.run("sim.sh", ["phone", "launch"]).status, 1);
  assert.ok(!cold.log().some((l) => /simctl (boot|launch|io)/.test(l)));
  assert.match(cold.run("sim.sh", ["tablet", "delete"]).stdout, /simulator "Acme iPad" does not exist/);
});

test("teardown.sh: deletes this project's simulators and its own build output, and refuses a DerivedData path that is not clearly its own", () => {
  const p = project();
  for (const d of ["Library/Developer/Xcode/DerivedData/acme-shared/Build", "Library/Developer/Xcode/DerivedData/other-app/Build", "apps/ios/App.xcodeproj", "apps/ios/Packages/Domain/.build"]) mkdirSync(join(p.root, d), { recursive: true });
  const r = p.run("teardown.sh", ["all"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.log().filter((l) => /simctl delete/.test(l)), ["xcrun simctl delete UDID-OURS"]);
  assert.ok(!existsSync(join(p.root, "Library/Developer/Xcode/DerivedData/acme-shared")) && !existsSync(join(p.root, "apps/ios/App.xcodeproj")) && !existsSync(join(p.root, "apps/ios/Packages/Domain/.build")));
  assert.ok(existsSync(join(p.root, "Library/Developer/Xcode/DerivedData/other-app/Build")), "another project's DerivedData stays");
  const odd = project({ local: { iosSimPhone: "Acme iPhone", iosSimTablet: "Acme iPad", iosDerivedData: "/tmp" } });
  const refused = odd.run("teardown.sh", ["build"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /left alone: \/tmp/);
  assert.equal(p.run("teardown.sh", ["now"]).status, 2);
});
