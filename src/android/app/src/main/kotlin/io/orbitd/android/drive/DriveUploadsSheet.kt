package io.orbitd.android.drive

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.R
import io.orbitd.android.core.drive.DriveLogic
import io.orbitd.android.core.drive.DriveSync
import io.orbitd.android.core.drive.DriveUploadItem
import io.orbitd.android.core.drive.DriveUploadState
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.i18n.LocalOrbitL10n

/**
 * The uploads sheet (board frame 7): the owner's uploads with their bars and Pause, and each agent's directory sync as one row with
 * Agent sync and no Pause — the same words and states as iPhone frames 16-17. A sync that ended with failures links Details (frame 15).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UploadsSheet(store: DriveStore, openSession: (String) -> Unit, openFolder: (String?, String) -> Unit, onDismiss: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val uploads by store.uploads.items.collectAsState()
    var details by remember { mutableStateOf<DriveSync?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = sheetColor(), modifier = Modifier.testTag("drive-uploads-sheet")) {
        Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(l10n.t(Drive.uploads), Modifier.weight(1f), fontSize = 16.sp, fontWeight = FontWeight.Medium)
            TextButton(onClick = { store.clearFinished() }, enabled = uploads.any { it.state == DriveUploadState.DONE } || store.syncs.any { !it.running }) {
                Text(l10n.t(Drive.clearFinished))
            }
        }
        if (uploads.isEmpty() && store.syncs.isEmpty())
            Text(l10n.t(Drive.uploadNothingUploading), Modifier.padding(horizontal = 24.dp, vertical = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 560.dp)) {
            items(uploads, key = { "u:${it.id}" }) { UploadRow(store, it) }
            items(store.syncs.toList(), key = { "s:${it.id}" }) { SyncRow(store, it, openSession) { details = it } }
        }
        Spacer(Modifier.height(16.dp))
    }
    details?.let { sync -> SyncDetails(sync, openSession, openFolder = { onDismiss(); openFolder(sync.destEntryId, DriveLogic.folderLabel(sync.destPath, l10n)) }) { details = null } }
}

@Composable
private fun UploadRow(store: DriveStore, upload: DriveUploadItem) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 10.dp, bottom = 10.dp).testTag("drive-upload-row:${upload.name}")) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            EntryIcon(DriveLogic.icon(upload.name))
            Column(Modifier.weight(1f)) {
                Text(DriveLogic.uploadTitle(upload), fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(DriveLogic.uploadStatus(upload, l10n), fontSize = DriveMetrics.line, maxLines = 2,
                    color = if (upload.state == DriveUploadState.FAILED) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
            }
            when {
                upload.pausable -> IconButton(onClick = { store.uploads.pause(upload.id) }) {
                    Icon(painterResource(R.drawable.ic_pause), l10n.t(Drive.uploadPause), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                upload.resumable -> IconButton(onClick = { store.uploads.resume(upload.id); DriveUploads.start(store.app) }) {
                    Icon(painterResource(R.drawable.ic_play), l10n.t(Drive.uploadResume), tint = MaterialTheme.colorScheme.primary)
                }
                upload.state == DriveUploadState.DONE -> Icon(painterResource(R.drawable.ic_check), null, Modifier.padding(12.dp),
                    tint = MaterialTheme.colorScheme.primary)
            }
        }
        if (upload.state != DriveUploadState.DONE) ThinBar(upload.percent / 100f, Modifier.padding(start = 46.dp, end = 12.dp, top = 8.dp))
    }
}

@Composable
private fun SyncRow(store: DriveStore, sync: DriveSync, openSession: (String) -> Unit, details: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val failures = DriveLogic.syncHasFailures(sync)
    val link = TextLinkStyles(SpanStyle(color = MaterialTheme.colorScheme.primary))
    Column(Modifier.fillMaxWidth().then(if (failures) Modifier.combinedClickableNoLong(details) else Modifier)
        .padding(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 10.dp).testTag("drive-sync-row:${sync.sourceName}")) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            EntryIcon(DriveLogic.Icon.FOLDER)
            Column(Modifier.weight(1f)) {
                Text(DriveLogic.syncTitle(sync), fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val status = DriveLogic.syncStatus(sync, store.syncRates[sync.id], l10n)
                val error = MaterialTheme.colorScheme.error
                val failedPhrase = l10n.t(Drive.syncFailedCount, mapOf("count" to sync.failedCount))
                Text(buildAnnotatedString {
                    val failedAt = if (sync.status == "DONE" && sync.failedCount > 0) status.indexOf(failedPhrase) else -1
                    if (failedAt >= 0) {
                        append(status.substring(0, failedAt))
                        withStyle(SpanStyle(color = error)) { append(failedPhrase) }
                        append(status.substring(failedAt + failedPhrase.length))
                    } else if (sync.status == "FAILED") withStyle(SpanStyle(color = error)) { append(status) } else append(status)
                    if (failures) {
                        append(" · ")
                        withLink(LinkAnnotation.Clickable("details", link) { details() }) { append(l10n.t(Drive.details)) }
                    }
                }, fontSize = DriveMetrics.line, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (sync.running) AgentSyncChip()
            else if (failures) Icon(painterResource(R.drawable.ic_warning), null, tint = warningColors().first)
        }
        if (sync.running) {
            ThinBar(DriveLogic.syncFraction(sync)?.toFloat(), Modifier.padding(start = 46.dp, top = 8.dp))
            val current = sync.currentPath
            val session = sync.session
            if (current != null || session != null) Text(buildAnnotatedString {
                current?.let { append(it) }
                if (current != null && session != null) append(" · ")
                session?.let { s -> withLink(LinkAnnotation.Clickable("session", link) { openSession(s.id) }) { append(s.title) } }
            }, Modifier.padding(start = 46.dp, top = 6.dp), fontSize = DriveMetrics.line, color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun AgentSyncChip() {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Icon(painterResource(R.drawable.ic_cloud), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSecondaryContainer)
        Text(l10n.t(Drive.agentSync), fontSize = 12.5.sp, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSecondaryContainer)
    }
}

/** Details of a sync with failures (board frame 15): up to 100 failed paths with their reasons, then "and N more". No Retry: only the
 * agent runs a sync again (S1). Never the runner's local path. */
