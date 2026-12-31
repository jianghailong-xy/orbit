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

/// A team's Cloud Machines as its server answers them: Bob's, and one that is nobody's.
private final class CloudServer: URLProtocol, @unchecked Sendable {
    static var role = "ADMIN"
    static var assignedTo: Any = NSNull()
    /// The relay `POST …/login` answers with, or its refusal.
    static var login: (status: Int, body: [String: Any]) = (200, [:])
    static var asked: [String] = []

    static let alice = ["id": "U1", "name": "Alice"], bob = ["id": "U2", "name": "Bob"]

    private static var runner: [String: Any] {
        var row: [String: Any] = [
            "id": "R1", "name": "cloud-1", "displayName": "Cloud Machine 1", "online": true, "managed": true, "status": "ONLINE",
            "maxConcurrent": 4, "activeSessions": 0, "runsAsRoot": false, "assignedTo": assignedTo,
            "lastHeartbeatAt": ISO8601DateFormatter().string(from: Date()),
            "engines": [
                ["engine": "claude", "installed": true, "version": "2.1.346 (Claude Code)", "auth": "yes",
                 "removedDefault": ["home": "/", "auth": "no"], "accounts": [["id": "a1", "name": "Alice", "auth": "yes"]]],
                ["engine": "codex", "installed": true, "version": "0.98.0", "auth": "no"],
            ] as [[String: Any]],
        ]
        if role == "ADMIN" {
            row["memberLogins"] = [["engine": "claude", "member": alice, "signedInAt": "2026-12-20T05:00:00.000Z"],
                                   ["engine": "codex", "member": NSNull(), "signedInAt": "2026-12-18T05:00:00.000Z"]]
        }
        return row
    }

