package io.orbitd.android.reader

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import io.orbitd.android.core.drive.DriveApi
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.LocalReaderResources
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

private const val SIDE_DP = 260
internal const val SENT_DRIVE_VIDEO_PREFIX = "orbit-drive-path:"

/**
 * A video sent with a message, in Media3's player inside the bubble (web `AttachmentVideo`, iOS `ChatAttachmentVideo`). The
 * attachment route is bearer-guarded, so the player can't stream it: the bytes are read like an image's, written to a file in
 * the cache, and played from there; a Drive video (`orbit-drive-path:…`) streams directly from Drive's range-enabled play link.
 * One whose bytes don't come, or that this phone can't play, is the file card it always was.
 */
@Composable
internal fun SentVideo(file: SentFile, open: (String) -> Unit) {
    val resources = LocalReaderResources.current
    val context = LocalContext.current
    var played by remember(file.source) { mutableStateOf<Uri?>(null) }
    var fallbackSource by remember(file.source) { mutableStateOf(file.source) }
    var failed by remember(file.source, resources) { mutableStateOf(resources == null) }
    LaunchedEffect(file.source, resources) {
        if (resources == null) return@LaunchedEffect
        try {
            if (file.source.startsWith(SENT_DRIVE_VIDEO_PREFIX)) {
                val drivePath = file.source.removePrefix(SENT_DRIVE_VIDEO_PREFIX)
                val drive = DriveApi(resources.auth, resources.handle)
                val entry = drive.resolve(drivePath)
                check(entry.isFile && entry.trashedAt == null)
                val link = drive.playLink(entry.id)
                val url = resources.handle.account.server.trimEnd('/') +
                    (if (link.path.startsWith("/")) link.path else "/${link.path}")
                fallbackSource = url
                played = Uri.parse(url)
            } else {
                val target = sentVideoFile(context, file.source)
                if (!target.exists()) {
                    val bytes = resources.bytes(file.source)
                    withContext(Dispatchers.IO) {
                        val partial = File(target.path + ".part")
                        partial.writeBytes(bytes)
                        check(partial.renameTo(target))
                    }
                }
                played = Uri.fromFile(target)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    val shown = played
    when {
        failed -> SentFileCard(file.copy(source = fallbackSource), open)
        shown == null -> Box(Modifier.size(SIDE_DP.dp, (SIDE_DP * 9 / 16).dp).clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant).testTag("sent-video-loading"))
        else -> SentVideoPlayer(shown, file.name, failed = { failed = true })
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun SentVideoPlayer(uri: Uri, name: String?, failed: () -> Unit) {
    val context = LocalContext.current
    val currentFailed by rememberUpdatedState(failed)
    val label = name ?: LocalOrbitL10n.current.t(Sessions.transcriptVideoSentByUser)
    var aspect by remember(uri) { mutableFloatStateOf(16f / 9f) }
    // Sent to be watched when the reader chooses: it waits on its first frame until played.
    val player = remember(uri) {
        ExoPlayer.Builder(context).build().apply {
            setMediaItem(MediaItem.fromUri(uri))
            playWhenReady = false
            prepare()
        }
    }
    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) = currentFailed()
            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width > 0 && videoSize.height > 0) {
                    aspect = (videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height).coerceIn(0.4f, 2.5f)
                }
            }
        }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }
    AndroidView(
        factory = {
            PlayerView(it).apply {
                this.player = player
                setShowNextButton(false)
                setShowPreviousButton(false)
            }
        },
        update = { if (it.player !== player) it.player = player },
        modifier = Modifier.sizeIn(maxWidth = SIDE_DP.dp, maxHeight = SIDE_DP.dp).aspectRatio(aspect)
            .clip(RoundedCornerShape(12.dp)).background(Color.Black).testTag("sent-video")
            .semantics { contentDescription = label },
    )
}

/** One file per attachment in the cache, so a bubble scrolled back to reads no bytes again; the system clears the cache when it needs room. */
internal fun sentVideoFile(context: Context, source: String): File {
    val digest = MessageDigest.getInstance("SHA-256").digest(source.toByteArray()).joinToString("") { "%02x".format(it) }
    return File(File(context.cacheDir, "sent-videos").apply { mkdirs() }, digest)
}
