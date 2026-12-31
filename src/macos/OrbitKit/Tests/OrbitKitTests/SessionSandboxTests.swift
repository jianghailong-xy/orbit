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
        XCTAssertEqual(rows.map { $0.computeLine() }, ["1 core · 4 GB memory", "2 cores · 8 GB memory"])
        XCTAssertEqual(rows[1].computeLine(l10n: OrbitL10n(.zhHans)), "2 核 · 8 GB 内存")
        XCTAssertNil(SessionSandbox(id: "a", state: "RUNNING").computeLine())
        XCTAssertEqual(rows.last?.machineLabel, "Linux · postgres:17")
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
        XCTAssertEqual(item.name, "Linux · postgres:17")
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
        XCTAssertTrue(band.contains("if mayStop, row.state == \"QUEUED\" { stopWaitingButton(row).layoutPriority(1) }"))
        XCTAssertTrue(band.contains("Button(l10n.t(OrbitL10n.Settings.sandboxesStopWaiting)) { Task { await stop(row) } }"))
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
    /// Stopping and deleting a sandbox need a MEMBER of the team (apiserver auth/team-role-cases.ts): a viewer reads the rows alone.
    func testAViewerIsOfferedNothingThatChangesASandbox() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        func source(_ path: String) throws -> String {
            try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/\(path)"), encoding: .utf8)
        }
        XCTAssertTrue(try source("AccountsModel.swift").contains("var mayWork: Bool { role >= .member }"))
        XCTAssertTrue(try source("Views/Console/SessionSandboxesBand.swift").contains("mayStop: app.accounts.mayWork"))
        let settings = try source("Views/SandboxesSettingsView.swift")
        XCTAssertTrue(settings.contains("if live, model.accounts.mayWork {"))
        XCTAssertEqual(settings.components(separatedBy: "if !row.deleted, model.accounts.mayWork {").count - 1, 2, "the ⋯ menu and the swipe")
        XCTAssertFalse(settings.contains("if !row.deleted {"))
    }
    func testNoRowOffersDelete() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        let band = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/SessionSandboxesBand.swift"), encoding: .utf8)
        XCTAssertFalse(band.contains("Delete"))
        XCTAssertFalse(band.contains("deleteSandbox"))
        XCTAssertTrue(band.contains("if mayStop, row.state == \"RUNNING\" { stopButton(row).layoutPriority(1) }"))
        XCTAssertTrue(band.contains("row.deleted ? Color.secondary : Color.primary"))
    }
    /// Windows sandboxes as a real apiserver answered them (windows-sandbox-wire.pg.spec.ts → sandboxWindowsPayloads.json),
    /// read as the web's `SessionSandboxesStrip` reads them (W7) and as the owner approved for the natives (W10 board).
    func testWindowsRowsReadAsWeb() throws {
        struct Scene: Decodable {
            struct Usage: Decodable { let asOf: String }
            let session: [SessionSandbox]
            let usage: Usage
        }
        struct Capture: Decodable { let sessionId: String; let runningAndQueued, resettingAndStopping: Scene }
        let capture = try JSONDecoder().decode(Capture.self, from: captureData("sandboxWindowsPayloads"))
        let now = try XCTUnwrap(RelativeTime.parse(capture.runningAndQueued.usage.asOf))
        let rows = SessionSandbox.ordered(capture.runningAndQueued.session, for: capture.sessionId)
        XCTAssertEqual(rows.map(\.state), ["QUEUED", "RUNNING", "PURGED", "PURGED"])
        for row in rows {
            XCTAssertEqual(row.machineLabel, "Windows · win11-dev")
            XCTAssertNil(row.diskLine, "a Windows machine keeps no disk")
            XCTAssertTrue(row.isEphemeral)
        }
        XCTAssertEqual(rows[0].stateLine(now: now), "Queued")
        XCTAssertTrue(try XCTUnwrap(rows[0].timeLine(now: now)).hasPrefix("Waiting for room · position 2 · since "))
        XCTAssertEqual(rows[1].stateLine(now: now), "Running")
        XCTAssertEqual(rows[1].timeLine(now: now), "1h 15m left")
        XCTAssertEqual(rows[1].stopMessage, "Stopping this Windows sandbox deletes its files and installed programs.")
        XCTAssertEqual(rows[2].stateLine(now: now), "Stopped: stopped by you · Files deleted 45m ago")
        XCTAssertEqual(rows[3].stateLine(now: now), "Stopped: its time ran out · Files deleted 1h ago")
        XCTAssertNil(rows[2].timeLine(now: now), "nothing is kept, so nothing says until when")
        XCTAssertNotNil(rows[2].deletionDetail)

        let later = SessionSandbox.ordered(capture.resettingAndStopping.session, for: capture.sessionId)
        let resetting = try XCTUnwrap(later.first { $0.state == "STOPPING" && $0.stopReason == nil })
        let stopping = try XCTUnwrap(later.first { $0.state == "STOPPING" && $0.stopReason != nil })
        XCTAssertEqual(resetting.stateLine(now: now), "Resetting")
        XCTAssertEqual(stopping.stateLine(now: now), "Stopping")

        // An Android device's reset reads the same (web W7); a discarded one without a reason says only that.
        XCTAssertEqual(SessionSandbox(id: "a", state: "STOPPING", kind: "ANDROID").stateLine(now: now), "Resetting")
        XCTAssertEqual(SessionSandbox(id: "a", state: "PURGED", kind: "WINDOWS").stateLine(now: now), "Stopped · Files deleted")
        XCTAssertEqual(SessionSandbox(id: "a", state: "PURGED", kind: "ANDROID", profile: "api36-phone").machineLabel,
                       "Android · api36-phone")
        // A Linux one stopping is stopping, whatever its reason.
        XCTAssertEqual(SessionSandbox(id: "a", state: "STOPPING", kind: "LINUX").stateLine(now: now), "Stopping")
    }

    /// macOS sandboxes as a real apiserver answered them (macos-sandbox-clients.pg.spec.ts → sandboxMacosPayloads.json), in
    /// the words of the owner's board (docs/mocks/macos-sandbox).
    func testMacosRowsReadAsWeb() throws {
        struct Scene: Decodable {
            struct Usage: Decodable { let asOf: String }
            let session: [SessionSandbox]
            let usage: Usage
        }
        struct Capture: Decodable { let sessionId: String; let runningAndQueued, resettingAndStopping, locked: Scene }
        let capture = try JSONDecoder().decode(Capture.self, from: captureData("sandboxMacosPayloads"))
        let now = try XCTUnwrap(RelativeTime.parse(capture.runningAndQueued.usage.asOf))
        let rows = SessionSandbox.ordered(capture.runningAndQueued.session, for: capture.sessionId)
        XCTAssertEqual(rows.map { $0.stateLine(now: now) }, [
            "Queued", "Running", "Stopped: stopped by you · Files deleted 45m ago",
            "Stopped: its time ran out · Files deleted 1h ago", "Stopped · Files deleted 2h ago",
        ])
        for row in rows {
            XCTAssertEqual(row.machineLabel, "macOS · macos26-dev")
            XCTAssertNil(row.diskLine)
            XCTAssertNil(row.failureLine)
        }
        XCTAssertTrue(try XCTUnwrap(rows[0].timeLine(now: now)).hasPrefix("Waiting for room · position 2 · since "))
        XCTAssertTrue(try XCTUnwrap(rows[1].timeLine(now: now)).hasSuffix("1h 15m left"))
        XCTAssertEqual(rows[1].stopMessage, "Stopping this macOS sandbox deletes its files and installed programs.")

        let later = SessionSandbox.ordered(capture.resettingAndStopping.session, for: capture.sessionId)
        XCTAssertEqual(later.prefix(2).map { $0.stateLine(now: now) }, ["Resetting", "Stopping"])

        // The one new line of the board (Q2): why it failed, for macOS alone.
        let failed = try XCTUnwrap(capture.locked.session.first { $0.state == "FAILED" })
        XCTAssertEqual(failed.stateLine(now: now), "Failed")
        XCTAssertEqual(failed.failureLine, "The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again")
        XCTAssertNil(SessionSandbox(id: "a", state: "FAILED", kind: "WINDOWS", failure: failed.failure).failureLine)
    }

    /// A payload from before kinds is Linux: its name and image, its disk, the 30-day promise, "Deleted". The capture's
    /// rows say LINUX; dropping the field gives what an apiserver from before kinds answered.
    func testKindlessPayloadStillReadsAsLinux() throws {
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: captureData()) as? [String: Any])
        func rows(_ key: String, keepKind: Bool) throws -> [SessionSandbox] {
            let rows = try XCTUnwrap(object[key] as? [[String: Any]]).map { keepKind ? $0 : $0.filter { $0.key != "kind" } }
            return try JSONDecoder().decode([SessionSandbox].self, from: JSONSerialization.data(withJSONObject: rows))
        }
        for keepKind in [false, true] {
            let list = try rows("list", keepKind: keepKind), afterDelete = try rows("listAfterDelete", keepKind: keepKind)
            XCTAssertTrue((list + afterDelete).allSatisfy { $0.kind == (keepKind ? "LINUX" : nil) })
            for row in list + afterDelete {
                XCTAssertFalse(row.isEphemeral)
                XCTAssertEqual(row.machineLabel, "Linux · \(row.image)")
            }
            let ordered = SessionSandbox.ordered(list, for: try XCTUnwrap(list.first?.runsForSessionId))
            XCTAssertEqual(ordered.last?.machineLabel, "Linux · postgres:17")
            XCTAssertEqual(ordered.map(\.diskLine), ["1.2 GB of 10 GB", "4 GB of 20 GB"])
            XCTAssertEqual(ordered[0].stopMessage,
                           "Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was.")
            let deleted = try XCTUnwrap(afterDelete.first(where: \.deleted))
            let now = try XCTUnwrap(deleted.purgedAt.flatMap(RelativeTime.parse)).addingTimeInterval(60)
            XCTAssertEqual(deleted.stateLine(now: now), "Deleted 1m ago")
        }
    }

    /// On a phone a discarded Windows or Android row's state follows the machine on the second line (owner, W10 Q4);
    /// the Mac keeps it beside the title, and every other row keeps it there on both.
    func testDiscardedRowStateMovesBelowOnPhonesOnly() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        let band = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/SessionSandboxesBand.swift"), encoding: .utf8)
        XCTAssertTrue(band.contains("""
                static func stateBelow(_ row: SessionSandbox) -> Bool {
                    #if os(iOS)
                    row.deleted && row.isEphemeral
                    #else
                    false
                    #endif
                }
            """))
        XCTAssertTrue(band.contains("below ? l10n.sandboxState(row, now: now) : nil]"))
        XCTAssertTrue(band.contains("if below {\n                            EmptyView()"))
    }

    func testMissingRouteDisablesPolling() async throws {
        let api = client()
        let answer = try await api.sessionSandboxes("session")
        XCTAssertNil(answer)
        XCTAssertNil(SessionSandbox.fold(answer ?? []))
    }
}
