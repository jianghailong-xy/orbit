import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import OrbitKit

private func captureData(_ name: String = "sandboxPayloads") throws -> Data {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { root.deleteLastPathComponent() }
    let file = root.appendingPathComponent("web/src/test/\(name).json")
    return try Data(contentsOf: file)
}

private final class SandboxRoute: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let status: Int
        var body = Data()
        if request.url?.query == "runsForSessionId=session" {
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/sandboxes")
            status = 404
        } else {
            do {
                let capture = try XCTUnwrap(JSONSerialization.jsonObject(with: captureData()) as? [String: Any])
                let reply = try XCTUnwrap(capture["stopReply"] as? [String: Any])
                let id = try XCTUnwrap(reply["id"] as? String)
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(request.url?.path, "/api/sandboxes/" + id + "/stop")
                body = try JSONSerialization.data(withJSONObject: reply)
            } catch { XCTFail(error.localizedDescription) }
            status = 200
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class SessionSandboxTests: XCTestCase {
    private struct Capture: Decodable {
        let accountList, list, listAfterDelete, listAfterStop: [SessionSandbox]
        let stopReply: SessionSandbox
    }
    private func capture() throws -> Capture {
        try JSONDecoder().decode(Capture.self, from: captureData())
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
    private func client() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SandboxRoute.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: config))
    }
    func testStopRouteAndDeletedRow() async throws {
        let data = try capture()
        let deleted = try XCTUnwrap(data.listAfterDelete.first(where: \.deleted))
        let now = try XCTUnwrap(deleted.purgedAt.flatMap(RelativeTime.parse)).addingTimeInterval(60)
        XCTAssertEqual(deleted.stateLine(now: now), "Deleted 1m ago")
        XCTAssertTrue(deleted.deleted)
        let api = client()
        try await api.stopSandbox(data.stopReply.id)
    }
    /// A sandbox waiting for room (docs/sandbox-design.md §16.8), as a real apiserver answered it
    /// (sandbox-queue-wire.pg.spec.ts): a smaller one running beside a queued wake.
    func testQueuedRowSaysItsPlaceAndSinceWhen() throws {
        struct Queue: Decodable { let listQueued, listRunningAndQueued: [SessionSandbox]; let stopWaitingReply: SessionSandbox }
        let queue = try JSONDecoder().decode(Queue.self, from: captureData("sandboxQueuePayloads"))
        let waiting = try XCTUnwrap(queue.listRunningAndQueued.first { $0.state == "QUEUED" })
        let since = try XCTUnwrap(waiting.queuedAt.flatMap(RelativeTime.parse))
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "HH:mm"
        XCTAssertEqual(waiting.stateLine(now: .now), "Queued")
        XCTAssertEqual(waiting.timeLine(now: .now), "Waiting for room · position 2 · since \(format.string(from: since))")
        XCTAssertTrue(waiting.transitioning)
        XCTAssertEqual(queue.listQueued.compactMap(\.queuePosition).sorted(), [2, 3])
        // Listed with the running one, ahead of anything settled.
        let session = try XCTUnwrap(waiting.runsForSessionId)
        XCTAssertEqual(SessionSandbox.ordered(queue.listRunningAndQueued, for: session).prefix(3).map(\.state), ["RUNNING", "QUEUED", "CANCELLED"])
        // A create stopped while it waited is cancelled, with no place and no time.
        XCTAssertEqual(queue.stopWaitingReply.stateLine(now: .now), "Cancelled: stopped by you")
        XCTAssertNil(queue.stopWaitingReply.timeLine(now: .now))
        XCTAssertFalse(queue.stopWaitingReply.transitioning)
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        let band = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/SessionSandboxesBand.swift"), encoding: .utf8)
        XCTAssertTrue(band.contains("row.state == \"QUEUED\" { stopWaitingButton(row).layoutPriority(1) }"))
        XCTAssertTrue(band.contains("Button(\"Stop waiting\") { Task { await stop(row) } }"))
    }
    func testFoldCountsQueuedApartFromRunning() throws {
        struct Queue: Decodable { let listQueued, listRunningAndQueued: [SessionSandbox] }
        let queue = try JSONDecoder().decode(Queue.self, from: captureData("sandboxQueuePayloads"))
        let mixed = queue.listRunningAndQueued
        let session = try XCTUnwrap(mixed.first { $0.state == "QUEUED" }?.runsForSessionId)
        func fold(_ rows: [SessionSandbox]) throws -> BackgroundRowRule.Row {
            try XCTUnwrap(SessionSandbox.fold(SessionSandbox.ordered(rows, for: session)))
        }
        XCTAssertEqual(try fold(mixed).countLine, "1 running · 1 queued")
        XCTAssertEqual(try fold(mixed).countParts.map(\.text), ["1 running", "1 queued"])
        XCTAssertEqual(try fold(mixed).accessibilityLabel, "Sandboxes, 1 running · 1 queued")
        XCTAssertEqual(try fold(mixed.filter { $0.state != "RUNNING" }).countLine, "1 queued")
        // Alone too, still marked as the running ones are.
        let alone = try fold(mixed.filter { $0.state == "QUEUED" })
        XCTAssertEqual(alone.countLine, "1 queued")
        guard case .one(let item) = alone.name else { return XCTFail("Expected one name") }
        XCTAssertEqual(item.mark, .running)
        XCTAssertEqual(try fold(queue.listQueued).countLine, "2 queued")
    }
    func testNoRowOffersDelete() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        let band = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/SessionSandboxesBand.swift"), encoding: .utf8)
        XCTAssertFalse(band.contains("Delete"))
        XCTAssertFalse(band.contains("deleteSandbox"))
        XCTAssertTrue(band.contains("row.state == \"RUNNING\" { stopButton(row).layoutPriority(1) }"))
        XCTAssertTrue(band.contains("row.deleted ? Color.secondary : Color.primary"))
    }
    func testMissingRouteDisablesPolling() async throws {
        let api = client()
        let answer = try await api.sessionSandboxes("session")
        XCTAssertNil(answer)
        XCTAssertNil(SessionSandbox.fold(answer ?? []))
    }
}
