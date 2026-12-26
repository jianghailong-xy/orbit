package io.orbitd.android.directory

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.SessionAction
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** One action a session or project row offers on a swipe (iOS `RowSwipeAction`). */
internal data class RowSwipeAction(
    val id: String,
    val title: String,
    @param:DrawableRes val icon: Int,
    val tint: Color,
    val destructive: Boolean = false,
    val enabled: Boolean = true,
    val testTag: String? = null,
    val perform: () -> Unit,
)

/** iOS `SessionRowActions` swipe button words, checked against the Swift sources by `RowSwipeCopyParityTest`. */
internal object SessionSwipeCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val COMPLETE: String get() = COMPLETE(en)
    fun COMPLETE(l10n: OrbitL10n) = l10n.t(Sessions.listComplete)
    val MOVE_TO_OPEN: String get() = MOVE_TO_OPEN(en)
    fun MOVE_TO_OPEN(l10n: OrbitL10n) = l10n.t(Sessions.listMoveToOpen)
    val PIN: String get() = PIN(en)
    fun PIN(l10n: OrbitL10n) = l10n.t(Sessions.listPin)
    val UNPIN: String get() = UNPIN(en)
    fun UNPIN(l10n: OrbitL10n) = l10n.t(Sessions.listUnpin)
    val SHARE: String get() = SHARE(en)
    fun SHARE(l10n: OrbitL10n) = l10n.t(Sessions.listShare)
    val MOVE: String get() = MOVE(en)
    fun MOVE(l10n: OrbitL10n) = l10n.t(Sessions.folderMove)
    val DELETE: String get() = DELETE(en)
    fun DELETE(l10n: OrbitL10n) = l10n.t(Sessions.listDelete)
    val DELETE_PERMANENTLY: String get() = DELETE_PERMANENTLY(en)
    fun DELETE_PERMANENTLY(l10n: OrbitL10n) = l10n.t(Sessions.listDeletePermanently)
}

/** iOS system tint palette for circle swipe buttons and the slid row card, tuned for light and dark themes. */
internal object SwipePalette {
    @Composable private fun isDark(): Boolean = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    @Composable fun green(): Color = if (isDark()) Color(0xFF30D158) else Color(0xFF34C759)
    @Composable fun blue(): Color = if (isDark()) Color(0xFF0A84FF) else Color(0xFF007AFF)
    @Composable fun indigo(): Color = if (isDark()) Color(0xFF5E5CE6) else Color(0xFF5856D6)
    @Composable fun orange(): Color = if (isDark()) Color(0xFFFF9F0A) else Color(0xFFFF9500)
    @Composable fun red(): Color = if (isDark()) Color(0xFFFF453A) else Color(0xFFFF3B30)
    /** iOS `.systemGray5`: the rounded card surface behind a slid row. */
    @Composable fun card(): Color = if (isDark()) Color(0xFF2C2C2E) else Color(0xFFE5E5EA)
}

/**
 * The list's half of circle row swipes (iOS `RowSwipeState`): which row is open — opening another closes it, scrolling the list
 * closes it, and while any row is open a tap on any row only closes it.
 */
@Stable
internal class RowSwipeState {
    var openId by mutableStateOf<Any?>(null)
}

internal val LocalRowSwipeState = compositionLocalOf<RowSwipeState?> { null }

/** Creates a [RowSwipeState] for a list and closes any open row as soon as [listState] starts scrolling. */
@Composable
internal fun rememberRowSwipeState(listState: LazyListState? = null): RowSwipeState {
    val state = remember { RowSwipeState() }
    if (listState != null) {
        LaunchedEffect(listState, state) {
            snapshotFlow { listState.isScrollInProgress }.collect { scrolling ->
                if (scrolling && state.openId != null) state.openId = null
            }
        }
    }
    return state
}

private enum class SwipeSide { LEADING, TRAILING }

