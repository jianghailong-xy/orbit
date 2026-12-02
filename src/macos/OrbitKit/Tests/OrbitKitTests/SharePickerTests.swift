import XCTest
@testable import OrbitKit

final class SharePickerTests: XCTestCase {
    private let mb: Int64 = 1024 * 1024

    func testFilesOverTheAttachCapAreStruckOutAndTheRestGo() {
        let ok = SharePickerItem(id: 0, name: "notes.txt", kind: .file(mime: "text/plain", bytes: 25 * 1024))
        let big = SharePickerItem(id: 1, name: "dump.zip", kind: .file(mime: "application/zip", bytes: 26 * mb))
        let edge = SharePickerItem(id: 2, name: "edge.bin", kind: .file(mime: "application/octet-stream", bytes: 25 * mb))
        XCTAssertNil(ok.rejectReason)
        XCTAssertEqual(big.rejectReason, "Too large (max 25 MB)")
        XCTAssertNil(edge.rejectReason)
        XCTAssertEqual([ok, big, edge].filter(\.goes).map(\.id), [0, 2])
    }

    func testAnInlineImageIsHeldToTheComposersImageCap() {
        let photo = SharePickerItem(id: 0, name: "IMG_1.png", kind: .file(mime: "image/png", bytes: 6 * mb))
        XCTAssertEqual(photo.rejectReason, "Too large (max 5 MB)")
    }

    func testUnsupportedAndEmptyItemsAreStruckOut() {
        XCTAssertEqual(SharePickerItem(id: 0, name: "x", kind: .unsupported).rejectReason, "Not supported")
        XCTAssertEqual(SharePickerItem(id: 0, name: "x", kind: .file(mime: "text/plain", bytes: 0)).rejectReason,
                       "Not supported")
        XCTAssertNil(SharePickerItem(id: 0, name: "x", kind: .text("hi", isURL: false)).rejectReason)
    }

    func testChipBadges() {
        XCTAssertEqual(SharePickerItem(id: 0, name: "a.txt", kind: .file(mime: "text/plain", bytes: 1)).badge, "TXT")
        XCTAssertEqual(SharePickerItem(id: 0, name: "https://x", kind: .text("https://x", isURL: true)).badge, "LINK")
    }

    func testRowsAreOneWorkspacesSessionsNewestFirstAndSearchMatchesTheTitle() {
        let snap = RecentSessionsSnapshot(sessions: [
            .init(id: "a", title: "Release notes for 0.9", workspaceId: "w1", workspaceName: "orbit-develop",
                  updatedAt: Date(timeIntervalSince1970: 100)),
            .init(id: "b", title: "Fix login redirect", workspaceId: "w1", workspaceName: "orbit-develop",
                  updatedAt: Date(timeIntervalSince1970: 300)),
            .init(id: "c", title: "Android cold-start crash", workspaceId: "w2", workspaceName: "orbit-android",
                  updatedAt: Date(timeIntervalSince1970: 200)),
        ])
        XCTAssertEqual(SharePicker.rows(snap, workspaceId: "w1").map(\.id), ["b", "a"])
        XCTAssertEqual(SharePicker.rows(snap, workspaceId: "w1", query: "LOGIN").map(\.id), ["b"])
        XCTAssertEqual(SharePicker.rows(snap, workspaceId: "w1", query: "develop").map(\.id), [],
                       "the workspace is already chosen: search reads titles only")
        XCTAssertEqual(SharePicker.rows(snap, workspaceId: "w2").map(\.id), ["c"])
        XCTAssertEqual(SharePicker.rows(snap, workspaceId: "w9").map(\.id), [])
    }

