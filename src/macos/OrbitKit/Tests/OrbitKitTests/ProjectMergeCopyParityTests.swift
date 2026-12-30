import Foundation
import XCTest
@testable import OrbitKit

/// The merge into main on the project's sessions page and as the coordinator conversation's line
/// (owner decision 2026-10-06) is worded by `PromotionCards` here and by `lib/projectMerge.ts` on the
/// web, from the same catalog keys. A missing web counterpart fails: both clients say one thing about
/// one merge, in either language.
final class ProjectMergeCopyParityTests: XCTestCase {
    private static let webSource = "src/web/src/lib/projectMerge.ts"
    private static let swiftSource = "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift"

    private func read(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file; if it moved, move this check with it")
        return ""
    }

    /// Every message the merge strip and the conversation's line say, by key, at both ends.
    func testBothEndsUseTheSameKeys() throws {
        let web = try read(Self.webSource)
        let swift = try read(Self.swiftSource)
        let keys = [
            "mergeNoLongerOnOffer", "mergeReview", "mergeDetails", "mergeNothingToDo", "mergeOnPassMerges",
            "mergeOnPassAsks", "mergeCancelling", "mergeTooLateToCancel", "mergeCancelStopsSoon",
            "mergeCancelMayStillMerge", "mergeCancelRequested", "mergeStopRequested", "mergeRerunCheck", "mergeAbandon",
            "mergeBlockedBy", "mergePageAsk", "mergePageQueued", "mergePageConfirmed", "mergePageRechecking",
            "mergePageMerging", "mergePageBlocked", "mergePageMerged", "mergeCommitsAhead", "mergeNoChecks",
            "mergeChecksTimedOut", "mergeChecksPassed", "mergeChecksFailed", "mergeFilesConflictWith", "mergeNoConflicts",
            "mergeInFrontLanding", "mergeInFrontRunning", "mergeInFrontQueued", "mergeNothingAlreadyOn",
            "mergeStoppedOnError", "mergeTreeDidNotPass", "mergeFilesConflictNamed", "mergeFilesConflictMore",
            "mergeStatusQueued", "mergeStatusWaiting", "mergeStatusMovedRechecking", "mergeStatusRechecking",
            "mergeStatusFetching", "mergeStatusSyncing", "mergeStatusRebasing", "mergeStatusPreparing",
            "mergeStatusVerifying", "mergeStatusPublishing", "mergeStatusStarting", "mergeMoreTasks", "mergeReasonNothing",
            "mergeReasonErrored", "mergeReasonConflict", "mergeReasonChecksFailed", "mergeWaitingForYou",
            "mergeAutomatically", "mergeByYou", "mergeMergedInto", "mergeTaskCount", "branchCommits", "checkoutFiles",
            "checkoutPathsSeparator",
        ]
        for key in keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "\(Self.webSource) no longer says projects.\(key)")
            XCTAssertTrue(swift.contains("P.\(key)") || swift.contains("OrbitL10n.Projects.\(key)"),
                          "PromotionCards no longer says projects.\(key)")
        }
        XCTAssertTrue(web.contains("'common.needsYou'"))
        XCTAssertTrue(swift.contains("OrbitL10n.Common.needsYou"))
        XCTAssertTrue(web.contains("export const MERGE_JOB_KINDS: readonly string[] = ['CHECK_PROMOTION', 'LAND_PROMOTION'];"))
        XCTAssertEqual(ProjectMergeCard.mergeJobKinds, ["CHECK_PROMOTION", "LAND_PROMOTION"])
    }

    /// The English both ends write for `main`, unchanged by the catalog.
    func testTheEnglishIsTheWebsOwn() {
        XCTAssertEqual([PromotionCards.supersededTitle, PromotionCards.review, PromotionCards.needsYouBadge,
                        PromotionCards.details, PromotionCards.pageNothingToDo, PromotionCards.onPassMerges,
                        PromotionCards.onPassAsks, PromotionCards.blockedByLabel],
                       ["This merge is no longer on offer", "Review", "Needs you", "Details",
                        "Nothing to do — it lands on its own if the re-check passes, and comes back here if it doesn’t.",
                        "Merges on its own when it passes.", "Asks you when it passes.", "Blocked by"])
        let asking = ProjectPromotionView(promotionId: "p", state: .ready, sourceRef: "b", sourceSha: "s",
                                          upstreamRef: "refs/heads/main")
        XCTAssertEqual(PromotionCards.pageTitle(asking), "Merge into main?")
        XCTAssertEqual(PromotionCards.eventLine(asking).text, "Merge into main is waiting for you")
        XCTAssertEqual(PromotionCards.previewChecks(asking), "No checks recorded")
        XCTAssertEqual(PromotionCards.upstreamLine(asking), "no conflicts")
        let landed = ProjectPromotionView(promotionId: "p", state: .blocked, sourceRef: "refs/heads/b", sourceSha: "",
                                          upstreamRef: "refs/heads/main", blockedReason: "ALREADY_LANDED")
        XCTAssertEqual(PromotionCards.blockedLine(landed), "nothing to merge — b is already on main")
        XCTAssertEqual(PromotionCards.blockedReason(landed), "nothing to merge")
        let errored = ProjectPromotionView(promotionId: "p", state: .blocked, sourceRef: "b", sourceSha: "",
                                           upstreamRef: "refs/heads/main", blockedReason: "ERROR")
        XCTAssertEqual(PromotionCards.blockedLine(errored), "the merge stopped on an error — no check failed")
        XCTAssertEqual(PromotionCards.blockedReason(errored), "check errored")
        XCTAssertEqual(PromotionCards.title(asking), "Merge b into main?")
        XCTAssertEqual(PromotionCards.mergeToMain, "Merge to main")
        XCTAssertEqual(PromotionCards.mergedHeading, "✓ Merged into main")
    }

    /// And the same lines in Simplified Chinese, from the same keys.
    func testTheLinesRenderInSimplifiedChinese() {
        let l10n = OrbitL10n(.zhHans)
        let asking = ProjectPromotionView(promotionId: "p", state: .ready, sourceRef: "b", sourceSha: "s",
                                          upstreamRef: "refs/heads/main")
        XCTAssertEqual(PromotionCards.pageTitle(asking, l10n: l10n), l10n.t(OrbitL10n.Projects.mergePageAsk, ["branch": "main"]))
        XCTAssertEqual(PromotionCards.eventLine(asking, l10n: l10n).text,
                       l10n.t(OrbitL10n.Projects.mergeWaitingForYou, ["branch": "main"]))
        XCTAssertEqual(PromotionCards.title(asking, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.promoteHeadingAsk, ["source": "b", "branch": "main"]))
        let errored = ProjectPromotionView(promotionId: "p", state: .blocked, sourceRef: "b", sourceSha: "",
                                           upstreamRef: "refs/heads/main", blockedReason: "ERROR")
        for (chinese, english) in [
            (PromotionCards.pageTitle(asking, l10n: l10n), PromotionCards.pageTitle(asking)),
            (PromotionCards.previewChecks(asking, l10n: l10n), PromotionCards.previewChecks(asking)),
            (PromotionCards.upstreamLine(asking, l10n: l10n), PromotionCards.upstreamLine(asking)),
            (PromotionCards.blockedLine(errored, l10n: l10n), PromotionCards.blockedLine(errored)),
            (PromotionCards.blockedReason(errored, l10n: l10n), PromotionCards.blockedReason(errored)),
            (PromotionCards.Words(l10n).supersededTitle, PromotionCards.supersededTitle),
            (PromotionCards.Words(l10n).pageNothingToDo, PromotionCards.pageNothingToDo),
            (PromotionCards.mergeTo("main", l10n: l10n), PromotionCards.mergeToMain),
        ] {
            XCTAssertNotEqual(chinese, english)
        }
    }
}
