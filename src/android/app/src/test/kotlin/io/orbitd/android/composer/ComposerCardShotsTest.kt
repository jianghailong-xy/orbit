package io.orbitd.android.composer

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.test.*
import io.orbitd.android.core.auth.AuthState
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * The composer card as a 360 dp phone draws it (board docs/mocks/android-composer-parity, A③ B① B② D①): PNGs under
 * app/build/evidence/android-composer-parity, not committed. A shot that drew nothing fails.
 */
@Config(qualifiers = "w360dp-h780dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComposerCardShotsTest : ComposerShellTest() {
    private fun running() {
        ComposerShell.session = ComposerShell.fields("""{"status":"RUNNING","runState":"RUNNING","permissionMode":"acceptEdits","effort":"high"}""")
        ComposerShell.events = listOf(ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Make the gauge a ring"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-0","payload":{"text":"Working on it.","contextTokens":144499,"contextWindow":1000000}}"""))
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        view.draw(canvas)
        // Composite any open popup windows (such as the + menu) over the activity window at their screen coordinates.
        runCatching {
            val wmg = Class.forName("android.view.WindowManagerGlobal")
            val inst = wmg.getMethod("getInstance").invoke(null)
            val views = wmg.getDeclaredField("mViews").apply { isAccessible = true }.get(inst) as List<*>
            val baseLoc = IntArray(2).also { view.getLocationOnScreen(it) }
            for (v in views) {
                val root = v as? View ?: continue
                if (root === view || root.visibility != View.VISIBLE || root.width <= 0 || root.height <= 0) continue
                val loc = IntArray(2).also { root.getLocationOnScreen(it) }
                val lp = root.layoutParams as? WindowManager.LayoutParams
                val dx = if (loc[0] != 0 || loc[1] != 0) loc[0] - baseLoc[0] else (lp?.x ?: 0)
                val dy = if (loc[0] != 0 || loc[1] != 0) loc[1] - baseLoc[1] else (lp?.y ?: 0)
                canvas.save()
                canvas.translate(dx.toFloat(), dy.toFloat())
                root.draw(canvas)
                canvas.restore()
            }
        }
        val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        assertTrue("$name: the shot is blank", pixels.any { it != 0 })
        val file = File(System.getProperty("user.dir"), "build/evidence/android-composer-parity/$name.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        println("shot $name -> $file")
    }

    @Test fun runningWithNothingTyped() {
        running()
        signIn(); openSession()
        await { has(hasTestTag("composer-send") and hasContentDescription("Stop")) }
        // The ring reads the share the turn reported: 144,499 of 1,000,000.
        compose.onNodeWithTag("composer-context").assertContentDescriptionEquals("Context 14% used")
        shot("a3-running-light")
    }

    @Config(qualifiers = "+night")
    @Test fun runningWithNothingTypedDark() {
        running()
        signIn(); openSession()
        await { has(hasTestTag("composer-send") and hasContentDescription("Stop")) }
        shot("a3-running-dark")
    }

    @Test fun typingWithOptimizeOnTheRow() {
        PromptOptimizerFixture.install()
        ComposerShell.session = mapOf("permissionMode" to JsonPrimitive("acceptEdits"), "effort" to JsonPrimitive("high"))
        signIn(); openSession()
        compose.onNodeWithTag("composer-input").performTextInput("Make the composer's context line a ring, and keep the Compact action in the sheet")
        await { has(hasTestTag("composer-optimize")) }
        shot("b2-typing-optimize")
    }

    @Config(qualifiers = "+night")
    @Test fun attachmentsInsideTheCard() {
        // Uploads that land, but slowly, so the shot shows the chips with their progress.
        var next = 0
        ComposerShell.answers["POST attachments"] = { Thread.sleep(300); io.orbitd.android.core.net.ApiResponse(200, """{"id":"att-${next++}"}""".encodeToByteArray()) }
        signIn(); openSession()
        val handle = (app().session.state.value as AuthState.SignedIn).handle
        val model = app().composer(handle, ComposerShell.SESSION)
        val png = ByteArrayOutputStream().also { out ->
            Bitmap.createBitmap(120, 120, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFF4F7DF3.toInt()) }.compress(Bitmap.CompressFormat.PNG, 100, out)
        }.toByteArray()
        compose.runOnIdle {
            model.importAttachment(StagedAttachment("p1", "screenshot.png", "image/png"), { StagedAttachment("p1", "screenshot.png", "image/png", png.size) to png }, {})
            model.importAttachment(StagedAttachment("f1", "notes.pdf", "application/pdf"), { StagedAttachment("f1", "notes.pdf", "application/pdf", 212_000) to ByteArray(212_000) }, {})
        }
        await { has(hasTestTag("composer-attachment:f1")) }
        compose.onNodeWithTag("composer-input").performTextInput("Why does the second screenshot overlap?")
        shot("d1-attachments-dark")
        // One height for every kind (docs/mocks/composer-attachment-consistency, option A), wrapping onto a second row.
        val log = "runner-crash-report-final.log"
        compose.runOnIdle { model.importAttachment(StagedAttachment("f2", log, "text/plain"), { StagedAttachment("f2", log, "text/plain", 1_400_000) to ByteArray(1_400_000) }, {}) }
        await { has(hasTestTag("composer-attachment:f2")) && model.state.value.uploads.isEmpty() }
        val (image, pdf, text) = listOf("p1", "f1", "f2").map { compose.onNodeWithTag("composer-attachment:$it").fetchSemanticsNode().boundsInRoot }
        assertEquals(image.height, pdf.height, 1f); assertEquals(image.height, text.height, 1f)
        assertEquals(image.top, pdf.top, 1f); assertTrue(text.top > image.bottom)
        shot("d1-attachments-uploaded-dark")
    }

    @Config(qualifiers = "+night")
    @Test fun thePlanBarBesideTheRing() {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Fixture runner","online":true,"status":"ONLINE",
            "engines":[{"engine":"codex","installed":true,"auth":"yes"}],"modelCatalog":{"codex":[{"value":"gpt-6","label":"GPT-6"}]},
            "planUsage":{"codex":{"provider":"codex","primary":{"utilization":23,"windowDurationMins":300}}}}""")
        ComposerShell.session = mapOf("provider" to JsonPrimitive("codex"), "model" to JsonPrimitive("gpt-6"))
        signIn(); openSession()
        await { has(hasTestTag("composer-context") and hasContentDescription("23%", substring = true)) }
        shot("c2-plan-bar-dark")
    }

    @Test fun thePlusMenuLight() {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Fixture runner","online":true,"status":"ONLINE",
            "engines":[{"engine":"antigravity","installed":true,"auth":"yes"}],"modelCatalog":{"antigravity":[{"value":"gemini-4-neon","label":"Gemini 4 Neon"}]}}""")
        ComposerShell.workspace = mapOf("provider" to JsonPrimitive("antigravity"), "lastProvider" to JsonPrimitive("antigravity"),
            "lastEngine" to JsonPrimitive("antigravity"), "model" to JsonPrimitive("gemini-4-neon"))
        signIn(); openDraft()
        await { ComposerShell.calls.any { it.startsWith("GET runners") } }
        compose.onNodeWithTag("composer-plus").performClick()
        await { has(hasTestTag("composer-plus-menu")) }
        shot("plus-menu-light")
    }

    @Config(qualifiers = "+night")
    @Test fun thePlusMenuDark() {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Fixture runner","online":true,"status":"ONLINE",
            "engines":[{"engine":"claude","installed":true,"auth":"yes"}],"modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}]},
            "commands":[{"name":"review","type":"command","provider":"claude"}],
            "skills":[{"name":"deploy","type":"skill","provider":"claude"}]}""")
        signIn(); openDraft()
        await { ComposerShell.calls.any { it.startsWith("GET runners") } }
        compose.onNodeWithTag("composer-plus").performClick()
        await { has(hasTestTag("composer-plus-menu")) }
        shot("plus-menu-dark")
    }
}
