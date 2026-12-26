package io.orbitd.android.core.schedule

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.time.Instant

enum class ScheduleRunStatusKind { DIDNT_RUN, QUEUED_FULL, STARTED_ON }

/** The three states and their words, as in the web schedule run card. Every wording function takes the reader's [OrbitL10n]. */
object ScheduleRunStatusDisplay {
    private val gaveUpStates = setOf("MISSED", "CANCELLED", "SKIPPED")
    private val EN = OrbitL10n(UiLanguage.EN)

    fun kind(run: ScheduleRunView, status: ScheduleRunSessionStatus?): ScheduleRunStatusKind? {
        val mine = status?.currentTry ?: return null
        if (mine.reachedEngine) return null
        if (status.gaveUpAt != null && run.state in gaveUpStates) return ScheduleRunStatusKind.DIDNT_RUN
        if (status.queue != null && run.state == "RUNNING") return ScheduleRunStatusKind.QUEUED_FULL
        val later = status.tries.getOrNull(runTryIndex(run, status))
        return ScheduleRunStatusKind.STARTED_ON.takeIf { later?.reachedEngine == true }
    }

    private fun runTryIndex(run: ScheduleRunView, status: ScheduleRunSessionStatus): Int {
        val id = run.sessionId?.let(::scheduleIdKey) ?: return -1
        return status.tries.indexOfFirst { scheduleIdKey(it.sessionId) == id }
    }

    fun strip(run: ScheduleRunView, accessLevel: String, zone: String, l10n: OrbitL10n = EN): String =
        l10n.t(ScheduleRunStatusCopy.strip, mapOf("planned" to clock(run.plannedAt, zone),
            "access" to ScheduleDisplay.accessCopy(accessLevel, l10n).label))

    data class Text(val title: String, val body: String, val times: List<String> = emptyList(),
        val gaveUp: String? = null, val next: String? = null)

    fun didntRun(run: ScheduleRunView, status: ScheduleRunSessionStatus, runner: String, now: Instant, zone: String,
                 l10n: OrbitL10n = EN): Text {
        val copy = ScheduleRunStatusCopy.DidntRun
        val tries = status.tries.size
        val reason = when (run.failureReason) {
            "RUNNER_FULL" -> copy.full
            "CANCELLED_BY_OWNER" -> copy.cancelled
            "QUOTA" -> copy.quota
            "ENGINE_CRASHED_BEFORE_START" -> if (tries > 1) copy.engineFailed else copy.engineFailedOnce
            else -> if (tries > 1) copy.notPickedUp else copy.notPickedUpOnce
        }
        val next = status.nextDueAt?.let(ScheduleDisplay::parse)?.let { at ->
            l10n.t(copy.nextRun, mapOf("when" to ScheduleDisplay.lowerDay(ScheduleDisplay.whenText(at, now, zone, l10n), l10n)))
        }
        val body = l10n.t(ScheduleCopy.sentences, mapOf("first" to l10n.t(reason, mapOf("runner" to runner, "tries" to tries.toString())),
            "second" to l10n.t(copy.nothingChanged)))
        return Text(l10n.t(copy.title), body,
            times = status.tries.map { clock(it.startedAt, zone) },
            gaveUp = status.gaveUpAt?.let { l10n.t(copy.gaveUp, mapOf("time" to clock(it, zone))) },
            next = next)
    }

    fun queued(tag: String, body: String, waited: String?, deadline: String, now: Instant, zone: String, l10n: OrbitL10n = EN): Text {
        val copy = ScheduleRunStatusCopy.Queued
        val at = ScheduleDisplay.parse(deadline)
        val whenText = at?.let {
            val time = ScheduleDisplay.localParts(it, zone).time
            val offset = ScheduleDisplay.localParts(it, zone).dayNumber - ScheduleDisplay.localParts(now, zone).dayNumber
            if (offset == 0) time
            else l10n.t(copy.deadline, mapOf("time" to time, "day" to ScheduleDisplay.lowerDay(ScheduleDisplay.dayText(it, now, zone, l10n), l10n)))
        }
        return Text(l10n.t(copy.title, mapOf("tag" to tag)), body, next = whenText?.let {
            if (waited == null) l10n.t(copy.givesUp, mapOf("deadline" to it)) else l10n.t(copy.waited, mapOf("waited" to waited, "deadline" to it))
        })
    }

    fun startedOn(run: ScheduleRunView, status: ScheduleRunSessionStatus, engine: String, runner: String, zone: String,
                  l10n: OrbitL10n = EN): Text? {
        val mine = status.currentTry ?: return null
        val index = runTryIndex(run, status)
        val started = status.tries.getOrNull(index) ?: return null
        val copy = ScheduleRunStatusCopy.StartedOn
        val why = if (mine.claimed) l10n.t(copy.engineExited, mapOf("engine" to engine))
            else l10n.t(copy.notPickedUp, mapOf("runner" to runner))
        val values = mapOf("try" to (index + 1).toString(), "why" to why, "time" to clock(started.startedAt, zone))
        return Text(l10n.t(copy.title, values), l10n.t(copy.body, values))
    }

    private fun clock(value: String, zone: String): String =
        ScheduleDisplay.parse(value)?.let { ScheduleDisplay.localParts(it, zone).time }.orEmpty()
}
