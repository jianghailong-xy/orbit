package io.orbitd.android.composer

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.test.*
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Verifies Orbit Android's iOS-matched floating [ModelMenu]:
 * - Anchored floating card (`OrbitDropdownMenu`, 250–280 dp wide) with no "Model and account" AlertDialog chrome or "Close" button.
 * - Engine title at the top, Provider submenu trigger when switchable, models with "Current" under the active pick,
 *   and one-level-down submenus for Effort and Speed so secondary controls stay reachable on long model lists (like Antigravity CLI).
 * - Renders light and dark screenshots to `app/build/evidence/model-menu` for visual inspection.
 */
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ModelMenuTest : ComposerShellTest() {
    private fun antigravityRunner(extraProviders: String = "[]", multiAccount: Boolean = false) {
        val accounts = if (multiAccount) """,
            "accounts":[{"id":"default","name":"Personal","auth":"yes"},{"id":"ag02","name":"Work","auth":"yes"}]""" else ""
        val caps = if (multiAccount) """"antigravity-account-move/v1"""" else ""
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Fixture runner","online":true,"status":"ONLINE",
            "capabilities":[$caps],
            "antigravity":{"supported":true,"installed":true,"version":"1.2.16","authSource":"google","googleLogin":"available"},
            "engines":[{"engine":"antigravity","installed":true,"auth":"yes","authSource":"google"$accounts}],
            "modelCatalog":{"antigravity":[
                {"value":"gemini-4-neon","label":"Gemini 4 Neon","reasoningLevels":["low","medium","high"],"defaultReasoningLevel":"medium"},
                {"value":"gemini-4-carbon","label":"Gemini 4 Carbon","reasoningLevels":["low","medium","high"]},
                {"value":"gemini-4-hydrogen","label":"Gemini 4 Hydrogen","reasoningLevels":["low","medium","high"]},
                {"value":"orchestrator-neon","label":"Orchestrator (Neon)","reasoningLevels":["low","medium","high"]},
                {"value":"orchestrator-carbon","label":"Orchestrator (Carbon)","reasoningLevels":["low","medium","high"]},
                {"value":"orchestrator-argon","label":"Orchestrator (Argon)","reasoningLevels":["low","medium","high"]},
                {"value":"claude-opus-5-5","label":"Claude Opus 5.5","reasoningLevels":["low","medium","high","max"]},
                {"value":"claude-sonnet-5-5","label":"Claude Sonnet 5.5","reasoningLevels":["low","medium","high"]}
            ]}}""")
        ComposerShell.providers = extraProviders
        ComposerShell.session = mapOf(
            "engine" to JsonPrimitive("antigravity"),
            "provider" to JsonPrimitive("antigravity"),
            "model" to JsonPrimitive("gemini-4-neon"),
        )
    }

    @Test fun antigravityMenuMatchesIosFloatingCardAndEffortSubmenuLight() {
        antigravityRunner()
        signIn(); openSession(); openModelMenu()

        val density = compose.activity.resources.displayMetrics.density
        val menuBounds = compose.onNodeWithTag("composer-model-menu").fetchSemanticsNode().boundsInRoot
        val widthDp = menuBounds.width / density
        assertTrue("model menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)

        assertFalse("no AlertDialog host", has(isDialog()))
        assertFalse("no legacy dialog heading", has(hasText("Model and account")))
        assertFalse("no Close button", has(hasText("Close") and hasAnyAncestor(isPopup())))
        assertFalse("no duplicate Permissions section", has(hasText("Permissions") and hasAnyAncestor(isPopup())))
        assertFalse("Provider row omitted when single credential has nowhere to switch", has(hasTestTag("composer-provider")))

        compose.onNodeWithTag("composer-engine-title").assertTextEquals("Antigravity CLI")
        compose.onNode(hasText("Gemini 4 Neon") and hasAnyAncestor(isPopup())).assertIsSelected()
        assertTrue(menuLines().contains("Gemini 4 Neon\nCurrent"))
        compose.onNodeWithTag("composer-effort").assertTextContains("Effort", substring = true)
        compose.onNodeWithTag("composer-effort").assertTextContains("Default", substring = true)
        capture("model-menu-antigravity-light")

        // Drill into Effort submenu, verify capitalised iOS labels, navigate back, then pick High.
        compose.onNodeWithTag("composer-effort").performClick()
        await { has(hasTestTag("composer-submenu-back")) }
        assertEquals(listOf("Effort\nDefault", "Default\nCurrent", "Low", "Medium", "High"), menuLines())
        capture("model-menu-effort-light")

        compose.onNodeWithTag("composer-submenu-back").performClick()
        await { has(hasTestTag("composer-engine-title")) }

        compose.onNodeWithTag("composer-effort").performClick()
        await { has(hasTestTag("composer-effort:high")) }
        compose.onNodeWithTag("composer-effort:high").performClick()
        await { ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/config") != null }
        assertEquals(JsonPrimitive("high"), ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/config")?.get("effort"))
        await { !has(hasTestTag("composer-model-menu")) }
    }

    @Config(qualifiers = "w411dp-h891dp-night")
    @Test fun antigravityMenuMatchesIosFloatingCardDark() {
        antigravityRunner()
        signIn(); openSession(); openModelMenu()
        val density = compose.activity.resources.displayMetrics.density
        val widthDp = compose.onNodeWithTag("composer-model-menu").fetchSemanticsNode().boundsInRoot.width / density
        assertTrue("dark model menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)
        capture("model-menu-antigravity-dark")
    }

    @Test fun providerAndSpeedSubmenusWorkAndReturnToRoot() {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Fixture runner","online":true,"status":"ONLINE",
            "capabilities":["claude-account-move/v1"],
            "engines":[{"engine":"claude","installed":true,"auth":"yes","accounts":[
                {"id":"default","name":"Personal","auth":"yes"},
                {"id":"work01","name":"Work","auth":"yes"}
            ]}],
            "modelCatalog":{"claude":[
                {"value":"claude-opus-5-5","label":"Opus 5.5","reasoningLevels":["low","medium","high","max"],"fastMode":true},
                {"value":"claude-sonnet-5-5","label":"Sonnet 5.5","reasoningLevels":["low","medium","high"]}
            ]}}""")
        ComposerShell.providers = """[{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek","engines":["claude"],
            "models":[{"value":"deepseek-chat","label":"DeepSeek Chat"}]}]"""
        ComposerShell.session = mapOf("provider" to JsonPrimitive("claude"), "model" to JsonPrimitive("claude-opus-5-5"))
        signIn(); openSession(); openModelMenu()

        compose.onNodeWithTag("composer-provider-value", useUnmergedTree = true).assertTextEquals("Automatic")
        compose.onNodeWithTag("composer-speed").assertTextContains("Standard", substring = true)
        capture("model-menu-claude-root-light")

        openProviderSubmenu()
        assertEquals(listOf("Provider\nAutomatic", "Signed in on Fixture runner", "Automatic\nCurrent", "Personal", "Work", "API keys", "DeepSeek"), menuLines())
        capture("model-menu-provider-light")

        compose.onNodeWithTag("composer-submenu-back").performClick()
        await { has(hasTestTag("composer-speed")) }

        compose.onNodeWithTag("composer-speed").performClick()
        await { has(hasTestTag("composer-speed:fast")) }
        compose.onNodeWithTag("composer-speed:standard").assertIsSelected()
        compose.onNodeWithTag("composer-speed:fast").performClick()
        await { ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/config") != null }
        assertEquals(JsonPrimitive(true), ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/config")?.get("fastMode"))
        await { !has(hasTestTag("composer-model-menu")) }
    }

    /** Opening the model menu on a loaded session renders the full model list immediately with zero loading spinner,
     * even while the background refresh request is still in flight (iOS parity). */
    @Test fun tappingModelChipShowsModelsImmediatelyWithoutSpinnerWhileRefreshing() {
        antigravityRunner()
        signIn(); openSession()
        await { ComposerShell.calls.any { it.startsWith("GET runners") } }
        // Make the background refresh triggered on tap stall so any spinner or cleared catalog would be caught immediately.
        val release = java.util.concurrent.CountDownLatch(1)
        ComposerShell.answers["GET runners"] = {
            release.await(5, java.util.concurrent.TimeUnit.SECONDS)
            io.orbitd.android.core.net.ApiResponse(200, "[${ComposerShell.runner}]".encodeToByteArray())
        }
        try {
            compose.onNodeWithTag("composer-model").performClick()
            compose.waitForIdle()
            compose.onNodeWithTag("composer-model-menu").assertExists()
            compose.onNodeWithTag("composer-model-list").assertExists()
            assertFalse("must never flash loading spinner when catalog is already loaded", has(hasTestTag("composer-model-loading")))
            assertTrue("models render immediately on tap", menuLines().contains("Gemini 4 Neon\nCurrent"))
            assertTrue(menuLines().contains("Claude Sonnet 5.5"))
            compose.onNodeWithTag("composer-effort").assertExists()
        } finally {
            release.countDown()
        }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        view.draw(canvas)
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
        val out = File(System.getProperty("user.dir"), "build/evidence/model-menu").also { it.mkdirs() }
        val file = File(out, "$name.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name was empty", file.length() > 0)
    }
}
