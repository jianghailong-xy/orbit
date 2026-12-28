import Foundation
import XCTest
@testable import OrbitKit

/// Restart the task says the same words on the Mac, the phone, the browser and Android. The table
/// all three clients are proved against is `src/shared/src/evidence-restart-copy.fixture.json`; the
/// web reads it in `EvidenceRestartAction.test.tsx`, Android in its own parity test, and this reads
/// it here. The words are drawn from the same catalog keys at both ends (`projects.evidenceRestart…`),
/// so a reader in Simplified Chinese reads the same sentence too. A missing fixture or web source is a
/// failure, never a skip (evidence-always-has-an-addressee D5 = A).
final class EvidenceRestartCopyParityTests: XCTestCase {

    private static let fixture = "src/shared/src/evidence-restart-copy.fixture.json"
    private static let webAction = "src/web/src/components/EvidenceRestartAction.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/EvidenceRestart.swift"
    private static let keys = ["evidenceRestartAction", "evidenceRestartExplanation", "evidenceRestartStarted",
                               "evidenceRestartRefused", "evidenceRestartStale"]

    private struct Fixture: Decodable {
        struct Copy: Decodable {
            let action: String
            let explanation: String
            let started: String
            let refused: String
            let stale: String
        }
        let ownerAction: String
        let refusalCode: String
        let copy: Copy
    }

    private func fixture() throws -> Fixture {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(Self.fixture)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: candidate))
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(Self.fixture) was not found above this test file; the copy it pins is shared "
                + "with web and Android, so move this check with it rather than deleting it.")
        throw CocoaError(.fileNoSuchFile)
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file; move this check with it rather than deleting it.")
        throw CocoaError(.fileNoSuchFile)
    }

    func testWebAndSwiftDrawTheSameCatalogKeys() throws {
        let web = try source(Self.webAction)
        let swift = try source(Self.swiftCopy)
        for key in Self.keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "EvidenceRestartAction.tsx is missing projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "EvidenceRestart.swift is missing OrbitL10n.Projects.\(key)")
        }
    }

    func testTheWordsRenderInSimplifiedChinese() {
        let l10n = OrbitL10n(.zhHans)
        let zh = EvidenceRestart.Words(l10n)
        XCTAssertEqual(zh.action, l10n.t(OrbitL10n.Projects.evidenceRestartAction))
        XCTAssertEqual(zh.explanation, l10n.t(OrbitL10n.Projects.evidenceRestartExplanation))
        XCTAssertEqual(zh.started, l10n.t(OrbitL10n.Projects.evidenceRestartStarted))
        XCTAssertEqual(zh.refused, l10n.t(OrbitL10n.Projects.evidenceRestartRefused))
        XCTAssertEqual(zh.stale, l10n.t(OrbitL10n.Projects.evidenceRestartStale))
        XCTAssertEqual(zh.heading, l10n.t(OrbitL10n.Sessions.ownerRequestWaitingOnYou))
        for (chinese, english) in [(zh.action, EvidenceRestart.action), (zh.explanation, EvidenceRestart.explanation),
                                   (zh.started, EvidenceRestart.started), (zh.refused, EvidenceRestart.refused),
                                   (zh.stale, EvidenceRestart.stale), (zh.heading, EvidenceRestart.heading)] {
            XCTAssertNotEqual(chinese, english)
        }
        let stale = APIError.http(status: 409, body: #"{"code":"EVIDENCE_RESTART_NOT_OFFERED"}"#)
        XCTAssertEqual(EvidenceRestart.refusalTitle(stale, l10n: l10n), zh.stale)
        XCTAssertEqual(EvidenceRestart.refusalTitle(APIError.http(status: 500, body: nil), l10n: l10n), zh.refused)
    }

    func testTheWordsMatchTheSharedTable() throws {
        let table = try fixture()
        XCTAssertEqual(EvidenceRestart.action, table.copy.action)
        XCTAssertEqual(EvidenceRestart.explanation, table.copy.explanation)
        XCTAssertEqual(EvidenceRestart.started, table.copy.started)
        XCTAssertEqual(EvidenceRestart.refused, table.copy.refused)
        XCTAssertEqual(EvidenceRestart.stale, table.copy.stale)
    }

    func testTheWireSpellingsMatchTheSharedTable() throws {
        let table = try fixture()
        XCTAssertEqual(EvidenceRestart.ownerAction, table.ownerAction)
        XCTAssertEqual(EvidenceRestart.notOfferedCode, table.refusalCode)
    }
}
