package io.orbitd.android.attachments

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.ColorDrawable
import android.provider.MediaStore
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChangeIgnoreConsumed
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import io.orbitd.android.R
import io.orbitd.android.core.attachments.ImageViewerGeometry
import io.orbitd.android.core.cards.EvidenceFiles
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Date
import java.util.UUID
import kotlin.math.abs
import kotlin.math.hypot
import java.time.Instant

/** One page in [ImageViewer]: a stable [key], its display [name], [mime], and a suspendable byte loader. */
class ImageViewerPage(
    val key: String,
    val name: String,
    val mime: String,
    /** What a screen reader calls the picture, when its file name does not say it. */
    val description: String = name,
    /** Said under the picture; without one the viewer is only the picture and its position. */
    val caption: ImageViewerCaption? = null,
    val bytes: suspend () -> ByteArray,
)

/**
 * What a landing card's picture says under itself (board docs/mocks/landing-card-screenshots part 5): [mark] and [name] on one line,
 * and the check's conclusion in [text]. [check] names the check for the control that opens a long [text].
 */
class ImageViewerCaption(val name: String?, val text: String?, val check: String?, val mark: @Composable () -> Unit)

private sealed interface ViewerPageState {
    data object Loading : ViewerPageState
    data class Ready(val bitmap: Bitmap) : ViewerPageState
    data class Expired(val at: String?) : ViewerPageState
    data object Failed : ViewerPageState
}

private data class SaveNotice(val saved: Boolean, val id: String = UUID.randomUUID().toString()) {
    val message: String get() = if (saved) Sessions.transcriptPhotoSaved else Sessions.transcriptPhotoSaveFailed
}

private enum class DragMode { IDLE, PAGE, DISMISS, PAN, SCROLL, PINCH }

private val PAGE_GAP = 24.dp
private val CAPTION_FILL = Color(0xFF18181B).copy(alpha = 0.92f)
private val MENU_FILL = Color(0xFF2B2B2B).copy(alpha = 0.94f)
private val MENU_ACCENT = Color(0xFF0A84FF)
private val MENU_SHAPE = RoundedCornerShape(22.dp)
private val NOTICE_FILL = Color(0xFF262629).copy(alpha = 0.94f)
private val NOTICE_GREEN = Color(0xFF30D158)
private val NOTICE_RED = Color(0xFFFF453A)

/** Saves validated raster image bytes to `Pictures/Orbit` through scoped MediaStore. */
internal suspend fun saveImageToPhotos(context: Context, name: String, data: ByteArray) = withContext(Dispatchers.IO) {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(data, 0, data.size, options)
    require(options.outWidth > 0 && options.outHeight > 0)
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, name)
        put(MediaStore.Images.Media.MIME_TYPE, options.outMimeType)
        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Orbit")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val resolver = context.contentResolver
    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: run {
        // A provider may refuse to reserve a reused name even after deletion.
        values.put(MediaStore.Images.Media.DISPLAY_NAME, "${UUID.randomUUID()}-$name")
        resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: error("Can't save image")
    }
    try {
        resolver.openOutputStream(uri)?.use { it.write(data) } ?: error("Can't save image")
        resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
    } catch (failure: Exception) {
        resolver.delete(uri, null, null)
        throw failure
    }
}

/**
 * Full-screen, swipeable image viewer matching iOS `ImagePagerView` (`ImageViewer.swift`):
 * edge-to-edge black backdrop, no top bar or close button; swipe left/right to page across [pages];
 * pinch or double-tap to zoom and pan while zoomed; long screenshots fill the width top-first and
 * scroll vertically; single tap or pull down at fit scale to dismiss; long press to open the dark
 * bottom action menu (Save to Photos, Copy, Share…, Cancel).
 */
