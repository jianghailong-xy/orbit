#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// `GET /sessions/listing` for workspace ws1: 3 sessions in no folder and 11 filed in Design.
private final class OpenFolderListingProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let items = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
        let folder = items.first { $0.name == "folderId" }?.value
        let rows = (0..<(folder == nil ? 3 : 11)).map { index in
            let id = "\(folder ?? "loose")-\(index)"
            let filed = folder.map { "\"\($0)\"" } ?? "null"
            return #"{"kind":"session","session":{"id":"\#(id)","title":"\#(id)","status":"SUCCEEDED","lifecycleState":"COMPLETED","agentId":"ws1","folderId":\#(filed)}}"#
        }
        let tallies = folder == nil
            ? #","folders":[{"folderId":"design","rowCount":11,"needsYou":0,"running":false,"jobs":false}]"# : ""
        let body = #"{"entries":[\#(rows.joined(separator: ","))],"next":null\#(tallies)}"#
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// Session folders opened in place on the Mac's list: the real session column (`AgentContentColumn`) in a window
/// over a stub server. PNGs land in `$ORBIT_SHOTS_DIR` (default `src/macos/build/evidence/open-folder/`, gitignored).
@MainActor
final class MacOpenFolderTests: XCTestCase {
    private static let openKey = "orbit.sessionFolders.open"
    private static let keptKeys = [openKey, "orbit.sessionListView", "sessionList.pinnedCollapsed", "sessionList.needsYouCollapsed"]
    private static let width: CGFloat = 340
    private static let design = "of-folder-design"
    private static let release = "of-folder-release"

    private var kept: [String: Any] = [:]
    private var stub: ShotsStubServer?
    private var window: NSWindow?

