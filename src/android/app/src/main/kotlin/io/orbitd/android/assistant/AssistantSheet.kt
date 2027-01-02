package io.orbitd.android.assistant

import android.content.ClipboardManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.attachments.importImage
import io.orbitd.android.composer.AttachmentStrip
import io.orbitd.android.composer.ComposerAddMenu
import io.orbitd.android.composer.ComposerAddMenuItem
import io.orbitd.android.composer.ComposerCardShape
import io.orbitd.android.composer.RoundSend
import io.orbitd.android.composer.StagedAttachment
import io.orbitd.android.composer.TOOLBAR_EDGE
import io.orbitd.android.composer.ToolbarPlus
import io.orbitd.android.core.assistant.AssistantAccount
import io.orbitd.android.core.assistant.AssistantLogic
import io.orbitd.android.core.assistant.AssistantRow
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.DirectoryRunner
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.OrbitLinks
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.taskprojects.ShareRootKind
import io.orbitd.android.taskprojects.ShareSheet
import io.orbitd.android.text.openInBrowser
import io.orbitd.android.ui.dismissKeyboardOnTap
import io.orbitd.android.ui.rememberDismissKeyboard
import java.time.Instant

// The Orbit Assistant in the app (board docs/mocks/assistant-native 01 part 3; the web's GuidePanel.tsx and HelpAsk.tsx): the ✦ mark
// the drawer opens it with, and its full-height sheet — the header (board docs/mocks/assistant-history 02 ③), a new conversation, the
// card of past ones and the composer. The conversation
// itself is AssistantConversation.kt, its cards AssistantCards.kt.

/** The assistant's mark: a white ✦ on its gradient (web `.guide-mark`). */
@Composable
fun AssistantMark(size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).background(Brush.linearGradient(listOf(Color(0xFF7B61FF), Color(0xFF3370FF))), RoundedCornerShape(size * 0.3f))
        .clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        Text("✦", color = Color.White, fontSize = (size.value * 0.5f).sp, lineHeight = (size.value * 0.6f).sp)
    }
}

/** The sheet's tones on the board: white and its greys, and in dark a step above the app's black page. */
internal class AssistantTones(val sheet: Color, val bubble: Color, val line: Color, val hint: Color)
@Composable
internal fun assistantTones(): AssistantTones = if (MaterialTheme.colorScheme.surface.luminance() > 0.5f)
    AssistantTones(Color.White, Color(0xFFF1F1F4), Color(0xFFE4E5EA), Color(0x4D3C3C43)) else AssistantTones(Color(0xFF2B2B2E), Color(0xFF38383C), Color(0xFF434347), Color(0x4DEBEBF5))

/** Where the links of an answer go: the web's help center in the browser, one of the app's own pages, or the browser for the rest. */
internal class AssistantLinks(private val server: String, val account: AssistantAccount, private val browse: (String) -> Unit, private val page: (OrbitRoute) -> Unit) {
    /** A path of this server, as [AssistantLogic.resolveLink] and a source name one. */
    fun path(path: String) = follow(server.trimEnd('/') + path)
    fun follow(link: String) {
        val route = OrbitLinks.parse(link, server) ?: OrbitLinks.page(link, server)
        if (route != null) page(route) else if (OrbitLinks.isWebLink(link)) browse(link)
    }
}

/**
 * The assistant's sheet over the drawer and the page, while it is open. It is modal and full height; a pull on its top, its back arrow,
 * a tap outside it and the system back close it, and either back leaves the past conversations first. [runners] and [workspaces] are what an
 * answer's links resolve to, the last used workspace first.
 */
@Composable
fun AssistantLayer(store: AssistantStore, userName: String?, admin: Boolean, runners: List<DirectoryRunner>, workspaces: List<String>, open: (OrbitRoute) -> Unit) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(store.shown) { focus.clearFocus(); keyboard?.hide() }
    BackHandler(enabled = store.shown) { store.back() }
    val links = AssistantLinks(store.handle.account.server, AssistantAccount(admin, runners.map { it.id to (it.online == false) }, workspaces),
        browse = { url -> runCatching { openInBrowser(context, url) } }, page = { route -> store.close(); open(route) })
    val offline = runners.firstOrNull { it.online == false }?.let { it.displayName?.trim()?.ifEmpty { null } ?: it.name }
    AnimatedVisibility(store.shown, enter = fadeIn(), exit = fadeOut()) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.4f)).pointerInput(store) { detectTapGestures { store.close() } }
            .testTag("assistant-scrim"))
    }
    AnimatedVisibility(store.shown, enter = slideInVertically { it }, exit = slideOutVertically { it }) {
        Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars).padding(top = 12.dp), contentAlignment = Alignment.BottomCenter) {
            AssistantSheet(store, userName, offline, links)
        }
    }
}

