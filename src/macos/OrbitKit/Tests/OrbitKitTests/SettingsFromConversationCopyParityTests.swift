import Foundation
import XCTest
@testable import OrbitKit

/// Settings from a conversation says on the Apple clients what the web says (docs/settings-from-conversation-design.md
/// §8): the card, its folded lines, the Open in Settings row, the line under a changed Settings row, and the titles,
/// pages and value names they use. Every native string is looked up in the web source it came from; a missing
/// counterpart is a FAILURE, never a skip.
final class SettingsFromConversationCopyParityTests: XCTestCase {
    private static let copy = "src/web/src/lib/settingsChange.ts"
    private static let card = "src/web/src/components/SettingsChangeCard.tsx"
    private static let line = "src/web/src/components/settings/SettingChangedLine.tsx"
    private static let index = "src/shared/src/settingsIndex.ts"
    private static let tiers = "src/shared/src/settingsTiers.ts"
    private static let pages = "src/web/src/pages/settings/settingsIndex.ts"
    private static let translation = "src/shared/src/translation.ts"
    private let zh = OrbitL10n(.zhHans)
    private static let nativeKit = "src/macos/OrbitKit/Sources/OrbitKit/App/SettingsFromConversation.swift"

    private func readRaw(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file; if the web half moved, move this check with it")
        throw CocoaError(.fileNoSuchFile)
    }

    private func read(_ relative: String) throws -> String {
        try readRaw(relative).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    }

    private func stripJSComments(_ source: String) -> String {
        source
            .replacingOccurrences(of: "(?s)/\\*.*?\\*/", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "//[^\n]*", with: "", options: .regularExpression)
    }

    private func captureMatches(_ pattern: String, in text: String) throws -> [[String]] {
        let regex = try NSRegularExpression(pattern: pattern)
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.matches(in: text, range: range).map { match in
            (0..<match.numberOfRanges).map { idx in
                let r = match.range(at: idx)
                guard r.location != NSNotFound, let swiftRange = Range(r, in: text) else { return "" }
                return String(text[swiftRange])
            }
        }
    }

