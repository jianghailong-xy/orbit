import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

/// The transport for the workspace list's Completed read: answers each request after `delay`, or
/// fails it as the client's own timeout, and counts what was sent and how much was on the wire at once.
private final class CompletedListURLProtocol: URLProtocol, @unchecked Sendable {
    static let lock = NSLock()
    static var queries: [[String: String]] = []
    static var paths: [String] = []
    static var inFlight = 0
    static var mostInFlight = 0
    static var timesOut = false
    static var rows = 1
    /// Whether the page's rows are members of project P1, whose coordinator C1 runs in workspace W2.
    static var projectMembers = false
    static var placementQueries: [[String: String]] = []
    static let delay: TimeInterval = 0.4

    static func reset() {
        lock.lock()
        queries = []
        paths = []
        inFlight = 0
        mostInFlight = 0
        timesOut = false
        rows = 1
        projectMembers = false
        placementQueries = []
        lock.unlock()
    }

    static let membership = #","projectMembership":{"projectId":"P1","projectTitle":"Ship it","projectStatus":"OPEN","role":"TASK"}"#
    static let placement = #"{"projects":[{"projectId":"P1","sessionCount":2,"waiting":[],"coordinator":{"id":"C1","title":"Coordinate","status":"SUCCEEDED","lifecycleState":"COMPLETED","agentId":"W2","projectMembership":{"projectId":"P1","projectTitle":"Ship it","projectStatus":"OPEN","role":"COORDINATOR"}}}]}"#

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let items = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
        if request.url?.path == "/api/sessions/project-placement" {
            Self.lock.lock()
            Self.placementQueries.append(Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") }))
            Self.lock.unlock()
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(Self.placement.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        Self.lock.lock()
        Self.queries.append(Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") }))
        Self.paths.append(request.url?.path ?? "")
        Self.inFlight += 1
        Self.mostInFlight = max(Self.mostInFlight, Self.inFlight)
        let timesOut = Self.timesOut
        let rows = Self.rows
        let membership = Self.projectMembers ? Self.membership : ""
        // Each scope's rows carry its own lifecycle, or the client takes the server for one that
        // predates the scope and asks again under the legacy spelling.
        let state = items.first { $0.name == "view" }?.value == "trash" ? "TRASH" : "COMPLETED"
        Self.lock.unlock()
        DispatchQueue.global().asyncAfter(deadline: .now() + Self.delay) { [self] in
            Self.lock.lock()
            Self.inFlight -= 1
            Self.lock.unlock()
            if timesOut {
                client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
                return
            }
            let sessions = (0..<rows).map {
                #"{"id":"S\#($0)","title":"Done","status":"SUCCEEDED","lifecycleState":"\#(state)","agentId":"W1"\#(membership)}"#
            }
            let body = request.url?.path == "/api/sessions/listing"
                ? #"{"entries":["# + sessions.map { #"{"kind":"session","session":\#($0)}"# }.joined(separator: ",") + #"],"next":null}"#
                : "[" + sessions.joined(separator: ",") + "]"
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}
}

/// The workspace list's Completed read (`AgentsModel.loadSessions`), on the wire: a page of the
/// workspace with a limit, at most one on the wire, and not asked again straight after the client
/// gave up waiting for it.
@MainActor
final class CompletedListReadTests: XCTestCase {
    override func setUp() {
        super.setUp()
        CompletedListURLProtocol.reset()
    }

    private func model() -> AgentsModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CompletedListURLProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))
        return AgentsModel(api: api)
    }

    private let completed = SessionListScope(agentID: "W1", view: .completed)
    private let trash = SessionListScope(agentID: "W1", view: .trash)

    private var sent: [[String: String]] {
        CompletedListURLProtocol.lock.lock()
        defer { CompletedListURLProtocol.lock.unlock() }
        return CompletedListURLProtocol.queries
    }

    func testTheCompletedReadCarriesALimitAndTheWorkspace() async {
        let agents = model()
        await agents.loadSessions(completed, reset: true)

        XCTAssertEqual(sent, [["view": "completed", "workspaceId": "W1", "limit": "40"]])
        XCTAssertEqual(agents.agentSessions.map(\.id), ["S0"])
        XCTAssertEqual(CompletedListURLProtocol.paths, ["/api/sessions/listing"])
        XCTAssertFalse(agents.hasMore(completed), "a page with nothing after it is the whole list")
    }

    /// The page's first read, its poll and a row action's refresh falling together are one read.
    func testAtMostOneCompletedReadIsInFlight() async {
        let agents = model()
        let loads = (0..<3).map { _ in
            Task { await agents.loadSessions(completed) }
        }
        for load in loads { await load.value }

        XCTAssertEqual(sent.count, 1, "three loads at once sent \(sent.count) reads")
        XCTAssertEqual(CompletedListURLProtocol.mostInFlight, 1)
        XCTAssertEqual(agents.agentSessions.map(\.id), ["S0"])

        await agents.loadSessions(completed)
        XCTAssertEqual(sent.count, 2, "once it has answered, the next read goes out")
    }

    /// A read the client gave up on is not re-issued at once: the poll, a refresh or a pull right
    /// after it send nothing, and the rows on screen stay.
    func testNoImmediateIdenticalReReadAfterAClientTimeout() async {
        let agents = model()
        await agents.loadSessions(completed)
        XCTAssertEqual(agents.agentSessions.map(\.id), ["S0"])

        CompletedListURLProtocol.lock.lock()
        CompletedListURLProtocol.timesOut = true
        CompletedListURLProtocol.lock.unlock()
        await agents.loadSessions(completed)
        XCTAssertEqual(sent.count, 2)

        await agents.loadSessions(completed)
        await agents.reloadCurrentSessions()
        XCTAssertEqual(sent.count, 2, "no identical read went out straight after the timeout")
        XCTAssertEqual(agents.agentSessions.map(\.id), ["S0"], "the rows on screen stay")
    }

    /// A list whose first read timed out has nothing on its way, also when it is left and come back to
    /// while the identical read may not go out yet.
    func testAFailedFirstReadIsNotLeftLoading() async {
        CompletedListURLProtocol.lock.lock()
        CompletedListURLProtocol.timesOut = true
        CompletedListURLProtocol.lock.unlock()
        let agents = model()
        XCTAssertTrue(agents.isLoading(completed))
        await agents.loadSessions(completed, reset: true)
        XCTAssertFalse(agents.isLoading(completed))
        XCTAssertNotNil(agents.errorText)

        await agents.loadSessions(trash, reset: true)
        await agents.loadSessions(completed, reset: true)
        XCTAssertFalse(agents.isLoading(completed))
        XCTAssertEqual(sent.map { $0["view"] }, ["completed", "trash"])
    }

    /// Trash and a list by tag are read flat: a full page has more behind it, and its end reads the list a page longer.
    func testAFlatListReadsItsNextPageAsALongerOne() async {
        CompletedListURLProtocol.lock.lock()
        CompletedListURLProtocol.rows = SessionListPage.size
        CompletedListURLProtocol.lock.unlock()
        let agents = model()
        await agents.loadSessions(trash, reset: true)
        XCTAssertTrue(agents.hasMore(trash))

        await agents.loadNextPage(trash)
        XCTAssertEqual(sent.map { $0["limit"] }, ["40", "80"])
        XCTAssertEqual(agents.sessionLimit, 80)

        // Another list starts at a page again.
        let byTag = SessionListScope(agentID: "W1", view: .completed, byTag: true)
        await agents.loadSessions(byTag, reset: true)
        XCTAssertEqual(sent.last, ["view": "completed", "workspaceId": "W1", "limit": "40"])
        XCTAssertNil(agents.pages(byTag))
        XCTAssertEqual(Set(CompletedListURLProtocol.paths), ["/api/sessions"])
    }

    /// A project whose members this workspace's Completed page shows, coordinated from another
    /// workspace: the page no longer holds that coordinator, so the project's placement read brings
    /// it (bounded by the projects the page names), as the web's list does. The list then places the
    /// project as the web does: the member stays a row of its own here, marked with its project,
    /// and no project row stands in this workspace for a coordinator that runs elsewhere.
    func testACoordinatorInAnotherWorkspaceStillPlacesTheCompletedList() async throws {
        CompletedListURLProtocol.lock.lock()
        CompletedListURLProtocol.projectMembers = true
        CompletedListURLProtocol.lock.unlock()
        let agents = model()
        await agents.loadSessions(completed, reset: true)

        XCTAssertEqual(sent, [["view": "completed", "workspaceId": "W1", "limit": "40"]])
        CompletedListURLProtocol.lock.lock()
        let placementQueries = CompletedListURLProtocol.placementQueries
        CompletedListURLProtocol.lock.unlock()
        XCTAssertEqual(placementQueries, [["view": "completed", "projectIds": "P1"]])
        XCTAssertEqual(agents.agentSessions.map(\.id), ["S0"], "the page's own rows")
        let coordinator = try XCTUnwrap(agents.allProjectSessions.first { $0.id == "C1" },
                                        "workspace W2's coordinator is in what W1's Completed list groups by")
        XCTAssertEqual(coordinator.agentId, "W2")

        // The grouping the Completed list draws (AgentPanes.projectListing), from the model's pages.
        let inputs = SessionListInputs(workspaceID: "W1", sessions: agents.agentSessions, pages: agents.pages(completed),
                                       placements: agents.placements(completed), accountSessions: [],
                                       allSessions: agents.allProjectSessions, folders: [], projects: [], watches: [:],
                                       view: .completed, searching: false, runnerOffline: false)
        let listing = try XCTUnwrap(inputs.pagedListing(line: { SessionLine.make(for: $0, live: true) }))
        XCTAssertTrue(listing.projects.isEmpty, "no project row in W1 for a coordinator that runs in W2")
        XCTAssertEqual(listing.sessions.map(\.id), ["S0"])
        XCTAssertEqual(listing.marks["S0"]?.projectId, "P1")
    }

    /// The same in Open: the account's Open list holds every Open coordinator, but not one that was
    /// completed in another workspace. Its project's placement is read, so W1's Open member stays a
    /// row of its own, marked with the project, rather than a project row saying "No coordinator".
    func testACompletedCoordinatorInAnotherWorkspaceStillPlacesTheOpenList() async throws {
        let member = try JSONDecoder().decode(Session.self, from: Data("""
            {"id":"S0","title":"Work","status":"SUCCEEDED","lifecycleState":"OPEN","agentId":"W1"\(CompletedListURLProtocol.membership)}
            """.utf8))
        let agents = model()
        agents.refreshOpen = { [member] }
        await agents.loadSessions(SessionListScope(agentID: "W1", view: .open), reset: true)

        for _ in 0..<40 where !agents.allProjectSessions.contains(where: { $0.id == "C1" }) {
            try await Task.sleep(for: .milliseconds(50))
        }
        CompletedListURLProtocol.lock.lock()
        let placementQueries = CompletedListURLProtocol.placementQueries
        CompletedListURLProtocol.lock.unlock()
        XCTAssertEqual(placementQueries, [["view": "open", "projectIds": "P1"]])
        XCTAssertEqual(agents.agentSessions.map(\.id), ["S0"])

        let isCoordinator = { (session: Session) in session.projectMembership?.role == .coordinator }
        let listing = SessionProjectGrouping.listing(agents.agentSessions, folders: [], projects: [],
                                                     view: .open, byTag: false, workspaceID: "W1",
                                                     coordinators: agents.allProjectSessions.filter(isCoordinator),
                                                     contentSessions: [member])
        XCTAssertTrue(listing.projects.isEmpty, "no project row in W1 for a coordinator that ran in W2")
        XCTAssertEqual(listing.sessions.map(\.id), ["S0"])
        XCTAssertEqual(listing.marks["S0"]?.projectId, "P1")

        // The same list again asks nothing more.
        await agents.loadSessions(SessionListScope(agentID: "W1", view: .open))
        CompletedListURLProtocol.lock.lock()
        XCTAssertEqual(CompletedListURLProtocol.placementQueries.count, 1)
        CompletedListURLProtocol.lock.unlock()
    }
}
