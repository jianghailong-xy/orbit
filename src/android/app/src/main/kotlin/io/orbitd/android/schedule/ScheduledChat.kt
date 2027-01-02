package io.orbitd.android.schedule

import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.chat.*
import io.orbitd.android.composer.ChatDoor
import io.orbitd.android.composer.ComposerApi
import io.orbitd.android.composer.DraftTarget
import io.orbitd.android.composer.SessionComposer
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.drive.DriveChatCopy
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.core.schedule.*
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.DirectorySession
import io.orbitd.android.directory.isRunning
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.navigation.Origin
import io.orbitd.android.reader.SessionReader
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitDropdownMenu
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

// The Scheduled page's chat on Android (docs/scheduled-chat-design.md §3, §4.6, §6; board docs/mocks/scheduled-chat/01-board-4.png), following
// iOS (ScheduledChatViews.swift): a toolbar action on the page opens the chat as a bottom sheet — the page chat's sheet the Drive chat
// uses (PageChat) over the session page's own transcript and composer. Its change lines carry Undo as they do in any session; a change
// line's Open folds the chat away and opens that schedule's own sheet with ‹ Chat at its head. An answer's Run now link is drawn as a
// card whose press goes through the owner's door. Every word is ScheduledChatCopy's, every rule ScheduledChatLogic's (core).

/** The words a Scheduled chat's sheet draws; a new chat's examples are the opening Orbit's server wrote for the account. */
internal fun scheduledChatOrigin(opening: SchedulePageChatOpening?, l10n: OrbitL10n) = ChatOrigin(
    newChat = DriveChatCopy.NEW_CHAT, history = l10n.t(ScheduledChatCopy.HISTORY), noHistory = l10n.t(ScheduledChatCopy.NO_HISTORY),
    placeholder = l10n.t(ScheduledChatCopy.PLACEHOLDER), examples = opening?.examples.orEmpty(),
    openSession = l10n.t(ScheduledChatCopy.OPEN_SESSION_KEY), close = DriveChatCopy.CLOSE)

/**
 * The Scheduled chat of one signed-in account, kept for the process: Orbit's opening and the open chat (`GET /schedules/chat`), whether
 * the sheet is up and on which chat, and the schedule whose own sheet was opened from the chat (so ‹ Chat can go back to it).
 */
