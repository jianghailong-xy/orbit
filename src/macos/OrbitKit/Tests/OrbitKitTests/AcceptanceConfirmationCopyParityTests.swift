import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about the settlement confirmation, and this is the tripwire
/// that keeps them saying them.
///
/// The browser drew the question on a project page only, while this client already drew it into
/// the coordinator conversation; since 2026-09-11 the browser draws it there too, as
/// `AcceptanceConfirmationCard.tsx`, with its sentences copied out of `AcceptanceConfirmations` by
/// hand. Nothing in a build catches a sentence re-worded at one end only — the Swift client and the
/// browser bundle share no compiler — so the check is a test that reads the other end's source.
///
/// Shaped after `CriteriaDecisionCopyParityTests` and `EvidenceDecisionCopyParityTests`, including the
/// part that matters most: a missing counterpart is a FAILURE and never an `XCTSkip`. A check that
/// quietly opts out reports green on exactly the day the thing it watches goes missing.
///
/// The words come from one catalog (`src/shared/locales/*/projects.json`, `sessions.json`), so what
/// is compared is the KEY each end draws a sentence from — and the sentence is rendered here in
/// English and in Simplified Chinese. The one paragraph an agent reads (`planChangeContext`) stays
/// English at both ends and is still compared whole, with sentinel values put back as the web
/// template's own interpolations. One
/// thing is NOT compared, deliberately: the browser card's `FROM ORBIT` badge and its tooltip,
/// which that end draws in the card's head the way its other two Orbit cards do. This end has no
/// badge on this card, and nothing else about the card differs.
///
/// The second action's word is compared next door and on purpose: both ends take it from the one
/// constant three other controls already use (`Approvals.chatAction` here,
/// `OWNER_SEND_BACK_ACTION` there, pinned by `OwnerConfirmationCopyParityTests`). What is asserted
/// here is only that this card still reaches for that shared word rather than declaring a fourth
/// name for the same thing.
final class AcceptanceConfirmationCopyParityTests: XCTestCase {

    private static let webCard = "src/web/src/components/AcceptanceConfirmationCard.tsx"
    private static let console = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/CriteriaDecision.swift"

