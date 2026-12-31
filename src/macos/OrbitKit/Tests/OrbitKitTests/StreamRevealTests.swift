import XCTest
@testable import OrbitKit

final class StreamRevealTests: XCTestCase {
    private func state(_ text: String, seq: Int? = nil, id: String = "i1") -> TranscriptState {
        var s = TranscriptState()
        s.items = [.assistant(AssistantBubble(id: id, text: seq == nil ? "" : text,
                                              streamingText: seq == nil ? text : "", seq: seq))]
        return s
    }

    private func bubble(_ s: TranscriptState) -> AssistantBubble {
        guard case .assistant(let b)? = s.items.last else { fatalError("no reply") }
        return b
    }

    func testTextAtAReadablePaceIsShownAsItComes() {
        var reveal = StreamReveal()
        for n in stride(from: 60, through: 600, by: 60) {
            var s = state(String(repeating: "a", count: n))
            XCTAssertFalse(reveal.present(&s, onScreen: TranscriptState()))
            XCTAssertEqual(bubble(s).displayText.count, n)
        }
    }

    func testABurstIsSpreadOverEvenStepsAndEndsWhole() {
        let full = String(repeating: "建议同时建立", count: 50)
        var reveal = StreamReveal(), lengths: [Int] = [], more = true
        while more {
            var s = state(full)
            more = reveal.present(&s, onScreen: TranscriptState())
            XCTAssertTrue(full.hasPrefix(bubble(s).displayText))
            lengths.append(bubble(s).displayText.count)
        }
        XCTAssertEqual(lengths, Array(stride(from: 30, through: 300, by: 30)))
    }

    func testMoreTextMidBurstNeverFallsFurtherBehindThanASecond() {
        var reveal = StreamReveal()
        for n in 1...40 {
            var s = state(String(repeating: "a", count: n * 100))
            _ = reveal.present(&s, onScreen: TranscriptState())
            XCTAssertLessThanOrEqual(n * 100 - bubble(s).displayText.count, 1_000)
        }
    }

    func testAReplyThatFinishesMidBurstKeepsStreamingUntilItIsAllShown() {
        let full = String(repeating: "a", count: 300)
        var reveal = StreamReveal()
        var s = state(full)
        XCTAssertTrue(reveal.present(&s, onScreen: TranscriptState()))
        s = state(full, seq: 9)
        XCTAssertTrue(reveal.present(&s, onScreen: TranscriptState()))
        XCTAssertFalse(bubble(s).isFinalized)
        var more = true
        while more { s = state(full, seq: 9); more = reveal.present(&s, onScreen: TranscriptState()) }
        XCTAssertEqual(bubble(s).seq, 9)
        XCTAssertEqual(bubble(s).text, full)
    }

    func testWhatIsNotABurstIsShownWhole() {
        let long = String(repeating: "a", count: 300)
        var history = StreamReveal(), s = state(long, seq: 3)
        XCTAssertFalse(history.present(&s, onScreen: TranscriptState()), "a finished reply first seen finished")
        XCTAssertEqual(bubble(s).seq, 3)

        var opened = StreamReveal()
        s = state(String(repeating: "a", count: 5_000))
        XCTAssertFalse(opened.present(&s, onScreen: TranscriptState()), "a session opened mid-reply")

        var rewritten = StreamReveal()
        s = state(long)
        XCTAssertTrue(rewritten.present(&s, onScreen: TranscriptState()))
        s = state("The finished reply reads otherwise.", seq: 4)
        XCTAssertFalse(rewritten.present(&s, onScreen: TranscriptState()))
        XCTAssertEqual(bubble(s).text, "The finished reply reads otherwise.")
    }

    func testARowAfterTheReplyShowsItWhole() {
        let long = String(repeating: "a", count: 300)
        var reveal = StreamReveal(), s = state(long)
        XCTAssertTrue(reveal.present(&s, onScreen: TranscriptState()))
        s = state(long, seq: 5)
        s.items.append(.assistant(AssistantBubble(id: "i2", text: "", streamingText: "next")))
        XCTAssertFalse(reveal.present(&s, onScreen: TranscriptState()))
        guard case .assistant(let first) = s.items[0] else { return XCTFail("no reply") }
        XCTAssertEqual(first.text, long)
    }

    func testTextAlreadyOnScreenIsNeverTakenBack() {
        let drawn = String(repeating: "a", count: 400)
        var reveal = StreamReveal(), s = state(drawn + "b")
        XCTAssertFalse(reveal.present(&s, onScreen: state(drawn)))
        XCTAssertEqual(bubble(s).displayText.count, 401)
        var burst = StreamReveal()
        s = state(drawn + String(repeating: "b", count: 200))
        XCTAssertTrue(burst.present(&s, onScreen: state(drawn)))
        XCTAssertEqual(bubble(s).displayText.count, 420)
    }
}