class ScheduledChats internal constructor(private val app: OrbitApplication, val handle: SessionHandle, private val scope: CoroutineScope,
    val store: ScheduledStore) {
    val api = ScheduledChatApi(app.session, handle)
    var read by mutableStateOf<SchedulePageChatResponse?>(null)
        private set
    /** The sheet is up; [expanded] at its full height. Only the toolbar action opens it. */
    var shown by mutableStateOf(false)
    var expanded by mutableStateOf(false)
    /** The chat the sheet shows; null for a new chat. */
    var current by mutableStateOf<String?>(null)
    /** Chats this device opened, which the session list may not hold yet. */
    val opened = mutableStateListOf<String>()
    var pickedWorkspace by mutableStateOf<String?>(null)
    /** Set while a schedule's sheet stands in for the chat: ‹ Chat at its head puts the chat back. */
    var cameFromChat by mutableStateOf(false)
        private set
    /** A schedule card waits in an open chat. */
    var waitingCards by mutableIntStateOf(0)
        private set
    var working by mutableStateOf(false)
        private set
    /** The accounts' open chats' approvals, read from the session list by the page. */
    var needsYouRows by mutableIntStateOf(0)
        private set

    val needsYou get() = needsYouRows + waitingCards

    /** The opening and the open chat read again; the schedule cards waiting in the open chats counted. */
    suspend fun refresh(rows: List<ScheduledChatRow>) {
        try { read = api.read(java.util.TimeZone.getDefault().id) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
        needsYouRows = rows.filter { it.open }.sumOf { it.needsYou }
        working = rows.any { it.working }
        val ids = (rows.filter { it.open }.take(5).map { it.sessionId } + listOfNotNull(current)).distinct()
        ids.forEach { runCatching { store.loadSessionNow(it) } }
        val state = store.state.value
        waitingCards = rows.filter { it.open }.sumOf { row -> state.session(row.sessionId)?.cards.orEmpty().count { it.isPending } }
    }

    /** The toolbar action: the sheet up on the chat that needs the owner, else the open one, else the newest, else a new chat. */
    fun open(rows: List<ScheduledChatRow>) {
        current = ScheduledChatLogic.toOpen(rows, read?.sessionId)
        shown = true
    }

    fun close() { shown = false; expanded = false }

    fun toggle(rows: List<ScheduledChatRow>) { if (shown) close() else open(rows) }

    fun newChat() { current = null }

    /** A schedule's name or Open in a change line (board 4 ③): the chat folds away, the schedule's own sheet opens with ‹ Chat. */
    fun openSchedule(id: String) {
        shown = false
        expanded = false
        cameFromChat = true
        store.inspect(id)
        store.loadDetail(id)
    }

    /** ‹ Chat on a schedule's sheet: the schedule's sheet goes and the chat is back on the chat it showed. */
    fun backToChat() {
        cameFromChat = false
        store.inspect(null)
        shown = true
    }

    /** The schedule's sheet was dismissed any other way: there is no chat to go back to. */
    fun scheduleClosed() { cameFromChat = false }

    companion object {
        private var shared: ScheduledChats? = null
        fun of(app: OrbitApplication, handle: SessionHandle, store: ScheduledStore): ScheduledChats {
            shared?.takeIf { it.handle === handle && it.store === store }?.let { return it }
            return ScheduledChats(app, handle, app.processScope, store).also { shared = it }
        }

        /** The account's Scheduled chats as the history and the button read them, newest spoken in first. */
        fun rows(sessions: Collection<List<DirectorySession>>, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<ScheduledChatRow> = sessions.flatten()
            .filter { ScheduledChatLogic.isScheduledChat(it.chatOrigin) }.distinctBy { ObjectId.canonical(it.id) ?: it.id }.map { s ->
                val completed = s.completedAt != null || s.lifecycleState.equals("COMPLETED", ignoreCase = true)
                val at = s.lastTurnAt ?: s.createdAt.orEmpty()
                ScheduledChatRow(s.id, s.title?.trim().orEmpty().ifEmpty { l10n.t(ScheduledChatCopy.TITLE) }, open = !completed && s.deletedAt == null,
                    completed = completed, working = s.isRunning(), needsYou = s.pendingApprovals, lastActiveAt = at)
            }.sortedByDescending { it.lastActiveAt }
    }
}

/** The toolbar action: shared `PageChatButton` with orthogonal working spinner and amber waiting count. */
@Composable
fun ScheduledChatButton(chats: ScheduledChats, rows: List<ScheduledChatRow>) {
    val count = chats.needsYou
    val l10n = LocalOrbitL10n.current
    val button = l10n.t(ScheduledChatCopy.BUTTON)
    val label = if (count > 0) "$button, ${ScheduledChatCopy.waiting(count, l10n)}" else button
    io.orbitd.android.chat.PageChatButton(
        open = chats.shown,
        working = chats.working,
        needsYouCount = count,
        label = label,
        onClick = { chats.toggle(rows) },
        buttonTag = "scheduled-chat-button",
        workingTag = "scheduled-chat-working",
        countTag = "scheduled-chat-count",
    )
}

/** The chat's sheet over the Scheduled page, while it is up; non-modal, so the list behind it still scrolls. */
@Composable
fun ScheduledChatLayer(chats: ScheduledChats, api: DirectoryApi, data: DirectoryData, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val rows = remember(data.sessions, l10n) { ScheduledChats.rows(data.sessions.values, l10n) }
    LaunchedEffect(chats, rows) {
        while (true) {
            chats.refresh(rows)
            withContext(Dispatchers.Default) { delay(if (chats.working || chats.shown) 5_000L else 20_000L) }
        }
    }
    if (!chats.shown) return
    Box(Modifier.fillMaxSize()) {
        ChatSheet(chats.expanded, { chats.expanded = it }, chats::close) { ScheduledChatBody(chats, rows, api, data, open) }
    }
}

@Composable
private fun ColumnScope.ScheduledChatBody(chats: ScheduledChats, rows: List<ScheduledChatRow>, api: DirectoryApi, data: DirectoryData,
    open: (OrbitRoute) -> Unit) {
    val app = LocalContext.current.applicationContext as OrbitApplication
    val handle = chats.handle
    val l10n = LocalOrbitL10n.current
    val opening = chats.read?.opening?.let { SchedulePageChatCopy.opening(it, java.time.Instant.now(), chats.store.timezone, l10n) }
    val origin = scheduledChatOrigin(opening, l10n)
    val current = chats.current
    val row = current?.let { id -> rows.firstOrNull { ObjectId.same(it.sessionId, id) } }
    ChatSheetHeader(origin, title = if (current == null) DriveChatCopy.NEW_CHAT else row?.title ?: l10n.t(ScheduledChatCopy.TITLE),
        history = rows.map { ChatHistoryRow(it.sessionId, it.title, chatDetail(it, l10n)) }, current = current, newChat = chats::newChat,
        pick = { chats.current = it },
        openSession = current?.let { id -> { chats.close(); open(OrbitRoute(Destination.SESSION, id, origin = Origin.LINK)) } }, close = chats::close)
    val filter = chats.store.state.collectAsState().value.workspaceFilter
    val door = remember(chats, filter) {
        ChatDoor(listOf("schedules", "chat"), createBody = { text, _, _, _ -> ScheduledChatLogic.createBody(text, chats.pickedWorkspace) },
            turnExtra = { ScheduledChatLogic.turnContext(ScheduledChatLogic.context(filter, null)) })
    }
    Box(Modifier.weight(1f).fillMaxWidth()) {
        if (current == null) ScheduledNewChat(chats, app, data, origin, opening, door)
        else {
            val composer = remember(app, handle, current) { app.composer(handle, current) }
            DisposableEffect(composer) { composer.door = door; onDispose { if (composer.door === door) composer.door = null } }
            val schedules = chats.store.state.collectAsState().value.schedules
            val chatOrigin = if (row != null || chats.opened.any { ObjectId.same(it, current) }) ScheduledChatLogic.ORIGIN else null
            val extras = remember(schedules, chatOrigin) {
                AssistantExtras(
                    filter = { text -> ScheduledChatLogic.withoutDrawnOffers(text, ScheduledChatLogic.runNowCards(text, chatOrigin, schedules, ObjectId::same)
                        .map { it.scheduleId }, ObjectId::same) },
                    below = { text -> ScheduledChatLogic.runNowCards(text, chatOrigin, schedules, ObjectId::same).forEach { card ->
                        key(card.scheduleId) { ScheduledRunNowCard(card, chats.store, open = { session -> chats.close(); open(OrbitRoute(Destination.SESSION, session, origin = Origin.LINK)) }) }
                    } })
            }
            key(current) {
                CompositionLocalProvider(LocalAssistantExtras provides extras) {
                    SessionReader(app, handle, OrbitRoute(Destination.SESSION, current, origin = Origin.LINK), api, data, open = { next ->
                        // A schedule named in a change line: the chat folds away and the schedule's own sheet opens (board 4 ③).
                        if (next.destination == Destination.SCHEDULED && next.id != null) chats.openSchedule(next.id!!) else open(next)
                    }, chat = ReaderChat(l10n.t(ScheduledChatCopy.PLACEHOLDER), {}, emptyList()))
                }
            }
        }
    }
}

private fun chatDetail(row: ScheduledChatRow, l10n: OrbitL10n): String? = when {
    row.needsYou > 0 -> DriveChatCopy.fabNeedsYou(row.needsYou)
    row.working -> l10n.t(ScheduledChatCopy.FAB_WORKING)
    row.completed -> l10n.t(Common.statusCompleted)
    !row.open -> l10n.t(Sessions.displayEnded)
    else -> null
}

/** A new chat: Runs in, Orbit's opening with its examples, and the composer whose first message opens the chat through `POST /schedules/chat`. */
@Composable
private fun ScheduledNewChat(chats: ScheduledChats, app: OrbitApplication, data: DirectoryData, origin: ChatOrigin,
    opening: SchedulePageChatOpening?, door: ChatDoor) {
    val handle = chats.handle
    val l10n = LocalOrbitL10n.current
    val filter = chats.store.state.collectAsState().value.workspaceFilter
    val choices = data.workspaces.filter { w -> w.runnerId != null }
    val workspace = chats.pickedWorkspace?.let { id -> choices.firstOrNull { ObjectId.same(it.id, id) } }
        ?: ScheduledChatLogic.defaultWorkspace(filter, choices, { it.id }, ObjectId::same)
    if (workspace == null) {
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Text(if (!data.ready) l10n.t(Common.loading) else l10n.t(ScheduledChatCopy.NO_WORKSPACE), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        return
    }
    val workspaceId = workspace.id
    // The door sends the workspace the picker shows.
    val sendDoor = remember(door, workspaceId) {
        ChatDoor(door.createPath, createBody = { text, id, config, files -> ScheduledChatLogic.createBody(text, workspaceId) }, turnExtra = door.turnExtra)
    }
    val target = remember(workspaceId) { DraftTarget(workspaceId, chat = "scheduled") }
    val model = remember(handle, target) { app.composer(handle, target.key, target) }
    DisposableEffect(model, sendDoor) { model.door = sendDoor; onDispose { if (model.door === sendDoor) model.door = null } }
    val state by model.state.collectAsState()
    var detail by remember(target) { mutableStateOf<JsonObject?>(null) }
    LaunchedEffect(handle, target) {
        try { detail = ComposerApi(app.session, handle, target.key, target).detail() }
        catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
    }
    // The first message made the chat: the sheet goes on in it.
    LaunchedEffect(state.draft.createdSessionId, state.acknowledgementPending) {
        state.draft.createdSessionId?.takeUnless { state.acknowledgementPending }?.let { id ->
            chats.opened.add(id)
            chats.current = id
            model.consumeCreated()
        }
    }
    val runner = workspace.runnerId?.let { id -> data.runners.firstOrNull { ObjectId.same(it.id, id) } }
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                ScheduledRunsIn(workspace.name, choices.map { it.id to it.name }, workspaceId) { chats.pickedWorkspace = it }
                if (runner?.online == false) Text(DriveChatCopy.offline(runner.displayName ?: runner.name ?: workspace.name),
                    color = LocalOrbitColors.current.needsYou, fontSize = 13.sp, modifier = Modifier.testTag("scheduled-chat-offline"))
                Spacer(Modifier.height(4.dp))
                ScheduledOpening(opening)
                if (state.draft.text.isEmpty()) origin.examples.forEach { example ->
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Text(example, Modifier.clip(RoundedCornerShape(20.dp)).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(20.dp))
                            .clickable { model.edit(example, example.length, example.length) }.padding(horizontal = 14.dp, vertical = 8.dp)
                            .testTag("chat-example"), fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)
                    }
                }
            }
        }
        val fresh = detail?.let { it["enabled"]?.toString() != "false" } == true
        val session = detail?.let { SessionState(target.key, snapshot = SessionSnapshot(it, emptyList(), emptyList(), emptyList(), emptyMap()), fresh = fresh) }
        Box(Modifier.heightIn(max = 320.dp)) {
            SessionComposer(app, handle, target.key, session, target, placeholder = l10n.t(ScheduledChatCopy.PLACEHOLDER))
        }
    }
}

