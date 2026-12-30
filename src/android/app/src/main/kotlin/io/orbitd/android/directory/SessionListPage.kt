package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.schedule.ScheduledChatLogic
import android.content.Context
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import io.orbitd.android.OrbitApplication
import io.orbitd.android.composer.CloneHeard
import io.orbitd.android.composer.CloneState
import io.orbitd.android.composer.SessionDraftIndex
import io.orbitd.android.composer.SessionDraftPreview
import io.orbitd.android.composer.WorkspaceClone
import io.orbitd.android.core.realtime.OpenListFreshness
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.TeamRowMark
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.flow.MutableStateFlow
import io.orbitd.android.R
import io.orbitd.android.management.LocalSessionRecaps
import io.orbitd.android.navigation.DrawerCopy
import io.orbitd.android.navigation.NeedsYouCount
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.tasks.TaskTime
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import io.orbitd.android.ui.OrbitMenuItem
import io.orbitd.android.ui.orbitMenuIconTint
import io.orbitd.android.watch.WatchSessionSummary
import io.orbitd.android.watch.watchKey
import io.orbitd.android.wiki.WikiDate
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import io.orbitd.android.core.cards.SessionFailureCopy

/* A workspace's session list as iOS draws it on a phone (AgentsView `compactRow`, `sessionOptionsMenu`, the bottom search), and what
 * stands in for it before it has rows: the owner's pick of 2026-11-04, docs/mocks/android-cold-start-landing. */

