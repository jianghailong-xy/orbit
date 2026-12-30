import Foundation
import XCTest
@testable import OrbitKit

/// Every sentence that says where a project's work is merged names the project's main branch, and
/// says it the way the browser does (docs/evidence/project-main-branch-web/copy-sites.md and
/// docs/evidence/project-main-branch-reads/copy-sites.md) — the sites outside the start card and How
/// it runs, whose sentences are `ProjectMainBranchCopyParityTests`'. Each function here is said of a
/// sentinel branch and put back as the web template's `${main}`, then looked up in the web source it
/// was ported from; each one, said of main, is still its constant word for word — the words the other
/// parity tests, and Android's, read.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`.
final class ProjectMainBranchSitesCopyParityTests: XCTestCase {

    /// The branch every function is said of here: no sentence has it on its own.
    private static let branch = "BRANCH_SENTINEL"
    /// The branch a candidate merges from, for the sentences that name both.
    private static let source = "SOURCE_SENTINEL"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native words are one half of a pair; if "
                + "the web half moved, move this check with it rather than deleting it."
        }
    }

    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// One of this end's sentences, said of the sentinel, as the web template writes it.
    private static func asWeb(_ said: String, branch template: String = "${main}") -> String {
        said.replacingOccurrences(of: branch, with: template)
    }

    private static let panorama = "src/web/src/components/ProjectPanoramaHeader.tsx"
    private static let acceptance = "src/web/src/components/ProjectAcceptanceCard.tsx"
    private static let integrationLine = "src/web/src/components/ProjectIntegrationLine.tsx"
    private static let confirmation = "src/web/src/components/OwnerConfirmationCard.tsx"
    private static let promotionCard = "src/web/src/components/ProjectPromotionCard.tsx"
    private static let mergeStrip = "src/web/src/components/ProjectMergeStrip.tsx"
    private static let merge = "src/web/src/lib/projectMerge.ts"
    private static let doneWords = "src/web/src/lib/projectDone.ts"
    private static let settlement = "src/web/src/components/ProjectSettlementCard.tsx"
    private static let shareControls = "src/web/src/components/ProjectShareControls.tsx"
    private static let attention = "src/web/src/lib/projectAttention.ts"
    private static let console = "src/web/src/components/WorkspaceView.tsx"
    private static let sessionProjects = "src/web/src/lib/sessionProjects.ts"

    // MARK: each function, said of main, is its constant

    func testEachFunctionSaidOfMainIsTheConstantBesideIt() {
        let main = RunSettings.defaultMainBranch
        XCTAssertEqual(ProjectPage.integrationJobWords(main), ProjectPage.integrationJobWords)
        XCTAssertEqual(ProjectPage.integrationPhaseWords(main), ProjectPage.integrationPhaseWords)
        XCTAssertEqual(OwnerConfirmations.notOn(main), OwnerConfirmations.notOnMain)
        XCTAssertEqual(OwnerConfirmations.noRecordOn(main), OwnerConfirmations.noRecordOnMain)
        XCTAssertEqual(OwnerConfirmations.lineThenOwner(main), OwnerConfirmations.lineThenOwner)
        XCTAssertEqual(OwnerConfirmations.autoMain(main), OwnerConfirmations.autoMain)
        XCTAssertEqual(PromotionCards.mergeTo(main), PromotionCards.mergeToMain)
        XCTAssertEqual(PromotionCards.mergedHeading(main), PromotionCards.mergedHeading)
        XCTAssertEqual(PromotionCards.mergedAutomaticallyHeading(main), PromotionCards.mergedAutomaticallyHeading)
        XCTAssertEqual(ProjectDone.on(main), ProjectDone.onMain)
        XCTAssertEqual(ProjectDone.landedOn(main), ProjectDone.landedOnMain)
        XCTAssertEqual(ProjectDone.waitingDetail(main), ProjectDone.waitingDetail)
        XCTAssertEqual(ProjectDone.needsCallDetail(main), ProjectDone.needsCallDetail)
        for (landing, key) in ShareMarkdown.landingKeys {
            XCTAssertEqual(ShareMarkdown.landingWords(landing, main: main), OrbitL10n(.en).t(key, ["main": .text(main)]),
                           landing)
        }
        XCTAssertEqual(ShareMarkdown.landingWords("LANDED", main: main), "on main")
        XCTAssertEqual(ShareMarkdown.landingWords("SOMETHING_NEW", main: main), "SOMETHING_NEW")
        for kind in [OwnerItemKind.promotionApproval, .coordinatorQuestion, .escalated, .fusePaused, .unknown] {
            XCTAssertEqual(NeedsYouLogic.kindWord(kind, main: main), NeedsYouLogic.kindWord(kind), "\(kind)")
        }
        let approval = ProjectListOwnerItem(kind: .promotionApproval, count: 1, oldestWaitingSince: "")
        XCTAssertEqual(ProjectAttention.ownerItemSays(approval, main: main), "Needs you · Approve merge to main")
        XCTAssertEqual(ProjectDone.landingReasonLabel(nil, main: main), "Landed on main")
    }

    /// …and said of another branch, each names that one and never main.
    func testEachFunctionSaidOfAnotherBranchNamesIt() {
        let said = [
            ProjectPage.integrationJobWords("master")["LAND_PROMOTION"],
            ProjectPage.integrationJobWords("master")["LAND_CANDIDATE"],
            ProjectPage.integrationPhaseWords("master")["MAIN_SYNC"],
            OwnerConfirmations.notOn("master"), OwnerConfirmations.noRecordOn("master"),
            OwnerConfirmations.lineThenOwner("master"), OwnerConfirmations.autoMain("master"),
            PromotionCards.mergeTo("master"), PromotionCards.mergedHeading("master"),
            PromotionCards.mergedAutomaticallyHeading("master"),
            ProjectDone.on("master"), ProjectDone.landedOn("master"), ProjectDone.waitingDetail("master"),
            ProjectDone.needsCallDetail("master"), ProjectDone.landingReasonLabel(nil, main: "master"),
            ShareMarkdown.landingWords("LANDED", main: "master"),
            ShareMarkdown.landingWords("ON_INTEGRATION_LINE", main: "master"),
            NeedsYouLogic.kindWord(.promotionApproval, main: "master"),
            ProjectAttention.ownerItemSays(ProjectListOwnerItem(kind: .promotionApproval, count: 1,
                                                                oldestWaitingSince: ""), main: "master"),
        ].map { $0 ?? "" }
        for sentence in said {
            XCTAssertTrue(sentence.contains("master"), sentence)
            XCTAssertNil(sentence.range(of: "\\bmain\\b", options: .regularExpression), sentence)
        }
        XCTAssertEqual(ProjectPage.integrationJobWords("master")["LAND_PROMOTION"], "Merge to master")
        XCTAssertEqual(ProjectPage.integrationJobWords("master")["LAND_CANDIDATE"], "Landing to master")
        XCTAssertEqual(ProjectPage.integrationPhaseWords("master")["MAIN_SYNC"], "syncing master")
        XCTAssertEqual(PromotionCards.mergedAutomaticallyHeading("master"), "✓ Merged into master automatically")
        XCTAssertEqual(ProjectDone.needsCallDetail("master"),
                       "Orbit saw no merge for it. The coordinator checked master has it and asked you to record "
                           + "the project done.")
    }

    // MARK: the project page

    /// The Work overview's lanes and the landing row's words: `integrationLanes`, `jobWords` and
    /// `jobPhases`, every other word the constant's — and the row and its list take the branch off
    /// the view they draw.
    func testTheOverviewAndTheLandingRowSayItAsTheWebDoes() throws {
        let web = try web(Self.panorama)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let words = ProjectPage.integrationJobWords(Self.branch)
        let phases = ProjectPage.integrationPhaseWords(Self.branch)
        // The two job words and the phase that name the branch: the same keys at both ends, of `main`.
        assertSays(web, "LAND_PROMOTION: t('projects.projectJobMergeTo', { branch: main }),", in: Self.panorama)
        assertSays(web, "LAND_CANDIDATE: t('sessions.projectJobLandingTo', { branch: main }),", in: Self.panorama)
        assertSays(web, "MAIN_SYNC: t('sessions.projectPhaseSyncing', { branch: main }),", in: Self.panorama)
        XCTAssertEqual(words["LAND_PROMOTION"], "Merge to \(Self.branch)")
        XCTAssertEqual(words["LAND_CANDIDATE"], "Landing to \(Self.branch)")
        XCTAssertEqual(phases["MAIN_SYNC"], "syncing \(Self.branch)")
        XCTAssertEqual(ProjectPage.integrationJobWords(Self.branch, l10n: zh)["LAND_PROMOTION"], "合并到 \(Self.branch)")
        XCTAssertEqual(ProjectPage.integrationJobWords(Self.branch, l10n: zh)["LAND_CANDIDATE"], "合入 \(Self.branch)")
        XCTAssertEqual(ProjectPage.integrationPhaseWords(Self.branch, l10n: zh)["MAIN_SYNC"], "正在同步 \(Self.branch)")
        XCTAssertEqual(words.filter { $0.key != "LAND_PROMOTION" && $0.key != "LAND_CANDIDATE" },
                       ProjectPage.integrationJobWords.filter { $0.key != "LAND_PROMOTION" && $0.key != "LAND_CANDIDATE" })
        XCTAssertEqual(phases.filter { $0.key != "MAIN_SYNC" },
                       ProjectPage.integrationPhaseWords.filter { $0.key != "MAIN_SYNC" })
        XCTAssertEqual(web.components(separatedBy: "const main = mainBranchName(view.upstreamRef);").count, 3,
                       "the landing row and its job list each take the branch off the view")
        for call in ["jobWords(main, t)[inFlight.kind]", "jobWords(main, t)[job.kind]",
                     "running ? (job.phase ? jobPhases(main, t)[job.phase] ?? t('projects.projectLandingRunning') : t('projects.projectLandingRunning'))",
                     "job.state === 'PULL_REQUEST' ? t('projects.projectLandingWaitingGitHub') : t('projects.projectLandingQueuedState')",
                     "const stoppedAt = job.phase ? jobPhases(main, t)[job.phase] ?? t('projects.projectLandingRunning') : t('projects.projectLandingRunning');"] {
            assertSays(web, call, in: Self.panorama)
        }
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectLandingWaitingGitHub), "waiting for GitHub")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectLandingWaitingGitHub), "等待 GitHub")

        let integrating = ProjectPanoramaBuckets(running: 1, ready: 1, blocked: 1, awaitingVerification: 1,
                                                 done: 4, failed: 1, cancelled: 1, integrating: 1,
                                                 onIntegrationLine: 1, onUpstream: 1, doneNotIntegrated: 1,
                                                 waitingForLanding: 1)
        let cells = ProjectPage.overviewCells(integrating, taskCount: 9, line: .projectBranch, main: Self.branch)
        let branchLane = try XCTUnwrap(cells.first { $0.key == "onIntegrationLine" })
        let upstream = try XCTUnwrap(cells.first { $0.key == "onUpstream" })
        assertSays(web, "footnote: t('projects.projectLaneNotOnMain', { branch: main })", in: Self.panorama)
        assertSays(web, "label: t('projects.projectLandedOn',  { branch: main }), value: at(buckets.onUpstream), "
                       + "footnote: t('projects.projectLaneLandedOn', { branch: main }),", in: Self.panorama)
        XCTAssertEqual(branchLane.footnote, "not on \(Self.branch) yet")
        XCTAssertEqual(upstream.label, "On \(Self.branch)")
        XCTAssertEqual(upstream.footnote, "landed on \(Self.branch)")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectLaneNotOnMain, ["branch": .text(Self.branch)]),
                       "尚未进入 \(Self.branch)")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectLandedOn, ["branch": .text(Self.branch)]), "已在 \(Self.branch)")
        // Every other lane is the same at any branch.
        let atMain = ProjectPage.overviewCells(integrating, taskCount: 9, line: .projectBranch)
        XCTAssertEqual(cells.filter { !["onIntegrationLine", "onUpstream"].contains($0.key) },
                       atMain.filter { !["onIntegrationLine", "onUpstream"].contains($0.key) })
    }

    /// Where met work is, under a criterion: on the main branch, or on the project branch and not on
    /// the main branch yet (`landingSentence`).
    func testTheCriteriaSayItAsTheWebDoes() throws {
        let web = try web(Self.acceptance)
        let landed = ProjectPage.criterionWork(
            ProjectCriterion(id: "c", ordinal: 1, text: "t", satisfied: true, landing: "LANDED"),
            integrationRef: nil, main: Self.branch)
        let onLine = ProjectPage.criterionWork(
            ProjectCriterion(id: "c", ordinal: 1, text: "t", satisfied: true, landing: "ON_INTEGRATION_LINE"),
            integrationRef: "project/x", main: Self.branch)
        assertSays(web, "if (landing === 'LANDED') return { text: t('projects.acceptLandingOn', { branch: main }) };",
                   in: Self.acceptance)
        assertSays(web, "tail: t('projects.acceptLandingNotOn', { main }),", in: Self.acceptance)
        XCTAssertEqual(try XCTUnwrap(landed?.landing), "on \(Self.branch)")
        XCTAssertEqual(try XCTUnwrap(onLine?.landingWarning), "not on \(Self.branch) yet")
        let zh = OrbitL10n(.zhHans)
        let landedZh = ProjectPage.criterionWork(
            ProjectCriterion(id: "c", ordinal: 1, text: "t", satisfied: true, landing: "LANDED"),
            integrationRef: nil, main: Self.branch, l10n: zh)
        XCTAssertEqual(landedZh?.landing, "在 \(Self.branch) 上")
        XCTAssertEqual(onLine?.landing, "on project/x")
    }

    /// The line row's two facts about the main branch — JSX's `{main}`, off the integration read.
    func testTheIntegrationFactsSayItAsTheWebDoes() throws {
        let web = try web(Self.integrationLine)
        let now = try XCTUnwrap(RelativeTime.parse("2026-10-11T00:12:00Z"))
        let view = ProjectIntegrationView(line: .projectBranch, ref: "project/x", upstreamRef: Self.branch,
                                          commitsAheadOfUpstream: 7, lastUpstreamSyncAt: "2026-10-11T00:00:00Z")
        let facts = try XCTUnwrap(ProjectPage.integrationFacts(view, now: now))
        XCTAssertEqual(Array(facts.prefix(3)), ["project/x", "7 commits ahead of \(Self.branch) at last measurement",
                                                "synced with \(Self.branch) 12m ago"])
        assertSays(web, "segments('projects.projectCommitsAhead', { count: ahead, main })", in: Self.integrationLine)
        assertSays(web, "t('projects.projectSyncedWith', { main, ago: cardAgo(view.lastUpstreamSyncAt, Date.now(), t) })",
                   in: Self.integrationLine)
        let zhFacts = try XCTUnwrap(ProjectPage.integrationFacts(view, now: now, l10n: OrbitL10n(.zhHans)))
        XCTAssertEqual(zhFacts[1], "上次测量时领先 \(Self.branch) 7 个 commit")
        XCTAssertTrue(zhFacts[2].hasSuffix("与 \(Self.branch) 同步"), zhFacts[2])
        assertSays(web, "const main = mainBranchName(view.upstreamRef);", in: Self.integrationLine)
    }

    // MARK: the confirmation card

    func testIfYouConfirmSaysItAsTheWebDoes() throws {
        let web = try web(Self.confirmation)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let P = OrbitL10n.Projects.self
        for (said, chinese, key) in [
            (OwnerConfirmations.notOn(Self.branch), OwnerConfirmations.notOn(Self.branch, l10n: zh), P.confirmIfNotOnMain),
            (OwnerConfirmations.noRecordOn(Self.branch), OwnerConfirmations.noRecordOn(Self.branch, l10n: zh),
             P.confirmIfNoRecord),
            (OwnerConfirmations.lineThenOwner(Self.branch), OwnerConfirmations.lineThenOwner(Self.branch, l10n: zh),
             P.confirmIfLineThenOwner),
            (OwnerConfirmations.autoMain(Self.branch), OwnerConfirmations.autoMain(Self.branch, l10n: zh),
             P.confirmIfAutoMain),
        ] {
            assertSays(web, "return t('\(key)', { branch: main });", in: Self.confirmation)
            XCTAssertEqual(said, en.t(key, ["branch": .text(Self.branch)]))
            XCTAssertEqual(chinese, zh.t(key, ["branch": .text(Self.branch)]))
            XCTAssertTrue(chinese.contains(Self.branch), chinese)
        }
        XCTAssertEqual(OwnerConfirmations.notOn(Self.branch), "Not on \(Self.branch) yet")
        XCTAssertEqual(OwnerConfirmations.autoMain(Self.branch, l10n: zh), "检查通过后自动合入 \(Self.branch)")
        // …of the branch the card's own read names.
        assertSays(web, "const main = mainBranchName(ifConfirmed.mainBranch);", in: Self.confirmation)
        assertSays(web, "lead: branch.onMain === 'NO' ? ifConfirmedNotOn(main, t) : ifConfirmedNoRecordOn(main, t),",
                   in: Self.confirmation)
        assertSays(web, "lead: landing === 'LINE_THEN_OWNER' ? ifConfirmedLineThenOwner(main, t) : ifConfirmedAutoMain(main, t),",
                   in: Self.confirmation)
    }

    // MARK: the merge

    private func candidate(_ state: PromotionState, blockedReason: String? = nil, conflicts: [String] = [],
                           merged: ProjectPromotionView.Merged? = nil) -> ProjectPromotionView {
        ProjectPromotionView(promotionId: "pr-1", state: state, sourceRef: "refs/heads/\(Self.source)",
                             sourceSha: "58f3a4711d0c", upstreamRef: "refs/heads/\(Self.branch)", commitsAhead: 2,
                             taskIds: ["t1"], conflicts: conflicts, blockedReason: blockedReason, merged: merged)
    }

    /// The card's press, its two receipt headings and its receipt row: `mergeTo`, `mergedHeading`,
    /// `mergedAutomaticallyHeading`, `Now on …` — each of the candidate's own `upstreamRef`, on the
    /// card and on the sessions page's strip, by the same catalog keys at both ends.
    func testTheMergeCardSaysItAsTheWebDoes() throws {
        let web = try web(Self.promotionCard)
        let swift = try self.web("src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift")
        assertSays(web, "return t('sessions.approvalMergeTo', { branch: main });", in: Self.promotionCard)
        assertSays(web, "return t('projects.mergePageMerged', { branch: main });", in: Self.promotionCard)
        assertSays(web, "return t('projects.mergePageMergedAuto', { branch: main });", in: Self.promotionCard)
        for key in ["OrbitL10n.Sessions.approvalMergeTo", "P.mergePageMerged", "P.mergePageMergedAuto", "P.promoteNowOn"] {
            XCTAssertTrue(swift.contains(key), "PromotionCards no longer says \(key)")
        }
        XCTAssertEqual(PromotionCards.mergeTo(Self.branch), "Merge to \(Self.branch)")
        XCTAssertEqual(PromotionCards.mergedHeading(Self.branch), "✓ Merged into \(Self.branch)")
        let merged = candidate(.merged, merged: .init(sha: "8d5a8681", at: "2026-10-10T00:00:00Z"))
        XCTAssertEqual(PromotionCards.title(merged), PromotionCards.mergedHeading(Self.branch))
        let automatic = candidate(.merged, merged: .init(sha: "8d5a8681", at: "2026-10-10T00:00:00Z",
                                                         automatic: true))
        XCTAssertEqual(PromotionCards.title(automatic), PromotionCards.mergedAutomaticallyHeading(Self.branch))
        assertSays(web, "return promotion.merged?.automatic ? mergedAutomaticallyHeading(upstream, t) : mergedHeading(upstream, t);",
                   in: Self.promotionCard)
        assertSays(web, "<Row k={t('projects.promoteNowOn', { branch: mainBranchName(promotion.upstreamRef) })}>",
                   in: Self.promotionCard)
        XCTAssertEqual(PromotionCards.nowOnLabel(merged), "Now on \(Self.branch)")
        assertSays(web, "{mergeTo(mainBranchName(promotion.upstreamRef), t)}", in: Self.promotionCard)
        let strip = try self.web(Self.mergeStrip)
        assertSays(strip, "{mergeTo(mainBranchName(current.upstreamRef), t)}", in: Self.mergeStrip)
        // …and in Simplified Chinese, the same keys with the same branch.
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(PromotionCards.mergeTo(Self.branch, l10n: zh),
                       zh.t(OrbitL10n.Sessions.approvalMergeTo, ["branch": .text(Self.branch)]))
        XCTAssertEqual(PromotionCards.title(automatic, l10n: zh),
                       zh.t(OrbitL10n.Projects.mergePageMergedAuto, ["branch": .text(Self.branch)]))
        XCTAssertNotEqual(PromotionCards.nowOnLabel(merged, l10n: zh), PromotionCards.nowOnLabel(merged))
    }

    /// The sentences `lib/projectMerge.ts` names the branch in one way, `mainBranchName`, and this end
    /// puts the branch exactly where they do — `shortRef` only for the branch merged from — through
    /// the same catalog messages.
    func testTheMergeSentencesPutTheBranchWhereTheWebDoes() throws {
        let web = try web(Self.merge)
        let merged = candidate(.merged, merged: .init(sha: "8d5a8681", at: "2026-10-10T00:00:00Z"))
        XCTAssertEqual(PromotionCards.receiptLine(merged), "✓ Merged into \(Self.branch) · 8d5a868 · 1 task")
        assertSays(web, "t('projects.mergePageMerged', { branch: mainBranchName(promotion.upstreamRef) }),", in: Self.merge)
        assertSays(web, "return t('projects.mergeMergedInto', { branch: mainBranchName(promotion.upstreamRef) });",
                   in: Self.merge)
        XCTAssertEqual(PromotionCards.timelineTitle(merged), "Merged into \(Self.branch)")
        assertSays(web, "return { text: t('projects.mergeWaitingForYou', { branch: mainBranchName(promotion.upstreamRef) }), tone: 'needsYou' };",
                   in: Self.merge)
        XCTAssertEqual(PromotionCards.eventLine(candidate(.ready)).text, "Merge into \(Self.branch) is waiting for you")
        assertSays(web, "return t('projects.mergeNothingAlreadyOn', { source: shortRef(promotion.sourceRef), branch: mainBranchName(promotion.upstreamRef) });",
                   in: Self.merge)
        XCTAssertEqual(PromotionCards.blockedLine(candidate(.blocked, blockedReason: "ALREADY_LANDED")),
                       "nothing to merge — \(Self.source) is already on \(Self.branch)")
        XCTAssertEqual(PromotionCards.branchLine(candidate(.ready)), "\(Self.source) · 2 commits ahead of \(Self.branch)")
        assertSays(web, "t('projects.mergeCommitsAhead', { count: promotion.commitsAhead, branch: mainBranchName(promotion.upstreamRef) })",
                   in: Self.merge)
        XCTAssertEqual(PromotionCards.upstreamLine(candidate(.ready, conflicts: ["a.go"])),
                       "1 file conflict with \(Self.branch)")
        assertSays(web, "t('projects.mergeFilesConflictWith', { count: promotion.conflicts.length, branch: mainBranchName(promotion.upstreamRef) })",
                   in: Self.merge)
        // The page's heading and the merge's status say `into`, which is the same name.
        XCTAssertEqual(PromotionCards.pageTitle(candidate(.ready)), "Merge into \(Self.branch)?")
        XCTAssertEqual(web.components(separatedBy: "const into = mainBranchName(promotion.upstreamRef);").count, 3)
        // Who is in front of a blocked merge: a sync of the branch it merges into.
        assertSays(web, "jobPhases(mainBranchName(promotion.upstreamRef), t)[job.phase]", in: Self.merge)
        // The same sentences in Simplified Chinese.
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(PromotionCards.branchLine(candidate(.ready), l10n: zh),
                       "\(Self.source) · " + zh.t(OrbitL10n.Projects.mergeCommitsAhead,
                                                  ["count": .number(2), "branch": .text(Self.branch)]))
        XCTAssertEqual(PromotionCards.timelineTitle(merged, l10n: zh),
                       zh.t(OrbitL10n.Projects.mergeMergedInto, ["branch": .text(Self.branch)]))
        XCTAssertNotEqual(PromotionCards.pageTitle(candidate(.ready), l10n: zh), PromotionCards.pageTitle(candidate(.ready)))
    }

    // MARK: the done cards

    func testTheDoneCardsSayItAsTheWebDoes() throws {
        let words = try web(Self.doneWords)
        let card = try web(Self.settlement)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let P = OrbitL10n.Projects.self
        // Each sentence is a catalog key of the branch, the same at both ends.
        for (said, chinese, key) in [
            (ProjectDone.on(Self.branch), ProjectDone.on(Self.branch, l10n: zh), P.doneWhyOnMain),
            (ProjectDone.waitingDetail(Self.branch), ProjectDone.waitingDetail(Self.branch, l10n: zh),
             P.doneWhyWaitingDetail),
            (ProjectDone.needsCallDetail(Self.branch), ProjectDone.needsCallDetail(Self.branch, l10n: zh),
             P.doneWhyNeedsCallDetail),
            (ProjectDone.landedOn(Self.branch), ProjectDone.landedOn(Self.branch, l10n: zh), P.doneLandedOnMain),
            (ProjectDone.landingReasonLabel(nil, main: Self.branch),
             ProjectDone.landingReasonLabel(nil, main: Self.branch, l10n: zh), P.doneLandingLandedOn),
        ] {
            assertSays(words, "t('\(key)', { main", in: Self.doneWords)
            XCTAssertEqual(said, en.t(key, ["main": .text(Self.branch)]))
            XCTAssertEqual(chinese, zh.t(key, ["main": .text(Self.branch)]))
            XCTAssertTrue(said.contains(Self.branch) && chinese.contains(Self.branch), said)
        }
        // The two details the Why-not-done card says of the project's own branch.
        assertSays(card, "t('projects.doneWhyWaitingDetail', { main }) : t('projects.doneWhyNeedsCallDetail', { main })",
                   in: Self.settlement)
        assertSays(words, "default: return t('projects.doneLandingLandedOn', { main });", in: Self.doneWords)
        XCTAssertEqual(ProjectDone.landingReasonLabel(nil, main: Self.branch), "Landed on \(Self.branch)")
        XCTAssertEqual(ProjectDone.waitingDetail(Self.branch, l10n: zh),
                       "通过合并检查后进入 \(Self.branch)，协调者正在处理。")

        // The card nobody asked for no longer synthesizes gaps (`syntheticDoneGaps` is gone); the
        // server's done check names the main branch in its own findings.
        XCTAssertFalse(card.contains("syntheticDoneGaps"))
        XCTAssertEqual(ProjectDone.gaps(ProjectDoneSubject(title: "P", status: "OPEN", criteria: [],
                                                           upstreamRef: Self.branch), request: nil), [])
        // Off the project document the cards read, in each of the three places that still name it
        // (Done when, the grouped findings, the Why-not-done card).
        XCTAssertEqual(card.components(separatedBy: "const main = mainBranchName(project.integration?.upstreamRef);").count, 4)
    }

    // MARK: Copy as Markdown

    func testCopyAsMarkdownSaysItAsTheWebDoes() throws {
        let web = try web(Self.shareControls)
        assertSays(web, "if (landing === 'LANDED') return t('projects.projectCopyOnMain', { main });", in: Self.shareControls)
        assertSays(web, "if (landing === 'ON_INTEGRATION_LINE') return t('projects.projectCopyOnBranch', { main });",
                   in: Self.shareControls)
        assertSays(web, "return landing === 'UNKNOWN' ? t('projects.projectCopyNoReceipt') : landing;", in: Self.shareControls)
        assertSays(web, "const main = mainBranchName(project.integration?.upstreamRef);", in: Self.shareControls)
        assertSays(web, "landingWords(criterion.landing, main, t)", in: Self.shareControls)
        XCTAssertEqual(ShareMarkdown.landingWords("LANDED", main: Self.branch), "on \(Self.branch)")
        XCTAssertEqual(ShareMarkdown.landingWords("ON_INTEGRATION_LINE", main: Self.branch),
                       "on the project branch · not on \(Self.branch) yet")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ShareMarkdown.landingWords("LANDED", main: Self.branch, l10n: zh), "已在 \(Self.branch)")
        XCTAssertEqual(ShareMarkdown.landingWords("ON_INTEGRATION_LINE", main: Self.branch, l10n: zh),
                       "已在项目分支 · 尚未进入 \(Self.branch)")
    }

    // MARK: the rows that ask for a merge

    /// The projects list's chip and a session row's word for a merge approval, each of the main
    /// branch its own read carries (`GET /projects`'s row, `ownerItems[].mainBranch`).
    func testTheMergeApprovalSaysItAsTheWebDoes() throws {
        let attention = try web(Self.attention)
        let approval = ProjectListOwnerItem(kind: .promotionApproval, count: 1, oldestWaitingSince: "")
        let chip = try XCTUnwrap(ProjectAttention.ownerItemSays(approval, main: Self.branch))
        assertSays(attention, "PROMOTION_APPROVAL: (_item, main, t) => t('projects.projectNeedsMergeApproval', { main }),",
                   in: Self.attention)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.projectNeedsMergeApproval, ["main": .text(Self.branch)]), chip)
        assertSays(attention, "const says = OWNER_ITEM_SAYS[item.kind](item, mainBranchName(project.mainBranch), t);",
                   in: Self.attention)

        let console = try web(Self.console)
        let word = try XCTUnwrap(NeedsYouLogic.kindWord(.promotionApproval, main: Self.branch))
        assertSays(console, "PROMOTION_APPROVAL: t('sessions.lineApproveMerge', { branch: main }),", in: Self.console)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.lineApproveMerge, ["branch": .text(Self.branch)]), word)
        // The row's lookup, as the FALLBACK arm of the browser's ternary now that an escalated item
        // takes the arm above it (T9's `need`, `OwnerItemCardsTests` holds the two constants).
        assertSays(console, "const kindWord = ownerItemWords(mainBranchName(item?.mainBranch), t)[item?.kind];",
                   in: Self.console)
        assertSays(console, "? `${kindWord}${OWNER_ITEM_NEED_SEPARATOR}${item.need}`",
                   in: Self.console)
        // …and this end says the same sentence for the same row: the word, then the reason.
        XCTAssertEqual(NeedsYouLogic.oldestItemWord([SessionOwnerItem(
            itemId: "i", kind: .escalated, title: "t", since: "2026-09-13T10:00:00Z",
            need: "the check failed")]),
                       NeedsYouLogic.kindWord(.escalated)!
                       + NeedsYouLogic.needSeparator + "the check failed")
    }

    // MARK: the sessions page

    /// The session list's project landing line names the sidebar row's main branch, and the start
    /// row's suggestion the one the start card opens with.
    func testTheSessionsPageSaysItAsTheWebDoes() throws {
        let web = try web(Self.sessionProjects)
        for call in ["const word = landingJobWord(job.kind, main, t);", "landingPhaseWord(job.phase, main, t)",
                     "if (kind === 'LAND_PROMOTION') return t('sessions.projectMergeTo', { branch });",
                     "if (phase === 'MAIN_SYNC') return t('sessions.projectPhaseSyncing', { branch });",
                     "const main = mainBranchName(summary?.mainBranch);",
                     "sessionProjectLandingLine(summary?.integration, opts.now ?? Date.now(), main, t);"] {
            assertSays(web, call, in: Self.sessionProjects)
        }
        let console = try self.web(Self.console)
        assertSays(console, "copy.startSuggestion(settings, startMainBranch(settings.upstreamRef, standing), standing?.folderNotGit)",
                   in: Self.console)
        let settings = ProjectStartSettings(line: .main, automatic: false, maxConcurrentTasks: 1)
        XCTAssertEqual(SessionProjectCopy.startSuggestion(settings, main: Self.branch),
                       "\(RunSettings.lineMain(Self.branch)) · 1 at a time")
    }
}
