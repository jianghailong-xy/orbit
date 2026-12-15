import Foundation
import XCTest
@testable import OrbitKit

/// A project row whose coordinator is down, retrying, or ended (docs/mocks/coordinator-down-project-row):
/// the web's cases (`sessionProjects.test.ts`) on OrbitKit's grouping.
final class SessionProjectCoordinatorDownTests: XCTestCase {
    private let now = RelativeTime.parse("2026-11-19T10:00:00Z")!

    private func ago(_ minutes: Double) -> String {
        ISO8601DateFormatter().string(from: now.addingTimeInterval(-minutes * 60))
    }

    private var retryAt: String { ago(-4) }

    private func session(_ id: String, role: SessionProjectMembership.Role, phase: SessionPhase? = .idle,
                         released: Bool? = false, outcome: SessionTurnOutcome? = .answered,
                         endReason: String? = nil, retryAt: String? = nil, waitingOn: SessionWaitingOn? = nil,
                         status: RunStatus = .awaitingInput, approvals: Int = 0) -> Session {
        var s = Session(id: id, title: id, status: status, agentId: "w1", assignedRunnerId: nil,
                        pendingApprovals: approvals, branch: nil, updatedAt: nil,
                        projectId: "p1", projectTitle: "P", lastAssistantText: "Last reply",
                        endReason: endReason, createdAt: ago(60), lastTurnAt: ago(20), retryAt: retryAt,
                        projectMembership: SessionProjectMembership(projectId: "p1", projectTitle: "P",
                                                                    projectStatus: .open, role: role))
        s.phase = phase
        s.released = released
        s.lastTurnOutcome = outcome
        s.waitingOn = waitingOn
        return s
    }

    /// A coordinator released by a failure, unless a case says otherwise.
    private func released(_ released: Bool? = true, outcome: SessionTurnOutcome? = .failed,
                          endReason: String? = nil, retryAt: String? = nil,
                          waitingOn: SessionWaitingOn? = nil, approvals: Int = 0) -> Session {
        session("coordinator", role: .coordinator, released: released, outcome: outcome,
                endReason: endReason, retryAt: retryAt, waitingOn: waitingOn, approvals: approvals)
    }

    private var ended: Session { released(outcome: .answered, endReason: "completed") }

    private func row(_ coordinator: Session?, pausedAt: String? = nil, pausedReason: String? = nil,
                     fuse: ProjectSidebarFuse = .notPaused, held: Bool = false, landings: Int = 0,
                     approvals: Int = 0, status: ProjectStatus = .open) throws -> SessionProjectRow {
        let items = ProjectListCoordinatorItems(count: 1, leadKind: .taskFailed, oldestWaitingSince: ago(18))
        let summary = ProjectSummary(
            id: "p1", title: "P", status: status, buckets: ProjectBuckets(running: 0),
            attention: ProjectListAttention(coordinatorItems: held ? items : nil),
            integration: landings > 0 ? ProjectListIntegration(line: .projectBranch, ref: "project/p", activeJobCount: landings) : nil,
            startedAt: ago(500), startedAtRead: true, pausedAt: pausedAt, pausedReason: pausedReason, fuse: fuse)
        let sessions = [coordinator, session("worker", role: .task, approvals: approvals)].compactMap { $0 }
        return try XCTUnwrap(SessionProjectGrouping.listing(
            sessions, folders: [], projects: [summary], view: .open, byTag: false, now: now).projects.first)
    }

    private func endedPause(_ coordinator: Session?, fuse: ProjectSidebarFuse = .notPaused,
                            held: Bool = false) throws -> SessionProjectRow {
        try row(coordinator, pausedAt: ago(120), pausedReason: "COORDINATOR_ENDED", fuse: fuse, held: held)
    }

    /// `GET /projects/sidebar` also lists a project recorded done while its landing is in flight, with the
    /// pause it closed with: the row says the landing, reads no pause and asks nothing (web: the same case in
    /// `sessionProjectLanding.test.ts`).
    func testAClosedProjectStillLandingSaysTheLandingAndNoPause() throws {
        let done = try row(ended, pausedAt: ago(120), pausedReason: "COORDINATOR_ENDED", landings: 1, status: .done)
        XCTAssertEqual(done.status, .done)
        XCTAssertNil(done.pause)
        XCTAssertFalse(done.needsYou)
        XCTAssertEqual(done.line.text, SessionProjectCopy.landingLine(
            ProjectListIntegration(line: .projectBranch, ref: "project/p", activeJobCount: 1), now: now, main: "main")?.text)
        let summary = ProjectSummary(id: "p1", title: "P", status: .done, buckets: ProjectBuckets(running: 0),
                                     pausedAt: ago(120), pausedReason: "COORDINATOR_ENDED")
        XCTAssertNil(CoordinatorWaiting.mode(session: ended, project: summary))
    }