/** The list's words, off the same catalog keys as the Swift sources (SessionListCopyParityTest). */
internal object SessionListCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val FILTER_BY_TAG: String get() = FILTER_BY_TAG(en)
    fun FILTER_BY_TAG(l10n: OrbitL10n) = l10n.t(Sessions.listFilterByTag)
    val GROUP_BY_TAG: String get() = GROUP_BY_TAG(en)
    fun GROUP_BY_TAG(l10n: OrbitL10n) = l10n.t(Sessions.listGroupByTag)
    val ALL_TAGS: String get() = ALL_TAGS(en)
    fun ALL_TAGS(l10n: OrbitL10n) = l10n.t(Sessions.listAll)
    val NEW_FOLDER: String get() = NEW_FOLDER(en)
    fun NEW_FOLDER(l10n: OrbitL10n) = l10n.t(Sessions.folderNewFolder)
    val SETTINGS: String get() = SETTINGS(en)
    fun SETTINGS(l10n: OrbitL10n) = l10n.t(Sessions.listSettings)
    val SEARCH: String get() = SEARCH(en)
    fun SEARCH(l10n: OrbitL10n) = l10n.t(Common.searchSessions)
    val LOADING: String get() = LOADING(en)
    fun LOADING(l10n: OrbitL10n) = l10n.t(Common.loading)
    val UPDATING: String get() = UPDATING(en)
    fun UPDATING(l10n: OrbitL10n) = l10n.t(Sessions.listUpdating)
    val LOADING_SESSIONS: String get() = LOADING_SESSIONS(en)
    fun LOADING_SESSIONS(l10n: OrbitL10n) = l10n.t(Sessions.listLoadingSessions)
    val CONNECTING: String get() = CONNECTING(en)
    fun CONNECTING(l10n: OrbitL10n) = l10n.t(Sessions.listConnecting)
    val OFFLINE_RETRY: String get() = OFFLINE_RETRY(en)
    fun OFFLINE_RETRY(l10n: OrbitL10n) = l10n.t(Sessions.listOfflineRetry)
    val OFFLINE_LABEL: String get() = OFFLINE_LABEL(en)
    fun OFFLINE_LABEL(l10n: OrbitL10n) = l10n.t(Sessions.listOfflineLabel)
    val OFFLINE_HINT: String get() = OFFLINE_HINT(en)
    fun OFFLINE_HINT(l10n: OrbitL10n) = l10n.t(Sessions.listOfflineHint)
    val UNTAGGED: String get() = UNTAGGED(en)
    fun UNTAGGED(l10n: OrbitL10n) = l10n.t(Sessions.listUntagged)
    val COORDINATOR: String get() = COORDINATOR(en)
    fun COORDINATOR(l10n: OrbitL10n) = l10n.t(Sessions.listCoordinator)
    val COORDINATOR_LABEL: String get() = COORDINATOR_LABEL(en)
    fun COORDINATOR_LABEL(l10n: OrbitL10n) = l10n.t(Sessions.listProjectCoordinator)
    val PINNED_SHOWS: String get() = PINNED_SHOWS(en)
    fun PINNED_SHOWS(l10n: OrbitL10n) = l10n.t(Sessions.listPinnedShows)
    val PINNED_HIDES: String get() = PINNED_HIDES(en)
    fun PINNED_HIDES(l10n: OrbitL10n) = l10n.t(Sessions.listPinnedHides)
    val NEEDS_YOU_SHOWS: String get() = NEEDS_YOU_SHOWS(en)
    fun NEEDS_YOU_SHOWS(l10n: OrbitL10n) = l10n.t(Sessions.listNeedsYouShows)
    val NEEDS_YOU_HIDES: String get() = NEEDS_YOU_HIDES(en)
    fun NEEDS_YOU_HIDES(l10n: OrbitL10n) = l10n.t(Sessions.listNeedsYouHides)
    val FOLDER_RENAME: String get() = FOLDER_RENAME(en)
    fun FOLDER_RENAME(l10n: OrbitL10n) = l10n.t(Sessions.listRename)
    val FOLDER_DELETE: String get() = FOLDER_DELETE(en)
    fun FOLDER_DELETE(l10n: OrbitL10n) = l10n.t(Sessions.folderDelete)
    val FOLDER_TRASH_LEAVES: String get() = FOLDER_TRASH_LEAVES(en)
    fun FOLDER_TRASH_LEAVES(l10n: OrbitL10n) = l10n.t(Sessions.folderTrashLeaves)
    val FOLDER_EMPTY: String get() = FOLDER_EMPTY(en)
    fun FOLDER_EMPTY(l10n: OrbitL10n) = l10n.t(Sessions.folderNothing)
    val FOLDER_RUNNING: String get() = FOLDER_RUNNING(en)
    fun FOLDER_RUNNING(l10n: OrbitL10n) = l10n.t(Common.sessionRunning)
    val WORKSPACES_FAILED: String get() = WORKSPACES_FAILED(en)
    fun WORKSPACES_FAILED(l10n: OrbitL10n) = l10n.t(Sessions.listWorkspacesFailed)
    val REQUEST_FAILED: String get() = REQUEST_FAILED(en)
    fun REQUEST_FAILED(l10n: OrbitL10n) = l10n.t(Sessions.listRequestFailed)
    val SESSION_EXPIRED: String get() = SESSION_EXPIRED(en)
    fun SESSION_EXPIRED(l10n: OrbitL10n) = l10n.t(Sessions.listSessionExpired)
    val RETRY: String get() = RETRY(en)
    fun RETRY(l10n: OrbitL10n) = l10n.t(Common.retry)
    val UNREACHABLE: String get() = UNREACHABLE(en)
    fun UNREACHABLE(l10n: OrbitL10n) = l10n.t(Sessions.listUnreachable)
    val UNREACHABLE_DETAIL: String get() = UNREACHABLE_DETAIL(en)
    fun UNREACHABLE_DETAIL(l10n: OrbitL10n) = l10n.t(Common.couldNotLoadWorkspaces)
    fun scope(view: SessionView, l10n: OrbitL10n = en) = l10n.t(Sessions.listScopeOf, mapOf("view" to view.localizedLabel(l10n)))
    fun startSession(workspace: String, l10n: OrbitL10n = en) = l10n.t(Sessions.listStartSessionWith, mapOf("workspace" to workspace))
    fun startSessionIn(folder: String, l10n: OrbitL10n = en) = l10n.t(Sessions.listStartSessionIn, mapOf("folder" to folder))
    fun noSessions(view: SessionView, l10n: OrbitL10n = en) = l10n.t(when (view) {
        SessionView.OPEN -> Sessions.listNoneOpen
        SessionView.COMPLETED -> Sessions.listNoneCompleted
        SessionView.TRASH -> Sessions.listNoneTrash
    })
    fun folderSessions(count: Int, l10n: OrbitL10n = en) = l10n.t(Sessions.folderSessions, mapOf("count" to count))
    /** The folder clock's words for sessions a full runner holds (OrbitKit `QueuedCapacity.waitingMarkHint`, no machine named). */
    fun heldByFullRunner(count: Int, l10n: OrbitL10n = en) = l10n.t(Sessions.folderHeldByFullRunner, mapOf("count" to count))
    /** A folder page's ≡ (iOS `SessionFolderPage.folderMenu`). */
    fun folderMenu(view: SessionView, l10n: OrbitL10n = en) = l10n.t(Sessions.folderMenuLabel, mapOf("view" to view.localizedLabel(l10n)))
    /** What an empty folder page says: the folder, and the view or tag that emptied it (iOS `SessionFolderPage.emptyTitle`). */
    fun folderEmpty(view: SessionView, tag: String?, l10n: OrbitL10n = en): String =
        if (tag != null) l10n.t(when (view) {
            SessionView.OPEN -> Sessions.folderNoneTagged
            SessionView.COMPLETED -> Sessions.folderNoneCompletedTagged
            SessionView.TRASH -> Sessions.folderNoneTrashTagged
        }, mapOf("tag" to tag)) else l10n.t(when (view) {
            SessionView.OPEN -> Sessions.folderNothing
            SessionView.COMPLETED -> Sessions.folderNoneCompleted
            SessionView.TRASH -> Sessions.folderNoneTrash
        })
}

/** The time on a row's first line (OrbitKit `SessionListTime`): how long the turn has run while its working spinner shows, nothing if
 * the server sent no start, and otherwise when it was listed. A parked background job or approval-waiting row keeps its listed time,
 * matching iOS (`SessionStatusGlyph.make` `.spinner` check). */
internal object SessionListTime {
    private fun DirectorySession.hasWorkingSpinner(): Boolean {
        if (pendingApprovals > 0 || confirmationUnderReview != null) return false
        return when (displayRunState) {
            RunState.RUNNING -> true
            RunState.AWAITING_INPUT -> engineTurnActive == true || (runningSubagentCount ?: 0) > 0
            else -> false
        }
    }

    fun format(session: DirectorySession, now: Instant = Instant.now(), zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): String? =
        if (session.hasWorkingSpinner()) session.currentTurnStartedAt?.let { TaskTime.elapsed(it, now) }
        // listedAt, not lastTurnAt: the time a row shows agrees with where it sits (owner 2026-11-26), counted by calendar day as
        // its heading is.
        else (session.listedAt ?: session.createdAt)?.let { sessionRowTime(it, now, zone) }
}

