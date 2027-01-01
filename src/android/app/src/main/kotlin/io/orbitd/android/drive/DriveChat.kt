package io.orbitd.android.drive

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.chat.*
import io.orbitd.android.composer.ChatDoor
import io.orbitd.android.composer.ComposerApi
import io.orbitd.android.composer.DraftTarget
import io.orbitd.android.composer.TeamMachinePrivateNotice
import io.orbitd.android.composer.SessionComposer
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.drive.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.directoryError
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.navigation.Origin
import io.orbitd.android.reader.SessionReader
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.dismissKeyboardOnTap
import io.orbitd.android.ui.rememberDismissKeyboard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

/** The Drive chat's words for the page chat (web DriveChatHost's `origin.copy`). */
val DRIVE_CHAT_ORIGIN = ChatOrigin(newChat = DriveChatCopy.NEW_CHAT, history = DriveChatCopy.HISTORY, noHistory = DriveChatCopy.NO_HISTORY,
    placeholder = DriveChatCopy.PLACEHOLDER, examples = DriveChatCopy.EXAMPLES,
    openSession = io.orbitd.android.core.schedule.ScheduledChatCopy.OPEN_SESSION, close = DriveChatCopy.CLOSE)

fun driveChatOrigin(l10n: OrbitL10n) = ChatOrigin(
    newChat = DriveChatCopy.newChat(l10n),
    history = DriveChatCopy.history(l10n),
    noHistory = DriveChatCopy.noHistory(l10n),
    placeholder = DriveChatCopy.placeholder(l10n),
    examples = DriveChatCopy.examples(l10n),
    openSession = l10n.t(io.orbitd.android.core.schedule.ScheduledChatCopy.OPEN_SESSION_KEY),
    close = DriveChatCopy.close(l10n),
)

/** Where the owner is in Drive, as the line under the composer names it: the folder open (null id: the top level) and the file open, if one is. */
data class DriveChatHere(val folderId: String?, val folderName: String, val fileId: String? = null, val fileName: String? = null)

/**
 * The Drive chat of one signed-in account, kept for the process with its [DriveStore] (board drive-chat 02, frames 9–12): the chats read
 * (`GET /api/drive/chats`), each open chat's change groups and overwrite questions, whether the sheet is up and on which chat, the
 * marks the list carries until a marked row is opened (kept on the device per account), and the round button's green check.
 */
