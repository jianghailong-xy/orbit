import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class WikiAPIURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, body: String))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let result = Self.handler?(request) ?? (status: 500, body: "")
        let response = HTTPURLResponse(url: request.url!, statusCode: result.status,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(result.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class WikiRequestLog: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []

    func record(_ request: URLRequest) {
        guard let url = request.url else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.query.map { "?\($0)" } ?? ""
        lock.lock()
        lines.append("\(request.httpMethod ?? "?") \(url.path)\(query)")
        lock.unlock()
    }

    var all: [String] {
        lock.lock()
        defer { lock.unlock() }
        return lines
    }
}

/// Each read and write hits the route `wiki.controller.ts` serves for it — the user door, which is
/// the only one that decides.
final class WikiAPIClientTests: XCTestCase {
    override func tearDown() {
        WikiAPIURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WikiAPIURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    func testEveryCallHitsItsRoute() async throws {
        let log = WikiRequestLog()
        WikiAPIURLProtocol.handler = { request in
            log.record(request)
            switch request.url?.path ?? "" {
            case "/api/wiki/spaces": return (200, WikiFixtures.spaces)
            case "/api/wiki/spaces/S1": return (200, WikiFixtures.space)
            case "/api/wiki/spaces/S1/entries": return (200, WikiFixtures.entries)
            case "/api/wiki/spaces/S1/timeline": return (200, WikiFixtures.timeline)
            case "/api/wiki/review": return (200, WikiFixtures.review)
            case "/api/wiki/entries/E1": return (200, WikiFixtures.entryDetail)
            case "/api/wiki/search": return (200, #"{"q":"redaction","semantic":false,"hits":[]}"#)
            case "/api/wiki/changesets/C1/decide": return (200, #"{"id":"C1","status":"settled","ops":[]}"#)
            case "/api/wiki/changesets/C1":
                return (200, #"{"id":"C1","status":"settled","ops":[],"appliedByMode":"automatic","entries":[],"counts":{"applied":0,"auto":0,"unreviewed":0,"rejectedByCheck":0,"toReview":0},"revertible":false,"revert":null}"#)
            case "/api/wiki/spaces/S1/changesets": return (200, #"{"changesetId":"C2","replayed":false,"ops":[]}"#)
            case "/api/wiki/spaces/S1/workspaces":
                return (200, #"{"workspaces":[{"id":"W1","name":"shop-cli @ EU","runner":"build-01","inWiki":false}],"addable":[{"id":"W2","name":"notes","runner":null,"inWiki":false}]}"#)
            case "/api/wiki/spaces/S1/workspaces/W1": return (200, "{}")
            default: return (404, "")
            }
        }
        let api = client()
        let spaces = try await api.wikiSpaces()
        _ = try await api.wikiSpace("S1")
        _ = try await api.wikiEntries(spaceID: "S1")
        _ = try await api.wikiTimeline(spaceID: "S1")
        _ = try await api.wikiReview()
        _ = try await api.wikiReview(spaceID: "S1")
        let detail = try await api.wikiEntry("E1")
        let run = try await api.wikiChangeset("C1")
        _ = try await api.wikiSearch("redaction", spaceID: "S1")
        let decided = try await api.decideWikiChangeset(
            "C1", WikiDecideRequest(decisions: [WikiDecision(opId: "O1", action: .accept)]))
        _ = try await api.submitWikiChangeset(
            spaceID: "S1", WikiChangesetRequest(ops: [.retire(entryId: "E1", baseRevision: 2, reason: "r")],
                                                rationale: "Retired from the iOS app"))
        let workspaces = try await api.wikiSpaceWorkspaces("S1")
        try await api.addWikiWorkspace(spaceID: "S1", workspaceID: "W2")
        try await api.leaveWikiWorkspaceOut(spaceID: "S1", workspaceID: "W1")

        XCTAssertEqual(workspaces.workspaces, [WikiSpaceWorkspaceRow(id: "W1", name: "shop-cli @ EU", runner: "build-01", inWiki: false)])
        XCTAssertEqual(workspaces.addable, [WikiSpaceWorkspaceRow(id: "W2", name: "notes", runner: nil, inWiki: false)])
        XCTAssertEqual(spaces.count, 2)
        XCTAssertEqual(detail.entry.id, WikiFixtures.pitfallID)
        XCTAssertEqual(decided.status, .settled)
        XCTAssertEqual(run.appliedByMode, .automatic)
        XCTAssertFalse(run.revertible)
        XCTAssertEqual(log.all, [
            "GET /api/wiki/spaces",
            "GET /api/wiki/spaces/S1?include=usage",
            "GET /api/wiki/spaces/S1/entries?limit=200",
            "GET /api/wiki/spaces/S1/timeline",
            "GET /api/wiki/review",
            "GET /api/wiki/review?space=S1",
            "GET /api/wiki/entries/E1?include=sources,history,exposure",
            "GET /api/wiki/changesets/C1",
            "GET /api/wiki/search?q=redaction&include=topics,docs&space=S1",
            "POST /api/wiki/changesets/C1/decide",
            "POST /api/wiki/spaces/S1/changesets",
            "GET /api/wiki/spaces/S1/workspaces",
            "POST /api/wiki/spaces/S1/workspaces",
            "DELETE /api/wiki/spaces/S1/workspaces/W1",
        ])
    }

    /// Trash's four calls (contract `space.trash`): the move answers when the wiki goes for good, the restore the wiki as
    /// its own read does, the permanent delete nothing to read, and the list every wiki in Trash.
    func testTrashCallsHitTheirRoutesAndDecode() async throws {
        let log = WikiRequestLog()
        WikiAPIURLProtocol.handler = { request in
            log.record(request)
            switch (request.httpMethod ?? "", request.url?.path ?? "") {
            case ("DELETE", "/api/wiki/spaces/S1"):
                return (200, #"{"spaceId":"S1","deletedAt":"2026-11-07T12:00:00.000Z","purgeAt":"2027-11-07T12:00:00.000Z"}"#)
            case ("POST", "/api/wiki/spaces/S1/restore"): return (200, WikiFixtures.space)
            case ("DELETE", "/api/wiki/spaces/S1/purge"): return (200, #"{"spaceId":"S1"}"#)
            case ("GET", "/api/wiki/trash"):
                return (200, #"{"spaces":[{"id":"S1","slug":"orbit-vllm-preview","title":"orbit · vLLM preview","repoUrlNorm":null,"deletedAt":"2026-11-07T12:00:00.000Z","purgeAt":"2027-11-07T12:00:00.000Z","entries":11138},{"id":"S2","slug":"orbit","title":"orbit","repoUrlNorm":"github.com/jianghailong-xy/orbit","deletedAt":"2026-10-02T12:00:00.000Z","purgeAt":"2027-10-02T12:00:00.000Z","entries":5120}]}"#)
            default: return (404, "")
            }
        }
        let api = client()
        let moved = try await api.moveWikiSpaceToTrash("S1")
        let restored = try await api.restoreWikiSpace("S1")
        try await api.purgeWikiSpace("S1")
        let trash = try await api.wikiTrash()

        XCTAssertEqual(moved, WikiTrashMove(spaceId: "S1", deletedAt: "2026-11-07T12:00:00.000Z", purgeAt: "2027-11-07T12:00:00.000Z"))
        XCTAssertEqual(restored.slug, "orbit")
        XCTAssertEqual(trash.spaces, [
            WikiTrashRow(id: "S1", slug: "orbit-vllm-preview", title: "orbit · vLLM preview", deletedAt: "2026-11-07T12:00:00.000Z",
                         purgeAt: "2027-11-07T12:00:00.000Z", entries: 11138),
            WikiTrashRow(id: "S2", slug: "orbit", title: "orbit", repoUrlNorm: "github.com/jianghailong-xy/orbit",
                         deletedAt: "2026-10-02T12:00:00.000Z", purgeAt: "2027-10-02T12:00:00.000Z", entries: 5120),
        ])
        XCTAssertEqual(log.all, [
            "DELETE /api/wiki/spaces/S1",
            "POST /api/wiki/spaces/S1/restore",
            "DELETE /api/wiki/spaces/S1/purge",
            "GET /api/wiki/trash",
        ])
    }

    func testMakingAWikiPostsToTheSpaces() async throws {
        let log = WikiRequestLog()
        WikiAPIURLProtocol.handler = { request in
            log.record(request)
            return (201, WikiFixtures.space)
        }
        let space = try await client().createWikiSpace(
            WikiSpaceCreate(title: "orbit", repoUrl: "https://github.com/jianghailong-xy/orbit.git",
                            maintenance: WikiMaintenanceUpdate(enabled: true, workspaceId: "W1", dailyRunLimit: 8, lookbackDays: .some(14))))
        XCTAssertEqual(space.slug, "orbit")
        XCTAssertEqual(log.all, ["POST /api/wiki/spaces"])
    }

    func testWikiReviewPaginatesAcrossCursorPages() async throws {
        let log = WikiRequestLog()
        WikiAPIURLProtocol.handler = { request in
            log.record(request)
            let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let cursor = query.first(where: { $0.name == "cursor" })?.value
            switch cursor {
            case nil:
                return (200, #"[{"id":"C1","spaceId":"S1","origin":"maintenance","status":"pending","ops":[]},{"id":"C2","spaceId":"S1","origin":"maintenance","status":"pending","ops":[]}]"#)
            case "C2":
                return (200, #"[{"id":"C3","spaceId":"S1","origin":"maintenance","status":"pending","ops":[]}]"#)
            default:
                return (200, "[]")
            }
        }
        let rows = try await client().wikiReview(spaceID: "S1", pageSize: 2)
        XCTAssertEqual(rows.map(\.id), ["C1", "C2", "C3"])
        XCTAssertEqual(log.all, [
            "GET /api/wiki/review?space=S1&limit=2",
            "GET /api/wiki/review?space=S1&limit=2&cursor=C2",
        ])
    }
}
