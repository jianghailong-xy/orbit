package io.orbitd.android.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.guests.GuestConversation
import io.orbitd.android.core.guests.GuestCopy
import io.orbitd.android.core.guests.GuestImage
import io.orbitd.android.core.guests.GuestView
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.LocalPromptOptimizer
import io.orbitd.android.ui.OrbitDropdownMenu

/**
 * The owner's composer in a guest role (project 3504qZwKVUy7ccEQYo3HR, D1–D3; web `SessionComposer role="guest"`): the same card,
 * text, staged images, ✦ Optimize, Send and its Queue for next turn, drawn from the owner composer's own pieces, sending through the
 * guest door ([GuestConversation]). On for the guest: words, images (Image, Paste image), ✦ Optimize, the quoted message being replied
 * to, ↑/↓ recall of their own messages. Never drawn: permission mode, model, effort, `!` shell, `/` commands, Drive, files, Stop and the
 * usage gauge — in their place one read-only line says the owner's limits (D3).
 */
@Composable
internal fun GuestSessionComposer(model: GuestConversation, view: GuestView, pickImage: () -> Unit, pasteImage: (() -> Unit)?,
    openImage: (GuestImage) -> Unit, notice: String? = null) {
    val l10n = LocalOrbitL10n.current
    var field by remember(model) { mutableStateOf(TextFieldValue(view.draft, TextRange(view.draft.length))) }
    // The model owns the words (a recall, Use, a failed send's words back): the box follows it, the caret at the end.
    LaunchedEffect(view.draft) { if (field.text != view.draft) field = TextFieldValue(view.draft, TextRange(view.draft.length)) }
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var inputFocused by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var editFocus by remember { mutableIntStateOf(0) }
    LaunchedEffect(editFocus) { if (editFocus > 0) { focus.requestFocus(); keyboard?.show() } }
    // A quote picked in the conversation puts the caret in the box, as the web focuses its textarea.
    LaunchedEffect(view.replyTo) { if (view.replyTo != null) focus.requestFocus() }
    val optimizer = view.optimizer
    // The guest's own switch and the server's key (LocalPromptOptimizer); a guest has no `!` or `/`, so any words can be optimized.
    val showsOptimize = optimizer.isOptimizing || (LocalPromptOptimizer.current && field.text.isNotBlank())
    val enabled = !view.sending && !view.gone
    val queueOffered = view.running && view.canSend
    val send = { queue: Boolean -> model.send(queueForNextTurn = queue) }
    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 6.dp)
            .testTag("guest-composer")) {
            val imageErrors = view.images.mapNotNull { it.error }
            if (view.sendError != null || optimizer.failed || view.optimizerLimit != null || notice != null || imageErrors.isNotEmpty()) {
                Column(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    view.sendError?.let { Text(it, Modifier.testTag("guest-composer-error"), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error, maxLines = 6, overflow = TextOverflow.Ellipsis) }
                    imageErrors.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
                    notice?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    if (optimizer.failed) PromptOptimizationFailureLine(retry = model::retryOptimize, dismiss = model::dismissOptimization)
                    view.optimizerLimit?.let { GuestOptimizerLimitLine(it, model::dismissOptimization) }
                }
            }
            Column(Modifier.weight(1f, fill = false).fillMaxWidth().composerCardLift().clip(ComposerCardShape).background(composerCardColor())
                .border(1.dp, composerCardBorder(inputFocused), ComposerCardShape).testTag("composer-card")) {
                view.replyTo?.let { quote -> GuestReplyBanner(quote.text, model::cancelReply) }
                AttachmentStrip(view.images.map { StagedAttachment(it.id, it.name, it.mime, it.size) },
                    uploads = view.images.filter { it.uploading }.associate { it.id to 0f },
                    bytes = { id -> model.imageBytes(id) ?: error(l10n.t(Sessions.composerImageDetached)) },
                    open = { att -> view.images.firstOrNull { it.id == att.id }?.let(openImage) },
                    remove = { att -> model.removeImage(att.id) })
                Box(Modifier.weight(1f, fill = false).fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp)) {
                    val textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface)
                    BasicTextField(field, onValueChange = { next -> field = next; if (next.text != view.draft) model.edit(next.text) },
                        modifier = Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { inputFocused = it.isFocused }
                            .testTag("guest-composer-input")
                            .onPreviewKeyEvent { key ->
                                if (key.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                                val caret = field.selection.start
                                when {
                                    key.key == Key.Enter && (key.isCtrlPressed || key.isMetaPressed) && field.composition == null -> { send(false); true }
                                    key.key == Key.Escape && view.replyTo != null -> { model.cancelReply(); true }
                                    // ↑ on the first line, ↓ on the last: the guest's own earlier messages (web `recallHistory`).
                                    key.key == Key.DirectionUp && field.selection.collapsed && '\n' !in field.text.take(caret) -> model.recall(older = true)
                                    key.key == Key.DirectionDown && field.selection.collapsed && '\n' !in field.text.drop(caret) -> model.recall(older = false)
                                    else -> false
                                }
                            },
                        enabled = enabled, textStyle = textStyle, cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                        minLines = 1, maxLines = 6, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
                        decorationBox = { inner ->
                            Box {
                                if (field.text.isEmpty()) Text(GuestCopy.placeholder(view.ownerName), style = textStyle,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                inner()
                            }
                        })
                }
                // The toolbar: `+` (Image, Paste image) and the owner's limits on the left — where the owner's mode and model sit — then
                // ✦ Optimize and Send.
                Row(Modifier.fillMaxWidth().padding(horizontal = (TOOLBAR_EDGE / 2).dp).padding(bottom = 4.dp).height(48.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box {
                        ToolbarPlus(enabled = enabled, description = l10n.t(Sessions.composerAddImage)) { menu = true }
                        ComposerAddMenu(menu, onDismissRequest = { menu = false }) {
                            pasteImage?.let { paste -> ComposerAddMenuItem(l10n.t(Sessions.composerMenuPasteImage), R.drawable.ic_clipboard) { menu = false; paste() } }
                            ComposerAddMenuItem(l10n.t(Sessions.composerMenuImage), R.drawable.ic_image) { menu = false; pickImage() }
                        }
                    }
                    Text(view.limitsLine, Modifier.weight(1f).padding(horizontal = 4.dp).testTag("guest-limits"),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (showsOptimize) PromptOptimizeButton(busy = optimizer.isOptimizing, enabled = !view.gone, compact = true, press = model::optimize)
                    var queueMenu by remember { mutableStateOf(false) }
                    LaunchedEffect(queueOffered) { if (!queueOffered) queueMenu = false }
                    Box {
                        RoundSend(stop = false, waiting = view.sending && view.uploading, enabled = view.canSend,
                            label = l10n.t(if (view.sending && view.uploading) Sessions.composerUploading else if (view.sending) Sessions.trayStateSending else Sessions.composerSend),
                            modifier = Modifier.testTag("guest-send").holdToOffer(queueOffered) { queueMenu = true }.semantics {
                                if (queueOffered) customActions = listOf(CustomAccessibilityAction(l10n.t(Sessions.trayQueueForNextTurn)) { send(true); true })
                            }, press = { send(false) })
                        OrbitDropdownMenu(queueMenu, onDismissRequest = { queueMenu = false }) {
                            DropdownMenuItem(text = { Text(l10n.t(Sessions.trayQueueForNextTurn)) }, modifier = Modifier.testTag("guest-queue-next-turn"),
                                leadingIcon = { Icon(painterResource(R.drawable.ic_queue_next), null, Modifier.size(16.dp)) },
                                onClick = { queueMenu = false; send(true) })
                        }
                    }
                }
            }
            if (optimizer.offersUndo(view.draft)) PromptOptimizationUndoToast(undo = model::undoOptimization, expired = model::forgetOptimizationUndo)
        }
    }
    optimizer.suggestion?.let { optimization ->
        PromptOptimizationSheet(optimization, optimizer.basedOnEarlierDraft(view.draft), showingPrompt = !optimizer.showingGloss,
            togglePrompt = model::toggleOptimizationGloss, use = model::useOptimization,
            edit = { model.useOptimization(); editFocus++ }, tryAgain = model::retryOptimize, dismiss = model::dismissOptimization)
    }
}

