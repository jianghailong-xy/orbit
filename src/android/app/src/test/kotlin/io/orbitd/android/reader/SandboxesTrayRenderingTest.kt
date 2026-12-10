package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant

/**
 * Verifies the Sandboxes parking bar (`SandboxesTray`) matches iOS `SessionSandboxesBand` and the
 * sibling composer-band cards (`SessionAgentsCard`, `BackgroundTray`, `SessionTasksCard`, `WorktreeBar`):
 * 16dp horizontal gutter, neutral `onSurface` fill/border (iOS `composerBandCard`, not accent-tinted),
 * and 30dp folded/open header height.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class SandboxesTrayRenderingTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val fixture: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, FIXTURE) }.firstOrNull { it.isFile }
        assertNotNull("$FIXTURE was not found", file)
        Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }

    private val sessionId: String get() = fixture["sessions"]!!.jsonObject.keys.first()
    private val list: List<JsonObject> get() = fixture["list"]!!.jsonArray.map { it.jsonObject }
    private val capturedNow: Instant
        get() {
            val running = list.single { it["diskGiB"]!!.jsonPrimitive.content == "10" }
            return Instant.parse(running["createdAt"]!!.jsonPrimitive.content).plusSeconds(60)
        }

    private class FakeDoor(private val answer: List<JsonObject>?) : SandboxDoor {
        override suspend fun list(): List<JsonObject>? = answer
        override suspend fun stop(id: String) = Unit
    }

    @Test fun foldedLineMatchesIosHeightBandGutterAndNeutralSurface() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            SandboxesTray(FakeDoor(list), sessionId, clock = { capturedNow })
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("sandboxes-tray").fetchSemanticsNodes().isNotEmpty()
        }
        compose.waitForIdle()
        val density = compose.activity.resources.displayMetrics.density
        val cardBounds = compose.onNodeWithTag("sandboxes-tray").getUnclippedBoundsInRoot()
        val lineBounds = compose.onNodeWithTag("sandboxes-tray:row").getUnclippedBoundsInRoot()
        val branchBounds = compose.onNodeWithTag("ref-branch-bar").getUnclippedBoundsInRoot()

        assertEquals("left edge aligned with WorktreeBar (16dp)", branchBounds.left.value, cardBounds.left.value, 0.5f)
        assertEquals("right edge aligned with WorktreeBar (16dp)", branchBounds.right.value, cardBounds.right.value, 0.5f)
        assertEquals("16dp start inset", 16f, cardBounds.left.value, 0.5f)

        val lineHeightDp = lineBounds.bottom.value - lineBounds.top.value
        assertEquals("folded line height matches iOS 30pt", 30f, lineHeightDp, 1.5f)

        val bmp = captureBitmap()
        val sandboxPixel = bmp.getPixel(
            ((cardBounds.left.value + 6f) * density).toInt(),
            ((cardBounds.top.value + 6f) * density).toInt(),
        )
        val branchPixel = bmp.getPixel(
            ((branchBounds.left.value + 6f) * density).toInt(),
            ((branchBounds.top.value + 6f) * density).toInt(),
        )
        val r = (sandboxPixel shr 16) and 0xFF
        val g = (sandboxPixel shr 8) and 0xFF
        val b = sandboxPixel and 0xFF
        assertTrue("card fill should be neutral, not blue-tinted (rgb=$r,$g,$b)", kotlin.math.abs(b - r) <= 4)
        assertEquals("card fill matches sibling composer band card", branchPixel, sandboxPixel)
        save(bmp, "folded-light")
        bmp.recycle()
    }

    @Test fun openedHeaderMatchesIosCompactHeightAndLightDarkRenders() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            SandboxesTray(FakeDoor(list), sessionId, clock = { capturedNow })
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("sandboxes-tray:row").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("sandboxes-tray:row").performClick()
        compose.waitForIdle()

        val headerBounds = compose.onNodeWithTag("sandboxes-tray:header").getUnclippedBoundsInRoot()
        assertEquals("open header height matches iOS 30pt", 30f, headerBounds.bottom.value - headerBounds.top.value, 1.5f)

        val lightBmp = captureBitmap()
        save(lightBmp, "open-light")
        lightBmp.recycle()

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = true) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            SandboxesTray(FakeDoor(list), sessionId, clock = { capturedNow })
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("sandboxes-tray:row").fetchSemanticsNodes().isNotEmpty()
        }
        compose.waitForIdle()
        val darkFoldedBmp = captureBitmap()
        save(darkFoldedBmp, "folded-dark")
        darkFoldedBmp.recycle()
        compose.onNodeWithTag("sandboxes-tray:row").performClick()
        compose.waitForIdle()
        val darkOpenBmp = captureBitmap()
        save(darkOpenBmp, "open-dark")
        darkOpenBmp.recycle()
    }

    @Test fun usesNeutralSurfaceInSource() {
        val root = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .first { File(it, "app/src/main/kotlin/io/orbitd/android/reader/SandboxesTray.kt").isFile }
        val tray = File(root, "app/src/main/kotlin/io/orbitd/android/reader/SandboxesTray.kt").readText()
        assertFalse("does not tint card background with accent primary", tray.contains(".background(accent.copy("))
        assertFalse("does not tint card border with accent primary", tray.contains(".border(1.dp, accent.copy("))
    }

    @Composable
    private fun ReferenceBranchBar() {
        val shape = RoundedCornerShape(8.dp)
        val ink = MaterialTheme.colorScheme.onSurface
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 6.dp).clip(shape)
            .background(ink.copy(alpha = 0.04f)).border(1.dp, ink.copy(alpha = 0.1f), shape).testTag("ref-branch-bar")) {
            Row(Modifier.padding(horizontal = 10.dp, vertical = 3.dp).heightIn(min = 24.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("orbit/sandboxes-...  5 commits · +832 -120", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 1)
            }
        }
    }

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/sandboxes-tray").also { it.mkdirs() }
    }

    private fun captureBitmap(): Bitmap {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        assertTrue(view.width > 0 && view.height > 0)
        return Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }

    private fun save(bitmap: Bitmap, name: String) {
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        const val FIXTURE = "src/web/src/test/sandboxPayloads.json"
    }
}
