import Foundation
import XCTest
@testable import OrbitKit

/// `QueuedCapacity` says the web's `queuedCapacity.ts` words by the same `sessions.*` catalog keys. Swift
/// cannot import it, so this reads both files as text: every key against both, and every sentence Swift
/// says in English for the shared fixtures against what the web spec (`queuedCapacity.test.ts`) expects
/// for them. A missing counterpart is a failure, never an `XCTSkip`.
final class QueuedCapacityCopyParityTests: XCTestCase {
    private static let webCopy = "src/web/src/lib/queuedCapacity.ts"
    private static let webSpec = "src/web/src/lib/queuedCapacity.test.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/QueuedCapacity.swift"

    private static let sharedKeys: [String] = [
        "subagentWaitingForSlot", "folderHeldByFullRunner", "displayCountQueued", "exchangeKindJob",
        "transcriptListSeparator", "transcriptOrdinalSt", "transcriptOrdinalNd", "transcriptOrdinalRd",
        "transcriptOrdinalTh",
    ] + [
        "RunNow", "RunNowFailed", "StartsNow", "StartsAs", "StartsAsOn", "OverLimit", "StartedOver",
        "StartedOverOn", "RunnerFull", "RunnerFullTag", "RunFull", "RunFullTag", "BatchFull", "BatchFullTag",
        "MachineFull", "Waiting", "WaitingTitle", "SlotNote", "WaitingSlots", "WaitingSandboxes",
        "SessionsWaiting", "TheRunner", "RunSlots", "BatchMax", "AllSlots", "AllSlotsOf", "RunningOf", "Split",
        "WhenSessionFinishes", "WhenFrees", "WhenFinishes", "Sent", "MessageSent", "RunStarts", "Sentence",
        "SentenceSplit", "RunningTurn", "AgentsAhead",
    ].map { "transcriptCapacity\($0)" }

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

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        for key in Self.sharedKeys {
            try assertSays(Self.webCopy, "'sessions.\(key)'")
            try assertSays(Self.swiftCopy, "OrbitL10n.Sessions.\(key)")
        }
        for key in ["LessThanMinute", "Minutes", "HoursMinutes", "Hours"].map({ "runnerUpdatingWaiting\($0)" }) {
            try assertSays(Self.webCopy, "'settings.\(key)'")
            try assertSays(Self.swiftCopy, "OrbitL10n.Settings.\(key)")
        }
    }

    func testTheWaitingClockAndTheChipReadAsTheWebs() throws {
        XCTAssertEqual(QueuedCapacity.waitingMarkHint(2, machine: " orbit-ws01 "),
                       "2 sessions waiting for a free slot · orbit-ws01 is full")
        XCTAssertEqual(QueuedCapacity.waitingMarkHint(1, machine: nil), "1 session waiting for a free slot")
        XCTAssertEqual(QueuedCapacity.waitingChipText(2), "2 waiting")
        XCTAssertEqual([QueuedCapacity.CAPACITY_HELD_LINE, QueuedCapacity.RUN_NOW, QueuedCapacity.RUN_NOW_FAILED,
                        QueuedCapacity.WAITING_CHIP_TITLE, QueuedCapacity.WAITING_CHIP_SLOT_NOTE],
                       ["Waiting for a free slot", "Run now", "Couldn't run now", "Waiting",
                        "Each starts as soon as a slot frees up."])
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

    func testTheWordsRenderInSimplifiedChinese() {
        let zh = OrbitL10n(.zhHans)
        let s = OrbitL10n.Sessions.self
        func text(_ reason: String?, _ l10n: OrbitL10n) -> String {
            QueuedCapacity.messageText(reason: reason, active: 16, limit: 16, heldByJobs: 6, machine: "HPC", l10n: l10n)
        }
        let headline = zh.t(s.transcriptCapacityAllSlotsOf, ["who": .text("HPC"), "limit": .text("16")])
        let split = zh.t(s.transcriptCapacitySplit, ["turns": .number(10), "held": .number(6)])
        let when = OrbitL10n.Argument.text(zh.t(s.transcriptCapacityWhenFrees))
        XCTAssertEqual(text("runner_at_capacity", zh), zh.t(s.transcriptCapacitySentenceSplit, [
            "headline": .text(headline), "split": .text(split),
            "then": .text(zh.t(s.transcriptCapacityMessageSent, ["when": when])),
        ]))
        for reason in QueuedCapacity.reasons {
            XCTAssertNotEqual(text(reason, zh), text(reason, OrbitL10n(.en)))
            XCTAssertNotEqual(QueuedCapacity.tag(reason: reason, l10n: zh), QueuedCapacity.tag(reason: reason))
        }
        XCTAssertEqual(QueuedCapacity.waitingChipText(2, l10n: zh), zh.t(s.transcriptCapacityWaiting, ["count": .text("2")]))
        XCTAssertNotEqual(QueuedCapacity.waitingMarkHint(2, machine: "HPC", l10n: zh),
                          QueuedCapacity.waitingMarkHint(2, machine: "HPC"))
    }
}
