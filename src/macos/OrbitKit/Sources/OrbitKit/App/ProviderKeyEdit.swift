import Foundation

/// An edit of one of the account's own keys from its page (PATCH /api/providers/mine/:id): only what the
/// owner changed goes, so a rename never re-checks the endpoint or the key the server guards while a
/// session runs on them, and a blank key keeps the stored one (web's ProviderConnectPage does the same).
public struct ProviderKeyEdit: Encodable, Equatable, Sendable {
    public var label: String?
    public var baseUrl: String?
    public var apiKey: String?
    public var defaultModel: String?
    public var enabled: Bool?

    public static func edit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersEditKey) }
    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersEditKey) }
    public static func name(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.name) }
    public static func apiKeyLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersApiKey) }
    public static func apiKeyPlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersKeepCurrentKeyPlaceholder) }
    public static func endpoint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersEndpoint) }
    public static func defaultModelLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersDefaultModel) }
    public static func on(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.on) }
    public static func save(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.save) }
    public static func cancel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.cancel) }
    public static func delete(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersDeleteKey) }
    public static func deleteDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersDeleteSimpleDetail) }

    public static let edit = edit(OrbitL10n(.en))
    public static let title = title(OrbitL10n(.en))
    public static let name = name(OrbitL10n(.en))
    public static let apiKeyLabel = apiKeyLabel(OrbitL10n(.en))
    public static let apiKeyPlaceholder = apiKeyPlaceholder(OrbitL10n(.en))
    public static let endpoint = endpoint(OrbitL10n(.en))
    public static let defaultModelLabel = defaultModelLabel(OrbitL10n(.en))
    public static let on = on(OrbitL10n(.en))
    public static let save = save(OrbitL10n(.en))
    public static let cancel = cancel(OrbitL10n(.en))
    public static let delete = delete(OrbitL10n(.en))

    public static func deleteTitle(_ key: ConfiguredProvider, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.providersDeleteSimpleTitle, ["label": .text(key.label)])
    }
    public static let deleteDetail = deleteDetail(OrbitL10n(.en))

    /// What the edit sends, or nil when nothing changed. Name and endpoint are trimmed and may not be
    /// emptied (the server refuses both); the key is sent only when one was typed.
    public static func changes(from key: ConfiguredProvider, name: String, apiKey: String, endpoint: String,
                               defaultModel: String?, enabled: Bool) -> ProviderKeyEdit? {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let endpoint = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        let apiKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        var edit = ProviderKeyEdit()
        if name != key.label { edit.label = name }
        if endpoint != (key.baseUrl ?? "") { edit.baseUrl = endpoint }
        if !apiKey.isEmpty { edit.apiKey = apiKey }
        if let defaultModel, !defaultModel.isEmpty, defaultModel != key.defaultModel { edit.defaultModel = defaultModel }
        if enabled != (key.enabled ?? true) { edit.enabled = enabled }
        return edit == ProviderKeyEdit() ? nil : edit
    }

    /// Whether the form may be saved: a name and an endpoint, and something changed.
    public static func canSave(from key: ConfiguredProvider, name: String, apiKey: String, endpoint: String,
                               defaultModel: String?, enabled: Bool) -> Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !endpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && changes(from: key, name: name, apiKey: apiKey, endpoint: endpoint,
                       defaultModel: defaultModel, enabled: enabled) != nil
    }
}