@Composable
private fun AssistantSheet(store: AssistantStore, userName: String?, offlineMachine: String?, links: AssistantLinks) {
    val l10n = LocalOrbitL10n.current
    val tones = assistantTones()
    var pull by remember { mutableFloatStateOf(0f) }
    val far = with(LocalDensity.current) { 120.dp.toPx() }
    val fast = with(LocalDensity.current) { 800.dp.toPx() }
    val pulled = Modifier.draggable(rememberDraggableState { pull = (pull + it).coerceAtLeast(0f) }, Orientation.Vertical,
        onDragStopped = { velocity -> if (pull > far || velocity > fast) store.close() else pull = 0f })
    var viewer by remember { mutableStateOf<Pair<List<ImageViewerPage>, Int>?>(null) }
    val title = l10n.t(Common.guideTitle)
    Surface(Modifier.fillMaxHeight().widthIn(max = 840.dp).fillMaxWidth().graphicsLayer { translationY = pull }
        .semantics { paneTitle = title }.testTag("assistant-sheet"),
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp), color = tones.sheet, contentColor = MaterialTheme.colorScheme.onSurface) {
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))) {
            Column(pulled) {
                Box(Modifier.fillMaxWidth().height(20.dp).testTag("assistant-handle"), contentAlignment = Alignment.Center) {
                    Box(Modifier.size(32.dp, 4.dp).background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f), RoundedCornerShape(2.dp)))
                }
                AssistantHeader(store)
            }
            HorizontalDivider(color = tones.line)
            val id = store.askId
            Box(Modifier.weight(1f).fillMaxWidth()) {
                Column(Modifier.fillMaxSize()) {
                    Box(Modifier.weight(1f).fillMaxWidth()) {
                        if (id == null) NewConversation(store, userName, offlineMachine)
                        else key(id) { AssistantConversationView(store, id, links) { pages, at -> viewer = pages to at } }
                    }
                    key(id) { AssistantComposer(store) { pages, at -> viewer = pages to at } }
                }
                if (store.history) {
                    // A tap outside the card puts it away.
                    Box(Modifier.fillMaxSize().pointerInput(store) { detectTapGestures { store.history = false } })
                    AssistantHistory(store, Modifier.align(Alignment.TopEnd))
                }
            }
        }
    }
    // Over the sheet: a window of its own, composed after everything it covers.
    viewer?.let { (pages, at) -> ImageViewer(pages, at) { viewer = null } }
}

@Composable
private fun AssistantHeader(store: AssistantStore) {
    val l10n = LocalOrbitL10n.current
    val app = LocalContext.current.applicationContext as OrbitApplication
    val dismissKeyboard = rememberDismissKeyboard()
    val ink = MaterialTheme.colorScheme.onSurfaceVariant
    var sharing by remember { mutableStateOf<String?>(null) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp).padding(bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = store::back, Modifier.testTag("assistant-back")) { Icon(painterResource(R.drawable.ic_chevron_back), l10n.t(Common.guideClose), tint = ink) }
        AssistantMark(26.dp)
        Text(l10n.t(Common.guideTitle), Modifier.weight(1f).padding(start = 10.dp).semantics { heading() }, fontSize = 18.sp, fontWeight = FontWeight.SemiBold,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        // A new conversation has nothing to share yet.
        store.askId?.let { id ->
            IconButton(onClick = { sharing = id }, Modifier.testTag("assistant-share")) { Icon(painterResource(R.drawable.ic_share), l10n.t(Sessions.listShareEllipsis), tint = ink) }
        }
        // The card needs the room the keyboard has.
        IconButton(onClick = { dismissKeyboard(); store.history = !store.history }, Modifier.semantics { selected = store.history }.testTag("assistant-history-button"),
            colors = IconButtonDefaults.iconButtonColors(containerColor = if (store.history) assistantTones().bubble else Color.Transparent)) {
            Icon(painterResource(R.drawable.ic_history), l10n.t(Common.guideHistory), tint = ink)
        }
    }
    sharing?.let { id -> ShareSheet(app, store.handle, ShareRootKind.ASK, id, close = { sharing = null }) }
}

