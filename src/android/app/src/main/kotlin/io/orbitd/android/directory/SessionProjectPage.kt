package io.orbitd.android.directory

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.animation.core.Animatable
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.platform.LocalDensity
import kotlin.math.roundToInt
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.management.CodexSignInText
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.Origin
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.projects.LandingJobsSheet
import io.orbitd.android.projects.LandingRing
import io.orbitd.android.projects.OwnerStartSheet
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.ProjectDoc
import io.orbitd.android.projects.ProjectDone
import io.orbitd.android.projects.ProjectLandingCardView
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.projects.ProjectPageState
import io.orbitd.android.projects.ProjectSettledCard
import io.orbitd.android.projects.RunSettings
import io.orbitd.android.projects.RequestedStartSheet
import io.orbitd.android.projects.StartProjectCopy
import io.orbitd.android.projects.StartSheetLoad
import io.orbitd.android.projects.failureReason
import io.orbitd.android.reader.LandingSessionCopy
import io.orbitd.android.realtime.PagePoll
import io.orbitd.android.realtime.PagePolls
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.taskprojects.writable
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.wiki.PageBar
import io.orbitd.android.watch.WatchSessionSummary
import io.orbitd.android.watch.WatchStore
import io.orbitd.android.watch.watchKey
import io.orbitd.android.wiki.WikiDate
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject

// A05-6's row and A05-7's page (iOS SessionProjectPage.swift): a project in its coordinator's place in a workspace's list, and the
// project's own sessions page that row opens.

/** The project in its coordinator's place, with a session row's two lines and padding (iOS `SessionProjectRowView`): its name, its
 * coordinator's Failed or Retrying icon as on a plain row (docs/mocks/coordinator-down-project-row), what its
 * sessions are doing — waiting on you, running, a background job — and when; then its progress and what the row says. A tap opens the
 * project's sessions; a long press the row's menu. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SessionProjectRowView(row: SessionProjectRow, onOpen: () -> Unit, onOptions: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val words = SessionProjectCopy.statusWords(row)
    Column(Modifier.fillMaxWidth().combinedClickable(role = Role.Button, onLongClickLabel = "Options for ${row.title}", onLongClick = onOptions, onClick = onOpen)
        .semantics { stateDescription = words }.testTag("project-row:${row.projectId}").padding(horizontal = 16.dp, vertical = 11.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(row.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            // The coordinator's title-line icons, with Failed / Retrying read as the line reads them, and the tasks it started outside
            // the project, where a session row draws them; the project's own tasks are its progress chip (owner 2026-12-03,
            // docs/mocks/project-row-created-tasks, option A).
            row.coordinator?.let { coordinator ->
                val down = row.coordinatorDown?.let { if (it == SessionProjectRow.CoordinatorDown.FAILED) SessionRowIcon.FAILED else SessionRowIcon.RETRYING }
                SessionRowIcons(listOfNotNull(down) + remember(coordinator) { SessionDisplay.rowIcons(coordinator.displayFacts) }
                    .filter { it != SessionRowIcon.FAILED && it != SessionRowIcon.RETRYING })
                coordinator.createdTasksActive?.let { SessionCreatedTasksMark(it) }
            }
            ProjectIndicator(row.indicator)
            // An instant this clock cannot read draws no time at all.
            (row.listedAt ?: row.createdAt)?.let { WikiDate.relative(it, Instant.now()) }?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1, softWrap = false)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            ProjectProgressChip(row.taskCounts, row.runningCount, row.status, paused = row.pause.paused)
            // 2a and 2b lead with a pause glyph (design §4.2).
            if (row.pauseLine != null) Icon(painterResource(R.drawable.ic_pause), null, Modifier.size(11.dp).testTag("project-row-pause-glyph"),
                tint = lineColor(row.line.tone))
            // The line, the sentence alone (iOS `SessionProjectRowView`, the web's project row).
            Text(row.line.text, Modifier.testTag("project-row-line"), maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium, color = lineColor(row.line.tone))
        }
    }
}

/** The words of the conversation bar's project sessions button and of the sheet it opens (owner 2026-11-11, docs/mocks/
 * project-sessions-column board 5). Kept apart from [SessionProjectCopy], whose every word is held to OrbitKit's Swift: iOS has yet
 * to land its own button. */
internal object ProjectSessionsSheetCopy {
    const val button = "Project sessions"
    const val close = "Close"
    /** What the button says, beside its name, while anything in the sheet is active. */
    const val active = "Active"
}

/** The conversation bar's button for its project's sessions (owner 2026-11-11, docs/mocks/project-sessions-column board 5): the
 * project glyph and how many sessions the project has, left of the ⋮, on the coordinator's conversation and on every member's alike.
 * While anything its sheet shows is [active] the glyph gives its place to the running spinner (owner 2026-11-17,
 * docs/mocks/project-sessions-button-running, option C). */
@Composable
internal fun ProjectSessionsButton(count: Int?, active: Boolean, onClick: () -> Unit) {
    TextButton(onClick, Modifier.heightIn(min = 48.dp).testTag("project-sessions-button")
        .semantics(mergeDescendants = true) {
            contentDescription = ProjectSessionsSheetCopy.button
            if (active) stateDescription = ProjectSessionsSheetCopy.active
        },
        contentPadding = PaddingValues(horizontal = 8.dp),
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
        if (active) CircularProgressIndicator(Modifier.size(18.dp).padding(1.dp).testTag("project-sessions-button-active"),
            color = MaterialTheme.colorScheme.primary, strokeWidth = 2.dp)
        else Icon(painterResource(R.drawable.ic_grid), null, Modifier.size(18.dp))
        if (count != null) {
            Spacer(Modifier.width(4.dp))
            Text("$count", style = MaterialTheme.typography.labelLarge, modifier = Modifier.testTag("project-sessions-button-count"))
        }
    }
}

/** What the conversation bar's project sessions button says: how many sessions the project has, and whether anything is active. */
internal data class ProjectSessionsButtonState(val count: Int? = null, val active: Boolean = false)

/** Whether the project sessions button spins: anything its sheet shows as active — a member or landing session at work (the spinner)
 * or with a background job in flight (the breathing terminal), a landing job running or queued, or a merge into main being checked
 * or landing. Waiting on a decision is not activity. iOS `AppModel.projectActive`. */
internal object ProjectSessionsButtonActivity {
    private val activeMergeStates = setOf("CHECKING", "CONFIRMED", "RECHECKING")
    fun active(sessions: List<DirectorySession>, watching: (DirectorySession) -> WatchSessionSummary?, integration: JsonObject?,
        promotion: JsonObject?): Boolean =
        ProjectPage.landingInFlight(integration) || integration?.let { ProjectPage.inFlightJobs(it) }.orEmpty().isNotEmpty() ||
            promotion?.text("state") in activeMergeStates ||
            sessions.any { it.isRunning() || it.isRunningJob(watching(it)) }
}

