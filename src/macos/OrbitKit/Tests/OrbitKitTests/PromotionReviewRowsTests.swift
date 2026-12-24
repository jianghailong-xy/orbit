import Foundation
import XCTest
@testable import OrbitKit

/// The Mac's merge review rows, in the words of the browser's `ProjectPromotionCard`.
final class PromotionReviewRowsTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_790_000_000)

    private func ago(_ seconds: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: now.addingTimeInterval(-seconds))
    }

    private func view(_ state: PromotionState, checks: [IntegrationCheckResult] = [], conflicts: [String] = [],
                      execution: ProjectPromotionView.Execution? = nil, tree: String? = "5c323c8aaaaa",
                      upstream: ProjectPromotionView.Upstream? = nil,
                      recheck: ProjectPromotionView.Recheck? = nil) -> ProjectPromotionView {
        ProjectPromotionView(promotionId: "p", state: state, sourceRef: "refs/heads/project/launch",
                             sourceSha: "9f8b79ae0797", upstreamRef: "refs/heads/main", commitsAhead: 7,
                             filesChanged: 12, taskIds: ["t1"], tasks: [PromotionTask(taskId: "t1", title: "Fix it")],
                             checks: checks, conflicts: conflicts, execution: execution, landsTreeSha: tree,
                             upstreamShaChecked: "1caf45abbbbb", upstream: upstream, recheck: recheck)
    }

    private func value(_ rows: [PromotionReviewRows.Row], _ label: String) -> String? {
        rows.first { $0.label == label }?.value
    }

    func testTheCandidateThatAsks() {
        let passed = IntegrationCheckResult(name: "t", command: "npm test", exitCode: 0, durationMs: 252_000)
        let mine = ProjectBlocker(id: "b1", kind: "DELIVERY_REVIEW", subjectTitle: "Fix it", subjectType: "TASK",
                                  subjectId: "t1", detail: .init(reason: "OUTSIDE_DECLARED_SCOPE"))
        let other = ProjectBlocker(id: "b2", kind: "DELIVERY_REVIEW", subjectType: "TASK", subjectId: "t9")
        let rows = PromotionReviewRows.rows(view(.ready, checks: [passed], upstream: .init(syncedAt: ago(7_200))),
                                            criteriaMet: (3, 5), blockers: [mine, other], now: now)
        XCTAssertEqual(rows.map(\.label), ["Branch", "Tasks", "Checks", "main", "Criteria", "Blockers", "Lands"])
        XCTAssertEqual(value(rows, "Branch"), "project/launch · 7 commits ahead of main")
        XCTAssertEqual(value(rows, "Checks"), "✓ Passed on the combined tree · npm test · 4m 12s")
        XCTAssertEqual(value(rows, "main"), "synced 2h ago · no conflicts")
        XCTAssertEqual(value(rows, "Blockers"), "1 blocker open on the tasks this brings in — merging decides them too")
        XCTAssertEqual(rows[5].bullets.count, 1)
        XCTAssertTrue(rows[5].bullets[0].hasSuffix(" · Fix it"))
        XCTAssertEqual(value(rows, "Lands"), "exactly the tested tree 5c323c8 · as a merge commit · 12 files",
                       "the tree the checks ran on, not the branch's own commit")
        XCTAssertEqual(rows[1].bullets, ["Fix it"])

        let zhRows = PromotionReviewRows.rows(view(.ready, checks: [passed], upstream: .init(syncedAt: ago(7_200))),
                                              criteriaMet: (3, 5), blockers: [mine, other], now: now, l10n: OrbitL10n(.zhHans))
        XCTAssertNotEqual(zhRows.map(\.label), rows.map(\.label))
        XCTAssertNotEqual(zhRows.map(\.value), rows.map(\.value))
    }

    func testWhatIsNotKnownIsNotClaimed() {
        let rows = PromotionReviewRows.rows(view(.ready, tree: nil), now: now)
        XCTAssertEqual(value(rows, "Checks"), "No check is configured — nothing ran on the combined tree")
        XCTAssertEqual(value(rows, "main"), "checked against 1caf45a · no conflicts")
        XCTAssertEqual(value(rows, "Lands"), "as a merge commit · 12 files")
        XCTAssertNil(value(rows, "Criteria"))
        XCTAssertNil(value(rows, "Blockers"))
    }

    func testTheRecheckSaysWhatMovedAndHowLong() {
        let running = ProjectPromotionView.Execution(state: "RUNNING", phase: "CHECK", startedAt: ago(130))
        let rows = PromotionReviewRows.rows(
            view(.rechecking, execution: running,
                 recheck: .init(upstreamMovedBy: 2, startedAt: ago(130), typicalMs: 240_000)), now: now)
        XCTAssertEqual(value(rows, "Status"),
                       "main moved 2 commits since the check — re-checking the combined tree (2m of ~4m)")
        XCTAssertTrue(rows[0].spins)
    }

    func testWhyItCannotMergeAndWhatComesNext() {
        let item = ProjectOpenItemRow(itemId: "i", kind: .integrationConflict, title: "Conflict", waitingSince: ago(60),
                                      assignee: .coordinator)
        let rows = PromotionReviewRows.rows(view(.blocked, conflicts: ["a.ts", "b.ts"]), item: item, now: now)
        XCTAssertEqual(value(rows, "Why"), "2 files conflict with main after syncing: a.ts, b.ts")
        XCTAssertEqual(value(rows, "Then"), "checks re-run and this card comes back as “Merge project/launch into main?”"
                           + " · goes to you when it runs out of time")
        let failed = IntegrationCheckResult(name: "t", command: "npm test", exitCode: 1, durationMs: 84_000)
        XCTAssertEqual(value(PromotionReviewRows.rows(view(.blocked, checks: [failed]), now: now), "Why"),
                       "Checks failed on the combined tree · npm test · 1m 24s")
    }

    /// The browser's own source uses the same catalog keys the rows are built from.
    func testTheWordsAreTheBrowsers() throws {
        var root = URL(fileURLWithPath: #filePath)
        while root.lastPathComponent != "src" { root.deleteLastPathComponent() }
        let web = try String(contentsOf: root.appendingPathComponent("web/src/components/ProjectPromotionCard.tsx"),
                             encoding: .utf8)
        let zh = OrbitL10n(.zhHans)
        typealias P = OrbitL10n.Projects
        for key in [P.promoteNoCheck, P.promoteChecksPassed, P.promoteBlockersOpen, P.promoteBlockersDecidedToo,
                    P.promoteTestedTree, P.promoteAsMergeCommit, P.promoteFastForward, P.promoteStatusMovedBy,
                    P.mergeStatusRechecking, P.promoteStoppedOnError, P.promoteChecksFailed, P.promoteTreeNotBuilt,
                    P.promoteThen, P.promoteGoesToYouAfter, P.promoteGoesToYouLate, P.promoteKeepsGoing] {
            XCTAssertTrue(web.contains("'\(key)'"), "web no longer references \(key)")
            XCTAssertFalse(zh.t(key, ["count": .number(1), "sha": .text("abc"), "branch": .text("main"),
                                      "source": .text("b"), "span": .text("1m")]).isEmpty, "missing zh-Hans for \(key)")
        }
    }

    func testADeliveryReviewIsHeadedByWhatItAsks() throws {
        let row = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(#"""
            {"itemId":"i","kind":"DELIVERY_REVIEW","title":"Fix it","waitingSince":"2026-09-22T12:00:00Z","assignee":"OWNER",
             "assigneeReason":"DEFAULT","actions":[],"facts":{"task":{"id":"t1","title":"Fix it"},"files":["a.ts","b.md"],
             "nothingLanded":true,"review":{"reason":"OUTSIDE_DECLARED_SCOPE","declaredPaths":[],"argument":null}}}
            """#.utf8))
        XCTAssertEqual(ExceptionCards.settledHeading(row), "Changed files it didn’t declare")
        XCTAssertNotEqual(ExceptionCards.settledHeading(row, l10n: OrbitL10n(.zhHans)), "Changed files it didn’t declare")
        guard case .rows(let block) = ExceptionCards.facts(row, review: true) else { return XCTFail("no rows") }
        XCTAssertEqual(block.rows.first { $0.label == "Declared" }?.value, "no paths")
        XCTAssertFalse(block.rows.contains { $0.label == "After a fix" })
        guard case .rows(let phone) = ExceptionCards.facts(row) else { return XCTFail("no rows") }
        XCTAssertFalse(phone.rows.contains { $0.label == "Declared" })
    }

    func testTheCriteriaDocumentCarriesTheOpenBlockers() throws {
        let document = try JSONDecoder().decode(ProjectCriteriaDocument.self, from: Data(#"""
            {"id":"p","blockers":{"open":[{"id":"b","kind":"X","owner":"USER","requiredAction":"r","subjectType":"TASK","subjectId":"t1"}]}}
            """#.utf8))
        XCTAssertEqual(document.openBlockers.first?.subjectId, "t1")
    }
}
