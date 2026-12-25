package io.orbitd.android.drive

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.webkit.MimeTypeMap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.attachments.handOffFile
import io.orbitd.android.core.drive.DriveEntry
import io.orbitd.android.core.drive.DriveLogic
import io.orbitd.android.core.drive.DriveShareAnswer
import io.orbitd.android.core.drive.DriveShareCheck
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * The writes and hand-offs a file or folder offers (board frame 4), shared by the folder page and the preview: each press reads its
 * answer back and says what happened in the page's snackbar; Move to Trash asks nothing and offers Undo (D6).
 */
internal class DriveActions(
    private val context: Context,
    private val store: DriveStore,
    private val scope: CoroutineScope,
    private val snackbar: SnackbarHostState,
) {
    private fun say(text: String, action: String? = null, then: (suspend () -> Unit)? = null) {
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            val result = snackbar.showSnackbar(text, action, duration = if (action != null) SnackbarDuration.Long else SnackbarDuration.Short)
            if (result == SnackbarResult.ActionPerformed) then?.invoke()
        }
    }

    fun failed(message: String, error: Throwable) = say(store.failure(message, error))

    fun rename(entry: DriveEntry, name: String, done: (DriveEntry) -> Unit = {}) {
        val l10n = store.l10n
        val trimmed = name.trim()
        if (trimmed == entry.name) return
        DriveLogic.nameProblem(trimmed, l10n)?.let { return say(it) }
        scope.launch {
            runCatching { store.api.rename(entry.id, trimmed) }.onSuccess { done(it); store.changed(); say(DriveLogic.renamed(it.name, l10n)) }
                .onFailure { failed(l10n.t(Drive.failedRename, mapOf("name" to entry.name)), it) }
        }
    }

    fun move(entry: DriveEntry, folderId: String, folderName: String, done: () -> Unit = {}) {
        val l10n = store.l10n
        scope.launch {
            runCatching { store.api.move(entry.id, folderId) }.onSuccess { done(); store.changed(); say(DriveLogic.moved(it.name, folderName, l10n)) }
                .onFailure { failed(l10n.t(Drive.failedMove, mapOf("name" to entry.name)), it) }
        }
    }

    /** Move a selection (⋮ → Select): one snackbar for all of them. */
    fun move(entries: List<DriveEntry>, folderId: String, folderName: String, done: () -> Unit = {}) {
        if (entries.size == 1) return move(entries[0], folderId, folderName, done)
        val l10n = store.l10n
        scope.launch {
            val failure = entries.firstNotNullOfOrNull { entry -> runCatching { store.api.move(entry.id, folderId) }.exceptionOrNull()?.let { entry to it } }
            done(); store.changed()
            if (failure != null) failed(l10n.t(Drive.failedMove, mapOf("name" to failure.first.name)), failure.second)
            else say(DriveLogic.moved(DriveLogic.items(entries.size, l10n), folderName, l10n))
        }
    }

    fun newFolder(parentId: String?, name: String, done: (DriveEntry) -> Unit = {}) {
        val l10n = store.l10n
        val trimmed = name.trim()
        DriveLogic.nameProblem(trimmed, l10n)?.let { return say(it) }
        scope.launch {
            runCatching { store.api.createFolder(parentId, trimmed) }.onSuccess { done(it); store.changed() }
                .onFailure { failed(l10n.t(Drive.failedMakeFolder), it) }
        }
    }

    /** Move to Trash, then a snackbar with Undo, which restores the group it went in (board frame 3). */
    fun trash(entry: DriveEntry, done: () -> Unit = {}) {
        val l10n = store.l10n
        scope.launch {
            runCatching { store.api.moveToTrash(entry.id) }.onSuccess { trashed ->
                done(); store.changed()
                say(DriveLogic.movedToTrash(entry.name, l10n), l10n.t(Drive.changesUndo)) {
                    runCatching { store.api.restoreGroup(trashed.trashGroupId) }.onSuccess { store.changed() }
                        .onFailure { failed(l10n.t(Drive.failedRestoreName, mapOf("name" to entry.name)), it) }
                }
            }.onFailure { failed(l10n.t(Drive.failedMoveToTrash, mapOf("name" to entry.name)), it) }
        }
    }

    /** Move a selection to Trash: one snackbar, whose Undo restores every group they went in. */
    fun trash(entries: List<DriveEntry>, done: () -> Unit = {}) {
        if (entries.size == 1) return trash(entries[0], done)
        val l10n = store.l10n
        scope.launch {
            val groups = mutableListOf<String>()
            var failure: Pair<DriveEntry, Throwable>? = null
            for (entry in entries) {
                runCatching { store.api.moveToTrash(entry.id) }.onSuccess { groups += it.trashGroupId }.onFailure { if (failure == null) failure = entry to it }
            }
            done(); store.changed()
            failure?.let { (entry, error) -> return@launch failed(l10n.t(Drive.failedMoveToTrash, mapOf("name" to entry.name)), error) }
            say(DriveLogic.movedToTrash(DriveLogic.items(entries.size, l10n), l10n), l10n.t(Drive.changesUndo)) {
                groups.forEach { group -> runCatching { store.api.restoreGroup(group) }.onFailure { failed(l10n.t(Drive.failedRestoreItems), it) } }
                store.changed()
            }
        }
    }

    /** Download to the phone's Downloads with the system's download notification, from a short-lived link that needs no login header. */
    fun download(entry: DriveEntry, versionId: String? = null) {
        val l10n = store.l10n
        scope.launch {
            runCatching {
                val link = store.api.downloadLink(entry.id, versionId)
                val base = store.handle.account.server.trimEnd('/')
                val url = base + (if (link.path.startsWith("/")) link.path else "/${link.path}")
                val manager = context.getSystemService(DownloadManager::class.java) ?: error("no download manager")
                manager.enqueue(DownloadManager.Request(Uri.parse(url)).setTitle(entry.name)
                    .setMimeType(mime(entry.name))
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, entry.name))
            }.onSuccess { say(DriveLogic.downloading(entry.name, l10n)) }
                .onFailure { failed(l10n.t(Drive.failedDownload, mapOf("name" to entry.name)), it) }
        }
    }

    /** Send a copy… (Android's share sheet: the file itself, not a link), or Open with… (another app shows it). */
    fun handOff(entry: DriveEntry, action: String) {
        val l10n = store.l10n
        if (entry.sizeBytes > HAND_OFF_LIMIT) return say(l10n.t(Drive.failedHandOffTooLarge, mapOf("name" to entry.name)))
        scope.launch {
            runCatching { handOffFile(context, entry.name, mime(entry.name), store.api.content(entry.id), action) }
                .onFailure { failed(l10n.t(Drive.failedReadFile, mapOf("name" to entry.name)), it) }
        }
    }

    companion object {
        const val HAND_OFF_LIMIT = 60L * 1024 * 1024
        fun mime(name: String): String =
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(DriveLogic.ext(name)) ?: when (DriveLogic.ext(name)) {
                "md", "markdown" -> "text/markdown"
                else -> "application/octet-stream"
            }
    }
}

