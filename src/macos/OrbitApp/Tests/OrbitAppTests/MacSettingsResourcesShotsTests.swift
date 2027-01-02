#if os(macOS)
import AppKit
import Network
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the macOS Account Menu (`Resources` cascade) and all macOS `Settings → Resources` parity pages
/// (`Apps` + docked `MacAppPanel`, `Billing`, and `Sandboxes` with `MacBillingNoticeView` + `Active previews`)
/// in Simplified Chinese (`zh-Hans`) inside an off-screen `NSWindow` + `NSHostingView` at 2x Retina scale.
@MainActor
final class MacSettingsResourcesShotsTests: XCTestCase {

    private final class LoopbackStub: @unchecked Sendable {
        private let listener: NWListener
        private let queue = DispatchQueue(label: "macos-resources-shots-stub")

        init() throws {
            listener = try NWListener(using: .tcp, on: .any)
        }

        func start() async throws -> URL {
            listener.newConnectionHandler = { [weak self] conn in
                self?.handle(conn)
            }
            return try await withCheckedThrowingContinuation { cont in
                final class Gate: @unchecked Sendable { var done = false }
                let gate = Gate()
                listener.stateUpdateHandler = { [weak self] state in
                    guard let self, !gate.done else { return }
                    switch state {
                    case .ready:
                        if let port = self.listener.port?.rawValue {
                            gate.done = true
                            cont.resume(returning: URL(string: "http://127.0.0.1:\(port)")!)
                        }
                    case .failed(let err):
                        gate.done = true
                        cont.resume(throwing: err)
                    default:
                        break
                    }
                }
                listener.start(queue: queue)
            }
        }

        func stop() {
            listener.cancel()
        }

        private func handle(_ conn: NWConnection) {
            conn.start(queue: queue)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, _, _ in
                guard let self, let data, let head = String(data: data, encoding: .utf8) else {
                    conn.cancel()
                    return
                }
                let firstLine = head.split(separator: "\r\n").first.map(String.init) ?? ""
                let path = firstLine.split(separator: " ").dropFirst().first.map(String.init) ?? "/"

                let body: String
                if path.hasPrefix("/api/auth/capabilities") {
                    body = #"{"documents":true}"#
                } else if path.contains("/api/services/") && path.contains("/logs") {
                    body = #"{"data":"2026-12-24T11:58:02Z  [web] listening on 0.0.0.0:3000\n2026-12-24T11:58:44Z  [web] POST /github/webhook 202 (14ms) token=••••••\n2026-12-24T11:59:00Z  [web] GET /health 200 (1ms)"}"#
                } else if path.hasPrefix("/api/drive/syncs") {
                    body = #"{"syncs":[]}"#
                } else if path.hasPrefix("/api/runners") || path.hasPrefix("/api/agents") || path.hasPrefix("/api/accounts") || path.hasPrefix("/api/providers") {
                    body = "[]"
                } else {
                    body = "{}"
                }
                self.replyJSON(conn, body: body)
            }
        }

