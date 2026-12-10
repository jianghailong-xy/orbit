import AppKit
import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

private final class LaunchSnapshotURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> Data)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let body = Self.handler?(request), let url = request.url else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// End-to-end macOS launch-snapshot verification against `AppModel`:
/// 1. `NSApplication.willTerminateNotification` persists `LaunchSnapshot` synchronously to disk.
/// 2. A fresh `AppModel` restores the account, workspaces, Open sessions, remembered workspace, and
///    provisional newest Open session straight from disk while `agents.loadState.hasLoaded` stays false.
/// 3. Once the live workspace fetch returns, `resolveDefaultLanding` keeps the provisional session when
///    the workspace still exists, switches workspace + session if it was deleted while away, and never
///    overrides a session the user picked before the network answered.
@MainActor
final class MacLaunchSnapshotTests: XCTestCase {
    private var tempDir: URL!
    private var savedInstance: Any?
    private var savedSignedIn: Any?
    private var savedLastAgent: Any?

    override func setUpWithError() throws {
        try super.setUpWithError()
        _ = NSApplication.shared
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacLaunchSnapshotTests-\(UUID().uuidString)", isDirectory: true)
        let defaults = UserDefaults.standard
        savedInstance = defaults.object(forKey: "orbit.instance")
        savedSignedIn = defaults.object(forKey: "orbit.wasSignedIn")
        savedLastAgent = defaults.object(forKey: "orbit.lastAgent")
        defaults.removeObject(forKey: "orbit.instance")
        defaults.removeObject(forKey: "orbit.wasSignedIn")
        defaults.removeObject(forKey: "orbit.lastAgent")
    }

    override func tearDownWithError() throws {
        LaunchSnapshotURLProtocol.handler = nil
        let defaults = UserDefaults.standard
        if let savedInstance { defaults.set(savedInstance, forKey: "orbit.instance") } else { defaults.removeObject(forKey: "orbit.instance") }
        if let savedSignedIn { defaults.set(savedSignedIn, forKey: "orbit.wasSignedIn") } else { defaults.removeObject(forKey: "orbit.wasSignedIn") }
        if let savedLastAgent { defaults.set(savedLastAgent, forKey: "orbit.lastAgent") } else { defaults.removeObject(forKey: "orbit.lastAgent") }
        try? FileManager.default.removeItem(at: tempDir)
        try super.tearDownWithError()
    }

    private var store: LaunchSnapshotStore {
        LaunchSnapshotStore(file: tempDir.appendingPathComponent("Launch/orbit.test.json"))
    }

