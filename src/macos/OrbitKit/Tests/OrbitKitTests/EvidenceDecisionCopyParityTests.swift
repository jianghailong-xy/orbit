import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about one judgment, and this is the tripwire that keeps them
/// saying them.
///
/// The failure being prevented is specific and was named when the card was first built for both
/// ends: one end showing a line as 「机器已核」 while the other shows it as 「提交者自述」. Nothing in
/// a build catches that — the Swift client and the browser bundle share no compiler — so the check
/// has to be a test that reads the other end's source and compares the strings.
///
/// The other end is the web system card, `EvidenceDecisionCard.tsx`. Until 2026-09-10 it was the
/// AskUserQuestion special case in `ApprovalPanel.tsx`, with the option labels it was recognised by
/// in `DecisionRail.tsx`; both went when the card stopped being a question, and so did every
/// comparison of an option label, a chat action, a full-text fold or a position chip.
///
/// Both ends draw every word from one catalog key (`projects.evidenceDecision…`), so this compares the
/// keys and the arguments the web passes them, renders the English this end always said, and renders
/// the Simplified Chinese the catalog gives. Two things are NOT compared,
/// deliberately: the claim clamp (the browser folds at one number, this client at a phone's and a
/// window's — see `claimClampCompact`) and the provenance mark, which the native card draws as the
/// ruler card's `From Orbit` line (`sessions.transcriptFromOrbit`) rather than as the browser header's badge and tooltip.
final class EvidenceDecisionCopyParityTests: XCTestCase {