@Composable
fun ImageViewer(pages: List<ImageViewerPage>, startIndex: Int = 0, close: () -> Unit) {
    if (pages.isEmpty()) {
        LaunchedEffect(Unit) { close() }
        return
    }
    var menuOpen by remember { mutableStateOf(false) }
    Dialog(
        onDismissRequest = { if (menuOpen) menuOpen = false else close() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val view = LocalView.current
        DisposableEffect(view) {
            val window = (view.parent as? DialogWindowProvider)?.window
            val controller = window?.let { WindowCompat.getInsetsController(it, view) }
            if (window != null) {
                window.setDimAmount(0f)
                window.setBackgroundDrawable(ColorDrawable(android.graphics.Color.TRANSPARENT))
                WindowCompat.setDecorFitsSystemWindows(window, false)
            }
            if (controller != null) {
                controller.isAppearanceLightStatusBars = false
                controller.isAppearanceLightNavigationBars = false
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.statusBars())
            }
            onDispose {
                controller?.show(WindowInsetsCompat.Type.statusBars())
            }
        }
        OrbitTheme(darkTheme = true) {
            ImageViewerBody(
                pages = pages,
                startIndex = startIndex.coerceIn(0, pages.lastIndex),
                menuOpen = menuOpen,
                onMenuOpenChange = { menuOpen = it },
                close = close,
            )
        }
    }
}

