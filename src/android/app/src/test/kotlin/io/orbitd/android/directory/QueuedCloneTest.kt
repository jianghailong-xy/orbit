package io.orbitd.android.directory

import io.orbitd.android.composer.CloneHeard
import io.orbitd.android.composer.CloneState
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import java.io.File
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A session held by its GitHub workspace's clone: the waiting card's logic, the row's line and the failed sentence, web's words. */
class QueuedCloneTest {
    private fun row(reason: String?) = DirectorySession(id = "S1", status = "PENDING", runState = "QUEUED", queuedReason = reason)
    private fun workspace(state: String?, url: String? = "https://github.com/acme/widgets.git") = JsonObject(buildMap {
        put("id", JsonPrimitive("W1"))
        url?.let { put("repoUrl", JsonPrimitive(it)) }
        state?.let { put("cloneState", JsonPrimitive(it)) }
    })

    @Test fun pendingSaysWaitingToCloneAndCloningSaysCloning() {
        assertEquals("Waiting to clone acme/widgets", QueuedClone.waitTitle(CloneState.PENDING, "acme/widgets"))
        assertEquals("Cloning acme/widgets", QueuedClone.waitTitle(CloneState.CLONING, "acme/widgets"))
        val pending = QueuedClone.wait(workspace("PENDING"), null)!!
        assertEquals(QueuedClone.Wait(CloneState.PENDING, null, "acme/widgets"), pending)
    }

    @Test fun thePercentageComesFromTheStreamWhenItAgreesWithTheDetail() {
        val clone = QueuedClone.wait(workspace("CLONING"), CloneHeard(CloneState.CLONING, 42, atMs = 10), storedAtMs = 5)!!
        assertEquals(QueuedClone.Wait(CloneState.CLONING, 42, "acme/widgets"), clone)
        // A detail read after a frame that disagrees with it wins, and carries no percentage.
        assertEquals(QueuedClone.Wait(CloneState.PENDING, null, "acme/widgets"),
            QueuedClone.wait(workspace("PENDING"), CloneHeard(CloneState.CLONING, 42, atMs = 1), storedAtMs = 5))
    }

    @Test fun noCardForAnythingButAGithubCloneUnderWay() {
        assertNull(QueuedClone.wait(workspace("READY"), null))
        assertNull(QueuedClone.wait(workspace("FAILED"), null))
        assertNull(QueuedClone.wait(workspace(null), null))
        assertNull(QueuedClone.wait(workspace("CLONING", url = "https://gitlab.com/acme/widgets.git"), null))
        assertNull(QueuedClone.wait(null, null))
    }

    @Test fun theStageOverTheBar() {
        assertEquals("Queued", QueuedClone.stage(CloneState.PENDING, null))
        assertEquals("Preparing on GitHub…", QueuedClone.stage(CloneState.CLONING, null))
        assertEquals("Downloading", QueuedClone.stage(CloneState.CLONING, 0))
        assertEquals("Downloading", QueuedClone.stage(CloneState.CLONING, 89))
        assertEquals("Unpacking", QueuedClone.stage(CloneState.CLONING, 90))
    }

    @Test fun theSentenceUnderTheTitle() {
        assertEquals("This session starts when the clone is done.", QueuedClone.STARTS)
        assertEquals("On Studio Mac. ${QueuedClone.STARTS}", "On Studio Mac. ${QueuedClone.STARTS}")
    }

    @Test fun theRowSaysCloningWithThePercentOnceHeardAndWaitingBefore() {
        assertEquals("Cloning · 42%", SessionLine.make(row("WORKSPACE_CLONING"), live = true, cloneProgress = 42).text)
        assertEquals("Waiting for the clone", SessionLine.make(row("WORKSPACE_CLONING"), live = true).text)
        assertEquals("Waiting for the clone", SessionHeader.statusWord(row("WORKSPACE_CLONING")))
        assertEquals(SessionLine.Tone.QUEUED, SessionLine.make(row("WORKSPACE_CLONING"), live = true, cloneProgress = 3).tone)
        assertEquals("Clone failed", SessionLine.make(row("WORKSPACE_CLONE_FAILED"), live = true).text)
        assertFalse(QueuedClone.isHeld(row("runner_updating").queuedGate))
        assertTrue(QueuedClone.isHeld(row("WORKSPACE_CLONE_FAILED").queuedGate))
    }

    @Test fun theFailedSentenceNoLongerPointsAtTheFirstLine() {
        assertEquals("This session starts once the repository is cloned.", QueuedClone.FAILED_WAIT)
        assertFalse(QueuedClone.FAILED_WAIT.contains("first line"))
    }

    /** The words are web `runnerSlots.ts`'s. */
    @Test fun theWordsAreTheWebs() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/web/src/lib/runnerSlots.ts").isFile }
        val copy = File(root, "src/web/src/lib/runnerSlots.ts").readText()
        // The web draws these from the catalog: each word here is that key's English, and the key has its own Chinese.
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        for ((name, key, value) in listOf(
            Triple("CLONE_WAIT_TITLE", Projects.runnerCloneWaitTitle, QueuedClone.TITLE),
            Triple("CLONE_FAILED_TITLE", Sessions.pickerMachineCloneFailed, QueuedClone.FAILED_TITLE),
            Triple("CLONE_FAILED_WAIT", Projects.runnerCloneFailedWait, QueuedClone.FAILED_WAIT),
            Triple("CLONE_WAIT_STARTS", Projects.runnerCloneStarts, QueuedClone.STARTS),
        )) {
            assertTrue("runnerSlots.ts lost $name", copy.contains("export const $name = englishT('$key');"))
            assertEquals(value, en.t(key))
            assertNotEquals("$key has no Chinese of its own", value, zh.t(key))
        }
        assertTrue(copy.contains("t(state === 'CLONING' ? '${Projects.runnerCloneCloningRepository}' : '${Projects.runnerCloneWaitingRepository}', { repository })"))
        assertEquals(QueuedClone.waitTitle(CloneState.CLONING, "a/b"), en.t(Projects.runnerCloneCloningRepository, mapOf("repository" to "a/b")))
        assertEquals(QueuedClone.waitTitle(CloneState.PENDING, "a/b"), en.t(Projects.runnerCloneWaitingRepository, mapOf("repository" to "a/b")))
        assertTrue(copy.contains("return t('${Projects.runnerCloneProgress}', { progress: String(progress) });"))
        assertEquals(QueuedClone.rowLabel(42), en.t(Projects.runnerCloneProgress, mapOf("progress" to "42")))
        assertEquals("正在克隆 · 42%", zh.t(Projects.runnerCloneProgress, mapOf("progress" to "42")))
    }
}