/**
 * A session's row (iOS `AgentSessionRow.compactRow`): the title with its live mark and time, then one line in the tone of what it
 * says. A tap opens it and a long press is its menu. [machine] is the runner it runs on, by name: a session held for the Claude
 * region says Anthropic is unavailable there, where it is known. [deleted] is Trash, where nothing is live. A screen reader hears
 * the state the mark leaves out as the row's value (`SessionHeader.statusWord`). [mark] is the project of a member whose project
 * has no row in this list (owner 2026-11-07, option A): its progress leads the second line, as it leads a project row's.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SessionRow(session: DirectorySession, machine: String?, onOpen: () -> Unit,
    deleted: Boolean = false, watching: WatchSessionSummary? = null, mark: SessionProjectMark? = null,
    draft: SessionDraftPreview? = null, onOptions: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val recaps = LocalSessionRecaps.current
    val app = LocalContext.current.applicationContext as? OrbitApplication
    // A session held by its clone says git's percentage once the stream has relayed one.
    val clones = app?.clones
    val heard by (clones?.all ?: remember { MutableStateFlow(emptyMap<String, CloneHeard>()) }).collectAsState()
    val allDrafts by (app?.sessionDrafts?.all ?: remember { MutableStateFlow(emptyMap<String, SessionDraftPreview>()) }).collectAsState()
    val draftPreview = if (deleted) null else draft ?: allDrafts[SessionDraftIndex.keyOf(session.id)]
    val cloneProgress = session.takeIf { QueuedClone.isCloning(it.queuedGate) }?.workspace?.let { heard[WorkspaceClone.keyOf(it)] }
        ?.takeIf { it.state == CloneState.CLONING }?.progress
    val reader = LocalAccounts.current.reader
    val line = remember(session, deleted, watching, recaps, machine, cloneProgress, reader, l10n) {
        // In a team, somebody else's to answer: said, and not asked of the reader.
        if (!deleted && session.waitsOnAnother == true && reader != null)
            SessionLine("Waiting on ${reader.name(session.responsibleId) ?: "another member"}", SessionLine.Tone.PREVIEW)
        else SessionLine.make(session, live = !deleted, watching = watching, recaps = recaps, machine = machine, cloneProgress = cloneProgress, l10n = l10n)
    }
    // With the session facts, the row's value is the state and its marks ("Idle, Needs you"); from an older server, today's word.
    val baseWord = remember(session, watching, l10n) { SessionDisplay.spoken(session.displayFacts, l10n) ?: SessionHeader.statusWord(session, watching, l10n = l10n) }
    val word = if (draftPreview != null) "$baseWord, ${SessionLineCopy.sent(l10n.t(Sessions.listDraft), draftPreview.shown(l10n), l10n)}" else baseWord
    // The chips after the line: Needs you alone, the rest being title-line icons.
    val marks = remember(session) { SessionDisplay.rowMarks(session.displayFacts) }
    val rowIcons = remember(session) { SessionDisplay.rowIcons(session.displayFacts) }
    Column(Modifier.fillMaxWidth()
        .combinedClickable(role = Role.Button, onLongClickLabel = l10n.t(Sessions.listOptionsFor, mapOf("name" to session.localizedName(l10n))), onLongClick = onOptions, onClick = onOpen)
        .semantics { stateDescription = word }
        .padding(horizontal = 16.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(session.localizedName(l10n), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            SessionRowIcons(rowIcons)
            // In a team: only its own people see it, or somebody else is in charge of what everybody sees.
            if (session.standing?.visibility == WorkVisibility.ONLY_ME) Icon(painterResource(R.drawable.ic_lock), "Only you", Modifier.size(14.dp).testTag("session-mark-lock"), tint = muted)
            else if (TeamAccounts.waitsOnAnother(session.standing, reader)) TeamRowMark(session.standing, size = 16.dp)
            SessionLiveMark(session, watching)
            session.createdTasksActive?.let { SessionCreatedTasksMark(it) }
            SessionListTime.format(session)?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1, softWrap = false) }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            mark?.let { SessionProjectMarkChip(it) }
            if (session.projectMembership?.isCoordinator == true) Text(SessionListCopy.COORDINATOR(l10n),
                Modifier.background(muted.copy(alpha = 0.14f), CircleShape).padding(horizontal = 6.dp, vertical = 1.dp)
                    .clearAndSetSemantics { contentDescription = SessionListCopy.COORDINATOR_LABEL(l10n) },
                style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
            (ScheduledChatLogic.originTag(session.chatOrigin, l10n) ?: SessionChat.originTag(session.chatOrigin, l10n))?.let { tag ->
                Text(tag, Modifier.background(muted.copy(alpha = 0.14f), CircleShape).padding(horizontal = 6.dp, vertical = 1.dp).testTag("session-origin-tag"),
                    style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
            }
            if (draftPreview != null) {
                SessionDraftPill(session.id)
                Text(
                    draftPreview.shown(l10n),
                    (if (marks.isNullOrEmpty()) Modifier else Modifier.weight(1f)).testTag("session-draft:${session.id}"),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                    fontStyle = if (draftPreview.attachmentOnly) FontStyle.Italic else FontStyle.Normal,
                    color = if (draftPreview.attachmentOnly) muted else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.88f),
                )
            } else {
                Text(line.text, (if (marks.isNullOrEmpty()) Modifier else Modifier.weight(1f)).testTag("session-state:${session.id}"), maxLines = 1,
                    overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, color = lineColor(line.tone))
            }
            // The marks at the line's right end, two at most (the board's phone rows).
            SessionMarkChips(marks, max = 2)
        }
    }
}

/** Neutral `Draft` pill with pencil icon for a session row whose Composer holds unsent content (Option B + P1). */
@Composable
private fun SessionDraftPill(sessionId: String) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(4.dp)
    Row(
        Modifier
            .background(muted.copy(alpha = 0.10f), shape)
            .border(0.5.dp, muted.copy(alpha = 0.24f), shape)
            .padding(horizontal = 5.dp, vertical = 1.dp)
            .testTag("session-draft-pill:$sessionId")
            .clearAndSetSemantics {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(painterResource(R.drawable.ic_edit), null, Modifier.size(11.dp), tint = muted)
        Text(LocalOrbitL10n.current.t(Sessions.listDraft), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = muted, maxLines = 1, softWrap = false)
    }
}

