import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
import OrbitKit
@testable import OrbitApp

private final class BriefReadsURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var routes: [String: Data] = [:]

    static func answer(_ routes: [String: Data]) {
        lock.lock()
        defer { lock.unlock() }
        self.routes = routes
    }

    private static func body(for path: String) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return routes[path]
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        let body = Self.body(for: url.path)
        let response = HTTPURLResponse(url: url, statusCode: body == nil ? 500 : 200,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body ?? Data())
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// The list answers but a row's own read does not: the Brief says it could not refresh (contract
/// §13.7), as the web's does, rather than dating old rows "Checked just now".
@MainActor
final class ProjectsBriefPartialFailureTests: XCTestCase {
    func testAFailedRowReadMakesTheBriefStaleUntilItAnswersAgain() async throws {
        let summary = ProjectSummary(id: "P1", title: "List safety", status: .open,
                                     attention: ProjectListAttention(userBlockers: 1, maxSeverity: .critical))
        let blocker = ProjectBlocker(id: "B1", kind: "OWNER_DECISION", owner: "USER", severity: "CRITICAL",
                                     requiredAction: "Allow background refresh?",
                                     firstSeenAt: "2026-08-22T18:10:40.000Z")
        let document = ProjectDocument(id: "P1", title: "List safety", blockers: ProjectBlockers(open: [blocker]))
        let list = try JSONEncoder().encode([summary])
        let lists = ["/api/projects": list, "/api/projects/sidebar": list]
        var all = lists
        all["/api/projects/P1"] = try JSONEncoder().encode(document)

        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [BriefReadsURLProtocol.self]
        let model = ProjectsModel(api: APIClient(baseURL: URL(string: "https://orbit.test")!,
                                                 tokenStore: InMemoryTokenStore(),
                                                 session: URLSession(configuration: configuration)))
        model.briefShown = true

        BriefReadsURLProtocol.answer(all)
        await model.load()
        XCTAssertFalse(model.briefInput(now: Date(), language: nil).refreshFailed)
        let goodAt = model.briefInput(now: Date(), language: nil).checkedAt

        BriefReadsURLProtocol.answer(lists)
        await model.load()
        let stale = model.briefInput(now: Date(), language: nil)
        XCTAssertTrue(stale.refreshFailed)
        XCTAssertEqual(stale.checkedAt, goodAt, "the time the kept rows were true at, not the list's")
        XCTAssertEqual(model.briefBlockers.values.first?.map(\.id), ["B1"], "the last answer is kept")

        BriefReadsURLProtocol.answer(all)
        await model.load()
        XCTAssertFalse(model.briefInput(now: Date(), language: nil).refreshFailed)
    }
}
