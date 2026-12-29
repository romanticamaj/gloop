import Domain
import XCTest

/// Launches the app the same way in every UI test: fresh state, a fixed date, an explicit backend.
/// Nothing is left to the simulator's clock, appearance or leftovers from the previous test.
@MainActor
func launchApp(today: String = "2026-01-15", dataBase: String? = nil, colorScheme: String = "light",
               scenario: String? = nil, fault: String? = nil) -> XCUIApplication {
    let app = XCUIApplication()
    var arguments = [
        "-\(LaunchConfig.key("RESET"))", "YES",
        "-\(LaunchConfig.key("TODAY"))", today,
        "-\(LaunchConfig.key("COLOR_SCHEME"))", colorScheme,
    ]
    if let dataBase { arguments += ["-\(LaunchConfig.key("DATA_BASE"))", dataBase] }
    if let scenario { arguments += ["-\(LaunchConfig.key("FIXTURE_SCENARIO"))", scenario] }
    if let fault { arguments += ["-\(LaunchConfig.key("FIXTURE_FAULT"))", fault] }
    app.launchArguments = arguments
    app.launch()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "app did not reach the foreground")
    return app
}

/// Waits until the element's label equals `text`. Use it for anything that arrives after a request.
@MainActor
func waitForLabel(_ element: XCUIElement, _ text: String, timeout: TimeInterval = 20,
                  file: StaticString = #filePath, line: UInt = #line) {
    let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", text), object: element)
    if XCTWaiter().wait(for: [expectation], timeout: timeout) != .completed {
        XCTFail("expected label \"\(text)\", last seen \"\(element.exists ? element.label : "<no element>")\"", file: file, line: line)
    }
}

extension XCUIApplication {
    /// Finds any element by accessibility id, whatever its type. Scope to a container when an id can repeat
    /// (a tablet layout often shows list and detail together).
    @MainActor
    func element(_ id: String) -> XCUIElement {
        descendants(matching: .any).matching(identifier: id).firstMatch
    }
}
