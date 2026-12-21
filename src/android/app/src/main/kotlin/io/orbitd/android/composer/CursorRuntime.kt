package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/**
 * What the clients need to know about Cursor CLI (`cursor`) that no other engine shares, read the way the runner and the server read
 * it (docs/cursor-runtime-contract.md; the owner's design board docs/mocks/cursor-engine, whose iOS frames Android follows) — web
 * `lib/cursorRuntime.ts`, whose words these are.
 *
 * Orbit runs one pinned build of Cursor CLI (contract §1) and installs it itself, so a runner is asked whether it can START Cursor
 * CLI — it declares `provider:cursor` once that build is ready there, and its engine report says what is missing when it is not —
 * and, separately, whether the account a session would run on is signed in (`auth`, the CLI's own `agent models`).
 */
internal object CursorRuntime {
    /** The engine's own name, as a session's `engine` and a runner's engine report say it. */
    const val ENGINE = ProviderEngines.CURSOR
    /** Cursor CLI's name, as every list of engines writes it. */
    val CLI get() = ProviderEngines.cliName(ENGINE)
    /** The heartbeat capability the server requires before it hands out, resumes or leases a Cursor CLI session (contract §16.1):
     * declared only while the pinned build is ready on that runner. */
    const val RUNNER_CAPABILITY = "provider:cursor"
    /** What a runner declares once it signs a Cursor CLI account the control plane names into that account's own directory (contract
     * §16.1, P4b). Without it nothing offers to add one. */
    const val ACCOUNT_LOGIN_CAPABILITY = "cursor-account-login/v1"
    /** What a runner declares once it can carry a Cursor conversation to another account or key (contract §13.3, D5). No runner
     * declares it until two real identities have shown it works. */
    const val ACCOUNT_MOVE_CAPABILITY = "cursor-account-move/v1"
    /** The Cursor CLI build Orbit runs (contract §1): newer releases are not followed. */
    const val PINNED_VERSION = "2026.10.14-941492e"
    /** The preset a Cursor User API Key is connected from — not `cursor`, the engine's own name. */
    const val KEY_PRESET = "cursor-api"
    /** Where a Cursor key is connected, on the web. */
    const val CONNECT_PATH = "/providers/new/$KEY_PRESET"
    /** The runner's own variable that picks the account a session's CLI signs in with (@orbit/shared `ACCOUNT_DIR_VAR.cursor`). */
    const val ACCOUNT_DIR_VAR = "ORBIT_CURSOR_ACCOUNT_DIR"
    /** Auto's value in Cursor CLI's catalogue, with the parameterized model picker (contract §10). Naming no model runs it too. */
    const val AUTO_MODEL = "default"
    /** What a model menu or chip calls Auto while the runner has reported no catalogue to name it. */
    const val AUTO = "Auto"
    /** The permission modes Cursor CLI keeps (@orbit/shared `CURSOR_PERMISSION_MODES`): Default can't ask before an edit, so the
     * server refuses it (the owner's choice D6). */
    val PERMISSION_MODES = listOf("acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions")
    /** Where a session nobody named a mode for starts (@orbit/shared `CURSOR_DEFAULT_PERMISSION_MODE`). */
    const val DEFAULT_PERMISSION_MODE = "acceptEdits"

    /** What a mode's row says under it on Cursor CLI: @orbit/shared permissionSemantics' shortNote, first letter capitalised as the
     * board's subtitles are (iOS 6 ①②) — Default, which it refuses, and Don't Ask, which it enforces only in part. The others say none. */
    fun modeNote(mode: String, l10n: OrbitL10n = ENGLISH): String? = when (mode) {
        "default" -> l10n.t(Sessions.pickerNoteUnsupported, mapOf("engine" to CLI))
        "dontAsk" -> l10n.t(Sessions.pickerNotePartly)
        else -> null
    }?.replaceFirstChar { it.uppercase() }

    /** The mode a session falls back to when its own can't run on [engine]: Default, except on Cursor CLI, which has none and starts a
     * session in Accept Edits (web `fallbackPermissionMode`). */
    fun fallbackMode(engine: String) = if (engine == ENGINE) DEFAULT_PERMISSION_MODE else "default"

