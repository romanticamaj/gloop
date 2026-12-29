# Mobile app pieces: `ios`, `android`, `fixture`, `parity`

Read this when the product has a native app: before installing one of these pieces, before adding a screen,
and when a device gate behaves oddly. It is written for the agent doing the work.

"Done" for the app part of setup: `node tools/gloop/check.mjs --all` is green on this machine, and a run
you made red on purpose (`bash apps/ios/scripts/ui-test.sh phone -only NoSuchClass`) exits 1.

## 1. What each piece installs

| Piece | Install | Needs | Puts in the project |
|---|---|---|---|
| `fixture` | `add fixture` (pulled in by `ios` and `android`) | Node 20 | `tools/gloop/fixture-server.mjs` (engine), `fixtures/` (seed: `_fixture.json` error bodies, `v1/hello.json`, one scenario) |
| `ios` | `add ios` (optionally `--set bundleId=<id>`; default: the placeholder `com.example.<slug without dashes>`) | macOS, Xcode, `xcodegen` | `apps/ios/` seed: `project.yml`, SwiftUI app `App/`, UI tests `AppUITests/`, Swift package `Packages/Domain` (pure code + unit tests). Engine: `apps/ios/scripts/{sim.sh,unit.sh,ui-test.sh,teardown.sh,xc-result.mjs,lib.sh}`. Gates `ios-unit`, `ios-ui-phone`, `ios-ui-tablet` |
| `android` | `add android` (optionally `--set androidPackage=<id>`; same placeholder) | JDK 17+, Android SDK; emulator gates: an installed `google_apis` system image | `apps/android/` seed: Gradle Kotlin DSL project, `:app` (Compose), `:domain` (pure Kotlin, JUnit 5), wrapper. Engine: `apps/android/scripts/{emu.sh,unit.sh,ui-test.sh,teardown.sh,am-result.mjs,junit-result.mjs,instrument-busy.sh,lib.sh}`. Gates `android-unit`, `android-ui-phone`, `android-ui-tablet` |
| `parity` | `add parity` when the second platform gets its first user-visible behaviour | `ios` and `android` | `tools/gloop/parity.mjs` (engine), `docs/parity/behaviors.json`, `shared/vectors/days-between.json`, one vectors test per platform. Gates `parity`, `parity-pr` |

Config keys (`gloop.config.json`): `bundleId`, `androidPackage` (owner steps; both are permanent once a
store has seen them; change the placeholder with `node <skill>/scripts/gloop.mjs set bundleId=<id>`), `idPrefix` and `argPrefix` (default: the slug; set them with `--set` before the first
`add` if you want something shorter, for example `--set argPrefix=ACME`).

Machine keys (`gloop.local.json`, filled by `node tools/gloop/doctor.mjs --allocate`): `iosSimPhone`,
`iosSimTablet`, `androidAvdPhone`, `androidAvdTablet`, `androidPortPhone`, `androidPortTablet`,
`fixturePortIos`, `fixturePortAndroid`. Optional overrides: `iosSimPhoneType`, `iosSimTabletType`,
`iosSimRuntime`, `iosDerivedData`, `androidAvdPhoneDevice`, `androidAvdTabletDevice`, `androidSystemImage`,
`androidSdk`.

Order for a native two-platform product: day 0 installs **both** `ios` and `android`, so both skeletons and
all four device gates are green before any feature exists. Features are then built iOS first, and `parity`
is added in the same change that gives Android its first user-visible behaviour. The Android unit tests do
not need `parity`: the shared-vectors input is only wired when `shared/vectors/` exists. A feature is sliced backend or fixture →
iOS (domain, UI, tests) → Android (implement only, same vectors, same behaviour id); the parity row closes when
Android lands.

Engine scripts are replaced by `upgrade`; fix them in the skill. Everything under `apps/`, `fixtures/`, `docs/`
and `shared/` is a seed: the project owns it from the first commit.

## 2. Test layers

