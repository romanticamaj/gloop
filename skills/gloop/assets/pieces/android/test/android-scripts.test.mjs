// Protects: the Android device and test-runner scripts' decisions (own emulator only, adb -s with a time limit, zero tests is red).
// Scope: files/scripts/* run against stub adb, emulator, avdmanager and gradlew. No emulator, no Gradle build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { parse } from "../files/scripts/am-result.mjs";
import { collect, parseXml } from "../files/scripts/junit-result.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "../files/scripts");
const FIXTURE = join(HERE, "../../fixture/files");
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });
const PORT = 5600 + 2 * 7; // any even console port; never used for a real connection here
const SERIAL = `emulator-${PORT}`;

const OK_RUN = `INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: current=1
INSTRUMENTATION_STATUS: numtests=1
INSTRUMENTATION_STATUS: test=showsInjectedToday
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: test=showsInjectedToday
INSTRUMENTATION_STATUS_CODE: 0
INSTRUMENTATION_RESULT: stream=

OK (1 test)

INSTRUMENTATION_CODE: -1
`;
const FAILED_RUN = `INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: test=showsInjectedToday
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: stack=java.lang.AssertionError: test tag "acme.home.today" did not show "2026-01-15" within 20000 ms
\tat com.acme.app.UiTestSupportKt.waitText(UiTestSupport.kt:40)
INSTRUMENTATION_STATUS: test=showsInjectedToday
INSTRUMENTATION_STATUS_CODE: -2
INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: test=second
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: test=second
INSTRUMENTATION_STATUS_CODE: 0
INSTRUMENTATION_RESULT: stream=
FAILURES!!!
Tests run: 2,  Failures: 1

INSTRUMENTATION_CODE: -1
`;
const CRASHED_RUN = `INSTRUMENTATION_STATUS: class=com.acme.app.HomeTest
INSTRUMENTATION_STATUS: test=showsInjectedToday
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_RESULT: shortMsg=Process crashed.
INSTRUMENTATION_CODE: 0
`;
const EMPTY_RUN = `INSTRUMENTATION_RESULT: stream=

OK (0 tests)

INSTRUMENTATION_CODE: -1
`;

function project({ local, avdOnPort = "Acme_Phone", running = true, instrument = OK_RUN, installSleep = 0, foreground = "com.acme.app/.MainActivity", gradleExit = 0, avds = ["Acme_Phone"], foregroundSeq = null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "android-scripts-test-")));
  cpSync(SCRIPTS, join(root, "apps/android/scripts"), { recursive: true });
  cpSync(join(FIXTURE, "tools"), join(root, "tools/gloop"), { recursive: true });
  cpSync(join(FIXTURE, "fixtures"), join(root, "fixtures"), { recursive: true });
  mkdirSync(join(root, "apps/android/app"), { recursive: true });
  writeFileSync(join(root, "apps/android/app/build.gradle.kts"), 'android {\n    defaultConfig {\n        applicationId = "com.acme.app"\n    }\n}\n');
  writeFileSync(join(root, "gloop.config.json"), JSON.stringify({ name: "Acme", slug: "acme" }));
  writeFileSync(join(root, "gloop.local.json"), JSON.stringify(local ?? { androidAvdPhone: "Acme_Phone", androidPortPhone: PORT, androidAvdTablet: "Acme_Tablet", androidPortTablet: PORT + 2 }));
  const sdk = join(root, "sdk");
  const calls = join(root, "calls.log");
  const stub = (file, body) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `#!/bin/bash\necho "$(basename "$0") $*" >> "${calls}"\n${body}\n`); chmodSync(file, 0o755); };
  writeFileSync(join(root, "instrument.out"), instrument);
  stub(join(sdk, "platform-tools/adb"), `
    case "$*" in
      devices) echo "List of devices attached"; ${running ? `echo "${SERIAL}	device"` : ":"}; echo "REALPHONE123	device" ;;
      "-s ${SERIAL} emu avd name") echo "${avdOnPort}"; echo OK ;;
      "-s ${SERIAL} shell getprop sys.boot_completed") echo 1 ;;
      "-s ${SERIAL} shell uptime") echo " 10:00:00 up 5 days,  1:02,  0 users" ;;
      "-s ${SERIAL} shell dumpsys activity activities")
        fg="${foreground}"
        if [ -s "${root}/foreground.seq" ]; then fg="$(head -1 "${root}/foreground.seq")"; sed -i.bak 1d "${root}/foreground.seq"; fi
        echo "    topResumedActivity=ActivityRecord{1 u0 $fg t1}" ;;
      "-s ${SERIAL} exec-out screencap -p") printf 'PNGDATA' ;;
      "-s ${SERIAL} install "*) sleep ${installSleep}; echo Success ;;
      "-s ${SERIAL} shell am instrument "*) cat "${root}/instrument.out" ;;
      "devices -l") echo "List of devices attached"; ${running ? `echo "${SERIAL}          device product:sdk model:sdk_gphone64 transport_id:1"` : ":"}; cat "${root}/real-devices.txt" ;;
      "-s "*" shell getprop ro.kernel.qemu") if [ -f "${root}/qemu-$2" ]; then echo 1; else echo 0; fi ;;
      "-s "*" shell getprop ro.product.model") echo "Pixel 9" ;;
      "-s "*" shell getprop ro.build.version.release") echo "16" ;;
      "-s "*" shell dumpsys window") if [ -f "${root}/locked-$2" ]; then echo "  mDreamingLockscreen=true mShowingDream=false"; else echo "  mDreamingLockscreen=false"; fi ;;
      "-s "*" install "*) if [ -f "${root}/install.out" ]; then cat "${root}/install.out"; exit 1; fi; echo Success ;;
      "-s "*" shell am instrument "*) cat "${root}/instrument.out" ;;
      "-s "*" uninstall "*) echo Success ;;
    esac`);
  writeFileSync(join(root, "real-devices.txt"), "REALPHONE123           device usb:1-1 product:panther model:Pixel_9 device:panther transport_id:2\n");
  stub(join(sdk, "emulator/emulator"), `if [ "$1" = "-list-avds" ]; then printf '%s\\n' ${avds.map((a) => `"${a}"`).join(" ")}; fi`);
  stub(join(sdk, "cmdline-tools/latest/bin/avdmanager"), 'if [ "$1" = "create" ]; then cat >/dev/null; fi; exit 0');
  if (foregroundSeq) writeFileSync(join(root, "foreground.seq"), foregroundSeq.join("\n") + "\n");
  stub(join(root, "apps/android/gradlew"), `
    mkdir -p app/build/outputs/apk/debug app/build/outputs/apk/androidTest/debug
    : > app/build/outputs/apk/debug/app-debug.apk; : > app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
    exit ${gradleExit}`);
  const run = (script, args = [], env = {}) => spawnSync("bash", [join(root, "apps/android/scripts", script), ...args], {
    encoding: "utf8", env: { ...process.env, ANDROID_HOME: sdk, HOME: root, GLOOP_MIN_FREE_GB: "0", GLOOP_INSTRUMENT_PS: "", ...env },
  });
  const log = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { root, sdk, run, log };
}

