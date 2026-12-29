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
      "devicectl list devices --json-output "*) cp "${root}/real-devices.json" "$5" ;;
      "devicectl device info lockState "*) for last; do :; done; cp "${root}/lock.json" "$last" ;;
      "devicectl device uninstall app "*) exit 0 ;;
    esac`);
  writeFileSync(join(root, "real-devices.json"), JSON.stringify({ result: { devices: [] } }));
  writeFileSync(join(root, "lock.json"), JSON.stringify({ result: { passcodeRequired: false } }));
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
  writeFileSync(join(p.root, "apps/ios/project.yml"), "targets:\n  App:\n    settings:\n      base:\n        PRODUCT_BUNDLE_IDENTIFIER: com.acme.app$(GLOOP_ID_SUFFIX)\n  AppUITests:\n    settings:\n      base:\n        PRODUCT_BUNDLE_IDENTIFIER: com.acme.app.uitests\n");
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

// ── a real device ───────────────────────────────────────────────────────────────────────────────────────────
// What `xcrun devicectl list devices` reports: a device on the cable, one this Mac only remembers, a simulator.
const real = (udid, name, { tunnelState = "disconnected", developerModeStatus = "enabled", reality = "physical", platform = "iOS", pairingState = "paired" } = {}) => ({
  connectionProperties: { pairingState, tunnelState, ...(tunnelState === "unavailable" ? {} : { transportType: "wired" }) },
  deviceProperties: { name, osVersionNumber: "26.1", developerModeStatus },
  hardwareProperties: { udid, platform, reality, deviceType: "iPhone", marketingName: "iPhone 17" },
});
const attach = (p, ...devices) => writeFileSync(join(p.root, "real-devices.json"), JSON.stringify({ result: { devices } }));
const YML = (id) => `settings:\n  base:\n    GLOOP_ID_SUFFIX: ""\ntargets:\n  App:\n    settings:\n      base:\n        PRODUCT_BUNDLE_IDENTIFIER: ${id}\n  AppUITests:\n    settings:\n      base:\n        PRODUCT_BUNDLE_IDENTIFIER: com.acme.app.uitests\n`;
const LOCAL = { iosSimPhone: "Acme iPhone", iosSimTablet: "Acme iPad", appleTeamId: "TEAM123456", iosDevice: "auto" };

test("device.sh: the one attached device is the one; a remembered device, a simulator and an unpaired one are not attached", () => {
  // Not switched on for this machine: an attached device is left alone.
  const untouched = project();
  attach(untouched, real("UDID-REAL", "Work phone"));
  let r = untouched.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /real-device tests are not switched on for this machine \(iosDevice in gloop\.local\.json: "auto"/);
  assert.deepEqual([untouched.run("device.sh", ["probe"]).status, untouched.run("ui-test.sh", ["device"]).status], [1, 1]);
  assert.ok(!untouched.log().some((l) => /^(xcodebuild|xcodegen)/.test(l)));
  const p = project({ local: LOCAL });
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no iPhone or iPad is attached/);
  assert.match(p.run("device.sh", ["list"]).stdout, /no iPhone or iPad is attached/);
  attach(p, real("UDID-AWAY", "Old phone", { tunnelState: "unavailable" }), real("UDID-SIM", "Sim", { reality: "simulated" }), real("UDID-NEW", "New", { pairingState: "unpaired" }), real("UDID-WATCH", "Watch", { platform: "watchOS" }));
  assert.equal(p.run("device.sh", ["pick"]).status, 1);
  attach(p, real("UDID-AWAY", "Old phone", { tunnelState: "unavailable" }), real("UDID-REAL", "Work phone"));
  r = p.run("device.sh", ["pick"]);
  assert.deepEqual([r.status, r.stdout.trim()], [0, "UDID-REAL"]);
  assert.match(p.run("device.sh", ["list"]).stdout, /^UDID-REAL\tWork phone\tiPhone 17\tiOS 26\.1\tDeveloper Mode enabled\n$/);
  for (const bad of [[], ["pick", "x"], ["install"]]) assert.equal(p.run("device.sh", bad).status, 2);
});

test("device.sh: several devices need a name, a named device that is away is nothing to test on, and off means off", () => {
  const two = [real("UDID-A", "Work phone"), real("UDID-B", "Test pad")];
  let p = project({ local: LOCAL });
  attach(p, ...two);
  let r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /2 devices are attached and gloop\.local\.json does not say which one[^\n]*\n  Work phone \(iPhone 17, iOS 26\.1\)\n  Test pad/);
  for (const [iosDevice, want] of [["Test pad", "UDID-B"], ["UDID-A", "UDID-A"]]) {
    p = project({ local: { ...LOCAL, iosDevice } });
    attach(p, ...two);
    assert.equal(p.run("device.sh", ["pick"]).stdout.trim(), want);
  }
  p = project({ local: { ...LOCAL, iosDevice: "Someone else's" } });
  attach(p, ...two);
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the device named in gloop\.local\.json \(iosDevice\) is not attached/);
  p = project({ local: { ...LOCAL, iosDevice: "off" } });
  attach(p, real("UDID-A", "Work phone"));
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not switched on for this machine/);
  p = project({ local: LOCAL });
  attach(p, real("UDID-A", "Work phone", { developerModeStatus: "disabled" }));
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Developer Mode is off on "Work phone"/);
});

test("device.sh probe: nothing attached or a locked device is 'not there' with the reason; what the owner must settle lets the gate run and say so", () => {
  const p = project({ local: LOCAL });
  let r = p.run("device.sh", ["probe"]);
  assert.deepEqual([r.status, r.stdout.trim()], [1, "no iPhone or iPad is attached"]);
  attach(p, real("UDID-A", "Work phone"));
  assert.equal(p.run("device.sh", ["probe"]).status, 0);
  writeFileSync(join(p.root, "lock.json"), JSON.stringify({ result: { passcodeRequired: true } }));
  r = p.run("device.sh", ["probe"]);
  assert.deepEqual([r.status, r.stdout.trim()], [1, "the attached device is locked; unlock it to test on it"]);
  // A lock state that cannot be read is left for the run to find out.
  writeFileSync(join(p.root, "lock.json"), "not json");
  assert.equal(p.run("device.sh", ["probe"]).status, 0);
  attach(p, real("UDID-A", "Work phone"), real("UDID-B", "Test pad"));
  assert.equal(p.run("device.sh", ["probe"]).status, 0, "two devices and no name: the gate runs and is red with the list");
});

test("ui-test.sh device: signs for the team, builds an app of its own id, serves fixtures on the Mac's address, and boots no simulator", async () => {
  const port = String(await freePort());
  const p = project({ local: LOCAL, xcodebuild: "Test Case '-[AppUITests.HomeUITests testShowsInjectedToday]' passed (2.0 seconds).\n** TEST SUCCEEDED **\n" });
  writeFileSync(join(p.root, "apps/ios/project.yml"), YML("com.acme.app$(GLOOP_ID_SUFFIX)"));
  attach(p, real("UDID-REAL", "Work phone"));
  writeFileSync(join(p.root, "stub-bin/xcodebuild"), `#!/bin/bash\necho "xcodebuild $*" >> "${p.root}/calls.log"\necho "base=$TEST_RUNNER_FIXTURE_BASE" >> "${p.root}/calls.log"\nnode -e 'fetch(process.argv[1]).then((r) => r.json()).then((j) => console.log("health " + (j.root ? "ok" : "bad")), () => console.log("health unreachable"))' "$TEST_RUNNER_FIXTURE_BASE/__fixture/health" >> "${p.root}/calls.log"\ncat "${p.root}/xcodebuild.out"\n`);
  const r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port, GLOOP_DEVICE_HOST: "127.0.0.1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ios-ui device: device UDID-REAL, app id com\.acme\.app\.dev, fixtures at 127\.0\.0\.1:/);
  assert.match(r.stdout, /ios-ui device: executed 1, passed 1, failed 0/);
  const calls = p.log();
  const build = calls.find((l) => l.startsWith("xcodebuild test"));
  assert.match(build, /-destination platform=iOS,id=UDID-REAL /);
  assert.match(build, /-allowProvisioningUpdates DEVELOPMENT_TEAM=TEAM123456 GLOOP_ID_SUFFIX=\.dev$/);
  assert.ok(calls.includes(`base=http://127.0.0.1:${port}`) && calls.includes("health ok"), calls.join("\n"));
  assert.ok(!calls.some((l) => /simctl (boot|create|bootstatus)/.test(l)), "no simulator is touched");
  const status = spawnSync(process.execPath, [join(p.root, "tools/gloop/fixture-server.mjs"), "status", "--port", port], { encoding: "utf8" });
  assert.match(status.stdout, /not running/);
  // The owner chose to test the real id: no suffix.
  const q = project({ local: { ...LOCAL, iosDeviceReplaceApp: "true" }, xcodebuild: "Test Case '-[AppUITests.HomeUITests testA]' passed (1.0 seconds).\n" });
  writeFileSync(join(q.root, "apps/ios/project.yml"), YML("com.acme.app"));
  attach(q, real("UDID-REAL", "Work phone"));
  const again = q.run("ui-test.sh", ["device", "-only", "HomeUITests"], { FIXTURE_PORT: port, GLOOP_DEVICE_HOST: "127.0.0.1" });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(q.log().find((l) => l.startsWith("xcodebuild test")), /GLOOP_ID_SUFFIX= -only-testing:AppUITests\/HomeUITests$/);
});