/** What the assistant does, and three questions to start with: pressing one asks it. */
@Composable
private fun NewConversation(store: AssistantStore, userName: String?, offlineMachine: String?) {
    val l10n = LocalOrbitL10n.current
    val first = userName?.trim()?.split(Regex("\\s+"))?.first()?.ifEmpty { null }
    Column(Modifier.fillMaxSize().dismissKeyboardOnTap(rememberDismissKeyboard()).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 32.dp)
        .testTag("assistant-new-conversation")) {
        Text(if (first != null) l10n.t(Common.helpAskGreeting, mapOf("name" to first)) else l10n.t(Common.helpAskHeroTitle),
            Modifier.semantics { heading() }, fontSize = 21.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold)
        Text(l10n.t(Common.helpAskHeroDesc), Modifier.padding(top = 8.dp, bottom = 20.dp), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        val shape = RoundedCornerShape(14.dp)
        AssistantLogic.suggestions(offlineMachine, l10n).forEach { question ->
            Text(question, Modifier.fillMaxWidth().padding(bottom = 10.dp).clip(shape).border(1.dp, assistantTones().line, shape)
                .clickable(enabled = !store.draft().sending, role = Role.Button) { store.suggest(question) }
                .padding(horizontal = 16.dp, vertical = 14.dp).testTag("assistant-suggestion"), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

/** The past conversations, newest first, in a card under ◷: one picked goes on in the sheet, and ＋ starts a new one. Eight rows, then it scrolls. */
@Composable
private fun AssistantHistory(store: AssistantStore, modifier: Modifier) {
    val l10n = LocalOrbitL10n.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(store, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { store.followPast() } }
    val rows = store.past
    val error = store.readErrors[AssistantStore.PAST]
    val name = l10n.t(Common.guideHistory)
    val tones = assistantTones()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(16.dp)
    Surface(modifier.padding(horizontal = 10.dp, vertical = 2.dp).widthIn(max = 340.dp).fillMaxWidth().semantics { paneTitle = name }.testTag("assistant-history"),
        shape = shape, color = tones.sheet, contentColor = MaterialTheme.colorScheme.onSurface, shadowElevation = 12.dp, border = BorderStroke(1.dp, tones.line)) {
        Column(Modifier.padding(8.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(name, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.bodyMedium, color = muted)
                IconButton(onClick = store::newConversation, Modifier.testTag("assistant-new")) {
                    Icon(painterResource(R.drawable.ic_plus), l10n.t(Common.guideNewConversation), Modifier.size(20.dp), tint = muted)
                }
            }
            when {
                rows == null && error == null -> Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp)) }
                rows == null -> Text(error!!, Modifier.padding(10.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                rows.isEmpty() -> Text(l10n.t(Common.guideNoConversations), Modifier.padding(horizontal = 10.dp, vertical = 8.dp), color = muted, style = MaterialTheme.typography.bodyMedium)
                else -> LazyColumn(Modifier.heightIn(max = HISTORY_ROW * 8)) {
                    items(rows, key = { it.id }) { row -> HistoryRow(row, current = row.id == store.askId) { store.show(row.id) } }
                }
            }
        }
    }
}

private val HISTORY_ROW = 48.dp

@Composable
private fun HistoryRow(row: AssistantRow, current: Boolean, open: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().heightIn(min = HISTORY_ROW).clip(RoundedCornerShape(9.dp)).background(if (current) assistantTones().bubble else Color.Transparent)
        .clickable(role = Role.Button, onClick = open).semantics { selected = current }.padding(horizontal = 10.dp).testTag("assistant-history-row"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(painterResource(R.drawable.ic_conversation), null, Modifier.size(18.dp), tint = muted)
        Text(row.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
        Text(AssistantLogic.rowWhen(row, Instant.now(), l10n), maxLines = 1, style = MaterialTheme.typography.bodySmall, color = muted)
    }
}

/** The box: the words, up to four images, where they go, and Send. What is typed and staged is the store's, so it outlives the sheet. */
@Composable
private fun AssistantComposer(store: AssistantStore, view: (List<ImageViewerPage>, Int) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val draft = store.draft()
    var field by remember { mutableStateOf(TextFieldValue(draft.text, TextRange(draft.text.length))) }
    // The store owns the words: sent ones leave the box, and one over the limit stops there.
    LaunchedEffect(draft.text) { if (field.text != draft.text) field = TextFieldValue(draft.text, TextRange(draft.text.length)) }
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(store.focusAsked) { if (store.focusAsked > 0) { store.focusAsked = 0; focus.requestFocus(); keyboard?.show() } }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(AssistantLogic.IMAGES)) { uris ->
        uris.forEach { importImage(context, scope, it, "photo", store::attach, store::refuse) }
    }
    var menu by remember { mutableStateOf(false) }
    val clip = context.getSystemService(ClipboardManager::class.java).primaryClip
    val pasted = clip?.takeIf { it.itemCount > 0 && it.description.hasMimeType("image/*") }?.getItemAt(0)?.uri
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 6.dp, bottom = 10.dp).testTag("assistant-composer")) {
        draft.error?.let { AssistantError(it, Modifier.padding(bottom = 6.dp).testTag("assistant-composer-error")) }
        Column(Modifier.fillMaxWidth().clip(ComposerCardShape).border(1.dp, assistantTones().line, ComposerCardShape)) {
            val pages = draft.images.map { image -> ImageViewerPage(image.id, image.name, image.mime) { image.bytes } }
            AttachmentStrip(draft.images.map { StagedAttachment(it.id, it.name, it.mime, it.bytes.size) },
                uploads = draft.images.filter { it.remoteId == null }.associate { it.id to 0f },
                bytes = { id -> draft.images.first { it.id == id }.bytes },
                open = { att -> view(pages, pages.indexOfFirst { it.key == att.id }) }, remove = { store.detach(it.id) })
            val style = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface)
            val placeholder = l10n.t(if (store.askId == null) Common.helpAskPlaceholder else Common.helpAskFollowUpPlaceholder)
            BasicTextField(field, onValueChange = { field = it; if (it.text != store.draft().text) store.type(it.text) },
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp).focusRequester(focus).testTag("assistant-input")
                    .onPreviewKeyEvent { key ->
                        if (key.type == KeyEventType.KeyDown && key.key == Key.Enter && (key.isCtrlPressed || key.isMetaPressed)) { store.send(); true } else false
                    },
                textStyle = style, cursorBrush = SolidColor(MaterialTheme.colorScheme.primary), maxLines = 6,
                decorationBox = { inner ->
                    Box {
                        if (field.text.isEmpty()) Text(placeholder, style = style, color = assistantTones().hint, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        inner()
                    }
                })
            Row(Modifier.fillMaxWidth().padding(horizontal = (TOOLBAR_EDGE / 2).dp).padding(bottom = 4.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    ToolbarPlus(enabled = !draft.sending, description = l10n.t(Sessions.composerAddImage)) { menu = true }
                    ComposerAddMenu(menu, onDismissRequest = { menu = false }) {
                        pasted?.let { uri -> ComposerAddMenuItem(l10n.t(Sessions.composerMenuPasteImage), R.drawable.ic_clipboard) {
                            menu = false; importImage(context, scope, uri, "paste", store::attach, store::refuse) } }
                        ComposerAddMenuItem(l10n.t(Sessions.composerMenuImage), R.drawable.ic_image) {
                            menu = false; photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                    }
                }
                Text(l10n.t(if (draft.images.isEmpty()) Common.helpAskReadOnly else Common.helpAskImagesLine), Modifier.weight(1f).padding(horizontal = 4.dp),
                    style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                RoundSend(stop = false, waiting = draft.sending, enabled = store.canSend(), label = l10n.t(Common.helpAskSendAria),
                    modifier = Modifier.testTag("assistant-send"), press = store::send)
            }
        }
    }
}
