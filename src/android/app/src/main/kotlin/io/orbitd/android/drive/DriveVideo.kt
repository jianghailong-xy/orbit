package io.orbitd.android.drive

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import androidx.activity.compose.LocalActivity
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import io.orbitd.android.core.drive.DriveEntry
import io.orbitd.android.core.drive.DriveLogic
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.i18n.LocalOrbitL10n

/** What the player says when it can't: the phone can't decode the file, or the bytes did not come. */
private enum class VideoFailure { UNPLAYABLE, FAILED }

/**
 * A video on black, in Media3's player (board drive-video-player 02, Q2 A): streamed from a play link in ranges, so nothing is
 * read whole and a seek fetches from where it lands. It reads .mkv itself. One the phone can't decode says so, with Open with…
 * (a player app streams it from the same link) and Download. Leaving the page stops it.
 */
@Composable
internal fun DriveVideo(
    store: DriveStore,
    entry: DriveEntry,
    download: () -> Unit,
    modifier: Modifier = Modifier,
    fullscreen: Boolean = false,
    onFullscreenChange: (Boolean) -> Unit = {},
) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val view = LocalView.current
    var url by remember(entry.id, entry.currentVersionId) { mutableStateOf<String?>(null) }
    var failure by remember(entry.id, entry.currentVersionId) { mutableStateOf<VideoFailure?>(null) }
    var attempt by remember(entry.id) { mutableIntStateOf(0) }
    var portraitVideo by remember(entry.id, entry.currentVersionId) { mutableStateOf(false) }
    var savedPosition by rememberSaveable(entry.id, entry.currentVersionId) { mutableLongStateOf(0L) }
    var savedPlayWhenReady by rememberSaveable(entry.id, entry.currentVersionId) { mutableStateOf(true) }
    LaunchedEffect(entry.id, entry.currentVersionId, attempt) {
        failure = null
        runCatching { store.api.playLink(entry.id) }
            .onSuccess { link -> url = store.handle.account.server.trimEnd('/') + (if (link.path.startsWith("/")) link.path else "/${link.path}") }
            .onFailure { failure = VideoFailure.FAILED }
    }
    LaunchedEffect(failure, fullscreen) {
        if (failure != null && fullscreen) onFullscreenChange(false)
    }
    // Fullscreen hides the system bars and holds landscape (or portrait for vertical clips), restoring both on exit or dispose.
    DisposableEffect(activity, view, fullscreen) {
        if (!fullscreen) return@DisposableEffect onDispose {}
        val controller = activity?.window?.let { WindowCompat.getInsetsController(it, view) }
        controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            controller?.show(WindowInsetsCompat.Type.systemBars())
            if (activity != null && !activity.isChangingConfigurations) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }
    LaunchedEffect(activity, fullscreen, portraitVideo) {
        if (fullscreen && activity != null) {
            activity.requestedOrientation = if (portraitVideo) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            } else {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
        }
    }
    Box(modifier.background(Color.Black).testTag("drive-video"), contentAlignment = Alignment.Center) {
        val shown = url
        when {
            failure != null -> VideoCard(
                failure!!, entry,
                openWith = { shown?.let { openVideoWith(context, it, entry.name) } },
                download = download,
                retry = { savedPosition = 0L; savedPlayWhenReady = true; attempt++ },
            )
            shown == null -> CircularProgressIndicator(color = Color.White)
            else -> VideoPlayer(
                url = shown,
                attempt = attempt,
                fullscreen = fullscreen,
                initialPosition = savedPosition,
                initialPlayWhenReady = savedPlayWhenReady,
                onFullscreenChange = onFullscreenChange,
                onVideoSize = { portraitVideo = isPortraitVideo(it) },
                onSavePlayback = { pos, play -> savedPosition = pos; savedPlayWhenReady = play },
                failed = { failure = it },
            )
        }
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun VideoPlayer(
    url: String,
    attempt: Int,
    fullscreen: Boolean,
    initialPosition: Long,
    initialPlayWhenReady: Boolean,
    onFullscreenChange: (Boolean) -> Unit,
    onVideoSize: (VideoSize) -> Unit,
    onSavePlayback: (Long, Boolean) -> Unit,
    failed: (VideoFailure) -> Unit,
) {
    val context = LocalContext.current
    val currentOnFullscreenChange by rememberUpdatedState(onFullscreenChange)
    val currentOnVideoSize by rememberUpdatedState(onVideoSize)
    val currentOnSavePlayback by rememberUpdatedState(onSavePlayback)
    val currentFailed by rememberUpdatedState(failed)
    val player = remember(url, attempt) {
        ExoPlayer.Builder(context).build().apply {
            setMediaItem(MediaItem.fromUri(url))
            if (initialPosition > 0L) seekTo(initialPosition)
            // Opened to watch: it plays at once, as on the iPhone.
            playWhenReady = initialPlayWhenReady
            prepare()
        }
    }
    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                currentFailed(if (cannotDecode(error.errorCode)) VideoFailure.UNPLAYABLE else VideoFailure.FAILED)
            }
            override fun onVideoSizeChanged(videoSize: VideoSize) {
                currentOnVideoSize(videoSize)
            }
        }
        player.addListener(listener)
        onDispose {
            currentOnSavePlayback(player.currentPosition.coerceAtLeast(0L), player.playWhenReady)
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
                setFullscreenButtonClickListener { isFullScreen -> currentOnFullscreenChange(isFullScreen) }
                setFullscreenButtonState(fullscreen)
            }
        },
        update = {
            if (it.player !== player) it.player = player
            it.setFullscreenButtonState(fullscreen)
        },
        modifier = Modifier.fillMaxSize().then(if (fullscreen) Modifier.displayCutoutPadding() else Modifier).testTag("drive-video-player"),
    )
}

