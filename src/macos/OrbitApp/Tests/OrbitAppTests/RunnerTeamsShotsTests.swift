import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// A server with one machine of one's own and two teams: it keeps what each press asked for, and its next answers follow it.
private final class TeamsServer: URLProtocol, @unchecked Sendable {
    /// The teams the machine is added to, and whether it is open to each.
    static var added: [String: Bool] = [:]
    static var asked: [String] = []

    private static let names = ["T1": "Acme", "T2": "Lab"]
    private static let card = [
        "files": "The team's agents will run on this machine with the files and logins of the account its runner uses.",
        "own": "The runner takes only the work you ask for.",
        "open": "Open it to the rest of the team",
        "openHint": "It then takes every member's work. Their agents get the same files and logins, and can read and act on "
            + "your own team sessions that run here.",
        "takeBack": "You can take the runner back at any time. No new team work starts here then, and what is already running "
            + "finishes.",
    ]
    private static let notice = "This runner is open to Acme, so other members' agents also run on this machine, as the same "
        + "machine account. A private session leaves its worktree and the engine's memory here: an agent of another member can "
        + "read them, and can act on that session. Orbit does not keep them apart on one machine. Run work that must stay "
        + "private on a runner only you use."

    private static func team(_ id: String) -> [String: Any] {
        let opened = added[id]
        return ["id": id, "name": names[id] ?? id, "addedAt": opened == nil ? NSNull() as Any : "2026-12-23T05:00:00.000Z",
                "opened": opened == true,
                "line": opened == nil ? "Not added. None of its work runs here."
                    : opened == true ? "Open to the whole team" : "Takes only the work you ask for"]
    }

    private static var runner: [String: Any] {
        ["id": "R1", "name": "studio-mac", "displayName": "studio-mac", "hostname": "studio-mac.local", "online": true,
         "status": "ONLINE", "version": "0.2.4", "maxConcurrent": 4, "activeSessions": 0, "runsAsRoot": false,
         "lastHeartbeatAt": ISO8601DateFormatter().string(from: Date()),
         "engines": [["engine": "claude", "installed": true, "version": "2.1.346 (Claude Code)", "auth": "yes"] as [String: Any]],
         "sharedNotice": added["T1"] == true ? notice as Any : NSNull()]
    }

    private static func answer(_ method: String, _ url: URL, _ body: String) -> Any? {
        if method != "GET" {
            let id = url.lastPathComponent
            asked.append("\(method) \(url.path) \(body)")
            added[id] = method == "DELETE" ? nil : body.contains("true")
            return team(id)
        }
        switch url.path {
        case "/api/runners": return [runner]
        case "/api/runners/R1/teams": return ["teams": [team("T1"), team("T2")], "card": card] as [String: Any]
        default: return nil
        }
    }

