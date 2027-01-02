package io.orbitd.android.reader

import io.orbitd.android.composer.ComposerCatalog
import io.orbitd.android.composer.ComposerWords
import io.orbitd.android.composer.CredentialKind
import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.composer.OrbitModels
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.composer.ProviderOption
import io.orbitd.android.composer.flag
import io.orbitd.android.composer.shownPermissionMode
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.management.EngineAccounts
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.UsageRow
import io.orbitd.android.management.accountSnapshot
import io.orbitd.android.management.bindingRow
import io.orbitd.android.management.cursorUsageLimit
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Another engine a stopped session can continue on (docs/limit-engine-switch-design.md), and the credential there (web
 * `EngineSwitchTarget`). [account]: the engine's account to name in the request, null where Orbit picks it. [model]: empty when the
 * engine picks. [vendor]: who receives the session's history. [quota]: the tightest window, when the runner reports one. [spent]:
 * nothing is left there — listed, not pickable. */
internal data class EngineSwitchTarget(val engine: String, val provider: String, val account: String?, val model: String,
    val modelLabel: String, val vendor: String, val quota: UsageRow?, val spent: Boolean)

/** Mirrors web's `lib/engineSwitch.ts` and OrbitKit's `EngineSwitch`; keep the three in sync. */
internal object EngineSwitch {
    const val NOTICE = "engine-switched"
    /** The line's own row in the transcript ([TranscriptRows]). */
    const val ROW = "engine_switch"

    private val SIGN_IN_VENDORS = mapOf(ProviderEngines.CLAUDE to "Anthropic", ProviderEngines.CODEX to "OpenAI",
        ProviderEngines.ANTIGRAVITY to "Google", ProviderEngines.KIMI to "Moonshot", ProviderEngines.GROK to "xAI",
        ProviderEngines.CURSOR to "Cursor")

    /** The other engines [detail]'s session can continue on, offered where its own can't answer (design D3) and the server says the
     * session can change: one row an engine, on the credential a new session there lands on, or, when that one is spent, on the first
     * of its others with quota left. None where Orbit's own models stopped it, whichever code says so
     * (docs/orbit-models-design.md §7): also one with no card here. */
    fun targets(detail: JsonObject, current: String, catalog: ComposerCatalog, nowMs: Long): List<EngineSwitchTarget> {
        val reason = detail.obj("failureReason")
        if (detail.flag("canSwitchEngine") != true || reason?.text("code")?.startsWith("ORBIT_MODELS_") == true ||
            reason?.text("class") !in setOf("PROVIDER_LIMIT", "PROVIDER_UNAVAILABLE")) return emptyList()
        return catalog.engines(antigravityKey = catalog.antigravityKeyAvailable(detail)).mapNotNull { option ->
            val landing = option.landing
            if (option.engine == current || landing == null) return@mapNotNull null
            // A runner that says nothing of an engine claims nothing, which is not enough to send a session there.
            val health = catalog.runner.objects("engines").firstOrNull { it.text("engine") == option.engine }
            if (health?.flag("installed") != true) return@mapNotNull null
            val usable = (listOf(landing) + option.providers.filter { it.id != landing.id })
                // Nothing moves to Orbit's models from here (docs/orbit-models-design.md §7); the server refuses it too.
                .filter { it.id != OrbitModels.PROVIDER && it.unavailable == null && !it.noModels }
                .map { target(option.engine, it, health, detail, catalog, nowMs) }
            usable.firstOrNull { !it.spent } ?: usable.firstOrNull()
        }
    }

    private fun target(engine: String, choice: ProviderOption, health: JsonObject, detail: JsonObject, catalog: ComposerCatalog,
        nowMs: Long): EngineSwitchTarget {
        val signIn = choice.kind == CredentialKind.LOGIN || choice.kind == CredentialKind.TEAM
        val model = catalog.defaultModel(engine, choice.id)
        val accounts = catalog.accounts(engine)
        val removed = RunnerPage.removedDefault(health) != null
        val usage = EngineAccounts.usage(engine, catalog.runner)
        val account = if (signIn) EngineAccounts.toStartOn(accounts, usage, nowMs, defaultRemoved = removed, model = model) else null
        val snapshot = when {
            account != null -> accountSnapshot(usage, account)
            signIn -> usage
            else -> catalog.usage(buildJsonObject { put("provider", choice.id) })
        }
        val limit = if (engine == ProviderEngines.CURSOR) cursorUsageLimit(snapshot, nowMs) else null
        val quota = if (limit == null) snapshot?.let { bindingRow(it, nowMs, model) } else null
        return EngineSwitchTarget(engine, choice.id, account?.takeUnless { automatic(engine, accounts.size, removed, detail) }, model,
            catalog.modelLabel(engine, choice.id, model),
            if (signIn) SIGN_IN_VENDORS[engine] ?: ProviderEngines.cliName(engine) else choice.label,
            quota, limit != null || (quota?.utilization ?: 0.0) >= 100)
    }

