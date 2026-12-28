package io.orbitd.android.drive

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.core.drive.DriveEntry
import io.orbitd.android.core.drive.DriveLogic
import io.orbitd.android.core.drive.DriveTrashGroup
import io.orbitd.android.core.drive.DriveUsage
import io.orbitd.android.core.drive.StorageUsage
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.wiki.PageBar
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.cancellation.CancellationException
import io.orbitd.android.ui.OrbitDropdownMenu

/**
 * Trash (board frame 11; D6, D11, D17, rule 3): grouped by the folder an item was deleted from and when — one delete is one group,
 * restored whole by Restore all — and the earlier versions of overwritten files. A row's ⋮ has Restore, Restore as a copy (a version)
 * and Delete for good; only Delete for good and Empty ask first. Agents cannot see Trash.
 */
@Composable
internal fun DriveTrashPage(store: DriveStore, route: OrbitRoute) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val actions = remember(store) { DriveActions(context, store, scope, snackbar) }
    var groups by remember { mutableStateOf<List<DriveTrashGroup>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var asking by remember { mutableStateOf<Pair<String, suspend () -> Unit>?>(null) }
    LaunchedEffect(store.revision) {
        runCatching { store.api.trash() }.onSuccess { groups = it; error = null }
            .onFailure { if (groups == null) error = store.failure(l10n.t(Drive.failedReadTrash), it, l10n) }
        store.loadLinks()
    }
    fun run(failureMessage: String, done: String?, call: suspend () -> Unit) {
        scope.launch {
            runCatching { call() }.onSuccess { store.changed(); done?.let { snackbar.showSnackbar(it) } }.onFailure { actions.failed(failureMessage, it) }
        }
    }
    PageBar.Bind(route, l10n.t(Drive.trash), actions = {
        val barL10n = LocalOrbitL10n.current
        if (!groups.isNullOrEmpty()) TextButton(onClick = {
            asking = DriveLogic.emptyTrashMessage(groups!!, barL10n) to { store.api.emptyTrash() }
        }, Modifier.testTag("drive-trash-empty")) { Text(barL10n.t(Drive.empty), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Medium) }
    })
    Box(Modifier.fillMaxSize().testTag("drive-trash")) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
            val shown = groups
            error?.let { item { ErrorBlock(it) { error = null; store.changed() } } }
            if (shown == null && error == null) item { LinearProgressIndicator(Modifier.fillMaxWidth().padding(20.dp)) }
            if (shown != null) {
                item { Crumb(if (shown.isEmpty()) l10n.t(Drive.trashEmptyPeriod) else DriveLogic.trashSummary(shown, l10n)) }
                shown.forEach { group ->
                    item(key = "g:${group.id}") {
                        SectionHeading(DriveLogic.groupHeading(group, l10n = l10n), Modifier.testTag("drive-trash-group:${group.id}")) {
                            TextButton(onClick = {
                                val version = group.version
                                if (version != null) run(l10n.t(Drive.failedRestoreName, mapOf("name" to version.entry.name)), l10n.t(Drive.restoredAsCurrent)) { store.api.restoreVersion(version.id, false) }
                                else run(l10n.t(Drive.failedRestore), DriveLogic.restored(DriveLogic.items(group.itemCount, l10n), group, l10n)) { store.api.restoreGroup(group.id) }
                            }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) { Text(l10n.t(Drive.restoreAll)) }
                        }
                    }
                    val version = group.version
                    if (version != null) item(key = "v:${group.id}") {
                        TrashRow(store, version.entry, AnnotatedString(DriveLogic.versionLine(group, store.writerName(version.writer, l10n), l10n = l10n)),
                            DriveLogic.formatSize(version.sizeBytes), restore = {
                                run(l10n.t(Drive.failedRestoreName, mapOf("name" to version.entry.name)), l10n.t(Drive.restoredAsCurrent)) { store.api.restoreVersion(version.id, false) }
                            }, restoreCopy = {
                                run(l10n.t(Drive.failedRestoreName, mapOf("name" to version.entry.name)), l10n.t(Drive.restoredAsCopy)) { store.api.restoreVersion(version.id, true) }
                            }, deleteForGood = { asking = store.deleteQuestion(group, l10n) to { store.api.deleteGroup(group.id) } })
                    } else items(group.items, key = { "i:${group.id}:${it.id}" }) { entry ->
                        TrashRow(store, entry, AnnotatedString(DriveLogic.trashLine(entry, group, store.writerName(group.actor, l10n), l10n)),
                            if (entry.isFile) DriveLogic.formatSize(entry.sizeBytes) else null, restore = {
                                run(l10n.t(Drive.failedRestoreName, mapOf("name" to entry.name)), DriveLogic.restored(entry.name, group, l10n)) { store.api.restoreItem(group.id, entry.id) }
                            }, restoreCopy = null, deleteForGood = { asking = store.deleteQuestion(group, l10n) to { store.api.deleteGroup(group.id) } })
                    }
                }
                if (shown.isNotEmpty()) item {
                    Text(l10n.t(Drive.trashFoot), Modifier.padding(20.dp), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        DriveSnackbar(snackbar, Modifier.align(Alignment.BottomCenter).padding(12.dp))
    }
    asking?.let { (message, call) ->
        AlertDialog(onDismissRequest = { asking = null }, containerColor = dialogColor(), title = { Text(l10n.t(Drive.deleteForGoodTitle)) },
            text = { Text(message) },
            confirmButton = { TextButton(onClick = { asking = null; run(l10n.t(Drive.failedDeleteForGood), null, call) }, Modifier.testTag("drive-confirm-delete")) {
                Text(l10n.t(Drive.deleteForGood), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { asking = null }) { Text(l10n.t(Common.cancel)) } })
    }
}

/** The question before Delete for good, saying when it ends a share link (§9). */
private fun DriveStore.deleteQuestion(group: DriveTrashGroup, l10n: OrbitL10n = this.l10n): String =
    DriveLogic.deleteForGoodMessage(group, l10n) +
        if (DriveLogic.groupEndsALink(group, links.toList(), ObjectId::same)) " " + l10n.t(Drive.endsAShareLink) else ""

@Composable
private fun TrashRow(store: DriveStore, entry: DriveEntry, line: AnnotatedString, size: String?, restore: () -> Unit,
                     restoreCopy: (() -> Unit)?, deleteForGood: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    var menu by remember { mutableStateOf(false) }
    DriveRow(entry.name, line, Modifier.testTag("drive-trash-row:${entry.name}"), leading = { EntryIcon(DriveLogic.icon(entry)) },
        trailing = size, onLongClick = { menu = true }, onClick = { menu = true }, end = {
            Box {
                IconButton(onClick = { menu = true }, Modifier.size(36.dp)) {
                    Icon(painterResource(R.drawable.ic_more), l10n.t(Drive.actionsForAria, mapOf("name" to entry.name)), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                OrbitDropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem(text = { Text(l10n.t(Drive.restore)) }, onClick = { menu = false; restore() }, modifier = Modifier.testTag("drive-trash-restore"))
                    restoreCopy?.let { DropdownMenuItem(text = { Text(l10n.t(Drive.restoreAsCopy)) }, onClick = { menu = false; it() }) }
                    DropdownMenuItem(text = { Text(l10n.t(Drive.deleteForGood), color = MaterialTheme.colorScheme.error) },
                        onClick = { menu = false; deleteForGood() }, modifier = Modifier.testTag("drive-trash-delete"))
                }
            }
        })
}

/**
 * Storage (board frame 12; D13, D19): the account's total and the drive's share of it, Trash counting until emptied, then what the
 * account keeps besides — with the largest projects and tasks and what each week added. Android had no Settings → Storage; this is it.
 */
@Composable
internal fun DriveStoragePage(store: DriveStore, route: OrbitRoute, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var usage by remember { mutableStateOf<DriveUsage?>(null) }
    var trashCount by remember { mutableStateOf<Int?>(null) }
    var other by remember { mutableStateOf<StorageUsage?>(null) }
    var failed by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(Instant.now()) }
    // The figure, then while the page is up: the age of "as of" every 15 s, and another read while the server says it is stale.
    // A failed read keeps a figure already shown. The wait is wall-clock time, off the frame clock, as the syncs' is.
    LaunchedEffect(store.revision) {
        suspend fun read() {
            try { usage = store.api.usage(); failed = false }
            catch (e: Exception) { if (e is CancellationException) throw e; failed = true }
            now = Instant.now()
        }
        read()
        other = runCatching { store.api.storageUsage() }.getOrNull()
        runCatching { store.api.trash() }.getOrNull()?.let { groups -> trashCount = groups.sumOf { it.itemCount } }
        while (true) {
            withContext(Dispatchers.Default) { delay(15_000L) }
            if (usage?.stale == true) read() else now = Instant.now()
        }
    }
    PageBar.Bind(route, l10n.t(Settings.pageStorage))
    LazyColumn(Modifier.fillMaxSize().testTag("drive-storage"), contentPadding = PaddingValues(bottom = 24.dp)) {
        val shown = usage
        if (shown == null) item {
            if (failed) ErrorBlock(l10n.t(Settings.storageReadFailed), l10n.t(Common.retry)) { failed = false; store.changed() }
            else LinearProgressIndicator(Modifier.fillMaxWidth().padding(20.dp))
        }
        if (shown != null) item {
            Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp).fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(16.dp)).padding(16.dp)) {
                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(DriveLogic.storageSize(shown.totalBytes), fontSize = 30.sp, modifier = Modifier.testTag("drive-storage-total"))
                    Text(l10n.t(Settings.storageInThisAccount), Modifier.padding(bottom = 5.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DriveLogic.storageFreshness(shown, now, refreshFailed = failed, l10n = l10n)?.let { note ->
                    Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (shown.stale == true) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(note, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag("drive-storage-freshness"))
                    }
                }
                val bar = DriveLogic.storageBar(shown)
                val colours = listOf(Color(0xFF0066BE), Color(0xFF8AC6FF), Color(0xFFB4B4BA))
                Row(Modifier.padding(top = 10.dp).fillMaxWidth().height(10.dp).clip(RoundedCornerShape(5.dp)).background(MaterialTheme.colorScheme.outlineVariant)) {
                    listOf(bar.drive, bar.trash, bar.other).zip(colours).forEach { (part, colour) ->
                        if (part > 0.001) Box(Modifier.fillMaxHeight().weight(part.toFloat()).background(colour))
                    }
                    val rest = 1.0 - bar.drive - bar.trash - bar.other
                    if (rest > 0.001) Spacer(Modifier.weight(rest.toFloat()))
                }
                Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    DriveLogic.storageLegend(shown, l10n).zip(colours).forEach { (label, colour) ->
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            Box(Modifier.size(8.dp).background(colour, CircleShape))
                            Text(label, fontSize = 12.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                DriveLogic.storeWarning(shown, l10n)?.let { Text(it, Modifier.padding(top = 10.dp), color = MaterialTheme.colorScheme.error, fontSize = 13.sp) }
            }
        }
        shown?.let { DriveLogic.driveQuota(it, l10n) }?.let { quota -> item { DriveQuotaCard(quota) } }
        // Trash, a step in from Storage as on the web and the iPhone (docs/mocks/drive-mac-android-files-native ⑱): emptying it makes room.
        if (shown != null) item {
            DriveRow(l10n.t(Drive.trash), null, Modifier.testTag("drive-trash-row"), leading = { SmallIcon(R.drawable.ic_trash) },
                trailing = trashCount?.let { DriveLogic.items(it, l10n) }, onClick = { open(OrbitRoute(Destination.DRIVE_TRASH)) },
                end = { Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.padding(end = 12.dp).size(18.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant) })
        }
        val rest = other
        if (rest != null) {
            item { SectionHeading(l10n.t(Settings.storageOtherStorage)) }
            item { StorageRow(l10n.t(Settings.storageEverythingElse), DriveLogic.storedValue(rest, l10n), DriveLogic.everythingElseNote(shown, l10n)) }
            val weeks = rest.weeks.filter { it.bytes > 0 }
            if (weeks.isNotEmpty()) {
                item { SectionHeading(l10n.t(Settings.storageAddedEachWeek)) }
                items(weeks.reversed().take(8), key = { "w:${it.weekStart}" }) { w -> StorageRow(DriveLogic.weekLabel(w.weekStart, l10n), DriveLogic.storageSize(w.bytes)) }
            }
        }
    }
}

/**
 * The account's Drive against its quota (docs/mocks/drive-account-quota/02-storage): "Drive" with its figures and, from 90%, a tag;
 * a bar in the brand colour below 90%, amber from 90%, red when full; and from 90% what happens and how to make room.
 */
@Composable
private fun DriveQuotaCard(quota: DriveLogic.DriveQuotaState) {
    val l10n = LocalOrbitL10n.current
    val colour = when (quota.level) {
        DriveLogic.DriveQuotaState.Level.UNDER -> Color(0xFF0066BE)
        DriveLogic.DriveQuotaState.Level.NEAR -> Color(0xFFC2710C)
        DriveLogic.DriveQuotaState.Level.FULL -> MaterialTheme.colorScheme.error
    }
    Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp).fillMaxWidth()
        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(16.dp)).padding(16.dp).testTag("drive-quota")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(l10n.t(Settings.storageDrive), Modifier.weight(1f), fontSize = 15.sp)
            Text(quota.value, fontSize = DriveMetrics.line,
                color = if (quota.level == DriveLogic.DriveQuotaState.Level.FULL) colour else MaterialTheme.colorScheme.onSurfaceVariant)
            quota.tag?.let {
                Text(it, Modifier.padding(start = 6.dp).background(colour.copy(alpha = 0.12f), RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 1.dp),
                    color = colour, fontSize = 12.sp)
            }
        }
        Box(Modifier.padding(top = 10.dp).fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(MaterialTheme.colorScheme.outlineVariant)) {
            Box(Modifier.fillMaxHeight().fillMaxWidth(quota.fraction.coerceIn(0.0, 1.0).toFloat()).background(colour))
        }
        quota.note?.let { Text(it, Modifier.padding(top = 8.dp), color = colour, fontSize = 13.sp) }
    }
}

@Composable
private fun StorageRow(title: String, value: String, note: String? = null, onClick: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).then(if (onClick != null) Modifier.combinedClickableNoLong(onClick) else Modifier)
        .padding(horizontal = 20.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 15.sp, maxLines = 1)
            note?.let { Text(it, fontSize = 12.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Text(value, fontSize = DriveMetrics.line, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
