package io.orbitd.android.navigation

import androidx.activity.BackEventCompat
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.DraggableState
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.min
import io.orbitd.android.R
import io.orbitd.android.assistant.AssistantMark
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.directory.QueuedDiskLow
import io.orbitd.android.teams.AccountSwitchRow
import io.orbitd.android.teams.TeamColorLine
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import kotlin.math.abs
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/** The drawer's spacing rhythm, iOS `DrawerMetrics`: roomy ~44 dp rows, a hair between them, and a rounded selection pill inset
 * from both edges rather than an edge-to-edge tint. */
internal object DrawerMetrics {
    val hInset = 10.dp
    val padH = 12.dp
    val padV = 11.dp
    val corner = 10.dp
    val textLeading = hInset + padH
}

/** Where the drawer is: [isOpen] is where it is going or resting, [progress] how much of it shows (0 closed … 1 open). */
@Stable
class OrbitDrawerState {
    var isOpen by mutableStateOf(false)
        private set
    internal var width by mutableFloatStateOf(0f)
    internal var offset by mutableFloatStateOf(0f)
    internal val drag = DraggableState { delta -> offset = (offset + delta).coerceIn(0f, width) }
    val progress: Float get() = if (width > 0f) offset / width else 0f

    suspend fun open() = settle(true)
    suspend fun close() = settle(false)

    internal suspend fun settle(open: Boolean, velocity: Float = 0f) {
        isOpen = open
        // Default priority: a finger landing mid-animation takes the drawer over.
        drag.drag(MutatePriority.Default) {
            var last = offset
            val target = if (open) width else 0f
            animate(last, target, velocity, tween(250, easing = FastOutSlowInEasing)) { value, _ -> dragBy(value - last); last = value }
            // The deltas' float sum stops a hair off the end (3e-8 seen): land exactly, or a closed drawer still reads as showing.
            offset = target
        }
    }

    internal fun resize(newWidth: Float) {
        width = newWidth
        offset = if (isOpen) newWidth else 0f
    }
}

@Composable
fun rememberOrbitDrawerState(): OrbitDrawerState = remember { OrbitDrawerState() }

/** iOS `CompactShell`: the drawer stays put at the leading edge and the page slides right off it as a card — corners rounding and
 * its shadow growing in with the peek — kept fully bright, with no scrim. A press on the page's peek, a drag back or Back closes it;
 * when [gesturesEnabled] is true (a destination's root), a horizontal drag opens it past halfway or with a fling, a 200 dp
 * left-edge strip takes Android's system Back for the drawer, and a left-edge Back swipe anywhere else opens it too. On pushed pages ([gesturesEnabled] = false), both the open drag and
 * the edge exclusion stay off so the left edge and horizontal drags belong to Back and the page's own content. Closed, the drawer is
 * moved one width off screen, where Material's closed sheet sat, so it is neither on screen nor in reach for anything reading the screen. */
