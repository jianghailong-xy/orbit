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
import androidx.compose.runtime.CompositionLocalProvider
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
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.jsonObject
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
 * Verifies the Background parking bar (`BackgroundTray`) matches iOS `BackgroundTrayView`:
 * 16dp horizontal gutter (aligned with the worktree bar and composer), neutral `onSurface` fill/border
 * (iOS `composerBandCard`), 30dp folded/open header height, 31dp opened process row height (even with Stop),
 * and no legacy `DetailFold("Background work · ...")` dump left in `SessionCards.kt`.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class BackgroundTrayRenderingTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun obj(json: String) = Wire.json.parseToJsonElement(json).jsonObject
    private fun ago(seconds: Long) = Instant.now().minusSeconds(seconds).toString()

    private val sampleProcs by lazy {
        listOf(
            obj("""{"shellId":"bgj_watch","kind":"job","toolUseId":"tu_1","command":"gh run watch 47725390169","description":"Watch release run 47725390169","startedSeq":20,"startedTs":"${ago(180)}","status":"running","stoppable":true,"latestOutput":"✓ build-ios\n* build-android"}"""),
            obj("""{"shellId":"sh_tests","kind":"shell","toolUseId":"tu_2","command":"./gradlew :app:testDebugUnitTest","description":"Android unit tests","startedSeq":10,"startedTs":"${ago(600)}","status":"done","endedAt":"${ago(60)}","latestOutput":"BUILD SUCCESSFUL"}"""),
        )
    }

    @Test fun foldedLineMatchesIosHeightAndBandGutter() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            BackgroundTray(sampleProcs, clearedAt = ago(3600), sessionLive = true)
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val density = compose.activity.resources.displayMetrics.density
        val cardBounds = compose.onNodeWithTag("background-tray").getUnclippedBoundsInRoot()
        val lineBounds = compose.onNodeWithTag("background-tray:row").getUnclippedBoundsInRoot()
        val branchBounds = compose.onNodeWithTag("ref-branch-bar").getUnclippedBoundsInRoot()

        assertEquals("left edge aligned with WorktreeBar (16dp)", branchBounds.left.value, cardBounds.left.value, 0.5f)
        assertEquals("right edge aligned with WorktreeBar (16dp)", branchBounds.right.value, cardBounds.right.value, 0.5f)
        assertEquals("16dp start inset", 16f, cardBounds.left.value, 0.5f)

        val lineHeightDp = lineBounds.bottom.value - lineBounds.top.value
        assertEquals("folded line height matches iOS 30pt", 30f, lineHeightDp, 1.5f)

        val bmp = captureBitmap()
        val sampleX = ((cardBounds.left.value + 6f) * density).toInt()
        val sampleY = ((cardBounds.top.value + 6f) * density).toInt()
        val pixel = bmp.getPixel(sampleX, sampleY)
        val r = (pixel shr 16) and 0xFF
        val g = (pixel shr 8) and 0xFF
        val b = pixel and 0xFF
        assertTrue("card fill should be neutral, not blue-tinted (rgb=$r,$g,$b)", kotlin.math.abs(b - r) <= 4)
        save(bmp, "folded-light")
        bmp.recycle()
    }

    @Test fun openedHeaderAndRowsMatchIosCompactHeightAndLightDarkRenders() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalJobCards provides JobCards(stop = {})) {
                            Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                                BackgroundTray(sampleProcs, clearedAt = ago(3600), sessionLive = true)
                                ReferenceBranchBar()
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("background-tray:row").performClick()
        compose.waitForIdle()

        val headerBounds = compose.onNodeWithTag("background-tray:header").getUnclippedBoundsInRoot()
        assertEquals("open header height matches iOS 30pt", 30f, headerBounds.bottom.value - headerBounds.top.value, 1.5f)

        val jobRowBounds = compose.onNodeWithTag("background-proc:bgj_watch").getUnclippedBoundsInRoot()
        assertEquals("opened row with Stop stays compact (~31dp)", 31f, jobRowBounds.bottom.value - jobRowBounds.top.value, 2.5f)

        val shellRowBounds = compose.onNodeWithTag("background-proc:sh_tests").getUnclippedBoundsInRoot()
        assertEquals("opened row height matches iOS (~31dp)", 31f, shellRowBounds.bottom.value - shellRowBounds.top.value, 2.5f)

        val lightBmp = captureBitmap()
        save(lightBmp, "open-light")
        lightBmp.recycle()

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = true) {
                    Surface(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalJobCards provides JobCards(stop = {})) {
                            Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                                BackgroundTray(sampleProcs, clearedAt = ago(3600), sessionLive = true)
                                ReferenceBranchBar()
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val darkFoldedBmp = captureBitmap()
        save(darkFoldedBmp, "folded-dark")
        darkFoldedBmp.recycle()
        compose.onNodeWithTag("background-tray:row").performClick()
        compose.waitForIdle()
        val darkOpenBmp = captureBitmap()
        save(darkOpenBmp, "open-dark")
        darkOpenBmp.recycle()
    }

    @Test fun usesNeutralSurfaceAndNoLegacyTranscriptDumpInSource() {
        val root = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .first { File(it, "app/src/main/kotlin/io/orbitd/android/reader/BackgroundTray.kt").isFile }
        val tray = File(root, "app/src/main/kotlin/io/orbitd/android/reader/BackgroundTray.kt").readText()
        assertFalse("does not tint card background with accent primary", tray.contains(".background(accent.copy("))
        assertFalse("does not tint card border with accent primary", tray.contains(".border(1.dp, accent.copy("))

        val cards = File(root, "app/src/main/kotlin/io/orbitd/android/cards/SessionCards.kt").readText()
        assertFalse("SessionCards no longer dumps Background work folds into the transcript",
            cards.contains("DetailFold(\"Background work"))
    }

    @Composable
    private fun ReferenceBranchBar() {
        val shape = RoundedCornerShape(8.dp)
        val ink = MaterialTheme.colorScheme.onSurface
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 6.dp).clip(shape)
            .background(ink.copy(alpha = 0.04f)).border(1.dp, ink.copy(alpha = 0.1f), shape).testTag("ref-branch-bar")) {
            Row(Modifier.padding(horizontal = 10.dp, vertical = 3.dp).heightIn(min = 24.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("orbit/load-...-ios-742aa5  8 commits · +5730 -108", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 1)
            }
        }
    }

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/background-tray").also { it.mkdirs() }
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
}