    /** The mode a session that stores none runs in when the account names no default: Auto, the server's floor (apiserver
     * common/permission-mode.ts), except on Cursor CLI, which the server starts in Accept Edits. Not [fallbackMode], which is
     * where a mode the engine refuses goes. */
    fun unsetMode(engine: String?) = if (engine == ENGINE) DEFAULT_PERMISSION_MODE else "auto"

    // A runner

    /** Why a runner can't start Cursor CLI, most fundamental first, or [READY] — with the words a picker row or a machine's row says. */
    enum class RunnerState(private val key: String?) {
        READY(null),
        UPDATE_RUNNER(Settings.runnerResourcesUpdate),
        UNSUPPORTED_PLATFORM(Sessions.pickerCursorNotSupported),
        UNSUPPORTED_VERSION(Sessions.pickerCursorUnsupportedVersion),
        NOT_INSTALLED(Settings.runnerEngineNotInstalled);

        val label: String? = key?.let { ENGLISH.t(it) }
        fun label(l10n: OrbitL10n): String? = key?.let { l10n.t(it) }

        /** A state nothing signed in or read can change: the row's whole story ([NOT_INSTALLED] is every engine's missing CLI). */
        val blocksRow get() = this == UPDATE_RUNNER || this == UNSUPPORTED_PLATFORM || this == UNSUPPORTED_VERSION
    }

    /** The runner's own report of Cursor CLI, when it has one. */
    fun health(runner: JsonObject?): JsonObject? =
        (runner?.get("engines") as? JsonArray)?.filterIsInstance<JsonObject>()?.firstOrNull { it.string("engine") == ENGINE }

    private fun declares(runner: JsonObject?, capability: String) =
        (runner?.get("capabilities") as? JsonArray)?.any { (it as? JsonPrimitive)?.contentOrNull == capability } == true

    /** Whether this runner knows Cursor CLI at all: it declares it, or reports it among its engines — every engine its release knows,
     * installed or not. A runner that does neither predates it. */
    fun knows(runner: JsonObject?): Boolean = declares(runner, RUNNER_CAPABILITY) || health(runner) != null

    /**
     * Whether this runner can start a Cursor CLI session, in the board's order of what is most fundamental: a runner that predates
     * Cursor CLI, then a platform the pinned build was never measured on, then a build other than the pinned one, then none at all. A
     * runner whose report says the pinned build is ready and still does not declare it carries no session driver for it, which an
     * update brings — the server refuses it a session either way. Signed in or not is the credential's question, not the runner's.
     */
    fun state(runner: JsonObject?): RunnerState {
        val health = health(runner)
        val declared = declares(runner, RUNNER_CAPABILITY)
        if (health == null) return if (declared) RunnerState.READY else RunnerState.UPDATE_RUNNER
        val error = health.string("installationError").orEmpty()
        if (error.startsWith("CURSOR_PLATFORM_UNSUPPORTED")) return RunnerState.UNSUPPORTED_PLATFORM
        if (error.startsWith("CURSOR_VERSION_INCOMPATIBLE")) return RunnerState.UNSUPPORTED_VERSION
        if ((health["installed"] as? JsonPrimitive)?.contentOrNull != "true") return RunnerState.NOT_INSTALLED
        return if (declared) RunnerState.READY else RunnerState.UPDATE_RUNNER
    }

    /** One sentence under a machine's Cursor CLI row on what the state means and what fixes it. Not installed has none: its row offers
     * the install itself. A platform the pinned build does not run on is the runner's own sentence, which names both platforms. */
    fun hint(state: RunnerState, health: JsonObject?, l10n: OrbitL10n = ENGLISH): String? = when (state) {
        RunnerState.UPDATE_RUNNER -> l10n.t(Sessions.pickerCursorPredates, mapOf("cli" to CLI))
        RunnerState.UNSUPPORTED_VERSION -> l10n.t(Sessions.pickerCursorReinstall, mapOf("cli" to CLI, "version" to PINNED_VERSION))
        RunnerState.UNSUPPORTED_PLATFORM -> {
            val said = health?.string("installationError").orEmpty().replace(Regex("^CURSOR_PLATFORM_UNSUPPORTED:\\s*"), "").trim()
            if (said.isNotEmpty()) "${said.trimEnd('.')}." else l10n.t(Sessions.pickerCursorPlatform, mapOf("cli" to CLI))
        }
        else -> null
    }