@Composable
internal fun SyncDetails(sync: DriveSync, openSession: (String) -> Unit, openFolder: () -> Unit, onDismiss: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize().testTag("drive-sync-details"), color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize().systemBarsPadding()) {
                Row(Modifier.fillMaxWidth().height(60.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onDismiss) { Icon(painterResource(R.drawable.ic_close), l10n.t(Common.close)) }
                    Text(DriveLogic.syncDetailsTitle(sync, l10n), Modifier.weight(1f).padding(start = 6.dp), fontSize = 21.sp, maxLines = 1,
                        overflow = TextOverflow.Ellipsis)
                }
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    val summary = DriveLogic.syncDetailsSummary(sync, l10n = l10n)
                    val session = sync.session
                    val link = TextLinkStyles(SpanStyle(color = MaterialTheme.colorScheme.primary))
                    Text(buildAnnotatedString {
                        val at = session?.title?.let { summary.indexOf(it) } ?: -1
                        if (session == null || at < 0) append(summary) else {
                            append(summary.substring(0, at))
                            withLink(LinkAnnotation.Clickable("session", link) { openSession(session.id) }) { append(session.title) }
                            append(summary.substring(at + session.title.length))
                        }
                    }, Modifier.padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 8.dp), fontSize = 15.sp, lineHeight = 22.sp)
                    if (sync.failed.isNotEmpty() || sync.error != null) SectionHeading(l10n.t(Drive.didntUpload))
                    sync.error?.takeIf { sync.failed.isEmpty() }?.let {
                        Text(it, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = MaterialTheme.colorScheme.error, fontSize = DriveMetrics.line)
                    }
                    sync.failed.take(100).forEach { failure ->
                        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp)) {
                            Text(failure.path, fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                            Text(failure.error, fontSize = DriveMetrics.line, color = MaterialTheme.colorScheme.error)
                        }
                    }
                    DriveLogic.syncMoreFailures(sync, l10n)?.let {
                        Text(it, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(onClick = { onDismiss(); openFolder() }, Modifier.weight(1f)) { Text(DriveLogic.openFolder(sync, l10n)) }
                    Button(onClick = onDismiss, Modifier.weight(1f)) { Text(l10n.t(Common.done)) }
                }
            }
        }
    }
}