| Layer | Put here | iOS | Android | Gate |
|---|---|---|---|---|
| Pure function | every decision that can be written without UI, network or clock: date windows, matching, parsing, formatting, state verdicts | `Packages/Domain`, XCTest, `swift test` | `:domain`, JUnit 5 | `ios-unit`, `android-unit` (fast, no device) |
| Shared vectors | a rule both apps implement | reads `shared/vectors/<name>.json` | reads the same file | same gates, plus `parity` |
| UI on a device | what the user sees and can do, through the real entry point, against the fixture server | XCUITest in `AppUITests` | Compose instrumented tests in `app/src/androidTest` | `ios-ui-*`, `android-ui-*` (device) |
| Harness self-tests | the scripts themselves | — | — | in the skill: `node --test assets/pieces/<piece>/test/*.test.mjs` |

There is no parser/store layer in the skeleton. When the app gets real data code, add a second Swift package
and a `:data` Gradle module and test them with stubbed HTTP; `unit.sh` on iOS already runs every package under
`apps/ios/Packages`. On Android add the module's test task to `unit.sh`'s list in the skill, or add a gate.

Rules for all layers: a test file starts with `// Protects:` and `// Scope:`; a red test is fixed, never
skipped; run gates through `check.mjs` so they get the watchdog and the locks; use the scripts directly only
for one class while iterating (`ui-test.sh phone -only <Class>`).

## 3. The id scheme

`<idPrefix>.<screen>.<element>[.<qualifier>]`, for example `acme.home.today`, `acme.list.row.42`.

- Constants live in `A11yID` in each Domain module, with the same names and values on both platforms. Add an
  id on both sides in one change.
- iOS: `.accessibilityIdentifier(A11yID.homeToday)`; tests use `app.element(A11yID.homeToday)`.
- Android: `Modifier.testTag(A11yID.homeToday)`; the root sets `testTagsAsResourceId = true`, so the tag is
  also the resource id that UI Automator and accessibility tools see. A sheet or dialog is its own window:
  set it again there.
- Tests find elements by id only. Visible text is asserted, never used to find something.
- When an id can appear twice (a tablet shows list and detail together), scope the lookup to a container.

## 4. Determinism

Debug builds read test hooks; release builds ignore them (unit-tested on both platforms). iOS takes them as
launch arguments `-<argPrefix>_<NAME> <value>`, Android as intent extras with the same names.

| Hook | Effect |
|---|---|
| `RESET YES` | wipe persisted state before the first screen (extend `AppState.reset` with every store you add) |
| `TODAY 2026-01-15` | the date the app believes it is; the app asks `LaunchConfig.effectiveToday` and nothing else |
| `DATA_BASE <url>` | backend base URL; UI tests pass the fixture server |
| `COLOR_SCHEME light\|dark` | appearance |
| `FIXTURE_SCENARIO <name>`, `FIXTURE_FAULT <code>` | sent as `x-fixture-scenario` / `x-fixture-fault` request headers |

- Add a hook, with the same name on both platforms and a case in both `LaunchConfig` tests, whenever a test
  would otherwise depend on something that varies: random order (seed), location, signed-in user, push
  payload, feature flag.
- UI tests launch through `launchApp(...)` (both platforms have it), which always resets and pins the date.
- Android JVM tests run in time zone `Pacific/Chatham` on purpose; code that silently uses the default zone
  fails there.
- The fixture server is the only backend in tests. `ui-test.sh` starts it on this runner's port
  (`FIXTURE_PORT`, else `fixturePortIos` / `fixturePortAndroid`), checks it serves this checkout's `fixtures/`,
  and stops it afterwards. iOS reaches it at `127.0.0.1`, the Android emulator at `10.0.2.2`.
- Fixture controls: `GET /__fixture/health|fault?code=&count=|scenario?name=|requests|reset`. Error bodies
  come from `fixtures/_fixture.json`; make them match the real backend. A scenario is a directory
  `fixtures/_scenarios/<name>/` whose files win over the default ones.
- To look at real data, build a debug app pointed at production (`-<argPrefix>_DATA_BASE https://…` on iOS,
  `./gradlew -PdataBase=https://… :app:assembleDebug` on Android). Do this once before a release: fixtures are
  too small to show volume problems.

## 5. Phone and tablet

