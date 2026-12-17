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

    func testAWrittenTaskBecomesItsCardRef() {
        let refs = ToolReceiptLinks.refs(#"{"receiptVersion":1,"ok":true,"outcome":"written","link":"orbit-task:35Wq0cK1xY"}"#)
        XCTAssertEqual(refs.map(\.kind), [.task])
        XCTAssertEqual(refs.first?.source, .reference("orbit-task:35Wq0cK1xY"))
    }
}
