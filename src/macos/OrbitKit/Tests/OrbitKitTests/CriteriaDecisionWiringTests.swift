import Foundation
import XCTest
@testable import OrbitKit

/// The wires between the two cards' logic and the SwiftUI that draws them.
///
/// `CriteriaDecisionTests` proves what the derivation concludes; it proves nothing about the card
/// unless the card is attached to it, and no compiler here checks that — SwiftUI does not exist on
/// Linux and `ApprovalCards.swift` is compiled only by the macOS and iOS jobs. So the attachment is
/// asserted over the source, the same way `EvidenceDecisionWiringTests` does, and each assertion is
/// written so that DETACHING the wire is what turns it red.
///
/// The one it exists for is this project's stated criterion: a card that cannot be answered must
/// arrive DISABLED rather than lit-and-refused, and it must be disabled by the SERVER's derived
/// standing rather than by anything the card remembered. What it cannot see is layout — that is
/// what the beta and the screenshots are for.
final class CriteriaDecisionWiringTests: XCTestCase {

    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let what):
                return "\(what) was not found above this test. If it moved, move this check with "
                    + "it rather than deleting it: it is the only gate on Linux that sees whether "
                    + "the ruler cards are still wired to OrbitKit."
            }
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw WiringError.missing(relative)
    }

    private static let cardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift"
    private static let consolePath = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let transcriptViewPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"

    /// One card's own section of the file, so a match 900 lines away cannot answer for it — a bare
    /// `contains` over a whole file is how a scan like this goes falsely green.
    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from), let end = source.range(of: to) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    private func weakeningCard() throws -> String {
        try section(try source(Self.cardPath),
                    from: "private struct CriteriaDecisionCard: View",
                    to: "private struct CriteriaDecisionReceiptCard: View")
    }

    private func receiptCard() throws -> String {
        try section(try source(Self.cardPath),
                    from: "private struct CriteriaDecisionReceiptCard: View",
                    to: "private struct AcceptanceConfirmationCard: View")
    }

    private func confirmationCard() throws -> String {
        let file = try source(Self.cardPath)
        guard let start = file.range(of: "private struct AcceptanceConfirmationCard: View") else {
            throw WiringError.missing("AcceptanceConfirmationCard")
        }
        return String(file[start.lowerBound...])
    }

    /// What one card hands to `ApprovalActions` — the row itself, and not the buttons' own bodies
    /// further down the file, which is what a bare `contains` would answer with.
    private func actionRow(_ card: String) throws -> String {
        guard let start = card.range(of: "ApprovalActions {"),
              let end = card.range(of: "\n            }",
                                   range: start.upperBound..<card.endIndex) else {
            throw WiringError.missing("an ApprovalActions row in this card")
        }
        return String(card[start.upperBound..<end.lowerBound])
    }

    /// One declaration's own body, cut at the brace that closes it at its own indentation, so a
    /// fact asserted about this condition cannot be answered by the one below it.
    private func body(_ file: String, of declaration: String) throws -> String {
        guard let start = file.range(of: declaration),
              let end = file.range(of: "\n    }", range: start.upperBound..<file.endIndex) else {
            throw WiringError.missing(declaration)
        }
        return String(file[start.upperBound..<end.lowerBound])
    }

    // MARK: the rule this project stated

    func testBothActionsOnTheWeakeningCardAreDisabledByTheDerivedStanding() throws {
        let card = try weakeningCard()
        // Two buttons, and both gated on the same server-derived fact. Deleting either modifier —
        // or swapping `standing.answerable` for a local flag — is what turns this red.
        XCTAssertEqual(card.components(separatedBy: ".disabled(deciding || !standing.answerable)").count - 1,
                       2,
                       "Approve & re-seal and Refuse must BOTH be disabled while the standing says "
                           + "the door would refuse them: a lit button that is refused every time "
                           + "it is pressed is the bug this rule was written for")
        XCTAssertTrue(card.contains("guard let row = standing.row, standing.answerable"),
                      "and the press itself re-checks, so a race between render and tap cannot "
                          + "send a decision the standing says is dead")
    }

    func testTheWeakeningCardDerivesItsStandingOnEveryRenderAndKeepsNoCopy() throws {
        let card = try weakeningCard()
        XCTAssertTrue(card.contains("console.criteriaStanding(intentID)"),
                      "the standing is re-derived from the console's read, not stored in @State")
        XCTAssertFalse(card.contains("@State private var standing"),
                       "a frozen frame is the one thing this card may not keep")
        XCTAssertTrue(card.contains("CriteriaDecisions.staleExplanation(standing, l10n: l10n)"),
                      "and a disabled card says which refusal it would meet")
    }

    func testTheConfirmationCardIsGatedByTheServersThreeStates() throws {
        let card = try confirmationCard()
        XCTAssertTrue(card.contains(".disabled(confirming || !AcceptanceConfirmations.answerable(standing))"),
                      "confirming is offered exactly while the server says the set is unconfirmed "
                          + "or stale — never for a set already confirmed, and never when the "
                          + "standing could not be read at all")
        XCTAssertTrue(card.contains("AcceptanceConfirmations.startExplanation("),
                      "and the body is OrbitKit's paragraph rather than a sentence composed here")
    }

    /// TWO ACTIONS, AND THE READING TOGGLE IS NEITHER OF THEM.
    ///
    /// Start, and talk about it first. The third — `Not yet` — went with the moment the question
    /// used to be asked at: putting it down meant "ask me once the work settles", and asked before
    /// anything has run it would mean waiting for nothing. Growing the row back, or moving the
    /// reading toggle into it, is what turns this red.
    func testTheConfirmationCardOffersExactlyTwoActions() throws {
        let card = try confirmationCard()
        let actions = try actionRow(card)
        let pressed = actions.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("//") }
        XCTAssertEqual(pressed, ["startButton(standing)", "chatButton(standing)"],
                       "the card's action row is start, then talk about it first — and nothing else")

        for gone in ["notYetButton", "setAsideConfirmation", "notYetLabel", "Not yet"] {
            XCTAssertFalse(card.contains(gone),
                           "\(gone) is the action that put the question down; it went with the "
                               + "moment the question was asked at")
        }
        XCTAssertTrue(card.contains("Text(criteriaOpen ? AcceptanceConfirmations.Words(l10n).showLessLabel"),
                      "the reading toggle is still here — it just is not one of the two answers")
    }

    /// The second action says what the other three composer handoffs say, from the one constant
    /// they share. A literal here would be a fourth name for one thing, which is what that
    /// constant's own note forbids.
    func testTheSecondActionTakesItsWordFromTheSharedConstant() throws {
        let card = try confirmationCard()
        XCTAssertTrue(card.contains("Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).approvalActionLabel()"),
                      "the second action must be labelled from `Approvals.chatAction`")
        XCTAssertFalse(card.contains("\"Chat"),
                       "a card that spells the word itself has stopped sharing it")
    }

    /// THE CARD IS FOR A PROJECT THAT IS RUNNING, AND ONE WITH WORK.
    ///
    /// The count was once this condition's guess at when a plan was ready to START, and it put
    /// `Start the project` in front of a coordinator still deciding how to split the work. Starting
    /// is the start card's now, asked on the coordinator's request (`StartProjectWiringTests`), so
    /// this card waits for a project that has been started — read off `startedAt`, never off the
    /// count — and still for one with work under it. Reading the count off the project document is
    /// half the wire and reading a document that did not say it as none is the other: a property
    /// nothing assigns is zero forever, which fails the same way as the clause going missing.
    func testTheConfirmationCardWaitsUntilTheProjectHoldsATask() throws {
        let console = try source(Self.consolePath)
        let held = try body(console, of: "private var settlementHeldOnConfirmation: Bool {")

        XCTAssertTrue(held.contains("projectTaskCount > 0"),
                      "the card must wait for at least one task: a project with nothing filed under "
                          + "it is not running a plan anybody could confirm")
        XCTAssertTrue(held.contains("guard projectStarted == true, !criteriaChangeHeld else { return false }"),
                      "and for a project that has been started — an unstarted one is the start "
                          + "card's, and a started one whose set moved is the change card's")
        XCTAssertTrue(console.contains("projectTaskCount = document.taskCount"),
                      "and that count is read off the project document, not remembered — "
                          + "`ProjectCriteriaDocument.taskCount` is where a read that did not say "
                          + "the number is read as none")
    }

    /// THE CARD ARRIVES WHEN THE PLAN IS WRITTEN, NOT WHEN THE WORK IS DONE.
    ///
    /// `satisfied` in this condition is the bug this project was filed for: it put the question at
    /// the moment answering "no" annulled work already done, so the card could only ever be agreed
    /// with. Three facts and no fourth — and reading `satisfied` again is what turns this red.
    func testTheConfirmationCardIsDeliveredOnAPlanNobodyHasConfirmed() throws {
        let console = try source(Self.consolePath)
        let held = try body(console, of: "private var settlementHeldOnConfirmation: Bool {")

        XCTAssertTrue(held.contains("AcceptanceConfirmations.answerable(acceptanceConfirmation)"),
                      "the set standing now must be one nobody has confirmed")
        XCTAssertTrue(held.contains("projectStatus == \"OPEN\""),
                      "and the project must be one that is still open")
        XCTAssertTrue(held.contains("!projectCriteria.isEmpty"),
                      "and it must state criteria: there is nothing to confirm otherwise")
        XCTAssertFalse(held.contains("satisfied"),
                       "waiting for every criterion to be met is the timing this card was moved "
                           + "away from — an answer that annuls finished work is not an answer")
    }

    /// Dimmed whole, by OrbitKit's rule, in one place. Unhooking either card from its rule — or
    /// dimming by `answerable`, which would darken an unread card — is what turns this red.
    func testBothCardsAreDimmedWholeByTheirOpenRuleAndOnlyByTheChrome() throws {
        let weakening = try weakeningCard()
        let confirmation = try confirmationCard()
        XCTAssertTrue(weakening.contains("ApprovalReviewLayout(title: CriteriaDecisions.Words(l10n).title"))
        XCTAssertTrue(weakening.contains("dimmed: CriteriaDecisions.isDimmed(standing)"),
                      "a stale weakening card is dimmed by the derived standing it is drawn from")
        XCTAssertTrue(confirmation.contains("ApprovalReviewLayout(title: AcceptanceConfirmations.Words(l10n).title"))
        XCTAssertTrue(confirmation.contains("dimmed: AcceptanceConfirmations.isDimmed(standing)"),
                      "and so is a confirmation already given at another end")
        let review = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalReview.swift")
        XCTAssertTrue(review.contains(".approvalChrome(tone, dimmed: dimmed, emphasized: emphasized)"),
                      "the shared preview passes the card's standing to the same chrome")
        XCTAssertFalse((weakening + confirmation).contains("0.72"),
                       "the chrome applies the opacity; a second one inside a card would multiply")
        XCTAssertTrue(try source(Self.cardPath).contains(".opacity(dimmed ? 0.72 : 1)"),
                      "the chrome is where the whole card is dimmed")
    }

    func testTheProvenanceRidesTheMetaLineAndTheBadgeCarriesTheState() throws {
        let card = try weakeningCard()
        XCTAssertTrue(card.contains("badge: CriteriaDecisions.badge(standing, l10n: l10n)"),
                      "the badge slot says which of the five states this card is in")
        XCTAssertTrue(card.contains("Text(CriteriaDecisions.meta(standing, l10n: l10n))"),
                      "and the provenance is on the meta line — the badge is what truncates, and "
                          + "`FROM ORBIT` arriving as `FR…IT` says nothing at all")
        XCTAssertFalse(card.contains("badge: CriteriaDecisions.Words(l10n).provenanceLabel"),
                       "which is exactly the wiring this test exists to prevent coming back")
    }

    /// THE LINE UNDER THE TITLE IS OrbitKit'S HEADING, ON EVERY CARD THAT CANNOT BE ANSWERED.
    ///
    /// That line is where "Refused at another end" reaches a phone: on 2026-09-11 a refused card
    /// arrived dimmed, with a badge and nothing that said which answer it had been given. So the
    /// heading is drawn from the derived standing, exactly while the buttons are dead — detaching
    /// it, or gating it on anything else, is what turns this red.
    func testTheVerdictUnderTheTitleIsTheDerivedHeadingOnEveryCardThatCannotBeAnswered() throws {
        let card = try weakeningCard()
        guard let gate = card.range(of: "if !standing.answerable {") else {
            return XCTFail("the line under the title is no longer drawn for a card nobody can answer")
        }
        let drawn = card[gate.upperBound...].prefix(while: { $0 != "}" })
        XCTAssertTrue(drawn.contains("Text(CriteriaDecisions.heading(standing, l10n: l10n))"),
                      "the verdict is OrbitKit's heading for the derived standing — the words that "
                          + "name an answer given at another end")
    }

    /// A REWRITE IS DRAWN AS ONE MERGED LINE, FROM THE SERVER'S CUT.
    ///
    /// The thing this catches is the layout coming back: two paragraphs per rewrite is what put
    /// 483px of content in a 360px scroll box, and the way it would return is the view reading
    /// `entry.onRecord.text` again instead of the runs OrbitKit hands it. Nothing on Linux compiles
    /// this view, so the wire is asserted over its source.
    func testARewriteIsDrawnFromTheServersCutAsOneLine() throws {
        let card = try weakeningCard()
        XCTAssertTrue(card.contains("rewritten(change.words)"),
                      "the row's words are the server's cut, drawn as one run of text")
        XCTAssertTrue(card.contains("Text(run.text).strikethrough()"),
                      "what the rewrite drops is struck through IN PLACE rather than repeated "
                          + "underneath — the strikethrough is the mark, and it survives a "
                          + "monochrome screen where a red would not")
        XCTAssertTrue(card.contains("Text(run.text).underline()"),
                      "and what it adds is underlined, for the same reason")
        XCTAssertTrue(card.contains("CriteriaDecisions.Words(l10n).inlineDiffLegend"),
                      "with the one line that says what those two marks mean")
        XCTAssertFalse(card.contains("CriteriaDecisions.hasRewrite(row.diff) ? \"\""),
                       "the legend is offered where there is a rewrite to read, not unconditionally")
    }

    // MARK: the receipt, which is a record rather than a question

    /// THE RECORD IS DRAWN FROM THE READ, NOT FROM THE WINDOW THAT PRESSED THE BUTTON.
    ///
    /// A receipt used to be an in-memory line written by the console that pressed (`appendDecisionLine`)
    /// — so opening the console again, or relaunching the app, took the decision out of the
    /// conversation altogether; the account owner reported exactly that on the web client on
    /// 2026-09-16. The answer is a committed row the read publishes, so the console derives the
    /// receipts from it on every refresh and lets go of each question it names. Detaching either
    /// half — the derivation, or the question giving way — is what turns this red.
    func testTheConsoleDerivesReceiptsFromTheReadAndLetsTheAnsweredQuestionGo() throws {
        let console = try source(Self.consolePath)
        XCTAssertTrue(console.contains("CriteriaDecisions.receipts(queue: queue)"),
                      "the receipts are derived from the read's own answers")
        XCTAssertTrue(console.contains("placement: .at(receipt.moment)"),
                      "each carrying the door's own clock — the transcript resolves the row against "
                      + "the items it holds at RENDER time, which is what a trimmed window cannot "
                      + "outlive")
        XCTAssertTrue(console.contains("kind: .criteriaDecisionReceipt(settled: receipt.settled)"),
                      "and delivered as rows of their own, carrying the answer they record")
        // The press itself writes nothing: the re-read draws the record, and a press that also
        // wrote its own line would put a second, in-memory copy beside it — the one that did not
        // survive the console. Asserted over the press's OWN body, cut at the next declaration:
        // the decisions around it still write a line, and one of them (the owner confirmation's)
        // sits directly below it, so a slice that ran to "the next function I know of" would read
        // somebody else's call and go red for the wrong reason.
        XCTAssertTrue(console.contains("func decideCriteria("), "the press moved")
        let after = console[console.range(of: "func decideCriteria(")!.lowerBound...]
        let next = ["\n    func ", "\n    private func ", "\n    @MainActor "]
            .compactMap { marker in
                after.range(of: marker, range: after.index(after: after.startIndex)..<after.endIndex)
            }
            .map(\.lowerBound)
            .min()
        let press = String(after[..<(next ?? after.endIndex)])
        XCTAssertTrue(press.contains("api.decideCriteriaChange("),
                      "that slice is the press: it posts to the door")
        XCTAssertFalse(press.contains("appendDecisionLine"),
                       "a criteria decision no longer leaves an in-memory line behind it")
    }

    /// The receipt card says what it is and what happened, and offers nothing to press.
    func testTheReceiptCardIsARecordWithNoActions() throws {
        let card = try receiptCard()
        XCTAssertTrue(card.contains("title: CriteriaDecisions.Words(l10n).recordedHeading"),
                      "the heading is the record's, not the question's — the question is answered")
        XCTAssertTrue(card.contains("CriteriaDecisions.receiptLine(settled, l10n: l10n)"),
                      "and the line is OrbitKit's, from the answer the row carries")
        XCTAssertFalse(card.contains("ApprovalActions"),
                       "a record has no answers left to offer")
        XCTAssertFalse(card.contains("CriteriaDecisions.Words(l10n).approveLabel"),
                       "and no button that would send a second decision to the door")
        // D1 A: the frame and head in the warning tone, the verdict in the success tone.
        XCTAssertTrue(card.contains(".approvalChrome(Self.color(CriteriaDecisions.receiptTone),"),
                      "the receipt is framed in OrbitKit's receipt tone")
        XCTAssertTrue(card.contains("tone: Self.color(CriteriaDecisions.receiptTone)"),
                      "and its head is in it too")
        XCTAssertTrue(card.contains(".foregroundStyle(Self.color(CriteriaDecisions.receiptVerdictTone))"),
                      "while the verdict and its check mark keep the success tone")
        XCTAssertTrue(card.contains("case .warning: return .orange"), "the warning tone is orange")
        XCTAssertFalse(card.contains("approvalChrome(.green)"), "the receipt is no longer green")
        // The fold, as a DisclosureGroup, from OrbitKit's derivation.
        XCTAssertTrue(card.contains("CriteriaDecisions.settledFold(settled, l10n: l10n)"),
                      "the fold is drawn from OrbitKit's SettledFold")
        XCTAssertTrue(card.contains("DisclosureGroup(isExpanded: $foldOpen)"),
                      "as a disclosure, closed by default")
    }

    // MARK: the bar, and the cards it points at

    func testTheBarPointsDownIntoThisConversationWhenItHoldsAQuestion() throws {
        // Since 2026-11-15 (docs/mocks/needs-you-capsule/07-console-one-capsule) the conversation's
        // own capsule in its nav bar says it, not the needs-you bar.
        let banner = try source(Self.transcriptViewPath)
        XCTAssertTrue(banner.contains("let here = hidesStickyQuestion ? nil : console.waitingBelow"),
                      "the in-conversation question is what the capsule says when there is one")
        // It points INTO this transcript, whichever way the card lies: down was the only direction
        // while every card it counted sat below the reader, and a card placed by its own moment can
        // be above one — the reader at the live tail, which is where a conversation opens
        // (`DeliveryAnchor.exception`). The word and the chevron read the same answer.
        XCTAssertTrue(banner.contains(#"here.side == .above ? "chevron.up" : "chevron.down""#),
                      "and it points the way the card lies, rather than away from the conversation")
        XCTAssertTrue(banner.contains("console.requestScroll(to: here.rowID)"),
                      "a press scrolls to the card rather than navigating anywhere")
    }

    func testTheBarCountsOpenQuestionsRatherThanCardsOnScreen() throws {
        let console = try source(Self.consolePath)
        XCTAssertTrue(console.contains("CriteriaDecisions.isOpen(criteriaStanding(intentID))"),
                      "a card that went stale stays on screen to explain itself, and stops being "
                          + "counted: pointing somebody at a dead card and calling it an open "
                          + "question is worse than saying nothing")
        XCTAssertTrue(console.contains("AcceptanceConfirmations.isOpen(acceptanceConfirmation)"),
                      "and the confirmation is counted by the same rule, from the same place")
        XCTAssertFalse(console.contains("decisionCards.map(\\.id)"),
                       "counting every delivered card is exactly the version this replaced")
        // And the exceptions the bar now counts are counted by their OWN standing, never by being
        // on screen: a card the server no longer lists is `.gone`, and pointing somebody at it is
        // the same dead-card failure the two assertions above are about.
        XCTAssertTrue(console.contains("ExceptionCards.isOpen(ownerItemStanding(itemID))"),
                      "the exceptions are counted by the same standing rule as the questions")
        XCTAssertTrue(console.contains("ExceptionCards.isOpen(ownerItemStanding(itemID)), question: false)"),
                      "and the bar is told they are NOT questions: the card it scrolls to reads "
                          + "\"Escalated to you\", and a line calling that a question sends the reader "
                          + "looking for something to say")
    }

    func testTheConsoleOnlyAsksAboutARulerItCoordinates() throws {
        let console = try source(Self.consolePath)
        XCTAssertTrue(console.contains("guard !isDraft, let projectID, !loadingRuler else { return }"),
                      "a session with no project makes neither read")
        XCTAssertTrue(console.contains("if projectID != nil { Task { [weak self] in await self?.refreshRulerQuestions() } }"),
                      "and one with a project reads them when its context loads — a card cannot "
                          + "drive the first read, because the read is what creates the card")
    }
}