test("ui-test.sh device: refuses before any build when the app on the device would be replaced, the id is a placeholder, or there is no team or device", async () => {
  const port = String(await freePort());
  const cases = [
    [{ local: LOCAL }, YML("com.acme.app$(GLOOP_ID_SUFFIX)"), [], /no iPhone or iPad is attached/],
    [{ local: { iosSimPhone: "Acme iPhone", iosDevice: "auto" } }, YML("com.acme.app$(GLOOP_ID_SUFFIX)"), [real("U", "Phone")], /appleTeamId is not set in gloop\.local\.json/],
    [{ local: LOCAL }, YML("com.example.acme$(GLOOP_ID_SUFFIX)"), [real("U", "Phone")], /still the placeholder com\.example\.acme/],
    [{ local: LOCAL }, YML("com.acme.app"), [real("U", "Phone")], /would install over the app that is on the device and the tests would reset its data\. Nothing was built or installed\.[^]*PRODUCT_BUNDLE_IDENTIFIER: com\.acme\.app\$\(GLOOP_ID_SUFFIX\)[^]*iosDeviceReplaceApp/],
    [{ local: LOCAL }, YML("com.acme.app$(GLOOP_ID_SUFFIX)"), [real("U", "Phone"), real("V", "Pad")], /2 devices are attached/],
  ];
  for (const [options, yml, devices, why] of cases) {
    const p = project(options);
    writeFileSync(join(p.root, "apps/ios/project.yml"), yml);
    attach(p, ...devices);
    const r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port, GLOOP_DEVICE_HOST: "127.0.0.1" });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, why);
    assert.ok(!p.log().some((l) => /^(xcodebuild|xcodegen)/.test(l)), `nothing is built: ${p.log().join(" | ")}`);
  }
});

