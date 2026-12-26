import Foundation
import XCTest
@testable import OrbitKit

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shells. These hold Settings →
/// Access tokens to the source it is (docs/personal-access-token-design.md §9): on iOS a page of
/// Settings' sheet, on macOS a section of the one grouped form, both listing the account's tokens in
/// the same rows and revoking one only after asking — and neither ever issuing one, which is the
/// web's alone. Each check reads the slice of the file it is about, so a match elsewhere can't pass it.
final class AccessTokensWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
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

    private func appSource(_ relative: String) throws -> String {
        try source("src/macos/OrbitApp/Sources/OrbitApp/\(relative)")
    }

    /// From the first `start` through the next `end` after it.
    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func iosPage() throws -> String {
        code(try slice(try appSource("Views/SettingsSheet.swift"),
                       from: "private struct AccessTokensSettingsPage: View {", to: "\n#endif"))
    }

    private func macSection() throws -> String {
        code(try slice(try appSource("Views/SettingsMacCorePages.swift"),
                       from: "struct SettingsMacAccessTokensPage: View {", to: "\n#endif"))
    }

    /// Settings' Account group opens the page from its own row, which says how many tokens work.
    func testTheIOSRowOpensThePageAndCountsTheTokensThatWork() throws {
        XCTAssertEqual(SettingsHome.page(.accessTokens), .accessTokens)
        let sheet = try appSource("Views/SettingsSheet.swift")
        let pages = code(try slice(sheet, from: "private struct SettingsPageView: View {", to: "// MARK: - The list"))
        XCTAssertTrue(pages.contains("case .accessTokens:   AccessTokensSettingsPage()"))
        let list = code(try slice(sheet, from: "struct SettingsHomeView: View {", to: "private struct SettingsRowLabel: View {"))
        XCTAssertTrue(list.contains("return model.accessTokens?.activeCount.map { SettingsHome.accessTokensValue(active: $0, l10n: l10n) }"))
        XCTAssertTrue(list.contains(".task { await model.accessTokens?.load() }"),
                      "the row's count is read when Settings opens, as Shared links' is")
    }

    /// The iOS page lists the account's tokens in the web's two tabs, in the shared row, and a swipe
    /// or the context menu only asks: the revoke itself is the confirmation's destructive button.
    func testTheIOSPageListsTheTokensAndRevokesOnlyAfterAsking() throws {
        let page = try iosPage()
        XCTAssertTrue(page.contains("ForEach(AccessTokensList.Tab.allCases)"))
        XCTAssertTrue(page.contains("AccessTokensList.tokens(tokens, in: tab)"))
        XCTAssertTrue(page.contains("AccessTokenRow(token: token, now: Date())"))
        XCTAssertTrue(page.contains("Text(l10n.t(OrbitL10n.Settings.subtitleAccessTokens) + \" \" + l10n.t(OrbitL10n.Settings.accessTokensIssuedOnWeb))"),
                      "the page says where a new token is made, since it can't make one")
        XCTAssertTrue(page.contains(".task { await model.accessTokens?.load() }"))
        XCTAssertTrue(page.contains(".refreshable { await model.accessTokens?.load() }"))

        let row = try slice(page, from: "private func row(_ token: AccessToken) -> some View {",
                            to: "private func revoke(_ token: AccessToken) async {")
        XCTAssertTrue(row.contains(".swipeActions(edge: .trailing) {"))
        XCTAssertTrue(row.contains(".contextMenu {"))
        XCTAssertTrue(row.contains("if AccessTokensList.canRevoke(token) {"), "only a working token offers Revoke")
        XCTAssertFalse(row.contains("revoke(token)"), "a swipe asks first; it never revokes by itself")
        XCTAssertTrue(row.contains("pendingRevoke = token"))

        XCTAssertTrue(page.contains(".orbitConfirmation({ AccessTokensList.revokeTitle($0, l10n: l10n) }, isPresented: revokeAsked,"))
        XCTAssertTrue(page.contains("Button(l10n.t(OrbitL10n.Settings.accessTokensRevoke), role: .destructive) { Task { await revoke(token) } }"))
        XCTAssertTrue(page.contains("Text(l10n.t(OrbitL10n.Settings.accessTokensRevokeDetail))"))
        XCTAssertTrue(page.contains("show(AccessTokensList.notRevoked(reason, l10n: l10n))"), "a failed revoke says why")
    }

    /// macOS: its own `SettingsMacAccessTokensPage` in `SettingsMacShell`, read when the page opens,
    /// with each working token's Revoke button asking on its own row.
    func testTheMacFormHasTheSectionAndRevokesOnlyAfterAsking() throws {
        let shell = code(try appSource("Views/SettingsMacShell.swift"))
        XCTAssertTrue(shell.contains("case .accessTokens: SettingsMacAccessTokensPage()"))

        let section = try macSection()
        XCTAssertTrue(section.contains(".task { await model.accessTokens?.load() }"))
        XCTAssertTrue(section.contains("Text(l10n.t(OrbitL10n.Settings.accessTokensIssuedOnWeb))"))
        XCTAssertTrue(section.contains("SettingsMacTabs("))
        XCTAssertTrue(section.contains("AccessTokensList.Tab.allCases"))
        // One cell per column under the heads, not the shared AccessTokenRow block (task 35D6ZFlV).
        XCTAssertTrue(section.contains("private func row(_ token: AccessToken, first: Bool, width: CGFloat)"))
        XCTAssertTrue(section.contains("private static func columns(for table: CGFloat, l10n: OrbitL10n)"))
        XCTAssertTrue(section.contains("Self.width(cols[0].1, of: width)"))
        XCTAssertTrue(section.contains("AccessTokensList.hint(token)"))
        XCTAssertTrue(section.contains("AccessTokensList.workspacesLine(token, l10n: l10n)"))
        XCTAssertTrue(section.contains("OrbitL10n.Settings.accessTokensNeverExpires"))
        XCTAssertTrue(section.contains("OrbitL10n.Settings.accessTokensCreatedCli"))
        XCTAssertFalse(section.contains("AccessTokenRow(token: token, now: Date())"))
        XCTAssertTrue(section.contains("if AccessTokensList.canRevoke(token) {"))
        XCTAssertTrue(section.contains("Button(l10n.t(OrbitL10n.Settings.accessTokensRevoke)) { pendingRevoke = token }"),
                      "the row's button only asks")
        XCTAssertTrue(section.contains(".orbitConfirmation(AccessTokensList.revokeTitle(token, l10n: l10n), isPresented: revokeAsked(token)) {"))
        XCTAssertTrue(section.contains("Button(l10n.t(OrbitL10n.Settings.accessTokensRevoke), role: .destructive) { Task { await revoke(token) } }"))
        XCTAssertTrue(section.contains("Text(l10n.t(OrbitL10n.Settings.accessTokensRevokeDetail))"))
    }

    /// Both read one model per account, which `AppModel` builds with the others.
    func testOneModelPerAccountServesBoth() throws {
        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("private(set) var accessTokens: AccessTokensModel?"))
        XCTAssertTrue(app.contains("accessTokens = AccessTokensModel(baseURL: url, tokenStore: tokenStore)"))
        let model = code(try appSource("AccessTokensModel.swift"))
        XCTAssertTrue(model.contains("tokens = try await api.accessTokens()"))
        XCTAssertTrue(model.contains("try await api.revokeAccessToken(token.id)"))
    }

    /// v1 lists and revokes; issuing is the web's alone (§9) — no door for it in OrbitKit, and no
    /// press for it in either app. And no sibling `async let` in what this added: iOS 27's runtime
    /// can abort tearing several of them down (d22b276cc).
    func testTheAppsNeverIssueATokenAndUseNoAsyncLets() throws {
        let client = code(try source("src/macos/OrbitKit/Sources/OrbitKit/Net/APIClient.swift"))
        XCTAssertFalse(client.contains("post(\"access-tokens\""), "OrbitKit has no door that issues a token")
        let added = [try iosPage(), try macSection(),
                     code(try appSource("AccessTokensModel.swift")),
                     code(try appSource("Views/AccessTokenRow.swift"))]
        for text in added {
            XCTAssertFalse(text.contains("issueAccessToken"), "an app surface reaches for issuing a token")
            XCTAssertFalse(text.contains("\"access-tokens\""), "an app surface calls the token doors itself")
            XCTAssertFalse(text.contains("async let"), "sibling async lets abort on iOS 27")
        }
    }
}