/** Whether a video's display frame is taller than wide, so fullscreen keeps portrait instead of rotating sideways. */
internal fun isPortraitVideo(size: VideoSize): Boolean =
    size.width > 0 && size.height > 0 && size.height > size.width * size.pixelWidthHeightRatio

/** The errors that mean this phone can't play the file, as against a network or server failure. */
internal fun cannotDecode(code: Int): Boolean = code in setOf(
    PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
    PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
    PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
    PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
    PlaybackException.ERROR_CODE_DECODING_FAILED,
    PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
    PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
)

@Composable
private fun VideoCard(failure: VideoFailure, entry: DriveEntry, openWith: () -> Unit, download: () -> Unit, retry: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(
        Modifier.padding(24.dp).fillMaxWidth().background(Color(0xFF2B2930), RoundedCornerShape(24.dp)).padding(20.dp)
            .testTag("drive-video-card"),
    ) {
        val unplayable = failure == VideoFailure.UNPLAYABLE
        Text(if (unplayable) l10n.t(Drive.videoUnplayablePhone) else l10n.t(Drive.videoFailed), color = Color.White, fontSize = 17.sp)
        Text(if (unplayable) l10n.t(Drive.videoUnplayablePhoneNote) else l10n.t(Drive.videoFailedAppNote), Modifier.padding(top = 6.dp, bottom = 16.dp),
            color = Color(0xFFCAC4D0), fontSize = 14.sp)
        if (!unplayable) {
            Button(onClick = retry, Modifier.fillMaxWidth()) { Text(l10n.t(Drive.tryAgain)) }
        }
        Button(onClick = openWith, Modifier.fillMaxWidth().testTag("drive-video-open-with")) { Text(l10n.t(Drive.openWith)) }
        OutlinedButton(onClick = download, Modifier.fillMaxWidth().testTag("drive-video-download")) {
            Text(l10n.t(Drive.downloadSized, mapOf("size" to DriveLogic.formatSize(entry.sizeBytes))), color = Color.White)
        }
    }
}

/** Open with…: a player app (VLC, the gallery) streams the video from the play link, so nothing is copied first. */
private fun openVideoWith(context: Context, url: String, name: String) {
    val l10n = io.orbitd.android.i18n.OrbitL10nStore.of(context).l10n
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(url), DriveActions.mime(name)).putExtra(Intent.EXTRA_TITLE, name)
    try {
        context.startActivity(Intent.createChooser(intent, l10n.t(Drive.openWith)))
    } catch (_: ActivityNotFoundException) {
    }
}