    /** Whether the session's workspace leaves [engine]'s account to Orbit (OrbitKit `CodexAccounts.automaticOffered`): while Default is
     * removed from Orbit, a workspace set to it does too, and one account is enough to pick among. */
    private fun automatic(engine: String, accounts: Int, removed: Boolean, detail: JsonObject): Boolean {
        val workspace = detail.obj("workspace") ?: detail.obj("agent")
        val pick = workspace?.text("${engine}Account")
        if (!removed) return EngineAccounts.automaticOffered(engine, pick, workspace?.obj("env"), accounts)
        return accounts > 0 && (pick.isNullOrEmpty() || pick == EngineAccounts.DEFAULT) &&
            EngineAccounts.envLeavesAccount(engine, workspace?.obj("env"))
    }

    /** What the switch posts beside the message: the engine, its credential and the model (RetryIdentityDto). */
    fun identity(target: EngineSwitchTarget): JsonObject = buildJsonObject {
        put("engine", target.engine); put("switchEngine", true); put("provider", target.provider)
        target.account?.let { put("account", it) }
        if (target.model.isNotEmpty()) put("model", target.model)
    }

    // The words

    fun title(target: EngineSwitchTarget, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        "${ProviderEngines.cliName(target.engine)} · ${ComposerWords(l10n).model(target.modelLabel)}"

    /** "71% left", "Resets 6:20 PM", "Spent"; null where the runner reports no quota. */
    fun value(target: EngineSwitchTarget, nowMs: Long, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = when {
        target.spent -> target.quota?.let { ComposerWords(l10n).resetsLine(it, nowMs) } ?: l10n.t(Settings.poolStatusSpent)
        else -> target.quota?.let {
            l10n.t(Sessions.engineSwitchLeft, mapOf("percent" to Math.round(100 - it.utilization).coerceAtLeast(0).toString()))
        }
    }

    /** What the confirmation says, a paragraph each: the permission mode and effort only where they change. */
    fun message(target: EngineSwitchTarget, detail: JsonObject, current: String, catalog: ComposerCatalog,
        l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<String> {
        val words = ComposerWords(l10n)
        val mode = shownPermissionMode(detail, current)
        val nextMode = modeOn(target.engine, mode)
        val effort = detail.text("effort").orEmpty()
        val nextEffort = effortOn(target, effort, catalog)
        return listOfNotNull(
            l10n.t(Sessions.engineSwitchRecord, mapOf("engine" to ProviderEngines.cliName(target.engine))),
            l10n.t(Sessions.engineSwitchFiles),
            l10n.t(Sessions.engineSwitchSentTo, mapOf("vendor" to target.vendor)),
            if (nextMode != mode) l10n.t(Sessions.engineSwitchMode, mapOf("mode" to words.mode(nextMode))) else null,
            if (nextEffort != effort) l10n.t(Sessions.engineSwitchEffort, mapOf("effort" to words.effort(nextEffort))) else null,
        )
    }

    /** [mode] on [engine], else what a session falls back to there (web `clampPermissionModeForEngine`). */
    private fun modeOn(engine: String, mode: String): String = when {
        engine == ProviderEngines.DSH && mode !in ProviderEngines.DSH_PERMISSION_MODES -> "default"
        engine == ProviderEngines.CURSOR && mode !in CursorRuntime.PERMISSION_MODES -> CursorRuntime.DEFAULT_PERMISSION_MODE
        else -> mode
    }

    private val CLAUDE_EFFORTS = setOf("low", "medium", "high", "xhigh", "max", "ultra")
    private val KIMI_ALIASES = mapOf("minimal" to "low", "medium" to "high", "xhigh" to "max")
    private val ANTIGRAVITY_ALIASES = mapOf("none" to "low", "minimal" to "low", "xhigh" to "high", "max" to "high", "ultra" to "high")

    /** [effort] on the target's model (web `normalizeEffortFor`): the engine's own word for it, or Default where the model has none
     * like it. A model the runner's catalogue doesn't list keeps what was asked. */
    private fun effortOn(target: EngineSwitchTarget, effort: String, catalog: ComposerCatalog): String {
        if (effort.isEmpty()) return effort
        if (target.engine == ProviderEngines.CLAUDE) return effort.takeIf { it in CLAUDE_EFFORTS }.orEmpty()
        val named = when (target.engine) {
            ProviderEngines.KIMI -> KIMI_ALIASES[effort] ?: effort
            ProviderEngines.ANTIGRAVITY -> ANTIGRAVITY_ALIASES[effort] ?: effort
            else -> effort
        }
        if (catalog.modelRow(target.engine, target.provider, target.model) == null) return named
        return named.takeIf { it in catalog.efforts(target.engine, target.provider, target.model) }.orEmpty()
    }

    /** The line a conversation keeps where it went on with another engine; null for an engine this app doesn't know, whose event is
     * then the plain notice it carries (web parity). */
    fun line(fields: JsonObject, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        if (fields.text("noticeKind") != NOTICE) return null
        val from = fields.text("fromEngine")?.takeIf(ProviderEngines::isEngine) ?: return null
        val to = fields.text("toEngine")?.takeIf(ProviderEngines::isEngine)?.let(ProviderEngines::cliName) ?: return null
        val on = fields.text("model")?.takeIf { it.isNotEmpty() }?.let { l10n.t(Sessions.engineSwitchOn, mapOf("engine" to to, "model" to it)) } ?: to
        return l10n.t(Sessions.engineSwitchLine, mapOf("to" to on, "from" to ProviderEngines.cliName(from)))
    }
}
