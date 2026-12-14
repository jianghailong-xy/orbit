import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class SecondPassURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        let answer = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class SecondPassRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []

    func append(_ request: URLRequest) {
        lock.lock()
        let query = request.url?.query.map { "?" + $0 } ?? ""
        lines.append("\(request.httpMethod ?? "") \(request.url?.path ?? "")\(query)")
        lock.unlock()
    }

    var sent: [String] {
        lock.lock()
        defer { lock.unlock() }
        return lines
    }
}

/// The additive OrbitKit fields and calls the Mac's second alignment pass reads (task 357cgCLFGGIRATNqKEUgC, approved
/// by the coordinator): Run pinned tasks elsewhere, the routing report's Agent filter and Workflows view, a workspace's
/// last use and session count, its Repository URL, and its always-allowed answers. Each decodes from the server's
/// shape, and the shape an older server sends (without the new keys) still decodes as before.
final class MacSecondPassAPITests: XCTestCase {

    override func tearDown() {
        SecondPassURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SecondPassURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    private func answer(_ json: String) -> SecondPassRecorder {
        let recorder = SecondPassRecorder()
        SecondPassURLProtocol.handler = { request in
            recorder.append(request)
            return (200, Data(json.utf8))
        }
        return recorder
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func encoded<T: Encodable>(_ value: T) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
    }

    // (a) Model routing → Run pinned tasks elsewhere

    func testRunPinnedTasksElsewhereIsReadAndWritten() throws {
        XCTAssertEqual(try decode(UserPreferences.self, #"{"relaxBlockedPins":true}"#).relaxBlockedPins, true)
        XCTAssertEqual(try decode(UserPreferences.self, #"{"relaxBlockedPins":false}"#).relaxBlockedPins, false)
        XCTAssertNil(try decode(UserPreferences.self, #"{"relaxBlockedPins":"yes"}"#).relaxBlockedPins,
                     "a stray value reads as absent rather than failing `me`")
        XCTAssertEqual(try encoded(UpdatePreferencesRequest(relaxBlockedPins: true))["relaxBlockedPins"] as? Bool, true)
        XCTAssertNil(try encoded(UpdatePreferencesRequest(modelRouting: true))["relaxBlockedPins"],
                     "a write that does not name it leaves it alone")
    }

    func testOlderPreferencesWithoutTheSwitchStillDecode() throws {
        let p = try decode(UserPreferences.self, #"{"theme":"dark","modelRouting":false,"optimizeFor":"cost"}"#)
        XCTAssertNil(p.relaxBlockedPins)
        XCTAssertEqual(p.theme, "dark")
        XCTAssertFalse(p.smartModelSelection)
        XCTAssertEqual(p.optimizeFor, "cost")
    }

    // (b) Model routing → the Agent filter and the Workflows tab

    func testTheReportCarriesItsWorkflows() throws {
        let report = try decode(SubagentRoutingReport.self, #"""
        {"subagents":[],"workflows":[
          {"name":"review-changes","description":"Review the diff","runs":3,"running":1,"calls":12,"failedCalls":2,
           "costUsd":1.25,"durationP50Ms":61000},
          {"name":"fresh","description":null,"runs":1,"running":1,"calls":"x","failedCalls":0,"costUsd":0,
           "durationP50Ms":null}]}
        """#)
        XCTAssertEqual(report.workflows.map(\.name), ["review-changes", "fresh"])
        XCTAssertEqual(report.workflows[0], WorkflowReportGroup(name: "review-changes", description: "Review the diff",
                                                                runs: 3, running: 1, calls: 12, failedCalls: 2,
                                                                costUsd: 1.25, durationP50Ms: 61000))
        XCTAssertEqual(report.workflows[1].calls, 0, "a figure this build cannot read counts as 0")
        XCTAssertNil(report.workflows[1].description)
        XCTAssertNil(report.workflows[1].durationP50Ms)
    }

    func testAnOlderReportWithoutWorkflowsReadsAsNone() throws {
        let report = try decode(SubagentRoutingReport.self, #"{"subagents":[{"tier":"M","runs":2}]}"#)
        XCTAssertEqual(report.subagents.count, 1)
        XCTAssertEqual(report.workflows, [])
    }

    func testTheReportIsNarrowedToOneWorkspaceOnlyWhenAsked() async throws {
        let recorder = answer(#"{"subagents":[],"workflows":[]}"#)
        _ = try await client().subagentRoutingReport(since: "2026-11-02T00:00:00.000Z", agentId: "35ws1")
        _ = try await client().subagentRoutingReport(since: nil)
        XCTAssertEqual(recorder.sent.count, 2)
        XCTAssertTrue(recorder.sent[0].hasPrefix("GET /api/tasks/model-routing/report/subagents?"))
        XCTAssertTrue(recorder.sent[0].contains("since=2026-11-02T00:00:00.000Z"))
        XCTAssertTrue(recorder.sent[0].contains("agentId=35ws1"))
        XCTAssertEqual(recorder.sent[1], "GET /api/tasks/model-routing/report/subagents")
    }

    // (c) A workspace's head (sessions, last used) and Settings' order by recent use

    func testAWorkspaceCarriesItsUse() throws {
        let a = try decode(Agent.self, #"{"id":"35ws1","name":"storefront-web","lastActiveAt":"2026-12-02T08:00:00.000Z","sessionCount":7}"#)
        XCTAssertEqual(a.lastActiveAt, "2026-12-02T08:00:00.000Z")
        XCTAssertEqual(a.sessionCount, 7)
        let never = try decode(Agent.self, #"{"id":"35ws2","name":"docs-site","lastActiveAt":null,"sessionCount":"x"}"#)
        XCTAssertNil(never.lastActiveAt)
        XCTAssertNil(never.sessionCount, "a stray count reads as unknown rather than failing the row")
    }

    func testAnOlderWorkspaceWithoutItsUseStillDecodes() throws {
        let a = try decode(Agent.self, #"{"id":"35ws1","name":"storefront-web","repoUrl":"https://github.com/acme/web"}"#)
        XCTAssertNil(a.lastActiveAt)
        XCTAssertNil(a.sessionCount)
        XCTAssertEqual(a.repoUrl, "https://github.com/acme/web")
    }

    // (d) An editable Repository URL

    func testTheRepositoryURLIsWrittenOnlyWhenNamed() throws {
        XCTAssertEqual(try encoded(UpdateAgentRequest(repoUrl: "https://github.com/acme/web"))["repoUrl"] as? String,
                       "https://github.com/acme/web")
        XCTAssertEqual(try encoded(UpdateAgentRequest(repoUrl: ""))["repoUrl"] as? String, "")
        XCTAssertNil(try encoded(UpdateAgentRequest(name: "web"))["repoUrl"])
    }

    // (e) Always allowed

    func testTheAlwaysAllowedAnswersAreReadAndRevoked() async throws {
        let recorder = answer(#"""
        [{"id":"35r1","toolName":"Bash","ruleContent":"npm test","createdAt":"2026-12-01T09:00:00.000Z"},
         {"id":"35r2","toolName":"WebFetch","ruleContent":""}]
        """#)
        let rules = try await client().workspacePermissionRules("35ws1")
        XCTAssertEqual(rules, [WorkspacePermissionRule(id: "35r1", toolName: "Bash", ruleContent: "npm test",
                                                       createdAt: "2026-12-01T09:00:00.000Z"),
                               WorkspacePermissionRule(id: "35r2", toolName: "WebFetch")])
        _ = answer("{}")
        let revoke = answer("{}")
        try await client().removeWorkspacePermissionRule("35ws1", ruleID: "35r1")
        XCTAssertEqual(recorder.sent, ["GET /api/agents/35ws1/permission-rules"])
        XCTAssertEqual(revoke.sent, ["DELETE /api/agents/35ws1/permission-rules/35r1"])
    }
}
