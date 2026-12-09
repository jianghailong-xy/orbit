package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * A reply that links a folder bundle (`file_upload` of a directory) by `[label](orbit-attachment:<id>)`: the link draws
 * the folder's pictures where it is, because its own download is only the manifest. A plain file stays a row, and so
 * does a folder where the folder cannot be read: a failed read, a guest page. Mirrors web's
 * Transcript.attachmentFolder.test.tsx. Frames go to `src/android/build/evidence/attachment-folder-android/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AttachmentFolderLinkTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val server = FakeReaderServer()
    private lateinit var handle: SessionHandle

    private val LINKED = "Files:\n- [Before/after screenshots](orbit-attachment:shots)\n- [Inventory](orbit-attachment:inv)"

    /** The route's envelope for the bundle, as the server answers it (one picture's bytes have gone). */
    private fun envelope(expired: Boolean = false): String {
        val files = (0 until 10).map { n ->
            buildJsonObject {
                put("id", "p$n"); put("path", "%02d-page.png".format(n)); put("mimeType", "image/png")
                put("sizeBytes", 100)
                if (expired && n == 3) put("expiredAt", "2026-12-01T00:00:00Z") else put("expiredAt", JsonNull)
            }
        } + buildJsonObject {
            put("id", "log"); put("path", "console.json"); put("mimeType", "application/json")
            put("sizeBytes", 50); put("expiredAt", JsonNull)
        }
        return buildJsonObject { putJsonObject("folder") {
            put("id", "shots"); put("name", "sbs-live"); put("label", "before vs after")
            putJsonArray("files") { files.forEach { add(it) } }
        } }.toString()
    }

    /** Serve the folder route and the pictures' bytes; [failFolder] fails the read, [singleFolder]
     * answers `{folder:null}` for every id. */
    private fun serve(failFolder: Boolean = false, singleFolder: Boolean = false, expired: Boolean = false,
                      bytes: (String) -> ByteArray = { FakeReaderServer.png }) {
        server.respond = { api ->
            when {
                api.path.size == 3 && api.path[0] == "attachments" && api.path[2] == "folder" -> when {
                    failFolder -> ApiResponse(500, "{}".encodeToByteArray())
                    singleFolder || api.path[1] != ObjectId.canonical("shots") ->
                        ApiResponse(200, """{"folder":null}""".encodeToByteArray())
                    else -> ApiResponse(200, envelope(expired).encodeToByteArray())
                }
                api.path.size == 2 && api.path[0] == "attachments" -> {
                    if (expired && api.path[1] == ObjectId.canonical("p3")) {
                        ApiResponse(410, """{"expiredAt":"2026-12-01T00:00:00Z"}""".encodeToByteArray())
                    } else ApiResponse(200, bytes(api.path[1]))
                }
                else -> ApiResponse(404, "{}".encodeToByteArray())
            }
        }
    }

    private fun folderCalls() = server.calls.filter { it.path.size == 3 && it.path[2] == "folder" }.map { it.path[1] }

    private fun reply(text: String = LINKED, guest: String? = null, dark: Boolean = false) {
        handle = runBlocking { server.signIn() }
        val resources = ReaderResources(server.auth, handle, sessionId = "s1", guestSessionId = guest)
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = dark) {
            CompositionLocalProvider(LocalReaderResources provides resources) {
                Surface(Modifier.fillMaxSize()) {
                    Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState())) { MarkdownText(text, open = {}) }
                }
            }
        } } }
        compose.waitForIdle()
    }

    private fun thumbCount() = compose.onAllNodesWithTag("folder-thumb").fetchSemanticsNodes().size

    @Test fun aFolderLinkDrawsItsPicturesInAGridEightBeforeShowAll() {
        serve()
        reply()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("attachment-folder").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Before/after screenshots").assertIsDisplayed()
        compose.onNodeWithText("11 files").assertIsDisplayed()
        compose.waitUntil(10_000) { thumbCount() == 8 }
        compose.onNodeWithText("00-page.png").assertIsDisplayed()
        compose.onNodeWithText("07-page.png").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Show all 10 pictures").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("folder-show-all").performScrollTo().performClick()
        compose.waitUntil(10_000) { thumbCount() == 10 }
        compose.onNodeWithText("09-page.png").performScrollTo().assertIsDisplayed()
        compose.onAllNodesWithTag("folder-show-all").assertCountEquals(0)
    }

    @Test fun theFilesThatAreNotPicturesAreRowsAndAPlainFileLinkStaysARow() {
        // Bytes that are not a picture, so the decoder-decides row falls back to the document row.
        serve(singleFolder = true, bytes = { "not an image".encodeToByteArray() })
        reply()
        compose.waitUntil(10_000) { folderCalls().size == 2 }
        compose.onNodeWithText("Inventory").assertIsDisplayed()
        assertEquals(2, compose.onAllNodesWithText("Preview file").fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithTag("attachment-folder").fetchSemanticsNodes().size)
        assertEquals(setOf(ObjectId.canonical("shots"), ObjectId.canonical("inv")), folderCalls().toSet())

        // With the bundle served, the log joins the card as a row, and each id is still asked once.
        serve()
        val before = folderCalls().size
        reply()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("attachment-folder").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("console.json").performScrollTo().assertIsDisplayed()
        val fresh = folderCalls().drop(before)
        assertEquals(setOf(ObjectId.canonical("shots"), ObjectId.canonical("inv")), fresh.toSet())
        assertEquals(fresh.toSet().size, fresh.size)
    }

    @Test fun aFailedReadStaysARowAndTheNextLinkAsksAgain() {
        serve(failFolder = true)
        reply()
        compose.waitUntil(10_000) { folderCalls().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Before/after screenshots").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithTag("attachment-folder").fetchSemanticsNodes().size)
        // The failed read is forgotten: asking again goes back to the server (web's readFolderOnce).
        assertNull(runBlocking { ReaderResources(server.auth, handle, sessionId = "s1").folder("orbit-attachment:shots") })
        assertEquals(2, folderCalls().count { it == ObjectId.canonical("shots") })
    }

    @Test fun aGuestPageKeepsTheRowAndNeverCallsTheRoute() {
        serve()
        reply(guest = "guest-session")
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Before/after screenshots").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithTag("attachment-folder").fetchSemanticsNodes().size)
        assertTrue(folderCalls().isEmpty())
    }

    /** A portrait phone screenshot's shape: light page, grey lines, a coloured bar at its foot. */
    private fun screenshot(seed: Int): ByteArray {
        val bitmap = Bitmap.createBitmap(540, 1170, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.rgb(248, 248, 250))
        val grey = Paint().apply { color = Color.rgb(200, 200, 206) }
        for (i in 0 until 14) canvas.drawRect(40f, 40f + i * 64f, if (i % 3 == 2) 330f else 500f, 64f + i * 64f, grey)
        canvas.drawRect(30f, 1030f, 510f, 1100f, Paint().apply {
            color = Color.HSVToColor(floatArrayOf(seed * 36f % 360f, 0.7f, 0.85f)) })
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    @Test fun theCardInLightAndDark() {
        val pictures = mutableMapOf<String, ByteArray>()
        serve(expired = true, bytes = { id -> pictures.getOrPut(id) { screenshot(pictures.size) } })
        for (dark in listOf(false, true)) {
            reply(dark = dark)
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("attachment-folder").fetchSemanticsNodes().isNotEmpty() }
            compose.waitUntil(10_000) { thumbCount() == 8 }
            compose.onNodeWithText("console.json").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Show all 9 pictures").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Before/after screenshots").performScrollTo()
            shot(if (dark) "attachment-folder-dark" else "attachment-folder-light")
        }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/attachment-folder-android").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
