import Foundation

/// Settings from a conversation, on the Apple clients (docs/settings-from-conversation-design.md §8): the words of a
/// SETTINGS_CHANGE card, of an `orbit-settings:` link card and of a changed Settings row, and the rules with no view
/// in them — where a setting is in Settings and how a value reads there. Web parity: `lib/settingsChange.ts`,
/// `components/SettingsChangeCard.tsx`, `SettingsLinkCard.tsx`, `settings/SettingChangedLine.tsx`.
public enum SettingsChangeCopy {
    private static let en = OrbitL10n(.en)
    public static func heading(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.approvalSettingsHeading, ["count": .number(count)])
    }
    public static func agentSays(_ why: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.approvalSettingsAgentSays, ["why": .text(why)])
    }
    public static func changed(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.approvalSettingsChanged, ["count": .number(count)])
    }
    /// A saved card's one line on a phone, after its icon: "Changed 2 settings · Nov 23 14:02", as a reopened project's.
    public static func phoneLine(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let line = changed(SettingsFromConversation.entries(request.payload).count, l10n: l10n)
        let words = line.hasPrefix("✓ ") ? String(line.dropFirst(2)) : line
        guard let at = request.resolvedAt, let date = RelativeTime.parse(at) else { return words }
        return "\(words) · \(ProjectReopenCopy.when(date, l10n))"
    }
    // The static words are English; a view draws the same keys in the UI language.
    public static var newSessionsOnly: String { en.t(OrbitL10n.Sessions.approvalSettingsNewSessionsOnly) }
    public static var foot: String { en.t(OrbitL10n.Sessions.approvalSettingsFoot) }
    public static var save: String { en.t(OrbitL10n.Sessions.approvalSaveChanges) }
    public static var chat: String { en.t(OrbitL10n.Sessions.approvalChatEmoji) }
    public static var declinePlaceholder: String { en.t(OrbitL10n.Sessions.approvalSettingsDeclinePlaceholder) }
    public static var decline: String { en.t(OrbitL10n.Sessions.ownerRequestDecline) }
    public static var keep: String { en.t(OrbitL10n.Sessions.ownerRequestKeepIt) }
    public static var undo: String { en.t(OrbitL10n.Common.undo) }
    public static var undone: String { en.t(OrbitL10n.Sessions.approvalSettingsUndone) }
    public static var declined: String { en.t(OrbitL10n.Sessions.ownerRequestDeclined) }
    public static var stale: String { en.t(OrbitL10n.Sessions.approvalSettingsStale) }
    public static var openInSettings: String { en.t(OrbitL10n.Sessions.approvalSettingsOpen) }
    public static var turnedOn: String { en.t(OrbitL10n.Sessions.approvalSettingsTurnedOn) }
    public static var turnedOff: String { en.t(OrbitL10n.Sessions.approvalSettingsTurnedOff) }
    public static var setFrom: String { en.t(OrbitL10n.Sessions.approvalSettingsSetFrom) }
    public static var aConversation: String { en.t(OrbitL10n.Sessions.approvalSettingsAConversation) }
    public static var untitledConversation: String { en.t(OrbitL10n.Sessions.approvalSettingsUntitled) }
}

/// One change on a card, as the request's payload holds it (`{changes: [{key, from, to, tier}]}`).
public struct SettingsChangeEntry: Equatable, Sendable {
    public let key: String
    public let from: JSONValue
    public let to: JSONValue
    public let tier: Int
    public init(key: String, from: JSONValue, to: JSONValue, tier: Int) {
        self.key = key
        self.from = from
        self.to = to
        self.tier = tier
    }
}

/// One setting's mark from `GET /users/me` (design §5.3): the conversation it was changed from, when, and what it was.
public struct SettingChangedBy: Codable, Equatable, Sendable {
    public let sessionId: String
    public let requestId: String
    public let at: String
    public let from: JSONValue?
    public let sessionTitle: String?

    public init(sessionId: String, requestId: String, at: String, from: JSONValue? = nil, sessionTitle: String? = nil) {
        self.sessionId = sessionId
        self.requestId = requestId
        self.at = at
        self.from = from
        self.sessionTitle = sessionTitle
    }

    private enum CodingKeys: String, CodingKey { case sessionId, requestId, at, from, sessionTitle }

    /// Read leniently: a mark this build cannot read costs the one line, never the account.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = (try? c.decodeIfPresent(String.self, forKey: .sessionId)) ?? ""
        requestId = (try? c.decodeIfPresent(String.self, forKey: .requestId)) ?? ""
        at = (try? c.decodeIfPresent(String.self, forKey: .at)) ?? ""
        from = (try? c.decodeIfPresent(JSONValue.self, forKey: .from)) ?? nil
        sessionTitle = (try? c.decodeIfPresent(String.self, forKey: .sessionTitle)) ?? nil
    }
}