test("ui-test.sh device: a fixture server the device cannot reach stops the run, and a failed run says what the owner can do", async () => {
  const port = String(await freePort());
  const p = project({ local: LOCAL, xcodebuild: "error: Developer Mode disabled\nxcodebuild: error: Unable to launch because the device is locked.\n** TEST FAILED **\n", xcodebuildExit: 65 });
  writeFileSync(join(p.root, "apps/ios/project.yml"), YML("com.acme.app$(GLOOP_ID_SUFFIX)"));
  attach(p, real("UDID-REAL", "Work phone"));
  // An address nothing answers at (TEST-NET-1): the device could not load its test data from there.
  let r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port, GLOOP_DEVICE_HOST: "192.0.2.1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /does not answer at 192\.0\.2\.1, the address the device would use/);
  assert.ok(!p.log().some((l) => l.startsWith("xcodebuild")));
  r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port, GLOOP_DEVICE_HOST: "127.0.0.1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /ios-ui device: the device was locked\. Unlock it/);
  assert.match(r.stdout, /ios-ui device: Developer Mode is off on the device/);
});

test("device.sh clean: removes the test build and the test runner, and never the app under its real id", () => {
  const p = project({ local: LOCAL });
  writeFileSync(join(p.root, "apps/ios/project.yml"), YML("com.acme.app$(GLOOP_ID_SUFFIX)"));
  attach(p, real("UDID-REAL", "Work phone"));
  const r = p.run("device.sh", ["clean"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.log().filter((l) => l.includes("uninstall")), ["xcrun devicectl device uninstall app --device UDID-REAL com.acme.app.dev", "xcrun devicectl device uninstall app --device UDID-REAL com.acme.app.uitests.xctrunner"]);
  const q = project({ local: { ...LOCAL, iosDeviceReplaceApp: "true" } });
  attach(q, real("UDID-REAL", "Work phone"));
  const refused = q.run("device.sh", ["clean"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /the app on the device is the real one; it is not removed by a script/);
  assert.ok(!q.log().some((l) => l.includes("uninstall")));
});

test("the seed project has the place for the device build's own bundle id, and asks for the local network in debug builds only", () => {
  const yml = readFileSync(join(HERE, "../files/app/project.yml"), "utf8");
  assert.match(yml, /^ {4}GLOOP_ID_SUFFIX: ""$/m);
  assert.match(yml, /^ {8}PRODUCT_BUNDLE_IDENTIFIER: \{\{BUNDLE_ID\}\}\$\(GLOOP_ID_SUFFIX\)$/m);
  // The UI test answers the local-network question only when it shows this very sentence.
  const reason = /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(join(HERE, "../files/app/App/Support/Info-Debug.plist"), "utf8"));
  assert.ok(reason, "NSLocalNetworkUsageDescription is in Info-Debug.plist");
  const support = readFileSync(join(HERE, "../files/app/AppUITests/UITestSupport.swift"), "utf8");
  assert.ok(support.includes(`private let localNetworkReason = "${reason[1].replace(/&apos;/g, "'")}"`), "UITestSupport.swift holds the same sentence");
  assert.match(support, /guard ours, buttons\.count == 2 else/);
  assert.doesNotMatch(readFileSync(join(HERE, "../files/app/App/Support/Info-Release.plist"), "utf8"), /NSLocalNetworkUsageDescription|NSAllowsLocalNetworking/);
});

test("device.sh in a git worktree: whether a real device may be used is read from the main checkout's machine file, never from a file written into the worktree", () => {
  const p = project();   // the main checkout: not switched on
  attach(p, real("UDID-REAL", "Work phone"));
  const git = (...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", ...a], { cwd: p.root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  git("init", "-q"); git("add", "apps"); git("commit", "-q", "-m", "scripts"); git("worktree", "add", "-q", "-b", "side", "wt");
  const inTree = "../../../wt/apps/ios/scripts/device.sh";
  writeFileSync(join(p.root, "wt/gloop.local.json"), JSON.stringify({ ...LOCAL, iosDeviceReplaceApp: "true" }));
  let r = p.run(inTree, ["pick"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /not switched on for this machine/);
  // Pointing git at another repository (whose folder says "auto") changes nothing.
  mkdirSync(join(p.root, "other"));
  spawnSync("git", ["init", "-q"], { cwd: join(p.root, "other") });
  writeFileSync(join(p.root, "other/gloop.local.json"), JSON.stringify(LOCAL));
  for (const env of [{ GIT_DIR: join(p.root, "other/.git") }, { GIT_COMMON_DIR: join(p.root, "other/.git") }, { GIT_DIR: join(p.root, "other/.git"), GIT_WORK_TREE: join(p.root, "other") }]) {
    r = p.run(inTree, ["pick"], env);
    assert.equal(r.status, 1, JSON.stringify(env));
    assert.match(r.stderr, /not switched on for this machine/);
  }
  // A worktree git cannot read switches nothing on, whatever its own file says.
  const gitFile = readFileSync(join(p.root, "wt/.git"), "utf8");
  writeFileSync(join(p.root, "wt/.git"), "not a git file\n");
  r = p.run(inTree, ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not switched on for this machine/);
  writeFileSync(join(p.root, "wt/.git"), gitFile);
  // And the other way round: the owner's "auto" in the main checkout counts in the worktree.
  writeFileSync(join(p.root, "gloop.local.json"), JSON.stringify(LOCAL));
  writeFileSync(join(p.root, "wt/gloop.local.json"), JSON.stringify({ iosDevice: "off" }));
  r = p.run(inTree, ["pick"]);
  assert.deepEqual([r.status, r.stdout.trim()], [0, "UDID-REAL"], r.stderr);
});