    func testTheWorkspacePageListsTheChosenAndLastMovedUnderRecentAndTheRestByName() {
        let at = { (s: Double) in Date(timeIntervalSince1970: s) }
        let names = ["orbit-ws10", "orbit-ws02", "orbit-ws01", "orbit-ws03", "orbit-prod", "orbit-ws05", "orbit-ws04"]
        let snap = RecentSessionsSnapshot(
            sessions: [
                .init(id: "s1", title: "t", workspaceId: "orbit-ws03", workspaceName: "orbit-ws03", updatedAt: at(500)),
                .init(id: "s2", title: "t", workspaceId: "orbit-ws05", workspaceName: "orbit-ws05", updatedAt: at(400)),
                .init(id: "s3", title: "t", workspaceId: "orbit-ws04", workspaceName: "orbit-ws04", updatedAt: at(300)),
                .init(id: "s4", title: "t", workspaceId: "orbit-ws01", workspaceName: "orbit-ws01", updatedAt: at(900)),
            ],
            workspaces: names.map { .init(id: $0, name: $0, offline: $0 == "orbit-ws04") })
        let groups = SharePicker.workspaceGroups(snap, chosen: "orbit-ws10")
        XCTAssertEqual(groups.recent.map(\.id), ["orbit-ws10", "orbit-ws01", "orbit-ws03"],
                       "the chosen one first, then the ones whose sessions moved last")
        XCTAssertEqual(groups.all.map(\.id), ["orbit-prod", "orbit-ws02", "orbit-ws04", "orbit-ws05"],
                       "the rest once each, by name with numbers compared as numbers")
        XCTAssertTrue(groups.all.first { $0.id == "orbit-ws04" }!.offline)

        let search = SharePicker.workspaceGroups(snap, chosen: "orbit-ws10", query: "WS0")
        XCTAssertEqual(search.recent.map(\.id), [])
        XCTAssertEqual(search.all.map(\.id), ["orbit-ws01", "orbit-ws02", "orbit-ws03", "orbit-ws04", "orbit-ws05"])
    }

    func testAnOlderSnapshotWithoutWorkspacesOffersTheSessionsOwn() {
        let snap = RecentSessionsSnapshot(sessions: [
            .init(id: "a", title: "t", workspaceId: "w1", workspaceName: "one", updatedAt: Date(timeIntervalSince1970: 1)),
            .init(id: "b", title: "t", workspaceId: "w2", workspaceName: "two", updatedAt: Date(timeIntervalSince1970: 3)),
            .init(id: "c", title: "t", workspaceId: "w1", workspaceName: "one", updatedAt: Date(timeIntervalSince1970: 2)),
        ])
        XCTAssertEqual(snap.choices.map(\.id), ["w2", "w1"])
        XCTAssertEqual(snap.defaultWorkspace?.id, "w2")
    }

    func testDefaultWorkspaceIsTheAppsElseTheNewestSessions() {
        let row = RecentSessionsSnapshot.Row(id: "a", title: "t", workspaceId: "w9", workspaceName: "nine",
                                             updatedAt: Date())
        XCTAssertEqual(RecentSessionsSnapshot(sessions: [row]).defaultWorkspace?.id, "w9")
        XCTAssertEqual(RecentSessionsSnapshot(sessions: [row], workspaces: [.init(id: "w1", name: "one")])
            .defaultWorkspace?.id, "w1")
        XCTAssertNil(RecentSessionsSnapshot(sessions: []).defaultWorkspace)
    }

