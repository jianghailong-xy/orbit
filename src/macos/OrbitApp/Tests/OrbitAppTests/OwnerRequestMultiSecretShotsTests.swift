import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// A SECRET request asking for two keys (docs/mocks/owner-request-multi-secret/board.html), drawn by the
/// production `OwnerRequestCard` and `OwnerRequestResolvedLine` in the board's states: empty, one typed and
/// one saved (Provide enabled), on its way to an offline runner, one key failed, and delivered. macOS PNGs
/// land in `src/macos/build/evidence/owner-request-multi-secret/` (gitignored); iOS frames ride the result
/// bundle as attachments, as `ScheduledRunCardShotsTests` keeps its own.
@MainActor
final class OwnerRequestMultiSecretShotsTests: XCTestCase {

    private static let keys = [
        OwnerRequestSecretKey(name: "Access key ID", envVar: "R2_ACCESS_KEY_ID"),
        OwnerRequestSecretKey(name: "Secret access key", envVar: "R2_SECRET_ACCESS_KEY"),
    ]
    private static let saved = [
        AccountSecret(id: "a1", label: "r2-backup-id"),
        AccountSecret(id: "a2", label: "r2-backup-secret"),
        AccountSecret(id: "a3", label: "openai"),
    ]

    private static func request(state: OwnerRequestState = .pending, grant: OwnerRequestSecretGrant? = nil) -> OwnerRequest {
        let asked = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-120))
        return OwnerRequest(
            id: "0195f3a2-0000-7000-8000-0000000000f2", kind: .secret, state: state,
            title: "Cloudflare R2 keys for the backup bucket",
            why: "The nightly backup uploads to R2. I need the access key ID and its secret to run `rclone sync` against `orbit-backups`.",
            ifUnanswered: "tonight’s backup is skipped.",
            secretSpec: OwnerRequestSecretSpec(name: "Access key ID", runnerId: "r-hpc", envVar: "R2_ACCESS_KEY_ID"),
            secretSpecs: keys, secretScope: "TASK", secretGrant: grant,
            expiresAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3 * 86_400)),
            askedBySessionId: "0195f3a2-0000-7000-8000-0000000000aa",
            resolvedAt: state == .done ? asked : nil, resolvedByUserId: state == .done ? "me" : nil,
            createdAt: asked)
    }

    private static func grant(_ state: OwnerRequestSecretGrant.State, online: Bool = true, endReason: String? = nil,
                              note: String? = nil, failedKey: String? = nil) -> OwnerRequestSecretGrant {
        OwnerRequestSecretGrant(state: state, endReason: endReason,
                                expiresAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(7 * 86_400)),
                                deliveredAt: state == .active ? ISO8601DateFormatter().string(from: Date()) : nil,
                                removalNote: note, runnerOnline: online, keyCount: 2, failedKey: failedKey)
    }

    private func model() -> OwnerRequestsModel {
        let model = OwnerRequestsModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        model.runnerName = { _ in "HPC" }
        model.seed(open: [], all: [], saved: Self.saved)
        return model
    }

    private func states(_ model: OwnerRequestsModel) -> [(label: String, view: AnyView)] {
        var typed = OwnerRequests.SecretDraft(name: "Access key ID")
        typed.value = "AKIA-shot-not-a-key"
        var saved = OwnerRequests.SecretDraft(name: "Secret access key")
        saved.savedID = "a2"
        return [
            ("3 · empty: Provide disabled", AnyView(OwnerRequestCard(model: model, request: Self.request()))),
            ("4 · both filled, one from a saved secret", AnyView(OwnerRequestCard(model: model, request: Self.request(),
                                                                                  keyDrafts: [typed, saved]))),
            ("5 · on its way to an offline runner", AnyView(OwnerRequestCard(model: model, request: Self.request(
                grant: Self.grant(.pendingDelivery, online: false))))),
            ("6a · one key failed, the other being removed", AnyView(OwnerRequestCard(model: model, request: Self.request(
                grant: Self.grant(.removing, endReason: "DELIVERY_FAILED", note: "The runner could not hold the key.",
                                  failedKey: "R2_SECRET_ACCESS_KEY"))))),
            ("6 · one key failed: neither delivered", AnyView(OwnerRequestCard(model: model, request: Self.request(
                grant: Self.grant(.removed, endReason: "DELIVERY_FAILED", note: "The runner could not hold the key.",
                                  failedKey: "R2_SECRET_ACCESS_KEY"))))),
            ("7 · delivered", AnyView(OwnerRequestResolvedLine(model: model, request: Self.request(
                state: .done, grant: Self.grant(.active))))),
        ]
    }

    private func panel(_ items: [(label: String, view: AnyView)], app: AppModel) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                Text(item.label).font(.caption).foregroundStyle(.secondary)
                item.view
            }
        }
        .environment(app)
    }

    #if os(iOS)
    private func shoot<V: View>(_ name: String, _ content: V, scheme: ColorScheme, width: CGFloat) {
        // Each card at its own height: a bounded proposal truncates text the app (in a scroll view) wraps.
        let host = UIHostingController(rootView:
            content
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
                .frame(width: width, alignment: .leading)
                .background(scheme == .dark ? Color.black : Color(white: 0.95))
                .environment(\.colorScheme, scheme))
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        XCTAssertLessThan(size.height * 3, 8192, "\(name) is taller than a texture can hold")
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        window.isHidden = true
    }
    #endif

    func testTheBoardsStatesLightAndDark() throws {
        let model = model()
        let app = AppModel()
        let all = states(model)
        for scheme in [ColorScheme.light, .dark] {
            let name = scheme == .dark ? "dark" : "light"
            #if os(iOS)
            let width = UIScreen.main.bounds.width
            // One image would pass the texture ceiling: the input states, then the rest.
            shoot("owner-request-multi-secret-a-" + name, panel(Array(all.prefix(2)), app: app), scheme: scheme, width: width)
            shoot("owner-request-multi-secret-b-" + name, panel(Array(all.dropFirst(2)), app: app), scheme: scheme, width: width)
            #else
            let width: CGFloat = 640
            let root = panel(all, app: app)
                .padding(16)
                .frame(width: width, alignment: .leading)
                .background(Color(nsColor: .windowBackgroundColor))
                .environment(\.colorScheme, scheme)
            let host = NSHostingView(rootView: root)
            host.frame.size = host.fittingSize
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.orderFrontRegardless()
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            host.layoutSubtreeIfNeeded()
            let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: bitmap)
            var repo = URL(fileURLWithPath: #filePath)
            for _ in 0..<5 { repo.deleteLastPathComponent() }
            let out = repo.appendingPathComponent("macos/build/evidence/owner-request-multi-secret")
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: out.appendingPathComponent("mac-" + name + ".png"))
            XCTAssertGreaterThan(png.count, 1_000, "the \(name) frame looks empty")
            window.orderOut(nil)
            #endif
        }
    }
}
