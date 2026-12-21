package io.orbitd.android.reader

import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.tasks.TaskRunHandoff
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil

/** One auto-retry row of the transcript (OrbitKit `AutoRetryNotice`, projected by [EngineReading]): the runtime's own sentence,
 * which failure it is, whether the session went on past it, and whether the bubble it would re-send is the line right above. */
internal data class AutoRetryNotice(val message: String, val quota: Boolean, val stale: Boolean, val afterUserMsg: Boolean, val tsMs: Long? = null,
    /** How many identical failures in a row this card stands for (web `times`): one outage, one card. */
    val times: Int = 1) {
    /** The runtime's sentence as the card quotes it: with its count when it came more than once. */
    val shownMessage: String get() = if (times > 1) "$message  ×$times" else message
}

/**
 * What the auto-retry card shows (OrbitKit `AutoRetryLogic`, web `AutoRetryCard`): the transcript supplies the failure, the
 * session's detail the live retry (`retryAt`, `retryAttempts`), and this decides the words and which controls are offered.
 *
 * While a retry is armed the card stays neutral: the situation is handled. It asks for the reader only when the ball is back in
 * their court — no moment to retry at could be determined, the retries ran out, or they switched it off themselves.
 */
internal object AutoRetryLogic {
    /** What a continue sends — the card's button by hand, or the armed retry at the reset (shared `CONTINUE_MESSAGE`). */
    const val continueMessage = "Continue where you left off."

    /** How many attempts the server spends before handing back: a quota until its reset stops moving, a provider error the
     * shorter ladder of [EngineErrors.apiErrorRetryAt]. */
    fun maxAttempts(quota: Boolean) = if (quota) 5 else EngineErrors.maxApiErrorRetries

    data class State(
        val title: String,
        val body: String,
        /** The runtime's sentence verbatim: a provider error's is the one thing to act on if it recurs; a quota's the body restates. */
        val showsMessage: Boolean,
        /** A retry is pending and its moment is still ahead. */
        val armed: Boolean,
        /** Its moment has passed: the server is re-sending right now. */
        val firing: Boolean,
        val gaveUp: Boolean,
        /** Still open, and nothing is going to move it — the only state that earns the warning tint. */
        val needsYou: Boolean,
        val canArm: Boolean,
        /** Nothing of anybody's for a re-send to carry: every verb on the card is Continue. */
        val continues: Boolean,
        val firingText: String,
        /** "in 27 sec" / "in 11 min", while there is something to count down to. */
        val countdown: String?,
        /** A quota leads with the moment its window resets; a provider error's few minutes need no time of day. */
        val showsResetAt: Boolean,
        /** The switch row: shown while armed (to turn it off) or while it can be put back — off is drawn, not implied. */
        val showsAutoRow: Boolean,
        val autoLabel: String,
        val autoDetail: String,
        /** When the switch is flipped back on, the moment the re-armed retry fires; null when the runtime named none. */
        val rearmAtMs: Long?,
        /** The manual press's title, or null when there is nothing to re-send. */
        val retryNowTitle: String?,
        /** The caveat under a press that races an armed retry, or which sentence a continue sends. */
        val retryNowNote: String?,
        /** Quote what would be re-sent, unless that bubble is the line right above. */
        val quotesRetryText: Boolean,
        /** The answer a press got when the task had moved on to another run: shown where the press was. */
        val takenOver: TaskRunHandoff.Conflict?,
        /** The provider could not answer on the session's model, and another may: the card's "Or another model:" row, whose press
         * re-sends on the composer's next model ([modelAfterCurrent]), which the session then stays on (docs/mocks/agy-output-retries,
         * web and iOS parity). Wherever Retry is, except a quota (its window is the account's) and a dropped connection or unreachable Google. */
        val offersOtherModel: Boolean = false,
    )