/** iOS `SessionLiveIndicator`: what must never go silent on a row. A working session's spinner, the eye of one a watch will resume, the
 * clock of a report under review or a session queued for a slot, the terminal of a background process — breathing for a job in flight,
 * still for one merely left up — an amber dot when it waits on you and a red one when it failed. The settled states, Idle among them, draw nothing: the
 * line and the row's value say them. */
@Composable
internal fun SessionLiveMark(session: DirectorySession, watching: WatchSessionSummary?) {
    // With the session facts, the state icon from `phase` alone (the board); the facts are the marks on the line. Idle draws nothing
    // (owner, 2026-11-27, as on iOS): a settled row is said by its line and its TalkBack value, and the circle read as a control.
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    SessionDisplay.state(session.displayFacts)?.let { state ->
        if (state != SessionDisplayState.IDLE) SessionStateGlyph(state)
        if (state == SessionDisplayState.SANDBOX_QUEUED && watching != null && session.waitingOn != "WAKE") {
            Icon(painterResource(R.drawable.ic_eye), null, Modifier.size(14.dp).testTag("session-mark-watching"), tint = muted)
        }
        return
    }
    val parked = session.effectiveRunState == RunState.AWAITING_INPUT
    when {
        session.pendingApprovals > 0 -> Box(Modifier.size(7.dp).background(LocalOrbitColors.current.needsYou, CircleShape).testTag("session-mark-needs-you"))
        session.confirmationUnderReview != null -> Icon(painterResource(R.drawable.ic_clock), null, Modifier.size(14.dp).testTag("session-mark-review"), tint = muted)
        session.effectiveRunState == RunState.QUEUED -> Icon(painterResource(R.drawable.ic_clock), null, Modifier.size(14.dp).testTag("session-mark-queued"), tint = muted)
        session.isRunning() -> RowSpinner(Modifier.testTag("session-mark-running"))
        parked && (watching != null || session.resumesOnItsOwn) -> Icon(painterResource(R.drawable.ic_eye), null, Modifier.size(14.dp).testTag("session-mark-watching"), tint = muted)
        session.isRunningJob(watching) -> BreathingTerminal(Modifier.testTag("session-mark-jobs"))
        session.hasBackgroundProcess(watching) -> Icon(painterResource(R.drawable.ic_terminal), null, Modifier.size(14.dp).testTag("session-mark-services"), tint = muted)
        session.displayRunState == RunState.FAILED && !session.retryPending(Instant.now()) -> {
            // "Disconnected" is read out of the error's words only from a server too old to send failureReason (web
            // sessionFailedOffline); with it, the failure's class says what happened.
            val offline = session.failureReason == null && session.error.orEmpty().lowercase().contains("offline")
            if (!offline) {
                // The dot's colour is the failure class's tone (docs/mocks/session-failure-cards); an older server's is red.
                val dot = when (SessionFailureCopy.markOf((session.failureReason?.get("class") as? JsonPrimitive)?.contentOrNull)?.tone) {
                    SessionFailureCopy.Tone.AMBER -> LocalOrbitColors.current.needsYou
                    SessionFailureCopy.Tone.GREY -> muted
                    else -> MaterialTheme.colorScheme.error
                }
                Box(Modifier.size(7.dp).background(dot, CircleShape).testTag("session-mark-failed"))
            }
        }
    }
}

/** The spinner in a row's trailing slot, in the quiet tone: its row's value says what it means, and it says nothing itself. */
@Composable
internal fun RowSpinner(modifier: Modifier = Modifier) {
    CircularProgressIndicator(modifier.size(14.dp).clearAndSetSemantics {}, color = MaterialTheme.colorScheme.onSurfaceVariant, strokeWidth = 1.5.dp)
}

/** A folder's row (iOS `SessionFolderRowView`): its name, what the sessions it holds would have said — how many wait on you, else a
 * blue dot on the icon while one runs or has a background job in flight, by the drawer's rule, or while a project's landing is at work
 * in it ([landing]) — and a chevron. No count: a folder shows
 * that it is doing something, not how much is in it (owner 2026-11-30; board docs/mocks/ios-folder-row-trailing). A tap opens it and a
 * long press is its menu. */