@Composable
private fun ImageViewerBody(
    pages: List<ImageViewerPage>,
    startIndex: Int,
    menuOpen: Boolean,
    onMenuOpenChange: (Boolean) -> Unit,
    close: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var index by remember { mutableIntStateOf(startIndex) }
    // A page can leave while the viewer is open (a file that is no picture): stay on the one being looked at.
    val pageKeys = pages.map { it.key }
    var knownKeys by remember { mutableStateOf(pageKeys) }
    if (pageKeys != knownKeys) {
        pageKeys.indexOf(knownKeys.getOrNull(index)).let { if (it >= 0) index = it }
        knownKeys = pageKeys
    }
    if (index > pages.lastIndex) index = pages.lastIndex
    var viewport by remember { mutableStateOf(IntSize.Zero) }
    var notice by remember { mutableStateOf<SaveNotice?>(null) }
    var busy by remember { mutableStateOf(false) }

    val loaded = remember { mutableStateMapOf<String, Bitmap>() }
    val pageDX = remember { Animatable(0f) }
    val dismissDY = remember { Animatable(0f) }
    val scale = remember { Animatable(1f) }
    val panX = remember { Animatable(0f) }
    val panY = remember { Animatable(0f) }

    val gapPx = with(density) { PAGE_GAP.toPx() }
    val dismissFadeRangePx = with(density) { 260.dp.toPx() }
    val dismissThresholdPx = with(density) { 150.dp.toPx() }
    val dismissProgress = (dismissDY.value / dismissFadeRangePx).coerceIn(0f, 1f)

    val currentPage = pages[index]
    val currentBitmap = loaded[currentPage.key]
    // The picture rests above the collapsed caption, at one height for every page, so nothing is covered and nothing jumps.
    var captionHeight by remember { mutableIntStateOf(0) }
    val room = IntSize(viewport.width, (viewport.height - captionHeight).coerceAtLeast(0))
    /** The page whose caption is open: any other starts collapsed. */
    var expandedKey by remember { mutableStateOf<String?>(null) }

    fun geometryFor(bitmap: Bitmap?) = viewerFit(bitmap, room, viewport)

    val latestPages by rememberUpdatedState(pages)
    val latestIndex by rememberUpdatedState(index)
    val latestViewport by rememberUpdatedState(viewport)
    val latestRoom by rememberUpdatedState(room)
    val latestMenuOpen by rememberUpdatedState(menuOpen)
    val latestCurrentBitmap by rememberUpdatedState(currentBitmap)
    val latestClose by rememberUpdatedState(close)
    val latestOnMenuOpenChange by rememberUpdatedState(onMenuOpenChange)

    fun runAction(onSaved: ((Boolean) -> Unit)? = null, action: suspend (ImageViewerPage, ByteArray) -> Unit) {
        if (busy) return
        val page = latestPages[latestIndex]
        busy = true
        scope.launch {
            try {
                val data = page.bytes()
                action(page, data)
                onSaved?.invoke(true)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                onSaved?.invoke(false)
            } finally {
                busy = false
            }
        }
    }

    Box(
        Modifier
            .fillMaxSize()
            .onSizeChanged { viewport = it }
            .testTag("image-viewer")
            .semantics {
                onClick(label = l10n.t(Sessions.transcriptViewerDismiss)) {
                    if (!latestMenuOpen) latestClose()
                    true
                }
                if (currentBitmap != null) {
                    customActions = listOf(CustomAccessibilityAction(l10n.t(Sessions.transcriptViewerActions)) {
                        latestOnMenuOpenChange(true)
                        true
                    })
                }
            },
    ) {
        // Backdrop fades out as the dismiss drag progresses, revealing the screen behind.
        Box(
            Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 1f - dismissProgress)),
        )

        // Gesture canvas hosting the current page and its immediate neighbors.
        // `detectTapGestures` sits outer so `awaitEachGesture` runs first in PointerEventPass.Main,
        // consuming drag/pinch moves before tap/long-press sees them.
        Box(
            Modifier
                .fillMaxSize()
                .clipToBounds()
                .pointerInput(Unit) {
                    detectTapGestures(
                        onTap = {
                            if (!latestMenuOpen) latestClose()
                        },
                        onDoubleTap = {
                            if (latestMenuOpen) return@detectTapGestures
                            val fit = viewerFit(latestCurrentBitmap, latestRoom, latestViewport)
                            val next = if (scale.value > 1.01f) 1f else 2.6f
                            val target = fit.pan(panX.value.toDouble(), panY.value.toDouble(), scale.value.toDouble(), next.toDouble())
                            val spec = tween<Float>(durationMillis = 220, easing = FastOutSlowInEasing)
                            scope.launch {
                                launch { scale.animateTo(next, spec) }
                                launch { panX.animateTo(target.x.toFloat(), spec) }
                                launch { panY.animateTo(target.y.toFloat(), spec) }
                            }
                        },
                        onLongPress = {
                            if (!latestMenuOpen && latestCurrentBitmap != null) {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                latestOnMenuOpenChange(true)
                            }
                        },
                    )
                }
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        val activeId = down.id
                        var mode = DragMode.IDLE
                        var totalDx = 0f
                        var totalDy = 0f
                        var startedPanY = 0f
                        var velocityTracker: VelocityTracker? = null
                        val touchSlop = viewConfiguration.touchSlop
                        var hadGesture = false

                        fun currentFit() = viewerFit(latestCurrentBitmap, latestRoom, latestViewport)

                        while (true) {
                            val event = awaitPointerEvent()
                            val pressed = event.changes.filter { it.pressed }
                            if (pressed.isEmpty()) {
                                event.changes.firstOrNull { it.id == activeId }?.let { up ->
                                    velocityTracker?.addPosition(up.uptimeMillis, up.position)
                                }
                                break
                            }
                            if (latestMenuOpen) continue

                            if (pressed.size >= 2) {
                                if (mode != DragMode.PINCH) {
                                    mode = DragMode.PINCH
                                    hadGesture = true
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                        pageDX.snapTo(0f)
                                        dismissDY.snapTo(0f)
                                    }
                                }
                                val zoomChange = event.calculateZoom()
                                val panChange = event.calculatePan()
                                if (zoomChange != 1f || panChange != Offset.Zero) {
                                    val fit = currentFit()
                                    val oldScale = scale.value
                                    val newScale = (oldScale * zoomChange).coerceIn(1f, 6f)
                                    val rescaled = fit.pan(panX.value.toDouble(), panY.value.toDouble(), oldScale.toDouble(), newScale.toDouble())
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                        scale.snapTo(newScale)
                                        panX.snapTo(rescaled.x.toFloat() + panChange.x)
                                        panY.snapTo(rescaled.y.toFloat() + panChange.y)
                                    }
                                }
                                event.changes.forEach { if (it.positionChanged()) it.consume() }
                                continue
                            }

                            if (mode == DragMode.PINCH) {
                                val change = pressed.first()
                                val delta = change.positionChangeIgnoreConsumed()
                                if (scale.value > 1.01f && delta != Offset.Zero) {
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                        panX.snapTo(panX.value + delta.x)
                                        panY.snapTo(panY.value + delta.y)
                                    }
                                    change.consume()
                                }
                                continue
                            }

                            val change = pressed.firstOrNull { it.id == activeId } ?: pressed.first()
                            val delta = change.positionChangeIgnoreConsumed()
                            if (delta == Offset.Zero) continue
                            totalDx += delta.x
                            totalDy += delta.y

                            if (mode == DragMode.IDLE) {
                                if (hypot(totalDx, totalDy) < touchSlop) continue
                                val fit = currentFit()
                                mode = when {
                                    scale.value > 1.01f -> DragMode.PAN
                                    abs(totalDx) > abs(totalDy) -> DragMode.PAGE
                                    fit.travel > 0.0 && (totalDy < 0f || panY.value < -0.5f) -> DragMode.SCROLL
                                    totalDy > 0f -> DragMode.DISMISS
                                    else -> DragMode.PAGE
                                }
                                startedPanY = panY.value
                                velocityTracker = VelocityTracker().apply { addPosition(down.uptimeMillis, down.position) }
                                hadGesture = true
                                expandedKey = null
                            }
                            velocityTracker?.addPosition(change.uptimeMillis, change.position)
                            change.consume()

                            when (mode) {
                                DragMode.PAGE -> {
                                    val curIdx = latestIndex
                                    val count = latestPages.size
                                    val dx = if ((curIdx == 0 && totalDx > 0f) || (curIdx == count - 1 && totalDx < 0f)) {
                                        totalDx * ImageViewerGeometry.RESISTANCE.toFloat()
                                    } else totalDx
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) { pageDX.snapTo(dx) }
                                }
                                DragMode.DISMISS -> {
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) { dismissDY.snapTo(totalDy.coerceAtLeast(0f)) }
                                }
                                DragMode.PAN -> {
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                        panX.snapTo(panX.value + delta.x)
                                        panY.snapTo(panY.value + delta.y)
                                    }
                                }
                                DragMode.SCROLL -> {
                                    val fit = currentFit()
                                    val y = fit.rubberBanded((startedPanY + totalDy).toDouble()).toFloat()
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) { panY.snapTo(y) }
                                }
                                DragMode.IDLE, DragMode.PINCH -> Unit
                            }
                        }

                        if (!hadGesture || latestMenuOpen) return@awaitEachGesture
                        val velocity = velocityTracker?.calculateVelocity() ?: Velocity.Zero
                        val fit = currentFit()
                        when (mode) {
                            DragMode.PAGE -> {
                                val w = latestViewport.width.toFloat().coerceAtLeast(1f)
                                val stride = w + gapPx
                                val curIdx = latestIndex
                                val count = latestPages.size
                                val minFlingDx = with(density) { 20.dp.toPx() }
                                val minFlingVx = with(density) { 400.dp.toPx() }
                                var next = curIdx
                                if ((totalDx < -w * 0.25f || (velocity.x < -minFlingVx && totalDx < -minFlingDx)) && curIdx < count - 1) {
                                    next = curIdx + 1
                                } else if ((totalDx > w * 0.25f || (velocity.x > minFlingVx && totalDx > minFlingDx)) && curIdx > 0) {
                                    next = curIdx - 1
                                }
                                val currentOffset = pageDX.value
                                if (next != curIdx) {
                                    index = next
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                        scale.snapTo(1f)
                                        panX.snapTo(0f)
                                        panY.snapTo(0f)
                                        val shifted = if (next > curIdx) currentOffset + stride else currentOffset - stride
                                        pageDX.snapTo(shifted)
                                        pageDX.animateTo(0f, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow))
                                    }
                                } else {
                                    scope.launch {
                                        pageDX.animateTo(0f, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow))
                                    }
                                }
                            }
                            DragMode.DISMISS -> {
                                val minFlingDy = with(density) { 40.dp.toPx() }
                                val minFlingVy = with(density) { 800.dp.toPx() }
                                if (totalDy > dismissThresholdPx || (velocity.y > minFlingVy && totalDy > minFlingDy)) {
                                    latestClose()
                                } else {
                                    scope.launch {
                                        dismissDY.animateTo(0f, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow))
                                    }
                                }
                            }
                            DragMode.SCROLL -> {
                                val predicted = panY.value + velocity.y * 0.22f
                                val target = fit.clampedScroll(predicted.toDouble()).toFloat()
                                scope.launch {
                                    panY.animateTo(target, spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessLow))
                                }
                            }
                            DragMode.PINCH -> {
                                if (scale.value < 1.01f) {
                                    val settled = fit.pan(panX.value.toDouble(), panY.value.toDouble(), scale.value.toDouble(), 1.0)
                                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                        scale.snapTo(1f)
                                        panX.snapTo(settled.x.toFloat())
                                        panY.snapTo(settled.y.toFloat())
                                    }
                                }
                            }
                            DragMode.PAN, DragMode.IDLE -> Unit
                        }
                    }
                }
                .graphicsLayer {
                    val s = 1f - dismissProgress * 0.12f
                    scaleX = s
                    scaleY = s
                    translationY = dismissDY.value
                },
        ) {
            val w = viewport.width.toFloat()
            val stride = w + gapPx
            val range = maxOf(0, index - 1)..minOf(pages.lastIndex, index + 1)
            for (i in range) {
                val page = pages[i]
                key(page.key) {
                    val isCurrent = i == index
                    val deltaIndex = i - index
                    ViewerPage(
                        page = page,
                        isCurrent = isCurrent,
                        viewport = viewport,
                        scale = if (isCurrent) scale.value else 1f,
                        panX = if (isCurrent) panX.value else 0f,
                        panY = if (isCurrent) panY.value else 0f,
                        geometry = ::geometryFor,
                        captionHeight = captionHeight,
                        onReady = { bmp ->
                            if (bmp != null) loaded[page.key] = bmp else loaded.remove(page.key)
                        },
                        modifier = Modifier
                            .fillMaxSize()
                            .graphicsLayer { translationX = deltaIndex * stride + pageDX.value },
                    )
                }
            }
        }

        val counter: (@Composable (Modifier) -> Unit)? = if (pages.size > 1) { modifier -> CounterPill(index, pages.size, modifier) } else null
        val caption = currentPage.caption
        if (caption == null) {
            // Page counter pill ("1 / N") at the bottom when viewing more than one image.
            counter?.invoke(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 30.dp).alpha(1f - dismissProgress))
        } else {
            // The room the caption takes at rest: two lines and Show more, whatever this page says.
            ViewerCaption(ImageViewerCaption(" ", "\n", null) {}, counter, open = false, onToggle = null, maxHeight = Dp.Unspecified,
                Modifier.align(Alignment.BottomCenter).alpha(0f).clearAndSetSemantics { }.onSizeChanged { captionHeight = it.height })
            // Zooming in past 1x fades it, as pulling down does; faded, it takes no touches.
            val shown by animateFloatAsState(if (scale.value > 1.01f) 0f else 1f, label = "caption")
            if (shown > 0f) key(currentPage.key) {
                val most = with(density) { maxOf(viewport.height * 0.4f, captionHeight.toFloat()).toDp() }
                ViewerCaption(caption, counter, open = expandedKey == currentPage.key,
                    onToggle = { expandedKey = if (expandedKey == currentPage.key) null else currentPage.key }, maxHeight = most,
                    // Touches on the caption never close the viewer.
                    Modifier.align(Alignment.BottomCenter).alpha(shown * (1f - dismissProgress)).pointerInput(Unit) { detectTapGestures { } }
                        .testTag("image-viewer:caption"))
            }
        }

        // Long-press dark bottom action sheet menu (Save to Photos, Copy, Share…, Cancel).
        ImageMenuOverlay(
            visible = menuOpen,
            enabled = !busy,
            onDismiss = { onMenuOpenChange(false) },
            onSaveToPhotos = {
                onMenuOpenChange(false)
                runAction(onSaved = { ok ->
                    if (ok) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    notice = SaveNotice(saved = ok)
                }) { page, data -> saveImageToPhotos(context, page.name, data) }
            },
            onCopy = {
                onMenuOpenChange(false)
                runAction { page, data ->
                    handOffFile(context, page.name, page.mime, data, "copy")
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                }
            },
            onShare = {
                onMenuOpenChange(false)
                runAction { page, data ->
                    handOffFile(context, page.name, page.mime, data, Intent.ACTION_SEND, l10n)
                }
            },
        )

        // Top floating save-result notice card, gone after two seconds.
        SaveNoticeOverlay(
            notice = notice,
            onExpired = { id -> if (notice?.id == id) notice = null },
            modifier = Modifier.align(Alignment.TopCenter),
        )
    }
}

