package io.orbitd.android.reader

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.cards.PromotionReceiptSheet
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.landing.ProjectLandingCandidate
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.directory.DirectorySession
import io.orbitd.android.directory.LandingsWindow
import io.orbitd.android.directory.LandingsWindowCard
import io.orbitd.android.directory.LandingsWindowRow
import io.orbitd.android.directory.LandingsWindowTone
import io.orbitd.android.directory.ProjectMergeModel
import io.orbitd.android.directory.ProjectMergeReviewSheet
import io.orbitd.android.directory.SessionLandingSummary
import io.orbitd.android.directory.SessionLandingsCopy
import io.orbitd.android.directory.SessionProjectCopy
import io.orbitd.android.directory.SessionProjectLandings
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.navigation.Origin
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.projects.ProjectTime
import io.orbitd.android.projects.failureReason
import io.orbitd.android.realtime.PagePoll
import io.orbitd.android.realtime.PagePolls
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.wiki.PageBar
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import io.orbitd.android.ui.OrbitDropdownMenu

// A project's Landings window (owner 2026-10-27, docs/mocks/landings-one-window; contract §2.9 LS6 and §3.6, revision 28; web
// `ProjectLandingsWindow.tsx`): every landing the project has had, read like a conversation — the settled ones by day, oldest at the
// top, and the ones still in hand under `Now` at the bottom, where the window opens. A landing session id opens this window on its
// landing: scrolled to, opened and outlined for a moment. Since owner 2026-11-02 (docs/mocks/landings-chat-bubbles, option C) it is
// drawn as a chat: each settled landing a message bubble from Orbit, in groups Orbit sent close together; the days centred chips.
// Polished 2026-11-10 (docs/mocks/landings-ui-polish): no avatars — every message here is Orbit's — a merge into main is one centred
// event line, the bar's second line is the project's name, and the footer is one plain read-only line on the bottom edge.

/** How long a landing the window was opened on stays outlined (board 03 f). */
private const val FOCUS_OUTLINE_MS = 1_500L
/** How often the two lists are read again while the window shows a landing in hand (the web's 15 s), and the merges into main (its
 *  60 s); with none in hand, as the account stream says (PagePoll). */
private const val LISTS_READ_MS = 15_000L
private const val MERGES_READ_MS = 60_000L

/** What the window holds between reads — all of it the window's own, so a card or a row scrolled away keeps its read and its place. */
@Stable
internal class LandingsWindowState(focus: JsonObject?) {
    /** The project's LANDING rows, from both lists (`includeLanding=1`). */
    var rows by mutableStateOf<List<DirectorySession>>(emptyList())
    /** Its merges into main (`promotions/merged`). */
    var merged by mutableStateOf<List<JsonObject>>(emptyList())
    /** Agent-First Landing candidates (`GET /projects/:id/landings`). */
    var candidates by mutableStateOf<List<ProjectLandingCandidate>>(emptyList())
    /** Both lists have answered once; the last read of them failed. */
    var listed by mutableStateOf(false)
    var listFailed by mutableStateOf(false)
    /** The merges into main have been read once, answered or not: the window is placed only after, so their rows never arrive
     *  above the place it stood on. */
    var mergesRead by mutableStateOf(false)
    var projectTitle by mutableStateOf<String?>(null)
    var coordinator by mutableStateOf<JsonObject?>(null)
    /** The detail of the landing the window was opened on, and whether reading it failed. */
    var focus by mutableStateOf(focus)
    var focusFailed by mutableStateOf(false)
    /** Each card's read, polled on §2.7a's cadence; each settled row's, read once when it is opened or long-pressed. */
    val cards = mutableStateMapOf<String, LandingSessionRead>()
    val records = mutableStateMapOf<String, LandingSessionRead>()
    /** The entries open in place, the one outlined for a moment, and the one whose menu is up. */
    val expanded = mutableStateListOf<String>()
    var outlined by mutableStateOf<String?>(null)
    var placed by mutableStateOf(false)
    var menu by mutableStateOf<String?>(null)

    /** The coordinator conversation that decides the project's landings, when it has a live one to open. */
    val coordinatorId: String? get() = coordinator?.obj("coordination")?.obj("session")?.text("id")?.takeIf { it.isNotEmpty() }
}

/** One item of the window's list: a day's chip, a settled landing, `Now`'s chip or a landing in hand, or the note a window says before
 *  its lists have answered. [landingId] is the landing an item is, for the focus to find. A landing is one message of its group: the
 *  [first] has no gap above it, and a settled group's [last] keeps the room before the next group. */
private sealed interface WindowItem {
    val key: String
    val landingId: String? get() = null

    data class Note(val failed: Boolean) : WindowItem { override val key get() = "note" }
    data class Day(val title: String, val now: Boolean = false) : WindowItem { override val key get() = if (now) "now" else "day:$title" }
    data class Settled(val row: LandingsWindowRow, val first: Boolean, val last: Boolean) : WindowItem {
        override val key get() = "row:${row.key}"
        override val landingId get() = row.id
    }
    data class InHand(val card: LandingsWindowCard, val first: Boolean) : WindowItem {
        override val key get() = "card:${card.sessionId}"
        override val landingId get() = card.sessionId
    }
}