@Composable
internal fun FolderRow(folder: Folder, sessions: List<DirectorySession>, count: Int, runnerOffline: Boolean, watching: Map<String, WatchSessionSummary>,
    landing: Boolean, onOpen: () -> Unit, onOptions: () -> Unit) {
    val waiting = sessions.filter { it.countsAsNeedsYou() }
    val running = if (runnerOffline) emptyList() else sessions.filter { it.isRunning() || it.isRunningJob(watching[watchKey(it.id)]) }
    val picked = (waiting.takeIf { it.isNotEmpty() } ?: running.takeIf { it.isNotEmpty() } ?: sessions)
        .maxByOrNull { it.listedAt ?: it.lastTurnAt ?: it.createdAt ?: "" }
    FolderRow(folder.id, folder.name, FolderRowSummary(
        count = count,
        needsYou = waiting.size,
        running = running.isNotEmpty() || (landing && !runnerOffline),
        previewTitle = picked?.name,
        previewTimestamp = if (waiting.isNotEmpty()) null else picked?.let { it.listedAt ?: it.lastTurnAt ?: it.createdAt },
        previewNeedsYou = waiting.isNotEmpty(),
        heldByFullRunner = if (runnerOffline || running.isNotEmpty()) 0
            else sessions.count { it.effectiveRunState == RunState.QUEUED && it.queuedReason == "runner_at_capacity" },
        queued = !runnerOffline && sessions.any { it.isQueuedTurn() },
    ), onOpen, onOptions, isPinned = folder.isPinned)
}

/** iOS's accent (src/ios AccentColor.colorset) and the grey its `.secondary` clock reads as, in light and dark alike. */
private val IOS_ACCENT = Color(0xFF2E6BFF)
private val IOS_SECONDARY = Color(0xFF8E8E93)

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun FolderRow(id: String, name: String, summary: FolderRowSummary, onOpen: () -> Unit, onOptions: (() -> Unit)? = null, isPinned: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val (count, waiting, running, previewTitle, previewTimestamp, previewNeedsYou, held, queued) = summary
    // The grey clock in the running dot's corner while nothing runs (iOS `SessionFolderRowView`, board queue-on-folder-and-workspace ③).
    val clock = !running && (held > 0 || queued)
    val clockWords = if (!clock) "" else ". " + (if (held > 0) SessionListCopy.heldByFullRunner(held, l10n) else SessionLineCopy.queued(l10n))
    val statusWords = when {
        waiting > 0 -> "${DrawerCopy.waitingForYou(waiting, l10n)}. ${SessionListCopy.folderSessions(count, l10n)}$clockWords"
        running -> SessionListCopy.FOLDER_RUNNING(l10n)
        else -> SessionListCopy.folderSessions(count, l10n) + clockWords
    }
    val words = if (isPinned) "${l10n.t(Sessions.listSectionPinned)}. $statusWords" else statusWords
    val openFolder = if (onOptions == null) Modifier.clickable(role = Role.Button, onClick = onOpen)
        else Modifier.combinedClickable(role = Role.Button, onLongClickLabel = l10n.t(Sessions.listOptionsFor, mapOf("name" to name)),
            onLongClick = onOptions, onClick = onOpen)
    // iOS's Files-style folder: a top-to-bottom gradient, amber while it waits on you, grey while empty, else blue down to iOS's
    // accent (AccentColor.colorset, one value in light and dark), which the running dot wears too.
    val folderFill = Brush.verticalGradient(when {
        waiting > 0 -> listOf(Color(0xFFFFB340), Color(0xFFF59E0A))
        count == 0 -> listOf(Color(0xFFADADB3), Color(0xFF8F8F94))
        else -> listOf(Color(0xFF3DA1FF), IOS_ACCENT)
    })
    Row(Modifier.fillMaxWidth().heightIn(min = 68.dp)
        .then(openFolder).semantics { stateDescription = words }.testTag("folder-row:$id")
        .padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(13.dp)) {
        Box(Modifier.size(30.dp, 26.dp), contentAlignment = Alignment.Center) {
            // The vector's folder spans 20 × 16.2 of its 24 units: at 36dp it is iOS's 30 × 24.3 glyph, centred in its 30 × 26 frame.
            Icon(painterResource(R.drawable.ic_folder_filled), null,
                Modifier.requiredSize(36.dp).graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                    .drawWithContent { drawContent(); drawRect(folderFill, blendMode = BlendMode.SrcIn) }
                    .testTag("folder-icon"))
            if (isPinned) {
                Box(Modifier.align(Alignment.TopEnd).size(14.dp).background(SwipePalette.indigo(), CircleShape),
                    contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_pin_filled), null, Modifier.size(8.dp), tint = Color.White)
                }
            }
            if (running && waiting == 0) {
                // iOS offsets the 10pt dot itself 3pt past the frame's corner, its 14pt ring centred on it.
                Box(Modifier.align(Alignment.BottomEnd).offset(5.dp, 5.dp).size(14.dp).background(MaterialTheme.colorScheme.surface, CircleShape),
                    contentAlignment = Alignment.Center) {
                    Box(Modifier.size(10.dp).background(IOS_ACCENT, CircleShape).testTag("folder-running-dot"))
                }
            } else if (clock) {
                Box(Modifier.align(Alignment.BottomEnd).offset(2.dp, 2.dp).size(14.dp).background(MaterialTheme.colorScheme.surface, CircleShape),
                    contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_folder_clock), null, Modifier.size(14.dp).testTag("folder-waiting-clock"), tint = IOS_SECONDARY)
                }
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            if (previewTitle != null) {
                if (previewNeedsYou) {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(l10n.t(Common.needsYou), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, color = SwipePalette.orange())
                        Text("·", style = MaterialTheme.typography.bodySmall, color = muted.copy(alpha = 0.6f))
                        Text(previewTitle, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodySmall, color = muted)
                    }
                } else {
                    val time = previewTimestamp?.let { WikiDate.relative(it, Instant.now()) }
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(previewTitle, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodySmall, color = muted)
                        if (time != null) {
                            Text("·", style = MaterialTheme.typography.bodySmall, color = muted.copy(alpha = 0.6f))
                            Text(time, style = MaterialTheme.typography.bodySmall, color = muted)
                        }
                    }
                }
            } else {
                Text(l10n.t(Sessions.listNoSessions), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = muted)
            }
        }
        if (waiting > 0) NeedsYouCount(waiting)
        Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp), tint = muted.copy(alpha = 0.6f))
    }
}

