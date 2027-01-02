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
                         taskID: String? = nil, engine: String? = nil, numTurns: Int? = nil,
                         runner reported: [String: Any] = [:]) throws -> ConsoleModel {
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
        payload["engine"] = engine
        payload["provider"] = engine
        payload["numTurns"] = numTurns
        if let branch {
            payload["sourceRefusalDetail"] = ["ref": branch]
        }
        let session = try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: payload))
        console.adoptServerSnapshot(session)
        let runner = try JSONDecoder().decode(
            Runner.self, from: JSONSerialization.data(
                withJSONObject: reported.merging(["id": "r1", "name": "studio-mac"]) { _, fixed in fixed }))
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

    /// A Claude Code session stopped by its limit, on a runner that has Codex CLI with quota left.
    private func limitedConsole(numTurns: Int? = nil) async throws -> ConsoleModel {
        FailureCardURLProtocol.sessionDetail = #"{"id":"35GExampleSession01","status":"FAILED","provider":"claude","canSwitchEngine":true}"#
        FailureCardURLProtocol.posts = []
        let console = try console(
            error: "You've hit your session limit · resets 6:20pm",
            reason: ["class": "PROVIDER_LIMIT", "code": "USAGE_LIMIT", "said": nil, "canRetry": true],
            engine: "claude", numTurns: numTurns,
            runner: [
                "engines": [["engine": "claude", "installed": true, "auth": "yes"],
                            ["engine": "codex", "installed": true, "auth": "yes"]],
                "modelCatalog": ["claude": [["value": "claude-opus-5", "label": "Claude Opus 5"]],
                                 "codex": [["value": "gpt-5.6-sol", "label": "GPT-5.6 Sol"]]],
                "planUsage": ["codex": ["provider": "codex", "primary": [
                    "utilization": 29, "windowDurationMins": 300,
                    "resetsAt": RelativeTime.isoString(from: Date().addingTimeInterval(3600))]]],
            ])
        await console.refreshRetryState()
        return console
    }

    private func resetProtocol() {
        FailureCardURLProtocol.sessionDetail = nil
        FailureCardURLProtocol.posts = []
    }

    /// The one request a confirmed switch posts: its path and its body.
    private func switchPost() throws -> (path: String, body: [String: Any]) {
        XCTAssertEqual(FailureCardURLProtocol.posts.count, 1)
        let post = try XCTUnwrap(FailureCardURLProtocol.posts.first)
        return (post.path, try XCTUnwrap(JSONSerialization.jsonObject(with: post.body) as? [String: Any]))
    }

    /// A spent limit on a session that can change engine: the card offers the runner's other engine, and
    /// the confirmed press sends the failed message again there.
    func testTheLimitCardOffersAnotherEngine() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        defer { resetProtocol() }
        let console = try await limitedConsole()
        XCTAssertEqual(console.engine, "claude")
        XCTAssertEqual(console.provider, "claude")
        XCTAssertFalse(console.failureWorkRan)

        XCTAssertEqual(console.engineSwitchTargets.count, 1)
        let target = try XCTUnwrap(console.engineSwitchTargets.first)
        XCTAssertEqual(target.engine, "codex")
        XCTAssertEqual(target.vendor, "OpenAI")
        XCTAssertEqual(target.percentLeft, 71)
        try frame("limit-other-engine", console: console)

        await console.switchEngine(target)
        let (path, body) = try switchPost()
        XCTAssertTrue(path.hasSuffix("/sessions/35GExampleSession01/retry-message"), path)
        XCTAssertEqual(body["engine"] as? String, "codex")
        XCTAssertEqual(body["switchEngine"] as? Bool, true)
        XCTAssertEqual(body["provider"] as? String, "codex")
    }

    /// The same press when the turn had already done work: the session continues on the other engine.
    func testSwitchingEngineAfterWorkContinuesTheSession() async throws {
        defer { resetProtocol() }
        let console = try await limitedConsole(numTurns: 1)
        XCTAssertTrue(console.failureWorkRan)

        await console.switchEngine(try XCTUnwrap(console.engineSwitchTargets.first))
        let (path, body) = try switchPost()
        XCTAssertTrue(path.hasSuffix("/sessions/35GExampleSession01/resume"), path)
        XCTAssertEqual(body["content"] as? String, "Continue where you left off.")
        XCTAssertEqual(body["engine"] as? String, "codex")
        XCTAssertEqual(body["switchEngine"] as? Bool, true)
        XCTAssertEqual(body["provider"] as? String, "codex")
        XCTAssertFalse(try XCTUnwrap(body["clientTurnId"] as? String).isEmpty)
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app (an inactive window greys it).
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

/// Every request 404s unless a test sets `sessionDetail`: the card renders from the adopted snapshot
/// alone, and the retry-state read its `.task` fires must not reach a network. Posts are recorded.
private final class FailureCardURLProtocol: URLProtocol {
    /// What GET /sessions/:id answers, when a test needs the detail.
    nonisolated(unsafe) static var sessionDetail: String?
    nonisolated(unsafe) static var posts: [(path: String, body: Data)] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        var answer: String?
        if request.httpMethod == "POST" {
            Self.posts.append((path, Self.body(of: request)))
            if Self.sessionDetail != nil { answer = "{}" }
        } else if path.hasSuffix("/sessions/35GExampleSession01") {
            answer = Self.sessionDetail
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: answer == nil ? 404 : 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((answer ?? #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    /// A request's body reaches a URLProtocol as a stream.
    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            guard read > 0 else { break }
            data.append(buffer, count: read)
        }
        return data
    }
}