    /// A protocol reads a body as a stream.
    private var body: String {
        guard let stream = request.httpBodyStream else { return "" }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while case let read = stream.read(&buffer, maxLength: buffer.count), read > 0 { data.append(buffer, count: read) }
        return String(decoding: data, as: UTF8.self)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        let answer = Self.answer(request.httpMethod ?? "GET", url, body)
        let response = HTTPURLResponse(url: url, statusCode: answer == nil ? 404 : 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.flatMap { try? JSONSerialization.data(withJSONObject: $0) } ?? Data())
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// Teams on a machine's page (docs/mocks/team-accounts, board 8), drawn by the production views on each platform over a stub
/// server: what a press asks for and what the page then holds, and the page and its card, light and dark. iOS renders them in
/// the Simulator (the OrbitPanelTests bundle); each picture is an attachment, and a PNG in `RUNNER_TEAMS_SHOTS_DIR` when set.
@MainActor
final class RunnerTeamsShotsTests: XCTestCase {
    private func runners(added: [String: Bool]) -> RunnersModel {
        TeamsServer.added = added
        TeamsServer.asked = []
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TeamsServer.self]
        return RunnersModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))
    }

    private func lines(_ runners: RunnersModel) -> [String]? { runners.teams["R1"]?.teams.map(\.line) }

    func testAPressIsAskedOfTheServerAndThePageFollowsIt() async {
        let runners = runners(added: ["T2": false])
        await runners.load()
        await runners.loadTeams("R1")
        XCTAssertEqual(lines(runners), ["Not added. None of its work runs here.", "Takes only the work you ask for"])
        XCTAssertNil(runners.runner("R1")?.sharedNotice)

        let refused = await runners.setTeam("R1", team: "T1", opened: true)
        XCTAssertNil(refused)
        XCTAssertEqual(lines(runners), ["Open to the whole team", "Takes only the work you ask for"])
        XCTAssertNotNil(runners.runner("R1")?.sharedNotice, "the page says other members' agents run there")

        await runners.setTeam("R1", team: "T1", opened: nil)
        XCTAssertEqual(lines(runners), ["Not added. None of its work runs here.", "Takes only the work you ask for"])
        XCTAssertNil(runners.runner("R1")?.sharedNotice)
        XCTAssertEqual(TeamsServer.asked, [#"PUT /api/runners/R1/teams/T1 {"opened":true}"#, "DELETE /api/runners/R1/teams/T1 "])
    }

    func testThePageAndItsCard() throws {
        let runners = runners(added: ["T1": true])
        Task { await runners.load() }
        wait("the machine is read") { runners.runner("R1") != nil }
        let runner = try XCTUnwrap(runners.runner("R1"))
        let app = AppModel()
        for scheme in [ColorScheme.light, .dark] {
            let suffix = scheme == .dark ? "dark" : "light"
            // The page reads its teams itself.
            try shoot("runner-teams-page-\(suffix)", scheme,
                      NavigationStack { RunnerDetailContent(runners: runners, runner: runner) }.environment(app)) {
                runners.teams["R1"] != nil
            }
            let answer = try XCTUnwrap(runners.teams["R1"])
            for team in answer.teams {
                try shoot("runner-teams-card-\(team.opened ? "manage" : "add")-\(suffix)", scheme, sheet: true,
                          Color.clear.sheet(isPresented: .constant(true)) {
                              RunnerTeamSheet(team: team, card: answer.card, change: { _ in nil })
                          })
            }
        }
    }

    // MARK: rendering

    private func wait(_ what: String, until done: () -> Bool) {
        let limit = Date().addingTimeInterval(10)
        while !done(), Date() < limit { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        XCTAssertTrue(done(), "\(what), within ten seconds")
    }

    /// Draws `view` in a window of its own once it is `ready`: a whole page, or the sheet it opens on.
    private func shoot<V: View>(_ name: String, _ scheme: ColorScheme, sheet: Bool = false, _ view: V,
                                ready: () -> Bool = { true }) throws {
        #if os(iOS)
        let screen = UIScreen.main.bounds.size
        let size = sheet ? screen : CGSize(width: screen.width, height: 2100)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        let host = UIHostingController(rootView: view)
        window.rootViewController = host
        window.makeKeyAndVisible()
        wait("\(name) is ready") { ready() && (!sheet || host.presentedViewController != nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        let png = UIGraphicsImageRenderer(size: size).pngData { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        host.presentedViewController?.dismiss(animated: false)
        window.isHidden = true
        let platform = "ios"
        #else
        _ = NSApplication.shared
        let size = sheet ? NSSize(width: 760, height: 620) : NSSize(width: 900, height: 1600)
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height)
            .background(Color(nsColor: .windowBackgroundColor)))
        host.frame.size = size
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        wait("\(name) is ready") { ready() && (!sheet || window.attachedSheet != nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        let drawn = sheet ? try XCTUnwrap(window.attachedSheet?.contentView?.superview) : host
        drawn.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(drawn.bitmapImageRepForCachingDisplay(in: drawn.bounds))
        drawn.cacheDisplay(in: drawn.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        window.attachedSheet.map(window.endSheet)
        window.orderOut(nil)
        let platform = "mac"
        #endif
        XCTAssertGreaterThan(png.count, 10_000, "\(name) looks empty")
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let dir = ProcessInfo.processInfo.environment["RUNNER_TEAMS_SHOTS_DIR"], !dir.isEmpty else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(platform).png"))
    }
}
