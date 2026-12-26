package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects

/**
 * A new session held by Keep Free (queuedReason `disk_below_floor`): its workspace's disk has less free than its runner's floor, so the
 * server does not start it until the runner reports space above it. The list's and header's word, and the warning card above the
 * composer with Start anyway (reader `DiskLowCard`). Every word is web `runnerSlots.ts`'s (`DISK_LOW_TITLE`, `DISK_LOW_WAIT`).
 */
internal object QueuedDiskLow {
    const val REASON = "disk_below_floor"
    fun title(l10n: OrbitL10n) = l10n.t(Projects.runnerDiskLow)
    fun wait(l10n: OrbitL10n) = l10n.t(Projects.runnerDiskLowWait)
    /** The warning card's press (web `DISK_LOW_START_ANYWAY`): start this session below the floor regardless,
     *  `POST /sessions/:id/start-anyway`. */
    fun startAnyway(l10n: OrbitL10n) = l10n.t(Projects.runnerStartAnyway)
    /** What a refused press says (web `DISK_LOW_START_ANYWAY_FAILED`), above the server's reason. */
    fun startAnywayFailed(l10n: OrbitL10n) = l10n.t(Projects.runnerStartAnywayFailed)

    fun isDiskHeld(gate: QueuedGate?): Boolean = gate?.queuedReason == REASON

    /** Keep Free holds this session: queued, and the server named that gate (Apple `QueuedDiskLow.holds`). Its workspace's drawer
     * row wears the amber badge while one does (board docs/mocks/workspace-disk-low-mark, B). */
    fun holds(s: DirectorySession): Boolean = s.effectiveRunState == RunState.QUEUED && isDiskHeld(s.queuedGate)
}