private val CIRCLE_DIAMETER = 46.dp
private val CARD_RADIUS = 24.dp
private val GAP_DP = RowSwipeGeometry.GAP.dp
private val SHUTTING_SPEC = tween<Float>(durationMillis = 350, easing = FastOutSlowInEasing)
private val SNAPPY_SPEC = spring<Float>(dampingRatio = 0.85f, stiffness = Spring.StiffnessMedium)
private val FULL_SWIPE_SPEC = tween<Float>(durationMillis = 250, easing = FastOutSlowInEasing)

/**
 * A row with iOS 26-style circle swipe actions behind it (iOS `CircleSwipeRow` in `RowSwipeActions.swift`).
 *
 * Each side lists its actions from the screen edge inward: [leading] index 0 is outermost on the left (and runs on a full swipe right
 * when [leadingFullSwipe] is true); [trailing] index 0 is outermost on the right, so trailing buttons lay out reversed left-to-right.
 * Horizontal drags are claimed only when moving more across than up or down, keeping vertical list scrolling smooth and preventing the
 * shell drawer from opening while swiping a row.
 */
@Composable
internal fun CircleSwipeRow(
    id: Any,
    leading: List<RowSwipeAction>,
    trailing: List<RowSwipeAction>,
    leadingFullSwipe: Boolean,
    fullSwipeRemovesRow: Boolean = true,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    if (leading.isEmpty() && trailing.isEmpty()) {
        Box(modifier.fillMaxWidth()) { content() }
        return
    }
    val shared = LocalRowSwipeState.current
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val measurer = rememberTextMeasurer()
    val labelStyle = MaterialTheme.typography.labelMedium.copy(fontSize = 12.sp, lineHeight = 15.sp)
    val cardColor = SwipePalette.card()
    val surfaceColor = MaterialTheme.colorScheme.surface

    val leadingSlots = remember(leading, labelStyle, density) {
        leading.map { action -> measureSlotDp(action.title, measurer, labelStyle, density) }
    }
    val trailingSlots = remember(trailing, labelStyle, density) {
        trailing.map { action -> measureSlotDp(action.title, measurer, labelStyle, density) }
    }

    var rowWidthDp by remember { mutableFloatStateOf(0f) }
    val offsetDp = remember(id) { Animatable(0f) }
    var isDragging by remember(id) { mutableStateOf(false) }
    var shownSide by remember(id) { mutableStateOf<SwipeSide?>(null) }
    var settleJob by remember(id) { mutableStateOf<Job?>(null) }

    val geometry = RowSwipeGeometry(
        leadingWidth = RowSwipeGeometry.openWidth(leadingSlots),
        trailingWidth = RowSwipeGeometry.openWidth(trailingSlots),
        rowWidth = rowWidthDp.toDouble(),
        leadingFullSwipe = leadingFullSwipe && leading.firstOrNull()?.enabled == true,
    )
    val armed = isDragging && geometry.isFullSwipe(offsetDp.value.toDouble())

    // Medium haptic pulse when crossing into full-swipe range, matching iOS sensoryFeedback(.impact).
    var wasArmed by remember(id) { mutableStateOf(false) }
    LaunchedEffect(armed) {
        if (armed && !wasArmed) haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        wasArmed = armed
    }

    val currentGeometry by rememberUpdatedState(geometry)
    val currentLeading by rememberUpdatedState(leading)
    val currentShared by rememberUpdatedState(shared)

    fun claimOpen() {
        val state = currentShared ?: return
        if (state.openId != id) state.openId = id
    }

    fun closeRow() {
        settleJob?.cancel()
        settleJob = scope.launch {
            offsetDp.animateTo(0f, SHUTTING_SPEC)
            if (offsetDp.value == 0f) {
                shownSide = null
                val state = currentShared
                if (state != null && state.openId == id) state.openId = null
            }
        }
    }

    fun settle(rest: RowSwipeGeometry.Rest) {
        val g = currentGeometry
        val target = g.offset(at = rest).toFloat()
        settleJob?.cancel()
        when (rest) {
            RowSwipeGeometry.Rest.LEADING, RowSwipeGeometry.Rest.TRAILING -> {
                claimOpen()
                shownSide = if (rest == RowSwipeGeometry.Rest.LEADING) SwipeSide.LEADING else SwipeSide.TRAILING
                settleJob = scope.launch { offsetDp.animateTo(target, SNAPPY_SPEC) }
            }
            RowSwipeGeometry.Rest.CLOSED -> closeRow()
            RowSwipeGeometry.Rest.FULL_SWIPE -> {
                val state = currentShared
                if (state != null && state.openId == id) state.openId = null
                val action = currentLeading.firstOrNull() ?: run { closeRow(); return }
                settleJob = scope.launch {
                    if (fullSwipeRemovesRow) {
                        offsetDp.animateTo(target, FULL_SWIPE_SPEC)
                        action.perform()
                        // A completed or reopened row leaves the list; one that stays (confirmation dialog or failed request)
                        // comes back once the list has had its chance to drop it.
                        delay(500)
                    } else {
                        action.perform()
                    }
                    offsetDp.animateTo(0f, SHUTTING_SPEC)
                    if (offsetDp.value == 0f) shownSide = null
                }
            }
        }
    }

    // Close when another row claims openId or the list scrolls (clearing openId).
    LaunchedEffect(shared?.openId) {
        if (shared != null && shared.openId != id && !isDragging && (offsetDp.value != 0f || shownSide != null)) {
            closeRow()
        }
    }

    DisposableEffect(id, shared) {
        onDispose {
            settleJob?.cancel()
            if (shared != null && shared.openId == id) shared.openId = null
        }
    }

    val a11yActions = remember(leading, trailing) {
        (leading + trailing).filter { it.enabled }.map { action ->
            CustomAccessibilityAction(action.title) { action.perform(); true }
        }
    }

    Box(
        modifier
            .fillMaxWidth()
            .onSizeChanged { size -> rowWidthDp = with(density) { size.width.toDp().value } }
            .semantics { if (a11yActions.isNotEmpty()) customActions = a11yActions }
            .pointerInput(id) {
                val pxPerDp = density.density
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val initialSlop = awaitSidewaysSlopOrCancellation(down.id, viewConfiguration.touchSlop)
                        ?: return@awaitEachGesture
                    val velocityTracker = VelocityTracker()
                    settleJob?.cancel()
                    val dragStartDp = offsetDp.value.toDouble()
                    var rawDxPx = initialSlop.second
                    isDragging = true
                    claimOpen()
                    velocityTracker.addPosition(down.uptimeMillis, Offset.Zero)
                    velocityTracker.addPosition(initialSlop.first.uptimeMillis, Offset(rawDxPx, 0f))
                    val firstOffset = currentGeometry.dragged(dragStartDp + (rawDxPx / pxPerDp)).toFloat()
                    scope.launch { offsetDp.snapTo(firstOffset) }
                    if (firstOffset != 0f) shownSide = if (firstOffset > 0f) SwipeSide.LEADING else SwipeSide.TRAILING

                    val completed = horizontalDrag(down.id) { change ->
                        val deltaX = change.positionChange().x
                        change.consume()
                        rawDxPx += deltaX
                        velocityTracker.addPosition(change.uptimeMillis, Offset(rawDxPx, 0f))
                        val next = currentGeometry.dragged(dragStartDp + (rawDxPx / pxPerDp)).toFloat()
                        scope.launch { offsetDp.snapTo(next) }
                        if (next != 0f) shownSide = if (next > 0f) SwipeSide.LEADING else SwipeSide.TRAILING
                    }
                    isDragging = false
                    val lifted = currentGeometry.dragged(dragStartDp + (rawDxPx / pxPerDp))
                    val velocityDp = if (completed) velocityTracker.calculateVelocity().x.toDouble() / pxPerDp else 0.0
                    settle(currentGeometry.rest(offset = lifted, velocity = velocityDp))
                }
            },
    ) {
        // Revealed circle buttons: only composed while a side is shown so shut rows stay light and leave no stray tap targets.
        val side = shownSide
        if (side != null) {
            val revealed = abs(offsetDp.value.toDouble())
            val isLeading = side == SwipeSide.LEADING
            val actions = if (isLeading) leading else trailing
            val slots = if (isLeading) leadingSlots else trailingSlots
            val laidOut = if (isLeading) actions else actions.asReversed()
            Row(
                Modifier
                    .matchParentSize()
                    .padding(horizontal = GAP_DP),
                horizontalArrangement = Arrangement.spacedBy(GAP_DP, if (isLeading) Alignment.Start else Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                laidOut.forEach { action ->
                    val index = actions.indexOfFirst { it.id == action.id }.coerceAtLeast(0)
                    val slotWidth = slots.getOrElse(index) { RowSwipeGeometry.SLOT }
                    val reveal = RowSwipeGeometry.reveal(index, slots, revealed)
                    val fullSwipeTarget = armed && isLeading && index == 0
                    SwipeCircleButton(
                        action = action,
                        slotWidthDp = slotWidth,
                        reveal = reveal,
                        armed = armed,
                        fullSwipeTarget = fullSwipeTarget,
                        interactable = !isDragging,
                        labelStyle = labelStyle,
                        onClick = {
                            closeRow()
                            action.perform()
                        },
                    )
                }
            }
        }

        // Foreground row content: wears the rounded card while slid, plain surface while closed.
        val showCard = offsetDp.value != 0f || shownSide != null
        Box(
            Modifier
                .fillMaxWidth()
                .offset { IntOffset((offsetDp.value * density.density).roundToInt(), 0) }
                .then(
                    if (showCard) Modifier.clip(RoundedCornerShape(CARD_RADIUS)).background(cardColor)
                    else Modifier.background(surfaceColor),
                ),
        ) {
            content()
            // While any row in the list is open, a tap on any row only closes it rather than opening a session.
            if (offsetDp.value != 0f || shared?.openId != null) {
                Box(
                    Modifier
                        .matchParentSize()
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) {
                            if (offsetDp.value != 0f) closeRow() else shared?.openId = null
                        },
                )
            }
        }
    }
}

