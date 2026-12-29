// Protects: the home screen shows what the backend answers, and names the error when the backend fails.
// Scope: app -> HTTP -> fixture server (tools/gloop/fixture-server.mjs), on a real simulator.
import Domain
import XCTest

final class BackendUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    /// scripts/ui-test.sh starts the fixture server and passes its address (TEST_RUNNER_FIXTURE_BASE).
    private func fixtureBase() throws -> String {
        guard let base = ProcessInfo.processInfo.environment["FIXTURE_BASE"], !base.isEmpty else {
            XCTFail("FIXTURE_BASE is not set. Run UI tests through apps/ios/scripts/ui-test.sh, which starts the fixture server.")
            throw XCTSkip("unreachable")
        }
        return base
    }

    /// Same case on Android: BackendTest.showsBackendMessage
    @MainActor
    func testShowsBackendMessage() throws {
        let app = launchApp(dataBase: try fixtureBase())
        waitForLabel(app.element(A11yID.homeBackend), "hello from the fixture server")
    }

    /// Same case on Android: BackendTest.showsBackendErrorCode
    @MainActor
    func testShowsBackendErrorCode() throws {
        let app = launchApp(dataBase: try fixtureBase(), fault: "internal")
        waitForLabel(app.element(A11yID.homeBackend), "error: internal")
    }

    /// Same case on Android: BackendTest.showsScenarioAnswer
    @MainActor
    func testShowsScenarioAnswer() throws {
        let app = launchApp(dataBase: try fixtureBase(), scenario: "maintenance")
        waitForLabel(app.element(A11yID.homeBackend), "back soon")
    }
}
