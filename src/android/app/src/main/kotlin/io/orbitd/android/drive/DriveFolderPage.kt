package io.orbitd.android.drive

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import io.orbitd.android.R
import androidx.activity.compose.BackHandler
import io.orbitd.android.core.drive.DriveEntry
import io.orbitd.android.core.drive.DriveListing
import io.orbitd.android.core.drive.DriveSync
import io.orbitd.android.core.drive.DriveUsage
import io.orbitd.android.core.drive.DriveLogic
import io.orbitd.android.core.drive.DriveUploadState
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.wiki.PageBar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider

/**
 * A folder of Drive (board 04-android frames 2, 3, 5, 7 and 13; docs/mocks/drive-mac-android-files-native ⑤-⑦): full-width Material
 * rows, folders first or in ⋮ → Sort by's order, each file with who last wrote it (rule 6), a folder's row saying what an agent's sync
 * or an upload does in it; at the top level the search field; the list ends with the iPhone's summary line. An extended Upload button
 * that shrinks while the list scrolls; New folder in the bar; ⋮ → Select for Move and Move to Trash on several rows. Trash and Storage
 * are Settings → Storage's. [route]'s id is the folder (null: the drive's root) and its recordId the folder's name.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DriveFolderPage(store: DriveStore, route: OrbitRoute, open: (OrbitRoute) -> Unit, openSession: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val actions = remember(store) { DriveActions(context, store, scope, snackbar) }
    val folderId = route.id
    val root = folderId == null
    var listing by remember { mutableStateOf<DriveListing?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var path by remember { mutableStateOf<String?>(null) }
    var usage by remember { mutableStateOf<DriveUsage?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    var found by remember { mutableStateOf<List<DriveEntry>?>(null) }
    val uploads by store.uploads.items.collectAsState()
    val completed by store.uploads.completedCount.collectAsState()
    LaunchedEffect(folderId, store.revision, completed) {
        runCatching { store.api.folder(folderId) }.onSuccess { read ->
            listing = read; error = null
            store.readCounts(read.entries.filter { it.isFolder }.map { it.id })
        }.onFailure { if (listing == null) error = store.failure(l10n.t(Drive.readFolderFailed), it, l10n) }
        if (root) runCatching { store.api.usage() }.getOrNull()?.let { usage = it }
    }
    LaunchedEffect(folderId) {
        store.loadLinks()
        if (folderId != null) path = runCatching { store.api.entry(folderId).path }.getOrNull()
    }
    LaunchedEffect(query, store.revision) {
        val words = query.trim()
        if (words.isEmpty()) { found = null; return@LaunchedEffect }
        delay(250)
        found = runCatching { store.api.search(words).entries }.getOrNull() ?: emptyList()
    }
    // The agents' syncs, read every few seconds while a Drive page is up: fast while one runs. The wait is wall-clock time, off
    // the frame clock, which a test may run ahead.
    LaunchedEffect(store) {
        while (true) {
            store.readSyncs()
            val wait = if (store.syncs.any { it.running }) 2_000L else 10_000L
            withContext(Dispatchers.Default) { delay(wait) }
        }
    }
    val title = if (root) l10n.t(Drive.title) else listing?.folder?.name ?: route.recordId ?: l10n.t(Drive.title)
    var sheetFor by remember { mutableStateOf<DriveEntry?>(null) }
    var renaming by remember { mutableStateOf<DriveEntry?>(null) }
    var moving by remember { mutableStateOf<DriveEntry?>(null) }
    var sharing by remember { mutableStateOf<DriveEntry?>(null) }
    var naming by remember { mutableStateOf(false) }
    var uploadSheet by remember { mutableStateOf(false) }
    var uploadsSheet by remember { mutableStateOf(false) }
    LaunchedEffect(store.showUploads) { if (store.showUploads) { uploadsSheet = true; store.showUploads = false } }
    var menu by remember { mutableStateOf(false) }
    var syncDetails by remember { mutableStateOf<DriveSync?>(null) }
    // ⋮ → Select (⑦): the bar turns into "N selected"; Move and Move to Trash sit at the bottom.
    var selected by remember(folderId) { mutableStateOf(setOf<String>()) }
    var movingSelected by remember { mutableStateOf<List<DriveEntry>?>(null) }
    val selecting = store.selecting
    fun endSelect() { store.selecting = false; selected = emptySet() }
    DisposableEffect(folderId) {
        onDispose {
            store.selecting = false
            store.chat.commitShown(folderId ?: "root")
        }
    }
    BackHandler(selecting) { endSelect() }
    // The chat's sheet at its full height takes the screen, the bar with it (board frames 11, 12); so does the selection's own bar.
    LaunchedEffect(folderId, title) { store.chat.here = DriveChatHere(folderId, title) }
    PageBar.Bind(route, title, folds = (store.chat.shown && store.chat.expanded) || selecting, actions = {
        val barL10n = LocalOrbitL10n.current
        IconButton(onClick = { naming = true }, Modifier.testTag("drive-new-folder")) { Icon(painterResource(R.drawable.ic_folder_plus), barL10n.t(Drive.newFolder)) }
        Box {
            IconButton(onClick = { menu = true }, Modifier.testTag("drive-menu")) { Icon(painterResource(R.drawable.ic_more), barL10n.t(Drive.more)) }
            OrbitDropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(barL10n.t(Drive.select)) }, modifier = Modifier.testTag("drive-select"),
                    onClick = { menu = false; selected = emptySet(); store.selecting = true })
                OrbitMenuDivider()
                Text(barL10n.t(Drive.sortBy), Modifier.padding(start = 16.dp, top = 8.dp, bottom = 4.dp), fontSize = 12.5.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                DriveLogic.SortKey.entries.forEach { key ->
                    DropdownMenuItem(text = { Text(key.title(barL10n)) }, modifier = Modifier.testTag("drive-sort:${key.title}"),
                        trailingIcon = if (store.sort.key == key) { { Text(if (store.sort.ascending) "↑" else "↓") } } else null,
                        onClick = { menu = false; store.sortBy(key) })
                }
                OrbitMenuDivider()
                // Uploads only while something goes up, waits or failed, or a sync runs or left files behind.
                if (uploads.any { it.state != DriveUploadState.DONE } || store.syncs.any { it.running || it.needsHandling })
                    DropdownMenuItem(text = { Text(barL10n.t(Drive.uploads)) }, onClick = { menu = false; uploadsSheet = true })
                DropdownMenuItem(text = { Text(barL10n.t(Drive.refresh)) }, onClick = { menu = false; store.changed() })
            }
        }
        DriveChatButton(store)
    })

    val folderName = title
    fun uploadTo(requests: suspend () -> List<io.orbitd.android.core.drive.DriveUploadRequest>) {
        scope.launch {
            val picked = withContext(Dispatchers.IO) { runCatching { requests() }.getOrDefault(emptyList()) }
            DriveUploads.add(store.app, store.handle, picked)
        }
    }
    val target = listing?.folder?.id?.takeUnless { root } // the root uploads with no parentId
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris: List<Uri> ->
        uploadTo { DriveUploads.requests(context, uris, target, folderName) }
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris: List<Uri> ->
        uploadTo { DriveUploads.requests(context, uris, target, folderName) }
    }
    val tree = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri: Uri? ->
        uri?.let { uploadTo { DriveUploads.folder(context, it, target, folderName) } }
    }

    val list = rememberLazyListState()
    val entries = remember(listing, store.sort) { DriveLogic.sorted(listing?.entries.orEmpty(), store.sort) }
    val markScope = folderId ?: "root"
    val visibleMarkKeys = if (found != null || listing == null) emptyList() else store.chat.markedKeys(entries.map { it.id })
    LaunchedEffect(markScope, visibleMarkKeys) {
        if (visibleMarkKeys.isNotEmpty()) store.chat.shown(markScope, visibleMarkKeys)
    }
    // A folder row's path, for what goes on in it: the root's rows are "/name"; a subfolder's once its path is read.
    val here = if (root) "/" else path
    fun pathOf(entry: DriveEntry): String? = if (!entry.isFolder) null else here?.let { (if (it == "/") "" else it.trimEnd('/')) + "/" + entry.name }
    val sending = uploads.map { item ->
        val dirs = item.relativePath?.split("/")?.dropLast(1)?.joinToString("/").orEmpty()
        val base = if (item.parentId == null) "/" else if (ObjectId.same(item.parentId, folderId)) here else null
        base?.let { (if (it == "/") "" else it) + "/" + dirs } to item
    }.mapNotNull { (p, item) -> p?.let { it to item } }
    // A row dragged onto a folder: long press lifts it, moving drags it, and letting go without moving opens
    // its actions as before. The folder under the finger is found by its bounds on the page.
    var dragEntry by remember { mutableStateOf<DriveEntry?>(null) }
    var dragAt by remember { mutableStateOf<Offset?>(null) }
    var dropOn by remember { mutableStateOf<DriveEntry?>(null) }
    var pageAt by remember { mutableStateOf(Offset.Zero) }
    val rowAt = remember { mutableStateMapOf<String, Offset>() }
    val folderBounds = remember { mutableStateMapOf<String, Rect>() }
    fun folderUnder(point: Offset): DriveEntry? =
        entries.firstOrNull { it.isFolder && it.id != dragEntry?.id && folderBounds[it.id]?.contains(point) == true }
    fun clearDrag() {
        dragEntry = null
        dragAt = null
        dropOn = null
    }
    fun endDrag(moved: Boolean) {
        val dragged = dragEntry
        val into = dropOn
        if (moved && dragged != null && into != null) actions.move(dragged, into.id, into.name)
        clearDrag()
    }
    val upHere = uploads.filter { it.state != DriveUploadState.DONE && it.relativePath == null &&
        (if (root) it.parentId == null else ObjectId.same(it.parentId, folderId)) }
    // The card counts this phone's uploads only (owner Q3 A); an agent's sync shows on its folder's row.
    val going = uploads.any { it.state == DriveUploadState.UPLOADING || it.state == DriveUploadState.QUEUED }
    Box(Modifier.fillMaxSize().testTag("drive-folder").onGloballyPositioned { pageAt = it.positionInRoot() }) {
        // Room under the rows for Upload and the chat's button over it.
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(top = if (selecting) 64.dp else 0.dp, bottom = 168.dp)) {
            if (!root) item { Crumb(DriveLogic.crumb(path?.split("/")?.filter { it.isNotEmpty() } ?: listOf(title), l10n)) }
            if (root) item { SearchField(query) { query = it } }
            if (going && !selecting) item { UploadsCard(store) { uploadsSheet = true } }
            val searching = found
            if (searching != null) {
                if (searching.isEmpty()) item { Text(l10n.t(Drive.nothingMatches), Modifier.padding(20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                items(searching, key = { "found:${it.id}" }) { entry ->
                    DriveRow(entry.name, AnnotatedString(DriveLogic.searchFolder(entry.folderPath, l10n)), leading = { EntryThumb(store, entry) },
                        trailing = if (entry.isFile) DriveLogic.formatSize(entry.sizeBytes) else null,
                        onClick = { openEntry(entry, open) }, onLongClick = { sheetFor = entry })
                }
                return@LazyColumn
            }
            error?.let { item { ErrorBlock(it) { error = null; store.changed() } } }
            if (listing == null && error == null) item { LinearProgressIndicator(Modifier.fillMaxWidth().padding(20.dp)) }
            items(entries, key = { it.id }) { entry ->
                // A Drive chat's change marks the row until it is opened (board frame 9).
                val mark = store.chat.markOf(entry.id)
                val opening = { store.chat.opened(entry.id); openEntry(entry, open) }
                // Long press lifts the row; let go without moving and its actions open, as before.
                val dragModifier = Modifier.testTag("drive-entry:${entry.name}")
                    .onGloballyPositioned { coords ->
                        rowAt[entry.id] = coords.positionInRoot()
                        if (entry.isFolder) folderBounds[entry.id] = coords.boundsInRoot()
                    }
                    .driveRowDrag(
                        key = entry.id,
                        onLongPress = { start ->
                            dragEntry = entry
                            dragAt = rowAt[entry.id]?.plus(start)
                            dropOn = null
                        },
                        onMove = { local ->
                            val origin = rowAt[entry.id]
                            if (origin != null) {
                                val point = origin + local
                                dragAt = point
                                dropOn = folderUnder(point)
                            }
                        },
                        onEnd = { moved ->
                            if (moved) endDrag(true) else { clearDrag(); sheetFor = entry }
                        },
                    )
                    .alpha(if (dragEntry?.id == entry.id) 0.5f else 1f)
                // While selecting a tap ticks the row, and nothing lifts or opens it.
                val picked = entry.id in selected
                val tick = { selected = if (picked) selected - entry.id else selected + entry.id }
                val rowModifier = if (selecting) Modifier.testTag("drive-entry:${entry.name}") else dragModifier
                val box: @Composable () -> Unit = { Checkbox(picked, { tick() }, Modifier.size(24.dp).testTag("drive-check:${entry.name}")) }
                val activity = pathOf(entry)?.let { DriveLogic.folderActivity(it, store.syncs, sending, l10n) }
                if (entry.isFolder) DriveRow(entry.name, activityLine(activity) ?: AnnotatedString(DriveLogic.folderLine(entry, store.counts[entry.id], l10n = l10n)),
                    rowModifier, leading = { if (selecting) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        box(); EntryIcon(DriveLogic.Icon.FOLDER) } else EntryIcon(DriveLogic.Icon.FOLDER) },
                    selected = picked, progress = (activity as? DriveLogic.FolderActivity.Running)?.fraction?.toFloat(),
                    busy = activity is DriveLogic.FolderActivity.Running,
                    onClick = if (selecting) tick else opening, mark = mark, dropTarget = dropOn?.id == entry.id,
                    end = if (activity is DriveLogic.FolderActivity.Failed) { {
                        IconButton(onClick = { syncDetails = pathOf(entry)?.let { p -> store.syncs.firstOrNull { it.needsHandling && DriveLogic.isIn(it.destPath, p) } } },
                            Modifier.size(36.dp).testTag("drive-activity:${entry.name}")) {
                            Icon(painterResource(R.drawable.ic_warning), l10n.t(Drive.details), tint = Color(0xFFE8830C))
                        }
                    } } else null)
                else DriveRow(entry.name, writerLine(store, entry.lastWriter, DriveLogic.formatWhen(entry.lastWriter.at ?: entry.updatedAt, l10n = l10n), openSession),
                    rowModifier, leading = { if (selecting) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        box(); EntryThumb(store, entry) } else EntryThumb(store, entry) },
                    trailing = DriveLogic.formatSize(entry.sizeBytes), selected = picked, onClick = if (selecting) tick else opening, mark = mark,
                    dropTarget = dropOn?.id == entry.id,
                    end = if (selecting) null else { {
                        IconButton(onClick = { sheetFor = entry }, Modifier.size(36.dp).testTag("drive-more:${entry.name}")) {
                            Icon(painterResource(R.drawable.ic_more), l10n.t(Drive.actionsForAria, mapOf("name" to entry.name)), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    } })
            }
            // A file still going up sits in its folder with its bar (board frame 13).
            items(upHere, key = { "upload:${it.id}" }) { upload ->
                DriveRow(upload.name, AnnotatedString(DriveLogic.uploadingInFolder(upload, l10n)), Modifier.testTag("drive-uploading:${upload.name}"),
                    leading = { EntryIcon(DriveLogic.icon(upload.name)) }, trailing = DriveLogic.formatSize(upload.size),
                    progress = upload.percent / 100f, onClick = { uploadsSheet = true })
            }
            if (listing != null && entries.isEmpty() && upHere.isEmpty() && !root) item {
                Text(l10n.t(Drive.folderEmpty), Modifier.padding(20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            // The iPhone's grey lines (⑮): what the folder holds and, on the top level, what the account uses and where agents see the
            // drive. From 90% of a limit the web's warning takes the figure's place and opens Settings → Storage.
            if (listing != null && (root || entries.isNotEmpty())) item {
                Column(Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 14.dp, bottom = 6.dp).testTag("drive-summary"),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val alert = if (root) DriveLogic.storageAlert(usage, l10n) else null
                    Text(DriveLogic.folderSummary(entries, if (root && alert == null) usage else null, l10n), fontSize = 13.5.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    alert?.let { a ->
                        val tint = if (a.full) MaterialTheme.colorScheme.error else Color(0xFFC2710C)
                        Text(a.text + " ›", Modifier.background(tint.copy(alpha = 0.1f), RoundedCornerShape(8.dp))
                            .clickable { open(OrbitRoute(Destination.DRIVE_STORAGE)) }.padding(horizontal = 12.dp, vertical = 6.dp)
                            .testTag("drive-storage-alert"), color = tint, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                    }
                    if (root) Text(l10n.t(Drive.driveFoot), fontSize = 12.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
        }
        if (selecting) SelectionBar(selected.size, allPicked = entries.isNotEmpty() && selected.size == entries.size, close = ::endSelect,
            all = { selected = if (selected.size == entries.size) emptySet() else entries.map { it.id }.toSet() },
            modifier = Modifier.align(Alignment.TopCenter))
        if (selecting) SelectionActions(enabled = selected.isNotEmpty(), modifier = Modifier.align(Alignment.BottomCenter),
            move = { movingSelected = entries.filter { it.id in selected } },
            trash = { actions.trash(entries.filter { it.id in selected }) { endSelect() } })
        if (!selecting) ExtendedFloatingActionButton(text = { Text(l10n.t(Drive.upload), fontWeight = FontWeight.Medium) },
            icon = { Icon(painterResource(R.drawable.ic_upload), null) }, onClick = { uploadSheet = true },
            expanded = !list.isScrollInProgress, containerColor = MaterialTheme.colorScheme.secondaryContainer,
            contentColor = MaterialTheme.colorScheme.onSecondaryContainer, shape = RoundedCornerShape(16.dp),
            modifier = Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = DriveMetrics.uploadBottom).testTag("drive-upload"))
        // Over Upload and the chat's round button stacked on it, so neither covers the snackbar's Undo.
        DriveSnackbar(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = 12.dp, end = 12.dp, bottom = 166.dp))
        // The card a dragged row carries, below and to the right of the finger, as the web's drag does.
        dragAt?.let { point ->
            val at = point - pageAt
            Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surface,
                tonalElevation = 3.dp,
                shadowElevation = 6.dp,
                modifier = Modifier
                    .offset { IntOffset((at.x + 16).roundToInt(), (at.y + 16).roundToInt()) }
                    .testTag("drive-drag-card"),
            ) {
                Text(dragEntry?.name.orEmpty(), Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    fontSize = DriveMetrics.line, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }

    sheetFor?.let { entry ->
        RowActionsSheet(store, entry, onDismiss = { sheetFor = null }, rename = { renaming = entry }, move = { moving = entry },
            download = { actions.download(entry) }, sendCopy = { actions.handOff(entry, ShareSend) }, share = { sharing = entry },
            trash = { actions.trash(entry) })
    }
    renaming?.let { entry -> NameDialog(l10n.t(Drive.rename), entry.name, l10n.t(Drive.rename), { renaming = null }) { actions.rename(entry, it); renaming = null } }
    moving?.let { entry -> MoveDialog(store, entry, actions) { moving = null } }
    movingSelected?.let { picked -> MoveDialog(store, picked, actions) { movingSelected = null; endSelect() } }
    syncDetails?.let { sync -> SyncDetails(sync, openSession, openFolder = { syncDetails = null; open(OrbitRoute(Destination.DRIVE, sync.destEntryId, recordId = DriveLogic.folderLabel(sync.destPath, l10n))) }) { syncDetails = null } }
    sharing?.let { entry -> ShareDialog(store, entry) { sharing = null } }
    if (naming) NameDialog(l10n.t(Drive.newFolder), l10n.t(Drive.newFolder), l10n.t(Drive.create), { naming = false }) { name ->
        naming = false; actions.newFolder(target, name)
    }
    if (uploadSheet) ModalBottomSheet(onDismissRequest = { uploadSheet = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = sheetColor(), modifier = Modifier.testTag("drive-upload-sheet")) {
        Text(DriveLogic.uploadTo(folderName, l10n), Modifier.padding(start = 24.dp, end = 24.dp, bottom = 8.dp), fontSize = 16.sp, fontWeight = FontWeight.Medium)
        SheetItem(R.drawable.ic_doc, l10n.t(Drive.pickFiles), tag = "drive-pick-files") { uploadSheet = false; files.launch(arrayOf("*/*")) }
        SheetItem(R.drawable.ic_image, l10n.t(Drive.pickPhotos), tag = "drive-pick-photos") {
            uploadSheet = false; photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        }
        SheetItem(R.drawable.ic_folder, l10n.t(Drive.pickFolder), tag = "drive-pick-folder") { uploadSheet = false; tree.launch(null) }
        HorizontalDivider(Modifier.padding(vertical = 4.dp), color = MaterialTheme.colorScheme.outlineVariant)
        SheetItem(R.drawable.ic_folder_plus, l10n.t(Drive.newFolder)) { uploadSheet = false; naming = true }
        Spacer(Modifier.height(12.dp))
    }
    if (uploadsSheet) UploadsSheet(store, openSession, openFolder = { id, name -> open(OrbitRoute(Destination.DRIVE, id, recordId = name)) }) { uploadsSheet = false }
}