class DriveChats internal constructor(private val app: OrbitApplication, private val handle: SessionHandle, private val scope: CoroutineScope,
    private val changedDrive: () -> Unit) {
    val api = DriveChatApi(app.session, handle)
    var list by mutableStateOf<DriveChatList?>(null)
        private set
    val groups = mutableStateMapOf<String, List<DriveChatChangeGroup>>()
    val questions = mutableStateMapOf<String, List<DriveChatQuestion>>()
    /** The sheet is up; [expanded] at its full height. Not opened on its own: only the round button opens it. */
    var shown by mutableStateOf(false)
    var expanded by mutableStateOf(false)
    /** The chat the sheet shows; null for a new chat. */
    var current by mutableStateOf<String?>(null)
    /** A Drive chat's work finished while the sheet was closed: the button's check, until it is pressed. */
    var updated by mutableStateOf(false)
        private set
    var here by mutableStateOf<DriveChatHere?>(null)
    /** Presses whose answer is still out, by group or question id; and the last refusal a card shows. */
    val pressing = mutableStateMapOf<String, Boolean>()
    val failures = mutableStateMapOf<String, String>()
    private var seenRevision by mutableIntStateOf(0)
    private val preferences = app.getSharedPreferences("orbit.driveChat", Context.MODE_PRIVATE)
    private val seenKey = "seen.${handle.account.server}.${handle.account.userId}"
    private val seenInMemory = preferences.getStringSet(seenKey, emptySet()).orEmpty().toMutableSet()
    private val shownByScope = mutableMapOf<String, MutableSet<String>>()

    val working get() = list?.fab?.working == true
    val needsYou get() = (list?.fab?.needsYou ?: 0) + DriveChatLogic.needYou(groups.values.flatten(), questions.values.flatten())
    val fab get() = DriveChatLogic.fab(needsYou, working, updated)

    /** The chats read again, and the changes and questions of the open ones (the first 20) and of the one on the sheet. */
    suspend fun refresh() {
        val read = try { api.list() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return }
        val wasWorking = working
        list = read
        if (wasWorking && !read.fab.working && !shown) updated = true
        val ids = (read.chats.filter { it.open }.take(20).map { it.sessionId } + listOfNotNull(current)).distinct()
        for (id in ids) {
            runCatching { api.groups(id) }.getOrNull()?.let { if (groups[id] != it) groups[id] = it }
            runCatching { api.questions(id) }.getOrNull()?.let { if (questions[id] != it) questions[id] = it }
        }
    }

    /** The round button: the sheet up on the chat that needs the owner, else the newest open one, else a new chat. */
    fun open() {
        updated = false
        current = DriveChatLogic.toOpen(list?.chats.orEmpty())
        shown = true
    }

    fun close() { shown = false; expanded = false }

    fun newChat() { current = null }

    /** The folder open and the file open, as a message carries them; null before Drive has said where the owner is. */
    fun context(): DriveChatContext? = here?.let { DriveChatContext(it.folderId, listOfNotNull(it.fileId)) }

    /** The line under the composer: `In Scans`, `In Scans · 1 file selected`; null before Drive has said where the owner is. */
    fun scope(l10n: OrbitL10n = app.l10nStore.l10n): String? =
        here?.let { DriveChatCopy.scope(it.folderName, topLevel = it.folderId == null, selected = listOfNotNull(it.fileId).size, l10n = l10n) }

    /** The mark a row carries, shown once (and cleared right away if opened). */
    fun markOf(entryId: String): DriveMark? {
        seenRevision
        val marks = DriveChatLogic.marks(groups.values.flatten())
        val (mark, key) = marks[entryId] ?: marks.entries.firstOrNull { ObjectId.same(it.key, entryId) }?.value ?: return null
        return mark.takeUnless { key in seenInMemory }
    }

    /** Unseen mark keys among [entryIds], in order. */
    fun markedKeys(entryIds: List<String>): List<String> {
        seenRevision
        val marks = DriveChatLogic.marks(groups.values.flatten())
        return entryIds.mapNotNull { entryId ->
            val key = (marks[entryId] ?: marks.entries.firstOrNull { ObjectId.same(it.key, entryId) }?.value)?.second
            key?.takeUnless { it in seenInMemory }
        }
    }

    /** Rows a folder showed: persist their marks once so a return or relaunch does not show them again, while leaving them visible for this visit. */
    fun shown(scopeKey: String, keys: List<String>) {
        val bucket = shownByScope.getOrPut(scopeKey) { mutableSetOf() }
        val added = keys.filter { it !in seenInMemory && it !in bucket }
        if (added.isEmpty()) return
        bucket.addAll(added)
        persistSeen(added)
    }

    /** The owner left [scopeKey]: the marks shown there are now seen in memory too. */
    fun commitShown(scopeKey: String) {
        val keys = shownByScope.remove(scopeKey) ?: return
        if (seenInMemory.addAll(keys)) seenRevision++
    }

    fun opened(entryId: String) {
        val marks = DriveChatLogic.marks(groups.values.flatten())
        val key = (marks[entryId] ?: marks.entries.firstOrNull { ObjectId.same(it.key, entryId) }?.value)?.second ?: return
        if (key in seenInMemory) return
        shownByScope.values.forEach { it.remove(key) }
        seenInMemory.add(key)
        persistSeen(listOf(key))
        seenRevision++
    }

    private fun persistSeen(keys: List<String>) {
        val stored = preferences.getStringSet(seenKey, emptySet()).orEmpty()
        preferences.edit { putStringSet(seenKey, (stored + keys).toList().takeLast(500).toSet()) }
    }

    /** Undo, Apply, Keep both and Replace: pressed once while out; the chat's changes and the folder read again after. */
    fun press(id: String, act: suspend () -> Unit) {
        if (pressing[id] == true) return
        pressing[id] = true; failures.remove(id)
        scope.launch {
            try { act(); changedDrive() }
            catch (cancel: CancellationException) { throw cancel }
            catch (e: Exception) { failures[id] = directoryError(e) }
            finally { pressing.remove(id); refresh() }
        }
    }
}

