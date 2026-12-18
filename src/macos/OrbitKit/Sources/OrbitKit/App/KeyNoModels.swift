import Foundation

/// A key with no models configured (docs/mocks/provider-key-no-models): its model list is its own — a
/// custom endpoint, or a vendor key whose list was edited by hand — and holds nothing, with no default
/// model named either. Saving one is allowed. The server refuses to start a session on it, since the only
/// model left to send would be the engine's own default (Claude Opus on Claude Code), which the key's
/// endpoint does not serve. The pickers still list it, marked, and never land on it for anyone. A key whose
/// models are the runtime CLI's own, or a vendor catalogue's, always has some; so does a pool read as a
/// provider. Mirrors web's `keyHasNoModels` and `noModelsKey` (lib/workspaceDefaults.ts), with the words
/// web's composer and key page say about it.
public enum KeyNoModels {
    /// What such a key says wherever a model would be named: its row in the Provider menu, the model
    /// chip (web's `NO_MODELS_CONFIGURED`).
    public static let configured = "No models configured"

    /// The line under the composer once such a key is picked (board ③), before its two ways out.
    public static func composerNote(_ label: String) -> String {
        "“\(label)” has no models configured, so a session can't start on it."
    }
    public static let addModel = "Add a model →"
    public static let useAnotherProvider = "Use another provider"

    /// The model menu in place of its model rows (board ④).
    public static let menuNote = "No models configured on this key. Sessions on it need at least one."
    public static let menuAddModel = "Add a model in Settings →"

    /// Why Send is held (board ③): said on the button, and by a phone's send key.
    public static func sendHint(_ label: String) -> String { "Add a model to “\(label)” first" }

    /// The key's edit form (board ⑤): saving is allowed, and this says what it means.
    public static let editWarning =
        "No models configured. You can save this key, but no session can start on it until you add one."

    /// Whether `row` offers no model at all.
    public static func applies(to row: ConfiguredProvider) -> Bool {
        row.modelsFromRuntime != true
            && row.runtime != "dsh"
            && (row.defaultModel ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !row.models.contains { !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    /// The configured key `provider` names, when it is one that offers no model.
    public static func key(provider: String?, configured: [ConfiguredProvider]?) -> ConfiguredProvider? {
        guard let row = ProviderEngines.configuredRow(provider, configured), applies(to: row) else { return nil }
        return row
    }

    /// The key a composer on `engine` and `provider` says this about (web's `shownNoModelsKey`): DeepSeek
    /// Harness and Cursor CLI list their own catalogues whatever the key's list says.
    public static func shown(engine: String, provider: String?, configured: [ConfiguredProvider]?) -> ConfiguredProvider? {
        guard engine != "dsh", engine != CursorRuntime.engine else { return nil }
        return key(provider: provider, configured: configured)
    }
}