private fun windowItems(window: LandingsWindow, listed: Boolean, listFailed: Boolean): List<WindowItem> = buildList {
    if (!listed) add(WindowItem.Note(listFailed))
    window.days.forEach { day ->
        add(WindowItem.Day(day.title))
        SessionProjectLandings.groups(day.rows).forEach { group ->
            group.forEachIndexed { index, row -> add(WindowItem.Settled(row, first = index == 0, last = index == group.lastIndex)) }
        }
    }
    // What is still in hand is Orbit's last message: one group, under `Now`.
    if (window.now.isNotEmpty()) {
        add(WindowItem.Day(SessionLandingsCopy.now, now = true))
        window.now.forEachIndexed { index, card -> add(WindowItem.InHand(card, first = index == 0)) }
    }
}

/**
 * A project's Landings window: the old landing session page's shell — `Landings` over the project's name, a ⋯ with the coordinator
 * and the project, the read-only footer and no composer (LS6) — over every landing the project has had. Each landing carries what that
 * page drew: a card still in hand is its status card, polled on §2.7a's cadence (the one part of the window that polls a landing); a
 * settled row opens in place to its record, read once and never polled; a merge into main opens to its receipt first. The doors the
 * page's ⋯ held are each landing's own: a long-press on it.
 *
 * Nothing here is a new read: the two the project's sessions page already makes (its LANDING rows, open and completed, and its merges
 * into main), the coordinator's status, and each landing's own view when it is drawn as a card or opened. [focusId] is the landing the
 * window was opened on, and [focusDetail] its detail when the opener has read it already.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ProjectLandingsWindow(app: OrbitApplication, handle: SessionHandle, route: OrbitRoute, api: DirectoryApi, projectId: String,
    focusId: String?, open: (OrbitRoute) -> Unit, focusDetail: JsonObject? = null) {
    val projects = remember(handle) { ProjectApi(app.session, handle) { app.canWrite(handle) } }
    val state = remember(handle, projectId, focusId) { LandingsWindowState(focusDetail) }
    val scope = rememberCoroutineScope()
    val zone = remember { ZoneId.systemDefault() }
    val list = rememberLazyListState()
    var now by remember { mutableStateOf(Instant.now()) }
    var barMenu by remember { mutableStateOf(false) }
    // A round still in hand opens its candidate's review; a merged one its receipt.
    var review by remember(projectId) { mutableStateOf<String?>(null) }
    var receipt by remember(projectId) { mutableStateOf<JsonObject?>(null) }
    val merge = remember(handle, projectId) { ProjectMergeModel(projects, projectId) }
    val reading = remember(state) { mutableSetOf<String>() }

    suspend fun <T> attempt(read: suspend () -> T): T? =
        try { read() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
    suspend fun readLists() {
        suspend fun read(view: String) = api.read(listOf("sessions"), ListSerializer(DirectorySession.serializer()),
            listOf("view" to view, "projectId" to projectId, "includeLanding" to "1"))
        try {
            val (openRows, completedRows) = coroutineScope {
                val openRead = async { read("open") }; val completedRead = async { read("completed") }
                openRead.await() to completedRead.await()
            }
            // A landing that moved from Open to Completed between the two reads is the Completed read's.
            state.rows = (completedRows + openRows).filter { row ->
                row.isLanding && row.landing != null && row.projectMembership?.projectId?.let { ObjectId.same(it, projectId) } != false
            }.distinctBy { ObjectId.canonical(it.id) ?: it.id }
            (openRows + completedRows).firstNotNullOfOrNull { it.projectMembership?.projectTitle?.takeIf(String::isNotEmpty) }
                ?.let { state.projectTitle = it }
            state.listed = true; state.listFailed = false
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { state.listFailed = true }
        attempt { projects.coordinator(projectId) }?.let { state.coordinator = it }
        if (state.projectTitle == null) attempt { projects.document(projectId) }?.text("title")?.takeIf { it.isNotEmpty() }?.let { state.projectTitle = it }
    }
    suspend fun readMerged() {
        attempt { projects.mergedPromotions(projectId) }?.let { state.merged = it }
        attempt { projects.landings(projectId) }?.let { state.candidates = it.candidates }
        state.mergesRead = true
    }
    /** A card whose read says it settled moves into its day: the lists and the merges are read again at once. */
    fun settled() { scope.launch { coroutineScope { launch { readLists() }; launch { readMerged() } } } }
    /** Whether a landing is in hand, as the window's state says when a poll asks: a row not settled, or a card whose own read says so
     * (the landing the window was opened on may be no row yet). */
    fun inHand() = state.rows.any { row -> row.landing?.let { (it.state ?: if (it.settledAt != null) "SETTLED" else "IN_FLIGHT") != "SETTLED" } == true } ||
        state.cards.values.any { it.view != null && it.view.settledAt == null } ||
        state.candidates.any { !it.isTerminal }

    LaunchedEffect(state) {
        if (focusId != null && state.focus == null) launch {
            val detail = attempt { api.objectRead(listOf("sessions", focusId)) }
            if (detail != null) state.focus = detail else state.focusFailed = true
        }
        launch { while (true) { delay(1_000); now = Instant.now() } }
    }
    // The lists and the merges into main. A landing publishes no event (§2.9 LS6): while one is in hand they keep their cadence, 15 s and
    // 60 s; with none they follow the account stream as every page does (docs/list-freshness-design.md R6). Neither reads while the
    // Activity is stopped.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, state, inFlightMs = { if (inHand()) LISTS_READ_MS else null }) { readLists() }
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, state, inFlightMs = { if (inHand()) MERGES_READ_MS else null }) { readMerged() }

    // The landing the window was opened on, when no list carries it: a landing whose row is not inserted yet (LS1's pre-generated id),
    // its subject read off its own view — or, when this device cannot read that view, the job an integration read last described,
    // drawn frozen as a card.
    val focusRow: DirectorySession? = focusId?.takeIf { id -> state.rows.none { ObjectId.same(it.id, id) } }?.let { id ->
        val card = state.cards[id]
        val view = card?.view ?: state.focus?.let(LandingSessionModel::view)
        if (view != null) {
            if (view.projectId.isNotEmpty() && !ObjectId.same(view.projectId, projectId)) null
            else DirectorySession(id, title = card?.rowTitle ?: state.focus?.text("title")
                ?: LandingSessionModel.headerTitle(view, null, card?.taskTitle), createdAt = view.openedAt, sessionKind = "LANDING",
                landing = SessionLandingSummary(view.subject, if (view.settledAt != null) "SETTLED" else "IN_FLIGHT", view.settledAs, view.settledAt))
        } else if (state.focusFailed) app.landingJobs.snapshot(handle, id)?.let { kept ->
            DirectorySession(id, title = kept.job.text("taskTitle")?.let { "${LandingSessionCopy.LAND} · $it" }, createdAt = kept.job.text("startedAt"),
                sessionKind = "LANDING", landing = SessionLandingSummary(if (kept.job.text("taskId").isNullOrEmpty()) "PROMOTION" else "TASK", "IN_FLIGHT"))
        } else null
    }
    val rows = state.rows + listOfNotNull(focusRow)
    // The day sections move with the calendar, not the second: the window is read again each minute, the cards' clocks every second.
    val minute = now.epochSecond / 60
    val window = remember(rows, state.merged, minute) { SessionProjectLandings.window(rows, state.merged, now, zone) }
    val entries = windowItems(window, state.listed, state.listFailed)

    // Each card polls its own view on the landing page's cadence (RUNNING 4 s, QUEUED 15 s, nothing once settled), while the Activity is
    // started: a stopped one reads nothing, and one started again reads each card at once.
    val cardIds = window.now.map { it.sessionId }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(cardIds, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            for (id in cardIds) launch {
                while (true) {
                    LandingSessionReads.read(api, projects, id, state.cards[id] ?: LandingSessionRead(), app.landingJobs, handle) { read ->
                        // A read carries the card as it was when it left: one that left before a press, or while one was out, must neither
                        // let the doors up under it nor hold them down after it.
                        state.cards[id] = read.copy(acting = state.cards[id]?.acting ?: false)
                    }
                    val view = state.cards[id]?.view
                    if (view?.settledAt != null) { settled(); break }
                    delay(LandingSessionModel.nextReadMs(view) ?: break)
                }
            }
        }
    }

    /** A settled landing's record: read once — or already read, as a card, or as the landing the window was opened on. */
    fun recordOf(id: String): LandingSessionRead? = state.records[id] ?: state.cards[id]?.takeIf { it.view != null }
        ?: state.focus?.takeIf { focusId != null && ObjectId.same(id, focusId) }?.let { detail ->
            LandingSessionModel.view(detail)?.let { LandingSessionRead(view = it, rowTitle = detail.text("title")) }
        }
    fun readRecord(id: String) {
        if (recordOf(id)?.view != null || !reading.add(id)) return
        scope.launch {
            try {
                val detail = attempt { api.objectRead(listOf("sessions", id)) }
                state.records[id] = if (detail != null) LandingSessionRead(view = LandingSessionModel.view(detail), rowTitle = detail.text("title"),
                    updatedAt = Instant.now()) else LandingSessionRead(failed = true)
            } finally { reading.remove(id) }
        }
    }
    fun toggle(id: String) { if (id in state.expanded) state.expanded.remove(id) else state.expanded.add(id) }

    // Placed once, after the lists, the merges into main and the cards have answered — and the landing it was opened on, its record —
    // so everything above and below the place it stands is drawn at its height: at the bottom like a conversation, or on that landing:
    // opened first, then scrolled to, so what opening adds is under it and not over it, and outlined for a moment.
    val cardsRead = cardIds.all { id -> state.cards[id]?.let { it.view != null || it.failed } == true }
    val focusRead = focusId == null || state.focus != null || state.focusFailed
    val placeable = (state.listed || state.listFailed) && state.mergesRead && cardsRead && focusRead
    LaunchedEffect(placeable, entries) {
        if (state.placed || !placeable) return@LaunchedEffect
        if (focusId != null) {
            val index = entries.indexOfFirst { item -> item.landingId?.let { ObjectId.same(it, focusId) } == true }
            if (index < 0) return@LaunchedEffect
            val id = entries[index].landingId!!
            state.placed = true
            if (id !in state.expanded) state.expanded.add(id)
            list.scrollToItem(index)
            state.outlined = id
        } else if (entries.isNotEmpty()) {
            state.placed = true
            list.scrollToItem(entries.lastIndex)
        }
    }
    LaunchedEffect(state.outlined) { if (state.outlined != null) { delay(FOCUS_OUTLINE_MS); state.outlined = null } }

    /** A door on a card in hand (design §3, LS6): the press reads the card's live state, never a composition's snapshot, and the doors
     *  stay down until the card has read the press back — pressed before then, a door goes out over the claim this press has just moved
     *  on, and the server refuses it (A15 F-22's kind). A refusal comes back in the server's own words. */
    fun press(id: String, action: LandingMenuAction) {
        val landing = state.cards[id]?.view ?: return
        val attempt = landing.currentAttempt
        scope.launch {
            if (state.cards[id]?.acting == true) return@launch
            state.cards[id]?.let { state.cards[id] = it.copy(acting = true) }
            var refusal: String? = null
            try {
                when (action) {
                    LandingMenuAction.STOP -> landing.taskId?.let { projects.stopTaskIntegration(landing.projectId, it) }
                    LandingMenuAction.CANCEL -> landing.promotionId?.let { projects.cancelPromotion(landing.projectId, it) }
                    LandingMenuAction.ABANDON -> attempt?.jobId?.let { projects.abandonJob(landing.projectId, it) }
                    LandingMenuAction.RETRY -> attempt?.jobId?.let { projects.retryJob(landing.projectId, it) }
                    LandingMenuAction.RERUN_THE_CHECK -> landing.promotionId?.let {
                        projects.recheckPromotion(landing.projectId, it, LandingSessionCopy.RERUN_LANDING_CHECK_REASON)
                    }
                    else -> Unit
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                val label = when (action) {
                    LandingMenuAction.STOP -> LandingSessionCopy.STOP_FAILED
                    LandingMenuAction.CANCEL -> LandingSessionCopy.CANCEL_FAILED
                    LandingMenuAction.ABANDON -> LandingSessionCopy.ABANDON_FAILED
                    LandingMenuAction.RETRY -> LandingSessionCopy.RETRY_FAILED
                    else -> LandingSessionCopy.RERUN_FAILED
                }
                refusal = "$label — ${failureReason(failure).trimEnd('.')}."
            }
            state.cards[id]?.let { state.cards[id] = it.copy(refusal = refusal) }
            try {
                LandingSessionReads.read(api, projects, id, state.cards[id] ?: LandingSessionRead(), app.landingJobs, handle) { read ->
                    state.cards[id] = read.copy(acting = state.cards[id]?.acting ?: false)
                }
            } finally { state.cards[id]?.let { state.cards[id] = it.copy(acting = false) } }
        }
    }
    /** What a menu row or a door does: the ways to look at a landing's work navigate; Review card opens the round's card — its live
     *  candidate while the round is in hand, its receipt once it merged; the owner doors press. */
    fun act(id: String, view: LandingView?, coordinator: String?, promotion: JsonObject?, action: LandingMenuAction) {
        when (action) {
            LandingMenuAction.OPEN_TASK -> view?.taskId?.let { open(OrbitRoute(Destination.TASK, it, origin = Origin.LINK)) }
            LandingMenuAction.OPEN_SOURCE_SESSION -> view?.currentAttempt?.sourceSessionId?.let { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LINK)) }
            LandingMenuAction.OPEN_COORDINATOR -> coordinator?.let { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LINK)) }
            LandingMenuAction.OPEN_WORK_SESSION -> (state.cards[id] ?: state.records[id])?.workSession?.sessionId
                ?.let { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LINK)) }
            LandingMenuAction.REVIEW_CARD -> if (view == null || view.settledAt != null) receipt = promotion
                else view.promotionId?.let { review = it; scope.launch { merge.load(force = true) } }
            else -> press(id, action)
        }
    }

    // The project's name alone: the footer already says Orbit runs these landings.
    val subtitle = state.projectTitle ?: LandingSessionCopy.RUN_BY_ORBIT
    PageBar.Bind(route, SessionLandingsCopy.title, subtitle) {
        // The window's own ⋯ has the two ways out of it, and no landing's doors: those are each landing's own.
        Box {
            IconButton(onClick = { barMenu = true }, modifier = Modifier.testTag("landings-more")) {
                Icon(painterResource(R.drawable.ic_more), "More actions")
            }
            OrbitDropdownMenu(barMenu, { barMenu = false }, Modifier.testTag("landings-menu")) {
                state.coordinatorId?.let { id ->
                    DropdownMenuItem(text = { Text(LandingSessionCopy.OPEN_COORDINATOR) }, modifier = Modifier.testTag("landings-menu:coordinator"),
                        onClick = { barMenu = false; open(OrbitRoute(Destination.SESSION, id, origin = Origin.LINK)) })
                }
                DropdownMenuItem(text = { Text(SessionProjectCopy.openProject) }, modifier = Modifier.testTag("landings-menu:project"),
                    onClick = { barMenu = false; open(OrbitRoute(Destination.PROJECT, projectId)) })
            }
        }
    }
    val onLog: (String) -> (suspend (LandingLogSelectors, String?) -> LandingLogPage?) = { id ->
        { selectors, cursor -> LandingSessionReads.log(api, id, selectors, cursor) }
    }
    val openSession: (String) -> Unit = { sessionId -> open(OrbitRoute(Destination.SESSION, sessionId, origin = Origin.LINK)) }
    val approveCandidate: suspend (ProjectLandingCandidate) -> String? = { c ->
        try {
            val updated = projects.approveLandingCandidate(projectId, c.id, c.candidateTreeSha.orEmpty(), c.policyRevision)
            if (updated != null) state.candidates = state.candidates.map { if (it.id == updated.id) updated else it }
            settled()
            null
        } catch (cancel: CancellationException) { throw cancel }
        catch (err: Exception) { failureReason(err) }
    }
    val declineCandidate: suspend (ProjectLandingCandidate) -> String? = { c ->
        try {
            val updated = projects.declineLandingCandidate(projectId, c.id)
            if (updated != null) state.candidates = state.candidates.map { if (it.id == updated.id) updated else it }
            settled()
            null
        } catch (cancel: CancellationException) { throw cancel }
        catch (err: Exception) { failureReason(err) }
    }
    val cancelCandidate: suspend (ProjectLandingCandidate) -> String? = { c ->
        try {
            val updated = projects.cancelLandingCandidate(projectId, c.id)
            if (updated != null) state.candidates = state.candidates.map { if (it.id == updated.id) updated else it }
            settled()
            null
        } catch (cancel: CancellationException) { throw cancel }
        catch (err: Exception) { failureReason(err) }
    }
    val loadAttachment: suspend (String) -> ByteArray? = { fileId -> attempt { projects.attachmentBytes(fileId) } }
    fun candidateFor(sessionId: String?): ProjectLandingCandidate? = sessionId?.let { sid ->
        state.candidates.firstOrNull { c -> c.landingSessionId?.let { ObjectId.same(it, sid) } == true }
    }
    val matchedCandidateIds = (entries.mapNotNull { it.landingId }).mapNotNull { candidateFor(it)?.id }.toSet()
    val standaloneCandidates = state.candidates.filter { it.id !in matchedCandidateIds }
    Column(Modifier.fillMaxSize().testTag("landings-window")) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("landings-window-list"), state = list,
            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 16.dp)) {
            items(entries, key = { it.key }) { item ->
                when (item) {
                    is WindowItem.Note -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                        if (item.failed) Text(LandingSessionCopy.UPDATE_UNAVAILABLE, Modifier.testTag("landings:note"),
                            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        else CircularProgressIndicator(Modifier.size(20.dp).testTag("landings:loading"), strokeWidth = 2.dp)
                    }
                    is WindowItem.Day -> DayChip(item.title, item.now)
                    is WindowItem.Settled -> GroupMessage(item.first, item.last, gap = 2.dp, gutter = 0.dp) {
                        val row = item.row
                        val record = row.sessionId?.let(::recordOf)
                        val expanded = row.id in state.expanded
                        // A settled line reads its record once, when it is first drawn, for its chip (iOS `readOnce`): the list draws
                        // only what is on screen.
                        LaunchedEffect(row.sessionId) { row.sessionId?.let(::readRecord) }
                        val coordinator = state.coordinatorId
                        // A settled landing has no doors, only the ways to look; a merge older than landing sessions has no view to
                        // read, and keeps its round's two ways in.
                        val menuItems = if (row.sessionId == null) listOfNotNull(
                                coordinator?.let { LandingMenuItem("coordinator", LandingMenuAction.OPEN_COORDINATOR, LandingSessionCopy.OPEN_COORDINATOR) },
                                row.promotion?.let { LandingMenuItem("review", LandingMenuAction.REVIEW_CARD, LandingSessionCopy.REVIEW_CARD) })
                            else record?.view?.let { LandingSessionModel.menuItems(it, LandingGates(), coordinator != null, row.promotion != null,
                                nothingPushed = false) }
                        val rowCandidate = record?.view?.candidate ?: candidateFor(row.sessionId)
                        LandingWindowRow(row, record, expanded, state.outlined == row.id, state.menu == row.id, menuItems, now, zone,
                            onToggle = { toggle(row.id) },
                            onMenu = { row.sessionId?.let(::readRecord); if (menuItems?.isEmpty() != true) state.menu = row.id },
                            onMenuDismiss = { state.menu = null },
                            onAction = { action -> act(row.id, record?.view, coordinator, row.promotion, action) },
                            onLog = onLog(row.sessionId ?: row.key),
                            candidate = rowCandidate,
                            onOpenSession = openSession,
                            onApproveCandidate = approveCandidate,
                            onDeclineCandidate = declineCandidate,
                            onCancelCandidate = cancelCandidate,
                            loadAttachment = loadAttachment)
                    }
                    is WindowItem.InHand -> GroupMessage(item.first, last = false, gap = 8.dp, gutter = 0.dp) {
                        val card = item.card
                        val read = state.cards[card.sessionId] ?: LandingSessionRead()
                        val cardCandidate = read.view?.candidate ?: candidateFor(card.sessionId)
                        LandingWindowCard(card, read, card.sessionId in state.expanded, state.outlined == card.sessionId,
                            state.menu == card.sessionId, state.coordinatorId ?: read.coordinatorId, now, zone,
                            onToggle = { toggle(card.sessionId) },
                            onMenu = { state.menu = card.sessionId },
                            onMenuDismiss = { state.menu = null },
                            onAction = { action -> act(card.sessionId, read.view, state.coordinatorId ?: read.coordinatorId, read.currentPromotion(), action) },
                            onLog = onLog(card.sessionId),
                            candidate = cardCandidate,
                            onOpenSession = openSession,
                            onApproveCandidate = approveCandidate,
                            onDeclineCandidate = declineCandidate,
                            onCancelCandidate = cancelCandidate,
                            loadAttachment = loadAttachment)
                    }
                }
            }
            if (standaloneCandidates.isNotEmpty()) {
                items(standaloneCandidates, key = { "candidate:${it.id}" }) { candidate ->
                    Box(Modifier.padding(vertical = 6.dp)) {
                        CandidateReceiptCard(
                            candidate = candidate,
                            onOpenSession = openSession,
                            onApprove = approveCandidate,
                            onDecline = declineCandidate,
                            onCancel = cancelCandidate,
                            loadAttachment = loadAttachment,
                            now = now,
                        )
                    }
                }
            }
        }
        // Revision 42 (board ② c ③): while a landing is with its task's own session, the footer says who decides, in that order.
        val sessionFirst = state.rows.any { it.landing?.state == "FIXING" } || state.cards.values.any { it.workSession?.held == true }
        LandingsFooter(state.coordinatorId, sessionFirst) { state.coordinatorId?.let { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LINK)) } }
    }
    review?.let { promotionId -> ProjectMergeReviewSheet(merge, promotionId, null) { review = null } }
    receipt?.let { record -> PromotionReceiptSheet(record) { receipt = null } }
}

