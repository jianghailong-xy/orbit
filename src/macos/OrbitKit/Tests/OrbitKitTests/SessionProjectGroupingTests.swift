import Foundation
import XCTest
@testable import OrbitKit

final class SessionProjectGroupingTests: XCTestCase {
    private let now = RelativeTime.parse("2026-10-04T10:00:00Z")!

    private func ago(_ minutes: Double) -> String {
        ISO8601DateFormatter().string(from: now.addingTimeInterval(-minutes * 60))
    }

    private func session(_ id: String, role: SessionProjectMembership.Role? = .task,
                         projectID: String = "p1", projectStatus: ProjectStatus = .open,
                         workspace: String? = "w1", workspaceRef: SessionAgentRef? = nil,
                         title: String? = nil, folder: String? = nil,
                         state: SessionRunState = .awaitingInput, approvals: Int = 0,
                         waitingKind: SessionWaitingKind? = nil, since: [String] = [],
                         bg: Int = 0, jobs: Int = 0, subagents: Int = 0,
                         pinnedAt: String? = nil, lastTurnAt: String? = "2026-10-04T09:40:00Z",
                         listedAt: String? = nil,
                         createdAt: String? = "2026-10-04T09:00:00Z",
                         reply: String? = "Last reply", userText: String? = nil,
                         tool: String? = nil, review: ConfirmationUnderReview? = nil) -> Session {
        Session(id: id, title: title ?? id, status: .awaitingInput, runState: state,
                agentId: workspace, assignedRunnerId: nil, pendingApprovals: approvals,
                waitingKind: waitingKind,
                ownerItems: since.enumerated().map { index, at in
                    SessionOwnerItem(itemId: "\(id)-\(index)", kind: .coordinatorQuestion,
                                     title: "Question", since: at)
                },
                branch: nil, updatedAt: nil,
                projectId: role == .coordinator ? projectID : nil,
                projectTitle: role == .coordinator ? "Project one" : nil,
                lastAssistantText: reply, lastToolUse: tool, lastUserText: userText,
                runningBgCount: bg, runningBgJobCount: jobs, runningSubagentCount: subagents,
                agent: workspaceRef,
                pinnedAt: pinnedAt, createdAt: createdAt, lastTurnAt: lastTurnAt, listedAt: listedAt,
                folderId: folder, confirmationUnderReview: review,
                projectMembership: role.map {
                    SessionProjectMembership(projectId: projectID, projectTitle: "Project one",
                                             projectStatus: projectStatus, role: $0)
                })
    }

    private func coordinator(folder: String? = nil, approvals: Int = 0,
                             pinnedAt: String? = nil, lastTurnAt: String? = "2026-10-04T09:40:00Z") -> Session {
        session("coordinator", role: .coordinator, folder: folder, approvals: approvals,
                pinnedAt: pinnedAt, lastTurnAt: lastTurnAt)
    }

    private func folder(_ id: String, _ name: String) -> SessionFolder {
        SessionFolder(id: id, workspaceId: "w1", name: name)
    }

    private func project(held: ProjectListCoordinatorItems? = nil) -> ProjectSummary {
        ProjectSummary(id: "p1", title: "Project summary", buckets: ProjectBuckets(running: 2),
                       lastActivityAt: ago(1), attention: ProjectListAttention(coordinatorItems: held),
                       taskCounts: ProjectSidebarTaskCounts(done: 3, failed: 1, total: 8))
    }

    private func listing(_ sessions: [Session], view: SessionView = .open, byTag: Bool = false,
                         searching: Bool = false, folderID: String? = nil, offline: Bool = false,
                         projects: [ProjectSummary]? = nil, folders: [SessionFolder] = [],
                         workspace: String? = nil,
                         coordinators: [Session] = [], content: [Session]? = nil,
                         watching: [String: WatchSessionSummary] = [:],
                         line: ((Session) -> SessionLine)? = nil) -> SessionProjectListing {
        SessionProjectGrouping.listing(sessions, folders: folders, projects: projects ?? [project()],
                                       view: view, byTag: byTag, searching: searching, folderID: folderID,
                                       workspaceID: workspace,
                                       runnerOffline: offline, now: now, coordinators: coordinators,
                                       contentSessions: content, watching: watching, line: line)
    }

    func testAProjectRowsOwnLineSpeaksTheReadersLanguage() {
        let out = SessionProjectGrouping.listing([session("worker")], folders: [], projects: [project()],
                                                 view: .open, byTag: false, now: now, l10n: OrbitL10n(.zhHans))
        XCTAssertEqual(out.projects.first?.line, SessionLine(text: "没有协调者", tone: .preview))
    }