/** A row's actions as a modal bottom sheet (board frame 4): the entry, then Rename · Move to… · Download · Send a copy… · Share link…
 * · Move to Trash; a folder has Rename, Move to… and Move to Trash. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RowActionsSheet(store: DriveStore, entry: DriveEntry, onDismiss: () -> Unit, rename: () -> Unit, move: () -> Unit,
                             download: () -> Unit, sendCopy: () -> Unit, share: () -> Unit, trash: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = sheetColor(), modifier = Modifier.testTag("drive-row-sheet")) {
        val line = writerLine(store, entry.lastWriter, if (entry.isFile) DriveLogic.formatSize(entry.sizeBytes) else null) {}
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            EntryIcon(DriveLogic.icon(entry))
            Column(Modifier.weight(1f)) {
                Text(entry.name, fontSize = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(AnnotatedString(line.text), fontSize = DriveMetrics.line, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
            }
        }
        HorizontalDivider(Modifier.padding(top = 4.dp, bottom = 6.dp), color = MaterialTheme.colorScheme.outlineVariant)
        SheetItem(R.drawable.ic_edit, l10n.t(Drive.rename), tag = "drive-action-rename") { onDismiss(); rename() }
        SheetItem(R.drawable.ic_move, l10n.t(Drive.moveToEllipsis), tag = "drive-action-move") { onDismiss(); move() }
        if (entry.isFile) {
            SheetItem(R.drawable.ic_download, l10n.t(Drive.download), tag = "drive-action-download") { onDismiss(); download() }
            SheetItem(R.drawable.ic_share, l10n.t(Drive.sendACopy), tag = "drive-action-send") { onDismiss(); sendCopy() }
            SheetItem(R.drawable.ic_link, l10n.t(Drive.shareLink), tag = "drive-action-share") { onDismiss(); share() }
        }
        SheetItem(R.drawable.ic_trash, l10n.t(Drive.moveToTrash), danger = true, tag = "drive-action-trash") { onDismiss(); trash() }
        Spacer(Modifier.height(12.dp))
    }
}

/** Rename and New folder: a Material dialog with the name selected up to its extension. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NameDialog(title: String, initial: String, confirm: String, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val stem = initial.lastIndexOf('.').takeIf { it > 0 } ?: initial.length
    var value by remember { mutableStateOf(TextFieldValue(initial, TextRange(0, stem))) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    val problem = DriveLogic.nameProblem(value.text, l10n).takeIf { value.text.isNotEmpty() }
    BasicAlertDialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(28.dp), color = dialogColor()) {
            Column(Modifier.padding(24.dp)) {
                Text(title, fontSize = 22.sp, modifier = Modifier.padding(bottom = 16.dp))
                OutlinedTextField(value, { value = TextFieldValue(it.text.replace("\n", ""), it.selection, it.composition) },
                    Modifier.fillMaxWidth().focusRequester(focus).testTag("drive-name-field"), label = { Text(l10n.t(Drive.colName)) }, isError = problem != null)
                problem?.let { Text(it, Modifier.padding(top = 6.dp), color = MaterialTheme.colorScheme.error, fontSize = 12.sp) }
                Row(Modifier.fillMaxWidth().padding(top = 20.dp), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text(l10n.t(Common.cancel)) }
                    TextButton(enabled = DriveLogic.nameProblem(value.text, l10n) == null, onClick = { onDone(value.text.trim()) },
                        modifier = Modifier.testTag("drive-name-confirm")) { Text(confirm) }
                }
            }
        }
    }
}

/**
 * Share link… (board frames 10 and 01-ios 9): the secret scan first; with nothing found the link is made straight away, else a
 * Material dialog names what it found, masked, with Share anyway in the warning colour (D18 warns, never blocks). Then the link with
 * Copy and Stop sharing.
 */
