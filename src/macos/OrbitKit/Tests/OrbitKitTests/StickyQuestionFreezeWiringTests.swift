import Foundation
import XCTest
@testable import OrbitKit

/// Source-level wiring checks for the iOS 0x8BADF00D foreground freeze defenses in `ConsoleView`,
/// `ConsoleModel`, `AppModel`, `SessionMessageCardView`, and `SessionReplyCardView`.
///
/// Asserts on stable identifiers within scoped slices (see `TailPinningWiringTests`) so Linux CI
/// catches accidental removal of capsule truncation, per-delta observation decoupling, duplicate
/// console stack prevention, or `FoldedProse` / `HugWidthLayout` caching.
final class StickyQuestionFreezeWiringTests: XCTestCase {
    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let what): return "Missing expected source slice: \(what)"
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

    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    func testStickyQuestionCapsuleTruncatesAndSkipsRedundantRebuilds() throws {
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let stuck = try section(view, from: "private var stuckBubble: UserBubble? {",
                                to: "private var rows: [TranscriptRow]")
        XCTAssertTrue(stuck.contains("console.userBubble(id: id)"),
                      "stuckBubble must use O(1) structural userBubble(id:) rather than scanning state.items")
        XCTAssertFalse(stuck.contains("state.items"),
                       "reading console.state inside stuckBubble subscribes .principal to every streaming delta")

        let sticky = try section(view, from: "private func stickyQuestion(",
                                 to: "private func scrollToBottomButton")
        XCTAssertTrue(sticky.contains("StickySummary.capsuleText(shown)"))
        XCTAssertTrue(sticky.contains("StickyQuestionCapsuleButton("))
        XCTAssertTrue(sticky.contains(".equatable()"))

        let capsule = try section(view, from: "private func questionCapsule(_ text: String)",
                                  to: "#if os(macOS)")
        XCTAssertTrue(capsule.contains("StickySummary.capsuleText(text)"),
                      "questionCapsule must cap display text before handing it to SwiftUI Text")

        let pill = try section(view, from: "struct MacJumpUpPill: View {",
                               to: "private struct JumpUpSegmentStyle")
        XCTAssertTrue(pill.contains("StickySummary.capsuleText(q.text)"),
                      "MacJumpUpPill must also cap display text")
    }

    func testCoveredStackConsolesStaySilentUnderLiveRowCues() throws {
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(view.contains("@Environment(\\.liveRowCues) private var liveRowCues"))

        let history = try section(view, from: ".onChange(of: atBottom, initial: true)",
                                  to: ".onChange(of: reviewingCard, initial: true)")
        XCTAssertTrue(history.contains("liveRowCues"))
        XCTAssertTrue(history.contains(".onChange(of: liveRowCues)"))

        let principal = try section(view, from: "ToolbarItem(placement: .principal) {",
                                    to: "#else")
        XCTAssertTrue(principal.contains("if !liveRowCues"))

        let recompute = try section(view, from: "private func recomputeStuck() {",
                                    to: "let questions = ruler.questions(")
        XCTAssertTrue(recompute.contains("if liveRowCues"))
        XCTAssertTrue(recompute.contains("console.noteViewport("))

        let app = try source("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        let push = try section(app, from: "func pushConsole(_ id: String) {",
                               to: "private func beginOpen(")
        XCTAssertTrue(push.contains("nav.returnToConsole(id)"),
                      "pushConsole must pop back when the target console is directly underneath")
    }

    func testWaitingBelowAndUserBubbleAreDecoupledFromPerTokenStatePublishes() throws {
        let model = try source("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(model.contains("private(set) var structuralRevision = 0"))
        XCTAssertTrue(model.contains("private var latestStructuralState = TranscriptState()"))

        let waiting = try section(model, from: "var waitingBelow: WaitingBelow? {",
                                  to: "var liveBlockerCardIDs: Set<String> {")
        XCTAssertTrue(waiting.contains("let state = structuralState"),
                      "waitingBelow must read structuralState so streaming deltas do not invalidate .principal")

        let trim = try section(model, from: "func setReadingHistory(_ reading: Bool) {",
                               to: "/// Enforce `maxWindowItems`")
        XCTAssertTrue(trim.contains("!self.holdsPublishes"),
                      "backgrounded consoles must not trim and publish while holdsPublishes is active")
    }

    func testSessionMessageAndReplyCardsCacheFoldedProseAndHugWidthMeasurements() throws {
        let message = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionMessageCardView.swift")
        XCTAssertTrue(message.contains("FoldedProseHeightCache.lookup(text)"))
        XCTAssertTrue(message.contains("FoldedProseHeightCache.record("))
        XCTAssertTrue(message.contains("func makeCache(subviews: Subviews) -> Cache"))

        let reply = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionReplyCardView.swift")
        XCTAssertTrue(reply.contains("FoldedProseHeightCache.lookup"))
        XCTAssertTrue(reply.contains("foldedProseCacheKey"))
    }
}
