package io.orbitd.android.reader

import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatTime
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * What the session page's Settings (docs/mocks/session-settings, Android frames ⑤-⑦) reads off `GET /sessions/:id` — its
 * `settings`, `usage` and `engineVersion` — and the bodies its writes send: `PATCH /sessions/:id/settings`, `PUT /sessions/:id/tags`,
 * `POST /sessions/:id/restart`. Every change goes as it is made; there is no Save.
 */
internal object SessionSettings {
    private val en = OrbitL10n(UiLanguage.EN)
    /** Claude Code's own variable for the size it compacts near (web `AutoCompactSelect`): Compact at writes it into the session's
     * variables, so it reaches the engine the way the rest of them do, and the Variables page leaves it to that row. */
    const val COMPACT_VARIABLE = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"
    val COMPACT_SIZES = listOf("700000", "500000", "300000")
    private val KEY = Regex("^[A-Za-z_][A-Za-z0-9_]*$")

    /** `SessionNotifyOverride`: the account's own choice in Settings, or this session's. */
    enum class Notify(val wire: String, private val key: String) {
        INHERIT("inherit", Sessions.transcriptSettingsInherit), ON("on", Sessions.consoleSettingsNotify), OFF("off", Sessions.consoleSettingsDontNotify);
        fun label(l10n: OrbitL10n): String = l10n.t(key)
        companion object { fun of(wire: String?) = entries.firstOrNull { it.wire == wire } ?: INHERIT }
    }

    data class State(val env: Map<String, String>, val workspaceEnv: Map<String, String>, val notifyTurnFinished: Notify,
        val notifyNeedsYou: Notify, val muted: Boolean, val envPendingRestart: Boolean)

    data class Usage(val inputTokens: Long, val outputTokens: Long, val cacheReadTokens: Long, val cacheCreationTokens: Long,
        val costUsd: Double, val numTurns: Int)

    data class Label(val id: String, val name: String, val color: String?)

    /** `settings` as GET /sessions/:id and PATCH /sessions/:id/settings answer it; null from a server that has none. */
    fun state(settings: JsonElement?): State? {
        val o = settings as? JsonObject ?: return null
        return State(map(o["env"]), map(o["workspaceEnv"]), Notify.of(o.string("notifyTurnFinished")), Notify.of(o.string("notifyNeedsYou")),
            o.string("muted") == "true", o.string("envPendingRestart") == "true")
    }

    fun usage(detail: JsonObject): Usage? {
        val o = detail["usage"] as? JsonObject ?: return null
        fun long(key: String) = (o[key] as? JsonPrimitive)?.doubleOrNull?.toLong() ?: 0L
        return Usage(long("inputTokens"), long("outputTokens"), long("cacheReadTokens"), long("cacheCreationTokens"),
            (o["costUsd"] as? JsonPrimitive)?.doubleOrNull ?: 0.0, long("numTurns").toInt())
    }

