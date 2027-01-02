#if os(iOS)
import OrbitKit
import SwiftUI
import UIKit
import XCTest
@testable import Orbit

/// Team accounts on a phone (docs/mocks/team-accounts, boards 3, 7 and 11): the new-session page names its account, an
/// invitation for another address leads to the sign-in and is kept, the reason a task cannot run is read whole, a Cloud
/// Machine's Assign sheet stays until it is closed, and a machine's page offers a member nothing the server refuses them.
/// The production pages over a stub server; each picture is an attachment.
@MainActor
final class TeamPhoneLayoutTests: XCTestCase {
    private static let own = #"{"id":"0190a000-0000-7000-8000-000000000001","kind":"PERSONAL","name":"Hailong","role":"OWNER","memberCount":1,"waitingCount":0}"#
    private static let acme = #"{"id":"0190a000-0000-7000-8000-00000000000a","kind":"TEAM","name":"Acme","slug":"acme","role":"ADMIN","memberCount":6,"waitingCount":0}"#
    private static let hint = "Assign an agent before running this task."

    private var stub: ColumnStubServer?
    private var window: UIWindow?

    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
        stub?.stop()
        stub = nil
    }

    func testTheNewSessionPageNamesTheAccountOnlyWhenItIsInATeam() async throws {
        for (name, accounts, team) in [("no-team", [Self.own], nil), ("own-with-team", [Self.own, Self.acme], nil),
                                       ("in-team", [Self.own, Self.acme], "Acme")] as [(String, [String], String?)] {
            let app = try await app(accounts: accounts)
            if let team { app.switchAccount(to: try XCTUnwrap(app.accounts.all.first { $0.name == team })) }
            try await show(CompactShell().environment(\.horizontalSizeClass, .compact), in: app)
            app.selectedSection = .agents
            app.selectedAgentID = "ws1"
            // Without the workspaces there is nothing to compose in, and the press does nothing.
            for _ in 0..<50 where app.currentAgentID == nil { try await pump(0.1) }
            app.startComposingSession()
            try await pump(5)   // past the toast that says the account was switched
            XCTAssertTrue(labels().contains { $0.text == "Runs in: orbit-ws01" }, "\(name) is not the new-session page: \(labels().map(\.text))")
            let chips = labels().filter { $0.text.hasPrefix("Account: ") && $0.frame.minY < 130 && $0.frame.minX > 200 }.map(\.text)
            XCTAssertEqual(Set(chips), Set(team.map { ["Account: \($0)"] } ?? []), "\(name): \(labels().map(\.text))")
            try picture("new-session-\(name)")
        }
    }

    func testTheDrawerNamesTheAccountOnlyForSomebodyInATeam() async throws {
        let long = Self.acme.replacingOccurrences(of: #""name":"Acme""#, with: #""name":"Acme Research and Development""#)
        for (name, accounts, team) in [("no-team", [Self.own], nil), ("own-with-team", [Self.own, Self.acme], nil),
                                       ("in-team", [Self.own, Self.acme], "Acme"),
                                       ("in-long-team", [Self.own, long], "Acme Research and Development")] as [(String, [String], String?)] {
            let app = try await app(accounts: accounts)
            if let team { app.switchAccount(to: try XCTUnwrap(app.accounts.all.first { $0.name == team })) }
            try await show(NavigationDrawer(close: {}, live: true).frame(width: 300).frame(maxWidth: .infinity, alignment: .leading), in: app)
            try await pump(1.5)
            XCTAssertTrue(labels().contains { $0.text == "Orbit" && $0.frame.minY < 130 }, "\(name): \(labels().map(\.text))")
            let rows = labels().filter { $0.text.hasPrefix("Account: ") }
            XCTAssertEqual(rows.map(\.text), accounts.count == 1 ? [] : ["Account: \(team ?? "Hailong"), \(team == nil ? "personal" : "team")"], name)
            for row in rows { XCTAssertLessThanOrEqual(row.frame.maxX, 300 - 54, "\(name) runs under the search button") }
            try picture("drawer-\(name)")
        }
    }

    func testSomebodyInNoTeamCreatesOneFromSettings() async throws {
        let app = try await app(accounts: [Self.own])
        try await show(NavigationStack { SettingsHomeView() }.teamPages(app), in: app)
        try await pump(1)
        try picture("settings-create-team-row")
        try press("Create a team")
        try await pump(1.5)
        XCTAssertTrue(labels().contains { $0.text == "Create team" }, "\(labels().map(\.text))")
        try picture("create-team")
        try press("Close")
        try await pump(1.5)
        XCTAssertFalse(labels().contains { $0.text == "Create team" })
    }

    /// From the Settings sheet, which closes under the page: the name has the keyboard, and the action stands above it.
    func testCreatingATeamFromTheSettingsSheetStartsWithTheName() async throws {
        for scheme in [ColorScheme.light, .dark] {
            let app = try await app(accounts: [Self.own])
            try await show(Color.clear.settingsSheet(app).teamPages(app), in: app, scheme: scheme)
            app.nav.openSettings()
            try await pump(2)
            XCTAssertTrue(app.settingsPresented)
            app.open(.create)
            try await pump(3.5)
            let name = try XCTUnwrap(nameField(), "no field")
            XCTAssertTrue(name.isFirstResponder, "the name has the keyboard")
            try picture("create-team-empty-\(scheme == .dark ? "dark" : "light")")
            name.insertText("Harbor")
            try await pump(1)
            let read = labels()
            XCTAssertTrue(read.contains { $0.text == "Clear" }, "\(read.map(\.text))")
            let send = try XCTUnwrap(read.first { $0.text == "Create team" }, "\(read.map(\.text))")
            XCTAssertFalse(send.element.accessibilityTraits.contains(.notEnabled))
            XCTAssertGreaterThan(send.frame.width, 300)
            try picture("create-team-named-\(scheme == .dark ? "dark" : "light")")
        }
    }

    private func nameField() -> UITextField? {
        func find(_ view: UIView) -> UITextField? { view as? UITextField ?? view.subviews.lazy.compactMap(find).first }
        return window.flatMap(find)
    }

    func testANewTeamIsSetUpAndPeopleAreInvited() async throws {
        let app = try await app(accounts: [Self.own, Self.acme])
        app.switchAccount(to: try XCTUnwrap(app.accounts.all.first { $0.name == "Acme" }))
        try await show(Color.clear.teamPages(app), in: app)
        app.teamPages = [.getStarted]
        try await pump(2)
        XCTAssertTrue(labels().contains { $0.text == "Get Acme started" }, "\(labels().map(\.text))")
        try picture("get-started")
        try press("Invite by email")
        try await pump(1.5)
        XCTAssertTrue(labels().contains { $0.text == "Invite people to Acme" }, "\(labels().map(\.text))")
        try picture("invite-people")
        try press("Back")
        try await pump(1)
        XCTAssertEqual(app.teamPages, [.getStarted], "back where it was opened")
        app.teamPages = [.welcome]
        try await pump(2)
        XCTAssertTrue(labels().contains { $0.text == "Welcome to Acme" }, "\(labels().map(\.text))")
        try picture("welcome")
    }

    func testWhyATaskCannotRunIsReadWhole() async throws {
        let app = try await app(accounts: [Self.own])
        app.selectedTaskID = "t1"   // the page loads only the task that is open
        try await show(NavigationStack { TaskDetailPage(taskID: "t1") }, in: app)
        try await pump(2.5)
        let line = try XCTUnwrap(labels().first { $0.text == Self.hint }, "\(labels().map(\.text))")
        try picture("task-run-hint")
        // Its page's cards stand 16 or 20pt in; their round corner cuts what starts at their very edge.
        XCTAssertGreaterThanOrEqual(line.frame.minX, 32, "\(line)")
    }

    func testAnInvitationForAnotherAddressLeadsToTheSignInAndIsKept() async throws {
        let app = try await app(accounts: [Self.own])
        try await show(Gate(), in: app)
        app.open(.invitation(token: "abc-1"))
        try await pump(1.5)
        try picture("invitation")
        try press("Join Acme")
        try await pump(1.5)
        XCTAssertTrue(labels().contains { $0.text == "This invitation is for another address" }, "\(labels().map(\.text))")
        try picture("invitation-other-address")
        try press("Use another account")
        try await pump(2.5)
        XCTAssertFalse(app.signedIn)
        XCTAssertEqual(app.teamLink, .invitation(token: "abc-1"), "kept for whoever signs in next")
        XCTAssertFalse(app.showsTeamPages, "the sign-in is on screen")
        try picture("invitation-sign-in")
    }

    /// The sheet over Settings, through what the page under it reads: the team when it opens, and the machine every 15s.
    func testTheAssignSheetStaysUntilItIsClosed() async throws {
        let app = try await app(accounts: [Self.own, Self.acme], more: [
            "/api/runners": Data(Self.cloudMachine.utf8),
            "/api/account/members": Data(Self.members.utf8),
        ])
        app.switchAccount(to: try XCTUnwrap(app.accounts.all.first(where: \.isTeam)))
        try await show(CompactShell().environment(\.horizontalSizeClass, .compact).settingsSheet(app), in: app)
        for _ in 0..<50 where app.runners?.runner("r1") == nil {
            await app.runners?.load()
            try await pump(0.1)
        }
        app.nav.openSettings()
        app.nav.settingsPath = [.runnerDetail(runnerID: "r1")]
        try await pump(2)
        try press(TeamMachines.assignEllipsis)
        for second in 1...20 {
            try await pump(1)
            guard app.settingsPresented, labels().contains(where: { $0.text == TeamMachines.assignTitle("Cloud Machine 1") }) else {
                return XCTFail("\(second)s after Assign… was pressed, Settings is \(app.settingsPresented ? "up" : "gone"): \(labels().map(\.text))")
            }
        }
        try picture("assign-sheet")
        try press("Cancel")
        try await pump(1.5)
        XCTAssertFalse(labels().contains { $0.text == TeamMachines.assignTitle("Cloud Machine 1") }, "Cancel closes it")
        XCTAssertTrue(app.settingsPresented, "and leaves Settings open")
    }

    /// The server refuses a member's or a viewer's rename, new token and removal: the page offers none of them.
    func testOnlyWhoManagesAMachineIsOfferedItsNameTokenAndRemoval() async throws {
        for role in ["OWNER", "ADMIN", "MEMBER", "VIEWER", nil] {
            let team = role.map { Self.acme.replacingOccurrences(of: #""ADMIN""#, with: "\"\($0)\"") }
            let app = try await app(accounts: [Self.own] + [team].compactMap { $0 }, more: ["/api/runners": Data(Self.ownMachine.utf8)])
            if team != nil { app.switchAccount(to: try XCTUnwrap(app.accounts.all.first(where: \.isTeam))) }
            let runners = try XCTUnwrap(app.runners)
            await runners.load()
            let runner = try XCTUnwrap(runners.runner("r2"))
            // As tall as the page, so that every row of it is there to read.
            try await show(NavigationStack { RunnerDetailContent(runners: runners, runner: runner) }.teamMachinePage(), in: app, height: 2400)
            try await pump(1.5)
            let name = role ?? "own account", manages = role.map { ["OWNER", "ADMIN"].contains($0) } ?? true
            let read = labels()
            try picture("machine-page-\(name)")
            for offered in [RunnerPageCopy.RUNNER_ROTATE_TOKEN, RunnerPageCopy.RUNNER_REMOVE, "Danger Zone"] {
                XCTAssertEqual(read.contains { $0.text.caseInsensitiveCompare(offered) == .orderedSame }, manages, "\(name), \(offered): \(read.map(\.text))")
            }
            let named = try XCTUnwrap(read.first { $0.text.hasPrefix("Name") && $0.text.contains("studio-mac") }, "\(name): \(read.map(\.text))")
            XCTAssertEqual(named.element.accessibilityTraits.contains(.button), manages, "\(name): Name opens the page that renames it")
        }
    }

    private static let ownMachine = #"[{"id":"r2","name":"studio-mac","displayName":"studio-mac","hostname":"studio-mac.local","online":true,"status":"ONLINE","version":"0.2.4","maxConcurrent":4,"activeSessions":0,"runsAsRoot":false,"engines":[{"engine":"claude","installed":true,"auth":"yes"}]}]"#
    private static let cloudMachine = #"[{"id":"r1","name":"cloud-1","displayName":"Cloud Machine 1","online":true,"managed":true,"status":"ONLINE","maxConcurrent":4,"activeSessions":0,"assignedTo":{"id":"0190a000-0000-7000-8000-000000000002","name":"Mei"},"memberLogins":[],"engines":[{"engine":"claude","installed":true,"auth":"no"}]}]"#
    private static let members = #"{"members":[{"userId":"0190a000-0000-7000-8000-000000000001","name":"Hailong","role":"ADMIN"},{"userId":"0190a000-0000-7000-8000-000000000002","name":"Mei","role":"MEMBER"},{"userId":"0190a000-0000-7000-8000-000000000003","name":"Jun","role":"MEMBER"}],"invites":[]}"#

    // MARK: the Team Cloud Machine (board 14)

    private static let notice = "Members' agents share this machine and its files. Use your own Cloud Machine for private work."
    private static let keyHold = "Team Cloud Machine uses only the team's keys, and Acme has none for Codex."

    private static func teamMachine(own: Bool = false, canEnsure: Bool = true) -> String {
        let beat = ISO8601DateFormatter().string(from: Date())
        func row(_ id: String, _ name: String, _ more: String) -> String {
            #"{"id":"\#(id)","name":"\#(id)","displayName":"\#(name)","online":true,"status":"ONLINE","version":"0.2.4","lastHeartbeatAt":"\#(beat)","maxConcurrent":4,"activeSessions":1,"runsAsRoot":false,"engines":[{"engine":"claude","installed":true,"auth":"no"},{"engine":"codex","installed":true,"auth":"no"}]\#(more)}"#
        }
        let mine = #","managed":true,"assignedTo":{"id":"0190a000-0000-7000-8000-000000000001","name":"Hailong"}"#
        let team = #","managed":true,"assignedTo":null,"teamShared":true,"canEnsureOwnMachine":\#(canEnsure),"sharedNotice":"\#(notice)""#
        return "[" + ([row("r3", "build-server-in-the-basement-with-a-very-long-name", "")]
            + [row("r1", "Team Cloud Machine", team)] + (own ? [row("r2", "Cloud Machine 1", mine)] : [])).joined(separator: ",") + "]"
    }

    private static func managed(wake: Bool, sleep: Bool) -> Data {
        Data(#"{"contractVersion":1,"enabled":true,"revision":3,"managementState":"\#(wake ? "SLEEPING" : "READY")","runnerId":"r1","usable":\#(!wake),"actions":{"canEnsure":false,"canWake":\#(wake),"canSleep":\#(sleep),"canRetry":false,"canDelete":true}}"#.utf8)
    }

    /// Acme, as `role` reads it, with its shared machine and `keys`.
    private func teamApp(_ role: String, runners: String, keys: String = "[]", wake: Bool = false, more: [String: Data] = [:]) async throws -> AppModel {
        let acme = Self.acme.replacingOccurrences(of: #""ADMIN""#, with: "\"\(role)\"")
        let app = try await app(accounts: [Self.own, acme], more: [
            "/api/auth/capabilities": Data(#"{"managedRunners":{"enabled":true,"contractVersion":1}}"#.utf8),
            "/api/runners": Data(runners.utf8),
            "/api/runners/r1/managed": Self.managed(wake: wake, sleep: !wake),
            "/api/managed-runner": Data(#"{"contractVersion":1,"enabled":true,"revision":0,"managementState":"NOT_PROVISIONED","usable":false,"actions":{"canEnsure":true,"canWake":false,"canSleep":false,"canRetry":false,"canDelete":false}}"#.utf8),
            "/api/providers/mine": Data(keys.utf8),
            "/api/account/visibility-default": Data(#"{"visibility":"PRIVATE"}"#.utf8),
        ].merging(more) { $1 })
        app.switchAccount(to: try XCTUnwrap(app.accounts.all.first(where: \.isTeam)))
        await app.runners?.load()
        await app.agents?.loadOwnKeys()
        app.managedRunner?.followTeamMachine(in: app.runners?.runners ?? [])
        await app.managedRunner?.load()
        await app.managedRunner?.team?.load()
        XCTAssertNotNil(app.managedRunner?.team?.status, role)
        XCTAssertEqual(app.agents?.ownKeysState.hasLoaded, true, "\(role): the team's keys are read")
        return app
    }

    private func says(_ text: String) -> Bool { labels().contains { $0.text.contains(text) } }

    func testTheTeamCloudMachineFollowsTheReadersOwnInTheList() async throws {
        let key = #"[{"slug":"acme-claude","label":"Acme Claude","models":[],"enabled":true,"engines":["claude"]}]"#
        for (name, role, own, keys, addsKey, setsUp) in [
            ("new-team-admin", "ADMIN", false, "[]", true, true), ("own-admin", "ADMIN", true, key, false, false),
            ("member", "MEMBER", false, "[]", false, true), ("viewer", "VIEWER", false, "[]", false, false),
        ] as [(String, String, Bool, String, Bool, Bool)] {
            let app = try await teamApp(role, runners: Self.teamMachine(own: own, canEnsure: !own), keys: keys)
            for scheme in [ColorScheme.light, .dark] {
                try await show(NavigationStack { SettingsHomeView() }, in: app, height: 1500, scheme: scheme)
                try await pump(1.5)
                try picture("team-machine-list-\(name)-\(scheme == .dark ? "dark" : "light")")
            }
            let read = labels()
            func top(_ text: String) -> CGFloat? { read.first { $0.text.contains(text) }?.frame.minY }
            let shared = try XCTUnwrap(top("Shared by the team"), "\(name): \(read.map(\.text))")
            XCTAssertLessThan(shared, try XCTUnwrap(top("build-server")), name)
            if own { XCTAssertLessThan(try XCTUnwrap(top("Assigned to Hailong")), shared, name) }
            XCTAssertEqual(says("Add a team key"), addsKey, "\(name): \(read.map(\.text))")
            XCTAssertEqual(says("Set up my Cloud Machine"), setsUp, "\(name): \(read.map(\.text))")
            for label in read { XCTAssertLessThanOrEqual(label.frame.maxX, 403, "\(name) runs off the phone: \(label.text)") }
        }
    }

    func testTheTeamCloudMachinesPageOffersEachRoleItsOwnPresses() async throws {
        for (role, wake) in [("ADMIN", false), ("MEMBER", false), ("MEMBER", true), ("VIEWER", true)] {
            let key = #"[{"slug":"acme-claude","label":"Acme Claude","models":[],"enabled":true,"engines":["claude"]}]"#
            let app = try await teamApp(role, runners: Self.teamMachine(), keys: key, wake: wake)
            let runners = try XCTUnwrap(app.runners), runner = try XCTUnwrap(runners.runner("r1"))
            let name = "\(role.lowercased())\(wake ? "-asleep" : "")"
            for scheme in [ColorScheme.light, .dark] {
                try await show(NavigationStack { RunnerDetailContent(runners: runners, runner: runner) }.teamMachinePage(), in: app,
                               height: role == "ADMIN" ? 1900 : 900, scheme: scheme)
                try await pump(1.5)
                try picture("team-machine-page-\(name)-\(scheme == .dark ? "dark" : "light")")
            }
            let read = labels().map(\.text)
            for always in ["Acme", Self.notice, "Team key: Acme Claude", "No team key yet"] { XCTAssertTrue(says(always), "\(name), \(always): \(read)") }
            XCTAssertEqual(read.contains("Add a team key"), role == "ADMIN", "\(name): \(read)")
            XCTAssertEqual(read.contains("Put to sleep"), role == "ADMIN", "\(name): \(read)")
            XCTAssertEqual(read.contains("Wake"), wake && role == "MEMBER", "\(name): \(read)")
            for never in ["Sign in", "Browser", "Delete", TeamMachines.assignEllipsis, RunnerPageCopy.RUNNER_REMOVE, TeamMachines.signInsNote] {
                XCTAssertFalse(read.contains(never), "\(name) offers \(never): \(read)")
            }
        }
    }

    func testOnlyAPrivateDraftOnTheTeamCloudMachineIsWarned() async throws {
        let app = try await teamApp("MEMBER", runners: Self.teamMachine())
        for scheme in [ColorScheme.light, .dark] {
            app.nav.path = [] // Open a fresh composer so it takes the staging callback in each theme.
            var draft: ConsoleModel?
            try await show(CompactShell().environment(\.horizontalSizeClass, .compact), in: app, scheme: scheme)
            app.selectedSection = .agents
            app.selectedAgentID = "ws1"
            for _ in 0..<50 where app.currentAgentID == nil { try await pump(0.1) }
            app.openNewSession(inWorkspace: "ws1") { draft = $0 }
            try await pump(5)
            try picture("team-machine-draft-\(scheme == .dark ? "dark" : "light")")
            XCTAssertTrue(says("Other members' agents share this machine"), "\(labels().map(\.text))")
            XCTAssertTrue(says("Set up my Cloud Machine"))
            let composer = try XCTUnwrap(draft)
            XCTAssertTrue(composer.choiceSources.teamShared)
            XCTAssertFalse(composer.draftCantRun)
            XCTAssertEqual(composer.engineProviders.first?.kind, .team)
        }
        app.sharesNextDraft = true
        try await pump(1.5)
        XCTAssertFalse(says("Other members' agents share this machine"), "a session the team sees is not warned: \(labels().map(\.text))")
        try picture("team-machine-draft-team-visible")
    }

    func testAPrivateDriveChatOnTheTeamCloudMachineIsWarned() async throws {
        let chats = #"{"workspace":null,"cloud":{"state":"READY","runner":"Team Cloud Machine","online":true,"runnerId":"r1","teamShared":true,"canEnsureOwnMachine":true,"seed":{"engine":"claude","provider":"claude","providerBuiltin":true,"model":"claude-opus-4-8","effort":null}},"chats":[],"fab":{},"more":false}"#
        for (visibility, warned) in [("PRIVATE", true), ("TEAM", false)] {
            let app = try await teamApp("MEMBER", runners: Self.teamMachine(), more: [
                "/api/drive/chats": Data(chats.utf8),
                "/api/account/visibility-default": Data(#"{"visibility":"\#(visibility)"}"#.utf8),
            ])
            let chat = try XCTUnwrap(app.driveChat)
            await chat.load(spaceID: DriveChatLogic.scope)
            for scheme in [ColorScheme.light, .dark] {
                try await show(DriveChatNewBody(chat: chat, scope: DriveChatLogic.scope), in: app, scheme: scheme)
                try await pump(2)
                if warned { try picture("team-machine-drive-\(scheme == .dark ? "dark" : "light")") }
                XCTAssertEqual(says("Other members' agents share this machine"), warned, "\(visibility): \(labels().map(\.text))")
            }
        }
    }

    func testASessionWaitingForATeamKeySaysWhyAndOffersItToAdminsAlone() async throws {
        let now = ISO8601DateFormatter().string(from: Date())
        let session = #"{"id":"s1","title":"Tidy the changelog","agentId":"ws1","runnerId":"r1","provider":"codex","engine":"codex","status":"PENDING","runStatus":"PENDING","phase":"QUEUED","waitingOn":"HOLD","holdReason":"NO_TEAM_KEY","error":"\#(Self.keyHold)","createdAt":"\#(now)","updatedAt":"\#(now)","numTurns":0}"#
        for role in ["MEMBER", "ADMIN"] {
            let app = try await teamApp(role, runners: Self.teamMachine(), more: [
                "/api/sessions": Data("[\(session)]".utf8), "/api/sessions/s1": Data(session.utf8), "/api/sessions/s1/events": Data("[]".utf8),
            ])
            for scheme in [ColorScheme.light, .dark] {
                try await show(CompactShell().environment(\.horizontalSizeClass, .compact), in: app, scheme: scheme)
                app.route(to: .session("s1"))
                try await pump(5)
                try picture("team-key-hold-\(role.lowercased())-\(scheme == .dark ? "dark" : "light")")
                let read = labels().map(\.text)
                XCTAssertTrue(says("Waiting for a team key"), "\(role): \(read)")
                XCTAssertTrue(says(Self.keyHold), "\(role): \(read)")
                XCTAssertEqual(read.contains("Add a team key"), role == "ADMIN", "\(role): \(read)")
                XCTAssertEqual(says("An admin can add one."), role == "MEMBER", "\(role): \(read)")
            }
        }
    }

    func testAnInvitationIsReadBeforeAnySignIn() async throws {
        let app = try await app(accounts: [Self.own])
        app.signedIn = false
        try await show(Gate(), in: app)
        app.open(.invitation(token: "abc-1"))
        try await pump(1.5)
        XCTAssertTrue(labels().contains { $0.text == "Join Acme on Orbit" }, "\(labels().map(\.text))")
        try picture("invitation-signed-out")
        try press("Sign in to join")
        try await pump(1.5)
        XCTAssertFalse(app.showsTeamPages)
        XCTAssertEqual(app.teamLink, .invitation(token: "abc-1"))
    }

    func testSomebodyAsksToJoinByTheTeamsLink() async throws {
        for (name, standing, says) in [("ask", #"{"account":null,"request":null}"#, "Ask to join Acme"),
                                       ("asked", #"{"account":null,"request":{"id":"q1","state":"PENDING","teamName":"Acme"}}"#, "You asked to join Acme"),
                                       ("declined", #"{"account":null,"request":{"id":"q1","state":"DECLINED","teamName":"Acme"}}"#, "Acme declined your request")] {
            let app = try await app(accounts: [Self.own], standing: standing)
            try await show(Gate(), in: app)
            app.open(.join(token: "link-1"))
            try await pump(1.5)
            XCTAssertTrue(labels().contains { $0.text == says }, "\(name): \(labels().map(\.text))")
            try picture("team-link-\(name)")
        }
    }

    /// The alert of somebody who asks to join, pressed in the person's own account: that team, and their request.
    func testAJoinAlertOpensItsRequestInItsTeam() async throws {
        let asking = (1...9).map { #"{"id":"q\#($0)","name":"Lee","email":"lee\#($0)@acme.test"}"# }
        let app = try await app(accounts: [Self.own, Self.acme],
                                more: ["/api/account/join-requests": Data("[\(asking.joined(separator: ","))]".utf8)])
        try await show(Gate(), in: app)
        app.handle(.openJoinRequest(requestID: "q8"), in: try XCTUnwrap(app.accounts.all.first { $0.name == "Acme" }).id)
        try await pump(2)
        XCTAssertEqual(app.accounts.team?.name, "Acme")
        let card = try XCTUnwrap(labels().first { $0.text == "lee8@acme.test asks to join Acme" }, "\(labels().map(\.text))")
        XCTAssertTrue(try XCTUnwrap(window).bounds.contains(card.frame), "\(card.frame)")
        try picture("join-request")
    }

    /// The app's own gate (`OrbitiOSApp.RootView`), with nothing behind the pages.
    private struct Gate: View {
        @Environment(AppModel.self) private var model
        var body: some View {
            Group { if model.signedIn { Color.clear } else { LoginView() } }.teamPages(model)
        }
    }

    // MARK: the app

    private func app(accounts: [String], standing: String = "{}", more: [String: Data] = [:]) async throws -> AppModel {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "The phone's pages.")
        stub?.stop()
        let now = ISO8601DateFormatter().string(from: Date())
        let stub = try ColumnStubServer(routes: [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1","provider":"claude","enabled":true}]"#.utf8),
            "/api/sessions": Data("[]".utf8),
            "/api/accounts": Data("[\(accounts.joined(separator: ","))]".utf8),
            "/api/tasks/t1": Data(#"{"id":"t1","title":"Rename the export button","status":"OPEN","description":"Call it Download.","createdAt":"\#(now)","updatedAt":"\#(now)"}"#.utf8),
            "/api/auth/methods": Data(#"{"password":true,"google":true,"googleSignup":true,"apple":true,"appleSignup":true}"#.utf8),
            "/api/account/join-link": Data(#"{"link":"https://orbit.acme.test/join#link-1"}"#.utf8),
            "POST /api/accounts/invites/view": Data(#"{"teamName":"Acme","invitedBy":"Mei","role":"MEMBER","email":"hai@acme.test"}"#.utf8),
            "POST /api/accounts/join/view": Data(#"{"teamName":"Acme","invitedBy":"Mei"}"#.utf8),
            "POST /api/accounts/join/mine": Data(standing.utf8),
        ].merging(more) { $1 }, refused: [
            "POST /api/accounts/invites/accept": Data(#"{"code":"TEAM_INVITE_OTHER_EMAIL","message":"It was sent to a different email."}"#.utf8),
        ])
        self.stub = stub
        let app = AppModel()
        let url = try await stub.start()
        app.configureForShots(url)
        app.instanceField = url.absoluteString   // signed out, a link is read from the server the sign-in would go to
        app.user = try JSONDecoder().decode(User.self, from: Data(#"{"id":"0190a000-0000-7000-8000-000000000001","email":"hailong@acme.test","name":"Hailong"}"#.utf8))
        app.signedIn = true
        await app.accounts.load()
        XCTAssertEqual(app.accounts.all.count, accounts.count)
        return app
    }

    private func show(_ view: some View, in app: AppModel, height: CGFloat? = nil, scheme: ColorScheme? = nil) async throws {
        enableAccessibility()
        window?.isHidden = true
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        if let height { window.frame.size.height = height }
        if let scheme { window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light }
        window.rootViewController = UIHostingController(rootView: view.environment(app))
        window.makeKeyAndVisible()
        self.window = window
        try await pump(1)
    }

    private func pump(_ seconds: Double) async throws { try await Task.sleep(nanoseconds: UInt64(seconds * 1e9)) }

    // MARK: reading and pressing

    private struct Label { let text: String; let frame: CGRect; let element: NSObject }

    /// SwiftUI builds its accessibility elements only while something reads them, as a UI test would.
    private func enableAccessibility() {
        typealias SetEnabled = @convention(c) (Int32) -> Void
        guard let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return XCTFail("no accessibility automation") }
        unsafeBitCast(symbol, to: SetEnabled.self)(1)
    }

    /// What the window reads, a sheet over it included.
    private func labels() -> [Label] {
        var found: [Label] = [], queue: [NSObject] = [window].compactMap { $0 }, seen = Set<ObjectIdentifier>()
        while !queue.isEmpty {
            let element = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(element)).inserted else { continue }
            if element.isAccessibilityElement, let text = element.accessibilityLabel {
                found.append(Label(text: text, frame: element.accessibilityFrame, element: element))
            }
            queue += (element.accessibilityElements ?? []).compactMap { $0 as? NSObject }
            if let view = element as? UIView { queue += view.subviews }
        }
        return found
    }

    private func press(_ text: String) throws {
        let button = try XCTUnwrap(labels().last { $0.text == text }, "no \(text) in \(labels().map(\.text))")
        XCTAssertTrue(button.element.accessibilityActivate(), text)
    }

    private func picture(_ name: String) throws {
        let window = try XCTUnwrap(window)
        let image = UIGraphicsImageRenderer(size: window.bounds.size).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        if let dir = ProcessInfo.processInfo.environment["TEAM_PHONE_SHOTS_DIR"], !dir.isEmpty {
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
#endif
