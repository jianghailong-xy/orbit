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
    private static let size = NSSize(width: 340, height: 1040)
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

    /// Design holds D0…D10, newest first: D4 is running and D9 waits on the user. Release holds R0, R1; L0…L2 are loose.
    private func routes() throws -> [String: Data] {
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
        sessions += (0..<3).map { session("of-L\($0)", "Loose session \($0 + 1)", folder: nil, minutesAgo: Double($0 + 1)) }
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
    private func loadedApp() async throws -> AppModel {
        let server = try ShotsStubServer(routes: try routes())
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
    private func show(_ app: AppModel, dark: Bool = false) async throws -> NSWindow {
        window?.close()
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: Self.size), styleMask: [.titled, .fullSizeContentView],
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
            .frame(width: Self.size.width, height: Self.size.height)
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
        let view = try XCTUnwrap(window.contentView)
        view.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            .write(to: try outDir().appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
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
