import Foundation
import XCTest
@testable import OrbitKit

/// The message a Feishu reply was made to, on the reply's bubble (`RepliedTo`). Its queued row and its echo are covered with
/// the cards (`QueuedTurnCardsTests`).
final class RepliedToTests: XCTestCase {
    func testOnlyWordsAreAQuoteAndTheyAreDrawnPlain() {
        XCTAssertEqual(RepliedTo.parse(.string("**41 GB** free.")), "**41 GB** free.")
        XCTAssertNil(RepliedTo.parse(.string(" \n")))
        XCTAssertNil(RepliedTo.parse(.object([:])))
        XCTAssertNil(RepliedTo.parse(nil))
        XCTAssertEqual(RepliedTo.shown("**41 GB** free."), "41 GB free.")
    }

    /// Written into the running turn, it waits in the tray under the row it was queued as, and keeps its quote.
    func testAReplyWaitingInTheTrayKeepsItsQuote() throws {
        var reducer = TranscriptReducer()
        reducer.reconcileQueuedTurns(try JSONDecoder().decode([QueuedTurnInfo].self, from: Data("""
            [{"turnId": "t-1", "kind": "message", "content": "Why?", "attachments": [], "repliedTo": "41 GB free."}]
            """.utf8)), knownBefore: [])
        reducer.apply(try JSONDecoder().decode(RunEvent.self, from: Data("""
            {"seq": 4, "type": "user", "turnId": "t-1", "ts": "2026-12-24T01:00:00.000Z",
             "payload": {"text": "Why?", "steer": true, "delivery": "written", "repliedTo": "41 GB free."}}
            """.utf8)))
        XCTAssertEqual(reducer.state.unreadSteers.map(\.repliedTo), ["41 GB free."])
    }

    func testASnapshotRoundTripsTheQuote() throws {
        let held = UserBubble(id: "u", text: "Why?", pending: false, repliedTo: "41 GB free.")
        XCTAssertEqual(try JSONDecoder().decode(UserBubble.self, from: JSONEncoder().encode(held)).repliedTo, "41 GB free.")
    }

    func testTheHeadingIsTheWebs() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let web = try String(contentsOf: root.appendingPathComponent("src/web/src/components/Transcript.tsx"), encoding: .utf8)
        XCTAssertTrue(web.contains("t('sessions.repliedToHeading')"))
        for language in UiLanguage.allCases {
            let l10n = OrbitL10n(language)
            XCTAssertEqual(RepliedTo.heading(l10n), l10n.t(OrbitL10n.Sessions.repliedToHeading))
        }
    }
}