    /** The composer's next model after [current], wrapping round to the first — never `default` or [current] itself; null when
     * [current] is not listed or nothing else is (web `modelAfterCurrent`). */
    fun <T> modelAfterCurrent(current: String, options: List<T>, value: (T) -> String?): T? {
        val at = options.indexOfFirst { value(it) == current }
        if (at < 0) return null
        val other = { option: T -> value(option).let { it != null && it != current && it != "default" } }
        return options.drop(at + 1).firstOrNull(other) ?: options.take(at).firstOrNull(other)
    }

    /** The other-model button: "Retry on Gemini 3.1 Pro", or "Continue on …" on a card that continues. */
    fun retryOnModelTitle(label: String, continues: Boolean) = "${if (continues) "Continue" else "Retry"} on $label"

    /**
     * @param live this card describes the current situation (not a settled outage, and a session to act through).
     * @param retryAtMs the server's armed retry, or null when nothing is armed.
     * @param attempts attempts already spent on this outage — what separates "never armed" from "gave up".
     * @param hasRetryText there is a message a manual retry could re-send.
     * @param nothingToResend the server answered there is nothing of anybody's to send: the card continues instead.
     */
    fun state(notice: AutoRetryNotice, live: Boolean, retryAtMs: Long?, attempts: Int, provider: String, runnerName: String?,
        hasRetryText: Boolean, nothingToResend: Boolean = false, nowMs: Long, takenOver: TaskRunHandoff.Conflict? = null,
        cursor: CursorQuota? = null, rand: () -> Double = { Math.random() }): State {
        val quota = notice.quota
        // Read once: the body, the labels and both controls branch on it, and must never disagree about the verb.
        val continues = live && nothingToResend
        val taken = if (live) takenOver else null
        val at = if (live) retryAtMs else null
        val leftMs = at?.let { it - nowMs } ?: 0
        val armed = at != null && leftMs > 0
        // "Re-sending your message…" is a promise, and false once another run has the task.
        val firing = at != null && leftMs <= 0 && taken == null
        val gaveUp = live && at == null && attempts >= maxAttempts(quota)
        val needsYou = live && !armed && !firing
        val window = quotaWindow(notice.message)
        val rearm = if (quota) EngineErrors.parseQuotaResetAt(notice.message, notice.tsMs ?: nowMs)?.takeIf { it > nowMs }
            else EngineErrors.apiErrorRetryAt(attempts, nowMs, rand)
        val canArm = live && !armed && !firing && !gaveUp && rearm != null
        // The runner's own connection broke before the provider answered (Antigravity's `request failed:`):
        // the card names the machine and its network instead of the provider's API (web parity).
        val dropped = !quota && EngineErrors.isDroppedConnectionErrorText(notice.message)
        // Antigravity's own "network issue" sentence: Google could not be reached, but unlike a dropped connection it does not
        // say nothing ran, so the card does not promise that (web parity).
        val unreachable = !quota && EngineErrors.isNetworkIssueErrorText(notice.message)
        // Antigravity exiting abnormally mid-turn or during ACP handshake (web parity).
        val exited = !quota && EngineErrors.isAntigravityExitedErrorText(notice.message)
        // Runner filesystem error while inspecting the checkout before starting (web parity).
        val checkoutInspect = !quota && EngineErrors.isCheckoutInspectErrorText(notice.message)
        val runnerLocal = dropped || unreachable || exited || checkoutInspect
        val runner = runnerName?.takeIf { it.isNotEmpty() }?.let { "“$it”" }

        val title = when { gaveUp -> "Auto-retry gave up"; quota -> window.first; dropped -> "Connection dropped"
            unreachable -> "Can’t reach Google"; exited -> "Antigravity exited unexpectedly"
            checkoutInspect -> "Couldn’t read the checkout"; else -> "Provider unavailable" }
        // Why there is no Retry, said where it would have been: the failure landed on a turn nobody sent.
        val nothingToSend = if (quota) "Nothing to re-send — the limit landed on a turn that wasn’t yours."
            else "Nothing to re-send — the failure landed on a turn that wasn’t yours."
        val body = when {
            gaveUp -> if (quota) "Tried $attempts times — the quota still reports as spent. Over to you."
                else if (dropped) "Tried $attempts times — the connection to Google still drops. Check " +
                    (runner?.let { "$it’s" } ?: "the runner’s") + " network, then retry."
                else if (unreachable) "Tried $attempts times — ${runner ?: "the runner"} still can’t reach Google. Check its network, then retry."
                else if (exited) "Tried $attempts times — Antigravity keeps exiting on ${runner ?: "the runner"}. Check its memory and disk space, then retry."
                else if (checkoutInspect) "Tried $attempts times — ${runner ?: "the runner"} still can’t read the checkout. Check its disk, then retry."
                else "Tried $attempts times — the API is still failing. Over to you."
            quota -> {
                val on = runnerName?.let { if (it.isEmpty()) "" else " on “$it”" }.orEmpty()
                // A Cursor CLI session's card names the account — or the key — rather than the engine's slug (iOS 5 ⑧, web Web 5 ④).
                val whose = cursor?.takeIf { live }?.let { "${it.account} (${CursorRuntime.CLI})" } ?: provider
                // A model's own limit is answered by switching model, so its switch starts off and saying so is noise.
                val model = EngineErrors.quotaLimitModel(notice.message) != null
                "${window.second} for $whose$on is used up." + (if (model) " Other models still have quota." else "") +
                    when { continues -> " $nothingToSend"; needsYou && !model -> " Auto-retry is off."; else -> "" }
            }
            else -> (if (dropped) "The connection from ${runner ?: "this runner"} to Google broke before the model answered — " +
                "nothing about your message caused it, and nothing ran. If this keeps happening, check that machine’s proxy or VPN."
                else if (unreachable) "${runner ?: "This runner"} couldn’t reach Google’s server — nothing about your message caused it. " +
                    "If this keeps happening, check that machine’s proxy or VPN."
                else if (exited) "Antigravity stopped on ${runner ?: "this runner"} before finishing the turn — nothing about your message caused it. " +
                    "If this keeps happening, check that machine’s memory and disk space."
                else if (checkoutInspect) "${runner ?: "This runner"} hit a filesystem error while checking the checkout before starting — " +
                    "nothing about your message caused it, and nothing ran. If this keeps happening, check that machine’s disk."
                else "The $provider API could not answer — nothing about your message caused it.") +
                when { continues -> " $nothingToSend"; needsYou -> " Auto-retry is off."; else -> "" }
        }
        val offered = live && !firing && (hasRetryText || continues) && taken == null
        return State(
            title = title, body = body, showsMessage = !quota, armed = armed, firing = firing, gaveUp = gaveUp, needsYou = needsYou,
            canArm = canArm, continues = continues,
            firingText = if (continues) "Continuing — picking up where it left off…" else "Retrying — re-sending your message…",
            countdown = if (armed) countdownText(leftMs / 1000.0) else null,
            showsResetAt = quota, showsAutoRow = armed || canArm,
            autoLabel = if (continues) (if (quota) "Continue when the quota resets" else "Continue — this usually clears")
                else (if (quota) "Auto-retry when the quota resets" else "Auto-retry — this usually clears"),
            autoDetail = when { armed -> "Runs on the server — you don't have to stay here."
                continues -> "Off — nothing will continue until you do."; else -> "Off — nothing will re-send until you do." },
            rearmAtMs = rearm,
            retryNowTitle = if (!offered) null else if (armed) (if (continues) "Continue now anyway" else "Retry now anyway")
                else (if (continues) "Continue" else "Retry now"),
            retryNowNote = if (!offered) null else if (armed) (if (quota) "The quota hasn’t reset yet — this will likely fail again."
                else if (dropped || unreachable) "The connection may still drop — this could fail again."
                else if (exited) "The runner may still be under load — this could fail again."
                else if (checkoutInspect) "The disk error may not have cleared — this could fail again."
                else "The API may still be failing — this could fail again.") else if (continues) "Sends “$continueMessage”" else null,
            quotesRetryText = live && !firing && hasRetryText && !notice.afterUserMsg && taken == null,
            takenOver = taken,
            offersOtherModel = offered && !quota && !runnerLocal,
        )
    }