    /// A landing is no session: the folder its project is filed in runs with it, while the row's landing
    /// line says it is at work.
    func testAFolderRunsWhileAProjectFiledInItIsLanding() {
        let folders = [folder("f1", "Release"), folder("f2", "Tasks")]
        func statuses(_ state: String, approvals: Int = 0, offline: Bool = false) -> [WorkspaceNavigationStatus] {
            let job = ProjectIntegrationInFlight(state: state, startedAt: ago(1), kind: "LANDING_STEP_SHELL",
                                                 phase: "FETCH", heartbeatAt: ago(0), liveness: "LIVE")
            let landing = ProjectSummary(id: "p1", title: "Project summary", buckets: ProjectBuckets(),
                                         integration: ProjectListIntegration(line: .projectBranch, ref: "project/one",
                                                                             activeJobCount: 3, inFlight: job))
            return listing([coordinator(folder: "f1", approvals: approvals), session("worker", folder: "f2")],
                           offline: offline, projects: [landing], folders: folders).folders.map(\.status)
        }
        XCTAssertEqual(statuses("RUNNING"), [.running, .idle])
        XCTAssertEqual(statuses("QUEUED"), [.idle, .idle])
        XCTAssertEqual(statuses("RUNNING", approvals: 1), [.needsYou(1), .idle])
        XCTAssertEqual(statuses("RUNNING", offline: true), [.idle, .idle])
    }

    /// Design §4.3 (owner 2026-11-07): a DONE or CANCELLED project's row leads its menu with Complete,
    /// in Open only; an OPEN project's row has no completion.
    func testOnlyAFinishedProjectInOpenOffersComplete() {
        for status in ProjectStatus.allCases {
            let members = [session("coordinator", role: .coordinator, projectStatus: status),
                           session("worker", projectStatus: status)]
            for view in [SessionView.open, .completed] {
                let row = listing(members, view: view, projects: []).projects.first
                XCTAssertEqual(row?.status, status)
                XCTAssertEqual(row?.offersComplete(in: view),
                               view == .open && (status == .done || status == .cancelled),
                               "\(status) in \(view)")
            }
        }
    }

    func testAllMembershipRolesMergeInOpenAndCompleted() {
        let members = [coordinator()] + [SessionProjectMembership.Role.task, .context, .judgment, .child]
            .map { session($0.rawValue, role: $0) }
        for view in [SessionView.open, .completed] {
            let out = listing(members + [session("ordinary", role: nil)], view: view)
            XCTAssertEqual(out.projects.count, 1)
            XCTAssertEqual(out.projects.first?.members, members)
            XCTAssertEqual(out.projects.first?.title, "Project summary")
            XCTAssertEqual(out.sessions.map(\.id), ["ordinary"])
            XCTAssertEqual(out.entries.map(\.id), ["ordinary", "p1"])
        }
    }

    func testTrashTagsAndSearchKeepFiledMembersFlat() {
        let sessions = [coordinator(folder: "f1"), session("worker"), session("ordinary", role: nil)]
        for (view, byTag, searching) in [(SessionView.trash, false, false), (.open, true, false),
                                         (.completed, true, false), (.open, false, true)] {
            let out = listing(sessions, view: view, byTag: byTag, searching: searching,
                              folders: [folder("f1", "Filed")])
            XCTAssertEqual(out.sessions, sessions)
            XCTAssertTrue(out.projects.isEmpty)
            XCTAssertTrue(out.folders.isEmpty)
            XCTAssertEqual(out.entries, sessions.map(SessionProjectEntry.session))
        }
        XCTAssertTrue(SessionProjectGrouping.listShowsProjects(view: .open, byTag: false))
        XCTAssertTrue(SessionProjectGrouping.listShowsProjects(view: .completed, byTag: false))
    }

