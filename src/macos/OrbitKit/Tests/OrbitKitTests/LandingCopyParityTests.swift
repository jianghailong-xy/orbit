import Foundation
import XCTest
@testable import OrbitKit

/// A landing's words in the Landings window, the Landings row's and window's own, the entrances', the
/// X-E5 card's and the task page's Landing section, looked up one by one in the web source they were ported from. The web
/// names a catalog key for each; OrbitKit reads the same key, so both clients say the same sentence in
/// English and in Chinese. A missing counterpart is a FAILURE, never an `XCTSkip`.
final class LandingCopyParityTests: XCTestCase {
    private static let landingPage = "src/web/src/lib/landingSession.ts"
    private static let sessionProjects = "src/web/src/lib/sessionProjects.ts"
    private static let panorama = "src/web/src/components/ProjectPanoramaHeader.tsx"
    private static let progressStatus = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let landTaskStatus = "src/web/src/components/LandTaskStatus.tsx"
    private static let deliveryCard = "src/web/src/components/OpenItemDeliveryCard.tsx"
    private static let projectMerge = "src/web/src/lib/projectMerge.ts"
    private static let landingPolicy = "src/web/src/lib/landingPolicy.ts"
    private static let landingCheck = "src/web/src/lib/landingCheck.ts"
    private static let projectStart = "src/web/src/lib/projectStart.ts"
    private static let sharedProgress = "src/shared/src/project-progress.ts"

    private static let en = OrbitL10n(.en)
    private static let zh = OrbitL10n(.zhHans)

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native landing page is one half of a "
                + "pair; if the web half moved, move this check with it rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String,
                            line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// The text of `web` from `start` up to `end`: one copy table, so a name two tables share is read
    /// from the right one.
    private func block(_ web: String, from start: String, to end: String, in file: String,
                       line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(web.range(of: start), "\(file) no longer has \(start)", line: line)
        let upper = try XCTUnwrap(web.range(of: end, range: lower.upperBound..<web.endIndex),
                                  "\(file) no longer has \(end) after \(start)", line: line)
        return String(web[lower.lowerBound..<upper.lowerBound])
    }

