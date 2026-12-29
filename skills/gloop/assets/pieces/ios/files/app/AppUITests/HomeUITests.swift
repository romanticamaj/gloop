// Protects: the home screen shows the injected date and the value derived from it.
// Scope: launch arguments -> LaunchConfig -> HomeScreen, on a real simulator.
import Domain
import XCTest

final class HomeUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    /// Same case on Android: HomeTest.showsInjectedToday
    @MainActor
    func testShowsInjectedToday() {
        let app = launchApp(today: "2026-01-15")
        let today = app.element(A11yID.homeToday)
        XCTAssertTrue(today.waitForExistence(timeout: 20))
        XCTAssertEqual(today.label, "2026-01-15")
        XCTAssertEqual(app.element(A11yID.homeDaysLeft).label, "350 days left this year")
        XCTAssertEqual(app.element(A11yID.homeBackend).label, "no backend configured")
    }
}
