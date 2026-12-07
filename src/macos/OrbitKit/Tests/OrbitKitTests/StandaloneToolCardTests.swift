import Foundation
import XCTest
@testable import OrbitKit

/// Which tool calls a steps line may stand in for: Orbit's task and project creation are drawn as their own card
/// ("Create task Add Apple Pay to the payment sheet"), never folded into "Used 1 tool" (board
/// docs/mocks/macos-web-alignment, session row "Tool and card rows"; owner 2026-12-01). The web's rule is
/// `isGroupableTool` in its transcript; this pins the clients to the same list.
final class StandaloneToolCardTests: XCTestCase {
    private static let webTranscript = "src/web/src/components/Transcript.tsx"

    /// The rows a call between two replies is drawn in.
    private func rows(around name: String) -> [TranscriptRow] {
        var state = TranscriptState()
        state.items = [
            .assistant(AssistantBubble(id: "a1", text: "Filing it.", streamingText: "", seq: 1, turnId: nil, ts: nil)),
            .toolCall(ToolCard(id: "toolu_1", name: name, input: .object([:]), result: "{}", status: .ok,
                               inputSeq: 2, resultSeq: 3)),
            .assistant(AssistantBubble(id: "a2", text: "Filed.", streamingText: "", seq: 4, turnId: nil, ts: nil)),
        ]
        return TranscriptRows.build(state: state, statusCards: [], canPageOlder: false, showWorkingIndicator: false)
    }

    /// Whether a steps line holds the call.
    private func folded(_ name: String) -> Bool {
        rows(around: name).contains { row in
            guard case .steps(let items) = row else { return false }
            return items.contains { if case .toolCall(let card) = $0 { return card.name == name }; return false }
        }
    }

    func testOrbitTaskAndProjectCreationStandAsTheirOwnCard() {
        for name in ["mcp__orbit__task_create", "mcp__orbit__task_create_batch", "mcp__orbit__project_create"] {
            XCTAssertFalse(folded(name), "\(name) must not fold into a steps line: \(rows(around: name))")
            XCTAssertTrue(rows(around: name).contains {
                if case .item(.toolCall(let card)) = $0 { return card.name == name }
                return false
            }, "\(name) is drawn as its own row")
        }
    }

    func testAnOrdinaryCallStillFolds() {
        // The control: without it the check above would pass on a build that folds nothing.
        XCTAssertTrue(folded("Grep"), "\(rows(around: "Grep"))")
    }

    /// Every name the web's `isGroupableTool` keeps out of a steps line is kept out here too.
    func testEveryNameTheWebKeepsOutOfAStepsLineStaysOutHere() throws {
        let source = try String(contentsOf: try repoRoot().appendingPathComponent(Self.webTranscript), encoding: .utf8)
        guard let start = source.range(of: "function isGroupableTool("),
              let end = source.range(of: "\n}\n", range: start.upperBound..<source.endIndex) else {
            return XCTFail("isGroupableTool was not found in \(Self.webTranscript): if it was renamed, follow it here")
        }
        let body = String(source[start.upperBound..<end.lowerBound])
        let pattern = try NSRegularExpression(pattern: #"node\.name !== '([^']+)'"#)
        let names = pattern.matches(in: body, range: NSRange(body.startIndex..., in: body)).compactMap {
            Range($0.range(at: 1), in: body).map { String(body[$0]) }
        }
        XCTAssertTrue(names.contains("mcp__orbit__task_create"), "the web's list was read: \(names)")
        for name in names {
            XCTAssertFalse(folded(name), "the web keeps \(name) out of a steps line; so must the Mac and iPhone")
        }
    }

    /// The repo root, found by walking up from this file until the web's transcript is under foot.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webTranscript).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // A missing web counterpart fails rather than skipping the parity check.
        throw CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: Self.webTranscript])
    }
}
