package io.orbitd.android.watch

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.SessionDisplayState
import io.orbitd.android.directory.SessionMark
import io.orbitd.android.directory.localizedWord
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeParseException

/** Contract §3's watch state machine as a client acts on it (OrbitKit `WatchStateMachine`): which states are
 * terminal, which moves are legal, and so which controls a watch offers. */
internal object WatchStateMachine {
    val terminal = setOf(WatchState.MATCHED, WatchState.EXPIRED, WatchState.CANCELLED, WatchState.REVOKED, WatchState.UNRESOLVABLE)

    /** Every legal move, in the contract's order. */
    val transitions: List<Pair<WatchState, WatchState>> = listOf(
        WatchState.ACTIVE to WatchState.PAUSED,
        WatchState.PAUSED to WatchState.ACTIVE,
        WatchState.ACTIVE to WatchState.MATCHED,
        WatchState.ACTIVE to WatchState.EXPIRED,
        WatchState.PAUSED to WatchState.EXPIRED,
        WatchState.ACTIVE to WatchState.CANCELLED,
        WatchState.PAUSED to WatchState.CANCELLED,
        WatchState.ACTIVE to WatchState.REVOKED,
        WatchState.ACTIVE to WatchState.UNRESOLVABLE,
    )

    fun canTransition(from: WatchState, to: WatchState) = transitions.any { it.first == from && it.second == to }

    /** Still watching, so still pausable, resumable and stoppable — the server's `LIVE_STATES`. */
    fun isLive(state: WatchState) = state == WatchState.ACTIVE || state == WatchState.PAUSED
}

/** OrbitKit `RelativeTime`, the parts the watch pages read: ISO-8601 instants and the transcript's "4m ago". */
internal object WatchTime {
    fun parse(iso: String?): Instant? {
        if (iso.isNullOrEmpty()) return null
        return try { OffsetDateTime.parse(iso).toInstant() } catch (_: DateTimeParseException) {
            try { Instant.parse(iso) } catch (_: DateTimeParseException) { null }
        }
    }

    fun seconds(from: Instant, to: Instant): Double = (to.toEpochMilli() - from.toEpochMilli()) / 1000.0

    /** "just now", "5m ago", "3h ago", "2d ago", "1w ago"; older than about four weeks the day, `M/d`. */
    fun format(iso: String?, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String? {
        val date = parse(iso) ?: return null
        val diff = seconds(date, now)
        val min = 60.0; val hour = 3_600.0; val day = 86_400.0; val week = 604_800.0
        return when {
            diff < min -> "just now"
            diff < hour -> "${(diff / min).toInt()}m ago"
            diff < day -> "${(diff / hour).toInt()}h ago"
            diff < week -> "${(diff / day).toInt()}d ago"
            diff < 4 * week -> "${(diff / week).toInt()}w ago"
            else -> date.atZone(zone).let { "${it.monthValue}/${it.dayOfMonth}" }
        }
    }
}

/** A task's pill as the task list draws it (OrbitKit `TaskPill`). */
internal data class WatchTaskPill(val kind: Kind, val label: String) {
    enum class Kind { RUNNING, QUEUED, DONE, IN_PROGRESS, OPEN, FAILED, CANCELLED }

    companion object {
        /** A run going or queued outranks the lifecycle (`TaskListLogic.overlayPill`). */
        fun overlay(running: Boolean, queued: Boolean, l10n: OrbitL10n = WATCH_EN): WatchTaskPill? = when {
            running -> WatchTaskPill(Kind.RUNNING, l10n.t(Common.running))
            queued -> WatchTaskPill(Kind.QUEUED, l10n.t(Sessions.displayQueued))
            else -> null
        }

        /** The lifecycle pill in the browser's words; a status neither knows is drawn under its own name
         * (`ReferencedTaskNote.pill(status:)`). */
        fun of(status: String, l10n: OrbitL10n = WATCH_EN): WatchTaskPill = when (status) {
            "DONE" -> WatchTaskPill(Kind.DONE, l10n.t(Common.statusDone))
            "IN_PROGRESS" -> WatchTaskPill(Kind.IN_PROGRESS, l10n.t(Common.statusInProgress))
            "OPEN" -> WatchTaskPill(Kind.OPEN, l10n.t(Common.statusOpen))
            "FAILED" -> WatchTaskPill(Kind.FAILED, l10n.t(Common.statusFailed))
            "CANCELLED" -> WatchTaskPill(Kind.CANCELLED, l10n.t(Common.statusCancelled))
            else -> WatchTaskPill(Kind.OPEN, status)
        }
    }
}

/** A session's glyph for its run state, as its header draws it (OrbitKit `SessionStatusGlyph.make(runState:)` with
 * nothing else known about the session). `symbol` is the SF Symbol iOS draws; null is the working spinner. */
internal data class WatchSessionGlyph(val symbol: String?, val tone: Tone, val label: String) {
    enum class Tone { BRAND, SUCCESS, WARNING, ERROR, NEUTRAL }

