package io.orbitd.android.reader

import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.floor

/**
 * Failures a runtime reports as ordinary text, and which of them fix themselves — OrbitKit's
 * `EngineErrors`, itself a copy of @orbit/shared `events.ts` (`EngineErrorsParityTest` reads that
 * file back). A spent quota, an overloaded provider and a content-filtered request all arrive as a
 * plain `assistant` reply, so this is what lets the reply become an error row or a self-healing
 * auto-retry row instead of the agent "answering" "API Error: 529".
 */
internal object EngineErrors {
    /** Keys on the stable `API Error` prefix Claude Code uses. Heuristic, intentionally narrow. */
    fun isApiErrorText(text: String?): Boolean = text != null && text.trimStart().startsWith("API Error")

    /** Statuses that describe the provider, not the request: a plain re-send succeeds once it recovers. */
    internal val retryableStatuses = setOf(408, 429, 500, 502, 503, 504, 529)

    /** Codeless transport phrasings, only as observed: a missing entry costs a manual retry, a guessed one a silent loop. */
    internal val retryableMarkers = listOf("mid-response", "mid-stream", "connection error", "timed out", "timeout",
        "internal server error", "overloaded", "empty or malformed response")

    /** The raw dump ("API Error: 429 …"), then the rejection wrapper ("API Error: Request rejected (429) · …"). */
    internal val statusPatterns = listOf(Regex("^\\s*api error:?\\s*(\\d{3})\\b"),
        Regex("^\\s*api error:?\\s*request rejected \\((\\d{3})\\)"))

    /** The same transient failure in a runtime's own words (Codex reports it as the turn's error), matched at the start. */
    internal val retryableEngineErrorPrefixes = listOf("selected model is at capacity",
        // Codex's rate-limit retry budget: "exceeded retry limit, last status: 429 Too Many Requests".
        "exceeded retry limit, last status: 429 too many requests",
        // Antigravity losing the connection to Google before the model answered (droppedConnectionErrorPrefix).
        "agent executor error: generating and executing: request failed: ",
        // Antigravity giving up a turn after the model's reply failed to generate on every attempt.
        "agent executor error: generating and executing: a response attempt was discarded due to a generation error",
        // Antigravity refusing to start on a model and effort Google's model list briefly did not offer.
        "invalid model selection (",
        // Antigravity's own sentence for a request to Google that failed (networkIssueErrorPrefix).
        "there was a network issue connecting to the server",
        // Antigravity unable to reach Google to verify its saved Google sign-in (googleSignInUnreachableErrorPrefix).
        "antigravity could not check its google sign-in: ",
        // Antigravity exiting abnormally mid-turn or during ACP startup handshake (antigravityExitedErrorPrefixes).
        "antigravity exited ",
        "antigravity signal: ",
        "failed to start antigravity: initialize agy acp: ",
        "failed to start antigravity: authenticate agy acp: ",
        "failed to start antigravity: session/new: ",
        "failed to start antigravity: session/resume: ",
        "failed to start antigravity: session/set_mode(",
        "failed to start antigravity: session/set_model: ",
        "failed to start antigravity: agy acp returned no sessionid",
        "failed to start antigravity: prepare the private gemini directory: ",
        "failed to start antigravity: remove legacy approval hook: ",
        "failed to start antigravity: remove the approval hook a mode that asked left behind: ",
        "send prompt to antigravity: ",
        // Runner filesystem error while inspecting the checkout before starting (checkoutInspectErrorPrefix).
        "cannot safely inspect ")

    /** Antigravity's wrapper around a model request whose connection broke before Google answered (web
     * `DROPPED_CONNECTION_ERROR_PREFIX`): nothing ran, so it is retried, and the card says the connection dropped. */
    internal const val droppedConnectionErrorPrefix = "agent executor error: generating and executing: request failed: "

    /** Is this a request the runner's own connection dropped before the provider answered? */
    fun isDroppedConnectionErrorText(text: String?): Boolean =
        text != null && text.trimStart().lowercase().startsWith(droppedConnectionErrorPrefix)

    /** Antigravity's other sentence for a request to Google that failed (web `NETWORK_ISSUE_ERROR_PREFIX`): retried, and the
     * card names the runner reaching Google — without the dropped connection's promise that nothing ran, which it doesn't make. */
    internal const val networkIssueErrorPrefix = "there was a network issue connecting to the server"
    internal const val googleSignInUnreachableErrorPrefix = "antigravity could not check its google sign-in: "

