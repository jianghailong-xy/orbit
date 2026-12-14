import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// ImageRenderer frames of the real This Mac › At login card (`LaunchAtLoginMacSection`), fed a fake
/// login-item service: connected with the app off, waiting for macOS approval, not connected, and the
/// unbundled dev build. PNGs land in `src/macos/build/evidence/launch-at-login-macos/`.
@MainActor
final class LaunchAtLoginShotsTests: XCTestCase {

    private final class StubService: LaunchAtLoginService {
        var status: LaunchAtLoginStatus
        init(_ status: LaunchAtLoginStatus) { self.status = status }
        func register() throws {}
        func unregister() throws {}
        func openSystemSettingsLoginItems() {}
    }

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/launch-at-login-macos")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/evidence/launch-at-login-macos")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func write(_ name: String, status: LaunchAtLoginStatus, runnerConnected: Bool) throws {
        let model = LaunchAtLoginModel(service: StubService(status))
        let root = LaunchAtLoginMacSection(runnerConnected: runnerConnected)
            .environment(model)
            .padding(24)
            .frame(width: 640, alignment: .top)
            .background(Color(nsColor: .windowBackgroundColor))
        let renderer = ImageRenderer(content: root)
        renderer.scale = 2
        let image = try XCTUnwrap(renderer.nsImage, "ImageRenderer produced no image for \(name)")
        let tiff = try XCTUnwrap(image.tiffRepresentation)
        let rep = try XCTUnwrap(NSBitmapImageRep(data: tiff))
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 1_000, "\(name) looks empty")
    }

    func testAtLoginCardStates() throws {
        try write("1-connected-app-off", status: .notRegistered, runnerConnected: true)
        try write("2-connected-app-on", status: .enabled, runnerConnected: true)
        try write("3-requires-approval", status: .requiresApproval, runnerConnected: true)
        try write("4-not-connected", status: .notFound, runnerConnected: false)
        try write("5-dev-build", status: .unavailable, runnerConnected: true)
    }
}
