package io.orbitd.android.directory

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A new session Keep Free holds (queuedReason `disk_below_floor`), case for case with OrbitKit `QueuedDiskLowTests`. */
class QueuedDiskLowTest {
    private fun row(reason: String?) = DirectorySession(id = "S1", status = "PENDING", runState = "QUEUED", queuedReason = reason)

    @Test fun heldByKeepFreeAndNoOtherGate() {
        assertTrue(QueuedDiskLow.isDiskHeld(row("disk_below_floor").queuedGate))
        listOf("runner_at_capacity", "runner_updating", "runner_offline", null).forEach { assertFalse("$it", QueuedDiskLow.isDiskHeld(row(it).queuedGate)) }
        assertFalse(QueuedDiskLow.isDiskHeld(null))
    }

    @Test fun theListAndHeaderSayLowDiskSpace() {
        assertEquals("Low disk space", SessionLine.make(row("disk_below_floor"), live = true).text)
        assertEquals("Low disk space", SessionHeader.statusWord(row("disk_below_floor")))
        // Amber, as a draining runner's line is: only the owner can free the space (board workspace-disk-low-mark, S2).
        assertEquals(SessionLine.Tone.WARNING, SessionLine.make(row("disk_below_floor"), live = true).tone)
    }

    /** The drawer's amber folder badge reads this (board workspace-disk-low-mark, B): held while queued, and by no other gate. */
    @Test fun aHeldSessionMarksItsWorkspace() {
        assertTrue(QueuedDiskLow.holds(row("disk_below_floor")))
        assertFalse(QueuedDiskLow.holds(row("runner_at_capacity")))
        assertFalse(QueuedDiskLow.holds(DirectorySession(id = "S1", status = "RUNNING", runState = "RUNNING", queuedReason = "disk_below_floor")))
    }

    /** The words are web `runnerSlots.ts`'s. */
    @Test fun theWordsAreTheWebs() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/web/src/lib/runnerSlots.ts").isFile }
        val copy = File(root, "src/web/src/lib/runnerSlots.ts").readText()
        assertTrue(copy.contains("export const DISK_LOW_TITLE = '${QueuedDiskLow.TITLE}';"))
        assertTrue(copy.contains("export const DISK_LOW_WAIT = '${QueuedDiskLow.WAIT}';"))
        assertTrue(copy.contains("case '${QueuedDiskLow.REASON}':"))
        assertTrue(copy.contains("export const DISK_LOW_START_ANYWAY = '${QueuedDiskLow.START_ANYWAY}';"))
        assertTrue(copy.contains("export const DISK_LOW_START_ANYWAY_FAILED = \"${QueuedDiskLow.START_ANYWAY_FAILED}\";"))
    }
}