    /** Whether Orbit can sign Cursor CLI in on this runner at all: one that signs an account — Default, or one "Add Account" adds — into
     * its own directory (contract §16.1–16.2, D4; a Linux runner today). The server hands no Cursor CLI sign-in to any other. */
    fun signsIn(runner: JsonObject?): Boolean = declares(runner, ACCOUNT_LOGIN_CAPABILITY)

    /** Whether this runner carries a Cursor conversation to another account or key. */
    fun movesConversations(runner: JsonObject?): Boolean = declares(runner, ACCOUNT_MOVE_CAPABILITY)

    // A session

    /**
     * Whether a Cursor CLI session has a conversation another account or key would have to continue: a turn of it settled, Cursor opened
     * its conversation (runtimeSessionId, reported right before the first prompt), or a turn is running now. The same question the server
     * asks before it moves one (P6b), so the Provider menu never offers a move the server refuses.
     */
    fun conversationStarted(session: JsonObject?): Boolean {
        session ?: return false
        val turns = (session["numTurns"] as? JsonPrimitive)?.let { it.intOrNull ?: it.doubleOrNull?.toInt() } ?: 0
        val status = session.string("status")
        return turns > 0 || !session.string("runtimeSessionId").isNullOrEmpty() || status == "RUNNING" ||
            (status == "AWAITING_INPUT" && (session["engineTurnActive"] as? JsonPrimitive)?.contentOrNull == "true")
    }

    /** Whether a session on [engine] may not move to another of its runner's accounts or keys (D5): it is Cursor CLI's, has talked, and
     * its runner can't carry the conversation. A draft has no conversation, and starts on any of them. */
    fun moveBlocked(engine: String, session: JsonObject?, runner: JsonObject?, draft: Boolean): Boolean =
        engine == ENGINE && !draft && conversationStarted(session) && !movesConversations(runner)

    /** Cursor CLI on Auto: its catalogue's `default`, or no model named at all, which runs as Auto — read off the model the value names
     * (web `cursorAuto`), so `default[]` is a model's name as it stands, not Auto. */
    fun onAuto(engine: String, model: String?): Boolean = engine == ENGINE && decodeModel(model).model.let { it.isEmpty() || it == AUTO_MODEL }

    // A model's settings (shared `cursorModels.ts`, contract §10; iOS 8629bebf3)

    /** The settings a Cursor model value carries, by Cursor's option ids (shared `CURSOR_VARIANT_PARAMETERS`): the context size and the
     * fast lane, each a parameter of the model in the runner's catalogue (`parameters`). Its effort stays in the session's effort field,
     * and Auto takes none. */
    val VARIANT_PARAMETERS = listOf("context", "fast")
    const val CONTEXT = "context"
    const val FAST = "fast"

    /** A Cursor model value read apart: the model's bare name and the settings it names, by id (shared `CursorModelVariant`). */
    data class Variant(val model: String, val parameters: Map<String, String>)

    /** One side of an `id=value` (shared `PAIR`): not empty, and holding nothing the syntax itself is made of. */
    private fun plain(side: String) = side.isNotEmpty() && side.none { it.isWhitespace() || it in "=,[]" }
    private fun pair(text: String): Pair<String, String>? =
        text.split('=').takeIf { it.size == 2 && plain(it[0]) && plain(it[1]) }?.let { it[0] to it[1] }