/**
 * Top-bar trailing Chat toggle for Drive folder and file pages
 * (docs/mocks/page-chat-trigger/02-mobile-decisions-board.html).
 */
@Composable
internal fun DriveChatButton(store: DriveStore) {
    val l10n = LocalOrbitL10n.current
    val chats = store.chat
    val uploads by store.uploads.items.collectAsState()
    val working = chats.working ||
        uploads.any { it.state != DriveUploadState.DONE } ||
        store.syncs.any { it.running }
    val count = chats.needsYou + store.syncs.count { it.needsHandling }
    val label = when {
        count > 0 -> l10n.t(Drive.chatAgentLabelWithState, mapOf("state" to DriveChatCopy.fabNeedsYou(count, l10n)))
        working -> l10n.t(Drive.chatAgentLabelWithState, mapOf("state" to DriveChatCopy.fabWorking(l10n)))
        chats.updated && !chats.shown -> l10n.t(Drive.chatAgentLabelWithState, mapOf("state" to DriveChatCopy.fabUpdated(l10n)))
        else -> l10n.t(Drive.chatAgentLabel)
    }
    PageChatButton(
        open = chats.shown,
        working = working,
        needsYouCount = count,
        updated = chats.updated,
        label = label,
        onClick = { if (chats.shown) chats.close() else chats.open() },
        buttonTag = "drive-chat-button",
        workingTag = "drive-chat-working",
        countTag = "drive-chat-count",
        updatedTag = "drive-chat-updated",
    )
}

/**
 * Drive's page chat sheet layer: keeps the chat list fresh and renders the non-modal sheet while open.
 * Trash and Storage host none.
 */
@Composable
internal fun DriveChatLayer(store: DriveStore, api: DirectoryApi, data: DirectoryData, open: (OrbitRoute) -> Unit) {
    val chats = store.chat
    // The chats read while a Drive page is up: every few seconds while one works, else twice a minute. Off the frame clock.
    LaunchedEffect(chats) {
        while (true) {
            chats.refresh()
            withContext(Dispatchers.Default) { delay(if (chats.working || chats.shown) 5_000L else 30_000L) }
        }
    }
    if (!chats.shown) return
    Box(Modifier.fillMaxSize()) {
        ChatSheet(chats.expanded, { chats.expanded = it }, chats::close) {
            DriveChatSheetBody(store, api, data, open)
        }
    }
}

@Composable
private fun ColumnScope.DriveChatSheetBody(store: DriveStore, api: DirectoryApi, data: DirectoryData, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val origin = remember(l10n) { driveChatOrigin(l10n) }
    val chats = store.chat
    val app = store.app
    val handle = store.handle
    val rows = chats.list?.chats.orEmpty()
    val current = chats.current
    val row = current?.let { id -> rows.firstOrNull { ObjectId.same(it.sessionId, id) } }
    ChatSheetHeader(origin, title = if (current == null) origin.newChat else row?.title?.ifBlank { null } ?: origin.newChat,
        history = rows.map { ChatHistoryRow(it.sessionId, it.title.ifBlank { origin.newChat }, chatDetail(it, l10n)) }, current = current,
        newChat = chats::newChat, pick = { chats.current = it },
        openSession = current?.let { id -> { chats.close(); open(OrbitRoute(Destination.SESSION, id, origin = Origin.LINK)) } }, close = chats::close)
    val scope: @Composable () -> Unit = { DriveChatScope(chats) }
    val door = remember(chats) {
        ChatDoor(listOf("drive", "chats"), createBody = { text, turnId, config, attachments ->
            DriveChatLogic.createBody(text, turnId, chats.context(), config, attachments)
        }, turnExtra = { DriveChatLogic.turnContext(chats.context()) })
    }
    Box(Modifier.weight(1f).fillMaxWidth()) {
        if (current == null) DriveNewChat(store, door, scope, open)
        else {
            val composer = remember(app, handle, current) { app.composer(handle, current) }
            DisposableEffect(composer) { composer.door = door; onDispose { if (composer.door === door) composer.door = null } }
            val cards = driveChatCards(chats, current, row?.working == true)
            key(current) {
                SessionReader(app, handle, OrbitRoute(Destination.SESSION, current, origin = Origin.LINK), api, data, open = { next ->
                    // A link to a Drive file or folder leaves the sheet up at half height over it (board ③ note: the chat stays open).
                    if (next.isDrive) chats.expanded = false
                    open(next)
                }, chat = ReaderChat(origin.placeholder, scope, cards))
            }
        }
    }
}