    /// The catalog key a web table entry `NAME: t('namespace.key')` reads.
    private func webKey(_ name: String, in table: String, file: String, line: UInt = #line) -> String? {
        let pattern = "\\b\(name): t\\('([a-z]+\\.[A-Za-z0-9]+)'"
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: table, range: NSRange(table.startIndex..., in: table)),
              let range = Range(match.range(at: 1), in: table) else {
            XCTFail("\(file) no longer reads \(name) from a catalog key", line: line)
            return nil
        }
        return String(table[range])
    }

    /// Each web entry's key renders the native word, in English and in Chinese.
    private func assertSameKeys(_ pairs: [(String, (OrbitL10n) -> String)], in table: String, file: String,
                                line: UInt = #line) {
        for (name, word) in pairs {
            guard let key = webKey(name, in: table, file: file, line: line) else { continue }
            for l10n in [Self.en, Self.zh] {
                XCTAssertEqual(word(l10n), l10n.t(key), "\(name) (\(key)) in \(l10n.language.rawValue)", line: line)
            }
        }
    }

    /// The web reads `key`, and the native word is that key's sentence in both languages.
    private func assertKey(_ key: String, in web: String, file: String, _ word: (OrbitL10n) -> String,
                           line: UInt = #line) {
        assertSays(web, "'\(key)'", in: file, line: line)
        for l10n in [Self.en, Self.zh] {
            XCTAssertEqual(word(l10n), l10n.t(key), "\(key) in \(l10n.language.rawValue)", line: line)
        }
    }

    /// The owner card's landing doors — their labels, consequences and J12's push half.
    func testTheOwnerCardsLandingDoorsAreTheWebsOwn() throws {
        let web = try source(Self.progressStatus)
        assertSays(web, "ABANDON: 'projects.projectActionAbandon',", in: Self.progressStatus)
        XCTAssertEqual(ExceptionCards.abandon, Self.en.t(OrbitL10n.Projects.projectActionAbandon))
        let consequenceTable = try block(web, from: "const ACTION_CONSEQUENCE_KEYS = {", to: "} as const",
                                         in: Self.progressStatus)
        let consequenceKeys = consequenceTable.components(separatedBy: "'projects.").dropFirst()
            .compactMap { $0.split(separator: "'").first.map { "projects.\($0)" } }
        let consequences = Set(consequenceKeys.map { Self.en.t($0) })
        for (action, consequence) in ExceptionCards.actionConsequences where action != .openLanding {
            // The map's one-line consequences, each the browser's own sentence.
            XCTAssertTrue(consequences.contains(consequence), "\(Self.progressStatus) no longer says \(consequence)")
        }
        assertSays(web, "export const ABANDON_MAY_HAVE_PUSHED = englishT('projects.projectWhyAbandonMayHavePushed');",
                   in: Self.progressStatus)
        XCTAssertEqual(ExceptionCards.abandonMayHavePushed, Self.en.t(OrbitL10n.Projects.projectWhyAbandonMayHavePushed))
        assertSays(web, "export const ABANDON_FAILED = englishT('projects.projectAbandonFailed');",
                   in: Self.progressStatus)
        XCTAssertEqual(ExceptionCards.abandonFailed, Self.en.t(OrbitL10n.Projects.projectAbandonFailed))
        // §4.6 X-E5: escalated at birth, its heading counts the claim's silence.
        assertSays(web, "t('projects.projectYoursNoReport')", in: Self.progressStatus)
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectYoursNoReport), "Now yours — no report from the runner")
        assertSays(web, "t('projects.projectYoursNoReportFor', { count: String(silent) })", in: Self.progressStatus)
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectYoursNoReportFor, ["count": .text("12")]),
                       "Now yours — no report from the runner for 12m")
        assertSays(web, "t('projects.projectOwnerYou', { waited })", in: Self.progressStatus)
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectOwnerYou, ["waited": .text("3h")]), "Owner: you · 3h")
    }

    /// The task page's Landing section: the badge words, `generation N`, `stopped while …`, and the
    /// six fact rows — the web's keys, in both languages.
    func testTheTaskPagesLandingWordsAreTheWebsOwn() throws {
        let web = try source(Self.landTaskStatus)
        for (state, key) in TaskLandingCopy.labelKeys {
            assertSays(web, "\(state): '\(key)',", in: Self.landTaskStatus)
            XCTAssertEqual(TaskLandingCopy.Words(Self.zh).label(state), Self.zh.t(key))
        }
        XCTAssertEqual(TaskLandingCopy.labels["QUEUED"], "Waiting to land")
        XCTAssertEqual(TaskLandingCopy.labels["CHECK_FAILED"], "Landing checks failed")
        XCTAssertNotEqual(TaskLandingCopy.Words(Self.zh).label("QUEUED"), TaskLandingCopy.labels["QUEUED"])

        assertSays(web, "t('projects.landingTaskGeneration', { number: String(job.generation) })", in: Self.landTaskStatus)
        assertSays(web, "t('projects.landingTaskStoppedWhile', { step })", in: Self.landTaskStatus)
        assertSays(web, "t('projects.landingTaskStatus', {", in: Self.landTaskStatus)
        assertSays(web, "t('projects.landingTaskOn', { main })", in: Self.landTaskStatus)
        XCTAssertEqual(TaskLandingCopy.generation("3"), "generation 3")
        XCTAssertEqual(TaskLandingCopy.stoppedWhile("checking"), "stopped while checking")
        XCTAssertEqual(TaskLandingCopy.taskStatus("DONE"), "Task DONE")
        XCTAssertEqual(TaskLandingCopy.on("main"), "On main")
        let zh = TaskLandingCopy.Words(Self.zh)
        XCTAssertEqual(zh.generation("3"), Self.zh.t(OrbitL10n.Projects.landingTaskGeneration, ["number": .text("3")]))
        XCTAssertEqual(zh.stoppedWhile("x"), Self.zh.t(OrbitL10n.Projects.landingTaskStoppedWhile, ["step": .text("x")]))
        XCTAssertEqual(zh.taskStatus("DONE"), Self.zh.t(OrbitL10n.Projects.landingTaskStatus, ["status": .text("DONE")]))
        XCTAssertEqual(zh.on("main"), Self.zh.t(OrbitL10n.Projects.landingTaskOn, ["main": .text("main")]))
        XCTAssertNotEqual(zh.generation("3"), TaskLandingCopy.generation("3"))

        assertKey(OrbitL10n.Projects.landingTaskNotQueued, in: web, file: Self.landTaskStatus) {
            TaskLandingCopy.Words($0).waitingNotQueued
        }
        XCTAssertEqual(TaskLandingCopy.waitingNotQueued, "Waiting to land: the landing has not been queued yet")
        assertKey(OrbitL10n.Projects.landingTaskReceiptProject, in: web, file: Self.landTaskStatus) {
            TaskLandingCopy.Words($0).receiptOnBranch
        }
        let facts: [(String, (OrbitL10n) -> String)] = [
            (OrbitL10n.Projects.landingTaskTarget, { TaskLandingCopy.Words($0).targetLabel }),
            (OrbitL10n.Projects.landingTaskQueueWait, { TaskLandingCopy.Words($0).queueWaitLabel }),
            (OrbitL10n.Projects.landingTaskQueuedAt, { TaskLandingCopy.Words($0).queuedLabel }),
            (OrbitL10n.Projects.landingTaskStartedAt, { TaskLandingCopy.Words($0).startedLabel }),
            (OrbitL10n.Projects.landingTaskHeartbeat, { TaskLandingCopy.Words($0).heartbeatLabel }),
            (OrbitL10n.Projects.landingTaskFinishedAt, { TaskLandingCopy.Words($0).finishedLabel }),
        ]
        for (key, word) in facts {
            assertSays(web, "<dt>{t('\(key)')}</dt>", in: Self.landTaskStatus)
            for l10n in [Self.en, Self.zh] { XCTAssertEqual(word(l10n), l10n.t(key)) }
        }
        assertSays(web, "data-liveness=\"LEGACY\"", in: Self.landTaskStatus)
        assertKey(OrbitL10n.Projects.landingPageBetweenSteps, in: web, file: Self.landTaskStatus) {
            TaskLandingCopy.Words($0).reportsOnlyBetweenSteps
        }
        let panorama = try source(Self.panorama)
        assertSays(panorama, "REPORTS_ONLY_BETWEEN_STEPS", in: Self.panorama)
        XCTAssertEqual(TaskLandingCopy.reportsOnlyBetweenSteps, ProjectPage.landingReportsOnlyBetweenSteps)
    }

    /// The X-E5 card's three lease rows and footer, and the merge card's cancelling words.
    func testTheXE5LeaseRowsAndTheCancellingWordsAreTheWebsOwn() throws {
        let web = try source(Self.progressStatus)
        for (key, label) in [(OrbitL10n.Projects.projectFactLanding, ExceptionCards.landingFactLabel),
                             (OrbitL10n.Projects.projectFactRunner, ExceptionCards.runnerFactLabel),
                             (OrbitL10n.Projects.projectFactStep, ExceptionCards.stepFactLabel)] {
            assertSays(web, "<FactRow label={t('\(key)')}>", in: Self.progressStatus)
            XCTAssertEqual(label, Self.en.t(key))
        }
        assertSays(web, "const generation = lease.generation != null ? t('projects.projectLeaseGeneration', "
                   + "{ generation: String(lease.generation) }) : null;", in: Self.progressStatus)
        assertSays(web, "reported ? t('projects.projectLeaseLastReport', { time: reported }) : null",
                   in: Self.progressStatus)
        assertSays(web, "expired ? t('projects.projectLeaseExpired', { time: expired }) : null",
                   in: Self.progressStatus)
        assertSays(web, "lease.runner ?? t('projects.projectLeaseTheRunner')", in: Self.progressStatus)
        assertSays(web, "lease.claimGeneration != null ? t('projects.projectLivenessClaim', "
                   + "{ claim: String(lease.claimGeneration) }) : null", in: Self.progressStatus)
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectLeaseGeneration, ["generation": .text("2")]), "generation 2")
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectLeaseLastReport, ["time": .text("4m ago")]), "last report 4m ago")
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectLeaseExpired, ["time": .text("1m ago")]), "lease expired 1m ago")
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectLeaseTheRunner), "The runner")
        XCTAssertEqual(Self.en.t(OrbitL10n.Projects.projectLivenessClaim, ["claim": .text("3")]), "claim 3")
        // The round's M is the job kind's (§7.2 V6), never the lease's `checkCount`.
        assertSays(web, "const round = lease.round != null ? landingRoundClause(lease.round, lease.jobKind, t) : null;",
                   in: Self.progressStatus)
        // The item is escalated at birth: the footer says the wait alone.
        assertSays(web, "return row.assignee === 'OWNER' ? t('projects.projectOwnerYou', { waited })",
                   in: Self.progressStatus)
        // The hand-close door is the same kind's (web `HAND_CLOSABLE_KINDS`).
        assertSays(web, "'LANDING_LEASE_EXPIRED',", in: Self.progressStatus)

        let merge = try source(Self.projectMerge)
        for (name, word) in [("CANCELLING_THE_MERGE", PromotionCards.cancellingTheMerge),
                             ("TOO_LATE_TO_CANCEL", PromotionCards.tooLateToCancel),
                             ("CANCEL_STOPS_SOON", PromotionCards.cancelStopsSoon),
                             ("CANCEL_MAY_STILL_MERGE", PromotionCards.cancelMayStillMerge),
                             ("CANCEL_REQUESTED", PromotionCards.cancelRequestedLabel),
                             ("STOP_REQUESTED", PromotionCards.stopRequestedClause),
                             ("RERUN_THE_CHECK", PromotionCards.rerunTheCheck),
                             ("ABANDON", PromotionCards.abandon)] {
            guard let key = webKey(name, in: merge, file: Self.projectMerge) else { continue }
            XCTAssertEqual(word, Self.en.t(key), "\(name) (\(key))")
        }
        // The re-run's reason is written to the server, so it stays one English sentence at both ends.
        assertSays(merge, "export const RERUN_CHECK_REASON = '\(PromotionCards.rerunCheckReason)';", in: Self.projectMerge)
    }

    /// "round N of M": M is the most rounds one claim of the job's kind can run (§7.2 V6), the same
    /// number on both ends, and only a task's landing names it.
    func testTheRoundsPerClaimAreTheWebsOwn() throws {
        let shared = try source(Self.sharedProgress)
        assertSays(shared, "export const LAND_TASK_ROUNDS_PER_CLAIM = \(ProjectPage.landTaskRoundsPerClaim);",
                   in: Self.sharedProgress)
        XCTAssertEqual(ProjectPage.landTaskRoundsPerClaim, 3)
        let panorama = try source(Self.panorama)
        assertSays(panorama, "? t('projects.projectLivenessRoundOf', { round: String(round), "
                   + "total: String(LAND_TASK_ROUNDS_PER_CLAIM) }) : t('projects.projectLivenessRound', "
                   + "{ round: String(round) });", in: Self.panorama)
        XCTAssertEqual(ProjectPage.landingRoundClause(2, kind: "LAND_TASK"), "round 2 of 3")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: "CHECK_PROMOTION"), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: "LAND_PROMOTION"), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: nil), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: ""), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(2, kind: "LAND_TASK", l10n: Self.zh),
                       Self.zh.t(OrbitL10n.Projects.projectLivenessRoundOf, ["round": .number(2), "total": .number(3)]))
    }

    /// The task page's cadence: 4 s running, 15 s queued.
    func testTheTaskLandingCadenceMatchesTheWeb() {
        let running = TaskIntegrationView(state: "RUNNING", landTask: LandTaskIntegrationView(
            jobId: "j", state: "RUNNING", targetRef: "r"))
        XCTAssertEqual(TaskLandingCopy.refetchInterval(running), 4)
        let queued = TaskIntegrationView(state: "QUEUED")
        XCTAssertEqual(TaskLandingCopy.refetchInterval(queued), 15)
        XCTAssertNil(TaskLandingCopy.refetchInterval(TaskIntegrationView(state: "ON_UPSTREAM")))
    }

    // MARK: - Agent-First Landing 3-Client Copy Parity (§11.1–11.4, §12 Phase 3)

    /// Settings → `LANDING`: every word read from the key `src/web/src/lib/landingPolicy.ts` names.
    func testAgentFirstLandingSettingsCopyReadsTheWebsKeys() throws {
        let web = try source(Self.landingPolicy)
        let table = try block(web, from: "export function landingPolicySettingsCopy(",
                              to: "export const LANDING_POLICY_SETTINGS_COPY", in: Self.landingPolicy)
        typealias W = LandingSettingsCopy.Words
        assertSameKeys([
            ("SECTION", { W($0).sectionTitle }),
            ("TARGET", { W($0).target }),
            ("TARGET_HINT", { W($0).targetHint }),
            ("TRANSPORT_DIRECT_PR", { W($0).transportDirectOrPr }),
            ("TRANSPORT_GITHUB_PR", { W($0).transportGithubPr }),
            ("TRANSPORT_PUSH_AS_ME", { W($0).transportPushAsMe }),
            ("AUTHORITY_AUTOMATIC", { W($0).authorityAutomatic }),
            ("AUTHORITY_ASK_OWNER", { W($0).authorityAskMe }),
            ("AUTHORITY_AUTOMATIC_HINT", { W($0).authorityAutomaticHint }),
            ("AUTHORITY_ASK_OWNER_HINT", { W($0).authorityAskMeHint }),
            ("POLICY_LABEL", { W($0).landingPolicy }),
            ("YOUR_POLICY", { W($0).yourPolicyBadge }),
            ("CONFIRMED_AT_START", { W($0).confirmedAtStart }),
            ("UNCONFIRMED_DRAFT", { W($0).draftPolicyBadge }),
            ("EDIT_POLICY", { W($0).editPolicy }),
            ("DONE_EDITING", { W($0).doneEditing }),
            ("POLICY_PLACEHOLDER", { W($0).policyPlaceholder }),
            ("POLICY_HINT", { W($0).policyWikiHint }),
            ("HARD_GUARDRAILS", { W($0).hardGuardrails }),
            ("HARD_GUARDRAILS_HINT", { W($0).hardGuardrailsHint }),
            ("HARD_GUARDRAILS_NONE", { W($0).hardGuardrailsNone }),
            ("GUARDRAIL_REQUIRE_PR", { W($0).requireGithubPr }),
            ("GUARDRAIL_ADD_COMMAND", { W($0).addShellGuardrail }),
            ("GUARDRAIL_NAME_PLACEHOLDER", { W($0).guardrailNamePlaceholder }),
            ("GUARDRAIL_COMMAND_PLACEHOLDER", { W($0).guardrailCommandPlaceholder }),
            ("GUARDRAIL_REMOVE", { W($0).removeGuardrail }),
            ("LEGACY_MERGE_CHECK_NOTE", { W($0).legacyGuardrailNote }),
        ], in: table, file: Self.landingPolicy)
        assertSays(table, "INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingIntoBranch', { branch }),",
                   in: Self.landingPolicy)
        XCTAssertEqual(LandingSettingsCopy.intoTarget("main"), "Into main")
        XCTAssertEqual(W(Self.zh).intoTarget("main"), Self.zh.t(OrbitL10n.Projects.landingIntoBranch, ["branch": .text("main")]))
        assertSays(table, "HARD_GUARDRAILS_COUNT: (count: number): string => t('projects.landingSettingsHardGuardrailsCount', { count }),",
                   in: Self.landingPolicy)
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(0), "None")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(1), "1 guardrail")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(3), "3 guardrails")
        XCTAssertEqual(W(Self.zh).hardGuardrailsCount(3),
                       Self.zh.t(OrbitL10n.Projects.landingSettingsHardGuardrailsCount, ["count": .number(3)]))
        XCTAssertNotEqual(W(Self.zh).sectionTitle, LandingSettingsCopy.sectionTitle)
    }

    /// Start Card Landing Policy & `LANDING_POLICY_CHANGE` owner request copy, key by key.
    func testAgentFirstStartCardAndPolicyChangeCopyReadsTheWebsKeys() throws {
        let web = try source(Self.landingPolicy)
        let start = try block(web, from: "export function startLandingPolicyCopy(",
                              to: "export const START_LANDING_POLICY_COPY", in: Self.landingPolicy)
        typealias S = StartPolicyCopy.Words
        assertSameKeys([
            ("COMES_TO_YOU_POLICY", { S($0).comesToYouBody }),
            ("LANDS_INTO", { S($0).landsInto }),
            ("AUTHORITY_AUTOMATIC_VALUE", { S($0).automaticWhenPolicyPasses }),
            ("AUTHORITY_ASK_OWNER_VALUE", { S($0).askMeBeforeMerging }),
            ("LANDING_POLICY", { S($0).landingPolicy }),
            ("POLICY_PROPOSED", { S($0).proposed }),
            ("POLICY_CUSTOM", { S($0).custom }),
            ("POLICY_NONE", { S($0).none }),
            ("POLICY_EDITOR_HINT", { S($0).proposedHint }),
            ("POLICY_PLACEHOLDER", { S($0).policyPlaceholder }),
            ("SEALS_LANDING_POLICY", { S($0).sealsLandingPolicy }),
        ], in: start, file: Self.landingPolicy)
        XCTAssertEqual(StartPolicyCopy.intoTarget("release"), "Into release")
        assertSays(start, "GROUNDED_IN_WIKI: (count: number): string => t('projects.landingStartGroundedInWiki', { count }),",
                   in: Self.landingPolicy)
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(1), "Grounded in 1 verified Repo Wiki guide")
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(4), "Grounded in 4 verified Repo Wiki guides")
        XCTAssertEqual(S(Self.zh).groundedInWiki(4),
                       Self.zh.t(OrbitL10n.Projects.landingStartGroundedInWiki, ["count": .number(4)]))

        let change = try block(web, from: "export function landingPolicyChangeCopy(",
                               to: "export const LANDING_POLICY_CHANGE_COPY", in: Self.landingPolicy)
        typealias C = LandingPolicyChangeCopy.Words
        assertSameKeys([
            ("TAG", { C($0).tag }),
            ("PRIMARY", { C($0).apply }),
            ("DECLINE", { C($0).decline }),
            ("KEEP", { C($0).keep }),
            ("CHAT", { C($0).chat }),
            ("DECLINE_PLACEHOLDER", { C($0).declinePlaceholder }),
            ("PROPOSED_POLICY", { C($0).proposedPolicy }),
            ("VIEW_CHANGES", { C($0).viewChanges }),
            ("VIEW_PROPOSED", { C($0).viewProposed }),
            ("VIEW_PREVIOUS", { C($0).viewPrevious }),
            ("TEXT_UNCHANGED", { C($0).textUnchanged }),
            ("REASON_LEAD", { C($0).reasonLead }),
            ("PROPOSED_AUTHORITY", { C($0).proposedAuthority }),
            ("PROPOSED_GUARDRAILS", { C($0).proposedGuardrails }),
            ("NO_PREVIOUS_POLICY", { C($0).noPreviousPolicy }),
            ("FOOT", { C($0).foot }),
            ("STALE", { C($0).stale }),
            ("APPLIED", { C($0).applied }),
            ("DECLINED", { C($0).declined }),
            ("SHOW_MORE", { C($0).showMore }),
            ("SHOW_LESS", { C($0).showLess }),
        ], in: change, file: Self.landingPolicy)
        XCTAssertEqual(LandingPolicyChangeCopy.Words(Self.en).reasonQuote("keep it green"),
                       "\(LandingPolicyChangeCopy.reasonLead): “keep it green”")
    }

    /// Inline Coordinator Chat Landing Card & Landings Window Receipts, key by key.
    func testAgentFirstInlineLandingAndReceiptCopyReadsTheWebsKeys() throws {
        let web = try source(Self.landingPolicy)
        let table = try block(web, from: "export function inlineLandingCopy(",
                              to: "export const INLINE_LANDING_COPY", in: Self.landingPolicy)
        assertSays(table, "TOOL_LABEL: '\(InlineLandingCopy.landingSubmitTitle)',", in: Self.landingPolicy)
        typealias I = InlineLandingCopy.Words
        assertSameKeys([
            ("EXPAND", { I($0).expand }),
            ("COLLAPSE", { I($0).collapse }),
            ("TRANSCRIPT", { I($0).transcriptLink }),
            ("LOG", { I($0).logLink }),
            ("WATCH", { I($0).watchLink }),
            ("REPORT", { I($0).reportLink }),
            ("NOTES", { I($0).notesLink }),
            ("SCREENSHOT", { I($0).screenshotLink }),
            ("PR", { I($0).prLink }),
            ("VIEW_DIFF", { I($0).viewDiff }),
            ("OPEN_TASK_SESSION", { I($0).openTaskSession }),
            ("CANCEL", { I($0).cancel }),
            ("CANCEL_LANDING", { I($0).cancelLanding }),
            ("NOT_NOW", { I($0).notNow }),
            ("LANDING_BLOCKED", { I($0).landingBlocked }),
            ("LANDING_BLOCKED_AGENT", { I($0).landingBlockedAgent }),
            ("LANDING_BLOCKED_SHELL", { I($0).landingBlockedShell }),
            ("LANDING_BLOCKED_CONFLICT", { I($0).landingBlockedConflict }),
            ("AWAITING_APPROVAL", { I($0).awaitingYourApproval }),
            ("GATE_PASSED", { I($0).gatePassed }),
            ("HIGH_RISK_DIFF", { I($0).highRiskDiff }),
            ("WIKI_TRAP_MATCHED", { I($0).wikiTrapMatched }),
            ("FIXING_IN_AUTHOR", { I($0).fixingInAuthorSession }),
            ("POLICY_AGENT_INDEPENDENT", { I($0).policyAgentIndependentGate }),
            ("POLICY_AGENT_TURN1", { I($0).policyAgentTurn1Plan }),
            ("POLICY_AGENT_TURN2", { I($0).policyAgentTurn2SignOff }),
            ("POLICY_AGENT_ESCALATED", { I($0).policyAgentEscalatedDepth }),
            ("INTENTIONALLY_SKIPPED", { I($0).intentionallySkippedHeader }),
            ("SMART_CATCH_UP", { I($0).smartCatchUpTitle }),
            ("LIVENESS_HEALTHY_FULL", { I($0).livenessHealthyReceipt }),
            ("LIVENESS_HEALTHY", { I($0).livenessHealthy }),
            ("QUIET_BADGE", { I($0).badgeQuiet }),
            ("SHELL_BADGE", { I($0).badgeShell }),
            ("AGENT_BADGE", { I($0).badgeAgent }),
            ("GITHUB_BADGE", { I($0).badgeGithub }),
            ("REUSED_BADGE", { I($0).badgeReused }),
            ("FAST_CARRIED_BADGE", { I($0).fastCarriedBadge }),
            ("QUEUED_TO_LAND", { I($0).queuedToLand }),
            ("FAST_CARRIED_RATIONALE", { I($0).fastCarriedRationale }),
            ("VERIFIER_LIVE", { I($0).readOnlyVerifierLive }),
            ("PREPARE", { I($0).stagePrepare }),
            ("PLAN", { I($0).stagePlan }),
            ("VERIFY", { I($0).stageVerify }),
            ("JUDGE", { I($0).stageJudge }),
            ("LAND", { I($0).stageLand }),
            ("APPROVE", { I($0).stageApprove }),
        ], in: table, file: Self.landingPolicy)
        // The templates: the same keys at both ends, the English unchanged, the Chinese the catalog's.
        for key in ["landingCardMergeInto", "landingCardLandingIntoBatched", "landingCardLandingInto",
                    "landingCardLandedIntoSha", "landingCardReadyToMerge", "landingCardReadyForApproval",
                    "landingCardQuietFor", "landingCardVerifiedTree", "landingCardVerifiedEqualsLanded",
                    "landingCardAllChecksVerified", "landingCardNothingPushed",
                    "landingCardQueuedToLandPriorityPos", "landingCardQueuedToLandPos",
                    "landingCardApprovedQueuedPos", "landingCardApprovedQueued",
                    "landingCardQueuedWaitingSubtitle", "landingCardApprovedQueuedSubtitle",
                    "landingCardQueuedPrioritySubtitle", "landingCardFastCarriedOntoRebased",
                    "landingCardFastCarriedOnto", "landingCardFastCarriedStepDetail",
                    "landingCardApprovalCarriedDigest", "landingCardApprovalCarried"] {
            assertSays(table, "'projects.\(key)'", in: Self.landingPolicy)
        }
        XCTAssertEqual(InlineLandingCopy.queuedToLandPos(2), "Queued to land (#2)")
        XCTAssertEqual(InlineLandingCopy.queuedToLandPos(1, priority: true), "Queued to land (#1 · priority)")
        XCTAssertEqual(InlineLandingCopy.approvedQueuedPos(3), "Approved · Queued (#3)")
        XCTAssertEqual(InlineLandingCopy.fastCarriedOnto("main", fromBase7: "1111111", toBase7: "2222222"),
                       "Fast-carried onto main · rebased 1111111 → 2222222")
        XCTAssertEqual(InlineLandingCopy.fastCarriedStepDetail("1111111"), "Carried from verified receipt on 1111111")
        XCTAssertEqual(InlineLandingCopy.approvalCarried("abcdef12"), "Owner approval carried · patch unchanged (abcdef12)")
        let zhQueue = I(Self.zh)
        XCTAssertEqual(zhQueue.queuedToLandPos(2),
                       Self.zh.t(OrbitL10n.Projects.landingCardQueuedToLandPos, ["position": .number(2)]))
        XCTAssertEqual(zhQueue.queuedToLandPos(1, priority: true),
                       Self.zh.t(OrbitL10n.Projects.landingCardQueuedToLandPriorityPos, ["position": .number(1)]))
        XCTAssertEqual(zhQueue.approvedQueuedPos(3),
                       Self.zh.t(OrbitL10n.Projects.landingCardApprovedQueuedPos, ["position": .number(3)]))
        XCTAssertEqual(zhQueue.fastCarriedOnto("main", fromBase7: "1111111", toBase7: "2222222"),
                       Self.zh.t(OrbitL10n.Projects.landingCardFastCarriedOntoRebased,
                                 ["branch": .text("main"), "from": .text("1111111"), "to": .text("2222222")]))
        XCTAssertEqual(zhQueue.fastCarriedStepDetail("1111111"),
                       Self.zh.t(OrbitL10n.Projects.landingCardFastCarriedStepDetail, ["sha": .text("1111111")]))
        XCTAssertEqual(zhQueue.approvalCarried("abcdef12"),
                       Self.zh.t(OrbitL10n.Projects.landingCardApprovalCarriedDigest, ["digest": .text("abcdef12")]))
        XCTAssertEqual(InlineLandingCopy.mergeInto("main"), "Merge into main")
        XCTAssertEqual(InlineLandingCopy.landingIntoTitle("main", taskCount: 3, batched: true), "Landing into main · 3 tasks batched")
        XCTAssertEqual(InlineLandingCopy.landingIntoTitle("main", taskCount: 1, batched: false), "Landing into main · 1 task")
        XCTAssertEqual(InlineLandingCopy.landedIntoTitle("main", sha: "8a4f2c1999", taskCount: 3), "Landed into main · 8a4f2c1 · 3 tasks")
        XCTAssertEqual(InlineLandingCopy.readyToMergeTitle("main", taskCount: 2), "Ready to merge into main · 2 tasks")
        XCTAssertEqual(InlineLandingCopy.readyForApprovalTitle("main"), "Ready for your approval · main")
        XCTAssertEqual(InlineLandingCopy.quietLabel(seconds: 900), "Quiet for 15m")
        XCTAssertEqual(InlineLandingCopy.verifiedTree("8a4f2c1999"), "verified tree 8a4f2c1")
        XCTAssertEqual(InlineLandingCopy.verifiedEqualsLanded("8a4f2c1999"), "verified tree 8a4f2c1 == landed tree 8a4f2c1")
        XCTAssertEqual(InlineLandingCopy.allChecksVerified(count: 3, treeSha: "8a4f2c1999"), "All 3 checks verified on tree 8a4f2c1")
        XCTAssertEqual(I(Self.en).nothingPushed("main"), "nothing pushed to main")
        let zh = I(Self.zh)
        XCTAssertEqual(zh.mergeInto("main"), Self.zh.t(OrbitL10n.Projects.landingCardMergeInto, ["branch": .text("main")]))
        XCTAssertEqual(zh.landingIntoTitle("main", taskCount: 3, batched: true),
                       Self.zh.t(OrbitL10n.Projects.landingCardLandingIntoBatched, ["branch": .text("main"), "count": .number(3)]))
        XCTAssertEqual(zh.landedIntoTitle("main", sha: "8a4f2c1999", taskCount: 3),
                       Self.zh.t(OrbitL10n.Projects.landingCardLandedIntoSha,
                                 ["branch": .text("main"), "sha": .text("8a4f2c1"), "count": .number(3)]))
        XCTAssertEqual(zh.quietLabel(seconds: 900), Self.zh.t(OrbitL10n.Projects.landingCardQuietFor, ["minutes": .number(15)]))
        XCTAssertEqual(zh.allChecksVerified(count: 3, treeSha: "8a4f2c1999"),
                       Self.zh.t(OrbitL10n.Projects.landingCardAllChecksVerified, ["count": .number(3), "sha": .text("8a4f2c1")]))
        XCTAssertEqual(zh.nothingPushed("main"), Self.zh.t(OrbitL10n.Projects.landingCardNothingPushed, ["branch": .text("main")]))
        XCTAssertNotEqual(zh.mergeInto("main"), InlineLandingCopy.mergeInto("main"))

        let compact = try block(web, from: "export function compactLandingCopy(",
                                to: "export const COMPACT_LANDING_COPY", in: Self.landingPolicy)
        assertSameKeys([("ANSWER", { CompactLandingCopy.Words($0).answer })], in: compact, file: Self.landingPolicy)
        assertSays(compact, "'projects.landingCompactQuietNoOutput'", in: Self.landingPolicy)
        XCTAssertEqual(CompactLandingCopy.quietNoOutput(seconds: 360), "Quiet · no output for 6m")
        XCTAssertEqual(CompactLandingCopy.Words(Self.zh).quietNoOutput(seconds: 360),
                       Self.zh.t(OrbitL10n.Projects.landingCompactQuietNoOutput, ["minutes": .number(6)]))
    }

    /// The NEEDS_OWNER review and decline words (board landing-card-needs-owner-native, frames C–G), key by key
    /// against web `ownerReviewLandingCopy`.
    func testOwnerReviewLandingCopyReadsTheWebsKeys() throws {
        let web = try source(Self.landingPolicy)
        let table = try block(web, from: "export function ownerReviewLandingCopy(",
                              to: "export const OWNER_REVIEW_LANDING_COPY", in: Self.landingPolicy)
        typealias R = OwnerReviewLandingCopy.Words
        typealias I = InlineLandingCopy.Words
        assertSameKeys([
            ("COORDINATOR_SORTING", { R($0).coordinatorSorting }),
            ("COORDINATOR_HANDLING", { R($0).coordinatorHandling }),
            ("WHY_IT_STOPPED", { R($0).whyItStopped }),
            ("COORDINATOR", { R($0).coordinator }),
            ("COORDINATOR_WORKING", { R($0).coordinatorWorking }),
            ("OPEN_CONVERSATION", { R($0).openConversation }),
            ("NOTHING_TO_DO_YET", { R($0).nothingToDoYet }),
            ("DECIDE_MYSELF", { R($0).decideMyself }),
            ("NEEDS_A_DECISION", { I($0).needsADecision }),
            ("WAITS_FOR_CHECK_ABOVE", { R($0).waitsForCheckAbove }),
            ("NO_RESULT", { I($0).noResult }),
            ("NO_RESULT_YET", { I($0).noResultYet }),
            ("NO_RESULT_COORDINATOR_HANDLES", { I($0).noResultCoordinatorHandles }),
            ("VERIFIER_NOTE", { I($0).verifierNote }),
            ("SHOW", { R($0).show }),
            ("HIDE", { R($0).hide }),
            ("REVIEWER_PLAN_AND_SIGN_OFF", { R($0).reviewerPlanAndSignOff }),
            ("NEEDS_YOU", { R($0).needsYou }),
            ("COORDINATOR_ASKS", { R($0).coordinatorAsks }),
            ("RECOMMENDED", { R($0).recommended }),
            ("ANSWER", { R($0).answer }),
            ("YOUR_ANSWER_STAGE", { R($0).yourAnswerStage }),
            ("YOUR_DECISION_STAGE", { R($0).yourDecisionStage }),
            ("UNTRUSTED_TITLE", { R($0).untrustedTitle }),
            ("UNTRUSTED_LEAD", { R($0).untrustedLead }),
            ("UNTRUSTED_TAIL", { R($0).untrustedTail }),
            ("DECLINE_ELLIPSIS", { R($0).declineEllipsis }),
            ("DECLINE_TITLE", { R($0).declineTitle }),
            ("DECLINE_NEEDS_CHANGES", { R($0).declineNeedsChanges }),
            ("DECLINE_NEEDS_CHANGES_HINT", { R($0).declineNeedsChangesHint }),
            ("DECLINE_DO_NOT_LAND", { R($0).declineDoNotLand }),
            ("DECLINE_DO_NOT_LAND_HINT", { R($0).declineDoNotLandHint }),
            ("DECLINE_NOTE", { R($0).declineNote }),
            ("DECLINE", { R($0).decline }),
            ("YOU_DECLINED", { R($0).youDeclined }),
            ("DECLINED", { R($0).declined }),
            ("COORDINATOR_STOPPED", { R($0).coordinatorStopped }),
            ("COORDINATOR_STOPPED_TAIL", { R($0).coordinatorStoppedTail }),
            ("COORDINATOR_REVISING", { R($0).coordinatorRevising }),
            ("COORDINATOR_REVISING_TAIL", { R($0).coordinatorRevisingTail }),
            ("NEW_LANDING", { R($0).newLanding }),
            ("COORDINATOR_NOTIFIED", { R($0).coordinatorNotified }),
            ("COORDINATOR_NOTIFIED_TAIL", { R($0).coordinatorNotifiedTail }),
            ("SHOW_CHECKS", { R($0).showChecks }),
            ("HIDE_CHECKS", { R($0).hideChecks }),
            // docs/landing-agent-first-design.md §3.4: the Agent First owner frames.
            ("WHAT_CHANGES_FOR_YOU", { R($0).whatChangesForYou }),
            ("ON_MAIN_BADGE", { R($0).onMainBadge }),
            ("ALREADY_FAILING_ON_MAIN", { R($0).alreadyFailingOnMain }),
            ("CANT_MERGE_YET", { R($0).cantMergeYet }),
            ("DIDNT_RUN", { R($0).didntRun }),
            ("DIDNT_RUN_YET", { R($0).didntRunYet }),
            ("LET_AGENTS_CONTINUE", { R($0).letAgentsContinue }),
            ("AGENTS_FIXING_TITLE", { R($0).agentsFixingTitle }),
            ("AGENTS_FIXING", { R($0).agentsFixing }),
            ("AGENTS", { R($0).agents }),
            ("NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU", { R($0).nothingForYouNotInNeedsYou }),
            ("APPROVED", { R($0).approved }),
            ("APPROVED_WAITS_FOR_LINE", { R($0).approvedWaitsForLine }),
            ("MOVED_ON", { R($0).movedOn }),
            ("MOVED_ON_LINE", { R($0).movedOnLine }),
            ("NEWER_LANDING", { R($0).newerLanding }),
            ("REPLACED_BY_REVIEWER", { R($0).replacedByReviewer }),
        ], in: table, file: Self.landingPolicy)
        for key in ["landingReviewShellChecksPassed", "landingReviewOneQuestionBeforeLanding", "landingReviewAppliesToTree",
                    "landingReviewDeclineLead", "landingReviewTreeNothingPushed", "landingReviewFailsSameOnMainShaDetail",
                    "landingReviewFailsSameOnMain", "landingReviewCheckingMainExit", "landingReviewCheckingMain",
                    "landingReviewChecksDone", "landingReviewAlreadyOnMain", "landingReviewChecksDidntRun",
                    "landingReviewFixingStep", "landingReviewFixingChecks", "landingReviewStillToRun",
                    "landingReviewReplacedByStep"] {
            assertSays(table, "'projects.\(key)'", in: Self.landingPolicy)
        }
        XCTAssertEqual(OwnerReviewLandingCopy.shellChecksPassed(1), "1 shell check passed")
        XCTAssertEqual(OwnerReviewLandingCopy.shellChecksPassed(6), "6 shell checks passed")
        XCTAssertEqual(OwnerReviewLandingCopy.oneQuestionBeforeLanding("main"), "One question before landing into main")
        XCTAssertEqual(OwnerReviewLandingCopy.appliesToTree("01e76c4"), "Applies to tree 01e76c4 only")
        XCTAssertEqual(OwnerReviewLandingCopy.declineLead("main"), "Nothing is pushed to main. The coordinator is told your reason.")
        XCTAssertEqual(OwnerReviewLandingCopy.treeNothingPushed("01e76c4", "main"), "tree 01e76c4 · nothing pushed to main")
        // The Agent First templates, by their output (web `landingPolicy.parity.test.ts` and the Android port).
        XCTAssertEqual(OwnerReviewLandingCopy.failsSameOnMain("30a0a6c", "lint.ts:4 unused"),
                       "Fails the same way on main (30a0a6c): lint.ts:4 unused · not caused by this change")
        XCTAssertEqual(OwnerReviewLandingCopy.failsSameOnMain(nil, nil), "Fails the same way on main · not caused by this change")
        XCTAssertEqual(OwnerReviewLandingCopy.checkingMain(1), "Exit 1 on this tree · checking whether main fails the same way…")
        XCTAssertEqual(OwnerReviewLandingCopy.checkingMain(nil), "Failed on this tree · checking whether main fails the same way…")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDone(7, "4fa1906"), "7 checks done on tree 4fa1906")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDone(1, "4fa1906"), "1 check done on tree 4fa1906")
        XCTAssertEqual(OwnerReviewLandingCopy.alreadyOnMain(1), "1 already failing on main")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDidntRun(1), "1 check didn't run")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDidntRun(3), "3 checks didn't run")
        XCTAssertEqual(OwnerReviewLandingCopy.agentsFixingLine("Unit tests", 2),
                       "Fixing “Unit tests”, then submits a new landing · 2 checks still to run")
        XCTAssertEqual(OwnerReviewLandingCopy.agentsFixingLine(nil, 0), "Fixing the checks, then submits a new landing")
        XCTAssertEqual(OwnerReviewLandingCopy.replacedByStep("Unit tests (web)"), "Replaced by the reviewer with “Unit tests (web)”")
        let zh = R(Self.zh)
        let t = Self.zh
        XCTAssertEqual(zh.shellChecksPassed(6), t.t(OrbitL10n.Projects.landingReviewShellChecksPassed, ["count": .number(6)]))
        XCTAssertEqual(zh.treeNothingPushed("01e76c4", "main"),
                       t.t(OrbitL10n.Projects.landingReviewTreeNothingPushed, ["sha": .text("01e76c4"), "branch": .text("main")]))
        XCTAssertEqual(zh.failsSameOnMain("30a0a6c", "lint"),
                       t.t(OrbitL10n.Projects.landingReviewFailsSameOnMainShaDetail, ["sha": .text("30a0a6c"), "detail": .text("lint")]))
        XCTAssertEqual(zh.checkingMain(1), t.t(OrbitL10n.Projects.landingReviewCheckingMainExit, ["code": .number(1)]))
        XCTAssertEqual(zh.checksDidntRun(3), t.t(OrbitL10n.Projects.landingReviewChecksDidntRun, ["count": .number(3)]))
        XCTAssertEqual(zh.agentsFixingLine("Unit tests", 2),
                       t.t(OrbitL10n.Projects.landingReviewFixingStep, ["step": .text("Unit tests")]) + " · "
                       + t.t(OrbitL10n.Projects.landingReviewStillToRun, ["count": .number(2)]))
        XCTAssertNotEqual(zh.declineLead("main"), OwnerReviewLandingCopy.declineLead("main"))
    }

    /// Dead v1 landing-check controls and copy constants stay pruned from Web & Apple.
    func testDeadV1LandingControlsAndCopyStayPruned() throws {
        let check = try source(Self.landingCheck)
        for pruned in ["LANDING_MODE_COPY", "LANDING_CHECK_ORIGIN_COPY", "CHANGES_COPY", "TASK_EXEMPT_COPY",
                       "Timeout (seconds)", "Uses merge check", "Who can set it", "Set at start"] {
            XCTAssertFalse(check.contains(pruned), "\(Self.landingCheck) still contains pruned v1 token \(pruned)")
        }
        let start = try source(Self.projectStart)
        for pruned in ["RUN_ESCALATE_AFTER", "RUN_ESCALATE_HINT", "RUN_MERGE_CHECK_TIMEOUT", "RUN_LANDING_CHECK_NOT_USED"] {
            XCTAssertFalse(start.contains(pruned), "\(Self.projectStart) still contains pruned v1 token \(pruned)")
        }
    }
}
