// Protects: daysBetween gives the same answers on iOS and Android.
// Scope: every case in shared/vectors/days-between.json (the Android side is DaysBetweenVectorsTest).
import XCTest
@testable import Domain

final class DaysBetweenVectorsTests: XCTestCase {
    private struct Vectors: Decodable {
        struct Case: Decodable { let name: String; let from: String; let to: String; let expect: Int? }
        let cases: [Case]
    }

    /// Same case on Android: DaysBetweenVectorsTest.sharedVectors
    func testSharedVectors() throws {
        // apps/ios/Packages/Domain/Tests/DomainTests/<this file> -> the repository root is seven levels up.
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { root.deleteLastPathComponent() }
        let file = root.appendingPathComponent("shared/vectors/days-between.json")
        let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
        XCTAssertGreaterThan(vectors.cases.count, 0, "no cases in \(file.path)")
        for c in vectors.cases {
            XCTAssertEqual(daysBetween(from: c.from, to: c.to), c.expect, "case: \(c.name)")
        }
    }
}
