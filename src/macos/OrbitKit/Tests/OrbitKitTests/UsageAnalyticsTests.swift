import Foundation
import XCTest
@testable import OrbitKit

/// Mirrors web's lib/analytics.test.ts and Android's UsageAnalyticsTest: the same event names, the same scrubbing.
final class UsageAnalyticsTests: XCTestCase {
    private final class Recorder: @unchecked Sendable {
        var events: [(String, [String: Sendable])] = []
    }

    override func tearDown() { UsageAnalytics.sink = nil }

    func testOffWithoutSink() {
        UsageAnalytics.sink = nil
        UsageAnalytics.apiCall(method: "POST", url: URL(string: "https://o.example/api/tasks"), status: 201)
        UsageAnalytics.start(platform: "test", bundle: Bundle(for: Self.self))
        XCTAssertNil(UsageAnalytics.sink)
    }

    func testNamesCoreWritesCountsTheRestAndReportsFailures() {
        let recorder = Recorder()
        UsageAnalytics.sink = { name, params in recorder.events.append((name, params)) }
        let base = "https://o.example/api"
        UsageAnalytics.apiCall(method: "POST", url: URL(string: "\(base)/sessions/AbC123XyZ/turns/current-work-routing"), status: 200)
        UsageAnalytics.apiCall(method: "POST", url: URL(string: "\(base)/auth/login"), status: 200)
        UsageAnalytics.apiCall(method: "PATCH", url: URL(string: "\(base)/sessions/AbC123XyZ"), status: 200)
        UsageAnalytics.apiCall(method: "GET", url: URL(string: "\(base)/sessions"), status: 200)
        UsageAnalytics.apiCall(method: "POST", url: URL(string: "\(base)/sessions"), status: 500)
        XCTAssertEqual(recorder.events.map(\.0), ["message_send", "login", "api_write", "api_error"])
        XCTAssertEqual(recorder.events[1].1["method"] as? String, "password")
        XCTAssertEqual(recorder.events[2].1["endpoint"] as? String, "/sessions/:id")
        XCTAssertEqual(recorder.events[3].1["status"] as? Int, 500)
    }

    func testScrubsIdsAndSlugs() {
        XCTAssertEqual(UsageAnalytics.endpointPattern(["sessions", "5f0c9a2e-1b2c-4d3e-8f90-123456789abc", "pin"]), "/sessions/:id/pin")
        XCTAssertEqual(UsageAnalytics.endpointPattern(["wiki", "spaces", "AbC", "articles", "acme-merger"]), "/wiki/spaces/:id/articles/:id")
    }

    func testScreenNameLeavesIdsOut() {
        XCTAssertEqual(UsageAnalytics.screenName(NavState(section: .tasks)), "tasks")
        let nav = NavState(section: .agents, stacks: [.agents: [.console(sessionID: "34A", origin: .deepLink)]])
        XCTAssertEqual(UsageAnalytics.screenName(nav), "agents/console")
    }

    func testMeasurementProtocolRequest() throws {
        let sender = MeasurementProtocolSender(measurementID: "G-TEST123", apiSecret: "secret", clientID: "client-1",
                                               platform: "ios", appVersion: "1.2.3", sessionID: 42)
        let req = try XCTUnwrap(sender.request("task_start", [:]))
        let query = URLComponents(url: try XCTUnwrap(req.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertTrue(query.contains(URLQueryItem(name: "measurement_id", value: "G-TEST123")))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(req.httpBody)) as? [String: Any])
        XCTAssertEqual(body["client_id"] as? String, "client-1")
        let event = try XCTUnwrap((body["events"] as? [[String: Any]])?.first)
        XCTAssertEqual(event["name"] as? String, "task_start")
        let params = try XCTUnwrap(event["params"] as? [String: Any])
        XCTAssertEqual(params["platform"] as? String, "ios")
        XCTAssertEqual(params["session_id"] as? String, "42")
    }
}