Each platform has two own devices and two device gates. The path rules select both for any change under
`apps/<platform>/` or `fixtures/`: tablet runs are not optional, because layout bugs and false greens show up
on one device class only. The phone device may stay running; shut the tablet down when idle
(`sim.sh tablet shutdown`, `emu.sh kill tablet`). Never boot, use, shut down or delete a device this project
did not create: the scripts only act on the names in `gloop.local.json`, and `emu.sh` refuses when another
AVD sits on the project's port.

Device commands (each acts only on this project's device of that class):

| Do | iOS | Android |
|---|---|---|
| Create and boot, print the id | `bash apps/ios/scripts/sim.sh phone` (`… phone udid` only prints) | `bash apps/android/scripts/emu.sh create phone`, then `emu.sh boot phone` |
| Start the installed debug app with test hooks | `sim.sh phone launch -<argPrefix>_RESET YES -<argPrefix>_TODAY 2026-01-15` | `emu.sh launch phone RESET=YES TODAY=2026-01-15` |
| Screenshot | `sim.sh phone screenshot <file.png>` | `emu.sh screenshot phone <file.png>` |
| Stop | `sim.sh tablet shutdown` | `emu.sh kill tablet` |
| Delete the device | `sim.sh phone delete` | `emu.sh delete phone` |
| Delete both devices and the build output | `bash apps/ios/scripts/teardown.sh all` | `bash apps/android/scripts/teardown.sh all` |

The app must have been built and installed by a UI gate run before `launch`. `teardown.sh` takes `devices`,
`build` or `all`; on iOS `build` also removes the project's shared DerivedData directory, on Android only
directories under `apps/android` (never `~/.gradle`, installed system images or the Gradle daemon).

First boot of a new emulator: Android shows a welcome sheet over the launcher for some seconds, and a test
started then fails its foreground check. `emu.sh boot` therefore waits, when it started the emulator itself,
until the launcher or this app is in front (up to `GLOOP_EMU_SETTLE_TIMEOUT`, default 120 s; it presses
Home once near the end). No rerun is needed. On a machine nobody watches set `GLOOP_EMU_ARGS=-no-window`.

A script started by hand takes no lock and has no watchdog. Use `check.mjs --gate <name>` when anything else
may be running; use `ui-test.sh … -only <Class>` by hand only while no gate runs in any worktree.

### A real device

Each platform has a third device gate, `ios-ui-device` and `android-ui-device`, for the real phone or tablet
attached to this machine. It runs the same UI tests as the simulator and emulator gates.

- **Off until the owner switches it on, per machine.** A run puts a build on a personal device (and on iOS
  registers things with the Apple team), so nothing happens while `iosDevice` / `androidDevice` is not set
  in `gloop.local.json`. The owner steps `ios-device` and `android-device` say what a run does;
  the owner switches it on by writing `"iosDevice": "auto"` into `gloop.local.json` by hand. Those keys and
  the two `…ReplaceApp` keys are the owner's: `gloop.mjs set --local` refuses them and the guard refuses an
  edit that changes them.
- **Then it finds the device itself.** Each gate has a probe (`"when"` in `gates.json`:
  `bash apps/<platform>/scripts/device.sh probe`). Not switched on, no device attached, or a locked one: the
  gate is `absent`, which is not red, not green and not stamped. `stamp.mjs verify` does not ask for it, so
  landing and release never wait for a phone. With a device attached it runs like any gate, and red is red.
- **Which device.** With `auto`, the one that is attached; with several, the gate is red and lists them
  until `iosDevice` (UDID or exact name) or `androidDevice` (serial) names one. `device.sh list` shows what
  is attached; an emulator or simulator is never taken for a real device.
- **What goes onto it.** A test build with its own id (`<id>.dev`) and, on iOS, the test runner app; on
  Android the test APK. It sits beside the app the owner uses: that app is not replaced and the tests' reset
  does not touch its data. A project whose `project.yml` or Gradle file has no place for the suffix is
  refused with the line to add; `iosDeviceReplaceApp` / `androidDeviceReplaceApp` set to `true` is the
  owner saying the real id may be used. Nothing is ever uninstalled by a run. `device.sh clean` removes the
  two test packages.
- **iOS needs** `appleTeamId`, a real bundle id (not the placeholder), Developer Mode on, and Xcode signed
  in to the team: the build uses automatic signing with `-allowProvisioningUpdates`, which registers the
  test build's id and the device with the team on the first run. Owner step `ios-device` says so.
- **Test data.** Android reaches the fixture server through `adb reverse` on the cable. An iPhone cannot
  reach the Mac's `127.0.0.1`, so for that run the fixture server listens on the Mac's network address
  (`iosDeviceHost` overrides the guess) and both must be on the same network; iOS asks once per install
  whether the app may use the local network, and `launchApp` answers it.
- **By hand:** `bash apps/<platform>/scripts/ui-test.sh device -only <Class>`, under the same rule as above.

A test that only a real device can run (push delivery, the camera) is skipped by the simulator gate; with
the `spec` piece a skipped test is red there, so name such a test in an acceptance item only together with a
`manual:` item, or keep it out of the simulator target.

## 6. Adding a screen, with its tests, on both platforms

1. Write the behaviour as one sentence and choose an id: `<screen>.<what the user sees or gets>`.
2. Decisions first: put each rule in `Domain` as a pure function with a unit test. If Android will need the
   same rule, write the cases in `shared/vectors/<name>.json` and make the unit test read them.
3. If the screen needs data, add the response under `fixtures/` (plus a large case, an empty case and a
   non-default case), and a scenario or fault for each error state the screen must show.
4. Add the ids to `A11yID` (both platforms if both exist).
5. iOS: write the XCUITest first (`launchApp`, find by id, `waitForLabel` for anything that arrives after a
   request), see it red, build the SwiftUI screen, `bash apps/ios/scripts/ui-test.sh phone -only <Class>`,
   then tablet.
6. Android: the same test under the paired name (iOS `testShowsX` ↔ Android `showsX`), each with a comment
   `Same case on <platform>: <Class.test>`; `bash apps/android/scripts/ui-test.sh phone -only <Class>`, then
   tablet.
7. Add the row to `docs/parity/behaviors.json`; `node tools/gloop/parity.mjs check`.
8. `node tools/gloop/check.mjs --changed`. Attach one screenshot per device class to the feature record.

## 7. Rules carried over from the reference project

"The reference project" is the shipped pair of native apps these rules were recorded in.

Each line: the rule, the incident class it prevents, and what enforces it. "Unenforced" means it is an
instruction only; a project that gets bitten should turn it into a test.

Shared machine, agents running tests

1. Own named simulators and own AVD on a fixed port. Prevents: other sessions taking the foreground or
   changing appearance mid-test. Enforced: `sim.sh`, `emu.sh` (act on configured names only; refuse a foreign
   AVD on the port).
2. Never `installDebug` / `connectedAndroidTest`. Prevents: replacing the build on the owner's phone; hanging
   on another session's emulator. Enforced: `apps/android/scripts/ui-test.sh` (APK → `adb -s` → `am
   instrument`), deny rules in `.claude/settings.json`.
3. Every long build or test runs under a watchdog. Prevents: an agent waiting hours on a run at 0% CPU.
   Enforced: `tools/gloop/check.mjs` → `watch.sh` (`stallSec`, `maxSec` per gate). A script run by hand
   has no watchdog.
4. `adb install` has a time limit. Prevents: a gate stuck for hours on a frozen emulator. Enforced:
   `sy_adb_install` in `apps/android/scripts/lib.sh` (300 s, `GLOOP_ADB_INSTALL_TIMEOUT`).
5. Device locks, then the build lock. Prevents: one run killing another run's test runner. Enforced: gate
   `locks` (`sim-phone`, `emu-phone`, …, `machine-heavy-build`) through `with-locks.sh`. A script run by hand
   takes no lock.
6. One shared DerivedData; check free disk first. Prevents: a full disk in the middle of a release. Enforced:
   `apps/ios/scripts/lib.sh` (`sy_derived_data`, `sy_disk_check`; floor `GLOOP_MIN_FREE_GB`).
7. Each runner has its own fixture port. Prevents: testing against an older checkout's fixtures. Enforced:
   `fixture-server.mjs start` (refuses a port that serves another root; no built-in port).
8. "Busy" is decided by executable and device, not by `pgrep -f`. Prevents: waiting on a wrapper shell or a
   `tail`. Enforced: `apps/android/scripts/instrument-busy.sh`.
9. Emulators that have run for days stop answering. Enforced as a warning: `emu.sh boot` at 3 days of
   uptime. Shutting idle tablets down: unenforced.
10. Do not stop the Gradle daemon on a shared machine. Enforced: deny rule `Bash(*gradlew* --stop*)`; no
    script calls it.
11. `${var}`, never `$var`, in shell scripts. Prevents: bash 3.2 swallowing a following non-ASCII character.
    Enforced: `tools/gloop/test/meta.test.mjs` (core).
12. Isolated Docker config for containers. Not part of these pieces; see the `testdb` piece.

Test design

13. Inject today, seeds, location, login, push. Prevents: tests that pass or fail by date or luck. Enforced
    for the shipped hooks: `LaunchConfigTests` / `LaunchConfigTest`. New hooks: unenforced.
14. Find by id, one scheme, same constants on both platforms. Prevents: tests breaking on copy changes;
    platforms drifting. Unenforced in the project (review); the skill's self-test compares the two seeds.
15. UI tests run on tablet too. Prevents: tablet-only layout bugs and false greens. Enforced: path rules in
    `gates.json` select both device gates.
16. No endless animation on a screen that stays open. Prevents: Compose tests that never become idle.
    Unenforced; the symptom is a watchdog kill.
17. Inject system gestures as events with fixed timestamps, not `adb shell input swipe`. Unenforced.
18. Regenerate the Xcode project before every run; zero executed tests is red. Prevents: a new test file that
    is not in the project "passing". Enforced: `apps/ios/scripts/ui-test.sh`, `xc-result.mjs`,
    `am-result.mjs`, `junit-result.mjs`.
19. Fixtures include a large case and a non-default case. Prevents: a list that renders 700 rows eagerly
    going unnoticed. Unenforced (`fixtures/README.md`).
20. A report that joins by naming convention needs a test of the convention. Enforced where the skeleton
    joins by name: `parity.mjs check` fails when a named test function does not exist.
21. Enter through the real entry point (the sheet, the tab), not only a deep link. Unenforced.
22. Wait for late content above the target; scroll to it before tapping. Unenforced; `waitForLabel` /
    `waitText` are the helpers.
23. A flaky red is a bug until proven otherwise. Enforced in part: `check.mjs` never retries a real red.
    Collect evidence (log, screenshot at the failure) before changing code; four greens, not two, before
    ruling a cause out. Unenforced.

Two platforms

24. A table of behaviours with one test per platform, checked. Prevents: a fix that lands on one platform
    only (a third of fixes in the reference project). Enforced: `tools/gloop/parity.mjs check` and `pr`.
25. Shared rules are pure functions locked by shared vectors. Prevents: the two apps computing different
    answers (regex classes and date maths differ between runtimes). Enforced: `parity.mjs check` (every
    vectors file is read by a test on both platforms) and the vectors tests.
26. A JVM `:domain` can use APIs that the app's minSdk lacks, and JVM tests will not notice. Unenforced. The
    skeleton avoids `java.time` in `:domain`; a UI test that goes through the function on the emulator is the
    check.
27. After merging a long-parked branch, re-read the lessons recorded since and re-run the release gates.
    Unenforced.

Platform traps to keep in mind when templates grow (all unenforced unless noted)

28. iOS: decide tab-bar visibility from router state; inject all environment stores through one helper at
    every `navigationDestination`; present sheets from the top-most presenter; plain buttons need
    `.contentShape`; no lazy container nested in a scrolling home screen and no per-frame observable scroll
    state; `URLCache` stores 404s (the skeleton's `AppState.reset` clears it and the request ignores the
    cache); `UNUserNotificationCenterDelegate` async methods crash on real devices under Swift 6; a layered
    `.icon` overrides the asset-catalog icon.
29. Android: the debug `network_security_config` is a `base-config`, never a `domain-config` (shipped that
    way, with the reason in the file); one-shot app events check the consuming Activity is not finishing;
    after a suspend point switch to `Dispatchers.Main.immediate` before navigating; `testTagsAsResourceId`
    again inside sheets and dialogs; `weight(1f)` overrides `widthIn`.
30. Google sign-in works in debug and fails from the store build until OAuth clients exist for the Play App
    Signing key and the upload key. Make it an owner step when sign-in is added. Unenforced.

## 8. When the owner chose one codebase (Expo / React Native, or Flutter)

Ask the stack question before installing anything here; it is the most expensive decision in the scaffold.

| Piece | Single codebase |
|---|---|
| `ios`, `android` | Do not install. Their skeletons, `ui-test.sh`, `unit.sh` and result parsers are bound to `xcodebuild`, Gradle and `am instrument`. |
| `parity` | Do not install: there are no two implementations to keep equal. Keep a behaviours list only for code that is written per platform (native modules, platform channels). |
| `fixture` | Install. The server is stack-neutral; pass its address the stack's way (`--dart-define=DATA_BASE=…`, `EXPO_PUBLIC_DATA_BASE=…`), debug builds only. |
| `core` and the rest | Unchanged: gates, watchdog, locks, stamps, consent gate. |

What replaces the two pieces is a set of adapter commands that the project writes itself and names in
`gates.json`. Keep the gate names so the rest of gloop reads the same:

| Gate | Flutter (`apps/mobile`) | Expo / React Native (`apps/mobile`) |
|---|---|---|
| `app-unit` (fast) | `bash -c "cd apps/mobile && flutter test"` | `npm --prefix apps/mobile test` (Jest) |
| `ios-ui-phone`, `ios-ui-tablet` (device, macOS, locks `sim-phone` / `sim-tablet` + `machine-heavy-build`) | a project script that runs `flutter test integration_test -d <UDID> --dart-define=…` | a project script that builds for the simulator (`expo prebuild` once, then `xcodebuild`, or `expo run:ios --device <UDID>`) and runs the flows (`maestro --device <UDID> test flows/`, or Detox) |
| `android-ui-phone`, `android-ui-tablet` (device, locks `emu-phone` / `emu-tablet` + `machine-heavy-build`) | the same script with `-d emulator-<port>` | build the APK, `adb -s <serial> install` under a time limit, run the flows with `--device <serial>` |

The adapter scripts must keep these properties, because the incidents behind them do not depend on the stack:
own named simulator and own AVD on a fixed port (copy `sim.sh`, `emu.sh`, `instrument-busy.sh` and the
`sy_timeout` / `sy_adb_install` helpers from the pieces into `apps/mobile/scripts/` as project-owned files;
they are not packaged separately yet); every `adb` call names the serial; never a "run on all devices"
command; exit non-zero when zero tests ran; the fixture server on the runner's own port; the hooks of
section 4 (reset, today, backend, appearance) read in debug builds only; ids by one scheme (`testID` in React
Native, `Key`/`Semantics(identifier:)` in Flutter).

One new deploy surface appears with Expo: an over-the-air update (`eas update`) reaches users without store
review. Put it under `permissions.ask` and run it only through `go.mjs`.

Written into `gates.json` (Flutter shown; for Expo swap the commands from the table), next to the entries
the other pieces put there. `ui.sh` is the adapter script you write:

```json
"gates": {
  "app-unit":          { "cmd": "flutter test", "cwd": "apps/mobile", "level": "fast", "stallSec": 600, "maxSec": 1800 },
  "ios-ui-phone":      { "cmd": "bash apps/mobile/scripts/ui.sh ios phone", "level": "device", "locks": ["sim-phone", "machine-heavy-build"], "platform": "macos", "stallSec": 900, "maxSec": 5400 },
  "ios-ui-tablet":     { "cmd": "bash apps/mobile/scripts/ui.sh ios tablet", "level": "device", "locks": ["sim-tablet", "machine-heavy-build"], "platform": "macos", "stallSec": 900, "maxSec": 5400 },
  "android-ui-phone":  { "cmd": "bash apps/mobile/scripts/ui.sh android phone", "level": "device", "locks": ["emu-phone", "machine-heavy-build"], "stallSec": 900, "maxSec": 5400 },
  "android-ui-tablet": { "cmd": "bash apps/mobile/scripts/ui.sh android tablet", "level": "device", "locks": ["emu-tablet", "machine-heavy-build"], "stallSec": 900, "maxSec": 5400 }
},
"paths": [
  { "match": "apps/mobile/**", "gates": ["app-unit", "ios-ui-phone", "ios-ui-tablet", "android-ui-phone", "android-ui-tablet"] },
  { "match": "fixtures/**",    "gates": ["ios-ui-phone", "ios-ui-tablet", "android-ui-phone", "android-ui-tablet"] }
]
```

If your `check.mjs` has no `cwd` key for a gate (see `references/pieces.md`), put the `cd` inside a small
project script instead and name that script as `cmd`. Add the machine keys the adapter reads (simulator
names, AVD names, ports) to `gloop.local.json` by hand; `doctor.mjs --allocate` only knows the keys of
installed pieces. After writing the entries: `node tools/gloop/check.mjs --all --plan` must list them.

None of the commands or entries in this section were run. The first feature pays for making them green.

## 9. Procedures with a trigger (no script)

### Remote minimum version and forced update

Trigger: before the first build that goes to a store. Without it, a server change can never retire an old
client, and `backend-oldest-client` stays "every version ever shipped".

1. Decide where the number lives: one public, cacheable JSON document the app can read without signing in
   (a `GET /v1/app-config` function, or a static file on the website), holding per platform `minimumVersion`
   and `recommendedVersion`, and a store link.
2. In the app's pure domain code write `updateRequirement(installed, config) -> none | recommended | required`
   with unit tests on both platforms (and a shared vector when `parity` is installed). A missing, malformed
   or unreachable config means `none`: the gate must never lock users out because the config host is down.
3. One blocking screen for `required` with a button to the store, and a UI test that drives it from a
   fixture scenario. One dismissible notice for `recommended`.
4. Record in `docs/decisions.md` who may raise `minimumVersion` (the owner) and that raising it is a
   production change run through `go.mjs`. Update the `backend-oldest-client` note whenever it is raised.

### Crash reporting and observability

Trigger: before the first build that reaches a tester who is not the owner. The owner chooses the service
(an account and possibly money: an owner step, add it with `setup.mjs add`). Then: the SDK is initialised in
release builds only; the key comes from build configuration, never from a tracked file; symbol upload (dSYM,
R8 mapping) is a step of the release lane, and the lane fails when the upload fails; no personal data in
breadcrumbs; one deliberate test crash from a TestFlight or internal-track build is seen in the service
before the first external build. Nothing here was run.

### Store-readiness timeline

Trigger: a launch date exists. The list and the lead times are in `owner-steps.md`.

## 10. What was verified, and what was not

Verified on 2026-12-28 on macOS 15 (arm64) with Xcode 26.3 (Swift 6.2.4), XcodeGen 2.45.4, iOS 26.3
simulator runtime, Node 22.22, JDK 21, Gradle 9.4.1, Android Gradle Plugin 9.2.1, Kotlin 2.3.20, Android
emulator 37.3.10 with the `android-36 google_apis arm64-v8a` image. A sample project was created with the real
installer (`init`, `add ios`, `add android`, `add parity`, `doctor.mjs --allocate`) and run:

| Run | Result |
|---|---|
| `bash apps/ios/scripts/unit.sh` | `ios-unit Domain: executed 9, passed 9, failed 0` (includes the shared-vectors test) |
| `bash apps/ios/scripts/ui-test.sh phone` (script created the simulator) | `ios-ui phone: executed 4, passed 4, failed 0` |
| `bash apps/ios/scripts/ui-test.sh tablet` (iPad Pro 11-inch) | `ios-ui tablet: executed 4, passed 4, failed 0` |
| `ui-test.sh phone -only HomeUITests` | `executed 1, passed 1, failed 0` |
| `ui-test.sh phone -only NoSuchClass` (iOS) | `executed 0 … RED: 0 tests executed`, exit 1, although xcodebuild printed `** TEST SUCCEEDED **` |
| `bash apps/android/scripts/unit.sh` | `android-unit: executed 9, passed 9, failed 0` |
| `emu.sh create phone`, then `ui-test.sh phone` (headless emulator) | `android-ui phone: executed 4, passed 4, failed 0` |
| `emu.sh create tablet`, then `ui-test.sh tablet` | `android-ui tablet: executed 4, passed 4, failed 0` |
| `ui-test.sh phone -only NoSuchClass` (Android) | `executed 1, passed 0, failed 1 … Failed loading specified test class`, exit 1 |
| One fixture changed on purpose, both platforms | `executed 3, passed 2, failed 1`, the failed test named with expected and seen text, exit 1 |
| `check.mjs --gate meta --gate ios-unit --gate android-unit --gate parity --gate parity-pr --gate ios-ui-phone --gate android-ui-phone` | `check: GREEN · 7 gate(s)`, stamp written (watchdog and locks in the path) |
| Release configuration of both apps builds | Android `assembleRelease` exit 0; iOS `BUILD SUCCEEDED`; the Release `Info.plist` has no App Transport Security exception, the Debug one has `NSAllowsLocalNetworking` |

Another project's simulator, emulator and a real phone were attached during these runs and were not touched.
The devices created for the proof were deleted afterwards.

Run again on 2026-12-29 on the same machine, on a project with `ios`, `android` and `features` only (no
`parity`, no `shared/` directory), devices created by the scripts and deleted afterwards:

| Run | Result |
|---|---|
| `check.mjs --gate android-unit` without the parity piece | GREEN (before the fix Gradle 9.4.1 refused the missing `shared/vectors` input) |
| `emu.sh create tablet`, then `check.mjs --gate android-ui-tablet` on the AVD's first boot, `-no-window` | GREEN in 45 s, no rerun (before the fix the first run failed on the welcome sheet) |
| `check.mjs --gate ios-ui-phone` | GREEN |
| `emu.sh launch tablet RESET=YES TODAY=2026-01-15` + `emu.sh screenshot`; `sim.sh phone launch …` + `sim.sh phone screenshot` | PNG files showing the home screen with the injected date on both platforms |
| `teardown.sh all` on both platforms | the project's AVD and simulator deleted, build directories and the shared DerivedData removed; nothing of another project touched |

Not run in that second pass: `android-ui-phone`, `ios-ui-tablet`, and `check.mjs --all` in one go.

Self-tests of the scripts (stub tools, no device): `ios` 13, `android` 20, `fixture` 13, `parity` 12, all passing.

Not verified:

- Linux, Intel Macs, and any Xcode, Gradle or Android Gradle Plugin version other than the ones above. The
  pinned versions in `apps/android/gradle/libs.versions.toml` are the ones that ran here; newer ones are untested.
- `android-ui-*` gates are marked `"platform": "macos"` because that is the only place they ran. On Linux with
  an emulator, remove the mark in `gates.json` and expect to adjust `emu.sh`.
- Signing, archives, TestFlight, Play upload: none of it; the owner steps for bundle id, team id and package
  name are recorded, not exercised.
- The real-device gates on a real device. `device.sh` and the `device` mode of `ui-test.sh` are tested
  against stub `xcrun devicectl`, `xcodebuild` and `adb` (which device is picked, what is refused, what is
  installed where); the listing format was read from a Mac with a phone on the cable, and the two skeletons
  were built with the suffix. No test build was installed on a device, so signing with
  `-allowProvisioningUpdates`, the local-network question and `adb reverse` on a real phone are unproven.
- A watchdog kill or a lock wait on a real hung device run. The stub tests cover `adb install` timing out and
  a busy emulator; no real hang was provoked.
- `sim.sh` / `emu.sh` choosing a device type or system image on a machine where the defaults (newest
  "iPhone N Pro", "iPad Pro 11-inch", newest `google_apis` image, `pixel_7`, `pixel_tablet`) are absent: covered
  by stub tests only.
- `emu.sh boot` with a window (the proof used `GLOOP_EMU_ARGS=-no-window`), and the 3-day uptime warning on
  a real emulator.
- Dark appearance on a device: `COLOR_SCHEME` is unit-tested as parsed, no UI test asserts the result.
- `parity.mjs pr` against a real pull request with a one-sided fix (self-tests use temporary repositories).
- `upgrade` of these pieces from one version to the next.
- Everything in sections 8 and 9, and every rule marked unenforced in section 7.
