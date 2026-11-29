package io.orbitd.android.directory

/**
 * A new session held by Keep Free (queuedReason `disk_below_floor`): its workspace's disk has less free than its runner's floor, so the
 * server does not start it until the runner reports space above it. Said where a full runner is: the list's and header's word, and the
 * foot-row tag `Queued · low disk space` opening to why. Every word is web `runnerSlots.ts`'s (`DISK_LOW_TITLE`, `DISK_LOW_WAIT`).
 */
internal object QueuedDiskLow {
    const val REASON = "disk_below_floor"
    const val TITLE = "Low disk space"
    const val TAG = "low disk space"
    const val WAIT = "This runner has less free disk space than its Keep Free setting. This session starts once space is freed."
    /** The warning card's press (web `DISK_LOW_START_ANYWAY`): start this session below the floor regardless,
     *  `POST /sessions/:id/start-anyway`. */
    const val START_ANYWAY = "Start anyway"
    /** What a refused press says (web `DISK_LOW_START_ANYWAY_FAILED`), above the server's reason. */
    const val START_ANYWAY_FAILED = "Couldn't start it"

    fun isDiskHeld(gate: QueuedGate?): Boolean = gate?.queuedReason == REASON

    /** Keep Free holds this session: queued, and the server named that gate (Apple `QueuedDiskLow.holds`). Its workspace's drawer
     * row wears the amber badge while one does (board docs/mocks/workspace-disk-low-mark, B). */
    fun holds(s: DirectorySession): Boolean = s.effectiveRunState == RunState.QUEUED && isDiskHeld(s.queuedGate)
}
