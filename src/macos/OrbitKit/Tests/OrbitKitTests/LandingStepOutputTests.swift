import XCTest
@testable import OrbitKit

/// The cases of the web's `LandingStepOutput.test.tsx`, `ansi.test.ts` and `job-output-fold.fixture.json`.
final class LandingStepOutputTests: XCTestCase {
    private func entry(_ seq: Int, _ text: String, claim: Int = 1) -> LandingLogEntry {
        LandingLogEntry(jobId: "J", claim: claim, round: 1, check: LandingTimelineCheck(name: "LANDING_CHECK", index: 1),
                        seq: seq, text: text)
    }

    func testJoinsChunksKeepsColoursAndWhatAProgressLineLastSaid() {
        XCTAssertEqual(LandingStepOutput(entries: [entry(0, "==> gate"), entry(1, "way\r\n\u{1B}[32mok\u{1B}[0m\n10%\r90%\n")]),
                       LandingStepOutput(lines: ["==> gateway", "\u{1B}[32mok\u{1B}[0m", "90%"]))
        XCTAssertEqual(LandingStepOutput(entries: [entry(0, "js 60s: [32m✓[39m a[0] rate(x[5m])\n")]).lines,
                       ["js 60s: \u{1B}[32m✓\u{1B}[39m a[0] rate(x[5m])"])
    }

    func testStartsAfterADroppedMiddleAndShowsTheNewestRunOnly() {
        XCTAssertEqual(LandingStepOutput(entries: [entry(0, "head\n"), entry(9, "tail\n")]),
                       LandingStepOutput(lines: ["tail"], earlier: true))
        XCTAssertEqual(LandingStepOutput(entries: [entry(0, "first\n"), entry(0, "second\n", claim: 2)]).lines, ["second"])
        XCTAssertEqual(LandingStepOutput(entries: []), LandingStepOutput())
        XCTAssertEqual(LandingStepOutput(entries: [entry(0, "\n\n")]), LandingStepOutput())
    }

    func testNamesFailureLines() {
        XCTAssertEqual([" FAIL  x", "--- FAIL: TestA", "not ok 3", "src error", "a.ts(1,2): error TS2322: no",
                        "error TS2322: no", "0 errors: none"].map(LandingStepOutput.isFailureLine),
                       [true, true, true, false, false, true, false])
    }

    func testPreviewsTheFirstLineThatDoesWork() {
        XCTAssertEqual(LandingStepOutput.commandPreview("set -e\n# gate\ncd src/web\nCI=1\nnpm test\n"), "npm test")
        XCTAssertEqual(LandingStepOutput.commandPreview("set -e"), "set -e")
    }

    func testDrawsColoursAndShortensTheLandingFolder() {
        let spans = LandingStepOutput.spans("a \u{1B}[1;31mbad\u{1B}[0m /root/worktrees/_integrate-42a0/src/x.js \u{1B}[7mi\u{1B}[27m\u{1B}[38;5;9mz")
        XCTAssertEqual(spans.map(\.text), ["a ", "bad", " …/src/x.js ", "i", "z"])
        XCTAssertEqual(spans.map(\.foreground), [nil, 1, nil, nil, nil])
        XCTAssertEqual(spans.map(\.background), [nil, nil, nil, 7, nil])
        XCTAssertEqual(spans.map(\.bold), [false, true, false, false, false])
    }

    func testSaysWhenASilentCheckLastPrinted() {
        let l10n = OrbitL10n(.en)
        let last = Date(timeIntervalSince1970: 1_000)
        XCTAssertEqual(LandingStepOutput.liveFoot(lastAt: last, now: last.addingTimeInterval(59), l10n: l10n), "Live")
        XCTAssertTrue(LandingStepOutput.liveFoot(lastAt: last, now: last.addingTimeInterval(24 * 60), l10n: l10n)
            .hasPrefix("Live · last line 24"))
    }

    func testFoldsByTheSharedFixture() throws {
        struct Fixture: Decodable {
            struct Case: Decodable { let name: String; let lines: [String]; let folded: [[Value]] }
            enum Value: Decodable, Equatable {
                case text(String), count(Int)
                init(from decoder: Decoder) throws {
                    let c = try decoder.singleValueContainer()
                    if let n = try? c.decode(Int.self) { self = .count(n) } else { self = .text(try c.decode(String.self)) }
                }
            }
            let cases: [Case]
        }
        var dir = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { dir.deleteLastPathComponent() }
        let data = try Data(contentsOf: dir.appendingPathComponent("src/shared/src/job-output-fold.fixture.json"))
        for c in try JSONDecoder().decode(Fixture.self, from: data).cases {
            XCTAssertEqual(LandingStepOutput.fold(c.lines, opened: []).map { [.text($0.text), .count($0.hidden + 1)] },
                           c.folded, c.name)
        }
        let opened = LandingStepOutput.fold(["1%", "2%", "3%"], opened: ["#%"])
        XCTAssertEqual(opened.map(\.text), ["1%", "2%", "3%"])
        XCTAssertEqual(opened.map(\.foldable), [false, false, true])
    }

    /// As drawn: no colour codes, the landing's own folder short, and a wide character counted as two.
    func testTheWidestLineIsMeasuredAsDrawn() {
        let folder = "/root/orbit/_integrate-0b1c2d3e4f5a6b7c8d9e/src"
        XCTAssertEqual(LandingStepOutput(lines: ["\u{1B}[32mok\u{1B}[0m", folder, "twelve chars", "ab"]).widestLine, "twelve chars")
        XCTAssertEqual(LandingStepOutput(lines: ["seven c", "一二三四"]).widestLine, "一二三四")
        XCTAssertEqual(LandingStepOutput().widestLine, "")
    }
}