/** Orbit's opening for a new chat, as its server wrote it: the counts and the next run, then the lead to the examples. */
@Composable
private fun ScheduledOpening(opening: SchedulePageChatOpening?) {
    val hint = listOfNotNull(opening?.summary?.takeIf { it.isNotEmpty() }, opening?.nextText).joinToString("\n")
    val note = opening?.examplesLead?.ifEmpty { opening.closing }.orEmpty()
    Text("$hint\n$note", Modifier.fillMaxWidth(), textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant,
        fontSize = 15.sp, lineHeight = 21.sp)
}

/** `Runs in  dev-box ▾`: the workspace a new chat runs in, the owner's others in its menu. */
@Composable
private fun ScheduledRunsIn(name: String, choices: List<Pair<String, String>>, selected: String, pick: (String) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(LocalOrbitL10n.current.t(ScheduledChatCopy.RUNS_IN), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 15.sp)
        Box {
            TextButton(onClick = { menu = true }, Modifier.testTag("scheduled-chat-runs-in"), contentPadding = PaddingValues(horizontal = 4.dp)) {
                Text(name, color = MaterialTheme.colorScheme.onSurface, fontSize = 15.sp)
                Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.padding(start = 4.dp).size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            OrbitDropdownMenu(menu, { menu = false }) {
                choices.forEach { (id, label) ->
                    DropdownMenuItem(text = { Text(label, fontWeight = if (ObjectId.same(id, selected)) FontWeight.SemiBold else null) },
                        onClick = { menu = false; pick(id) })
                }
            }
        }
    }
}