@Composable
internal fun ShareDialog(store: DriveStore, entry: DriveEntry, onDismiss: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var check by remember { mutableStateOf<DriveShareCheck?>(null) }
    var answer by remember { mutableStateOf<DriveShareAnswer?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var making by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    fun make() {
        making = true
        scope.launch {
            runCatching { store.api.share(entry.id) }.onSuccess { answer = it; store.loadLinks() }
                .onFailure { error = store.failure(l10n.t(Drive.failedMakeLink), it, l10n) }
            making = false
        }
    }
    LaunchedEffect(entry.id) {
        runCatching { store.api.shareCheck(entry.id) }.onSuccess { check = it; if (it.warnings.isEmpty()) make() }
            .onFailure { error = store.failure(l10n.t(Drive.failedCheckFile), it, l10n) }
    }
    val warned = check?.warnings?.isNotEmpty() == true && answer == null
    val (warnText, warnBack) = warningColors()
    AlertDialog(onDismissRequest = onDismiss, containerColor = dialogColor(), modifier = Modifier.testTag("drive-share-dialog"),
        icon = if (warned) ({ Icon(painterResource(R.drawable.ic_warning), null, tint = warnText) }) else null,
        title = { Text(DriveLogic.shareTitle(entry.name, l10n), textAlign = if (warned) TextAlign.Center else TextAlign.Start) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(l10n.t(Drive.shareDescription), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.5.sp)
                val shown = check
                when {
                    error != null -> Text(error!!, Modifier.padding(top = 14.dp), color = MaterialTheme.colorScheme.error)
                    shown == null || (making && answer == null && !warned) -> Row(Modifier.padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text(if (shown == null) l10n.t(Drive.shareChecking) else l10n.t(Drive.shareMaking), Modifier.padding(start = 10.dp), fontSize = 14.sp)
                    }
                    warned -> Column(Modifier.padding(top = 14.dp).fillMaxWidth().background(warnBack, RoundedCornerShape(12.dp))
                        .padding(horizontal = 14.dp, vertical = 12.dp).testTag("drive-share-secrets")) {
                        Text(l10n.t(Drive.shareSecretsHeading), color = warnText, fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
                        shown.warnings.forEach { w ->
                            Row(Modifier.padding(top = 4.dp)) {
                                Text(DriveLogic.shapeLabel(w.kind), Modifier.weight(1f), color = warnText, fontSize = 13.sp)
                                Text(DriveLogic.warningLine(w, l10n), color = warnText, fontSize = 13.sp, fontFamily = FontFamily.Monospace)
                            }
                        }
                        Text(l10n.t(Drive.shareSecretsFoot), Modifier.padding(top = 6.dp), color = warnText, fontSize = 13.5.sp)
                        if (shown.partial) Text(DriveLogic.partialNote(shown.checkedBytes, l10n), Modifier.padding(top = 4.dp), color = warnText, fontSize = 12.sp)
                    }
                    answer != null -> {
                        val url = DriveLogic.publicUrl(answer!!.link, store.handle.account.server)
                        Row(Modifier.padding(top = 14.dp).fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp))
                            .padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(painterResource(R.drawable.ic_link), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                            Text(url, Modifier.weight(1f).padding(horizontal = 8.dp).testTag("drive-share-url"), fontFamily = FontFamily.Monospace,
                                fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            TextButton(onClick = { clipboard.setText(AnnotatedString(url)); copied = true }) {
                                Text(if (copied) l10n.t(Drive.linkCopied) else l10n.t(Drive.copyLink))
                            }
                        }
                        if (answer!!.partial) Text(DriveLogic.partialNote(answer!!.checkedBytes, l10n), Modifier.padding(top = 6.dp), fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        },
        confirmButton = {
            when {
                warned -> TextButton(enabled = !making, onClick = ::make, modifier = Modifier.testTag("drive-share-anyway")) {
                    Text(l10n.t(Drive.shareAnyway), color = warnText)
                }
                answer != null -> TextButton(onClick = onDismiss) { Text(l10n.t(Common.done)) }
                else -> {}
            }
        },
        dismissButton = {
            if (answer != null) TextButton(onClick = {
                val link = answer!!.link
                scope.launch { runCatching { store.api.stopSharing(link.id) }; store.loadLinks(); onDismiss() }
            }) { Text(l10n.t(Drive.stopSharing), color = MaterialTheme.colorScheme.error) }
            else TextButton(onClick = onDismiss) { Text(l10n.t(Common.cancel)) }
        })
}

internal val ShareSend = Intent.ACTION_SEND
internal val ShareView = Intent.ACTION_VIEW
