package io.orbitd.android.directory

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * A session its Cloud Runner's memory holds (queuedReason `runner_memory_low`): the runner claims nothing while less than one more
 * turn's memory is free. Said as the queue word ([queueWord]) in the queue's own colour, and as the in-session wait card
 * ([io.orbitd.android.reader.MemoryLowCard]). The words are web `runnerSlots.ts`'s (`MEMORY_LOW_TITLE`, `MEMORY_LOW_WAIT`), and Apple
 * `QueuedMemoryLow.title`.
 */
internal object QueuedMemoryLow {
    const val REASON = "runner_memory_low"
    const val TITLE = "Runner low on memory"
    const val WAIT = "This Cloud Runner has less than 1 GB of memory free for another session. This session starts once memory frees up."

    fun isMemoryLow(gate: QueuedGate?): Boolean = gate?.queuedReason == REASON

    fun holds(s: DirectorySession): Boolean =
        s.effectiveRunState == RunState.QUEUED && s.waitingOn != "HOLD" && isMemoryLow(s.queuedGate)

    fun holds(detail: JsonObject?): Boolean {
        detail ?: return false
        fun text(key: String) = (detail[key] as? JsonPrimitive)?.contentOrNull
        val queued = text("runState") == "QUEUED" || (text("runStatus") ?: text("status")) in setOf("PENDING", "QUEUED")
        return queued && text("waitingOn") != "HOLD" && text("queuedReason") == REASON
    }
}
