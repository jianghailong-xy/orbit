package io.orbitd.android.navigation

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.wiki.PageBar
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class PageTransitionTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun classifiesPushPopCrossfadeAndInPlaceStackUpdates() {
        val w1 = OrbitRoute(Destination.WORKSPACE, "w1", "w1")
        val f1 = OrbitRoute(Destination.FOLDER, "f1", "w1")
        val s1 = OrbitRoute(Destination.SESSION, "s1", "w1")
        val s2 = OrbitRoute(Destination.SESSION, "s2", "w1")
        val t1 = OrbitRoute(Destination.TASK, "t1")
        val tasks = OrbitRoute(Destination.TASKS)

        val nav0 = OrbitNavigation().bindAccount("s|u").select("w1", w1)
        val e0 = null.advanceTo(nav0)
        assertEquals(RouteTransitionKind.CROSSFADE, e0.kind)
        assertEquals(0f, e0.zIndex)
        assertFalse(e0.canGoBack)

        // Push folder: deeper in same section -> PUSH with higher zIndex.
        val nav1 = nav0.push(f1)
        val e1 = e0.advanceTo(nav1)
        assertEquals(RouteTransitionKind.PUSH, e1.kind)
        assertTrue(e1.zIndex > e0.zIndex)
        assertTrue(e1.canGoBack)

        // Push session, then task over session: fromSessionId is snapshotted.
        val nav2 = nav1.push(s1)
        val e2 = e1.advanceTo(nav2)
        assertEquals(RouteTransitionKind.PUSH, e2.kind)
        assertTrue(e2.zIndex > e1.zIndex)

        val nav3 = nav2.push(t1)
        val e3 = e2.advanceTo(nav3)
        assertEquals(RouteTransitionKind.PUSH, e3.kind)
        assertTrue(e3.zIndex > e2.zIndex)
        assertEquals("s1", e3.fromSessionId)

        // Pop back to session: shallower in same section -> POP with lower zIndex so exiting task stays on top.
        val nav4 = nav3.back()
        val e4 = e3.advanceTo(nav4)
        assertEquals(RouteTransitionKind.POP, e4.kind)
        assertTrue(e4.zIndex < e3.zIndex)
        assertNull(e4.fromSessionId)

        // replaceTop (e.g. draft -> session or session swap): same depth in same section -> CROSSFADE on top.
        val nav5 = nav4.replaceTop(s2)
        val e5 = e4.advanceTo(nav5)
        assertEquals(RouteTransitionKind.CROSSFADE, e5.kind)
        assertTrue(e5.zIndex > e4.zIndex)

        // underFolder: top route unchanged, stack grows underneath -> key/kind/zIndex stay unchanged, canGoBack/depth update.
        val extSession = OrbitNavigation().bindAccount("s|u").land("other", OrbitRoute(Destination.SESSION, "s9", origin = Origin.EXTERNAL))
        val extEntry = null.advanceTo(extSession)
        assertFalse(extEntry.canGoBack)
        val withFolder = extSession.underFolder("w1", "f1", "open")
        val updatedEntry = extEntry.advanceTo(withFolder)
        assertEquals(extEntry.key, updatedEntry.key)
        assertEquals(extEntry.zIndex, updatedEntry.zIndex)
        assertTrue(updatedEntry.canGoBack)
        assertEquals(3, updatedEntry.depth)

        // Drawer switch to another section: CROSSFADE on top regardless of stack depth.
        val nav6 = nav5.select("Tasks", tasks)
        val e6 = e5.advanceTo(nav6)
        assertEquals(RouteTransitionKind.CROSSFADE, e6.kind)
        assertTrue(e6.zIndex > e5.zIndex)
        assertFalse(e6.canGoBack)
    }

    @Test fun pushAndPopAnimateHorizontallyAndSettleCleanly() {
        val w1 = OrbitRoute(Destination.WORKSPACE, "w1", "w1")
        val s1 = OrbitRoute(Destination.SESSION, "s1", "w1")
        var nav by mutableStateOf(OrbitNavigation().bindAccount("s|u").select("w1", w1))

        compose.mainClock.autoAdvance = false
        compose.setContent {
            val entry = rememberPageTransitionEntry(nav)
            val activeKind by rememberUpdatedState(entry.kind)
            val layoutDirection = LocalLayoutDirection.current
            Box(Modifier.size(400.dp, 800.dp)) {
                AnimatedContent(
                    targetState = entry,
                    modifier = Modifier.fillMaxSize(),
                    transitionSpec = { pageTransitionSpec(targetState, layoutDirection) },
                    contentKey = { it.key },
                    label = "test-page-transition",
                ) { page ->
                    PageTransitionSlot(entry = page, activeKind = { activeKind }, backgroundColor = Color.White) {
                        Box(Modifier.fillMaxSize().testTag("page:${page.route.id}")) {
                            Text("Page ${page.route.id}")
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.advanceTimeByFrame()
        compose.waitForIdle()
        compose.onNodeWithTag("page:w1").assertIsDisplayed()
        assertEquals(0f, compose.onNodeWithTag("page:w1").fetchSemanticsNode().positionInRoot.x, 0.5f)

        // Push s1: mid-animation s1 is sliding in from the right (x > 0) and w1 semantics are cleared while exiting.
        compose.runOnUiThread { nav = nav.push(s1) }
        compose.waitForIdle()
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.advanceTimeBy(80)
        compose.waitForIdle()
        val midPushX = compose.onNodeWithTag("page:s1").fetchSemanticsNode().positionInRoot.x
        assertTrue("Expected incoming page to be displaced right mid-push, was $midPushX", midPushX > 1f)
        compose.onNodeWithTag("page:w1").assertDoesNotExist()

        // After push finishes, s1 rests cleanly at x = 0.
        compose.mainClock.advanceTimeBy(400)
        compose.waitForIdle()
        assertEquals(0f, compose.onNodeWithTag("page:s1").fetchSemanticsNode().positionInRoot.x, 0.5f)

        // Pop back to w1: mid-animation w1 is parallax-returning from the left (x < 0) and s1 semantics are cleared.
        compose.runOnUiThread { nav = nav.back() }
        compose.waitForIdle()
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.advanceTimeBy(80)
        compose.waitForIdle()
        val midPopX = compose.onNodeWithTag("page:w1").fetchSemanticsNode().positionInRoot.x
        assertTrue("Expected returning page to be parallax-offset left mid-pop, was $midPopX", midPopX < -1f)
        compose.onNodeWithTag("page:s1").assertDoesNotExist()

        // After pop finishes, w1 rests cleanly at x = 0.
        compose.mainClock.advanceTimeBy(400)
        compose.waitForIdle()
        assertEquals(0f, compose.onNodeWithTag("page:w1").fetchSemanticsNode().positionInRoot.x, 0.5f)
    }

    @Test fun pageBarIsolatesConcurrentRoutesDuringTransition() {
        val routeA = OrbitRoute(Destination.FOLDER, "f1", "w1")
        val routeB = OrbitRoute(Destination.SESSION, "s1", "w1")
        var showA by mutableStateOf(true)
        var showB by mutableStateOf(false)

        compose.setContent {
            if (showA) {
                PageBar.Bind(routeA, title = "Folder A", floats = false, actions = { Text("Action A") })
            }
            if (showB) {
                PageBar.Bind(routeB, title = "Session B", floats = true, actions = { Text("Action B") })
            }
            Row {
                PageBar.Title(routeA) { Text("Fallback A") }
                PageBar.Title(routeB) { Text("Fallback B") }
                PageBar.Actions(routeA, this)
                PageBar.Actions(routeB, this)
            }
        }
        compose.waitForIdle()
        assertEquals("Folder A", PageBar.title(routeA))
        assertFalse(PageBar.floats(routeA))

        // Mount routeB concurrently (as AnimatedContent does during a transition): routeA keeps its bar intact.
        showB = true
        compose.waitForIdle()
        assertEquals("Folder A", PageBar.title(routeA))
        assertFalse(PageBar.floats(routeA))
        assertEquals("Session B", PageBar.title(routeB))
        assertTrue(PageBar.floats(routeB))
        compose.onNodeWithText("Action A").assertExists()
        compose.onNodeWithText("Action B").assertExists()

        // Dispose routeA when exit finishes: routeB stays intact, routeA clears.
        showA = false
        compose.waitForIdle()
        assertNull(PageBar.title(routeA))
        assertEquals("Session B", PageBar.title(routeB))
        assertTrue(PageBar.floats(routeB))

        showB = false
        compose.waitForIdle()
        assertNull(PageBar.title(routeB))
        assertFalse(PageBar.floats(routeB))
    }
}
