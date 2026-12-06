package io.orbitd.android.reader

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.cards.NeedsYouGlyph
import io.orbitd.android.cards.ReaderSide
import io.orbitd.android.cards.WaitingBelow
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.directory.ProjectSessionsButton
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Verifies the iOS-aligned floating session header bar (`SessionFloatingHeaderBar`) layout, centering,
 * non-overlapping behavior on a narrow 360 dp phone with grouped project+menu trailing controls, and
 * renders light/dark verification snapshots when `$ORBIT_HEADER_SHOTS` is set.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w360dp-h640dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SessionHeaderBarTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private fun shot(name: String) {
        val dir = System.getenv("ORBIT_HEADER_SHOTS")?.takeIf { it.isNotBlank() } ?: return
        compose.waitForIdle()
        val out = File(dir).apply { mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width.coerceAtLeast(1), view.height.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(out, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun sampleQuestion(text: String) = TranscriptRow(
        RunEvent(seq = 1, type = "user", ts = "2026-12-07T07:00:00Z", payload = buildJsonObject { put("text", text) })
    )

    @Composable
    private fun SampleHost(
        dark: Boolean = false,
        projectCount: Int? = null,
        projectActive: Boolean = false,
        center: @Composable () -> Unit = {},
    ) {
        OrbitTheme(darkTheme = dark) {
            Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
                Column(
                    Modifier.fillMaxSize().padding(start = 16.dp, end = 16.dp, top = SESSION_HEADER_CLEARANCE),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text("First visible line below the floating session header.", style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                    Text("Transcript content scrolls cleanly behind the floating circular and capsule pills.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                SessionFloatingHeaderBar(
                    modifier = Modifier.align(Alignment.TopCenter).testTag("app-bar"),
                    leading = {
                        SessionHeaderCircleButton("Back", onClick = {}) {
                            Icon(painterResource(R.drawable.ic_chevron_back), null, Modifier.size(20.dp))
                        }
                    },
                    center = center,
                    trailing = {
                        if (projectCount != null) ProjectSessionsButton(projectCount, projectActive) {}
                        Box(Modifier.size(SESSION_HEADER_PILL_HEIGHT).testTag("more-trigger"), contentAlignment = Alignment.Center) {
                            Icon(painterResource(R.drawable.ic_more_horiz), "Session actions", Modifier.size(20.dp))
                        }
                    },
                )
            }
        }
    }

    @Test fun questionCapsuleIsCenteredBetweenSymmetricSidePills() {
        compose.setContent {
            SampleHost(center = { QuestionCapsule(sampleQuestion("Optimize the session header")) {} })
        }
        compose.waitForIdle()
        shot("header-question-light")
        val bar = compose.onNodeWithTag("app-bar").fetchSemanticsNode().boundsInRoot
        val back = compose.onNodeWithContentDescription("Back").fetchSemanticsNode().boundsInRoot
        val more = compose.onNodeWithTag("more-trigger").fetchSemanticsNode().boundsInRoot
        val capsule = compose.onNodeWithTag("question-capsule").fetchSemanticsNode().boundsInRoot
        assertEquals("center capsule sits horizontally centered in the bar", bar.center.x, capsule.center.x, 2f)
        assertTrue("center capsule clears leading back pill", capsule.left > back.right)
        assertTrue("center capsule clears trailing menu pill", capsule.right < more.left)
        assertEquals("capsule matches 40 dp pill height", with(compose.density) { SESSION_HEADER_PILL_HEIGHT.toPx() }, capsule.height, 1f)
    }

    @Test fun waitingCapsuleAndGroupedProjectPillDoNotOverlapOnNarrowPhone() {
        val waiting = WaitingBelow(count = 1, text = "1 waiting below", rowId = "approval:1",
            glyph = NeedsYouGlyph.HAND, side = ReaderSide.BELOW)
        compose.setContent {
            SampleHost(projectCount = 36, projectActive = false, center = { WaitingCapsule(waiting) {} })
        }
        compose.waitForIdle()
        shot("header-waiting-project-light")
        val back = compose.onNodeWithContentDescription("Back").fetchSemanticsNode().boundsInRoot
        val project = compose.onNodeWithTag("project-sessions-button").fetchSemanticsNode().boundsInRoot
        val more = compose.onNodeWithTag("more-trigger").fetchSemanticsNode().boundsInRoot
        val capsule = compose.onNodeWithTag("waiting-capsule").fetchSemanticsNode().boundsInRoot
        assertTrue("waiting capsule clears leading back pill", capsule.left >= back.right)
        assertTrue("waiting capsule clears grouped project pill", capsule.right <= project.left)
        assertTrue("project button sits immediately left of ⋯ inside the shared pill", project.right <= more.left + 1f)
        assertEquals("project button and ⋯ share the same vertical center", project.center.y, more.center.y, 1f)
    }

    @Test fun darkThemeHeaderRendersCleanlyWithHandingOverAndActiveProjectSpinner() {
        compose.setContent {
            SampleHost(dark = true, projectCount = 12, projectActive = true, center = { HandingOverCapsule() })
        }
        compose.waitForIdle()
        shot("header-handing-over-dark")
        compose.onNodeWithTag("handing-over-capsule").assertIsDisplayed()
        compose.onNodeWithTag("project-sessions-button-active", useUnmergedTree = true).assertExists()
    }
}