    private static func answer(_ method: String, _ path: String) -> (Int, Any) {
        if method != "GET" { asked.append("\(method) \(path)") }
        switch (method, path) {
        case ("GET", "/api/runners"): return (200, [runner])
        case ("GET", "/api/accounts"):
            return (200, [["id": "U1", "kind": "PERSONAL", "name": "Alice", "role": "OWNER", "memberCount": 1],
                          ["id": "T1", "kind": "TEAM", "name": "Acme", "role": role, "memberCount": 2]] as [[String: Any]])
        case ("GET", "/api/account/members"):
            return (200, ["members": [["userId": "U1", "name": "Alice", "role": "ADMIN"], ["userId": "U2", "name": "Bob", "role": "MEMBER"]],
                          "invites": []] as [String: Any])
        case ("PUT", "/api/runners/R1/assignee"):
            assignedTo = bob
            return (200, ["id": "R1", "assignedTo": bob] as [String: Any])
        case ("POST", "/api/runners/R1/login"): return (login.status, login.body)
        default: return (404, [String: Any]())
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        let (status, body) = Self.answer(request.httpMethod ?? "GET", url.path)
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: (try? JSONSerialization.data(withJSONObject: body)) ?? Data())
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

    // MARK: a team's Cloud Machines (boards 11 and 12)

    private let server = URL(string: "https://orbit.test")!
    private var cloud: URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CloudServer.self]
        return URLSession(configuration: configuration)
    }

    func testAssigningIsAskedOfTheServerAndThePageFollowsIt() async {
        CloudServer.role = "ADMIN"
        CloudServer.assignedTo = NSNull()
        CloudServer.asked = []
        let runners = RunnersModel(baseURL: server, tokenStore: InMemoryTokenStore(), session: cloud)
        await runners.load()
        XCTAssertEqual(runners.runner("R1")?.assignedTo, .nobody)
        let refused = await runners.assign("R1", userID: "U2")
        XCTAssertNil(refused)
        XCTAssertEqual(runners.runner("R1")?.assignedTo, .member(RunnerPerson(id: "U2", name: "Bob")))
        XCTAssertEqual(CloudServer.asked, ["PUT /api/runners/R1/assignee"])
    }

    /// The server picks the slot of a sign-in that names no account: the card follows it in a team, and there alone.
    func testAMembersSignInFollowsTheSlotTheServerGaveThem() async {
        CloudServer.login = (200, ["status": "failed", "engine": "claude", "account": "a7", "message": "The code was wrong."])
        func card(inTeam: Bool, account: String? = nil) async -> RunnerSignInModel {
            let model = RunnerSignInModel(runnerID: "R1", engine: .claude, account: account, inTeam: inTeam, baseURL: server,
                                          tokenStore: InMemoryTokenStore(), session: cloud)
            await model.begin()
            return model
        }
        let theirs = await card(inTeam: true), personal = await card(inTeam: false), another = await card(inTeam: true, account: "a1")
        XCTAssertEqual(theirs.relayMessage, "The code was wrong.")
        XCTAssertNil(personal.relayMessage)
        XCTAssertNil(another.relayMessage, "a card for one account says nothing of another's")

        for code in ["RUNNER_RELAY_BUSY", "LOGIN_TAKEN", "LOGIN_NOT_YOURS"] {
            CloudServer.login = (code == "LOGIN_NOT_YOURS" ? 403 : 409, ["code": code, "message": "Said by the server: \(code)."])
            let refused = await card(inTeam: true)
            XCTAssertEqual(refused.errorText, "Said by the server: \(code).")
        }
    }

    func testACloudMachinesPageForItsMemberAndForAnAdmin() throws {
        let reader = AccountReader.userID
        defer { AccountReader.userID = reader }
        AccountReader.userID = "U1"
        for (name, role, assignedTo) in [("own-member", "MEMBER", CloudServer.alice), ("theirs-admin", "ADMIN", CloudServer.bob)] {
            CloudServer.role = role
            CloudServer.assignedTo = assignedTo
            let runners = RunnersModel(baseURL: server, tokenStore: InMemoryTokenStore(), session: cloud)
            let app = AppModel()
            app.accounts.enter(APIClient(baseURL: server, tokenStore: InMemoryTokenStore(), account: "T1", session: cloud))
            Task {
                await runners.load()
                await app.accounts.load()
            }
            wait("the machine and the team are read") { runners.runner("R1") != nil && app.accounts.members != nil }
            let runner = try XCTUnwrap(runners.runner("R1"))
            for scheme in [ColorScheme.light, .dark] {
                try shoot("team-cloud-machine-\(name)-\(scheme == .dark ? "dark" : "light")", scheme,
                          NavigationStack { RunnerDetailContent(runners: runners, runner: runner) }
                              .teamMachinePage().environment(app))
            }
        }
    }

    func testTheAssignSheet() throws {
        let members = [AccountMember(userId: "U1", role: .admin, name: "Alice"), AccountMember(userId: "U2", role: .member, name: "Bob")]
        let bob = RunnerAssignment.member(RunnerPerson(id: "U2", name: "Bob"))
        let alice = TeamMachines.choices(bob, members: members).first { $0.userID == "U1" }
        for scheme in [ColorScheme.light, .dark] {
            try shoot("team-cloud-machine-assign-\(scheme == .dark ? "dark" : "light")", scheme, sheet: true,
                      Color.clear.sheet(isPresented: .constant(true)) {
                          RunnerAssignSheet(machine: "Cloud Machine 1", assignment: bob, members: members, picked: alice) { _ in nil }
                      })
        }
    }

    #if os(macOS)
    /// On a phone `TeamPhoneLayoutTests` presses it, over Settings.
    func testTheMacsAssignButtonOpensTheSheetAndItStays() throws {
        CloudServer.role = "ADMIN"
        CloudServer.assignedTo = CloudServer.bob
        let runners = RunnersModel(baseURL: server, tokenStore: InMemoryTokenStore(), session: cloud)
        let app = AppModel()
        app.accounts.enter(APIClient(baseURL: server, tokenStore: InMemoryTokenStore(), account: "T1", session: cloud))
        Task {
            await runners.load()
            await app.accounts.load()
        }
        wait("the machine and the team are read") { runners.runner("R1") != nil && app.accounts.members != nil }
        _ = NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"),
                                         with: kCFBooleanTrue, with: "AXEnhancedUserInterface")
        let host = NSHostingView(rootView: NavigationStack {
            RunnerDetailContent(runners: runners, runner: runners.runner("R1")!)
        }.teamMachinePage().environment(app).frame(width: 900, height: 1600))
        host.frame.size = NSSize(width: 900, height: 1600)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        defer {
            window.attachedSheet.map(window.endSheet)
            window.orderOut(nil)
        }
        wait("Assign… is there") { self.button(TeamMachines.assignEllipsis, in: host) != nil }
        _ = button(TeamMachines.assignEllipsis, in: host)?.accessibilityPerformPress?()
        wait("the sheet is up") { window.attachedSheet != nil }
        RunLoop.main.run(until: Date().addingTimeInterval(3))
        XCTAssertNotNil(window.attachedSheet, "and stays up")
    }

    /// SwiftUI's elements answer these selectors without conforming to `NSAccessibilityProtocol`, so they are asked by name.
    private func button(_ text: String, in root: NSObject) -> AnyObject? {
        var queue = [root], seen = Set<ObjectIdentifier>()
        while !queue.isEmpty {
            let next = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(next)).inserted else { continue }
            let element: AnyObject = next
            let texts: [String?] = [element.accessibilityLabel?(), element.accessibilityTitle?()]
            let role: NSAccessibility.Role? = element.accessibilityRole?()
            if role == .button, texts.contains(text) { return element }
            let children: [Any]? = element.accessibilityChildren?()
            queue += (children ?? []).compactMap { $0 as? NSObject }
        }
        return nil
    }
    #endif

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
