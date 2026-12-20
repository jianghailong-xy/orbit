import AppKit
import Foundation
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// A workspace W1 on the wire: 120 completed sessions in no folder, newer than everything else, 90 filed
/// in folder F and 2 in G. `GET /sessions/listing` answers as the server does: without `folderId` the
/// sessions in no folder and, on the first page, the folder tallies; with it, that folder's own.
private final class ListingURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var ids: [String: [String]] = [:]
    private static var sent: [(path: String, query: [String: String])] = []
    private static var restarts = false
    private static var delay: TimeInterval = 0

    static func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    static func reset() {
        withLock {
            ids = ["": (0..<120).map { "N\($0)" }, "F": (0..<90).map { "F\($0)" }, "G": ["G0", "G1"]]
            sent = []
            restarts = false
            delay = 0
        }
    }

    static var queries: [[String: String]] { withLock { sent.map(\.query) } }
    static var paths: Set<String> { withLock { Set(sent.map(\.path)) } }
    static func forget() { withLock { sent = [] } }
    /// The next page asked for after another is the first one again: the list's order changed.
    static func restart() { withLock { restarts = true } }
    static func slow(_ seconds: TimeInterval) { withLock { delay = seconds } }
    static func add(_ id: String, to folder: String) { withLock { ids[folder]?.insert(id, at: 0) } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let items = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
        let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        let (body, delay) = Self.withLock { () -> (String, TimeInterval) in
            Self.sent.append((request.url?.path ?? "", query))
            return (Self.answer(query), Self.delay)
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [self] in
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}

    private static func answer(_ query: [String: String]) -> String {
        let folder = query["folderId"] ?? ""
        let all = ids[folder] ?? []
        var start = query["after"].flatMap(Int.init) ?? 0
        let restarted = start > 0 && restarts
        if restarted { (start, restarts) = (0, false) }
        let end = min(all.count, start + (Int(query["limit"] ?? "") ?? 0))
        let filed = folder.isEmpty ? "null" : "\"\(folder)\""
        let entries = all[start..<end].map {
            #"{"kind":"session","session":{"id":"\#($0)","title":"\#($0)","status":"SUCCEEDED","lifecycleState":"COMPLETED","agentId":"W1","folderId":\#(filed)}}"#
        }
        var fields = [#""entries":[\#(entries.joined(separator: ","))]"#,
                      #""next":\#(end < all.count ? "\"\(end)\"" : "null")"#]
        if restarted { fields.append(#""restarted":true"#) }
        if folder.isEmpty && start == 0 {
            let tallies = ["F", "G"].map {
                #"{"folderId":"\#($0)","rowCount":\#(ids[$0]!.count),"needsYou":0,"running":false,"jobs":false}"#
            }
            fields.append(#""folders":[\#(tallies.joined(separator: ","))]"#)
        }
        return "{\(fields.joined(separator: ","))}"
    }
}

/// The Completed and All lists as `AgentsModel` pages them: each list — the workspace's own and every
/// folder page's — holds its own pages of `GET /sessions/listing`.
@MainActor
final class SessionListPagingTests: XCTestCase {
    private let workspace = SessionListScope(agentID: "W1", view: .completed)
    private let folder = SessionListScope(agentID: "W1", view: .completed, folderID: "F")
    private let other = SessionListScope(agentID: "W1", view: .completed, folderID: "G")

    override func setUp() {
        super.setUp()
        ListingURLProtocol.reset()
    }

    private func model() -> AgentsModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ListingURLProtocol.self]
        return AgentsModel(api: APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                                          session: URLSession(configuration: configuration)))
    }

    private func held(_ agents: AgentsModel, _ scope: SessionListScope) -> [String] {
        (agents.pages(scope) ?? []).rows.map(\.id)
    }

    private func ids(_ prefix: String, _ range: Range<Int>) -> [String] { range.map { "\(prefix)\($0)" } }

    private func tally(_ agents: AgentsModel, _ folderID: String) -> Int? {
        agents.pages(workspace)?.first?.folders?.first { $0.folderId == folderID }?.rowCount
    }

    /// What a folder page draws (`SessionFolderPage.projectListing`).
    private func drawn(_ agents: AgentsModel, _ scope: SessionListScope) -> SessionProjectListing? {
        SessionListInputs(workspaceID: scope.agentID, sessions: agents.agentSessions, pages: agents.pages(scope),
                          placements: agents.placements(scope), folderID: scope.folderID, accountSessions: [],
                          allSessions: [], folders: [SessionFolder(id: "F", workspaceId: "W1", name: "Folder")],
                          projects: [], watches: [:], view: scope.view, searching: false, runnerOffline: false)
            .pagedListing(line: { SessionLine.make(for: $0, live: true) })
    }

    /// A folder's page lists the folder's own sessions, however many newer ones the workspace has outside it.
    func testAFolderPageReadsItsOwnSessions() async {
        let agents = model()
        XCTAssertTrue(agents.isLoading(folder), "nothing read yet is not an empty folder")
        await agents.loadSessions(folder)

        XCTAssertEqual(ListingURLProtocol.paths, ["/api/sessions/listing"])
        XCTAssertEqual(ListingURLProtocol.queries, [["workspaceId": "W1", "view": "completed", "folderId": "F", "limit": "40"]])
        XCTAssertEqual(held(agents, folder), ids("F", 0..<40))
        XCTAssertEqual(drawn(agents, folder)?.entries.map(\.id), ids("F", 0..<40))
        XCTAssertFalse(agents.isLoading(folder))
        XCTAssertTrue(agents.hasMore(folder))

        let all = SessionListScope(agentID: "W1", view: .all, folderID: "F")
        await agents.loadSessions(all)
        XCTAssertEqual(ListingURLProtocol.queries.last, ["workspaceId": "W1", "view": "all", "folderId": "F", "limit": "40"])
        XCTAssertEqual(held(agents, all), ids("F", 0..<40))
    }

    /// The next page goes after the loaded ones, until the server has no more.
    func testTheNextPageIsAppendedUntilTheEnd() async {
        let agents = model()
        await agents.loadSessions(folder)
        await agents.loadNextPage(folder)
        XCTAssertEqual(ListingURLProtocol.queries.last,
                       ["workspaceId": "W1", "view": "completed", "folderId": "F", "limit": "40", "after": "40"])
        XCTAssertEqual(held(agents, folder), ids("F", 0..<80))

        await agents.loadNextPage(folder)
        XCTAssertEqual(held(agents, folder), ids("F", 0..<90))
        XCTAssertFalse(agents.hasMore(folder))
        XCTAssertFalse(agents.isLoadingMore(folder))

        ListingURLProtocol.forget()
        await agents.loadNextPage(folder)
        XCTAssertEqual(ListingURLProtocol.queries, [], "nothing after the last page")
    }

    func testAPageOnItsWayIsNotAskedForAgain() async {
        let agents = model()
        await agents.loadSessions(folder)
        ListingURLProtocol.forget()
        ListingURLProtocol.slow(0.2)
        let first = Task { await agents.loadNextPage(folder) }
        while !agents.isLoadingMore(folder) { await Task.yield() }
        await agents.loadNextPage(folder)
        await first.value
        XCTAssertEqual(ListingURLProtocol.queries.map { $0["after"] }, ["40"])
        XCTAssertEqual(held(agents, folder), ids("F", 0..<80))
    }

    /// The end of a drawn list reads one page each time it is scrolled to, and nothing past the last.
    func testScrollingToTheEndReadsTheNextPage() async throws {
        let agents = model()
        await agents.loadSessions(folder)
        ListingURLProtocol.forget()
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 320, height: 400), styleMask: [.titled],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: EndedList(agents: agents, scope: folder))
        window.orderFrontRegardless()
        defer { window.close() }
        func after() -> [String?] { ListingURLProtocol.queries.map { $0["after"] } }

        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(after(), [], "the end is not on screen yet")

        try await scrollToEnd(window)
        XCTAssertEqual(after(), ["40"], "one page, not the whole list")
        XCTAssertEqual(held(agents, folder), ids("F", 0..<80))

        try await scrollToEnd(window)
        XCTAssertEqual(after(), ["40", "80"])
        XCTAssertEqual(held(agents, folder), ids("F", 0..<90))
        XCTAssertNil(agents.listEnd(folder))

        try await scrollToEnd(window)
        XCTAssertEqual(after(), ["40", "80"], "nothing after the last page")
    }

    private func scrollToEnd(_ window: NSWindow) async throws {
        func table(in view: NSView) -> NSTableView? {
            view as? NSTableView ?? view.subviews.lazy.compactMap { table(in: $0) }.first
        }
        let list = try XCTUnwrap(window.contentView.flatMap { table(in: $0) })
        list.scrollRowToVisible(list.numberOfRows - 1)
        try await Task.sleep(for: .seconds(1))
    }

    /// An answer that starts the list over takes the place of the pages read before it.
    func testARestartedAnswerReplacesThePages() async {
        let agents = model()
        await agents.loadSessions(folder)
        await agents.loadNextPage(folder)
        XCTAssertEqual(agents.pages(folder)?.count, 2)

        ListingURLProtocol.add("New", to: "F")
        ListingURLProtocol.restart()
        await agents.loadNextPage(folder)
        XCTAssertEqual(agents.pages(folder)?.count, 1)
        XCTAssertEqual(held(agents, folder), ["New"] + ids("F", 0..<39))

        // Under a refresh too.
        await agents.loadNextPage(folder)
        ListingURLProtocol.restart()
        await agents.loadSessions(folder)
        XCTAssertEqual(held(agents, folder), ["New"] + ids("F", 0..<39))
    }

    /// A poll reads every loaded page again, from the start; one that lands under a next page keeps it.
    func testARefreshReadsTheLoadedPagesAgain() async {
        let agents = model()
        await agents.loadSessions(folder)
        await agents.loadNextPage(folder)
        ListingURLProtocol.forget()
        ListingURLProtocol.add("New", to: "F")
        await agents.reloadCurrentSessions()
        XCTAssertEqual(ListingURLProtocol.queries.map { $0["after"] }, [nil, "40"])
        XCTAssertEqual(held(agents, folder), ["New"] + ids("F", 0..<79))

        ListingURLProtocol.slow(0.1)
        async let refresh: Void = agents.loadSessions(folder)
        async let next: Void = agents.loadNextPage(folder)
        _ = await (refresh, next)
        XCTAssertEqual(held(agents, folder), ["New"] + ids("F", 0..<90))
    }

    /// The iPhone keeps the workspace's list mounted under a pushed folder page: neither's loads touch the other.
    func testTheWorkspacesListSurvivesAFolderPagesLoads() async {
        let agents = model()
        await agents.loadSessions(workspace, reset: true)
        await agents.loadNextPage(workspace)
        let pages = agents.pages(workspace)
        XCTAssertEqual(held(agents, workspace), ids("N", 0..<80))
        XCTAssertEqual(tally(agents, "F"), 90)
        XCTAssertEqual(drawn(agents, workspace)?.folders.map(\.sessionCount), [90], "no session of F is loaded")

        await agents.loadSessions(folder)
        await agents.loadNextPage(folder)
        XCTAssertEqual(agents.pages(workspace), pages)
        XCTAssertEqual(held(agents, folder), ids("F", 0..<80))
        // The app finds the rows of both.
        XCTAssertEqual(Set(agents.agentSessions.map(\.id)), Set(ids("N", 0..<80) + ids("F", 0..<80)))

        await agents.loadSessions(workspace, reset: true)
        XCTAssertEqual(held(agents, folder), ids("F", 0..<80), "back on the list, the folder keeps its pages")
    }

    /// The workspace's Completed list loads the 40 newest sessions, none of them filed; its folder rows are the
    /// server's tallies, so F and G are listed at their full counts with no row of theirs loaded, and the Move
    /// panel counts them as those rows do.
    func testAWorkspacesFolderRowsAndMoveCountsAreTheServersTallies() async {
        let agents = model()
        await agents.loadSessions(workspace, reset: true)
        XCTAssertEqual(held(agents, workspace), ids("N", 0..<40))

        let folders = [SessionFolder(id: "F", workspaceId: "W1", name: "Folder"),
                       SessionFolder(id: "G", workspaceId: "W1", name: "Group")]
        let listing = SessionListInputs(workspaceID: "W1", sessions: [], pages: agents.pages(workspace),
                                        placements: agents.placements(workspace), accountSessions: [], allSessions: [],
                                        folders: folders, projects: [], watches: [:], view: .completed,
                                        searching: false, runnerOffline: false)
            .pagedListing(line: { SessionLine.make(for: $0, live: true) })
        XCTAssertEqual(listing?.folders.map(\.id), ["F", "G"])
        XCTAssertEqual(listing?.folders.map(\.sessionCount), [90, 2])

        let moved = agents.pages(workspace)!.rows[0]
        let options = SessionMoveLogic.folderOptions(for: moved, workspaceID: "W1", folders: folders,
                                                     listed: agents.pages(workspace)!.rows,
                                                     folderCounts: agents.pages(workspace)?.folderCounts)
        XCTAssertEqual(options.map(\.sessionCount), [nil, 90, 2])
    }

    func testAMoveOutOfAFolderTakesTheRowAndItsCount() async {
        let agents = model()
        await agents.loadSessions(workspace, reset: true)
        await agents.loadSessions(other)
        await agents.loadSessions(folder)

        agents.applyMovedSession("F3", folderID: "G")
        XCTAssertFalse(held(agents, folder).contains("F3"))
        XCTAssertEqual(held(agents, folder).count, 39)
        XCTAssertEqual(tally(agents, "F"), 89)
        XCTAssertEqual(tally(agents, "G"), 3)
        XCTAssertEqual(held(agents, workspace), ids("N", 0..<40))

        // Into a folder from the workspace's own list, and out to another workspace.
        agents.applyMovedSession("N1", folderID: "F")
        XCTAssertFalse(held(agents, workspace).contains("N1"))
        XCTAssertEqual(tally(agents, "F"), 90)
        agents.applyMovedSession("G0", toWorkspace: "W2")
        XCTAssertEqual(held(agents, other), ["G1"])
        XCTAssertEqual(tally(agents, "G"), 2)
    }

    func testARenameAndADeletePatchTheLoadedPages() async {
        let agents = model()
        await agents.loadSessions(workspace, reset: true)
        await agents.loadSessions(folder)

        agents.applyRenamedSession("F0", title: "Renamed")
        XCTAssertEqual(agents.pages(folder)?.rows.first?.title, "Renamed")
        XCTAssertEqual(agents.agentSessions.first { $0.id == "F0" }?.title, "Renamed")

        agents.discardSession("F1")
        agents.hideTrashedSession("F2")
        XCTAssertEqual(held(agents, folder).prefix(2), ["F0", "F3"])
        XCTAssertEqual(tally(agents, "F"), 88)

        // A read that lands before the move to Trash settles does not bring the row back.
        await agents.loadSessions(folder)
        XCTAssertFalse(held(agents, folder).contains("F2"))
        agents.revealTrashedSession("F2")
        await agents.loadSessions(folder)
        XCTAssertTrue(held(agents, folder).contains("F2"))
    }
}

/// The rows and the end of a list, as `AgentPanes` and `SessionFolderPage` put them together.
private struct EndedList: View {
    let agents: AgentsModel
    let scope: SessionListScope

    var body: some View {
        List {
            ForEach((agents.pages(scope) ?? []).rows) { Text($0.title ?? $0.id).frame(height: 40) }
            if let end = agents.listEnd(scope) {
                SessionListEndRow(agents: agents, end: end).id(end)
            }
        }
        .listStyle(.plain)
    }
}