/** How [bitmap] lies in [room], the part of the [screen] the caption leaves; long is still measured against the whole screen. */
private fun viewerFit(bitmap: Bitmap?, room: IntSize, screen: IntSize) = ImageViewerGeometry(
    imageWidth = bitmap?.width?.toDouble() ?: 0.0,
    imageHeight = bitmap?.height?.toDouble() ?: 0.0,
    viewportWidth = room.width.toDouble(),
    viewportHeight = room.height.toDouble(),
    longerThan = if (room == screen) null else maxOf(screen.width, screen.height).toDouble() / minOf(screen.width, screen.height).coerceAtLeast(1),
)

@Composable
private fun CounterPill(index: Int, count: Int, modifier: Modifier) {
    val l10n = LocalOrbitL10n.current
    Box(
        modifier
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.16f))
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .testTag("image-viewer:counter")
            .semantics { contentDescription = l10n.t(Sessions.transcriptImageOf,
                mapOf("index" to "${index + 1}", "count" to "$count")) },
    ) {
        Text(
            "${index + 1} / $count",
            color = Color.White.copy(alpha = 0.92f),
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
        )
    }
}

/** The position, the check's name and its conclusion under a picture. Open, the text scrolls inside [maxHeight]. */
@Composable
private fun ViewerCaption(
    caption: ImageViewerCaption,
    counter: (@Composable (Modifier) -> Unit)?,
    open: Boolean,
    /** Null for the stand-in that only takes the collapsed caption's height, with the control drawn. */
    onToggle: (() -> Unit)?,
    maxHeight: Dp,
    modifier: Modifier,
) {
    if (counter == null && caption.name == null && caption.text == null) return
    var cut by remember(caption.text) { mutableStateOf(onToggle == null) }
    Column(
        modifier
            .fillMaxWidth()
            .then(if (open) Modifier.heightIn(max = maxHeight) else Modifier)
            .background(CAPTION_FILL)
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets(bottom = 30.dp)))
            .padding(start = 16.dp, top = 12.dp, end = 16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        counter?.invoke(Modifier.align(Alignment.CenterHorizontally).padding(bottom = 6.dp))
        caption.name?.let { name ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                caption.mark()
                Text(name, Modifier.testTag("image-viewer:caption:name"), color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
            }
        }
        caption.text?.let { text ->
            Text(
                text,
                Modifier.testTag("image-viewer:caption:text")
                    .then(if (open) Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()) else Modifier),
                color = Color.White.copy(alpha = if (open) 0.86f else 0.72f),
                style = MaterialTheme.typography.bodySmall,
                maxLines = if (open) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { if (!open && onToggle != null) cut = it.hasVisualOverflow },
            )
            if (open || cut) ConclusionToggle(open, caption.check, Color.White, Modifier.testTag("image-viewer:caption:toggle").padding(vertical = 4.dp)) { onToggle?.invoke() }
        }
    }
}

