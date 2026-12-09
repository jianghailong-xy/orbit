import XCTest
@testable import OrbitKit

final class Phase3LogicTests: XCTestCase {

    private func session(_ id: String, _ status: RunStatus, approvals: Int = 0, title: String? = nil,
                         retryAt: String? = nil) -> Session {
        Session(id: id, title: title ?? id, status: status, agentId: nil, assignedRunnerId: nil,
                pendingApprovals: approvals, branch: nil, updatedAt: nil, agent: nil,
                retryAt: retryAt)
    }

    // MARK: deep links

    func testDeepLinkRoundTrip() {
        for route: Route in [.active, .session("abc"), .task("t1"), .runner("r9")] {
            XCTAssertEqual(DeepLink.parse(DeepLink.url(for: route)), route)
        }
    }

    func testDeepLinkParsing() {
        XCTAssertEqual(DeepLink.parse(URL(string: "orbit://session/019ef")!), .session("019ef"))
        XCTAssertEqual(DeepLink.parse(URL(string: "orbit://active")!), .active)
        XCTAssertNil(DeepLink.parse(URL(string: "https://session/x")!))   // wrong scheme
        XCTAssertNil(DeepLink.parse(URL(string: "orbit://bogus/x")!))     // unknown host
    }

    // MARK: reference links

    func testReferenceLinkRoutesTasksAndSessions() {
        // What agents are told to write instead of a bare id; the ids are from a real reply.
        XCTAssertEqual(ReferenceLink.route(URL(string: "orbit-task:34MUgGQQWqTXPwyihadZ7")!),
                       .task("34MUgGQQWqTXPwyihadZ7"))
        XCTAssertEqual(ReferenceLink.route(URL(string: "orbit-session:5rYtl8WA1NSca2rDrCMHmW")!),
                       .session("5rYtl8WA1NSca2rDrCMHmW"))
        XCTAssertFalse(ReferenceLink.isInert(URL(string: "orbit-task:34MUgGQQWqTXPwyihadZ7")!))
        // A task list switches the Tasks page to its scope — under the spelling the page knows it
        // by, whichever spelling the link used.
        XCTAssertEqual(ReferenceLink.route(URL(string: "orbit-list:347en66xizlGSG9a6Nej5")!),
                       .list("347en66xizlGSG9a6Nej5"))
        let listUUID = "01a0cca0-aeaa-7618-bd5a-caccc089108c"
        XCTAssertEqual(ReferenceLink.route(URL(string: "orbit-list:\(listUUID)")!),
                       ReferenceLink.route(URL(string: "orbit-list:\(PublicID.toPublic(listUUID))")!))
        XCTAssertNotEqual(ReferenceLink.route(URL(string: "orbit-list:\(listUUID)")!), .list(listUUID))
    }

    /// What the composer's `@` names besides a session (docs/mocks/at-workspace-machine): a machine
    /// opens its page in Machines & models; a workspace has no page here, so its name reads as prose.
    func testAtMachineRoutesAndAtWorkspaceReadsAsProse() {
        XCTAssertEqual(ReferenceLink.route(URL(string: "orbit-machine:34MUgGQQWqTXPwyihadZ7")!),
                       .runner("34MUgGQQWqTXPwyihadZ7"))
        XCTAssertFalse(ReferenceLink.isInert(URL(string: "orbit-machine:34MUgGQQWqTXPwyihadZ7")!))
        let workspace = URL(string: "orbit-workspace:34MUgGQQWqTXPwyihadZ7")!
        XCTAssertNil(ReferenceLink.route(workspace))
        XCTAssertTrue(ReferenceLink.isInert(workspace))
    }

    /// A project is not inert either — it opens its own page, which is not a `Route`, through the
    /// app's own link door. So `route` has nothing to return for it, but a view must still draw its
    /// title as a link (`isInert` false), because a tap does lead somewhere.
    func testAProjectHasADestinationWithoutARoute() {
        let project = URL(string: "orbit-project:34MUgGQQWqTXPwyihadZ7")!
        XCTAssertNil(ReferenceLink.route(project))
        XCTAssertFalse(ReferenceLink.isInert(project))
    }

