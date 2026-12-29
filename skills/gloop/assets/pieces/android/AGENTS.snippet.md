### Android app (`apps/android`)
Unit tests: `bash apps/android/scripts/unit.sh`. UI tests: `node tools/gloop/check.mjs --gate android-ui-phone`
(or `android-ui-tablet`); one class while iterating: `bash apps/android/scripts/ui-test.sh phone -only <Class>` (by hand it has no watchdog and takes no lock: not while a gate is running).
Look at a screen: `emu.sh launch phone …`, `emu.sh screenshot phone <file>`. Remove this project's emulators and build output: `bash apps/android/scripts/teardown.sh all`.
- Never run `installDebug` or `connectedAndroidTest` (they install on every attached device, the owner's phone included); never stop the Gradle daemon. [enforced: apps/android/scripts/ui-test.sh]
- A real Android device is tested by `android-ui-device` only after the owner switched it on for this machine (`androidDevice` in `gloop.local.json`, owner step `android-device`; never set it yourself), and when it is attached and unlocked. Its test build has its own application id (`<id>.dev`), and a run uninstalls nothing. [enforced: apps/android/scripts/device.sh]
- Use only this project's emulators and always pass `adb -s "$(bash apps/android/scripts/emu.sh serial phone)"`. [enforced: apps/android/scripts/emu.sh]
- Whatever can vary (date, backend, stored state, theme, random seed, location, login) is injected through `LaunchConfig` intent extras; release builds ignore them. [enforced: apps/android/domain/src/test/kotlin/LaunchConfigTest.kt]
- UI tests find nodes by `A11yID` test tags (`<prefix>.<screen>.<element>`); visible text is only asserted. [unenforced {{TODAY}}]
- A new screen gets a UI test and passes on phone and tablet; no endless animation on a screen that stays open. [unenforced {{TODAY}}]
