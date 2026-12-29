// Protects: day counting between two calendar dates, including leap years and invalid input.
// Scope: daysBetween (pure function).
import XCTest
@testable import Domain

final class DaysBetweenTests: XCTestCase {
    func testCountsWholeDaysForward() {
        XCTAssertEqual(daysBetween(from: "2026-01-15", to: "2026-12-31"), 350)
    }

    func testIsNegativeWhenTargetIsEarlier() {
        XCTAssertEqual(daysBetween(from: "2026-03-01", to: "2026-02-28"), -1)
    }

    func testCrossesLeapDay() {
        XCTAssertEqual(daysBetween(from: "2028-02-28", to: "2028-03-01"), 2)
    }

    func testRejectsDatesThatDoNotExist() {
        XCTAssertNil(daysBetween(from: "2026-02-30", to: "2026-03-01"))
        XCTAssertNil(daysBetween(from: "2026-1-5", to: "2026-03-01"))
    }
}
