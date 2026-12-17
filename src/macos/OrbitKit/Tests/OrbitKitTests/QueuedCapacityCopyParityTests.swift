import Foundation
import XCTest
@testable import OrbitKit

/// `QueuedCapacity`'s words are the web's `queuedCapacity.ts`. Swift cannot import it, so this reads the
/// file as text: every constant against the web declaration of the same name, and every sentence Swift
/// says for the shared fixtures against what the web spec (`queuedCapacity.test.ts`) expects for them.
/// A missing counterpart is a failure, never an `XCTSkip`.
final class QueuedCapacityCopyParityTests: XCTestCase {
    private static let webCopy = "src/web/src/lib/queuedCapacity.ts"
    private static let webSpec = "src/web/src/lib/queuedCapacity.test.ts"

    private struct NoRepo: Error, CustomStringConvertible {
        var description: String {
            "\(QueuedCapacityCopyParityTests.webCopy) was not found above this test file. "
                + "QueuedCapacity is one half of a pair; if the web half moved, move this check with it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: file.path) {
                return try String(contentsOf: file, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NoRepo()
    }

    private func assertSays(_ file: String, _ literal: String, line: UInt = #line) throws {
        XCTAssertTrue(try source(file).contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    func testTheConstantsAreTheWebs() throws {
        try assertSays(Self.webCopy, "export const RUNNER_FULL_TITLE = '\(QueuedCapacity.RUNNER_FULL_TITLE)';")
        try assertSays(Self.webCopy, "export const RUNNER_FULL_TAG = '\(QueuedCapacity.RUNNER_FULL_TAG)';")
        try assertSays(Self.webCopy, "export const RUN_FULL_TITLE = '\(QueuedCapacity.RUN_FULL_TITLE)';")
        try assertSays(Self.webCopy, "export const RUN_FULL_TAG = '\(QueuedCapacity.RUN_FULL_TAG)';")
        try assertSays(Self.webCopy, "export const BATCH_FULL_TITLE = '\(QueuedCapacity.BATCH_FULL_TITLE)';")
        try assertSays(Self.webCopy, "export const BATCH_FULL_TAG = '\(QueuedCapacity.BATCH_FULL_TAG)';")
        try assertSays(Self.webCopy, "export const CAPACITY_HELD_LINE = '\(QueuedCapacity.CAPACITY_HELD_LINE)';")
        try assertSays(Self.webCopy, "export const RUN_NOW = '\(QueuedCapacity.RUN_NOW)';")
        try assertSays(Self.webCopy, "export const RUN_NOW_FAILED = \"\(QueuedCapacity.RUN_NOW_FAILED)\";")
        // Run now's line, which queuedCapacity.ts builds from parts: each template as the web writes it.
        for template in ["return 'Starts this turn now. The limit stays the same.';",
                         "return `Starts it as the ${next}${suffix} session ${where}. This turn only; the limit stays ${limit}.`;",
                         "`on ${machine.trim()}` : 'on this runner'"] {
            try assertSays(Self.webCopy, template)
        }
        // The waiting clock's tooltip and the header chip (board queue-on-folder-and-workspace).
        for template in ["const sessions = `${count} ${count === 1 ? 'session' : 'sessions'} waiting for a free slot`;",
                         "return who ? `${sessions} · ${who} is full` : sessions;",
                         "export const waitingChipText = (count: number): string => `${count} waiting`;"] {
            try assertSays(Self.webCopy, template)
        }
        XCTAssertEqual(QueuedCapacity.waitingMarkHint(2, machine: " orbit-ws01 "),
                       "2 sessions waiting for a free slot · orbit-ws01 is full")
        XCTAssertEqual(QueuedCapacity.waitingMarkHint(1, machine: nil), "1 session waiting for a free slot")
        XCTAssertEqual(QueuedCapacity.waitingChipText(2), "2 waiting")
        try assertSays(Self.webCopy, "export const WAITING_CHIP_TITLE = '\(QueuedCapacity.WAITING_CHIP_TITLE)';")
        try assertSays(Self.webCopy, "export const WAITING_CHIP_SLOT_NOTE = '\(QueuedCapacity.WAITING_CHIP_SLOT_NOTE)';")
        // The chip's lines and name for the web spec's tally, character for character.
        let tally = QueuedCapacity.WaitingTally(queued: 2, capacityHeld: 1, sandboxQueued: 1)
        XCTAssertEqual(tally.total, 3)
        for line in QueuedCapacity.waitingChipLines(tally) {
            try assertSays(Self.webSpec, "'\(line)'")
        }
        try assertSays(Self.webSpec, "'\(QueuedCapacity.waitingChipHint(tally))'")
        for reason in QueuedCapacity.reasons {
            try assertSays(Self.webCopy, "reason === '\(reason)'")
        }
    }

    /// Each sentence Swift says for the shared fixtures is one the web spec expects, character for character.
    func testTheSentencesAreTheWebs() throws {
        for sentence in try QueuedCapacityTests.sentences() {
            try assertSays(Self.webSpec, "'\(sentence)'")
        }
        for pop in try QueuedCapacityTests.pops() {
            for words in [pop.headline, pop.when] + pop.legend {
                try assertSays(Self.webSpec, "'\(words)'")
            }
        }
    }
}