internal fun openEntry(entry: DriveEntry, open: (OrbitRoute) -> Unit) {
    if (entry.isFolder) open(OrbitRoute(Destination.DRIVE, entry.id, recordId = entry.name))
    else open(OrbitRoute(Destination.DRIVE_FILE, entry.id, folderId = entry.parentId, recordId = entry.name))
}

@Composable
internal fun SmallIcon(res: Int) {
    Box(Modifier.size(DriveMetrics.icon), contentAlignment = Alignment.Center) {
        Icon(painterResource(res), null, Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The board's pill search field (`.search2`). */
@Composable
internal fun SearchField(query: String, height: Int = 52, onChange: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 8.dp).fillMaxWidth().height(height.dp)
        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape((height / 2).dp)).padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Icon(painterResource(R.drawable.ic_search), null, Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Box(Modifier.weight(1f)) {
            if (query.isEmpty()) Text(l10n.t(Drive.searchDrive), fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            BasicTextField(query, onChange, Modifier.fillMaxWidth().testTag("drive-search"), singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurface), cursorBrush = SolidColor(MaterialTheme.colorScheme.primary))
        }
        if (query.isNotEmpty()) Icon(painterResource(R.drawable.ic_clear), l10n.t(Drive.clear), Modifier.size(20.dp).clickable { onChange("") },
            tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** While anything goes up, a card at the top of the folder counts uploads and syncs together (board frame 7 ①). */
@Composable
internal fun UploadsCard(store: DriveStore, show: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val uploads by store.uploads.items.collectAsState()
    val (title, bytes) = DriveLogic.trayTitle(uploads, store.syncs, l10n)
    Row(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp).fillMaxWidth()
        .background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(16.dp)).clickable(onClick = show)
        .padding(horizontal = 16.dp, vertical = 12.dp).testTag("drive-uploads-card"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(painterResource(R.drawable.ic_upload), null, tint = MaterialTheme.colorScheme.onSecondaryContainer)
        Text(androidx.compose.ui.text.buildAnnotatedString {
            pushStyle(androidx.compose.ui.text.SpanStyle(fontWeight = FontWeight.Medium)); append(title); pop()
            bytes?.let { append(" · $it") }
        }, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSecondaryContainer, fontSize = 15.sp)
        Text(l10n.t(Drive.show), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Medium)
    }
}

/** A folder row's line while a sync or an upload goes into it (⑬), or red while a sync's failures wait (⑭); null otherwise. */
@Composable
private fun activityLine(activity: DriveLogic.FolderActivity?): AnnotatedString? = when (activity) {
    is DriveLogic.FolderActivity.Running -> AnnotatedString(activity.line)
    is DriveLogic.FolderActivity.Failed -> androidx.compose.ui.text.buildAnnotatedString {
        pushStyle(androidx.compose.ui.text.SpanStyle(color = MaterialTheme.colorScheme.error)); append(activity.line); pop()
    }
    null -> null
}

/** Material's selection bar in the app bar's place (⑰): ✕, "2 selected", and select all. */
@Composable
private fun SelectionBar(count: Int, allPicked: Boolean, close: () -> Unit, all: () -> Unit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    Row(modifier.fillMaxWidth().height(64.dp).background(MaterialTheme.colorScheme.secondaryContainer).padding(horizontal = 4.dp)
        .testTag("drive-selection-bar"), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = close, Modifier.testTag("drive-select-done")) { Icon(painterResource(R.drawable.ic_close), l10n.t(Common.cancel)) }
        Text(DriveLogic.selectedCount(count, l10n), Modifier.weight(1f).padding(start = 8.dp), fontSize = 22.sp,
            color = MaterialTheme.colorScheme.onSecondaryContainer)
        IconButton(onClick = all, Modifier.testTag("drive-select-all")) {
            Icon(painterResource(R.drawable.ic_square_check), l10n.t(Drive.selectAll),
                tint = if (allPicked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSecondaryContainer)
        }
    }
}

/** Move and Move to Trash for the rows picked, at the foot while selecting (⑰). */
@Composable
private fun SelectionActions(enabled: Boolean, move: () -> Unit, trash: () -> Unit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    Row(modifier.fillMaxWidth().height(80.dp).background(MaterialTheme.colorScheme.surfaceContainer).testTag("drive-selection-actions"),
        horizontalArrangement = Arrangement.SpaceAround, verticalAlignment = Alignment.CenterVertically) {
        listOf(
            Triple(R.drawable.ic_move, DriveLogic.MOVE to l10n.t(Drive.move), move),
            Triple(R.drawable.ic_trash, DriveLogic.MOVE_TO_TRASH to l10n.t(Drive.moveToTrash), trash),
        ).forEach { (icon, labels, act) ->
            val (tag, label) = labels
            Column(Modifier.clickable(enabled = enabled, onClick = act).padding(horizontal = 20.dp, vertical = 8.dp).testTag("drive-selection:$tag"),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                val tint = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f)
                Icon(painterResource(icon), null, tint = tint)
                Text(label, fontSize = 12.5.sp, color = tint)
            }
        }
    }
}

@Composable
internal fun ErrorBlock(message: String, retryLabel: String = LocalOrbitL10n.current.t(Drive.tryAgain), retry: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(message, color = MaterialTheme.colorScheme.error)
        OutlinedButton(onClick = retry) { Text(retryLabel) }
    }
}

/** The board's snackbar: the inverse surface with the action in #8AC6FF (`.snack`). */
@Composable
internal fun DriveSnackbar(state: SnackbarHostState, modifier: Modifier = Modifier) {
    SnackbarHost(state, modifier.testTag("drive-snackbar")) { data ->
        Snackbar(data, containerColor = Color(0xFF313033), contentColor = Color(0xFFF4EFF4), actionColor = Color(0xFF8AC6FF),
            shape = RoundedCornerShape(6.dp))
    }
}

/**
 * Long press lifts a Drive row; moving then drags it, and letting go reports whether it moved at all, so a
 * long press that goes nowhere can still open the row's actions. A tap or a scroll before the timeout is
 * left to the row's own click and the list, which is why the press is watched on the Initial pass rather
 * than through the row's clickable — that clickable consumes the down, and a drag detector sharing it
 * would never see the long press.
 */
private fun Modifier.driveRowDrag(
    key: String,
    onLongPress: (Offset) -> Unit,
    onMove: (Offset) -> Unit,
    onEnd: (moved: Boolean) -> Unit,
): Modifier = pointerInput(key) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        val slop = viewConfiguration.touchSlop
        // Null when the press is held past the timeout; false when it was let go or moved first.
        val released = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val change = event.changes.firstOrNull { it.id == down.id } ?: return@withTimeoutOrNull false
                if (change.changedToUpIgnoreConsumed()) return@withTimeoutOrNull false
                if ((change.position - down.position).getDistance() > slop) return@withTimeoutOrNull false
            }
            false
        }
        if (released != null) return@awaitEachGesture
        onLongPress(down.position)
        var moved = false
        while (true) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            val change = event.changes.firstOrNull { it.id == down.id } ?: break
            if (change.changedToUpIgnoreConsumed()) {
                change.consume()
                onEnd(moved)
                break
            }
            if ((change.position - down.position).getDistance() > slop) {
                moved = true
                onMove(change.position)
            }
            change.consume()
        }
    }
}