@Composable
private fun SwipeCircleButton(
    action: RowSwipeAction,
    slotWidthDp: Double,
    reveal: Double,
    armed: Boolean,
    fullSwipeTarget: Boolean,
    interactable: Boolean,
    labelStyle: androidx.compose.ui.text.TextStyle,
    onClick: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()

    val animScale by animateFloatAsState(
        targetValue = reveal.toFloat().coerceAtLeast(0.01f),
        animationSpec = if (reveal >= 1.0) spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMediumLow)
        else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium),
        label = "swipe-reveal-scale",
    )
    val animAlpha by animateFloatAsState(
        targetValue = if (armed && !fullSwipeTarget) 0f else RowSwipeGeometry.revealOpacity(reveal).toFloat(),
        animationSpec = tween(durationMillis = 150),
        label = "swipe-reveal-alpha",
    )
    val circleScale by animateFloatAsState(
        targetValue = when {
            pressed -> 0.94f
            fullSwipeTarget -> 1.12f
            else -> 1f
        },
        animationSpec = spring(dampingRatio = 0.8f, stiffness = Spring.StiffnessMedium),
        label = "swipe-circle-scale",
    )
    val pressAlpha = if (!action.enabled) 0.4f else if (pressed) 0.7f else 1f

    Column(
        Modifier
            .width(slotWidthDp.dp)
            .graphicsLayer {
                scaleX = animScale
                scaleY = animScale
                alpha = animAlpha * pressAlpha
            }
            .then(if (action.testTag != null) Modifier.testTag(action.testTag) else Modifier)
            .semantics { contentDescription = action.title }
            .clickable(
                interactionSource = interaction,
                indication = null,
                enabled = action.enabled && interactable,
                role = Role.Button,
                onClickLabel = action.title,
                onClick = onClick,
            ),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier
                .size(CIRCLE_DIAMETER)
                .graphicsLayer {
                    scaleX = circleScale
                    scaleY = circleScale
                }
                .background(action.tint, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(action.icon), null, Modifier.size(20.dp), tint = Color.White)
        }
        Spacer(Modifier.height(3.dp))
        Text(
            action.title,
            style = labelStyle,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            softWrap = false,
        )
    }
}