@Composable
fun OrbitDrawerShell(state: OrbitDrawerState, gesturesEnabled: Boolean = true, drawer: @Composable () -> Unit, content: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val l10n = LocalOrbitL10n.current
    val density = LocalDensity.current
    val surface = LocalOrbitColors.current.drawer
    val page = MaterialTheme.colorScheme.background
    val fling = with(density) { 400.dp.toPx() }
    val systemLeft = with(density) { WindowInsets.systemGestures.getLeft(density, LayoutDirection.Ltr).toDp() }
    val exclusionWidth = max(systemLeft, 32.dp)
    // Leading edge reserved for opening the drawer before child row-swipe gestures (`CircleSwipeRow`):
    // covers the system gesture inset plus an 18 dp strip beside it (at least 24 dp when system inset is 0),
    // matching iOS's 18 pt leading drawer edge while leaving drags starting further inside a row to row actions.
    val edgeDragWidthPx = with(density) { max(systemLeft + 18.dp, 24.dp).toPx() }
    // If gestures turn off mid-drag (e.g. a pushed page arrives while pulling the drawer), settle back closed.
    LaunchedEffect(gesturesEnabled) { if (!gesturesEnabled && !state.isOpen && state.offset > 0f) state.close() }
    // Above and below the 200 dp strip the left edge's swipe is still system Back, and at a destination root Back has nowhere to go
    // but out of the app. There a left-edge Back swipe pulls the drawer out with the finger instead, as iOS's full-height leading
    // edge does; Back from the right edge or the button still leaves the app. Composed before the page, so a Back handler the page
    // itself holds (a menu, a search field) still comes first.
    val activity = LocalActivity.current
    PredictiveBackHandler(enabled = gesturesEnabled && !state.isOpen) { events ->
        var leftEdge = false
        try {
            events.collect { event ->
                if (event.swipeEdge == BackEventCompat.EDGE_LEFT) leftEdge = true
                if (leftEdge) state.drag.dispatchRawDelta(event.progress * state.width - state.offset)
            }
            if (leftEdge) scope.launch { state.open() } else activity?.moveTaskToBack(true)
        } catch (e: CancellationException) {
            if (leftEdge) scope.launch { state.close() }
            throw e
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize().background(surface)
        .pointerInput(gesturesEnabled, edgeDragWidthPx) {
            if (!gesturesEnabled) return@pointerInput
            val slop = viewConfiguration.touchSlop
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                if (state.offset > 0f || down.position.x > edgeDragWidthPx) return@awaitEachGesture
                var dragging = false
                var settled = false
                var totalDx = 0f
                val velocityTracker = VelocityTracker()
                velocityTracker.addPosition(down.uptimeMillis, Offset.Zero)
                try {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!dragging) {
                            if (!change.pressed) break
                            val dx = change.position.x - down.position.x
                            val dy = change.position.y - down.position.y
                            val absX = abs(dx)
                            val absY = abs(dy)
                            if (absX >= slop || absY >= slop) {
                                if (dx > 0f && absX > absY) {
                                    dragging = true
                                    change.consume()
                                    totalDx = dx
                                    velocityTracker.addPosition(change.uptimeMillis, Offset(totalDx, 0f))
                                    state.drag.dispatchRawDelta(dx)
                                } else {
                                    // Vertical scroll or leftward drag: yield untouched to child lists / rows.
                                    break
                                }
                            }
                        } else {
                            if (!change.pressed) {
                                change.consume()
                                val vx = velocityTracker.calculateVelocity().x
                                settled = true
                                scope.launch {
                                    state.settle(when {
                                        vx > fling -> true
                                        vx < -fling -> false
                                        else -> state.offset > state.width / 2
                                    }, vx)
                                }
                                break
                            }
                            val stepX = change.positionChange().x
                            change.consume()
                            totalDx += stepX
                            velocityTracker.addPosition(change.uptimeMillis, Offset(totalDx, 0f))
                            state.drag.dispatchRawDelta(stepX)
                        }
                    }
                } finally {
                    if (dragging && !settled) {
                        scope.launch { state.settle(state.offset > state.width / 2, 0f) }
                    }
                }
            }
        }
        .draggable(state.drag, Orientation.Horizontal,
        enabled = gesturesEnabled,
        onDragStopped = { velocity ->
            state.settle(when {
                velocity > fling -> true
                velocity < -fling -> false
                else -> state.offset > state.width / 2
            }, velocity)
        })) {
        // ChatGPT-style peek, as iOS sizes it: about three quarters of the width, at most 324.
        val drawerWidth = min(324.dp, maxWidth * 0.76f)
        val widthPx = with(density) { drawerWidth.toPx() }
        LaunchedEffect(widthPx) { state.resize(widthPx) }
        val shown by remember { derivedStateOf { state.offset > 0f } }
        Box(Modifier.width(drawerWidth).fillMaxHeight().graphicsLayer { translationX = if (shown) 0f else -size.width }) {
            // What Material's sheet gave its content: the drawer's words in the surface's ink, in either theme.
            CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) { drawer() }
        }
        Box(Modifier.fillMaxSize().graphicsLayer {
            val p = state.progress
            translationX = state.offset
            shape = RoundedCornerShape(36.dp.toPx() * p)
            clip = p > 0f
            shadowElevation = 24.dp.toPx() * p
            ambientShadowColor = Color.Black
            spotShadowColor = Color.Black
        }.background(page)) {
            content()
            if (shown) Box(Modifier.fillMaxSize().testTag("drawer-scrim")
                .semantics { contentDescription = l10n.t(Common.closeNavigation); onClick { scope.launch { state.close() }; true } }
                .pointerInput(Unit) { detectTapGestures { scope.launch { state.close() } } })
        }
        // Closed at a destination root (`gesturesEnabled`), the left edge's swipe opens the drawer instead of going Back. Android
        // honours at most 200 dp of exclusion per edge, so a 200 dp strip mid-height takes it; the edge above and below still goes
        // Back. On pushed pages (`!gesturesEnabled`) the exclusion is omitted so the whole left edge belongs to system Back.
        if (gesturesEnabled && !shown) {
            Box(Modifier.align(Alignment.CenterStart).width(exclusionWidth).height(200.dp).testTag("drawer-edge").systemGestureExclusion())
        }
    }
}

