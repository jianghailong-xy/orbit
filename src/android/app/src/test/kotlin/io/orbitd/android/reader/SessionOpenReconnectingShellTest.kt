package io.orbitd.android.reader

import androidx.compose.ui.test.*
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellTest
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.*
import org.junit.Test

/**
 * Opening a session shows no "Saved messages · Reconnecting…" or "Reconnect to send. Your draft is saved." lines while its
 * snapshot/stream connects (iOS `ConsoleView` / `ComposerView`), and seeds the composer's model chip from the directory row on
 * frame 1 (iOS `ConsoleModel.seedSessionContext`) instead of flashing "Model".
 */
class SessionOpenReconnectingShellTest : ComposerShellTest() {
    @Test fun openingASessionShowsNoReconnectingLinesAndSeedsModelFromDirectory() {
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-1","payload":{"text":"Check the open flow"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-1","payload":{"text":"Looks clean."}}"""),
        )
        signIn()
        val detailHeld = CompletableDeferred<Unit>()
        ComposerShell.gates["GET sessions/${ComposerShell.SESSION}"] = detailHeld

        open("orbit-session:${ComposerShell.SESSION}")
        await { has(hasText("Looks clean.")) }
        compose.waitForIdle()

        assertFalse("snapshot is still loading", app().realtime.state.value.session?.fresh == true)
        assertFalse("no reconnecting bar under transcript", has(hasTestTag("reconnecting")))
        assertFalse("no Saved messages · Reconnecting… text", has(hasText("Reconnecting", substring = true)))
        assertFalse("no Reconnect to send line above composer", has(hasText("Reconnect to send", substring = true)))
        assertTrue("model chip seeded from directory row before snapshot lands",
            has(hasTestTag("composer-model") and hasText("Opus 5.5", substring = true)))
        assertFalse("does not flash bare Model placeholder",
            has(hasTestTag("composer-model") and hasText("Model Default")))

        detailHeld.complete(Unit)
        await { has(hasTestTag("composer-model") and isEnabled()) }
        assertTrue(app().realtime.state.value.session?.fresh == true)
        assertFalse(has(hasText("Reconnecting", substring = true)))
        assertFalse(has(hasText("Reconnect to send", substring = true)))
    }
}