/** The project sessions button's reading of [projectId], kept current while the conversation carrying it shows: its sessions — Open and
 * Completed, read across workspaces, landings among them, never one on its way to Trash — counted as the sessions page counts them
 * (no landing), and with its landing line and merge, whether anything is active. Each follows the account stream as the page does, the
 * line and the merge every 4 s while a job is in flight. While the sheet is [paused] the page in it reads the same things, so these
 * stop, and read again when it closes. The count is null until the first read answers, and a failed read keeps the last answer. */
@Composable
internal fun rememberProjectSessionsButton(app: OrbitApplication, handle: SessionHandle, api: DirectoryApi, projectId: String?,
    paused: Boolean): State<ProjectSessionsButtonState> {
    val projects = remember(handle) { ProjectApi(app.session, handle) { app.canWrite(handle) } }
    val watches by remember(handle) { WatchStore.of(app.session, handle, app.processScope).state }.collectAsState()
    var rows by remember(projectId) { mutableStateOf<List<DirectorySession>?>(null) }
    var integration by remember(projectId) { mutableStateOf<JsonObject?>(null) }
    var promotion by remember(projectId) { mutableStateOf<JsonObject?>(null) }
    if (projectId != null && !paused) {
        PagePoll(app, handle, PagePolls.PROJECT_EVENTS, projectId) {
            suspend fun read(view: String): List<DirectorySession> =
                api.read(listOf("sessions"), ListSerializer(DirectorySession.serializer()), listOf("view" to view, "projectId" to projectId, "includeLanding" to "1"))
            try {
                val read = coroutineScope { val open = async { read("open") }; val completed = async { read("completed") }; open.await() + completed.await() }
                val kept = app.trashing.without(read) { it.id }
                rows = SessionProjectMembers.members(projectId, kept) + SessionProjectMembers.landings(projectId, kept)
            } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
        }
        PagePoll(app, handle, PagePolls.PROJECT_EVENTS, projectId, inFlightMs = {
            if (ProjectSessionsButtonActivity.active(emptyList(), { null }, integration, promotion)) LANDING_READ_MS else null
        }) {
            coroutineScope {
                launch { try { integration = projects.integration(projectId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { } }
                launch { try { promotion = projects.currentPromotion(projectId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { } }
            }
        }
    }
    val hidden by app.trashing.ids.collectAsState()
    return remember(projectId) { derivedStateOf {
        val shown = rows?.let { all -> TrashingSessions.without(all, hidden) { it.id } }
        ProjectSessionsButtonState(
            count = shown?.count { !it.isLanding },
            active = ProjectSessionsButtonActivity.active(shown.orEmpty(), { watches.summaries[watchKey(it.id)] }, integration, promotion))
    } }
}

/** The project's sessions over a phone's conversation (board 5): today's sessions page in a bottom sheet that opens at full height
 * (owner 2026-12-01, as iOS does); ✕, the scrim, a drag down and Back close it. A member picked in it is handed to [pick] with the sheet gone. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProjectSessionsSheet(app: OrbitApplication, handle: SessionHandle, projectId: String, workspaceId: String?, data: DirectoryData,
    api: DirectoryApi, open: (OrbitRoute) -> Unit, close: () -> Unit, onCount: (Int) -> Unit, pick: (OrbitRoute) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val route = remember(projectId, workspaceId) { OrbitRoute(Destination.PROJECT_SESSIONS, projectId, workspaceId, origin = Origin.LIST) }
    ModalBottomSheet(onDismissRequest = close, sheetState = state, modifier = Modifier.testTag("project-sessions-sheet")) {
        SessionProjectPage(app, handle, route, data, api, open,
            close = { scope.launch { state.hide() }.invokeOnCompletion { close() } }, pick = pick, onCount = onCount)
    }
}

@Composable
internal fun lineColor(tone: SessionLine.Tone): Color = when (tone) {
    SessionLine.Tone.APPROVAL, SessionLine.Tone.WARNING -> LocalOrbitColors.current.needsYou
    SessionLine.Tone.RUNNING -> MaterialTheme.colorScheme.primary
    SessionLine.Tone.FAILED -> MaterialTheme.colorScheme.error
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}

/** Waiting on you: the amber dot; a member running (a background job in flight included): the spinner. */
@Composable
private fun ProjectIndicator(indicator: SessionProjectRow.Indicator?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    when (indicator) {
        SessionProjectRow.Indicator.NEEDS_YOU -> Box(Modifier.size(7.dp).background(LocalOrbitColors.current.needsYou, CircleShape).testTag("project-row-needs-you"))
        SessionProjectRow.Indicator.RUNNING -> CircularProgressIndicator(Modifier.size(12.dp).testTag("project-row-running"), color = muted, strokeWidth = 1.5.dp)
        null -> Unit
    }
}

/** iOS `BreathingGlyph`: the one mark that moves without spinning. Work is happening here without the agent generating. */
@Composable
internal fun BreathingTerminal(modifier: Modifier = Modifier) {
    val breath by rememberInfiniteTransition(label = "jobs").animateFloat(0.35f, 1f, infiniteRepeatable(tween(1_100), RepeatMode.Reverse), label = "jobs")
    Icon(painterResource(R.drawable.ic_terminal), null, modifier.size(14.dp).alpha(breath), tint = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** The progress chip at the head of the second line: the mini bar and "done/total", or — for a project the sidebar did not list —
 * its status word. Green once the project is done. */
@Composable
internal fun ProjectProgressChip(counts: ProjectTaskCounts?, running: Int, status: String, paused: Boolean = false) {
    val ink = if (status == "DONE") LocalOrbitColors.current.success else MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.background(ink.copy(alpha = 0.14f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 2.dp).testTag("project-progress-chip"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (counts != null) ProjectProgressBar(counts, running, Modifier.width(26.dp), paused)
        Text(counts?.let { SessionProjectCopy.progress(it.done, it.total) } ?: SessionProjectCopy.statusLabel(status),
            style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = ink, maxLines = 1, softWrap = false)
    }
}

/** The project leading the second line of a member's own row, where its project has no row (owner 2026-11-07,
 * docs/mocks/project-rows-by-workspace, option A; iOS `SessionProjectMarkChip`): the project row's chip, naming the project by its
 * abbreviation rather than drawing its progress (owner 2026-11-29, docs/mocks/session-row-project-abbr). A phone does not press it on
 * its own — the long press has Sessions — so a screen reader hears it as the web's hover, progress included. */
@Composable
internal fun SessionProjectMarkChip(mark: SessionProjectMark) {
    val ink = if (mark.status == "DONE") LocalOrbitColors.current.success else MaterialTheme.colorScheme.onSurfaceVariant
    Box(Modifier.testTag("session-project-mark:${mark.projectId}").semantics { contentDescription = mark.hint }
        .background(ink.copy(alpha = 0.14f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 2.dp)) {
        Text(mark.abbreviation.ifEmpty { SessionProjectCopy.statusLabel(mark.status) },
            style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = ink, maxLines = 1, softWrap = false)
    }
}

/** Done, running and failed out of the total, over a grey track (iOS `SessionProjectProgressBar`). */
@Composable
internal fun ProjectProgressBar(counts: ProjectTaskCounts, running: Int, modifier: Modifier = Modifier, paused: Boolean = false) {
    Row(modifier.height(4.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.3f))
        .clearAndSetSemantics {}) {
        if (counts.total > 0) {
            // A paused project's bar goes grey: what is done stays a lighter grey than the track, and nothing is drawn as running.
            val grey = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
            val segments = if (paused) listOf(counts.done + running + counts.failed to grey)
                else listOf(counts.done to LocalOrbitColors.current.success, running to MaterialTheme.colorScheme.primary, counts.failed to MaterialTheme.colorScheme.error)
            segments
                .filter { it.first > 0 }.forEach { (n, color) -> Box(Modifier.weight(n.toFloat()).fillMaxHeight().background(color)) }
            (counts.total - counts.done - running - counts.failed).takeIf { it > 0 }?.let { Spacer(Modifier.weight(it.toFloat())) }
        }
    }
}

/** A project row's menu (iOS `SessionProjectRowActions`): the session its line speaks for, the project's sessions, its page — then
 * Pause or Resume, Pin and Move (Pin and Move act on its coordinator). An OPEN project has no completion, sharing or deletion of its
 * own; a finished one in Open leads with Complete and a divider, which moves all its open sessions to Completed (§4.3, owner
 * 2026-11-07). The menu is the full list, for TalkBack, where there is no swipe. */
@Composable
internal fun ProjectRowMenu(row: SessionProjectRow, fresh: Boolean, view: SessionView, close: () -> Unit, complete: () -> Unit,
    openSession: (String) -> Unit, openSessions: () -> Unit, openProject: () -> Unit, pin: (DirectorySession) -> Unit,
    move: (DirectorySession) -> Unit, pause: () -> Unit, resume: () -> Unit) {
    RowContextMenu(
        onDismiss = close,
        menuModifier = Modifier.testTag("project-row-menu"),
        preview = {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(row.title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
                    (row.listedAt ?: row.createdAt)?.let { WikiDate.relative(it, Instant.now()) }?.let {
                        Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, softWrap = false)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    ProjectProgressChip(row.taskCounts, row.runningCount, row.status, paused = row.pause.paused)
                    if (row.pauseLine != null) Icon(painterResource(R.drawable.ic_pause), null, Modifier.size(11.dp), tint = lineColor(row.line.tone))
                    Text(row.line.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyMedium, color = lineColor(row.line.tone))
                }
            }
        },
    ) {
        if (row.offersComplete(view)) {
            RowContextMenuItem(SessionProjectCopy.complete, R.drawable.ic_check_circle, enabled = fresh) { close(); complete() }
            RowContextMenuDivider()
        }
        val session = (row.target as? SessionProjectRow.Target.Session)?.id
        RowContextMenuItem(SessionProjectCopy.openSession, R.drawable.ic_chat, enabled = session != null) { close(); session?.let(openSession) }
        RowContextMenuItem(SessionProjectCopy.sessions, R.drawable.ic_sessions, enabled = true) { close(); openSessions() }
        RowContextMenuItem(SessionProjectCopy.openProject, R.drawable.ic_grid, enabled = true) { close(); openProject() }
        val group = ProjectRowActions.menuGroup(row, view)
        if (group.isNotEmpty()) {
            RowContextMenuDivider()
            val coordinator = row.coordinator
            for (action in group) {
                val icon = when (action) {
                    ProjectRowAction.PAUSE -> R.drawable.ic_pause
                    ProjectRowAction.RESUME -> R.drawable.ic_play
                    ProjectRowAction.PIN -> R.drawable.ic_pin
                    ProjectRowAction.UNPIN -> R.drawable.ic_pin_filled
                    ProjectRowAction.MOVE -> R.drawable.ic_folder
                    ProjectRowAction.COMPLETE -> R.drawable.ic_check_circle
                }
                RowContextMenuItem(action.label, icon, enabled = fresh) {
                    close()
                    when (action) {
                        ProjectRowAction.PAUSE -> pause()
                        ProjectRowAction.RESUME -> resume()
                        ProjectRowAction.PIN, ProjectRowAction.UNPIN -> coordinator?.let(pin)
                        ProjectRowAction.MOVE -> coordinator?.let(move)
                        ProjectRowAction.COMPLETE -> Unit
                    }
                }
            }
        }
    }
}

/** The width one swipe action takes: the board's circle with its name under it. */
private val SWIPE_SLOT = 76.dp

/**
 * A project row with its swipe actions behind it (design §4.3, owner 2026-11-19, docs/mocks/project-row-swipe): right reveals the one
 * state change the project can take, then Pin; left reveals Move. A drag never fires anything, however far it goes — past the actions
 * the row stretches a little and springs back — and a revealed action is a press, after which the row closes.
 */
@Composable
internal fun SwipeableProjectRow(row: SessionProjectRow, view: SessionView, fresh: Boolean, onAction: (ProjectRowAction) -> Unit,
    content: @Composable () -> Unit) {
    val right = ProjectRowActions.swipeRight(row, view)
    val left = ProjectRowActions.swipeLeft(row)
    val slot = with(LocalDensity.current) { SWIPE_SLOT.toPx() }
    val rightWidth = right.size * slot
    val leftWidth = left.size * slot
    val offset = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxWidth().testTag("project-swipe:${row.projectId}")) {
        if (offset.value > 0f) Row(Modifier.matchParentSize().padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            right.forEach { SwipeSlot(it, row, fresh) { scope.launch { offset.animateTo(0f) }; onAction(it) } }
        }
        if (offset.value < 0f) Row(Modifier.matchParentSize().padding(end = 4.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
            left.forEach { SwipeSlot(it, row, fresh) { scope.launch { offset.animateTo(0f) }; onAction(it) } }
        }
        Box(Modifier.offset { IntOffset(offset.value.roundToInt(), 0) }.background(MaterialTheme.colorScheme.surface)
            .pointerInput(rightWidth, leftWidth) {
                detectHorizontalDragGestures(onDragEnd = {
                    // Settled open when pulled past half of the actions, else shut: past the end it springs back, firing nothing.
                    val at = offset.value
                    val target = when { at > rightWidth / 2 && rightWidth > 0 -> rightWidth; at < -leftWidth / 2 && leftWidth > 0 -> -leftWidth; else -> 0f }
                    scope.launch { offset.animateTo(target) }
                }, onDragCancel = { scope.launch { offset.animateTo(0f) } }) { change, delta ->
                    change.consume()
                    // The drag is clamped to the actions plus a little stretch, and a side with none stays still.
                    val next = (offset.value + delta).coerceIn(-(leftWidth * 1.25f), rightWidth * 1.25f)
                    scope.launch { offset.snapTo(next) }
                }
            }) { content() }
    }
}

@Composable
private fun SwipeSlot(action: ProjectRowAction, row: SessionProjectRow, fresh: Boolean, onClick: () -> Unit) {
    val colors = LocalOrbitColors.current
    val tint = when (action) {
        ProjectRowAction.PAUSE -> Color(0xFFFF9500)
        ProjectRowAction.RESUME, ProjectRowAction.COMPLETE -> colors.success
        else -> MaterialTheme.colorScheme.primary
    }
    val icon = when (action) {
        ProjectRowAction.PAUSE -> R.drawable.ic_pause
        ProjectRowAction.RESUME -> R.drawable.ic_play
        ProjectRowAction.COMPLETE -> R.drawable.ic_check
        ProjectRowAction.PIN -> R.drawable.ic_pin
        ProjectRowAction.UNPIN -> R.drawable.ic_pin_filled
        ProjectRowAction.MOVE -> R.drawable.ic_folder
    }
    Column(Modifier.width(SWIPE_SLOT).clickable(enabled = fresh, role = Role.Button, onClickLabel = action.label, onClick = onClick)
        .testTag("project-swipe-action:${action.name.lowercase()}"), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(48.dp).background(tint, CircleShape), contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, Modifier.size(22.dp), tint = Color.White)
        }
        Text(action.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** What the page has read: its members and when, the landing read, and — while nobody has started the project — its open items. */
private class ProjectSessionsState(initial: List<DirectorySession>) {
    var members by mutableStateOf(initial.filterNot { it.isLanding })
    /** The landing sessions the same read carries (`includeLanding=1`): what the Landings row counts, never the page's timeline. */
    var landings by mutableStateOf(initial.filter { it.isLanding })
    /** The Completed members as last read: what a poll takes them from. */
    var completed: List<DirectorySession> = initial.filter { it.effectiveLifecycleState != "OPEN" }
    /** When the members were last read; null until a read has answered. */
    var readAt: Instant? = null
    var loading by mutableStateOf(true)
    var error by mutableStateOf<String?>(null)
    var integration by mutableStateOf<JsonObject?>(null)
    var integrationReadAt by mutableStateOf<Instant?>(null)
    var integrationReadFailed by mutableStateOf(false)
    var openItems by mutableStateOf<JsonObject?>(null)
    /** The project document, while the project may be done: what the page's ending is drawn from (`ProjectDone.drawsEnding`). */
    var done by mutableStateOf<JsonObject?>(null)
    var confirmedAt by mutableStateOf<String?>(null)
}

private enum class StartSheet { ASKED, OWN }

/** How often the landing and the merge are read while the line has a job in flight: a running landing's own cadence (§2.7a). */
private const val LANDING_READ_MS = 4_000L

/**
 * A project's sessions (iOS `SessionProjectPage`, A05-7), pushed over the list it was opened from, or the root of the drawer's project
 * row: its progress — with the start while nobody has started the project — then the landing in flight as a card of its own (A11-11),
 * then the merge into main (A11-9) while there is one to show, then its coordinator, then the one Landings row that opens the project's
 * Landings window (owner 2026-10-27), then every other member by recency, Open and Completed together. No search and no Pinned: it
 * lists one project's sessions. A member opens over this page, and the workspace the page was entered from stays the one beneath it.
 * Its reads follow the account stream as every page's do ([PagePoll]); the landing and the merge, which no event announces, are read
 * every 4 s while the line has a job in flight. The progress comes from `GET /projects/sidebar`.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionProjectPage(app: OrbitApplication, handle: SessionHandle, route: OrbitRoute, data: DirectoryData, api: DirectoryApi,
    open: (OrbitRoute) -> Unit, close: (() -> Unit)? = null, pick: (OrbitRoute) -> Unit = open, onCount: (Int) -> Unit = {}) {
    val projectId = route.id ?: return
    val projects = remember(handle) { ProjectApi(app.session, handle) { app.canWrite(handle) } }
    // A new page opens on what the app already holds of the project — every workspace's Open rows — and its read replaces them when
    // it answers.
    val state = remember(handle, projectId) { ProjectSessionsState(SessionProjectMembers.members(projectId, data.sessions["open"].orEmpty())) }
    val trashing = app.trashing
    val hidden by trashing.ids.collectAsState()
    val watches by remember(handle) { WatchStore.of(app.session, handle, app.processScope).state }.collectAsState()
    val sidebar by rememberProjectSidebar(app, handle, api)
    val project = sidebar.firstOrNull { it.text("id")?.let(SessionProjectGrouping::key) == SessionProjectGrouping.key(projectId) }
    val currentData by rememberUpdatedState(data)
    val currentProject by rememberUpdatedState(project)
    // What the sidebar's row said — Open, and started — when the start and the ending were last read by it: a poll that ran before
    // the row arrived read them by no row. Null until the first of those reads.
    val gate = project?.let { it.text("status") to ProjectDoc.started(it) }
    var gateRead by remember(handle, projectId) { mutableStateOf<List<Pair<String?, Boolean?>?>?>(null) }
    val scope = rememberCoroutineScope()
    var now by remember { mutableStateOf(Instant.now()) }
    var refreshing by remember { mutableStateOf(false) }
    var action by remember { mutableStateOf<DirectoryDialog?>(null) }
    var startSheet by remember { mutableStateOf<StartSheet?>(null) }
    var showsJobs by remember { mutableStateOf(false) }
    // The merge into main (iOS `ProjectMergeModel`): this project's candidate and merges, never another project's.
    val merge = remember(handle, projectId) { ProjectMergeModel(projects, projectId) }
    // Hosted here rather than by the card, so a poll redrawing it cannot dismiss what the owner is reading.
    var promotionReview by remember(projectId) { mutableStateOf<String?>(null) }
    // One member poll at a time: the page's poll and the Open list landing can both ask for one.
    val memberPolls = remember(handle, projectId) { Mutex() }

    // `includeLanding=1` (LS6): the page's read carries the project's LANDING rows beside its conversations, which is what the
    // Landings row counts. No other list asks for them, so no other list grows a row it cannot place.
    suspend fun read(view: String): List<DirectorySession> =
        api.read(listOf("sessions"), ListSerializer(DirectorySession.serializer()), listOf("view" to view, "projectId" to projectId, "includeLanding" to "1"))
    /** Both lists; an older server may ignore projectId, so only the project's members are kept, and never one in Trash — nor one on
     * its way there (A05-9). A read that a session's release overlapped may be from before that session's move, so it is read again. */
    suspend fun loadMembers() {
        state.loading = true
        try {
            var rows: List<DirectorySession>
            do {
                val releases = trashing.releases
                rows = coroutineScope { val open = async { read("open") }; val completed = async { read("completed") }; open.await() + completed.await() }
            } while (trashing.releases != releases)
            val kept = trashing.without(rows) { it.id }
            state.members = SessionProjectMembers.members(projectId, kept)
            state.landings = SessionProjectMembers.landings(projectId, kept)
            state.completed = kept.filter { it.effectiveLifecycleState != "OPEN" }
            state.readAt = Instant.now(); state.error = null
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { state.error = CodexSignInText.sentence(failureReason(failure)) }
        finally { state.loading = false }
    }
    /** One poll that asks for neither list again unless something moved: the Open members are the app's Open list's, kept current by
     * its control stream; the Completed ones are read again when an Open member left that list, or a minute after the last read. A
     * Completed read that a release overlapped is dropped, and the next poll reads again. */
    suspend fun pollMembersLocked() {
        val readAt = state.readAt
        if (state.error != null || readAt == null || !currentData.ready) return loadMembers()
        val openList = currentData.sessions["open"].orEmpty()
        val (members, moved) = SessionProjectMembers.poll(trashing.without(state.members) { it.id }, projectId, openList,
            trashing.without(state.completed) { it.id })
        if (members != state.members) state.members = members
        if (!moved && Instant.now().toEpochMilli() - readAt.toEpochMilli() < SessionProjectMembers.completedRefreshMs) return
        try {
            val releases = trashing.releases
            val rows = read("completed")
            if (trashing.releases != releases) return
            val completed = trashing.without(rows) { it.id }
            state.completed = completed; state.readAt = Instant.now()
            val next = SessionProjectMembers.members(projectId, currentData.sessions["open"].orEmpty() + completed)
            if (next != state.members) state.members = next
            // The refresh is also what keeps a settled landing's summary current; the landing rows the poll does not re-read are
            // held as they were last read, never counted as members nor dropped by a member read that did not carry them (LS6).
            state.landings = (SessionProjectMembers.landings(projectId, completed) + state.landings).distinctBy { it.id }
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { state.error = CodexSignInText.sentence(failureReason(failure)) }
    }
    suspend fun pollMembers() = memberPolls.withLock { pollMembersLocked() }
    /** The landing line's read; a read that fails keeps the last answer and says it is stale. */
    suspend fun loadIntegration() {
        val view = try { projects.integration(projectId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        if (view != null) {
            state.integration = view; state.integrationReadAt = Instant.now(); state.integrationReadFailed = false
            // Each landing job's description, for its card in the Landings window to draw frozen when the server cannot be read
            // (A11-20 e).
            app.landingJobs.remember(handle, projectId, view)
        } else state.integrationReadFailed = true
    }
    /** The page reads the start request and latest Not yet answer. A failed read keeps the last answer. */
    suspend fun loadStart() {
        val row = currentProject
        gateRead = listOf(row?.let { it.text("status") to ProjectDoc.started(it) })
        val items = try { projects.openItems(projectId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        if (items != null) state.openItems = items
    }
    /** The ending's read (docs/mocks/project-done-sessions-page, owner decision 2026-10-10), while the page's project may be done:
     * the sidebar's rows are the Open projects, so a row that is not Open, or none at all, is that state. A project the row says is
     * Open reads nothing and keeps nothing; a read that fails keeps the last answer, as the landing line's does. */
    suspend fun loadDone() {
        val row = currentProject
        if (row?.text("status") == "OPEN") { state.done = null; return }
        val doc = try { projects.document(projectId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        if (doc != null) {
            val confirmedAt = if (doc.text("doneBy") == "DERIVED") {
                try { projects.confirmation(projectId)?.obj("confirmation")?.text("confirmedAt") }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            } else null
            state.done = doc
            state.confirmedAt = confirmedAt
        }
    }
    LaunchedEffect(handle, projectId) {
        // A member on its way to Trash leaves the page on the press, wherever it was pressed, and what the page holds of it goes too
        // (iOS `hideTrashedSession`): once the move has settled nothing would take it out again.
        launch {
            var held = trashing.ids.value
            trashing.ids.collect { ids ->
                val gone = ids - held
                held = ids
                if (gone.isNotEmpty()) {
                    state.members = TrashingSessions.without(state.members, gone) { it.id }
                    state.completed = TrashingSessions.without(state.completed, gone) { it.id }
                }
            }
        }
        launch { while (true) { delay(1_000); now = Instant.now() } }
    }
    // The page's reads follow the account stream (docs/list-freshness-design.md R6): a project's or its tasks' events and each connect
    // read them, a minute without one reads them once, the stream being down reads them on a backoff, and a stopped Activity reads
    // nothing. The members are read whole once; after that the Open ones are the app's Open list's and only Completed is read again.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, projectId) {
        coroutineScope { launch { pollMembers() }; launch { loadStart() }; launch { loadDone() } }
    }
    // The row came after the page's read, or moved since: the start and the ending are read again by what it says now, once, rather
    // than a minute later by the next poll.
    LaunchedEffect(gate) {
        val read = gateRead ?: return@LaunchedEffect
        if (read.single() != gate) coroutineScope { launch { loadStart() }; launch { loadDone() } }
    }
    // The landing card and the merge into main. A landing publishes no event (§2.9 LS6): while the line says a job is in flight they
    // are read every 4 s, as a running landing's page reads it (§2.7a); with none, as the rest of the page.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, projectId,
        inFlightMs = { if (ProjectPage.landingInFlight(state.integration)) LANDING_READ_MS else null }) {
        coroutineScope { launch { loadIntegration() }; launch { merge.load() } }
    }
    // Between the page's reads the Open members move with the app's Open list as the store reads it: no read of their own, but
    // Completed's when one of them has left the list.
    val openRows = data.sessions["open"]
    LaunchedEffect(openRows) { if (state.readAt != null && state.error == null && data.ready) pollMembers() }
    fun refresh() = scope.launch {
        refreshing = true
        try { coroutineScope { launch { loadMembers() }; launch { loadIntegration() }; launch { merge.load(force = true) }; launch { loadStart() }; launch { loadDone() } } }
        finally { refreshing = false }
    }
    // The project's page, over this one: back returns here.
    fun openProject() = open(OrbitRoute(Destination.PROJECT, projectId))
    /** One Retry of a job in flight, the landing card's and the jobs list's one door: the line read it answers is drawn at once; a
     * refusal comes back in the server's words. */
    suspend fun retryJob(jobId: String): String? =
        try { projects.retryJob(projectId, jobId)?.let { view -> state.integration = view; state.integrationReadAt = Instant.now(); state.integrationReadFailed = false }; null }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { "${ProjectPage.landingRetryFailed} — ${failureReason(failure).trimEnd('.')}." }
    suspend fun skipLandingCheck(taskId: String): String? {
        val error = try { projects.skipLandingCheck(projectId, taskId); null }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { failureReason(failure) }
        loadIntegration()
        return error
    }
    /** One of the timed-out merge card's doors — Re-run the check (J-T9) or Abandon (J-T10): the page's landing read and the
     *  candidate are read again when it answers; a refusal comes back in the server's words. */
    suspend fun landingDoor(press: suspend () -> Unit): String? =
        try { press(); coroutineScope { launch { loadIntegration() }; launch { merge.load(force = true) } }; null }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { failureReason(failure) }

    val members = TrashingSessions.without(state.members, hidden) { it.id }
    val coordinator = members.firstOrNull { it.projectMembership?.isCoordinator == true }
    val pageTitle = project?.text("title") ?: members.firstOrNull()?.projectMembership?.projectTitle ?: "Project"
    // No count while no member is known yet: "0 sessions" would be a claim nobody checked.
    val pageSubtitle = if (state.loading && members.isEmpty()) SessionProjectCopy.pageSubtitleLoading else SessionProjectCopy.pageSubtitle(members.size)
    // Only a count the page's own read stands behind: before it, the members are the Open list's alone.
    if (state.readAt != null) SideEffect { onCount(members.size) }
    // A page binds the shell's bar; in a conversation's sheet (owner 2026-11-11, docs/mocks/project-sessions-column board 5) the
    // bar is the conversation's, so the sheet draws the same title, line and button in a head of its own, with ✕ to close.
    if (close == null) PageBar.Bind(route, pageTitle, pageSubtitle) {
        IconButton(onClick = ::openProject, modifier = Modifier.testTag("project-sessions-open-project")) {
            Icon(painterResource(R.drawable.ic_grid), SessionProjectCopy.openProject)
        }
    }
    @Composable
    fun MemberRow(session: DirectorySession) {
        val view = if (session.effectiveLifecycleState == "COMPLETED") SessionView.COMPLETED else SessionView.OPEN
        SessionRow(session, data.machineName(session.workspace), { pick(OrbitRoute(Destination.SESSION, session.id, route.workspaceId, origin = Origin.LIST)) },
            watching = watches.summaries[watchKey(session.id)]) {
            action = DirectoryDialog.SessionMenu(session, view)
        }
    }
    Column(Modifier.fillMaxSize()) {
    if (close != null) Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, bottom = 4.dp).testTag("project-sessions-sheet-head"),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = close, modifier = Modifier.testTag("project-sessions-sheet-close")) {
            Icon(painterResource(R.drawable.ic_close), ProjectSessionsSheetCopy.close)
        }
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            Text(pageTitle, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
            Text(pageSubtitle, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        IconButton(onClick = ::openProject, modifier = Modifier.testTag("project-sessions-open-project")) {
            Icon(painterResource(R.drawable.ic_grid), SessionProjectCopy.openProject)
        }
    }
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = { refresh() }, modifier = Modifier.fillMaxSize().testTag("project-sessions")) {
        LazyColumn(Modifier.fillMaxSize().testTag("project-sessions-list"), contentPadding = PaddingValues(bottom = 24.dp)) {
            // The page's first card: the project's ending once it is done (docs/mocks/project-done-sessions-page, owner decision
            // 2026-10-10) — the same settled card the conversation draws, where a progress card would say nothing but "Done" — and the
            // progress card before that, and for a read that carries no projection to tally.
            val ending = state.done?.takeIf(ProjectDone::drawsEnding)
            item(key = "progress") {
                if (ending != null) {
                    // The page's own card chrome, as the merge card wears it — the ending is the last of its events.
                    val success = LocalOrbitColors.current.success
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
                        .background(success.copy(alpha = 0.08f), RoundedCornerShape(14.dp))
                        .border(1.dp, success.copy(alpha = 0.3f), RoundedCornerShape(14.dp)).padding(12.dp)) {
                        ProjectSettledCard(ending, "project-sessions-ending", confirmedAt = state.confirmedAt, enabled = app.canWrite(handle), onReopen = {
                            try {
                                projects.setStatus(projectId, "OPEN", "reopen:${ending.text("updatedAt")}")
                                loadDone()
                                app.realtime.refreshDirectory()
                                null
                            } catch (cancel: CancellationException) { throw cancel }
                            catch (failure: Exception) { "${ProjectDone.notReopened} — ${failureReason(failure)}" }
                        })
                    }
                } else ProgressCard(project, members, state, openStart = { startSheet = it })
            }
            // The task landing on the project branch as a card of its own, under the progress card and only while something is in
            // flight (iOS 749d995c5, owner decision 2026-10-11, docs/mocks/project-landing-card). A press opens the jobs it counts — or,
            // from a server that lists none, the project page; a merge job's line is the merge card's, below.
            // A project that started with no line has no landing to show (§12.16, board docs/mocks/landing-measured ②, ruling D2):
            // no card, no Landings row, and nothing in their place, until its first task with commits starts the line.
            val noLine = io.orbitd.android.projects.ProjectLine.none(state.integration, project?.let(ProjectDoc::started))
            if (ending == null && !noLine) state.integration?.let { integration ->
                ProjectMergeCard.taskLandingCard(integration, now, state.integrationReadAt, state.integrationReadFailed)?.let { card ->
                    item(key = "landing") {
                        ProjectLandingCardView(card, onOpenJobs = if (ProjectPage.inFlightJobs(integration) != null) ({ showsJobs = true }) else null,
                            onOpenProject = ::openProject, openLanding = { id -> open(OrbitRoute(Destination.SESSION, id, route.workspaceId, origin = Origin.LIST)) },
                            retry = { retryJob(it) }, skipCheck = { skipLandingCheck(it) }, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
                    }
                }
            }
            // The merge into main, under the landing: the candidate's card while it asks, merges or is blocked, and the merge check's
            // live line before that. Absent otherwise — a merge already made is a row of the project's Landings window instead.
            ProjectMergeCard.shape(merge.current, state.integration)?.let { shape ->
                item(key = "merge") {
                    val integration = state.integration
                    // The round's own job, for the timed-out card's two doors and its detail (J-T9, J-T10).
                    val mergeJob = ProjectMergeCard.mergeJob(integration)
                    ProjectMergeCardView(merge, shape,
                        landing = integration?.let { ProjectMergeCard.mergeLandingLine(it, now, state.integrationReadAt, state.integrationReadFailed) },
                        // Who is in front of a blocked candidate, off the page's own landing read.
                        blockedBy = merge.current?.let { ProjectMergeCard.blockedByLine(it, integration) },
                        now = now,
                        // The merge job's row opens the same jobs the landing card's does — on a server that lists them.
                        onLanding = if (integration?.let(ProjectPage::inFlightJobs) != null) ({ showsJobs = true }) else null,
                        roundLanding = ProjectMergeCard.roundLandingSessionId(merge.current, integration),
                        mergeJob = mergeJob,
                        mergeJobDetail = integration?.let { ProjectPage.landingJobLines(it, now, state.integrationReadAt, state.integrationReadFailed) }
                            ?.firstOrNull { it.jobId == mergeJob?.text("jobId") }?.detail,
                        jobCount = (integration?.number("integratingCount") ?: 0) + (integration?.number("queuedCount") ?: 0),
                        openLanding = { id -> open(OrbitRoute(Destination.SESSION, id, route.workspaceId, origin = Origin.LIST)) },
                        abandon = { jobId -> landingDoor { projects.abandonJob(projectId, jobId) } },
                        rerunCheck = { promotionId -> landingDoor {
                            projects.recheckPromotion(projectId, promotionId, LandingSessionCopy.RERUN_CHECK_REASON) } },
                        onDetails = { promotionReview = it },
                        onCoordinator = coordinator?.let { c -> { pick(OrbitRoute(Destination.SESSION, c.id, route.workspaceId, origin = Origin.LIST)) } },
                        // Why it asks, off the line read; Let the agent push instead… opens the project's page, whose How it runs has
                        // Delivery.
                        asksReason = PromotionCards.askReason(merge.current, integration?.text("line"), integration?.text("deliveryMode")),
                        onLetAgentPush = ::openProject)
                }
            }
            val staleRequest = io.orbitd.android.projects.ProjectDone.staleRequest(state.openItems)
            if (staleRequest != null) {
                item(key = "done-request-stale") { io.orbitd.android.projects.ProjectStaleDoneRow(staleRequest) }
            } else if (state.openItems?.obj("doneRequest") == null) {
                state.openItems?.obj("latestDoneRequestDecline")?.let { decline ->
                    item(key = "done-decline") { io.orbitd.android.projects.ProjectDoneDeclineRow(decline) }
                }
            }
            coordinator?.let { c ->
                item(key = "heading:coordinator") { SectionHeading(SessionProjectCopy.coordinatorSection) }
                item(key = c.id) { MemberRow(c) }
            }
            // The project's landings, summed up in one row (owner 2026-10-27, board docs/mocks/landings-one-window 01 b): under the
            // coordinator, above the timeline, and absent for a project that has never had a landing. The whole row opens the project's
            // Landings window, at its bottom; the window lists every landing, and the merges into main among them.
            if (!noLine) SessionProjectLandings.rowSummary(state.landings, merge.merged, now,
                main = RunSettings.mainBranchName(state.integration?.text("upstreamRef")))?.let { summary ->
                item(key = "heading:landings") { SectionHeading(SessionLandingsCopy.title) }
                item(key = "landings") {
                    LandingsRowView(summary) { open(OrbitRoute(Destination.LANDINGS, projectId, route.workspaceId, origin = Origin.LIST)) }
                }
            }
            // The members by recency, newest first, in the list's day sections — without Pinned: the page has none. Sessions only: the
            // merges into main are rows of the Landings window.
            ProjectTimeline.sections(members.filter { it.projectMembership?.isCoordinator != true }).forEach { section ->
                item(key = "heading:${section.id}") { SectionHeading(section.title) }
                items(section.sessions, key = { it.id }) { session -> MemberRow(session) }
            }
            if (members.isEmpty()) {
                val reason = state.error
                // A failure stays up while the next poll is in flight, rather than blinking out every 4 s.
                if (reason != null) item(key = "failed") { StatusMessage("Couldn't load sessions", reason) { scope.launch { loadMembers() } } }
                else if (!state.loading) item(key = "empty") {
                    Text("No sessions", Modifier.fillMaxWidth().padding(24.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("project-sessions-empty"),
                        style = MaterialTheme.typography.titleMedium)
                }
            }
        }
    }
    }
    action?.let { dialog ->
        // A row's menu does not wait for a read (iOS), as on the session list.
        DirectoryActionDialog(dialog, api, data.copy(fresh = true), setDialog = { action = it }) { app.realtime.refreshDirectory(); scope.launch { loadMembers() } }
    }
    // The start card over this page, read afresh as it opens: this page holds none of the criteria, the plan or the line it is set from.
    val live by app.realtime.state.collectAsState()
    val auth by app.session.state.collectAsState()
    val enabled = writable(live, handle, (auth as? AuthState.SignedIn)?.handle)
    val startWrite: suspend (JsonObject) -> String? = { body ->
        try { projects.start(projectId, body); app.realtime.refreshDirectory(); null }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { "${StartProjectCopy.notRecorded} — ${failureReason(failure)}." }
    }
    // "View tasks ›" on the card: the project's page, where its task list is.
    val viewTasks = { startSheet = null; openProject() }
    when (startSheet) {
        StartSheet.ASKED -> RequestedStartSheet(projects, projectId, enabled, viewTasks, close = { startSheet = null; scope.launch { loadStart() } }, start = startWrite)
        StartSheet.OWN -> {
            // The owner's own card reads the document, the plan and the line it starts from, as the project page has them; a read that
            // did not answer is asked again every 4 s until the card can be drawn, and a document that could not be read is said, with
            // Retry, in the spinner's place.
            val page = remember(projectId) { ProjectPageState() }
            var failure by remember(projectId) { mutableStateOf<String?>(null) }
            var retries by remember(projectId) { mutableIntStateOf(0) }
            LaunchedEffect(page, retries) {
                while (page.document == null || page.integration == null) {
                    var documentFailed: String? = null
                    coroutineScope {
                        launch { if (page.document == null) StartSheetLoad.read({ documentFailed = it }) { projects.document(projectId) }?.let { page.document = it } }
                        launch { if (page.graph == null) StartSheetLoad.read { projects.graph(projectId) }?.let { page.graph = it } }
                        launch { if (page.integration == null) StartSheetLoad.read { projects.integration(projectId) }.let { page.integration = it; page.integrationReadFailed = it == null } }
                    }
                    failure = documentFailed
                    if (page.document == null || page.integration == null) delay(4_000)
                }
            }
            OwnerStartSheet(projects, projectId, page, enabled, viewTasks, close = { startSheet = null; scope.launch { loadStart() } },
                failure = failure, retry = { retries++ }, start = startWrite)
        }
        null -> Unit
    }
    // The review's "Blocked by" row is the card's, off the same landing read (iOS reads it again for the sheet; this page reads it every 4 s).
    promotionReview?.let { id ->
        ProjectMergeReviewSheet(merge, id, merge.standing(id)?.let { ProjectMergeCard.blockedByLine(it, state.integration) }) { promotionReview = null }
    }
    // The jobs the landing card counts, read off the page's own landing read, which its poll keeps current.
    if (showsJobs) LandingJobsSheet(state.integration?.let { ProjectPage.landingJobLines(it, now, state.integrationReadAt, state.integrationReadFailed) }.orEmpty(),
        retry = { retryJob(it) }, openTask = { taskId -> showsJobs = false; open(OrbitRoute(Destination.TASK, taskId)) },
        openLanding = { id -> showsJobs = false; open(OrbitRoute(Destination.SESSION, id, route.workspaceId, origin = Origin.LIST)) },
        close = { showsJobs = false })
}

/** The project's one Landings row (owner 2026-10-27, board docs/mocks/landings-one-window 01 b; iOS `landingsRow`, web
 * `SessionProjectLandings`): the merged line's head — one circle with the mark of the most urgent landing (✕ one waits for a decision,
 * the blue ring one is in flight, ✓ all settled), the title, how long the longest of them has waited or how long ago the last one
 * settled, and the counts under them, two lines at most. The whole row opens the project's Landings window. */
@Composable
private fun LandingsRowView(summary: LandingsRowSummary, onOpen: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val ink = when (summary.mark) {
        LandingsRowMark.FAIL -> MaterialTheme.colorScheme.error
        LandingsRowMark.RUNNING -> MaterialTheme.colorScheme.primary
        LandingsRowMark.OK -> LocalOrbitColors.current.success
    }
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).padding(horizontal = 16.dp, vertical = 10.dp)
        .testTag("landings-row"), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        Box(Modifier.size(30.dp).background(ink.copy(alpha = 0.14f), CircleShape).testTag("landings-row:mark:${summary.mark.name.lowercase()}"),
            contentAlignment = Alignment.Center) {
            when (summary.mark) {
                LandingsRowMark.FAIL -> Text("✕", fontWeight = FontWeight.SemiBold, color = ink)
                LandingsRowMark.RUNNING -> LandingRing(running = true, size = 15.dp)
                LandingsRowMark.OK -> Text("✓", fontWeight = FontWeight.SemiBold, color = ink)
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(SessionLandingsCopy.title, Modifier.weight(1f).testTag("landings-row:title"), fontWeight = FontWeight.SemiBold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
                if (summary.time.isNotEmpty()) Text(summary.time, Modifier.testTag("landings-row:time"), style = MaterialTheme.typography.labelMedium,
                    color = muted, maxLines = 1, softWrap = false)
            }
            Text(summary.line, Modifier.testTag("landings-row:line"), style = MaterialTheme.typography.bodyMedium, color = muted, maxLines = 2,
                overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The progress card (iOS `progressCard`): the mini bar and "done/total done · running" — "Not started · N tasks" for a project
 * nobody has started — then the start. The landing left it on 2026-10-11 for a card of its own under it. */
@Composable
private fun ProgressCard(project: JsonObject?, members: List<DirectorySession>, state: ProjectSessionsState, openStart: (StartSheet) -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).background(muted.copy(alpha = 0.1f), RoundedCornerShape(12.dp))
        .testTag("project-sessions-progress")) {
        val counts = project?.obj("taskCounts")?.let { ProjectTaskCounts(it.number("done") ?: 0, it.number("failed") ?: 0, it.number("total") ?: 0) }
        val running = members.count { it.isRunning() }
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (counts != null) {
                ProjectProgressBar(counts, running, Modifier.width(66.dp))
                val notStarted = project.text("status") == "OPEN" && ProjectDoc.started(project) == false
                Text(if (notStarted) SessionProjectCopy.pageNotStarted(counts.total) else SessionProjectCopy.pageProgress(counts.done, counts.total, running),
                    Modifier.testTag("project-sessions-progress-line"), style = MaterialTheme.typography.labelMedium, color = muted)
            } else Text((project?.text("status") ?: members.firstOrNull()?.projectMembership?.projectStatus)?.let(SessionProjectCopy::statusLabel) ?: "Project",
                Modifier.testTag("project-sessions-progress-line"), style = MaterialTheme.typography.labelMedium, color = muted)
        }
        project?.let { StartProjectCopy.pageRow(it.text("status") ?: "UNKNOWN", ProjectDoc.started(it), state.openItems) }?.let { StartLine(it, state.integration, openStart) }
    }
}

/** The start under the progress line, while nobody has started the project (iOS `startLine`): the coordinator's request — Ready to
 * start, since when, what it suggests, and Review and start — or, with none, the owner's own Start…, quiet. Either opens the start
 * card over the page, and only that card's Start starts anything. */
@Composable
private fun StartLine(row: StartProjectCopy.PageRow, integration: JsonObject?, openStart: (StartSheet) -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).testTag("project-sessions-start"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        when (row) {
            is StartProjectCopy.PageRow.Asked -> {
                Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        Box(Modifier.size(8.dp).background(LocalOrbitColors.current.needsYou, CircleShape))
                        Text(StartProjectCopy.readyToStart, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                        row.row.text("waitingSince")?.let { WikiDate.relative(it, Instant.now()) }?.let {
                            Text(SessionProjectCopy.startAsked(it), style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1)
                        }
                    }
                    // Directly into the main branch the start card opens with, off the integration read the landing line holds.
                    row.row.obj("startRequest")?.obj("settings")?.let {
                        Text(SessionProjectCopy.startSuggestion(it, StartProjectCopy.startMainBranch(it.text("upstreamRef"), integration)), Modifier.padding(start = 15.dp),
                            style = MaterialTheme.typography.labelMedium, color = muted)
                    }
                }
                Button(onClick = { openStart(StartSheet.ASKED) }, modifier = Modifier.fillMaxWidth().testTag("project-sessions-review-start")
                    .semantics { onClick(label = SessionProjectCopy.startHint) { openStart(StartSheet.ASKED); true } }) {
                    Text(SessionProjectCopy.startReview, fontWeight = FontWeight.SemiBold)
                }
            }
            StartProjectCopy.PageRow.Own -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    Box(Modifier.size(8.dp).background(muted.copy(alpha = 0.45f), CircleShape))
                    Text(SessionProjectCopy.startNotAsked, style = MaterialTheme.typography.labelMedium, color = muted)
                }
                OutlinedButton(onClick = { openStart(StartSheet.OWN) }, modifier = Modifier.fillMaxWidth().testTag("project-sessions-start-own")
                    .semantics { onClick(label = SessionProjectCopy.startHint) { openStart(StartSheet.OWN); true } }) {
                    Text(StartProjectCopy.rowOwn, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}