private fun chatDetail(row: DriveChatRow, l10n: OrbitL10n): String? = when {
    row.needsYou > 0 -> DriveChatCopy.fabNeedsYou(row.needsYou, l10n)
    row.working -> DriveChatCopy.fabWorking(l10n)
    row.completed -> l10n.t(Drive.chatStatusCompleted)
    !row.open -> l10n.t(Drive.chatStatusEnded)
    else -> null
}

/** The grey line under the composer (board drive-chat 03 ② ④): the folder and the file a message carries, in place of chips. */
@Composable
private fun DriveChatScope(chats: DriveChats) {
    val l10n = LocalOrbitL10n.current
    val text = chats.scope(l10n) ?: return
    ChatScopeLine(text, R.drawable.ic_folder, Modifier.testTag("drive-chat-scope"))
}

/**
 * A new chat (board 02-runs-on-cloud, 03 ②): drawn from `cloud.state`. Where Orbit Cloud takes the chat — only the examples, over the
 * composer, which starts from `cloud.seed` and whose first message opens the chat through `POST /api/drive/chats` — and where it is
 * asleep, the line that says sending wakes it. Otherwise one frame per refusal, with a button only
 * where it can fix the problem. There is nothing to pick: every Drive chat runs on Orbit Cloud.
 */
@Composable
private fun DriveNewChat(store: DriveStore, door: ChatDoor, scope: @Composable () -> Unit, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val chats = store.chat
    val list = chats.list
    if (list == null) {
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Text(l10n.t(Common.loading), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        return
    }
    when (val frame = DriveChatLogic.frame(list.cloud, l10n)) {
        is DriveChatFrame.Blocked -> DriveChatBlocked(frame) { action ->
            chats.close()
            open(OrbitRoute(Destination.RUNNER, id = if (action == DriveChatAction.OPEN_CLOUD) list.cloud.runnerId else null))
        }
        is DriveChatFrame.Open -> DriveNewChatOpen(store, door, scope, frame.asleep)
    }
}

/** One refusal's frame (board b1–b6): the title, the server's reason when the board draws one, and the one button or link that fixes it. */
@Composable
private fun DriveChatBlocked(frame: DriveChatFrame.Blocked, go: (DriveChatAction) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxSize().padding(24.dp).testTag("drive-chat-blocked"), verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally) {
        Text(frame.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, modifier = Modifier.testTag("drive-chat-blocked-title"))
        frame.note?.let { Text(it, Modifier.padding(top = 8.dp).testTag("drive-chat-blocked-note"), fontSize = 15.sp, textAlign = TextAlign.Center,
            color = MaterialTheme.colorScheme.onSurfaceVariant) }
        frame.action?.let { action ->
            if (action == DriveChatAction.SET_UP) Button(onClick = { go(action) }, Modifier.padding(top = 16.dp).testTag("drive-chat-action")) { Text(action.label(l10n)) }
            else TextButton(onClick = { go(action) }, Modifier.padding(top = 8.dp).testTag("drive-chat-action")) { Text(action.label(l10n)) }
        }
    }
}

