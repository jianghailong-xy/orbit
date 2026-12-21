package io.orbitd.android.directory

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.SessionCapabilities
import io.orbitd.android.navigation.OrbitDrawerShell
import io.orbitd.android.navigation.rememberOrbitDrawerState
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

/** Verifies iOS-parity left/right swipe actions on session and project rows (`RowSwipeActions.kt`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = io.orbitd.android.TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RowSwipeActionsTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private fun session(
        id: String = "s1",
        title: String = "Session one",
        pinned: Boolean = false,
        canComplete: Boolean = true,
        canRestore: Boolean = true,
        membership: SessionProjectMembership? = null,
    ) = DirectorySession(
        id = id,
        title = title,
        status = "AWAITING_INPUT",
        runState = "AWAITING_INPUT",
        createdAt = "2026-10-08T08:00:00Z",
        pinnedAt = if (pinned) "2026-10-08T09:00:00Z" else null,
        capabilities = SessionCapabilities(canComplete = canComplete, canRestore = canRestore),
        projectMembership = membership,
    )

    @Test fun swipeCopyMatchesIosSessionRowActions() {
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }
            .first { File(it, "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionRowActions.swift").isFile }
        val swift = File(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionRowActions.swift").readText()
        val expected = mapOf(
            SessionSwipeCopy.COMPLETE to Sessions.listComplete,
            SessionSwipeCopy.MOVE_TO_OPEN to Sessions.listMoveToOpen,
            SessionSwipeCopy.PIN to Sessions.listPin,
            SessionSwipeCopy.UNPIN to Sessions.listUnpin,
            SessionSwipeCopy.SHARE to Sessions.listShare,
            SessionSwipeCopy.MOVE to Sessions.folderMove,
            SessionSwipeCopy.DELETE to Sessions.listDelete,
            SessionSwipeCopy.DELETE_PERMANENTLY to Sessions.listDeletePermanently,
        )
        expected.forEach { (word, key) ->
            assertEquals(OrbitL10n(UiLanguage.EN).t(key), word)
            val swiftKey = "OrbitL10n.Sessions.${key.removePrefix("sessions.")}"
            assertTrue("Swift does not say $swiftKey", Regex(Regex.escape(swiftKey) + "\\b").containsMatchIn(swift))
        }
        val declared = SessionSwipeCopy::class.java.declaredMethods.filter { it.returnType == String::class.java && it.parameterCount == 0 }
            .map { it.isAccessible = true; it.invoke(SessionSwipeCopy) as String }.toSet()
        assertEquals(declared, expected.keys)
    }

    @Test fun openSessionSwipeRightRevealsCompleteAndPinAndRunsOnTap() {
        val events = mutableListOf<String>()
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = session(),
                        view = SessionView.OPEN,
                        onComplete = { events += "complete" },
                        onRestore = { events += "restore" },
                        onPin = { events += "pin" },
                        onShare = { events += "share" },
                        onMove = { events += "move" },
                        onDelete = { events += "delete" },
                        onPurge = { events += "purge" },
                    ) {
                        SessionRow(session(), null, onOpen = { events += "open" }) {}
                    }
                }
            }
        }
        compose.waitForIdle()
        // Partial swipe right (~40% width) reveals Complete + Pin without firing full-swipe.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.1f, centerY))
            moveTo(Offset(width * 0.45f, centerY), delayMillis = 400)
            advanceEventTime(200)
            up()
        }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), events)
        val complete = compose.onNodeWithTag("session-swipe-action:complete", useUnmergedTree = true).assertExists()
        val pin = compose.onNodeWithTag("session-swipe-action:pin", useUnmergedTree = true).assertExists()
        assertTrue("Complete is outermost on the left",
            complete.fetchSemanticsNode().boundsInRoot.left < pin.fetchSemanticsNode().boundsInRoot.left)
        pin.performClick()
        compose.waitForIdle()
        assertEquals(listOf("pin"), events)
    }

    @Test fun openSessionFullSwipeRightCompletesImmediately() {
        val events = mutableListOf<String>()
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = session(),
                        view = SessionView.OPEN,
                        onComplete = { events += "complete" },
                        onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                    ) {
                        SessionRow(session(), null, onOpen = { events += "open" }) {}
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.05f, centerY))
            moveTo(Offset(width * 0.85f, centerY), delayMillis = 300)
            up()
        }
        compose.waitUntil(3_000) { events.contains("complete") }
        assertEquals(listOf("complete"), events)
    }

    @Test fun disabledCompletePreventsFullSwipe() {
        val events = mutableListOf<String>()
        val s = session(canComplete = false)
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = s,
                        view = SessionView.OPEN,
                        onComplete = { events += "complete" },
                        onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                    ) {
                        SessionRow(s, null, onOpen = {}) {}
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.05f, centerY))
            moveTo(Offset(width * 0.90f, centerY), delayMillis = 300)
            up()
        }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), events)
        compose.onNodeWithTag("session-swipe-action:complete", useUnmergedTree = true).assertIsNotEnabled()
    }

    @Test fun openSessionSwipeLeftReadsShareMoveDeleteLeftToRightAndNeverFullSwipeDeletes() {
        val events = mutableListOf<String>()
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = session(),
                        view = SessionView.OPEN,
                        onComplete = {}, onRestore = {}, onPin = {},
                        onShare = { events += "share" },
                        onMove = { events += "move" },
                        onDelete = { events += "delete" },
                        onPurge = {},
                    ) {
                        SessionRow(session(), null, onOpen = { events += "open" }) {}
                    }
                }
            }
        }
        compose.waitForIdle()
        // Even a long swipe all the way left must NOT auto-delete; it reveals Share · Move · Delete.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.95f, centerY))
            moveTo(Offset(width * 0.05f, centerY), delayMillis = 300)
            up()
        }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), events)
        val share = compose.onNodeWithTag("session-swipe-action:share", useUnmergedTree = true).assertExists()
        val move = compose.onNodeWithTag("session-swipe-action:move", useUnmergedTree = true).assertExists()
        val delete = compose.onNodeWithTag("session-swipe-action:delete", useUnmergedTree = true).assertExists()
        assertTrue("Share is leftmost", share.fetchSemanticsNode().boundsInRoot.left < move.fetchSemanticsNode().boundsInRoot.left)
        assertTrue("Move is before Delete", move.fetchSemanticsNode().boundsInRoot.left < delete.fetchSemanticsNode().boundsInRoot.left)
        delete.performClick()
        compose.waitForIdle()
        assertEquals(listOf("delete"), events)
    }

    @Test fun trashOffersOnlyMoveToOpenAndDeletePermanently() {
        val events = mutableListOf<String>()
        val s = session(pinned = true)
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = s,
                        view = SessionView.TRASH,
                        onComplete = {},
                        onRestore = { events += "restore" },
                        onPin = {},
                        onShare = {},
                        onMove = {},
                        onDelete = {},
                        onPurge = { events += "purge" },
                    ) {
                        SessionRow(s, null, deleted = true, onOpen = {}) {}
                    }
                }
            }
        }
        compose.waitForIdle()
        // Partial swipe right: Move to Open only, no Pin/Unpin.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.1f, centerY))
            moveTo(Offset(width * 0.45f, centerY), delayMillis = 400)
            advanceEventTime(200)
            up()
        }
        compose.waitForIdle()
        compose.onNodeWithTag("session-swipe-action:restore", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("session-swipe-action:pin", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithTag("session-swipe-action:unpin", useUnmergedTree = true).assertCountEquals(0)

        // Swipe left: Delete Permanently only, no Share or Move.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.9f, centerY))
            moveTo(Offset(width * 0.2f, centerY), delayMillis = 400)
            advanceEventTime(200)
            up()
        }
        compose.waitForIdle()
        val purge = compose.onNodeWithTag("session-swipe-action:purge", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("session-swipe-action:share", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithTag("session-swipe-action:move", useUnmergedTree = true).assertCountEquals(0)
        purge.performClick()
        compose.waitForIdle()
        assertEquals(listOf("purge"), events)
    }

    @Test fun projectMemberWithoutMarkHidesMoveOnSwipeLeft() {
        val member = session(membership = SessionProjectMembership("p1", "Launch", "OPEN", "TASK"))
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = member,
                        view = SessionView.OPEN,
                        hasProjectMark = false,
                        onComplete = {}, onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                    ) { SessionRow(member, null, onOpen = {}) {} }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.9f, centerY))
            moveTo(Offset(width * 0.3f, centerY), delayMillis = 300)
            up()
        }
        compose.waitForIdle()
        compose.onNodeWithTag("session-swipe-action:share", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("session-swipe-action:delete", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("session-swipe-action:move", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun onlyOneRowStaysOpenAndTappingAnotherRowClosesWithoutOpening() {
        val opened = mutableListOf<String>()
        val s1 = session("s1", "First")
        val s2 = session("s2", "Second")
        lateinit var swipeState: RowSwipeState
        compose.setContent {
            OrbitTheme {
                swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    Column(Modifier.fillMaxWidth()) {
                        listOf(s1, s2).forEach { s ->
                            SwipeableSessionRow(
                                session = s, view = SessionView.OPEN,
                                onComplete = {}, onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                            ) { SessionRow(s, null, onOpen = { opened += s.id }) {} }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        // Swipe s1 open (left).
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.9f, centerY))
            moveTo(Offset(width * 0.3f, centerY), delayMillis = 300)
            up()
        }
        compose.waitForIdle()
        assertEquals("s1", swipeState.openId)
        // Tapping s2 closes s1 and does NOT open s2.
        compose.onNodeWithTag("session-swipe:s2").performClick()
        compose.waitForIdle()
        assertEquals(null, swipeState.openId)
        assertEquals(emptyList<String>(), opened)
        // Now that no row is open, tapping s2 opens s2.
        compose.onNodeWithText("Second").performClick()
        compose.waitForIdle()
        assertEquals(listOf("s2"), opened)
    }

    @Test fun swipingSessionRowRightInsideDrawerShellDoesNotOpenDrawer() {
        lateinit var drawer: io.orbitd.android.navigation.OrbitDrawerState
        compose.setContent {
            OrbitTheme {
                drawer = rememberOrbitDrawerState()
                val swipeState = rememberRowSwipeState()
                OrbitDrawerShell(drawer, drawer = {}) {
                    CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                        SwipeableSessionRow(
                            session = session(), view = SessionView.OPEN,
                            onComplete = {}, onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                        ) { SessionRow(session(), null, onOpen = {}) {} }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(width * 0.1f, centerY))
            moveTo(Offset(width * 0.45f, centerY), delayMillis = 400)
            advanceEventTime(200)
            up()
        }
        compose.waitForIdle()
        assertFalse("Swiping a session row right must not open the drawer", drawer.isOpen)
        compose.onNodeWithTag("session-swipe-action:complete", useUnmergedTree = true).assertExists()
    }

    @Test fun swipingLeftEdgeOverSessionRowOpensDrawerInsteadOfRowActions() {
        lateinit var drawer: io.orbitd.android.navigation.OrbitDrawerState
        var opened = 0
        compose.setContent {
            OrbitTheme {
                drawer = rememberOrbitDrawerState()
                val swipeState = rememberRowSwipeState()
                OrbitDrawerShell(drawer, drawer = {}) {
                    CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                        SwipeableSessionRow(
                            session = session(), view = SessionView.OPEN,
                            onComplete = {}, onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                        ) { SessionRow(session(), null, onOpen = { opened++ }) {} }
                    }
                }
            }
        }
        compose.waitForIdle()
        // Tapping near the left edge still opens the session normally.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            click(Offset(6f, centerY))
        }
        compose.waitForIdle()
        assertEquals(1, opened)
        assertFalse(drawer.isOpen)

        // Swiping right from the left edge (inside the drawer edge strip) over the session row opens the drawer,
        // rather than letting CircleSwipeRow steal the gesture for Complete / Pin.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(6f, centerY))
            moveTo(Offset(width * 0.85f, centerY), delayMillis = 400)
            advanceEventTime(200)
            up()
        }
        compose.waitForIdle()
        assertTrue("Left-edge right swipe over a session row must open the drawer", drawer.isOpen)
        assertEquals("Edge swipe must not also trigger row click", 1, opened)
        compose.onAllNodesWithTag("session-swipe-action:complete", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun verticalDragDoesNotTriggerRowSwipeAndCustomActionsAreExposed() {
        val s = session()
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableSessionRow(
                        session = s, view = SessionView.OPEN,
                        onComplete = {}, onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                    ) { SessionRow(s, null, onOpen = {}) {} }
                }
            }
        }
        compose.waitForIdle()
        val actions = compose.onNodeWithTag("session-swipe:s1").fetchSemanticsNode()
            .config.getOrNull(SemanticsActions.CustomActions)?.map { it.label }
        assertEquals(listOf("Complete", "Pin", "Delete", "Move", "Share"), actions)

        // Mostly vertical drag should yield without opening swipe buttons.
        compose.onNodeWithTag("session-swipe:s1").performTouchInput {
            down(Offset(centerX, centerY))
            moveTo(Offset(centerX + 20f, centerY + 120f), delayMillis = 200)
            up()
        }
        compose.waitForIdle()
        compose.onAllNodesWithTag("session-swipe-action:complete", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun projectRowNeverFiresOnFullSwipeAndPreservesActionTags() {
        val fired = mutableListOf<ProjectRowAction>()
        val coord = session("c1", "Coordinate launch")
        val row = SessionProjectRow(
            projectId = "p1",
            title = "Launch",
            status = "OPEN",
            members = listOf(coord),
            sessionCount = 1,
            coordinator = coord,
            folderId = null,
            pinnedAt = null,
            lastTurnAt = "2026-10-08T08:00:00Z",
            createdAt = "2026-10-08T08:00:00Z",
            needsYou = false,
            running = true,
            indicator = SessionProjectRow.Indicator.RUNNING,
            line = SessionLine("Running · 2 active", SessionLine.Tone.RUNNING),
            target = SessionProjectRow.Target.Session(coord.id),
            taskCounts = ProjectTaskCounts(3, 0, 8),
            runningCount = 2,
            pause = ProjectPause.NONE,
            listedAt = "2026-10-08T08:00:00Z",
        )
        compose.setContent {
            OrbitTheme {
                val swipeState = rememberRowSwipeState()
                CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    SwipeableProjectRow(row, SessionView.OPEN, fresh = true, onAction = { fired += it }) {
                        SessionProjectRowView(row, onOpen = {}, onOptions = {})
                    }
                }
            }
        }
        compose.waitForIdle()
        // Long swipe right must settle open on Pause + Pin without firing Pause.
        compose.onNodeWithTag("project-swipe:p1").performTouchInput {
            down(Offset(width * 0.05f, centerY))
            moveTo(Offset(width * 0.90f, centerY), delayMillis = 300)
            up()
        }
        compose.waitForIdle()
        assertEquals(emptyList<ProjectRowAction>(), fired)
        val pause = compose.onNodeWithTag("project-swipe-action:pause", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("project-swipe-action:pin", useUnmergedTree = true).assertExists()
        pause.performClick()
        compose.waitForIdle()
        assertEquals(listOf(ProjectRowAction.PAUSE), fired)
    }

    @Test fun visualSwipeFramesRenderCleanlyInLightAndDark() {
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }
            .first { File(it, "src/android").isDirectory }
        val outDir = File(root, "src/android/build/evidence/row-swipe").also { it.mkdirs() }
        val s1 = session("s1", "Image preview inconsistency")
        val s2 = session("s2", "UI optimization")
        val s3 = session("s3", "Greeting at session start")
        var dark by androidx.compose.runtime.mutableStateOf(false)
        var frame by androidx.compose.runtime.mutableIntStateOf(0)
        compose.setContent {
            androidx.compose.runtime.key(frame) {
                OrbitTheme(darkTheme = dark) {
                    Surface {
                        val swipeState = rememberRowSwipeState()
                        CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                            Column(Modifier.fillMaxWidth()) {
                                listOf(s1, s2, s3).forEachIndexed { idx, s ->
                                    SwipeableSessionRow(
                                        session = s, view = SessionView.OPEN,
                                        onComplete = {}, onRestore = {}, onPin = {}, onShare = {}, onMove = {}, onDelete = {}, onPurge = {},
                                    ) { SessionRow(s, null, onOpen = {}) {} }
                                    val nextId = listOf(s1, s2, s3).getOrNull(idx + 1)?.id
                                    val hide = swipeState.openId == s.id || (nextId != null && swipeState.openId == nextId)
                                    RowDivider(Modifier.alpha(if (hide) 0f else 1f))
                                }
                            }
                        }
                    }
                }
            }
        }
        fun render(name: String, isDark: Boolean, swipeRight: Boolean) {
            compose.runOnIdle { dark = isDark; frame++ }
            compose.waitForIdle()
            compose.onNodeWithTag("session-swipe:s2").performTouchInput {
                if (swipeRight) {
                    down(Offset(width * 0.1f, centerY))
                    moveTo(Offset(width * 0.45f, centerY), delayMillis = 400)
                } else {
                    down(Offset(width * 0.9f, centerY))
                    moveTo(Offset(width * 0.25f, centerY), delayMillis = 400)
                }
                advanceEventTime(200)
                up()
            }
            compose.waitForIdle()
            val view = compose.activity.window.decorView
            val bitmap = Bitmap.createBitmap(view.width, view.height.coerceAtMost(700), Bitmap.Config.ARGB_8888)
            view.draw(Canvas(bitmap))
            File(outDir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
        render("light-right", isDark = false, swipeRight = true)
        render("light-left", isDark = false, swipeRight = false)
        render("dark-right", isDark = true, swipeRight = true)
        render("dark-left", isDark = true, swipeRight = false)
    }
}
