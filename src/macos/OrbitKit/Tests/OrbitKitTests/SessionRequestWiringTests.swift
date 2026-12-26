import Foundation
import XCTest
@testable import OrbitKit

/// Both native shells draw session requests — and only where a turn carries one.
///
/// The model half is `SessionRequestTests`; this is the view half, and it reads source, because
/// SwiftUI does not exist on Linux and the OrbitApp views are compiled only by the macOS and iOS jobs
/// (`client.yml`). What it holds is the wiring a compiler would let drift in silence: the transcript
/// draws reply cards for a turn that handed outcomes back (after the cards the session-message wiring
/// test pins, so neither check moves the other); the "From" card shows the request's state when the
/// message is one; and none of it gives the owner a way to answer for a session.
final class SessionRequestWiringTests: XCTestCase {

    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let what):
                return "\(what) was not found above this test. If it moved, move this check with it "
                    + "rather than deleting it: it is the only gate on Linux that sees the request cards."
            }
        }
    }

    private static let rowPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/UserTurnRow.swift"
    private static let messageCardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionMessageCardView.swift"
    private static let replyCardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionReplyCardView.swift"
    private static let iosProject = "src/ios/project.yml"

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

    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// The lines of one stretch that are CODE, so a call that is commented out does not count.
    private func statements(_ source: String) -> [String] {
        source.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix("//") }
    }

    func testTheTranscriptDrawsReplyCardsForATurnThatHandedOutcomesBack() throws {
        // The row the transcript and the queue both draw a user turn with (`UserTurnRow`).
        let view = try section(try source(Self.rowPath),
                               from: "struct UserTurnRow: View", to: "private func told")
        let user = statements(try section(view, from: "var body: some View {",
                                          to: "UserBubbleView(bubble: b, onCancelQueued: cancel, steer: steer, onPutBack: putBack)\n"))
        let branch = try XCTUnwrap(user.firstIndex(of: "} else if let replies = b.sessionReplies, !replies.isEmpty {"),
                                   "a turn that handed outcomes back is not drawn as reply cards")
        // After the cards whose own wiring test pins the first branches, before the readings of text.
        let started = try XCTUnwrap(user.firstIndex(of: "} else if let started = b.startedCard {"))
        let watch = try XCTUnwrap(user.firstIndex(where: { $0.hasPrefix("} else if let wake = WatchWakeText.parse(") }))
        XCTAssertTrue(started < branch && branch < watch, "the reply-card branch moved out of its place")
        let body = user[branch..<watch].joined(separator: "\n")
        XCTAssertTrue(body.contains("SessionReplyCardsView(replies: replies, ts: b.ts,"))
        // The owner's own words, when the turn had any, stay in their bubble.
        XCTAssertTrue(body.contains("UserBubbleView(bubble: b)"))
        XCTAssertFalse(user.contains { $0.hasPrefix("#if") }, "the cards are drawn on one platform only")
    }

    func testTheFromCardShowsTheRequestWhenTheMessageIsOne() throws {
        let card = statements(try source(Self.messageCardPath))
        XCTAssertTrue(card.contains("if let requestId = card.requestId {"))
        XCTAssertTrue(card.contains("SessionRequestStatusView(requestId: requestId)"))
    }

    func testTheStatusIsReadLiveAndRefreshedWhenTheAskedSessionMoves() throws {
        let file = try source(Self.replyCardPath)
        let status = statements(try section(file, from: "struct SessionRequestStatusView: View", to: "struct SessionReplyCardsView"))
        XCTAssertTrue(status.contains("if let fresh = try? await api.sessionRequest(requestId) { request = fresh }"))
        XCTAssertTrue(status.contains(".task(id: refreshKey) { await load() }"),
                      "the state is no longer read again when the request's session moves")
        XCTAssertTrue(status.contains { $0.contains("model.session(id: $0.toSessionId)") })
        XCTAssertTrue(status.contains { $0.contains("owesReplyTo") })
    }

    func testTheRunQuestionCardIsReadLiveUntilItSaysWhoAnswered() throws {
        let file = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTurnCardViews.swift")
        let view = statements(try section(file, from: "struct RunQuestionCardView: View", to: "struct RunNoticeCardView"))
        XCTAssertTrue(view.contains("private var card: RunQuestionCard { RunQuestionCard.drawn(stored: stored, live: live) }"))
        XCTAssertTrue(view.contains("if let fresh = try? await api.sessionRequest(stored.requestId) { live = fresh }"))
        XCTAssertTrue(view.contains(".task(id: refreshKey) { if stored.readsLive { await load() } }"))
        XCTAssertTrue(view.contains("if RunQuestionCard.keepsReading(live) { await load() }"))
        XCTAssertTrue(view.contains { $0.contains("model.session(id: $0.toSessionId)") })
    }

    func testTheReplyCardOpensTheOriginalRequestAndOffersNothingToAnswer() throws {
        let file = try source(Self.replyCardPath)
        let card = statements(try section(file, from: "struct SessionReplyCardView: View", to: "\n}\n"))
        XCTAssertTrue(card.contains("if let url = SessionRequestCopy.requestLink(reply) {"))
        XCTAssertTrue(card.contains("Button(words.openRequest) { openURL(url) }"))
        // Read-only, both cards: the owner does not answer for a session (contract §9.3). Over the
        // code only: the file's header names the GET the status line reads.
        let code = statements(file).joined(separator: "\n")
        for control in ["TextField", "TextEditor", "sessionReply(", "session-requests/"] {
            XCTAssertFalse(code.contains(control), "a request card offers \(control)")
        }
    }

    /// A long reply folds as a long message does (web 94c8a172be, docs/mocks/session-message-clamp):
    /// by its rendered height, to the same lines, behind the same words, and through the one fold
    /// the message card draws (`FoldedProse`) rather than a second copy of it. A reply of six lines
    /// shows whole; more than six folds.
    func testALongReplyFoldsByItsHeightAsALongMessageDoes() throws {
        let file = try source(Self.replyCardPath)
        let card = statements(try section(file, from: "struct SessionReplyCardView: View", to: "\n}\n"))
        func says(_ line: String) -> Bool { card.contains { $0.contains(line) } }
        XCTAssertTrue(says("SessionMessageCard.folds(height: bodyHeight, lineHeight: lineHeight)"),
                      "whether the reply folds is no longer read off its measured height")
        XCTAssertTrue(card.contains("private var clamped: Bool { tall && !expanded && !revealed }"),
                      "a revealed reply stays folded")
        XCTAssertTrue(says("FoldedProse(bodyHeight: $bodyHeight, lineHeight: $lineHeight, clamped: clamped)"),
                      "the reply no longer goes through the message card's own fold")
        XCTAssertTrue(says("Button(expanded ? SessionMessageCard.Words(l10n).showLess : SessionMessageCard.Words(l10n).showMore)"),
                      "the fold's button no longer says the web's words")
        XCTAssertFalse(says(".frame(maxHeight: clamped"),
                       "a second clamp was written into the reply card")
        let message = statements(try source(Self.messageCardPath))
        XCTAssertTrue(message.contains { $0.contains(
                          "FoldedProse(bodyHeight: $bodyHeight, lineHeight: $lineHeight, clamped: clamped)") },
                      "the message card no longer draws the fold the reply reuses")
        XCTAssertFalse(SessionMessageCard.folds(height: 6 * 20, lineHeight: 20), "six lines show whole")
        XCTAssertTrue(SessionMessageCard.folds(height: 6 * 20 + 1, lineHeight: 20), "past six lines folds")
        XCTAssertFalse(SessionMessageCard.folds(height: 900, lineHeight: 0), "nothing measured folds nothing")
    }

    func testBothNativeClientsDrawTheOneCard() throws {
        let project = try source(Self.iosProject)
        let sources = try section(project, from: "    sources:", to: "    dependencies:")
        XCTAssertTrue(sources.contains("path: ../macos/OrbitApp/Sources/OrbitApp"))
        XCTAssertFalse(sources.contains("SessionReplyCardView.swift"),
                       "the iOS target no longer compiles the request cards")
    }
}
