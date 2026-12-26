import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about one weakening proposal, and this is the tripwire that
/// keeps them saying them.
///
/// `CriteriaDecision.swift` copied its visible strings out of `CriteriaDecisionCard.tsx` by hand,
/// the way `EvidenceDecisions` copies `EvidenceDecisionCard`'s. Until that web file landed on main
/// there was nothing here to compare against and the copy was on trust; it has landed, so the trust
/// becomes a check. Nothing in a build catches a heading re-worded at one end only — the Swift
/// client and the browser bundle share no compiler — so the check has to be a test that reads the
/// other end's source and compares the strings.
///
/// Shaped after `EvidenceDecisionCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on
/// exactly the day the thing it watches goes missing.
///
/// The words come from one catalog (`src/shared/locales/*/projects.json`), so what is compared is
/// the KEY each end draws a sentence from — and the sentence is rendered here in English and in
/// Simplified Chinese.
///
/// Not everything on the card is here, and deliberately: the title, the badge and the spelling of
/// the provenance mark differ by end for reasons the file header gives (a phone card header is one
/// line beside a badge). What is asserted is the copy that is meant to be the SAME sentence.
final class CriteriaDecisionCopyParityTests: XCTestCase {

    private static let webCard = "src/web/src/components/CriteriaDecisionCard.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/CriteriaDecision.swift"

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
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        var description: String {
            "\(CriteriaDecisionCopyParityTests.webCard) was not found above this test file. "
                + "OrbitKit's weakening card is one half of a pair; if the web half moved, move "
                + "this check with it rather than deleting it."
        }
    }

    /// The web card's source with its string literals put back together.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` — or, when a seal is spliced into it, as
    /// backtick templates joined the same way — across lines, and where that wrap falls is a
    /// formatting decision while the words are the contract. So adjacent literals are joined
    /// whichever quotes they use, and a value sitting on the line under its `=` is pulled up — which
    /// lets every assertion below name the declaration it is about rather than guess at the wrapping.
    private func flatWebCard() throws -> String {
        let source = try String(contentsOf: try repoRoot().appendingPathComponent(Self.webCard),
                                encoding: .utf8)
        return source
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// The other end declares this constant with exactly these words — the door's refusal codes,
    /// which are spellings and not copy.
    private func assertDeclares(_ web: String, _ name: String, _ value: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains("\(name) = '\(value)'"),
                      "\(what) drifted: the web card no longer declares "
                          + "\(name) as \(value.debugDescription)",
                      file: file, line: line)
    }

    private func swiftSource() throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(Self.swiftCopy), encoding: .utf8)
    }

    /// Both ends name this key: the web as `'projects.key'`, this end as `OrbitL10n.Projects.key`.
    private func assertNamesKey(_ web: String, _ swift: String, _ key: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        let dot = key.firstIndex(of: ".")!
        let namespace = key[..<dot].prefix(1).uppercased() + key[..<dot].dropFirst()
        XCTAssertTrue(web.contains("'\(key)'"), "\(what): the web card no longer draws \(key)",
                      file: file, line: line)
        XCTAssertTrue(swift.contains("OrbitL10n.\(namespace).\(key[key.index(after: dot)...])"),
                      "\(what): this end no longer draws \(key)", file: file, line: line)
    }

    /// …and this end's word is the catalog's, in English and in Chinese.
    private func assertKey(_ web: String, _ swift: String, _ key: String,
                           _ word: (CriteriaDecisions.Words) -> String, _ what: String,
                           file: StaticString = #filePath, line: UInt = #line) {
        assertNamesKey(web, swift, key, what, file: file, line: line)
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(word(CriteriaDecisions.Words(en)), en.t(key), what, file: file, line: line)
        XCTAssertEqual(word(CriteriaDecisions.Words(zh)), zh.t(key), what, file: file, line: line)
        XCTAssertNotEqual(zh.t(key), en.t(key), "\(what) has no Chinese", file: file, line: line)
    }

    /// A sentence the web end composes around interpolations, matched as the template it writes.
    private func assertContains(_ web: String, _ needle: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(needle),
                      "\(what) drifted: the web card no longer contains \(needle.debugDescription)",
                      file: file, line: line)
    }

    // MARK: the words on the card

    /// The heading in each of the three states, and the two answers.
    func testTheHeadingsAndActionsMatchTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        let keys: [(String, (CriteriaDecisions.Words) -> String, String)] = [
            ("projects.criteriaDecisionHeading", \.liveHeading, "the heading of a live card"),
            ("projects.criteriaDecisionStaleHeading", \.staleHeading, "the heading of a card that can no longer be answered"),
            ("projects.criteriaDecisionUnreadHeading", \.unreadHeading, "the heading of a card that could not be re-read"),
            ("projects.criteriaDecisionRefusedHeading", \.refusedHeading, "the heading of a card refused at another end"),
            ("projects.criteriaDecisionApprovedHeading", \.approvedHeading, "the heading of a card approved at another end"),
            ("projects.criteriaDecisionApprove", \.approveLabel, "the approve action"),
            ("projects.criteriaDecisionRefuse", \.refuseLabel, "the refuse action"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }
        XCTAssertEqual([CriteriaDecisions.liveHeading, CriteriaDecisions.approveLabel, CriteriaDecisions.refuseLabel],
                       ["A weakening change to this project’s ruler needs your decision", "Approve & re-seal", "Refuse"])
    }

    /// The two paragraphs, which are the ones a reader actually acts on — what refusing does NOT
    /// stop, and why a stale card shows nothing.
    func testTheTwoParagraphsMatchWordForWord() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        assertKey(web, swift, "projects.criteriaDecisionNothingOnHold", \.nothingIsOnHold,
                  "the line saying what is not at stake")
        assertKey(web, swift, "projects.criteriaDecisionGone", \.goneBody, "the body of a stale card")
    }

    /// What a card answered at another end says about the answer — the sentence the account owner
    /// could not find on a dimmed card on 2026-09-11 — by the same keys, with the same seals and
    /// refusal spliced in, in English and in Chinese.
    func testWhatACardAnsweredAtAnotherEndSaysMatchesWordForWord() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        let base = "deadbeefcafedeadbeefcafe"
        let resulting = "facadebeadedfacadebeaded"
        func said(_ decision: CriteriaDecisionAnswer, _ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
            let read = PendingCriteriaDecisionQueue(
                readAt: "2026-09-11T15:41:00.000Z", projectId: "p", count: 0, decidableCount: 0,
                pending: [],
                settled: [SettledCriteriaDecision(
                    intentId: "i", decision: decision, decidedAt: "2026-09-11T15:40:00.000Z",
                    baseSeal: base, resultingSeal: decision == .approve ? resulting : base)])
            return CriteriaDecisions.staleExplanation(
                CriteriaDecisions.standing(queue: read, intentId: "i"), l10n: l10n) ?? ""
        }
        for key in ["criteriaDecisionStaleBase", "criteriaDecisionStaleBaseAction", "criteriaDecisionStaleSuperseded",
                    "criteriaDecisionStaleRefused", "criteriaDecisionStaleApproved", "criteriaDecisionStaleAnswered",
                    "criteriaDecisionStaleUnread"] {
            assertNamesKey(web, swift, "projects.\(key)", "a stale card's explanation")
        }
        assertContains(web, "refusal: CRITERIA_DECISION_ALREADY_SETTLED,",
                       "the refusal a card answered at another end names")
        let short = CriteriaDecisions.shortSeal(base), shortResulting = CriteriaDecisions.shortSeal(resulting)
        XCTAssertEqual(said(.reject), "Refused at another end. Nothing was applied: the criteria on record stayed as they "
                           + "were, and the seal stayed \(short). A decision sent from this card now would be refused "
                           + "with \(CriteriaDecisions.alreadySettledRefusal).")
        XCTAssertEqual(said(.approve), "Approved at another end. The weakening was applied: the ruler moved, and the seal "
                           + "went from \(short) to \(shortResulting). A decision sent from this card now would be "
                           + "refused with \(CriteriaDecisions.alreadySettledRefusal).")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(said(.approve, zh), zh.t(OrbitL10n.Projects.criteriaDecisionStaleApproved, [
            "base": .text(short), "resulting": .text(shortResulting),
            "refusal": .text(CriteriaDecisions.alreadySettledRefusal)]))
        XCTAssertNotEqual(said(.reject, zh), said(.reject))
    }

    /// The record an answered proposal leaves: what it is called, and the sentence that says which
    /// way it went.
    ///
    /// Both ends draw this card — the browser in the conversation the question was asked in, the
    /// phone in the console that coordinates the project — and a reader who answers on one and reads
    /// on the other must not be told two different things. The line's clock is the reader's own
    /// locale at each end, so it is passed in as the key's `{time}`.
    func testTheReceiptMatchesTheWebCardsWords() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        assertKey(web, swift, "sessions.approvalDecisionRecorded", \.recordedHeading, "the heading of a receipt")
        assertNamesKey(web, swift, "projects.criteriaDecisionApprovedByYou", "what an approval's receipt says")
        assertNamesKey(web, swift, "projects.criteriaDecisionRefusedByYou", "what a refusal's receipt says")

        let settled = SettledCriteriaDecision(
            intentId: "i", decision: .approve, decidedAt: "2026-09-11T15:40:00.000Z",
            baseSeal: "deadbeefcafedeadbeefcafe", resultingSeal: "facadebeadedfacadebeaded")
        let clock = CriteriaDecisions.receiptClock(settled.decidedAt)
        XCTAssertEqual(CriteriaDecisions.receiptLine(settled), "✓ Approved by you at \(clock)")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(CriteriaDecisions.receiptLine(settled, l10n: zh),
                       zh.t(OrbitL10n.Projects.criteriaDecisionApprovedByYou, ["time": .text(clock)]))
    }

    /// This end's own words for the card's header: the provenance note, the badge in each dead
    /// state and the meta line (a phone card header is one line beside a badge, so they are not the
    /// browser's). Catalog words all the same.
    func testTheHeaderWordsRenderInBothLanguages() throws {
        let swift = try swiftSource()
        for key in ["criteriaDecisionProvenanceNote", "criteriaDecisionBadgeSealMoved", "criteriaDecisionBadgeReplaced",
                    "criteriaDecisionBadgeApproved", "criteriaDecisionBadgeRefused", "criteriaDecisionBadgeSettled",
                    "criteriaDecisionBadgeUnread", "criteriaDecisionMetaMark", "criteriaDecisionMetaUnchanged",
                    "criteriaDecisionMetaMoved"] {
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "CriteriaDecision.swift is missing \(key)")
            // The three meta sentences take their parts as arguments; render them with some.
            let args: [String: OrbitL10n.Argument] = ["label": "L", "note": "n", "mark": "M",
                                                      "seal": "s1", "current": "s2"]
            XCTAssertNotEqual(OrbitL10n(.zhHans).t("projects.\(key)", args),
                              OrbitL10n(.en).t("projects.\(key)", args), key)
        }
        XCTAssertEqual(CriteriaDecisions.title, "Weaken this ruler?")
        XCTAssertEqual(CriteriaDecisions.liveBadge, "criteria")
        XCTAssertEqual(CriteriaDecisions.provenanceLabel, "From Orbit")
        let unread = CriteriaDecisionStanding(intentId: "i", state: .unread)
        XCTAssertEqual(CriteriaDecisions.badge(unread), "unread")
        XCTAssertEqual(CriteriaDecisions.meta(unread), "From Orbit — not the requesting agent.")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(CriteriaDecisions.badge(unread, l10n: zh), zh.t(OrbitL10n.Projects.criteriaDecisionBadgeUnread))
        XCTAssertEqual(CriteriaDecisions.Words(zh).title, zh.t(OrbitL10n.Sessions.approvalCriteriaWeaken))
        XCTAssertNotEqual(CriteriaDecisions.meta(unread, l10n: zh), CriteriaDecisions.meta(unread))
    }

    /// Where the answer went, which the window that pressed adds to its receipt (catalog-key parity).
    func testTheReplyClauseMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        for key in ["criteriaReplySent", "criteriaReplyOnTask", "criteriaReplySessionGone",
                    "criteriaReplySessionEnded", "criteriaReplyDeliveryFailed", "criteriaReplyNotSent",
                    "criteriaReplyWhere"] {
            assertNamesKey(web, swift, "projects.\(key)", "the receipt's reply clause (\(key))")
        }
        let at = "2026-09-11T15:40:00.000Z"
        let clock = CriteriaDecisions.receiptClock(at)
        let told = try JSONDecoder().decode(CriteriaDecisionReply.self, from: Data(
            #"{"channel":"SESSION","sessionId":"s","sessionTitle":"Fix login","turnId":"t","sentAt":"\#(at)"}"#.utf8))
        XCTAssertEqual(CriteriaDecisions.replyClause(told)?.lead, CriteriaDecisions.replySentToSession)
        XCTAssertEqual(CriteriaDecisions.replyClause(told)?.rest, " (Fix login) at \(clock)")
        XCTAssertEqual(CriteriaDecisions.replyClause(.init(channel: "NOT_SENT", reason: "SESSION_GONE"))?.rest,
                       CriteriaDecisions.replyNotSent["SESSION_GONE"])
        XCTAssertNil(CriteriaDecisions.replyClause(.init(channel: "ELSEWHERE")))
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(CriteriaDecisions.replyClause(told, l10n: zh)?.lead, zh.t(OrbitL10n.Projects.criteriaReplySent))
        XCTAssertNotEqual(CriteriaDecisions.replyClause(told, l10n: zh)?.lead, CriteriaDecisions.replySentToSession)
    }

    // MARK: the words the diff is said in

    /// The vocabulary for what a proposal does to a criterion.
    ///
    /// This is the half the two ends are most likely to drift on, because it is said three times on
    /// each card — as the badge on a row, as the word the summary counts in, and in the line over
    /// the fold — and a client that re-worded only the badge would go on counting in the old word.
    func testTheDiffVocabularyMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        let keys: [(String, (CriteriaDecisions.Words) -> String, String)] = [
            ("projects.criteriaDecisionWordReworded", \.rewordedWord, "the word a rewrite is called"),
            ("projects.criteriaDecisionWordDropped", \.droppedWord, "the word a removal is called"),
            ("projects.criteriaDecisionWordAdded", \.addedWord, "the word an addition is called"),
            ("projects.criteriaDecisionRewordedLabel", \.rewordedLabel, "the badge on a rewritten criterion"),
            ("projects.criteriaDecisionAddedLabel", \.addedLabel, "the badge on a criterion being added"),
            ("projects.criteriaDecisionDroppedLabel", \.droppedLabel, "the badge on a criterion being dropped"),
            ("projects.criteriaDecisionMethod", \.methodLabel, "what a rewritten procedure is labelled"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }
        // The counts the summary is said in.
        for key in ["criteriaDecisionCountReworded", "criteriaDecisionCountDropped", "criteriaDecisionCountAdded",
                    "criteriaDecisionSummary"] {
            assertNamesKey(web, swift, "projects.\(key)", "the summary's counts")
        }
    }

    /// What the two marks on a rewritten line mean.
    ///
    /// It replaced `on record now`, which is the label the two versions used to be told apart by
    /// when they were two paragraphs. A rewrite is one line now, and this legend is the ONLY thing
    /// on either card that says what a strikethrough means — so an end that re-words it while the
    /// other does not leaves one set of readers guessing at a mark nothing explains.
    func testTheLegendForTheTwoMarksMatchesTheWebCard() throws {
        let web = try flatWebCard()
        assertKey(web, try swiftSource(), "projects.criteriaDecisionLegend", \.inlineDiffLegend,
                  "the legend for the strikethrough and the underline")
    }

    /// The line that says how much of the ruler is being left alone, and the two it can be missing.
    ///
    /// It is the sentence the whole fold rests on: a reader shown three rows and no count cannot
    /// tell a proposal that reworded three criteria from one that replaced the set with three. It
    /// is one plural message at both ends, so neither can say "5 criterion".
    func testTheLineOverTheFoldMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        assertNamesKey(web, swift, "projects.criteriaDecisionUnchangedLine", "the fold's line")
        XCTAssertEqual(CriteriaDecisions.unchangedLine(1), "1 criterion is unchanged by this proposal")
        XCTAssertEqual(CriteriaDecisions.unchangedLine(5), "5 criteria are unchanged by this proposal")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(CriteriaDecisions.unchangedLine(5, l10n: zh),
                       zh.t(OrbitL10n.Projects.criteriaDecisionUnchangedLine, ["count": .number(5)]))
        assertKey(web, swift, "projects.criteriaDecisionUnreadable", \.changeSummaryUnreadable,
                  "what a proposal nothing could be read out of says")
        assertKey(web, swift, "projects.criteriaDecisionNothingMoves", \.changeSummaryNothingMoves,
                  "what a restatement that moved nothing says")
    }

    // MARK: what the card reports the door said

    /// A card names the refusal it would meet in the door's own spelling. If one end re-spells a
    /// code, that end stops recognising the refusal the server sends and says nothing about it.
    func testTheRefusalCodesAreSpelledTheSameOnBothEnds() throws {
        let web = try flatWebCard()

        assertDeclares(web, "CRITERIA_DECISION_BASE_SEAL_MOVED",
                       CriteriaDecisions.baseSealMovedRefusal, "the base-seal-moved refusal")
        assertDeclares(web, "CRITERIA_DECISION_ALREADY_SETTLED",
                       CriteriaDecisions.alreadySettledRefusal, "the already-settled refusal")
    }

    /// The receipt's fold "What this approved · …" (web `SettledProposal` / `SettledDiff`): its two
    /// leads, the tail of its line, and the sentences under its rows.
    func testTheReceiptFoldMatchesTheWebCardsWords() throws {
        let web = try flatWebCard()
        let swift = try swiftSource()
        let keys: [(String, (CriteriaDecisions.Words) -> String, String)] = [
            ("projects.criteriaSettledApprovedLead", \.settledApprovedLead, "the lead of an approval's fold"),
            ("projects.criteriaSettledRefusedLead", \.settledRefusedLead, "the lead of a refusal's fold"),
            ("projects.criteriaSettledNoBeforeWords", \.settledNoBeforeWords, "the note that the proposal's side is one side"),
            ("projects.criteriaSettledNothingApplied", \.settledNothingApplied, "the note a refusal leads with"),
            ("projects.criteriaSettledWordsGone", \.settledDroppedWordsGone, "a dropped criterion's row"),
        ]
        for (key, word, what) in keys { assertKey(web, swift, key, word, what) }
        for key in ["criteriaSettledUnchanged", "criteriaSettledOneReworded", "criteriaSettledOneAdded",
                    "criteriaSettledOneDropped"] {
            assertNamesKey(web, swift, "projects.\(key)", "the fold's line")
        }
    }
}
