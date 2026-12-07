import Foundation
import XCTest
@testable import OrbitKit

/// SwiftUI doesn't exist on Linux, so nothing here compiles the Mac's Secrets page. These hold it to the rule the web
/// page keeps (docs/design/owner-request-secrets.md §3.4): a value is typed by the owner in a secure field, goes up
/// once, and is never read back, kept, logged or shown. The DTO half is `AccountSecretsAPIClientTests.testNoReadTypeHoldsAValue`.
final class SettingsMacSecretsWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — don't delete the check."
        }
    }

    private func appSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/\(relative)")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    /// From the first `start` through the next `end` after it.
    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex), "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The model keeps lists of labels, places and dates: no stored property of it can hold a value, and a value it is
    /// handed goes straight to the API call.
    func testTheModelKeepsNoValue() throws {
        let model = try appSource("AccountSecretsModel.swift")
        let stored = model.split(separator: "\n").filter { $0.contains("private(set) var") || $0.contains("    var ") }
        XCTAssertFalse(stored.contains { $0.lowercased().contains("value") }, stored.joined(separator: "\n"))
        XCTAssertTrue(model.contains("api.createSavedSecret(label: label, value: value)"))
        XCTAssertTrue(model.contains("api.replaceSavedSecret(secret.id, value: value)"))
        XCTAssertFalse(model.contains("print("))
    }

    /// The page asks for a value only in Add and Replace, in a SecureField, and the only thing it ever puts in that
    /// field is the owner's typing or an empty string: nothing from the server is shown in it.
    func testThePageAsksForAValueOnlyInASecureFieldAndClearsIt() throws {
        let page = try appSource("Views/SettingsMacPages.swift")
        let secrets = try slice(page, from: "// MARK: - Secrets", to: "// MARK: - Providers")
        let sheet = try slice(secrets, from: "private struct SecretValueSheet", to: "private struct SecretDeleteSheet")
        XCTAssertTrue(sheet.contains("SecureField("), "the value is typed in a secure field")
        XCTAssertFalse(secrets.contains("TextField(\"Paste"), "never a plain field for the value")
        let assignments = sheet.components(separatedBy: "value = ").dropFirst().map { $0.prefix(2) }
        XCTAssertFalse(assignments.isEmpty)
        XCTAssertTrue(assignments.allSatisfy { $0 == "\"\"" }, "the field is only ever cleared, never filled: \(assignments)")
        XCTAssertTrue(sheet.contains(".onDisappear { value = \"\" }"), "the value goes with the sheet")
        // The page shows labels, places and dates; nothing it reads has a value to show.
        XCTAssertFalse(secrets.replacingOccurrences(of: "$value", with: "").contains("Text(value"))
    }
}
