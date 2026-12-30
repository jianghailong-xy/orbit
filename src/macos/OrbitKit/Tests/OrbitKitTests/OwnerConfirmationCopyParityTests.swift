import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about one confirmation, and this is the tripwire that keeps
/// them saying them.
///
/// The failure being prevented is the ordinary one for a pair of clients with no compiler between
/// them: the browser draws a card saying `Confirm done` while the phone draws one saying something
/// else, and the two are answering the same question. So this reads the web half's SOURCE and
/// compares its declarations with this end's strings — a check that has to live in a test, because
/// the Swift client and the browser bundle share nothing that would catch it. The words come from
/// one catalog (`src/shared/locales/*/projects.json`), so what is compared is the KEY each end
/// draws a word from, and the words are rendered in English and in Simplified Chinese.
///
/// The other ends are the web card (`OwnerConfirmationCard.tsx`), the words the session list and the
/// console header use (`WorkspaceView.tsx`), and the rule the task's panel is under
/// (`TaskDetailPanel.tsx`). Anchored on their declarations wherever one exists, and on their
/// template literals otherwise — never on a bare phrase, which a comment could satisfy. Two things
/// are NOT compared, deliberately: the receipt's clock time (the browser formats it with
/// `toLocaleTimeString`, a locale's business rather than a contract between the ends — see
/// `OwnerConfirmations.receiptTime`) and the provenance mark, which the native card draws as the
/// ruler card's `From Orbit` line rather than as the browser header's badge and tooltip.
final class OwnerConfirmationCopyParityTests: XCTestCase {

    private static let webCard = "src/web/src/components/OwnerConfirmationCard.tsx"
    private static let webConsole = "src/web/src/components/WorkspaceView.tsx"
    private static let webTaskPanel = "src/web/src/components/TaskDetailPanel.tsx"
    /// The review bar's words and the turn cards a review puts into a conversation
    /// (docs/owner-confirmation-review-contract.md §12).
    private static let webReview = "src/web/src/components/OwnerConfirmationReview.tsx"
    private static let webReviewTurns = "src/web/src/components/ConfirmationReviewTurnCards.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerConfirmation.swift"
    private static let swiftReview = "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerConfirmationReview.swift"

    /// The repo root, found by walking up from this file until the web card is under foot.
    /// Not a fixed number of `..` hops: the depth of this file is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(
                atPath: dir.appendingPathComponent(Self.webCard).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`: a check that quietly opts out is a check
        // that reports green on exactly the day the thing it watches went missing.
        throw ParityError.noRepo
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case noFile(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(OwnerConfirmationCopyParityTests.webCard) was not found above this test "
                    + "file. OrbitKit's confirmation card is one half of a pair; if the web half "
                    + "moved, move this check with it rather than deleting it."
            case .noFile(let path):
                return "\(path) was not found in the repository. The confirmation card's words reach "
                    + "both clients from it; if it moved, move this check with it."
            }
        }
    }

    /// One web source with its string literals put back together.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` — or as template literals, or one of each —
    /// across lines, and where that wrap falls is a formatting decision while the words are the
    /// contract. So adjacent literals are joined whichever quotes they use, and a value sitting on
    /// the line under its `=` is pulled up.
    private func flat(_ relativePath: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relativePath)
        guard let source = try? String(contentsOf: url, encoding: .utf8) else {
            throw ParityError.noFile(relativePath)
        }
        return source
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*['`]", with: "= '", options: .regularExpression)
    }

