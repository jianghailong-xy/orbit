import Foundation
import XCTest
@testable import OrbitKit

/// The wires between an answered question's tool card and its record (`QuestionRecords`).
///
/// SwiftUI does not exist on Linux, and `ToolCards.swift` / `QuestionRecordViews.swift` are compiled
/// only by the macOS and iOS jobs, so the attachment is asserted over the source the way
/// `ApprovalReviewCloseWiringTests` does. Each assertion is written so that DETACHING the wire is
/// what turns it red.
///
/// What is being held (`docs/mocks/ask-question-card-ios/`): folded, the card is the record — what
/// was asked and how it was answered — and unfolded it replays every option with the pick ticked,
/// without the OUTPUT block that only says the same again; a reply given in the conversation is not
/// drawn as a failure; and a clipped call or result is read whole while the card is still folded.
final class QuestionCardWiringTests: XCTestCase {

    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "OrbitApp/Sources/OrbitApp/\(path) wasn't found above this test. If it moved, point this "
                + "check at its new home — don't delete the check."
        }
    }

    private static let cards = "Views/Console/ToolCards.swift"
    private static let views = "Views/Console/QuestionRecordViews.swift"

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp")
                .appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    /// From the first `start` through the next `end` after it.
    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, on one line — free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("//") }
            .joined(separator: " ")
    }

    func testFoldedCardIsTheRecordAndOpenCardTheReplay() throws {
        let cards = try source(Self.cards)
        let folded = code(try slice(cards, from: "private var defaultBody: some View {",
                                    to: ".animation(nil, value: isOpen)"))
        XCTAssertTrue(folded.contains("} else if !questions.isEmpty { QuestionFoldedLines(questions: shownQuestions, outcome: questionOutcome)"),
                      "folded, a question card draws its record under the row")
        let detail = code(try slice(cards, from: "private var detail: some View {",
                                    to: ".imagePreview($previewTarget"))
        XCTAssertTrue(detail.contains("} else if !questions.isEmpty { QuestionReplayView(questions: shownQuestions, outcome: questionOutcome)"),
                      "open, a question card replays its questions with how they ended")
        // Drawn in the language the card was shown in; the answer is read off the engine's English.
        XCTAssertTrue(code(cards).contains("ApprovalTranslation.shownQuestions(questions, questionTranslations[card.id])"),
                      "an answered question keeps its card's translation")
        XCTAssertTrue(code(cards).contains("QuestionRecords.outcome(questions: questions, result: result,"),
                      "the answer is read off the questions as the engine asked them")
        XCTAssertTrue(detail.contains("questionOutcome == nil {"),
                      "the result is shown only while it cannot be read: once read, the replay is what it says")
    }

    func testOnlyAnUnreadAnswerOpensTheCard() throws {
        let cards = code(try source(Self.cards))
        XCTAssertTrue(cards.contains("if !questions.isEmpty { return questionUnread }"))
        XCTAssertTrue(cards.contains("questionOutcome == nil && card.status == .ok && hasResult && (!card.resultTruncated || resultResolved)"))
    }

    func testReplyInTheConversationIsNotAFailure() throws {
        let status = code(try slice(try source(Self.cards), from: "@ViewBuilder private var status: some View {",
                                    to: "ToolStatusGlyph(status:"))
        XCTAssertTrue(status.contains("if case .replied? = questionOutcome { Image(systemName: \"bubble.left.fill\")"))
    }

    func testAFoldedQuestionIsReadWhole() throws {
        let cards = code(try source(Self.cards))
        XCTAssertTrue(cards.contains("needsWholeInput: readsWholeQuestion, needsWholeResult: needsWholeResult || readsWholeQuestion"))
        XCTAssertTrue(cards.contains("if expanded || readsWholeQuestion, card.inputTruncated, fullDisplay == nil,"))
        XCTAssertTrue(cards.contains("guard expanded || needsWholeResult || readsWholeQuestion, card.resultTruncated, !resultResolved,"))
    }

    /// Every text in the replay takes its whole height. Without it the transcript's List cell measured
    /// the baseline-aligned option rows short and cut each description at two lines, ellipsis and all
    /// (the iPhone probe's pictures, run 38018707522).
    func testReplayTextsTakeTheirWholeHeight() throws {
        let views = try source(Self.views)
        let replay = code(String(views[try XCTUnwrap(views.range(of: "struct QuestionReplayView: View {")).lowerBound...]))
        let whole = replay.components(separatedBy: ".fixedSize(horizontal: false, vertical: true)").count - 1
        XCTAssertEqual(whole, 4, "the question, an option's label and its description, and the words box")
    }

    /// On the Mac an opened card tells the table behind the List its row height changed. Left to itself
    /// the List kept an opened card at its folded height while the transcript still fit, the replay
    /// clipped under the next row (the probe's Mac pass, run 38020631149).
    func testAnOpenedCardIsMeasuredAgainOnTheMac() throws {
        let cards = try source(Self.cards)
        let folded = code(try slice(cards, from: "private var defaultBody: some View {",
                                    to: "RowHeightNudge(open: isOpen)"))
        XCTAssertTrue(folded.hasSuffix(".animation(nil, value: isOpen) #if os(macOS) .background { RowHeightNudge(open: isOpen)"),
                      "the card's own body asks for the re-measure, on macOS only")
        let nudge = code(try slice(cards, from: "struct RowHeightNudge: NSViewRepresentable {",
                                   to: "private static func table(holding view: NSView)"))
        XCTAssertTrue(nudge.contains("guard context.coordinator.open != open else { return }"))
        XCTAssertTrue(nudge.contains("table.noteHeightOfRows(withIndexesChanged: IndexSet(integer: row))"))
    }

    /// The words are the catalog's, whose English `QuestionRecords` and the shared fixture hold to the browser's.
    func testWordsComeFromTheCatalogAndQuestionRecords() throws {
        let views = code(try source(Self.views))
        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.approvalQuestionReplied), QuestionRecords.repliedInChat)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.ownerRequestYourAnswer), QuestionRecords.yourAnswer)
        XCTAssertEqual(en.t(OrbitL10n.Sessions.approvalQuestionMultiple), QuestionRecords.multipleChoice)
        for constant in ["l10n.t(OrbitL10n.Sessions.approvalQuestionReplied)", "QuestionRecords.answerLabel(l10n: l10n, reader: app?.teamReader)",
                         "l10n.t(OrbitL10n.Sessions.approvalQuestionMultiple)", "QuestionRecords.answerLine(", "QuestionRecords.replyLine(", "QuestionRecords.lead("] {
            XCTAssertTrue(views.contains(constant), "\(constant) is not drawn")
        }
        for literal in ["\"Replied in chat\"", "\"Your answer\"", "\"Multiple choice\""] {
            XCTAssertFalse(views.contains(literal), "\(literal) is spelled out instead of read from the catalog")
        }
    }

    /// A full-width iPad answers the pending card in the conversation; a narrow window keeps the
    /// preview and the sheet (`docs/mocks/ipad-question-card/`, ③ and ④).
    func testAFullWidthIPadAnswersInTheConversation() throws {
        let card = code(try slice(try source("Views/ApprovalCards.swift"),
                                  from: "struct QuestionCard: View {", to: "private var questionList"))
        XCTAssertTrue(card.contains("private var inlineOnPad: Bool { hSize == .regular && !inReview }"),
                      "the in-conversation card must follow the window's width, and never draw inside the sheet")
        XCTAssertTrue(card.contains(".transformEnvironment(\\.approvalReviewTarget) { target in if inlineOnPad { target = nil } }"),
                      "with a review target the card falls back to the preview and the sheet")
    }
}