test("am-result: a clean run, a failure with its reason, a crash and an empty run", () => {
  assert.deepEqual(parse(OK_RUN), { executed: 1, passed: 1, failed: [], skipped: [], hung: [], completed: true, problem: "" });
  const failed = parse(FAILED_RUN);
  assert.equal(failed.executed, 2);
  assert.deepEqual(failed.failed.map((f) => f.name), ["HomeTest.showsInjectedToday"]);
  assert.match(failed.failed[0].why, /did not show "2026-01-15"/);
  const crashed = parse(CRASHED_RUN);
  assert.equal(crashed.completed, false);
  assert.equal(crashed.problem, "Process crashed.");
  assert.deepEqual(crashed.hung, ["HomeTest.showsInjectedToday"]);
  assert.equal(parse(EMPTY_RUN).executed, 0);
});

test("am-result command line: exit 1 for failure, crash and zero tests; exit 2 for unknown flags", () => {
  const dir = mkdtempSync(join(tmpdir(), "am-result-"));
  const cli = (text, ...args) => { writeFileSync(join(dir, "log"), text); return spawnSync(process.execPath, [join(SCRIPTS, "am-result.mjs"), join(dir, "log"), ...args], { encoding: "utf8" }); };
  assert.equal(cli(OK_RUN).status, 0);
  assert.match(cli(FAILED_RUN).stdout, /executed 2, passed 1, failed 1\n\s+FAILED HomeTest\.showsInjectedToday/);
  assert.equal(cli(FAILED_RUN).status, 1);
  assert.match(cli(CRASHED_RUN).stdout, /RED: the run did not complete: Process crashed\./);
  assert.equal(cli(CRASHED_RUN).status, 1);
  assert.match(cli(EMPTY_RUN).stdout, /RED: 0 tests executed/);
  assert.equal(cli(EMPTY_RUN).status, 1);
  assert.equal(cli(OK_RUN, "--bogus").status, 2);
});