/** The drawer's panel (iOS `NavigationDrawer`): its rows scroll between a header that floats over their top and an action bar that
 * floats over their bottom, each standing on a soft edge of the drawer's own colour, so the rows fade under them rather than being
 * cut at a line. */
@Composable
fun DrawerPanel(header: @Composable () -> Unit, actions: @Composable () -> Unit, rows: @Composable ColumnScope.() -> Unit) {
    val surface = LocalOrbitColors.current.drawer
    val clear = surface.copy(alpha = 0f)
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical + WindowInsetsSides.Start))
            .padding(top = HEADER_HEIGHT, bottom = 84.dp)) { rows() }
        Box(Modifier.align(Alignment.TopStart).fillMaxWidth().background(Brush.verticalGradient(0.8f to surface, 1f to clear))
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Start)).padding(bottom = 12.dp)) { header() }
        Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(0f to clear, 0.3f to surface))
            .padding(top = 16.dp).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Start))) { actions() }
        TeamColorLine(Modifier.align(Alignment.TopCenter))
    }
}

private val HEADER_HEIGHT = 66.dp

/** iOS `drawerHeader`: the account the app is in, its row the way to the others, and the search disc. The title until the accounts are read. */
@Composable
fun DrawerHeader(account: AccountSummary?, onSearch: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().height(HEADER_HEIGHT).padding(start = if (account == null) DrawerMetrics.textLeading else DrawerMetrics.hInset,
        end = DrawerMetrics.hInset, top = 8.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (account == null) Text("Orbit", Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold))
        else AccountSwitchRow(account, Modifier.weight(1f).padding(end = 10.dp))
        DrawerDisc(R.drawable.ic_search, l10n.t(Common.searchSessions), raised = false, onClick = onSearch)
    }
}

/** iOS `actionBar`: a prominent New session capsule and, trailing it, the Orbit Assistant's ✦ (none where the server has no
 * assistant) and the round Settings button. */