    /** Is this Antigravity saying it could not reach Google's server? */
    fun isNetworkIssueErrorText(text: String?): Boolean {
        if (text == null) return false
        val opening = text.trimStart().lowercase()
        return opening.startsWith(networkIssueErrorPrefix) ||
            opening.startsWith(googleSignInUnreachableErrorPrefix)
    }

    /** Antigravity (`agy`) exiting abnormally mid-turn or during ACP startup handshake (web `ANTIGRAVITY_EXITED_ERROR_PREFIXES`). */
    internal val antigravityExitedErrorPrefixes = listOf(
        "antigravity exited ",
        "antigravity signal: ",
        "failed to start antigravity: initialize agy acp: ",
        "failed to start antigravity: authenticate agy acp: ",
        "failed to start antigravity: session/new: ",
        "failed to start antigravity: session/resume: ",
        "failed to start antigravity: session/set_mode(",
        "failed to start antigravity: session/set_model: ",
        "failed to start antigravity: agy acp returned no sessionid",
        "failed to start antigravity: prepare the private gemini directory: ",
        "failed to start antigravity: remove legacy approval hook: ",
        "failed to start antigravity: remove the approval hook a mode that asked left behind: ",
        "send prompt to antigravity: ",
    )

    /** Is this Antigravity exiting abnormally mid-turn or during ACP startup handshake? */
    fun isAntigravityExitedErrorText(text: String?): Boolean {
        if (text == null) return false
        val opening = text.trimStart().lowercase()
        return antigravityExitedErrorPrefixes.any { opening.startsWith(it) }
    }

    /** Runner filesystem error while inspecting the checkout before starting (web `CHECKOUT_INSPECT_ERROR_PREFIX`). */
    internal const val checkoutInspectErrorPrefix = "cannot safely inspect "

    /** Is this the runner failing to read the checkout's `.agents` or project MCP configuration? */
    fun isCheckoutInspectErrorText(text: String?): Boolean =
        text != null && text.trimStart().lowercase().startsWith(checkoutInspectErrorPrefix)

    /** Wording of a failure in the *connection* to the API rather than a credential it rejected: Cloudflare's
     * block page at the edge, and a socket the request died on. Claude Code wraps both in "Failed to authenticate",
     * so without this the failure reads as a sign-in failure. Every marker of a group must appear; the connection
     * clears on its own, so the text is retried. */
    internal val edgeBlockMarkers = listOf("attention required", "cloudflare")
    internal val connectionDroppedMarkers = listOf("econnreset")
    /** A provider's gateway that timed out on its own upstream and passed Go's transport error on under a 406 (DashScope). */
    internal val connectionTimedOutMarkers = listOf("read: connection timed out")

    internal val connectionFailureMarkers = listOf(edgeBlockMarkers, connectionDroppedMarkers, connectionTimedOutMarkers)

    /** Mirrors `isConnectionFailureText` in @orbit/shared and the runner's `isConnectionFailure`. Anchored at
     * the start, like the other classifications: a reply that merely quotes one is an ordinary reply. */
    fun isConnectionFailureText(text: String?): Boolean {
        if (text == null) return false
        val opening = text.trimStart().lowercase()
        if (!opening.startsWith("failed to authenticate") && !opening.startsWith("api error")) return false
        return connectionFailureMarkers.any { markers -> markers.all { opening.contains(it) } }
    }

    /** The provider briefly unable to answer, rather than anything about the message. Default is NOT retryable. */
    fun isRetryableApiErrorText(text: String?): Boolean {
        if (text == null) return false
        val opening = text.trimStart().lowercase()
        if (retryableEngineErrorPrefixes.any { opening.startsWith(it) }) return true
        // A failure of the connection is the one 403 a re-send does fix; a credential 403 below is not.
        if (isConnectionFailureText(text)) return true
        if (!isApiErrorText(text)) return false
        val lower = text.lowercase()
        // The status, when there is one, is authoritative: a 400 that mentions "timeout" is still a 400.
        val status = statusPatterns.firstNotNullOfOrNull { it.find(lower)?.groupValues?.get(1)?.toIntOrNull() }
        if (status != null) return status in retryableStatuses
        return retryableMarkers.any { lower.contains(it) }
    }

    internal val usageLimitMarkers = listOf(
        "hit your usage limit",
        "hit your session limit",
        "hit your 5-hour limit",
        "hit your weekly limit",
        "limit · resets",
        "individual quota reached",
        "agent executor error: generating and executing: error 429, message: you exceeded your current quota",
    )

