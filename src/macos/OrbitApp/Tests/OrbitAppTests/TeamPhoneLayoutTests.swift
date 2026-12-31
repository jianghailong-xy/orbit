#if os(iOS)
import OrbitKit
import SwiftUI
import UIKit
import XCTest
@testable import Orbit

/// Team accounts on a phone (docs/mocks/team-accounts, boards 3, 7 and 11): the new-session page names its account, an
/// invitation for another address leads to the sign-in and is kept, the reason a task cannot run is read whole, and a
/// Cloud Machine's Assign sheet stays until it is closed.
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

    func testTheNewSessionPageNamesTheAccountOnlyForSomebodyInATeam() async throws {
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
            XCTAssertEqual(Set(chips), accounts.count == 1 ? [] : ["Account: \(team ?? "Hailong")"], "\(name): \(labels().map(\.text))")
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
        try await show(NavigationStack { SettingsHomeView() }, in: app)
        try await pump(1)
        try picture("settings-create-team-row")
        try press("Create a team")
        try await pump(1.5)
        XCTAssertTrue(labels().contains { $0.text == "Create team" }, "\(labels().map(\.text))")
        try picture("settings-create-team-form")
        try press("Cancel")
        try await pump(1.5)
        XCTAssertFalse(labels().contains { $0.text == "Create team" })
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
        app.teamInvite = TeamInviteLink(token: "abc-1")
        try await pump(1.5)
        try press("Join the team")
        try await pump(1.5)
        XCTAssertTrue(labels().contains { $0.text == "This invitation is for another address" }, "\(labels().map(\.text))")
        try picture("invite-other-address")
        try press("Use another account")
        try await pump(2.5)
        XCTAssertFalse(app.signedIn)
        XCTAssertEqual(app.teamInvite?.token, "abc-1", "kept for whoever signs in next")
        XCTAssertTrue(labels().contains { $0.text == "Sign in to join the team" }, "\(labels().map(\.text))")
        try picture("invite-sign-in")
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

    private static let cloudMachine = #"[{"id":"r1","name":"cloud-1","displayName":"Cloud Machine 1","online":true,"managed":true,"status":"ONLINE","maxConcurrent":4,"activeSessions":0,"assignedTo":{"id":"0190a000-0000-7000-8000-000000000002","name":"Mei"},"memberLogins":[],"engines":[{"engine":"claude","installed":true,"auth":"no"}]}]"#
    private static let members = #"{"members":[{"userId":"0190a000-0000-7000-8000-000000000001","name":"Hailong","role":"ADMIN"},{"userId":"0190a000-0000-7000-8000-000000000002","name":"Mei","role":"MEMBER"},{"userId":"0190a000-0000-7000-8000-000000000003","name":"Jun","role":"MEMBER"}],"invites":[]}"#

    /// The app's own gate (`OrbitiOSApp.RootView`), with nothing behind the sheet.
    private struct Gate: View {
        @Environment(AppModel.self) private var model
        var body: some View {
            if model.signedIn { Color.clear.accountSheets(model) } else { LoginView() }
        }
    }

    // MARK: the app

    private func app(accounts: [String], more: [String: Data] = [:]) async throws -> AppModel {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "The phone's pages.")
        stub?.stop()
        let now = ISO8601DateFormatter().string(from: Date())
        let stub = try ColumnStubServer(routes: [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1","provider":"claude","enabled":true}]"#.utf8),
            "/api/sessions": Data("[]".utf8),
            "/api/accounts": Data("[\(accounts.joined(separator: ","))]".utf8),
            "/api/tasks/t1": Data(#"{"id":"t1","title":"Rename the export button","status":"OPEN","description":"Call it Download.","createdAt":"\#(now)","updatedAt":"\#(now)"}"#.utf8),
        ].merging(more) { $1 }, refused: [
            "POST /api/accounts/invites/accept": Data(#"{"code":"TEAM_INVITE_OTHER_EMAIL","message":"It was sent to a different email."}"#.utf8),
        ])
        self.stub = stub
        let app = AppModel()
        app.configureForShots(try await stub.start())
        app.user = try JSONDecoder().decode(User.self, from: Data(#"{"id":"0190a000-0000-7000-8000-000000000001","email":"hailong@acme.test","name":"Hailong"}"#.utf8))
        app.signedIn = true
        await app.accounts.load()
        XCTAssertEqual(app.accounts.all.count, accounts.count)
        return app
    }

    private func show(_ view: some View, in app: AppModel) async throws {
        enableAccessibility()
        window?.isHidden = true
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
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
        let attachment = XCTAttachment(image: UIGraphicsImageRenderer(size: window.bounds.size).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        })
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
#endif