/** Show more / Show less under a check's conclusion, on the landing card and in the viewer; its touch target grows to 48 dp by itself. */
@Composable
internal fun ConclusionToggle(open: Boolean, check: String?, color: Color, modifier: Modifier = Modifier, onToggle: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val label = check?.let { l10n.t(if (open) Projects.landingShotShowLessOf else Projects.landingShotShowMoreOf, mapOf("check" to it)) }
    Text(
        l10n.t(if (open) Common.showLess else Projects.landingChangeShowMore),
        Modifier
            .clickable(role = Role.Button, onClick = onToggle)
            .semantics {
                if (label != null) contentDescription = label
                if (open) collapse { onToggle(); true } else expand { onToggle(); true }
            }
            .then(modifier),
        color = color,
        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
    )
}

/** `EvidenceFiles.expiredLine` in the reader's language: "Expired Dec 2", or "Expired" from a server that does not say when. */
internal fun expiredLine(at: String?, l10n: OrbitL10n): String {
    val date = at?.let { EvidenceFiles.expiryDate(it) } ?: return l10n.t(Sessions.transcriptExpired)
    val said = if (l10n.language == UiLanguage.EN) date else l10n.formatDate(Date.from(Instant.parse(at)))
    return l10n.t(Sessions.transcriptExpiredOn, mapOf("date" to said))
}

