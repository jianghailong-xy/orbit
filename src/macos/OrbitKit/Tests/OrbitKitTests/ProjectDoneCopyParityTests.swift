import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about closing a project — "Is this project done?", its
/// receipt, "Why is this project not done?" and the rows that point at them — and this is the
/// tripwire that keeps them saying them.
///
/// The browser declares every word once, in `lib/projectDone.ts`, as a literal constant ("the named
/// constants above are the parity API", that file's own note), and builds its sentences from them in
/// `ProjectSettlementCard.tsx`; this client holds the same words by hand (`ProjectDone`). Nothing in
/// a build catches a word re-worded at one end only, so this reads the other end's source.
///
/// Shaped after `StartProjectCardCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A sentence with a count in it is rendered here
/// with sentinels and compared whole against the web template's own interpolations.
///
/// The request's age beside "asked by the coordinator" and "the coordinator asked" is compared as
/// the words around it ("waiting" and `formatSpan`, which `RelativeTime.span` ports and
/// `BackgroundWakeCopyParityTests` holds); the clock reading itself is each end's own. What is NOT
/// compared is the card's look (`FROM ORBIT` is compared; colours are not).
final class ProjectDoneCopyParityTests: XCTestCase {

    private static let words = "src/web/src/lib/projectDone.ts"
    private static let card = "src/web/src/components/ProjectSettlementCard.tsx"
    private static let workspace = "src/web/src/components/WorkspaceView.tsx"
    private static let openItems = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let page = "src/web/src/pages/ProjectsPage.tsx"
    private static let shared = "src/shared/src/project-done.ts"
    private static let progress = "src/shared/src/project-progress.ts"

    /// One of this end's sentences about main, as the browser writes it for whichever branch is the
    /// project's main branch: each `main` put back as the template's `${main}`. A project on main then
    /// reads the same sentence at both ends.
    private static func onMainBranch(_ sentence: String) -> String {
        sentence.replacingOccurrences(of: "\\bmain\\b", with: "${main}", options: .regularExpression)
    }

