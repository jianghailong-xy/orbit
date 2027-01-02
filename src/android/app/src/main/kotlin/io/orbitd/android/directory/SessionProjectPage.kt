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
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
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
import io.orbitd.android.core.teams.WorkStanding
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.CodexSignInText
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.Origin
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.projects.OwnerStartSheet
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.ProjectDoc
import io.orbitd.android.projects.ProjectDone
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.projects.ProjectPageState
import io.orbitd.android.projects.ProjectSettledCard
import io.orbitd.android.projects.RequestedStartSheet
import io.orbitd.android.projects.RunSettings
import io.orbitd.android.projects.StartProjectCopy
import io.orbitd.android.projects.StartProjectWords
import io.orbitd.android.projects.ProjectDoneWords
import io.orbitd.android.projects.StartSheetLoad
import io.orbitd.android.projects.failureReason
import io.orbitd.android.reader.InlineLandingCandidateCard
import io.orbitd.android.reader.landingReviewContext
import io.orbitd.android.reader.LandingSessionCopy
import io.orbitd.android.realtime.PagePoll
import io.orbitd.android.realtime.PagePolls
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.taskprojects.writable
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.wiki.PageBar
import io.orbitd.android.watch.WatchSessionSummary
import io.orbitd.android.watch.WatchStore
import io.orbitd.android.watch.watchKey
import io.orbitd.android.wiki.WikiDate
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val words = SessionProjectCopy.statusWords(row, l10n)
    Column(Modifier.fillMaxWidth().combinedClickable(role = Role.Button, onLongClickLabel = l10n.t(Sessions.listOptionsFor, mapOf("name" to row.title)), onLongClick = onOptions, onClick = onOpen)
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
            }
            ProjectIndicator(row.indicator, failed = row.coordinatorDown == SessionProjectRow.CoordinatorDown.FAILED && row.line.tone == SessionLine.Tone.FAILED)
            row.coordinator?.createdTasksActive?.let { SessionCreatedTasksMark(it) }
            // An instant this clock cannot read draws no time at all.
            (row.listedAt ?: row.createdAt)?.let { sessionRowTime(it, Instant.now()) }?.let {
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
    private val en = OrbitL10n(UiLanguage.EN)

    val button: String get() = button(en)
    fun button(l10n: OrbitL10n) = l10n.t(Sessions.projectSessionsButton)
    val close: String get() = close(en)
    fun close(l10n: OrbitL10n) = l10n.t(Common.close)
    /** What the button says, beside its name, while anything in the sheet is active. */
    val active: String get() = active(en)
    fun active(l10n: OrbitL10n) = l10n.t(Sessions.projectActive)
}

/** The conversation bar's button for its project's sessions (owner 2026-11-11, docs/mocks/project-sessions-column board 5): the
 * project glyph and how many sessions the project has, left of the ⋯ inside the trailing floating capsule, on the coordinator's
 * conversation and on every member's alike. While anything its sheet shows is [active] the glyph gives its place to the running
 * spinner (owner 2026-11-17, docs/mocks/project-sessions-button-running, option C). */