    fun labels(detail: JsonObject): List<Label> = (detail["tags"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().mapNotNull { t ->
        Label(t.string("id") ?: return@mapNotNull null, t.string("name").orEmpty(), t.string("color"))
    }

    private fun map(value: JsonElement?): Map<String, String> =
        (value as? JsonObject).orEmpty().mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }.toMap()

    // ---- Writes ----

    /** The whole session map, as PATCH replaces it; an empty one clears it. */
    fun envPatch(env: Map<String, String>) = buildJsonObject {
        if (env.isEmpty()) put("env", JsonNull) else putJsonObject("env") { env.toSortedMap().forEach { (k, v) -> put(k, v) } }
    }
    fun notifyPatch(needsYou: Boolean, value: Notify) = buildJsonObject { put(if (needsYou) "notifyNeedsYou" else "notifyTurnFinished", value.wire) }
    fun mutePatch(muted: Boolean) = buildJsonObject { put("muted", muted) }
    fun tagsBody(ids: List<String>) = buildJsonObject { putJsonArray("tagIds") { ids.forEach { add(it) } } }

    /** The session's variables with Compact at set to [size], or without it for Default (null). */
    fun withCompact(env: Map<String, String>, size: String?): Map<String, String> =
        if (size == null) env - COMPACT_VARIABLE else env + (COMPACT_VARIABLE to size)

    /** [env] with [key] set to [value], in place of [replacing] when a row was renamed. */
    fun withVariable(env: Map<String, String>, key: String, value: String, replacing: String? = null): Map<String, String> =
        (if (replacing != null) env - replacing else env) + (key.trim() to value)

    /** Why [key] cannot be a session variable, or null when it can: the server's own rules. */
    fun keyProblem(key: String, l10n: OrbitL10n = en): String? = when {
        key.isBlank() -> l10n.t(Sessions.transcriptSettingsNameRequired)
        !KEY.matches(key.trim()) -> l10n.t(Sessions.transcriptSettingsNameChars)
        key.trim().uppercase().startsWith("ORBIT_") -> l10n.t(Sessions.transcriptSettingsNameReserved)
        else -> null
    }

    /** The rows the Variables page lists as this session's: Compact at keeps its own. */
    fun sessionVariables(state: State) = (state.env - COMPACT_VARIABLE).toSortedMap()
    /** The workspace's, marked where a session variable of the same name replaces it. */
    fun workspaceVariables(state: State) = (state.workspaceEnv - COMPACT_VARIABLE).toSortedMap()

    // ---- What the rows say ----

    /** Compact at's value: the session's own size, else the workspace's, else Default. */
    fun compactLabel(state: State, l10n: OrbitL10n = en): String =
        compactSizeLabel(state.env[COMPACT_VARIABLE] ?: state.workspaceEnv[COMPACT_VARIABLE], l10n)
    fun compactSizeLabel(size: String?, l10n: OrbitL10n = en): String {
        if (size.isNullOrBlank()) return l10n.t(Sessions.pickerEffortDefault)
        val n = size.trim().toLongOrNull()
        return l10n.t(Sessions.consoleSettingsTokenCount, mapOf("count" to if (n == null) size else if (n % 1000 == 0L) "${n / 1000}K" else "$n"))
    }
    /** The single-choice dialog: Default (the workspace's size when it sets one), each offered size, and a typed one as it stands. */
    fun compactChoices(state: State, l10n: OrbitL10n = en): List<Pair<String?, String>> {
        val own = state.env[COMPACT_VARIABLE]
        val inherited = state.workspaceEnv[COMPACT_VARIABLE]
        val default = if (inherited == null) l10n.t(Sessions.pickerEffortDefault)
            else l10n.t(Sessions.transcriptSettingsAsWorkspace, mapOf("size" to compactSizeLabel(inherited, l10n)))
        val sizes = (COMPACT_SIZES + listOfNotNull(own?.takeIf { it !in COMPACT_SIZES })).map { it to compactSizeLabel(it, l10n) }
        return listOf<Pair<String?, String>>(null to default) + sizes
    }

    fun variablesSummary(state: State, l10n: OrbitL10n = en): String {
        val own = sessionVariables(state).keys.toList()
        val inherited = workspaceVariables(state).keys.count { it !in own }
        val names = if (own.isEmpty()) l10n.t(Sessions.transcriptSettingsNoneForSession) else own.joinToString(l10n.t(Sessions.transcriptListSeparator))
        return if (inherited == 0) names else l10n.t(Sessions.transcriptSettingsFromWorkspaceCount, mapOf("names" to names, "count" to inherited))
    }

    fun restartDetail(running: Boolean, l10n: OrbitL10n = en) =
        l10n.t(if (running) Sessions.consoleSettingsRestartRunning else Sessions.transcriptSettingsRestartNow)
    fun restartAction(running: Boolean, l10n: OrbitL10n = en) = l10n.t(if (running) Sessions.consoleSettingsRestartAfter else Common.menuBarRestart)
    /** The 202's `afterTurn`; the 409 that says the engine has already ended has a line of its own. */
    fun restartToast(afterTurn: Boolean, l10n: OrbitL10n = en) =
        l10n.t(if (afterTurn) Sessions.transcriptSettingsRestartsAfter else Sessions.consoleSettingsRestarting)

    /** 1.82M, 108K, 950. */
    fun tokens(n: Long): String = when {
        n >= 1_000_000 -> String.format(Locale.US, "%.2fM", n / 1_000_000.0).replace(Regex("\\.?0+M$"), "M")
        n >= 1_000 -> "${(n + 500) / 1000}K"
        else -> n.toString()
    }
    /** What the conversation read (fresh input and cache), wrote, and how much of what it read came from the cache. */
    fun tokensIn(u: Usage) = u.inputTokens + u.cacheReadTokens + u.cacheCreationTokens
    fun tokensTotal(u: Usage) = tokensIn(u) + u.outputTokens
    fun tokensLine(u: Usage, l10n: OrbitL10n = en) = l10n.t(Sessions.consoleSettingsTokensDetail,
        mapOf("input" to tokens(tokensIn(u)), "output" to tokens(u.outputTokens), "cache" to tokens(u.cacheReadTokens)))
    fun cost(u: Usage) = String.format(Locale.US, "$%.2f", u.costUsd)
    fun turns(u: Usage, l10n: OrbitL10n = en) = l10n.t(Sessions.consoleSettingsTurns, mapOf("count" to u.numTurns))

    /** Claude Code 2.4.1 — the engine by its CLI's name, with the version the runner last reported. */
    fun engineLine(detail: JsonObject): String? {
        val engine = detail.string("engine") ?: return null
        return listOfNotNull(ProviderEngines.cliName(engine), detail.string("engineVersion")).joinToString(" ")
    }
    /** HPC · Claude Code · Max (2): the machine it runs on and the account it signs in with ([account]). */
    fun runnerAccount(detail: JsonObject): String? {
        val runner = (detail["assignedRunner"] as? JsonObject)?.let {
            io.orbitd.android.management.RunnerPage.nameOf(detail.string("assignedRunnerId"), it.string("name"), it.string("displayName")).takeIf { n -> n.isNotEmpty() }
        }
        return listOfNotNull(runner, account(detail)).joinToString(" · ").ifEmpty { null }
    }
    /** iOS `SessionSettingsPanel.accountLabel`: a Codex pool's ChatGPT login by its email; else, on an engine's own sign-in, the
     * engine and the account as the assigned runner names it (`RunnerPage.accountLabel`: its name, else Default or the slot's id).
     * Null on a key or a pool, which name no account here. */
    fun account(detail: JsonObject): String? {
        (detail["poolCodexLogin"] as? JsonObject)?.string("email")?.takeIf { it.isNotEmpty() }?.let { return it }
        val engine = detail.string("engine")?.takeIf { it.isNotEmpty() } ?: return null
        val provider = detail.string("provider")
        if (provider != null && provider !in ProviderEngines.LOGIN_ENGINES) return null
        val id = detail.string("${engine}Account")?.takeIf { it.isNotEmpty() } ?: "default"
        val accounts = ((detail["assignedRunner"] as? JsonObject)?.get("engines") as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            .firstOrNull { it.string("engine") == engine }?.get("accounts").let { it as? JsonArray }.orEmpty().filterIsInstance<JsonObject>()
        return "${ProviderEngines.cliName(engine)} · ${RunnerPage.accountLabel(id, accounts)}"
    }
    fun branch(detail: JsonObject) = detail.string("worktreeBranch") ?: detail.string("branch")
    fun workingDirectory(detail: JsonObject) = (detail["workspace"] as? JsonObject)?.string("workDir")
    fun created(iso: String?, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? {
        val at = iso?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
        if (l10n.language == UiLanguage.EN) return DateTimeFormatter.ofPattern("MMM d, HH:mm", Locale.forLanguageTag(l10n.language.tag)).format(at.atZone(zone))
        val date = Date.from(at)
        val timeZone = TimeZone.getTimeZone(zone)
        return "${l10n.formatDate(date, timeZone)} ${l10n.formatTime(date, timeZone)}"
    }
    /** …ac2e648c946c: the end of the id, which tells sessions apart (the last 12 hex digits). */
    fun shortId(id: String): String = (ObjectId.canonical(id) ?: id).replace("-", "").takeLast(12).let { "…$it" }
}
