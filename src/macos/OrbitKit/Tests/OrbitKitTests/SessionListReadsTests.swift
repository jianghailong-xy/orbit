import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class SessionListReadsURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> Data)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let body = Self.handler?(request) ?? Data("[]".utf8)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class QueryRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [[String: String]] = []

    func append(_ request: URLRequest) {
        let items = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
        lock.lock()
        storage.append(Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") }))
        lock.unlock()
    }

    var sent: [[String: String]] {
        lock.lock()
        defer { lock.unlock() }
        return storage
    }
}

private final class PathRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [String] = []

    func append(_ request: URLRequest) {
        lock.lock()
        storage.append("\(request.httpMethod ?? "") \(request.url?.path ?? "")")
        lock.unlock()
    }

    var sent: [String] {
        lock.lock()
        defer { lock.unlock() }
        return storage
    }
}

/// The unversioned session lists (Completed, Trash, All) on the wire: every read is a page.
/// On 2026-12-13 one Mac asked for the whole Completed list — ~14,000 sessions, 55–75 s to build —
/// about 1,700 times an hour.
final class SessionListLimitTests: XCTestCase {
    override func tearDown() {
        SessionListReadsURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SessionListReadsURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    /// Completed, Trash and All carry a limit whoever asks — a workspace page, as the web's list
    /// (`SESSION_PAGE_SIZE`, 40) — and name the workspace when the caller does.
    func testEveryCompletedTrashAndAllReadCarriesALimit() async throws {
        let recorder = QueryRecorder()
        SessionListReadsURLProtocol.handler = { recorder.append($0); return Data("[]".utf8) }

        for view in [SessionView.completed, .trash, .all] {
            _ = try await client().listSessions(view: view)
            _ = try await client().listSessions(view: view, workspaceId: "w1")
        }

        XCTAssertEqual(SessionListPage.size, 40)
        XCTAssertEqual(recorder.sent, [
            ["view": "completed", "limit": "40"], ["view": "completed", "workspaceId": "w1", "limit": "40"],
            ["view": "trash", "limit": "40"], ["view": "trash", "workspaceId": "w1", "limit": "40"],
            ["view": "all", "limit": "40"], ["view": "all", "workspaceId": "w1", "limit": "40"],
        ])
    }

    /// A caller's own page size is the one sent: a flat list's longer page, a scheduled chat's history
    /// (web's 100) and a project's own Completed members.
    func testACallersOwnLimitIsTheOneSent() async throws {
        let recorder = QueryRecorder()
        SessionListReadsURLProtocol.handler = { recorder.append($0); return Data("[]".utf8) }

        _ = try await client().listSessions(view: .completed, workspaceId: "w1", limit: 80)
        _ = try await client().listSessions(view: .completed, limit: SessionListPage.scheduledHistory)
        _ = try await client().listSessions(view: .completed, projectId: "p1", limit: SessionListPage.projectCap)

        XCTAssertEqual(recorder.sent, [
            ["view": "completed", "workspaceId": "w1", "limit": "80"],
            ["view": "completed", "limit": "100"],
            ["view": "completed", "projectId": "p1", "limit": "500"],
        ])
    }

    /// The project-placement read the paged Completed list makes for the projects its page names
    /// (web `projectPlacementQuery`): one request for all of them, Trash read as Open, none when the
    /// page names no project.
    func testProjectPlacementAsksForThePagesProjectsInOneRead() async throws {
        let recorder = QueryRecorder()
        SessionListReadsURLProtocol.handler = { request in
            recorder.append(request)
            return Data(#"{"projects":[{"projectId":"P1","sessionCount":3,"waiting":[],"coordinator":{"id":"C1","status":"SUCCEEDED","agentId":"W2","projectMembership":{"projectId":"P1","projectTitle":"Ship it","projectStatus":"OPEN","role":"COORDINATOR"}}}]}"#.utf8)
        }

        let answers = try await client().projectPlacement(view: .completed, projectIds: ["P1", "P2"])
        _ = try await client().projectPlacement(view: .trash, projectIds: ["P1"])
        let none = try await client().projectPlacement(view: .completed, projectIds: [])

        XCTAssertEqual(recorder.sent, [["view": "completed", "projectIds": "P1,P2"],
                                       ["view": "open", "projectIds": "P1"]])
        XCTAssertTrue(none.isEmpty)
        XCTAssertEqual(answers.map(\.projectId), ["P1"])
        XCTAssertEqual(ProjectPlacement.sessions(answers).map(\.id), ["C1"])
        XCTAssertEqual(answers.first?.coordinator?.agentId, "W2")
    }

    /// The projects a page names, sorted and once each; a Trash list names none (web `sessionProjectIds`).
    func testTheProjectsAPageNames() throws {
        let rows = try JSONDecoder().decode([Session].self, from: Data(#"""
        [{"id":"a","status":"SUCCEEDED","projectMembership":{"projectId":"P2","projectTitle":"B","projectStatus":"OPEN","role":"TASK"}},
         {"id":"b","status":"SUCCEEDED"},
         {"id":"c","status":"SUCCEEDED","projectMembership":{"projectId":"P1","projectTitle":"A","projectStatus":"OPEN","role":"TASK"}},
         {"id":"d","status":"SUCCEEDED","projectMembership":{"projectId":"P2","projectTitle":"B","projectStatus":"OPEN","role":"TASK"}}]
        """#.utf8))
        XCTAssertEqual(ProjectPlacement.projectIds(in: rows, view: .completed), ["P1", "P2"])
        XCTAssertEqual(ProjectPlacement.projectIds(in: rows, view: .trash), [])
    }

    /// The Open list's whole read is versioned and stays as it was: no limit unless asked.
    func testTheOpenListSendsNoLimitUnlessAsked() async throws {
        let recorder = QueryRecorder()
        SessionListReadsURLProtocol.handler = { recorder.append($0); return Data("[]".utf8) }

        _ = try await client().listSessions(view: .open)

        XCTAssertEqual(recorder.sent, [["view": "open"]])
    }
}

/// `GET /sessions/listing` on the wire: what the read asks, and its pages decoded.
final class SessionListingPageTests: XCTestCase {
    override func tearDown() {
        SessionListReadsURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SessionListReadsURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    /// A first page of the workspace's list: both kinds of entry, and folders from a server with
    /// `waitingCount` and `preview` (F1, F2) and from one before them (F3).
    private static let firstPage = #"""
    {"folders":[
       {"folderId":"F1","rowCount":57,"needsYou":2,"running":false,"jobs":true,"waiting":true,"queued":true,
        "waitingCount":3,"preview":{"title":"Fix login","timestamp":"2026-12-19T08:00:00.000Z","needsYou":false}},
       {"folderId":"F2","rowCount":0,"needsYou":0,"running":false,"jobs":false,"waiting":false,"queued":false,
        "waitingCount":0,"preview":null},
       {"folderId":"F3","rowCount":4,"needsYou":0,"running":true,"jobs":false}],
     "entries":[
       {"kind":"session","session":{"id":"S1","status":"SUCCEEDED","projectMembership":
         {"projectId":"P2","projectTitle":"B","projectStatus":"OPEN","role":"TASK"}}},
       {"kind":"project","projectId":"P1","placedAt":"2026-12-18T10:00:00.000Z","spokeAt":"2026-12-18T11:00:00.000Z",
        "memberCount":6,"running":true,"jobs":false,"coordinator":{"id":"C1","status":"AWAITING_INPUT"}},
       {"kind":"project","projectId":"P3","placedAt":"2026-12-17T10:00:00.000Z","spokeAt":"2026-12-17T11:00:00.000Z",
        "memberCount":1,"running":false,"jobs":true,"coordinator":null},
       {"kind":"session","session":{"id":"S2","status":"SUCCEEDED"}}],
     "next":"p.3.1766052000000.1.1766052000000.P3"}
    """#

    private func decode(_ json: String) throws -> SessionListingPage {
        try JSONDecoder().decode(SessionListingPage.self, from: Data(json.utf8))
    }

    func testAPageDecodesSessionAndProjectEntriesInOrder() throws {
        let page = try decode(Self.firstPage)
        XCTAssertEqual(page.next, "p.3.1766052000000.1.1766052000000.P3")
        XCTAssertFalse(page.restarted, "absent unless the list started again")

        guard page.entries.count == 4,
              case .session(let first) = page.entries[0], case .project(let held) = page.entries[1],
              case .project(let alone) = page.entries[2], case .session(let last) = page.entries[3] else {
            return XCTFail("\(page.entries)")
        }
        XCTAssertEqual([first.id, last.id], ["S1", "S2"])
        XCTAssertEqual(held.projectId, "P1")
        XCTAssertEqual(held.placedAt, "2026-12-18T10:00:00.000Z")
        XCTAssertEqual(held.spokeAt, "2026-12-18T11:00:00.000Z")
        XCTAssertEqual(held.memberCount, 6)
        XCTAssertTrue(held.running)
        XCTAssertFalse(held.jobs)
        XCTAssertEqual(held.coordinator?.id, "C1")
        XCTAssertEqual(alone, SessionListingProject(projectId: "P3", placedAt: "2026-12-17T10:00:00.000Z",
                                                    spokeAt: "2026-12-17T11:00:00.000Z", memberCount: 1, jobs: true))
    }

    func testFolderTalliesDecodeWithAndWithoutTheNewerFields() throws {
        XCTAssertEqual(try decode(Self.firstPage).folders, [
            SessionListingFolder(folderId: "F1", rowCount: 57, needsYou: 2, jobs: true, waiting: true, queued: true,
                                 waitingCount: 3,
                                 preview: SessionFolderPreview(title: "Fix login", timestamp: "2026-12-19T08:00:00.000Z")),
            SessionListingFolder(folderId: "F2", rowCount: 0, waitingCount: 0),
            SessionListingFolder(folderId: "F3", rowCount: 4, running: true),
        ])
        // A preview that waits on you carries no timestamp.
        let waits = try decode(#"""
        {"folders":[{"folderId":"F","rowCount":1,"needsYou":1,"running":false,"jobs":false,
          "preview":{"title":"Pick one","timestamp":null,"needsYou":true}}],"entries":[],"next":null}
        """#)
        XCTAssertEqual(waits.folders?.first?.preview, SessionFolderPreview(title: "Pick one", needsYou: true))
    }

    /// The last page has no `next`, a folder's page no `folders`; a restarted one says so.
    func testTheLastPageAndARestartedOne() throws {
        XCTAssertEqual(try decode(#"{"entries":[],"next":null}"#), SessionListingPage(entries: []))
        let restarted = try decode(#"{"folders":[],"entries":[],"next":"c.1","restarted":true}"#)
        XCTAssertEqual(restarted, SessionListingPage(folders: [], entries: [], next: "c.1", restarted: true))
    }

    func testAnUnknownKindIsADecodingError() {
        XCTAssertThrowsError(try decode(#"{"entries":[{"kind":"other"}],"next":null}"#))
    }

    /// The read names the workspace, the view and a page's limit, and the folder and cursor when given.
    func testTheReadsPathAndQuery() async throws {
        let recorder = QueryRecorder()
        let paths = PathRecorder()
        SessionListReadsURLProtocol.handler = { request in
            recorder.append(request)
            paths.append(request)
            return Data(Self.firstPage.utf8)
        }

        let page = try await client().sessionListing(workspaceId: "w1", view: .completed)
        _ = try await client().sessionListing(workspaceId: "w1", view: .all, folderId: "F1", limit: 20, after: page.next)
        _ = try await client().sessionListing(workspaceId: "w1", view: .open, folderId: "F1")

        XCTAssertEqual(page, try decode(Self.firstPage))
        XCTAssertEqual(paths.sent, Array(repeating: "GET /api/sessions/listing", count: 3))
        XCTAssertEqual(recorder.sent, [
            ["workspaceId": "w1", "view": "completed", "limit": "40"],
            ["workspaceId": "w1", "view": "all", "folderId": "F1", "limit": "20",
             "after": "p.3.1766052000000.1.1766052000000.P3"],
            ["workspaceId": "w1", "view": "open", "folderId": "F1", "limit": "40"],
        ])
    }

    /// The projects a page names: its project entries' and its session entries' own, sorted, once each.
    func testTheProjectsListingEntriesName() throws {
        let entries = try decode(Self.firstPage).entries
        XCTAssertEqual(ProjectPlacement.projectIds(in: entries + entries), ["P1", "P2", "P3"])
    }
}

/// One read of a list on the wire at a time, and no identical read straight after a timeout.
@MainActor
final class SingleFlightReadTests: XCTestCase {
    /// Three reads of the Completed list asked together are one read: the other two wait for its
    /// answer. At most one is ever in flight.
    func testAtMostOneCompletedReadIsInFlight() async throws {
        let reads = SingleFlightRead<String, [String]>()
        var started = 0
        var inFlight = 0
        var mostInFlight = 0
        var release: CheckedContinuation<Void, Never>?
        let body: () async throws -> [String] = {
            started += 1
            inFlight += 1
            mostInFlight = max(mostInFlight, inFlight)
            await withCheckedContinuation { release = $0 }
            inFlight -= 1
            return ["S1"]
        }

        let first = Task { try await reads.read("completed", body) }
        while release == nil { await Task.yield() }
        XCTAssertTrue(reads.isInFlight("completed"))
        let second = Task { try await reads.read("completed", body) }
        let third = Task { try await reads.read("completed", body) }
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(started, 1, "a read asked for while the same one is on the wire sends nothing")

        release?.resume()
        let answers = try await [first.value, second.value, third.value]
        XCTAssertEqual(answers, [["S1"], ["S1"], ["S1"]])
        XCTAssertEqual(started, 1)
        XCTAssertEqual(mostInFlight, 1)
        XCTAssertFalse(reads.isInFlight("completed"))

        // Once it has answered, the next read goes out.
        release = nil
        let next = Task { try await reads.read("completed", body) }
        while release == nil { await Task.yield() }
        release?.resume()
        _ = try await next.value
        XCTAssertEqual(started, 2)
    }

    /// Different lists are different reads.
    func testDifferentListsDoNotWaitForEachOther() async throws {
        let reads = SingleFlightRead<String, Int>()
        var started = 0
        let a = try await reads.read("completed|w1") { started += 1; return 1 }
        let b = try await reads.read("trash|w1") { started += 1; return 2 }
        XCTAssertEqual([a, b], [1, 2])
        XCTAssertEqual(started, 2)
    }

    /// A read the client gave up on (URLError.timedOut) is not asked again at once: the identical
    /// read throws `CoolingDown` without going out for `SessionListPage.timeoutCooldown` (60 s), and
    /// goes out again after it.
    func testNoImmediateIdenticalReReadAfterAClientTimeout() async throws {
        var clock = Date(timeIntervalSince1970: 1_000_000)
        let reads = SingleFlightRead<String, [String]>(now: { clock })
        var sent = 0
        var timesOut = true
        let body: () async throws -> [String] = {
            sent += 1
            if timesOut { throw URLError(.timedOut) }
            return ["S1"]
        }

        do {
            _ = try await reads.read("completed", body)
            XCTFail("the read timed out")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .timedOut)
        }
        XCTAssertEqual(sent, 1)

        for seconds in [0.0, 1, 4, 30, 59] {
            clock = Date(timeIntervalSince1970: 1_000_000 + seconds)
            do {
                _ = try await reads.read("completed", body)
                XCTFail("re-read \(seconds) s after the timeout")
            } catch let cooling as SingleFlightRead<String, [String]>.CoolingDown {
                XCTAssertEqual(cooling.until, Date(timeIntervalSince1970: 1_000_000 + SessionListPage.timeoutCooldown))
            }
        }
        XCTAssertEqual(sent, 1, "no identical read went out within the cooldown")

        // Another list is not held back.
        _ = try? await reads.read("trash", body)
        XCTAssertEqual(sent, 2)

        timesOut = false
        clock = Date(timeIntervalSince1970: 1_000_000 + SessionListPage.timeoutCooldown)
        let answer = try await reads.read("completed", body)
        XCTAssertEqual(answer, ["S1"])
        XCTAssertEqual(sent, 3)
    }

    /// Any other failure is no reason to wait: the next read goes out.
    func testOtherFailuresDoNotHoldTheNextRead() async throws {
        let reads = SingleFlightRead<String, Int>()
        var sent = 0
        _ = try? await reads.read("completed") { sent += 1; throw APIError.http(status: 500, body: nil) }
        _ = try? await reads.read("completed") { sent += 1; throw URLError(.networkConnectionLost) }
        let answer = try await reads.read("completed") { sent += 1; return 7 }
        XCTAssertEqual(answer, 7)
        XCTAssertEqual(sent, 3)
    }
}

/// A Completed / Trash / All page's poll (`ViewPoll` over `PollSchedule.step`) with the control
/// stream down: a backoff to 120 s instead of a read every 4 s, and one read once it is back.
final class SessionListStreamDownPollTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 3_000_000)

    /// Drive the page's poll one second at a time, exactly as `ViewPoll.run` does, and return the
    /// seconds it read at. `live(t)` is the stream's state at second t.
    private func reads(through end: Int, streamDown: PollSchedule.StreamDownBackoff? = SessionListPage.streamDown,
                       failures: Int = 0, live: (Int) -> Bool) -> [Int] {
        // The page's own first read, at 0.
        var schedule = PollSchedule(interval: 4, streamDown: streamDown, lastReadAt: start)
        var read: [Int] = []
        for t in 1...end {
            if schedule.step(at: start.addingTimeInterval(TimeInterval(t)), live: live(t),
                             visible: true, failures: failures) {
                read.append(t)
            }
        }
        return read
    }

    /// Five simulated minutes with the stream down: four Completed reads after the page's first —
    /// at 15, 45, 105 and 225 s — so at most 5 reads in all, against 75 at the old 4 s cadence.
    func testFiveMinutesWithTheStreamDownMakeAtMostFiveCompletedReads() {
        let down = reads(through: 300) { _ in false }
        XCTAssertEqual(down, [15, 45, 105, 225])
        XCTAssertLessThanOrEqual(1 + down.count, 5, "the page's first read and the polls after it")

        let old = reads(through: 300, streamDown: nil) { _ in false }
        XCTAssertEqual(old.count, 75, "what the page did before: a read every 4 s")
    }

    /// The backoff never waits less than 60 s once it has grown, and stops at 120 s.
    func testTheBackoffGrowsToItsCap() {
        let down = reads(through: 1_000) { _ in false }
        let waits = zip([0] + down, down).map { $1 - $0 }
        XCTAssertEqual(Array(waits.prefix(4)), [15, 30, 60, 120])
        XCTAssertTrue(waits.dropFirst(3).allSatisfy { $0 == 120 }, "\(waits)")
        XCTAssertGreaterThanOrEqual(SessionListPage.streamDown.cap, 60)
    }

    /// The stream coming back is one read a second later, then the live safety read a minute after it.
    func testTheStreamComingBackIsOneRead() {
        let read = reads(through: 200) { $0 >= 100 }
        XCTAssertEqual(read, [15, 45, 101, 161])
    }

    /// Reads failing while the stream is down wait at least as long as the failures say.
    func testFailingReadsWhileDownBackOffNoFaster() {
        let read = reads(through: 300, failures: 3) { _ in false }
        XCTAssertEqual(read, [30, 60, 120, 240])
    }

    /// Down again after it came back: the backoff starts over from 15 s after the last read — so the
    /// drop at 150, 49 s after it, reads at once — then 30 and 60.
    func testTheBackoffStartsOverAfterTheStreamReturns() {
        let read = reads(through: 260) { !(0..<100 ~= $0) && !(150..<300 ~= $0) }
        XCTAssertEqual(read, [15, 45, 101, 150, 180, 240])
    }
}