test("junit-result: sums reports, names failures, and treats no reports as zero tests", () => {
  const xml = `<testsuite name="s" tests="3"><testcase name="a()" classname="com.acme.DaysBetweenTest" time="0"/>
    <testcase name="b()" classname="com.acme.DaysBetweenTest"><failure message="expected: &lt;1&gt; but was: &lt;2&gt;" type="x">trace</failure></testcase>
    <testcase name="c()" classname="com.acme.DaysBetweenTest"><skipped/></testcase></testsuite>`;
  assert.deepEqual(parseXml(xml), { tests: 3, skipped: 1, failed: [{ name: "DaysBetweenTest.b()", why: "expected: <1> but was: <2>" }] });
  const dir = mkdtempSync(join(tmpdir(), "junit-result-"));
  mkdirSync(join(dir, "test-results/test"), { recursive: true });
  writeFileSync(join(dir, "test-results/test/TEST-a.xml"), xml);
  assert.deepEqual(collect([join(dir, "test-results")]), { files: 1, executed: 2, skipped: 1, failed: [{ name: "DaysBetweenTest.b()", why: "expected: <1> but was: <2>" }], passed: 1 });
  const cli = (...args) => spawnSync(process.execPath, [join(SCRIPTS, "junit-result.mjs"), ...args], { encoding: "utf8" });
  assert.equal(cli(join(dir, "test-results")).status, 1);
  const none = cli(join(dir, "nowhere"));
  assert.equal(none.status, 1);
  assert.match(none.stdout, /RED: 0 tests executed/);
  assert.equal(cli("--wat", dir).status, 2);
  assert.equal(cli().status, 2);
});

test("instrument-busy: only a real adb instrument run on this serial (or on no serial) counts", () => {
  const busy = (ps, serial = SERIAL) => spawnSync("bash", [join(SCRIPTS, "instrument-busy.sh"), serial], { env: { ...process.env, GLOOP_INSTRUMENT_PS: ps } }).status === 0;
  assert.equal(busy(`101 /sdk/platform-tools/adb -s ${SERIAL} shell am instrument -w -r com.acme.app.test/Runner`), true);
  assert.equal(busy("102 adb shell am instrument -w x/y"), true, "no serial: could be any device");
  assert.equal(busy("103 adb -s emulator-0000 shell am instrument -w x/y"), false, "another device");
  assert.equal(busy(`104 /bin/zsh -c adb -s ${SERIAL} shell am instrument -w x/y`), false, "a wrapper shell is not adb");
  assert.equal(busy(`105 tail -f am instrument.log\n106 grep am instrument\n107 adb -s ${SERIAL} shell getprop`), false);
  assert.equal(busy(""), false);
  assert.equal(spawnSync("bash", [join(SCRIPTS, "instrument-busy.sh")]).status, 2);
});

test("emu.sh: needs its own AVD name and an even port in range; rejects unknown arguments", () => {
  assert.equal(project({ local: {} }).run("emu.sh", ["serial"]).status, 2);
  assert.equal(project({ local: { androidAvdPhone: "Acme_Phone", androidPortPhone: PORT + 1 } }).run("emu.sh", ["serial"]).status, 2);
  assert.equal(project({ local: { androidAvdPhone: "Acme_Phone", androidPortPhone: 80 } }).run("emu.sh", ["serial"]).status, 2);
  assert.equal(project().run("emu.sh", ["reboot"]).status, 2);
  assert.equal(project().run("emu.sh", ["boot", "watch"]).status, 2);
  assert.equal(project().run("emu.sh", ["serial", "phone"]).stdout.trim(), SERIAL);
  assert.equal(project().run("emu.sh", ["serial", "tablet"]).stdout.trim(), `emulator-${PORT + 2}`);
});

test("emu.sh boot: uses the running emulator when it is this project's AVD, and warns when it has been up for days", () => {
  const p = project();
  const r = p.run("emu.sh", ["boot"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), SERIAL);
  assert.match(r.stderr, /has been up 5 days/);
  assert.ok(!p.log().some((l) => l.startsWith("emulator -avd")), "no second emulator is started");
});

