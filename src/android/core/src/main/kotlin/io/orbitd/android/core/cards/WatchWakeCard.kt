package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject

/**
 * A turn a watch queued into its observer, as the conversation draws it (A08-14; OrbitKit `WatchWakeCard`, web `WatchWakeCard.tsx`):
 * one line in the agent's stream in the grammar a background job's news uses — the watch's eye (a red mark when a target it saw
 * failed), what happened, which target moved, how it came out, when, and "Details" — and folded under it why the watch fired, every
 * target that moved, who queued the turn, the way to the watch, and what the agent received. The source is [watchWake]'s projection
 * of the server's message. No anchor for the sticky bar: it is a line inside an answer, not the head of one.
 */
object WatchWakeCard {
    private val EN = OrbitL10n(UiLanguage.EN)

    /** How many changed targets the line names before "+N more". */
    const val shownChanges = 5
    /** The keys the line and its fold draw (web `WatchWakeCard.tsx`). */
    const val detailsKey = Sessions.transcriptDetails
    const val undeliveredKey = Sessions.messageUndelivered
    const val rawSummaryKey = Projects.watchWakeReceived
    val details: String get() = EN.t(detailsKey)
    val undelivered: String get() = EN.t(undeliveredKey)
    val rawSummary: String get() = EN.t(rawSummaryKey)

    /** The title of each way a wake comes, by the watch's state (web TITLE). */
    val titles: Map<String, String> = mapOf("MATCHED" to Projects.watchWakeTriggered, "EXPIRED" to Projects.watchWakeExpired,
        "REVOKED" to Projects.watchWakeRevoked, "UNRESOLVABLE" to Projects.watchWakeUnresolvable)
    /** Why each of the three ends queued the turn (web WHY). */
    val whys: Map<String, String> = mapOf("EXPIRED" to Projects.watchWakeWhyExpired, "REVOKED" to Projects.watchWakeWhyRevoked,
        "UNRESOLVABLE" to Projects.watchWakeWhyUnresolvable)
    /** A target's status as the wake says it (web STATUS); any other status is shown as it came. */
    val statuses: Map<String, String> = mapOf("DONE" to Projects.watchWakeStatusDone, "FAILED" to Projects.watchWakeStatusFailed,
        "CANCELLED" to Projects.watchWakeStatusCancelled, "SUCCEEDED" to Projects.watchWakeStatusSucceeded,
        "ENDED" to Projects.watchWakeStatusEnded, "INTERRUPTED" to Projects.watchWakeStatusInterrupted,
        "AWAITING_INPUT" to Projects.watchWakeStatusAwaitingInput, "RUNNING" to Projects.watchWakeStatusRunning,
        "QUEUED" to Projects.watchWakeStatusQueued, "IN_PROGRESS" to Projects.watchWakeStatusInProgress, "OPEN" to Projects.watchWakeStatusOpen)
    /** A leaf a Match's reason names, as what its targets did (web LEAF_COPY[leaf].met). */
    val leafMet: Map<String, String> = mapOf(
        "SESSION_TURN_SETTLED" to Projects.watchLeafSessionTurnSettledMet, "SESSION_RUN_TERMINAL" to Projects.watchLeafSessionRunTerminalMet,
        "SESSION_LIFECYCLE_TERMINAL" to Projects.watchLeafSessionLifecycleTerminalMet,
        "SESSION_NEEDS_ATTENTION" to Projects.watchLeafSessionNeedsAttentionMet, "TASK_TERMINAL" to Projects.watchLeafTaskTerminalMet,
        "TASK_DONE" to Projects.watchLeafTaskDoneMet, "TASK_FAILED" to Projects.watchLeafTaskFailedMet,
        "TASK_PROGRESS_AT_LEAST" to Projects.watchLeafTaskProgressAtLeastMet, "TASK_NO_PROGRESS_FOR" to Projects.watchLeafTaskNoProgressForMet,
        "SESSION_JOB_NO_OUTPUT_FOR" to Projects.watchLeafSessionJobNoOutputForMet, "SESSION_QUIESCENT" to Projects.watchLeafSessionQuiescentMet,
        "LANDING_HOLD_FREE" to Projects.watchLeafLandingHoldFreeMet,
    )

    fun targets(wake: JsonObject): List<JsonObject> = wake.objects("changedTargets").filter { it.text("kind") != null && it.text("id") != null }

    fun title(state: String?, l10n: OrbitL10n = EN): String = l10n.t(titles[state] ?: Projects.watchWakeUnresolvable)

    /** Why the watch queued this turn: a Match's reason in words, and for each of the three ends the sentence saying it will not
     * wake this session again. */
    fun why(wake: JsonObject, l10n: OrbitL10n = EN): String = when (val state = wake.text("state")) {
        "MATCHED" -> wake.text("reason")?.takeIf { it.isNotEmpty() }?.let { describeReason(it, l10n) } ?: l10n.t(Projects.watchWakeWhyHeld)
        else -> l10n.t(whys[state] ?: Projects.watchWakeWhyUnresolvable)
    }

    /** A Match's `ALL TASK_DONE 2/2` in words: "2 of 2 done · 1 of 7 failed"; a reason in any other shape is returned as it is. */
    fun describeReason(reason: String, l10n: OrbitL10n = EN): String {
        val parts = mutableListOf<String>()
        for (match in Regex("\\b(?:ALL|ANY) ([A-Z_]+) (\\d+)/(\\d+)").findAll(reason)) {
            val met = leafMet[match.groupValues[1]] ?: return reason
            parts += l10n.t(Projects.watchReasonPart, mapOf("held" to match.groupValues[2], "total" to match.groupValues[3], "met" to l10n.t(met)))
        }
        return if (parts.isEmpty()) reason else parts.joinToString(" · ")
    }