    /** How far in the quota sentence may begin; past it the reply is quoting one, not being one. */
    internal const val USAGE_LIMIT_MAX_OFFSET = 40

    private val quotaLimitModelPattern = Regex("hit your (.{1,30}?) limit · resets", RegexOption.IGNORE_CASE)

    /** The model a usage limit is about ("Fable"), or null when it is about the account as a whole (web `quotaLimitModel`). */
    fun quotaLimitModel(text: String?): String? {
        if (!isUsageLimitErrorText(text)) return null
        val name = quotaLimitModelPattern.find(text!!)?.groupValues?.get(1)?.trim() ?: return null
        return name.takeUnless { it.isEmpty() || it.lowercase() in listOf("usage", "session", "5-hour", "weekly") }
    }

    /** A run killed by the account's quota running out: the reply must open with the provider's sentence. */
    fun isUsageLimitErrorText(text: String?): Boolean {
        if (text == null) return false
        val lower = text.trimStart().lowercase()
        return usageLimitMarkers.any { lower.indexOf(it) in 0..USAGE_LIMIT_MAX_OFFSET }
    }

    /** How long a re-send after a transient provider error waits, by attempts spent (shared retry.ts): seconds, not the
     * quota's minutes — an overloaded API is usually back within one. The length is also the cap. */
    private val apiErrorBackoffSeconds = listOf(30L, 2 * 60L, 5 * 60L)

    /** How many auto-retries a transient provider error gets before it is handed back. */
    val maxApiErrorRetries get() = apiErrorBackoffSeconds.size

    /** When a re-send after a transient provider error would fire, or null once the attempts are spent — jittered as the
     * server does, so sessions that hit one overload don't all come due at once. */
    fun apiErrorRetryAt(attempts: Int, nowMs: Long, rand: () -> Double = { Math.random() }): Long? {
        val step = apiErrorBackoffSeconds.getOrNull(attempts)?.takeIf { attempts >= 0 } ?: return null
        return nowMs + (step + floor(rand() * step * 0.25).toLong()) * 1000
    }

    /** Claude Code's own "resets 6:20pm (Europe/Berlin)", or "resets Aug 3, 1pm (Europe/Berlin)" when not today. */
    private val resetsAt = Regex("resets\\s+(?:([A-Za-z]{3})[a-z]*\\.?\\s+(\\d{1,2}),\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\.?\\s*\\(([^)]+)\\)",
        RegexOption.IGNORE_CASE)
    /** Antigravity CLI's relative wait ("Resets in 40m27s.", "Resets in 1d 2h 30m."). */
    private val resetsIn = Regex("\\bresets\\s+in\\s+((?:\\d+(?:\\.\\d+)?\\s*[dhms]\\s*)+)(?:[^a-zA-Z]|$)", RegexOption.IGNORE_CASE)
    private val durationPart = Regex("(\\d+(?:\\.\\d+)?)\\s*([dhms])", RegexOption.IGNORE_CASE)
    /** Google RPC RetryInfo delay in agy's API-key 429 error ("retryDelay:40s"). */
    private val retryDelaySeconds = Regex("\\bretryDelay:(\\d+(?:\\.\\d+)?)s\\b", RegexOption.IGNORE_CASE)
    private val months = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

    private fun parseRelativeQuotaResetMs(text: String): Long? {
        resetsIn.find(text)?.let { m ->
            var totalSeconds = 0.0
            for (part in durationPart.findAll(m.groupValues[1])) {
                val value = part.groupValues[1].toDoubleOrNull() ?: return null
                totalSeconds += when (part.groupValues[2].lowercase()) {
                    "d" -> value * 86_400
                    "h" -> value * 3_600
                    "m" -> value * 60
                    "s" -> value
                    else -> 0.0
                }
            }
            return if (totalSeconds > 0.0) Math.round(totalSeconds * 1000.0) else null
        }
        retryDelaySeconds.find(text)?.let { m ->
            val seconds = m.groupValues[1].toDoubleOrNull() ?: return null
            return if (seconds > 0.0) Math.round(seconds * 1000.0) else null
        }
        return null
    }