/** A day's chip in the window — the session list's own words on a capsule, centred like a conversation's date — and `Now`'s, in the
 *  accent on its tint (board 01 b ④, 02 d ①). */
@Composable
private fun DayChip(title: String, now: Boolean) {
    val ink = if (now) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
    Box(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 10.dp), contentAlignment = Alignment.Center) {
        Text(title, Modifier.background(ink.copy(alpha = 0.1f), CircleShape).padding(horizontal = 11.dp, vertical = 4.dp)
            .semantics { heading() }.testTag("landings:day:$title"),
            style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = ink)
    }
}

/** One message of a group: its column, which leaves [gutter] at its end. No avatar: every message here is Orbit's
 *  (docs/mocks/landings-ui-polish ①). [gap] parts it from the message above; a group's [last] keeps the room before the next group. */
@Composable
private fun GroupMessage(first: Boolean, last: Boolean, gap: Dp, gutter: Dp, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = if (first) 0.dp else gap, bottom = if (last) 14.dp else 0.dp, end = gutter), content = content)
}

/** The outline the landing the window was opened on wears for a moment (board 03 f), fading in and out. */
@Composable
private fun outline(outlined: Boolean, shape: Shape): Modifier {
    val ink by animateColorAsState(if (outlined) MaterialTheme.colorScheme.primary else Color.Transparent, tween(300), label = "landing-outline")
    return Modifier.border(2.dp, ink, shape)
}

