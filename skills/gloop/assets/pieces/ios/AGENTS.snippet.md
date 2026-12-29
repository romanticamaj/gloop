### iOS app (`apps/ios`)
Unit tests: `bash apps/ios/scripts/unit.sh`. UI tests: `node tools/gloop/check.mjs --gate ios-ui-phone` (or
`ios-ui-tablet`); one class while iterating: `bash apps/ios/scripts/ui-test.sh phone -only <Class>` (by hand it has no watchdog and takes no lock: not while a gate is running).
Look at a screen: `sim.sh phone launch …`, `sim.sh phone screenshot <file>`. Remove this project's simulators and build output: `bash apps/ios/scripts/teardown.sh all`.
- Use only this project's simulators (`bash apps/ios/scripts/sim.sh phone|tablet` creates and boots it and prints the UDID; `… udid` only prints); never boot, use or shut down any other. [enforced: apps/ios/scripts/sim.sh]
- A real iPhone or iPad is tested by `ios-ui-device` only after the owner switched it on for this machine (`iosDevice` in `gloop.local.json`, owner step `ios-device`; the owner writes it by hand), and when it is attached and unlocked. Its test build has its own bundle id (`<id>.dev`) and never replaces the owner's app. [enforced: tools/gloop/guard.mjs]
- Edit `project.yml`, never the generated `.xcodeproj`; a UI run that executed zero tests is red. [enforced: apps/ios/scripts/ui-test.sh]
- Whatever can vary (date, backend, stored state, appearance, random seed, location, login) is injected through `LaunchConfig`; Release builds ignore it. [enforced: apps/ios/Packages/Domain/Tests/DomainTests/LaunchConfigTests.swift]
- UI tests find elements by `A11yID` constants (`<prefix>.<screen>.<element>`); visible text is only asserted. [unenforced {{TODAY}}]
- A new screen gets a UI test and passes on phone and tablet. [unenforced {{TODAY}}]
