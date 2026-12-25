package io.orbitd.android.composer

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.compose.ui.test.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant

/**
 * The Context and plan usage sheet (iOS `ContextActionsSheet`): clean grouped layout, no raw provider/timestamp header lines,
 * full-width per-window gauges, Engines-page reset clock, and past/epoch-0 reset timestamps cleared via `currentUsageRows`.
 */
@Config(qualifiers = "w390dp-h844dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComposerUsageSheetTest : ComposerShellTest() {
    private fun setupAntigravity() {
        val futureWeek = Instant.now().plusSeconds(7 * 24 * 3600L).toString()
        val futureHours = Instant.now().plusSeconds(3 * 3600L).toString()
        val futureDays = Instant.now().plusSeconds(3 * 24 * 3600L).toString()
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"orbit-ws01","online":true,"status":"ONLINE",
            "engines":[{"engine":"antigravity","installed":true,"auth":"yes","planUsage":{
              "provider":"antigravity","fetchedAt":"2026-12-06T04:30:39.000Z","buckets":[
                {"id":"gemini-weekly","window":"weekly","remainingFraction":0.95,"resetTime":"$futureWeek"},
                {"id":"gemini-5h","window":"5h","remainingFraction":0.82,"resetTime":"$futureHours"},
                {"id":"3p-weekly","window":"weekly","remainingFraction":0.09,"resetTime":"$futureDays"},
                {"id":"3p-5h","window":"5h","remainingFraction":1.0,"resetTime":"1970-01-01T00:00:00Z"}]}}],
            "modelCatalog":{"antigravity":[{"value":"gemini-4-neon","label":"Gemini 4 Neon"}]}}""")
        ComposerShell.session = mapOf("engine" to JsonPrimitive("antigravity"),
            "provider" to JsonPrimitive("antigravity"), "model" to JsonPrimitive("gemini-4-neon"))
    }

    @Suppress("UNCHECKED_CAST")
    private fun saveSheetShot(name: String) {
        compose.waitForIdle()
        val wm = Class.forName("android.view.WindowManagerGlobal").getMethod("getInstance").invoke(null)
        val views = wm.javaClass.getDeclaredField("mViews").apply { isAccessible = true }.get(wm) as List<View>
        val base = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(base.width, base.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        views.forEach { view ->
            if (view.width > 0 && view.height > 0) view.draw(canvas)
        }
        val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        assertTrue("$name: the shot is blank", pixels.any { it != 0 })
        val file = File(System.getProperty("user.dir"), "build/evidence/usage-sheet/$name.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        println("shot $name ${bitmap.width}x${bitmap.height} -> $file")
    }

    @Test fun antigravityBucketsMatchIosLayoutAndDropPastResets() {
        setupAntigravity()
        signIn(); openSession()
        compose.onNodeWithTag("composer-context").performClick()
        await { has(hasTestTag("composer-context-sheet")) }
        await { has(hasTestTag("composer-usage-bar-gemini-weekly")) }
        val sheet = hasAnyAncestor(hasTestTag("composer-context-sheet"))
        // Context group: clean iOS wording, no raw provider/model or ISO fetchedAt lines.
        assertTrue(has(hasText("Context and plan usage") and sheet))
        assertTrue(has(hasText("Context window") and sheet))
        assertTrue(has(hasText("—") and sheet))
        assertTrue(has(hasText("Not reported yet") and sheet))
        assertFalse(has(hasText("antigravity · gemini-4-neon") and sheet))
        assertFalse(has(hasText("Updated 2026-", substring = true) and sheet))
        assertFalse(has(hasText("Context: 0 tokens", substring = true) and sheet))
        // Plan usage group (Option B): Antigravity buckets grouped under GEMINI and THIRD-PARTY (3P), no redundant raw ID lines.
        assertTrue(has(hasText("Plan usage") and sheet))
        assertTrue(has(hasText("GEMINI") and sheet))
        assertTrue(has(hasText("THIRD-PARTY (3P)") and sheet))
        assertFalse(has(hasText("gemini-weekly") and sheet))
        assertFalse(has(hasText("3p-weekly") and sheet))
        assertTrue(has(hasText("5%") and sheet))
        assertTrue(has(hasText("18%") and sheet))
        assertTrue(has(hasText("91%") and sheet))
        assertTrue(has(hasText("0%") and sheet))
        // The three future resets print "Resets ..."; the past/epoch-0 one on 3p-5h prints none. Counted, not looked for by
        // its date: a week from late December is "Jan 1" too.
        assertEquals("epoch-0 reset should be dropped by currentUsageRows", 3,
            compose.onAllNodes(hasText("Resets ", substring = true) and sheet).fetchSemanticsNodes().size)
        saveSheetShot("antigravity-light")
    }

    @Test fun usageDisplayGroupsFamiliesAndPreservesCustomBuckets() {
        val antigravity = ComposerShell.obj("""{"provider":"antigravity","buckets":[
            {"id":"gemini-weekly","window":"weekly","remainingFraction":0.95},
            {"id":"gemini-5h","window":"5h","remainingFraction":0.82},
            {"id":"3p-weekly","window":"weekly","remainingFraction":0.09},
            {"id":"3p-5h","window":"5h","remainingFraction":1.0},
            {"id":"gemini-argon-wtu-weekly","window":"weekly","remainingFraction":0.0}]}""")
        val agyGroups = usageDisplayGroups(io.orbitd.android.management.usageRows(antigravity), "antigravity")
        org.junit.Assert.assertEquals(listOf("Gemini", "Third-party (3P)", "gemini-argon-wtu"), agyGroups.map { it.header })
        org.junit.Assert.assertEquals(listOf(listOf("Weekly", "5-hour"), listOf("Weekly", "5-hour"), listOf("Weekly")),
            agyGroups.map { g -> g.rows.map { it.label } })
        // The engine page's list: the same names, once a group.
        org.junit.Assert.assertEquals(listOf("Gemini", null, "Third-party (3P)", null, "gemini-argon-wtu"),
            headedUsageRows(io.orbitd.android.management.usageRows(antigravity), "antigravity").map { it.groupLabel })

        val codex = ComposerShell.obj("""{"provider":"codex","rateLimits":[
            {"limitId":"codex","primary":{"utilization":23,"windowDurationMins":300},"secondary":{"utilization":64,"windowDurationMins":10080}},
            {"limitId":"spark","limitName":"Spark","primary":{"utilization":10,"windowDurationMins":300},"secondary":{"utilization":50,"windowDurationMins":10080}}]}""")
        val codexGroups = usageDisplayGroups(io.orbitd.android.management.usageRows(codex), "codex")
        org.junit.Assert.assertEquals(listOf(null, "Spark limit"), codexGroups.map { it.header })
        org.junit.Assert.assertEquals(listOf(2, 2), codexGroups.map { it.rows.size })
    }

    @Config(qualifiers = "+night")
    @Test fun antigravityBucketsDarkMode() {
        setupAntigravity()
        signIn(); openSession()
        compose.onNodeWithTag("composer-context").performClick()
        await { has(hasTestTag("composer-context-sheet")) }
        await { has(hasTestTag("composer-usage-bar-gemini-weekly")) }
        saveSheetShot("antigravity-dark")
    }
}
