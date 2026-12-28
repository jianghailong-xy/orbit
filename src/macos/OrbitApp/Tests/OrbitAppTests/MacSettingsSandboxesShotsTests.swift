import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the real macOS Settings sidebar + `SettingsMacSandboxesPage` inside an off-screen
/// `NSWindow` + `NSHostingView` in light and dark modes (and with History → All sandboxes expanded)
/// so visual parity with web's Settings → Sandboxes can be inspected directly.
@MainActor
final class MacSettingsSandboxesShotsTests: XCTestCase {

    private var outputDir: URL {
        if let env = ProcessInfo.processInfo.environment["SANDBOX_SETTINGS_SHOTS_DIR"], !env.isEmpty {
            let url = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/macos-settings-sandboxes")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/macos-settings-sandboxes")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func makeFixture() throws -> (app: AppModel, now: Date) {
        let app = AppModel()
        let userJSON = """
        {
          "id": "u1",
          "email": "owner@orbit.test",
          "name": "Long",
          "role": "ADMIN",
          "sandboxesAvailable": true,
          "preferences": { "sandboxesEnabled": true }
        }
        """
        app.user = try JSONDecoder().decode(User.self, from: Data(userJSON.utf8))
        app.selectedSection = .settings

        let now = try XCTUnwrap(RelativeTime.parse("2026-12-18T14:00:00Z"))
        let gib: Double = 1_073_741_824

        let runningCanary = AccountSandbox(
            id: "sb-canary",
            kind: "LINUX",
            state: "RUNNING",
            purpose: "Run the apiserver pg specs for the canary fix",
            imageRef: "10.66.0.1:5000/orbit-sandbox:ubuntu-24.04",
            imageDigest: "sha256:eeeeeeeeeeee1234567890",
            cpuMillis: 2000,
            memoryMiB: 8192,
            diskGiB: 20,
            runsForSessionId: "sess-1",
            runsForSessionTitle: "Fix the flaky migration test",
            createdAt: "2026-12-18T09:10:00Z",
            stopsAt: "2026-12-18T15:45:00Z",
            diskUsedBytes: String(Int64(1.2 * gib)),
            runStartedAt: "2026-12-18T09:10:00Z",
            coreHours: 14.8
        )
        let runningWeb = AccountSandbox(
            id: "sb-web",
            kind: "LINUX",
            state: "RUNNING",
            purpose: "Build the web client release bundle",
            imageRef: "10.66.0.1:5000/orbit-sandbox:node-22",
            imageDigest: "sha256:aaaaaaaaaaaa9876543210",
            cpuMillis: 2000,
            memoryMiB: 4096,
            diskGiB: 20,
            runsForSessionId: "sess-2",
            runsForSessionTitle: "Ship v0.4.2 release artifacts",
            createdAt: "2026-12-18T11:20:00Z",
            stopsAt: "2026-12-18T14:35:00Z",
            diskUsedBytes: String(Int64(18.4 * gib)),
            runStartedAt: "2026-12-16T22:40:00Z",
            coreHours: 8.65
        )
        let runningAndroid = AccountSandbox(
            id: "sb-android",
            kind: "ANDROID",
            profile: "api36-phone",
            state: "RUNNING",
            purpose: "Verify Android sign-in flow on emulator",
            imageRef: "registry.example/phone",
            imageDigest: "sha256:bbbbbbbbbbbb1111222233",
            cpuMillis: 2000,
            memoryMiB: 8192,
            diskGiB: 0,
            runsForSessionId: "sess-3",
            runsForSessionTitle: "Android login regression check",
            createdAt: "2026-12-18T13:05:00Z",
            stopsAt: "2026-12-18T14:55:00Z",
            coreHours: 2.4
        )
        let startingRow = AccountSandbox(
            id: "sb-starting",
            kind: "LINUX",
            state: "STARTING",
            purpose: "Run Postgres 17 upgrade smoke check",
            imageRef: "postgres:17",
            cpuMillis: 1000,
            memoryMiB: 2048,
            diskGiB: 10,
            runsForSessionId: nil,
            runsForSessionTitle: nil,
            createdAt: "2026-12-18T13:59:00Z",
            coreHours: 0
        )
        let stoppedRow = AccountSandbox(
            id: "sb-stopped",
            kind: "LINUX",
            state: "STOPPED",
            purpose: "Reproduce Redis cluster failover locally",
            imageRef: "orbit-sandbox:debian-12",
            imageDigest: "sha256:cccccccccccc4444555566",
            cpuMillis: 2000,
            memoryMiB: 4096,
            diskGiB: 10,
            createdAt: "2026-12-15T10:00:00Z",
            stopReason: "IDLE",
            purgeAt: "2027-01-14T10:00:00Z",
            diskUsedBytes: String(Int64(2.4 * gib)),
            coreHours: 4.1
        )
        let failedRow = AccountSandbox(
            id: "sb-failed",
            kind: "LINUX",
            state: "FAILED",
            purpose: "Build native arm64 wheel for pandas",
            imageRef: "python:3.12",
            imageDigest: "sha256:dddddddddddd7777888899",
            cpuMillis: 2000,
            memoryMiB: 4096,
            diskGiB: 10,
            createdAt: "2026-12-12T08:00:00Z",
            failure: "PROVISIONING: image pull timed out after 120s.",
            coreHours: 0
        )
        let purgedRow = AccountSandbox(
            id: "sb-purged",
            kind: "LINUX",
            state: "PURGED",
            purpose: "Legacy migration dry run on Ubuntu 22.04",
            imageRef: "ubuntu:22.04",
            imageDigest: "sha256:ffffffffffff0000111122",
            cpuMillis: 1000,
            memoryMiB: 2048,
            diskGiB: 10,
            createdAt: "2026-11-10T08:00:00Z",
            purgedAt: "2026-12-10T08:00:00Z",
            purgeReason: "EXPIRED",
            coreHours: 2.56
        )

        let dailyValues: [(Int, Double, Int)] = [
            (1, 1.4, 2), (2, 0.45, 1), (3, 3.3, 3), (4, 1.75, 2), (5, 0.2, 1),
            (7, 1.1, 1), (8, 4.8, 4), (9, 2.75, 2), (10, 2.0, 2), (11, 0.35, 1),
            (12, 0.15, 1), (13, 1.5, 2), (14, 5.7, 5), (15, 3.65, 3), (16, 1.25, 2),
            (17, 0.72, 1), (18, 0.69, 3),
        ]
        let decDays = dailyValues.map { day, ch, count in
            SandboxDayUsage(day: String(format: "2026-12-%02d", day), coreHours: ch, sandboxes: count)
        }
        let decShares = [
            SandboxShare(sandboxId: runningCanary.id, coreHours: 14.8),
            SandboxShare(sandboxId: runningWeb.id, coreHours: 8.65),
            SandboxShare(sandboxId: runningAndroid.id, coreHours: 2.4),
        ]
        let usage = SandboxUsage(
            asOf: "2026-12-18T14:00:00Z",
            months: [
                SandboxMonthUsage(month: "2026-12", coreHours: 32.51, sandboxes: decShares, days: decDays),
                SandboxMonthUsage(month: "2026-11", coreHours: 35.4, sandboxes: [], days: [
                    SandboxDayUsage(day: "2026-11-10", coreHours: 12.2, sandboxes: 2),
                    SandboxDayUsage(day: "2026-11-24", coreHours: 23.2, sandboxes: 3),
                ]),
            ],
            sandboxes: [
                SandboxShare(sandboxId: runningCanary.id, coreHours: 14.8),
                SandboxShare(sandboxId: runningWeb.id, coreHours: 8.65),
                SandboxShare(sandboxId: runningAndroid.id, coreHours: 2.4),
                SandboxShare(sandboxId: stoppedRow.id, coreHours: 4.1),
                SandboxShare(sandboxId: purgedRow.id, coreHours: 2.56),
            ],
            days: decDays
        )

        let store = SandboxesModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore())
        store.seedForTests(
            active: [runningCanary, runningWeb, runningAndroid, startingRow],
            total: 12,
            history: [runningCanary, runningWeb, stoppedRow, failedRow, purgedRow],
            nextCursor: "cursor-page-2",
            usage: usage
        )
        app.installSandboxesForTests(store)
        return (app, now)
    }

