#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Whose account the sidebar says it is, at its foot, and the way to the others in the menu there (owner ruling,
/// 2026-12-30). The production shell over a stub server, read and pressed through the accessibility tree; each state's
/// picture goes to `src/macos/build/evidence/sidebar-account/`.
@MainActor
final class MacSidebarAccountTests: XCTestCase {
    private static let own = #"{"id":"0190a000-0000-7000-8000-000000000001","kind":"PERSONAL","name":"Hailong","role":"OWNER","memberCount":1,"waitingCount":0}"#
    private static let acmeID = "0190a000-0000-7000-8000-00000000000a"
    private static let betaID = "0190a000-0000-7000-8000-00000000000b"
    private static func team(_ id: String, _ name: String, role: String, members: Int, waiting: Int) -> String {
        #"{"id":"\#(id)","kind":"TEAM","name":"\#(name)","slug":"\#(name.lowercased())","role":"\#(role)","memberCount":\#(members),"waitingCount":\#(waiting)}"#
    }
    private static let teams = [own, team(acmeID, "Acme", role: "ADMIN", members: 6, waiting: 3),
                                team(betaID, "Beta", role: "MEMBER", members: 2, waiting: 0)]
    private static let elsewhere = "Something is waiting on you in another account"
    private static let rest = ["Appearance", "Machines", "Resources", "Help center", "Settings", "Sign out"]

    // MARK: the three states

    func testInNoTeamTheFootIsThePersonAndTheMenuAddsOnlyCreateATeam() async throws {
        try await shell(accounts: [Self.own]) { app, window in
            try expectNoAccountRow(window)
            XCTAssertEqual(try foot(window).text, "Hailong")
            try picture("no-team", window)
            let menu = try await openMenu(window)
            try expect(menu, ["Hailong", "Create a team"] + Self.rest)
            try picture("no-team-menu", window)

            try await press("Create a team", in: menu)
            XCTAssertNil(popover(), "a page, not a form over the menu")
            XCTAssertTrue(nodes(window).contains { $0.text == "Create team" && $0.button }, "\(nodes(window))")
            try picture("create-team", window)
            try await press("Cancel", in: nodes(window))
            XCTAssertFalse(app.showsTeamPages)
        }
    }

    func testInTheirOwnAccountTheMenuListsTheTeamsAndChoosingOneSwitchesToIt() async throws {
        try await shell(accounts: Self.teams) { app, window in
            try expectNoAccountRow(window)
            XCTAssertEqual(try foot(window).text, "Account: Hailong, personal. \(Self.elsewhere)")
            try picture("own-with-team", window)
            var menu = try await openMenu(window)
            try expect(menu, ["Hailong", "Personal · only you", "Team · 6 members · Admin", "Team · 2 members · Member",
                              "Waiting on you", "Create a team", "Manage Acme…"] + Self.rest)
            let acme = try XCTUnwrap(rows(menu).first { $0.text.contains("Team · 6 members") })
            XCTAssertTrue(acme.text.contains("Acme") && acme.text.contains("3 waiting on you"), acme.text)
            XCTAssertEqual(rows(menu).filter(\.selected).map { $0.text.contains("Personal · only you") }, [true],
                           "the check mark is on the account on screen")
            try picture("own-with-team-menu", window)

            try await press("Waiting on you", in: menu)
            let form = try XCTUnwrap(popover(), "Waiting on you opens its page")
            XCTAssertTrue(form.contains { $0.text == "3 waiting in other accounts:" }, "\(form)")
            XCTAssertFalse(form.contains { $0.text == "Accounts" }, "no way back to a list the Mac does not have")
            for window in NSApp.windows where window.className.contains("Popover") { window.close() }
            try await pump(0.5)

            menu = try await openMenu(window)
            try await press("Team · 6 members", in: menu)
            XCTAssertEqual(app.accounts.team?.name, "Acme")
            XCTAssertEqual(try foot(window).text, "Account: Acme, team")
        }
    }

    func testInATeamTheFootNamesItAndTheMenuLeadsBack() async throws {
        try await shell(accounts: Self.teams, in: "Acme") { app, window in
            try expectNoAccountRow(window)
            XCTAssertEqual(try foot(window).text, "Account: Acme, team", "nothing waits in the other two")
            try picture("in-team", window)
            let menu = try await openMenu(window)
            XCTAssertEqual(rows(menu).filter(\.selected).map { $0.text.contains("Team · 6 members") }, [true])
            try picture("in-team-menu", window)
            try await press("Personal · only you", in: menu)
            XCTAssertNil(app.accounts.team)
            XCTAssertEqual(try foot(window).text, "Account: Hailong, personal. \(Self.elsewhere)")
        }
    }

