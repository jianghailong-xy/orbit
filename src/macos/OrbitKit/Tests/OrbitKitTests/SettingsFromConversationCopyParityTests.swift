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

    private func read(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file; if the web half moved, move this check with it")
        throw CocoaError(.fileNoSuchFile)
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
            "approvalSettingsSubagentProviders",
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
        let tiers = try read(Self.tiers)
        let pages = try read(Self.pages)
        let card = try read("src/web/src/lib/settingsChange.ts")
        for key in ["theme", "uiLanguage", "translationEnabled", "translationLanguage", "translationAgentLanguage", "translationBilingual",
                    "notifySessionFinished", "notifyAgentMessage", "recaps", "promptSuggestions", "promptOptimizer",
                    "modelRouting", "optimizeFor", "defaultPermissionMode", "enableOrchestration", "cardFreeTaskCreates"] {
            let place = try XCTUnwrap(SettingsFromConversation.place(key), key)
            assertSays(index, "titleKey: '\(place.titleKey)'", in: Self.index)
            assertSays(pages, "labelKey: '\(place.webPageKey)'", in: Self.pages)
            XCTAssertNotEqual(SettingsFromConversation.title(key, l10n: zh), SettingsFromConversation.title(key), key)
            XCTAssertNotEqual(SettingsFromConversation.pathLabel(place, l10n: zh), SettingsFromConversation.pathLabel(place), key)
            if let section = place.sectionKey {
                assertSays(card, "\(key == "translationAgentLanguage" ? "agentLanguage" : key): '\(section)'", in: Self.copy)
            }
        }
        // Route by tier and Optimize For are on the web's Model routing page, which has no sections: the card names it
        // `Settings › Model routing`, as `settingPathLabel` does, and Open in Settings opens that page.
        assertSays(pages, "MODEL_ROUTING_PAGE = { path: '/settings/providers/routing', label: 'Model routing', labelKey: 'settings.pageModelRouting' }", in: Self.pages)
        assertSays(card, "[PROFILE_PAGE, ...PERSONAL_PAGES, ...RESOURCE_PAGES, MODEL_ROUTING_PAGE]", in: Self.copy)
        for key in ["modelRouting", "optimizeFor"] {
            assertSays(index, "'\(key)', '/settings/providers/routing',", in: Self.index)
            XCTAssertFalse(card.contains("\(key): '"), "the web gave \(key) a section; the native card names none")
            XCTAssertEqual(SettingsFromConversation.pathLabel(forKey: key), "Settings › Model routing", key)
            XCTAssertEqual(SettingsFromConversation.place(key)?.page, .modelRouting, key)
        }
        for key in ["defaultModel", "defaultModels", "defaultEffort", "subagentBlockedProviders"] {
            assertSays(tiers, "'\(SettingsFromConversation.title(key))'", in: Self.tiers)
        }
        // Settings → Sandboxes is now a page on iOS too: the card names it `Settings › Sandboxes`, and Open in Settings opens it.
        assertSays(index, "'sandboxesEnabled', '/settings/sandboxes', '\(SettingsFromConversation.title("sandboxesEnabled"))'", in: Self.index)
        XCTAssertEqual(SettingsFromConversation.place("sandboxesEnabled")?.page, .sandboxes)
        XCTAssertEqual(SettingsFromConversation.pathLabel(forKey: "sandboxesEnabled"), "Settings › Sandboxes")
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
