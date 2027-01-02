package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** A video sent with a message plays in the bubble (web `AttachmentVideo`); one whose bytes don't come is the file card it was. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
class SentVideoTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val server = FakeReaderServer()

    // Attachment ids must be real object ids: the reader fetches nothing for any other `orbit-attachment:` id.
    private fun sent(n: Int, mime: String, name: String) = SentFile("orbit-attachment:01a0cca7-8609-70ed-a0e2-d4b55b8%05d".format(n), name, mime)

    private fun render(files: List<SentFile>, session: String) {
        val handle = runBlocking { server.signIn() }
        val resources = ReaderResources(server.auth, handle, sessionId = session)
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    CompositionLocalProvider(LocalReaderResources provides resources) {
                        Column { UserTurnColumn { UserTurnAttachments(files, open = {}, hasFollowingText = true) } }
                    }
                }
            }
        }
    }

    /** The real WebM the Drive player's checks use (src/android/scripts), so the player has a video to open. */
    private fun fixtureVideo(): ByteArray =
        listOf("scripts/drive-video-fixture.webm", "../scripts/drive-video-fixture.webm").map(::File).first { it.exists() }.readBytes()

    private fun count(tag: String) = compose.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().size

    @Test
    fun onlyAVideoTypeIsAVideo() {
        assertTrue(sent(1, "video/mp4", "0.mp4").isVideo)
        assertTrue(sent(1, "Video/QuickTime", "clip.mov").isVideo)
        assertFalse(sent(1, "image/png", "a.png").isVideo)
        assertFalse(SentFile("orbit-attachment:x", "a.pdf", null).isVideo)
    }

    @Test
    fun aSentVideoIsAPlayerNotAFileCard() {
        val clip = fixtureVideo()
        server.respond = { ApiResponse(200, clip) }
        val video = sent(1, "video/webm", "screen-recording.webm")
        sentVideoFile(compose.activity, video.source).delete()
        render(listOf(video, sent(2, "application/pdf", "report.pdf")), "s-video-plays")
        compose.waitUntil(30_000) { count("sent-video") == 1 }
        assertEquals("the PDF alone is a card", 1, count("sent-file"))
        assertTrue("its bytes are kept for the player", sentVideoFile(compose.activity, video.source).exists())
    }

    @Test
    fun aVideoWhoseBytesDoNotComeIsTheFileCard() {
        server.respond = { ApiResponse(500, ByteArray(0)) }
        val video = sent(3, "video/mp4", "0.mp4")
        sentVideoFile(compose.activity, video.source).delete()
        render(listOf(video), "s-video-fails")
        compose.waitUntil(30_000) { count("sent-file") == 1 }
        assertEquals(0, count("sent-video"))
    }

    @Test
    fun sentDriveVideoPathsExtractAndStripTrailingPaths() {
        val extracted = io.orbitd.android.core.drive.DriveLogic.sentVideos(
            "是否可以像图 3 一样，在处理的时候更新下状态，请思考下这里的设计 /home/orbit/Drive/6682.mov"
        )
        assertEquals(
            listOf(io.orbitd.android.core.drive.DriveLogic.SentVideoRef("/6682.mov", "6682.mov")),
            extracted.videos
        )
        assertEquals("是否可以像图 3 一样，在处理的时候更新下状态，请思考下这里的设计", extracted.text)

        val alone = io.orbitd.android.core.drive.DriveLogic.sentVideos("/home/orbit/Drive/IMG_5766.MOV")
        assertEquals(listOf(io.orbitd.android.core.drive.DriveLogic.SentVideoRef("/IMG_5766.MOV", "IMG_5766.MOV")), alone.videos)
        assertEquals("", alone.text)

        assertTrue(io.orbitd.android.core.drive.DriveLogic.sentVideos("!ffprobe /home/orbit/Drive/6682.mov").videos.isEmpty())
        assertTrue(io.orbitd.android.core.drive.DriveLogic.sentVideos("`/home/orbit/Drive/6682.mov`").videos.isEmpty())
    }

    @Test
    fun aSentDriveVideoFallsBackToFileCardWhenGone() {
        server.respond = { ApiResponse(404, """{"code":"DRIVE_ENTRY_NOT_FOUND","message":"No such file."}""".toByteArray()) }
        val driveVideo = SentFile("${SENT_DRIVE_VIDEO_PREFIX}/gone.mov", "gone.mov", "video/mov")
        render(listOf(driveVideo), "s-drive-video-gone")
        compose.waitUntil(30_000) { count("sent-file") == 1 }
        assertEquals(0, count("sent-video"))
    }
}