    private func parseSettingsTiers(_ raw: String) throws -> (
        tieredKeys: [String],
        rows: [(key: String, personalMember: String?, inlineTitle: String?, isRowless: Bool)]
    ) {
        let clean = stripJSComments(raw)
        let tierBlockMatches = try captureMatches("(?s)export const SETTING_TIER_KEYS = \\{(.*?)\\} as const", in: clean)
        let tierBlock = try XCTUnwrap(tierBlockMatches.first?[1], "SETTING_TIER_KEYS not found in \(Self.tiers)")
        let tieredKeys = try captureMatches("'([A-Za-z0-9_]+)'", in: tierBlock).map { $0[1] }
        XCTAssertFalse(tieredKeys.isEmpty, "No tiered keys parsed from SETTING_TIER_KEYS")

        let rowsBlockMatches = try captureMatches("(?s)export const SETTING_ROWS[^=]*= \\{(.*?)\\};", in: clean)
        let rowsBlock = try XCTUnwrap(rowsBlockMatches.first?[1], "SETTING_ROWS not found in \(Self.tiers)")
        var parsedRows: [(key: String, personalMember: String?, inlineTitle: String?, isRowless: Bool)] = []
        for rawLine in rowsBlock.components(separatedBy: .newlines) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty else { continue }
            if let m = try captureMatches("^([A-Za-z0-9_]+):\\s*row\\(PERSONAL_SETTINGS\\.([A-Za-z0-9_]+)\\)", in: line).first {
                parsedRows.append((key: m[1], personalMember: m[2], inlineTitle: nil, isRowless: false))
            } else if let m = try captureMatches("^([A-Za-z0-9_]+):\\s*\\{\\s*title:\\s*'([^']+)',\\s*path:\\s*null,\\s*anchor:\\s*null\\s*\\}", in: line).first {
                parsedRows.append((key: m[1], personalMember: nil, inlineTitle: m[2], isRowless: true))
            } else {
                XCTFail("Unrecognized SETTING_ROWS entry in \(Self.tiers): \(line)")
            }
        }
        return (tieredKeys, parsedRows)
    }

    private func assertSays(_ source: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(source.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    private func assertShared(_ namespace: String, _ keys: [String], line: UInt = #line) throws {
        let web = try read(Self.copy), native = try read(Self.nativeKit)
        let constants = "OrbitL10n." + namespace.prefix(1).uppercased() + namespace.dropFirst()
        for key in keys {
            XCTAssertTrue(web.contains("'\(namespace).\(key)'"), "\(Self.copy) is missing \(namespace).\(key)", line: line)
            XCTAssertNotNil(native.range(of: "\(constants)\\.\(key)\\b", options: .regularExpression),
                            "SettingsFromConversation.swift is missing \(constants).\(key)", line: line)
        }
    }

    func testTheCardAndItsFoldedLinesReadTheWebsKeys() throws {
        try assertShared("sessions", [
            "approvalSettingsHeading", "approvalSettingsNewSessionsOnly", "approvalSettingsAgentSays", "approvalSettingsFoot",
            "approvalSaveChanges", "approvalChatEmoji", "approvalSettingsDeclinePlaceholder", "ownerRequestDecline",
            "ownerRequestKeepIt", "approvalSettingsChanged", "approvalSettingsUndone", "ownerRequestDeclined",
            "approvalSettingsStale", "approvalSettingsOpen", "approvalSettingsTurnedOn", "approvalSettingsTurnedOff",
            "approvalSettingsSetFrom", "approvalSettingsAConversation", "approvalSettingsUntitled", "approvalSettingsEngineDefault",
            "approvalSettingsDefault", "approvalSettingsDefaultModels", "approvalSettingsDefaultEffort",
            "approvalSettingsLivenessWindow",
        ])
        try assertShared("common", ["undo", "on", "off", "none"])
        try assertShared("settings", [
            "title", "system", "light", "dark", "feishuGroupModeDefault", "feishuGroupModePlan", "feishuGroupModeAcceptEdits",
            "feishuGroupModeAuto", "feishuGroupModeDontAsk", "feishuGroupModeBypass", "providersDefaultModel",
        ])
    }

    func testTheEnglishIsWhatItWasAndChineseHasItsOwn() {
        XCTAssertEqual(SettingsChangeCopy.heading(2), "⚙️ Confirm: change 2 settings?")
        XCTAssertEqual(SettingsChangeCopy.changed(1), "✓ Changed 1 setting")
        XCTAssertEqual(SettingsChangeCopy.agentSays("why"), "The agent says: why")
        XCTAssertEqual(SettingsChangeCopy.save, "Save changes")
        XCTAssertEqual(SettingsChangeCopy.chat, "💬 Chat about this")
        XCTAssertEqual(SettingsChangeCopy.foot, "Only these change. You can change them back in Settings.")
        XCTAssertEqual(SettingsChangeCopy.openInSettings, "Open in Settings")
        XCTAssertEqual(SettingsChangeCopy.heading(2, l10n: zh), zh.t(OrbitL10n.Sessions.approvalSettingsHeading, ["count": 2]))
        XCTAssertNotEqual(SettingsChangeCopy.heading(2, l10n: zh), SettingsChangeCopy.heading(2))
        XCTAssertNotEqual(SettingsChangeCopy.changed(1, l10n: zh), SettingsChangeCopy.changed(1))
        let mark = SettingChangedBy(sessionId: "s", requestId: "r", at: "2026-10-01T00:00:00Z", from: .bool(false))
        let now = RelativeTime.parse("2026-10-01T02:00:00Z")!
        XCTAssertEqual(SettingsFromConversation.changedLine(mark, now: now), "Turned on from a conversation · 2h ago · ")
        let line = SettingsFromConversation.changedLine(mark, now: now, l10n: zh)
        XCTAssertFalse(line.contains("ago") || line.contains("from"), line)
    }

    /// The third fold: a 409 SETTINGS_STALE keeps the card PENDING, says the stale line and offers Decline, which sends
    /// that same line as the reason. Both clients are read, so neither can drop the fold alone.
    func testTheStaleFoldIsTheSameOnBothClients() throws {
        let web = try read(Self.card)
        assertSays(web, "{COPY.stale}", in: Self.card)
        assertSays(web, "decline.mutate(SETTINGS_CHANGE_COPY.stale)", in: Self.card)
        assertSays(web, "=== 'SETTINGS_STALE'", in: Self.card)
        let native = try read("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsChangeViews.swift")
        assertSays(native, "Text(l10n.t(OrbitL10n.Sessions.approvalSettingsStale))", in: "SettingsChangeViews.swift")
        assertSays(native, "decline(SettingsChangeCopy.stale)", in: "SettingsChangeViews.swift")
        assertSays(native, "SettingsFromConversation.isStale(error)", in: "SettingsChangeViews.swift")
        XCTAssertEqual(SettingsChangeCopy.stale, "This setting changed since it was proposed.")
    }

    func testTheCardHasNoAlwaysAllowAndTheSameTwoButtons() throws {
        let web = try read(Self.card)
        assertSays(web, "{COPY.save}", in: Self.card)
        assertSays(web, "{COPY.chat}", in: Self.card)
        // The card's own comment says there is no Always allow; the words it draws are what this checks.
        let drawn = web
            .replacingOccurrences(of: "(?s)/\\*.*?\\*/", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "//[^\n]*", with: "", options: .regularExpression)
        XCTAssertFalse(drawn.contains("Always allow") || drawn.contains("approvalAlwaysAllow"), "the web card grew an Always allow; the native card has none (design §2, Q3)")
    }

    func testEveryRowTitlePageAndSectionIsTheWebs() throws {
        let index = try read(Self.index)
        let tiersRaw = try readRaw(Self.tiers)
        let pages = try read(Self.pages)
        let card = try read("src/web/src/lib/settingsChange.ts")
        let parsed = try parseSettingsTiers(tiersRaw)
        XCTAssertEqual(Set(parsed.tieredKeys), Set(parsed.rows.map(\.key)),
                       "SETTING_TIER_KEYS and SETTING_ROWS must contain the exact same keys")

        for entry in parsed.rows {
            let key = entry.key
            if entry.isRowless {
                XCTAssertNil(SettingsFromConversation.place(key),
                             "\(key) is rowless in \(Self.tiers) but mapped in SettingsFromConversation.rows")
                XCTAssertNil(SettingsFromConversation.pathLabel(forKey: key),
                             "\(key) is rowless and must not have a pathLabel")
                let expectedTitle = try XCTUnwrap(entry.inlineTitle, key)
                XCTAssertEqual(SettingsFromConversation.title(key), expectedTitle,
                               "\(key) title mismatch with \(Self.tiers)")
                XCTAssertNotEqual(SettingsFromConversation.title(key, l10n: zh), SettingsFromConversation.title(key), key)
            } else {
                let place = try XCTUnwrap(SettingsFromConversation.place(key),
                                          "\(key) has a row in \(Self.tiers) but is missing from SettingsFromConversation.rows")
                XCTAssertNotNil(SettingsFromConversation.pathLabel(forKey: key), key)
                assertSays(index, "titleKey: '\(place.titleKey)'", in: Self.index)
                assertSays(pages, "labelKey: '\(place.webPageKey)'", in: Self.pages)
                XCTAssertNotEqual(SettingsFromConversation.title(key, l10n: zh), SettingsFromConversation.title(key), key)
                XCTAssertNotEqual(SettingsFromConversation.pathLabel(place, l10n: zh), SettingsFromConversation.pathLabel(place), key)
                let member = try XCTUnwrap(entry.personalMember, key)
                if let section = place.sectionKey {
                    assertSays(card, "\(member): '\(section)'", in: Self.copy)
                }
                if place.page == .modelRouting {
                    assertSays(index, "'\(member)', '/settings/providers/routing',", in: Self.index)
                    XCTAssertFalse(card.contains("\(member): '"),
                                   "the web gave \(key) a section; the native card names none")
                    XCTAssertEqual(SettingsFromConversation.pathLabel(forKey: key), "Settings › Model routing", key)
                }
                if place.page == .sandboxes {
                    assertSays(index, "'\(member)', '/settings/sandboxes', '\(place.title)'", in: Self.index)
                    XCTAssertEqual(SettingsFromConversation.pathLabel(forKey: key), "Settings › Sandboxes", key)
                }
            }
        }
        // Route by tier, Optimize For, Run pinned tasks elsewhere, and SubAgent providers are on the web's Model
        // routing page, which has no sections: the card names it `Settings › Model routing`, and Open in Settings opens it.
        assertSays(pages, "MODEL_ROUTING_PAGE = { path: '/settings/providers/routing', label: 'Model routing', labelKey: 'settings.pageModelRouting' }", in: Self.pages)
        assertSays(card, "[PROFILE_PAGE, ...PERSONAL_PAGES, ...RESOURCE_PAGES, MODEL_ROUTING_PAGE]", in: Self.copy)
    }

    func testValueNamesAreTheWebs() throws {
        let web = try read(Self.copy)
        for key in ["system", "light", "dark", "optimizeCost", "optimizeBalance", "optimizeIntelligence"] {
            assertSays(web, "'settings.\(key)'", in: Self.copy)
        }
        for native in ["System", "Light", "Dark", "Cost", "Balance", "Intelligence"] {
            XCTAssertTrue([SettingsFromConversation.valueLabel("theme", .string(native.lowercased())),
                           SettingsFromConversation.valueLabel("optimizeFor", .string(native.lowercased()))].contains(native), native)
        }
        for (key, value, english) in [("defaultEffort", .null, "Engine default"), ("defaultModel", .null, "None"),
                                      ("recaps", .null, "Default"), ("recaps", .bool(true), "On"), ("recaps", .bool(false), "Off")]
            as [(String, JSONValue, String)] {
            XCTAssertEqual(SettingsFromConversation.valueLabel(key, value), english)
            XCTAssertNotEqual(SettingsFromConversation.valueLabel(key, value, l10n: zh), english)
        }
        let languages = try read(Self.translation)
        for language in TranslationLanguage.allCases {
            assertSays(languages, "'\(language.name)'", in: Self.translation)
        }
        let modes = try read("src/web/src/lib/workspaceDefaults.ts")
        for mode in AgentDefaults.permissionModes {
            assertSays(modes, "label: \(AgentDefaults.label(mode).contains("'") ? "\"\(AgentDefaults.label(mode))\"" : "'\(AgentDefaults.label(mode))'")",
                       in: "workspaceDefaults.ts")
        }
    }

    func testTheNativeLogicFileIsTheOneThisParityReads() throws {
        // Pinned so a moved logic file does not leave the parity above reading words nobody draws.
        _ = try read(Self.nativeKit)
    }
}