/**
 * One settled landing as the session chat's background-job line (owner 2026-11-11, docs/mocks/landings-chat-tools-native): the mark,
 * how it ended, how long its checks took, the moment it settled and `Details ›`, the task's name under them. A merge into main is the
 * same line. A tap opens what it carries under it, off its mark — a merge's receipt first, then the steps — and folds it again; a
 * long-press opens its menu.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LandingWindowRow(row: LandingsWindowRow, record: LandingSessionRead?, expanded: Boolean, outlined: Boolean, menuOpen: Boolean,
    menuItems: List<LandingMenuItem>?, now: Instant, zone: ZoneId, onToggle: () -> Unit, onMenu: () -> Unit, onMenuDismiss: () -> Unit,
    onAction: (LandingMenuAction) -> Unit, onLog: suspend (LandingLogSelectors, String?) -> LandingLogPage?,
    candidate: ProjectLandingCandidate? = null,
    onOpenSession: (String) -> Unit = {},
    onApproveCandidate: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onDeclineCandidate: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onCancelCandidate: (suspend (ProjectLandingCandidate) -> String?)? = null,
    loadAttachment: (suspend (String) -> ByteArray?)? = null) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val view = record?.view
    val merge = row.tone == LandingsWindowTone.MERGE
    // How long the checks took: the round's merged record, else the landing's own read.
    val checkMs = (if (merge) LandingSteps.checksDurationMs(row.promotion?.objects("checks").orEmpty().map { it.number("durationMs") }) else null)
        ?: LandingSteps.checksDurationMs(view?.checks.orEmpty().map { it.durationMs })
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().testTag("landing-entry:${row.id}"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        if (outlined) Box(Modifier.size(0.dp).testTag("landing:outlined"))
        Box {
            LandingLine(
                kind = when (row.tone) {
                    LandingsWindowTone.OK -> LandingLineKind.OK
                    LandingsWindowTone.MERGE -> LandingLineKind.MERGE
                    LandingsWindowTone.QUIET -> LandingLineKind.QUIET
                },
                title = if (merge) row.title else row.detail,
                name = if (merge) row.detail else row.title,
                status = checkMs?.let { "${LandingStepCopy.CHECK} ${LandingSessionModel.duration(it)}" },
                time = row.time, open = expanded,
                modifier = Modifier.then(outline(outlined, shape)).clip(shape)
                    .combinedClickable(role = Role.Button, onLongClickLabel = "Landing actions", onClick = onToggle, onLongClick = onMenu)
                    .testTag("landing-row:${row.id}"),
                nameTag = "landing-row:name")
            LandingEntryMenu(menuOpen && menuItems?.isEmpty() != true, menuItems, onMenuDismiss, onAction)
        }
        if (expanded) Column(Modifier.fillMaxWidth().padding(start = LANDING_LINE_INDENT, bottom = 6.dp).testTag("landing:record-panel"),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            candidate?.let {
                CandidateReceiptCard(
                    candidate = it,
                    onOpenSession = onOpenSession,
                    onApprove = onApproveCandidate,
                    onDecline = onDeclineCandidate,
                    onCancel = onCancelCandidate,
                    loadAttachment = loadAttachment,
                    now = now,
                )
            }
            if (merge) LandingReceiptBlock(LandingSessionModel.mergeReceipt(row.promotion, view))
            view?.pullRequest?.let { LandingPullRequestCard(it, view.currentAttempt?.targetRef?.removePrefix("refs/heads/") ?: "main") }
            if (row.sessionId != null) {
                if (view != null) {
                    LandingRecord(view, now, zone, onLog)
                    LandingEntryLinks(view, onAction)
                } else Text(if (record?.failed == true) LandingSessionCopy.UPDATE_UNAVAILABLE else LandingSessionCopy.LOADING_LANDING,
                    Modifier.testTag("landing:status-note"), style = MaterialTheme.typography.bodyMedium, color = muted)
            }
        }
    }
}

/**
 * One landing still in hand, under `Now` (board 02 d): the old landing page's status card over its newest attempt — V6's step clock,
 * budget bar and liveness while it moves; what stopped it, and the doors to the people who decide, while it waits — with the task's name
 * under its head. A tap opens its record under it; a long-press, anywhere on it, its menu.
 */