/// A Settings row, found by its link name or by the preference key it writes.
public struct SettingPlace: Equatable, Sendable {
    public let key: String
    public let titleKey: String
    /// The page of Settings on the phone that holds the row; nil for a row on Settings' own list (Theme).
    public let page: SettingsPage?
    /// The web page's name and the section under it, for the `Settings › General › Translation` line.
    public let webPageKey: String
    public let sectionKey: String?

    public var title: String { OrbitL10n(.en).t(titleKey) }
    public var webPage: String { OrbitL10n(.en).t(webPageKey) }
    public var section: String? { sectionKey.map { OrbitL10n(.en).t($0) } }
}

public enum SettingsFromConversation {
    private static let rows: [String: SettingPlace] = {
        func row(_ key: String, _ titleKey: String, _ page: SettingsPage?, _ webPageKey: String, _ sectionKey: String?)
            -> (String, SettingPlace) {
            (key, SettingPlace(key: key, titleKey: titleKey, page: page, webPageKey: webPageKey, sectionKey: sectionKey))
        }
        typealias Settings = OrbitL10n.Settings
        return Dictionary(uniqueKeysWithValues: [
            row("theme", Settings.theme, .appearance, Settings.appearance, nil),
            row("uiLanguage", Settings.language, .appearance, Settings.appearance, nil),
            row("translationEnabled", Settings.translateConversations, .general, Settings.pageGeneral, Settings.sectionTranslation),
            row("translationLanguage", Settings.yourLanguage, .general, Settings.pageGeneral, Settings.sectionTranslation),
            row("translationAgentLanguage", Settings.agentsWorkIn, .general, Settings.pageGeneral, Settings.sectionTranslation),
            row("translationBilingual", Settings.showBothLanguages, .general, Settings.pageGeneral, Settings.sectionTranslation),
            row("notifySessionFinished", Settings.notifySessionFinished, .notifications, Settings.pageNotifications, nil),
            row("notifyAgentMessage", Settings.notifyAgentMessage, .notifications, Settings.pageNotifications, nil),
            row("recaps", Settings.sessionRecaps, .general, Settings.pageGeneral, Settings.sectionNewSessions),
            row("promptSuggestions", Settings.suggestedReplies, .general, Settings.pageGeneral, Settings.sectionNewSessions),
            row("promptOptimizer", Settings.promptOptimizer, .general, Settings.pageGeneral, Settings.sectionNewSessions),
            // Providers → Model routing on the web, a page with no sections: `Settings › Model routing`.
            row("modelRouting", Settings.routeByTier, .modelRouting, Settings.pageModelRouting, nil),
            row("optimizeFor", Settings.optimizeFor, .modelRouting, Settings.pageModelRouting, nil),
            row("relaxBlockedPins", Settings.runPinnedElsewhere, .modelRouting, Settings.pageModelRouting, nil),
            row("subagentBlockedProviders", Settings.subagentBlockedProviders, .modelRouting, Settings.pageModelRouting, nil),
            row("defaultPermissionMode", Settings.defaultPermissionMode, .general, Settings.pageGeneral, Settings.sectionNewSessions),
            row("enableOrchestration", Settings.letSessionsOrchestrate, .general, Settings.pageGeneral, Settings.sectionOrchestration),
            row("cardFreeTaskCreates", Settings.cardFreeTaskCreates, .general, Settings.pageGeneral, Settings.sectionOrchestration),
            row("sandboxesEnabled", Settings.sandboxes, .sandboxes, Settings.pageSandboxes, nil),
            row("previewsEnabled", Settings.previews, .sandboxes, Settings.pageSandboxes, nil),
            row("servicesEnabled", Settings.services, .sandboxes, Settings.pageSandboxes, nil),
            row("acceptBetaUpdates", Settings.betaUpdates, .general, Settings.pageGeneral, Settings.updates),
        ])
    }()

    /// The keys with no row of their own in Settings (the composer's defaults, the coordinator liveness window), by title.
    private static let rowless: [String: String] = [
        "defaultModel": OrbitL10n.Settings.providersDefaultModel,
        "defaultModels": OrbitL10n.Sessions.approvalSettingsDefaultModels,
        "defaultEffort": OrbitL10n.Sessions.approvalSettingsDefaultEffort,
        "coordinatorLivenessWindowSeconds": OrbitL10n.Sessions.approvalSettingsLivenessWindow,
        // The DingTalk bot's own setting, not a preference.
        "dingtalkSessionModel": OrbitL10n.Sessions.approvalSettingsDingTalkModel,
    ]