    /**
     * When the quota comes back, read out of the runtime's own message — null when it names no time it can be pinned to,
     * including every Codex phrasing (no zone). The fallback source: cancelling drops the server's armed `retryAt`, so putting
     * the switch back needs the moment again. A bare time already past is tomorrow's; a dated one already past next year's.
     */
    fun parseQuotaResetAt(text: String?, nowMs: Long): Long? {
        if (text == null) return null
        val match = resetsAt.find(text) ?: return parseRelativeQuotaResetMs(text)?.let { nowMs + it }
        val (monthName, dayText, hourText, minuteText, meridiem, zoneName) = match.destructured
        val zone = runCatching { ZoneId.of(zoneName) }.getOrNull() ?: return null
        val hour12 = hourText.toIntOrNull()?.takeIf { it in 1..12 } ?: return null
        val hour = hour12 % 12 + if (meridiem.lowercase() == "p") 12 else 0
        val minute = minuteText.ifEmpty { "0" }.toInt().takeIf { it <= 59 } ?: return null
        val now = Instant.ofEpochMilli(nowMs).atZone(zone)
        fun at(year: Int, month: Int, day: Int) = runCatching { ZonedDateTime.of(year, month, day, hour, minute, 0, 0, zone) }.getOrNull()
        if (monthName.isNotEmpty()) {
            val month = months.indexOf(monthName.lowercase()).takeIf { it >= 0 } ?: return null
            val dated = at(now.year, month + 1, dayText.toInt()) ?: return null
            return if (dated.toInstant().toEpochMilli() >= nowMs) dated.toInstant().toEpochMilli()
                else at(now.year + 1, month + 1, dayText.toInt())?.toInstant()?.toEpochMilli()
        }
        val bare = at(now.year, now.monthValue, now.dayOfMonth) ?: return null
        return (if (bare.toInstant().toEpochMilli() > nowMs) bare else bare.plusDays(1)).toInstant().toEpochMilli()
    }

    /** The auto-retry card's own title for a failure that fixes itself (OrbitKit `AutoRetryLogic`). */
    fun autoRetryTitle(quota: Boolean, message: String): String =
        if (!quota) when {
            isDroppedConnectionErrorText(message) -> "Connection dropped"
            isNetworkIssueErrorText(message) -> "Can’t reach Google"
            isAntigravityExitedErrorText(message) -> "Antigravity exited unexpectedly"
            isCheckoutInspectErrorText(message) -> "Couldn’t read the checkout"
            else -> "Provider unavailable"
        } else "${quotaWindow(message).replaceFirstChar(Char::uppercase)} reached"

    /** Which quota window a usage-limit message says ran out (web `quotaWindow`): the runtime's "session limit" is its 5-hour one. */
    fun quotaWindow(message: String): String {
        quotaLimitModel(message)?.let { return "$it limit" }
        val m = message.lowercase()
        return when {
            m.contains("hit your session limit") || m.contains("hit your 5-hour limit") -> "5-hour limit"
            m.contains("hit your weekly limit") -> "weekly limit"
            else -> "usage limit"
        }
    }

    /**
     * Whether a retryable or sign-in failure arrived after the latest typed user message had already
     * finished its turn — a `turn_end` lies between them (web `failureFollowsAnsweredMessage` in
     * `deliveredMessage.ts`, OrbitKit `TranscriptState.failureFollowsAnsweredMessage`). Then the
     * failure belongs to a message this window never saw echoed (such as a pre-inbox checkout or
     * startup failure), and only `GET /sessions/:id/retry-message` knows what a retry re-sends.
     */
    fun failureFollowsAnsweredMessage(events: List<RunEvent>): Boolean {
        val typed = events.indexOfLast { it.type == "user" && it.personWords().isNotBlank() }
        var ended = false
        for (i in (typed + 1) until events.size) {
            val e = events[i]
            if (e.type == "turn_end") {
                ended = true
            } else if (ended && e.parent().isNullOrEmpty()) {
                val text = when (e.type) {
                    "assistant" -> e.fields.string("text")
                    "error" -> e.fields.string("message") ?: e.fields.string("error") ?: e.fields.string("text")
                    else -> null
                }
                if (text != null && (EngineAuth.isAuthErrorText(text) || isUsageLimitErrorText(text) || isRetryableApiErrorText(text))) {
                    return true
                }
            }
        }
        return false
    }
}

/** Readying an engine's raw stderr line for the transcript — OrbitKit's `EngineStderr`, web's `isBenignEngineStderr`. */
internal object EngineStderr {
    private val ansi = Regex("\u001B\\[[0-9;?]*[ -/]*[@-~]")
    private val leadingTimestamp = Regex("^\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z?\\s*")

