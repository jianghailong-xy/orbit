import OrbitKit
import SwiftUI
import XCTest
@testable import OrbitApp

private final class WorkspaceShotsProtocol: URLProtocol, @unchecked Sendable {
    static let workspace = """
    {"id":"ws","name":"orbit-ws01","source":"GITHUB","repoUrl":"https://github.com/jianghaiLong-xy/orbit",
     "sessionCount":26,"enableWorktree":true,"landing":{"mode":"PUSH_AS_ME","pushAsMe":{"available":true}},
     "recommendedMachineId":"m1","machines":[
       {"id":"m1","runnerId":"cloud","schedulingMode":"AUTO","cloneState":"READY","workDir":"/home/orbit/orbit",
        "runner":{"id":"cloud","name":"Orbit Cloud","online":true,"capabilities":["os:linux","provider:claude","provider:codex"]}},
       {"id":"m2","runnerId":"mini","schedulingMode":"AUTO","cloneState":"READY","workDir":"/Users/long/orbit",
        "runner":{"id":"mini","name":"long's Mac mini","online":true,"capabilities":["os:darwin","provider:claude","provider:codex"]}}
     ]}
    """

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        let body: String
        switch url.path {
        case "/api/agents": body = "[\(Self.workspace)]"
        case "/api/agents/ws": body = Self.workspace
        default: body = "[]"
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                                            headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor
final class WorkspaceSettingsShotsTests: XCTestCase {
    func testWorkspaceSettings() async throws {
        guard let output = ProcessInfo.processInfo.environment["WORKSPACE_SHOTS_DIR"] else {
            throw XCTSkip("Set WORKSPACE_SHOTS_DIR to capture workspace settings.")
        }
        let dir = URL(fileURLWithPath: output)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WorkspaceShotsProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: config))
        let app = AppModel()
        app.seedLaunchSnapshotForTesting(api: api, store: LaunchSnapshotStore(file: dir.appendingPathComponent("launch.json")))
        let agents = try XCTUnwrap(app.agents)
        await agents.load()
        XCTAssertEqual(agents.agent("ws")?.machines?.count, 2)
        _ = NSApplication.shared
        for scheme in [ColorScheme.light, .dark] {
            let view = SettingsMacWorkspacePage(workspaceID: "ws")
                .background(OrbitTokens.Palette.canvas)
                .environment(app)
                .environment(\.colorScheme, scheme)
            let host = NSHostingView(rootView: view)
            let window = NSWindow(contentRect: NSRect(x: -4000, y: 0, width: 920, height: 1800),
                                  styleMask: .borderless, backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.orderFrontRegardless()
            defer { window.orderOut(nil) }
            try await Task.sleep(for: .milliseconds(600))
            host.layoutSubtreeIfNeeded()
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try png.write(to: dir.appendingPathComponent("workspace-mac-\(scheme).png"))
        }
    }
}
