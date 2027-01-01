package io.orbitd.android.reader

import android.content.ClipboardManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.OrbitApplication
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.attachments.importGuestImage
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.guests.GuestConversation
import io.orbitd.android.core.guests.guestStream
import io.orbitd.android.core.guests.GuestCopy
import io.orbitd.android.core.guests.GuestImage
import io.orbitd.android.core.guests.GuestOwnTurn
import io.orbitd.android.core.guests.GuestQueuedTurn
import io.orbitd.android.core.guests.GuestQueuedMessages
import io.orbitd.android.core.guests.GuestReply
import io.orbitd.android.core.guests.live
import io.orbitd.android.composer.GuestSessionComposer
import io.orbitd.android.core.guests.GuestSession
import io.orbitd.android.core.guests.GuestState
import io.orbitd.android.core.guests.GuestTone
import io.orbitd.android.core.guests.SharedWithMe
import io.orbitd.android.core.guests.completed
import io.orbitd.android.core.guests.displayFacts
import io.orbitd.android.core.guests.marks
import io.orbitd.android.core.guests.tone
import io.orbitd.android.core.guests.waiting
import io.orbitd.android.core.guests.word
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.LoadingMessage
import io.orbitd.android.directory.SessionDisplay
import io.orbitd.android.directory.SessionMarkChips
import io.orbitd.android.directory.SessionStateGlyph
import io.orbitd.android.directory.StatusMessage
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.dismissKeyboardOnTap
import io.orbitd.android.ui.rememberDismissKeyboard
import io.orbitd.android.translation.UserTranslationFoot
import io.orbitd.android.wiki.PageBar
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * The guest view (docs/session-guests-design.md §4; boards docs/mocks/share-links/10-session-guests-3 and 11-guest-one-link-2; web
 * `GuestSessionView`): a session someone invited this account to reply in. Its head — the title and `Shared by <owner>` in the bar, the
 * status and a Guest badge under it — over the transcript the guest door projects, drawn by the reader's own rows, read only: no
 * approval, no session menu. A composer that takes words and images (PNG, JPEG, WebP or GIF up to 5 MB, picked or pasted): no mode,
 * model or effort, no `!` shell, no other files. A message is a turn of the owner's session, on the owner's machine; one to an ended
 * session restarts it there. The guest's own messages are headed `You` and the owner's with the owner's name. A 404 at any point is
 * the not-shared state.
 */
@Composable
fun GuestSessionPage(app: OrbitApplication, handle: SessionHandle, route: OrbitRoute, id: String, initial: GuestSession? = null) {
    val auth by app.session.state.collectAsState()
    val myName = (auth as? AuthState.SignedIn)?.user?.name
    val scope = rememberCoroutineScope()
    val model = remember(handle, id, myName) {
        val cache = app.imageCache(handle)
        GuestConversation(app.session, handle, id, myName, scope, initial,
            stream = app.session.guestStream(handle),
            onImageUploaded = { attachmentId, bytes -> cache.seedAttachment(attachmentId, bytes, guestSessionId = id) })
    }
    val view by model.state.collectAsState()
    var retry by remember(model) { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val l10n by rememberUpdatedState(LocalOrbitL10n.current)
    // Followed only while the app is on screen (web: not while the tab is hidden): the guest stream is closed when the page leaves
    // STARTED and opened again from the newest seq read on return (polling, when it cannot be opened).
    LaunchedEffect(model, lifecycle, retry) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.follow() } }
    PageBar.Bind(route, title = if (view.loaded) SharedWithMe.firstLine(view.title) else null,
        subtitle = if (view.loaded) GuestCopy.sharedBy(view.ownerName) else null)
    when {
        view.gone -> NotShared()
        view.error != null && !view.loaded -> Box(Modifier.fillMaxSize().padding(16.dp)) {
            StatusMessage(GuestCopy.COULD_NOT_LOAD, view.error!!) { model.retryLoad(); retry++ }
        }
        !view.loaded -> Box(Modifier.fillMaxSize().padding(16.dp).testTag("guest-loading")) { LoadingMessage(GuestCopy.LOADING) }
        // A turn's images are read through the guest door: the owner's `attachments/:id` answers a guest 404.
        else -> {
            val guestImages by rememberUpdatedState(remember(view.events, id, view.thinkingDrafts, view.textDrafts) {
                sessionImages(view.events, sessionId = id, extraMarkdown = view.thinkingDrafts.values + view.textDrafts.values)
            })
            val guestMeta by rememberUpdatedState(remember(view.events) {
                view.events.flatMap { event ->
                    (event.fields["attachments"] as? kotlinx.serialization.json.JsonArray).orEmpty()
                        .filterIsInstance<kotlinx.serialization.json.JsonObject>()
                }.associateBy { io.orbitd.android.navigation.ObjectId.canonical(it.string("id").orEmpty()) }
            })
            val guestSizes by rememberUpdatedState(remember(view.events) { ImageSizes.of(view.events) })
            CompositionLocalProvider(LocalReaderResources provides remember(handle, id) {
                ReaderResources(app.session, handle, guestSessionId = id, metadata = { source ->
                    guestMeta[io.orbitd.android.navigation.ObjectId.canonical(source.removePrefix("orbit-attachment:"))]?.let {
                        (it.string("name") ?: it.string("fileName") ?: l10n.t(Sessions.composerAttachmentName)) to
                            (it.string("mime") ?: it.string("mimeType") ?: "application/octet-stream")
                    }
                }, images = { guestImages }, imageCache = app.imageCache(handle), imageSize = { ImageSizes.lookup(guestSizes, it) })
            }) {
                GuestConversationView(model)
            }
        }
    }
}