test("emu.sh: another project's emulator on our port is neither used nor killed", () => {
  const p = project({ avdOnPort: "Neighbour_Pixel" });
  const boot = p.run("emu.sh", ["boot"]);
  assert.equal(boot.status, 3);
  assert.match(boot.stderr, /is "Neighbour_Pixel", not this project's "Acme_Phone"/);
  assert.equal(p.run("emu.sh", ["kill"]).status, 3);
  assert.ok(!p.log().some((l) => /emu kill/.test(l)), "emu kill was never sent");
});

test("emu.sh boot: starts the missing emulator on its fixed port without saving a snapshot; refuses an AVD that does not exist", () => {
  const p = project({ running: false });
  const r = p.run("emu.sh", ["boot"], { GLOOP_EMU_ARGS: "-no-window" });
  assert.equal(r.status, 0, r.stderr);
  // The emulator is started in the background and the script does not wait for the stub to write its line.
  let start;
  for (let i = 0; i < 100 && !start; i += 1) {
    start = p.log().find((l) => l.startsWith("emulator -avd"));
    if (!start) spawnSync("sleep", ["0.05"]);
  }
  assert.equal(start, `emulator -avd Acme_Phone -port ${PORT} -no-snapshot-save -no-boot-anim -no-window`);
  const missing = project({ running: false, avds: [] }).run("emu.sh", ["boot"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /does not exist; run: emu\.sh create phone/);
});

test("emu.sh boot: after starting a new emulator it waits out the first-boot welcome sheet; a running one is not waited for", async () => {
  const WELCOME = "com.google.android.gms/.setupservices.CoverSheetWelcomeActivity";
  const fresh = project({ running: false, foregroundSeq: [WELCOME, WELCOME], foreground: "com.google.android.apps.nexuslauncher/.NexusLauncherActivity" });
  const boot = fresh.run("emu.sh", ["boot"], { GLOOP_EMU_SETTLE_POLL: "1" });
  assert.equal(boot.status, 0, boot.stderr);
  assert.equal(boot.stdout.trim(), SERIAL);
  assert.equal(fresh.log().filter((l) => /dumpsys activity activities/.test(l)).length, 3, "polled until the launcher was in front");
  assert.equal(fresh.run("emu.sh", ["check-fg"]).status, 0);
  // The sheet never leaves: HOME is pressed once, boot still answers, and check-fg is the one that says red.
  const stuck = project({ running: false, foreground: WELCOME });
  const r = stuck.run("emu.sh", ["boot"], { GLOOP_EMU_SETTLE_POLL: "1", GLOOP_EMU_SETTLE_TIMEOUT: "3" });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /neither the launcher nor this app came to the front within 3 s/);
  assert.equal(stuck.log().filter((l) => /input keyevent KEYCODE_HOME/.test(l)).length, 1);
  assert.equal(stuck.run("emu.sh", ["check-fg"]).status, 3);
  // An emulator that was already running with a foreign app in front: no waiting, no key press.
  const foreign = project({ foreground: "com.other.app/.Main" });
  assert.equal(foreign.run("emu.sh", ["boot"]).status, 0);
  assert.ok(!foreign.log().some((l) => /dumpsys|keyevent/.test(l)));
});

test("emu.sh delete: stops and deletes only this project's AVD; launch and screenshot act on its serial only", () => {
  const p = project();
  const del = p.run("emu.sh", ["delete", "phone"], { GLOOP_EMU_STOP_TIMEOUT: "2" });
  assert.equal(del.status, 0, del.stderr);
  assert.match(del.stdout, /deleted AVD Acme_Phone/);
  assert.ok(p.log().includes(`adb -s ${SERIAL} emu kill`));
  assert.ok(p.log().includes("avdmanager delete avd -n Acme_Phone"));
  const gone = project({ running: false, avds: [] });
  assert.match(gone.run("emu.sh", ["delete"]).stdout, /AVD Acme_Phone does not exist/);
  assert.ok(!gone.log().some((l) => /avdmanager delete/.test(l)));
  const neighbour = project({ avdOnPort: "Neighbour_Pixel" });
  assert.equal(neighbour.run("emu.sh", ["delete"]).status, 3);
  assert.ok(!neighbour.log().some((l) => /emu kill|avdmanager delete/.test(l)), "a neighbour's emulator is neither stopped nor deleted");
  assert.equal(neighbour.run("emu.sh", ["screenshot", "phone", join(neighbour.root, "x.png")]).status, 3);

  const q = project();
  mkdirSync(join(q.root, "apps/android/domain/src/main/kotlin"), { recursive: true });
  writeFileSync(join(q.root, "apps/android/domain/src/main/kotlin/AppNamespace.kt"), 'object AppNamespace {\n    const val ARG = "acme"\n}\n');
  const shot = q.run("emu.sh", ["screenshot", "phone", join(q.root, "out/home.png")]);
  assert.equal(shot.status, 0, shot.stderr);
  assert.equal(readFileSync(join(q.root, "out/home.png"), "utf8"), "PNGDATA");
  assert.equal(q.run("emu.sh", ["launch", "phone", "RESET=YES", "TODAY=2026-01-15"]).status, 0);
  assert.ok(q.log().includes(`adb -s ${SERIAL} shell am start -S -W -n 'com.acme.app/.MainActivity' --es 'acme_RESET' 'YES' --es 'acme_TODAY' '2026-01-15'`), q.log().join("\n"));
  assert.equal(q.run("emu.sh", ["launch", "phone", "lowercase"]).status, 2);
  assert.equal(q.run("emu.sh", ["screenshot", "phone"]).status, 2);
  assert.equal(project({ running: false }).run("emu.sh", ["screenshot", "phone", "x.png"]).status, 1);
});

test("the :domain build declares the shared-vectors directory only when it exists (the parity piece brings it)", () => {
  const gradle = readFileSync(join(HERE, "../files/app/domain/build.gradle.kts"), "utf8");
  assert.match(gradle, /if \(vectors\.isDirectory\) inputs\.dir\(vectors\)/);
  assert.doesNotMatch(gradle.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n"), /inputs\.dir\(vectors\)\.optional\(\)/);
});

test("emu.sh create: uses an installed system image and never downloads; fails clearly when none is installed", () => {
  const none = project({ avds: [] });
  const r = none.run("emu.sh", ["create"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /this script does not download/);
  const p = project({ avds: [] });
  const abi = process.arch === "arm64" ? "arm64-v8a" : "x86_64";
  mkdirSync(join(p.sdk, `system-images/android-34/google_apis/${abi}`), { recursive: true });
  mkdirSync(join(p.sdk, `system-images/android-36/google_apis/${abi}`), { recursive: true });
  const ok = p.run("emu.sh", ["create", "tablet"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(p.log().includes(`avdmanager create avd -n Acme_Tablet -k system-images;android-36;google_apis;${abi} -d pixel_tablet`), p.log().join("\n"));
  assert.ok(!p.log().some((l) => /sdkmanager/.test(l)));
  assert.match(project().run("emu.sh", ["create"]).stdout, /AVD Acme_Phone exists/);
});

test("emu.sh image: read-only answer to 'is a system image installed'; creates nothing, starts nothing", () => {
  const none = project({ avds: [] });
  const r = none.run("emu.sh", ["image"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no google_apis system image/);
  const p = project({ avds: [] });
  const abi = process.arch === "arm64" ? "arm64-v8a" : "x86_64";
  mkdirSync(join(p.sdk, `system-images/android-35/google_apis/${abi}`), { recursive: true });
  const ok = p.run("emu.sh", ["image"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`^system image installed: system-images;android-35;google_apis;${abi}\\n$`));
  assert.ok(!p.log().some((l) => /avdmanager|emulator |adb /.test(l)), p.log().join("\n"));
  assert.equal(p.run("emu.sh", ["image", "phone", "extra"]).status, 2);
});

test("ui-test.sh: builds APKs, installs and instruments on its own serial only, passes the fixture address", async () => {
  const port = String(await freePort());
  const p = project();
  const r = p.run("ui-test.sh", ["phone", "-only", "HomeTest"], { FIXTURE_PORT: port });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /android-ui phone: executed 1, passed 1, failed 0/);
  const calls = p.log();
  assert.ok(calls.includes("gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest"));
  assert.ok(calls.includes(`adb -s ${SERIAL} install -r -t app/build/outputs/apk/debug/app-debug.apk`));
  assert.ok(calls.includes(`adb -s ${SERIAL} install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk`));
  assert.ok(calls.includes(`adb -s ${SERIAL} shell am instrument -w -r -e class com.acme.app.HomeTest -e fixtureBase http://10.0.2.2:${port} com.acme.app.test/androidx.test.runner.AndroidJUnitRunner`), calls.join("\n"));
  const adb = calls.filter((l) => l.startsWith("adb ") && l !== "adb devices");
  assert.ok(adb.length > 0 && adb.every((l) => l.startsWith(`adb -s ${SERIAL} `)), "every adb command names the serial");
  const status = spawnSync(process.execPath, [join(p.root, "tools/gloop/fixture-server.mjs"), "status", "--port", port], { encoding: "utf8" });
  assert.match(status.stdout, /not running/);
});

test("ui-test.sh: failures, a crash and zero tests are red although adb exits 0", async () => {
  for (const [instrument, expect] of [[FAILED_RUN, /FAILED HomeTest\.showsInjectedToday/], [CRASHED_RUN, /did not complete: Process crashed/], [EMPTY_RUN, /RED: 0 tests executed/]]) {
    const r = project({ instrument }).run("ui-test.sh", ["phone"], { FIXTURE_PORT: String(await freePort()) });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, expect);
  }
});

test("ui-test.sh: a frozen install is cut off, a busy emulator is not disturbed, a foreign foreground stops the run", async () => {
  const frozen = project({ installSleep: 30 }).run("ui-test.sh", ["phone"], { FIXTURE_PORT: String(await freePort()), GLOOP_ADB_INSTALL_TIMEOUT: "1" });
  assert.equal(frozen.status, 1);
  assert.match(frozen.stdout + frozen.stderr, /adb install did not finish within 1 s/);
  const busyProject = project();
  const busy = busyProject.run("ui-test.sh", ["phone"], { FIXTURE_PORT: String(await freePort()), GLOOP_INSTRUMENT_PS: `9 adb -s ${SERIAL} shell am instrument -w x/y` });
  assert.equal(busy.status, 75);
  assert.ok(!busyProject.log().some((l) => / install /.test(l)), "nothing was installed over the running test");
  const foreign = project({ foreground: "com.other.app/.Main" }).run("ui-test.sh", ["phone"], { FIXTURE_PORT: String(await freePort()) });
  assert.equal(foreign.status, 3);
});

test("ui-test.sh: a failed build is red before any device is touched; bad arguments exit 2", async () => {
  const p = project({ gradleExit: 1 });
  const r = p.run("ui-test.sh", ["phone"], { FIXTURE_PORT: String(await freePort()) });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /build failed/);
  assert.ok(!p.log().some((l) => l.startsWith("adb")));
  assert.equal(project().run("ui-test.sh", []).status, 2);
  assert.equal(project().run("ui-test.sh", ["phone", "--all"]).status, 2);
});

test("no script runs installDebug or connectedAndroidTest, stops the Gradle daemon, or calls adb without a serial", () => {
  for (const name of ["ui-test.sh", "unit.sh", "emu.sh", "lib.sh"]) {
    const code = readFileSync(join(SCRIPTS, name), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    assert.doesNotMatch(code, /installDebug|connected\w*AndroidTest|gradlew[^\n]*--stop/, name);
    for (const m of code.matchAll(/sy_adb ([^\n]*)/g)) assert.ok(/^(-s "\$\{serial\}"|devices|"\$@")/.test(m[1]) || m[1].startsWith("()"), `${name}: adb without -s: ${m[0]}`);
  }
  // device.sh asks about real devices: every adb command but the listing names the serial it was given.
  const device = readFileSync(join(SCRIPTS, "device.sh"), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  assert.doesNotMatch(device, /installDebug|connected\w*AndroidTest| install /);
  for (const m of device.matchAll(/sy_adb ([^\n]*)/g)) assert.ok(/^(-s "\$\{(serial|1)\}"|devices -l)/.test(m[1]), `device.sh: adb without -s: ${m[0]}`);
});

test("unit.sh: counts this run's JUnit reports; zero tests and a Gradle failure are red", () => {
  const xml = '<testsuite tests="1"><testcase name="a()" classname="com.acme.T"/></testsuite>';
  const withGradle = (body) => {
    const p = project();
    writeFileSync(join(p.root, "apps/android/gradlew"), `#!/bin/bash\necho "gradlew $*" >> "${p.root}/calls.log"\n${body}\n`);
    return p;
  };
  const ok = withGradle(`mkdir -p domain/build/test-results/test; echo '${xml}' > domain/build/test-results/test/TEST-a.xml`);
  const r = ok.run("unit.sh");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /android-unit: executed 1, passed 1, failed 0/);
  assert.ok(ok.log().includes("gradlew -q :domain:test :app:testDebugUnitTest"));
  const stale = withGradle("exit 0");
  mkdirSync(join(stale.root, "apps/android/domain/build/test-results/test"), { recursive: true });
  writeFileSync(join(stale.root, "apps/android/domain/build/test-results/test/TEST-old.xml"), xml);
  assert.equal(stale.run("unit.sh").status, 1, "reports left by an earlier run do not count");
  assert.equal(withGradle(`mkdir -p domain/build/test-results/test; echo '${xml}' > domain/build/test-results/test/TEST-a.xml; exit 1`).run("unit.sh").status, 1);
  assert.equal(project().run("unit.sh", ["--x"]).status, 2);
});

test("teardown.sh: deletes this project's AVDs and the build output inside apps/android, nothing else", () => {
  const p = project({ running: false, avds: ["Acme_Phone", "Acme_Tablet", "Neighbour_Pixel"] });
  for (const d of ["apps/android/app/build/x", "apps/android/domain/build/x", "apps/android/.gradle/x", "home-gradle/caches"]) mkdirSync(join(p.root, d), { recursive: true });
  const r = p.run("teardown.sh", ["all"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.log().filter((l) => l.startsWith("avdmanager")), ["avdmanager delete avd -n Acme_Phone", "avdmanager delete avd -n Acme_Tablet"]);
  assert.match(r.stdout, /removed apps\/android\/app\/build/);
  assert.ok(!existsSync(join(p.root, "apps/android/app/build")) && !existsSync(join(p.root, "apps/android/domain/build")) && !existsSync(join(p.root, "apps/android/.gradle")));
  assert.ok(existsSync(join(p.root, "home-gradle/caches")) && existsSync(join(p.root, "apps/android/app/build.gradle.kts")));
  assert.ok(!p.log().some((l) => /--stop/.test(l)));
  assert.equal(p.run("teardown.sh", []).status, 2);
  assert.equal(p.run("teardown.sh", ["everything"]).status, 2);
});

test("the shipped Gradle wrapper jar is the one named in THIRD_PARTY_NOTICES.md, at the version the properties file downloads", async () => {
  const { createHash } = await import("node:crypto");
  const jar = readFileSync(join(HERE, "../files/app/gradle/wrapper/gradle-wrapper.jar"));
  const notice = readFileSync(join(HERE, "../../../../../../THIRD_PARTY_NOTICES.md"), "utf8");
  assert.ok(notice.includes(createHash("sha256").update(jar).digest("hex")), "the jar changed: update the notice (and check the hash against Gradle's published one)");
  const version = /gradle-([0-9.]+)-bin\.zip/.exec(readFileSync(join(HERE, "../files/app/gradle/wrapper/gradle-wrapper.properties"), "utf8"))[1];
  assert.ok(notice.includes(`| Version | ${version} `));
});

// ── a real device ───────────────────────────────────────────────────────────────────────────────────────────
const REAL = "REALPHONE123";
const GRADLE_WITH_SUFFIX = 'android {\n    defaultConfig {\n        applicationId = "com.acme.app"\n    }\n    buildTypes {\n        debug {\n            (project.findProperty("gloopIdSuffix") as String?)?.takeIf { it.isNotEmpty() }?.let { applicationIdSuffix = it }\n        }\n    }\n}\n';
const BASE_LOCAL = { androidAvdPhone: "Acme_Phone", androidPortPhone: PORT, androidAvdTablet: "Acme_Tablet", androidPortTablet: PORT + 2, androidDevice: "auto" };
const attached = (p, ...lines) => writeFileSync(join(p.root, "real-devices.txt"), lines.map((l) => `${l}\n`).join(""));
const usb = (serial, state = "device") => `${serial}           ${state} usb:1-1 product:panther model:Pixel_9 device:panther transport_id:2`;

test("device.sh: the one attached real device is the one; an emulator is never a real device, whatever its serial", () => {
  // Not switched on for this machine: the attached phone is left alone.
  const untouched = project();
  let r = untouched.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /real-device tests are not switched on for this machine \(androidDevice in gloop\.local\.json: "auto"/);
  assert.deepEqual([untouched.run("device.sh", ["probe"]).status, untouched.run("ui-test.sh", ["device"]).status], [1, 1]);
  assert.ok(!untouched.log().some((l) => /^gradlew| install /.test(l)));
  const p = project({ local: BASE_LOCAL });
  r = p.run("device.sh", ["pick"]);
  assert.deepEqual([r.status, r.stdout.trim()], [0, REAL], r.stderr);
  assert.match(p.run("device.sh", ["list"]).stdout, new RegExp(`^${REAL}\\tPixel 9\\tAndroid 16\\tdevice\\n$`));
  // An emulator reached over the network has an address for a serial.
  attached(p, usb("192.0.2.5:5555"));
  writeFileSync(join(p.root, "qemu-192.0.2.5:5555"), "");
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no Android phone or tablet is attached/);
  assert.match(p.run("device.sh", ["list"]).stdout, /no Android phone or tablet is attached/);
  for (const bad of [[], ["pick", "x"], ["install"]]) assert.equal(p.run("device.sh", bad).status, 2);
});

test("device.sh: several devices need a serial, an unaccepted debugging prompt is the owner's, a named device that is away is nothing to test on, off means off", () => {
  let p = project({ local: BASE_LOCAL });
  attached(p, usb("AAA111"), usb("BBB222"));
  let r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /2 devices are attached and gloop\.local\.json does not say which one[^\n]*\n  AAA111 \(Pixel 9\)\n  BBB222/);
  p = project({ local: { ...BASE_LOCAL, androidDevice: "BBB222" } });
  attached(p, usb("AAA111"), usb("BBB222"));
  assert.equal(p.run("device.sh", ["pick"]).stdout.trim(), "BBB222");
  attached(p, usb("AAA111"));
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the device named in gloop\.local\.json \(androidDevice\) is not attached/);
  p = project({ local: { ...BASE_LOCAL, androidDevice: "off" } });
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not switched on for this machine/);
  p = project({ local: BASE_LOCAL });
  attached(p, usb("AAA111", "unauthorized"));
  r = p.run("device.sh", ["pick"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /accept the USB debugging prompt/);
});

test("device.sh probe: nothing attached or a locked device is 'not there' with the reason; what the owner must settle lets the gate run and say so", () => {
  const p = project({ local: BASE_LOCAL });
  assert.equal(p.run("device.sh", ["probe"]).status, 0);
  writeFileSync(join(p.root, `locked-${REAL}`), "");
  let r = p.run("device.sh", ["probe"]);
  assert.deepEqual([r.status, r.stdout.trim()], [1, "the attached device is locked; unlock it to test on it"]);
  attached(p);
  r = p.run("device.sh", ["probe"]);
  assert.deepEqual([r.status, r.stdout.trim()], [1, "no Android phone or tablet is attached"]);
  attached(p, usb("AAA111"), usb("BBB222"));
  assert.equal(p.run("device.sh", ["probe"]).status, 0, "two devices and no serial: the gate runs and is red with the list");
});

test("ui-test.sh device: an app of its own id on the real device only, fixtures through adb reverse, and the emulator is left alone", async () => {
  const port = String(await freePort());
  const p = project({ local: BASE_LOCAL });
  writeFileSync(join(p.root, "apps/android/app/build.gradle.kts"), GRADLE_WITH_SUFFIX);
  const r = p.run("ui-test.sh", ["device", "-only", "HomeTest"], { FIXTURE_PORT: port });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /android-ui device: executed 1, passed 1, failed 0/);
  const calls = p.log();
  assert.ok(calls.includes("gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest -PgloopIdSuffix=.dev"), calls.join("\n"));
  assert.ok(calls.includes(`adb -s ${REAL} install -r -t app/build/outputs/apk/debug/app-debug.apk`));
  assert.ok(calls.includes(`adb -s ${REAL} reverse tcp:${port} tcp:${port}`));
  assert.ok(calls.includes(`adb -s ${REAL} shell am instrument -w -r -e class com.acme.app.HomeTest -e fixtureBase http://127.0.0.1:${port} com.acme.app.dev.test/androidx.test.runner.AndroidJUnitRunner`), calls.join("\n"));
  assert.ok(calls.indexOf(`adb -s ${REAL} reverse --remove tcp:${port}`) > calls.findIndex((l) => l.includes("am instrument")), "the reverse rule is taken away after the run");
  assert.ok(!calls.some((l) => l.includes(SERIAL) && !l.startsWith("adb devices")) && !calls.some((l) => /^emulator |uninstall/.test(l)), "no emulator is started or used, nothing is uninstalled");
  const status = spawnSync(process.execPath, [join(p.root, "tools/gloop/fixture-server.mjs"), "status", "--port", port], { encoding: "utf8" });
  assert.match(status.stdout, /not running/);
  // The owner chose the real id.
  const q = project({ local: { ...BASE_LOCAL, androidDeviceReplaceApp: "true" } });
  assert.equal(q.run("ui-test.sh", ["device"], { FIXTURE_PORT: port }).status, 0);
  assert.ok(q.log().includes("gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest"));
  assert.ok(q.log().some((l) => l.endsWith("com.acme.app.test/androidx.test.runner.AndroidJUnitRunner")));
});

test("ui-test.sh device: refuses before any build when the app on the device would be replaced or there is no device; a refused install removes nothing", async () => {
  const port = String(await freePort());
  let p = project({ local: BASE_LOCAL });
  let r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /would install over the app that is on the device and the tests would reset its data\. Nothing was built or installed\.[^]*gloopIdSuffix[^]*androidDeviceReplaceApp/);
  assert.ok(!p.log().some((l) => /^gradlew| install /.test(l)));
  p = project({ local: BASE_LOCAL });
  attached(p);
  r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /android-ui device: no Android phone or tablet is attached/);
  assert.ok(!p.log().some((l) => /^gradlew/.test(l)));
  p = project({ local: BASE_LOCAL });
  writeFileSync(join(p.root, "apps/android/app/build.gradle.kts"), GRADLE_WITH_SUFFIX);
  writeFileSync(join(p.root, "install.out"), "adb: failed to install app-debug.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.acme.app.dev signatures do not match newer version]\n");
  r = p.run("ui-test.sh", ["device"], { FIXTURE_PORT: port });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /could not install the app APK[^]*already has an app with this id from another source or a newer version\. Nothing was removed/);
  assert.ok(!p.log().some((l) => /uninstall|am instrument/.test(l)));
});