    /** Reads a Cursor model value (shared `decodeCursorModel`): `name[id=value,…]`, with at least one setting, is the model `name` with
     * those settings; anything else is a model's name as it stands, naming no settings — `default[]` and every other empty `[]`, Claude
     * Code's `claude-opus-5[1m]`, a value with an empty name, a malformed or repeated setting. */
    fun decodeModel(value: String?): Variant {
        val text = value.orEmpty().trim()
        val asIs = Variant(text, emptyMap())
        val open = text.indexOf('[')
        if (open <= 0 || !text.endsWith(']') || text.indexOf(']') != text.length - 1 || text.lastIndexOf('[') != open) return asIs
        val parameters = linkedMapOf<String, String>()
        for (piece in text.substring(open + 1, text.length - 1).split(',')) {
            val (id, setting) = pair(piece)?.takeIf { it.first !in parameters } ?: return asIs
            parameters[id] = setting
        }
        return Variant(text.substring(0, open), parameters)
    }

    /** Writes a Cursor model value (shared `encodeCursorModel`): the model's bare name, followed by the settings given, in the order of
     * their ids. A setting with no value, one at the model's own default (where its catalogue [row] says what that is) and one the syntax
     * can't hold are left out; Auto, or no model at all, takes none. [decodeModel] reads back the name and the settings written. */
    fun encodeModel(model: String, parameters: Map<String, String?> = emptyMap(), row: JsonObject? = null): String {
        val name = model.trim()
        if (name.isEmpty() || name == AUTO_MODEL) return name
        val defaults = this.parameters(row).associate { it.string("id") to it.string("default") }
        val pairs = parameters.mapNotNull { (id, value) -> value?.takeIf { it != defaults[id] && pair("$id=$it") != null }?.let { id to it } }
            .sortedBy { it.first }
        return if (pairs.isEmpty()) name else "$name[${pairs.joinToString(",") { "${it.first}=${it.second}" }}]"
    }

