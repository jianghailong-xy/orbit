import Foundation
import XCTest
@testable import OrbitKit

/// Failed Orbit tool receipt parsing, proved against the shared fixture used by web and Android.
/// A missing fixture is a failure, never a skip.
final class ToolReceiptErrorTests: XCTestCase {

    private static let fixturePath = "src/shared/src/tool-receipt-error.fixture.json"

    private struct Fixture: Decodable {
        let cases: [Case]
    }
    private struct Expected: Decodable, Equatable {
        let message: String
        let code: String?
        let outcome: String?
    }
    private struct Case: Decodable {
        let name: String
        let result: String
        let expected: Expected?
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
            let got = ToolReceiptError.parse(c.result)
            let want = c.expected.map { ToolReceiptError(message: $0.message, code: $0.code, outcome: $0.outcome) }
            XCTAssertEqual(got, want, c.name)
        }
    }
}
