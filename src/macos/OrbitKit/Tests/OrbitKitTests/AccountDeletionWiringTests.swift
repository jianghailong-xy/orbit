import Foundation
import XCTest

/// Deleting one's own account from the iOS app (App Store Review Guideline 5.1.1(v)). SwiftUI doesn't
/// exist on Linux, so this holds Settings and `AppModel` to their source: the row is there, it asks
/// with what deleting does before doing it, it calls the server, and the app signs out after.
final class AccountDeletionWiringTests: XCTestCase {
    private struct SourceMissing: Error { let path: String }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String = "\n    }\n") throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex))
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    func testSettingsOffersDeleteAccountAndAsksFirst() throws {
        let settings = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsSheet.swift")
        XCTAssertTrue(settings.contains("            signOutSection\n            deleteAccountSection\n"))
        let section = try slice(settings, from: "private var deleteAccountSection: some View {")
        XCTAssertTrue(section.contains("Button(role: .destructive) { confirmingDelete = true }"))
        XCTAssertTrue(section.contains(".foregroundStyle(Color.red)"), "the glyph in the word's red")
        XCTAssertTrue(settings.contains(".orbitConfirmation(l10n.t(OrbitL10n.Settings.deleteAccountTitle), isPresented: $confirmingDelete) {"))
        XCTAssertTrue(settings.contains("Button(l10n.t(OrbitL10n.Settings.deleteAccount), role: .destructive) { deleteAccount() }"))
        XCTAssertTrue(settings.contains("Text(l10n.t(OrbitL10n.Settings.deleteAccountMessage))"))
        XCTAssertTrue(try slice(settings, from: "private func deleteAccount() {").contains("await model.deleteAccount()"))
    }

    func testDeletingCallsTheServerThenSignsOut() throws {
        let model = try source("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        let delete = try slice(model, from: "func deleteAccount() async -> String? {")
        let call = try XCTUnwrap(delete.range(of: "_ = try await api.deleteAccount()"))
        let logout = try XCTUnwrap(delete.range(of: "logout()"))
        XCTAssertLessThan(call.lowerBound, logout.lowerBound, "signed out only once the server has deleted it")
        let api = try source("src/macos/OrbitKit/Sources/OrbitKit/Net/APIClient.swift")
        XCTAssertTrue(api.contains(#"public func deleteAccount() async throws -> AccountClosed { try await delete("users/me") }"#))
    }
}
