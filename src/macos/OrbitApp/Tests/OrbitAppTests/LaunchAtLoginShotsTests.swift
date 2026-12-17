import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Frames of the real This Mac › At login card (`LaunchAtLoginMacSection`), fed a fake
/// login-item service: connected with the app off, waiting for macOS approval, not connected, and the
/// unbundled dev build, and a press macOS is still applying. PNGs land in `src/macos/build/evidence/launch-at-login-macos/`.
@MainActor
final class LaunchAtLoginShotsTests: XCTestCase {

    private final class StubService: LaunchAtLoginService, @unchecked Sendable {
        let status: LaunchAtLoginStatus
        /// When set, `register()` waits on it, so a frame can catch the switch while macOS applies it.
        let gate: DispatchSemaphore?
        private let lock = NSLock()
        private var started = false
        init(_ status: LaunchAtLoginStatus, gate: DispatchSemaphore? = nil) {
            self.status = status
            self.gate = gate
        }
        var registerStarted: Bool { lock.lock(); defer { lock.unlock() }; return started }
        func register() throws {
            lock.lock(); started = true; lock.unlock()
            gate?.wait()
        }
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

    /// Drawn through an off-screen `NSWindow` + `NSHostingView` (as `MacSettingsSandboxesShotsTests` does):
    /// `ImageRenderer` cannot draw the AppKit-backed switch and leaves a placeholder in its place.
    private func write(_ name: String, status: LaunchAtLoginStatus, runnerConnected: Bool) async throws {
        let model = LaunchAtLoginModel(service: StubService(status))
        await model.refresh()
        try write(name, model: model, runnerConnected: runnerConnected)
    }

    private func write(_ name: String, model: LaunchAtLoginModel, runnerConnected: Bool) throws {
        let root = LaunchAtLoginMacSection(runnerConnected: runnerConnected)
            .environment(model)
            .padding(24)
            .frame(width: 640, alignment: .top)
            .background(Color(nsColor: .windowBackgroundColor))
            .environment(\.colorScheme, .light)

        let hosting = NSHostingView(rootView: root)
        hosting.appearance = NSAppearance(named: .aqua)
        let size = NSSize(width: 640, height: ceil(hosting.fittingSize.height))
        hosting.frame = NSRect(origin: .zero, size: size)

        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = hosting.appearance
        window.contentView = hosting
        window.orderFrontRegardless()
        defer { window.orderOut(nil) }

        RunLoop.main.run(until: Date().addingTimeInterval(0.35))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()

        let rep = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 1_000, "\(name) looks empty")
    }

    func testAtLoginCardStates() async throws {
        try await write("1-connected-app-off", status: .notRegistered, runnerConnected: true)
        try await write("2-connected-app-on", status: .enabled, runnerConnected: true)
        try await write("3-requires-approval", status: .requiresApproval, runnerConnected: true)
        try await write("4-not-connected", status: .notFound, runnerConnected: false)
        try await write("5-dev-build", status: .unavailable, runnerConnected: true)

        // Just pressed: macOS is still adding the login item. The switch reads on, a spinner sits beside it.
        let gate = DispatchSemaphore(value: 0)
        let slow = StubService(.notRegistered, gate: gate)
        let model = LaunchAtLoginModel(service: slow)
        await model.refresh()
        let press = Task { await model.setEnabled(true) }
        for _ in 0..<200 where !slow.registerStarted {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(model.isWorking)
        try write("6-applying", model: model, runnerConnected: true)
        gate.signal()
        await press.value
    }
}