@Composable
internal fun ProjectSessionsButton(count: Int?, active: Boolean, onClick: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(
        modifier = Modifier
            .height(io.orbitd.android.reader.SESSION_HEADER_PILL_HEIGHT)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(start = 12.dp, end = 4.dp)
            .testTag("project-sessions-button")
            .semantics(mergeDescendants = true) {
                contentDescription = ProjectSessionsSheetCopy.button(l10n)
                if (active) stateDescription = ProjectSessionsSheetCopy.active(l10n)
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (active) CircularProgressIndicator(Modifier.size(18.dp).padding(1.dp).testTag("project-sessions-button-active"),
            color = MaterialTheme.colorScheme.primary, strokeWidth = 2.dp)
        else Icon(painterResource(R.drawable.ic_grid), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurface)
        if (count != null) {
            Text(
                "$count",
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.testTag("project-sessions-button-count"),
            )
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
                api.sessions(listOf("view" to view, "projectId" to projectId, "includeLanding" to "1"))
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

/** Waiting on you: the amber dot (red when the coordinator failed); a member running (a background job in flight included): the spinner. */
@Composable
private fun ProjectIndicator(indicator: SessionProjectRow.Indicator?, failed: Boolean = false) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    when (indicator) {
        SessionProjectRow.Indicator.NEEDS_YOU -> Box(
            Modifier.size(7.dp).background(if (failed) MaterialTheme.colorScheme.error else LocalOrbitColors.current.needsYou, CircleShape)
                .testTag("project-row-needs-you"),
        )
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
        Text(counts?.let { SessionProjectCopy.progress(it.done, it.total) } ?: SessionProjectCopy.statusLabel(status, LocalOrbitL10n.current),
            style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = ink, maxLines = 1, softWrap = false)
    }
}

/** The project leading the second line of a member's own row, where its project has no row (owner 2026-11-07,
 * docs/mocks/project-rows-by-workspace, option A; iOS `SessionProjectMarkChip`): the project row's chip, naming the project by its
 * abbreviation rather than drawing its progress (owner 2026-11-29, docs/mocks/session-row-project-abbr). A phone does not press it on
 * its own — the long press has Sessions — so a screen reader hears it as the web's hover, progress included. */
@Composable
internal fun SessionProjectMarkChip(mark: SessionProjectMark) {
    val l10n = LocalOrbitL10n.current
    val ink = if (mark.status == "DONE") LocalOrbitColors.current.success else MaterialTheme.colorScheme.onSurfaceVariant
    Box(Modifier.testTag("session-project-mark:${mark.projectId}").semantics { contentDescription = mark.hint(l10n) }
        .background(ink.copy(alpha = 0.14f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 2.dp)) {
        Text(mark.abbreviation.ifEmpty { SessionProjectCopy.statusLabel(mark.status, l10n) },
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
    val l10n = LocalOrbitL10n.current
    RowContextMenu(
        onDismiss = close,
        menuModifier = Modifier.testTag("project-row-menu"),
        preview = {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(row.title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
                    (row.listedAt ?: row.createdAt)?.let { sessionRowTime(it, Instant.now()) }?.let {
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
            RowContextMenuItem(SessionProjectCopy.complete(l10n), R.drawable.ic_check_circle, enabled = fresh) { close(); complete() }
            RowContextMenuDivider()
        }
        val session = (row.target as? SessionProjectRow.Target.Session)?.id
        RowContextMenuItem(SessionProjectCopy.openSession(l10n), R.drawable.ic_chat, enabled = session != null) { close(); session?.let(openSession) }
        RowContextMenuItem(SessionProjectCopy.sessions(l10n), R.drawable.ic_sessions, enabled = true) { close(); openSessions() }
        RowContextMenuItem(SessionProjectCopy.openProject(l10n), R.drawable.ic_grid, enabled = true) { close(); openProject() }
        val accounts = LocalAccounts.current
        val mayDecide = accounts.mayDecide(row.standing)
        val group = ProjectRowActions.menuGroup(row, view, accounts.mayWork, mayDecide)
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
                RowContextMenuItem(action.label(l10n), icon, enabled = fresh) {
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

/**
 * A project row with its swipe actions behind it (design §4.3, owner 2026-11-19, docs/mocks/project-row-swipe; iOS
 * `SessionProjectListRow` + `CircleSwipeRow`): right reveals the one state change the project can take, then Pin; left reveals Move.
 * A drag never fires anything, however far it goes — past the actions the row resists and springs back — and every action is a press.
 */
@Composable
internal fun SwipeableProjectRow(row: SessionProjectRow, view: SessionView, fresh: Boolean, onAction: (ProjectRowAction) -> Unit,
    content: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val green = SwipePalette.green()
    val indigo = SwipePalette.indigo()
    val orange = SwipePalette.orange()
    fun toSwipeAction(action: ProjectRowAction) = RowSwipeAction(
        id = action.name.lowercase(),
        title = action.label(l10n),
        icon = when (action) {
            ProjectRowAction.PAUSE -> R.drawable.ic_pause
            ProjectRowAction.RESUME -> R.drawable.ic_play
            ProjectRowAction.COMPLETE -> R.drawable.ic_check
            ProjectRowAction.PIN -> R.drawable.ic_pin
            ProjectRowAction.UNPIN -> R.drawable.ic_pin_slash
            ProjectRowAction.MOVE -> R.drawable.ic_folder
        },
        tint = when (action) {
            ProjectRowAction.PAUSE -> orange
            ProjectRowAction.RESUME, ProjectRowAction.COMPLETE -> green
            ProjectRowAction.PIN, ProjectRowAction.UNPIN, ProjectRowAction.MOVE -> indigo
        },
        enabled = fresh,
        testTag = "project-swipe-action:${action.name.lowercase()}",
        perform = { onAction(action) },
    )
    CircleSwipeRow(
        id = row.projectId,
        leading = run {
            val accounts = LocalAccounts.current
            ProjectRowActions.swipeRight(row, view, accounts.mayWork, accounts.mayDecide(row.standing)).map(::toSwipeAction)
        },
        trailing = ProjectRowActions.swipeLeft(row).map(::toSwipeAction),
        leadingFullSwipe = ProjectRowActions.fullSwipeFires,
        modifier = Modifier.testTag("project-swipe:${row.projectId}"),
        content = content,
    )
}

/** What the page has read: its members and when, the landing read, and — while nobody has started the project — its open items. */
private class ProjectSessionsState(initial: List<DirectorySession>) {
    var members by mutableStateOf(initial.filterNot { it.isLanding })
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
    /** The confirmation its criteria stand on, for one Orbit recorded done from them. */
    var confirmation by mutableStateOf<JsonObject?>(null)
}

private enum class StartSheet { ASKED, OWN }

/** How often the landing and the merge are read while the line has a job in flight: a running landing's own cadence (§2.7a). */
private const val LANDING_READ_MS = 4_000L

/**
 * A project's progress, merge, coordinator and member conversations.
 * Its reads follow the account stream as every page's do ([PagePoll]); the landing and the merge, which no event announces, are read
 * every 4 s while the line has a job in flight. The progress comes from `GET /projects/sidebar`.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionProjectPage(app: OrbitApplication, handle: SessionHandle, route: OrbitRoute, data: DirectoryData, api: DirectoryApi,
    open: (OrbitRoute) -> Unit, close: (() -> Unit)? = null, pick: (OrbitRoute) -> Unit = open, onCount: (Int) -> Unit = {},
    onCoordinatorLoaded: ((DirectorySession) -> Unit)? = null) {
    val projectId = route.id ?: return
    val l10n = LocalOrbitL10n.current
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
    // The merge into main (iOS `ProjectMergeModel`): this project's candidate and merges, never another project's.
    val merge = remember(handle, projectId) { ProjectMergeModel(projects, projectId) }
    // Hosted here rather than by the card, so a poll redrawing it cannot dismiss what the owner is reading.
    var promotionReview by remember(projectId) { mutableStateOf<String?>(null) }
    // One member poll at a time: the page's poll and the Open list landing can both ask for one.
    val memberPolls = remember(handle, projectId) { Mutex() }

    suspend fun read(view: String): List<DirectorySession> =
        api.sessions(listOf("view" to view, "projectId" to projectId))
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
            state.completed = kept.filter { it.effectiveLifecycleState != "OPEN" }
            state.readAt = Instant.now(); state.error = null
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { state.error = CodexSignInText.sentence(failureReason(failure, l10n)) }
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
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { state.error = CodexSignInText.sentence(failureReason(failure, l10n)) }
    }
    suspend fun pollMembers() = memberPolls.withLock { pollMembersLocked() }
    /** The landing line's read; a read that fails keeps the last answer and says it is stale. */
    suspend fun loadIntegration() {
        val view = try { projects.integration(projectId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        if (view != null) {
            state.integration = view; state.integrationReadAt = Instant.now(); state.integrationReadFailed = false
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
            val confirmation = if (doc.text("doneBy") == "DERIVED") {
                try { projects.confirmation(projectId)?.obj("confirmation") }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            } else null
            state.done = doc
            state.confirmation = confirmation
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
    // The landing card and the merge into main. A landing publishes no event (§2.9 LS6): while the line has a job in flight or
    // an active Agent-First Landing candidate they are read every 4 s; with none, as the rest of the page.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, projectId,
        inFlightMs = { if (ProjectMergeTakeover.shouldFastPoll(state.integration, merge.activeCandidate)) LANDING_READ_MS else null }) {
        coroutineScope { launch { loadIntegration() }; launch { merge.load() } }
    }
    // Between the page's reads the Open members move with the app's Open list as the store reads it: no read of their own, but
    // Completed's when one of them has left the list.
    val openRows = data.sessions["open"]
    LaunchedEffect(openRows) { if (state.readAt != null && state.error == null && data.ready) pollMembers() }
    val currentOnCoordinatorLoaded by rememberUpdatedState(onCoordinatorLoaded)
    LaunchedEffect(state.members, state.readAt) {
        if (state.readAt == null) return@LaunchedEffect
        val coordinator = state.members.firstOrNull { it.projectMembership?.isCoordinator == true } ?: return@LaunchedEffect
        currentOnCoordinatorLoaded?.invoke(coordinator)
    }
    fun refresh() = scope.launch {
        refreshing = true
        try { coroutineScope { launch { loadMembers() }; launch { loadIntegration() }; launch { merge.load(force = true) }; launch { loadStart() }; launch { loadDone() } } }
        finally { refreshing = false }
    }
    // The project's page, over this one: back returns here.
    fun openProject() = open(OrbitRoute(Destination.PROJECT, projectId))
    /** One of the timed-out merge card's doors — Re-run the check (J-T9) or Abandon (J-T10): the page's landing read and the
     *  candidate are read again when it answers; a refusal comes back in the server's words. */
    suspend fun landingDoor(press: suspend () -> Unit): String? =
        try { press(); coroutineScope { launch { loadIntegration() }; launch { merge.load(force = true) } }; null }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { failureReason(failure, l10n) }

    val members = TrashingSessions.without(state.members, hidden) { it.id }
    val coordinator = members.firstOrNull { it.projectMembership?.isCoordinator == true }
    val pageTitle = project?.text("title") ?: members.firstOrNull()?.projectMembership?.projectTitle ?: l10n.t(Sessions.projectProject)
    // No count while no member is known yet: "0 sessions" would be a claim nobody checked.
    val pageSubtitle = if (state.loading && members.isEmpty()) SessionProjectCopy.pageSubtitleLoading(l10n) else SessionProjectCopy.pageSubtitle(members.size, l10n)
    // Only a count the page's own read stands behind: before it, the members are the Open list's alone.
    if (state.readAt != null) SideEffect { onCount(members.size) }
    // A page binds the shell's bar; in a conversation's sheet (owner 2026-11-11, docs/mocks/project-sessions-column board 5) the
    // bar is the conversation's, so the sheet draws the same title, line and button in a head of its own, with ✕ to close.
    if (close == null) PageBar.Bind(route, pageTitle, pageSubtitle) {
        IconButton(onClick = ::openProject, modifier = Modifier.testTag("project-sessions-open-project")) {
            Icon(painterResource(R.drawable.ic_grid), SessionProjectCopy.openProject(l10n))
        }
    }
    val listState = rememberLazyListState()
    val swipeState = rememberRowSwipeState(listState)
    val sessionActions = remember(api, projectId) {
        SessionActions(api, app) { app.realtime.refreshDirectory(); scope.launch { loadMembers() } }
    }
    @Composable
    fun MemberRow(session: DirectorySession) {
        val view = if (session.effectiveLifecycleState == "COMPLETED") SessionView.COMPLETED else SessionView.OPEN
        SwipeableSessionRow(
            session = session,
            view = view,
            onComplete = { sessionActions.complete(session.id, session.title) },
            onRestore = { sessionActions.restore(session.id, session.title) },
            onPin = { sessionActions.pin(session.id, session.pinnedAt == null) },
            onShare = { action = DirectoryDialog.Share(session) },
            onMove = { action = DirectoryDialog.Move(session) },
            onDelete = { sessionActions.trash(session.id, session.title) },
            onPurge = { action = DirectoryDialog.Purge(session) },
        ) {
            SessionRow(session, data.machineName(session.workspace), { pick(OrbitRoute(Destination.SESSION, session.id, route.workspaceId, origin = Origin.LIST)) },
                watching = watches.summaries[watchKey(session.id)]) {
                action = DirectoryDialog.SessionMenu(session, view)
            }
        }
    }
    Column(Modifier.fillMaxSize()) {
    if (close != null) Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, bottom = 4.dp).testTag("project-sessions-sheet-head"),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = close, modifier = Modifier.testTag("project-sessions-sheet-close")) {
            Icon(painterResource(R.drawable.ic_close), ProjectSessionsSheetCopy.close(l10n))
        }
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            Text(pageTitle, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
            Text(pageSubtitle, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        IconButton(onClick = ::openProject, modifier = Modifier.testTag("project-sessions-open-project")) {
            Icon(painterResource(R.drawable.ic_grid), SessionProjectCopy.openProject(l10n))
        }
    }
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = { refresh() }, modifier = Modifier.fillMaxSize().testTag("project-sessions")) {
        CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
        LazyColumn(Modifier.fillMaxSize().testTag("project-sessions-list"), state = listState, contentPadding = PaddingValues(bottom = 24.dp)) {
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
                        ProjectSettledCard(ending, "project-sessions-ending", confirmedAt = state.confirmation?.text("confirmedAt"),
                            confirmedById = state.confirmation?.text("confirmedById"), enabled = app.canWrite(handle), onReopen = {
                            try {
                                projects.setStatus(projectId, "OPEN", "reopen:${ending.text("updatedAt")}")
                                loadDone()
                                app.realtime.refreshDirectory()
                                null
                            } catch (cancel: CancellationException) { throw cancel }
                            catch (failure: Exception) { "${ProjectDoneWords(l10n).notReopened} — ${failureReason(failure, l10n)}" }
                        })
                    }
                } else ProgressCard(project, members, state, now, openStart = { startSheet = it },
                    resume = { title, pause -> SessionActions(api, app) { app.realtime.refreshDirectory() }.resumeProject(projectId, title, pause) })
            }
            val mergeSlot = ProjectMergeTakeover.resolve(
                candidates = listOfNotNull(merge.activeCandidate),
                landingPolicy = merge.landingPolicy,
                promotion = merge.current,
                integration = state.integration,
            )
            if (mergeSlot is ProjectMergeSlot.Legacy) {
                val shape = mergeSlot.shape
                item(key = "merge") {
                    val integration = state.integration
                    // The round's own job, for the timed-out card's two doors and its detail (J-T9, J-T10).
                    val mergeJob = ProjectMergeCard.mergeJob(integration)
                    ProjectMergeCardView(merge, shape,
                        landing = integration?.let { ProjectMergeCard.mergeLandingLine(it, now, state.integrationReadAt, state.integrationReadFailed, l10n) },
                        // Who is in front of a blocked candidate, off the page's own landing read.
                        blockedBy = merge.current?.let { ProjectMergeCard.blockedByLine(it, integration, l10n) },
                        now = now,
                        mergeJob = mergeJob,
                        mergeJobDetail = integration?.let { ProjectPage.landingJobLines(it, now, state.integrationReadAt, state.integrationReadFailed, l10n = l10n,
                            reader = LocalAccounts.current.reader) }
                            ?.firstOrNull { it.jobId == mergeJob?.text("jobId") }?.detail,
                        jobCount = (integration?.number("integratingCount") ?: 0) + (integration?.number("queuedCount") ?: 0),
                        abandon = { jobId -> landingDoor { projects.abandonJob(projectId, jobId) } },
                        rerunCheck = { promotionId -> landingDoor {
                            projects.recheckPromotion(projectId, promotionId, LandingSessionCopy.RERUN_CHECK_REASON) } },
                        onDetails = { promotionReview = it },
                        onCoordinator = coordinator?.let { c -> { pick(OrbitRoute(Destination.SESSION, c.id, route.workspaceId, origin = Origin.LIST)) } },
                        // Why it asks, off the line read; Let the agent push instead… opens the project's page, whose How it runs has
                        // Delivery.
                        asksReason = PromotionWords(l10n).askReason(merge.current, integration?.text("line"), integration?.text("deliveryMode")),
                        onLetAgentPush = ::openProject)
                }
            }
            val staleRequest = ProjectDoneWords(l10n).staleRequest(state.openItems)
            if (staleRequest != null) {
                item(key = "done-request-stale") { io.orbitd.android.projects.ProjectStaleDoneRow(staleRequest) }
            } else if (state.openItems?.obj("doneRequest") == null) {
                state.openItems?.obj("latestDoneRequestDecline")?.let { decline ->
                    item(key = "done-decline") { io.orbitd.android.projects.ProjectDoneDeclineRow(decline) }
                }
            }
            coordinator?.let { c ->
                item(key = "heading:coordinator") { SectionHeading(SessionProjectCopy.coordinatorSection(l10n)) }
                item(key = c.id) { MemberRow(c) }
            }
            if (mergeSlot is ProjectMergeSlot.ActiveCandidate) {
                // Under the Coordinator heading: the landing is the coordinator's work.
                item(key = "merge") {
                    Box(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("project-merge-candidate")) {
                        InlineLandingCandidateCard(
                            candidate = mergeSlot.candidate,
                            onOpenSession = { sessionId -> pick(OrbitRoute(Destination.SESSION, sessionId, route.workspaceId, origin = Origin.LIST)) },
                            onApprove = { merge.approveCandidate(it) },
                            onDecline = merge::declineCandidate,
                            onClearInjection = { merge.clearInjectionCandidate(it) },
                            onCancel = { merge.cancelCandidate(it) },
                            now = now,
                            hasCoordinator = project?.text("coordinatorSessionId") != null,
                            loadEvidence = projects::evidencePicture,
                            readLog = projects::landingLog,
                            compact = true,
                            callLabel = false,
                            review = landingReviewContext(projects, projectId, project, state.openItems, l10n) {
                                state.openItems = projects.openItems(projectId)
                                merge.load(force = true)
                            },
                        )
                    }
                }
            }
            ProjectTimeline.sections(members.filter { it.projectMembership?.isCoordinator != true }).forEach { section ->
                item(key = "heading:${section.id}") { SectionHeading(sectionTitle(section.title, l10n)) }
                items(section.sessions, key = { it.id }) { session -> MemberRow(session) }
            }
            if (members.isEmpty()) {
                val reason = state.error
                // A failure stays up while the next poll is in flight, rather than blinking out every 4 s.
                if (reason != null) item(key = "failed") { StatusMessage(l10n.t(Sessions.listCouldNotLoad), reason) { scope.launch { loadMembers() } } }
                else if (!state.loading) item(key = "empty") {
                    Text(l10n.t(Sessions.listNoSessions), Modifier.fillMaxWidth().padding(24.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("project-sessions-empty"),
                        style = MaterialTheme.typography.titleMedium)
                }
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
        catch (failure: Exception) { "${StartProjectWords(l10n).notRecorded} — ${failureReason(failure, l10n)}." }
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
                        launch { if (page.document == null) StartSheetLoad.read({ documentFailed = it }, l10n.t(Projects.startNoAnswer), l10n) { projects.document(projectId) }?.let { page.document = it } }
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
        ProjectMergeReviewSheet(merge, id, merge.standing(id)?.let { ProjectMergeCard.blockedByLine(it, state.integration, l10n) }) { promotionReview = null }
    }
}

/** The progress card (iOS `progressCard`): the mini bar and "done/total done · running" — "Not started · N tasks" for a project
 * nobody has started — then the start. The landing left it on 2026-10-11 for a card of its own under it. */
@Composable
private fun ProgressCard(project: JsonObject?, members: List<DirectorySession>, state: ProjectSessionsState, now: Instant, openStart: (StartSheet) -> Unit,
    resume: (String, ProjectPause) -> Job) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).background(muted.copy(alpha = 0.1f), RoundedCornerShape(12.dp))
        .testTag("project-sessions-progress")) {
        val counts = project?.obj("taskCounts")?.let { ProjectTaskCounts(it.number("done") ?: 0, it.number("failed") ?: 0, it.number("total") ?: 0) }
        val running = members.count { it.isRunning() }
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (counts != null) {
                ProjectProgressBar(counts, running, Modifier.width(66.dp), ProjectPause.of(project).paused)
                val notStarted = project.text("status") == "OPEN" && ProjectDoc.started(project) == false
                Text(if (notStarted) SessionProjectCopy.pageNotStarted(counts.total, l10n) else SessionProjectCopy.pageProgress(counts.done, counts.total, running, l10n),
                    Modifier.testTag("project-sessions-progress-line"), style = MaterialTheme.typography.labelMedium, color = muted)
            } else Text((project?.text("status") ?: members.firstOrNull()?.projectMembership?.projectStatus)?.let { SessionProjectCopy.statusLabel(it, l10n) } ?: l10n.t(Sessions.projectProject),
                Modifier.testTag("project-sessions-progress-line"), style = MaterialTheme.typography.labelMedium, color = muted)
        }
        project?.let { StartProjectCopy.pageRow(it.text("status") ?: "UNKNOWN", ProjectDoc.started(it), state.openItems) }?.let { StartLine(it, state.integration, openStart) }
        PausedLine(project, now, resume)
    }
}

/** A paused project's line and its Resume, under the progress line where the start sits while nobody has started it (iOS
 * `pausedLine`, web `SessionProjectPausedRow`): the row's own words and call. */
@Composable
internal fun PausedLine(project: JsonObject?, now: Instant, resume: (String, ProjectPause) -> Job) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val scope = rememberCoroutineScope()
    var resuming by remember { mutableStateOf(false) }
    val pause = ProjectPause.of(project)
    val line = pause.line(project?.obj("buckets")?.number("running") ?: 0, now, l10n) ?: return
    // A limit pause whose episode the server did not name, and no pause of the owner's: nothing here lifts it.
    if (pause.fuseEpisodeId == null && pause.pausedAt == null) return
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).testTag("project-sessions-paused"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Icon(painterResource(R.drawable.ic_pause), null, Modifier.size(11.dp), tint = muted)
                Text(line.text, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            }
            // A daily-limit pause stops the coordinator only, so it does not claim this.
            if (!pause.fusePaused) Text(ProjectPauseCopy.pausedDetail(0, l10n), Modifier.padding(start = 15.dp),
                style = MaterialTheme.typography.labelMedium, color = muted)
        }
        val accounts = LocalAccounts.current
        if (accounts.mayWork && accounts.mayDecide(WorkStanding.of(project))) Button(onClick = {
            resuming = true
            scope.launch { try { resume(project?.text("title").orEmpty(), pause).join() } finally { resuming = false } }
        }, enabled = !resuming, modifier = Modifier.fillMaxWidth().testTag("project-sessions-resume")) {
            Text(ProjectPauseCopy.resume(l10n), fontWeight = FontWeight.SemiBold)
        }
    }
}

/** The start under the progress line, while nobody has started the project (iOS `startLine`): the coordinator's request — Ready to
 * start, since when, what it suggests, and Review and start — or, with none, the owner's own Start…, quiet. Either opens the start
 * card over the page, and only that card's Start starts anything. */
@Composable
private fun StartLine(row: StartProjectCopy.PageRow, integration: JsonObject?, openStart: (StartSheet) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).testTag("project-sessions-start"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        when (row) {
            is StartProjectCopy.PageRow.Asked -> {
                Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        Box(Modifier.size(8.dp).background(LocalOrbitColors.current.needsYou, CircleShape))
                        Text(StartProjectWords(l10n).readyToStart, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                        row.row.text("waitingSince")?.let { WikiDate.relative(it, Instant.now()) }?.let {
                            Text(SessionProjectCopy.startAsked(it, l10n), style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1)
                        }
                    }
                    // Directly into the main branch the start card opens with, off the integration read the landing line holds.
                    row.row.obj("startRequest")?.obj("settings")?.let {
                        Text(SessionProjectCopy.startSuggestion(it, StartProjectCopy.startMainBranch(it.text("upstreamRef"), integration), l10n, RunSettings.folderNotGit(integration)), Modifier.padding(start = 15.dp),
                            style = MaterialTheme.typography.labelMedium, color = muted)
                    }
                }
                Button(onClick = { openStart(StartSheet.ASKED) }, modifier = Modifier.fillMaxWidth().testTag("project-sessions-review-start")
                    .semantics { onClick(label = SessionProjectCopy.startHint(l10n)) { openStart(StartSheet.ASKED); true } }) {
                    Text(SessionProjectCopy.startReview(l10n), fontWeight = FontWeight.SemiBold)
                }
            }
            StartProjectCopy.PageRow.Own -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    Box(Modifier.size(8.dp).background(muted.copy(alpha = 0.45f), CircleShape))
                    Text(SessionProjectCopy.startNotAsked(l10n), style = MaterialTheme.typography.labelMedium, color = muted)
                }
                OutlinedButton(onClick = { openStart(StartSheet.OWN) }, modifier = Modifier.fillMaxWidth().testTag("project-sessions-start-own")
                    .semantics { onClick(label = SessionProjectCopy.startHint(l10n)) { openStart(StartSheet.OWN); true } }) {
                    Text(StartProjectWords(l10n).rowOwn, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}
