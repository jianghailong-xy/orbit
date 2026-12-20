package io.orbitd.android.composer

import kotlinx.serialization.json.JsonObject

/**
 * A key with no models configured (docs/mocks/provider-key-no-models; OrbitKit `KeyNoModels`): its model list is its own — a custom
 * endpoint, or a vendor key whose list was edited by hand — and holds nothing, with no default model named either. Saving one is
 * allowed. The server refuses to start a session on it, since the only model left to send would be the engine's own default, which
 * the key's endpoint does not serve. The pickers still list it, marked, and never land on it for anyone. A key whose models are the
 * runtime CLI's own, or a vendor catalogue's, always has some; so does a pool. Mirrors web's `keyHasNoModels` and `noModelsKey`
 * (lib/workspaceDefaults.ts), with the words web's composer and key page say about it.
 */
internal object KeyNoModels {
    /** What such a key says wherever a model would be named: its row in the Provider menu, the model chip. */
    const val CONFIGURED = "No models configured"
    /** The line under the composer once such a key is picked (board ③), before its two ways out. */
    fun composerNote(label: String) = "“$label” has no models configured, so a session can't start on it."
    const val ADD_MODEL = "Add a model →"
    const val USE_ANOTHER_PROVIDER = "Use another provider"
    /** The model menu in place of its model rows (board ④). */
    const val MENU_NOTE = "No models configured on this key. Sessions on it need at least one."
    const val MENU_ADD_MODEL = "Add a model in Settings →"
    /** Why Send is held (board ③), said with the button. */
    fun sendHint(label: String) = "Add a model to “$label” first"
    /** The key's edit form (board ⑤): saving is allowed, and this says what it means. */
    const val EDIT_WARNING = "No models configured. You can save this key, but no session can start on it until you add one."

    /** Whether [row] — a key as GET /providers or GET /providers/mine lists it — offers no model at all. */
    fun applies(row: JsonObject): Boolean = row.flag("modelsFromRuntime") != true && row.text("runtime") != ProviderEngines.DSH &&
        row.text("defaultModel").isNullOrBlank() && row.objects("models").none { !it.text("value").isNullOrBlank() }

    /** The key a composer on [engine] with [provider] says this about (web's `shownNoModelsKey`): DeepSeek Harness and Cursor CLI list
     * their own catalogues whatever the key's list says. */
    fun shown(engine: String, provider: String?, catalog: ComposerCatalog?): JsonObject? {
        if (engine == ProviderEngines.DSH || engine == ProviderEngines.CURSOR) return null
        return catalog?.row(provider)?.takeIf(::applies)
    }

    /** Where Add a model goes: the key's page on the web, where its model list is edited — by its id (GET /providers leaves it out, so
     * it is read from the account's own keys), else by its slug. */
    fun webPath(id: String?, slug: String) = if (!id.isNullOrEmpty()) "/providers/$id" else "/settings/providers/keys/$slug"
}