/** What the door answers for every session this account cannot reply in: removed, left, Trash or deleted. */
@Composable
private fun NotShared() {
    Column(Modifier.fillMaxSize().padding(32.dp).testTag("guest-not-shared").semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(GuestCopy.NOT_SHARED, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(8.dp))
        Text(GuestCopy.NOT_SHARED_DETAIL, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center)
    }
}

@Composable
internal fun GuestConversationView(model: GuestConversation) {
    val view by model.state.collectAsState()
    val owner = view.ownerName
    val rows = remember(view.events) { ExchangeFold.fold(Steps.group(transcriptRows(view.events, holdsSteers = false))) }
    val list = rememberLazyListState()
    // Pinned to the newest message until the reader scrolls away from it, as the reader's own list follows.
    var pinned by remember { mutableStateOf(true) }
    LaunchedEffect(list) {
        // Read where a scroll came to rest: one that ended at the newest message pins the list again, one that ended above it lets go.
        snapshotFlow { list.isScrollInProgress }.distinctUntilChanged()
            .collect { scrolling -> if (!scrolling) pinned = !list.canScrollForward }
    }
    val revealed = rememberRevealedReply(model, view.textDrafts, rows, follows = pinned)
    val tail = rows.size + view.thinkingDrafts.size + view.textDrafts.size
    LaunchedEffect(rows.lastOrNull()?.key, tail, view.textDrafts, revealed, view.thinkingDrafts) { if (pinned && tail > 0) list.scrollToItem(tail) }
    val full = remember(model) { FullEvents { model.full(it) } }
    val dismissKeyboard = rememberDismissKeyboard()
    Column(Modifier.fillMaxSize()) {
        GuestHead(view.state)
        CompositionLocalProvider(LocalOwnerHeading provides owner) {
            LazyColumn(Modifier.weight(1f).fillMaxWidth().dismissKeyboardOnTap(dismissKeyboard).testTag("guest-transcript"), state = list,
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                item(key = "older") {
                    if (view.hasOlder) TextButton(enabled = !view.loadingOlder, onClick = { pinned = false; model.older() }) {
                        Text(if (view.loadingOlder) GuestCopy.LOADING else GuestCopy.LOAD_EARLIER)
                    }
                }
                // A guest page names nothing outside the conversation: its links are drawn as their words.
                items(rows, key = { it.key }) { row ->
                    val queued = view.queued[row.event.seq]
                    val held = view.held[row.event.seq]
                    val quote = guestReplyQuote(row.event)
                    if (revealed != null && revealed.seq == row.event.seq) LiveMessage("Assistant", revealed.parent, revealed.text) {}
                    else if (held != null) GuestHeldMessage(held, model)
                    // Someone else's message no runner has taken yet, drawn as its echo will be, with the queue's word under it.
                    else if (view.queuedFromOthers(row.event.seq)) Column(Modifier.fillMaxWidth().testTag("guest-others-queued"),
                        horizontalAlignment = Alignment.End) {
                        TranscriptRowView(row, full, null, {})
                        io.orbitd.android.cards.QueuedWord(GuestQueuedMessages.TAG)
                    }
                    else if (queued != null) Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
                        TranscriptRowView(row, full, null, {})
                        GuestQueuedLine(queued, steering = queued.turnId in view.steering,
                            steer = if (view.running) { { model.steerQueued(queued.turnId) } } else null) { model.cancelQueued(queued.turnId) }
                    }
                    else if (quote == null) TranscriptRowView(row, full, null, {})
                    else Column(Modifier.fillMaxWidth(), horizontalAlignment = if (row.event.type == "user") Alignment.End else Alignment.Start) {
                        TranscriptRowView(row, full, null, {})
                        GuestReplyButton { model.reply(quote) }
                    }
                }
                // The reply as the stream types it out, drawn as the owner's reader draws its live drafts.
                items(view.thinkingDrafts.entries.toList(), key = { "thinking:${it.key}" }) { LiveMessage("Thinking", it.key, it.value, view.thinkingStartedTs[it.key]) {} }
                items(view.textDrafts.entries.toList(), key = { "assistant:${it.key}" }) { LiveMessage("Assistant", it.key, revealed?.takeIf { r -> r.seq == null && r.parent == it.key }?.text ?: it.value) {} }
            }
        }
        GuestComposer(model, view)
    }
}