    /** Trimmed and stripped of ANSI colour codes, which events stored before the runner stripped them still carry. */
    fun clean(raw: String): String = raw.replace(ansi, "").trim()

    /** Two occurrences of one line fold on the line minus its leading ISO-8601 timestamp. */
    fun foldKey(line: String): String = line.replace(leadingTimestamp, "")

    /** A verification error whose explanation continues on the next stderr event ends in a colon. */
    fun canStartContinuation(line: String): Boolean =
        line.contains("verification failed:", ignoreCase = true) && line.trim().endsWith(":")

    /** A timestamped line always starts a new logger record. */
    fun startsNewLog(line: String): Boolean = leadingTimestamp.containsMatchIn(line)

    /** Noise Orbit's own env injection provokes; a known list, never a "warnings aren't errors" rule. */
    private val benignMarkers = listOf("claude.ai connectors are disabled", "[claude-code:unrecognized_model]")

    fun isBenign(line: String): Boolean = benignMarkers.any { line.contains(it) }

    /**
     * Events persisted before `payload.diagnostic` existed: the diagnostic runner-go's `codexStderrDiagnostic` attaches to the same
     * line now, by its rules and codes (web `legacyRecoverableDiagnostic`). These auxiliary failures are known non-fatal.
     */
    fun legacyRecoverableDiagnostic(line: String): JsonObject? {
        val lower = line.lowercase()
        val tokenInvalidated = lower.contains("token_invalidated") || lower.contains("token has been invalidated")
        fun degraded(component: String, code: String, phase: String?) = buildJsonObject {
            put("component", component); phase?.let { put("phase", it) }; put("severity", "WARN"); put("impact", "degraded")
            put("recoverable", true); put("code", code)
        }
        // Codex's sandbox setup asks for the system bubblewrap and falls back to its bundled copy (docs/mocks/codex-sandbox-fix-with-agent).
        // A current runner sends this structured; events stored before it did are recognized here so the warning and its action survive.
        if (lower.contains("could not find bubblewrap on path")) return degraded("sandbox", "bubblewrap_missing", "startup")
        if (lower.contains("codex_models_manager") && lower.contains("failed to refresh available models")) {
            if (lower.contains("401") && tokenInvalidated) return degraded("model_catalog", "token_invalidated", "startup")
            // A failed refresh is non-fatal whatever its cause: Codex keeps the catalog it had. It also runs mid-turn, so no phase.
            val timeout = lower.contains("timed out") || lower.contains("timeout")
            return degraded("model_catalog", if (timeout) "timeout" else "refresh_failed", null)
        }
        if (lower.contains("rmcp::transport::worker") && lower.contains("401") && tokenInvalidated)
            return degraded("mcp_transport", "token_invalidated", "startup")
        return null
    }

    /**
     * A recoverable diagnostic: what it is about, as web labels it ("model_catalog · timeout"; empty when it names none of it), the
     * engine's line, and the key its repeats fold on ([diagnosticFoldKey]).
     */
    internal data class Diagnostic(val label: String, val line: String, val key: String,
        val component: String? = null, val code: String? = null)