        private func replyJSON(_ conn: NWConnection, body: String) {
            let bytes = Data(body.utf8)
            let header = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(bytes.count)\r\nConnection: close\r\n\r\n"
            var packet = Data(header.utf8)
            packet.append(bytes)
            conn.send(content: packet, completion: .contentProcessed { _ in conn.cancel() })
        }
    }

    private var outputDir: URL {
        if let env = ProcessInfo.processInfo.environment["RESOURCES_SHOTS_DIR"], !env.isEmpty {
            let url = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/macos-settings-resources")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/macos-settings-resources")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func makeFixture(stubURL: URL) async throws -> (app: AppModel, now: Date) {
        let app = AppModel()
        app.configureForShots(stubURL)

        let userJSON = #"""
        {
          "id": "u1",
          "email": "jianghailong.rd@gmail.com",
          "name": "jianghailong.rd",
          "role": "ADMIN",
          "sandboxesAvailable": true,
          "previewsAvailable": true,
          "servicesAvailable": true,
          "billingAvailable": true,
          "preferences": {
            "uiLanguage": "zh-Hans",
            "sandboxesEnabled": true,
            "previewsEnabled": true,
            "servicesEnabled": true
          }
        }
        """#
        app.user = try JSONDecoder().decode(User.self, from: Data(userJSON.utf8))
        app.signedIn = true
        await app.drive?.loadCapabilities()
        app.selectedSection = .settings

        let now = try XCTUnwrap(RelativeTime.parse("2026-12-24T12:00:00Z"))
        let tokens = InMemoryTokenStore()

        // 1. Billing store (Pro CNY with low cloud-time warning + balance history)
        let billingViewJSON = #"""
        {
          "plan": "PRO",
          "seats": null,
          "nextSeats": null,
          "renews": true,
          "period": {
            "startsAt": "2026-12-01T00:00:00.000Z",
            "endsAt": "2027-01-01T00:00:00.000Z",
            "includedCoreHours": 100
          },
          "usedCoreHours": 130,
          "extraCoreHours": 30,
          "unchargedCoreHours": 0,
          "limit": {
            "state": "LOW",
            "minutes": 45,
            "reason": "BALANCE",
            "remedy": "BALANCE"
          },
          "held": [
            { "reason": "BALANCE", "sandboxes": 1 }
          ],
          "runningKinds": ["SANDBOX", "SERVICE"],
          "money": {
            "currency": "CNY",
            "planPrice": 99,
            "coreHourPrice": 0.2,
            "extraCost": 6,
            "available": 18.4,
            "spendCap": 100
          }
        }
        """#
        let billingEntriesJSON = #"""
        [
          {
            "id": "e1",
            "kind": "CHARGE",
            "at": "2026-12-23T23:59:59.000Z",
            "currency": "CNY",
            "amount": -3.6,
            "coreHours": 18,
            "reason": null
          },
          {
            "id": "e2",
            "kind": "CHARGE",
            "at": "2026-12-22T23:59:59.000Z",
            "currency": "CNY",
            "amount": -2.4,
            "coreHours": 12,
            "reason": null
          },
          {
            "id": "e3",
            "kind": "GRANT",
            "at": "2026-12-01T08:00:00.000Z",
            "currency": "CNY",
            "amount": 24.4,
            "coreHours": null,
            "reason": "月度赠送额度"
          }
        ]
        """#
        let billingView = try JSONDecoder().decode(AccountBillingView.self, from: Data(billingViewJSON.utf8))
        let billingEntries = try JSONDecoder().decode([BillingEntryView].self, from: Data(billingEntriesJSON.utf8))
        let billingStore = BillingModel(baseURL: stubURL, tokenStore: tokens)
        billingStore.seedForTests(view: billingView, entries: billingEntries)
        app.installBillingForTests(billingStore)

        // 2. Services (Apps) store
        let servicesJSON = #"""
        [
          {
            "id": "svc-healthy-1",
            "name": "webhook-relay",
            "purpose": "接收 GitHub Webhook 并转发构建事件",
            "state": "RUNNING",
            "components": [
              {
                "name": "web",
                "preset": null,
                "hasUrl": true,
                "sourceKind": "SANDBOX",
                "imageRef": null,
                "port": 3000,
                "environment": {
                  "NODE_ENV": "production",
                  "LOG_LEVEL": "info"
                },
                "secrets": [
                  { "name": "API_TOKEN", "required": false, "set": true },
                  { "name": "WEBHOOK_SECRET", "required": true, "set": true }
                ],
                "setByOrbit": ["PORT"],
                "notKept": [],
                "health": "HEALTHY",
                "healthDetail": null
              }
            ],
            "url": "https://webhook-relay--owner.orbitd.app",
            "port": 3000,
            "visibility": "public",
            "publicUntil": "2026-12-31T00:00:00.000Z",
            "publicUntilTurnedOff": false,
            "publicBlocked": false,
            "pendingPublicApproval": false,
            "backup": {
              "state": "OK",
              "lastGoodAt": "2026-12-24T11:20:00.000Z",
              "lastFailure": null,
              "database": null,
              "restore": null,
              "restoreTest": null
            },
            "cpuMillis": 1000,
            "memoryMiB": 2048,
            "diskGiB": 8,
            "disk": {
              "totalBytes": 8589934592,
              "usedBytes": 2415919104,
              "freeBytes": 6174015488,
              "low": false,
              "largestFolder": "uploads",
              "measuredAt": "2026-12-24T11:58:00.000Z"
            },
            "secrets": [
              { "component": "web", "name": "API_TOKEN", "set": true },
              { "component": "web", "name": "WEBHOOK_SECRET", "set": true }
            ],
            "folders": [
              {
                "name": "uploads",
                "path": "/app/uploads",
                "mounted": true,
                "component": "web",
                "fromImage": false,
                "usedBytes": 1932735283
              }
            ],
            "previousRelease": {
              "sequence": 3,
              "liveAt": "2026-12-23T00:00:00.000Z",
              "changed": ["web"]
            },
            "currentRelease": {
              "sequence": 4,
              "liveAt": "2026-12-24T09:00:00.000Z",
              "changed": ["web"]
            },
            "lastDeployFailure": null,
            "pendingChanges": [],
            "nextRelease": null,
            "crashCount": 0,
            "health": "HEALTHY",
            "recovering": false,
            "canRestore": true,
            "createdBySessionId": "sess-1",
            "runStartedAt": "2026-12-23T00:00:00.000Z",
            "lastHealthyAt": "2026-12-24T11:59:00.000Z",
            "createdAt": "2026-12-23T00:00:00.000Z",
            "updatedAt": "2026-12-24T11:59:00.000Z"
          },
          {
            "id": "svc-stopped-2",
            "name": "invoice-worker",
            "purpose": "账单异步导出与归档服务",
            "state": "STOPPED",
            "components": [
              {
                "name": "web",
                "preset": null,
                "hasUrl": true,
                "sourceKind": "IMAGE",
                "imageRef": "ghcr.io/orbit/invoice:1.4",
                "port": 8080,
                "environment": {},
                "secrets": [],
                "setByOrbit": [],
                "notKept": [],
                "health": null,
                "healthDetail": null
              }
            ],
            "url": "https://invoice-worker--owner.orbitd.app",
            "port": 8080,
            "visibility": "owner",
            "publicUntil": null,
            "publicUntilTurnedOff": false,
            "publicBlocked": false,
            "pendingPublicApproval": false,
            "backup": {
              "state": "OK",
              "lastGoodAt": "2026-12-23T18:00:00.000Z",
              "lastFailure": null,
              "database": null,
              "restore": null,
              "restoreTest": null
            },
            "cpuMillis": 500,
            "memoryMiB": 1024,
            "diskGiB": 4,
            "disk": null,
            "secrets": [],
            "folders": [],
            "currentRelease": {
              "sequence": 2,
              "liveAt": "2026-12-22T10:00:00.000Z",
              "changed": ["web"]
            },
            "pendingChanges": [],
            "crashCount": 0,
            "recovering": false,
            "canRestore": true,
            "stopReason": "OWNER",
            "stoppedAt": "2026-12-23T20:00:00.000Z",
            "createdAt": "2026-12-20T09:00:00.000Z",
            "updatedAt": "2026-12-23T20:00:00.000Z"
          }
        ]
        """#
        let serviceUsageJSON = #"""
        {
          "asOf": "2026-12-24T12:00:00.000Z",
          "months": [
            {
              "month": "2026-12",
              "coreHours": 21.8,
              "sandboxes": [],
              "services": [
                { "serviceId": "svc-healthy-1", "coreHours": 17.4 },
                { "serviceId": "svc-stopped-2", "coreHours": 4.4 }
              ],
              "days": [
                { "day": "2026-12-18", "coreHours": 2.4, "sandboxes": 0, "services": 1 },
                { "day": "2026-12-19", "coreHours": 3.1, "sandboxes": 0, "services": 2 },
                { "day": "2026-12-20", "coreHours": 2.8, "sandboxes": 0, "services": 2 },
                { "day": "2026-12-21", "coreHours": 4.2, "sandboxes": 0, "services": 2 },
                { "day": "2026-12-22", "coreHours": 3.5, "sandboxes": 0, "services": 2 },
                { "day": "2026-12-23", "coreHours": 3.4, "sandboxes": 0, "services": 2 },
                { "day": "2026-12-24", "coreHours": 2.4, "sandboxes": 0, "services": 1 }
              ]
            }
          ],
          "sandboxes": [],
          "services": [
            { "serviceId": "svc-healthy-1", "coreHours": 17.4 },
            { "serviceId": "svc-stopped-2", "coreHours": 4.4 }
          ],
          "days": []
        }
        """#
        let services = try JSONDecoder().decode([HostedService].self, from: Data(servicesJSON.utf8))
        let serviceUsage = try JSONDecoder().decode(SandboxUsage.self, from: Data(serviceUsageJSON.utf8))
        let servicesStore = ServicesModel(baseURL: stubURL, tokenStore: tokens)
        servicesStore.seedForTests(services: services, usage: serviceUsage)
        app.installServicesForTests(servicesStore)

        // 3. Sandboxes store (with active HTTPS previews + held sandbox)
        let gib: Double = 1_073_741_824
        let previewPrivate = SandboxPreview(
            id: "prev-1",
            sandboxId: "sb-web",
            url: "https://3000--sb-web--owner.orbitd.app",
            port: 3000,
            visibility: "owner",
            state: "LIVE",
            command: "npm run dev"
        )
        let previewPublic = SandboxPreview(
            id: "prev-2",
            sandboxId: "sb-web",
            url: "https://5173--sb-web--owner.orbitd.app",
            port: 5173,
            visibility: "public",
            state: "LIVE",
            publicUntil: "2026-12-25T12:00:00Z"
        )
        let runningWeb = AccountSandbox(
            id: "sb-web",
            kind: "LINUX",
            state: "RUNNING",
            purpose: "构建并预览 Web 资源设置页面",
            imageRef: "orbit-sandbox:node-22",
            cpuMillis: 2000,
            memoryMiB: 4096,
            diskGiB: 20,
            runsForSessionId: "sess-web",
            runsForSessionTitle: "macOS 资源页面与 Web 对齐",
            createdAt: "2026-12-24T09:10:00Z",
            stopsAt: "2026-12-24T15:00:00Z",
            diskUsedBytes: String(Int64(3.4 * gib)),
            runStartedAt: "2026-12-24T09:10:00Z",
            coreHours: 14.2,
            previews: [previewPrivate, previewPublic]
        )
        let heldSandbox = AccountSandbox(
            id: "sb-held",
            kind: "LINUX",
            state: "QUEUED",
            purpose: "执行全量 Postgres 回归测试套件",
            imageRef: "orbit-sandbox:ubuntu-24.04",
            cpuMillis: 2000,
            memoryMiB: 8192,
            diskGiB: 20,
            createdAt: "2026-12-24T11:40:00Z",
            queuePosition: 1,
            queuedAt: "2026-12-24T11:40:00Z",
            coreHours: 0,
            hold: "BALANCE"
        )
        let sbDays = [
            SandboxDayUsage(day: "2026-12-19", coreHours: 3.2, sandboxes: 2),
            SandboxDayUsage(day: "2026-12-20", coreHours: 1.8, sandboxes: 1),
            SandboxDayUsage(day: "2026-12-21", coreHours: 4.6, sandboxes: 3),
            SandboxDayUsage(day: "2026-12-22", coreHours: 2.9, sandboxes: 2),
            SandboxDayUsage(day: "2026-12-23", coreHours: 5.1, sandboxes: 3),
            SandboxDayUsage(day: "2026-12-24", coreHours: 4.2, sandboxes: 2),
        ]
        let sbUsage = SandboxUsage(
            asOf: "2026-12-24T12:00:00Z",
            months: [
                SandboxMonthUsage(
                    month: "2026-12",
                    coreHours: 21.8,
                    sandboxes: [SandboxShare(sandboxId: runningWeb.id, coreHours: 14.2)],
                    days: sbDays
                )
            ],
            sandboxes: [SandboxShare(sandboxId: runningWeb.id, coreHours: 14.2)],
            days: sbDays
        )
        let sbStore = SandboxesModel(baseURL: stubURL, tokenStore: tokens)
        sbStore.seedForTests(
            active: [runningWeb, heldSandbox],
            total: 2,
            history: [runningWeb, heldSandbox],
            nextCursor: nil,
            usage: sbUsage
        )
        app.installSandboxesForTests(sbStore)

        return (app, now)
    }

    private func capture<V: View>(_ name: String, size: NSSize, scheme: ColorScheme = .light, _ view: V) async throws {
        _ = NSApplication.shared
        let root = view
            .environment(\.l10n, OrbitL10n(.zhHans))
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

        try await Task.sleep(nanoseconds: 350_000_000)
        RunLoop.main.run(until: Date().addingTimeInterval(0.20))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()
        try await Task.sleep(nanoseconds: 200_000_000)
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()

        let scale = 2
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(size.width) * scale,
            pixelsHigh: Int(size.height) * scale,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        rep.size = size
        hosting.cacheDisplay(in: hosting.bounds, to: rep)

        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        let url = outputDir.appendingPathComponent("\(name).png")
        try png.write(to: url)
        XCTAssertGreaterThan(png.count, 5_000, "\(name).png looks empty")
        window.orderOut(nil)
    }

    private func settingsShell(
        app: AppModel,
        page: SettingsMacPage,
        selectedServiceID: String? = nil,
        sandboxesNow: Date? = nil
    ) -> some View {
        let l10n = OrbitL10n(.zhHans)
        let nav = SettingsMacNav()
        nav.page = page
        nav.selectedServiceID = selectedServiceID
        let openService = app.services?.service(id: selectedServiceID)

        return HStack(spacing: 0) {
            SettingsMacSidebar(nav: nav)
                .frame(width: 256)

            HStack(spacing: OrbitTokens.Space.panelGap) {
                ScrollView {
                    if page == .sandboxes, let sandboxesNow {
                        VStack(alignment: .leading, spacing: 0) {
                            SettingsMacHead(
                                title: page.title(l10n: l10n),
                                subtitle: page.subtitle(l10n: l10n)
                            )
                            SettingsMacSandboxesPage(initialHistoryOpen: false, initialNow: sandboxesNow)
                        }
                        .frame(maxWidth: SettingsMacColumn.width)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 20)
                    } else {
                        SettingsMacContent(nav: nav)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(OrbitTokens.Palette.bgBase)
                .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                        .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                )

                if let openService {
                    MacAppPanel(service: openService, onClose: { nav.selectedServiceID = nil })
                        .frame(width: 470)
                        .frame(maxHeight: .infinity)
                        .background(OrbitTokens.Palette.bgBase)
                        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                        )
                }
            }
            .padding(OrbitTokens.Space.panelGap)
        }
        .background(OrbitTokens.Palette.canvas)
        .environment(app)
    }

    func testCaptureMacResourcesMenuAndPagesZhHans() async throws {
        let stub = try LoopbackStub()
        defer { stub.stop() }
        let stubURL = try await stub.start()
        let (app, now) = try await makeFixture(stubURL: stubURL)
        let l10n = OrbitL10n(.zhHans)

        let resources = SettingsMacPage.resources(app)
        XCTAssertEqual(resources, [.storage, .sandboxes, .services, .billing])
        XCTAssertEqual(resources.map { $0.title(l10n: l10n) }, ["存储空间", "沙箱", "应用", "账单"])

        // 1. Account menu with `资源 >` cascade expanded showing 存储空间, 沙箱, 应用, 账单
        let accountEntries = normalizeOrbitMenuNodes([
            .section(header: nil, items: [
                .action(OrbitMenuAction(
                    "jianghailong.rd",
                    id: "profile",
                    boldTitle: true,
                    subtitle: "jianghailong.rd@gmail.com",
                    subtitleTone: .secondary,
                    icon: .avatar(photo: nil, name: "jianghailong.rd"),
                    minHeight: 64
                ) {}),
            ]),
            .section(header: nil, items: [
                .submenu(OrbitMenuSubmenu(
                    SettingsMacPage.appearance.title(l10n: l10n),
                    id: "appearance",
                    systemImage: "paintpalette",
                    trailing: .text("跟随系统", tone: .secondary)
                ) {}),
                .submenu(OrbitMenuSubmenu(
                    l10n.t(OrbitL10n.Settings.groupMachines),
                    id: "machines",
                    systemImage: "desktopcomputer",
                    trailing: .text("2 台在线", tone: .secondary)
                ) {}),
                .submenu(OrbitMenuSubmenu(
                    l10n.t(OrbitL10n.Settings.groupResources),
                    id: "resources",
                    systemImage: "cylinder.split.1x2"
                ) {}),
                .action(OrbitMenuAction(
                    AccountMenuLogic.helpCenterTitle(l10n: l10n),
                    id: "help",
                    systemImage: "questionmark.circle"
                ) {}),
                .action(OrbitMenuAction(
                    AppSection.settings.title(l10n: l10n),
                    id: "settings",
                    systemImage: "gearshape"
                ) {}),
            ]),
            .section(header: nil, items: [
                .action(OrbitMenuAction(
                    l10n.t(OrbitL10n.Auth.signOut),
                    id: "sign-out",
                    systemImage: "rectangle.portrait.and.arrow.right",
                    role: .destructive
                ) {}),
            ]),
        ])
        let resourceSubEntries = normalizeOrbitMenuNodes([
            .section(header: nil, items: resources.map { page in
                .action(OrbitMenuAction(
                    page.title(l10n: l10n),
                    id: "resources-\(page.rawValue)",
                    icon: .system(page.symbol, tone: .quiet),
                    iconInLabel: true
                ) {})
            }),
        ])
        let mainMenuState = MacOrbitMenuLevelState(entries: accountEntries)
        if let resEntry = accountEntries.first(where: {
            if case .submenu(_, let s) = $0 { return s.title == l10n.t(OrbitL10n.Settings.groupResources) }
            return false
        }) {
            mainMenuState.openSubmenuID = resEntry.id
        }
        let subMenuState = MacOrbitMenuLevelState(entries: resourceSubEntries)
        let menuScene = HStack(alignment: .top, spacing: -4) {
            MacOrbitMenuCard(
                state: mainMenuState,
                minWidth: 276,
                maxWidth: 276,
                cardWidth: 276,
                itemMinHeight: 44,
                onHoverItem: { _ in },
                onSelectAction: { _ in },
                onOpenSubmenu: { _, _ in },
                onHoverCard: { _ in }
            )
            MacOrbitMenuCard(
                state: subMenuState,
                minWidth: 210,
                maxWidth: 210,
                cardWidth: 210,
                itemMinHeight: 44,
                onHoverItem: { _ in },
                onSelectAction: { _ in },
                onOpenSubmenu: { _, _ in },
                onHoverCard: { _ in }
            )
            .padding(.top, 162)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(OrbitTokens.Palette.canvas)

        try await capture(
            "01-account-menu-resources-zh",
            size: NSSize(width: 548, height: 430),
            menuScene
        )

        // 2. Settings → 应用 (Apps) + docked right-hand 应用详情面板 (MacAppPanel)
        try await capture(
            "02-settings-apps-panel-zh",
            size: NSSize(width: 1460, height: 1120),
            settingsShell(app: app, page: .services, selectedServiceID: "svc-healthy-1")
        )

        // 3. Settings → 账单 (Billing)
        try await capture(
            "03-settings-billing-zh",
            size: NSSize(width: 1160, height: 960),
            settingsShell(app: app, page: .billing)
        )

        // 4. Settings → 沙箱 (Sandboxes with MacBillingNoticeView + 启用沙箱预览 + 当前预览)
        try await capture(
            "04-settings-sandboxes-zh",
            size: NSSize(width: 1160, height: 1180),
            settingsShell(app: app, page: .sandboxes, sandboxesNow: now)
        )
    }
}
#endif