    func testLegacyProjectRelationDoesNotInventMembership() throws {
        let legacy = try JSONDecoder().decode(Session.self, from: Data(
            #"{"id":"legacy","status":"AWAITING_INPUT","projectId":"p1","projectTitle":"Project one"}"#.utf8))
        let out = listing([legacy, session("ordinary", role: nil)])
        XCTAssertTrue(out.projects.isEmpty)
        XCTAssertEqual(out.sessions.map(\.id), ["legacy", "ordinary"])
    }

    func testOrdinaryOnlyListingPreservesInputOrderIncludingFolderPages() {
        let sessions = [session("older", role: nil, folder: "f1", lastTurnAt: ago(60)),
                        session("newer", role: nil, folder: "f1", lastTurnAt: ago(1)),
                        session("pinned", role: nil, folder: "f1", pinnedAt: ago(30))]
        XCTAssertEqual(listing(sessions).entries, sessions.map(SessionProjectEntry.session))
        let filed = listing(sessions, folderID: "f1", folders: [folder("f1", "Filed")])
        XCTAssertEqual(filed.entries, sessions.map(SessionProjectEntry.session))
    }

    func testDoneProjectMissingFromSidebarUsesMembershipWithoutProgress() {
        let out = listing([session("done", projectStatus: .done)], view: .completed, projects: [])
        XCTAssertEqual(out.projects.first?.status, .done)
        XCTAssertEqual(out.projects.first?.title, "Project one")
        XCTAssertNil(out.projects.first?.taskCounts)
        XCTAssertEqual(out.projects.first?.line, SessionLine(text: "No coordinator", tone: .preview))
        XCTAssertEqual(out.projects.first?.target, .project("p1"))
    }

    func testOnlyCoordinatorPinsAndLatestLocalActivityOrdersRows() {
        let coord = coordinator(lastTurnAt: ago(10_000))
        let worker = session("worker", pinnedAt: ago(30), lastTurnAt: ago(1), listedAt: ago(1))
        let out = listing([coord, worker, session("ordinary", role: nil, lastTurnAt: ago(5), listedAt: ago(5))])
        XCTAssertNil(out.projects.first?.pinnedAt)
        XCTAssertEqual(out.projects.first?.lastTurnAt, ago(1))
        XCTAssertEqual(out.projects.first?.listedAt, ago(1))
        XCTAssertEqual(out.entries.map(\.id), ["p1", "ordinary"])
        let pinned = listing([coordinator(pinnedAt: ago(40), lastTurnAt: ago(10_000)),
                              session("worker", lastTurnAt: ago(10_000)),
                              session("ordinary", role: nil, lastTurnAt: ago(1), listedAt: ago(1))])
        XCTAssertEqual(pinned.entries.map(\.id), ["p1", "ordinary"])
        XCTAssertEqual(pinned.entries.first?.pinnedAt, ago(40))
        let completed = listing([coordinator(pinnedAt: ago(40), lastTurnAt: ago(10_000)),
                                 session("ordinary", role: nil, lastTurnAt: ago(1))], view: .completed)
        XCTAssertEqual(completed.entries.map(\.id), ["ordinary", "p1"])
    }

    func testNewMemberUsesCreatedAtIgnoringGlobalProjectActivity() {
        let out = listing([coordinator(), session("new", lastTurnAt: nil, createdAt: ago(2))])
        XCTAssertEqual(out.projects.first?.lastTurnAt, ago(2))
    }

    func testCoordinatorFolderOwnsAllMemberCountsAndActivityWithoutMutatingInputs() {
        let folders = [folder("f1", "Release"), folder("f2", "Tasks"), folder("empty", "Empty")]
        let sessions = [coordinator(folder: "f1"), session("worker", folder: "f2", state: .running),
                        session("waiting", approvals: 1), session("ordinary", role: nil)]
        let snapshot = sessions
        let out = listing(sessions, folders: folders)
        XCTAssertTrue(out.projects.isEmpty)
        XCTAssertEqual(out.sessions.map(\.id), ["ordinary"])
        XCTAssertEqual(out.folders.map(\.id), ["empty", "f1", "f2"])
        XCTAssertEqual(out.folders.map(\.sessionCount), [0, 1, 0])
        XCTAssertEqual(out.folders.map(\.status), [.idle, .needsYou(1), .idle])
        let inside = listing(sessions, folderID: "f1", folders: folders)
        XCTAssertTrue(inside.folders.isEmpty)
        XCTAssertTrue(inside.sessions.isEmpty)
        XCTAssertEqual(inside.projects.first?.members, sessions.dropLast().map { $0 })
        XCTAssertEqual(inside.projects.first?.indicator, .needsYou)
        XCTAssertTrue(listing(sessions, folderID: "f2", folders: folders).entries.isEmpty)
        XCTAssertEqual(sessions, snapshot)
        XCTAssertEqual(listing([coordinator(folder: "f1"), session("worker", state: .running)],
                               folders: folders).folders.first { $0.id == "f1" }?.status, .running)
    }

    func testCompletedShowsOnlyOccupiedFoldersAndDeletedFolderKeepsProjectVisible() {
        let out = listing([coordinator(folder: "gone"), session("worker", folder: "f1")],
                          view: .completed, folders: [folder("f1", "Old task folder")])
        XCTAssertTrue(out.folders.isEmpty)
        XCTAssertEqual(out.projects.count, 1)
        let filed = listing([coordinator(folder: "f1"), session("worker", folder: "f2")],
                            view: .completed, folders: [folder("f1", "Release"), folder("f2", "Tasks")])
        XCTAssertEqual(filed.folders.map(\.id), ["f1"])
        XCTAssertEqual(filed.folders.map(\.sessionCount), [1])
    }

    func testSupplementalCoordinatorAffectsWordingAndPlacementOnly() {
        let coord = session("coordinator", role: .coordinator, state: .running,
                            pinnedAt: ago(5), lastTurnAt: ago(1), tool: "Bash")
        let worker = session("completed", lastTurnAt: ago(60))
        let out = listing([worker], view: .completed, coordinators: [coord])
        XCTAssertEqual(out.projects.first?.coordinator, coord)
        XCTAssertEqual(out.projects.first?.lastTurnAt, ago(60))
        XCTAssertEqual(out.projects.first?.members, [worker])
        XCTAssertEqual(out.projects.first?.sessionCount, 1)
        XCTAssertNil(out.projects.first?.indicator)
        XCTAssertEqual(out.projects.first?.line, SessionLine.make(for: coord, live: true))
        XCTAssertEqual(out.projects.first?.target, .session(coord.id))
        let filed = listing([worker], folders: [folder("f1", "Release")],
                            coordinators: [coord.settingFolder("f1")])
        XCTAssertTrue(filed.projects.isEmpty)
        XCTAssertEqual(filed.folders.first?.sessionCount, 1)
        XCTAssertEqual(filed.folders.first?.status, .idle)
    }

    func testCoordinatorWaitingWordsOutrankOlderWaitingMembers() {
        for text in ["Approve merge to main", "Question from coordinator", "Escalated to you", "Paused", "Ready to start"] {
            let out = listing([coordinator(approvals: 1), session("older", approvals: 1, since: [ago(90)])],
                              line: { SessionLine(text: $0.id == "coordinator" ? text : "Waiting", tone: .approval) })
            XCTAssertEqual(out.projects.first?.line, SessionLine(text: text, tone: .approval))
            XCTAssertEqual(out.projects.first?.target, .session("coordinator"))
            XCTAssertEqual(out.projects.first?.indicator, .needsYou)
        }
    }

    func testLongestWaitUsesOwnerItemSinceInsteadOfRecentActivity() {
        let old = session("old", title: "Quota retry", approvals: 1, waitingKind: .ownerConfirmation,
                          since: [ago(10), "invalid", ago(90)], lastTurnAt: ago(1))
        let recent = session("recent", approvals: 1, since: [ago(5)], lastTurnAt: ago(80))
        let out = listing([coordinator(), recent, old])
        XCTAssertEqual(out.projects.first?.line,
                       SessionLine(text: "Waiting for your confirmation · Quota retry", tone: .approval))
        XCTAssertEqual(out.projects.first?.target, .session("old"))
    }

    /// Owner 2026-11-14: the tap follows the row's line when it says a member is waiting on you,
    /// read off the rows this grouping builds, and opens the coordinator for every other line.
    func testTheRowsTapOpensTheMemberItsWaitingLineNames() {
        let coord = coordinator()
        let waiting = session("p0", title: "GitHub workspaces P0", approvals: 1, since: [ago(30)])
        let row = listing([coord, waiting, session("p1-worker", state: .running, tool: "Read")]).projects[0]
        XCTAssertEqual(row.line.tone, .approval)
        XCTAssertEqual(SessionProjectSheet.rowTap(row), .waitingMember(waiting))
        // The oldest of two waiting members, the one the line names.
        let newer = session("newer", approvals: 1, since: [ago(5)])
        XCTAssertEqual(SessionProjectSheet.rowTap(listing([coord, newer, waiting]).projects[0]),
                       .waitingMember(waiting))
        // A member read from the project page's members, held by the app's lists.
        let remote = session("remote", approvals: 1, since: [ago(90)], lastTurnAt: ago(1))
        let fromContent = listing([coord], content: [coord, remote]).projects[0]
        XCTAssertEqual(SessionProjectSheet.rowTap(fromContent, held: [remote]), .waitingMember(remote))
    }

    func testTheRowsTapOpensTheCoordinatorWhenItIsWaitingOrNobodyIs() {
        let coord = coordinator(approvals: 1)
        let both = listing([coord, session("older", approvals: 1, since: [ago(90)])]).projects[0]
        XCTAssertEqual(both.target, .session("coordinator"))
        XCTAssertEqual(SessionProjectSheet.rowTap(both), .coordinator(coord))
        let quiet = coordinator()
        let running = listing([quiet, session("worker", state: .running, tool: "Bash")],
                              watching: [:]).projects[0]
        XCTAssertNotEqual(running.line.tone, .approval)
        XCTAssertEqual(SessionProjectSheet.rowTap(running), .coordinator(quiet))
        let busyCoordinator = session("coordinator", role: .coordinator, state: .running, tool: "Bash")
        XCTAssertEqual(SessionProjectSheet.rowTap(listing([busyCoordinator, session("idle")]).projects[0]),
                       .coordinator(busyCoordinator))
        let handling = listing([quiet], projects: [project(held: ProjectListCoordinatorItems(
            count: 1, leadKind: .taskFailed, oldestWaitingSince: ago(3)))]).projects[0]
        XCTAssertEqual(SessionProjectSheet.rowTap(handling), .coordinator(quiet))
        let idle = listing([quiet, session("idle")]).projects[0]
        XCTAssertEqual(SessionProjectSheet.rowTap(idle), .coordinator(quiet))
        XCTAssertEqual(SessionProjectSheet.desktopRowTap(idle), .coordinator(quiet))
    }

    func testRemoteWaitSuppliesContentWhileIndicatorAndTimeStayLocal() {
        let coord = coordinator()
        let local = session("local", state: .running, lastTurnAt: ago(20))
        let remote = session("remote", title: "Remote retry", approvals: 1, waitingKind: .ownerConfirmation,
                             since: [ago(90)], lastTurnAt: ago(1))
        let unrelated = session("unrelated", projectID: "p2", approvals: 1, since: [ago(120)])
        let content = [coord, local, remote, unrelated]
        let out = listing([coord, local], content: content)
        XCTAssertEqual(out.projects.first?.line,
                       SessionLine(text: "Waiting for your confirmation · Remote retry", tone: .approval))
        XCTAssertEqual(out.projects.first?.target, .session("remote"))
        XCTAssertEqual(out.projects.first?.members, [coord, local])
        XCTAssertEqual(out.projects.first?.sessionCount, 3)
        XCTAssertEqual(out.projects.first?.indicator, .running)
        XCTAssertEqual(out.projects.first?.needsYou, false)
        XCTAssertEqual(out.projects.first?.lastTurnAt, ago(20))
        let idle = session("local", lastTurnAt: ago(20))
        XCTAssertNil(listing([coord, idle], content: content).projects.first?.indicator)
        let localWait = session("local", approvals: 1, since: [ago(5)])
        let both = listing([coord, localWait], content: content)
        XCTAssertEqual(both.projects.first?.target, .session("remote"))
        XCTAssertEqual(both.projects.first?.indicator, .needsYou)
        XCTAssertEqual(listing([coord, local]).projects.first?.sessionCount, 2)
    }

    func testLegacyWaitUsesActivityAndInvalidInstantsSortLastWithIDTieBreak() {
        let out = listing([coordinator(), session("unknown", approvals: 1, lastTurnAt: "invalid", createdAt: nil),
                           session("z-known", approvals: 1, lastTurnAt: ago(30)),
                           session("a-known", approvals: 1, lastTurnAt: ago(30))])
        XCTAssertEqual(out.projects.first?.target, .session("a-known"))
    }

    func testEqualWaitUsesWebLocaleOrderingForMixedCasePublicIDs() {
        let out = listing([coordinator(), session("Z", approvals: 1, since: [ago(30)]),
                           session("a", approvals: 1, since: [ago(30)])])
        XCTAssertEqual(out.projects.first?.target, .session("a"))
    }

    func testEveryCoordinatorExceptionUsesProjectWordsAndAge() {
        let cases: [(CoordinatorLeadKind, String)] = [
            (.integrationConflict, "Resolving a merge conflict"), (.integrationCheckFailed, "Checks failed"),
            (.integrationError, "Handling an integration error"), (.taskFailed, "Handling a failed task"),
            (.deliveryReview, "Reviewing a delivery"),
        ]
        for (kind, text) in cases {
            let held = ProjectListCoordinatorItems(count: 1, leadKind: kind, oldestWaitingSince: ago(18))
            let out = listing([coordinator()], projects: [project(held: held)])
            XCTAssertEqual(out.projects.first?.line, SessionLine(text: "\(text) · 18m", tone: .running))
            XCTAssertEqual(out.projects.first?.target, .session("coordinator"))
        }
    }

    func testExceptionAgeMatchesWebBoundariesAndOmitsFutureOrInvalid() {
        for (at, age) in [(ago(0.5), " · <1m"), (ago(120), " · 2h"), (ago(4_320), " · 3d"),
                          (ago(-1), ""), ("invalid", "")] {
            let held = ProjectListCoordinatorItems(count: 1, leadKind: .integrationConflict, oldestWaitingSince: at)
            XCTAssertEqual(listing([coordinator()], projects: [project(held: held)]).projects.first?.line.text,
                           "Resolving a merge conflict\(age)")
        }
    }

    func testWaitingOutranksCoordinatorException() {
        let held = ProjectListCoordinatorItems(count: 1, leadKind: .taskFailed, oldestWaitingSince: ago(18))
        let out = listing([coordinator(), session("worker", approvals: 1)], projects: [project(held: held)])
        XCTAssertEqual(out.projects.first?.target, .session("worker"))
        XCTAssertEqual(out.projects.first?.line.tone, .approval)
    }

    func testOrdinaryCoordinatorLineIsVerbatimAndTargetsCoordinator() {
        for coord in [session("coordinator", role: .coordinator, state: .running, tool: "Bash"),
                      session("coordinator", role: .coordinator, userText: "Continue"),
                      session("coordinator", role: .coordinator, reply: "Finished the requested change.")] {
            let out = listing([coord])
            XCTAssertEqual(out.projects.first?.line, SessionLine.make(for: coord, live: true))
            XCTAssertEqual(out.projects.first?.target, .session("coordinator"))
        }
    }

    func testNoCoordinatorTargetsProjectUnlessMemberWaits() {
        let worker = session("worker")
        XCTAssertEqual(listing([worker]).projects.first?.target, .project("p1"))
        let held = ProjectListCoordinatorItems(count: 1, leadKind: .taskFailed, oldestWaitingSince: ago(18))
        XCTAssertEqual(listing([worker], projects: [project(held: held)]).projects.first?.line,
                       SessionLine(text: "No coordinator", tone: .preview))
        XCTAssertEqual(listing([session("worker", approvals: 1)]).projects.first?.target, .session("worker"))
    }

    func testIndicatorUsesSharedReadingsWaitingThenRunning() {
        let coord = coordinator()
        let background = session("background", bg: 2, jobs: 1)
        let service = session("service", bg: 1)
        let running = session("running", state: .running)
        let waiting = session("waiting", approvals: 1)
        XCTAssertEqual(listing([coord, background, running, waiting]).projects.first?.indicator, .needsYou)
        XCTAssertTrue(NeedsYouLogic.isCounted(waiting))
        XCTAssertEqual(listing([coord, background, running]).projects.first?.indicator, .running)
        XCTAssertTrue(WorkspaceActivityLogic.isRunning(running))
        XCTAssertEqual(listing([coord, background, service]).projects.first?.indicator, .running)
        XCTAssertTrue(SessionStatusGlyph.make(for: background).pulse)
        XCTAssertNil(listing([coord, service]).projects.first?.indicator)
        XCTAssertNil(listing([coord]).projects.first?.indicator)
        XCTAssertEqual(listing([coord, session("subagent", subagents: 1)]).projects.first?.indicator, .running)
    }

    func testSidebarRunningCountsNeverCreateLocalMotionAndOfflineSuppressesMotionOnly() {
        let coord = coordinator()
        XCTAssertEqual(listing([coord]).projects.first?.runningCount, 2)
        XCTAssertEqual(listing([coord]).projects.first?.taskCounts, ProjectSidebarTaskCounts(done: 3, failed: 1, total: 8))
        XCTAssertNil(listing([coord]).projects.first?.indicator)
        let running = session("running", state: .running)
        let background = session("background", bg: 1, jobs: 1)
        let offline = listing([coord, running, background], offline: true)
        XCTAssertEqual(offline.projects.first?.running, false)
        XCTAssertNil(offline.projects.first?.indicator)
        XCTAssertEqual(listing([coord, running], projects: []).projects.first?.runningCount, 1)
        XCTAssertEqual(listing([coord, running], offline: true, projects: []).projects.first?.runningCount, 0)
        XCTAssertEqual(listing([coord, running, session("waiting", approvals: 1)], offline: true)
            .projects.first?.indicator, .needsYou)
    }

    func testReadyToStartIsAmberWithoutAddingFolderNeedsYouCount() {
        let coord = session("coordinator", role: .coordinator, folder: "f1", approvals: 1, waitingKind: .startRequest)
        let folders = [folder("f1", "Filed")]
        XCTAssertFalse(NeedsYouLogic.isCounted(coord))
        XCTAssertEqual(listing([coord], folders: folders).folders.first?.status, .idle)
        let inside = listing([coord], folderID: "f1", folders: folders)
        XCTAssertEqual(inside.projects.first?.indicator, .needsYou)
        XCTAssertEqual(inside.projects.first?.line.text, "Ready to start")
    }

    func testUnderReviewIsNeitherWaitingNorRunning() {
        let review = ConfirmationUnderReview(requestId: "r1", taskId: "t1", reviewerTitle: "Reviewer",
                                             since: ago(18), dueAt: ago(-60))
        let coord = session("coordinator", role: .coordinator, review: review)
        let out = listing([coord])
        XCTAssertEqual(out.projects.first?.line, SessionLine.make(for: coord, live: true))
        XCTAssertEqual(out.projects.first?.line.tone, .review)
        XCTAssertEqual(out.projects.first?.target, .session("coordinator"))
        XCTAssertNil(out.projects.first?.indicator)
    }

    func testWatchSuppressesBackgroundJobMotionJustLikeTheSessionGlyph() {
        let coord = session("coordinator", role: .coordinator, bg: 1, jobs: 1)
        let watch = WatchSessionSummary(observing: [WatchFixture.watch(observer: coord.id)])
        let watches = [coord.id: watch]
        let glyph = SessionStatusGlyph.make(for: coord, watching: watch)
        XCTAssertFalse(glyph.pulse)
        let out = listing([coord], watching: watches)
        XCTAssertEqual(out.projects.first?.line, SessionLine.make(for: coord, live: true, watching: watch))
        XCTAssertEqual(out.projects.first?.line.tone, .watching)
        XCTAssertNil(out.projects.first?.indicator)
        let filed = listing([coord.settingFolder("f1")], folders: [folder("f1", "Filed")], watching: watches)
        XCTAssertEqual(filed.folders.first?.status, .idle)
        let worker = session("worker", state: .running)
        XCTAssertEqual(listing([coord, worker], watching: watches).projects.first?.indicator, .running)
    }

    // MARK: A project outside its coordinator's workspace (owner 2026-11-07, option A)
    //
    // A project is a row only in the workspace its coordinator runs in; elsewhere its members are that
    // workspace's own rows, each marked with the project (docs/mocks/project-rows-by-workspace). Web:
    // sessionProjects.test.ts › "a project outside its coordinator’s workspace".

    private var mark: SessionProjectMark {
        SessionProjectMark(projectId: "p1", title: "Project summary", status: .open,
                           taskCounts: ProjectSidebarTaskCounts(done: 3, failed: 1, total: 8), runningCount: 2)
    }

    /// The coordinator, running in another workspace than the list's own (`w1`).
    private func remote(folder: String? = nil, lastTurnAt: String? = "2026-10-04T09:40:00Z") -> Session {
        session("coordinator", role: .coordinator, workspace: "w2", folder: folder, lastTurnAt: lastTurnAt)
    }

    func testAProjectWhoseCoordinatorRunsElsewhereHasNoRowAndItsMembersHereAreMarked() {
        let sessions = [session("check", lastTurnAt: ago(22), listedAt: ago(22)),
                        session("cert", role: nil, lastTurnAt: ago(15), listedAt: ago(15)),
                        session("deploy", lastTurnAt: ago(41), listedAt: ago(41)),
                        session("coordinator-2", role: .coordinator, projectID: "p2", lastTurnAt: ago(30),
                                listedAt: ago(30))]
        let out = listing(sessions, workspace: "w1", coordinators: [remote()])
        XCTAssertEqual(out.projects.map(\.projectId), ["p2"], "a project whose coordinator runs here keeps its row")
        XCTAssertEqual(out.entries.map(\.id), ["cert", "check", "p2", "deploy"])
        XCTAssertEqual(out.marks, ["check": mark, "deploy": mark])
        XCTAssertEqual(out.sessions.map(\.id), ["check", "cert", "deploy"])
    }

    func testMembersAreMarkedWhenNoProjectHasARowHere() {
        let check = session("check"), cert = session("cert", role: nil)
        let out = listing([check, cert], workspace: "w1", coordinators: [remote()])
        XCTAssertTrue(out.projects.isEmpty)
        XCTAssertEqual(out.entries, [.session(check), .session(cert)])
        XCTAssertEqual(out.marks, ["check": mark])
    }

    func testTheRowStaysWhereTheCoordinatorRunsAndWhereTheListNamesNoWorkspace() {
        let home = listing([coordinator(), session("worker")], workspace: "w1")
        XCTAssertEqual(home.projects.map { $0.members.map(\.id) }, [["coordinator", "worker"]])
        XCTAssertEqual(home.entries.map(\.id), ["p1"])
        XCTAssertTrue(home.marks.isEmpty)
        // The coordinator's workspace still words its row from members that run elsewhere.
        let remoteWorker = session("remote-worker", workspace: "w2", title: "Quota retry", approvals: 1,
                                   waitingKind: .ownerConfirmation, since: [ago(30)])
        let named = listing([coordinator()], workspace: "w1", content: [coordinator(), remoteWorker])
        XCTAssertEqual(named.projects.first?.line,
                       SessionLine(text: "Waiting for your confirmation · Quota retry", tone: .approval))
        // No workspace to compare: the project's row, as before.
        let unscoped = listing([session("worker")], coordinators: [remote()])
        XCTAssertEqual(unscoped.projects.first?.coordinator?.id, "coordinator")
        XCTAssertTrue(unscoped.marks.isEmpty)
    }

    /// The workspace the coordinator runs in is grouped exactly as before: the same rows, folders and
    /// entries as a list that names no workspace.
    func testTheCoordinatorsOwnWorkspaceIsUnchanged() {
        let folders = [folder("f1", "Release"), folder("f2", "Tasks")]
        let sessions = [coordinator(folder: "f1"), session("worker", folder: "f2", state: .running),
                        session("waiting", approvals: 1), session("ordinary", role: nil)]
        for view in [SessionView.open, .completed] {
            for folderID in [nil, "f1", "f2"] {
                XCTAssertEqual(listing(sessions, view: view, folderID: folderID, folders: folders, workspace: "w1"),
                               listing(sessions, view: view, folderID: folderID, folders: folders))
            }
        }
    }

    func testAMemberThereIsFiledByItsOwnFolderInsideAFoldersPageToo() {
        let folders = [folder("f1", "Prod checks"), folder("f2", "Release")]
        let sessions = [session("check", folder: "f1", state: .running), session("deploy", approvals: 1),
                        session("ordinary", role: nil)]
        // The coordinator is filed in a folder of its own workspace, which is no folder here.
        let coordinators = [remote(folder: "g1")]
        let out = listing(sessions, folders: folders, workspace: "w1", coordinators: coordinators)
        XCTAssertEqual(out.folders.map(\.id), ["f1", "f2"])
        XCTAssertEqual(out.folders.map(\.sessionCount), [1, 0])
        XCTAssertEqual(out.folders.map(\.status), [.running, .idle])
        XCTAssertEqual(out.entries.map(\.id), ["deploy", "ordinary"])
        XCTAssertEqual(out.marks, ["deploy": mark])
        let inside = listing(sessions, folderID: "f1", folders: folders, workspace: "w1", coordinators: coordinators)
        XCTAssertTrue(inside.folders.isEmpty)
        XCTAssertEqual(inside.entries, [.session(sessions[0])])
        XCTAssertEqual(inside.marks, ["check": mark])
        // Where the coordinator runs, its folder still holds every member, whatever folder each is filed in.
        let home = listing([coordinator(folder: "f2")] + sessions, folders: folders, workspace: "w1")
        XCTAssertEqual(home.folders.map(\.sessionCount), [0, 1])
        // Their state goes with them: f1 is idle though its running member is filed there, and f2
        // reads the members it holds, the one waiting on an approval first.
        XCTAssertEqual(home.folders.map(\.status), [.idle, .needsYou(1)])
        XCTAssertEqual(home.entries.map(\.id), ["ordinary"])
        XCTAssertTrue(home.marks.isEmpty)
    }

    func testAMemberThereIsPinnedByItsOwnPinAndInItsOwnTimeSection() {
        let pinned = session("pinned", pinnedAt: ago(5), lastTurnAt: ago(10_000), listedAt: ago(10_000))
        let out = listing([pinned,
                           session("older", lastTurnAt: ago(1_440), listedAt: ago(1_440)),
                           session("ordinary", role: nil, lastTurnAt: ago(1), listedAt: ago(1))],
                          workspace: "w1", coordinators: [remote(lastTurnAt: ago(1))])
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let sections = SessionTimeGrouping.sections(out.sessions, pinnedFirst: true, now: now, calendar: utc)
        XCTAssertEqual(sections.map(\.title), ["Pinned", "Today", "Yesterday"])
        XCTAssertEqual(sections.map { $0.sessions.map(\.id) }, [["pinned"], ["ordinary"], ["older"]])
        XCTAssertEqual(Set(out.marks.keys), ["pinned", "older"])
    }

    func testCompletedFollowsTheSameRuleDecidedByACoordinatorStillOpen() {
        let t6 = session("t6", lastTurnAt: ago(60))
        let ordinary = session("ordinary", role: nil)
        let elsewhere = listing([t6, ordinary], view: .completed, workspace: "w1", coordinators: [remote()])
        XCTAssertTrue(elsewhere.projects.isEmpty)
        XCTAssertEqual(elsewhere.entries, [.session(t6), .session(ordinary)])
        XCTAssertEqual(elsewhere.marks, ["t6": mark])
        let home = listing([t6], view: .completed, workspace: "w1", coordinators: [coordinator()])
        XCTAssertEqual(home.projects.first?.coordinator?.id, "coordinator")
        XCTAssertEqual(home.projects.first?.members, [t6])
        XCTAssertTrue(home.marks.isEmpty)
    }

    func testAProjectWithNoCoordinatorIsARowInEachWorkspaceItHasMembersIn() {
        for workspace in ["w1", "w2"] {
            let out = listing([session("worker-\(workspace)", workspace: workspace),
                               session("ordinary", role: nil, workspace: workspace)], workspace: workspace)
            XCTAssertEqual(out.projects.count, 1)
            XCTAssertNil(out.projects.first?.coordinator)
            XCTAssertEqual(out.projects.first?.line, SessionLine(text: "No coordinator", tone: .preview))
            XCTAssertEqual(out.projects.first?.target, .project("p1"))
            XCTAssertTrue(out.marks.isEmpty)
        }
    }

    func testAMemberOfAProjectTheSidebarDoesNotListIsMarkedWithItsStatus() {
        let check = session("check", projectStatus: .done)
        let out = listing([check], projects: [], workspace: "w1",
                          coordinators: [session("coordinator", role: .coordinator, projectStatus: .done, workspace: "w2")])
        XCTAssertEqual(out.entries, [.session(check)])
        XCTAssertEqual(out.marks, ["check": SessionProjectMark(projectId: "p1", title: "Project one", status: .done,
                                                               taskCounts: nil, runningCount: 0)])
    }

    func testTrashTagsAndSearchLeaveMembersThereFlatAndUnmarked() {
        let check = session("check")
        for (view, byTag, searching) in [(SessionView.trash, false, false), (.open, true, false), (.open, false, true)] {
            let out = listing([check], view: view, byTag: byTag, searching: searching, workspace: "w1",
                              coordinators: [remote()])
            XCTAssertEqual(out.entries, [.session(check)])
            XCTAssertTrue(out.marks.isEmpty)
        }
    }

    /// Where the coordinator runs is read as the list reads a session's workspace
    /// (`SessionFilter.forAgent`): the nested workspace first, then `agentId`. A coordinator whose
    /// workspace nobody can tell keeps the project's row, as a list that names no workspace does.
    func testTheCoordinatorsWorkspaceIsReadAsTheListReadsIt() {
        let nested = session("coordinator", role: .coordinator, workspace: nil,
                             workspaceRef: SessionAgentRef(id: "w2", name: "orbit-develop", provider: nil,
                                                           model: nil, effort: nil))
        XCTAssertEqual(SessionFilter.forAgent([nested], agentID: "w2"), [nested])
        XCTAssertEqual(listing([session("check")], workspace: "w1", coordinators: [nested]).marks, ["check": mark])
        let nowhere = session("coordinator", role: .coordinator, workspace: nil)
        let out = listing([session("check")], workspace: "w1", coordinators: [nowhere])
        XCTAssertEqual(out.projects.first?.coordinator?.id, "coordinator")
        XCTAssertTrue(out.marks.isEmpty)
    }
}
