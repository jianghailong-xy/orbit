// swift-tools-version: 5.9
// TEMPORARY evidence probe (never merged): the Mac share sheet in a window of its own.
import PackageDescription

let package = Package(
    name: "ShareShotMac",
    platforms: [.macOS(.v14)],
    dependencies: [.package(path: "../src/macos/OrbitKit")],
    targets: [
        .executableTarget(name: "ShareShotMac",
                          dependencies: [.product(name: "OrbitKit", package: "OrbitKit")],
                          path: "mac"),
    ]
)
