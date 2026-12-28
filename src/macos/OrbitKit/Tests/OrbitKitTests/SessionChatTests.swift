import XCTest
@testable import OrbitKit

final class SessionChatTests: XCTestCase {
    private let crew = SessionChatPlace(source: .feishu, kind: .group, name: "Release crew")

    /// The same words as the web's `session-chat.spec.ts`.
    func testWords() {
        XCTAssertEqual(SessionChat.originTag("FEISHU"), "Feishu")
        XCTAssertEqual(SessionChat.originTag("DINGTALK"), "DingTalk")
        XCTAssertNil(SessionChat.originTag("SCHEDULE_CHAT"))
        XCTAssertEqual(SessionChat.badge("FEISHU", place: crew), "Feishu · Release crew")
        XCTAssertEqual(SessionChat.badge("DINGTALK", place: .init(source: .dingtalk, kind: .group, name: nil)), "DingTalk group")
        XCTAssertEqual(SessionChat.badge("DINGTALK", place: nil), "DingTalk")
        XCTAssertNil(SessionChat.badge(nil, place: nil))
        XCTAssertEqual(SessionChat.answersToLine(crew), "The answer is also posted in the Feishu group Release crew.")
        XCTAssertEqual(SessionChat.answersToLine(.init(source: .dingtalk, kind: .group, name: nil)),
                       "The answer is also posted in a DingTalk group.")
        XCTAssertEqual(SessionChat.answersToLine(.init(source: .feishu, kind: .person, name: "Li Wei")),
                       "The answer is also sent to Li Wei in Feishu.")
    }

    /// A detail that says nobody else reads the answer is told from a list row, which says nothing about it.
    func testDetailAndRowDecode() throws {
        func session(_ json: String) throws -> Session { try JSONDecoder().decode(Session.self, from: Data(json.utf8)) }
        let place = #"{"source":"FEISHU","kind":"GROUP","name":"Release crew"}"#
        let detail = try session(#"{"id":"s","status":"RUNNING","chatOrigin":"FEISHU","chatPlace":\#(place),"answersTo":\#(place)}"#)
        XCTAssertEqual(detail.chatPlace, crew)
        XCTAssertEqual(detail.answersTo, crew)
        XCTAssertTrue(detail.saysAnswersTo)
        let nobody = try session(#"{"id":"s","status":"RUNNING","chatOrigin":"FEISHU","chatPlace":null,"answersTo":null}"#)
        XCTAssertNil(nobody.answersTo)
        XCTAssertTrue(nobody.saysAnswersTo)
        XCTAssertFalse(try session(#"{"id":"s","status":"RUNNING","chatOrigin":"FEISHU"}"#).saysAnswersTo)
        // A place this build does not know is none, and does not fail the session.
        XCTAssertNil(try session(#"{"id":"s","status":"RUNNING","answersTo":{"source":"OTHER","kind":"GROUP"}}"#).answersTo)
    }

    func testBadgeOpensTheConversationOnceItsFirstPageIsIn() {
        let state = TranscriptState()
        let whole = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false, showWorkingIndicator: false, chatBadge: "Feishu")
        XCTAssertEqual(whole.first, .chatBadge("Feishu"))
        let paged = TranscriptRows.build(state: state, statusCards: [], canPageOlder: true, showWorkingIndicator: false, chatBadge: "Feishu")
        XCTAssertFalse(paged.contains(.chatBadge("Feishu")))
    }
}
