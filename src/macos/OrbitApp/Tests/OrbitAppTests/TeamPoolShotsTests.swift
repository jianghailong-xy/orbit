#if os(iOS)
import SwiftUI
import XCTest
import OrbitKit
@testable import Orbit

/// A team's Codex pool (docs/mocks/team-accounts, board 10) as its admin and as a member read it, drawn by the production page
/// from a pool alone. Each picture is an attachment, and a PNG in `TEAM_POOL_SHOTS_DIR` when set. The Mac has no page for one
/// pool, so this is the iOS bundle's alone.
@MainActor
final class TeamPoolShotsTests: XCTestCase {
    private func page(_ role: SharedPoolRole) throws -> CodexPoolPage {
        let admin = role == .admin
        let pool = SharedPool(
            id: "P1", slug: "acme-codex", label: "Acme Codex", team: true,
            logins: [CodexLogin(state: "ACTIVE", email: "lin@acme.dev", plan: "plus", fingerprint: "…016a", userId: "lin")],
            viewerRole: role,
            people: [SharedPoolPerson(userId: "ada", name: "Ada", role: .admin, you: admin, keys: 1),
                     SharedPoolPerson(userId: "lin", name: "Lin", you: !admin)],
            keys: [SharedPoolKey(id: "K1", label: "acme-org", fingerprint: "sk-…AB12",
                                 contributor: PoolKeyContributor(userId: "ada", name: "Ada", you: admin), next: true)])
        return try XCTUnwrap(CodexPoolPage(own: nil, access: pool, teamName: "Acme"))
    }

    func testThePageAsAdminAndAsMember() throws {
        let login = CodexPoolActions(start: { throw CancellationError() }, poll: { throw CancellationError() },
                                     cancel: {}, signOut: { _ in nil }, refresh: {})
        let access = PoolAccessActions(addKey: { _ in .refused("") }, replaceKey: { _, _ in .refused("") },
                                       removeKey: { _ in nil }, switchKey: { _, _ in nil }, setRules: { _ in nil },
                                       share: { _, _ in "" }, keepToSelf: { nil }, setRole: { _, _ in nil },
                                       removePerson: { _ in nil })
        for role in [SharedPoolRole.admin, .member] {
            let page = try page(role)
            for scheme in [ColorScheme.light, .dark] {
                try shoot("team-pool-\(role == .admin ? "admin" : "member")-\(scheme == .dark ? "dark" : "light")", scheme,
                          NavigationStack {
                              CodexPoolPageView(page: page, accountActions: login, accessActions: access, exit: { nil },
                                                pause: { _, _ in nil })
                          })
            }
        }
    }

    private func shoot<V: View>(_ name: String, _ scheme: ColorScheme, _ view: V) throws {
        let size = CGSize(width: UIScreen.main.bounds.width, height: 1500)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        let png = UIGraphicsImageRenderer(size: size).pngData { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        XCTAssertGreaterThan(png.count, 10_000, "\(name) looks empty")
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let dir = ProcessInfo.processInfo.environment["TEAM_POOL_SHOTS_DIR"], !dir.isEmpty else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
}
#endif