/** A section title of the list (iOS's plain list header), over the list's own surface: a pinned one hides the row sliding under it
 * rather than reading through it (`sectionHeaderBand`). */
@Composable
internal fun ListHeading(title: String) {
    Box(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface)) { HeadingText(title, Modifier.padding(HEADING_PADDING)) }
}

@Composable
private fun HeadingText(title: String, modifier: Modifier = Modifier) {
    Text(title, modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

private val HEADING_PADDING = PaddingValues(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 6.dp)

/** A folding section's title (Pinned, Needs you), the whole band being the button: a chevron down while its rows show and right once folded
 * away. [shows] and [hides] are what a tap does, read out as its action. */
@Composable
internal fun FoldHeading(title: String, collapsed: Boolean, shows: String, hides: String, tag: String, toggle: () -> Unit) {
    val turn by animateFloatAsState(if (collapsed) 0f else 90f, label = tag)
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface)
        .clickable(role = Role.Button, onClickLabel = if (collapsed) shows else hides, onClick = toggle)
        .testTag(tag).padding(HEADING_PADDING), verticalAlignment = Alignment.CenterVertically) {
        HeadingText(title, Modifier.weight(1f))
        Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp).rotate(turn), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** A tag's section title (iOS `tagSectionHeader`): its colour and its name; "Untagged" when it has none. */
@Composable
internal fun TagHeading(tag: Tag?) {
    if (tag == null) return ListHeading(SessionListCopy.UNTAGGED(LocalOrbitL10n.current))
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(HEADING_PADDING),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(8.dp).background(tagColor(tag.color), CircleShape))
        HeadingText(tag.name)
    }
}

/** A tag's stored colour (OrbitKit `TagChipColor`): six hex digits, or grey. */
internal fun tagColor(hex: String?): Color =
    hex?.removePrefix("#")?.takeIf { it.length == 6 }?.toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: Color.Gray

/** Whether a section is folded to its heading, stored under [key] ("pinnedCollapsed", "needsYouCollapsed"): this phone's, across workspaces
 * and launches (iOS `sessionList.pinnedCollapsed` / `sessionList.needsYouCollapsed`). */
@Composable
internal fun rememberSectionCollapsed(key: String): MutableState<Boolean> {
    val context = LocalContext.current
    val preferences = remember { context.getSharedPreferences("orbit.sessionList", Context.MODE_PRIVATE) }
    val state = remember { mutableStateOf(preferences.getBoolean(key, false)) }
    LaunchedEffect(state.value) { preferences.edit { putBoolean(key, state.value) } }
    return state
}

/** The field at the foot of the list, in a thumb's reach (iOS's bottom toolbar). It searches the server, so its hits take the list's place. */
@Composable
internal fun BottomSearchField(query: String, onQuery: (String) -> Unit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 26.dp, bottom = 10.dp).height(50.dp), shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh, border = BorderStroke(0.5.dp, muted.copy(alpha = 0.25f)), shadowElevation = 6.dp) {
        Row(Modifier.fillMaxSize().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(painterResource(R.drawable.ic_search), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurface)
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) Text(SessionListCopy.SEARCH(l10n), style = MaterialTheme.typography.bodyLarge, color = muted, maxLines = 1, modifier = Modifier.clearAndSetSemantics {})
                BasicTextField(query, onQuery, Modifier.fillMaxWidth().testTag("session-search").semantics { contentDescription = SessionListCopy.SEARCH(l10n) },
                    singleLine = true, textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary))
            }
            if (query.isNotEmpty()) IconButton({ onQuery("") }, Modifier.size(28.dp)) { Icon(painterResource(R.drawable.ic_clear), l10n.t(Common.clear)) }
        }
    }
}

/** iOS `BottomSearchReveal`: out of the way while the list is read downward, back on the way up, at the top and at the end. Its own
 * composable, so that a scroll recomposes the field and not the list. */
@Composable
internal fun BottomSearch(list: LazyListState, query: String, onQuery: (String) -> Unit) {
    val reveal by remember(list) { derivedStateOf { !list.canScrollBackward || !list.canScrollForward || list.lastScrolledBackward } }
    AnimatedVisibility(reveal || query.isNotEmpty(), enter = slideInVertically { it } + fadeIn(), exit = slideOutVertically { it } + fadeOut()) {
        val surface = MaterialTheme.colorScheme.surface
        Box(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to surface.copy(alpha = 0f), 0.45f to surface.copy(alpha = 0.92f), 1f to surface))) {
            BottomSearchField(query, onQuery)
        }
    }
}

/** A folder page's own end of [SessionOptionsMenu] (iOS `SessionFolderPage.folderMenu`, docs/mocks/ios-folder-page-scope option A):
 * Rename… and Delete Folder… where the list has New Folder… and Settings. */
internal class FolderMenu(
    val onRename: () -> Unit,
    val onDelete: () -> Unit,
    val isPinned: Boolean = false,
    val onTogglePin: (() -> Unit)? = null,
)

