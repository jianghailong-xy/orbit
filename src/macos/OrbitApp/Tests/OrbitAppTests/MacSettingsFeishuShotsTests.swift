import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Draws the Mac's Settings with its Feishu page: no app yet, an app connected and open to others with groups, and the
/// administrators' switch off. Set FEISHU_SETTINGS_SHOTS_DIR to choose where the pictures go.
@MainActor
final class MacSettingsFeishuShotsTests: XCTestCase {
    private lazy var outputDir: URL = {
        let env = ProcessInfo.processInfo.environment["FEISHU_SETTINGS_SHOTS_DIR"] ?? ""
        let out = URL(fileURLWithPath: env.isEmpty ? NSTemporaryDirectory() + "macos-settings-feishu" : env)
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }()

    private static let app = """
    {"platform":"LARK","appId":"cli_0123456789abcdef","hasSecret":true,"secretUnreadable":false,"enabled":true,
     "messageDetail":"FULL","approvalsInFeishu":true,"showOrbit":true,"alertsInFeishu":true,"defaultWorkspaceId":null,
     "ownerOpenId":"ou_1","ownerName":"Ada","botName":"Orbit","lastEventAt":"2026-12-18T10:00:00.000Z","lastError":null,
     "connectedReplicas":1,"access":{"mode":"AVAILABILITY_SCOPE","workspaceId":null,"permissionMode":"auto",
     "maxRunningPerPerson":1,"sessionsPerDayPerPerson":10,"maxRunningTotal":3,"sessionsPerDayTotal":50}}
    """

    private static func group(_ id: String, _ name: String, _ source: String, enabled: Bool) -> String {
        """
        {"id":"\(id)","chatName":"\(name)","source":"\(source)","firstUsedByName":"Li Lei",
         "firstUsedAt":"2026-12-18T09:00:00.000Z","sessionsToday":2,"workspaceId":"w1","permissionMode":"auto",
         "allowedOpenIds":[],"maxConcurrentSessions":2,"sessionsPerDay":20,"enabled":\(enabled),
         "disabledReason":\(enabled ? "null" : "\"BOT_REMOVED\"")}
        """
    }

    private func page(_ json: String, groups: [String] = []) throws -> some View {
        let decoder = JSONDecoder()
        let store = FeishuModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore())
        store.seedForTests(try decoder.decode(FeishuIntegration.self, from: Data(json.utf8)),
                           groups: try groups.map { try decoder.decode(FeishuChatRoute.self, from: Data($0.utf8)) })
        let app = AppModel()
        app.installFeishuForTests(store)
        app.selectedSection = .settings
        let nav = SettingsMacNav()
        nav.page = .feishu
        return HStack(spacing: 0) {
            SettingsMacSidebar(nav: nav).frame(width: 264)
            SettingsMacContent(nav: nav)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(OrbitTokens.Palette.bgBase)
        }
        .environment(app)
    }

    private func capture<V: View>(_ name: String, size: NSSize, scheme: ColorScheme, _ view: V) throws {
        _ = NSApplication.shared
        let root = view
            .environment(\.colorScheme, scheme)

        let hosting = NSHostingView(rootView: root)
        hosting.frame = NSRect(origin: .zero, size: size)
        hosting.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = hosting.appearance
        window.contentView = hosting
        window.orderFrontRegardless()

        RunLoop.main.run(until: Date().addingTimeInterval(0.35))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()

        let rep = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)

        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        let url = outputDir.appendingPathComponent("\(name).png")
        try png.write(to: url)
        XCTAssertGreaterThan(png.count, 5_000, "\(name).png looks empty")
        window.orderOut(nil)
    }

    func testDrawsTheFeishuPage() throws {
        let open = try page("{\"allowed\":true,\"agentSetupReady\":true,\"app\":\(Self.app)}", groups: [
            Self.group("c1", "Platform team", "CONNECT", enabled: true),
            Self.group("c2", "Old project", "CONNECT", enabled: false),
            Self.group("c3", "Design", "OPEN_ACCESS", enabled: true),
        ])
        for scheme in [ColorScheme.light, .dark] {
            let name = scheme == .dark ? "dark" : "light"
            try capture("connected-\(name)", size: NSSize(width: 1100, height: 3300), scheme: scheme, open)
            try capture("no-app-\(name)", size: NSSize(width: 1100, height: 1700), scheme: scheme,
                        try page("{\"allowed\":true,\"app\":null}"))
        }
        try capture("not-allowed", size: NSSize(width: 1100, height: 1500), scheme: .light,
                    try page("{\"allowed\":false,\"app\":null}"))
    }
}