    /**
     * A structured diagnostic that says it is recoverable or degraded, read for its own row. Nil keeps the old error path: the runner
     * keeps the raw stderr beside the metadata, so an unknown or malformed diagnostic stays an error.
     */
    fun recoverableDiagnostic(payload: JsonObject): Diagnostic? {
        val message = clean(payload.string("stderr") ?: return null)
        if (message.isEmpty()) return null
        val raw = payload["diagnostic"] as? JsonObject ?: legacyRecoverableDiagnostic(message) ?: return null
        fun field(key: String) = (raw[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null }
        val impact = field("impact")?.lowercase()
        val severity = field("severity")?.lowercase()
        val recoverable = (raw["recoverable"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        if (recoverable != true && severity != "warn" && severity != "warning" &&
            impact !in setOf("recoverable", "degraded", "warning", "warn", "non-fatal", "nonfatal")) return null
        val phase = field("phase")?.let { if (it == "startup") "Startup" else it }
        val component = field("component")
        val code = field("code")
        val label = listOfNotNull(phase, component, code).joinToString(" · ")
        val key = diagnosticFoldKey(component, field("phase"), field("severity"), field("impact"), recoverable, code,
            field("message") ?: message)
        return Diagnostic(label, message, key, component, code)
    }

    /** A tracing-style logger's whole preamble — stamp, level, the module that logged it — and the words after it (web's `TRACING_LINE`). */
    private val tracingLine = Regex("^(\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z?)\\s+(TRACE|DEBUG|INFO|WARN|ERROR)\\s+([\\w:]+):\\s+([\\s\\S]+)$")

    /** A logged line's words for a person: what follows the preamble, or the whole line when it has none (web's `parseEngineLogLine`). */
    fun logText(line: String): String = tracingLine.matchEntire(line)?.groupValues?.get(4) ?: line

    private val requestId = Regex("request id:\\s*\\S+", RegexOption.IGNORE_CASE)
    private val cfRay = Regex("cf-ray:\\s*\\S+", RegexOption.IGNORE_CASE)

    /**
     * The key two reports of one recoverable diagnostic fold on — web's `diagnosticSeen` key. With a code, the code is the diagnosis
     * and the message is left out: a model refresh carries a fresh request and cf-ray id on every attempt. Without one, the message
     * counts, minus those ids and its leading timestamp.
     */
    private fun diagnosticFoldKey(component: String?, phase: String?, severity: String?, impact: String?, recoverable: Boolean?,
        code: String?, message: String): String {
        val stable = if (code != null) "" else foldKey(message.replace(requestId, "request id: <id>").replace(cfRay, "cf-ray: <id>"))
        return listOf(component, phase, severity, impact, recoverable?.toString(), code, stable).joinToString("\u0000") { it.orEmpty() }
    }

    /**
     * A tool failure written to stderr without a tool_result: the named tool for a verification failure,
     * nil for a parser failure that omits it. Null for anything else, which stays an ordinary stderr row.
     */
    fun toolFailure(line: String): ToolFailureLine? {
        val marker = line.indexOf("error=", ignoreCase = true)
        if (marker < 0) return null
        val tail = line.substring(marker).trim()
        val rest = tail.drop("error=".length)
        val lower = rest.lowercase()
        val separator = lower.indexOf(" verification failed:")
        if (separator >= 0) return ToolFailureLine(rest.substring(0, separator), rest.substring(separator + " verification failed:".length))
        if (lower.startsWith("failed to parse function arguments")) return ToolFailureLine(null, rest)
        return null
    }
}

internal data class ToolFailureLine(val tool: String?, val reason: String)

/**
 * The compact card an engine's tool failure is folded to (iOS `ToolFailureSummary`): tool, the worktree
 * path it names, and a stable reason. The original message stays one tap away.
 */
internal data class ToolFailureSummary(val tool: String?, val path: String?, val reason: String) {
    companion object {
        fun parse(message: String): ToolFailureSummary? {
            val clean = message.replace("\r\n", "\n")
            val marker = clean.indexOf("error=", ignoreCase = true)
            if (marker < 0) return null
            val tail = clean.substring(marker).trim()
            val rest = tail.drop("error=".length)
            val lowerRest = rest.lowercase()
            val tool: String?
            val detail: String
            val verification = lowerRest.indexOf(" verification failed:")
            if (verification >= 0) {
                tool = rest.substring(0, verification).ifEmpty { return null }
                detail = rest.substring(verification + " verification failed:".length).trim()
            } else if (lowerRest.startsWith("failed to parse function arguments")) {
                tool = null
                detail = rest.trim()
            } else {
                // Router failures that are not verification failures still carry the tool after `error=`.
                val token = rest.split(' ', '\n', ':').firstOrNull { it.isNotEmpty() } ?: return null
                tool = token.split('.').firstOrNull { it.isNotEmpty() }
                detail = rest.trim()
            }
            val path = detail.indexOf("/worktrees/").takeIf { it >= 0 }?.let { at ->
                val afterWorktree = detail.substring(at + "/worktrees/".length)
                val slash = afterWorktree.indexOf('/').takeIf { it >= 0 } ?: return@let null
                afterWorktree.substring(slash + 1).takeWhile { it != ':' && it != '\n' && it != ' ' }.ifEmpty { null }
            }
            val lower = detail.lowercase()
            val reason = when {
                lower.startsWith("invalid patch:") -> "Invalid patch"
                lower.startsWith("failed to find expected lines") -> "Expected lines not found"
                lower.startsWith("failed to parse function arguments") -> detail
                lowerRest.contains("verification failed:") -> "Patch verification failed"
                else -> detail
            }
            return ToolFailureSummary(tool, path, reason)
        }
    }
}
