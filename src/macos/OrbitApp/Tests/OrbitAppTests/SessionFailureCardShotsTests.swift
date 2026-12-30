import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Frames of the session failure card and the failure marks (board docs/mocks/session-failure-cards,
/// owner approved 2026-12-18 with the clock-icon and one-line-row fixes), in light and dark, at a Mac
/// window's width and a phone's (the card is one view for both platforms, full width on iPhone).
/// PNGs land in `src/macos/build/evidence/session-failure-cards/`. The copy is not restated here —
/// `SessionFailureCopyParityTests` holds every word to the golden table; these frames are about the
/// chrome: the tone icon and wash, the presses, the switch, the details and the chips.
@MainActor
final class SessionFailureCardShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/session-failure-cards")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func console(error: String?, reason: [String: Any]?, branch: String? = nil,
                         taskID: String? = nil) throws -> ConsoleModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FailureCardURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(sessionID: "35GExampleSession01", baseURL: baseURL, tokenStore: tokens,
                                   attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                                   session: URLSession(configuration: configuration))
        var payload: [String: Any] = ["id": "35GExampleSession01", "title": "Review the release", "status": "FAILED",
                                      "phase": "IDLE", "released": true, "lastTurnOutcome": "FAILED",
                                      "workFinished": false, "assignedRunnerId": "r1"]
        payload["error"] = error
        payload["failureReason"] = reason
        payload["taskId"] = taskID
        if let branch {
            payload["sourceRefusalDetail"] = ["ref": branch]
        }
        let session = try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: payload))
        console.adoptServerSnapshot(session)
        let runner = try JSONDecoder().decode(
            Runner.self, from: JSONSerialization.data(withJSONObject: ["id": "r1", "name": "studio-mac"]))
        console.adoptRunnerSnapshot(runner)
        return console
    }

    private func frame(_ name: String, console: ConsoleModel, detailsExpanded: Bool = false) throws {
        for scheme in [ColorScheme.light, .dark] {
            for (device, width) in [("mac", CGFloat(760)), ("phone", CGFloat(390))] {
                let content = SessionFailureCardView(console: console, detailsExpanded: detailsExpanded)
                    .environment(AppModel())
                    .environment(\.controlActiveState, .key)
                    .padding(16)
                    .frame(width: width, alignment: .topLeading)
                    .background(Color(nsColor: .windowBackgroundColor))
                try shoot(content, name: "\(device)-\(scheme == .dark ? "dark" : "light")-\(name)", width: width)
            }
        }
    }

    /// The session-list row's and the header's chips for every class, one line as the row draws
    /// them (the board's second fix: the mark never wraps onto a third line).
    private func frameMarks() throws {
        let marks: [SessionMark] = [.failed, .retrying, .orbitError, .limitReached, .providerUnavailable,
                                    .signInNeeded, .accountNeedsAction, .setupNeeded, .messageRefused, .checkFailed,
                                    .waitingForPrerequisite]
        for scheme in [ColorScheme.light, .dark] {
            for (device, width) in [("mac", CGFloat(760)), ("phone", CGFloat(390))] {
                let content = SessionMarkPills(marks: marks)
                    .padding(16)
                    .frame(width: width, alignment: .topLeading)
                    .background(Color(nsColor: .windowBackgroundColor))
                try shoot(content, name: "\(device)-\(scheme == .dark ? "dark" : "light")-marks", width: width)
            }
        }
    }

    private func shoot(_ content: some View, name: String, width: CGFloat) throws {
        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: width, height: 420)
        let size = host.fittingSize
        host.frame = NSRect(x: 0, y: 0, width: width, height: size.height)
        let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: name.contains("dark") ? .darkAqua : .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: dir.appendingPathComponent("\(name).png"))
    }

    func testFrames() throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)

        try frame("harness-nothing-ran", console: console(
            error: "failed to initialize codex app-server: context deadline exceeded",
            reason: ["class": "HARNESS", "code": "ENGINE_START_TIMEOUT", "said": nil, "canRetry": true]))
        try frame("harness-details", console: console(
            error: "Engine process exited unexpectedly.",
            reason: ["class": "HARNESS", "code": "ENGINE_EXITED", "said": nil, "canRetry": true]),
            detailsExpanded: true)
        try frame("provider-limit", console: console(
            error: "You've hit your session limit · resets 6:20pm",
            reason: ["class": "PROVIDER_LIMIT", "code": "USAGE_LIMIT", "said": nil, "canRetry": true]))
        try frame("provider-unavailable", console: console(
            error: "API Error: 529 Overloaded",
            reason: ["class": "PROVIDER_UNAVAILABLE", "code": "CAPACITY", "said": nil, "canRetry": true]))
        try frame("auth-sign-in", console: console(
            error: "Authentication failed.",
            reason: ["class": "AUTH", "code": "CREDENTIAL_REFUSED", "said": nil, "canRetry": true]))
        try frame("setup", console: console(
            error: "raw words",
            reason: ["class": "SETUP", "code": "ENGINE_NOT_INSTALLED", "said": nil, "canRetry": true]))
        try frame("request", console: console(
            error: "The request was refused.",
            reason: ["class": "REQUEST", "code": "REQUEST_REFUSED", "said": nil, "canRetry": false]))
        try frame("task-check", console: console(
            error: "acceptance command exited 1; expected 0",
            reason: ["class": "TASK_CHECK", "code": "CHECK_MISMATCH", "said": nil, "canRetry": true]))
        try frame("policy-gate", console: console(
            error: "DEPENDENCY_BASE_NOT_LANDED: missing",
            reason: ["class": "POLICY_GATE", "code": "DEPENDENCY_BASE_NOT_LANDED", "said": nil, "canRetry": false],
            branch: "refs/heads/project/release", taskID: "t1"))
        try frame("no-class", console: console(
            error: "The engine exited unexpectedly.",
            reason: nil))
        try frame("unknown-class", console: console(
            error: "The engine exited unexpectedly.",
            reason: ["class": "SOMETHING_NEWER", "code": "X", "said": nil, "canRetry": true]))
        try frameMarks()
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app (an inactive window greys it).
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

/// Every request 404s: the card renders from the adopted snapshot alone, and the retry-state read
/// its `.task` fires must not reach a network.
private final class FailureCardURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"error":"not found"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
