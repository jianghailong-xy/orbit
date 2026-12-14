package io.orbitd.android.attachments

import android.content.ClipboardManager
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.reader.FakeReaderServer
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.text.rememberReaderLinkHandler
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File

/**
 * Verifies the Android attachment preview UI matches iOS `MonospaceOutputViewer`:
 * single-row inline navigation bar (Copy all, Share… menu, centered filename, Done),
 * live line-count subheader, Markdown Preview / Source segmented control, Wrap & Find pills,
 * collapsible Find bar, pinned line-number gutter, scrub rail on long files, clean non-text fallback,
 * and preserved filenames when opening `orbit-attachment:` Markdown links.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AttachmentViewerTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val sampleKotlin = buildString {
        appendLine("package io.orbitd.android.composer")
        appendLine()
        appendLine("import android.graphics.Bitmap")
        appendLine("import androidx.compose.ui.test.*")
        appendLine("import io.orbitd.android.core.auth.AuthState")
        appendLine("import io.orbitd.android.core.net.ApiResponse")
        appendLine("import org.junit.Assert.assertTrue")
        appendLine("import org.junit.Test")
        appendLine()
        appendLine("/** Verifies the composer input card uses its full height budget so multi-line drafts display all lines cleanly. */")
        appendLine("class ComposerMultilineInputTest : ComposerShellTest() {")
        for (i in 12..107) {
            appendLine("    fun testCase$i() = assertTrue(\"line $i stays readable even when it extends beyond the narrow phone viewport\", true)")
        }
        append("}")
    }

    private fun show(
        name: String,
        mime: String,
        bytes: suspend () -> ByteArray,
        darkTheme: Boolean = false,
    ): MutableState<Boolean> {
        val open = mutableStateOf(true)
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = darkTheme) {
                    Box(Modifier.fillMaxSize()) {
                        Text("Underlying screen")
                        if (open.value) {
                            AttachmentActions(name = name, mime = mime, bytes = bytes) { open.value = false }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        return open
    }

    @Test fun textFileMatchesIosTopBarSubheaderGutterWrapAndFind() {
        val open = show("ComposerMultilineInputTest.kt", "text/x-kotlin", { sampleKotlin.encodeToByteArray() })
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-text").fetchSemanticsNodes().isNotEmpty() }

        // No legacy stacked Android buttons.
        compose.onNodeWithText("Close attachment").assertDoesNotExist()
        compose.onNodeWithText("Download").assertDoesNotExist()

        // iOS inline top bar: Copy all, Share…, centered filename, Done.
        compose.onNodeWithTag("attachment-title").assertTextEquals("ComposerMultilineInputTest.kt")
        compose.onNodeWithTag("attachment-copy").assertIsDisplayed()
        compose.onNodeWithTag("attachment-share").assertIsDisplayed()
        compose.onNodeWithTag("attachment-done").assertIsDisplayed()

        // Subheader: line count + Wrap + Find pills + pinned gutter + scrub rail on long file.
        compose.onNodeWithTag("attachment-line-count").assertTextEquals("108 lines")
        compose.onNodeWithTag("attachment-gutter").assertIsDisplayed()
        compose.onNodeWithTag("attachment-wrap").assertIsDisplayed()
        compose.onNodeWithTag("attachment-find").assertIsDisplayed()
        compose.onNodeWithTag("attachment-scrub-rail").assertIsDisplayed()
        shot("01-text-light-unwrapped")

        // Copy copies the full text and switches icon description to Copied.
        compose.onNodeWithTag("attachment-copy").performClick()
        compose.waitForIdle()
        val clipboard = compose.activity.getSystemService(ClipboardManager::class.java)
        assertEquals(sampleKotlin, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        compose.onNodeWithContentDescription("Copied").assertIsDisplayed()

        // Toggle Wrap on.
        compose.onNodeWithTag("attachment-wrap").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("attachment-wrap").assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.StateDescription, "On"))
        shot("02-text-light-wrapped")

        // Open Find bar, search, and cycle matches.
        compose.onNodeWithTag("attachment-find").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("attachment-find-bar").assertIsDisplayed()
        compose.onNodeWithTag("attachment-find-input").performTextInput("testCase")
        compose.waitForIdle()
        compose.onNodeWithTag("attachment-find-count").assertTextEquals("1 / 96")
        shot("03-text-light-find")
        compose.onNodeWithTag("attachment-find-next").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("attachment-find-count").assertTextEquals("2 / 96")
        compose.onNodeWithTag("attachment-find-close").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("attachment-find-bar").assertDoesNotExist()

        // Open Share menu and verify Android handoff options live cleanly inside it.
        compose.onNodeWithTag("attachment-share").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Share").assertIsDisplayed()
        compose.onNodeWithText("Save to Files").assertIsDisplayed()
        compose.onNodeWithText("Open in another app").assertIsDisplayed()
        compose.onNodeWithText("Copy file").assertIsDisplayed()

        // Dismiss via Done.
        compose.onNodeWithTag("attachment-done").performClick()
        compose.waitForIdle()
        assertFalse("Done closes attachment viewer", open.value)
    }

    @Test fun textFileDarkModeRendersCleanly() {
        show("ComposerMultilineInputTest.kt", "text/x-kotlin", { sampleKotlin.encodeToByteArray() }, darkTheme = true)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-text").fetchSemanticsNodes().isNotEmpty() }
        shot("04-text-dark")
    }

    @Test fun markdownFileTogglesPreviewAndSource() {
        val md = "# Release notes\n\n- **Fixed** attachment viewer parity\n- Added line numbers and Find\n"
        show("release-notes.md", "text/markdown", { md.encodeToByteArray() })
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-markdown").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-line-count").assertTextEquals("4 lines")
        compose.onNodeWithText("Preview").assertIsDisplayed()
        compose.onNodeWithText("Source").assertIsDisplayed()
        compose.onNodeWithTag("attachment-wrap").assertDoesNotExist()
        shot("05-markdown-preview")

        compose.onNodeWithText("Source").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-text").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-wrap").assertIsDisplayed()
        compose.onNodeWithTag("attachment-find").assertIsDisplayed()
        shot("06-markdown-source")
    }

    @Test fun binaryFileShowsIosStyleNoPreviewFallback() {
        val zipBytes = byteArrayOf(0x50, 0x4B, 0x03, 0x04) + ByteArray(2048)
        show("release-bundle.zip", "application/zip", { zipBytes })
        compose.waitUntil(5_000) { compose.onAllNodesWithText("No preview available").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-title").assertTextEquals("release-bundle.zip")
        compose.onNodeWithTag("attachment-copy").assertDoesNotExist()
        compose.onNodeWithTag("attachment-share").assertIsDisplayed()
        compose.onNodeWithText("Save to Files").assertIsDisplayed()
        compose.onNodeWithText("Open").assertIsDisplayed()
        compose.onNodeWithText("Share").assertIsDisplayed()
        shot("07-binary-fallback")
    }

    @Test fun markdownAttachmentLinkShowsRealFilenameNotUuid() {
        val attId = "01a250bb-7334-7343-8bab-3aa592e61eff"
        val server = FakeReaderServer()
        server.respond = { req ->
            when {
                req.path.lastOrNull() == "folder" -> ApiResponse(404, """{"error":"not a folder"}""".encodeToByteArray())
                req.path == listOf("attachments", attId) -> ApiResponse(200, sampleKotlin.encodeToByteArray())
                else -> ApiResponse(404, ByteArray(0))
            }
        }
        val handle = runBlocking { server.signIn() }
        val resources = ReaderResources(server.auth, handle, sessionId = "s1")

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    CompositionLocalProvider(LocalReaderResources provides resources) {
                        val open = rememberReaderLinkHandler(resources) {}
                        MarkdownText("[ComposerMultilineInputTest.kt](orbit-attachment:$attId \"ComposerMultilineInputTest.kt\")", open = open)
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("ComposerMultilineInputTest.kt").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("ComposerMultilineInputTest.kt").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-title").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-title").assertTextEquals("ComposerMultilineInputTest.kt")
        compose.onNodeWithText(attId).assertDoesNotExist()
    }

    @Test fun bareAttachedFileResolvesHtmlAndMarkdownFromServerHeaders() {
        val htmlId = "01a250bb-7334-7343-8bab-3aa592e61e01"
        val mdId = "01a250bb-7334-7343-8bab-3aa592e61e02"
        val server = FakeReaderServer()
        server.respond = { req ->
            when {
                req.path.lastOrNull() == "folder" -> ApiResponse(404, """{"error":"not a folder"}""".encodeToByteArray())
                req.path == listOf("attachments", htmlId) -> ApiResponse(
                    200,
                    "<!doctype html><h1>Design Board</h1>".encodeToByteArray(),
                    mapOf("content-type" to "text/html", "content-disposition" to """attachment; filename="board.html""""),
                )
                req.path == listOf("attachments", mdId) -> ApiResponse(
                    200,
                    "# Overview\n\nReady for review.".encodeToByteArray(),
                    mapOf("content-type" to "text/markdown", "content-disposition" to """attachment; filename="overview.md""""),
                )
                else -> ApiResponse(404, ByteArray(0))
            }
        }
        val handle = runBlocking { server.signIn() }
        val resources = ReaderResources(server.auth, handle, sessionId = "s1")

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    CompositionLocalProvider(LocalReaderResources provides resources) {
                        val open = rememberReaderLinkHandler(resources) {}
                        MarkdownText("Board: [Attached file](orbit-attachment:$htmlId)\n\nOverview: [Attached file](orbit-attachment:$mdId)", open = open)
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Attached file").fetchSemanticsNodes().size == 2 }
        compose.onAllNodesWithText("Attached file")[0].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-html").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-title").assertTextEquals("board.html")
        compose.onNodeWithTag("attachment-done").performClick()
        compose.waitForIdle()

        compose.onAllNodesWithText("Attached file")[1].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-markdown").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-title").assertTextEquals("overview.md")
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/attachment-preview-android").also { it.mkdirs() }
        val decor = ShadowDialog.getLatestDialog()?.window?.decorView ?: compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)
        decor.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