@Composable
private fun DriveNewChatOpen(store: DriveStore, door: ChatDoor, scope: @Composable () -> Unit, asleep: Boolean) {
    val l10n = LocalOrbitL10n.current
    val origin = remember(l10n) { driveChatOrigin(l10n) }
    val chats = store.chat
    val app = store.app
    val handle = store.handle
    val list = chats.list!!
    val management = remember(handle) { io.orbitd.android.management.ManagementApi(app.session, handle, app.processScope) }
    val scopeOfSetup = rememberCoroutineScope()
    // The hidden workspace is no row of any list and does not exist before the first chat: the composer reads cloud.seed instead of it.
    val detailOf = remember(list.cloud, list.workspace) { DriveChatLogic.composerDetail(list.cloud, list.workspace) }
    val target = remember(detailOf) { DraftTarget("", chat = "drive", detail = detailOf) }
    val model = remember(handle, target.key) { app.composer(handle, target.key, target) }
    DisposableEffect(model) { model.door = door; onDispose { if (model.door === door) model.door = null } }
    val state by model.state.collectAsState()
    // The first message made the chat: the sheet goes on in it, as the web's panel does.
    LaunchedEffect(state.draft.createdSessionId, state.acknowledgementPending) {
        state.draft.createdSessionId?.takeUnless { state.acknowledgementPending }?.let { id ->
            chats.current = id
            model.consumeCreated()
            chats.refresh()
        }
    }
    val dismissKeyboard = rememberDismissKeyboard()
    Column(Modifier.fillMaxSize()) {
        // The examples stand at the foot of the body, just over the box (board drive-chat 03 ②).
        Box(Modifier.weight(1f).fillMaxWidth().dismissKeyboardOnTap(dismissKeyboard), contentAlignment = Alignment.BottomCenter) {
            if (state.draft.text.isEmpty()) ChatExamples(origin, useExample = { model.edit(it, it.length, it.length) },
                Modifier.verticalScroll(rememberScrollState()))
        }
        if (state.draft.pending == null) TeamMachinePrivateNotice(management, list.cloud.teamShared, list.cloud.canEnsureOwnMachine) {
            scopeOfSetup.launch { chats.refresh(); app.realtime.refreshDirectory() }
        }
        if (asleep) Text(DriveChatCopy.cloudAsleep(l10n), Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp).testTag("drive-chat-asleep"),
            fontSize = 14.sp, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val session = remember(detailOf) { SessionState(target.key, snapshot = SessionSnapshot(detailOf, emptyList(), emptyList(), emptyList(), emptyMap()), fresh = true) }
        Box(Modifier.heightIn(max = 320.dp)) {
            SessionComposer(app, handle, target.key, session, target, placeholder = origin.placeholder)
        }
        scope()
    }
}

/** The chat's cards for the conversation: each change group and overwrite question, oldest first, placed with its turn. */
@Composable
private fun driveChatCards(chats: DriveChats, sessionId: String, working: Boolean): List<ReaderChatCard> {
    val groups = chats.groups.entries.firstOrNull { ObjectId.same(it.key, sessionId) }?.value.orEmpty()
    val questions = chats.questions.entries.firstOrNull { ObjectId.same(it.key, sessionId) }?.value.orEmpty()
    val waking = working && chats.list?.cloud?.state == "ASLEEP"
    return remember(groups, questions, waking) {
        val made = (groups.map { g -> Triple(g.createdAt, g.turnId, ReaderChatCard("drive-group-${g.id}", g.turnId) { DriveChangesCard(chats, g) }) } +
            questions.map { q -> Triple(q.createdAt, q.turnId, ReaderChatCard("drive-question-${q.id}", q.turnId) { DriveReplaceCard(chats, q) }) })
            .sortedBy { it.first }.map { it.third }
        // A message sent while Orbit Cloud sleeps waits for it (board c2): said under the conversation, which wakes the runner.
        if (waking) made + ReaderChatCard("drive-waking", "") { DriveChatWaking() } else made
    }
}