    /// Sentinels that cannot occur inside each other or inside any sentence: a count with no digit
    /// the copy uses, two seals made of letters only, and a project title made of neither.
    private static let count = 23
    private static let current = "deadbeefcafe" + String(repeating: "d", count: 52)
    private static let prior = "facadebeaded" + String(repeating: "f", count: 52)
    private static let project = "Aurora"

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
        case missing(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(AcceptanceConfirmationCopyParityTests.webCard) was not found above this "
                    + "test file. OrbitKit's settlement confirmation is one half of a pair; if the web "
                    + "half moved, move this check with it rather than deleting it."
            case .missing(let relative):
                return "\(relative) was not found. The native card keeps one of its words outside "
                    + "OrbitKit; if it moved, move this check with it rather than deleting it."
            }
        }
    }

    private func source(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    /// The web card's source with its string literals put back together.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` or as template literals across lines, and
    /// where that wrap falls is a formatting decision while the words are the contract. So adjacent
    /// literals are joined whichever quotes they use, and a value sitting on the line under its `=`
    /// is pulled up.
    private func flatWebCard() throws -> String {
        try source(Self.webCard)
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// One word both ends draw from the catalog: the web names the key, this end's source names it
    /// as `OrbitL10n.<Namespace>.<name>`, and this end's word is the catalog's in both languages.
    private func assertKey(_ web: String, _ swift: String, _ key: String,
                           _ word: (AcceptanceConfirmations.Words) -> String, _ what: String,
                           file: StaticString = #filePath, line: UInt = #line) {
        assertNamesKey(web, swift, key, what, file: file, line: line)
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(word(AcceptanceConfirmations.Words(en)), en.t(key), what, file: file, line: line)
        XCTAssertEqual(word(AcceptanceConfirmations.Words(zh)), zh.t(key), what, file: file, line: line)
        XCTAssertNotEqual(zh.t(key), en.t(key), "\(what) has no Chinese", file: file, line: line)
    }

    /// Both ends name this key: the web as `'ns.key'`, this end as `OrbitL10n.Ns.key`.
    private func assertNamesKey(_ web: String, _ swift: String, _ key: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        let dot = key.firstIndex(of: ".")!
        let namespace = key[..<dot].prefix(1).uppercased() + key[..<dot].dropFirst()
        XCTAssertTrue(web.contains("'\(key)'"), "\(what): the web card no longer draws \(key)",
                      file: file, line: line)
        XCTAssertTrue(swift.contains("OrbitL10n.\(namespace).\(key[key.index(after: dot)...])"),
                      "\(what): this end no longer draws \(key)", file: file, line: line)
    }

    /// The other end writes this sentence as one template literal, interpolations and all.
    private func assertTemplate(_ web: String, _ rendered: String, _ values: [(String, String)],
                                _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let template = values.reduce(rendered) { text, pair in
            text.replacingOccurrences(of: pair.0, with: pair.1)
        }
        XCTAssertTrue(web.contains("`\(template)`"),
                      "\(what) drifted: the web card no longer contains `\(template)`",
                      file: file, line: line)
    }

    private func standing(_ state: StandardSetConfirmationStanding.State)
        -> StandardSetConfirmationStanding {
        let material = (0..<Self.count).map {
            ConfirmedCriterionVersion(definitionId: "d\($0)", revision: 1, contentHash: "h\($0)")
        }
        let recorded = RecordedStandardSetConfirmation(
            criteriaDigest: state == .confirmed ? Self.current : Self.prior,
            criteriaMaterial: material,
            confirmedAt: "2026-09-11T03:00:00.000Z", confirmedById: "u1")
        return StandardSetConfirmationStanding(
            state: state,
            confirmed: state == .confirmed,
            currentVersion: StandardSetVersion(digest: Self.current, material: material),
            confirmation: state == .unconfirmed ? nil : recorded)
    }

    /// The confirmation the standing of that state has on record. Every recorded sentence is about
    /// this row — the count and the seal somebody signed — so the fixture builds it once here.
    private func recorded(_ state: StandardSetConfirmationStanding.State)
        -> RecordedStandardSetConfirmation {
        standing(state).confirmation!
    }

    private var count: String { "\(Self.count)" }
    private var currentSeal: String { CriteriaDecisions.shortSeal(Self.current) }
    private var priorSeal: String { CriteriaDecisions.shortSeal(Self.prior) }

    // MARK: the words on the card

    func testTheTitleAndTheActionsMatchTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        assertKey(web, swift, "sessions.approvalCriteriaDoneWhen", \.title, "the card's title")
        assertKey(web, swift, "projects.startProjectAction", \.startLabel, "the action that starts the project")
        assertKey(web, swift, "common.showLess", \.showLessLabel, "the reading toggle once the criteria are open")
        assertNamesKey(web, swift, "projects.confirmReadAll", "the reading toggle")
        XCTAssertEqual(AcceptanceConfirmations.title, "When is this project done?")
        XCTAssertEqual(AcceptanceConfirmations.startLabel, "Start the project")
        XCTAssertEqual(AcceptanceConfirmations.readLabel(count: Self.count), "Read all \(count) in full")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.readLabel(count: Self.count, l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmReadAll, ["count": .text(count)]))

        // The second action, at both ends, is the word three other controls already use. A card
        // that declared its own would be the fourth name for one thing.
        XCTAssertTrue(web.contains("{t('sessions.ownerRequestChat')}"),
                      "the web card no longer takes its second action's word from the key the "
                          + "other composer handoffs share (`Approvals.chatAction` at this end)")
        XCTAssertEqual(OwnerConfirmations.sendBackAction, Approvals.chatAction,
                       "and that word is the one this end's card reaches for")
    }

    /// The line that says which project, how many conditions, where the project stands, where its
    /// confirmation stands and which version — and the one it says instead when the standing could
    /// not be read.
    func testTheMetaLineMatchesTheWebCardWhole() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        // Where the PROJECT stands, off its own `startedAt` — three words, because a read that did
        // not answer is neither of the other two.
        assertKey(web, swift, "projects.confirmStateNotStarted", \.notStarted,
                  "where a project nobody has started stands")
        assertKey(web, swift, "projects.confirmStateStarted", \.started,
                  "where a project that is handing work out stands")
        assertKey(web, swift, "projects.confirmStateStartNotRead", \.startNotRead,
                  "what the line says when the project itself could not be read")
        // And where the CONFIRMATION stands, off the standing. The second field exists because the
        // first stopped answering both: an unconfirmed project may well have been started.
        assertKey(web, swift, "projects.confirmStateConfirmed", \.confirmed, "a set somebody has confirmed")
        assertKey(web, swift, "projects.confirmStateChangedSince", \.changedSinceConfirmed,
                  "a set whose criteria moved under the confirmation")
        assertKey(web, swift, "projects.confirmStateNobodySaidDone", \.nobodySaidDone,
                  "a set nobody has ever confirmed")
        // The count, then where the project stands, then where the confirmation does, then the
        // seal: order is the copy here, not just the words — and it is the catalog's.
        assertNamesKey(web, swift, "projects.confirmMeta", "the meta line")
        assertNamesKey(web, swift, "projects.confirmMetaUnread", "the meta line of a standing that could not be read")
        XCTAssertEqual(AcceptanceConfirmations.meta(standing(.unconfirmed), started: false, projectTitle: Self.project),
                       "\(Self.project) · \(count) criteria · not started · nobody has said what done means · seal \(currentSeal)")
        XCTAssertEqual(AcceptanceConfirmations.meta(nil, started: nil, projectTitle: Self.project),
                       "\(Self.project) — the standing could not be read just now.")
        let zh = OrbitL10n(.zhHans)
        let words = AcceptanceConfirmations.Words(zh)
        XCTAssertEqual(AcceptanceConfirmations.meta(standing(.stale), started: true, projectTitle: Self.project, l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmMeta, [
                           "project": .text(Self.project), "count": .text(count), "stands": .text(words.started),
                           "asked": .text(words.changedSinceConfirmed), "seal": .text(currentSeal)]))
    }

    /// The one paragraph the card keeps: what starting binds the project to, and what ends it.
    func testTheParagraphAboutStartingMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        assertKey(web, swift, "projects.confirmChangedSince", \.changedSince,
                  "the sentence saying a confirmation no longer stands")
        for key in ["projects.confirmExplainsStart", "projects.confirmExplainsRunning", "projects.confirmExplainsAgain"] {
            assertNamesKey(web, swift, key, "what confirming binds the project to")
        }
        XCTAssertEqual(AcceptanceConfirmations.startExplanation(count: Self.count, standing: standing(.unconfirmed)),
                       "Once this starts, Orbit derives done from these \(count) and from nothing else. "
                           + "Editing any criterion ends this confirmation and Orbit will ask again.")

        // And a second asking opens by saying why, with the space that separates the two sentences.
        XCTAssertTrue(
            AcceptanceConfirmations.startExplanation(count: Self.count, standing: standing(.stale))
                .hasPrefix(AcceptanceConfirmations.changedSince + " "),
            "a stale standing must open by saying why it is being asked again")
        XCTAssertTrue(web.contains("t('projects.confirmExplainsAgain', { changed: t('projects.confirmChangedSince'), explains })"),
                      "the web card no longer opens a stale card with that sentence")
        let zh = OrbitL10n(.zhHans)
        let explains = zh.t(OrbitL10n.Projects.confirmExplainsStart, ["count": .text(count)])
        XCTAssertEqual(AcceptanceConfirmations.startExplanation(count: Self.count, standing: standing(.stale), l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmExplainsAgain,
                            ["changed": .text(zh.t(OrbitL10n.Projects.confirmChangedSince)), "explains": .text(explains)]))
    }

    /// The two explanations over a dead button: they are the sentences a reader acts on when the
    /// card will not take a confirmation.
    func testTheStaleExplanationsMatchTheWebCardWordForWord() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        assertNamesKey(web, swift, "projects.confirmUnreadExplanation", "why a card that could not be re-read offers nothing")
        assertNamesKey(web, swift, "projects.confirmAlreadyConfirmed", "why a card confirmed at another end offers nothing")
        XCTAssertTrue(AcceptanceConfirmations.staleExplanation(nil)?.hasPrefix(
            "This card could not be re-read just now, so the version it would confirm cannot be named") == true)
        XCTAssertEqual(AcceptanceConfirmations.staleExplanation(standing(.confirmed)),
                       "Already confirmed, at another end, for seal \(currentSeal) — the version standing now. "
                           + "There is nothing left to answer here; editing any criterion ends that confirmation "
                           + "and Orbit will ask again.")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.staleExplanation(nil, l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmUnreadExplanation))
        XCTAssertEqual(AcceptanceConfirmations.staleExplanation(standing(.confirmed), l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmAlreadyConfirmed, ["seal": .text(currentSeal)]))
    }

    /// The line a confirmation records: the count of the set that was SIGNED — which is the point
    /// of reading it off the record and not off the standing. The seal of the version signed moved
    /// into the fold, where it is proof rather than the headline (`acceptanceReceiptSeal`), so it
    /// is asserted on a confirmation whose set has since moved.
    func testTheLineAConfirmationLeavesMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        assertNamesKey(web, swift, "sessions.approvalReceiptStarted", "the line a start leaves where it was pressed")
        assertNamesKey(web, swift, "sessions.approvalReceiptSeal", "the fold's seal line")
        XCTAssertEqual(AcceptanceConfirmations.confirmedLine(recorded(.confirmed)),
                       "You started the project on \(count) criteria")
        let sealLine = AcceptanceConfirmations.receiptSeal(recorded(.stale))
        XCTAssertEqual(sealLine, "Seal \(priorSeal)")
        XCTAssertFalse(sealLine.contains(currentSeal),
                       "the record must name the version somebody signed, not the one standing now")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.confirmedLine(recorded(.confirmed), l10n: zh),
                       zh.t(OrbitL10n.Sessions.approvalReceiptStarted, ["count": .text(count)]))
        XCTAssertEqual(AcceptanceConfirmations.receiptSeal(recorded(.stale), l10n: zh),
                       zh.t(OrbitL10n.Sessions.approvalReceiptSeal, ["seal": .text(priorSeal)]))
    }

    /// …and what every OTHER confirmation leaves: the project was running already, so the record
    /// says it was confirmed rather than started — with what that version changed since the
    /// confirmation before it, which the record now keeps (`changes`), so every device and every
    /// reload says the same. Which of the two a record says is the record's own `startedWith`, at
    /// both ends.
    func testTheLineAReConfirmationLeavesMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)
        let line = AcceptanceConfirmations.reconfirmedLine(recorded(.confirmed))
        assertNamesKey(web, swift, "sessions.approvalReceiptConfirmed", "the line a re-confirmation leaves")
        assertNamesKey(web, swift, "projects.confirmReceiptUnchanged", "how many criteria stayed as they were")
        XCTAssertEqual(line, "You confirmed \(count) criteria")

        // What the press changed is the record's own fact now, not the pressing window's memory —
        // the words are the change card's own counts (`criteriaChangeSummary` in the browser).
        let moved = RecordedStandardSetConfirmation(
            criteriaDigest: Self.current, criteriaMaterial: recorded(.confirmed).criteriaMaterial,
            confirmedAt: "2026-09-11T03:00:00.000Z", confirmedById: "u1",
            changes: CriteriaChangesSinceConfirmed(
                added: [CriterionAddedSinceConfirmed(key: "k23", ordinal: 23, text: "…")],
                unchanged: [1, 2, 3, 4, 5, 6]))
        XCTAssertEqual(AcceptanceConfirmations.reconfirmedLine(moved),
                       "You confirmed \(Self.count) criteria · 1 new, 6 unchanged")
        XCTAssertTrue(web.contains("return summary ? `${line} · ${summary}` : line;"),
                      "the web no longer appends the change summary to the re-confirmation line")
        XCTAssertTrue(web.contains("criteriaChangeSummary({"),
                      "whose words are the change card's own summary")
        for key in ["criteriaChangeCountNew", "criteriaChangeCountStricter", "criteriaChangeCountRevised",
                    "criteriaChangeRemoved"] {
            XCTAssertTrue(try source("src/web/src/lib/projectStart.ts").contains("'projects.\(key)'"), key)
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), key)
        }
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.reconfirmedLine(moved, l10n: zh),
                       zh.t(OrbitL10n.Sessions.approvalReceiptConfirmed, ["count": .text(count)]) + " · "
                           + zh.t(OrbitL10n.Projects.criteriaChangeCountNew, ["count": "1"])
                           + zh.t(OrbitL10n.Sessions.ownerRequestListSeparator)
                           + zh.t(OrbitL10n.Projects.confirmReceiptUnchanged, ["count": "6"]))
        XCTAssertEqual(AcceptanceConfirmations.reconfirmedLine(
                           RecordedStandardSetConfirmation(
                               criteriaDigest: Self.current,
                               criteriaMaterial: recorded(.confirmed).criteriaMaterial,
                               confirmedAt: "2026-09-11T03:00:00.000Z", confirmedById: "u1",
                               changes: CriteriaChangesSinceConfirmed())),
                       line, "a confirmation that changed nothing says the count alone")

        XCTAssertTrue(web.contains("return confirmation.startedWith"),
                      "the web no longer picks the receipt's line off the record's own start")
        XCTAssertTrue(web.contains("? acceptanceConfirmedLine(confirmation, t, decidedBy)"))
        XCTAssertTrue(web.contains(": acceptanceReconfirmedLine(confirmation, t, decidedBy)"))
        XCTAssertEqual(AcceptanceConfirmations.receiptLine(recorded(.confirmed)), line,
                       "a record that started nothing says confirmed")
        let start = RecordedStandardSetConfirmation(
            criteriaDigest: Self.current, criteriaMaterial: recorded(.confirmed).criteriaMaterial,
            confirmedAt: "2026-09-11T03:00:00.000Z", confirmedById: "u1",
            startedWith: ProjectStartRecord(settings: ProjectStartSettings(
                line: .main, automatic: true, maxConcurrentTasks: 3)))
        XCTAssertEqual(AcceptanceConfirmations.receiptLine(start),
                       AcceptanceConfirmations.confirmedLine(start),
                       "and one that started the project says started")

        // A start's record carries the settings it left, the owner's changes marked, at both ends.
        XCTAssertTrue(web.contains("settings={started.settings}"),
                      "the web receipt no longer draws the settings a start recorded")
        XCTAssertTrue(web.contains("differs={started.differsFromRequest}"),
                      "or no longer marks which of them the owner changed")
    }

    // MARK: the fold — what the confirmation was about

    /// The fold's words: its two toggle labels, the missing-words line, the tags, both notes and
    /// the seal line, drawn from the keys the web receipt draws them from
    /// (`AcceptanceReceiptFold`, docs/mocks/acceptance-receipt-fold).
    func testTheFoldWordsMatchTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        // The toggle, closed and open: the count is the thing confirmed, in both.
        assertNamesKey(web, swift, "sessions.approvalReceiptOpen", "the fold's toggle, closed")
        XCTAssertEqual(AcceptanceConfirmations.receiptOpenLabel(count: Self.count),
                       "What this confirmed · \(count) criteria")
        XCTAssertEqual(AcceptanceConfirmations.receiptOpenLabel(count: 1),
                       "What this confirmed · 1 criterion")
        assertKey(web, swift, "sessions.approvalReceiptHide", \.receiptCloseLabel, "the fold's toggle, open")
        assertKey(web, swift, "sessions.approvalReceiptWordsGone", \.receiptWordsGone,
                  "a criterion whose confirmed words nothing kept")
        assertKey(web, swift, "sessions.approvalReceiptTagNew", \.receiptTagNew,
                  "the tag on a criterion this confirmation added")
        assertKey(web, swift, "sessions.approvalReceiptTagEdited", \.receiptTagEdited, "the tag on one that moved since")
        assertKey(web, swift, "sessions.approvalReceiptTagRemoved", \.receiptTagRemoved, "and on one that is gone")

        // The note under a record older than keeping the words, and how many words are gone.
        assertKey(web, swift, "sessions.approvalReceiptNotKept", \.receiptWordingNotKept,
                  "the note under a record older than keeping the words")
        assertNamesKey(web, swift, "sessions.approvalReceiptNotKeptGone", "how many words are gone")
        XCTAssertEqual(AcceptanceConfirmations.receiptWordsGoneSentence(1),
                       " One criterion has changed since and its old words are gone.")
        XCTAssertEqual(AcceptanceConfirmations.receiptWordsGoneSentence(2),
                       " 2 criteria have changed since and their old words are gone.")

        // The note under a record whose words were kept, once some of them have moved: which, by
        // number, ascending.
        assertNamesKey(web, swift, "sessions.approvalReceiptMovedOne", "the note naming one moved criterion")
        assertNamesKey(web, swift, "sessions.approvalReceiptMovedMany", "the note naming several")
        XCTAssertEqual(AcceptanceConfirmations.receiptMovedNote([3]),
                       "These are the words you confirmed. Criterion 3 has changed since; Orbit asks about the "
                           + "criteria standing now on its own card.")
        XCTAssertEqual(AcceptanceConfirmations.receiptMovedNote([5, 2, 3]),
                       "These are the words you confirmed. Criteria 2, 3 and 5 have changed since; Orbit asks "
                           + "about the criteria standing now on its own card.")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.receiptOpenLabel(count: 1, l10n: zh),
                       zh.t(OrbitL10n.Sessions.approvalReceiptOpen, ["count": .number(1)]))
        XCTAssertEqual(AcceptanceConfirmations.receiptMovedNote([5, 2, 3], l10n: zh),
                       zh.t(OrbitL10n.Sessions.approvalReceiptMovedMany, [
                           "ordinals": .text("2" + zh.t(OrbitL10n.Sessions.ownerRequestListSeparator) + "3"),
                           "last": "5"]))
        XCTAssertNotEqual(AcceptanceConfirmations.receiptWordsGoneSentence(2, l10n: zh),
                          AcceptanceConfirmations.receiptWordsGoneSentence(2))
    }

    /// The record itself: what it is headed, and the stamp under it saying who signed it and when.
    func testTheReceiptAConfirmationLeavesMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        assertKey(web, swift, "sessions.approvalDecisionRecorded", \.receiptHeading,
                  "what the record of a confirmation is headed")
        // Both ends point at this row by id from elsewhere, so the id is one vocabulary: the row the
        // native transcript draws carries exactly what the web element declares.
        XCTAssertTrue(web.contains("ACCEPTANCE_RECEIPT_ID = '\(DeliveredDecisionCard(kind: .acceptanceConfirmationReceipt(confirmed: recorded(.confirmed))).id)'"),
                      "the id of the row a confirmation's record is drawn in")
        // The time is passed in here and formatted there, for `OwnerConfirmations.receiptLine`'s
        // reason: a clock is the platform's business and not a contract between the two ends.
        assertNamesKey(web, swift, "projects.confirmReceiptByYouAt", "who signed it, and when")
        XCTAssertEqual(AcceptanceConfirmations.receiptStamp("08:00"), "by you at 08:00")
        XCTAssertEqual(AcceptanceConfirmations.receiptStamp(nil), "by you")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.receiptStamp("08:00", l10n: zh),
                       zh.t(OrbitL10n.Projects.confirmReceiptByYouAt, ["time": "08:00"]))
        XCTAssertEqual(AcceptanceConfirmations.receiptStamp(nil, l10n: zh), zh.t(OrbitL10n.Projects.confirmReceiptByYou))
        XCTAssertNotEqual(AcceptanceConfirmations.receiptStamp(nil, l10n: zh), "by you")
    }

    /// A project that is already handing work out is not a project this card can start, and the two
    /// sentences it says to one are the web card's: the action is a confirmation rather than a
    /// start, and the paragraph is in that project's own tense.
    func testTheWordsForAProjectAlreadyRunningMatchTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)

        assertKey(web, swift, "projects.settleConfirmAction", \.confirmLabel,
                  "the action that re-confirms a project already running")
        XCTAssertEqual(AcceptanceConfirmations.actionLabel(started: true),
                       AcceptanceConfirmations.confirmLabel,
                       "a started project must not be offered a start")
        XCTAssertEqual(AcceptanceConfirmations.actionLabel(started: false),
                       AcceptanceConfirmations.startLabel,
                       "and one that is not running is, exactly as before")
        XCTAssertEqual(AcceptanceConfirmations.actionLabel(started: nil),
                       AcceptanceConfirmations.startLabel,
                       "a project nobody has read keeps the card's own word rather than a guess")

        // The paragraph, in that project's tense.
        let whole = AcceptanceConfirmations.startExplanation(count: Self.count,
                                                            standing: standing(.stale),
                                                            started: true)
        XCTAssertEqual(whole, AcceptanceConfirmations.changedSince + " "
                           + "Once this is confirmed, Orbit derives done from these \(count) and from nothing else. "
                           + "Editing any criterion ends this confirmation and Orbit will ask again.")
        XCTAssertFalse(whole.contains("Once this starts"),
                       "a project already running was told when this starts")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.actionLabel(started: true, l10n: zh),
                       zh.t(OrbitL10n.Projects.settleConfirmAction))
    }

    // MARK: the words the second action hands to the composer

    /// What the composer says while a plan change is armed, and what the next send carries in front
    /// of the typed message. Neither is on the card, and both are copy: the carried paragraph is
    /// what an idle agent reads before the question.
    func testThePlanChangeWordsMatchTheWebCard() throws {
        let web = try flatWebCard()

        let swift = try source(Self.swiftCopy)
        assertKey(web, swift, "projects.confirmPlanChangePrefix", \.planChangePrefix,
                  "what the composer's bar says it is talking about")
        assertKey(web, swift, "projects.confirmPlanChangePlaceholder", \.planChangePlaceholder,
                  "what the armed composer asks for")

        // One criterion, so the numbered list the paragraph ends on is a single line: it is put
        // back as the web's own `${numbered}` before the count is, because it is the only other
        // place a digit occurs.
        let carried = AcceptanceConfirmations.planChangeContext(
            projectTitle: Self.project, criteriaDigest: Self.prior, criteria: ["alpha"])
        assertTemplate(web, carried,
                       [(Self.project, "${plan.projectTitle}"),
                        ("\n\n1. alpha", "\\n\\n${numbered}"),
                        ("1", "${plan.criteria.length}"),
                        (priorSeal, "${shortSeal(plan.criteriaDigest)}")],
                       "the plan the next send carries")
    }

    /// What the composer asks for depends on which card armed it, and what the next send carries
    /// for the change card says the project keeps running — the same three words for the three
    /// questions at both ends.
    func testTheWordsEachSettlementCardHandsTheComposerMatchTheWebCard() throws {
        let web = try flatWebCard()
        let swift = try source(Self.swiftCopy)
        XCTAssertTrue(web.contains("if (question === 'START') return t('projects.startChatPlaceholder');"))
        XCTAssertTrue(web.contains(
            "if (question === 'CRITERIA_CHANGE') return t('projects.criteriaChangeChatPlaceholder');"))
        XCTAssertTrue(web.contains("return t('projects.confirmPlanChangePlaceholder');"))
        XCTAssertTrue(swift.contains("case .start:          return l10n.t(OrbitL10n.Projects.startChatPlaceholder)"))
        XCTAssertTrue(swift.contains("case .criteriaChange: return l10n.t(OrbitL10n.Projects.criteriaChangeChatPlaceholder)"))
        XCTAssertEqual(AcceptanceConfirmations.planChangePlaceholder(for: .start),
                       StartProject.chatPlaceholder)
        XCTAssertEqual(AcceptanceConfirmations.planChangePlaceholder(for: .criteriaChange),
                       CriteriaChanges.chatPlaceholder)
        XCTAssertEqual(AcceptanceConfirmations.planChangePlaceholder(for: .confirmation),
                       AcceptanceConfirmations.planChangePlaceholder)
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(AcceptanceConfirmations.planChangePlaceholder(for: .start, l10n: zh),
                       zh.t(OrbitL10n.Projects.startChatPlaceholder))
        XCTAssertTrue(web.contains("if (plan.question === 'CRITERIA_CHANGE') {"))
        let carried = AcceptanceConfirmations.planChangeContext(
            projectTitle: Self.project, criteriaDigest: Self.prior, criteria: ["alpha"],
            question: .criteriaChange)
        assertTemplate(web, carried,
                       [(Self.project, "${plan.projectTitle}"),
                        ("\n\n1. alpha", "\\n\\n${numbered}"),
                        ("1", "${plan.criteria.length}"),
                        (priorSeal, "${shortSeal(plan.criteriaDigest)}")],
                       "the criteria a started project is running on, as the next send carries them")
        // The three questions, in the web's own spelling.
        let words = try source("src/web/src/lib/projectStart.ts")
        XCTAssertTrue(words.contains("export type SettlementQuestion = '\(SettlementQuestion.start.rawValue)' | "
                                     + "'\(SettlementQuestion.criteriaChange.rawValue)' | "
                                     + "'\(SettlementQuestion.confirmation.rawValue)';"))
    }

    // MARK: the word the native card keeps outside OrbitKit

    /// What a refused press says: written into the console rather than into
    /// `AcceptanceConfirmations`, and on both cards all the same.
    func testTheWordKeptOutsideOrbitKitMatchesTheWebCard() throws {
        let web = try flatWebCard()
        let console = try source(Self.console)

        // The words, not the tail: what follows the dash is the reason prose, which both ends build
        // from their own error (`APIClient.failureReason` here, `error.message` in the browser).
        XCTAssertTrue(console.contains("statusMessage = \"\\(l10n.t(OrbitL10n.Projects.confirmNotRecorded)) — "),
                      "the native console no longer says \"That confirmation was not recorded\"")
        XCTAssertTrue(web.contains("t('projects.confirmNotRecorded')"), "what a refused confirmation says")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.confirmNotRecorded), "That confirmation was not recorded")
        XCTAssertNotEqual(OrbitL10n(.zhHans).t(OrbitL10n.Projects.confirmNotRecorded), "That confirmation was not recorded")
    }
}
