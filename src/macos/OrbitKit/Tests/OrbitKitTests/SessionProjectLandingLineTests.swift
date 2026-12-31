import Foundation
import XCTest
@testable import OrbitKit

/// The project row's second line while the platform lands work
/// (docs/mocks/project-sessions-landing/02). Web: `sessionProjectLanding.test.ts`.
final class SessionProjectLandingLineTests: XCTestCase {
    private let now = RelativeTime.parse("2026-10-05T11:24:00Z")!

    private func ago(_ minutes: Double) -> String {
        ISO8601DateFormatter().string(from: now.addingTimeInterval(-minutes * 60))
    }

    private func session(_ id: String, role: SessionProjectMembership.Role, state: SessionRunState = .awaitingInput,
                         approvals: Int = 0, tool: String? = nil) -> Session {
        Session(id: id, title: id, status: .awaitingInput, runState: state,
                agentId: "w1", assignedRunnerId: nil, pendingApprovals: approvals,
                branch: nil, updatedAt: nil,
                projectId: role == .coordinator ? "p1" : nil,
                projectTitle: role == .coordinator ? "Project one" : nil,
                lastAssistantText: "Last reply", lastToolUse: tool,
                createdAt: ago(600), lastTurnAt: ago(1),
                projectMembership: SessionProjectMembership(projectId: "p1", projectTitle: "Project one",
                                                            projectStatus: .open, role: role))
    }

    private func queued(_ count: Int = 1) -> ProjectListIntegration {
        ProjectListIntegration(line: .main, ref: "main", activeJobCount: count,
                               inFlight: ProjectIntegrationInFlight(state: "QUEUED", startedAt: ago(13),
                                                                    kind: "LAND_PROMOTION"))
    }

    private func project(_ integration: ProjectListIntegration?, held: ProjectListCoordinatorItems? = nil) -> ProjectSummary {
        ProjectSummary(id: "p1", title: "Project one", lastActivityAt: ago(1),
                       attention: ProjectListAttention(coordinatorItems: held), integration: integration,
                       taskCounts: ProjectSidebarTaskCounts(done: 12, failed: 0, total: 15))
    }

    private func row(_ sessions: [Session], _ summary: ProjectSummary) -> SessionProjectRow? {
        SessionProjectGrouping.listing(sessions, folders: [], projects: [summary], view: .open, byTag: false,
                                       now: now).projects.first
    }

    func testTheLineIsSaidInTheReadersLanguage() {
        let text = SessionProjectCopy.landingLine(queued(), now: now, l10n: OrbitL10n(.zhHans))!.text
        XCTAssertTrue(text.hasSuffix(" · 13 分钟"), text)
        for english in ["Merge", "queued", "13m"] { XCTAssertFalse(text.contains(english), text) }
    }

