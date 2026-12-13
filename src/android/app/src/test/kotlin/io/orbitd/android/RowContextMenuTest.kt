package io.orbitd.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentDialog
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import java.io.File
import java.time.Instant
import java.time.temporal.ChronoUnit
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
import org.robolectric.shadows.ShadowDialog

/**
 * Verifies the iOS-matched long-press context menu on the session list (session rows and folder rows):
 * lifted preview above a 250–280 dp rounded card, iOS item order with Rename…, inset divider before
 * the destructive action, no Close button, Back dismissal, and light/dark screenshots.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RowContextMenuTest {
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

    private fun app() = compose.activity.application as OrbitApplication
    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000) { condition() }

    private fun signIn(expectedRow: String = "Plain notes") {
        await { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        await { exists(hasRowMenu("Options for $expectedRow")) }
    }

    private fun dialogButtons(): List<String> = compose.onAllNodes(hasAnyAncestor(isDialog()) and hasClickAction()).fetchSemanticsNodes()
        .mapNotNull { it.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text }

    private fun dismissDialog() {
        compose.runOnUiThread { (ShadowDialog.getLatestDialog() as ComponentDialog).onBackPressedDispatcher.onBackPressed() }
        await { !exists(isDialog()) }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val activityView = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(activityView.width, activityView.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        activityView.draw(canvas)
        val dialog = ShadowDialog.getLatestDialog()
        if (dialog != null && dialog.isShowing) {
            val lp = dialog.window?.attributes
            if (lp != null && (lp.flags and WindowManager.LayoutParams.FLAG_DIM_BEHIND) != 0) {
                val dim = (lp.dimAmount.coerceIn(0f, 1f) * 255).toInt().coerceAtLeast(110)
                canvas.drawColor(Color.argb(dim, 0, 0, 0))
            }
            val dialogView = dialog.window?.decorView
            if (dialogView != null && dialogView.visibility == View.VISIBLE && dialogView.width > 0 && dialogView.height > 0) {
                val dx = (activityView.width - dialogView.width) / 2f
                val dy = (activityView.height - dialogView.height) / 2f
                canvas.save()
                canvas.translate(dx, dy)
                dialogView.draw(canvas)
                canvas.restore()
            }
        }
        val out = File(System.getProperty("user.dir"), "build/evidence/session-row-menu").also { it.mkdirs() }
        val file = File(out, "$name.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name was empty", file.length() > 0)
    }

    @Test fun sessionRowLongPressMatchesIosContextMenuLight() {
        val tenHoursAgo = Instant.now().minus(10, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS).toString()
        NavShell.extra = mapOf("open" to listOf(
            NavShell.row("34A05cSessionQuota0001", "Usage bar logic mismatch", at = tenHoursAgo,
                fields = ""","listedAt":"$tenHoursAgo","lastAssistantText":"Fixed Android composer usage bar to match iOS.""""),
        ))
        signIn()
        await { exists(hasRowMenu("Options for Usage bar logic mismatch")) }
        compose.onNode(hasRowMenu("Options for Usage bar logic mismatch")).openRowMenu()
        await { exists(hasTestTag("session-row-menu")) }

        // Width matches iOS's 250–280 dp floating menu card.
        val density = compose.activity.resources.displayMetrics.density
        val menuBounds = compose.onNodeWithTag("session-row-menu").fetchSemanticsNode().boundsInRoot
        val widthDp = menuBounds.width / density
        assertTrue("menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)

        // Exact iOS order, Rename…, no Close button.
        val expected = listOf("Rename…", "Pin", "Tags…", "Complete", "Share…", "Move…", "Move to Trash")
        assertEquals(expected, dialogButtons())
        assertFalse(dialogButtons().contains("Close"))

        // Top-to-bottom order and extra divider spacing before destructive Move to Trash.
        val moveBounds = compose.onNode(hasText("Move…") and hasAnyAncestor(isDialog())).fetchSemanticsNode().boundsInRoot
        val shareBounds = compose.onNode(hasText("Share…") and hasAnyAncestor(isDialog())).fetchSemanticsNode().boundsInRoot
        val trashBounds = compose.onNode(hasText("Move to Trash") and hasAnyAncestor(isDialog())).fetchSemanticsNode().boundsInRoot
        val normalGap = moveBounds.top - shareBounds.bottom
        val destructiveGap = trashBounds.top - moveBounds.bottom
        assertTrue("expected divider gap ($destructiveGap) > normal row gap ($normalGap)", destructiveGap > normalGap + 4f)

        capture("session-row-menu-light")
        dismissDialog()
    }

    @Config(qualifiers = "+night")
    @Test fun sessionRowLongPressMatchesIosContextMenuDark() {
        val tenHoursAgo = Instant.now().minus(10, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS).toString()
        NavShell.extra = mapOf("open" to listOf(
            NavShell.row("34A05cSessionQuota0001", "Usage bar logic mismatch", at = tenHoursAgo,
                fields = ""","listedAt":"$tenHoursAgo","lastAssistantText":"Fixed Android composer usage bar to match iOS.""""),
        ))
        signIn()
        await { exists(hasRowMenu("Options for Usage bar logic mismatch")) }
        compose.onNode(hasRowMenu("Options for Usage bar logic mismatch")).openRowMenu()
        await { exists(hasTestTag("session-row-menu")) }
        capture("session-row-menu-dark")
        dismissDialog()
    }

    @Test fun folderRowLongPressOffersRenameAndDeleteFolder() {
        NavShell.folders = """[{"id":"34A05cFolderResearch1","workspaceId":"${NavShell.ALPHA}","name":"Research"}]"""
        signIn()
        await { exists(hasTestTag("folder-row:34A05cFolderResearch1")) }
        compose.onNodeWithTag("folder-row:34A05cFolderResearch1").openRowMenu()
        await { exists(hasTestTag("folder-row-menu")) }
        assertEquals(listOf("New Session", "Pin", "Rename…", "Delete Folder…"), dialogButtons())
        dismissDialog()
    }

    @Test fun trashViewSessionMenuOffersRestoreAndDeletePermanentlyOnly() {
        NavShell.lifecycle = mapOf(NavShell.PLAIN to "TRASH")
        signIn("Review navigation")
        compose.pickFromSessionOptions("Trash")
        await { exists(hasRowMenu("Options for Plain notes")) }
        compose.onNode(hasRowMenu("Options for Plain notes")).openRowMenu()
        await { exists(hasTestTag("session-row-menu")) }
        assertEquals(listOf("Move to Open", "Delete Permanently…"), dialogButtons())
        dismissDialog()
    }
}