    /**
     * A Cursor CLI session's quota card, in Orbit's words for the account rather than the engine's slug (the board's iOS 5 ⑧, web
     * `CursorQuotaHelp`): Cursor says only "Upgrade your plan to continue" (contract §12), so the card names whose plan that is and until
     * when, and — since a conversation that has started can't move to another account yet (D5) — where a new session could go instead.
     * [account] is the account (or key) the session ran on by its name in Orbit; [plan] its plan as Cursor names it; [resetsAt] when its
     * included usage comes back; [elsewhere] another of the runner's Cursor CLI accounts with room, by id and name.
     */
    data class CursorQuota(val account: String, val plan: String? = null, val resetsAt: String? = null, val elsewhere: Pair<String, String>? = null)

    /** What Cursor answered, out of the runner's sentence (`… Cursor said: "Upgrade your plan to continue."`). */
    fun cursorAnswer(message: String) = Regex("Cursor said: \"(.+?)\\.?\"").find(message)?.groupValues?.get(1) ?: "Upgrade your plan to continue"

    /** The card's line on Cursor's answer: "Cursor answered “Upgrade your plan to continue”: Default’s Free plan has no requests left
     * until Oct 24." — the plan and the day where the runner read them. */
    fun cursorLine(help: CursorQuota, message: String, zone: ZoneId = ZoneId.systemDefault()): String {
        val said = "Cursor answered “${cursorAnswer(message)}”"
        if (help.plan == null && help.resetsAt == null) return "$said."
        val until = help.resetsAt?.let { day(it, zone) }?.let { " until $it" }.orEmpty()
        return "$said: ${help.account}’s ${help.plan?.let { "$it plan" } ?: "plan"} has no ${if (help.plan == "Free") "requests" else "included usage"} left$until."
    }