test("device.sh clean: removes the two test packages from the real device, and never the app under its real id", () => {
  const p = project({ local: BASE_LOCAL });
  const r = p.run("device.sh", ["clean"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.log().filter((l) => l.includes("uninstall")), [`adb -s ${REAL} uninstall com.acme.app.dev`, `adb -s ${REAL} uninstall com.acme.app.dev.test`]);
  const q = project({ local: { ...BASE_LOCAL, androidDeviceReplaceApp: "true" } });
  const refused = q.run("device.sh", ["clean"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /the app on the device is the real one; it is not removed by a script/);
  assert.ok(!q.log().some((l) => l.includes("uninstall")));
});

test("the seed Gradle file has the place for the device build's own application id", () => {
  assert.match(readFileSync(join(HERE, "../files/app/app/build.gradle.kts"), "utf8"), /findProperty\("gloopIdSuffix"\)[^\n]*applicationIdSuffix = it/);
});

test("device.sh in a git worktree: whether a real device may be used is read from the main checkout's machine file, never from a file written into the worktree", () => {
  const p = project();   // the main checkout: not switched on
  const git = (...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", ...a], { cwd: p.root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  git("init", "-q"); git("add", "apps"); git("commit", "-q", "-m", "scripts"); git("worktree", "add", "-q", "-b", "side", "wt");
  const inTree = "../../../wt/apps/android/scripts/device.sh";
  writeFileSync(join(p.root, "wt/gloop.local.json"), JSON.stringify({ ...BASE_LOCAL, androidDeviceReplaceApp: "true" }));
  let r = p.run(inTree, ["pick"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /not switched on for this machine/);
  // Pointing git at another repository (whose folder says "auto") changes nothing.
  mkdirSync(join(p.root, "other"));
  spawnSync("git", ["init", "-q"], { cwd: join(p.root, "other") });
  writeFileSync(join(p.root, "other/gloop.local.json"), JSON.stringify(BASE_LOCAL));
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
  writeFileSync(join(p.root, "gloop.local.json"), JSON.stringify(BASE_LOCAL));
  writeFileSync(join(p.root, "wt/gloop.local.json"), JSON.stringify({ androidDevice: "off" }));
  r = p.run(inTree, ["pick"]);
  assert.deepEqual([r.status, r.stdout.trim()], [0, REAL], r.stderr);
});
