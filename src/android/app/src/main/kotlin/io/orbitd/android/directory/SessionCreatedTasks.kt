package io.orbitd.android.directory

import kotlinx.serialization.Serializable

/** The tasks a session created that are still running or queued (`@orbit/shared` `SessionCreatedTasksActive`); a list row's
 *  `createdTasksActive` is null when none are, and absent from an older server. */
@Serializable
data class SessionCreatedTasksActive(
    val running: Int = 0, val queued: Int = 0,
    /** Absent from an older server, which gets the checkbox badge. */
    val done: Int? = null, val failed: Int? = null, val total: Int? = null,
)

/** What the progress ring draws (web `sessionCreatedTasksProgress`): the arcs' counts and the ring's whole. */
data class SessionCreatedTasksProgress(val done: Int, val failed: Int, val inFlight: Int, val total: Int)

/** The ring's tallies, or null for no ring: no `total` (an older server), or every task finished with nothing in flight. */
fun SessionCreatedTasksActive?.progress(): SessionCreatedTasksProgress? {
    val active = this ?: return null
    val total = active.total ?: return null
    val inFlight = active.running + active.queued
    val done = active.done ?: 0
    val failed = active.failed ?: 0
    if (inFlight == 0 && total - done - failed <= 0) return null
    return SessionCreatedTasksProgress(done, failed, inFlight, maxOf(total, done + failed + inFlight))
}

/** Whether a row draws the Tasks badge at all, ring or checkbox. */
fun SessionCreatedTasksActive?.showsMark(): Boolean = progress() != null || markCount() != null

/** Only a running task moves the ring; queued-only and idle batches are still. */
fun SessionCreatedTasksActive?.animates(): Boolean = this != null && running > 0 && progress() != null

/** Web `sessionCreatedTasksProgressTip`: "2 of 4 tasks done · 1 running · 1 failed", leaving out what is none. */
fun SessionCreatedTasksActive.progressTip(progress: SessionCreatedTasksProgress): String {
    val parts = mutableListOf("${progress.done} of ${progress.total} ${if (progress.total == 1) "task" else "tasks"} done")
    if (running > 0) parts += "$running running"
    if (queued > 0) parts += "$queued queued"
    val open = progress.total - progress.done - progress.failed - progress.inFlight
    if (open > 0) parts += "$open open"
    if (progress.failed > 0) parts += "${progress.failed} failed"
    return parts.joinToString(" · ")
}

/** The badge's spoken tip: the progress one with tallies, else the older running/queued one. */
fun SessionCreatedTasksActive.badgeTip(): String = progress()?.let { progressTip(it) } ?: tip()

/** The number a session row's Tasks mark draws (running + queued), or null for nothing: no payload, or both counts zero. */
fun SessionCreatedTasksActive?.markCount(): Int? = this?.let { it.running + it.queued }?.takeIf { it > 0 }

/** Web `sessionCreatedTasksTip`: "2 tasks running · 1 queued", "1 task running", "1 task queued", "2 tasks queued". */
fun SessionCreatedTasksActive.tip(): String {
    fun tasks(n: Int) = if (n == 1) "task" else "tasks"
    val running = if (running > 0) "$running ${tasks(running)} running" else ""
    if (queued <= 0) return running
    return if (running.isNotEmpty()) "$running · $queued queued" else "$queued ${tasks(queued)} queued"
}