    override func setUp() async throws {
        _ = NSApplication.shared   // the model writes the Dock badge
        NSApplication.shared.setActivationPolicy(.regular)
        for key in Self.keptKeys {
            kept[key] = UserDefaults.standard.object(forKey: key)
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    override func tearDown() async throws {
        window?.close()
        stub?.stop()
        (window, stub) = (nil, nil)
        for key in Self.keptKeys {
            if let value = kept[key] { UserDefaults.standard.set(value, forKey: key) }
            else { UserDefaults.standard.removeObject(forKey: key) }
        }
    }

    // MARK: the fixture

    /// Design holds D0…D10, newest first: D4 is running and D9 waits on the user. Release holds R0, R1; L0… are loose.
    /// With `finishedProjectIn`, a done project's coordinator P0, itself already completed, and its open member P1
    /// lead that folder ("" for no folder).
    private func routes(loose: Int, finishedProjectIn projectFolder: String?) throws -> [String: Data] {
        let titles = ["Session list spacing", "Folder icon colours", "Triangle hover box", "Dark mode tints",
                      "Measure the row heights", "Empty folder chevron", "Pinned folder badge", "Needs you pill width",
                      "Show all footer copy", "Which indent should child rows use?", "Old spacing notes"]
        func session(_ id: String, _ title: String, folder: String?, minutesAgo: Double) -> [String: Any] {
            let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
            var row: [String: Any] = [
                "id": id, "title": title, "agentId": "ws1", "engine": "claude", "status": "AWAITING_INPUT",
                "runState": "AWAITING_INPUT", "lifecycleState": "OPEN", "createdAt": at, "updatedAt": at,
                "lastTurnAt": at, "lastAssistantText": "The last reply in \(title.lowercased())",
            ]
            row["folderId"] = folder
            return row
        }
        var sessions = titles.enumerated().map {
            session("of-D\($0.offset)", $0.element, folder: Self.design, minutesAgo: Double($0.offset + 1))
        }
        sessions[4].merge(["status": "RUNNING", "runState": "RUNNING", "activity": "TURN"]) { $1 }
        sessions[9].merge(["status": "RUNNING", "runState": "RUNNING", "activity": "TURN", "pendingApprovals": 1]) { $1 }
        sessions += (0..<2).map { session("of-R\($0)", "Release step \($0 + 1)", folder: Self.release, minutesAgo: Double($0 + 1)) }
        sessions += (0..<loose).map { session("of-L\($0)", "Loose session \($0 + 1)", folder: nil, minutesAgo: Double($0 + 1)) }
        if let projectFolder {
            for (index, role) in ["COORDINATOR", "TASK"].enumerated() {
                var row = session("of-P\(index)", "Project session \(index)", folder: projectFolder.isEmpty ? nil : projectFolder,
                                  minutesAgo: 0.1)
                row["projectMembership"] = ["projectId": "of-project", "projectTitle": "Ship it", "projectStatus": "DONE", "role": role]
                row["capabilities"] = ["canSend": true, "canResume": true, "canComplete": index != 0, "canRestore": index == 0]
                sessions.append(row)
            }
        }
        let folders = #"""
        [{"id":"\#(Self.design)","workspaceId":"ws1","name":"Design","pinnedAt":null},
         {"id":"\#(Self.release)","workspaceId":"ws1","name":"Release","pinnedAt":"2026-12-01T00:00:00.000Z"},
         {"id":"of-folder-archive","workspaceId":"ws1","name":"Archive","pinnedAt":null}]
        """#
        var routes = [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": try JSONSerialization.data(withJSONObject: sessions),
            "/api/session-folders": Data(folders.utf8),
            "/api/projects": Data("[]".utf8),
            "POST /api/projects/of-project/sessions/complete": Data(#"{"completed":1}"#.utf8),
        ]
        for row in sessions {
            routes["/api/sessions/\(row["id"] as! String)"] = try JSONSerialization.data(withJSONObject: row)
        }
        return routes
    }

    private func until(_ what: String, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if condition() { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTFail("timed out waiting until \(what)")
        throw CancellationError()
    }

    /// The model over the stub server, on ws1's Open list, with the folders and sessions read.
    private func loadedApp(loose: Int = 3, finishedProjectIn projectFolder: String? = nil) async throws -> AppModel {
        let server = try ShotsStubServer(routes: try routes(loose: loose, finishedProjectIn: projectFolder))
        stub = server
        let app = AppModel()
        app.configureForShots(try await server.start())
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"
        await app.agents?.load()
        await app.loadSessionFolders()
        await app.reloadSessionLists()
        XCTAssertEqual(app.sessionFolders.count, 3)
        return app
    }

    /// The session column in a window, once its list has published its order.
    private func show(_ app: AppModel, dark: Bool = false, height: CGFloat = 1040) async throws -> NSWindow {
        window?.close()
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: Self.width, height: height), styleMask: [.titled, .fullSizeContentView],
                              backing: .buffered, defer: false)
        self.window = window
        window.isReleasedWhenClosed = false
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        app.listedSessionOrder = SessionLeaveOrder()
        window.contentView = NSHostingView(rootView: AgentContentColumn()
            .environment(app)
            .ignoresSafeArea()
            .frame(width: Self.width, height: height)
            .background(OrbitTokens.Palette.bgBase))
        window.makeKeyAndOrderFront(nil)
        try await until("the list is drawn") { !app.listedSessionOrder.visible.isEmpty && self.table(in: window) != nil }
        return window
    }

    private func table(in window: NSWindow) -> NSTableView? {
        func find(_ view: NSView) -> NSTableView? {
            view as? NSTableView ?? view.subviews.lazy.compactMap(find).first
        }
        return window.contentView.flatMap(find)
    }

    // MARK: the model

    func testOpenStateRoundTripsAndIsKept() {
        let app = AppModel()
        XCTAssertFalse(app.folderIsOpenInPlace(Self.design, in: "ws1"))
        app.setFolderOpenInPlace(Self.design, in: "ws1", open: true)
        XCTAssertTrue(app.folderIsOpenInPlace(Self.design, in: "ws1"))
        XCTAssertFalse(app.folderIsOpenInPlace(Self.design, in: "ws2"))
        XCTAssertEqual(UserDefaults.standard.dictionary(forKey: Self.openKey) as? [String: [String]], ["ws1": [Self.design]])
        XCTAssertTrue(AppModel().folderIsOpenInPlace(Self.design, in: "ws1"), "the next launch reads it back")

        app.setFolderOpenInPlace(Self.design, in: "ws1", open: false)
        XCTAssertFalse(app.folderIsOpenInPlace(Self.design, in: "ws1"))
        XCTAssertEqual(UserDefaults.standard.dictionary(forKey: Self.openKey) as? [String: [String]], [:])
    }

    func testAnOpenFoldersPageIsReadUnderTheWorkspacesOwn() async {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OpenFolderListingProtocol.self]
        let agents = AgentsModel(api: APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                                                session: URLSession(configuration: configuration)))
        let workspace = SessionListScope(agentID: "ws1", view: .completed)
        let folder = SessionListScope(agentID: "ws1", view: .completed, folderID: "design")
        await agents.loadSessions(workspace, reset: true)
        let own = agents.pages(workspace)
        XCTAssertEqual(own?.rows.map(\.id), (0..<3).map { "loose-\($0)" })
        XCTAssertTrue(agents.isLoading(folder), "nothing of the folder is read yet")

        await agents.loadOpenFolder(folder)
        XCTAssertEqual(agents.pages(folder)?.rows.map(\.id), (0..<11).map { "design-\($0)" })
        XCTAssertEqual(agents.pages(workspace), own)
    }

    // MARK: the list

    func testTheListsOrderHoldsTheOpenFoldersRows() async throws {
        let app = try await loadedApp()
        app.setFolderOpenInPlace(Self.design, in: "ws1", open: true)
        let window = try await show(app)
        let all = ["of-D9"] + (0..<11).filter { $0 != 9 }.map { "of-D\($0)" }
        let loose = (0..<3).map { "of-L\($0)" }
        try await until("Design's rows are listed") { app.listedSessionOrder.visible.count == 11 }
        XCTAssertEqual(app.listedSessionOrder.visible, all.prefix(8) + loose)
        XCTAssertEqual(app.listedSessionOrder.folders, [all])
        // Release under the 7 the head covers, Archive, Design, its 8 rows, then Show all: 32 and the 8 of space that ends an open folder.
        let heights = [51, 44, 44] + Array(repeating: CGFloat(64), count: 8) + [40]
        let table = try XCTUnwrap(table(in: window))
        try await until("the rows are laid out") { table.numberOfRows > heights.count }
        XCTAssertEqual(heights.indices.map { table.rect(ofRow: $0).height }, heights)

        app.selectedAgentSessionID = all[9]
        try await until("the open row is drawn") { app.listedSessionOrder.visible.contains(all[9]) }
        XCTAssertEqual(app.listedSessionOrder.visible, all.prefix(7) + [all[9]] + loose)
    }

    /// ⌘D on a finished project's coordinator completes the project, as its row's menu does, and opens the row below.
    func testCompletingAFinishedProjectsCoordinatorCompletesTheProject() async throws {
        for (folder, next) in [("", "of-L0"), (Self.release, "of-R0")] {
            let app = try await loadedApp(finishedProjectIn: folder)
            app.setFolderOpenInPlace(Self.release, in: "ws1", open: true)
            _ = try await show(app)
            try await until("the project's row is listed") { app.listedSessionOrder.visible.contains("of-P0") }
            app.selectedAgentSessionID = "of-P0"
            try await until("Complete is offered") { app.canCompleteCurrentSession }
            app.completeCurrentSession()
            try await until("the row below is open") { app.selectedAgentSessionID == next }
            let posts = stub?.requests.filter { $0.hasPrefix("POST ") && $0.hasSuffix("/complete") }
            XCTAssertEqual(posts, ["POST /api/projects/of-project/sessions/complete"])
            window?.close()
            stub?.stop()
        }
    }

    func testOpeningASessionByIDLeavesTheListUpOnlyWhenItsFolderIsOpen() async throws {
        let app = try await loadedApp()
        app.setFolderOpenInPlace(Self.design, in: "ws1", open: true)
        app.route(to: .session("of-D2"))
        XCTAssertEqual(app.selectedAgentSessionID, "of-D2")
        XCTAssertNil(app.folderColumn)

        app.setFolderOpenInPlace(Self.design, in: "ws1", open: false)
        app.route(to: .session("of-D3"))
        XCTAssertEqual(app.selectedAgentSessionID, "of-D3")
        XCTAssertEqual(app.folderColumn, SessionFolderAddress(folderID: Self.design, agentID: "ws1", view: .open))
    }

    /// Real clicks through the window: the triangle opens and closes in place, the name opens the page.
    func testTheTriangleTogglesInPlaceAndTheNameOpensThePage() async throws {
        let app = try await loadedApp()
        let window = try await show(app)
        try await until("the folder rows are laid out") { (self.table(in: window)?.numberOfRows ?? 0) > 3 }
        // Pinned Release is the first row, then Archive and Design by name. x is from the pane's edge: 12 of gutter, then the row.
        func click(x: CGFloat) throws {
            let table = try XCTUnwrap(table(in: window))
            let row = table.convert(table.rect(ofRow: 2), to: nil)
            for (type, number) in [(NSEvent.EventType.leftMouseDown, 1), (.leftMouseUp, 2)] {
                window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                    with: type, location: NSPoint(x: x, y: row.midY), modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    eventNumber: number, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)))
            }
        }
        let triangle: CGFloat = 32, name: CGFloat = 90
        try click(x: triangle)
        try await until("the triangle opened Design") { app.folderIsOpenInPlace(Self.design, in: "ws1") }
        XCTAssertNil(app.folderColumn)
        try await until("its rows are listed") { app.listedSessionOrder.visible.count == 11 }
        try click(x: triangle)
        try await until("the triangle closed Design") { !app.folderIsOpenInPlace(Self.design, in: "ws1") }
        XCTAssertNil(app.folderColumn)
        try click(x: name)
        try await until("the name opened the page") { app.folderColumn?.folderID == Self.design }
        XCTAssertFalse(app.folderIsOpenInPlace(Self.design, in: "ws1"))
    }

    // MARK: the held row

    /// A short window over Release and Design, both open, with enough loose sessions to scroll past them.
    /// Heights are points down from the window's top.
    @MainActor
    private struct Scrolled {
        /// Release, R0, R1, Archive, Design, its 8 rows, Show all, Today, then the loose sessions.
        static let release = 0, design = 4, showAll = 13, firstLoose = 15
        static let rowHeight: CGFloat = 44
        let window: NSWindow
        let table: NSTableView
        /// The bottom of the list's head.
        let line: CGFloat

        func span(_ row: Int) -> (top: CGFloat, bottom: CGFloat) {
            let rect = table.convert(table.rect(ofRow: row), to: nil)
            let height = window.contentView!.bounds.height
            return (height - rect.maxY, height - rect.minY)
        }

        /// The top of a folder's own row, below the space the list's first one leaves.
        func folderTop(_ row: Int) -> CGFloat { span(row).bottom - Self.rowHeight }

        /// Scroll the list on by `distance`, as a wheel does.
        func scroll(by distance: CGFloat) {
            let scrollView = table.enclosingScrollView!, clip = scrollView.contentView
            clip.scroll(to: NSPoint(x: clip.bounds.minX, y: clip.bounds.minY + distance))
            scrollView.reflectScrolledClipView(clip)
        }

        func click(x: CGFloat, y: CGFloat) throws {
            for (type, number) in [(NSEvent.EventType.leftMouseDown, 1), (.leftMouseUp, 2)] {
                window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                    with: type, location: NSPoint(x: x, y: window.contentView!.bounds.height - y), modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    eventNumber: number, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)))
            }
        }
    }

    private func showScrolled(_ app: AppModel, dark: Bool = false) async throws -> Scrolled {
        for id in [Self.design, Self.release] { app.setFolderOpenInPlace(id, in: "ws1", open: true) }
        let window = try await show(app, dark: dark, height: 560)
        let table = try XCTUnwrap(table(in: window))
        try await until("both folders' rows are laid out") {
            table.numberOfRows == Scrolled.firstLoose + 10
        }
        try await untilStill("the list is at its top") {
            // It comes back where the last one was left.
            let scrollView = table.enclosingScrollView!, clip = scrollView.contentView
            clip.scroll(to: NSPoint(x: clip.bounds.minX, y: -scrollView.contentInsets.top))
            scrollView.reflectScrolledClipView(clip)
            return table.rect(ofRow: 0).height == 51 ? table.convert(table.rect(ofRow: 0), to: nil) : .null
        }
        // At rest the head covers the first 7 of the list's first row.
        let first = table.convert(table.rect(ofRow: 0), to: nil)
        let list = Scrolled(window: window, table: table, line: window.contentView!.bounds.height - first.maxY + 7)
        XCTAssertEqual(list.folderTop(Scrolled.release), list.line, accuracy: 0.5)
        return list
    }

    /// Wait until `place` reads the same 10 times running.
    private func untilStill(_ what: String, _ place: () -> NSRect) async throws {
        var (last, still) = (NSRect.null, 0)
        try await until(what) {
            let now = place()
            still = now == last && !now.isNull ? still + 1 : 0
            last = now
            return still >= 10
        }
    }

    /// The pixels across the window from `top` down `height` points.
    private func band(_ rep: NSBitmapImageRep, _ top: CGFloat, _ height: CGFloat) -> [UInt8] {
        let from = Int((top * 2).rounded()), to = from + Int((height * 2).rounded())
        return (from..<to).flatMap { y in
            UnsafeBufferPointer(start: rep.bitmapData! + y * rep.bytesPerRow, count: rep.pixelsWide * 4)
        }
    }

    /// The share of pixels that differ.
    private func difference(_ a: [UInt8], _ b: [UInt8]) -> Double {
        guard a.count == b.count, !a.isEmpty else { return 1 }
        var differing = 0
        for pixel in stride(from: 0, to: a.count, by: 4)
        where (0..<3).contains(where: { abs(Int(a[pixel + $0]) - Int(b[pixel + $0])) > 16 }) { differing += 1 }
        return Double(differing) / Double(a.count / 4)
    }

    /// Wait until the window draws `expected` from `top` down.
    private func untilDrawn(_ what: String, _ expected: [UInt8], at top: CGFloat, in list: Scrolled) async throws {
        let height = CGFloat(expected.count) / (Self.width * 2 * 4) / 2
        var last = 1.0
        do {
            try await until(what) {
                guard let rep = try? self.drawn(list.window) else { return false }
                last = self.difference(self.band(rep, top, height), expected)
                return last < 0.002
            }
        } catch {
            try save(try drawn(list.window), "failed", dark: false)
            XCTFail("\(what): \(last * 100)% of the pixels differ")
            throw error
        }
    }

    /// Folder rows as the list itself draws them, clear of the head.
    private func ownRows(_ list: Scrolled) async throws -> (release: [UInt8], design: [UInt8]) {
        try await Task.sleep(nanoseconds: 300_000_000)   // the rows' first fade; the reads below wait for these pixels
        let release = band(try drawn(list.window), list.folderTop(Scrolled.release), Scrolled.rowHeight)
        list.scroll(by: list.folderTop(Scrolled.design) - list.line - 100)
        try await Task.sleep(nanoseconds: 300_000_000)
        let design = band(try drawn(list.window), list.folderTop(Scrolled.design), Scrolled.rowHeight)
        XCTAssertGreaterThan(difference(release, design), 0.01, "the two rows read apart")
        return (release, design)
    }

    private func pixels(_ rows: [UInt8], from top: CGFloat) -> [UInt8] {
        Array(rows.dropFirst(Int(top * 2) * Int(Self.width) * 2 * 4))
    }

    /// Point by point over each hand-over: the held row stands exactly where the list's own row left off, the
    /// folder's end pushes it up under the head, and over the rows of no open folder nothing is held.
    func testAnOpenFoldersRowIsHeldUnderTheHead() async throws {
        let app = try await loadedApp(loose: 10)
        let list = try await showScrolled(app)
        let own = try await ownRows(list)
        let head = band(try drawn(list.window), 0, list.line)
        // A session's row on its own, for what the list draws where nothing is held.
        list.scroll(by: list.span(Scrolled.firstLoose + 1).top - list.line - 100)
        try await Task.sleep(nanoseconds: 300_000_000)
        let loose = band(try drawn(list.window), list.span(Scrolled.firstLoose + 1).top, 60)

        for (name, row, last, pixels) in [("Release", Scrolled.release, 2, own.release),
                                          ("Design", Scrolled.design, Scrolled.showAll, own.design)] {
            // Its own row up to the head and past it. At rest Release is already there.
            list.scroll(by: list.folderTop(row) - list.line - (row == 0 ? 0 : 4))
            for _ in 0..<9 {
                let top = list.folderTop(row)
                try await untilDrawn("\(name)'s row is drawn once, its own at \(top - list.line)", pixels,
                                     at: max(top, list.line), in: list)
                list.scroll(by: 1)
            }
            // Its end, a point or two at a time.
            list.scroll(by: list.span(last).bottom - list.line - Scrolled.rowHeight - 3)
            while list.span(last).bottom - list.line > 1 {
                let left = min(list.span(last).bottom - list.line, Scrolled.rowHeight)
                try await untilDrawn("\(name)'s row is pushed up to its last \(left)",
                                     self.pixels(pixels, from: Scrolled.rowHeight - left), at: list.line, in: list)
                XCTAssertLessThan(difference(band(try drawn(list.window), 0, list.line), head), 0.001,
                                  "the held row goes under the head")
                list.scroll(by: left > 40 || left < 6 ? 1 : 2)
            }
        }
        // Past Design, over the loose sessions.
        list.scroll(by: list.span(Scrolled.firstLoose + 1).top - list.line)
        try await untilDrawn("nothing is held over the loose sessions", loose, at: list.line, in: list)
        // And back into Design from below.
        list.scroll(by: list.span(Scrolled.design + 4).top - list.line)
        try await untilDrawn("Design is held again", own.design, at: list.line, in: list)
        // And Release.
        list.scroll(by: list.span(1).top + 10 - list.line)
        try await untilDrawn("Release is held", own.release, at: list.line, in: list)
    }

    /// Real clicks on the held row reach it and not the session under it.
    func testTheHeldRowTakesItsOwnClicks() async throws {
        let app = try await loadedApp(loose: 10)
        app.selectedAgentSessionID = "of-L9"
        let list = try await showScrolled(app)
        let own = try await ownRows(list)
        func hold() async throws {
            list.scroll(by: list.span(Scrolled.design + 3).top - list.line)
            try await untilDrawn("Design is held", own.design, at: list.line, in: list)
        }
        try await hold()
        try list.click(x: 32, y: list.line + 22)
        try await until("the held triangle closed Design") { !app.folderIsOpenInPlace(Self.design, in: "ws1") }
        XCTAssertEqual(app.selectedAgentSessionID, "of-L9")
        XCTAssertNil(app.folderColumn)
        try await until("Design's rows are gone") { list.table.numberOfRows == Scrolled.firstLoose + 10 - 9 }
        try await until("Design's own row is right under the head") {
            abs(list.folderTop(Scrolled.design) - list.line) <= 1
        }
        // Nothing is held: one row up, Archive's row stands there.
        list.scroll(by: -Scrolled.rowHeight - 30)
        try await Task.sleep(nanoseconds: 300_000_000)
        let archive = band(try drawn(list.window), list.folderTop(3), Scrolled.rowHeight)
        list.scroll(by: 30)
        try await untilDrawn("nothing is held once Design is closed", archive, at: list.line, in: list)

        app.setFolderOpenInPlace(Self.design, in: "ws1", open: true)
        try await until("Design is open again") { list.table.numberOfRows == Scrolled.firstLoose + 10 }
        try await hold()
        try list.click(x: 90, y: list.line + 22)
        try await until("the held name opened the page") { app.folderColumn?.folderID == Self.design }
        XCTAssertEqual(app.selectedAgentSessionID, "of-L9")
        XCTAssertTrue(app.folderIsOpenInPlace(Self.design, in: "ws1"))
    }

    /// ↑ through the window's own key events: each row stepped onto stands clear of the held row.
    func testSteppingUpLeavesTheOpenRowBelowTheHeldRow() async throws {
        let app = try await loadedApp(loose: 10)
        let list = try await showScrolled(app)
        app.selectedAgentSessionID = "of-D6"
        // D9, D0…D6 from the row after Design's; D6 is the last.
        list.scroll(by: list.span(Scrolled.design + 8).top - list.line - 50)
        for (row, id) in zip((1...7).reversed(), ["of-D5", "of-D4", "of-D3", "of-D2", "of-D1", "of-D0", "of-D9"]) {
            NSApp.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [.numericPad, .function],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: list.window.windowNumber, context: nil,
                characters: "\u{F700}", charactersIgnoringModifiers: "\u{F700}", isARepeat: false,
                keyCode: MacArrowKeyHandling.upArrowKeyCode)))
            try await until("↑ opened \(id)") { app.selectedAgentSessionID == id }
            let table = list.table
            try await untilStill("the list came to rest") { table.convert(table.rect(ofRow: Scrolled.design + row), to: nil) }
            let place = list.span(Scrolled.design + row).top
            XCTAssertGreaterThanOrEqual(place, list.line + Scrolled.rowHeight - 0.5, "\(id) is under the held row")
            XCTAssertLessThanOrEqual(list.span(Scrolled.design + row).bottom, list.window.contentView!.bounds.height, "\(id) is in view")
        }
    }

    /// The pointer over the window, as AppKit reports it: every tracking area under it hears of it, however they
    /// overlap, and one it was already in is not entered again.
    @MainActor
    private final class Pointer {
        private let list: Scrolled
        private var inside: [(view: NSView, area: NSTrackingArea)] = []

        init(_ list: Scrolled) { self.list = list }

        /// Move to `y` points down from the window's top. Returns the views it entered.
        @discardableResult
        func move(to y: CGFloat) throws -> [NSView] {
            let content = list.window.contentView!
            let point = NSPoint(x: 200, y: content.bounds.height - y)
            var under: [(view: NSView, area: NSTrackingArea)] = []
            func collect(_ view: NSView) {
                let place = view.convert(point, from: nil)
                if !view.isHiddenOrHasHiddenAncestor, view.visibleRect.contains(place) {
                    under += view.trackingAreas.filter { $0.options.contains(.inVisibleRect) || $0.rect.contains(place) }.map { (view, $0) }
                }
                view.subviews.forEach(collect)
            }
            collect(content)
            let left = inside.filter { old in !under.contains { $0.view === old.view } }
            let entered = under.filter { new in !inside.contains { $0.view === new.view } }
            inside = under
            // SwiftUI passes over an event that doesn't name its tracking area.
            func event(_ type: NSEvent.EventType, _ area: NSTrackingArea) throws -> NSEvent {
                try XCTUnwrap(NSEvent.enterExitEvent(
                    with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: list.window.windowNumber, context: nil, eventNumber: 0,
                    trackingNumber: Int(bitPattern: Unmanaged.passUnretained(area).toOpaque()), userData: nil))
            }
            for (_, area) in left { (area.owner as? NSResponder)?.mouseExited(with: try event(.mouseExited, area)) }
            for (_, area) in entered { (area.owner as? NSResponder)?.mouseEntered(with: try event(.mouseEntered, area)) }
            for (_, area) in under where area.options.contains(.mouseMoved) {
                (area.owner as? NSResponder)?.mouseMoved(with: try XCTUnwrap(NSEvent.mouseEvent(
                    with: .mouseMoved, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: list.window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)))
            }
            return entered.map(\.view)
        }
    }

    /// The pointer on the held row lights it alone; moved down onto the session passing under it, that one alone.
    func testOnlyTheRowThePointerIsSeenOnLightsUp() async throws {
        let app = try await loadedApp(loose: 10)
        let list = try await showScrolled(app)
        let own = try await ownRows(list)
        // D1 stands under the held row, but for its last 20.
        let row = Scrolled.design + 3, below = list.line + Scrolled.rowHeight
        list.scroll(by: list.span(row).bottom - below - 20)
        try await untilDrawn("Design is held", own.design, at: list.line, in: list)
        try await untilStill("the list came to rest") { list.table.convert(list.table.rect(ofRow: row), to: nil) }
        let visible = list.span(row).bottom - below
        XCTAssertEqual(visible, 20, accuracy: 0.5)
        let plain = band(try drawn(list.window), below, visible)

        /// The share of pixels a row's hover changes: its fill is a shade off the list's.
        func lit(_ top: CGFloat, _ unlit: [UInt8]) throws -> Double {
            let now = band(try drawn(list.window), top, CGFloat(unlit.count) / (Self.width * 2 * 4) / 2)
            return Double(stride(from: 0, to: unlit.count, by: 4).filter { now[$0..<$0 + 3] != unlit[$0..<$0 + 3] }.count)
                / Double(unlit.count / 4)
        }
        func check(_ what: String, held: Bool, session: Bool) async throws {
            // Long enough for a late change to show too.
            try await Task.sleep(nanoseconds: 500_000_000)
            let (heldLit, sessionLit) = (try lit(list.line, own.design), try lit(below, plain))
            XCTAssertEqual(heldLit > 0.5, held, "\(what): the held row's hover changes \(heldLit * 100)% of its pixels")
            if session { XCTAssertGreaterThan(sessionLit, 0.5, "\(what): the session's row isn't lit") }
            else { XCTAssertLessThan(sessionLit, 0.002, "\(what): the session's row is lit under the held row") }
        }

        let pointer = Pointer(list)
        try await check("no pointer", held: false, session: false)
        XCTAssertGreaterThan(try pointer.move(to: list.line + 22).count, 1, "the session's row sees the pointer too")
        try await check("on the held row", held: true, session: false)
        try save(try drawn(list.window), "9-hover-held-row", dark: false)
        XCTAssertEqual(try pointer.move(to: below + 10), [], "the pointer was in the session's row already")
        try await check("down on the session", held: false, session: true)
        try save(try drawn(list.window), "10-hover-session-below", dark: false)
        try pointer.move(to: list.line + 22)
        try await check("back on the held row", held: true, session: false)

        // Past the folder under a still pointer: nothing is held, and a loose session lights.
        let loose = Scrolled.firstLoose + 1
        list.scroll(by: list.span(loose).top - list.line - 100)
        try await until("the held row is gone") { !OrbitExclusiveRowHover.isOnHeldRow }
        try pointer.move(to: list.line + 22)
        try await Task.sleep(nanoseconds: 500_000_000)
        let top = list.span(loose).top
        let unlit = band(try drawn(list.window), top, 60)
        try pointer.move(to: top + 32)
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertGreaterThan(try lit(top, unlit), 0.5, "a loose session lights once nothing is held")
    }

    func testHeldRowShots() async throws {
        let app = try await loadedApp(loose: 10)
        app.selectedAgentSessionID = "of-L1"
        for dark in [false, true] {
            let list = try await showScrolled(app, dark: dark)
            let own = try await ownRows(list)
            list.scroll(by: list.span(Scrolled.design + 3).top + 20 - list.line)
            try await untilDrawn("Design is held", own.design, at: list.line, in: list)
            try save(try drawn(list.window), "6-held-mid-scroll", dark: dark)
            list.scroll(by: list.span(Scrolled.showAll).bottom - list.line - 24)
            try await untilDrawn("Design is pushed up", pixels(own.design, from: 20), at: list.line, in: list)
            try save(try drawn(list.window), "7-held-pushed-up", dark: dark)
            list.scroll(by: list.span(Scrolled.firstLoose).top + 20 - list.line)
            try await until("the held row is gone") {
                guard let rep = try? self.drawn(list.window) else { return false }
                return self.difference(self.band(rep, list.line, Scrolled.rowHeight), own.design) > 0.02
            }
            try save(try drawn(list.window), "8-past-the-folder", dark: dark)
        }
    }

    // MARK: the shots

    func testShots() async throws {
        let app = try await loadedApp()
        for dark in [false, true] {
            app.setFolderOpenInPlace(Self.design, in: "ws1", open: false)
            app.selectedAgentSessionID = nil
            try await shoot(app, "1-all-closed", dark: dark, listed: 3)
            app.setFolderOpenInPlace(Self.design, in: "ws1", open: true)
            try await shoot(app, "2-design-open", dark: dark, listed: 11)
            app.selectedAgentSessionID = app.listedSessionOrder.folders[0][9]
            try await shoot(app, "3-design-open-tenth-selected", dark: dark, listed: 11)
            app.setFolderOpenInPlace(Self.design, in: "ws1", open: false)
            try await shoot(app, "4-design-closed-holds-selected", dark: dark, listed: 3)
            app.selectedAgentSessionID = "of-R0"
            try await shoot(app, "5-release-closed-holds-selected", dark: dark, listed: 3)
        }
    }

    private func shoot(_ app: AppModel, _ name: String, dark: Bool, listed: Int) async throws {
        let window = try await show(app, dark: dark)
        try await until("\(name) lists \(listed) sessions") { app.listedSessionOrder.visible.count == listed }
        // Let the table finish laying its rows out; nothing is asserted on this wait.
        try await Task.sleep(nanoseconds: 600_000_000)
        try save(try drawn(window), name, dark: dark)
    }

    private func save(_ rep: NSBitmapImageRep, _ name: String, dark: Bool) throws {
        try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            .write(to: try outDir().appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
    }

    /// What the window draws, at 2 pixels a point.
    private func drawn(_ window: NSWindow) throws -> NSBitmapImageRep {
        let view = try XCTUnwrap(window.contentView)
        view.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: rep)
        return rep
    }

    private func outDir() throws -> URL {
        let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"] ?? ""
        // …/src/macos/OrbitApp/Tests/OrbitAppTests/<this file>
        let macos = (0..<4).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let out = env.isEmpty ? macos.appendingPathComponent("build/evidence/open-folder") : URL(fileURLWithPath: env)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }
}
#endif