/** What the guest's `+` is called aloud, in English: it holds pictures only. */
internal val GUEST_PLUS_DESCRIPTION get() = ENGLISH.t(Sessions.composerAddImage)

/** The quoted message at the top of the card (web `composer-replyto`): ↩, "Replying to: "…"" on one line, and × to drop it. */
@Composable
private fun GuestReplyBanner(quote: String, cancel: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f)).testTag("guest-reply-to")) {
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Text("↩", style = MaterialTheme.typography.bodySmall, color = muted)
            Text(GuestCopy.replyingTo(quote), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = muted,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            IconButton(onClick = cancel, modifier = Modifier.size(36.dp).testTag("guest-reply-cancel")
                .semantics { contentDescription = GuestCopy.CANCEL_REPLY }) {
                Icon(painterResource(R.drawable.ic_close), null, Modifier.size(14.dp), tint = muted)
            }
        }
        HorizontalDivider(thickness = 1.dp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
    }
}

/** ✦ past the day's cap (D4; web's `limited` card): the server's sentence where the failure line is, and × — no Try again. */
@Composable
private fun GuestOptimizerLimitLine(message: String, dismiss: () -> Unit) {
    val red = MaterialTheme.colorScheme.error
    val words = promptOptimizerWords()
    Row(Modifier.fillMaxWidth().testTag("guest-optimizer-limit")
        .background(red.copy(alpha = 0.08f), RoundedCornerShape(8.dp)).border(1.dp, red.copy(alpha = 0.25f), RoundedCornerShape(8.dp))
        .padding(start = 12.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(message, Modifier.weight(1f).padding(vertical = 8.dp), color = red, style = MaterialTheme.typography.bodySmall)
        IconButton(onClick = dismiss, modifier = Modifier.size(36.dp).semantics { contentDescription = words.dismiss }) {
            Text("✕", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}
