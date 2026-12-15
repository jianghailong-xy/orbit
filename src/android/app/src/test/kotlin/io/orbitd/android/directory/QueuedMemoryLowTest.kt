package io.orbitd.android.directory

import org.junit.Assert.assertEquals
import org.junit.Test

/** A queued session its Cloud Runner's memory holds says "Runner low on memory" in the queue's own colour, in web's and OrbitKit's
 * words; a hold still outranks it, as web's `holdWord` does. */
class QueuedMemoryLowTest {
    private val held = DirectorySession(id = "s", status = "PENDING", runState = "QUEUED", queuedReason = "runner_memory_low")

    @Test fun theRowAndHeaderSayRunnerLowOnMemory() {
        assertEquals("Runner low on memory", held.queueWord)
        assertEquals(SessionLine("Runner low on memory", SessionLine.Tone.QUEUED), SessionLine.make(held, live = true))
        assertEquals("Runner low on memory", SessionHeader.statusWord(held))
    }

    @Test fun aHoldOutranksIt() {
        assertEquals("On hold", held.copy(waitingOn = "HOLD").queueWord)
    }
}