    func testTheThreeStatesAndAHealthyRow() throws {
        let failed = try row(released())
        XCTAssertEqual(failed.coordinatorDown, .failed)
        XCTAssertEqual(failed.line, SessionLine(text: "Coordinator failed", tone: .failed))
        XCTAssertEqual(failed.target, .session("coordinator"))

        let retrying = try row(released(retryAt: retryAt))
        XCTAssertEqual(retrying.coordinatorDown, .retrying)
        XCTAssertEqual(retrying.line, SessionLine(text: "Coordinator retrying", tone: .preview))

        let paused = try endedPause(ended)
        XCTAssertNil(paused.coordinatorDown)
        XCTAssertEqual(paused.line, SessionLine(text: "Coordinator ended", tone: .warning, pauseGlyph: true))
        XCTAssertEqual(paused.resumeCalls, [.owner])

        let healthy = try row(released(false, outcome: .answered))
        XCTAssertNil(healthy.coordinatorDown)
        XCTAssertEqual(healthy.line.text, "Last reply")
    }

    func testFailedIsReadOffRetryAtAloneAScheduledWakeUpNotwithstanding() throws {
        XCTAssertEqual(try row(released(waitingOn: .wake)).coordinatorDown, .failed)
        XCTAssertEqual(try row(released(waitingOn: .wake)).coordinatorIcons, [.failed])
        XCTAssertEqual(try row(released(retryAt: retryAt)).coordinatorIcons, [.retrying])
    }

    func testNothingShortOfAReleaseByFailureMarksNorAnOlderServer() throws {
        let leads = [
            released(false, retryAt: retryAt),
            released(endReason: "user"),
            released(outcome: .answered),
            session("coordinator", role: .coordinator, phase: nil, released: nil, outcome: nil,
                    retryAt: retryAt, status: .failed),
        ]
        for lead in leads {
            let r = try row(lead)
            XCTAssertNil(r.coordinatorDown)
            XCTAssertNotEqual(r.line.text, "Coordinator failed")
            XCTAssertNotEqual(r.line.text, "Coordinator retrying")
        }
    }

    func testFailedAndCoordinatorEndedRowsEnterNeedsYouWhileRetryingStaysOut() throws {
        let failed = try row(released())
        XCTAssertTrue(failed.needsYou)
        XCTAssertEqual(failed.indicator, .needsYou)

        let paused = try endedPause(ended)
        XCTAssertTrue(paused.needsYou)
        XCTAssertEqual(paused.indicator, .needsYou)

        let retrying = try row(released(retryAt: retryAt))
        XCTAssertFalse(retrying.needsYou)
        XCTAssertNil(retrying.indicator)
    }

    func testAQuestionAndAPauseOutrankTheLineAndKeepTheIcon() throws {
        let asking = try row(released(approvals: 1))
        XCTAssertEqual(asking.line.tone, .approval)
        XCTAssertEqual(asking.coordinatorDown, .failed)
        let waiting = try row(released(), approvals: 1)
        XCTAssertEqual(waiting.line.tone, .approval)
        XCTAssertEqual(waiting.target, .session("worker"))
        XCTAssertEqual(waiting.coordinatorDown, .failed)
        let paused = try row(released(), pausedAt: ago(120), pausedReason: "OWNER")
        XCTAssertEqual(paused.line.text, "Paused · 2h")
        XCTAssertEqual(paused.coordinatorDown, .failed)
    }

    func testTheLineOutranksTheCoordinatorsItemsAndALanding() throws {
        XCTAssertEqual(try row(released(), held: true, landings: 2).line.text, "Coordinator failed")
        XCTAssertEqual(try row(released(retryAt: retryAt), held: true, landings: 2).line.text,
                       "Coordinator retrying")
    }

    func testCoordinatorEndedNeedsNoCoordinatorRowAndYieldsToTheDailyLimit() throws {
        XCTAssertEqual(try endedPause(ended, held: true).line.text, "Coordinator ended")
        XCTAssertEqual(try endedPause(nil).line.text, "Coordinator ended")
        // A coordinator whose release also reads as a failure draws no icon beside "Coordinator ended".
        XCTAssertNil(try endedPause(released()).coordinatorDown)
        let fuse = ProjectSidebarFuse(paused: true, episodeId: "ep1", observed: 6, limit: 6)
        XCTAssertEqual(try endedPause(ended, fuse: fuse).line.text, "Paused at the daily limit · 6/6 today")
    }

    func testResumedWithTheCoordinatorStillEndedDrawsNoMark() throws {
        let r = try row(ended)
        XCTAssertNil(r.coordinatorDown)
        XCTAssertEqual(r.line.text, "Last reply")
    }
}
