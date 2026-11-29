package io.orbitd.android.directory

import kotlinx.serialization.Serializable

/** The tasks a session created that are still running or queued (`@orbit/shared` `SessionCreatedTasksActive`); a list row's
 *  `createdTasksActive` is null when none are, and absent from an older server. */
@Serializable
data class SessionCreatedTasksActive(val running: Int = 0, val queued: Int = 0)

/** The number a session row's Tasks mark draws (running + queued), or null for nothing: no payload, or both counts zero. */
fun SessionCreatedTasksActive?.markCount(): Int? = this?.let { it.running + it.queued }?.takeIf { it > 0 }

/** Web `sessionCreatedTasksTip`: "2 tasks running · 1 queued", "1 task running", "1 task queued", "2 tasks queued". */
fun SessionCreatedTasksActive.tip(): String {
    fun tasks(n: Int) = if (n == 1) "task" else "tasks"
    val running = if (running > 0) "$running ${tasks(running)} running" else ""
    if (queued <= 0) return running
    return if (running.isNotEmpty()) "$running · $queued queued" else "$queued ${tasks(queued)} queued"
}
