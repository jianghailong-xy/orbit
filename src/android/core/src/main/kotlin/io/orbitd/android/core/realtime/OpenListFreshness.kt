package io.orbitd.android.core.realtime

/**
 * Whether the Open list on screen is known to be the server's, for the one line under the phone
 * session list's workspace name (iOS `OrbitKit.OpenListFreshness`, docs/mocks/ios-launch-updating).
 *
 * A *round* starts when the list in hand may be stale — a cold launch drew the previous run's
 * rows, or the app came back from the background — and ends at the first Open read that started
 * after it. What the line says against the round's age:
 *
 *  - under 0.4 s: nothing, so a quick read never flashes;
 *  - from 0.4 s: [Status.UPDATING]; from 4 s: [Status.CONNECTING];
 *  - from 15 s, or once a read in the round fails: [Status.OFFLINE], until a read gets through.
 *
 * A read that answers after the line was shown keeps it up until it has been shown 0.6 s, then
 * takes it down. Pure and clock-driven, so the app only redraws at [nextChange].
 */
class OpenListFreshness {
    enum class Status { UPDATING, CONNECTING, OFFLINE }

    /** Bumped by every [begin]; a read counts for the round it started in, or a later one. */
    var round: Int = 0
        private set

    /** When the round in flight began; null when no round is open. */
    private var startedAt: Long? = null

    /** When the line first showed this round (`startedAt + SHOW_AFTER_MS`, or at once on a retry from a line already up). */
    private var visibleFrom: Long? = null
    private var failed: Boolean = false

    /** A read answered while the line was up: it stays, saying this, until `until`. */
    private var held: Pair<Status, Long>? = null

    /** The list may be stale from [nowMs]. A round already in flight goes on; otherwise a new one
     * starts — shown at once if the line is up (a retry from [Status.OFFLINE]), after [SHOW_AFTER_MS] if not. */
    fun begin(nowMs: Long) {
        if (startedAt != null && !failed && status(nowMs) != Status.OFFLINE) return
        val showing = status(nowMs) != null
        round += 1
        startedAt = nowMs
        visibleFrom = if (showing) nowMs else nowMs + SHOW_AFTER_MS
        failed = false
        held = null
    }

    /** An Open read that started in [round] finished at [nowMs]. Reads from before the round in
     * flight say nothing about it. */
    fun finish(round: Int, ok: Boolean, nowMs: Long) {
        if (round < this.round || startedAt == null) return
        if (!ok) {
            failed = true
            return
        }
        val shown = status(nowMs)
        val from = visibleFrom
        if (shown != null && from != null && nowMs >= from) {
            held = shown to maxOf(nowMs, from + MINIMUM_SHOWN_MS)
        }
        startedAt = null
        failed = false
    }

    /** What the line says at [nowMs]; null draws no line. */
    fun status(nowMs: Long): Status? {
        held?.let { (status, until) -> return if (nowMs < until) status else null }
        val start = startedAt ?: return null
        val from = visibleFrom ?: return null
        val age = nowMs - start
        if (failed || age >= OFFLINE_AFTER_MS) return Status.OFFLINE
        if (nowMs < from) return null
        return if (age >= CONNECTING_AFTER_MS) Status.CONNECTING else Status.UPDATING
    }

    /** The next moment after [afterMs] that [status] can change by the clock alone; null if none. */
    fun nextChange(afterMs: Long): Long? {
        held?.let { (_, until) -> return if (until > afterMs) until else null }
        val start = startedAt ?: return null
        val from = visibleFrom ?: return null
        if (failed) return null
        return listOf(from, start + CONNECTING_AFTER_MS, start + OFFLINE_AFTER_MS)
            .filter { it > afterMs }
            .minOrNull()
    }

    companion object {
        const val SHOW_AFTER_MS = 400L
        const val CONNECTING_AFTER_MS = 4_000L
        const val OFFLINE_AFTER_MS = 15_000L
        const val MINIMUM_SHOWN_MS = 600L
    }
}