@Composable
fun DrawerActionBar(onNewSession: () -> Unit, onSettings: () -> Unit, onAssistant: (() -> Unit)? = null) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().padding(start = DrawerMetrics.hInset, end = DrawerMetrics.hInset, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Button(onClick = onNewSession, Modifier.shadow(8.dp, CircleShape, clip = false),
            contentPadding = PaddingValues(horizontal = 18.dp, vertical = 11.dp)) {
            Icon(painterResource(R.drawable.ic_compose), null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(l10n.t(Common.newSession), fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.weight(1f).widthIn(min = 8.dp))
        if (onAssistant != null) {
            val assistant = l10n.t(Common.guideTitle)
            DrawerDisc(raised = true, onClick = onAssistant, modifier = Modifier.semantics { contentDescription = assistant }.testTag("drawer:assistant")) {
                AssistantMark(26.dp)
            }
            Spacer(Modifier.width(10.dp))
        }
        DrawerDisc(R.drawable.ic_settings, l10n.t(Settings.title), raised = true, onClick = onSettings, modifier = Modifier.testTag("drawer:settings"))
    }
}

/** iOS `DrawerCircleGlyph`: a 44 dp disc — the header's search a flat grey chip, the action bar's Settings a raised one
 * (`drawerRaisedChip`: white in light, a lighter step above the drawer in dark). */
@Composable
private fun DrawerDisc(icon: Int, description: String, raised: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) =
    DrawerDisc(raised, onClick, modifier) { Icon(painterResource(icon), description, Modifier.size(22.dp)) }

@Composable
private fun DrawerDisc(raised: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, glyph: @Composable () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val fill = when {
        !raised -> colors.onSurface.copy(alpha = 0.08f)
        colors.surface.luminance() < 0.5f -> colors.surfaceVariant
        else -> Color.White
    }
    Surface(onClick = onClick, modifier = modifier.size(44.dp), shape = CircleShape,
        color = fill, contentColor = colors.onSurface,
        shadowElevation = if (raised) 4.dp else 0.dp) {
        Box(contentAlignment = Alignment.Center) { glyph() }
    }
}

/** iOS `pill` + `drawerRow`: one drawer row — an optional 24 dp icon, its label, and one trailing slot — with the selected row on a
 * rounded tint. Said as a tab, selected or not, as Material's drawer item was. With [onLongClick], a long press is the row's too
 * (its menu), said as [longClickLabel]. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DrawerRow(selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, icon: Int? = null, iconTint: Color? = null,
    iconBadge: (@Composable BoxScope.() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null,
    onLongClick: (() -> Unit)? = null, longClickLabel: String? = null, label: @Composable () -> Unit) {
    val accent = MaterialTheme.colorScheme.primary
    val press = if (onLongClick == null) Modifier.selectable(selected, onClick = onClick, role = Role.Tab)
        else Modifier.semantics { this.selected = selected }
            .combinedClickable(role = Role.Tab, onLongClickLabel = longClickLabel, onLongClick = onLongClick, onClick = onClick)
    Row(modifier.padding(horizontal = DrawerMetrics.hInset, vertical = 1.dp).fillMaxWidth()
        .background(if (selected) accent.copy(alpha = 0.14f) else Color.Transparent, RoundedCornerShape(DrawerMetrics.corner))
        .then(press)
        .padding(horizontal = DrawerMetrics.padH, vertical = DrawerMetrics.padV),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Box {
            Icon(painterResource(icon), null, Modifier.size(24.dp), tint = iconTint ?: if (selected) accent else MaterialTheme.colorScheme.onSurface)
            iconBadge?.invoke(this)
        }
        Box(Modifier.weight(1f)) {
            ProvideTextStyle(MaterialTheme.typography.bodyLarge.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)) { label() }
        }
        trailing?.invoke()
    }
}

/** A drawer row's plain label: one line, cut with an ellipsis. */
@Composable
fun DrawerLabel(text: String, color: Color = Color.Unspecified) = Text(text, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)

/** iOS `workspacesHeader`: the rule and the group label that set the Workspaces apart from the work above them. */
@Composable
fun DrawerWorkspacesHeading(title: String, trailing: (@Composable () -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
        androidx.compose.material3.HorizontalDivider(Modifier.padding(start = DrawerMetrics.textLeading, end = DrawerMetrics.hInset),
            color = MaterialTheme.colorScheme.outline.copy(alpha = 0.3f))
        // New workspace on any machine (docs/mocks/new-workspace-form/02-apple-entry, owner A): the + at the heading's trailing edge.
        Row(Modifier.fillMaxWidth().padding(start = DrawerMetrics.textLeading, end = DrawerMetrics.textLeading - 4.dp),
            verticalAlignment = Alignment.Bottom) {
            Text(title, Modifier.weight(1f).padding(top = 14.dp, bottom = 4.dp).semantics { heading() },
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurfaceVariant)
            trailing?.invoke()
        }
    }
}

/** iOS `WorkspaceNavigationRow` in its drawer pill: the folder (Orbit Cloud's cloud for a workspace there, board
 * docs/mocks/workspace-machine-icon B), "name · runner" on one line (a disabled workspace says so after its
 * name), and one trailing slot for its state — how many wait on you, else the running spinner while the drawer shows, else its
 * runner's state (Offline, or a managed runner's Asleep…). An offline runner's folder is dimmed. While Keep Free holds one of its
 * sessions for low disk ([diskHeld]), the folder wears an amber corner badge (board docs/mocks/workspace-disk-low-mark, B); an
 * offline or asleep runner's state wins, as on Apple. A long press opens the row's [menu] (board docs/mocks/workspace-row-menu). */
@Composable
fun DrawerWorkspaceRow(name: String, runner: String?, cloud: Boolean = false, disabled: Boolean, stateLabel: String?, waiting: Int, running: Int, live: Boolean,
    selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, diskHeld: Boolean = false,
    /** A GitHub workspace's machine count (docs/workspace-machines-design.md §9.2), in the runner's place, drawn only with its warning. */
    machines: io.orbitd.android.directory.MachineBadge? = null,
    /** A GitHub workspace's machines by name: with more than one, the row names none (they are in its Settings › Machines). */
    machineNames: List<String> = emptyList(),
    /** Its long-press menu, top to bottom ([workspaceRowMenu]), and what picking an entry does. No menu without entries. */
    menu: List<WorkspaceRowItem> = emptyList(), onMenu: (WorkspaceRowItem) -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val badged = diskHeld && stateLabel == null
    val namesNone = machines == null && machineNames.size > 1
    var menuOpen by remember { mutableStateOf(false) }
    // How many run is said whether or not the spinner is drawn: the drawer stays composed while closed.
    Box {
    DrawerRow(selected, onClick, modifier.semantics {
            listOfNotNull(l10n.t(Common.runningCount, mapOf("count" to running)).takeIf { running > 0 }, QueuedDiskLow.title(l10n).takeIf { badged })
                .takeIf { it.isNotEmpty() }?.let { stateDescription = it.joinToString(", ") }
        },
        icon = if (cloud) R.drawable.ic_cloud else R.drawable.ic_folder,
        iconTint = if (stateLabel != null && !selected) secondary.copy(alpha = 0.6f) else null,
        iconBadge = if (badged) ({ LowDiskBadge(Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp)) }) else null,
        onLongClick = if (menu.isNotEmpty()) ({ menuOpen = true }) else null,
        longClickLabel = if (menu.isNotEmpty()) l10n.t(Common.workspaceActions) else null,
        trailing = when {
            waiting > 0 -> ({ NeedsYouCount(waiting) })
            running > 0 && live -> ({ RunningMark() })
            stateLabel != null -> ({ Text(stateLabel, style = MaterialTheme.typography.labelMedium, color = secondary, maxLines = 1) })
            else -> null
        }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // The name wins the width (iOS layoutPriority 2); the runner takes what is left.
            Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (disabled) Text(l10n.t(Common.disabled), Modifier.padding(start = 6.dp)
                .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.1f), CircleShape).padding(horizontal = 5.dp, vertical = 1.dp),
                style = MaterialTheme.typography.labelSmall, maxLines = 1)
            if (machines != null) {
                val tone = if (machines.warning != null) LocalOrbitColors.current.needsYou else secondary
                Text(machines.label, Modifier.padding(start = 6.dp).background(tone.copy(alpha = 0.12f), CircleShape)
                    .padding(horizontal = 6.dp, vertical = 1.dp).semantics { machines.warning?.let { stateDescription = it } }
                    .testTag("workspace-machines"), color = tone, style = MaterialTheme.typography.labelSmall, maxLines = 1)
            } else if (!namesNone && !runner.isNullOrEmpty()) Text(" · $runner", Modifier.weight(1f, fill = false), color = secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
    // Under the row, lined up with its pill rather than the drawer's edge.
    OrbitDropdownMenu(menuOpen, { menuOpen = false }, Modifier.testTag("workspace-row-menu"),
        offset = androidx.compose.ui.unit.DpOffset(DrawerMetrics.hInset, 4.dp)) {
        menu.forEach { item ->
            val label = item.label(l10n)
            if (label == null) OrbitMenuDivider()
            else DropdownMenuItem(text = { Text(label) }, onClick = { menuOpen = false; onMenu(item) },
                modifier = Modifier.testTag("workspace-row-menu:${item.name.lowercase()}"))
        }
    }
    }
}