    /// The URL scheme for links to a Settings row (`orbit-settings:<key or anchor>`).
    public static let scheme = "orbit-settings"

    /// The row an `orbit-settings:` link or a key names, in either spelling the web takes (`agentLanguage` is the
    /// row's anchor, `translationAgentLanguage` its key). Nil for a name with no row in Settings.
    public static func place(_ name: String) -> SettingPlace? {
        rows[name == "agentLanguage" ? "translationAgentLanguage" : name]
    }

    /// The row an `orbit-settings:<name>` URL names (accepting both preference keys and the `agentLanguage`
    /// anchor alias), or nil for any other scheme or an unmapped name.
    public static func place(for url: URL) -> SettingPlace? {
        guard url.scheme?.lowercased() == scheme else { return nil }
        let name = String(url.absoluteString.dropFirst(scheme.count + 1))
        return place(name)
    }

    /// A key's title as the card shows it, row or not.
    public static func title(_ key: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        (place(key)?.titleKey ?? rowless[key]).map { l10n.t($0) } ?? key
    }

    /// `Settings › General › Translation`: where a row is, as the card and the link card name it.
    public static func pathLabel(_ place: SettingPlace, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [OrbitL10n.Settings.title, place.webPageKey, place.sectionKey].compactMap { $0 }.map { l10n.t($0) }.joined(separator: " › ")
    }

    /// A key's place as the card names it, or nil for a key with no Settings row.
    public static func pathLabel(forKey key: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        place(key).map { pathLabel($0, l10n: l10n) }
    }

    /// The changes a SETTINGS_CHANGE request carries, in the order filed. Entries naming no known key are left out.
    public static func entries(_ payload: JSONValue?) -> [SettingsChangeEntry] {
        guard case .array(let changes)? = payload?["changes"] else { return [] }
        return changes.compactMap { change in
            guard let key = change["key"]?.stringValue, place(key) != nil || rowless[key] != nil else { return nil }
            return SettingsChangeEntry(key: key, from: change["from"] ?? .null, to: change["to"] ?? .null,
                                       tier: change["tier"]?.intValue ?? 1)
        }
    }

    /// Consecutive rows on the same Settings page share one path line; a key with no row of its own has none.
    public static func groups(_ entries: [SettingsChangeEntry], l10n: OrbitL10n = OrbitL10n(.en))
        -> [(path: String?, entries: [SettingsChangeEntry])] {
        var out: [(path: String?, entries: [SettingsChangeEntry])] = []
        for entry in entries {
            let path = pathLabel(forKey: entry.key, l10n: l10n)
            if let last = out.last, last.path == path {
                out[out.count - 1].entries.append(entry)
            } else {
                out.append((path: path, entries: [entry]))
            }
        }
        return out
    }