    /** A catalogue row's parameters — `{id, label, category, default, values: [{value, label}]}` — as the runner reports them. */
    fun parameters(row: JsonObject?): List<JsonObject> = (row?.get("parameters") as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

    /** One of a catalogue row's parameters, by its id: the context, the speed. */
    fun parameter(row: JsonObject?, id: String): JsonObject? = parameters(row).firstOrNull { it.string("id") == id }

    /** A Cursor CLI session's model value read against the runner's catalogue (web `cursorModelPick`): the model the menu checks, its
     * row, and the settings the value names beside it. A value the catalogue lists as it stands is a model of its own. */
    data class Pick(val model: String, val row: JsonObject?, val parameters: Map<String, String>)

    fun pick(value: String, catalog: ComposerCatalog?, provider: String = ENGINE): Pick {
        val row = catalog?.modelRow(ENGINE, provider, value)
        if (row != null && row.string("value") == value) return Pick(value, row, emptyMap())
        val decoded = decodeModel(value)
        return Pick(decoded.model, row, decoded.parameters)
    }

    /** A row of the model menu for one of a Cursor model's own settings (web `CursorSettingRow`): what it is called there, the value in
     * effect — the one the model value names when the model offers it, else the model's own — and the values to pick from with their
     * labels, as the runner's catalogue lists them. */
    data class SettingRow(val id: String, val title: String, val value: String, val label: String, val defaultValue: String,
        val values: List<Pair<String, String>>)

    /** The menu's rows for a Cursor model's context size and fast lane, in the board's order (web `cursorSettingRows`): Context, then
     * Speed — Cursor's `fast`, which reads Standard or Fast as every engine's Speed row does — each only where the model's row lists it.
     * Auto has none. Orbit's own words among them are English here, and [ComposerWords.word]'s where they are drawn. */
    fun settingRows(pick: Pick?): List<SettingRow> {
        pick ?: return emptyList()
        return listOf(CONTEXT to ENGLISH.t(Sessions.composerContext), FAST to ENGLISH.t(Sessions.pickerSpeed)).mapNotNull { (id, title) ->
            val parameter = parameter(pick.row, id) ?: return@mapNotNull null
            val values = (parameter["values"] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty().mapNotNull { option ->
                val value = option.string("value")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                value to (if (id == FAST && value != "true") ENGLISH.t(Sessions.pickerStandard) else option.string("label") ?: value)
            }
            if (values.isEmpty()) return@mapNotNull null
            val defaultValue = parameter.string("default").orEmpty()
            val value = pick.parameters[id]?.takeIf { named -> values.any { it.first == named } } ?: defaultValue
            SettingRow(id, title, value, values.firstOrNull { it.first == value }?.second ?: value, defaultValue, values)
        }
    }

    /** What the chip says after a Cursor model's effort (web `cursorChipSettings`, the board's "Claude Opus 5.5 High · 1M · Fast"): a
     * context other than the model's own, then the fast lane when it is on. */
    fun chipSettings(rows: List<SettingRow>): List<String> =
        rows.filter { if (it.id == FAST) it.value == "true" else it.value != it.defaultValue }.map { it.label }

    /** A session's Cursor model as the chip and the context sheet name it (the board's iOS 5 ①②④): Auto, or the catalogue's name for
     * the model with the effort set on it, then [chipSettings] — "Claude Opus 5.5 High · 1M · Fast". Never the bracketed value. */
    fun modelName(catalog: ComposerCatalog?, provider: String, model: String, effort: String?, l10n: OrbitL10n = ENGLISH): String {
        if (onAuto(ENGINE, model)) return AUTO
        val pick = pick(model, catalog, provider)
        val name = pick.row?.string("label") ?: pick.model
        val words = ComposerWords(l10n)
        return (listOf(if (effort.isNullOrEmpty()) name else "$name ${words.effort(effort)}") + chipSettings(settingRows(pick)).map(words::word))
            .joinToString(" · ")
    }

    /** The chip's name aloud (iOS `chipAccessibilityLabel`): the model, its effort and what the session set, each said once — "Model
     * Claude Opus 5.5, effort High, 1M, Fast" — and Auto, which has no effort, by its name alone. */
    fun spokenName(catalog: ComposerCatalog?, provider: String, model: String, effort: String?, l10n: OrbitL10n = ENGLISH): String {
        if (onAuto(ENGINE, model)) return l10n.t(Sessions.pickerModelNamed, mapOf("model" to AUTO))
        val pick = pick(model, catalog, provider)
        val words = ComposerWords(l10n)
        return l10n.t(Sessions.pickerModelEffort, mapOf("model" to (pick.row?.string("label") ?: pick.model), "effort" to words.effort(effort))) +
            chipSettings(settingRows(pick)).joinToString("") { ", ${words.word(it)}" }
    }

    // Words, the web's (lib/cursorRuntime.ts)

    /** Under the Provider menu of a Cursor CLI session that has talked, on a runner that can't carry its conversation: why its other
     * accounts and keys are listed but can't be picked (D5). The server's refusal of the same request says the same in its own words. */
    fun moveBlockedNote(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.pickerCursorMoveBlocked, mapOf("cli" to CLI))
    /** In the model menu under Auto, which has no parameters to set (contract §10): the board's words (iOS 5 ①), context among them now
     * that the menu has its row — the web, with none, leaves context out. */
    fun autoNote(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.pickerCursorAutoNote)
    /** Under the tray of messages waiting for a running Cursor CLI turn (contract §3.2: a prompt sent mid-turn cancels the turn, so
     * Orbit queues it). */
    fun queueNote(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.trayCursorNote, mapOf("cli" to CLI))
    /** The composer's placeholder while a Cursor CLI turn runs. */
    fun runningPlaceholder(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.composerCursorPlaceholder, mapOf("cli" to CLI))
    /** The context reading's line: Cursor CLI never reports context use over ACP (contract §4.1). */
    fun contextUnavailable(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.composerCursorContext, mapOf("cli" to CLI))
    /** For a signed-in account Cursor reports no usage for, why there is no number (web `cursorUsageUnavailable`): the Free plan's requests
     * by their own name. */
    fun usageUnavailable(plan: String?, l10n: OrbitL10n = ENGLISH) = l10n.t(when {
        plan.isNullOrEmpty() -> Sessions.pickerCursorUsageUnknown
        plan == "Free" -> Sessions.pickerCursorUsageFree
        else -> Sessions.pickerCursorUsagePlan
    }, mapOf("plan" to plan.orEmpty()))
    /** An account a turn met Cursor's usage limit on this period, in an account row's quota (web `accountChoices`). */
    val SPENT = ENGLISH.t(Settings.poolStatusSpent)

    private fun JsonObject.string(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull
}
