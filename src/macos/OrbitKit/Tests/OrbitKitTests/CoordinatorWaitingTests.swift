import Foundation
import XCTest
@testable import OrbitKit

/// Rules and web copy parity for the pinned coordinator waiting strip (`CoordinatorWaiting.swift` vs
/// `src/web/src/components/CoordinatorWaitingStrip.tsx`).
final class CoordinatorWaitingTests: XCTestCase {
    private let now = RelativeTime.parse("2026-12-09T12:30:00Z")!

    private func session(role: SessionProjectMembership.Role = .coordinator,
                         released: Bool = true,
                         outcome: SessionTurnOutcome = .failed,
                         endReason: String? = nil,
                         retryAt: String? = nil) -> Session {
        var s = Session(id: "s-coord", title: "P", status: .failed, agentId: "w1", assignedRunnerId: nil,
                        pendingApprovals: 0, branch: nil, updatedAt: nil,
                        projectId: "p1", projectTitle: "P", lastAssistantText: "Last reply",
                        endReason: endReason, createdAt: "2026-12-09T11:00:00Z", lastTurnAt: "2026-12-09T12:00:00Z",
                        retryAt: retryAt,
                        projectMembership: SessionProjectMembership(projectId: "p1", projectTitle: "P",
                                                                    projectStatus: .open, role: role))
        s.phase = .idle
        s.released = released
        s.lastTurnOutcome = outcome
        return s
    }

    func testModeDetectsFailedAndCoordinatorEndedAndIgnoresRetryingOrWorkers() {
        XCTAssertEqual(CoordinatorWaiting.mode(session: session(), project: nil), .failed)
        XCTAssertNil(CoordinatorWaiting.mode(session: session(retryAt: "2026-12-09T12:35:00Z"), project: nil))
        XCTAssertNil(CoordinatorWaiting.mode(session: session(role: .task), project: nil))

        let endedSummary = ProjectSummary(
            id: "p1", title: "P", status: .open, buckets: ProjectBuckets(running: 0),
            pausedAt: "2026-12-09T12:00:00Z", pausedReason: "COORDINATOR_ENDED")
        XCTAssertEqual(
            CoordinatorWaiting.mode(session: session(outcome: .answered, endReason: "completed"), project: endedSummary),
            .ended)
    }

    func testEntriesCombineOpenItemsAndWaitingEvidenceOldestFirst() throws {
        let openItemsJSON = Data("""
        {
          "needsYou": [],
          "withCoordinator": [
            {"itemId": "i1", "kind": "TASK_FAILED", "title": "Native window chrome parity",
             "detailLine": "", "waitingSince": "2026-12-09T12:16:00Z",
             "assignee": "COORDINATOR", "assigneeReason": "DEFAULT", "taskId": "t1"},
            {"itemId": "i2", "kind": "INTEGRATION_CHECK_FAILED", "title": "Sidebar keyboard navigation",
             "detailLine": "", "waitingSince": "2026-12-09T12:24:00Z",
             "assignee": "COORDINATOR", "assigneeReason": "DEFAULT", "taskId": "t2"}
          ]
        }
        """.utf8)
        let openItems = try JSONDecoder().decode(ProjectOpenItemsView.self, from: openItemsJSON)
        let evidence = EvidenceDecisionQueue(
            decidingSessionId: "s-coord", count: 0, oldestAgeSeconds: nil,
            pending: [], waitingOnYou: [],
            waitingOnCoordinator: [
                EvidenceDecisionRow(
                    taskId: "t3", title: "Stripe retry backfill", projectId: "p1", criterion: nil,
                    evidenceRevision: "2", submittedAt: "2026-12-09T12:20:00Z", ageSeconds: 600,
                    claim: "Done", gaps: [], citations: [],
                    decidability: EvidenceDecisionDecidability(decidable: true, refusal: nil, requiredAction: nil),
                    independence: EvidenceDecisionIndependence(independent: true, disqualification: nil, requiredAction: nil))
            ])

        let entries = CoordinatorWaiting.entries(openItems: openItems, evidenceDecisions: evidence, now: now)
        XCTAssertEqual(entries.map(\.kindLabel), ["Task failed", "Evidence waiting", "Check failed"])
        XCTAssertEqual(entries.map(\.title), [
            "Native window chrome parity",
            "Stripe retry backfill (rev 2)",
            "Sidebar keyboard navigation",
        ])
        XCTAssertEqual(CoordinatorWaitingCopy().failedTitle(count: 0, hasEvidence: false),
                       "Coordinator failed")
        XCTAssertEqual(CoordinatorWaitingCopy().failedTitle(count: 2, hasEvidence: false),
                       "2 exceptions waiting for this coordinator")
        XCTAssertEqual(CoordinatorWaitingCopy().failedTitle(count: 3, hasEvidence: true),
                       "3 items waiting for this coordinator")
        XCTAssertEqual(CoordinatorWaitingCopy().endedTitle(count: 2),
                       "Project paused — coordinator ended · 2 items waiting")
        XCTAssertEqual(CoordinatorWaitingCopy().resumeCoordinator, "Resume coordinator")
        XCTAssertEqual(CoordinatorWaitingCopy().replaceConfirmAction, "Complete and start new")

        // The same strip in Chinese, with the server's own titles left as they came.
        let zh = OrbitL10n(.zhHans)
        let words = CoordinatorWaitingCopy(zh)
        let read = CoordinatorWaiting.entries(openItems: openItems, evidenceDecisions: evidence, now: now, l10n: zh)
        XCTAssertEqual(read.map(\.title), [
            "Native window chrome parity",
            "Stripe retry backfill（第 2 版）",
            "Sidebar keyboard navigation",
        ])
        XCTAssertEqual(read[1].kindLabel, "证据待处理")
        XCTAssertTrue(zip(read, entries).allSatisfy { $0.kindLabel != $1.kindLabel }, "\(read.map(\.kindLabel))")
        XCTAssertEqual(words.failedTitle(count: 2, hasEvidence: false), "2 项异常正在等待此协调者")
        XCTAssertEqual(words.failedTitle(count: 3, hasEvidence: true), "3 项正在等待此协调者")
        XCTAssertEqual(words.endedTitle(count: 2), "项目已暂停 — 协调者已停止 · 2 项等待处理")
        XCTAssertEqual(words.resumeCoordinator, "恢复协调者")
        XCTAssertEqual(words.replaceConfirmAction, "完成并启动新的")
    }
}