    private func shellFrame(app: AppModel, historyOpen: Bool, now: Date) -> some View {
        let nav = SettingsMacNav()
        nav.page = .sandboxes

        return HStack(spacing: 0) {
            SettingsMacSidebar(nav: nav)
                .frame(width: 264)

            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(SettingsMacPage.sandboxes.title)
                        .font(.orbitSettingsTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(SettingsMacPage.sandboxes.subtitle)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, OrbitTokens.Space.paneGutter + 16)
                .padding(.top, 16)
                .padding(.bottom, 6)

                SettingsMacSandboxesPage(initialHistoryOpen: historyOpen, initialNow: now)
            }
            .frame(maxWidth: 860)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(OrbitTokens.Palette.bgBase)
            .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
            )
            .padding(OrbitTokens.Space.panelGap)
        }
        .background(OrbitTokens.Palette.canvas)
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

    func testCaptureMacSettingsSandboxesLightDarkAndHistory() throws {
        let (app, now) = try makeFixture()
        try capture(
            "macos-settings-sandboxes-light",
            size: NSSize(width: 1200, height: 1060),
            scheme: .light,
            shellFrame(app: app, historyOpen: false, now: now)
        )
        try capture(
            "macos-settings-sandboxes-dark",
            size: NSSize(width: 1200, height: 1060),
            scheme: .dark,
            shellFrame(app: app, historyOpen: false, now: now)
        )
        try capture(
            "macos-settings-sandboxes-history-light",
            size: NSSize(width: 1200, height: 1520),
            scheme: .light,
            shellFrame(app: app, historyOpen: true, now: now)
        )
    }
}