    /// A value as the Settings page shows it: `Chinese (Simplified)`, not `zh-Hans`; `On`, not `true`.
    public static func valueLabel(_ key: String, _ value: JSONValue, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if case .bool(let on) = value { return l10n.t(on ? OrbitL10n.Common.on : OrbitL10n.Common.off) }
        switch key {
        case "translationLanguage", "translationAgentLanguage":
            if let raw = value.stringValue, let language = TranslationLanguage(rawValue: raw) { return language.localizedName(l10n) }
        case "theme":
            switch value.stringValue {
            case "system": return l10n.t(OrbitL10n.Settings.system)
            case "light": return l10n.t(OrbitL10n.Settings.light)
            case "dark": return l10n.t(OrbitL10n.Settings.dark)
            default: break
            }
        case "uiLanguage":
            if let raw = value.stringValue, let preference = UiLanguagePreference(rawValue: raw) {
                return preference == .system ? l10n.t(OrbitL10n.Settings.system) : preference.displayName
            }
        case "optimizeFor":
            if let raw = value.stringValue, let pick = OptimizeFor(rawValue: raw) { return pick.label(l10n: l10n) }
        case "defaultPermissionMode":
            if let raw = value.stringValue, let mode = PermissionMode(rawValue: raw) {
                return l10n.t(permissionLabelKey(mode))
            }
        case "defaultEffort":
            return value.asString.flatMap { $0.isEmpty ? nil : $0 } ?? l10n.t(OrbitL10n.Sessions.approvalSettingsEngineDefault)
        case "defaultModel":
            return value.asString.flatMap { $0.isEmpty ? nil : $0 } ?? l10n.t(OrbitL10n.Common.none)
        case "defaultModels":
            if case .object(let models) = value, !models.isEmpty {
                return models.keys.sorted().map { "\($0): \(models[$0]?.asString ?? "")" }.joined(separator: ", ")
            }
            return l10n.t(OrbitL10n.Common.none)
        case "dingtalkSessionModel":
            // The server names the key or pool and the engine: `Company gateway · Claude Code`.
            guard let label = value["label"]?.stringValue else { return l10n.t(OrbitL10n.Settings.dingtalkSessionModelWorkspace) }
            return "\(label) · \(value["model"]?.stringValue ?? l10n.t(OrbitL10n.Settings.providersDefaultModel))"
        case "subagentBlockedProviders":
            if case .array(let providers) = value, !providers.isEmpty {
                return providers.compactMap(\.asString).joined(separator: ", ")
            }
            return l10n.t(OrbitL10n.Common.none)
        case "coordinatorLivenessWindowSeconds":
            if let seconds = value.intValue {
                if seconds > 0, seconds % 86_400 == 0 {
                    return l10n.t(OrbitL10n.Sessions.approvalSettingsDurationDays, ["count": .number(seconds / 86_400)])
                }
                if seconds > 0, seconds % 3_600 == 0 {
                    return l10n.t(OrbitL10n.Sessions.approvalSettingsDurationHours, ["count": .number(seconds / 3_600)])
                }
                if seconds > 0, seconds % 60 == 0 {
                    return l10n.t(OrbitL10n.Sessions.approvalSettingsDurationMinShort, ["count": .number(seconds / 60)])
                }
                return l10n.t(OrbitL10n.Sessions.approvalSettingsDurationSecShort, ["count": .text(String(seconds))])
            }
        default: break
        }
        if case .null = value { return l10n.t(OrbitL10n.Sessions.approvalSettingsDefault) }
        return value.asString ?? l10n.t(OrbitL10n.Sessions.approvalSettingsDefault)
    }

    private static func permissionLabelKey(_ mode: PermissionMode) -> String {
        switch mode {
        case .default: return OrbitL10n.Settings.feishuGroupModeDefault
        case .acceptEdits: return OrbitL10n.Settings.feishuGroupModeAcceptEdits
        case .plan: return OrbitL10n.Settings.feishuGroupModePlan
        case .auto: return OrbitL10n.Settings.feishuGroupModeAuto
        case .dontAsk: return OrbitL10n.Settings.feishuGroupModeDontAsk
        case .bypass: return OrbitL10n.Settings.feishuGroupModeBypass
        }
    }

    // MARK: the changed Settings row

    /// The first words of a changed row's line: a switch was turned on or off; any other value was set.
    public static func changedLead(_ mark: SettingChangedBy, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard case .bool(let was)? = mark.from else { return l10n.t(OrbitL10n.Sessions.approvalSettingsSetFrom) }
        return l10n.t(was ? OrbitL10n.Sessions.approvalSettingsTurnedOff : OrbitL10n.Sessions.approvalSettingsTurnedOn)
    }

    /// The conversation's name on the line: its title, `Untitled conversation`, or `a conversation` when the server
    /// no longer knows the session.
    public static func changedConversation(_ mark: SettingChangedBy, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let title = mark.sessionTitle else { return l10n.t(OrbitL10n.Sessions.approvalSettingsAConversation) }
        return title.isEmpty ? l10n.t(OrbitL10n.Sessions.approvalSettingsUntitled) : title
    }

    /// `Turned on from <conversation> · 2m ago · ` — everything before the Undo button.
    public static func changedLine(_ mark: SettingChangedBy, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = RelativeTime.ago(mark.at, now: now).map { " · \(ApprovalWords(l10n).ago($0))" } ?? ""
        return "\(changedLead(mark, l10n: l10n)) \(changedConversation(mark, l10n: l10n))\(when) · "
    }

    // MARK: Undo

    /// The PATCH body that puts back what the card replaced: each key this request still marks, with its `from`
    /// (§5.3). A setting the owner changed since carries no mark of this request and is left alone.
    public static func undoBody(request: OwnerRequest, user: User?) -> [String: JSONValue] {
        var body: [String: JSONValue] = [:]
        for entry in entries(request.payload) {
            guard let mark = user?.changedBy?[entry.key],
                  PublicID.storageKey(mark.requestId) == PublicID.storageKey(request.id) else { continue }
            body[entry.key] = entry.from
        }
        return body
    }

    /// Whether an apply was refused because a value moved since it was proposed (`409 SETTINGS_STALE`).
    public static func isStale(_ error: Error) -> Bool {
        guard case APIError.http(let status, let body)? = error as? APIError, status == 409 else { return false }
        return body?.contains("SETTINGS_STALE") == true
    }
}