    /// Only a reference that names nothing at all is drawn as prose.
    func testReferenceLinkWithNowhereToGoIsInert() {
        let raw = "orbit-task:not-an-id"
        XCTAssertNil(ReferenceLink.route(URL(string: raw)!), raw)
        XCTAssertTrue(ReferenceLink.isInert(URL(string: raw)!), raw)
    }

    func testOtherLinksAreNotReferences() {
        for raw in ["orbit-attachment:abc123", "orbit://task/abc", "https://example.com/orbit-task:abc"] {
            XCTAssertNil(ReferenceLink.route(URL(string: raw)!), raw)
            XCTAssertFalse(ReferenceLink.isInert(URL(string: raw)!), raw)
        }
    }

    // MARK: poll-diff → notification events

    func testNeedsApprovalTransition() {
        let prev = [session("a", .running, approvals: 0)]
        let cur = [session("a", .running, approvals: 2, title: "Fix bug")]
        XCTAssertEqual(SessionDelta.diff(previous: prev, current: cur),
                       [.needsApproval(sessionID: "a", title: "Fix bug", count: 2)])

        // No re-fire when it was already pending.
        XCTAssertTrue(SessionDelta.diff(previous: cur, current: cur).isEmpty)
    }

    /// A project ready to start is not something blocked on you, so its start request arriving
    /// raises no "Needs your approval" alert — and a blocked tool call landing beside it still does.
    func testAStartRequestIsNotAnnouncedAsAnApproval() {
        func row(_ approvals: Int, _ kind: SessionWaitingKind?) -> Session {
            Session(id: "c", title: "Coordinator", status: .awaitingInput, agentId: nil,
                    assignedRunnerId: nil, pendingApprovals: approvals, waitingKind: kind,
                    branch: nil, updatedAt: nil)
        }
        let idle = row(0, nil), ready = row(1, .startRequest), blocked = row(2, nil)
        XCTAssertTrue(SessionDelta.diff(previous: [idle], current: [ready]).isEmpty)
        XCTAssertEqual(SessionDelta.diff(previous: [ready], current: [blocked]),
                       [.needsApproval(sessionID: "c", title: "Coordinator", count: 2)])
    }

    func testFocusedSessionIsSkipped() {
        let prev = [session("a", .running, approvals: 0)]
        let cur = [session("a", .running, approvals: 1)]
        XCTAssertTrue(SessionDelta.diff(previous: prev, current: cur, focusedSessionID: "a").isEmpty)
    }

    func testFinishedWhenDroppedFromActiveList() {
        let prev = [session("a", .running)]
        let cur: [Session] = []   // 'a' left the Active list → finished, status unknown
        XCTAssertEqual(SessionDelta.diff(previous: prev, current: cur),
                       [.finished(sessionID: "a", title: "a", status: nil)])
    }

    func testFiledSessionIsSkipped() {
        let prev = [session("a", .running)]
        // Completing / trashing 'a' — here or on another client — drops it from Open. That is the
        // user's own action, not a run finishing, so the diff must not announce it.
        XCTAssertTrue(SessionDelta.diff(previous: prev, current: [], filed: ["a"]).isEmpty)
        XCTAssertTrue(SessionDelta.diff(previous: prev, current: [session("a", .succeeded)],
                                        filed: ["a"]).isEmpty)
        // Another session leaving Open in the same snapshot still notifies.
        XCTAssertEqual(SessionDelta.diff(previous: prev + [session("b", .running)], current: [],
                                         filed: ["a"]),
                       [.finished(sessionID: "b", title: "b", status: nil)])
    }

    func testOnlyTaskDoneAnnouncesFinish() {
        // The reaper files a successful task's session for you — the one departure from Open that
        // really is the work finishing.
        XCTAssertTrue(SessionDelta.announcesFinish(endReason: "task_done"))
        // Every hand filing, and every reason the client doesn't know (completing a session that
        // had already ended forwards its old endReason), reads as filed.
        for reason in ["completed", "deleted", "cancelled", "ended", "task_cancelled", "idle"] {
            XCTAssertFalse(SessionDelta.announcesFinish(endReason: reason), reason)
        }
        XCTAssertFalse(SessionDelta.announcesFinish(endReason: nil))
    }

