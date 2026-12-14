package io.orbitd.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Verifies that Orbit Android's menus use one consistent floating card style:
 * - No production Kotlin file outside `ui/OrbitMenu.kt` calls raw Material 3 `DropdownMenu(`.
 * - `SessionOptionsMenu` (workspace and folder bar `≡`) matches `RowContextMenu` and `SessionMenu`
 *   in card width (250–280 dp), section divider spacing, and light/dark appearance.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class MenuStyleConsistencyTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() {
        NavShell.reset()
        io.orbitd.android.directory.CompleteAsk.dismiss()
    }

    @Test fun allAppPopupMenusUseOrbitDropdownMenu() {
        val rawDropdown = Regex("""(?<![A-Za-z0-9_])DropdownMenu\s*\(""")
        val root = File(System.getProperty("user.dir"), "src/main/kotlin")
        assertTrue("expected source root at ${root.absolutePath}", root.isDirectory)
        val offenders = root.walkTopDown()
            .filter { it.isFile && it.extension == "kt" && !it.path.endsWith("io/orbitd/android/ui/OrbitMenu.kt") }
            .filter { rawDropdown.containsMatchIn(it.readText()) }
            .map { it.relativeTo(root).path }
            .sorted()
            .toList()
        assertEquals("Use OrbitDropdownMenu instead of raw Material DropdownMenu", emptyList<String>(), offenders)
    }

    @Test fun folderOptionsMenuMatchesFloatingCardStyleLight() {
        openFolderOptionsMenu()
        val density = compose.activity.resources.displayMetrics.density
        val menuBounds = compose.onNodeWithTag("session-options-menu").fetchSemanticsNode().boundsInRoot
        val widthDp = menuBounds.width / density
        assertTrue("menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)

        val rows = compose.onAllNodes(hasAnyAncestor(isPopup()) and hasClickAction()).fetchSemanticsNodes()
            .mapNotNull { it.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text }
        assertEquals(
            listOf("Open", "Completed", "Trash", "Filter by Tag", "Group by Tag", "Pin", "Rename…", "Delete Folder…"),
            rows,
        )
        compose.onNode(hasText("Open") and hasAnyAncestor(isPopup())).assertIsSelected()
        compose.onNode(hasText("Completed") and hasAnyAncestor(isPopup())).assertIsNotSelected()

        // Section dividers create visibly larger gaps than adjacent items in the same group.
        val openBounds = item("Open").fetchSemanticsNode().boundsInRoot
        val completedBounds = item("Completed").fetchSemanticsNode().boundsInRoot
        val trashBounds = item("Trash").fetchSemanticsNode().boundsInRoot
        val filterBounds = item("Filter by Tag").fetchSemanticsNode().boundsInRoot
        val groupBounds = item("Group by Tag").fetchSemanticsNode().boundsInRoot
        val renameBounds = item("Rename…").fetchSemanticsNode().boundsInRoot
        val normalGap = completedBounds.top - openBounds.bottom
        val scopeToTagGap = filterBounds.top - trashBounds.bottom
        val tagToActionsGap = renameBounds.top - groupBounds.bottom
        assertTrue("expected divider gap ($scopeToTagGap) > normal row gap ($normalGap)", scopeToTagGap > normalGap + 4f)
        assertTrue("expected divider gap ($tagToActionsGap) > normal row gap ($normalGap)", tagToActionsGap > normalGap + 4f)

        capture("folder-options-menu-light")
    }

    @Config(qualifiers = "+night")
    @Test fun folderOptionsMenuMatchesFloatingCardStyleDark() {
        openFolderOptionsMenu()
        val density = compose.activity.resources.displayMetrics.density
        val widthDp = compose.onNodeWithTag("session-options-menu").fetchSemanticsNode().boundsInRoot.width / density
        assertTrue("menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)
        capture("folder-options-menu-dark")
    }

    private fun openFolderOptionsMenu() {
        val folderId = "34A05cFolderAndroid01"
        NavShell.folders = """[{"id":"$folderId","workspaceId":"${NavShell.ALPHA}","name":"Orbit Android"}]"""
        NavShell.tags = """[{"id":"t1","name":"Urgent","color":"#FF3B30","position":0}]"""
        NavShell.extra = mapOf(
            "open" to listOf(
                NavShell.row(
                    "34A05cFolderSess00001",
                    "Menu style consistency",
                    fields = ""","folderId":"$folderId","lastAssistantText":"Aligning all Android menus to one floating card style."""",
                ),
            ),
        )
        signIn()
        await { exists(hasTestTag("folder-row:$folderId")) }
        compose.onNodeWithTag("folder-row:$folderId").performClick()
        await { exists(hasContentDescription("Folder view, filters and actions, Open")) }
        compose.onNodeWithContentDescription("Folder view, filters and actions, Open").performClick()
        await { exists(hasTestTag("session-options-menu")) }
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
        val out = File(System.getProperty("user.dir"), "build/evidence/menu-consistency").also { it.mkdirs() }
        val file = File(out, "$name.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name was empty", file.length() > 0)
    }

    private fun item(text: String) = compose.onNode(hasText(text) and hasAnyAncestor(isPopup()) and hasClickAction())
    private fun app() = compose.activity.application as OrbitApplication
    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)

    private fun signIn() {
        await { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        await { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
    }
}