/**
 * Waits until pointer [pointerId] exceeds [touchSlop], claiming the gesture only if horizontal travel exceeds vertical travel
 * (mirroring iOS `SidewaysPan.gestureRecognizerShouldBegin`). Returns null on vertical scrolls, taps, or already-consumed pointers.
 */
private suspend fun AwaitPointerEventScope.awaitSidewaysSlopOrCancellation(
    pointerId: PointerId,
    touchSlop: Float,
): Pair<PointerInputChange, Float>? {
    var totalDx = 0f
    var totalDy = 0f
    while (true) {
        val event = awaitPointerEvent()
        val change = event.changes.firstOrNull { it.id == pointerId } ?: return null
        if (change.isConsumed || !change.pressed) return null
        val delta = change.positionChange()
        totalDx += delta.x
        totalDy += delta.y
        val absX = abs(totalDx)
        val absY = abs(totalDy)
        if (absX >= touchSlop || absY >= touchSlop) {
            if (absX > absY) {
                change.consume()
                return change to totalDx
            }
            return null
        }
    }
}

private fun measureSlotDp(
    title: String,
    measurer: androidx.compose.ui.text.TextMeasurer,
    style: androidx.compose.ui.text.TextStyle,
    density: androidx.compose.ui.unit.Density,
): Double {
    val textWidthDp = with(density) {
        measurer.measure(title, style = style, maxLines = 1, softWrap = false).size.width.toDp().value.toDouble()
    }
    return max(RowSwipeGeometry.SLOT, textWidthDp + 4.0)
}