/** iOS `sessionOptionsMenu`, the bar's ≡ on a phone: the scope, the tag filter and grouping when the account has tags, a new folder (not
 * in Trash, where no folder row is drawn) and the workspace's settings. The filled glyph keeps an active tag filter, or a view other
 * than Open, in sight. On a folder's page ([folder]) Trash says it leaves the folder, and the folder's own actions end the menu. */
@Composable
internal fun SessionOptionsMenu(view: SessionView, tags: List<Tag>, tag: String?, byTag: Boolean,
    onView: (SessionView) -> Unit, onTag: (String?) -> Unit, onByTag: (Boolean) -> Unit, onNewFolder: () -> Unit, onSettings: () -> Unit,
    folder: FolderMenu? = null) {
    val l10n = LocalOrbitL10n.current
    var open by remember { mutableStateOf(false) }
    var choosingTag by remember { mutableStateOf(false) }
    val label = if (folder == null) SessionListCopy.scope(view, l10n) else SessionListCopy.folderMenu(view, l10n)
    Box {
        IconButton(onClick = { open = true; choosingTag = false }) {
            Icon(painterResource(if (tag == null && view == SessionView.OPEN) R.drawable.ic_filter else R.drawable.ic_filter_on), label)
        }
        OrbitDropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            modifier = Modifier.widthIn(min = 250.dp, max = 280.dp).testTag("session-options-menu"),
            offset = DpOffset((-8).dp, 6.dp),
        ) {
            @Composable fun Choice(label: String, on: Boolean, note: String? = null, press: () -> Unit) = OrbitMenuItem(
                label = label,
                icon = if (on) R.drawable.ic_check else null,
                leadingSlot = true,
                note = note,
                selected = on,
                iconTint = MaterialTheme.colorScheme.onSurface,
                onClick = { press(); open = false },
            )
            if (choosingTag) {
                Choice(SessionListCopy.ALL_TAGS(l10n), tag == null) { onTag(null) }
                // Choosing the active tag again clears it, as All does.
                tags.forEach { t -> Choice(t.name, ObjectId.same(tag, t.id)) { onTag(t.id.takeUnless { ObjectId.same(tag, it) }) } }
            } else {
                SessionView.entries.forEach { option ->
                    val note = if (folder != null && option == SessionView.TRASH) SessionListCopy.FOLDER_TRASH_LEAVES(l10n) else null
                    Choice(option.localizedLabel(l10n), view == option, note = note) { onView(option) }
                }
                OrbitMenuDivider()
                if (tags.isNotEmpty()) {
                    val active = tags.firstOrNull { ObjectId.same(tag, it.id) }
                    OrbitMenuItem(
                        label = SessionListCopy.FILTER_BY_TAG(l10n),
                        icon = R.drawable.ic_tag,
                        note = active?.name,
                        trailing = { Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp), tint = orbitMenuIconTint()) },
                        onClick = { choosingTag = true },
                    )
                    Choice(SessionListCopy.GROUP_BY_TAG(l10n), byTag) { onByTag(!byTag) }
                    OrbitMenuDivider()
                }
                if (folder != null) {
                    folder.onTogglePin?.let { toggle ->
                        OrbitMenuItem(
                            if (folder.isPinned) SessionSwipeCopy.UNPIN(l10n) else SessionSwipeCopy.PIN(l10n),
                            icon = if (folder.isPinned) R.drawable.ic_pin_slash else R.drawable.ic_pin,
                            onClick = { toggle(); open = false },
                        )
                    }
                    OrbitMenuItem(SessionListCopy.FOLDER_RENAME(l10n), icon = R.drawable.ic_edit, onClick = { folder.onRename(); open = false })
                    OrbitMenuItem(SessionListCopy.FOLDER_DELETE(l10n), icon = R.drawable.ic_trash, danger = true, onClick = { folder.onDelete(); open = false })
                } else {
                    if (view != SessionView.TRASH) {
                        OrbitMenuItem(SessionListCopy.NEW_FOLDER(l10n), icon = R.drawable.ic_folder_plus, onClick = { onNewFolder(); open = false })
                    }
                    OrbitMenuItem(SessionListCopy.SETTINGS(l10n), icon = R.drawable.ic_settings, onClick = { onSettings(); open = false })
                }
            }
        }
    }
}

/**
 * The Completed or Trash list a page is showing. Not the directory's: Open is the app's list, and an owner's Completed is 18 MB. It is
 * the account's list, as iOS reads it (`AgentsModel.loadSessions`), because a project's row is worded by a coordinator that may be
 * filed in another workspace. iOS reads it again every 4 s; here it is read when the scope is chosen, on a pull and behind a change
 * this phone asked for ([show]'s `asks`), and held meanwhile, so a session opened over the list comes back to its rows.
 * In a team it is also what the team shares, in Open as in Completed ([WorkScope.TEAM]).
 */
@Stable
internal class SessionScopeList(private val api: DirectoryApi) {
    private class Read(val view: SessionView, val scope: WorkScope, val asks: Long, val rows: List<DirectorySession>)
    private var held by mutableStateOf<Read?>(null)
    private var failed by mutableStateOf<Triple<SessionView, WorkScope, Exception>?>(null)
    // A pull may overlap a poll. Keep their snapshots in read order.
    private val readLock = Mutex()