    func testFinishedWithTerminalStatusInSnapshot() {
        let prev = [session("a", .running)]
        let cur = [session("a", .failed)]
        XCTAssertEqual(SessionDelta.diff(previous: prev, current: cur),
                       [.finished(sessionID: "a", title: "a", status: .failed)])
    }

    func testFailureWithRetryArmedIsNotAnOutcome() {
        let armed = session("a", .failed, retryAt: "2026-08-13T10:05:00Z")
        // The quota reset / provider recovery re-sends the same message on its own, so the run
        // isn't over — and the failure is not the user's news yet.
        XCTAssertTrue(SessionDelta.diff(previous: [session("a", .running)], current: [armed]).isEmpty)
        // Nor is the retry firing and the session going live again.
        XCTAssertTrue(SessionDelta.diff(previous: [armed], current: [session("a", .running)]).isEmpty)
        // Giving up moves no status — the row stays FAILED and only the armed retry clears. That
        // is the transition the user has to hear about, and it was the one nothing announced.
        XCTAssertEqual(SessionDelta.diff(previous: [armed], current: [session("a", .failed)]),
                       [.finished(sessionID: "a", title: "a", status: .failed)])
        // Settled on both sides: nothing new to say.
        XCTAssertTrue(SessionDelta.diff(previous: [session("a", .failed)],
                                        current: [session("a", .failed)]).isEmpty)
    }

    // MARK: notification content + intent

    func testNotificationContent() {
        let approval = Notifications.content(for: .needsApproval(sessionID: "s1", title: "Deploy", count: 3))
        XCTAssertEqual(approval.identifier, "approval-s1")
        XCTAssertEqual(approval.categoryIdentifier, Notifications.approvalCategory)
        XCTAssertEqual(approval.route, .session("s1"))
        XCTAssertEqual(approval.body, "Deploy — 3 pending")

        let failed = Notifications.content(for: .finished(sessionID: "s2", title: "Migrate", status: .failed))
        XCTAssertEqual(failed.title, "Session failed")
        XCTAssertEqual(failed.identifier, "finished-s2")
    }