    func testTheLineSaysTheJobItsStateAndItsWaitInMinutes() {
        XCTAssertEqual(SessionProjectCopy.landingLine(queued(), now: now),
                       SessionLine(text: "Merge to main · queued · 13m", tone: .queued))
        let landing = ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight:
            ProjectIntegrationInFlight(taskTitle: "P5：接通 Web、macOS 和 iOS", state: "RUNNING", startedAt: ago(4),
                                       kind: "LAND_TASK", phase: "CHECK", heartbeatAt: ago(0)))
        XCTAssertEqual(SessionProjectCopy.landingLine(landing, now: now),
                       SessionLine(text: "Landing · checking · 4m · P5：接通 Web、macOS 和 iOS", tone: .running))
    }

    func testSeveralJobsAreCountedInsteadOfNamingOneTask() {
        let two = ProjectListIntegration(line: .main, ref: "main", activeJobCount: 2, inFlight:
            ProjectIntegrationInFlight(taskTitle: "P5", state: "RUNNING", startedAt: ago(4),
                                       kind: "LAND_TASK", phase: "REBASE", heartbeatAt: ago(1)))
        XCTAssertEqual(SessionProjectCopy.landingLine(two, now: now),
                       SessionLine(text: "Landing 2 jobs · rebasing · 4m", tone: .running))
    }

    /// A runner that has stopped reporting says exactly that, in the state slot — and never reads
    /// as a timeout, which is the job's own verdict and lives in the server's `blockingReason`.
    func testAStalledRunnerGoesQuietAndOlderServersFallBackToTheCount() {
        let stalled = ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight:
            ProjectIntegrationInFlight(state: "RUNNING", startedAt: ago(30), kind: "CHECK_PROMOTION",
                                       phase: "CHECK", heartbeatAt: ago(11)))
        XCTAssertEqual(SessionProjectCopy.landingLine(stalled, now: now),
                       SessionLine(text: "Merge check · no report for 11m · 30m", tone: .queued))
        XCTAssertFalse(SessionProjectCopy.landingLine(stalled, now: now)!.text.lowercased().contains("timed out"))
        // A claim whose runner has not reported once says that; one that is reporting keeps its phase.
        let never = ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight:
            ProjectIntegrationInFlight(taskTitle: "P5", state: "RUNNING", startedAt: ago(4),
                                       kind: "LAND_TASK", phase: "FETCH"))
        XCTAssertEqual(SessionProjectCopy.landingLine(never, now: now),
                       SessionLine(text: "Landing · no report yet · 4m · P5", tone: .queued))
        XCTAssertEqual(SessionProjectCopy.landingLine(ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1), now: now),
                       SessionLine(text: "Landing · 1 job", tone: .queued))
        XCTAssertNil(SessionProjectCopy.landingLine(ProjectListIntegration(line: .main, ref: "main", activeJobCount: 0), now: now))
        XCTAssertNil(SessionProjectCopy.landingLine(nil, now: now))
    }

    /// Web: "says a queued job held by a merge conflict is blocked, in amber, and any other wait is queued".
    func testAJobHeldByAMergeConflictIsBlockedNotQueued() {
        func held(_ code: String) -> SessionLine? {
            SessionProjectCopy.landingLine(ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight:
                ProjectIntegrationInFlight(taskTitle: "P5", state: "QUEUED", startedAt: ago(13), kind: "LAND_TASK",
                                           blockingReason: LandTaskBlockingReason(code: code, summary: "Waiting"))), now: now)
        }
        XCTAssertEqual(held("WAITING_MAIN_SYNC"),
                       SessionLine(text: "Landing · blocked by merge conflict · 13m · P5", tone: .warning))
        XCTAssertEqual(held("WAITING_RUNNER"), SessionLine(text: "Landing · queued · 13m · P5", tone: .queued))
    }

    func testALandingReplacesAnIdleCoordinatorsLineAndKeepsItsTarget() {
        let out = row([session("coordinator", role: .coordinator)], project(queued()))
        XCTAssertEqual(out?.line, SessionLine(text: "Merge to main · queued · 13m", tone: .queued))
        XCTAssertEqual(out?.target, .session("coordinator"))
    }

    private func candidate(_ state: String, minutes: Double, steps: (Int, Int)? = nil, quietSeconds: Int? = nil,
                           position: Int? = nil, job: ProjectIntegrationInFlight? = nil) -> ProjectListIntegration {
        ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight: job, activeCandidate:
            ProjectListActiveCandidate(state: state, upstreamRef: "main", startedAt: ago(minutes),
                                       stepProgress: steps.map { .init(completed: $0.0, total: $0.1) },
                                       quiet: quietSeconds != nil, quietSeconds: quietSeconds, queuePosition: position))
    }

    /// Web: "formats every moving activeCandidate stage and tone".
    func testALiveCandidateIsSaidByItsStage() {
        func line(_ integration: ProjectListIntegration) -> SessionLine? { SessionProjectCopy.landingLine(integration, now: now) }
        let waiting = ProjectIntegrationInFlight(state: "QUEUED", startedAt: ago(1), kind: "PREPARE_CANDIDATE")
        XCTAssertEqual(line(candidate("PREPARING", minutes: 2)), SessionLine(text: "Merge check · preparing · 2m", tone: .running))
        XCTAssertEqual(line(candidate("PREPARING", minutes: 2, job: waiting)), SessionLine(text: "Merge check · preparing · 2m", tone: .queued))
        XCTAssertEqual(line(candidate("PLANNING", minutes: 3)), SessionLine(text: "Merge check · planning · 3m", tone: .running))
        XCTAssertEqual(line(candidate("VERIFYING", minutes: 5, steps: (1, 3))), SessionLine(text: "Merge check · verifying (1/3) · 5m", tone: .running))
        XCTAssertEqual(line(candidate("VERIFYING", minutes: 5)), SessionLine(text: "Merge check · verifying · 5m", tone: .running))
        XCTAssertEqual(line(candidate("JUDGING", minutes: 6)), SessionLine(text: "Merge check · reviewing results · 6m", tone: .running))
        XCTAssertEqual(line(candidate("QUEUED_TO_LAND", minutes: 4, position: 2)), SessionLine(text: "Merge to main · queued (#2) · 4m", tone: .queued))
        XCTAssertEqual(line(candidate("QUEUED_TO_LAND", minutes: 4)), SessionLine(text: "Merge to main · queued · 4m", tone: .queued))
        XCTAssertEqual(line(candidate("LANDING", minutes: 1)), SessionLine(text: "Merge to main · landing · 1m", tone: .running))
        XCTAssertEqual(line(candidate("PULL_REQUEST", minutes: 7)), SessionLine(text: "Merge to main · awaiting PR · 7m", tone: .queued))
        XCTAssertEqual(line(candidate("VERIFYING", minutes: 30, quietSeconds: 18 * 60)), SessionLine(text: "Merge check · no progress for 18m", tone: .warning))
        XCTAssertNil(line(candidate("AWAITING_OWNER", minutes: 5)))
        // A settled candidate, and a stage a newer server names, leave the job to say.
        let job = ProjectIntegrationInFlight(state: "QUEUED", startedAt: ago(13), kind: "LAND_PROMOTION")
        for state in ["LANDED", "SOMETHING_NEW"] {
            XCTAssertEqual(line(candidate(state, minutes: 5, job: job))?.text, "Merge to main · queued · 13m")
        }
    }

    func testALiveCandidateIsReadOffTheSidebarRow() throws {
        let json = #"{"line":"MAIN","ref":"main","activeJobCount":1,"inFlight":null,"activeCandidate":{"candidateId":"c1","state":"VERIFYING","upstreamRef":"main","taskCount":2,"startedAt":"\#(ago(38))","stepProgress":{"completed":4,"total":5},"quiet":false,"quietSeconds":null}}"#
        let read = try JSONDecoder().decode(ProjectListIntegration.self, from: Data(json.utf8))
        XCTAssertEqual(SessionProjectCopy.landingLine(read, now: now, l10n: OrbitL10n(.zhHans))?.text, "合并检查 · 验证中（4/5） · 38 分钟")
    }

    /// Web: "comes before a held exception, whose age is not this landing’s, unless a merge conflict holds the job".
    func testALandingComesBeforeAHeldExceptionUnlessAMergeConflictHoldsTheJob() {
        let held = ProjectListCoordinatorItems(count: 1, leadKind: .integrationCheckFailed,
                                               oldestWaitingSince: ago(8 * 1440), nextEscalationAt: nil)
        let idle = session("coordinator", role: .coordinator)
        let verifying = candidate("VERIFYING", minutes: 38, steps: (4, 5))
        let out = row([idle], project(verifying, held: held))
        XCTAssertEqual(out?.line, SessionLine(text: "Merge check · verifying (4/5) · 38m", tone: .running))
        XCTAssertEqual(out?.target, .session("coordinator"))
        let working = session("coordinator", role: .coordinator, state: .running, tool: "Edit")
        XCTAssertEqual(row([working], project(verifying, held: held))?.line.text, "Merge check · verifying (4/5) · 38m")
        XCTAssertEqual(row([idle], project(queued(), held: held))?.line.text, "Merge to main · queued · 13m")
        let blocked = ProjectIntegrationInFlight(taskTitle: "P5", state: "QUEUED", startedAt: ago(13), kind: "LAND_TASK",
                                                 blockingReason: LandTaskBlockingReason(code: "WAITING_MAIN_SYNC", summary: "Waiting"))
        let stuck = ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight: blocked)
        XCTAssertEqual(row([idle], project(stuck, held: held))?.line.text, "Checks failed · 8d")
        XCTAssertEqual(row([idle], project(candidate("VERIFYING", minutes: 38, steps: (4, 5), job: blocked), held: held))?.line.text,
                       "Merge check · verifying (4/5) · 38m")
    }

    func testALandingYieldsToACoordinatorMidTurnAndAnApprovalAndLeavesAnExceptionAloneOnceNothingLands() {
        let working = session("coordinator", role: .coordinator, state: .running, tool: "Edit")
        XCTAssertEqual(row([working], project(queued()))?.line.text, "Running Edit…")
        let held = ProjectListCoordinatorItems(count: 1, leadKind: .integrationCheckFailed,
                                               oldestWaitingSince: ago(12), nextEscalationAt: nil)
        XCTAssertEqual(row([session("coordinator", role: .coordinator)], project(nil, held: held))?.line.text,
                       "Checks failed · 12m")
        let asking = session("coordinator", role: .coordinator, approvals: 1)
        XCTAssertEqual(row([asking], project(queued()))?.line.tone, .approval)
    }

    func testWithoutACoordinatorTheLandingIsSaidAndTheRowOpensTheProject() {
        let out = row([session("worker", role: .task)], project(queued()))
        XCTAssertEqual(out?.line.text, "Merge to main · queued · 13m")
        XCTAssertEqual(out?.target, .project("p1"))
    }

    /// A merge and a sync name the project's main branch: the one the sidebar row carries
    /// (`GET /projects/sidebar`'s `mainBranch`), main for a row that names none. Web:
    /// `sessionProjectLanding.test.ts` › "the landing line, by the project's main branch".
    func testTheLineNamesTheProjectsMainBranch() {
        XCTAssertEqual(SessionProjectCopy.landingLine(queued(), now: now, main: "master"),
                       SessionLine(text: "Merge to master · queued · 13m", tone: .queued))
        let syncing = ProjectListIntegration(line: .projectBranch, ref: "project/p1", activeJobCount: 1, inFlight:
            ProjectIntegrationInFlight(taskTitle: "P5", state: "RUNNING", startedAt: ago(4),
                                       kind: "LAND_TASK", phase: "MAIN_SYNC", heartbeatAt: ago(0)))
        XCTAssertEqual(SessionProjectCopy.landingLine(syncing, now: now, main: "master"),
                       SessionLine(text: "Landing · syncing master · 4m · P5", tone: .running))
        XCTAssertEqual(SessionProjectCopy.landingLine(syncing, now: now)?.text, "Landing · syncing main · 4m · P5")

        // Through the project row, off the sidebar row's own read.
        let summary = ProjectSummary(id: "p1", title: "Project one", lastActivityAt: ago(1),
                                     attention: ProjectListAttention(), integration: queued(),
                                     taskCounts: ProjectSidebarTaskCounts(done: 12, failed: 0, total: 15),
                                     mainBranch: "master")
        XCTAssertEqual(row([session("coordinator", role: .coordinator)], summary)?.line.text,
                       "Merge to master · queued · 13m")
    }

    func testNothingLandingLeavesTheCoordinatorsLineAlone() {
        XCTAssertEqual(row([session("coordinator", role: .coordinator)],
                           project(ProjectListIntegration(line: .main, ref: "main", activeJobCount: 0)))?.line.text,
                       "Last reply")
    }

    // MARK: - §7.2 V6

    /// The server's liveness replaces this row's own claim-lease reading: a timeout is amber words
    /// with no needs-you dot, SILENT is not a timeout, and a legacy check stays checking.
    func testTheServersLivenessReplacesTheRowsOwnReading() {
        func v6(_ liveness: String, heartbeat: Double = 0, started: Double = 12) -> ProjectListIntegration {
            ProjectListIntegration(line: .main, ref: "main", activeJobCount: 1, inFlight:
                ProjectIntegrationInFlight(taskTitle: nil, state: "RUNNING", startedAt: ago(started),
                                           kind: "CHECK_PROMOTION", phase: "CHECK",
                                           heartbeatAt: ago(heartbeat), liveness: liveness))
        }
        XCTAssertEqual(SessionProjectCopy.landingLine(v6("LEASE_EXPIRED", heartbeat: 23), now: now),
                       SessionLine(text: "Merge check · timed out · no report for 23m", tone: .warning))
        XCTAssertEqual(SessionProjectCopy.landingLine(v6("SILENT", heartbeat: 4), now: now),
                       SessionLine(text: "Merge check · no word from runner · 4m", tone: .queued))
        for liveness in ["LIVE", "QUIET", "LEGACY"] {
            XCTAssertEqual(SessionProjectCopy.landingLine(v6(liveness, heartbeat: liveness == "LEGACY" ? 12 : 0), now: now),
                           SessionLine(text: "Merge check · checking · 12m", tone: .running), liveness)
        }
        // The row says the amber words and lights no needs-you dot: a stopped landing is a fact,
        // not a question for the reader.
        let landed = row([session("coordinator", role: .coordinator)], project(v6("LEASE_EXPIRED", heartbeat: 23)))
        XCTAssertEqual(landed?.line, SessionLine(text: "Merge check · timed out · no report for 23m", tone: .warning))
        XCTAssertNil(landed?.indicator)
        XCTAssertEqual(landed?.needsYou, false)
    }
}