    func testASnapshotWithoutWorkspacesStillDecodes() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let json = #"{"version":1,"snapshot":{"sessions":[]}}"#
        try Data(json.utf8).write(to: dir.appendingPathComponent("RecentSessions.json"))
        XCTAssertEqual(RecentSessionsSnapshotStore(root: dir).load(), RecentSessionsSnapshot(sessions: []))
    }

    func testAWorkspaceWithoutAnOfflineFlagReadsAsOnlineAndTheFlagRoundTrips() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let json = #"{"version":1,"snapshot":{"sessions":[],"workspaces":[{"id":"w1","name":"one"}]}}"#
        try Data(json.utf8).write(to: dir.appendingPathComponent("RecentSessions.json"))
        XCTAssertEqual(RecentSessionsSnapshotStore(root: dir).load()?.workspaces, [.init(id: "w1", name: "one")])
        let snap = RecentSessionsSnapshot(sessions: [], workspaces: [.init(id: "w2", name: "two", offline: true)])
        try RecentSessionsSnapshotStore(root: dir).save(snap)
        XCTAssertEqual(RecentSessionsSnapshotStore(root: dir).load(), snap)
    }

    // MARK: ordered by the owner's own last send

    private func at(_ s: Double) -> Date { Date(timeIntervalSince1970: s) }

    /// Agents move a session's activity all the time; the person's own send is what the sheet orders by.
    private var busyWorkspace: RecentSessionsSnapshot {
        RecentSessionsSnapshot(sessions: [
            .init(id: "agent-busy", title: "Task: busy", workspaceId: "w1", workspaceName: "ws", updatedAt: at(1_000)),
            .init(id: "sent-old", title: "Windows", workspaceId: "w1", workspaceName: "ws", updatedAt: at(400),
                  ownerLastSentAt: at(200)),
            .init(id: "agent-idle", title: "Task: idle", workspaceId: "w1", workspaceName: "ws", updatedAt: at(500)),
            .init(id: "sent-new", title: "Runner shells", workspaceId: "w1", workspaceName: "ws", updatedAt: at(300),
                  ownerLastSentAt: at(300)),
        ])
    }

    func testRowsPutTheSessionsYouSentInFirstNewestSendFirstThenTheRestByActivity() {
        XCTAssertEqual(SharePicker.rows(busyWorkspace, workspaceId: "w1").map(\.id),
                       ["sent-new", "sent-old", "agent-busy", "agent-idle"],
                       "your sends first by your last send, however busy an agent keeps the others")
        XCTAssertEqual(SharePicker.rows(busyWorkspace, workspaceId: "w1", query: "task").map(\.id),
                       ["agent-busy", "agent-idle"])
    }

    func testTheAllSessionsPageSplitsYouSentRecentlyFromOtherOpenSessions() {
        let groups = SharePicker.sessionGroups(busyWorkspace, workspaceId: "w1")
        XCTAssertEqual(groups.sent.map(\.id), ["sent-new", "sent-old"])
        XCTAssertEqual(groups.others.map(\.id), ["agent-busy", "agent-idle"])
        XCTAssertEqual(ShareCopy.youSentRecently, "You sent recently")
        XCTAssertEqual(ShareCopy.otherOpenSessions, "Other open sessions")
    }

    func testTheSubtitleSaysYouSentForASessionOrderedByYourSendElseActive() {
        let now = at(10_000)
        let sent = RecentSessionsSnapshot.Row(id: "a", title: "t", workspaceId: "w", workspaceName: "ws",
                                              updatedAt: now.addingTimeInterval(-60), ownerLastSentAt: now.addingTimeInterval(-40 * 60))
        let active = RecentSessionsSnapshot.Row(id: "b", title: "t", workspaceId: "w", workspaceName: "ws",
                                                updatedAt: now.addingTimeInterval(-41 * 60))
        XCTAssertEqual(ShareCopy.sessionSubtitle(sent, now: now), "you sent 40m ago")
        XCTAssertEqual(ShareCopy.sessionSubtitle(active, now: now), "active 41m ago")
    }

    func testRecentWorkspacesOrderByYourLastSendWherePresent() {
        let snap = RecentSessionsSnapshot(
            sessions: [
                .init(id: "s1", title: "t", workspaceId: "busy", workspaceName: "busy", updatedAt: at(900)),
                .init(id: "s2", title: "t", workspaceId: "mine", workspaceName: "mine", updatedAt: at(100),
                      ownerLastSentAt: at(100)),
                .init(id: "s3", title: "t", workspaceId: "older", workspaceName: "older", updatedAt: at(800),
                      ownerLastSentAt: at(50)),
            ],
            workspaces: ["chosen", "busy", "mine", "older"].map { .init(id: $0, name: $0) })
        XCTAssertEqual(SharePicker.workspaceGroups(snap, chosen: "chosen").recent.map(\.id), ["chosen", "mine", "older"],
                       "the ones you sent in last, before one only agents keep busy")
    }

    func testASnapshotWithoutTheSendFieldStillLoadsAndOrdersByActivity() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        // What a build before ownerLastSentAt wrote: rows with updatedAt alone.
        let json = #"{"version":1,"snapshot":{"sessions":["#
            + #"{"id":"a","title":"A","workspaceId":"w1","workspaceName":"ws","updatedAt":100000},"#
            + #"{"id":"b","title":"B","workspaceId":"w1","workspaceName":"ws","updatedAt":300000},"#
            + #"{"id":"c","title":"C","workspaceId":"w1","workspaceName":"ws","updatedAt":200000}]}}"#
        try Data(json.utf8).write(to: dir.appendingPathComponent("RecentSessions.json"))
        let snap = try XCTUnwrap(RecentSessionsSnapshotStore(root: dir).load(), "an older snapshot no longer loads")
        XCTAssertEqual(snap.sessions.map(\.ownerLastSentAt), [nil, nil, nil])
        XCTAssertEqual(SharePicker.rows(snap, workspaceId: "w1").map(\.id), ["b", "c", "a"])
        XCTAssertEqual(SharePicker.sessionGroups(snap, workspaceId: "w1").sent.map(\.id), [])
        XCTAssertEqual(ShareCopy.sessionSubtitle(snap.sessions[0], now: at(100 + 41 * 60)), "active 41m ago")

        try RecentSessionsSnapshotStore(root: dir).save(busyWorkspace)
        XCTAssertEqual(RecentSessionsSnapshotStore(root: dir).load(), busyWorkspace, "the send round-trips")
    }

    func testTheSnapshotCarriesTheSessionsOwnerLastSentAt() throws {
        let decode = { (json: String) in try JSONDecoder().decode(Session.self, from: Data(json.utf8)) }
        let sessions = try [
            decode(#"{"id":"busy","title":"Task: busy","status":"RUNNING","agentId":"w1","updatedAt":"2026-12-02T10:00:00.000Z"}"#),
            decode(#"{"id":"mine","title":"Mine","status":"AWAITING_INPUT","agentId":"w1","#
                + #""updatedAt":"2026-12-02T09:00:00.000Z","ownerLastSentAt":"2026-12-02T08:30:00.000Z"}"#),
            decode(#"{"id":"old","title":"Old server","status":"AWAITING_INPUT","agentId":"w1","updatedAt":"2026-12-02T09:30:00.000Z","ownerLastSentAt":null}"#),
        ]
        XCTAssertEqual(sessions[1].ownerLastSentAt, "2026-12-02T08:30:00.000Z")
        XCTAssertNil(sessions[2].ownerLastSentAt)
        let snap = RecentSessionsSnapshot.from(sessions: sessions, workspaces: [.init(id: "w1", name: "ws")])
        XCTAssertEqual(snap.sessions.map(\.id), ["mine", "busy", "old"])
        XCTAssertEqual(snap.sessions[0].ownerLastSentAt, RelativeTime.parse("2026-12-02T08:30:00.000Z"))
        XCTAssertNil(snap.sessions[1].ownerLastSentAt)
    }

    func testComposerTextJoinsTheSharedTexts() {
        XCTAssertEqual(SharePicker.composerText(sharedTexts: [" https://x.dev ", "look"]), "https://x.dev\n\nlook")
        XCTAssertNil(SharePicker.composerText(sharedTexts: ["  "]))
    }

    func testSheetCopy() {
        XCTAssertEqual(ShareCopy.inWorkspace("orbit-ws01"), "In orbit-ws01")
        XCTAssertEqual(ShareCopy.allSessions(in: "orbit-ws01"), "All sessions in orbit-ws01")
        XCTAssertEqual(ShareCopy.searchSessions(in: "orbit-ws01"), "Search sessions in orbit-ws01")
        XCTAssertEqual(ShareCopy.searchWorkspaces(10), "Search 10 workspaces")
    }

    func testNotificationAndToastCopy() {
        XCTAssertEqual(ShareCopy.notificationBody(files: 1, title: "Fix login redirect"),
                       "1 file ready in “Fix login redirect” — tap to finish")
        XCTAssertEqual(ShareCopy.notificationBody(files: 3, title: "T"), "3 files ready in “T” — tap to finish")
        XCTAssertEqual(ShareCopy.notificationBody(files: 0, title: "T"), "Your text is ready in “T” — tap to finish")
        XCTAssertEqual(ShareCopy.filesAdded(1), "1 shared file added")
        XCTAssertEqual(ShareCopy.filesAdded(2), "2 shared files added")
        XCTAssertEqual(ShareCopy.added(to: "T"), "Added to “T”")
    }

    func testShareLinkRoundTripsAndBecomesAnIntent() {
        let url = ShareHandoffLink.url(target: .session(id: "5rYtl8WA1NSca2rDrCMHmW"), entryID: "E1")
        XCTAssertEqual(url.absoluteString, "orbit-session://5rYtl8WA1NSca2rDrCMHmW?share=E1")
        XCTAssertEqual(ShareHandoffLink.entryID(in: url), "E1")
        XCTAssertEqual(ShareHandoffLink.url(target: .newSession(workspaceId: "w"), entryID: "E2").absoluteString,
                       "orbit-session://new?share=E2")
        XCTAssertNil(ShareHandoffLink.entryID(in: URL(string: "orbit://session/abc?share=E1")!))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: [ShareHandoffLink.userInfoKey: url.absoluteString]),
                       .openShare(entryID: "E1"))
    }
}
