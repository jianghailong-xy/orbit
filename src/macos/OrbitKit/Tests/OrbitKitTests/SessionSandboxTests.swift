import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import OrbitKit

private final class SandboxOffRoute: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        XCTAssertEqual(request.url?.path, "/api/sandboxes")
        XCTAssertEqual(request.url?.query, "runsForSessionId=session")
        let response = HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class SessionSandboxTests: XCTestCase {
    private struct Capture: Decodable {
        let accountList, list, listAfterDelete, listAfterStop: [SessionSandbox]
    }
    private func capture() throws -> Capture {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let file = root.appendingPathComponent("web/src/test/sandboxPayloads.json")
        return try JSONDecoder().decode(Capture.self, from: Data(contentsOf: file))
    }
    func testMixedList() throws {
        let list = try capture().list
        let rows = SessionSandbox.ordered(list, for: try XCTUnwrap(list.first?.runsForSessionId))
        let fold = try XCTUnwrap(SessionSandbox.fold(rows))
        guard case .one(let item) = fold.name else { return XCTFail("Expected one name") }
        XCTAssertEqual(rows.map(\.state), ["RUNNING", "STOPPED"])
        XCTAssertEqual(item.mark, .running)
        XCTAssertEqual(item.name, "Run the apiserver pg specs for the canary fix")
        XCTAssertEqual(fold.accessibilityLabel, "Sandboxes, 1 running")
        XCTAssertEqual(fold.countLine, "1 running")
        XCTAssertEqual(rows.map(\.diskLine), ["1.2 GB of 10 GB", "4 GB of 20 GB"])
        XCTAssertEqual(rows.last?.imageLine, "postgres:17 @e711be2c7ff6")
        XCTAssertEqual(rows.last?.stateLine(now: .now), "Stopped: idle for 15 minutes")
    }
    func testThreeRunning() throws {
        let rows = try capture().accountList.filter { $0.state == "RUNNING" }.map { original in
            var row = original
            row.runsForSessionId = "session"
            return row
        }
        let fold = try XCTUnwrap(SessionSandbox.fold(SessionSandbox.ordered(rows, for: "session")))
        guard case .rotate(let items, let interval, _) = fold.name else { return XCTFail("Expected rotation") }
        XCTAssertEqual(interval, 3000)
        XCTAssertEqual(items.map(\.id), rows.sorted { $0.createdAt > $1.createdAt }.map(\.id))
        XCTAssertEqual(fold.countLine, "3 running")
    }
    func testLastStopped() throws {
        let rows = try capture().listAfterStop
        let fold = try XCTUnwrap(SessionSandbox.fold(rows))
        guard case .one(let item) = fold.name else { return XCTFail("Expected one name") }
        XCTAssertEqual(item.name, rows.first { $0.state == "STOPPED" }?.purposeLine)
        XCTAssertNotEqual(item.mark, .running)
        XCTAssertNil(fold.countLine)
    }
    func testDeletedOnly() throws {
        let rows = try capture().listAfterDelete.filter(\.deleted)
        let fold = try XCTUnwrap(SessionSandbox.fold(rows))
        guard case .one(let item) = fold.name else { return XCTFail("Expected one name") }
        XCTAssertEqual(item.name, "postgres:17")
        XCTAssertNotEqual(item.mark, .running)
        XCTAssertNil(fold.countLine)
    }
    func testOtherSessionsIgnored() throws {
        let data = try capture()
        let session = try XCTUnwrap(data.list.first?.runsForSessionId)
        XCTAssertEqual(Set(SessionSandbox.ordered(data.accountList, for: session).map(\.id)), Set(data.list.map(\.id)))
        XCTAssertNil(SessionSandbox.fold(SessionSandbox.ordered(data.accountList, for: "absent")))
    }
    func testMissingRouteDisablesPolling() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SandboxOffRoute.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: config))
        let answer = try await api.sessionSandboxes("session")
        XCTAssertNil(answer)
        XCTAssertNil(SessionSandbox.fold(answer ?? []))
    }
}
