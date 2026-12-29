// Protects: test hooks work in Debug and do nothing in Release.
// Scope: LaunchConfig.resolve (pure function).
import XCTest
@testable import Domain

final class LaunchConfigTests: XCTestCase {
    private func args(_ pairs: [String: String]) -> [String: String] {
        Dictionary(uniqueKeysWithValues: pairs.map { (LaunchConfig.key($0.key), $0.value) })
    }

    func testDebugReadsEveryHook() {
        let c = LaunchConfig.resolve(arguments: args([
            "RESET": "YES", "TODAY": "2026-01-15", "DATA_BASE": "http://127.0.0.1:1234",
            "COLOR_SCHEME": "dark", "FIXTURE_SCENARIO": "empty", "FIXTURE_FAULT": "internal",
        ]), debug: true)
        XCTAssertEqual(c, LaunchConfig(dataBase: URL(string: "http://127.0.0.1:1234"), today: "2026-01-15", reset: true,
                                       colorScheme: "dark", fixtureScenario: "empty", fixtureFault: "internal"))
    }

    func testReleaseIgnoresEveryHook() {
        let c = LaunchConfig.resolve(arguments: args([
            "RESET": "YES", "TODAY": "2026-01-15", "DATA_BASE": "http://127.0.0.1:1234", "COLOR_SCHEME": "dark",
            "FIXTURE_FAULT": "internal",
        ]), debug: false)
        XCTAssertEqual(c, LaunchConfig(dataBase: LaunchConfig.production))
    }

    func testInvalidValuesAreDropped() {
        let c = LaunchConfig.resolve(arguments: args([
            "TODAY": "tomorrow", "DATA_BASE": "ftp://example.test", "COLOR_SCHEME": "sepia", "RESET": "maybe",
        ]), debug: true)
        XCTAssertEqual(c, LaunchConfig(dataBase: LaunchConfig.production))
    }

    func testEffectiveTodayPrefersTheInjectedDate() {
        let injected = LaunchConfig(today: "2026-01-15")
        XCTAssertEqual(injected.effectiveToday(now: Date(timeIntervalSince1970: 0)), "2026-01-15")
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        XCTAssertEqual(LaunchConfig().effectiveToday(now: Date(timeIntervalSince1970: 86_400), calendar: utc), "1970-01-02")
    }
}
