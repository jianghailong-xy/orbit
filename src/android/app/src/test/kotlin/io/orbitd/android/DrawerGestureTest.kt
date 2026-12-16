package io.orbitd.android

import androidx.activity.BackEventCompat
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.navigation.OrbitDrawerShell
import io.orbitd.android.navigation.OrbitDrawerState
import io.orbitd.android.navigation.rememberOrbitDrawerState
import io.orbitd.android.ui.OrbitTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class DrawerGestureTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun slowDragPastHalfwayOpensDrawerWithoutAFling() = slowDrag(0.9f, shouldOpen = true)
    @Test fun slowDragBeforeHalfwayKeepsDrawerClosed() = slowDrag(0.45f, shouldOpen = false)

    @Test fun closedDrawerIsOffScreenAndAPressOnThePagePeekClosesIt() {
        val drawer = shell()
        compose.onNodeWithText("Navigation").assertIsNotDisplayed()
        compose.onNodeWithTag("drawer-scrim").assertDoesNotExist()
        compose.runOnIdle { scope.launch { drawer.open() } }
        compose.waitForIdle()
        compose.runOnIdle { assertTrue(drawer.isOpen) }
        compose.onNodeWithText("Navigation").assertIsDisplayed()
        compose.onNodeWithTag("drawer-scrim").performClick()
        compose.waitForIdle()
        compose.runOnIdle { assertFalse(drawer.isOpen) }
        compose.onNodeWithText("Navigation").assertIsNotDisplayed()
    }

    @Test fun closedDrawerTakesTheLeftEdgeFromTheSystemBackGesture() {
        val drawer = shell()
        val closed = exclusionRects()
        assertEquals("One strip on the left edge, within Android's 200 dp per-edge cap", 1, closed.size)
        val density = compose.activity.resources.displayMetrics.density
        assertEquals(0, closed[0].left)
        assertTrue(closed[0].width() >= (24 * density).toInt() - 1)
        assertTrue(closed[0].height() <= (200 * density).toInt() + 1)
        compose.runOnIdle { scope.launch { drawer.open() } }
        compose.waitForIdle()
        assertTrue("Open, the edge goes Back again", exclusionRects().isEmpty())
    }

    @Test fun disabledGesturesReleaseTheLeftEdgeAndBlockSwipeToOpen() {
        val drawer = shell(gesturesEnabled = false)
        assertTrue("With gestures off (pushed page), the left edge belongs to system Back", exclusionRects().isEmpty())
        compose.onAllNodesWithTag("drawer-edge").assertCountEquals(0)
        compose.onRoot().performTouchInput {
            down(Offset(width * 0.1f, height * 0.5f))
            moveTo(Offset(width * 0.9f, height * 0.5f), delayMillis = 1_500)
            advanceEventTime(500)
            up()
        }
        compose.runOnIdle {
            assertFalse("Swiping right with gestures disabled must not open the drawer", drawer.isOpen)
            assertEquals(0f, drawer.progress, 0.001f)
        }
        compose.onNodeWithText("Navigation").assertIsNotDisplayed()
    }

    @Test fun disablingGesturesMidDragSettlesTheDrawerClosed() {
        var enabled by mutableStateOf(true)
        lateinit var drawer: OrbitDrawerState
        compose.activityRule.scenario.onActivity { activity -> activity.setContent {
            OrbitTheme {
                drawer = rememberOrbitDrawerState()
                scope = rememberCoroutineScope()
                OrbitDrawerShell(drawer, gesturesEnabled = enabled, drawer = { Text("Navigation") }) {
                    Text("Directory", Modifier.fillMaxSize())
                }
            }
        } }
        compose.waitForIdle()
        compose.onRoot().performTouchInput {
            down(Offset(width * 0.1f, height * 0.5f))
            moveTo(Offset(width * 0.4f, height * 0.5f), delayMillis = 300)
        }
        compose.runOnIdle { assertTrue("Mid-drag peek is open", drawer.progress > 0f) }
        compose.runOnIdle { enabled = false }
        compose.waitForIdle()
        compose.runOnIdle {
            assertFalse(drawer.isOpen)
            assertEquals(0f, drawer.progress, 0.001f)
        }
        assertTrue("Edge exclusion is released once gestures turn off", exclusionRects().isEmpty())
    }

    @Test fun leftEdgeBackSwipeAtARootPullsTheDrawerOutInsteadOfLeaving() {
        val drawer = shell()
        val back = compose.activity.onBackPressedDispatcher
        compose.runOnIdle {
            back.dispatchOnBackStarted(backEvent(0f, BackEventCompat.EDGE_LEFT))
            back.dispatchOnBackProgressed(backEvent(0.5f, BackEventCompat.EDGE_LEFT))
        }
        compose.runOnIdle { assertEquals("The drawer follows the swipe", 0.5f, drawer.progress, 0.01f) }
        compose.runOnIdle { back.onBackPressed() }
        compose.waitForIdle()
        compose.runOnIdle {
            assertTrue(drawer.isOpen)
            assertEquals(1f, drawer.progress, 0.001f)
            assertFalse(shadowOf(compose.activity).isFinishing)
        }
    }

    @Test fun cancelledLeftEdgeBackSwipeLeavesTheDrawerClosed() {
        val drawer = shell()
        val back = compose.activity.onBackPressedDispatcher
        compose.runOnIdle {
            back.dispatchOnBackStarted(backEvent(0f, BackEventCompat.EDGE_LEFT))
            back.dispatchOnBackProgressed(backEvent(0.3f, BackEventCompat.EDGE_LEFT))
        }
        compose.runOnIdle { back.dispatchOnBackCancelled() }
        compose.waitForIdle()
        compose.runOnIdle {
            assertFalse(drawer.isOpen)
            assertEquals(0f, drawer.progress, 0.001f)
        }
    }

    @Test fun rightEdgeBackSwipeAtARootStillLeavesTheApp() {
        val drawer = shell()
        val back = compose.activity.onBackPressedDispatcher
        compose.runOnIdle {
            back.dispatchOnBackStarted(backEvent(0f, BackEventCompat.EDGE_RIGHT))
            back.dispatchOnBackProgressed(backEvent(0.5f, BackEventCompat.EDGE_RIGHT))
        }
        compose.runOnIdle { assertEquals("A right-edge swipe leaves the drawer alone", 0f, drawer.progress, 0.001f) }
        compose.runOnIdle { back.onBackPressed() }
        compose.waitForIdle()
        compose.runOnIdle {
            assertFalse(drawer.isOpen)
            assertTrue("Back from the right edge moves the app to the background", shadowOf(compose.activity).isTaskMovedToBack)
        }
    }

    private fun backEvent(progress: Float, edge: Int) = BackEventCompat(0f, 0f, progress, edge)

    private fun exclusionRects(): List<Rect> {
        fun collect(view: View): List<Rect> = view.systemGestureExclusionRects +
            ((view as? ViewGroup)?.let { group -> (0 until group.childCount).flatMap { collect(group.getChildAt(it)) } } ?: emptyList())
        return compose.runOnIdle { collect(compose.activity.window.decorView) }
    }

    private lateinit var scope: CoroutineScope

    private fun shell(gesturesEnabled: Boolean = true): OrbitDrawerState {
        lateinit var drawer: OrbitDrawerState
        compose.activityRule.scenario.onActivity { activity -> activity.setContent {
            OrbitTheme {
                drawer = rememberOrbitDrawerState()
                scope = rememberCoroutineScope()
                OrbitDrawerShell(drawer, gesturesEnabled = gesturesEnabled, drawer = { Text("Navigation") }) {
                    Text("Directory", Modifier.fillMaxSize())
                }
            }
        } }
        compose.waitForIdle()
        return drawer
    }

    private fun slowDrag(endFraction: Float, shouldOpen: Boolean) {
        val drawer = shell()
        compose.onRoot().performTouchInput {
            down(Offset(width * 0.1f, height * 0.5f))
            moveTo(Offset(width * endFraction, height * 0.5f), delayMillis = 1_500)
            advanceEventTime(500)
            up()
        }
        compose.runOnIdle {
            if (shouldOpen) assertTrue("Crossing the midpoint must open even with no fling velocity", drawer.isOpen)
            else assertFalse("Releasing before the midpoint must keep the drawer closed", drawer.isOpen)
        }
    }
}
