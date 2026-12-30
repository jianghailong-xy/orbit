import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class FeishuURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> Data)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let data = Self.handler?(request) ?? Data()
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                                              headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// What reached the wire: the method and path, and the body.
private final class FeishuRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [(String, JSONValue?)] = []

    func append(_ request: URLRequest) {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { data.append(buffer, count: n) }
        }
        lock.lock()
        defer { lock.unlock() }
        lines.append(("\(request.httpMethod ?? "") \(request.url?.path ?? "")",
                      try? JSONDecoder().decode(JSONValue.self, from: data)))
    }

    var sent: [String] { lock.lock(); defer { lock.unlock() }; return lines.map(\.0) }
    var bodies: [JSONValue?] { lock.lock(); defer { lock.unlock() }; return lines.map(\.1) }
}

/// Settings → Feishu's calls (apiserver feishu.controller.ts and feishu-setup-sessions.controller.ts), each at the path
/// and with the verb the web uses.
final class FeishuAPIClientTests: XCTestCase {
    override func tearDown() {
        FeishuURLProtocol.handler = nil
        super.tearDown()
    }

    private func client(_ json: String) -> (APIClient, FeishuRecorder) {
        let recorder = FeishuRecorder()
        FeishuURLProtocol.handler = { recorder.append($0); return Data(json.utf8) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FeishuURLProtocol.self]
        return (APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                          session: URLSession(configuration: configuration)), recorder)
    }

    private static let integrationJSON = """
    {"allowed":true,"agentSetupReady":true,"app":{"platform":"LARK","appId":"cli_0123456789abcdef","hasSecret":true,
      "secretUnreadable":false,"enabled":true,"messageDetail":"FULL","approvalsInFeishu":true,"showOrbit":true,
      "alertsInFeishu":false,"defaultWorkspaceId":null,"ownerOpenId":null,"ownerName":null,"botName":"Orbit",
      "lastConnectedAt":null,"lastEventAt":null,"lastError":null,"connectedReplicas":2,
      "access":{"mode":"OWNER_ONLY","workspaceId":null,"permissionMode":"auto","maxRunningPerPerson":1,
        "sessionsPerDayPerPerson":10,"maxRunningTotal":3,"sessionsPerDayTotal":50},
      "createdAt":"2026-12-01T00:00:00.000Z","updatedAt":"2026-12-01T00:00:00.000Z"}}
    """

    func testTheAppIsReadAndWritten() async throws {
        let (api, recorder) = client(Self.integrationJSON)
        let read = try await api.feishuIntegration()
        let app = try XCTUnwrap(read.app)
        XCTAssertTrue(read.isSettingUp)
        XCTAssertEqual(FeishuCopy.platformName(app.platform), "Lark")
        XCTAssertEqual(FeishuCopy.connection(app), "Connected on 2 Orbit servers")
        XCTAssertEqual(FeishuCopy.consoleURL(app.platform, appID: app.appId).absoluteString,
                       "https://open.larksuite.com/app/cli_0123456789abcdef")

        _ = try await api.connectFeishu(platform: .lark, appID: "cli_1", appSecret: "s")
        _ = try await api.changeFeishu(["defaultWorkspaceId": .null])
        _ = try await api.removeFeishu()
        _ = try await api.disconnectFeishuOwner()
        try await api.sendFeishuTest()
        XCTAssertEqual(recorder.sent, [
            "GET /api/integrations/feishu", "PUT /api/integrations/feishu", "PATCH /api/integrations/feishu",
            "DELETE /api/integrations/feishu", "DELETE /api/integrations/feishu/owner",
            "POST /api/integrations/feishu/test",
        ])
        XCTAssertEqual(recorder.bodies[1], .object(["platform": .string("LARK"), "appId": .string("cli_1"), "appSecret": .string("s")]))
        XCTAssertEqual(recorder.bodies[2], .object(["defaultWorkspaceId": .null]), "None is sent as null, which clears it")
    }

    func testAccessSendsTheModeAloneUnlessTheBotIsOpen() async throws {
        let (api, recorder) = client(Self.integrationJSON)
        let saved = FeishuAccessSettings(mode: FeishuAccessSettings.ownerOnly)
        var draft = saved
        XCTAssertFalse(draft.canSave(over: saved))
        draft.mode = FeishuAccessSettings.availabilityScope
        XCTAssertFalse(draft.canSave(over: saved), "open needs a workspace")
        draft.workspaceId = "w1"
        XCTAssertTrue(draft.canSave(over: saved))
        _ = try await api.saveFeishuAccess(draft)
        _ = try await api.saveFeishuAccess(saved)
        XCTAssertEqual(recorder.sent, Array(repeating: "PUT /api/integrations/feishu/access", count: 2))
        XCTAssertEqual(recorder.bodies[0], .object([
            "mode": .string("AVAILABILITY_SCOPE"), "workspaceId": .string("w1"), "permissionMode": .string("auto"),
            "maxRunningPerPerson": .int(1), "sessionsPerDayPerPerson": .int(10), "maxRunningTotal": .int(3),
            "sessionsPerDayTotal": .int(50),
        ]))
        XCTAssertEqual(recorder.bodies[1], .object(["mode": .string("OWNER_ONLY")]))
    }

    private static let routeJSON = """
    {"id":"c1","chatId":"oc_1","chatName":"Team","source":"CONNECT","firstUsedByOpenId":null,"firstUsedByName":null,
     "firstUsedAt":null,"sessionsToday":1,"workspaceId":"w1","permissionMode":"acceptEdits","allowedOpenIds":["ou_1"],
     "maxConcurrentSessions":2,"sessionsPerDay":20,"enabled":false,"disabledReason":"BOT_REMOVED",
     "confirmedAt":"2026-12-01T00:00:00.000Z","updatedAt":"2026-12-01T00:00:00.000Z"}
    """

    func testGroupsAreReadSwitchedAndRemoved() async throws {
        let (list, listed) = client("{\"routes\":[\(Self.routeJSON)],\"pending\":null}")
        let route = try await list.feishuChats().routes[0]
        XCTAssertEqual(listed.sent, ["GET /api/integrations/feishu/chats"])
        XCTAssertTrue(route.botRemoved)
        XCTAssertEqual(FeishuCopy.groupLine(route, workspace: "web"),
                       "web · Accept Edits mode · 1 person and you · up to 2 at a time, 20 a day")
        XCTAssertNil(route.followsSession)
        let following = Self.routeJSON.replacingOccurrences(of: "\"allowedOpenIds\"", with: "\"followsSession\":{\"id\":\"s1\",\"title\":\"Fix login\"},\"allowedOpenIds\"")
        let follows = try await client("{\"routes\":[\(following)],\"pending\":null}").0.feishuChats().routes[0]
        XCTAssertEqual(FeishuCopy.groupLine(follows, workspace: "web", ownerOpenId: "ou_1"), "Follows Fix login · only you")
        XCTAssertEqual(FeishuCopy.groupLine(follows, workspace: "web", ownerOpenId: "ou_2"), "Follows Fix login · 1 person and you")
        XCTAssertEqual(FeishuCopy.firstUse(route), "First used by someone Feishu did not name · 1 session today")

        let (api, recorder) = client(Self.routeJSON)
        _ = try await api.setFeishuChat("c1", enabled: true)
        try await api.removeFeishuChat("c1")
        XCTAssertEqual(recorder.sent, ["PATCH /api/integrations/feishu/chats/c1", "DELETE /api/integrations/feishu/chats/c1"])
        XCTAssertEqual(recorder.bodies[0], .object(["enabled": .bool(true)]))
    }

    func testASetupCodeIsLookedUpApprovedAndDeclined() async throws {
        let (look, looked) = client("""
        {"userCode":"WXYZ4-8K2QP","platform":"FEISHU","appId":"cli_2","requesterIp":null,"sameNetworkAsBrowser":true,
         "status":"PENDING","approvalExpiresAt":"2026-12-01T00:00:00.000Z",
         "existingApp":{"platform":"LARK","appId":"cli_1","botName":null,"isSameApp":false,"connectedGroupCount":2}}
        """)
        let request = try await look.feishuSetupRequest(code: "WXYZ4-8K2QP")
        XCTAssertEqual(looked.sent, ["GET /api/integrations/feishu/setup-sessions/WXYZ4-8K2QP"])
        XCTAssertTrue(request.isPending)
        XCTAssertEqual(request.replaces?.connectedGroupCount, 2)

        let (api, recorder) = client(Self.integrationJSON)
        _ = try await api.approveFeishuSetup(code: "A-1", appSecret: "s", confirmReplace: true)
        try await api.denyFeishuSetup(code: "A-1")
        XCTAssertEqual(recorder.sent, ["POST /api/integrations/feishu/setup-sessions/A-1/approve",
                                       "POST /api/integrations/feishu/setup-sessions/A-1/deny"])
        XCTAssertEqual(recorder.bodies[0], .object(["appSecret": .string("s"), "confirmReplace": .bool(true)]))
    }

    func testCodesAndTheAgentsSessionAreStarted() async throws {
        let (codes, asked) = client(#"{"code":"AB12CD34","expiresAt":"2026-12-01T00:10:00.000Z","applink":"https://applink.feishu.cn/x"}"#)
        let code = try await codes.feishuConnectCode()
        XCTAssertEqual(code.code, "AB12CD34")
        XCTAssertEqual(asked.sent, ["POST /api/integrations/feishu/connect-codes"])
        let (agent, started) = client(#"{"sessionId":"s1","workspaceId":"w1","workspaceName":"cloud","title":"Set up"}"#)
        let setup = try await agent.startFeishuAgentSetup()
        XCTAssertEqual(setup.sessionId, "s1")
        XCTAssertEqual(started.sent, ["POST /api/integrations/feishu/agent-setup"])
    }
}
