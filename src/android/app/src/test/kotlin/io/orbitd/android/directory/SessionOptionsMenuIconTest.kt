package io.orbitd.android.directory

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import io.orbitd.android.R
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import kotlin.math.abs
import kotlin.math.roundToInt
import org.junit.Assert.assertTrue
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
 * Verifies that [SessionOptionsMenu]'s active filter icon (`ic_filter_on`, shown on Completed,
 * Trash, and tag-filtered lists) actually punches out its three horizontal bars instead of
 * rendering as a solid tinted circle under Material 3 `Icon` SrcIn tinting.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h240dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SessionOptionsMenuIconTest {
    @get:Rule(order = 0)
    val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }

    @get:Rule(order = 1)
    val compose = createComposeRule()

    @Test fun completedAndTrashMenuIconsKeepThreeCutoutBarsLight() {
        verifyIconCutouts(darkTheme = false)
    }

    @Test fun completedAndTrashMenuIconsKeepThreeCutoutBarsDark() {
        verifyIconCutouts(darkTheme = true)
    }

    @OptIn(ExperimentalMaterial3Api::class)
    private fun verifyIconCutouts(darkTheme: Boolean) {
        var rootView: android.view.View? = null
        compose.setContent {
            OrbitTheme(darkTheme = darkTheme) {
                rootView = LocalView.current
                Column(Modifier.background(MaterialTheme.colorScheme.surface)) {
                    for (view in listOf(SessionView.OPEN, SessionView.COMPLETED, SessionView.TRASH)) {
                        TopAppBar(
                            title = {
                                Column {
                                    Text("orbit-ws01", style = MaterialTheme.typography.titleMedium)
                                    if (view != SessionView.OPEN) {
                                        Text(view.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            },
                            actions = {
                                SessionOptionsMenu(
                                    view = view,
                                    tags = emptyList(),
                                    tag = null,
                                    byTag = false,
                                    onView = {},
                                    onTag = {},
                                    onByTag = {},
                                    onNewFolder = {},
                                    onSettings = {},
                                )
                                IconButton(onClick = {}) {
                                    Icon(painterResource(R.drawable.ic_compose), "Start a new session with orbit-ws01")
                                }
                            },
                        )
                    }
                }
            }
        }
        compose.waitForIdle()

        val view = checkNotNull(rootView)
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))

        val surfaceBg = bitmap.getPixel(2, 2)
        val density = RuntimeEnvironment.getApplication().resources.displayMetrics.density

        // Open draws the outline bars (ic_filter) with transparent interior above/below the bars.
        val openBounds = compose.onNodeWithContentDescription(SessionListCopy.scope(SessionView.OPEN)).fetchSemanticsNode().boundsInRoot
        val openCx = openBounds.center.x.roundToInt()
        val openIconTop = openBounds.center.y - 12f * density
        for (vy in listOf(4.0f, 9.5f, 14.5f, 20.0f)) {
            val px = bitmap.getPixel(openCx, (openIconTop + vy * density).roundToInt())
            assertTrue(
                "Open (${if (darkTheme) "dark" else "light"}) expected transparent background at viewport y=$vy (px=${hex(px)}, bg=${hex(surfaceBg)})",
                colorDistance(px, surfaceBg) < 30,
            )
        }
        for (vy in listOf(7.0f, 12.0f, 17.0f)) {
            val px = bitmap.getPixel(openCx, (openIconTop + vy * density).roundToInt())
            assertTrue(
                "Open (${if (darkTheme) "dark" else "light"}) expected stroked bar at viewport y=$vy (px=${hex(px)}, bg=${hex(surfaceBg)})",
                colorDistance(px, surfaceBg) > 60,
            )
        }

        for (scope in listOf(SessionView.COMPLETED, SessionView.TRASH)) {
            val bounds = compose.onNodeWithContentDescription(SessionListCopy.scope(scope)).fetchSemanticsNode().boundsInRoot
            val cx = bounds.center.x.roundToInt()
            val cy = bounds.center.y.roundToInt()
            // Icon is 24dp centered inside the 48dp IconButton. Viewport is 24x24, so 1 viewport unit == density px.
            val iconTop = cy - 12f * density

            // Along x = 12 in the 24x24 viewport:
            // Filled circle bands: y = 5.0, 10.25, 13.75, 19.0
            // Cut-out horizontal bars: y = 8.5, 12.0, 15.5
            for (vy in listOf(5.0f, 10.25f, 13.75f, 19.0f)) {
                val py = (iconTop + vy * density).roundToInt()
                val px = bitmap.getPixel(cx, py)
                assertTrue(
                    "${scope.label} (${if (darkTheme) "dark" else "light"}) expected filled circle at viewport y=$vy (px=${hex(px)}, bg=${hex(surfaceBg)})",
                    colorDistance(px, surfaceBg) > 60,
                )
            }
            for (vy in listOf(8.5f, 12.0f, 15.5f)) {
                val py = (iconTop + vy * density).roundToInt()
                val px = bitmap.getPixel(cx, py)
                assertTrue(
                    "${scope.label} (${if (darkTheme) "dark" else "light"}) expected cutout bar at viewport y=$vy (px=${hex(px)}, bg=${hex(surfaceBg)})",
                    colorDistance(px, surfaceBg) < 30,
                )
            }
        }
    }

    private fun colorDistance(a: Int, b: Int): Int =
        abs(AndroidColor.red(a) - AndroidColor.red(b)) +
            abs(AndroidColor.green(a) - AndroidColor.green(b)) +
            abs(AndroidColor.blue(a) - AndroidColor.blue(b))

    private fun hex(c: Int): String = "#%08X".format(c)
}