    fun rows(view: SessionView, scope: WorkScope = WorkScope.MINE): List<DirectorySession>? = held?.takeIf { it.view == view && it.scope == scope }?.rows
    fun error(view: SessionView, scope: WorkScope = WorkScope.MINE, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = failed?.takeIf { it.first == view && it.second == scope }?.third?.let { directoryError(it, l10n) }
    /** Whether a row of the list being held has this id, as the row spells it. */
    fun holds(id: String): Boolean = held?.rows?.any { it.id == id } == true
    fun clear() { held = null; failed = null }

    /** Reads the list unless [view]'s is held from a read that saw [asks]. */
    suspend fun show(view: SessionView, asks: Long, scope: WorkScope = WorkScope.MINE) {
        val current = held
        if (current == null || current.view != view || current.scope != scope || current.asks != asks) read(view, asks, scope)
    }

    suspend fun read(view: SessionView, asks: Long, scope: WorkScope = WorkScope.MINE) = readLock.withLock {
        failed = null
        try {
            val rows = withContext(Dispatchers.Default) { api.sessions(listOf("view" to view.query) + scope.query) }
            held = Read(view, scope, asks, rows)
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { failed = Triple(view, scope, failure) }
    }
}

/** iOS `unreachableRow`: heads the drawer's workspaces while the list can't be read, so an empty rail reads as that and not as
 * having none; rows kept from an earlier read stay below it. The list itself says nothing. */
@Composable
internal fun DrawerUnreachableRow(data: DirectoryData, retry: () -> Unit) {
    if (data.error == null && !data.offline) return
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("drawer-unreachable"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(painterResource(R.drawable.ic_wifi_exclamation), null, Modifier.size(24.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.weight(1f)) {
            Text(SessionListCopy.UNREACHABLE(l10n), style = MaterialTheme.typography.bodyLarge)
            Text(SessionListCopy.UNREACHABLE_DETAIL(l10n), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (data.refreshing) RowSpinner() else TextButton(onClick = retry) { Text(SessionListCopy.RETRY(l10n)) }
    }
}

/** The workspace name over the session list, with the Open list's freshness line under it while the rows may still be the previous
 * run's (iOS `WorkspaceTitle`, docs/mocks/ios-launch-updating). Completed / Trash say so under the name instead. */
@Composable
internal fun WorkspaceTitle(
    name: String,
    status: OpenListFreshness.Status? = null,
    scope: SessionView = SessionView.OPEN,
    empty: Boolean = false,
    onRetry: () -> Unit = {},
) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
        val line: Any? = status ?: scope.takeIf { it != SessionView.OPEN }
        AnimatedContent(
            targetState = line,
            transitionSpec = { fadeIn(tween(200)) togetherWith fadeOut(tween(200)) },
            label = "workspace-title-status",
        ) { shown ->
            when (shown) {
                OpenListFreshness.Status.UPDATING, OpenListFreshness.Status.CONNECTING -> {
                    val label = if (shown == OpenListFreshness.Status.CONNECTING) SessionListCopy.CONNECTING(l10n)
                    else if (empty) SessionListCopy.LOADING_SESSIONS(l10n) else SessionListCopy.UPDATING(l10n)
                    Row(
                        Modifier.testTag("open-list-status").semantics(mergeDescendants = true) {},
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        CircularProgressIndicator(
                            Modifier.size(11.dp).clearAndSetSemantics {},
                            color = muted,
                            trackColor = muted.copy(alpha = 0.22f),
                            strokeWidth = 1.5.dp,
                        )
                        Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall, color = muted)
                    }
                }
                OpenListFreshness.Status.OFFLINE -> {
                    val amber = LocalOrbitColors.current.needsYou
                    Row(
                        Modifier.testTag("open-list-status")
                            .clickable(role = Role.Button, onClickLabel = SessionListCopy.OFFLINE_HINT(l10n), onClick = onRetry)
                            .semantics(mergeDescendants = true) { contentDescription = SessionListCopy.OFFLINE_LABEL(l10n) },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Box(Modifier.size(6.dp).background(amber, CircleShape))
                        Text(SessionListCopy.OFFLINE_RETRY(l10n), maxLines = 1, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.labelSmall, color = amber)
                    }
                }
                is SessionView -> Text(
                    shown.localizedLabel(l10n),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = muted,
                    modifier = Modifier.testTag("page-bar-subtitle"),
                )
                else -> Unit
            }
        }
    }
}

private val PLACEHOLDER_WIDTHS = listOf(
    0.72f to 0.46f, 0.60f to 0.52f, 0.80f to 0.38f,
    0.55f to 0.60f, 0.68f to 0.42f, 0.76f to 0.50f,
)

/** Grey rows standing in for a session list that has never been read on this phone (iOS `SessionListPlaceholder`,
 * docs/mocks/ios-launch-updating board 02 ④), in place of a blank page with a centred "Loading…" or spinner. */
@Composable
internal fun SessionListPlaceholder(modifier: Modifier = Modifier) {
    val fill = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.14f)
    Column(modifier.fillMaxWidth().testTag("session-list-placeholder").clearAndSetSemantics {}) {
        PLACEHOLDER_WIDTHS.forEach { (top, bottom) ->
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.fillMaxWidth(top).height(12.dp).background(fill, CircleShape))
                Box(Modifier.fillMaxWidth(bottom).height(10.dp).background(fill, CircleShape))
            }
            RowDivider()
        }
    }
}

/** iOS `ContentUnavailableView`: a muted glyph over the list's empty or loading title. */
@Composable
internal fun SessionListEmptyState(icon: Int, title: String, modifier: Modifier = Modifier) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        modifier.padding(horizontal = 24.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(painterResource(icon), null, Modifier.size(44.dp), tint = muted.copy(alpha = 0.7f))
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
    }
}
