import Domain
import XCTest

/// Launches the app the same way in every UI test: fresh state, a fixed date, an explicit backend.
/// Nothing is left to the device's clock, appearance or leftovers from the previous test.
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
    // On a real device the backend of a test is on the local network, and iOS asks once per install whether
    // the app may use it. The request that raised the question has failed by then, so the app starts again.
    if onRealDevice, dataBase != nil, allowLocalNetworkIfAsked() {
        app.terminate()
        app.launch()
    }
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "app did not reach the foreground")
    return app
}

#if targetEnvironment(simulator)
private let onRealDevice = false
#else
private let onRealDevice = true
#endif

@MainActor private var localNetworkSettled = false

/// The text of NSLocalNetworkUsageDescription in App/Support/Info-Debug.plist. The system shows it in its
/// local-network question, which is how the test knows the question is this app's.
private let localNetworkReason = "Debug builds load test data from the developer's computer on this network."

/// Allows the system's local-network question for this app if it is on screen. True when it was answered.
/// Any other alert (another app's, a system update, a pairing request) is left for the owner.
/// Looked for on the first launch with a backend only: the system asks once per install.
@MainActor
private func allowLocalNetworkIfAsked() -> Bool {
    if localNetworkSettled { return false }
    localNetworkSettled = true
    let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    guard alert.waitForExistence(timeout: 5) else { return false }
    let ours = alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", localNetworkReason)).firstMatch.exists
    // Exactly two buttons, in the device's language: the first refuses, the second allows.
    let buttons = alert.buttons
    guard ours, buttons.count == 2 else {
        XCTFail("a system alert is in front of the app and it is not this app's local-network question: \"\(alert.label)\". Answer it on the device, then run the tests again.")
        return false
    }
    buttons.element(boundBy: 1).tap()
    return true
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
