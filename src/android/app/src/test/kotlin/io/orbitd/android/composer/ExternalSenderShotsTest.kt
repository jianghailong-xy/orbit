package io.orbitd.android.composer

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.test.*
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * A session a connected DingTalk group's member wrote in (docs/design/dingtalk-bot.md §5.1), as a phone draws it: `From DingTalk · <name>`
 * over their bubble, beside the owner's own, which names nobody. The PNG goes under app/build/evidence/external-sender, not committed.
 */
@Config(qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ExternalSenderShotsTest : ComposerShellTest() {
    @Test fun aGroupMembersMessageIsHeadedFromDingTalk() {
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Add a retry to the nightly export job."}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-0","payload":{"text":"Done: the export job retries three times."}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":3,"turnId":"t-0","payload":{"subtype":"success"}}"""),
            ComposerShell.obj("""{"type":"user","seq":4,"turnId":"t-1","payload":{"text":"Can you add the October numbers too?",
                "externalSender":{"source":"DINGTALK","name":"Li Lei"}}}"""))
        signIn(); openSession()
        await { has(hasText("From DingTalk · Li Lei") and hasAnyAncestor(hasTestTag("event:4")), unmerged = true) }
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        assertTrue("the shot is blank", pixels.any { it != 0 })
        File("build/evidence/external-sender").apply { mkdirs() }.resolve("from-dingtalk-android.png").outputStream()
            .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