/** A drawer group's label and how many rows it heads (iOS `CompactShell.drawerGroupLabel`). */
@Composable
internal fun DrawerGroupLabel(title: String, count: Int) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.padding(start = DrawerMetrics.textLeading, top = 14.dp, bottom = 4.dp)
        .semantics(mergeDescendants = true) { heading() }.testTag("drawer-group:$title"),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = color)
        Text("$count", style = MaterialTheme.typography.labelSmall, color = color)
    }
}

/** The amber count in a drawer row's trailing slot (iOS `NeedsYouCountCapsule`): how many things under the row wait on you. */
@Composable
internal fun NeedsYouCount(count: Int, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val amber = LocalOrbitColors.current.needsYou
    Text("$count", modifier.background(amber.copy(alpha = 0.15f), RoundedCornerShape(50)).padding(horizontal = 7.dp, vertical = 2.dp)
        .clearAndSetSemantics { contentDescription = DrawerCopy.waitingForYou(count, l10n) },
        color = amber, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
}

/** The amber corner badge on a workspace's folder while Keep Free holds one of its sessions (Apple `WorkspaceFolderIcon`'s
 * `exclamationmark.circle.fill`), ringed in the drawer's surface so it reads apart from the folder. */
@Composable
internal fun LowDiskBadge(modifier: Modifier = Modifier) {
    Icon(painterResource(R.drawable.ic_badge_exclamation), null,
        modifier.background(MaterialTheme.colorScheme.surface, CircleShape).padding(1.dp).size(11.dp).testTag("workspace-low-disk"),
        tint = LocalOrbitColors.current.needsYou)
}

/** The running spinner in a drawer row's trailing slot (iOS `SpinnerGlyph(color: .secondary)`, said "Running"). */
@Composable
internal fun RunningMark(modifier: Modifier = Modifier, size: Dp = 12.dp) {
    val l10n = LocalOrbitL10n.current
    Box(modifier.clearAndSetSemantics { contentDescription = DrawerCopy.running(l10n) }) {
        androidx.compose.material3.CircularProgressIndicator(Modifier.size(size), color = MaterialTheme.colorScheme.onSurfaceVariant, strokeWidth = 1.5.dp)
    }
}