    private fun noun(target: JsonObject, l10n: OrbitL10n) = if (target.text("kind") == "LANDING_HOLD") l10n.t(Projects.watchNounLandingHold, mapOf("count" to 1))
        else l10n.t(if (target.text("kind") == "SESSION") Sessions.listSession else Sessions.ownerRequestTask)

    /** The status its evaluation read, when the payload carries one: the wire's word, which [statusWord] says. */
    fun status(target: JsonObject): String? = target.obj("observed")?.text("status")?.takeIf { it.isNotEmpty() }

    /** "DONE" as the reader's language says it; a status this build does not know as it came. */
    fun statusWord(status: String, l10n: OrbitL10n = EN): String = statuses[status]?.let { l10n.t(it) } ?: status

    /** One changed target's row: "Task Land the redirect fix is now DONE", by its name, or the last eight of its id where this client
     * holds none — the first eight of a UUIDv7 are its creation time. */
    fun changedLine(target: JsonObject, name: String? = null, l10n: OrbitL10n = EN): String {
        val shown = name?.takeIf { it.isNotEmpty() } ?: target.text("id").orEmpty().takeLast(8)
        return status(target)?.let { "${noun(target, l10n)} $shown ${l10n.t(Projects.watchWakeIsNow, mapOf("status" to statusWord(it, l10n)))}" }
            ?: "${noun(target, l10n)} $shown"
    }

    /** The targets the fold names, and how many it leaves to "+N more". */
    fun changes(wake: JsonObject): Pair<List<JsonObject>, Int> = targets(wake).let { it.take(shownChanges) to maxOf(0, it.size - shownChanges) }

    /** A target the line draws in its error tone: one the watch saw fail. */
    fun targetFailed(target: JsonObject) = status(target) == "FAILED"

    /** Whether the line takes the error tone: a target the watch saw fail. A watch that ran out or lost its targets is no failure. */
    fun isFailed(wake: JsonObject) = targets(wake).any(::targetFailed)

    /** What the line names after its title: the one target that moved, by its name or its kind and short id, or how many moved in
     * the noun the Watching strip counts in; null when none did. */
    fun lineName(wake: JsonObject, name: String? = null, l10n: OrbitL10n = EN): String? {
        val changed = targets(wake)
        if (changed.size == 1) return name?.takeIf { it.isNotEmpty() }
            ?: "${noun(changed.single(), l10n)} ${changed.single().text("id").orEmpty().takeLast(8)}"
        if (changed.isEmpty()) return null
        val kinds = changed.map { it.text("kind") }.toSet()
        val counted = if (kinds.size != 1) Projects.watchNounTarget else if ("LANDING_HOLD" in kinds) Projects.watchNounLandingHold else if ("TASK" in kinds) Projects.watchNounTask else Projects.watchNounSession
        return l10n.t(Projects.watchTargetCount, mapOf("count" to changed.size.toString(), "noun" to l10n.t(counted, mapOf("count" to changed.size))))
    }

    /** The word the line closes on: the one target's status, or how many of several failed. */
    fun lineStatus(wake: JsonObject, l10n: OrbitL10n = EN): String? {
        val changed = targets(wake)
        if (changed.size == 1) status(changed.single())?.let { return statusWord(it, l10n) }
        val failed = changed.filter(::targetFailed)
        return if (failed.isEmpty()) null else l10n.t(Projects.watchReasonPart, mapOf("held" to failed.size.toString(),
            "total" to changed.size.toString(), "met" to l10n.t(Projects.watchLeafTaskFailedMet)))
    }

    /** The failures that stay out of the fold where several targets moved — a lone one is the line itself. */
    fun failures(wake: JsonObject): Pair<List<JsonObject>, Int> {
        val changed = targets(wake)
        if (changed.size <= 1) return emptyList<JsonObject>() to 0
        val failed = changed.filter(::targetFailed)
        return failed.take(shownChanges) to maxOf(0, failed.size - shownChanges)
    }

    /** "+2 more". */
    fun moreTargets(hidden: Int, l10n: OrbitL10n = EN) = l10n.t(Common.moreCount, mapOf("count" to hidden.toString()))

    /** "Queued by a watch, not typed by you · generation 1" — who queued the turn, said in the fold. */
    fun meta(wake: JsonObject, l10n: OrbitL10n = EN): String = l10n.t(Projects.watchWakeQueuedBy) +
        (wake.number("generation")?.let { " · " + l10n.t(Projects.watchWakeGeneration, mapOf("number" to it.toString())) } ?: "")
}

/**
 * A wake still waiting behind the running turn: the same line, dashed, with the queue's own line under it. Withdrawing it is not
 * Cancel — nobody typed these words, so nothing folds back into the composer, and the server dead-letters the watch's delivery — so
 * it asks first, and [consequence] is what the asking says. The words are catalog keys (the console's own).
 */
object WatchWakeQueue {
    const val status = Sessions.trayQueued
    const val withdraw = Sessions.consoleWithdrawWake
    const val consequence = Sessions.consoleWithdrawWakeDetail
    const val confirmTitle = Sessions.consoleWithdrawWakeTitle
    const val keep = Sessions.consoleKeepQueued
}
