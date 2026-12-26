import Foundation
import XCTest
@testable import OrbitKit

/// The approval cards say one thing on every client by reading one catalog key: the web's `ApprovalPanel.tsx` and the
/// Apple source that draws the same words name the same `sessions.*` keys, and each has words of its own in Simplified
/// Chinese. A missing counterpart is a failure, never a skip.
enum ApprovalCopyParity {
    static let zh = OrbitL10n(.zhHans)
    static let webPanel = "src/web/src/components/ApprovalPanel.tsx"
    static let words = "src/macos/OrbitKit/Sources/OrbitKit/App/ApprovalWords.swift"
    static let cards = "src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift"

    struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test. If it moved, point this check at its new home." }
    }

    static func source(_ path: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) { return try String(contentsOf: candidate, encoding: .utf8) }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: path)
    }

    /// `sessions.<key>` in the web source, and `Sessions.<key>` in the views or `S.<key>` in `ApprovalWords`.
    static func assertShared(_ keys: [String], web: String = webPanel, file: StaticString = #filePath, line: UInt = #line) throws {
        let web = try source(web)
        let native = try source(words) + source(cards)
        for key in keys {
            XCTAssertTrue(web.contains("sessions.\(key)'"), "the web is missing sessions.\(key)", file: file, line: line)
            XCTAssertNotNil(native.range(of: #"\b(S|Sessions)\.\#(key)\b"#, options: .regularExpression),
                            "ApprovalWords.swift and ApprovalCards.swift are missing \(key)", file: file, line: line)
        }
    }

    /// The words in both languages: the English unchanged, the Chinese its own.
    static func assertTranslated(_ english: String, file: StaticString = #filePath, line: UInt = #line,
                                 _ words: (ApprovalWords) -> String?) {
        XCTAssertEqual(words(ApprovalWords(OrbitL10n(.en))), english, file: file, line: line)
        XCTAssertNotEqual(words(ApprovalWords(zh)), english, file: file, line: line)
    }
}