/**
 * Builds the leading and trailing swipe actions for a plain session row, mirroring iOS `SessionRowActions.swift`:
 *   • Leading (swipe right): Complete (green) or Move to Open (blue), then Pin/Unpin (indigo, omitted in Trash); full swipe runs the first.
 *   • Trailing (swipe left): Delete (red, outermost; Delete Permanently in Trash), then Move (indigo, omitted in Trash and for project
 *     members whose project has its own row), then Share (blue, omitted in Trash) — reading Share · Move · Delete left-to-right.
 */
@Composable
internal fun SwipeableSessionRow(
    session: DirectorySession,
    view: SessionView,
    hasProjectMark: Boolean = false,
    onComplete: () -> Unit,
    onRestore: () -> Unit,
    onPin: () -> Unit,
    onShare: (() -> Unit)? = null,
    onMove: (() -> Unit)? = null,
    onDelete: () -> Unit,
    onPurge: () -> Unit,
    content: @Composable () -> Unit,
) {
    val isTrash = view == SessionView.TRASH
    val isCompleted = view == SessionView.COMPLETED
    val canComplete = session.capabilities?.allows(SessionAction.COMPLETE) ?: true
    val canRestore = session.capabilities?.allows(SessionAction.RESTORE) ?: true
    val canPerformPositive = if (isCompleted || isTrash) canRestore else canComplete
    val l10n = LocalOrbitL10n.current
    val pinned = session.pinnedAt != null

    val green = SwipePalette.green()
    val blue = SwipePalette.blue()
    val indigo = SwipePalette.indigo()
    val red = SwipePalette.red()

    val positiveAction = if (isCompleted || isTrash) {
        RowSwipeAction(
            id = "restore",
            title = SessionSwipeCopy.MOVE_TO_OPEN(l10n),
            icon = R.drawable.ic_tray_arrow_up,
            tint = blue,
            enabled = canRestore,
            testTag = "session-swipe-action:restore",
            perform = onRestore,
        )
    } else {
        RowSwipeAction(
            id = "complete",
            title = SessionSwipeCopy.COMPLETE(l10n),
            icon = R.drawable.ic_check_circle,
            tint = green,
            enabled = canComplete,
            testTag = "session-swipe-action:complete",
            perform = onComplete,
        )
    }

    val pinAction = RowSwipeAction(
        id = if (pinned) "unpin" else "pin",
        title = if (pinned) SessionSwipeCopy.UNPIN(l10n) else SessionSwipeCopy.PIN(l10n),
        icon = if (pinned) R.drawable.ic_pin_slash else R.drawable.ic_pin,
        tint = indigo,
        testTag = if (pinned) "session-swipe-action:unpin" else "session-swipe-action:pin",
        perform = onPin,
    )

    val deleteAction = if (isTrash) {
        RowSwipeAction(
            id = "purge",
            title = SessionSwipeCopy.DELETE_PERMANENTLY(l10n),
            icon = R.drawable.ic_trash_slash,
            tint = red,
            destructive = true,
            testTag = "session-swipe-action:purge",
            perform = onPurge,
        )
    } else {
        RowSwipeAction(
            id = "delete",
            title = SessionSwipeCopy.DELETE(l10n),
            icon = R.drawable.ic_trash,
            tint = red,
            destructive = true,
            testTag = "session-swipe-action:delete",
            perform = onDelete,
        )
    }

    // A project member moves with its project's row unless the list has no row for that project here (iOS SessionRow.moveAction).
    val canMove = !isTrash && onMove != null && (hasProjectMark || session.projectMembership?.isCoordinator != false)
    val moveAction = if (canMove) {
        RowSwipeAction(
            id = "move",
            title = SessionSwipeCopy.MOVE(l10n),
            icon = R.drawable.ic_folder,
            tint = indigo,
            testTag = "session-swipe-action:move",
            perform = onMove!!,
        )
    } else null

    val shareAction = if (!isTrash && onShare != null) {
        RowSwipeAction(
            id = "share",
            title = SessionSwipeCopy.SHARE(l10n),
            icon = R.drawable.ic_share,
            tint = blue,
            testTag = "session-swipe-action:share",
            perform = onShare,
        )
    } else null

    val leading = if (isTrash) listOf(positiveAction) else listOf(positiveAction, pinAction)
    val trailing = listOfNotNull(deleteAction, moveAction, shareAction)

    CircleSwipeRow(
        id = session.id,
        leading = leading,
        trailing = trailing,
        leadingFullSwipe = canPerformPositive,
        modifier = Modifier.testTag("session-swipe:${session.id}"),
        content = content,
    )
}

