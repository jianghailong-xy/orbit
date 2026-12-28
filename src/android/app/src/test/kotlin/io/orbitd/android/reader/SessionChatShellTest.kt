package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.test.*
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellTest
import org.junit.Assert.assertFalse
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * A session opened from a Feishu group (docs/mocks/session-chat-origin), as a phone draws it: the badge opens the conversation and
 * the line above the message box says who else is sent the answer. The PNG goes under app/build/evidence/session-chat, not committed.
 */
@Config(qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SessionChatShellTest : ComposerShellTest() {
    private val group = """{"source":"FEISHU","kind":"GROUP","name":"Release crew"}"""

    private fun openWith(fields: String) {
        ComposerShell.session = ComposerShell.fields(fields)
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Why did the nightly build fail?"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-0","payload":{"text":"The signing step timed out. A rerun passed."}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":3,"turnId":"t-0","payload":{"subtype":"success"}}"""))
        signIn(); openSession()
        await { has(hasText("The signing step timed out. A rerun passed."), unmerged = true) }
        compose.waitForIdle()
    }

    @Test fun aGroupsSessionNamesTheGroupAndSaysTheAnswerIsPostedThere() {
        openWith("""{"chatOrigin":"FEISHU","chatPlace":$group,"answersTo":$group}""")
        compose.onNodeWithTag("session-chat-badge", useUnmergedTree = true).assertIsDisplayed().assertTextEquals("Feishu · Release crew")
        compose.onNodeWithTag("session-answers-to", useUnmergedTree = true).assertIsDisplayed()
            .assertTextEquals("↗ The answer is also posted in the Feishu group Release crew.")
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
        File("build/evidence/session-chat").apply { mkdirs() }.resolve("feishu-group-android.png").outputStream()
            .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun anotherSessionSaysNeither() {
        openWith("""{"chatOrigin":null,"chatPlace":null,"answersTo":null}""")
        assertFalse(has(hasTestTag("session-chat-badge"), unmerged = true))
        assertFalse(has(hasTestTag("session-answers-to"), unmerged = true))
    }
}