/** What Reply quotes from a row (web `TranscriptReplyCtx`): a message's words — the guest's own, the owner's, another guest's or the
 * agent's — and none for anything else. A queued or held message offers its own presses instead. */
internal fun guestReplyQuote(event: io.orbitd.android.core.realtime.RunEvent): GuestReply? {
    if (event.type != "user" && event.type != "assistant") return null
    val text = event.body().trim().takeIf { it.isNotEmpty() } ?: return null
    return GuestReply(text, if (event.type == "assistant") "agent" else null)
}

/** "↩ Reply" under a message (web's ↩ beside a bubble's time and "↩ Reply" under an agent reply): quotes it into the composer. */
@Composable
private fun GuestReplyButton(reply: () -> Unit) {
    TextButton(onClick = reply, modifier = Modifier.heightIn(min = 32.dp).testTag("guest-reply")
        .semantics { contentDescription = GuestCopy.REPLY_HELP }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)) {
        Text("↩ ${GuestCopy.REPLY}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The guest's own message held for its translation (board docs/mocks/guest-held-message, frames 5–6; iOS `UserBubbleView` with the
 * owner's own foot): the words the guest wrote in the same grey bubble every send is drawn in, and under it the "Translating…" chip or
 * the failure line with Retry · Send as written · Cancel (`UserTranslationFoot`, the owner's copy). Still pending, so no time. */
@Composable
private fun GuestHeldMessage(turn: GuestOwnTurn, model: GuestConversation) {
    val state = turn.translation ?: return
    Box(Modifier.testTag("guest-held")) {
        UserTurnColumn {
            UserTurnAttachments(turn.attachments.map { SentFile("orbit-attachment:${it.id}", null, it.mime) }, {}, hasFollowingText = turn.content.isNotBlank())
            if (turn.content.isNotBlank()) UserWordsBubble(turn.content, null, {})
            UserTranslationFoot(state, flipped = false, onFlip = {}, retry = { model.retryHeld(turn.turnId) },
                sendAsWritten = { model.sendHeldAsWritten(turn.turnId) }, cancel = { model.cancelHeld(turn.turnId) }, stacked = true)
        }
    }
}

/** The queue's line under a message the guest sent that the runner has not taken yet (web `QueuedTurnMeta`): `Queued for next turn`
 * with Steer — while a turn runs, into it — and Cancel, or `Sending…` for one on its way into the running turn, which cannot be taken
 * back. */
@Composable
private fun GuestQueuedLine(turn: GuestQueuedTurn, steering: Boolean, steer: (() -> Unit)?, cancel: () -> Unit) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.testTag("guest-queued"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (turn.steer || steering) Text(GuestCopy.SENDING_INTO_TURN, style = MaterialTheme.typography.labelSmall, color = secondary)
        else {
            Text(GuestCopy.QUEUED_FOR_NEXT_TURN, style = MaterialTheme.typography.labelSmall, color = secondary)
            steer?.let {
                TextButton(onClick = it, modifier = Modifier.testTag("guest-queued-steer")) {
                    Text(GuestCopy.STEER, style = MaterialTheme.typography.labelSmall)
                }
            }
            TextButton(onClick = cancel, modifier = Modifier.testTag("guest-queued-cancel")) {
                Text(GuestCopy.CANCEL_QUEUED, style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

/** The status pill (web `status-pill`, toned as the public page tones it), the marks and, for a filed session whose state is the
 * facts', Completed (web `SharedSessionStatus`), then the Guest badge. From an older server the pill alone says how it stands. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GuestHead(state: GuestState) {
    val colors = LocalOrbitColors.current
    val shown = SessionDisplay.state(state.displayFacts)
    val tone = state.tone
    val color = when (tone) {
        GuestTone.RUNNING -> colors.running
        GuestTone.AWAITING -> colors.needsYou
        GuestTone.DONE -> colors.success
        GuestTone.FAILED -> MaterialTheme.colorScheme.error
        GuestTone.QUEUED, GuestTone.IDLE, GuestTone.CANCELLED -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("guest-head"),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp),
        itemVerticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.background(color.copy(alpha = 0.12f), RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 4.dp)
            .testTag("guest-status"), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (shown != null) SessionStateGlyph(shown)
            else if (tone == GuestTone.RUNNING) CircularProgressIndicator(Modifier.size(10.dp), color = color, strokeWidth = 1.5.dp)
            else Box(Modifier.size(7.dp).background(color, CircleShape))
            Text(state.word, color = color, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
        }
        // The chips say nothing themselves (a row's value says them), so the head says them here for a screen reader.
        state.marks?.takeIf { it.isNotEmpty() }?.let { marks ->
            SessionMarkChips(marks, Modifier.semantics { contentDescription = marks.joinToString(", ") { it.word } })
        }
        if (shown != null && state.completed) GuestBadge(GuestCopy.COMPLETED, "guest-completed")
        GuestBadge(GuestCopy.GUEST_BADGE, "guest-badge")
    }
    HorizontalDivider()
}

@Composable
private fun GuestBadge(word: String, tag: String) {
    Text(word, Modifier.background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(4.dp))
        .padding(horizontal = 6.dp, vertical = 2.dp).testTag(tag),
        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** The guest's composer (project 3504qZwKVUy7ccEQYo3HR, D1): the owner's composer in a guest role ([GuestSessionComposer]), with the
 * waiting line over it and, for an ended session, that a message restarts it on the owner's machine under it. The picker, paste and
 * staged rows are the owner composer's, uploaded through the guest door. */
@Composable
private fun GuestComposer(model: GuestConversation, view: io.orbitd.android.core.guests.GuestView) {
    val owner = view.ownerName
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf<GuestImage?>(null) }
    var selectionNotice by remember { mutableStateOf<String?>(null) }
    val l10n = LocalOrbitL10n.current
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(5)) { uris ->
        // The older OpenDocument fallback does not enforce Photo Picker's selection count.
        selectionNotice = if (uris.size > 5) l10n.t(Sessions.composerFirstFivePhotos) else null
        uris.take(5).forEach { importGuestImage(context, scope, model, it, "photo") }
    }
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    val clip = clipboard.primaryClip
    val paste = if (clip != null && clip.itemCount > 0 && clip.description.hasMimeType("image/*")) {
        { clip.getItemAt(0).uri?.let { importGuestImage(context, scope, model, it, "paste") }; Unit }
    } else null
    Column(Modifier.fillMaxWidth()) {
        if (view.state.waiting) Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("guest-waiting")
            .semantics { liveRegion = LiveRegionMode.Polite },
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(7.dp).background(LocalOrbitColors.current.needsYou, CircleShape))
            Text(GuestCopy.waiting(owner), style = MaterialTheme.typography.bodySmall, color = LocalOrbitColors.current.needsYou)
        }
        GuestSessionComposer(model, view, pickImage = { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
            pasteImage = paste, openImage = { preview = it }, notice = selectionNotice)
        if (!view.state.live) Text(GuestCopy.restarts(owner), Modifier.padding(horizontal = 16.dp).padding(bottom = 6.dp).testTag("guest-restarts"),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    preview?.let { image ->
        val startIndex = view.images.indexOfFirst { it.id == image.id }.coerceAtLeast(0)
        ImageViewer(
            pages = view.images.map { img ->
                ImageViewerPage(img.id, img.name, img.mime) { model.imageBytes(img.id) ?: error(l10n.t(Sessions.composerImageDetached)) }
            },
            startIndex = startIndex,
            close = { preview = null },
        )
    }
}
