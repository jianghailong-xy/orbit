import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// Stub transport for the Orbit Cloud status the held card reads (`GET /api/managed-runner`).
private final class BetaHeldURLProtocol: URLProtocol, @unchecked Sendable {
    static let routes: [String: String] = [
        "/api/auth/capabilities": #"{"managedRunners": {"enabled": true, "contractVersion": 1}}"#,
        "/api/managed-runner": """
        {"contractVersion": 1, "enabled": true, "revision": 3, "managementState": "READY", "desiredState": "RUNNING",
         "runnerId": "cloud-1", "workspaceId": null, "heartbeatStatus": "ONLINE", "lastHeartbeatAt": null, "usable": true,
         "reason": null, "retryAfter": null, "initialProvider": "claude",
         "update": {"running": {"sha": "95884b154feb", "version": "0.2.2-beta.5"},
                    "current": {"sha": "1a2b3c4d5e6f", "version": "0.2.2-beta.7"}, "phase": "available"},
         "betaHeld": {"latest": "0.2.2-beta.7"},
         "actions": {"canEnsure": false, "canWake": false, "canSleep": true, "canRetry": false, "canDelete": false}}
        """,
    ]

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        let body = Self.routes[url.path]
        let response = HTTPURLResponse(url: url, statusCode: body == nil ? 404 : 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((body ?? "").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// The Beta updates row (Settings › General › Updates) and the held card on a runner page, rendered by the production
/// views on each platform (docs/runner-beta-updates-design.md, D2 and "What the owner sees"). iOS renders them in the
/// Simulator (the OrbitPanelTests bundle); each picture is an attachment, and a PNG in `BETA_SHOTS_DIR` when set.
@MainActor
final class BetaUpdatesShotsTests: XCTestCase {

    private func app(acceptBetaUpdates: Bool?) throws -> AppModel {
        let app = AppModel()
        let prefs = acceptBetaUpdates.map { #"{"acceptBetaUpdates": \#($0)}"# } ?? "{}"
        let json = #"{"id":"u1","email":"owner@orbit.test","name":"Owner","role":"USER","preferences":\#(prefs)}"#
        app.user = try JSONDecoder().decode(User.self, from: Data(json.utf8))
        return app
    }

    private func selfManagedRunner() throws -> Runner {
        let json = """
        {"id": "R1", "name": "studio-mac", "displayName": "studio-mac", "hostname": "studio-mac.local", "online": true,
         "status": "ONLINE", "version": "0.2.2-beta.5", "maxConcurrent": 4, "activeSessions": 0, "runsAsRoot": false,
         "lastHeartbeatAt": "\(ISO8601DateFormatter().string(from: Date()))",
         "selfUpdate": {"state": "enabled"},
         "betaHeld": {"latest": "0.2.2-beta.7"}}
        """
        return try JSONDecoder().decode(Runner.self, from: Data(json.utf8))
    }

    private func managedRunnerModel() async -> ManagedRunnerModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [BetaHeldURLProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))
        let model = ManagedRunnerModel(api: api)
        await model.load()
        return model
    }

    func testTheBetaUpdatesRowOffAndOn() throws {
        for on in [false, true] {
            let app = try app(acceptBetaUpdates: on ? true : nil)
            #if os(iOS)
            app.nav.openSettings(at: .general)
            let page = SettingsSheet()
            #else
            let page = SettingsMacGeneralPage().environment(LaunchAtLoginModel())
            #endif
            try shoot(page.environment(app), name: "beta-updates-row-" + (on ? "on" : "off"), height: 2400)
        }
    }

    func testTheHeldCardOnASelfManagedRunner() throws {
        let app = try app(acceptBetaUpdates: nil)
        let runners = RunnersModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore())
        let runner = try selfManagedRunner()
        runners.seedIfEmpty([runner])
        XCTAssertEqual(RunnerBetaHeld.held(runner.betaHeld), "0.2.2-beta.7")
        let page = NavigationStack { RunnerDetailContent(runners: runners, runner: runner) }
        try shoot(page.environment(app), name: "beta-held-self-managed", height: 1400)
    }

    func testTheHeldCardOnOrbitCloud() async throws {
        let app = try app(acceptBetaUpdates: nil)
        let managed = await managedRunnerModel()
        XCTAssertEqual(RunnerBetaHeld.held(managed.status?.betaHeld), "0.2.2-beta.7", "the stub status reached the store")
        XCTAssertFalse(ManagedRunnerUpdateLogic.showsDot(managed.status), "no update dot for a held beta")
        let page = Form {
            Section {
                LabeledContent("Orbit Cloud", value: "0.2.2-beta.5")
            }
            ManagedRunnerUpdateSection(managedRunner: managed)
        }
        #if os(macOS)
        .formStyle(.grouped)
        #endif
        try shoot(page.environment(app), name: "beta-held-orbit-cloud", height: 360)
    }

    // MARK: rendering

    private func shoot<V: View>(_ view: V, name: String, height: CGFloat) throws {
        #if os(iOS)
        let width: CGFloat = UIScreen.main.bounds.width
        let host = UIHostingController(rootView: view)
        let size = CGSize(width: width, height: height)
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(1.0))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["BETA_SHOTS_DIR"], let png = image.pngData() {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + "-ios.png"))
        }
        window.isHidden = true
        #else
        let host = NSHostingView(rootView: view.frame(width: 760, height: height, alignment: .top))
        host.frame.size = CGSize(width: 760, height: height)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(1.0))
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["BETA_SHOTS_DIR"] {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + "-mac.png"))
        }
        window.orderOut(nil)
        #endif
    }
}