    func testNotificationIntent() {
        let ui = ["sessionID": "s1", "kind": "approval"]
        XCTAssertEqual(Notifications.intent(actionId: Notifications.actionAllow, userInfo: ui),
                       .approve(sessionID: "s1", behavior: .allow))
        XCTAssertEqual(Notifications.intent(actionId: Notifications.actionDeny, userInfo: ui),
                       .approve(sessionID: "s1", behavior: .deny))
        XCTAssertEqual(Notifications.intent(actionId: Notifications.actionReply, userInfo: ui, responseText: "ship it"),
                       .reply(sessionID: "s1", text: "ship it"))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: ui),
                       .open(.session("s1")))
        XCTAssertNil(Notifications.intent(actionId: Notifications.actionReply, userInfo: ui, responseText: "   "))
        XCTAssertNil(Notifications.intent(actionId: Notifications.actionAllow, userInfo: [:]))   // no session

        // A runner draining for its update with the owner's work waiting (D3, kind runner-updating) names no
        // session: a tap opens the runner's page, by the lists' spelling of its id. Other runner alerts stay untapped.
        let drain = ["kind": "runner-updating", "runnerID": "019a0000-0000-7000-8000-000000000003"]
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: drain),
                       .open(.runner(PublicID.toPublic("019a0000-0000-7000-8000-000000000003"))))
        XCTAssertNil(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                          userInfo: ["kind": "runner-updating"]), "it names its runner")
        // An engine signed out, Claude blocked in the runner's region, and the runner gone offline or back name the runner
        // too, and open it.
        for kind in ["engine-signed-out", "claude-region-blocked", "runner-offline", "runner-online"] {
            XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                                userInfo: ["kind": kind, "runnerID": "019a0000-0000-7000-8000-000000000003"]),
                           .open(.runner(PublicID.toPublic("019a0000-0000-7000-8000-000000000003"))), kind)
            XCTAssertNil(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                              userInfo: ["kind": kind]), "\(kind) names its runner")
        }
        // A project nobody has opens the quiet run's session, else its task; an older push naming
        // neither opens the project; without any id there is nothing to open.
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "project-orphan", "projectID": "p1",
                                                       "taskID": "019a0000-0000-7000-8000-000000000027", "sessionID": "s1"]),
                       .open(.session("s1")))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "project-orphan", "projectID": "p1",
                                                       "taskID": "019a0000-0000-7000-8000-000000000027"]),
                       .open(.task(PublicID.toPublic("019a0000-0000-7000-8000-000000000027"))))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "project-orphan", "projectID": "p1"]),
                       .openProject(projectID: "p1"))
        XCTAssertNil(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                          userInfo: ["kind": "project-orphan"]))

        // A merge into main waiting on the owner opens the project's page, where its card is
        // (owner decision 2026-10-06); every other owner item still opens the conversation.
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "project-done", "projectID": "p1"]),
                       .openProject(projectID: "p1"))
        let merge = ["sessionID": "s1", "kind": "approve-merge-to-main", "projectID": "p1", "openItemID": "i1"]
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: merge),
                       .openProjectMerge(projectID: "p1", sessionID: "s1"))
        let question = ["sessionID": "s1", "kind": "coordinator-question", "projectID": "p1", "openItemID": "i2"]
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: question),
                       .open(.session("s1")))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["sessionID": "s1", "kind": "approve-merge-to-main"]),
                       .open(.session("s1")), "an alert naming no project still opens its conversation")

        // A crossing request opens the conversation that draws its decision card; a source with no
        // coordinator conversation leaves only the project to open.
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "crossing-request", "sessionID": "s3",
                                                       "projectID": "p1", "handoffID": "h1"]),
                       .open(.session("s3")))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "crossing-request", "projectID": "p1",
                                                       "handoffID": "h1"]),
                       .openProject(projectID: "p1"))
        XCTAssertNil(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                          userInfo: ["kind": "crossing-request", "handoffID": "h1"]),
                     "nothing to open without a conversation or a project")

        // A decision card that became the owner's opens the conversation its card is drawn in — a project's
        // card too, whose payload also names the project — and names nothing to open without one.
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": Notifications.decisionCardKind, "cardKind": "EVIDENCE",
                                                       "sessionID": "s4", "taskID": "t1"]),
                       .open(.session("s4")))
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "decision-card", "cardKind": "DONE_REQUEST",
                                                       "sessionID": "s5", "projectID": "p1"]),
                       .open(.session("s5")), "the coordinator conversation, not the project page")
        XCTAssertNil(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                          userInfo: ["kind": "decision-card", "cardKind": "STANDARD_SET", "projectID": "p1"]),
                     "a decision card names the conversation its card is drawn in")
    }

    // MARK: menu-bar summary

    func testMenuBarSummary() {
        let sessions = [
            session("a", .running, approvals: 2, title: "A"),
            session("b", .running, title: "B"),
            session("c", .pending, title: "C"),
            session("d", .succeeded),   // excluded from Active
        ]
        let s = MenuBar.summary(from: sessions)
        XCTAssertEqual(s.needsYou, 1)
        XCTAssertEqual(s.running, 1)
        XCTAssertEqual(s.queued, 1)
        XCTAssertEqual(s.badge, "1")
        // needsYou first, then running; queued/terminal not in quick items.
        XCTAssertEqual(s.items.map(\.id), ["a", "b"])
        XCTAssertEqual(s.items.first?.subtitle, "2 pending approvals")
    }

    func testBadgeCap() {
        XCTAssertNil(MenuBar.badge(0))
        XCTAssertEqual(MenuBar.badge(5), "5")
        XCTAssertEqual(MenuBar.badge(150), "99+")
    }
}
