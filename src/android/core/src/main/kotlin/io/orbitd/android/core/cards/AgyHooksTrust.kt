package io.orbitd.android.core.cards

import kotlinx.serialization.json.JsonObject

data class AgyHookLine(val group: String, val matcher: String, val command: String, val timeoutSeconds: Double?)
data class AgyHookExecutable(val path: String, val sha256: String)
data class AgyHooksTrustCard(val path: String, val sha256: String, val content: String, val hooks: List<AgyHookLine>,
    val executables: List<AgyHookExecutable>, val runnerId: String, val runnerName: String, val bypassUnavailable: Boolean = false)

/** The server's snapshot of hooks.json and the programs it runs (shared/agyHookTrust.ts). */
object AgyHooksTrust {
    const val tool = "orbit_agy_hooks_trust"
    const val title = "Antigravity found hooks in this folder"
    const val pinned = "Programs pinned with it"
    const val trust = "Review and trust"
    const val openFile = "Open file"
    const val hideFile = "Hide file"
    const val useBypass = "Use Bypass for this session"
    const val useBypassHint = "Bypass turns off permission checks for the whole session. Nothing is trusted."
    const val bypassUnavailable = "This runner runs as root, so its sessions can’t use Bypass."
    const val footnote = "Trust stays while this file and the programs it runs are unchanged; any edit asks again. " +
        "A trusted hook can block a tool call, never approve one: Orbit’s own permission checks still apply."
    const val waiting = "Waiting for you · message held"

    fun lead(path: String) = "$path runs these before the session's tool calls:"
    fun before(hook: AgyHookLine) = "Before ${matcherWords(hook.matcher)}" +
        (hook.timeoutSeconds?.let { " · timeout ${it.toString().removeSuffix(".0")}s" } ?: "")

    fun shortSha256(sha256: String) = if (sha256.length > 12) "${sha256.take(4)}…${sha256.takeLast(4)}" else sha256

    private val plainName = Regex("[A-Za-z0-9_.:-]+")
    fun matcherWords(matcher: String): String {
        val trimmed = matcher.trim()
        if (trimmed.isEmpty() || trimmed == "*" || trimmed == ".*") return "every tool call"
        val names = trimmed.split('|').map { it.trim() }
        if (!names.all { plainName.matches(it) }) return "tool calls matching $trimmed"
        if (names.size == 1) return "$trimmed calls"
        return "${names.dropLast(1).joinToString(", ")} and ${names.last()} calls"
    }

    fun read(input: JsonObject) = AgyHooksTrustCard(input.text("path").orEmpty(), input.text("sha256").orEmpty(), input.text("content").orEmpty(),
        input.objects("hooks").map { AgyHookLine(it.text("group").orEmpty(), it.text("matcher").orEmpty(), it.text("command").orEmpty(),
            it.text("timeoutSeconds")?.toDoubleOrNull()) },
        input.objects("executables").map { AgyHookExecutable(it.text("path").orEmpty(), it.text("sha256").orEmpty()) },
        input.text("runnerId").orEmpty(), input.text("runnerName").orEmpty(), input.flag("bypassUnavailable"))
}
