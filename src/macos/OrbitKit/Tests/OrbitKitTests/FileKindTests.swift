import XCTest
@testable import OrbitKit

/// How a sent file is labelled, held to the cases web and Android are held to
/// (`src/shared/src/file-kind.fixture.json`).
final class FileKindTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Case: Decodable { let name: String?; let mime: String?; let badge: String; let kind: String; let tone: String }
        let cases: [Case]
        let untitled: String
    }

    private func fixture() throws -> Fixture {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/shared/src/file-kind.fixture.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: candidate))
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "FileKindTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "src/shared/src/file-kind.fixture.json was not found above this test"])
    }

    func testEveryFixtureCase() throws {
        let fixture = try fixture()
        XCTAssertFalse(fixture.cases.isEmpty)
        for c in fixture.cases {
            let got = FileKind(name: c.name, mime: c.mime)
            XCTAssertEqual(got, FileKind(badge: c.badge, kind: c.kind, tone: try XCTUnwrap(FileKind.Tone(rawValue: c.tone))),
                           "\(c.name ?? "nil") (\(c.mime ?? "nil"))")
        }
    }

    func testANamelessFileIsUntitled() throws {
        XCTAssertEqual(FileKind.untitled, try fixture().untitled)
    }
}