/**
 * The Run now an answer offered (design §4.6, board 3 ③): the schedule's title from the page's list and Run now, pressed through the
 * owner's door (`POST /schedules/:id/run`), so it counts toward no budget; then Started · open run.
 */
@Composable
fun ScheduledRunNowCard(card: RunNowCard, store: ScheduledStore, open: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var done by remember { mutableStateOf(false) }
    var run by remember { mutableStateOf<String?>(null) }
    var said by remember { mutableStateOf<String?>(null) }
    val l10n = LocalOrbitL10n.current
    SideEffect { store.l10n = l10n }
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f), RoundedCornerShape(10.dp))
        .padding(horizontal = 12.dp, vertical = 10.dp).testTag("scheduled-run-now"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(card.title, Modifier.weight(1f), maxLines = 1, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            if (LocalAccounts.current.mayWork) Button(onClick = {
                busy = true
                scope.launch {
                    said = store.runNow(card.scheduleId) { run = it }
                    done = said == null
                    busy = false
                }
            }, enabled = !busy && !done, contentPadding = PaddingValues(horizontal = 12.dp), modifier = Modifier.testTag("scheduled-run-now-button")) {
                Icon(painterResource(R.drawable.ic_play), null, Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text(l10n.t(ScheduledChatCopy.RUN_NOW))
            }
        }
        if (done) Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("scheduled-run-now-started")) {
            Icon(painterResource(R.drawable.ic_check), null, Modifier.size(14.dp), tint = LocalOrbitColors.current.success)
            Text(" ${l10n.t(ScheduledChatCopy.STARTED)} · ", style = MaterialTheme.typography.bodySmall)
            Text(l10n.t(ScheduledChatCopy.OPEN_RUN), Modifier.clickable(role = Role.Button) { run?.let(open) }.testTag("scheduled-run-now-open"),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
        }
        said?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = scheduleRed()) }
    }
}