    private static let webCard = "src/web/src/components/EvidenceDecisionCard.tsx"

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
        var description: String {
            "\(EvidenceDecisionCopyParityTests.webCard) was not found above this test file. "
                + "OrbitKit's evidence card is one half of a pair; if the web half moved, move this "
                + "check with it rather than deleting it."
        }
    }

    /// The web card's source with its string literals put back together.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` — or as template literals, or one of each —
    /// across lines, and where that wrap falls is a formatting decision while the words are the
    /// contract. So adjacent literals are joined whichever quotes they use, and a value sitting on
    /// the line under its `=` is pulled up.
    private func flatWebCard() throws -> String {
        let source = try String(contentsOf: try repoRoot().appendingPathComponent(Self.webCard),
                                encoding: .utf8)
        return source
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// The other end declares this constant with exactly these words.
    private func assertDeclares(_ web: String, _ name: String, _ value: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains("\(name) = '\(value)'"),
                      "\(what) drifted: the web card no longer declares "
                          + "\(name) as \(value.debugDescription)",
                      file: file, line: line)
    }

    private func assertContains(_ web: String, _ needle: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(needle),
                      "\(what) drifted: the web card no longer contains \(needle.debugDescription)",
                      file: file, line: line)
    }

    // MARK: the words on the card

    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/EvidenceDecision.swift"

    private func swiftSource() throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(Self.swiftCopy), encoding: .utf8)
    }

    /// Every word on the card, by the catalog key both ends draw it from.
    private static let keys = [
        "evidenceDecisionAsk", "evidenceDecisionStaleHeading", "evidenceDecisionUnreadHeading",
        "evidenceDecisionConfirm", "evidenceDecisionSendBack", "evidenceDecisionSendBackHint",
        "evidenceDecisionNoClaim", "evidenceDecisionNoCriterion", "evidenceDecisionNoGaps",
        "evidenceDecisionCriterion", "evidenceDecisionClaimFold", "evidenceDecisionClaimHide", "evidenceMore",
        "evidenceDecisionGapsHead", "evidenceDecisionChecked", "evidenceDecisionCheckedSomeFailed",
        "evidenceDecisionCheckCriterion", "evidenceDecisionCheckCitations", "evidenceDecisionUnresolved",
        "evidenceDecisionCheckIndependent", "evidenceDecisionSuperseded", "evidenceDecisionAlreadyDecided",
        "evidenceDecisionUnread", "evidenceDecisionRecordedLine", "evidenceDecisionRecordedNote",
        "evidenceDecisionRev", "evidenceDecisionRecordedHeading", "evidenceDecisionAgentRecorded",
        "evidenceReceiptReasonLabel", "evidenceReceiptNoteLabel", "evidenceSubmitted", "evidenceDecisionSentToCoordinator",
        "evidenceReceiptConfirmed", "evidenceReceiptSentBack", "evidenceReceiptOpen", "evidenceReceiptHide",
        "evidenceReading", "evidenceReceiptUnread", "evidenceReceiptByYou", "evidenceReceiptByAgent",
    ]

    func testWebAndSwiftDrawTheSameCatalogKeys() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        for key in Self.keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "EvidenceDecisionCard.tsx is missing projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"),
                          "EvidenceDecision.swift is missing OrbitL10n.Projects.\(key)")
        }
    }

    /// The English the catalog gives: what this end said before the words moved into it.
    func testTheEnglishWordsAreUnchanged() {
        XCTAssertEqual([EvidenceDecisions.askHeading, EvidenceDecisions.staleHeading, EvidenceDecisions.unreadHeading,
                        EvidenceDecisions.confirmAction, EvidenceDecisions.sendBackAction,
                        EvidenceDecisions.noClaim, EvidenceDecisions.noCriterion, EvidenceDecisions.noGaps,
                        EvidenceDecisions.criterionHeading, EvidenceDecisions.claimHide,
                        EvidenceDecisions.recordedHeading, EvidenceDecisions.agentRecordedHeading,
                        EvidenceDecisions.sentToCoordinator],
                       ["Does this evidence settle the task?", "This evidence is no longer waiting on you",
                        "This card could not be re-read just now", "Confirm done", "Send back",
                        "This version of the evidence states no claim.", "no acceptance criterion cited",
                        "the submitter declares nothing missing", "WHAT IT HAS TO SATISFY", "Hide the account",
                        "Decision recorded", "An agent recorded a decision", "Sent to the coordinator"])
        XCTAssertEqual(EvidenceDecisions.sendBackHint,
                       "Your next message is sent back as the reason — the only thing the next attempt can aim at. "
                       + "The task stays open.")
        XCTAssertEqual(EvidenceDecisions.gapsMore(7), "7 more")
        XCTAssertEqual(EvidenceDecisions.gapsHeading(5), "WHAT THIS EVIDENCE DOES NOT ESTABLISH · 5")
        XCTAssertEqual(EvidenceDecisions.gapsHeading(0), EvidenceDecisions.noGaps)
        XCTAssertEqual(EvidenceDecisions.claimFold(7), "the submitter’s full account (7 characters)")
        XCTAssertEqual(EvidenceDecisions.checksHeading(held: 2, total: 2), "2 checked for you")
        XCTAssertEqual(EvidenceDecisions.checksHeading(held: 2, total: 3), "2 checked for you · 1 did not hold")
    }

    /// The composer's bar and box stay in the agent's language, as the web card declares them; the
    /// reader's language is `ComposerWords`' business (`sessions.composerReplySendingBack`,
    /// `sessions.composerReplyNextVersion`).
    func testTheComposerWordsAreTheWebCardsEnglish() throws {
        let web = try flatWebCard()
        assertDeclares(web, "DECISION_SENDING_BACK_PREFIX", EvidenceDecisions.sendingBackPrefix,
                       "what the composer's bar says it is answering")
        assertDeclares(web, "DECISION_SEND_BACK_LABEL", EvidenceDecisions.sendBackLabel,
                       "what the armed composer asks for")
        let zh = ComposerWords(OrbitL10n(.zhHans))
        XCTAssertNotEqual(zh.word(EvidenceDecisions.sendBackLabel), EvidenceDecisions.sendBackLabel)
        XCTAssertTrue(zh.replyBanner(EvidenceDecisions.sendingBackPrefix + "Fix login").hasSuffix("Fix login"))
        XCTAssertNotEqual(zh.replyBanner(EvidenceDecisions.sendingBackPrefix + "Fix login"),
                          EvidenceDecisions.sendingBackPrefix + "Fix login")
    }

    /// The card in Simplified Chinese: every word from the catalog, none of them the English.
    func testTheCardRendersInSimplifiedChinese() {
        let l10n = OrbitL10n(.zhHans)
        let zh = EvidenceDecisions.Words(l10n)
        XCTAssertEqual(zh.askHeading, l10n.t(OrbitL10n.Projects.evidenceDecisionAsk))
        for (chinese, english) in [(zh.askHeading, EvidenceDecisions.askHeading),
                                   (zh.staleHeading, EvidenceDecisions.staleHeading),
                                   (zh.unreadHeading, EvidenceDecisions.unreadHeading),
                                   (zh.confirmAction, EvidenceDecisions.confirmAction),
                                   (zh.sendBackAction, EvidenceDecisions.sendBackAction),
                                   (zh.sendBackHint, EvidenceDecisions.sendBackHint),
                                   (zh.noClaim, EvidenceDecisions.noClaim), (zh.noCriterion, EvidenceDecisions.noCriterion),
                                   (zh.noGaps, EvidenceDecisions.noGaps),
                                   (zh.criterionHeading, EvidenceDecisions.criterionHeading),
                                   (zh.claimHide, EvidenceDecisions.claimHide),
                                   (zh.recordedHeading, EvidenceDecisions.recordedHeading),
                                   (zh.agentRecordedHeading, EvidenceDecisions.agentRecordedHeading),
                                   (zh.sentToCoordinator, EvidenceDecisions.sentToCoordinator)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(EvidenceDecisions.gapsHeading(5, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceDecisionGapsHead, ["count": "5"]))
        XCTAssertEqual(EvidenceDecisions.checksHeading(held: 2, total: 3, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceDecisionCheckedSomeFailed, ["count": "2", "failed": "1"]))
        XCTAssertEqual(EvidenceDecisions.claimFold(7, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceDecisionClaimFold, ["count": "7"]))

        let row = EvidenceDecisionRow(
            taskId: "t", title: "x", criterion: nil, evidenceRevision: "1", claim: "c", gaps: [],
            citations: [EvidenceDecisionCitation(kind: "TOOL_CALL", ref: "b", resolved: false)],
            decidability: EvidenceDecisionDecidability(decidable: true),
            independence: EvidenceDecisionIndependence(independent: true))
        let checks = EvidenceDecisions.checks(row, l10n: l10n)
        XCTAssertEqual(checks.map(\.text), [
            l10n.t(OrbitL10n.Projects.evidenceDecisionCheckCriterion),
            l10n.t(OrbitL10n.Projects.evidenceDecisionCheckCitations, ["resolved": "0", "total": "1"]),
            l10n.t(OrbitL10n.Projects.evidenceDecisionCheckIndependent),
        ])
        XCTAssertEqual(checks[1].detail, "b: \(l10n.t(OrbitL10n.Projects.evidenceDecisionUnresolved))")
        XCTAssertEqual(EvidenceDecisions.meta(row, l10n: l10n),
                       "t · \(l10n.t(OrbitL10n.Projects.evidenceDecisionRev, ["revision": "1"])) · \(zh.noCriterion)")

        let unread = EvidenceDecisionStanding(taskId: "t", evidenceRevision: "11", state: .unread)
        XCTAssertEqual(EvidenceDecisions.heading(unread, l10n: l10n), zh.unreadHeading)
        XCTAssertEqual(EvidenceDecisions.staleExplanation(unread, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceDecisionUnread))
        let decided = EvidenceDecisionStanding(taskId: "t", evidenceRevision: "11", state: .alreadyDecided)
        XCTAssertEqual(EvidenceDecisions.staleExplanation(decided, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceDecisionAlreadyDecided,
                              ["code": .text(EvidenceDecisions.alreadyDecidedRefusal)]))

        let result = EvidenceDecisionResult(taskId: "t", evidenceRevision: "8", decision: .sendBack, note: "N",
                                            decidedAt: "2026-09-10")
        XCTAssertEqual(EvidenceDecisions.recordedLine(result, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceDecisionRecordedNote,
                              ["action": .text(zh.sendBackAction), "revision": "8", "note": "N"]))

        let receipt = RecordedEvidenceDecision(
            taskId: "t", title: "T", projectId: nil, evidenceRevision: "8", decision: .sendBack,
            note: "n", decidedAt: "2026-09-16T09:45:00.000Z", decidedByType: "USER")
        XCTAssertEqual(EvidenceDecisions.noteLine(receipt, note: "n", l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceReceiptReason, ["note": "n"]))
        XCTAssertEqual(EvidenceDecisions.noteToggle(receipt, open: true, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceReceiptHideReason))
        XCTAssertNotEqual(EvidenceDecisions.noteToggle(receipt, open: true, l10n: l10n),
                          EvidenceDecisions.noteToggle(receipt, open: true))
        XCTAssertTrue(EvidenceDecisions.receiptLine(receipt, l10n: l10n)
                        .hasPrefix("\(zh.sendBackAction) · \(l10n.t(OrbitL10n.Projects.evidenceDecisionRev, ["revision": "8"])) · "))
        XCTAssertTrue(EvidenceDecisions.sentLine("2026-09-16T09:45:00.000Z", l10n: l10n).hasPrefix(zh.sentToCoordinator + " · "))
    }

    /// The second action, at both ends, is the word four other controls already use. A card that
    /// declared its own would be the sixth name for one thing — and the two ends would be free to
    /// drift apart on the one control they are supposed to share.
    func testTheSecondActionTakesItsWordFromTheSharedComposerHandoffControl() throws {
        let web = try flatWebCard()

        XCTAssertTrue(web.contains("{t('sessions.ownerRequestChat')}"),
                      "the web card no longer takes its second action's word from the key the other "
                          + "composer handoffs share (`Approvals.chatAction` at this end)")
        XCTAssertEqual(Approvals.chatAction, OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestChat))
        // And what this end keeps as `sendBackAction` is the RECORD's word, not the button's:
        // rendering the receipt a send-back leaves with `Chat about this` would read as an answer
        // nobody gave.
        XCTAssertNotEqual(EvidenceDecisions.sendBackAction, Approvals.chatAction)
    }

    /// The counted lines are the same messages, with the same values, at both ends.
    func testCountedLinesMatchTheWebCard() throws {
        let web = try flatWebCard()
        assertContains(web, "t('projects.evidenceMore', { count: String(rest) })", "「还有 N 条」")
        assertContains(web, "t('projects.evidenceDecisionGapsHead', { count: String(row.gaps.length) })",
                       "the gaps heading")
        assertContains(web, "t('projects.evidenceDecisionClaimFold', { count: String(chars) })",
                       "the folded account line")
        assertContains(web, "t('projects.evidenceDecisionChecked', { count: String(held) })", "the folded checks line")
        assertContains(web,
                       "t('projects.evidenceDecisionCheckedSomeFailed', { count: String(held), failed: String(checks.length - held) })",
                       "the checks that did not hold")
        assertContains(web,
                       "t('projects.evidenceDecisionCheckCitations', { resolved: String(resolved.length), total: String(row.citations.length) })",
                       "the machine check on the citations")
    }

    /// Three shown and the rest counted is a contract between the clients, not a width judgment —
    /// so the number itself has to be the same on both sides, unlike the claim clamp.
    func testGapsShownIsTheSameNumberOnBothEnds() throws {
        let web = try flatWebCard()
        assertContains(web, "const DECISION_GAPS_SHOWN = \(EvidenceDecisions.gapsShown);",
                       "the number of gaps shown before counting")
    }

    // MARK: what a card that cannot be answered says

    /// A card names the refusal it would meet in the door's own spelling. If one end re-spells a
    /// code, that end stops naming the refusal the server actually sends.
    func testTheRefusalCodesAreSpelledTheSameOnBothEnds() throws {
        let web = try flatWebCard()
        assertDeclares(web, "EVIDENCE_DECISION_ALREADY_DECIDED",
                       EvidenceDecisions.alreadyDecidedRefusal, "the already-decided refusal")
        assertDeclares(web, "EVIDENCE_DECISION_SUPERSEDED", EvidenceDecisions.supersededRefusal,
                       "the superseded refusal")
    }

    /// The three explanations over dead buttons: the same messages, given the same values. They are
    /// the sentences a reader acts on when a card will not take an answer.
    func testTheStaleExplanationsMatchTheWebCard() throws {
        let web = try flatWebCard()
        let later = EvidenceDecisionRow(
            taskId: "t", title: "x", projectId: "p", criterion: nil, evidenceRevision: "12",
            claim: "c", gaps: [], citations: [],
            decidability: EvidenceDecisionDecidability(decidable: true),
            independence: EvidenceDecisionIndependence(independent: true))

        assertContains(web, "return t('projects.evidenceDecisionSuperseded', {", "the superseded explanation")
        assertContains(web, "t('projects.evidenceDecisionAlreadyDecided', { code: EVIDENCE_DECISION_ALREADY_DECIDED })",
                       "the already-decided explanation")
        assertContains(web, "return t('projects.evidenceDecisionUnread');", "the unread explanation")

        let superseded = EvidenceDecisions.staleExplanation(EvidenceDecisionStanding(
            taskId: "t", evidenceRevision: "11", state: .superseded(replacement: later))) ?? ""
        XCTAssertEqual(superseded,
                       "Superseded: this task has submitted version 12 of its evidence since, and the door decides "
                       + "only the latest — any decision about version 11 would be refused "
                       + "(\(EvidenceDecisions.supersededRefusal)). Nothing was recorded here; version 12 has its own card.")
        let decided = EvidenceDecisions.staleExplanation(EvidenceDecisionStanding(
            taskId: "t", evidenceRevision: "11", state: .alreadyDecided)) ?? ""
        XCTAssertTrue(decided.contains("(\(EvidenceDecisions.alreadyDecidedRefusal))"), decided)
        XCTAssertTrue(decided.hasPrefix("Already answered: "), decided)
    }

    // MARK: what an answer leaves behind

    /// The line a recorded answer leaves where it was given, and which action word it quotes.
    func testTheRecordedLineMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let bare = EvidenceDecisions.recordedLine(EvidenceDecisionResult(
            taskId: "t", evidenceRevision: "8", decision: .confirm, decidedAt: "2026-09-10"))
        XCTAssertEqual(bare, "Recorded: Confirm done · rev 8")
        let withNote = EvidenceDecisions.recordedLine(EvidenceDecisionResult(
            taskId: "t", evidenceRevision: "8", decision: .sendBack, note: "N", decidedAt: "2026-09-10"))
        XCTAssertEqual(withNote, "Recorded: Send back · rev 8 — N")
        assertContains(web,
                       "result.decision === 'CONFIRM' ? t('projects.evidenceDecisionConfirm') : t('projects.evidenceDecisionSendBack')",
                       "which action word the recorded line quotes")
        assertContains(web, "? t('projects.evidenceDecisionRecordedNote', { action, revision, note: result.note })",
                       "the reason after a recorded send-back")
        assertContains(web, ": t('projects.evidenceDecisionRecordedLine', { action, revision })", "the recorded line")
    }

    /// The record that outlives the console: what it is called (by whom it was answered), the line
    /// that says which answer to which revision, and the label over a send-back's reason.
    ///
    /// Both ends draw this — the browser in the conversation, the phone in the console — and the
    /// clock is each end's own locale, so it is compared by how the line is put together.
    func testTheReceiptMatchesTheWebCardsWords() throws {
        let web = try flatWebCard()
        assertContains(web, "decided.decidedByType === 'AGENT'", "who recorded the decision")
        assertContains(web, "EVIDENCE_DECISION_AGENT_RECORDED_HEADING = englishT('projects.evidenceDecisionAgentRecorded')",
                       "the heading of one a run recorded")
        assertContains(web, "EVIDENCE_DECISION_RECORDED_HEADING = englishT('projects.evidenceDecisionRecordedHeading')",
                       "the heading of one the owner pressed")
        assertContains(web,
                       "const action = decided.decision === 'CONFIRM' ? t('projects.evidenceDecisionConfirm') : t('projects.evidenceDecisionSendBack');",
                       "which action word the receipt's line quotes")
        assertContains(web, "t('projects.evidenceDecisionRev', { revision: decided.evidenceRevision }),",
                       "the revision on the receipt's line")
        assertContains(web,
                       "t(isConfirm ? 'projects.evidenceReceiptNoteLabel' : 'projects.evidenceReceiptReasonLabel')",
                       "which label the receipt puts over its note")

        for (name, key, words) in [("CONFIRMED", "evidenceReceiptConfirmed", EvidenceDecisions.receiptConfirmed),
                                   ("SENT_BACK", "evidenceReceiptSentBack", EvidenceDecisions.receiptSentBack),
                                   ("OPEN", "evidenceReceiptOpen", EvidenceDecisions.receiptOpen),
                                   ("HIDE", "evidenceReceiptHide", EvidenceDecisions.receiptHide),
                                   ("LOADING", "evidenceReading", EvidenceDecisions.receiptLoading),
                                   ("UNREAD", "evidenceReceiptUnread", EvidenceDecisions.receiptUnread)] {
            assertContains(web, "DECISION_RECEIPT_\(name) = englishT('projects.\(key)')", "the Mac's compact receipt (\(name))")
            XCTAssertEqual(words, OrbitL10n(.en).t("projects.\(key)"))
            XCTAssertNotEqual(OrbitL10n(.zhHans).t("projects.\(key)"), words)
        }
        assertDeclares(web, "DECISION_RECEIPT_PROVENANCE", EvidenceDecisions.receiptProvenance, "the Mac's compact receipt provenance")

        let decided = RecordedEvidenceDecision(
            taskId: "t", title: "T", projectId: nil, evidenceRevision: "8", decision: .confirm,
            note: nil, decidedAt: "2026-09-16T09:45:00.000Z", decidedByType: "USER")
        XCTAssertEqual(EvidenceDecisions.receiptLine(decided),
                       "Confirm done · rev 8 · \(EvidenceDecisions.receiptTime(decided.decidedAt))")
        XCTAssertEqual(EvidenceDecisions.receiptMeta(decided), "· rev 8 · by you")
        assertContains(web, "`· ${t('projects.evidenceDecisionRev', { revision: decided.evidenceRevision })} · ${byWho}`",
                       "the compact receipt's meta")
        assertContains(web, "t(decided.decidedByType === 'AGENT' ? 'projects.evidenceReceiptByAgent' : 'projects.evidenceReceiptByYou')",
                       "who answered it")

        let sentBack = RecordedEvidenceDecision(
            taskId: "t", title: "T", projectId: nil, evidenceRevision: "8", decision: .sendBack,
            note: "n", decidedAt: "2026-09-16T09:45:00.000Z", decidedByType: "USER")
        XCTAssertEqual(EvidenceDecisions.receiptNoteLabel, "Note")
        XCTAssertEqual(EvidenceDecisions.receiptReasonLabel, "Reason")
        XCTAssertEqual(EvidenceDecisions.noteLine(decided, note: "x"), "Note: x")
        XCTAssertEqual(EvidenceDecisions.noteLine(sentBack, note: "n"), "Reason: n")
        XCTAssertEqual(EvidenceDecisions.noteToggle(decided, open: false), "Show the note")
        XCTAssertEqual(EvidenceDecisions.noteToggle(sentBack, open: true), "Hide the reason")
    }

    func testTheSentLineMatchesTheWebCard() throws {
        let web = try flatWebCard()
        assertContains(web, "`${t('projects.evidenceDecisionSentToCoordinator')} · ${decisionReceiptTime(deliveredAt, now, dateLocales(language))}`",
                       "the delivery receipt")
        XCTAssertEqual(EvidenceDecisions.sentToCoordinator, "Sent to the coordinator")
    }

    func testEvidenceDecisionReceiptCardUsesAsciiColonAndApprovalHeaderTypography() throws {
        let root = try repoRoot()
        let approvals = try String(
            contentsOf: root.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift"),
            encoding: .utf8)
        let receiptCard = try XCTUnwrap(
            approvals.components(separatedBy: "private struct EvidenceDecisionReceiptCard: View {").dropFirst().first?
                .components(separatedBy: "\n/// The fourth receipt").first
        )
        XCTAssertTrue(receiptCard.contains(".font(.orbitProse.bold())"),
                      "EvidenceDecisionReceiptCard heading must match ApprovalHeader (.orbitProse.bold())")
        XCTAssertTrue(receiptCard.contains("Text(EvidenceDecisions.noteLine(decided, note: note, l10n: l10n))"),
                      "EvidenceDecisionReceiptCard must format the note through EvidenceDecisions.noteLine")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.evidenceReceiptNote, ["note": .text("x")]), "Note: x",
                       "English evidenceReceiptNote must use ASCII ': ' separator")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.evidenceReceiptReason, ["note": .text("x")]), "Reason: x",
                       "English evidenceReceiptReason must use ASCII ': ' separator")
        XCTAssertFalse(receiptCard.contains("："),
                       "EvidenceDecisionReceiptCard must not contain fullwidth Chinese colon")
    }

    func testSettledFoldSignatureInvalidatesTranscriptRowsMemoKey() throws {
        let root = try repoRoot()
        let consoleModel = try String(
            contentsOf: root.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"),
            encoding: .utf8)
        let consoleView = try String(
            contentsOf: root.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"),
            encoding: .utf8)
        XCTAssertTrue(consoleModel.contains("var settledFoldSignature: [String: SettledExceptionFold.Standing]"),
                      "ConsoleModel must expose settledFoldSignature derived from settledFoldStanding")
        XCTAssertTrue(consoleView.contains("let settledFoldSignature: [String: SettledExceptionFold.Standing]"),
                      "TranscriptRowsMemo.Key must include settledFoldSignature")
        XCTAssertTrue(consoleView.contains("settledFoldSignature: console.settledFoldSignature"),
                      "foldedRows must pass console.settledFoldSignature into TranscriptRowsMemo.Key")
    }
}