    /// One word both ends draw from the catalog: the web names the key, this end's source names it
    /// as `OrbitL10n.<Namespace>.<name>`, and this end's word is the catalog's in both languages.
    private func assertKey(_ web: String, _ swift: String, _ key: String,
                           _ word: (OwnerConfirmations.Words) -> String, _ what: String,
                           file: StaticString = #filePath, line: UInt = #line) {
        let dot = key.firstIndex(of: ".")!
        let namespace = key[..<dot].prefix(1).uppercased() + key[..<dot].dropFirst()
        let name = key[key.index(after: dot)...]
        XCTAssertTrue(web.contains("'\(key)'"), "\(what): the web end no longer draws \(key)",
                      file: file, line: line)
        XCTAssertTrue(swift.contains("OrbitL10n.\(namespace).\(name)"),
                      "\(what): this end no longer draws OrbitL10n.\(namespace).\(name)", file: file, line: line)
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(word(OwnerConfirmations.Words(en)), en.t(key), what, file: file, line: line)
        XCTAssertEqual(word(OwnerConfirmations.Words(zh)), zh.t(key), what, file: file, line: line)
        XCTAssertNotEqual(zh.t(key), en.t(key), "\(what) has no Chinese", file: file, line: line)
    }

    private func assertContains(_ web: String, _ needle: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(needle),
                      "\(what) drifted: the web end no longer contains \(needle.debugDescription)",
                      file: file, line: line)
    }

    // MARK: the words on the card

    func testTheHeadingAndActionsMatchTheWebCard() throws {
        let web = try flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        let keys: [(String, (OwnerConfirmations.Words) -> String, String)] = [
            ("projects.confirmTaskHeading", \.heading, "the card's heading"),
            ("projects.evidenceDecisionConfirm", \.confirmAction, "the confirm action"),
            ("sessions.ownerRequestChat", \.sendBackAction, "the send-back action"),
            ("projects.confirmTaskSendBackLabel", \.sendBackLabel, "the reason's label"),
            ("projects.confirmTaskSendBackHint", \.sendBackHint, "why the reason is required"),
            // Neither end takes the reason on the card any more: both hand it to their composer,
            // and this is the line that composer shows.
            ("projects.confirmTaskReplyingTo", \.sendingBackPrefix, "what the armed composer says it is answering"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }
        XCTAssertEqual([OwnerConfirmations.heading, OwnerConfirmations.confirmAction,
                        OwnerConfirmations.sendBackAction, OwnerConfirmations.sendBackLabel,
                        OwnerConfirmations.sendBackHint, OwnerConfirmations.sendingBackPrefix],
                       ["Confirm this task is done?", "Confirm done", "Chat about this", "What's missing?",
                        "Your next message goes to this agent. The task stays open.", "Replying to: "])
    }

    /// The two boxes a person decides from, and the folds over them.
    func testTheDecisionBoxesMatchTheWebCard() throws {
        let web = try flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        let keys: [(String, (OwnerConfirmations.Words) -> String, String)] = [
            ("projects.confirmTaskWhatCounts", \.whatSettlesIt, "the settle-it box's heading"),
            ("projects.confirmTaskAgentSaid", \.whatTheRunReported, "the report box's heading"),
            ("projects.confirmTaskNoCriteria", \.noCriteria, "the no-criteria line"),
            ("projects.confirmTaskNoReport", \.noReport, "the no-report line"),
            ("sessions.approvalShowAll", \.showAll, "the show-all fold"),
            ("common.showLess", \.showLess, "the show-less fold"),
            ("projects.confirmTaskYours", \.yours, "the line saying whose call this is"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }
        XCTAssertEqual(OwnerConfirmations.whatSettlesIt, "WHAT COUNTS AS DONE")
        XCTAssertEqual(OwnerConfirmations.yours, "You decide when this is done")

        // Where the report starts folding is a number both ends decide from, so it is compared:
        // a phone folding a sentence the browser shows whole is the two ends disagreeing about
        // what the run said.
        assertContains(web, "const REPORT_CLAMP = \(OwnerConfirmations.reportClamp);",
                       "the report's fold point")
        // The folded criteria row's count.
        assertContains(web, "t('projects.confirmTaskItems', { count: items })", "the criteria row's count")
        XCTAssertTrue(swift.contains("OrbitL10n.Projects.confirmTaskItems"))
        XCTAssertEqual(OwnerConfirmations.criteriaItemsLabel("- a\n- b"), "2 items")
        XCTAssertEqual(OwnerConfirmations.criteriaItemsLabel("only"), "1 item")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OwnerConfirmations.criteriaItemsLabel("- a\n- b", l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmTaskItems, ["count": .number(2)]))
    }

    /// The block right above Confirm done. Its whole sentences — counts, plurals, the branch and the
    /// landing put together — are proved against the shared fixture by `OwnerConfirmationIfConfirmedTests`
    /// and the web card's test; this holds the keys both ends draw them from.
    func testTheIfYouConfirmWordsMatchTheWebCard() throws {
        let web = try flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        let keys: [(String, (OwnerConfirmations.Words) -> String, String)] = [
            ("projects.confirmIfYouConfirm", \.ifYouConfirm, "the block's heading"),
            ("projects.confirmIfNoChanges", \.noChanges, "a branch with no changes (§10.5 O-L8)"),
            ("projects.confirmIfEndsSession", \.endsSession, "the run the confirmation ends"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }
        // The sentences that name the main branch, and the counted ones: the same keys at both ends.
        for key in ["confirmIfNotOnMain", "confirmIfNoRecord", "confirmIfLineThenOwner", "confirmIfAutoMain",
                    "confirmIfAgentPushed", "confirmIfBranchNotMerged", "confirmIfJobsStop",
                    "confirmIfStartsNow", "confirmIfStartsNowLanded", "confirmIfStartsSlot",
                    "confirmIfStartsSlotLanded", "confirmIfReady", "confirmIfReadyLanded"] {
            assertContains(web, "'projects.\(key)'", "the block's \(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "OwnerConfirmation.swift is missing \(key)")
        }
        XCTAssertEqual(OwnerConfirmations.notOnMain, "Not on main yet")
        XCTAssertEqual(OwnerConfirmations.noRecordOnMain, "No record of this branch on main")
        XCTAssertEqual(OwnerConfirmations.lineThenOwner, "Goes onto the integration line; merging into main asks you again")
        XCTAssertEqual(OwnerConfirmations.autoMain, "Lands on main by itself if the checks pass")
        XCTAssertEqual(OwnerConfirmations.agentPushed,
                       "Pushed to main by the agent; Orbit records it once it sees the commit there")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OwnerConfirmations.notOn("trunk", l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmIfNotOnMain, ["branch": "trunk"]))
        XCTAssertNotEqual(OwnerConfirmations.notOn("trunk", l10n: zh), OwnerConfirmations.notOn("trunk"))
        // Drawn once, by the card (where it sits is the web card's own test).
        assertContains(web, "<OwnerConfirmationIfYouConfirm ifConfirmed={view.ifConfirmed} />",
                       "the card drawing the block")
        XCTAssertEqual(web.components(separatedBy: "<OwnerConfirmationIfYouConfirm ").count, 2,
                       "the block is drawn once, by the card")
    }

    /// The line the row and the console header say while one of these cards is waiting. It is
    /// declared by the card and used by the console, so both are checked: a client that declares
    /// the words but never says them is as wrong as one that says different ones.
    func testTheWaitingWordsMatchTheSessionRowAndHeader() throws {
        let card = try flat(Self.webCard)
        let console = try flat(Self.webConsole)
        let swift = try flat(Self.swiftCopy)

        assertKey(card, swift, "projects.confirmTaskWaiting", \.waitingForConfirmation, "what a waiting row says")
        XCTAssertEqual(OwnerConfirmations.waitingForConfirmation, "Waiting for your confirmation")
        assertContains(console,
                       "if (s.waitingKind === 'OWNER_CONFIRMATION') return t('projects.confirmTaskWaiting');",
                       "the row choosing its words by kind")
        // And the other named kind: everything counted being one of the four owner items, the row
        // says that item's own word (`ownerItemWord`) rather than the approval wording nobody is
        // doing. That branch's words are held to this end's by `OwnerItemCardsTests`.
        assertContains(console,
                       "if (s.waitingKind === 'OWNER_ITEM') return ownerItemWord(s, t) "
                           + "?? t('sessions.lineWaitingForApproval');",
                       "the row naming the owner item that is waiting")
        // And the header reads it the same way its row does, outside the generating gate: an owner
        // confirmation is held open by no turn, so it is still waiting once the conversation parks.
        assertContains(console,
                       "if ((session.pendingApprovals ?? 0) > 0) return waitingLabel(session, t);",
                       "the header word reading the same waiting label")
    }

    // MARK: where the card is drawn, and what it leaves

    /// One place to answer: the card exists in the session whose run reported, and its receipts are
    /// drawn in that same session. Both halves are the web card's own exported functions.
    func testTheCardAndItsReceiptsBelongToOneSession() throws {
        let web = try flat(Self.webCard)

        assertContains(web, "return view.waiting.sessionId === sessionId ? view.waiting : null",
                       "the card being drawn only in the reporting session")
        assertContains(web, "return view.decisions.filter((decided) => decided.sessionId === sessionId)",
                       "the receipts being drawn only in the reporting session")
    }

    /// The receipt's line and the report's heading: the first is what a decision leaves in the
    /// conversation and the second is what the owner decided from.
    func testTheReceiptAndReportLinesMatchTheWebCard() throws {
        let web = try flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)

        assertContains(web, "? t('projects.confirmTaskConfirmedByYou', { time })", "a confirmation's receipt line")
        assertContains(web, ": t('projects.confirmTaskSentBackByYou', { time })", "a send-back's receipt line")
        for key in ["confirmTaskConfirmedByYou", "confirmTaskSentBackByYou",
                    "confirmTaskConfirmedByYouUntimed", "confirmTaskSentBackByYouUntimed"] {
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "OwnerConfirmation.swift is missing \(key)")
        }
        assertKey(web, swift, "projects.confirmTaskConfirmed", \.confirmedHeading, "a confirmation's heading")
        assertKey(web, swift, "projects.confirmTaskSentBack", \.sentBackHeading, "a send-back's heading")

        let confirmed = RecordedOwnerDecision(id: "d", decision: .confirm, decidedAt: "2026-09-16T08:00:00Z")
        let sentBack = RecordedOwnerDecision(id: "d", decision: .sendBack, decidedAt: "2026-09-16T08:00:00Z")
        XCTAssertEqual(OwnerConfirmations.receiptLine(confirmed, time: "08:00"), "Confirmed done by you · 08:00")
        XCTAssertEqual(OwnerConfirmations.receiptLine(sentBack, time: "08:00"), "Asked for more by you · 08:00")
        XCTAssertEqual(OwnerConfirmations.receiptLine(confirmed, time: nil), "Confirmed done by you")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OwnerConfirmations.receiptLine(confirmed, time: "08:00", l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmTaskConfirmedByYou, ["time": "08:00"]))
        XCTAssertNotEqual(OwnerConfirmations.receiptLine(sentBack, time: nil, l10n: zh),
                          OwnerConfirmations.receiptLine(sentBack, time: nil))

        let report = OwnerConfirmationReport(text: "t", reportedAt: "2026-09-16T07:30:00Z")
        XCTAssertEqual(OwnerConfirmations.reportHeading(report, time: "07:30"), "WHAT THE AGENT SAID · 07:30")
        XCTAssertEqual(OwnerConfirmations.reportHeading(nil, time: nil), "WHAT THE AGENT SAID")
        assertContains(web, "return report ? `${said} · ${decisionReceiptTime(report.reportedAt, now, dateLocales(language))}` : said;",
                       "the report box's heading with its moment")
        XCTAssertEqual(OwnerConfirmations.reportHeading(report, time: "07:30", l10n: zh),
                       "\(zh.t(OrbitL10n.Projects.confirmTaskAgentSaid)) · 07:30")
    }

    /// What a confirmation's receipt can open to, and what a send-back's cannot.
    func testTheReceiptFoldsMatchTheWebCard() throws {
        let web = try flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        assertKey(web, swift, "projects.confirmTaskShowCounted", \.showWhatSettledIt, "the receipt's open fold")
        assertKey(web, swift, "projects.confirmTaskHideCounted", \.hideWhatSettledIt, "the receipt's close fold")
    }

    // MARK: what a card that cannot be answered meets

    /// A stale card names the refusal it would meet in the door's own spelling. If one end
    /// re-spells a code, that end stops naming the refusal the server actually sends.
    func testTheStaleRefusalCodesAreSpelledTheSameOnBothEnds() throws {
        let web = try flat(Self.webCard)
        for code in OwnerConfirmations.staleCodes {
            assertContains(web, "'\(code)'", "the refusal code \(code)")
        }
        assertContains(web, "export const OWNER_CONFIRMATION_STALE_CODES",
                       "the list of refusals that mean the card is out of date")
        // And what a refused press is titled, by the same keys.
        assertContains(web, "title: t('projects.confirmTaskStale')", "a stale refusal's title")
        assertContains(web, "title: t('projects.evidenceDecisionRefused')", "any other refusal's title")
        XCTAssertEqual(OwnerConfirmations.refusalTitle(code: "OWNER_CONFIRMATION_STALE"),
                       "Not recorded: this card is out of date")
        XCTAssertEqual(OwnerConfirmations.refusalTitle(code: "X"), "Not recorded")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OwnerConfirmations.refusalTitle(code: "OWNER_CONFIRMATION_STALE", l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmTaskStale))
        XCTAssertEqual(OwnerConfirmations.refusalTitle(code: nil, l10n: zh),
                       zh.t(OrbitL10n.Projects.evidenceDecisionRefused))
    }

    /// The three dead-card explanations are this end's own (the browser greys its buttons under
    /// one line); they are catalog words all the same, and say the door's refusal by its spelling.
    func testTheStaleExplanationsRenderInBothLanguages() {
        let zh = OrbitL10n(.zhHans)
        let newer = OwnerConfirmationWaiting(requestId: "r2", sessionId: "s", requestedAt: "2026-09-16T08:00:00Z")
        for state in [OwnerConfirmationStanding.State.superseded(newer), .notWaiting, .unread] {
            let standing = OwnerConfirmationStanding(taskId: "t", requestId: "r", state: state)
            let en = OwnerConfirmations.staleExplanation(standing)
            let chinese = OwnerConfirmations.staleExplanation(standing, l10n: zh)
            XCTAssertNotNil(en)
            XCTAssertNotEqual(en?.lead, chinese?.lead)
            XCTAssertNotEqual(en?.detail, chinese?.detail)
        }
        let superseded = OwnerConfirmations.staleExplanation(
            OwnerConfirmationStanding(taskId: "t", requestId: "r", state: .superseded(newer)))
        XCTAssertEqual(superseded?.lead, "Nothing was recorded — there's a newer report waiting instead.")
        XCTAssertTrue(superseded?.detail.hasSuffix("(OWNER_CONFIRMATION_STALE)") == true)
        XCTAssertTrue(OwnerConfirmations.staleExplanation(
            OwnerConfirmationStanding(taskId: "t", requestId: "r", state: .superseded(newer)), l10n: zh)?
            .detail.contains("OWNER_CONFIRMATION_STALE") == true)
    }

    // MARK: the review bar (docs/owner-confirmation-review-contract.md §6–§9, §12)

    /// Every word the bar says, drawn from the same keys at both ends. The sentences put together
    /// around a value are the catalog's own, rendered whole in English and in Chinese.
    func testTheReviewBarsWordsMatchTheWebBar() throws {
        let web = try flat(Self.webReview) + flat(Self.webReviewTurns) + flat(Self.webCard)
        let swift = try flat(Self.swiftCopy) + flat(Self.swiftReview)
        let keys: [(String, (OwnerConfirmations.Words) -> String, String)] = [
            ("projects.confirmReviewUnder", \.underReview, "what a row under review says"),
            ("projects.confirmReviewHeading", \.reviewHeading, "the bar's label"),
            ("projects.confirmReviewer", \.reviewerFallback, "an unreadable reviewer's name"),
            ("projects.confirmReviewWillAsk", \.reviewWillAsk, "the under-review note"),
            ("projects.confirmReviewWillShow", \.reviewWillShowHere, "the receipt's under-review note"),
            ("projects.confirmReviewChecked", \.reviewChecked, "the Checked row"),
            ("projects.confirmReviewNotChecked", \.reviewNotChecked, "the Not checked row"),
            ("projects.confirmReviewLeftOpen", \.reviewLeftOpen, "the Left open row"),
            ("projects.confirmReviewProblem", \.reviewProblem, "a Problem row"),
            ("projects.confirmNotReviewed", \.notReviewed, "the not-reviewed status"),
            ("projects.confirmNotReviewedTail", \.notReviewedTail, "who has checked it"),
            ("projects.confirmNotReviewedEnded", \.notReviewedReviewerEnded, "REVIEWER_ENDED"),
            ("projects.confirmNotReviewedStopped", \.notReviewedReviewerStopped, "REVIEWER_STOPPED"),
            ("projects.confirmNotReviewedPaused", \.notReviewedCoordinatorPaused, "COORDINATOR_PAUSED"),
            ("projects.confirmNotReviewedAutomaticOff", \.notReviewedAutomaticOff, "AUTOMATIC_OFF"),
            ("projects.confirmNotReviewedNoCoordinator", \.notReviewedNoCoordinator, "NO_COORDINATOR"),
            ("projects.confirmNotReviewedUnreachable", \.notReviewedUnreachable, "UNREACHABLE"),
            ("projects.confirmReviewOutdated", \.reviewOutdated, "the outdated status"),
            ("projects.confirmReviewEarlierReport", \.reviewEarlierReport, "a newer report's note"),
            ("projects.confirmReviewShowOld", \.showOldReview, "the old review's fold"),
            ("projects.confirmReviewReturned", \.returnedToAgent, "the returned record's status"),
            ("projects.confirmReviewReturnedFooter", \.returnedFooter, "the returned record's last line"),
            ("projects.confirmReviewSentBack", \.sentBackByReviewer, "the return's turn card"),
            ("projects.taskEvidenceTitle", \.reviewEvidence, "a question's evidence fold"),
            ("projects.confirmReviewAnswersSent", \.answersSentWithConfirm, "the answers' hint"),
            ("projects.confirmReviewYourAnswers", \.yourAnswers, "the receipt's answers"),
            ("projects.confirmReviewAnswerNotShown", \.answerNotShown, "an answer the owner was not shown"),
            ("projects.confirmReviewBefore", \.beforeReview, "a decision made before the review"),
            ("projects.confirmReviewRequested", \.reviewRequested, "the reviewer's turn card"),
            ("projects.confirmReviewYouConfirmed", \.youConfirmed, "the owner's answers' turn card"),
            ("projects.confirmReviewAnswersToReviewer", \.answersSentToReviewer, "the answers handed to the reviewer"),
            ("projects.confirmReviewerWasTold", \.reviewerWasTold, "what the reviewer was told"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }

        // The sentences put together around a value: the same keys, the same arguments.
        for (call, key) in [
            ("t('projects.confirmReviewSince', { time })", "confirmReviewSince"),
            ("t('projects.confirmReviewNeedsYouMore', { text, count: String(more) })", "confirmReviewNeedsYouMore"),
            ("t('projects.confirmReviewNeedsYou', { text })", "confirmReviewNeedsYou"),
            ("t('projects.confirmReviewNothingNeedsYou', { count: String(notChecked) })", "confirmReviewNothingNeedsYou"),
            ("t('projects.confirmReviewProblemsFound', { count: problems })", "confirmReviewProblemsFound"),
            ("t('projects.confirmReviewNoAnswer', { window })", "confirmReviewNoAnswer"),
            ("t('projects.confirmReviewWrittenFor', { reviewed, now })", "confirmReviewWrittenFor"),
            ("t('projects.confirmReviewDue', { time })", "confirmReviewDue"),
            ("t('projects.confirmReviewMinutes', { count: String(rest) })", "confirmReviewMinutes"),
            ("t('projects.confirmReviewHours', { count: String(hours) })", "confirmReviewHours"),
            ("t('projects.confirmReviewHoursMinutes', { hours: String(hours), minutes: String(rest) })",
             "confirmReviewHoursMinutes"),
        ] {
            assertContains(web, call, key)
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "OwnerConfirmationReview.swift is missing \(key)")
        }
        XCTAssertEqual(OwnerConfirmations.reviewingSince("14:55"), "Reviewing since 14:55")
        XCTAssertEqual(OwnerConfirmations.reviewNeedsYouLine("Q", more: 2), "Needs you: Q (+2 more)")
        XCTAssertEqual(OwnerConfirmations.reviewNeedsYouLine("Q", more: 0), "Needs you: Q")
        XCTAssertEqual(OwnerConfirmations.reviewNothingNeedsYouLine(3), "3 not checked · nothing needs you")
        XCTAssertEqual(OwnerConfirmations.problemsFoundLine(1), "1 problem found after you confirmed")
        XCTAssertEqual(OwnerConfirmations.problemsFoundLine(4), "4 problems found after you confirmed")
        XCTAssertEqual(OwnerConfirmations.noAnswerWithin("30 min"), "No answer within 30 min.")
        XCTAssertEqual(OwnerConfirmations.writtenFor("aaaaaaa", now: "bbbbbbb"),
                       "Written for aaaaaaa. The branch is at bbbbbbb now, so this says nothing about the last commit.")
        XCTAssertEqual(OwnerConfirmations.reviewDue("15:25"), "Due 15:25")
        XCTAssertEqual(OwnerConfirmations.underReviewLine("zz-reviewer"), "Under review · zz-reviewer")
        XCTAssertEqual(OwnerConfirmations.underReviewLine(nil), "Under review · Reviewer")
        assertContains(web, "return `${t('projects.confirmReviewUnder')} · ${reviewerName(reviewerTitle, t)}`;",
                       "the row's Under review · <reviewer>")
        XCTAssertEqual(OwnerConfirmations.reviewWindowWords(1800), "30 min")
        XCTAssertEqual(OwnerConfirmations.reviewWindowWords(7200), "2 h")
        XCTAssertEqual(OwnerConfirmations.reviewWindowWords(5400), "1 h 30 min")

        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OwnerConfirmations.reviewNeedsYouLine("Q", more: 2, l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmReviewNeedsYouMore, ["text": "Q", "count": "2"]))
        XCTAssertEqual(OwnerConfirmations.problemsFoundLine(4, l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmReviewProblemsFound, ["count": .number(4)]))
        XCTAssertEqual(OwnerConfirmations.reviewWindowWords(5400, l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmReviewHoursMinutes, ["hours": "1", "minutes": "30"]))
        XCTAssertNotEqual(OwnerConfirmations.notReviewedNote(.reviewerEnded, windowSeconds: 0, l10n: zh),
                          OwnerConfirmations.notReviewedNote(.reviewerEnded, windowSeconds: 0))
        XCTAssertEqual(OwnerConfirmations.underReviewLine(nil, l10n: zh),
                       "\(zh.t(OrbitL10n.Projects.confirmReviewUnder)) · \(zh.t(OrbitL10n.Projects.confirmReviewer))")
    }

    /// The question card's own words, which the answer blocks reuse at both ends (§7 Q2).
    func testTheAnswerBlocksReuseTheQuestionCardsWords() throws {
        let review = try flat(Self.webReview)
        assertContains(review, "t('sessions.ownerRequestRecommended')",
                       "the web answer blocks reusing the question card's Recommended tag")
        assertContains(review, "t('sessions.approvalCoordinatorOther')",
                       "the web answer blocks reusing the question card's Other row")
        let question = try flat("src/web/src/components/CoordinatorQuestionCard.tsx")
        let native = try flat("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        for (name, key, english, what) in [
            ("RECOMMENDED", OrbitL10n.Sessions.ownerRequestRecommended, CoordinatorQuestions.recommended, "the Recommended tag"),
            ("OTHER_OPTION", OrbitL10n.Sessions.approvalCoordinatorOther, CoordinatorQuestions.otherOption, "the Other row"),
        ] {
            assertContains(question, "export const \(name) = englishT('\(key)');", what)
            assertContains(native, "OrbitL10n.Sessions.\(key.dropFirst("sessions.".count))", "\(what), drawn from the same key")
            XCTAssertEqual(OrbitL10n(.en).t(key), english, what)
            XCTAssertNotEqual(OrbitL10n(.zhHans).t(key), english, what)
        }
    }

    /// The card's mark, now that an agent's words stand on it twice, each in a box naming who wrote
    /// it (§10 G3) — and the console and the task panel saying Under review where they would say
    /// Waiting for your confirmation (§5 N3).
    func testTheMarkTheRowAndThePanelSayWhatAReviewMeans() throws {
        let card = try flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        assertKey(card, swift, "projects.confirmTaskAuthorship", \.authorshipTitle,
                  "what the card's mark says about itself")

        let console = try flat(Self.webConsole)
        assertContains(console, "if (session.confirmationUnderReview) return t('projects.confirmReviewUnder');",
                       "the header word under review")
        assertContains(console, "return { text: underReviewLine(s.confirmationUnderReview.reviewerTitle, t), tone: 'review' };",
                       "the row's line under review")

        let panel = try flat(Self.webTaskPanel)
        // `waitsOn` is set only on another member's task in a team, where the pointer names who
        // answers; the reader's own task still says Waiting for your confirmation.
        assertContains(panel, "ownerWaiting.review?.state === 'UNDER_REVIEW' ? t('projects.taskUnderReview') : "
                           + "waitsOn ?? t('projects.taskWaitingConfirmation')",
                       "the task panel's pointer under review")
        // The panel's keys are the task page's own, and say this card's words.
        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskUnderReview), OwnerConfirmations.underReview)
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskWaitingConfirmation), OwnerConfirmations.waitingForConfirmation)

        let turns = try flat(Self.webReviewTurns)
        assertKey(turns, swift, "sessions.approvalOpenTaskSession", \.openTaskSession,
                  "the Review requested card's way onto the run")
    }

    // MARK: the task panel's rule — one state, one place to answer

    /// The panel and the card are one rule in two places: while a run is waiting the panel only
    /// points at the card, and with nothing waiting it confirms the task itself. The criterion and
    /// the statuses it may confirm from are the door's own.
    func testTheTaskPanelsRuleMatchesTheWebPanel() throws {
        let panel = try flat(Self.webTaskPanel)

        let statuses = OwnerConfirmations.confirmableStatuses.map { "'\($0)'" }
            .joined(separator: ", ")
        assertContains(panel, "OWNER_CONFIRMABLE_STATUSES: readonly string[] = [\(statuses)];",
                       "the statuses an OWNER_CONFIRMED task is confirmed from")
        assertContains(panel, "task?.completionCriterion === 'OWNER_CONFIRMED'",
                       "how the panel recognises an OWNER_CONFIRMED task")
        assertContains(panel, "ownerWaiting === null",
                       "the panel refusing to offer a second place to answer")
        assertContains(panel, "sendOwnerDecision(taskId, null, 'CONFIRM')",
                       "the panel's own confirmation answering no run")
    }
}
