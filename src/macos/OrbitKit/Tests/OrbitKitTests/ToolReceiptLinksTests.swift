import Foundation
import XCTest
@testable import OrbitKit

/// The links a written Orbit receipt names, proved against the shared fixture used by web and Android.
/// A missing fixture is a failure, never a skip.
final class ToolReceiptLinksTests: XCTestCase {

    private static let fixturePath = "src/shared/src/tool-receipt-links.fixture.json"

    private struct Fixture: Decodable {
        let cases: [Case]
    }
    private struct Case: Decodable {
        let name: String
        let result: String
        let expected: [String]
    }

    private func fixture() throws -> Fixture {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let url = dir.appendingPathComponent(Self.fixturePath)
            if FileManager.default.fileExists(atPath: url.path) {
                return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(Self.fixturePath) was not found above this test file.")
        throw CocoaError(.fileNoSuchFile)
    }

    func testEveryCaseReadsAsTheFixtureSays() throws {
        for c in try fixture().cases {
            XCTAssertEqual(ToolReceiptLinks.written(c.result), c.expected, c.name)
        }
    }

    /// A created task's card is under its row; the reply's own lone link to it stays a link, and a link
    /// to another task is still a card (docs/mocks/task-create-card, A).
    func testAReplyDoesNotDrawACreatedTaskTwice() throws {
        let created = "0193f2a1-0000-7000-8000-000000000002"
        let other = "0193f2a1-0000-7000-8000-000000000003"
        let receipt = #"{"receiptVersion":1,"ok":true,"outcome":"written","link":"orbit-task:\#(created)"}"#
        let items: [TranscriptItem] = [
            .toolCall(ToolCard(id: "toolu_1", name: "mcp__orbit__task_create", input: .object([:]), result: receipt,
                               status: .ok, inputSeq: 1, resultSeq: 2)),
            // An update names its task too, but draws no card: it must not hide one.
            .toolCall(ToolCard(id: "toolu_2", name: "mcp__orbit__task_update", input: .object([:]),
                               result: #"{"receiptVersion":1,"ok":true,"outcome":"written","link":"orbit-task:\#(other)"}"#,
                               status: .ok, inputSeq: 3, resultSeq: 4)),
        ]
        let shown = ToolReceiptLinks.createdKeys(in: items)
        XCTAssertEqual(shown.count, 1)

        let placed = OrbitLinkPlacement.place([.paragraph(text: "[Fix it](orbit-task:\(created))"),
                                               .paragraph(text: "[Other](orbit-task:\(other))")],
                                              host: "orbit.test", shown: shown)
        XCTAssertEqual(placed.count, 2)
        guard case .markdown = placed[0] else { return XCTFail("the created task's link stays a link: \(placed[0])") }
        guard case .card(let ref) = placed[1] else { return XCTFail("another task is still a card: \(placed[1])") }
        XCTAssertEqual(ref.kind, .task)
        XCTAssertNil(OrbitLinkPlacement.loneTaskReference("[Fix it](orbit-task:\(created))", shown: shown))
        XCTAssertNotNil(OrbitLinkPlacement.loneTaskReference("[Other](orbit-task:\(other))", shown: shown))
    }

    func testAWrittenTaskBecomesItsCardRef() {
        let refs = ToolReceiptLinks.refs(#"{"receiptVersion":1,"ok":true,"outcome":"written","link":"orbit-task:35Wq0cK1xY"}"#)
        XCTAssertEqual(refs.map(\.kind), [.task])
        XCTAssertEqual(refs.first?.source, .reference("orbit-task:35Wq0cK1xY"))
    }
}
