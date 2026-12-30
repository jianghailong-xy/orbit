package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import java.io.File
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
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

    @Test fun holdsChecksQueuedStateAndReason() {
        assertTrue(QueuedMemoryLow.isMemoryLow(held.queuedGate))
        assertFalse(QueuedMemoryLow.isMemoryLow(held.copy(queuedReason = "disk_below_floor").queuedGate))
        assertTrue(QueuedMemoryLow.holds(held))
        assertFalse(QueuedMemoryLow.holds(held.copy(waitingOn = "HOLD")))
        assertFalse(QueuedMemoryLow.holds(held.copy(status = "RUNNING", runState = "RUNNING")))
        assertFalse(QueuedMemoryLow.holds(held.copy(queuedReason = "runner_at_capacity")))

        assertTrue(QueuedMemoryLow.holds(buildJsonObject {
            put("status", "PENDING"); put("runState", "QUEUED"); put("queuedReason", "runner_memory_low")
        }))
        assertFalse(QueuedMemoryLow.holds(buildJsonObject {
            put("status", "PENDING"); put("runState", "QUEUED"); put("waitingOn", "HOLD"); put("queuedReason", "runner_memory_low")
        }))
        assertFalse(QueuedMemoryLow.holds(buildJsonObject {
            put("status", "RUNNING"); put("runState", "RUNNING"); put("queuedReason", "runner_memory_low")
        }))
    }

    @Test fun theWordsMatchWebRunnerSlots() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/web/src/lib/runnerSlots.ts").isFile }
        val copy = File(root, "src/web/src/lib/runnerSlots.ts").readText()
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertTrue(copy.contains("export const MEMORY_LOW_TITLE = englishT('${Projects.runnerMemoryLow}');"))
        assertTrue(copy.contains("export const MEMORY_LOW_WAIT = englishT('${Projects.runnerMemoryLowWait}');"))
        assertTrue(copy.contains("case '${QueuedMemoryLow.REASON}':"))
        assertEquals(en.t(Projects.runnerMemoryLow), QueuedMemoryLow.TITLE)
        assertEquals(en.t(Projects.runnerMemoryLowWait), QueuedMemoryLow.WAIT)
        assertNotEquals(en.t(Projects.runnerMemoryLow), QueuedMemoryLow.title(zh))
        assertNotEquals(en.t(Projects.runnerMemoryLowWait), QueuedMemoryLow.wait(zh))
    }
}
