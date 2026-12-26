package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import java.time.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/** The server's account of a runner draining for a self-update (web `QueuedRunnerUpdate`, docs/runner-update-drain-design.md). */
data class QueuedRunnerUpdate(
    val targetVersion: String? = null,
    val since: String? = null,
    val turns: List<Turn> = emptyList(),
    val stopping: Boolean = false,
) {
    data class Turn(val id: String, val title: String?)

    companion object {
        fun of(json: JsonElement?): QueuedRunnerUpdate? {
            val o = json as? JsonObject ?: return null
            fun JsonObject.str(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val turns = (o["turns"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
                .mapNotNull { t -> t.str("id")?.let { Turn(it, t.str("title")) } }
            return QueuedRunnerUpdate(
                o.str("targetVersion"),
                o.str("since"),
                turns,
                (o["stopping"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true,
            )
        }
    }
}

/** Which gate the server found holding a queued session (web `QueuedGate`). */
data class QueuedGate(
    val queuedReason: String? = null,
    val queuedActive: Int? = null,
    val queuedRunnerUpdate: QueuedRunnerUpdate? = null,
    val queuedLimit: Int? = null,
    val queuedHeldByJobs: Int? = null,
    val since: String? = null,
    val runNowAvailable: Boolean = false,
    val runNowRefusal: String? = null,
    val queuedSubagents: Int? = null,
)

internal val DirectorySession.queuedGate: QueuedGate
    get() = QueuedGate(
        queuedReason,
        queuedActive,
        QueuedRunnerUpdate.of(queuedRunnerUpdate),
        queuedLimit,
        queuedHeldByJobs,
        lastTurnAt,
        runNowAvailable == true,
        runNowRefusal,
        queuedSubagents,
    )

/** A run of the explanation: words, or a turn the reader can open (web `RunnerUpdatingPart`). */
sealed interface RunnerUpdatingPart {
    data class Words(val text: String) : RunnerUpdatingPart
    data class Session(val id: String, val title: String) : RunnerUpdatingPart
}

/**
 * A session held by its runner's self-update (queuedReason `runner_updating`).
 * Backed by shared `Settings.runnerUpdating*` catalog keys across Web, macOS/iOS, and Android
 * (`RunnerUpdatingCopyParityTest`).
 */
internal object RunnerUpdating {
    private val en = OrbitL10n(UiLanguage.EN)

    fun updatingTitle(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdatingTitle)
    val RUNNER_UPDATING_TITLE: String get() = updatingTitle()
    fun updatingTag(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdatingTag)
    val RUNNER_UPDATING_TAG: String get() = updatingTag()
    fun stoppingTitle(l10n: OrbitL10n = en) = l10n.t(Settings.runnerStoppingTitle)
    val RUNNER_STOPPING_TITLE: String get() = stoppingTitle()
    fun stoppingTag(l10n: OrbitL10n = en) = l10n.t(Settings.runnerStoppingTag)
    val RUNNER_STOPPING_TAG: String get() = stoppingTag()
    fun queued(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdatingQueued)
    val QUEUED: String get() = queued()
    val THE_RUNNER: String get() = en.t(Settings.runnerUpdatingTheRunner)
    val UNTITLED_SESSION: String get() = en.t(Settings.runnerAccountInUseUntitled)
    val SESSION_STARTS: String get() = en.t(Settings.runnerUpdatingSessionStartsRightAfter)
    val LESS_THAN_A_MINUTE: String get() = en.t(Settings.runnerUpdatingWaitingLessThanMinute)
    val AND: String get() = en.t(Settings.poolListLastSeparator)

    fun isRunnerUpdating(gate: QueuedGate?): Boolean = gate?.queuedReason == "runner_updating"

    fun isRunnerStopping(gate: QueuedGate?): Boolean = isRunnerUpdating(gate) && gate?.queuedRunnerUpdate?.stopping == true

    fun runnerUpdatingTitle(gate: QueuedGate?, l10n: OrbitL10n = en): String =
        if (isRunnerStopping(gate)) stoppingTitle(l10n) else updatingTitle(l10n)

    fun runnerUpdatingTag(gate: QueuedGate?, l10n: OrbitL10n = en): String =
        if (isRunnerStopping(gate)) stoppingTag(l10n) else updatingTag(l10n)

    private fun turnTitle(title: String?, l10n: OrbitL10n) =
        title?.trim()?.takeIf { it.isNotEmpty() } ?: l10n.t(Settings.runnerAccountInUseUntitled)

    private fun turnsFinish(count: Int, l10n: OrbitL10n) =
        l10n.t(Settings.runnerUpdatingTurnsFinish, mapOf("count" to count))

    private fun turnCount(gate: QueuedGate) = gate.queuedActive ?: gate.queuedRunnerUpdate?.turns?.size ?: 0

    private fun namedTurns(gate: QueuedGate, l10n: OrbitL10n): List<RunnerUpdatingPart> {
        val named = gate.queuedRunnerUpdate?.turns.orEmpty()
        val count = gate.queuedActive ?: named.size
        val items: MutableList<RunnerUpdatingPart> =
            named.map { RunnerUpdatingPart.Session(it.id, turnTitle(it.title, l10n)) }.toMutableList()
        if (count > named.size) {
            items += RunnerUpdatingPart.Words(l10n.t(Settings.runnerUpdatingMoreTurns, mapOf("count" to (count - named.size))))
        }
        val parts = mutableListOf<RunnerUpdatingPart>()
        items.forEachIndexed { i, item ->
            if (i > 0) {
                parts += RunnerUpdatingPart.Words(
                    l10n.t(if (i == items.size - 1) Settings.poolListLastSeparator else Settings.poolListSeparator),
                )
            }
            parts += item
        }
        return parts
    }

    fun runnerUpdatingDescription(gate: QueuedGate, machine: String?, l10n: OrbitL10n = en): List<RunnerUpdatingPart> {
        val name = machine?.trim()?.takeIf { it.isNotEmpty() }
        val who = name ?: l10n.t(Settings.runnerUpdatingTheRunner)
        val stopping = isRunnerStopping(gate)
        val version = gate.queuedRunnerUpdate?.targetVersion?.takeIf { it.isNotEmpty() }
        val lead = when {
            stopping -> l10n.t(Settings.runnerUpdatingStoppingLead, mapOf("who" to who))
            version != null -> l10n.t(Settings.runnerUpdatingToVersionLead, mapOf("who" to who, "version" to version))
            else -> l10n.t(Settings.runnerUpdatingBareLead, mapOf("who" to who))
        }
        val parts = mutableListOf<RunnerUpdatingPart>(RunnerUpdatingPart.Words(lead))
        val count = turnCount(gate)
        if (count > 0) {
            parts += RunnerUpdatingPart.Words(l10n.t(Settings.runnerUpdatingStartsNoNewWork, mapOf("turns" to turnsFinish(count, l10n))))
            parts += namedTurns(gate, l10n)
            parts += RunnerUpdatingPart.Words(l10n.t(Settings.runnerUpdatingTurnsEnd))
        }
        val tail = if (stopping) {
            l10n.t(Settings.runnerUpdatingSessionStartsOnceBack, mapOf("who" to (name ?: l10n.t(Settings.runnerUpdatingIt))))
        } else {
            l10n.t(Settings.runnerUpdatingSessionStartsRightAfter)
        }
        parts += RunnerUpdatingPart.Words(tail)
        return parts
    }

    fun runnerUpdatingMessageText(gate: QueuedGate, machine: String?, l10n: OrbitL10n = en): String {
        val who = machine?.trim()?.takeIf { it.isNotEmpty() } ?: l10n.t(Settings.runnerUpdatingTheRunner)
        val count = turnCount(gate)
        if (isRunnerStopping(gate)) {
            return if (count > 0) {
                l10n.t(Settings.runnerUpdatingMessageStopsAfterTurns, mapOf("who" to who, "turns" to turnsFinish(count, l10n)))
            } else {
                l10n.t(Settings.runnerUpdatingMessageStopsNow, mapOf("who" to who))
            }
        }
        val version = gate.queuedRunnerUpdate?.targetVersion?.takeIf { it.isNotEmpty() }
        return if (count > 0) {
            if (version != null) {
                l10n.t(
                    Settings.runnerUpdatingMessageUpdatesToAfterTurns,
                    mapOf("who" to who, "turns" to turnsFinish(count, l10n), "version" to version),
                )
            } else {
                l10n.t(Settings.runnerUpdatingMessageUpdatesAfterTurns, mapOf("who" to who, "turns" to turnsFinish(count, l10n)))
            }
        } else if (version != null) {
            l10n.t(Settings.runnerUpdatingMessageUpdatesToNow, mapOf("who" to who, "version" to version))
        } else {
            l10n.t(Settings.runnerUpdatingMessageUpdatesNow, mapOf("who" to who))
        }
    }

    fun runnerUpdatingWaited(gate: QueuedGate, now: Instant, l10n: OrbitL10n = en): String? {
        val since = gate.queuedRunnerUpdate?.since ?: return null
        val at = runCatching { Instant.parse(since) }.getOrNull() ?: return null
        if (at.isAfter(now)) return null
        val minutes = (now.toEpochMilli() - at.toEpochMilli()) / 60_000
        if (minutes < 1) return l10n.t(Settings.runnerUpdatingWaitingLessThanMinute)
        if (minutes < 60) return l10n.t(Settings.runnerUpdatingWaitingMinutes, mapOf("minutes" to minutes))
        val hours = minutes / 60
        val rest = minutes % 60
        return if (rest != 0L) {
            l10n.t(Settings.runnerUpdatingWaitingHoursMinutes, mapOf("hours" to hours, "minutes" to rest))
        } else {
            l10n.t(Settings.runnerUpdatingWaitingHours, mapOf("hours" to hours))
        }
    }

    fun runnerUpdatingPlain(parts: List<RunnerUpdatingPart>): String = parts.joinToString("") {
        when (it) {
            is RunnerUpdatingPart.Words -> it.text
            is RunnerUpdatingPart.Session -> it.title
        }
    }
}
