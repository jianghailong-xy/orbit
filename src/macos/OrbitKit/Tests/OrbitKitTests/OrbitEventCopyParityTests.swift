import Foundation
import XCTest
@testable import OrbitKit

/// The generic "From Orbit" line says the same words on both ends, by the same `sessions.*` catalog keys.
/// `OrbitEvent` is a hand-copy of the web's `OrbitEventLine.tsx` and of `Transcript.tsx`'s
/// `orbitOnlyTurn`; neither end compiles the other, so a key changed at one end would never reach the
/// other. A missing counterpart is a FAILURE.
final class OrbitEventCopyParityTests: XCTestCase {

    private static let webLine = "src/web/src/components/OrbitEventLine.tsx"
    private static let webTranscript = "src/web/src/components/Transcript.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/OrbitEvent.swift"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let url = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: url.path) { return try String(contentsOf: url, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "OrbitEventCopyParityTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) was not found above this test file"])
    }

    /// The line's own words, and a sandbox fact's copy button and its way to the session's Sandboxes
    /// (board sandbox-running-notice).
    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try source(Self.webLine)
        let swift = try source(Self.swiftCopy)
        for key in ["transcriptFromOrbit", "transcriptDetails", "transcriptWhatAgentRead", "transcriptEventContext",
                    "transcriptCopySandboxId", "transcriptCopied", "transcriptOpenInSandboxes"] {
            XCTAssertTrue(web.contains("t('sessions.\(key)')"), "\(Self.webLine) is missing sessions.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Sessions.\(key)"), "OrbitEvent.swift is missing OrbitL10n.Sessions.\(key)")
        }
        XCTAssertTrue(web.contains("export const ORBIT_EVENT_MARK = '\(OrbitEvent.mark)';"))
        XCTAssertTrue(web.contains("return describeNote(note) || t('sessions.transcriptEventContext');"))
    }

    func testTheWordsRenderInEnglishAndSimplifiedChinese() {
        XCTAssertEqual([OrbitEvent.title, OrbitEvent.details, OrbitEvent.whatTheAgentRead, OrbitEvent.copySandboxID,
                        OrbitEvent.copied, OrbitEvent.openInSandboxes, OrbitEvent.writtenName("[]")],
                       ["From Orbit", "Details", "What the agent read", "Copy sandbox ID", "Copied",
                        "Open in Sandboxes ›", "context"])
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(OrbitEvent.writtenName("[]", l10n: zh), zh.t(OrbitL10n.Sessions.transcriptEventContext))
        XCTAssertNotEqual(OrbitEvent.writtenName("[]", l10n: zh), "context")
    }

    /// Which turns draw it: nothing typed, a note, nothing attached — the web's rule.
    func testTheWebDrawsItForTheSameTurns() throws {
        let web = try source(Self.webTranscript)
        for clause in ["node.text.trim() === ''", "!!node.note?.trim()", "!node.images?.length",
                       "!node.attachmentRefs?.length"] {
            XCTAssertTrue(web.contains("const orbitOnlyTurn = (node: TextNode): boolean =>")
                          && web.contains(clause), "the web's orbitOnlyTurn no longer asks \(clause)")
        }
    }
}
