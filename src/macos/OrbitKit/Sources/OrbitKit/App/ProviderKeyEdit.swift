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

    public static let edit = "Edit key"
    public static let title = "Edit key"
    public static let name = "Name"
    public static let apiKeyLabel = "API key"
    public static let apiKeyPlaceholder = "Leave blank to keep the current key"
    public static let endpoint = "Endpoint"
    public static let defaultModelLabel = "Default model"
    public static let on = "On"
    public static let save = "Save"
    public static let cancel = "Cancel"
    public static let delete = "Delete key"

    public static func deleteTitle(_ key: ConfiguredProvider) -> String { "Delete “\(key.label)”?" }
    public static let deleteDetail = "Sessions can no longer use it. This can't be undone."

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