/** The line under a message sent while Orbit Cloud is asleep (board c2). */
@Composable
private fun DriveChatWaking() {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp).testTag("drive-chat-waking"), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(DriveChatCopy.cloudWaking(l10n), fontSize = 15.sp, fontWeight = FontWeight.Medium)
        Text(DriveChatCopy.cloudWakingNote(l10n), fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** One turn's changes (board frame 11): the result first, four lines, Show all in the card, Undo for the whole card; Apply when held. */
@Composable
internal fun DriveChangesCard(chats: DriveChats, group: DriveChatChangeGroup) {
    val l10n = LocalOrbitL10n.current
    var all by remember(group.id) { mutableStateOf(false) }
    val lines = DriveChatLogic.lines(group, l10n)
    val shownLines = if (all) lines else lines.take(DriveChatLogic.PREVIEW)
    val pending = group.status == "PENDING"
    val busy = chats.pressing[group.id] == true || group.status == "APPLYING" || group.status == "UNDOING"
    val tone = when (group.status) { "PENDING" -> ChatCardTone.NEEDS_YOU; "DONE" -> ChatCardTone.DONE; else -> ChatCardTone.QUIET }
    ChatCard(DriveChatCopy.changesTitle(l10n), DriveChatLogic.state(group, l10n), tone, Modifier.testTag("drive-changes:${group.status}"), body = {
        if (pending) Text(DriveChatCopy.pending(group.heldItems.size, l10n), fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        shownLines.forEach { line ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(line.kind, Modifier.width(96.dp), fontWeight = FontWeight.Medium, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(line.detail, Modifier.weight(1f), fontSize = 14.sp)
            }
        }
        if (!all && lines.size > shownLines.size) Text(DriveChatCopy.more(maxOf(lines.size, group.total) - shownLines.size, l10n), fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (group.skipped > 0) Text(DriveChatCopy.skipped(group.skipped, l10n), fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        chats.failures[group.id]?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 14.sp) }
    }, actions = if (lines.size <= DriveChatLogic.PREVIEW && !pending && group.status != "DONE") null else ({
        // Side by side, sharing the width (board frame 7 ①); Material's outlined buttons, Apply the filled one.
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (lines.size > DriveChatLogic.PREVIEW) OutlinedButton(onClick = { all = !all }, Modifier.weight(1f).testTag("drive-changes-show-all")) {
                Text(if (all) DriveChatCopy.showLess(l10n) else DriveChatCopy.showAll(l10n))
            }
            if (pending) Button(onClick = { chats.press(group.id) { chats.api.apply(group.sessionId, group.id) } }, Modifier.weight(1f).testTag("drive-changes-apply"),
                enabled = !busy) { Text(DriveChatCopy.apply(l10n)) }
            if (group.status == "DONE" || group.status == "UNDOING") OutlinedButton(onClick = { chats.press(group.id) { chats.api.undo(group.sessionId, group.id) } },
                Modifier.weight(1f).testTag("drive-changes-undo"), enabled = !busy) { Text(if (group.status == "UNDOING") DriveChatCopy.undoing(l10n) else DriveChatCopy.undo(l10n)) }
        }
    }))
}

/** An overwrite the chat would not make on its own (board frame 12): both files, Keep both over Replace, each the card's width. */
@Composable
internal fun DriveReplaceCard(chats: DriveChats, question: DriveChatQuestion) {
    val l10n = LocalOrbitL10n.current
    val open = DriveChatLogic.questionNeedsYou(question)
    val busy = chats.pressing[question.id] == true || question.status == "ANSWERING"
    ChatCard(DriveChatCopy.replaceTitle(l10n), if (open) DriveChatCopy.needsYou(l10n) else null, if (open) ChatCardTone.NEEDS_YOU else ChatCardTone.QUIET,
        Modifier.testTag("drive-replace:${question.status}"), body = {
        QuestionFile(DriveChatCopy.alreadyThere(l10n), question.existing)
        Spacer(Modifier.height(4.dp))
        QuestionFile(DriveChatCopy.incoming(l10n), question.moving)
        DriveChatLogic.answered(question, l10n)?.let { Text(it, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp)) }
        chats.failures[question.id]?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 14.sp) }
    }, actions = if (!open) null else ({
        Button(onClick = { chats.press(question.id) { chats.api.answer(question.sessionId, question.id, "KEEP_BOTH") } }, Modifier.fillMaxWidth()
            .testTag("drive-replace-keep-both"), enabled = !busy) { Text(DriveChatCopy.keepBoth(l10n)) }
        OutlinedButton(onClick = { chats.press(question.id) { chats.api.answer(question.sessionId, question.id, "REPLACE") } }, Modifier.fillMaxWidth()
            .testTag("drive-replace-replace"), enabled = !busy) { Text(DriveChatCopy.replace(l10n)) }
    }))
}

@Composable
private fun QuestionFile(label: String, file: DriveChatQuestionFile) {
    val l10n = LocalOrbitL10n.current
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(file.path, fontSize = 15.sp)
        Text("${DriveLogic.formatSize(file.sizeBytes)} · ${DriveChatLogic.writer(file, l10n)} · ${DriveLogic.formatWhen(file.modifiedAt, l10n = l10n)}", fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