    /// The pages of a team on the Mac: the whole window, over the shell.
    func testTheTeamsPagesFillTheWindow() async throws {
        try await shell(accounts: Self.teams, in: "Acme") { app, window in
            for (name, page, title) in [("get-started", .getStarted, "Get Acme started"), ("invite-people", .invite, "Invite people to Acme"),
                                        ("welcome", .welcome, "Welcome to Acme")] as [(String, TeamPage, String)] {
                app.teamPages = [page]
                try await pump(1.5)
                XCTAssertTrue(nodes(window).contains { $0.text == title }, "\(name): \(nodes(window))")
                try picture(name, window)
            }
            app.teamPages = []
            app.open(.mine(try JSONDecoder().decode(TeamInvitation.self, from: Data(
                #"{"id":"i1","teamName":"Gamma","invitedBy":"Mei","role":"MEMBER","email":"hailong@acme.test"}"#.utf8))))
            try await pump(1)
            XCTAssertTrue(nodes(window).contains { $0.text == "Join Gamma" && $0.button }, "\(nodes(window))")
            try picture("invitation", window)
            try await press("Not now", in: nodes(window))
            XCTAssertFalse(app.showsTeamPages)
        }
    }

    /// The alert of somebody who asks to join, pressed in the person's own account: that team, and their request.
    func testAJoinAlertOpensItsRequestInItsTeam() async throws {
        let asking = (1...9).map { #"{"id":"q\#($0)","name":"Lee","email":"lee\#($0)@acme.test"}"# }
        try await shell(accounts: Self.teams, more: ["/api/account/join-requests": Data("[\(asking.joined(separator: ","))]".utf8)]) { app, window in
            app.handle(.openJoinRequest(requestID: "q8"), in: Self.acmeID)
            try await pump(2)
            XCTAssertEqual(app.accounts.team?.name, "Acme")
            XCTAssertEqual(app.teamPages, [.waiting(joinRequest: "q8")])
            let card = try XCTUnwrap(nodes(window).first { $0.text == "lee8@acme.test asks to join Acme" }, "\(nodes(window))")
            XCTAssertTrue(window.frame.contains(card.frame), "\(card.frame) in \(window.frame)")
            try picture("join-request", window)
        }
    }

    /// However many teams, the menu stays in the window, and the arrow keys and a scroll reach every row of it.
    func testTheMenuStaysInTheWindowWithTwoTeamsAndWithSix() async throws {
        for count in [2, 6] {
            let teams = (1...count).map { Self.team("0190a000-0000-7000-8000-0000000000a\($0)", "Team \($0)", role: "ADMIN", members: 2, waiting: 0) }
            try await shell(accounts: [Self.own] + teams) { _, window in
                try picture("\(count)-teams-window", window)
                let menu = try await openMenu(window)
                try picture("\(count)-teams-menu", window)
                let card = try card(window)
                XCTAssertLessThanOrEqual(card.maxY, window.frame.maxY, "\(count) teams: \(card) in \(window.frame)")
                XCTAssertGreaterThanOrEqual(card.minY, window.frame.minY, "\(count) teams: \(card) in \(window.frame)")

                let words = rows(menu).map(\.text)
                XCTAssertEqual(words.count, 1 + (count + 1) + (2 + count) + Self.rest.count, "\(words)")
                for (step, word) in words.enumerated() {
                    try key(125, in: window)
                    try await pump(0.15)
                    let row = rows(read(try panel(window).contentView))[step]
                    XCTAssertEqual(row.text, word)
                    XCTAssertTrue(card.insetBy(dx: -1, dy: -1).contains(row.frame), "\(count) teams: \(word) at \(row.frame) in \(card)")
                }
                try picture("\(count)-teams-menu-end", window)
                try key(115, in: window)
                try await pump(0.3)
                let first = rows(read(try panel(window).contentView))[0]
                XCTAssertTrue(card.insetBy(dx: -1, dy: -1).contains(first.frame), "back at the top: \(first.frame) in \(card)")
            }
        }
    }

    /// The menu of somebody in no team fits the smallest window whole, so nothing about it scrolls.
    func testInNoTeamTheMenuFitsTheSmallestWindow() async throws {
        try await shell(accounts: [Self.own], height: 520) { _, window in
            let menu = try await openMenu(window)
            try picture("no-team-menu-520", window)
            let card = try card(window)
            for row in rows(menu) { XCTAssertTrue(card.contains(row.frame), "\(row.text) at \(row.frame) in \(card)") }
            XCTAssertLessThanOrEqual(card.maxY, window.frame.maxY)
        }
    }

    /// With the Orbit Assistant's ✦ beside the account, or under it in the icon rail, the menu still opens above both
    /// and inside the window.
    func testTheMenuOpensInTheWindowWithTheAssistantBesideTheAccount() async throws {
        for dark in [false, true] {
            for collapsed in [false, true] {
                try await shell(accounts: Self.teams, collapsed: collapsed, assistant: true, dark: dark) { _, window in
                    let account = try XCTUnwrap(nodes(window).first { $0.button && $0.text.hasPrefix("Account: ") })
                    let assistant = try XCTUnwrap(nodes(window).first { $0.button && $0.text == "Orbit Assistant" })
                    if collapsed {
                        XCTAssertLessThanOrEqual(assistant.frame.maxY, account.frame.minY)
                    } else {
                        XCTAssertGreaterThanOrEqual(assistant.frame.minX, account.frame.maxX)
                        XCTAssertEqual(assistant.frame.midY, account.frame.midY, accuracy: 1)
                    }
                    XCTAssertTrue(press(account))
                    try await pump(0.6)
                    try picture("assistant-\(collapsed ? "rail" : "foot")-menu-\(dark ? "dark" : "light")", window)
                    let card = try card(window)
                    XCTAssertTrue(window.frame.contains(card), "\(card) in \(window.frame)")
                    XCTAssertGreaterThanOrEqual(card.minY, max(account.frame.maxY, assistant.frame.maxY), "the menu covers the foot")
                }
            }
        }
    }

    func testManageOpensTheTeamsMembersInThatTeam() async throws {
        try await shell(accounts: Self.teams) { app, window in
            try await press("Manage Acme…", in: try await openMenu(window))
            XCTAssertEqual(app.accounts.team?.name, "Acme")
            XCTAssertEqual(app.selectedSection, .settings)
            XCTAssertTrue(nodes(window).contains { $0.text == "Members" }, "\(nodes(window))")
        }
    }

    func testTheCollapsedRailHasTheSameFootAndNoAccountRow() async throws {
        for (name, accounts, team, says) in [("rail-no-team", [Self.own], nil, "Hailong"),
                                             ("rail-own-with-team", Self.teams, nil, "Account: Hailong, personal. \(Self.elsewhere)"),
                                             ("rail-in-team", Self.teams, "Acme", "Account: Acme, team")] as [(String, [String], String?, String)] {
            try await shell(accounts: accounts, in: team, collapsed: true) { _, window in
                try expectNoAccountRow(window)
                XCTAssertEqual(try foot(window).text, says)
                try picture(name, window)
            }
        }
    }

    // MARK: what a role is offered (apiserver auth/team-role-cases.ts)

    private static func role(_ role: String) -> [String] { [own, team(acmeID, "Acme", role: role, members: 6, waiting: 0)] }
    /// A personal account and each role of a team, and whether it may add a machine and make a workspace.
    private static let offers: [(accounts: [String], team: String?, manages: Bool)] =
        [([own], nil, true), (role("OWNER"), "Acme", true), (role("ADMIN"), "Acme", true), (role("MEMBER"), "Acme", false), (role("VIEWER"), "Acme", false)]

    func testOnlyWhoMayAddAMachineIsOfferedOneToAddOrSetUp() async throws {
        let bare = #"[{"id":"r1","name":"mbp","online":true},{"id":"r2","name":"spare","online":true}]"#
        for (accounts, team, manages) in Self.offers {
            try await shell(accounts: accounts, in: team, runners: bare) { app, window in
                await app.agents?.load()
                try await pump(0.5)
                XCTAssertEqual(app.agents?.machinesToSetUp.map(\.id), ["r2"], "the machine is there for every role")
                XCTAssertEqual(app.machinesToSetUp.map(\.id), manages ? ["r2"] : [], "\(accounts)")
                XCTAssertEqual(nodes(window).contains { $0.text.contains("Set up spare") }, manages, "\(accounts)")
            }
            try await shell(accounts: accounts, in: team) { _, window in
                // This Mac is always under Machines here, so the row itself stays; adding one is what a role may lack.
                try await press("Machines", in: try await openMenu(window))
                let panels = (window.childWindows ?? []).filter { MacOrbitMenuController.owns(window: $0) }
                XCTAssertEqual(panels.count, 2, "the menu, and the machines beside it")
                let machines = rows(read(panels.last?.contentView))
                XCTAssertTrue(machines.contains { $0.text.contains("This Mac") }, "\(machines)")
                XCTAssertEqual(machines.contains { $0.text.contains("Add a machine") }, manages, "with no machine: \(accounts)")
            }
        }
    }

    func testAViewerIsOfferedNoStop() async throws {
        struct Queue: Decodable { let listRunningAndQueued: [SessionSandbox] }
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let sandboxes = try JSONDecoder().decode(Queue.self, from: Data(contentsOf: root.appendingPathComponent("web/src/test/sandboxQueuePayloads.json")))
            .listRunningAndQueued.filter { $0.state == "RUNNING" || $0.state == "QUEUED" }
        XCTAssertEqual(Set(sandboxes.map(\.state)), ["RUNNING", "QUEUED"])
        for (accounts, team, _) in Self.offers {
            try await shell(accounts: accounts, in: team) { app, window in
                let viewer = app.accounts.team?.role == .viewer
                XCTAssertEqual(app.accounts.mayWork, !viewer)
                window.contentViewController = NSHostingController(rootView: SandboxListCard(
                    rows: sandboxes, now: Date(), paused: true, stop: { _ in }, mayStop: app.accounts.mayWork, open: true).frame(width: 680))
                try await pump(0.5)
                let nodes = nodes(window)
                XCTAssertTrue(nodes.contains { $0.text == "Hide sandboxes" }, "\(nodes)")
                for stop in ["Stop", "Stop waiting"] {
                    XCTAssertEqual(nodes.contains { $0.button && $0.text == stop }, !viewer, "\(stop): \(accounts) \(nodes)")
                }
            }
        }
    }

    // MARK: the shell

    /// The app signed in as Hailong on a stub server, its window up, and `team` on screen.
    private func shell(accounts: [String], in team: String? = nil, collapsed: Bool = false, height: CGFloat = 720, runners: String = "[]",
                       assistant: Bool = false, dark: Bool = false, more: [String: Data] = [:],
                       _ body: (AppModel, NSWindow) async throws -> Void) async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        _ = NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"),
                                         with: kCFBooleanTrue, with: "AXEnhancedUserInterface")
        let defaults = UserDefaults.standard
        let saved = ["shell.sidebarVisible", "orbit.account.127.0.0.1"].map { ($0, defaults.object(forKey: $0)) }
        defaults.set(!collapsed, forKey: "shell.sidebarVisible")
        defer { for (key, value) in saved { defaults.set(value, forKey: key) } }

        let stub = try ShotsStubServer(routes: [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"},{"id":"ws2","name":"orbit-ws02","runnerId":"r1"}]"#.utf8),
            "/api/runners": Data(runners.utf8),
            "/api/sessions": Data("[]".utf8),
            "/api/auth/capabilities": Data(#"{"helpAsk":{"enabled":\#(assistant)}}"#.utf8),
            "/api/accounts": Data("[\(accounts.joined(separator: ","))]".utf8),
        ].merging(more) { $1 })
        let url = try await stub.start()
        defer { stub.stop() }
        let app = AppModel()
        app.configureForShots(url)
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"
        app.user = try JSONDecoder().decode(User.self, from: Data(#"{"id":"0190a000-0000-7000-8000-000000000001","email":"hailong@acme.test","name":"Hailong"}"#.utf8))
        app.signedIn = true
        await app.accounts.load()
        XCTAssertEqual(app.accounts.all.count, accounts.count)
        if let team { app.switchAccount(to: try XCTUnwrap(app.accounts.all.first { $0.name == team })) }

        let controller = NSHostingController(rootView: MainView().teamPages(app).environment(app).frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(contentRect: NSRect(x: 60, y: 40, width: 1100, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        if dark { window.appearance = NSAppearance(named: .darkAqua) }
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: height))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        try await pump(1.5)
        try await body(app, window)
    }

    private func pump(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    // MARK: reading and pressing

    private struct Node { let text: String; let button: Bool; let selected: Bool; let frame: CGRect; let element: NSObject }

    /// SwiftUI's elements answer these selectors without conforming to `NSAccessibilityProtocol`, so they are asked by name.
    private func read(_ root: NSObject?) -> [Node] {
        var nodes: [Node] = [], queue = [root].compactMap { $0 }, seen = Set<ObjectIdentifier>()
        while !queue.isEmpty {
            let next = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(next)).inserted else { continue }
            let element: AnyObject = next
            // Read as objects: a menu's title can be an attributed string, and taking that for a `String` raises.
            let texts = ["accessibilityLabel", "accessibilityTitle", "accessibilityValue"].map { name -> String? in
                let selector = NSSelectorFromString(name)
                let text = next.responds(to: selector) ? next.perform(selector)?.takeUnretainedValue() : nil
                return text as? String ?? (text as? NSAttributedString)?.string
            }
            if let text = texts.compactMap({ $0 }).first(where: { !$0.isEmpty }) {
                let role: NSAccessibility.Role? = element.accessibilityRole?()
                nodes.append(Node(text: text, button: role == .button, selected: element.isAccessibilitySelected?() ?? false,
                                  frame: element.accessibilityFrame?() ?? .zero, element: next))
            }
            let children: [Any]? = element.accessibilityChildren?()
            queue += (children ?? []).compactMap { $0 as? NSObject }
        }
        return nodes
    }

    private func nodes(_ window: NSWindow) -> [Node] { read(window.contentView) }

    /// The lowest button of the sidebar: the footer.
    private func foot(_ window: NSWindow) throws -> Node {
        let nodes = nodes(window)
        return try XCTUnwrap(nodes.filter { $0.button && $0.frame.maxX <= window.frame.minX + 290 && $0.frame.minY < window.frame.minY + 70 }
            .min { $0.frame.minY < $1.frame.minY }, "no footer in \(nodes)")
    }

    private func expectNoAccountRow(_ window: NSWindow) throws {
        let nodes = nodes(window), foot = try foot(window)
        XCTAssertFalse(nodes.contains { $0.text.contains("Settings · Help") }, "\(nodes)")
        XCTAssertFalse(nodes.contains { $0.button && $0.text.hasPrefix("Account: ") && $0.frame.minY > foot.frame.maxY
            && $0.frame.maxX <= window.frame.minX + 290 }, "an account row above the foot: \(nodes)")
    }

    private func openMenu(_ window: NSWindow) async throws -> [Node] {
        XCTAssertTrue(press(try foot(window)))
        try await pump(0.6)
        return read(try panel(window).contentView)
    }

    private func panel(_ window: NSWindow) throws -> NSWindow {
        try XCTUnwrap(window.childWindows?.first { MacOrbitMenuController.owns(window: $0) }, "the menu did not open")
    }

    /// The menu as it is seen: its panel less the room its shadow takes.
    private func card(_ window: NSWindow) throws -> CGRect {
        try panel(window).frame.insetBy(dx: OrbitTokens.Menu.shadowInset, dy: OrbitTokens.Menu.shadowInset)
    }

    private func key(_ code: UInt16, in window: NSWindow) throws {
        NSApp.sendEvent(try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.numericPad, .function], timestamp: 0,
                                                       windowNumber: window.windowNumber, context: nil, characters: "",
                                                       charactersIgnoringModifiers: "", isARepeat: false, keyCode: code)))
    }

    private func rows(_ menu: [Node]) -> [Node] {
        menu.filter(\.button).sorted { $0.frame.maxY > $1.frame.maxY }
    }

    private func expect(_ menu: [Node], _ words: [String]) throws {
        let rows = rows(menu)
        XCTAssertEqual(rows.count, words.count, "\(rows.map(\.text))")
        for (row, word) in zip(rows, words) { XCTAssertTrue(row.text.contains(word), "\(row.text) is not \(word)") }
    }

    private func press(_ words: String, in nodes: [Node]) async throws {
        XCTAssertTrue(press(try XCTUnwrap(nodes.first { $0.button && $0.text.contains(words) }, "no \(words) in \(nodes)")))
        try await pump(0.8)
    }

    private func press(_ node: Node) -> Bool {
        let element: AnyObject = node.element
        return element.accessibilityPerformPress?() ?? false
    }

    private func popover() -> [Node]? {
        NSApp.windows.first { $0.isVisible && $0.className.contains("Popover") }.map { read($0.contentView) }
    }

    // MARK: pictures

    /// The window with the menu over it, where the screen has them.
    private func picture(_ name: String, _ window: NSWindow) throws {
        let windows = [window] + (window.childWindows ?? []).filter { MacOrbitMenuController.owns(window: $0) }
        let all = windows.map(\.frame).reduce(windows[0].frame) { $0.union($1) }
        let image = NSImage(size: all.size)
        for window in windows {
            let view = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
            let rep = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
            view.cacheDisplay(in: view.bounds, to: rep)
            image.lockFocus()
            rep.draw(in: NSRect(origin: NSPoint(x: window.frame.minX - all.minX, y: window.frame.minY - all.minY), size: window.frame.size),
                     from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            image.unlockFocus()
        }
        let out = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../build/evidence/sidebar-account").standardizedFileURL
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let bitmap = try XCTUnwrap(image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)))
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent("\(name).png"))
    }
}
#endif