@Suppress("ProduceStateDoesNotAssignValue")
@Composable
private fun ViewerPage(
    page: ImageViewerPage,
    isCurrent: Boolean,
    viewport: IntSize,
    scale: Float,
    panX: Float,
    panY: Float,
    geometry: (Bitmap?) -> ImageViewerGeometry,
    captionHeight: Int,
    onReady: (Bitmap?) -> Unit,
    modifier: Modifier,
) {
    val density = LocalDensity.current
    var attempt by remember(page.key) { mutableIntStateOf(0) }
    val state by produceState<ViewerPageState>(ViewerPageState.Loading, page.key, attempt) {
        val producer = this
        withContext(Dispatchers.Main.immediate) {
            producer.value = ViewerPageState.Loading
            producer.value = try {
                val data = page.bytes()
                val bitmap = withContext(Dispatchers.Default) {
                    decodeAttachmentImage({ data.inputStream() }, maxDimension = 2560)
                }
                ViewerPageState.Ready(bitmap)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (failure: Exception) {
                if (EvidenceFiles.isExpiredRead(failure)) {
                    ViewerPageState.Expired(EvidenceFiles.expiredAtOf(failure))
                } else {
                    ViewerPageState.Failed
                }
            }
        }
    }

    DisposableEffect(page.key, state) {
        val ready = (state as? ViewerPageState.Ready)?.bitmap
        onReady(ready)
        onDispose { onReady(null) }
    }

    Box(modifier.clipToBounds().padding(bottom = with(density) { captionHeight.toDp() }), contentAlignment = Alignment.Center) {
        when (val s = state) {
            ViewerPageState.Loading -> CircularProgressIndicator(color = Color.White)
            is ViewerPageState.Expired -> Text(
                expiredLine(s.at, LocalOrbitL10n.current),
                Modifier.padding(horizontal = 24.dp).testTag("attachment-expired"),
                color = Color.White.copy(alpha = 0.6f),
                style = MaterialTheme.typography.bodyMedium,
            )
            ViewerPageState.Failed -> if (page.caption == null) Icon(
                painterResource(R.drawable.ic_image),
                contentDescription = LocalOrbitL10n.current.t(Sessions.transcriptViewerUnavailable),
                modifier = Modifier.size(48.dp).testTag("image-viewer:failed"),
                tint = Color.White.copy(alpha = 0.4f),
            ) else Column(
                Modifier.padding(horizontal = 24.dp).testTag("image-viewer:failed"),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                val l10n = LocalOrbitL10n.current
                Text(l10n.t(Drive.viewerPictureFailed), color = Color.White.copy(alpha = 0.72f), style = MaterialTheme.typography.bodyMedium)
                Text(
                    l10n.t(Common.retry),
                    Modifier
                        .clip(CircleShape)
                        .background(Color.White.copy(alpha = 0.1f))
                        .border(1.dp, Color.White.copy(alpha = 0.24f), CircleShape)
                        .clickable(role = Role.Button) { attempt++ }
                        .semantics { contentDescription = l10n.t(Sessions.transcriptRetryOpening, mapOf("name" to page.description)) }
                        .padding(horizontal = 18.dp, vertical = 8.dp)
                        .testTag("image-viewer:retry"),
                    color = Color.White,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                )
            }
            is ViewerPageState.Ready -> {
                val fit = geometry(s.bitmap)
                val sizeModifier = if (fit.restWidth > 0.0 && fit.restHeight > 0.0 && viewport.width > 0 && viewport.height > 0) {
                    with(density) { Modifier.requiredSize(fit.restWidth.toFloat().toDp(), fit.restHeight.toFloat().toDp()) }
                } else {
                    Modifier.fillMaxSize()
                }
                val restOffsetY = fit.restOffsetY.toFloat()
                Image(
                    bitmap = s.bitmap.asImageBitmap(),
                    contentDescription = if (isCurrent) page.description else null,
                    modifier = sizeModifier
                        .then(if (isCurrent) Modifier.testTag("image-viewer:image") else Modifier)
                        .graphicsLayer {
                            scaleX = scale
                            scaleY = scale
                            translationX = if (isCurrent) panX else 0f
                            translationY = if (isCurrent) restOffsetY + panY else restOffsetY
                        },
                )
            }
        }
    }
}

@Composable
private fun ImageMenuOverlay(
    visible: Boolean,
    enabled: Boolean,
    onDismiss: () -> Unit,
    onSaveToPhotos: () -> Unit,
    onCopy: () -> Unit,
    onShare: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(
            visible = visible,
            enter = fadeIn(tween(180)),
            exit = fadeOut(tween(180)),
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.45f))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = onDismiss,
                    ),
            )
        }
        AnimatedVisibility(
            visible = visible,
            enter = slideInVertically(spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessMediumLow)) { it },
            exit = slideOutVertically(spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessMediumLow)) { it },
        ) {
            Column(
                Modifier
                    .widthIn(max = 500.dp)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 8.dp, vertical = 8.dp)
                    .testTag("image-viewer:menu"),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.fillMaxWidth().clip(MENU_SHAPE).background(MENU_FILL)) {
                    ImageMenuRow(l10n.t(Sessions.transcriptPhotoSave), enabled = enabled, onClick = onSaveToPhotos)
                    HorizontalDivider(thickness = 0.5.dp, color = Color.White.copy(alpha = 0.16f))
                    ImageMenuRow(l10n.t(Sessions.ownerRequestStepCopy), enabled = enabled, onClick = onCopy)
                    HorizontalDivider(thickness = 0.5.dp, color = Color.White.copy(alpha = 0.16f))
                    ImageMenuRow(l10n.t(Sessions.listShareEllipsis), enabled = enabled, onClick = onShare)
                }
                Box(Modifier.fillMaxWidth().clip(MENU_SHAPE).background(MENU_FILL)) {
                    ImageMenuRow(l10n.t(Common.cancel), weight = FontWeight.SemiBold, enabled = true, onClick = onDismiss)
                }
            }
        }
    }
}