    private func makeAPI(agentsJSON: String, runnersJSON: String, sessionsJSON: String) -> APIClient {
        LaunchSnapshotURLProtocol.handler = { request in
            switch request.url?.path {
            case "/api/agents":
                return Data(agentsJSON.utf8)
            case "/api/runners":
                return Data(runnersJSON.utf8)
            case "/api/sessions":
                return Data(sessionsJSON.utf8)
            case "/api/providers", "/api/providers/pools", "/api/providers/shared-pools":
                return Data("[]".utf8)
            default:
                return Data("{}".utf8)
            }
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [LaunchSnapshotURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    private var sampleUser: User {
        try! JSONDecoder().decode(User.self, from: Data(#"""
        {"id":"u1","email":"ada@example.com","name":"Ada","role":"OWNER","createdAt":"2026-01-01T00:00:00Z"}
        """#.utf8))
    }

    private let twoAgentsJSON = #"""
    [
      {"id":"a1","name":"orbit","position":0,"runnerId":"r1","enabled":true},
      {"id":"a2","name":"web","position":1,"runnerId":"r2","enabled":true}
    ]
    """#

    private let oneAgentJSON = #"""
    [
      {"id":"a1","name":"orbit","position":0,"runnerId":"r1","enabled":true}
    ]
    """#

    private let twoRunnersJSON = #"""
    [
      {"id":"r1","name":"mac-mini","displayName":"Mac mini","online":true,"status":"ONLINE"},
      {"id":"r2","name":"workstation","displayName":"Workstation","online":true,"status":"ONLINE"}
    ]
    """#

    private let sampleSessionsJSON = #"""
    [
      {"id":"s2","title":"Newest in web","status":"AWAITING_INPUT","lifecycleState":"OPEN","agentId":"a2","assignedRunnerId":"r2","updatedAt":"2026-12-09T06:00:00Z","lastTurnAt":"2026-12-09T06:00:00Z"},
      {"id":"s3","title":"Older in web","status":"SUCCEEDED","lifecycleState":"OPEN","agentId":"a2","assignedRunnerId":"r2","updatedAt":"2026-12-09T05:00:00Z","lastTurnAt":"2026-12-09T05:00:00Z"},
      {"id":"s1","title":"Newest in orbit","status":"RUNNING","lifecycleState":"OPEN","agentId":"a1","assignedRunnerId":"r1","updatedAt":"2026-12-09T05:30:00Z","lastTurnAt":"2026-12-09T05:30:00Z"}
    ]
    """#

    private func writeSnapshotViaRunOne() async throws {
        let api = makeAPI(agentsJSON: twoAgentsJSON, runnersJSON: twoRunnersJSON, sessionsJSON: sampleSessionsJSON)
        let firstRun = AppModel()
        firstRun.seedLaunchSnapshotForTesting(api: api, store: store, user: sampleUser)
        firstRun.bootstrap()
        await firstRun.loadAgentsThenLand()
        _ = await firstRun.loadSessions()
        // Remember workspace a2 so the next cold launch lands there.
        firstRun.selectedAgentID = "a2"
        XCTAssertEqual(firstRun.agents?.loadState.hasLoaded, true)
        XCTAssertEqual(firstRun.sessions.map(\.id), ["s2", "s3", "s1"])

        // Simulate ⌘Q while active: willTerminateNotification must persist synchronously.
        NotificationCenter.default.post(name: NSApplication.willTerminateNotification, object: NSApp)
        let persisted = try XCTUnwrap(store.load(), "willTerminateNotification should persist the launch snapshot")
        XCTAssertEqual(persisted.user?.email, "ada@example.com")
        XCTAssertEqual(persisted.agents.map(\.id), ["a1", "a2"])
        XCTAssertEqual(persisted.runnerOrder, ["r1", "r2"])
        XCTAssertEqual(persisted.runnerNames["r1"], "Mac mini")
        XCTAssertEqual(persisted.openSessions.map(\.id), ["s2", "s3", "s1"])
    }

    func testWillTerminatePersistsSnapshotAndColdLaunchRestoresAllThreePanes() async throws {
        try await writeSnapshotViaRunOne()

        // Cold launch with no live network calls completed yet.
        let offlineAPI = makeAPI(agentsJSON: twoAgentsJSON, runnersJSON: twoRunnersJSON, sessionsJSON: sampleSessionsJSON)
        let coldLaunch = AppModel()
        coldLaunch.seedLaunchSnapshotForTesting(api: offlineAPI, store: store)
        await coldLaunch.restoreLaunchSnapshotForTesting()

        XCTAssertEqual(coldLaunch.user?.email, "ada@example.com")
        XCTAssertEqual(coldLaunch.agents?.items.map(\.id), ["a1", "a2"])
        XCTAssertEqual(coldLaunch.agents?.loadState.hasLoaded, false,
                       "restoring a snapshot must leave loadState.hasLoaded false so collapsed-sidebar launch still fetches live data")
        XCTAssertEqual(coldLaunch.sessions.map(\.id), ["s2", "s3", "s1"])
        XCTAssertEqual(coldLaunch.selectedAgentID, "a2")
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s2",
                       "macOS cold launch should provisionally open the landed workspace's newest Open session")
    }

    func testLiveWorkspaceLoadKeepsProvisionalSessionWhenWorkspaceStillExists() async throws {
        try await writeSnapshotViaRunOne()

        let api = makeAPI(agentsJSON: twoAgentsJSON, runnersJSON: twoRunnersJSON, sessionsJSON: sampleSessionsJSON)
        let coldLaunch = AppModel()
        coldLaunch.seedLaunchSnapshotForTesting(api: api, store: store)
        await coldLaunch.restoreLaunchSnapshotForTesting()
        XCTAssertEqual(coldLaunch.selectedAgentID, "a2")
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s2")

        await coldLaunch.loadAgentsThenLand()

        XCTAssertEqual(coldLaunch.agents?.loadState.hasLoaded, true)
        XCTAssertEqual(coldLaunch.selectedAgentID, "a2")
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s2")
    }

    func testLiveWorkspaceLoadSwitchesWorkspaceAndSessionWhenSnapshotWorkspaceWasDeleted() async throws {
        try await writeSnapshotViaRunOne()

        // Server now lists only a1 (a2 was deleted while away).
        let api = makeAPI(agentsJSON: oneAgentJSON, runnersJSON: twoRunnersJSON, sessionsJSON: sampleSessionsJSON)
        let coldLaunch = AppModel()
        coldLaunch.seedLaunchSnapshotForTesting(api: api, store: store)
        await coldLaunch.restoreLaunchSnapshotForTesting()
        XCTAssertEqual(coldLaunch.selectedAgentID, "a2")
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s2")

        await coldLaunch.loadAgentsThenLand()

        XCTAssertEqual(coldLaunch.agents?.loadState.hasLoaded, true)
        XCTAssertEqual(coldLaunch.selectedAgentID, "a1",
                       "should leave the deleted provisional workspace for the first live workspace")
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s1",
                       "should replace the deleted workspace's provisional session with the new workspace's newest Open session")
    }

    func testLiveWorkspaceLoadKeepsUserPickedSessionOverProvisionalLanding() async throws {
        try await writeSnapshotViaRunOne()

        let api = makeAPI(agentsJSON: twoAgentsJSON, runnersJSON: twoRunnersJSON, sessionsJSON: sampleSessionsJSON)
        let coldLaunch = AppModel()
        coldLaunch.seedLaunchSnapshotForTesting(api: api, store: store)
        await coldLaunch.restoreLaunchSnapshotForTesting()
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s2")

        // User clicks s3 before the live workspace fetch answers.
        coldLaunch.selectedAgentSessionID = "s3"
        await coldLaunch.loadAgentsThenLand()

        XCTAssertEqual(coldLaunch.selectedAgentID, "a2")
        XCTAssertEqual(coldLaunch.selectedAgentSessionID, "s3",
                       "live landing resolution must not override a session the user already picked")
    }
}