@Composable
private fun LandingWindowCard(card: LandingsWindowCard, read: LandingSessionRead, expanded: Boolean, outlined: Boolean, menuOpen: Boolean,
    coordinatorId: String?, now: Instant, zone: ZoneId, onToggle: () -> Unit, onMenu: () -> Unit, onMenuDismiss: () -> Unit,
    onAction: (LandingMenuAction) -> Unit, onLog: suspend (LandingLogSelectors, String?) -> LandingLogPage?,
    candidate: ProjectLandingCandidate? = null,
    onOpenSession: (String) -> Unit = {},
    onApproveCandidate: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onDeclineCandidate: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onCancelCandidate: (suspend (ProjectLandingCandidate) -> String?)? = null,
    loadAttachment: (suspend (String) -> ByteArray?)? = null) {
    val view = read.view
    val attemptCard = view?.let { LandingSessionModel.attemptCard(it, now, read.updatedAt, read.failed, read.facts(), zone) }
    val outcome = view?.let { LandingSessionModel.outcomeCard(it, read.currentPromotion(), zone) }
    val attempt = view?.currentAttempt
    val gates = view?.let { LandingSessionModel.gates(it, now, read.updatedAt, read.failed) } ?: LandingGates()
    // J12: a check never pushes, and a v2 claim that recorded no PUSH proves none happened.
    val nothingPushed = view != null && attempt != null && (attempt.kind == "CHECK_PROMOTION" ||
        (attempt.timedOut && LandingSessionModel.pushSentence(view, attempt) == LandingSessionCopy.NOTHING_PUSHED_SENTENCE))
    val menuItems = view?.let { LandingSessionModel.menuItems(it, gates, coordinatorId != null, read.currentPromotion() != null, nothingPushed) }
    // A landing that waits for a decision carries the doors to the people who make it (board 02 d): the coordinator, and the task (or
    // the round's own card). A timed-out one has its own doors.
    // Revision 42 (§12.7, board ② c, d): the task's own session has the failure — Fixing, with that session's door first — or handed it
    // back, when the coordinator's doors carry that session's too.
    val work = read.workSession
    val fixing = work?.takeIf { it.held && view?.settledAt == null }
    val handedBack = work?.takeIf { !it.held && fixing == null && card.state == "AWAITING_DECISION" && view?.settledAt == null }
    val hasTask = view?.subject == "TASK" && !view.taskId.isNullOrEmpty()
    val waitDoors = if (view == null || view.settledAt != null || attemptCard?.timedOut == true) emptyList()
        else if (fixing != null) listOfNotNull(LandingMenuAction.OPEN_WORK_SESSION, LandingMenuAction.OPEN_TASK.takeIf { hasTask })
        else if (card.state != "AWAITING_DECISION") emptyList()
        else listOfNotNull(
            LandingMenuAction.OPEN_COORDINATOR.takeIf { coordinatorId != null },
            LandingMenuAction.OPEN_WORK_SESSION.takeIf { handedBack != null },
            LandingMenuAction.OPEN_TASK.takeIf { hasTask },
            LandingMenuAction.REVIEW_CARD.takeIf { view.subject == "PROMOTION" && read.currentPromotion() != null })
    val toggle by rememberUpdatedState(onToggle)
    val menu by rememberUpdatedState(onMenu)
    val settled = view?.settledAt != null
    val running = !settled && attempt?.state == "RUNNING" && !attempt.timedOut
    val timedOut = !settled && attempt?.timedOut == true
    val waiting = !settled && (card.state == "AWAITING_DECISION" || card.state == "FIXING")
    // What needs a look stays open: a landing that runs, waits for a decision, is being fixed or timed out
    // (docs/mocks/landings-chat-tools-native g).
    val open = expanded || running || waiting || timedOut
    Column(Modifier.fillMaxWidth().then(outline(outlined, RoundedCornerShape(14.dp))).testTag("landing-entry:${card.sessionId}"),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (outlined) Box(Modifier.size(0.dp).testTag("landing:outlined"))
        // A landing that runs is the chat's turn in hand: its Working for head over it.
        if (running) ProjectTime.parse(attempt!!.startedAt)?.let { started ->
            Text("${LandingStepCopy.WORKING_FOR} ${ProjectPage.landingClock(kotlin.math.max(0.0, ProjectTime.between(started, now)))}",
                Modifier.testTag("landing:working-for"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Box {
            // The whole card is the press, and a long-press anywhere on it the menu; its own doors keep their presses.
            LandingStatusCard(read, view, attemptCard, outcome, now, onAction,
                Modifier.pointerInput(Unit) { detectTapGestures(onTap = { toggle() }, onLongPress = { menu() }) }
                    .semantics {
                        onClick { toggle(); true }
                        onLongClick("Landing actions") { menu(); true }
                    }.testTag("landing:card-line"),
                taskName = card.title, expanded = open, waitDoors = waitDoors, fixing = fixing, handedBack = handedBack)
            LandingEntryMenu(menuOpen && menuItems?.isEmpty() != true, menuItems, onMenuDismiss, onAction)
        }
        read.refusal?.let { refusal ->
            Text(refusal, Modifier.padding(horizontal = 4.dp).testTag("landing:refusal"), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error)
        }
        view?.pullRequest?.let { LandingPullRequestCard(it, attempt?.targetRef?.removePrefix("refs/heads/") ?: "main") }
        candidate?.let {
            CandidateReceiptCard(
                candidate = it,
                onOpenSession = onOpenSession,
                onApprove = onApproveCandidate,
                onDecline = onDeclineCandidate,
                onCancel = onCancelCandidate,
                loadAttachment = loadAttachment,
                routedTaskTitle = read.taskTitle,
                routedSessionId = fixing?.sessionId,
                routedRound = fixing?.round,
                now = now,
            )
        }
        if (open && view != null) Column(Modifier.fillMaxWidth().padding(start = LANDING_LINE_INDENT, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            LandingRecord(view, now, zone, onLog)
            LandingEntryLinks(view, onAction)
        }
    }
}

/** `Open task ›` and `Open source session ›`, under a task segment's open record (board 03 f); in a bubble's narrower column the
 *  second goes under the first rather than breaking. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LandingEntryLinks(view: LandingView, onAction: (LandingMenuAction) -> Unit) {
    if (view.subject != "TASK") return
    val source = view.currentAttempt?.sourceSessionId?.takeIf { it.isNotEmpty() }
    if (view.taskId.isNullOrEmpty() && source == null) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (!view.taskId.isNullOrEmpty()) TextButton(onClick = { onAction(LandingMenuAction.OPEN_TASK) }, modifier = Modifier.testTag("landing:link:task")) {
            Text("${LandingSessionCopy.OPEN_TASK} ›", fontWeight = FontWeight.SemiBold)
        }
        if (source != null) TextButton(onClick = { onAction(LandingMenuAction.OPEN_SOURCE_SESSION) }, modifier = Modifier.testTag("landing:link:source")) {
            Text("${LandingSessionCopy.OPEN_SOURCE_SESSION} ›", fontWeight = FontWeight.SemiBold)
        }
    }
}

/** The receipt a merge row opens to (board 03 e): what is now on main, the check that passed on the combined tree and the tree that
 *  landed — in the green the settled round's card wears. */
@Composable
private fun LandingReceiptBlock(receipt: LandingMergeReceipt) {
    val success = LocalOrbitColors.current.success
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(14.dp)
    Column(Modifier.fillMaxWidth().background(success.copy(alpha = 0.08f), shape).border(1.dp, success.copy(alpha = 0.3f), shape).padding(12.dp)
        .testTag("landing:receipt"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(receipt.heading, Modifier.testTag("landing:receipt-heading"), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
        receipt.tasks.forEach { title ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("•", color = muted)
                Text(title, style = MaterialTheme.typography.bodyMedium)
            }
        }
        receipt.checkLine?.let { Text(it, Modifier.testTag("landing:receipt-check"), style = MaterialTheme.typography.bodySmall, color = success) }
        receipt.treeLine?.let { Text(it, Modifier.testTag("landing:receipt-tree"), style = MaterialTheme.typography.bodySmall, color = muted) }
    }
}

/**
 * The window's read-only bar (LS6): one plain line on the bottom edge — a lock and the sentence's first half, the way to who decides at
 * the end (docs/mocks/landings-ui-polish ③). No text field; a screen reader hears the whole sentence.
 */
@Composable
private fun LandingsFooter(coordinatorId: String?, sessionFirst: Boolean, onOpenCoordinator: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val words = SessionLandingsCopy.orbitRunsTheseLandings
    val coordinator = @Composable {
        if (coordinatorId != null) OutlinedButton(onClick = onOpenCoordinator, modifier = Modifier.testTag("landings:open-coordinator")
            .semantics { stateDescription = if (sessionFirst) LandingFixWindowCopy.DECISIONS_SESSION_FIRST else LandingSessionCopy.DECISIONS_THE_COORDINATOR },
            contentPadding = PaddingValues(start = 12.dp, end = 16.dp)) {
            Icon(painterResource(R.drawable.ic_person), null, Modifier.size(ButtonDefaults.IconSize))
            Spacer(Modifier.width(ButtonDefaults.IconSpacing))
            Text(LandingSessionCopy.OPEN_COORDINATOR, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
        }
    }
    Surface(tonalElevation = 2.dp) {
        Column {
            HorizontalDivider()
            // Revision 42 (board ② c ③, owner's ruling 2026-11-22, which puts this over landings-ui-polish ③'s one line): while a landing
            // is with its task's own session, the whole sentence shows, across the bar in two lines, with the button under it.
            if (sessionFirst) Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 6.dp).testTag("landings:footer"),
                verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.Top) {
                    Icon(painterResource(R.drawable.ic_lock), null, Modifier.padding(top = 3.dp).size(14.dp), tint = muted)
                    Spacer(Modifier.width(8.dp))
                    Text(buildAnnotatedString {
                        append(words.substringBefore(" — "))
                        append(" — ")
                        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)) { append(words.substringAfter(" — ")) }
                        append(" ${LandingFixWindowCopy.DECISIONS_SESSION_FIRST}")
                    }, Modifier.weight(1f).semantics { contentDescription = LandingFixWindowCopy.footer(words) }.testTag("landings:footer-line"),
                        style = MaterialTheme.typography.bodySmall, color = muted)
                }
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) { coordinator() }
            }
            else Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp).testTag("landings:footer"),
                verticalAlignment = Alignment.CenterVertically) {
                Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(14.dp), tint = muted)
                Spacer(Modifier.width(8.dp))
                Text(words.substringBefore(" — "), Modifier.weight(1f).semantics { contentDescription = words }.testTag("landings:footer-line"),
                    style = MaterialTheme.typography.bodyMedium, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                coordinator()
            }
        }
    }
}