@Composable
private fun ImageMenuRow(
    title: String,
    weight: FontWeight = FontWeight.Normal,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 57.dp)
            .clickable(
                enabled = enabled,
                role = Role.Button,
                interactionSource = remember { MutableInteractionSource() },
                indication = ripple(color = Color.White),
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            title,
            color = if (enabled) MENU_ACCENT else MENU_ACCENT.copy(alpha = 0.45f),
            fontSize = 20.sp,
            fontWeight = weight,
        )
    }
}

@Composable
private fun SaveNoticeOverlay(
    notice: SaveNotice?,
    onExpired: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var displayed by remember { mutableStateOf<SaveNotice?>(null) }
    if (notice != null) displayed = notice
    LaunchedEffect(notice?.id) {
        val id = notice?.id ?: return@LaunchedEffect
        delay(2_000L)
        onExpired(id)
    }
    AnimatedVisibility(
        visible = notice != null,
        modifier = modifier.statusBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp),
        enter = slideInVertically(spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMedium)) { -it } + fadeIn(tween(150)),
        exit = slideOutVertically(spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMedium)) { -it } + fadeOut(tween(150)),
    ) {
        displayed?.let { shown ->
            val shape = RoundedCornerShape(18.dp)
            Row(
                Modifier
                    .widthIn(max = 560.dp)
                    .fillMaxWidth()
                    .shadow(12.dp, shape, ambientColor = Color.Black.copy(alpha = 0.35f), spotColor = Color.Black.copy(alpha = 0.35f))
                    .clip(shape)
                    .background(NOTICE_FILL)
                    .border(0.7.dp, Color.White.copy(alpha = 0.08f), shape)
                    .padding(horizontal = 18.dp, vertical = 12.dp)
                    .testTag("image-viewer:notice")
                    .semantics { liveRegion = LiveRegionMode.Polite },
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    painterResource(if (shown.saved) R.drawable.ic_check_circle else R.drawable.ic_x_circle),
                    contentDescription = null,
                    modifier = Modifier.size(22.dp),
                    tint = if (shown.saved) NOTICE_GREEN else NOTICE_RED,
                )
                Text(
                    LocalOrbitL10n.current.t(shown.message),
                    modifier = Modifier.weight(1f),
                    color = Color.White,
                    style = MaterialTheme.typography.bodyLarge,
                )
            }
        }
    }
}