    /// Sentinels that occur in no sentence: counts with digits the copy never uses together.
    private static let criteria = 23
    private static let met = 19
    private static let onMain = 17
    private static let gapCount = 7

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(ProjectDoneCopyParityTests.words) was not found above this test file. "
                    + "The native done cards are one half of a pair; if the web half moved, move "
                    + "this check with it rather than deleting it."
            case .missing(let relative):
                return "\(relative) was not found. If it moved, move this check with it rather than "
                    + "deleting it."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web module is under foot.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.words).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// One source with its string literals put back together (`'…' + '…'` wraps are formatting, the
    /// words are the contract) and a value sitting under its `=` pulled up.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// The web files that draw the done cards' words, by the shared catalog's keys.
    private static let webSources = [
        words, card,
        "src/web/src/components/ProjectAcceptanceCard.tsx",
        "src/web/src/components/MoveCriterionDialog.tsx",
        "src/web/src/components/ConfirmCriterionDialog.tsx",
        "src/web/src/components/ProjectDoneDeclineRow.tsx",
        "src/web/src/components/ProjectStaleDoneRow.tsx",
        "src/web/src/components/ApprovalPanel.tsx",
    ]
    /// This client's half: `ProjectDone` and its follow-ups.
    private static let swiftSources = [
        "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectDone.swift",
        "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectDoneFollowUps.swift",
    ]
    /// Words only the native clients say: the web has no "Not yet…" press that can fail this way.
    private static let nativeOnly: Set<String> = ["projects.doneNotDeclined"]
    /// Keys `lib/projectDone.ts` draws that this client has no use for: the settlement card's own
    /// words (this client draws no settlement card; `settlementContext` is the agent's English), and
    /// the loading states of the web's dialog.
    private static let webOnly: Set<String> = [
        "projects.doneCardOpenItems", "projects.doneCriteriaLoading", "projects.doneNotLoaded",
        "projects.doneGapChecked",
    ]

    private func keys(in source: String, pattern: String) throws -> Set<String> {
        let regex = try NSRegularExpression(pattern: pattern)
        return Set(regex.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap { match in
            Range(match.range(at: 1), in: source).map { String(source[$0]) }
        })
    }

    // MARK: the words

    /// Every key this client draws the done cards with is a key the web draws them with — the same
    /// sentence, by the same catalog entry, in every language — and every done key the web's
    /// `projectDoneCopy` draws is held here.
    func testTheDoneCardsSpeakByTheWebsCatalogKeys() throws {
        let web = try Self.webSources.map { try flat($0) }.joined(separator: "\n")
        let swift = try Self.swiftSources.map { try flat($0) }.joined(separator: "\n")
        let held = try keys(in: swift, pattern: "OrbitL10n\\.(?:Projects|Common|Sessions)\\.([a-zA-Z0-9]+)")
        let qualified = Set(try NSRegularExpression(pattern: "OrbitL10n\\.(Projects|Common|Sessions)\\.([a-zA-Z0-9]+)")
            .matches(in: swift, range: NSRange(swift.startIndex..., in: swift))
            .compactMap { match -> String? in
                guard let ns = Range(match.range(at: 1), in: swift), let key = Range(match.range(at: 2), in: swift)
                else { return nil }
                return "\(swift[ns].lowercased()).\(swift[key])"
            })
        XCTAssertGreaterThan(held.count, 150, "no catalog keys were read from \(Self.swiftSources)")
        for key in qualified.sorted() where !Self.nativeOnly.contains(key) {
            XCTAssertTrue(web.contains("'\(key)'"), "the web's done cards no longer draw \(key)")
        }
        let words = try flat(Self.words)
        let drawn = try keys(in: words, pattern: "'(projects\\.(?:done|criteriaMove|criteriaMoved|criteriaMet|criteriaMode|confirmSheet)[a-zA-Z0-9]*)'")
        XCTAssertFalse(drawn.isEmpty, "no keys were read from \(Self.words)")
        for key in drawn.sorted() where !Self.webOnly.contains(key) {
            XCTAssertTrue(qualified.contains(key), "\(Self.words) draws \(key), which `ProjectDone` does not hold")
        }
        for key in Self.nativeOnly {
            XCTAssertFalse(web.contains("'\(key)'"), "\(key) is the web's now: drop it from nativeOnly")
        }
    }

    /// The English words are the catalog's, unchanged.
    func testTheEnglishWordsAreTheCatalogs() {
        let en = OrbitL10n(.en)
        XCTAssertEqual(ProjectDone.heading, en.t(OrbitL10n.Projects.doneCardHeading))
        XCTAssertEqual(ProjectDone.heading, "Is this project done?")
        XCTAssertEqual(ProjectDone.recordAsDoneAnyway, "Record as done anyway")
        XCTAssertEqual(ProjectDone.notYet, "Not yet…")
        XCTAssertEqual(ProjectDone.cancel, "Cancel")
        XCTAssertEqual(ProjectDone.showAll, "Show all")
        XCTAssertEqual(ProjectDone.provenance, "FROM ORBIT")
        XCTAssertEqual(ProjectDone.onMain, "on main")
        XCTAssertEqual(ProjectDone.landedOnMain, "landed on main")
        XCTAssertEqual(ProjectDone.notDeclined, "That answer was not sent")
        XCTAssertEqual(ProjectDone.waitingDetail, "Goes to main after the merge check — the coordinator is handling it.")
        XCTAssertEqual(ProjectDone.settlementRule, en.t(OrbitL10n.Projects.settleRule))
    }

    /// The same cards in Simplified Chinese: every sentence is the catalog's, and none is English.
    func testTheDoneCardsRenderInSimplifiedChinese() {
        let zh = OrbitL10n(.zhHans)
        let words = ProjectDone.Words(zh)
        for (chinese, english, key) in [
            (words.heading, ProjectDone.heading, OrbitL10n.Projects.doneCardHeading),
            (words.recordAsDone, ProjectDone.recordAsDone, OrbitL10n.Projects.doneCardRecord),
            (words.notYet, ProjectDone.notYet, OrbitL10n.Projects.doneCardNotYet),
            (words.whyHeading, ProjectDone.whyHeading, OrbitL10n.Projects.doneWhyHeading),
            (words.readyToClose, ProjectDone.readyToClose, OrbitL10n.Projects.doneReadyToClose),
            (words.notDeclined, ProjectDone.notDeclined, OrbitL10n.Projects.doneNotDeclined),
            (words.moveTitle, ProjectDone.moveTitle, OrbitL10n.Projects.criteriaMoveTitle),
            (words.confirmSheetFootnote, ProjectDone.confirmSheetFootnote, OrbitL10n.Projects.confirmSheetFootnote),
        ] {
            XCTAssertEqual(chinese, zh.t(key))
            XCTAssertNotEqual(chinese, english)
        }
        let all = ProjectDoneCounts(criteria: 4, met: 4, landed: 4, onMain: 4)
        XCTAssertEqual(ProjectDone.tally(counts(), l10n: zh), [
            zh.t(OrbitL10n.Projects.doneCountCriteria, ["count": "23"]),
            zh.t(OrbitL10n.Projects.doneCountMet, ["count": "19"]),
            zh.t(OrbitL10n.Projects.doneCountLandedOn, ["count": "17", "main": "main"]),
            zh.t(OrbitL10n.Projects.doneCountInFlight, ["count": "1"]),
            zh.t(OrbitL10n.Projects.doneCountMergedOutside, ["count": "2"]),
            zh.t(OrbitL10n.Projects.doneCountNoCode, ["count": "3"]),
            zh.t(OrbitL10n.Projects.doneCountNotMet, ["count": "4"]),
        ].joined(separator: " · "))
        XCTAssertNotEqual(ProjectDone.tally(counts(), l10n: zh), ProjectDone.tally(counts()))
        XCTAssertEqual(ProjectDone.orbitCheckedLine(counts: all, confirmedAt: nil, openItems: 2, running: 0, l10n: zh),
                       zh.t(OrbitL10n.Projects.doneOrbitCheckedLine, ["parts": .text([
                           zh.t(OrbitL10n.Projects.doneOrbitLeadAll),
                           zh.t(OrbitL10n.Projects.doneOrbitItemsRunning, ["count": .number(0)]),
                           zh.t(OrbitL10n.Projects.doneOrbitOpenItems, ["count": .number(2)]),
                       ].joined(separator: " · "))]))
        let finding = ProjectDoneFinding(code: "DONE_CRITERION_UNSATISFIED",
                                         criterion: .init(ordinal: 4), tasks: [.init(taskId: "t1"), .init(taskId: "t2")])
        XCTAssertEqual(finding.line(main: "main", l10n: zh),
                       zh.t(OrbitL10n.Projects.doneCheckUnmetOpenTasks, ["n": "4", "count": .number(2)]))
        XCTAssertEqual(finding.line(main: "main"), "Criterion 4 is not met — 2 tasks are still open")
        XCTAssertEqual(ProjectDone.criteriaPhrase([2, 3, 4], l10n: zh),
                       zh.t(OrbitL10n.Projects.donePhraseMany,
                            ["head": .text("2" + zh.t(OrbitL10n.Sessions.ownerRequestListSeparator) + "3"), "last": "4"]))
        XCTAssertEqual(ProjectDone.moveConfirmDestination("Aurora", ordinal: 4, openTasks: 1, newProject: true, l10n: zh),
                       zh.t(OrbitL10n.Projects.criteriaMoveConfirmNew, ["project": "Aurora", "n": "4", "count": .number(1)]))
        XCTAssertEqual(ProjectDone.Findings([finding]).blockingHeading(zh),
                       zh.t(OrbitL10n.Projects.doneCardStandsInWay, ["count": .number(1)]))
        let utc = TimeZone(identifier: "UTC")!
        XCTAssertNotEqual(ProjectDone.date("2026-10-01T01:40:12.000Z", timeZone: utc, l10n: zh), "Oct 1")
    }

    func testDerivedReceiptNamesTheConfirmationDate() {
        XCTAssertEqual(ProjectDone.derivedLine("2026-10-02T12:00:00Z", timeZone: TimeZone(secondsFromGMT: 0)!),
                       "From the criteria you confirmed on Oct 2. Not right? Reopen it.")
        XCTAssertNil(ProjectDone.derivedLine(nil))
    }

    func testTheWordsTheCopyObjectSpellsInlineAreThisClients() throws {
        let web = try flat(Self.words)
        XCTAssertTrue(web.contains("noRequestMeta: t('projects.doneCardNoRequestMeta'),"),
                      "the meta line of a card nobody asked for drifted")
        XCTAssertTrue(web.contains("landedOnMain: t('projects.doneLandedOnMain', { main: DEFAULT_MAIN_BRANCH }),"),
                      "the tally's landed-on-main words drifted")
        XCTAssertTrue(web.contains("openItems: t('projects.doneCardOpenItems'),"),
                      "the Open items heading the card's row sits under drifted")
        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Projects.doneCardOpenItems), ProjectPage.openItemsHeading)
        XCTAssertTrue(web.contains("notMetYet: t('projects.doneWhyNotMetYet'),"))
        XCTAssertTrue(web.contains("notMetDetail: t('projects.doneWhyNotMetDetail'),"))
        XCTAssertTrue(web.contains("notMet: t('projects.doneWhyNotMet'),"))
        let card = try flat(Self.card)
        XCTAssertTrue(card.contains("<span className=\"criteria-provenance\">{t('projects.doneFromOrbit')}</span>"),
                      "the done cards' provenance badge drifted")
        XCTAssertEqual(ProjectDone.provenance, en.t(OrbitL10n.Projects.doneFromOrbit))
        XCTAssertTrue(card.contains(">{t('projects.doneGapsNone')}</p>"), "the empty gaps sentence drifted")
        XCTAssertTrue(card.contains("title={t('projects.doneNotRecorded')}"), "the refused press's title drifted")
    }

    // MARK: the counts, in words

    private func counts() -> ProjectDoneCounts {
        ProjectDoneCounts(criteria: Self.criteria, met: Self.met, landed: Self.onMain + 2,
                          onMain: Self.onMain, byReason: [.inFlight: 1, .noReceipt: 2, .codeless: 3])
    }

    /// The same 23 criteria as answers, which is what the Why-not-done tally counts: 19 met — 13 on
    /// main, 1 in flight, 2 merged outside Orbit, 3 with no code to land — and 4 not met, whose
    /// landing lanes it must not count.
    private func answers() -> ProjectDerivedDone {
        func rows(_ n: Int, _ satisfied: Bool, _ reason: CriterionLandingReason?) -> [ProjectDoneCriterion] {
            (0..<n).map { ProjectDoneCriterion(definitionId: "\(satisfied)-\(reason?.rawValue ?? "main")-\($0)",
                                               satisfied: satisfied, landingReason: reason) }
        }
        return ProjectDerivedDone(criteria: rows(13, true, nil) + rows(1, true, .inFlight) + rows(2, true, .noReceipt)
                                      + rows(3, true, .codeless) + rows(2, false, .noReceipt)
                                      + rows(1, false, .codeless) + rows(1, false, nil))
    }

    func testTheReasonsAreSaidInTheWebsOrderAndWords() throws {
        let web = try flat(Self.words)
        let order = ProjectDone.reasonOrder.map { "  '\($0.rawValue)',\n" }.joined()
        XCTAssertTrue(web.contains("const REASON_ORDER: readonly CriterionLandingReason[] = [\n\(order)];"),
                      "the order the tallies say the reasons in drifted")
        // A reason counted, by the same key at both ends.
        let swift = try flat(Self.swiftSources[0])
        for (reason, key) in [("IN_FLIGHT", "doneCountInFlight"), ("ON_PROJECT_BRANCH", "doneCountOnProjectBranch"),
                              ("NOTHING_TO_LAND", "doneCountNothingToLand"), ("NO_RECEIPT", "doneCountMergedOutside"),
                              ("NO_BRANCH", "doneCountNoBranch"), ("CODELESS", "doneCountNoCode")] {
            XCTAssertTrue(web.contains("  \(reason): 'projects.\(key)',"), "the web's count for \(reason) drifted")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "ProjectDone no longer counts \(reason) by \(key)")
        }
        XCTAssertEqual(ProjectDone.reasonLabel(.inFlight), "in flight")
        XCTAssertEqual(ProjectDone.reasonLabel(.noReceipt), "merged outside Orbit")
        XCTAssertEqual(ProjectDone.reasonLabel(.noBranch), "ran without a branch")
        XCTAssertEqual(ProjectDone.reasonLabel(.codeless), "no code to land")
        // One row's reason, as `landingReasonLabel` says it.
        for line in [
            "case 'IN_FLIGHT': return t('projects.doneLandingInFlight');",
            "case 'ON_PROJECT_BRANCH': return t('projects.doneWhyOnProjectBranch');",
            "case 'NO_RECEIPT': return t('projects.doneWhyMergedOutsideOrbit');",
            "case 'NOTHING_TO_LAND': return t('projects.doneWhyNothingToLand');",
            "case 'NO_BRANCH': return t('projects.doneLandingRanWithoutBranch');",
            "case 'CODELESS': return t('projects.doneLandingNoCodeToLand');",
            // Landed on the project's main branch, by name.
            "default: return t('projects.doneLandingLandedOn', { main });",
        ] {
            XCTAssertTrue(web.contains(line), "landingReasonLabel no longer says \(line)")
        }
        XCTAssertEqual(ProjectDone.landingReasonLabel(.inFlight), "In flight")
        XCTAssertEqual(ProjectDone.landingReasonLabel(.codeless), "No code to land")
        XCTAssertEqual(ProjectDone.landingReasonLabel(.noBranch), "Ran without a branch")
        XCTAssertEqual(ProjectDone.landingReasonLabel(nil), "Landed on main")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectDone.landingReasonLabel(nil, main: "trunk", l10n: zh),
                       zh.t(OrbitL10n.Projects.doneLandingLandedOn, ["main": "trunk"]))
        XCTAssertTrue(web.contains("return reason === 'IN_FLIGHT' || reason === 'ON_PROJECT_BRANCH';"),
                      "what counts as waiting on work drifted")
        XCTAssertTrue(web.contains("return reason === 'NO_RECEIPT';"),
                      "what counts as needing the owner's call drifted")
    }

    func testTheFourTalliesAreTheWebsSentences() throws {
        let web = try flat(Self.words)
        // Each is rendered with sentinels, then each part is found as the web builds it.
        XCTAssertEqual(ProjectDone.tally(counts()),
                       "23 criteria · 19 met · 17 landed on main · 1 in flight · 2 merged outside Orbit"
                           + " · 3 no code to land · 4 not met")
        XCTAssertEqual(ProjectDone.cardTally(counts()), "19 met · 17 landed on main · 3 nothing to land · 4 not met")
        XCTAssertEqual(ProjectDone.receiptTally(counts(), acceptedGaps: Self.gapCount),
                       "23 criteria met · 17 landed on main · 3 nothing to land · 7 gaps accepted")
        XCTAssertEqual(ProjectDone.receiptTally(nil, acceptedGaps: Self.gapCount), "7 gaps accepted")
        XCTAssertEqual(ProjectDone.whyNotDoneTally(answers()),
                       "23 criteria · 13 on main · 1 in flight · 2 merged outside Orbit"
                           + " · 3 no code to land · 4 not met")
        XCTAssertTrue(web.contains("landedOnMain: t('projects.doneLandedOnMain', { main: DEFAULT_MAIN_BRANCH }),"))
        XCTAssertTrue(web.contains("onMain: t('projects.doneWhyOnMain', { main: DEFAULT_MAIN_BRANCH }),"))
        for part in [
            "t('projects.doneCountCriteria', { count: String(counts.criteria) }),\n    t('projects.doneCountMet', { count: String(counts.met) }),\n    t('projects.doneCountLandedOn', { count: String(counts.onMain), main }),\n    ...reasonParts(counts, t),\n    ...(notMet > 0 ? [t('projects.doneCountNotMet', { count: String(notMet) })] : []),",
            "t('projects.doneCountMet', { count: String(counts.met) }),\n    t('projects.doneCountLandedOn', { count: String(counts.onMain), main }),\n    ...(onProjectBranch > 0 ? [t('projects.doneCountOnProjectBranch', { count: String(onProjectBranch) })] : []),\n    ...(noBranch > 0 ? [t('projects.doneCountNoBranch', { count: String(noBranch) })] : []),\n    ...(nothing > 0 ? [t('projects.doneCountNothingToLand', { count: String(nothing) })] : []),\n    ...(notMet > 0 ? [t('projects.doneCountNotMet', { count: String(notMet) })] : []),\n    ...waitPart,",
            "const notMet = Math.max(0, notMetCount(counts) - waiting);",
            "return Math.max(0, counts.criteria - counts.met);",
            "return derivedDone?.criteria.filter((criterion) => criterion.landingReason === 'IN_FLIGHT').length ?? 0;",
            "const waitPart = waiting > 0 ? [t('projects.doneCardWaitConfirmation', { n: String(waiting) })] : [];",
            "const gaps = t('projects.doneCountGapsAccepted', { count: String(acceptedGaps) });\n  if (!counts) return gaps;",
            "t('projects.doneCountCriteriaMet', { count: String(counts.criteria) }),\n    t('projects.doneCountLandedOn', { count: String(counts.onMain), main }),\n    t('projects.doneCountNothingToLand', { count: String(nothingToLandCount(counts)) }),\n    gaps,",
            "const met = derivedDone.criteria.filter((criterion) => criterion.satisfied);\n  const notMet = derivedDone.criteria.length - met.length;",
            "met.filter((criterion) => criterion.landingReason === reason).length,",
            "t('projects.doneCountCriteria', { count: String(derivedDone.criteria.length) }),\n    t('projects.doneCountOn', { count: String(met.filter((criterion) => criterion.landingReason == null).length), main }),\n    ...reasonParts({ byReason }, t),",
            "return count > 0 ? [t(REASON_COUNTS[reason], { count: String(count) })] : [];",
            "return (counts.byReason?.NOTHING_TO_LAND ?? 0) + (counts.byReason?.CODELESS ?? 0);",
        ] {
            XCTAssertTrue(web.contains(part), "a tally drifted: the web no longer builds \(part.debugDescription)")
        }
        // The same tallies in Simplified Chinese are the catalog's parts.
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectDone.receiptTally(nil, acceptedGaps: Self.gapCount, l10n: zh),
                       zh.t(OrbitL10n.Projects.doneCountGapsAccepted, ["count": "7"]))
        XCTAssertNotEqual(ProjectDone.whyNotDoneTally(answers(), l10n: zh), ProjectDone.whyNotDoneTally(answers()))
    }

    func testWhoRecordedItIsTheWebsSentence() throws {
        let web = try flat(Self.words)
        XCTAssertEqual(ProjectDone.provenance(doneBy: .owner, acceptedGaps: Self.gapCount),
                       "recorded by you · 7 gaps accepted")
        XCTAssertEqual(ProjectDone.provenance(doneBy: .derived, acceptedGaps: Self.gapCount),
                       "recorded by Orbit")
        XCTAssertEqual(ProjectDone.provenance(doneBy: nil, acceptedGaps: 0), "recorded by Orbit")
        XCTAssertTrue(web.contains("if (project.doneBy === 'OWNER') {"))
        XCTAssertTrue(web.contains("return `${doneRecordedBy(t, decidedBy(project.doneById))} · ${t('projects.doneCountGapsAccepted', { count: String(n) })}`;"),
                      "the owner's provenance drifted")
        XCTAssertTrue(web.contains("return t('projects.doneProjectRecordedByOrbit');"),
                      "Orbit's provenance drifted")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectDone.provenance(doneBy: .owner, acceptedGaps: Self.gapCount, l10n: zh),
                       zh.t(OrbitL10n.Projects.doneProjectRecordedByYou) + " · "
                           + zh.t(OrbitL10n.Projects.doneCountGapsAccepted, ["count": "7"]))
        // The dates beside it, in the browser's two shapes (English's; another language its own order).
        XCTAssertTrue(web.contains("const doneLocale = (language: UiLanguage): string => (language === 'en' ? 'en-US' : language);"))
        XCTAssertTrue(web.contains("toLocaleDateString(doneLocale(language), { month: 'short', day: 'numeric' })"))
        XCTAssertTrue(web.contains("month: 'short',\n    day: 'numeric',\n    hour: '2-digit',\n    minute: '2-digit',\n    hour12: false,"))
        let utc = TimeZone(identifier: "UTC")!
        XCTAssertEqual(ProjectDone.date("2026-10-01T01:40:12.000Z", timeZone: utc), "Oct 1")
        XCTAssertEqual(ProjectDone.dateTime("2026-10-01T01:40:12.000Z", timeZone: utc), "Oct 1, 01:40")
    }

    // MARK: the owner card

    func testTheOwnerCardsSentencesAreTheWebs() throws {
        let card = try flat(Self.card)
        // Orbit checked, with sentinels for the two counts and a date for the confirmation.
        let utc = TimeZone(identifier: "UTC")!
        XCTAssertEqual(ProjectDone.orbitCheckedLine(counts: counts(), confirmedAt: nil, openItems: 0,
                                                    running: 0, timeZone: utc),
                       "Orbit checked: 19 of 23 criteria are met by their work · nothing running · no open items")
        let all = ProjectDoneCounts(criteria: 4, met: 4, landed: 4, onMain: 4)
        XCTAssertEqual(ProjectDone.orbitCheckedLine(counts: all, confirmedAt: "2026-09-29T08:00:00Z",
                                                    openItems: 2, running: 1, timeZone: utc),
                       "Orbit checked: every criterion is met by its work · 1 item running · 2 open items"
                           + " · criteria confirmed by you on Sep 29")
        for part in [
            "? t('projects.doneOrbitLeadAll')",
            ": t('projects.doneOrbitLeadSome', { met: String(counts?.met ?? 0), total: String(counts?.criteria ?? 0) });",
            "t('projects.doneOrbitItemsRunning', { count: runningCount }),",
            "t('projects.doneOrbitOpenItems', { count: openItemsCount }),",
            "return t('projects.doneOrbitCheckedLine', {",
            "t('projects.doneOrbitConfirmedOnByMember', { name, date: confirmedAt }) : t('projects.doneOrbitConfirmedOn', { date: confirmedAt })]",
        ] {
            XCTAssertTrue(card.contains(part), "the Orbit checked line drifted: no \(part.debugDescription)")
        }
        // An unrequested card shows the server's findings rather than inferred criterion gaps.
        XCTAssertTrue(card.contains("doneCheck.findings.length > 0"))
        XCTAssertTrue(card.contains("{doneFindingLine(finding, main, { confirmation: confirmationMode(finding) }, t)}"))
        XCTAssertTrue(card.contains("summarizedWarnings.lines.map((line, index) => <li key={index}>{line}</li>)"))
        XCTAssertTrue(card.contains(": t('projects.doneCardFindingsAccepted')}"))
        XCTAssertTrue(card.contains("acceptedGaps: doneRequest?.gaps ?? []"))
        // The section heads, the toggle, the gap's checked line and the record press.
        XCTAssertEqual(ProjectDone.doneWhenHead(Self.criteria), "Done when · 23 criteria")
        XCTAssertTrue(card.contains("{t('projects.doneWhenHead', { count: String(criteriaCount) })}"))
        XCTAssertEqual(ProjectDone.gapsHead(Self.gapCount), "What Orbit can’t prove · 7")
        XCTAssertTrue(card.contains("{t('projects.doneGapsHead', { count: String(gaps.length) })}"))
        XCTAssertEqual(ProjectDone.showAll(Self.criteria), "Show all 23")
        XCTAssertTrue(card.contains("{t('projects.doneCardShowAll', { count: String(gaps.length) })}"))
        XCTAssertTrue(card.contains("{expanded ? t('common.showLess') : t('projects.doneCardShowAll', { count: String(criteriaCount) })}"))
        XCTAssertTrue(card.contains("<b>{t('projects.doneGapChecked')}</b>{' '}"))
        XCTAssertTrue(card.contains("` · ${t('projects.doneGapEvidence', { refs: gap.evidenceRefs.join(', ') })}`"))
        XCTAssertEqual(ProjectDone.checkedLine(AcceptedGap(criterionKey: "c", coordinatorChecked: "main has it",
                                                           evidenceRefs: ["a", "b"])),
                       "main has it · evidence a, b")
        XCTAssertTrue(card.contains("const state = doneCriterionRowState(criterion, { main }, t, decidedBy);"))
        // Anyway while a criterion is unmet — and, unasked, while the check found something or
        // has not answered (board 02 ⑤ H).
        XCTAssertTrue(card.contains("(counts && counts.met < counts.criteria)"))
        XCTAssertTrue(card.contains(
            "|| (!doneRequest && (!counts || !doneCheck || doneCheck.findings.length > 0))"))
        XCTAssertTrue(card.contains("const recordLabel = isOverride ? t('projects.doneCardRecordAnyway') : t('projects.doneCardRecord');"))
        XCTAssertEqual(ProjectDone.recordLabel(counts()), ProjectDone.recordAsDoneAnyway)
        XCTAssertEqual(ProjectDone.recordLabel(all), ProjectDone.recordAsDone)
        XCTAssertEqual(ProjectDone.recordLabel(all, asked: false), ProjectDone.recordAsDoneAnyway)
        XCTAssertEqual(ProjectDone.recordLabel(all, asked: false, check: ProjectDoneCheck(findings: [])),
                       ProjectDone.recordAsDone)
        // The meta line: who asked and how long the request has waited — or escalated / owner check.
        // The title is the translated one when there is one (d11950ba61), as the Apple card draws it.
        XCTAssertTrue(card.contains("const title = words?.title || project.title;"), "the meta line's title drifted")
        XCTAssertTrue(card.contains("{title} · {metaTail}"), "the meta line drifted")
        XCTAssertTrue(card.contains(
            "? [t('projects.doneCardAskedByCoordinator'), doneRequestWaiting(requestWaitingSince, now, t)].filter(Boolean).join(' · ')"),
                      "the asked meta line drifted")
        let words = try flat(Self.words)
        XCTAssertTrue(words.contains("return Number.isNaN(at) ? null : t('projects.doneWaiting', { span: spanWords(formatSpan(now - at), t) });"),
                      "the request's age is no longer `waiting` and formatSpan")
        let now = RelativeTime.parse("2026-10-05T21:00:00.000Z")!
        XCTAssertEqual(ProjectDone.meta(projectTitle: "Aurora", asked: true,
                                        waiting: ProjectDone.requestWaiting("2026-10-05T20:56:00.000Z", now: now)),
                       "Aurora · asked by the coordinator · waiting 4m")
        XCTAssertTrue(card.contains(": t('projects.doneCardNoRequestMeta');"), "the unasked meta line drifted")
        XCTAssertTrue(card.contains("? t('projects.doneCardEscalatedMeta')"), "the escalated meta line drifted")
        XCTAssertTrue(card.contains("? t('projects.doneCardOwnerCheckMeta')"), "the owner check meta line drifted")
        XCTAssertEqual(ProjectDone.meta(projectTitle: "Aurora", asked: true, waiting: "waiting 4m"),
                       "Aurora · asked by the coordinator · waiting 4m")
        XCTAssertEqual(ProjectDone.meta(projectTitle: "Aurora", asked: true, waiting: nil),
                       "Aurora · asked by the coordinator")
        XCTAssertEqual(ProjectDone.meta(projectTitle: "Aurora", asked: false, waiting: "waiting 4m"),
                       "Aurora · record as done anyway")
        XCTAssertEqual(ProjectDone.meta(projectTitle: "Aurora", asked: false, waiting: nil, escalated: true),
                       "Aurora · all criteria met · coordinator hasn’t closed it")
        XCTAssertEqual(ProjectDone.meta(projectTitle: "Aurora", asked: false, waiting: nil, ownerInitiated: true),
                       "Aurora · owner close-out check")
        // Not yet… is offered on both coordinator requests (note required) and RECORD_AS_DONE escalations (note optional).
        XCTAssertTrue(card.contains("const canNotYet = Boolean(doneRequest) || (escalated && Boolean(onNotYet));"),
                      "Not yet… availability drifted")
        XCTAssertTrue(card.contains("disabled={notYetBusy || (noteRequired && !note.trim())}"))
    }

    func testTheReceiptsSentencesAreTheWebs() throws {
        let card = try flat(Self.card)
        XCTAssertTrue(card.contains("{title} · {doneProvenance({ doneBy: receipt?.doneBy ?? project.doneBy, doneById, acceptedGaps: accepted }, t, decidedBy)}"))
        XCTAssertTrue(card.contains("{receiptDate ? ` · ${receiptDate}` : ''}"))
        XCTAssertTrue(card.contains("? `${recorder ? t('projects.doneCardReceiptByMember', { name: recorder }) : t('projects.doneCardReceipt')}${receiptDateTime ? ` · ${receiptDateTime}` : ''}`"),
                      "the owner's receipt line drifted")
        XCTAssertTrue(card.contains(": `${t('projects.doneCardThisProjectIsDone')} · ${t('projects.doneProjectRecordedByOrbit')}`}"),
                      "Orbit's receipt line drifted")
        XCTAssertTrue(card.contains("{projectDoneReceiptTally(counts, accepted.length, mainBranchName(project.integration?.upstreamRef), t)}"))
        XCTAssertTrue(card.contains("<summary>{t(recorder ? 'projects.doneCardSeeAcceptedByMember' : 'projects.doneCardSeeAccepted')}</summary>"))
        XCTAssertTrue(card.contains("{t('projects.doneCardReopen')}"))

        let utc = TimeZone(identifier: "UTC")!
        let subject = ProjectDoneSubject(title: "Aurora", status: "DONE",
                                         derivedDone: ProjectDerivedDone(counts: counts()),
                                         doneBy: .owner, doneAt: "2026-10-01T01:40:00.000Z",
                                         acceptedGaps: [AcceptedGap(criterionKey: "a"),
                                                        AcceptedGap(criterionKey: "b")])
        XCTAssertEqual(ProjectDone.receiptMeta(subject, record: nil, timeZone: utc),
                       "Aurora · recorded by you · 2 gaps accepted · Oct 1")
        XCTAssertEqual(ProjectDone.receiptLine(subject, record: nil, timeZone: utc),
                       "You recorded this project done · Oct 1, 01:40")
        let derived = ProjectDoneSubject(title: "Aurora", status: "DONE",
                                         derivedDone: ProjectDerivedDone(done: true, counts: counts()),
                                         doneBy: .derived)
        XCTAssertEqual(ProjectDone.receiptLine(derived, record: nil, timeZone: utc),
                       "This project is done · recorded by Orbit")
    }

    // MARK: the Why-not-done card

    func testTheWhyNotDoneCardsGroupsAndButtonsAreTheWebs() throws {
        let card = try flat(Self.card)
        for part in [
            "!criterion.satisfied\n      || criterion.landingReason === 'IN_FLIGHT'\n      || criterion.landingReason === 'ON_PROJECT_BRANCH'",
            "criteria.filter((criterion) => criterion.satisfied && criterion.landingReason === 'NO_RECEIPT');",
            "waiting.length > 0 && waiting.every((criterion) => criterion.landingReason === 'IN_FLIGHT');",
            "const coordinatorOnIt = onlyInFlight || (openItems?.withCoordinator?.length ?? 0) > 0;",
            "if (project.status === 'DONE' || (!hasGaps && project.derivedDone?.done === true)) {",
            "{group(t('projects.doneWhyWaitingOnWork'), waiting, true)}",
            "{group(t('projects.doneWhyNeedsYourCall'), needsCall, false)}",
            "<span className=\"project-why-who\">● {t('projects.doneWhyCoordinatorIsOnIt')}</span>",
            "{[t('projects.doneProjectCoordinatorAsked').toLowerCase(), doneRequestWaiting(openItems.doneRequest.waitingSince, now, t)].filter(Boolean).join(' · ')}",
            "{criterion.satisfied ? landingReasonLabel(criterion.landingReason, main, t) : t('projects.doneWhyNotMetYet')}",
            "{!criterion.satisfied\n                    ? t('projects.doneWhyNotMetDetail')\n                    : waitingGroup ? t('projects.doneWhyWaitingDetail', { main }) : t('projects.doneWhyNeedsCallDetail', { main })}",
            "{item?.ordinal ?? '•'}",
            "{projectWhyNotDoneTally(project.derivedDone, main, t)}",
            "const main = mainBranchName(project.integration?.upstreamRef);",
            "{t('projects.doneWhyReview')}",
            "waiting.length > 0 && !coordinatorOnIt && onAskCoordinator ?",
            "{t('projects.doneWhyAskCoordinator')}",
            "{waiting.length > 0 && coordinatorOnIt ? <span className=\"project-why-status\">{t('projects.doneWhyCoordinatorIsOnIt')}</span> : null}",
            "{project.doneBy === 'OWNER' ? doneRecordedBy(t, decidedBy(project.doneById)) : t('projects.doneProjectRecordedByOrbit')}",
        ] {
            XCTAssertTrue(card.contains(part), "the Why-not-done card drifted: no \(part.debugDescription)")
        }
        // The two details say where the work goes and what the coordinator checked of the project's
        // main branch: this end's sentences, on a project on main.
        let words = try flat(Self.words)
        XCTAssertTrue(words.contains("waitingDetail: t('projects.doneWhyWaitingDetail', { main: DEFAULT_MAIN_BRANCH }),"))
        XCTAssertTrue(words.contains("needsCallDetail: t('projects.doneWhyNeedsCallDetail', { main: DEFAULT_MAIN_BRANCH }),"))
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectDone.waitingDetail("trunk", l10n: zh), zh.t(OrbitL10n.Projects.doneWhyWaitingDetail, ["main": "trunk"]))
        XCTAssertEqual(ProjectDone.needsCallDetail("trunk", l10n: zh), zh.t(OrbitL10n.Projects.doneWhyNeedsCallDetail, ["main": "trunk"]))
        XCTAssertEqual(ProjectDone.askedAside(waiting: "waiting 4m"), "the coordinator asked · waiting 4m")
        let unmet = ProjectDoneCriterion(definitionId: "c", satisfied: false, landingReason: .noReceipt)
        let met = ProjectDoneCriterion(definitionId: "c", satisfied: true, landingReason: .noReceipt)
        XCTAssertEqual(ProjectDone.rowState(unmet), ProjectDone.notMetYet)
        XCTAssertEqual(ProjectDone.rowDetail(unmet, waitingOnWork: true), ProjectDone.notMetDetail)
        XCTAssertEqual(ProjectDone.rowState(met), ProjectDone.landingReasonLabel(.noReceipt))
        XCTAssertEqual(ProjectDone.rowDetail(met, waitingOnWork: false), ProjectDone.needsCallDetail)
        XCTAssertEqual(ProjectDone.askedAside(waiting: nil), "the coordinator asked")
        XCTAssertEqual(ProjectDone.settledBadge(.owner), ProjectDone.recordedByYou)
        XCTAssertEqual(ProjectDone.settledBadge(.derived), ProjectDone.recordedByOrbit)
    }

    /// Which card the conversation draws, state by state, is the browser's: the owner's card while
    /// the coordinator's request stands (or the row says Record as done…, or this conversation has
    /// just recorded it — `adoptDoneSlot` on this client); the owner's DONE as its receipt; and
    /// NOTHING for an OPEN project nobody has asked about, however finished it looks, or for a DONE
    /// Orbit recorded itself. At what the old question was asked of, the browser and this client
    /// agree by both drawing nothing — the owner's ruling of 2026-10-07 04:20Z, which took "Why is
    /// this project not done?" out of the conversation — and so they do at its terminal state,
    /// which the owner's ruling of 2026-10-25 left to the project page.
    func testTheConversationDrawsTheWebsCardForEachState() throws {
        let card = try flat(Self.card)
        for part in [
            "const ownerRecordedDone = document?.status === 'DONE' && document.doneBy === 'OWNER';",
            "const ownerRecorded = receipt != null || (project.status === 'DONE' && project.doneBy === 'OWNER');",
            "const recorded = receipt != null || project.status === 'DONE';",
            // Nothing else draws: the last thing every other read gets is the no-card return.
            "  return null;\n}",
        ] {
            XCTAssertTrue(card.contains(part), "the conversation's card rule drifted: no \(part.debugDescription)")
        }
        // The old question's card is not rendered in the conversation at all — its terminal state
        // included, since 2026-10-25 — and nothing asks it any more: not the gate, not the older
        // projection.
        XCTAssertFalse(card.contains("<ProjectWhyNotDoneCard project={document"),
                       "the Why-not-done card is rendered in the conversation again")
        // The prose may still name the condition the question was asked by; the declaration itself
        // is gone, which is what this reads.
        XCTAssertFalse(card.contains("export function asksWhyNotDone("),
                       "something asks why the project is not done again")
        XCTAssertFalse(card.contains("if (!projection || !('counts' in projection)) return false;"),
                       "the question's own gate is declared again")
        XCTAssertFalse(card.contains("const shown = (delivered && !unified) || held;"),
                       "the older projection's card is drawn in the conversation again")
        XCTAssertFalse(card.contains("onAskCoordinator={delegate}"),
                       "the conversation hands the card's facts over again")
        // …and this client's slot answers the same, state by state.
        func subject(_ status: String, doneBy: ProjectDoneBy? = nil, done: Bool = false,
                     criteria: [ProjectDoneCriterion] = [ProjectDoneCriterion(definitionId: "c1", satisfied: true)])
            -> ProjectDoneSubject {
            ProjectDoneSubject(title: "t", status: status, derivedDone: ProjectDerivedDone(
                done: done, withheld: done ? [] : ["CRITERION_UNLANDED"], criteria: criteria,
                counts: ProjectDoneCounts(criteria: criteria.count, met: criteria.filter(\.satisfied).count,
                                          landed: 0, onMain: 0, byReason: [:])),
                doneBy: doneBy)
        }
        func slot(_ subject: ProjectDoneSubject) -> ProjectDone.Slot {
            ProjectDone.slot(subject: subject, request: nil, waitingKind: nil, record: nil)
        }
        XCTAssertEqual(slot(subject("OPEN")), .none,
                       "an OPEN project nobody asked about draws nothing, however finished it looks")
        XCTAssertEqual(slot(subject("OPEN", criteria: [ProjectDoneCriterion(definitionId: "c1", satisfied: true),
                                                       ProjectDoneCriterion(definitionId: "c2", satisfied: false)])),
                       .none, "a criterion still unmet is no more a reason than every criterion met")
        XCTAssertEqual(slot(subject("OPEN", criteria: [])), .none, "no criteria: nothing to explain")
        XCTAssertEqual(slot(subject("OPEN", done: true)), .none, "the projection already says done")
        XCTAssertEqual(slot(subject("DONE", doneBy: .owner)), .done(requestID: nil), "the owner's receipt")
        XCTAssertEqual(slot(subject("DONE", doneBy: .derived, done: true)), .none, "Orbit's DONE: nothing, since 2026-10-25")
        let terminal = subject("DONE", doneBy: .derived, done: true)
        XCTAssertTrue(ProjectDone.WhyNotDone(subject: terminal, withCoordinator: 0, requested: false).settled(terminal))
        XCTAssertEqual(ProjectDone.settledBadge(terminal.doneBy), ProjectDone.recordedByOrbit)
        XCTAssertTrue(ProjectDone.recorded(subject("DONE"), record: nil))
        XCTAssertFalse(ProjectDone.recorded(subject("OPEN", doneBy: .owner, done: true), record: nil),
                       "an OPEN project is not recorded done, whatever its projection or a leftover doneBy says")
    }

    /// Orbit checked counts what the browser's `orbitCheckedOpenItemCount` counts: every row of the
    /// open-items read, the START_REQUEST beside the groups included, except the DONE_REQUEST under
    /// review — and, unasked, nothing left out.
    func testOrbitCheckedCountsTheOpenItemsTheWebCounts() throws {
        let words = try flat(Self.words)
        for part in [
            "const reviewing = view?.doneRequest?.itemId ?? null;",
            "return [...(view?.needsYou ?? []), ...(view?.withCoordinator ?? []), ...(view?.startRequest ? [view.startRequest] : [])]",
            ".filter((row) => reviewing === null || row.itemId !== reviewing).length;",
        ] {
            XCTAssertTrue(words.contains(part), "orbitCheckedOpenItemCount drifted: no \(part.debugDescription)")
        }
        let card = try flat(Self.card)
        XCTAssertTrue(card.contains("openItemsCount={orbitCheckedOpenItemCount(openItemsRead.data)}"),
                      "the conversation's card no longer counts with orbitCheckedOpenItemCount")
        XCTAssertTrue(card.contains("const openItemsCount = orbitCheckedOpenItemCount(openItemsRead.data);"),
                      "the page's card no longer counts with orbitCheckedOpenItemCount")
        let row = { (id: String) in ProjectOpenItemRow(itemId: id, kind: .unknown, title: "", waitingSince: "") }
        XCTAssertEqual(ProjectDone.openItemsCount(ProjectOpenItemsView(doneRequest: row("r"))), 0)
        XCTAssertEqual(ProjectDone.openItemsCount(ProjectOpenItemsView(
            needsYou: [row("r"), row("a")], withCoordinator: [row("b")], startRequest: row("s"),
            doneRequest: row("r"))), 3)
        XCTAssertEqual(ProjectDone.openItemsCount(ProjectOpenItemsView(needsYou: [row("a")], startRequest: row("s"))), 2,
                       "unasked, nothing is left out")
    }

    /// "Ask the coordinator to handle it" sends the card's own facts as one turn — the same message,
    /// word for word, the browser's `projectSettlementContext` builds.
    func testTheMessageTheCoordinatorIsHandedIsTheWebs() throws {
        let card = try flat(Self.card)
        XCTAssertEqual(ProjectDone.settlementRule, OrbitL10n(.en).t(OrbitL10n.Projects.settleRule), "the rule drifted")
        for part in [
            "return t('projects.settleExplains', { rule: t('projects.settleRule'), count: withheld.length });",
            "const settlement = criterion.satisfied ? t('projects.settleFactSettled') : t('projects.settleFactNotSettled');",
            "? t('projects.settleFactLanded')",
            "? t('projects.settleFactOnLine')\n        : t('projects.settleFactNoReceipt');",
            "return `${settlement} · ${landing}`;",
            "return t('projects.settleClearsNoCriteria');",
            "return t('projects.settleClearsUnsatisfied');",
            "return t('projects.settleClearsUnlanded');",
            // One literal once the wrap is put back together.
            "`- ${words ?? criterion.definitionId} — ${settlementCriterionFacts(criterion)} (blocked by ${criterion.withheld.join(', ')})`,",
            "`About “${project.title}” — Orbit has not recorded it done. ${settlementExplains(",
            ")}\\n\\nBlocked:\\n${blocked.join('\\n') || '(no criterion is individually blocked)'}\\n\\nWhat Orbit says would clear it:\\n`",
            "+ (clears.map((line) => `- ${line}`).join('\\n') || '(see the card)')",
            ".map((item) => `${item.ordinal}. ${item.text}`);",
        ] {
            XCTAssertTrue(card.contains(part), "the delegated facts drifted: no \(part.debugDescription)")
        }
        let subject = ProjectDoneSubject(
            title: "Aurora", status: "OPEN",
            criteria: [.init(id: "c1", ordinal: 1, text: "Ships"), .init(id: "c2", ordinal: 2, text: "Lands")],
            derivedDone: ProjectDerivedDone(
                withheld: ["CRITERION_UNLANDED"],
                criteria: [ProjectDoneCriterion(definitionId: "c1", satisfied: true),
                           ProjectDoneCriterion(definitionId: "c2", satisfied: true, landing: "UNKNOWN",
                                                landingReason: .noReceipt, withheld: ["CRITERION_UNLANDED"])],
                counts: ProjectDoneCounts(criteria: 2, met: 2, landed: 1, onMain: 1, byReason: [.noReceipt: 1])))
        XCTAssertEqual(ProjectDone.settlementContext(subject),
                       "About “Aurora” — Orbit has not recorded it done. \(ProjectDone.settlementRule) "
                           + "One of those does not hold here.\n\nBlocked:\n"
                           + "- 2. Lands — Settled · No receipt (blocked by CRITERION_UNLANDED)\n\n"
                           + "What Orbit says would clear it:\n"
                           + "- land the branch, or record the merge with merge_receipt where it happened "
                           + "outside Orbit")
    }

    // MARK: the rows that point at the card

    func testTheRowsSayTheWebsWords() throws {
        let workspace = try flat(Self.workspace)
        XCTAssertTrue(workspace.contains(
            "if (s.waitingKind === 'DONE_REQUEST') return t('projects.doneReadyToClose');"),
                      "the web session row no longer says Ready to close for a done request")
        XCTAssertTrue(workspace.contains(
            "if (s.waitingKind === 'RECORD_AS_DONE') return t('projects.doneProjectRecordAsDoneRow');"),
                      "the web session row no longer says Record as done… for an unasked project")
        let session = { (kind: SessionWaitingKind) in
            Session(id: "s", title: "t", status: .awaitingInput, runStatus: nil, sessionState: nil,
                    runState: nil, lifecycleState: nil, agentId: nil, assignedRunnerId: nil,
                    pendingApprovals: 1, waitingKind: kind, ownerItems: nil, branch: nil, updatedAt: nil)
        }
        XCTAssertEqual(SessionHeader.waitingWord(for: session(.doneRequest)), ProjectDone.readyToClose)
        XCTAssertEqual(SessionHeader.waitingWord(for: session(.recordAsDone)), ProjectDone.recordAsDoneRow)
        // …and in the reader's language: the row draws the done card's own words, not English.
        let zhHeader = OrbitL10n(.zhHans)
        XCTAssertEqual(SessionHeader.waitingWord(for: session(.doneRequest), l10n: zhHeader),
                       ProjectDone.Words(zhHeader).readyToClose)
        XCTAssertEqual(SessionHeader.waitingWord(for: session(.recordAsDone), l10n: zhHeader),
                       ProjectDone.Words(zhHeader).recordAsDoneRow)
        XCTAssertNotEqual(SessionHeader.waitingWord(for: session(.doneRequest), l10n: zhHeader),
                          ProjectDone.readyToClose)
        // An owner request the session filed: the web row says the request kind's word (the shared
        // `ownerRequestRowWord`); with no requests listed beside the kind, both fall back, never to
        // "Waiting on you".
        XCTAssertTrue(workspace.contains("return t(asked ?? 'sessions.lineWaitingForApproval');"),
                      "the web session row no longer says the owner request kind's word")
        XCTAssertEqual(SessionLine.make(for: session(.ownerRequest), live: true),
                       SessionLine(text: "Waiting for approval", tone: .approval))
        XCTAssertEqual(SessionLine.make(for: session(.doneRequest), live: true),
                       SessionLine(text: "Ready to close", tone: .approval))

        let items = try flat(Self.openItems)
        XCTAssertTrue(items.contains(
            "`${copy.openItemsDoneRequest} · ${row.doneRequest.gaps.length} ${copy.gapsItCouldntProve}`"),
                      "the request's row on the project page drifted")
        XCTAssertTrue(items.contains("const copy = projectDoneCopy(t);"))
        for part in ["{copy.readyToClose}</div>", "<Tooltip content={copy.heading} truncatedOnly>",
                     "<div className=\"project-open-item-title\">{copy.heading}</div>",
                     "{projectDoneCopy(t).recordAsDoneRow}", "{projectDoneCopy(t).notAskedYet}</div>",
                     "{t(ACTION_LABEL.REVIEW)}"] {
            XCTAssertTrue(items.contains(part), "the project page's done rows drifted: no \(part.debugDescription)")
        }
        let row = ProjectOpenItemRow(itemId: "i1", kind: .unknown, title: ProjectDone.heading,
                                     waitingSince: "2026-10-01T00:00:00Z",
                                     doneRequest: DoneRequest(criteriaDigest: "d", judgment: "j",
                                                              gaps: (0..<Self.gapCount).map {
                                                                  AcceptedGap(criterionKey: "c\($0)")
                                                              }))
        XCTAssertEqual(ProjectDone.requestRowDetail(row), "The coordinator asked · 7 gaps it couldn’t prove")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectDone.requestRowDetail(row, l10n: zh),
                       "\(zh.t(OrbitL10n.Projects.doneProjectCoordinatorAsked)) · 7 \(zh.t(OrbitL10n.Projects.doneProjectGapsItCouldntProve))")
        XCTAssertEqual(ProjectPage.actionLabel(.review), "Review")

        let page = try flat(Self.page)
        XCTAssertTrue(page.contains("<span className=\"project-row-done-provenance\">{doneProvenance(p, t, decidedBy)}</span>"),
                      "the projects list no longer says who recorded a done project")
        XCTAssertTrue(page.contains("<span className=\"project-done-provenance\">{doneProvenance(p, t, decidedBy)}</span>"),
                      "the project page no longer says who recorded it done")
        XCTAssertTrue(page.contains("{projectDoneCopy(t).readyToClose}</Badge>"),
                      "the project page no longer says Ready to close beside its status")
    }

    // MARK: the shapes on the wire

    /// The structures are `@orbit/shared`'s: the reasons, who recorded it, the request and the press
    /// — compared by the names on the wire, so a field renamed at one end is a red test here rather
    /// than a card that silently draws nothing.
    func testTheShapesOnTheWireAreTheSharedTypes() throws {
        let shared = try flat(Self.shared)
        let union = ProjectDone.reasonOrder.map(\.rawValue).sorted()
        let declared = try reasons(in: shared)
        XCTAssertEqual(declared.sorted(), union, "CriterionLandingReason drifted from @orbit/shared")
        XCTAssertTrue(shared.contains("export type ProjectDoneBy = '\(ProjectDoneBy.owner.rawValue)' | '\(ProjectDoneBy.derived.rawValue)';"))
        for field in ["criteriaDigest: string;", "judgment: string;", "gaps: AcceptedGap[];", "stateDigest?: string;"] {
            XCTAssertTrue(try block(shared, "export interface DoneRequest {").contains(field),
                          "DoneRequest no longer has \(field)")
        }
        for field in ["criterionKey: string;", "title?: string;", "whyNotProven?: string;",
                      "coordinatorChecked?: string;", "evidenceRefs?: string[];"] {
            XCTAssertTrue(try block(shared, "export interface AcceptedGap {").contains(field),
                          "AcceptedGap no longer has \(field)")
        }
        let body = try block(shared, "export interface ProjectDoneRequestBody {")
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(
            ProjectDoneRequestBody(requestId: nil, criteriaDigest: "d", acceptedGaps: []))) as? [String: Any]
        for key in try XCTUnwrap(encoded).keys {
            XCTAssertTrue(body.contains("\(key)"), "the press sends \(key), which ProjectDoneRequestBody does not name")
        }
        for field in ["projectId: string;", "doneBy: 'OWNER';", "doneAt: string;", "criteriaDigest: string;",
                      "acceptedGaps: AcceptedGap[];", "requestId: string | null;"] {
            XCTAssertTrue(try block(shared, "export interface ProjectDoneRecord {").contains(field),
                          "ProjectDoneRecord no longer has \(field)")
        }
        XCTAssertTrue(try block(shared, "export interface ProjectDoneRequestDeclineBody {").contains("note: string;"))

        let progress = try flat(Self.progress)
        let kinds = try block(progress, "export type SessionWaitingKind =")
        for kind in [SessionWaitingKind.doneRequest, .recordAsDone] {
            XCTAssertTrue(kinds.contains("'\(kind.rawValue)'"), "SessionWaitingKind no longer has \(kind.rawValue)")
        }
        XCTAssertTrue(progress.contains("  doneRequest?: DoneRequest | null;"), "an open item no longer carries its request")
        XCTAssertTrue(progress.contains("  doneRequest?: ProjectOpenItemRow<Instant> | null;"),
                      "the open-items read no longer serves the done request")

        let words = try flat(Self.words)
        for field in ["criteria: number;", "met: number;", "landed: number;", "onMain: number;",
                      "byReason: Record<CriterionLandingReason, number>;"] {
            XCTAssertTrue(try block(words, "export type ProjectDoneCounts = {").contains(field),
                          "ProjectDoneCounts no longer has \(field)")
        }
    }

    private func reasons(in source: String) throws -> [String] {
        let union = try block(source, "export type CriterionLandingReason =")
        return try NSRegularExpression(pattern: "\\| '([A-Z_]+)'")
            .matches(in: union, range: NSRange(union.startIndex..., in: union))
            .compactMap { Range($0.range(at: 1), in: union).map { String(union[$0]) } }
    }

    /// A declaration from its opening line to its end: the closing brace of a body that opens one,
    /// and the first semicolon of a union that does not.
    private func block(_ source: String, _ opening: String) throws -> String {
        guard let start = source.range(of: opening) else {
            XCTFail("\(opening) is gone from the web source")
            return ""
        }
        let rest = source[start.lowerBound...]
        let end = opening.hasSuffix("{") ? rest.range(of: "\n}") : rest.range(of: ";\n")
        return String(rest[..<(end?.upperBound ?? rest.endIndex)])
    }

    func testOnProjectBranchGapNotice() {
        XCTAssertEqual(ProjectDone.checkOnProjectBranchNoMerge,
                       "Recording it done does not merge this work into main.")
        let withBranch = [AcceptedGap(criterionKey: "c1", reason: "ON_PROJECT_BRANCH")]
        let withoutBranch = [AcceptedGap(criterionKey: "c1", reason: "NO_RECEIPT")]
        XCTAssertTrue(ProjectDone.hasOnProjectBranchGap(withBranch))
        XCTAssertFalse(ProjectDone.hasOnProjectBranchGap(withoutBranch))
        XCTAssertFalse(ProjectDone.hasOnProjectBranchGap([]))
    }
}