    /** "This conversation can’t move to Team yet — " before the press that starts a new session there, and the press's words. */
    fun cursorElsewhere(label: String) = "This conversation can’t move to $label yet — " to "start a new session on $label"

    /** "Oct 24": the day a plan's usage comes back. */
    private fun day(iso: String, zone: ZoneId) = runCatching {
        DateTimeFormatter.ofPattern("MMM d", Locale.US).withZone(zone).format(Instant.parse(iso))
    }.getOrNull()

    /** The window that ran out, in the runtime's own terms, titled by its length (the runtime's "session limit" would read as a
     * limit on the Orbit session). Codex names no window and falls through. */
    fun quotaWindow(message: String): Pair<String, String> {
        // A model's own limit ("You've hit your Fable limit") leaves the account's other models running.
        EngineErrors.quotaLimitModel(message)?.let { return "$it limit reached" to "The $it quota" }
        val m = message.lowercase()
        if ("hit your session limit" in m || "hit your 5-hour limit" in m) return "5-hour limit reached" to "The 5-hour quota"
        if ("hit your weekly limit" in m) return "Weekly limit reached" to "The weekly quota"
        return "Usage limit reached" to "The quota"
    }

    /** "in 27 sec" / "in 11 min" / "in 2 hr" / "in 2 days": seconds matter, a provider-error retry is 30 seconds out. */
    fun countdownText(seconds: Double): String {
        if (seconds < 60) return "in ${maxOf(1, ceil(seconds).toInt())} sec"
        val min = ceil(seconds / 60).toInt()
        if (min < 60) return "in $min min"
        val hr = Math.round(min / 60.0).toInt()
        if (hr < 36) return "in $hr hr"
        return "in ${Math.round(hr / 24.0)} days"
    }
}