    companion object {
        fun of(runState: String, l10n: OrbitL10n = WATCH_EN): WatchSessionGlyph = when (runState) {
            "QUEUED" -> WatchSessionGlyph("clock", Tone.NEUTRAL, l10n.t(Sessions.displayQueued))
            "RUNNING" -> WatchSessionGlyph(null, Tone.BRAND, l10n.t(Sessions.displayRunning))
            "AWAITING_INPUT" -> WatchSessionGlyph("message", Tone.NEUTRAL, l10n.t(Sessions.lineWaitingForReply))
            "SUCCEEDED" -> WatchSessionGlyph("checkmark.circle.fill", Tone.SUCCESS, l10n.t(Sessions.displayFinished))
            "FAILED" -> WatchSessionGlyph("xmark.circle.fill", Tone.ERROR, l10n.t(Sessions.displayFailed))
            "INTERRUPTED" -> WatchSessionGlyph("minus.circle", Tone.NEUTRAL, l10n.t(Sessions.displayInterrupted))
            // ENDED, and a run state this build doesn't know: the safe terminal glyph.
            else -> WatchSessionGlyph("checkmark.circle", Tone.NEUTRAL, l10n.t(Sessions.displayEnded))
        }

        /** A session's state as its own row draws it (OrbitKit `SessionDisplayState.glyph`). */
        fun of(state: SessionDisplayState, l10n: OrbitL10n = WATCH_EN): WatchSessionGlyph = when (state.icon) {
            SessionDisplayState.Icon.SPINNER -> WatchSessionGlyph(null, Tone.BRAND, state.localizedWord(l10n))
            SessionDisplayState.Icon.CLOCK -> WatchSessionGlyph("clock", Tone.NEUTRAL, state.localizedWord(l10n))
            SessionDisplayState.Icon.MESSAGE -> WatchSessionGlyph("message", Tone.NEUTRAL, state.localizedWord(l10n))
        }

        /** A session's mark in its own colour, under OrbitKit's symbol for it (`SessionMark.symbol`). */
        fun of(mark: SessionMark, l10n: OrbitL10n = WATCH_EN): WatchSessionGlyph = WatchSessionGlyph(
            when (mark) {
                SessionMark.NEEDS_YOU, SessionMark.SIGN_IN_NEEDED, SessionMark.ACCOUNT_NEEDS_ACTION, SessionMark.SETUP_NEEDED,
                SessionMark.MESSAGE_REFUSED -> "hand.raised.fill"
                SessionMark.FAILED, SessionMark.ORBIT_ERROR, SessionMark.CHECK_FAILED -> "xmark"
                SessionMark.RETRYING -> "arrow.clockwise"
                SessionMark.ON_HOLD -> "pause"
                SessionMark.ACCOUNT_PAUSED -> "person.crop.circle.badge.clock"
                SessionMark.RUNNER_UNREACHABLE -> "wifi.slash"
                SessionMark.LIMIT_REACHED, SessionMark.PROVIDER_UNAVAILABLE, SessionMark.WAITING_FOR_PREREQUISITE -> "clock"
            },
            when (mark.tone) {
                SessionMark.Tone.AMBER -> Tone.WARNING
                SessionMark.Tone.RED -> Tone.ERROR
                SessionMark.Tone.GREY -> Tone.NEUTRAL
            },
            mark.localizedWord(l10n),
        )
    }
}

/** Tasks created here's sentence (OrbitKit `SessionCreatedTasksCopy`), which the strip's folded line borrows. */
internal object WatchCountCopy {
    const val SEPARATOR = " · "

    /** One part of the sentence. A failed count is the one part drawn in red. */
    data class Part(val text: String, val failed: Boolean)

    /** `N running`, `N failed` and `done/total done`: a zero running or failed is left out. */
    fun parts(running: Int, failed: Int, done: Int, total: Int, l10n: OrbitL10n = WATCH_EN): List<Part> = buildList {
        if (running > 0) add(Part(l10n.t(Sessions.displayCountRunning, mapOf("count" to running.toString())), false))
        if (failed > 0) add(Part(l10n.t(Sessions.displayCountFailed, mapOf("count" to failed.toString())), true))
        add(Part(l10n.t(Sessions.transcriptTasksDone, mapOf("done" to done.toString(), "total" to total.toString())), false))
    }
}

/** The English the watch words default to, as the shared contract and its fixtures read them. */
internal val WATCH_EN = OrbitL10n(UiLanguage.EN)
