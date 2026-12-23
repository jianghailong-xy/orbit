package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject

data class AgyHookLine(val group: String, val matcher: String, val command: String, val timeoutSeconds: Double?)
data class AgyHookExecutable(val path: String, val sha256: String)
data class AgyHooksTrustCard(val path: String, val sha256: String, val content: String, val hooks: List<AgyHookLine>,
    val executables: List<AgyHookExecutable>, val runnerId: String, val runnerName: String, val bypassUnavailable: Boolean = false)

/** The server's snapshot of hooks.json and the programs it runs (shared/agyHookTrust.ts). */
object AgyHooksTrust {
    const val tool = "orbit_agy_hooks_trust"
    private val en = OrbitL10n(UiLanguage.EN)

    val title: String get() = en.t(Sessions.agyHooksTrustTitle)
    val pinned: String get() = en.t(Sessions.agyHooksTrustPinned)
    val trust: String get() = en.t(Sessions.agyHooksTrustAction)
    val openFile: String get() = en.t(Sessions.agyHooksTrustOpenFile)
    val hideFile: String get() = en.t(Sessions.agyHooksTrustHideFile)
    val useBypass: String get() = en.t(Sessions.agyHooksTrustUseBypass)
    val useBypassHint: String get() = en.t(Sessions.agyHooksTrustUseBypassHint)
    val bypassUnavailable: String get() = en.t(Sessions.agyHooksTrustBypassUnavailable)
    val footnote: String get() = en.t(Sessions.agyHooksTrustFootnote)
    val waiting: String get() = en.t(Sessions.agyHooksTrustWaiting)

    fun lead(path: String, l10n: OrbitL10n = en): String = l10n.t(Sessions.agyHooksTrustLead, mapOf("path" to path))
    fun before(hook: AgyHookLine, l10n: OrbitL10n = en): String =
        l10n.t(Sessions.agyHooksTrustBefore, mapOf("matcher" to matcherWords(hook.matcher, l10n))) +
            (hook.timeoutSeconds?.let { " · " + l10n.t(Sessions.agyHooksTrustTimeout, mapOf("seconds" to it.toString().removeSuffix(".0"))) } ?: "")

    fun shortSha256(sha256: String) = if (sha256.length > 12) "${sha256.take(4)}…${sha256.takeLast(4)}" else sha256

    private val plainName = Regex("[A-Za-z0-9_.:-]+")
    fun matcherWords(matcher: String, l10n: OrbitL10n = en): String {
        val trimmed = matcher.trim()
        if (trimmed.isEmpty() || trimmed == "*" || trimmed == ".*") return l10n.t(Sessions.agyHooksMatcherEvery)
        val names = trimmed.split('|').map { it.trim() }
        if (!names.all { plainName.matches(it) }) return l10n.t(Sessions.agyHooksMatcherMatching, mapOf("matcher" to trimmed))
        if (names.size == 1) return l10n.t(Sessions.agyHooksMatcherCalls, mapOf("list" to trimmed))
        val list = l10n.t(Sessions.agyHooksMatcherList, mapOf("head" to names.dropLast(1).joinToString(", "), "tail" to names.last()))
        return l10n.t(Sessions.agyHooksMatcherCalls, mapOf("list" to list))
    }

    fun read(input: JsonObject) = AgyHooksTrustCard(input.text("path").orEmpty(), input.text("sha256").orEmpty(), input.text("content").orEmpty(),
        input.objects("hooks").map { AgyHookLine(it.text("group").orEmpty(), it.text("matcher").orEmpty(), it.text("command").orEmpty(),
            it.text("timeoutSeconds")?.toDoubleOrNull()) },
        input.objects("executables").map { AgyHookExecutable(it.text("path").orEmpty(), it.text("sha256").orEmpty()) },
        input.text("runnerId").orEmpty(), input.text("runnerName").orEmpty(), input.flag("bypassUnavailable"))
}
