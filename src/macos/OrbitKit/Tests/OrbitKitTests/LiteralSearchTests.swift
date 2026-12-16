import Foundation
import XCTest
@testable import OrbitKit

/// `containsLiteral` answers as `contains` does for an ASCII marker, whatever the string is backed by.
final class LiteralSearchTests: XCTestCase {

    func testFindsAnASCIIMarkerAndMissesAnAbsentOne() {
        let note = "Some words\n<orbit-subagent-finished>\n  SubAgent x (run r1) finished: DONE\n</orbit-subagent-finished>"
        XCTAssertTrue(note.containsLiteral("<orbit-subagent-finished>"))
        XCTAssertTrue(note.containsLiteral("</orbit-subagent-finished>"))
        XCTAssertFalse(note.containsLiteral("<orbit-workflow-finished>"))
        XCTAssertFalse(note.containsLiteral("<background-job-"))
        XCTAssertFalse("".containsLiteral("chat"))
        XCTAssertFalse("cha".containsLiteral("chat"))
    }

    func testFindsAMarkerAtTheStartAndAtTheEnd() {
        XCTAssertTrue("<scheduled-wakeup>\nrest".containsLiteral("<scheduled-wakeup>"))
        XCTAssertTrue("head\n</orbit-run-notice>".containsLiteral("</orbit-run-notice>"))
        XCTAssertTrue("chat".containsLiteral("chat"))
        XCTAssertTrue("\u{1b}[31mred".containsLiteral("\u{1b}"))
        XCTAssertTrue("red\u{1b}".containsLiteral("\u{1b}"))
        XCTAssertFalse("red".containsLiteral("\u{1b}"))
    }

    func testReadsANonASCIIHaystack() {
        let note = "后台任务已结束｜退出码 0 🚀\n<background-job-wake>\n    bgj_1｜构建\n</background-job-wake>\né"
        XCTAssertTrue(note.containsLiteral("<background-job-wake>"))
        XCTAssertTrue(note.containsLiteral("<background-job-"))
        XCTAssertFalse(note.containsLiteral("<background-job-stall>"))
        XCTAssertFalse("ｃｈａｔ 聊天".containsLiteral("chat"))
    }

    func testReadsABridgedNSString() {
        // A UTF-16 NSString bridged to String has no contiguous UTF-8: it is read through a copy, never missed.
        let text = "前言 — " + String(repeating: "x", count: 200) + "\n<orbit-workflow-finished>\nbody"
        let units = Array(text.utf16)
        let bridged = NSString(characters: units, length: units.count) as String
        #if os(macOS) || os(iOS)
        // Only Apple's bridge keeps the UTF-16 storage; Linux Foundation copies it into native UTF-8.
        XCTAssertNil(bridged.utf8.withContiguousStorageIfAvailable { $0.count })
        #endif
        XCTAssertTrue(bridged.containsLiteral("<orbit-workflow-finished>"))
        XCTAssertFalse(bridged.containsLiteral("<orbit-subagent-finished>"))

        // One the bridge copied into UTF-8 of its own is read in place.
        let mutable = NSMutableString(string: "<background-job-stall>")
        mutable.append(" ✓ ")
        XCTAssertTrue((mutable as String).containsLiteral("<background-job-stall>"))
        XCTAssertFalse((mutable as String).containsLiteral("<scheduled-wakeup>"))
    }

    func testAgreesWithContainsOnEveryMarkerTheTranscriptScreensFor() {
        let notes = [
            "<orbit-subagent-finished>", "<orbit-workflow-finished>", "</orbit-run-notice>",
            "<background-job-wake>", "<background-job-stall>", "<scheduled-wakeup>", "{\"outcome\":\"chat\"}",
            "plain words", "汉字 <background-job-wake", "",
        ]
        for note in notes {
            XCTAssertEqual(note.containsLiteral("<orbit-subagent-finished>"), note.contains("<orbit-subagent-finished>"), note)
            XCTAssertEqual(note.containsLiteral("<background-job-"), note.contains("<background-job-"), note)
            XCTAssertEqual(note.containsLiteral("chat"), note.contains("chat"), note)
        }
    }
}
