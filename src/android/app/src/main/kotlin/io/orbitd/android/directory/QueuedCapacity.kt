package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import java.time.Instant
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** A turn running over its runner's limit, as `GET /sessions` says it (web `RunningOverLimit`). */
data class RunningOverLimit(val active: Int, val limit: Int, val runnerName: String? = null) {
    companion object {
        /** Read leniently, as [QueuedRunnerUpdate.of]: a shape this build cannot read is no tag. */
        fun of(json: JsonElement?): RunningOverLimit? {
            val o = json as? JsonObject ?: return null
            fun int(key: String) = (o[key] as? JsonPrimitive)?.intOrNull
            return RunningOverLimit(int("active") ?: return null, int("limit") ?: return null,
                (o["runnerName"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull)
        }
    }
}

/**
 * A session queued behind a full runner, run or batch (queuedReason `runner_at_capacity`, `tree_at_capacity`, `batch_at_capacity`;
 * docs/mocks/queued-card-runner-full, approved as recommended): the list's and header's word, the foot-row tag `Queued · runner full` on
 * each turn still waiting for its own turn, drawn where `Queued · runner updating` is, and the popover that counts how the slots are
 * taken. A runner counts a session against its maxConcurrent while it runs a turn OR while a background job of its own still runs, so it
 * can be full with fewer turns than slots: the server reports those slots apart as `queuedHeldByJobs`. Every word is one of web
 * `queuedCapacity.ts`'s keys (OrbitKit `QueuedCapacity`), held to that source by QueuedCapacityTest.
 */
internal object QueuedCapacity {
    private val en = OrbitL10n(UiLanguage.EN)
    val REASONS = setOf("runner_at_capacity", "tree_at_capacity", "batch_at_capacity")
    /** The session list's line for any of the three (board session-row-runner-full, the owner's pick C; web `CAPACITY_HELD_LINE`). The
     * row's own time already counts the wait, so the line adds no clock. */
    val CAPACITY_HELD_LINE: String = en.t(Sessions.subagentWaitingForSlot)

    /**
     * The line under Run now (web `runNowNote`): the server's refusal sentence where it cannot press, else what pressing does. Null,
     * which draws no button either, on a gate no slot holds and from a server that does not offer Run now. [runnerActive] and
     * [runnerLimit] are the runner's own slots, which a full run or batch counts from.
     */
    fun runNowNote(gate: QueuedGate, machine: String?, runnerActive: Int? = null, runnerLimit: Int? = null, l10n: OrbitL10n = en): String? {
        if (!isCapacityHeld(gate)) return null
        gate.runNowRefusal?.takeIf { it.isNotEmpty() }?.let { return it }
        if (!gate.runNowAvailable) return null
        val runnerFull = gate.queuedReason == "runner_at_capacity"
        val active = if (runnerFull) gate.queuedActive ?: runnerActive else runnerActive
        val limit = if (runnerFull) gate.queuedLimit ?: runnerLimit else runnerLimit
        if (active == null || limit == null) return l10n.t(Sessions.transcriptCapacityStartsNow)
        val said = mapOf("ordinal" to ordinal(active + 1, l10n), "limit" to limit)
        val m = machine?.trim()?.takeIf { it.isNotEmpty() } ?: return l10n.t(Sessions.transcriptCapacityStartsAs, said)
        return l10n.t(Sessions.transcriptCapacityStartsAsOn, said + ("machine" to m))
    }

    /** `17th` in English; the bare number where a language writes the ordinal into its sentence. */
    private fun ordinal(n: Int, l10n: OrbitL10n): String {
        val key = if (n % 100 in 11..13) Sessions.transcriptOrdinalTh else when (n % 10) {
            1 -> Sessions.transcriptOrdinalSt
            2 -> Sessions.transcriptOrdinalNd
            3 -> Sessions.transcriptOrdinalRd
            else -> Sessions.transcriptOrdinalTh
        }
        return l10n.t(key, mapOf("count" to n))
    }

    /** The amber tag on a turn running over its runner's limit (web `runningOverLimitTag`). */
    fun overLimitTag(overflow: RunningOverLimit, l10n: OrbitL10n = en): String =
        l10n.t(Sessions.transcriptCapacityOverLimit, mapOf("active" to overflow.active, "limit" to overflow.limit))

    /** What the tag says when pressed (web `runningOverLimitHint`). */
    fun overLimitHint(overflow: RunningOverLimit, l10n: OrbitL10n = en): String {
        val runner = overflow.runnerName?.trim()?.takeIf { it.isNotEmpty() } ?: return l10n.t(Sessions.transcriptCapacityStartedOver)
        return l10n.t(Sessions.transcriptCapacityStartedOverOn, mapOf("runner" to runner))
    }

    /** Whether a full runner, run or batch holds this queued session (web `isCapacityHeld`). */
    fun isCapacityHeld(gate: QueuedGate?): Boolean = gate?.queuedReason in REASONS

    /** `Runner full`, `Run full` or `Batch full` (web `capacityHeldTitle`). */
    fun title(gate: QueuedGate, l10n: OrbitL10n = en): String = l10n.t(when (gate.queuedReason) {
        "tree_at_capacity" -> Sessions.transcriptCapacityRunFull
        "batch_at_capacity" -> Sessions.transcriptCapacityBatchFull
        else -> Sessions.transcriptCapacityRunnerFull
    })

    /** The foot-row tag's words: `runner full`, `run full` or `batch full` (web `capacityHeldTag`). */
    fun tag(gate: QueuedGate, l10n: OrbitL10n = en): String = l10n.t(when (gate.queuedReason) {
        "tree_at_capacity" -> Sessions.transcriptCapacityRunFullTag
        "batch_at_capacity" -> Sessions.transcriptCapacityBatchFullTag
        else -> Sessions.transcriptCapacityRunnerFullTag
    })

    private fun counted(gate: QueuedGate): String {
        val active = gate.queuedActive ?: return ""
        val limit = gate.queuedLimit ?: return ""
        return " ($active/$limit)"
    }

    /** What the tag opens (board ③ and ⑤; web `capacityHeldMessageText`); the list row's tooltip and a scheduled run still say it. */
    fun messageText(gate: QueuedGate, machine: String?, l10n: OrbitL10n = en): String =
        sentence(words(gate, machine, l10n), Sessions.transcriptCapacityMessageSent, l10n)

    private class Words(val headline: String, val split: String?, val whenSent: String)

    /** Why it waits, then [then]: what happens when a slot frees (web `capacityHeldSentence`). */
    private fun sentence(w: Words, then: String, l10n: OrbitL10n): String {
        val said = mapOf("headline" to w.headline, "then" to l10n.t(then, mapOf("when" to w.whenSent)))
        val split = w.split ?: return l10n.t(Sessions.transcriptCapacitySentence, said)
        return l10n.t(Sessions.transcriptCapacitySentenceSplit, said + ("split" to split))
    }

    /** The sentence's three parts, which the popover lays out apart (web `capacityHeldWords`). */
    private fun words(gate: QueuedGate, machine: String?, l10n: OrbitL10n): Words {
        if (gate.queuedReason == "tree_at_capacity" || gate.queuedReason == "batch_at_capacity") {
            val key = if (gate.queuedReason == "tree_at_capacity") Sessions.transcriptCapacityRunSlots else Sessions.transcriptCapacityBatchMax
            return Words(l10n.t(key, mapOf("counts" to counted(gate))), null, l10n.t(Sessions.transcriptCapacityWhenSessionFinishes))
        }
        val who = machine?.trim()?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.transcriptCapacityTheRunner)
        val active = gate.queuedActive
        val limit = gate.queuedLimit
        if (active == null || limit == null) {
            return Words(l10n.t(Sessions.transcriptCapacityAllSlots, mapOf("who" to who)), null, l10n.t(Sessions.transcriptCapacityWhenFrees))
        }
        val runningOf = l10n.t(Sessions.transcriptCapacityRunningOf, mapOf("who" to who, "active" to active, "limit" to limit))
        val held = gate.queuedHeldByJobs ?: 0
        if (held > 0) {
            // Over the limit after a Run now the slots are no longer all there is to count (docs/mocks/queued-run-now ③).
            val headline = if (active > limit) runningOf else l10n.t(Sessions.transcriptCapacityAllSlotsOf, mapOf("who" to who, "limit" to limit))
            return Words(headline, l10n.t(Sessions.transcriptCapacitySplit, mapOf("turns" to maxOf(0, active - held), "held" to held)),
                l10n.t(Sessions.transcriptCapacityWhenFrees))
        }
        return Words(runningOf, null, l10n.t(Sessions.transcriptCapacityWhenFinishes))
    }

    /** The slots a full gate counts, as the popover's meter draws them (web `SlotMeter`). */
    data class SlotMeter(val turns: Int, val jobs: Int, val limit: Int)

    /** The popover as the owner picked it (docs/mocks/runner-full-popover ④; web `capacityHeldPop`). */
    data class Pop(val headline: String, val meter: SlotMeter?, val legend: List<String>, val whenSent: String)

    fun pop(gate: QueuedGate, machine: String?, l10n: OrbitL10n = en): Pop {
        val active = gate.queuedActive
        val limit = gate.queuedLimit
        val held = if (active != null && limit != null && gate.queuedReason == "runner_at_capacity") minOf(gate.queuedHeldByJobs ?: 0, active) else 0
        val queuedAgents = if (gate.queuedReason == "runner_at_capacity") maxOf(0, gate.queuedSubagents ?: 0) else 0
        val meter = if (active != null && limit != null && limit > 0) SlotMeter(active - held, held, limit) else null
        val legend = buildList {
            if (meter != null && held > 0) {
                add(l10n.t(Sessions.transcriptCapacityRunningTurn, mapOf("count" to meter.turns)))
                add(l10n.t(Sessions.exchangeKindJob, mapOf("count" to held)))
            }
            if (queuedAgents > 0) {
                add(l10n.t(Sessions.transcriptCapacityAgentsAhead, mapOf("count" to queuedAgents)))
            }
        }
        val w = words(gate, machine, l10n)
        return Pop(w.headline, meter, legend, l10n.t(Sessions.transcriptCapacitySent, mapOf("when" to w.whenSent)))
    }

    /** The same gate's sentence, said of a scheduled run waiting for its first turn. */
    fun runText(gate: QueuedGate, machine: String?, l10n: OrbitL10n = en): String =
        sentence(words(gate, machine, l10n), Sessions.transcriptCapacityRunStarts, l10n)

    /** `Waiting 15 min`, from when the session went PENDING; null with no clock to read (web `capacityHeldWaited`). */
    fun waited(gate: QueuedGate, now: Instant, l10n: OrbitL10n = en): String? {
        val since = gate.since ?: return null
        val at = runCatching { Instant.parse(since) }.getOrNull() ?: return null
        if (at.isAfter(now)) return null
        val minutes = (now.toEpochMilli() - at.toEpochMilli()) / 60_000
        if (minutes < 1) return l10n.t(Settings.runnerUpdatingWaitingLessThanMinute)
        if (minutes < 60) return l10n.t(Settings.runnerUpdatingWaitingMinutes, mapOf("minutes" to minutes))
        val hours = minutes / 60
        val rest = minutes % 60
        return if (rest == 0L) l10n.t(Settings.runnerUpdatingWaitingHours, mapOf("hours" to hours))
            else l10n.t(Settings.runnerUpdatingWaitingHoursMinutes, mapOf("hours" to hours, "minutes" to rest))
    }
}
