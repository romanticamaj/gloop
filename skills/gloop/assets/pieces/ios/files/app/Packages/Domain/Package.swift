// swift-tools-version: 6.0
import PackageDescription

// Pure code only: no UIKit, no SwiftUI, no network, no clock. `swift test` runs it on the Mac without a simulator.
let package = Package(
    name: "Domain",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "Domain", targets: ["Domain"])],
    targets: [
        .target(name: "Domain"),
        .testTarget(name: "DomainTests", dependencies: ["Domain"]),
    ]
)