/** A folder row wrapped in Option C swipe actions (mirroring iOS `AgentsView.folderSwipeable`):
 * swipe right reveals Pin/Unpin (in-place full-swipe) + New Session; swipe left reveals Rename + Delete. */
@Composable
internal fun SwipeableFolderRow(
    folder: Folder,
    onTogglePin: () -> Unit,
    onNewSession: () -> Unit,
    onRename: () -> Unit,
    onDelete: () -> Unit,
    content: @Composable () -> Unit,
) {
    val blue = SwipePalette.blue()
    val indigo = SwipePalette.indigo()
    val red = SwipePalette.red()
    val l10n = LocalOrbitL10n.current
    val pinned = folder.isPinned

    val leading = listOf(
        RowSwipeAction(
            id = if (pinned) "unpin" else "pin",
            title = if (pinned) SessionSwipeCopy.UNPIN(l10n) else SessionSwipeCopy.PIN(l10n),
            icon = if (pinned) R.drawable.ic_pin_slash else R.drawable.ic_pin,
            tint = indigo,
            testTag = "folder-swipe-action:pin",
            perform = onTogglePin,
        ),
        RowSwipeAction(
            id = "new-session",
            title = l10n.t(Sessions.listSwipeNew),
            icon = R.drawable.ic_compose,
            tint = blue,
            testTag = "folder-swipe-action:new-session",
            perform = onNewSession,
        ),
    )
    val trailing = listOf(
        RowSwipeAction(
            id = "delete",
            title = SessionSwipeCopy.DELETE(l10n),
            icon = R.drawable.ic_trash,
            tint = red,
            testTag = "folder-swipe-action:delete",
            perform = onDelete,
        ),
        RowSwipeAction(
            id = "rename",
            title = l10n.t(Sessions.listSwipeRename),
            icon = R.drawable.ic_edit,
            tint = indigo,
            testTag = "folder-swipe-action:rename",
            perform = onRename,
        ),
    )

    CircleSwipeRow(
        id = "folder:${folder.id}",
        leading = leading,
        trailing = trailing,
        leadingFullSwipe = true,
        fullSwipeRemovesRow = false,
        modifier = Modifier.testTag("folder-swipe:${folder.id}"),
        content = content,
    )
}
