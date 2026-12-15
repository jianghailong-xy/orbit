#if os(iOS)
import SwiftUI
import UIKit
import XCTest
import OrbitKit
@testable import Orbit

/// Answers the session detail and the diff behind Worktree changes: three commits and uncommitted work. Every other
/// request is a 404.
private final class ColumnsURLProtocol: URLProtocol, @unchecked Sendable {
    static let detail = #"{"id": "S1", "status": "COMPLETED", "branch": "orbit/fix-login-redirect-3fa2", "baseSha": "ee43ffaaaaaaaaaa", "worktreeDirty": true, "changedFiles": [{"path": "src/web/src/auth/LoginPage.tsx", "additions": 12, "deletions": 4, "status": "M"}, {"path": "src/web/src/auth/redirect.ts", "additions": 6, "deletions": 2, "status": "M"}, {"path": "src/web/src/auth/oauth.ts", "additions": 9, "deletions": 2, "status": "M"}, {"path": "src/web/src/auth/redirect.test.ts", "additions": 41, "deletions": 0, "status": "A"}], "branchCommits": [{"sha": "a41c9e2aaaaaaaaa", "subject": "Redirect after sign-in to the page that was asked for", "committedAt": "2026-12-15T16:00:00Z", "body": "Sign-in always landed on the home page, so a shared link to a task lost its target. Read next= and send the person back to it.", "files": [{"path": "src/web/src/auth/LoginPage.tsx", "additions": 12, "deletions": 4}, {"path": "src/web/src/auth/redirect.ts", "additions": 6, "deletions": 2}]}, {"sha": "77d01b3bbbbbbbbb", "subject": "Keep the next= param through the OAuth round trip", "committedAt": "2026-12-15T15:40:00Z", "files": [{"path": "src/web/src/auth/oauth.ts", "additions": 9, "deletions": 2}]}, {"sha": "0c9f5aaccccccccc", "subject": "Test the redirect loop", "committedAt": "2026-12-15T15:00:00Z", "files": [{"path": "src/web/src/auth/redirect.test.ts", "additions": 41, "deletions": 0}]}]}"#
    static let diff = #"{"patches": [{"path": "src/web/src/auth/LoginPage.tsx", "patch": "diff --git a/src/web/src/auth/LoginPage.tsx b/src/web/src/auth/LoginPage.tsx\n--- a/src/web/src/auth/LoginPage.tsx\n+++ b/src/web/src/auth/LoginPage.tsx\n@@ -38,9 +38,17 @@ export function LoginPage({ session, workspace }: LoginPageProps) {\n   const params = useSearchParams();\n   useEffect(() => {\n-    navigate('/');\n+    const next = safeNext(params.get('next') ?? defaultLandingFor(session.user, workspace.lastOpenedPath, { fallback: '/' }));\n+    if (next.crossesOrigin) return navigate('/', { replace: true });\n+    navigate(next.path, { replace: true });\n   }, [session]);\n", "truncated": false}, {"path": "src/web/src/auth/redirect.ts", "patch": "diff --git a/src/web/src/auth/redirect.ts b/src/web/src/auth/redirect.ts\n--- a/src/web/src/auth/redirect.ts\n+++ b/src/web/src/auth/redirect.ts\n@@ -1,4 +1,8 @@\n-export const home = '/';\n+export function safeNext(next: string) {\n+  const url = new URL(next, location.origin);\n+  return { path: url.pathname + url.search, crossesOrigin: url.origin !== location.origin };\n+}\n", "truncated": false}]}"#

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url!.path
        let body = path.hasSuffix("/sessions/S1") ? Self.detail : path.hasSuffix("/diff") ? Self.diff : nil
        let response = HTTPURLResponse(url: request.url!, statusCode: body == nil ? 404 : 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((body ?? #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// Worktree changes as the iPad shows it at regular width (`WorktreeChangesColumns`, board
/// docs/mocks/ipad-worktree-changes), landscape and portrait, and the phone's sheet (`DiffSheet` at compact width),
/// light and dark. Each picture is an attachment, and a PNG in `WORKTREE_COLUMNS_SHOTS_DIR` when set.
@MainActor
final class WorktreeChangesColumnsShotsTests: XCTestCase {
    private func console() -> ConsoleModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ColumnsURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(sessionID: "S1", baseURL: baseURL, tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                            session: URLSession(configuration: configuration))
    }

    func testWorktreeChanges() throws {
        // Use the Simulator's scene when it can turn. Windowed iPadOS modes can refuse rotation,
        // so use an explicitly sized window in that case, as for the compact phone sheet.
        let cases: [(name: String, orientation: UIInterfaceOrientationMask?)] = [
            ("ipad-landscape", .landscapeRight),
            ("ipad-portrait", .portrait),
            ("phone-sheet", nil),
        ]
        let phone = CGSize(width: 402, height: 874)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "The columns are an iPad layout.")
        for style in [UIUserInterfaceStyle.dark, .light] {
            for shot in cases {
                let console = console()
                Task { await console.worktree.loadDetail() }
                for _ in 0..<50 where console.worktree.detail == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
                XCTAssertEqual(console.worktree.detail?.branchCommits?.count, 3, shot.name)

                let window: UIWindow
                let host: UIHostingController<AnyView>
                var rotatedSize: CGSize?
                if let orientation = shot.orientation {
                    scene.requestGeometryUpdate(.iOS(interfaceOrientations: orientation))
                    RunLoop.main.run(until: Date().addingTimeInterval(1.5))
                    let bounds = scene.coordinateSpace.bounds
                    let portrait = orientation == .portrait
                    host = UIHostingController(rootView: AnyView(DiffSheet(console: console).environment(AppModel())))
                    window = UIWindow(windowScene: scene)
                    if portrait != (bounds.width < bounds.height) {
                        rotatedSize = CGSize(width: bounds.height, height: bounds.width)
                    }
                    XCTAssertTrue(WorktreeChangesColumns.fillsScreen(.regular))
                } else {
                    host = UIHostingController(rootView: AnyView(DiffSheet(console: console).environment(AppModel())
                        .frame(width: phone.width, height: phone.height)))
                    host.traitOverrides.horizontalSizeClass = .compact
                    window = UIWindow(frame: CGRect(origin: .zero, size: phone))
                    XCTAssertFalse(WorktreeChangesColumns.fillsScreen(.compact))
                }
                host.overrideUserInterfaceStyle = style
                window.overrideUserInterfaceStyle = style
                if let rotatedSize {
                    let container = UIViewController()
                    window.rootViewController = container
                    window.isHidden = false
                    container.addChild(host)
                    host.view.bounds = CGRect(origin: .zero, size: rotatedSize)
                    host.view.center = CGPoint(x: window.bounds.midX, y: window.bounds.midY)
                    host.view.transform = CGAffineTransform(rotationAngle: .pi / 2)
                    container.view.addSubview(host.view)
                    host.didMove(toParent: container)
                } else {
                    window.rootViewController = host
                    window.isHidden = false
                    host.view.frame = window.bounds
                }
                host.view.layoutIfNeeded()
                RunLoop.main.run(until: Date().addingTimeInterval(2.0))
                let size = shot.orientation == nil ? phone : (rotatedSize ?? window.bounds.size)
                if let orientation = shot.orientation {
                    XCTAssertEqual(size.width < size.height, orientation == .portrait, shot.name)
                }
                let image = UIGraphicsImageRenderer(size: size).image { _ in
                    XCTAssertTrue(host.view.drawHierarchy(in: CGRect(origin: .zero, size: size), afterScreenUpdates: true), shot.name)
                }
                let name = "\(shot.name)-\(style == .dark ? "dark" : "light")"
                let attachment = XCTAttachment(image: image)
                attachment.name = name
                attachment.lifetime = .keepAlways
                add(attachment)
                if let dir = ProcessInfo.processInfo.environment["WORKTREE_COLUMNS_SHOTS_DIR"], let png = image.pngData() {
                    try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
                }
                window.isHidden = true
            }
        }
    }
}
#endif
