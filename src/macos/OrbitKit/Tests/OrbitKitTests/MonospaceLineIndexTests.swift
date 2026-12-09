import XCTest
@testable import OrbitKit

final class MonospaceLineIndexTests: XCTestCase {
    func testEmptyTextProducesEmptyIndex() {
        let index = MonospaceLineIndex(text: "")
        XCTAssertTrue(index.isEmpty)
        XCTAssertEqual(index.lineCount, 0)
        XCTAssertEqual(index.utf16Length, 0)
        XCTAssertEqual(index.maxLineColumns, 0)
        XCTAssertEqual(index.gutterDigits, 2)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 0), 0)
        XCTAssertEqual(index.utf16Offset(forLine: 1), 0)
        XCTAssertEqual(index.lineNumber(forProgress: 0.5), 0)
        XCTAssertEqual(index.targetTopLine(forProgress: 0.5, visibleLineSpan: 30), 0)
        XCTAssertNil(index.progress(topVisibleLine: 1, bottomVisibleLine: 1, atTop: true, atBottom: true))
    }

    func testTracksLineStartsAcrossLFAndCRLFAndTrailingNewline() {
        let index = MonospaceLineIndex(text: "alpha\nbeta\r\ngamma\rdelta\n")
        // UTF-16 offsets:
        // line 1: "alpha\n"  -> 0 (len 6)
        // line 2: "beta\r\n" -> 6 (len 6)
        // line 3: "gamma\r"  -> 12 (len 6)
        // line 4: "delta\n"  -> 18 (len 6)
        XCTAssertEqual(index.lineCount, 4)
        XCTAssertEqual(index.lineStarts, [0, 6, 12, 18])
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 0), 1)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 5), 1)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 6), 2)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 11), 2)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 12), 3)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 18), 4)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 24), 4)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 999), 4)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: -10), 1)
        XCTAssertEqual(index.utf16Offset(forLine: 1), 0)
        XCTAssertEqual(index.utf16Offset(forLine: 3), 12)
        XCTAssertEqual(index.utf16Offset(forLine: 99), 18)
        XCTAssertEqual(index.utf16Offset(forLine: 0), 0)
    }

    func testCountsUTF16SurrogatesAndVisualColumnsWithTabsAndCJK() {
        // "🚀a\n" -> emoji is 2 UTF-16 code units + 'a' + '\n' = 4 code units; visual cols = 2 + 1 = 3.
        // "\t你好\n" -> tab expands to 4 cols, 2 CJK chars = 4 cols -> 8 visual cols.
        let index = MonospaceLineIndex(text: "🚀a\n\t你好\n")
        XCTAssertEqual(index.lineCount, 2)
        XCTAssertEqual(index.lineStarts, [0, 4])
        XCTAssertEqual(index.maxLineColumns, 8)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 2), 1)
        XCTAssertEqual(index.lineNumber(forUTF16Offset: 4), 2)
    }

    func testGutterDigitsScaleWithLineCount() {
        XCTAssertEqual(MonospaceLineIndex(text: "a\nb").gutterDigits, 2)
        let lines99 = Array(repeating: "x", count: 99).joined(separator: "\n")
        XCTAssertEqual(MonospaceLineIndex(text: lines99).gutterDigits, 2)
        let lines100 = Array(repeating: "x", count: 100).joined(separator: "\n")
        XCTAssertEqual(MonospaceLineIndex(text: lines100).gutterDigits, 3)
        let lines1000 = Array(repeating: "x", count: 1_000).joined(separator: "\n")
        XCTAssertEqual(MonospaceLineIndex(text: lines1000).gutterDigits, 4)
    }

    func testScrubHUDLineAlwaysStaysInsideTargetViewportSpan() {
        let text = (1...678).map { "line \($0)" }.joined(separator: "\n")
        let index = MonospaceLineIndex(text: text)
        let visibleSpan = 36

        XCTAssertEqual(index.lineNumber(forProgress: 0), 1)
        XCTAssertEqual(index.lineNumber(forProgress: 1), 678)
        XCTAssertEqual(index.lineNumber(forProgress: .nan), 1)
        XCTAssertEqual(index.targetTopLine(forProgress: 0, visibleLineSpan: visibleSpan), 1)
        XCTAssertEqual(index.targetTopLine(forProgress: 1, visibleLineSpan: visibleSpan), 678 - visibleSpan + 1)

        for step in 0...100 {
            let p = Double(step) / 100.0
            let hudLine = index.lineNumber(forProgress: p)
            let topLine = index.targetTopLine(forProgress: p, visibleLineSpan: visibleSpan)
            let bottomLine = topLine + visibleSpan - 1
            XCTAssertGreaterThanOrEqual(hudLine, topLine, "HUD line must not sit above viewport at p=\(p)")
            XCTAssertLessThanOrEqual(hudLine, bottomLine, "HUD line must not sit below viewport at p=\(p)")
        }
    }

    func testLineBasedProgressIsDriftFreeAndReturnsNilWhenAllLinesFit() {
        let text = (1...678).map { "line \($0)" }.joined(separator: "\n")
        let index = MonospaceLineIndex(text: text)

        XCTAssertEqual(index.progress(topVisibleLine: 1, bottomVisibleLine: 36, atTop: true, atBottom: false), 0)
        XCTAssertEqual(index.progress(topVisibleLine: 643, bottomVisibleLine: 678, atTop: false, atBottom: true), 1)

        let mid = index.progress(topVisibleLine: 322, bottomVisibleLine: 357, atTop: false, atBottom: false)
        XCTAssertNotNil(mid)
        XCTAssertEqual(mid ?? -1, 321.0 / 642.0, accuracy: 1e-9)

        // Short file that fits completely in one screen returns nil.
        let shortIndex = MonospaceLineIndex(text: "a\nb\nc\nd")
        XCTAssertNil(shortIndex.progress(topVisibleLine: 1, bottomVisibleLine: 4, atTop: true, atBottom: true))
    }

    func testHeaderAndScrubHUDCopy() {
        XCTAssertEqual(MonospaceLineIndex.headerLabel(lineCount: 678, activeLine: 1, isScrolledOrScrubbing: false), "678 lines")
        XCTAssertEqual(MonospaceLineIndex.headerLabel(lineCount: 1, activeLine: 1, isScrolledOrScrubbing: false), "1 line")
        XCTAssertEqual(MonospaceLineIndex.headerLabel(lineCount: 678, activeLine: 248, isScrolledOrScrubbing: true), "Line 248 of 678")
        XCTAssertEqual(MonospaceLineIndex.headerLabel(lineCount: 678, activeLine: 999, isScrolledOrScrubbing: true), "Line 678 of 678")
        XCTAssertEqual(MonospaceLineIndex.scrubHUDLabel(line: 248, lineCount: 678), "Line 248 / 678")
    }
}
