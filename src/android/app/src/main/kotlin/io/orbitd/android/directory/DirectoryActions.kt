package io.orbitd.android.directory

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.protocol.SessionAction
import io.orbitd.android.management.LocalSessionRecaps
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.failureReason
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastGlyph
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.toast.toastTitle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

sealed interface DirectoryDialog {
    /** [project]: the project of a member whose project has no row in the list it was pressed in (owner 2026-11-07, option A): its
     * menu opens with Sessions, and it moves on its own. */
    data class SessionMenu(val session: DirectorySession, val view: SessionView, val project: SessionProjectMark? = null) : DirectoryDialog
    data class FolderMenu(val folder: Folder) : DirectoryDialog
    data class Rename(val session: DirectorySession) : DirectoryDialog
    data class Purge(val session: DirectorySession) : DirectoryDialog
    data class Tags(val session: DirectorySession) : DirectoryDialog
    data class Move(val session: DirectorySession) : DirectoryDialog
    data class ConfirmMove(val session: DirectorySession, val targets: MoveTargets, val target: MoveTarget, val folder: MoveFolder?) : DirectoryDialog
    data class Share(val session: DirectorySession) : DirectoryDialog
    data class NewFolder(val workspace: String) : DirectoryDialog
    data class EditFolder(val folder: Folder) : DirectoryDialog
    data class DeleteFolder(val folder: Folder) : DirectoryDialog
}

/** [openSessions] opens a project's sessions page, by its id: a marked member's Sessions ([DirectoryDialog.SessionMenu.project]). */
@Composable
fun DirectoryActionDialog(dialog: DirectoryDialog, api: DirectoryApi, data: DirectoryData,
    setDialog: (DirectoryDialog?) -> Unit, openSessions: (String) -> Unit = {}, onChanged: () -> Unit) = key(dialog) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var phase by remember { mutableStateOf<String?>(null) }
    val canWrite = !busy && data.fresh
    // Complete, Move to Open, Move to Trash, Rename and a folder move close the dialog at once; the toast says how they
    // went (A05-4), so their requests run in the app's scope rather than this dialog's.
    val app = LocalContext.current.applicationContext as OrbitApplication
    val changed by rememberUpdatedState(onChanged)
    val actions = remember(api) { SessionActions(api, app) { changed() } }
    var draft by remember { mutableStateOf(when (dialog) {
        is DirectoryDialog.Rename -> dialog.session.title.orEmpty()
        is DirectoryDialog.EditFolder -> dialog.folder.name
        else -> ""
    }) }
    fun perform(next: DirectoryDialog? = null, describe: (Exception) -> String = ::directoryError, block: suspend () -> Unit) {
        if (busy) return
        busy = true; error = null
        scope.launch {
            try { block(); onChanged(); setDialog(next) }
            catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) { error = (failure as? DirectoryMoveFailure)?.message ?: describe(failure) }
            finally { busy = false; phase = null }
        }
    }
    // A press that deletes, or moves a session's conversation elsewhere, asks as every confirmation on a phone does (iOS 6969f7840):
    // the question, what it does, and the press beside Cancel.
    val question: DirectoryQuestion? = when (dialog) {
        is DirectoryDialog.Purge -> DirectoryQuestion("Delete permanently?",
            "This session and its full transcript will be permanently deleted. This can't be undone.", "Delete Permanently", destructive = true) {
            perform { api.delete(dialog.session.id, true) }
        }
        is DirectoryDialog.DeleteFolder -> DirectoryQuestion(MoveCopy.deleteFolderTitle(dialog.folder.name), MoveCopy.DELETE_FOLDER_MESSAGE,
            MoveCopy.DELETE_FOLDER_CONFIRM, destructive = true) { perform { api.deleteFolder(dialog.folder.id) } }
        is DirectoryDialog.ConfirmMove -> {
            val from = data.workspaces.firstOrNull { ObjectId.same(it.id, dialog.session.workspace) }?.name ?: "this workspace"
            DirectoryQuestion(MoveCopy.confirmTitle(dialog.target), MoveCopy.confirmMessage(dialog.targets, dialog.target, from),
                MoveCopy.CONFIRM_ACTION, destructive = false) {
                perform(describe = { "Couldn't move the session\n${failureReason(it)}" }) {
                    // One request: the server lets a session still held go first and waits for it (SessionsService.releaseForMove).
                    phase = MoveCopy.MOVING
                    api.move(dialog.session.id, dialog.target.workspaceId, dialog.folder?.id)
                    OrbitToasts.show("Moved to ${dialog.target.name}", toastTitle(dialog.session.title), dialog.session.id,
                        tone = ToastTone.INFO, glyph = ToastGlyph.FOLDER)
                }
            }
        }
        else -> null
    }
    if (dialog is DirectoryDialog.SessionMenu) {
        val s = dialog.session
        RowContextMenu(
            onDismiss = { if (!busy) setDialog(null) },
            menuModifier = Modifier.testTag("session-row-menu"),
            preview = { SessionMenuPreview(s, dialog.view, data.machineName(s.workspace), dialog.project) },
        ) {
            if (!data.fresh) Text("Refresh the directory before making changes.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
            // The project's sessions, in a group of their own above this session's actions (iOS's long press).
            dialog.project?.let { project ->
                RowContextMenuItem(SessionProjectCopy.sessions, R.drawable.ic_sessions, enabled = !busy) {
                    setDialog(null); openSessions(project.projectId)
                }
                RowContextMenuDivider()
            }
            if (dialog.view != SessionView.TRASH) {
                RowContextMenuItem("Rename…", R.drawable.ic_edit, enabled = canWrite) { setDialog(DirectoryDialog.Rename(s)) }
                RowContextMenuItem(if (s.pinnedAt == null) "Pin" else "Unpin",
                    if (s.pinnedAt == null) R.drawable.ic_pin else R.drawable.ic_pin_filled, enabled = canWrite) {
                    setDialog(null); actions.pin(s.id, s.pinnedAt == null)
                }
                RowContextMenuItem("Tags…", R.drawable.ic_tag, enabled = canWrite) { setDialog(DirectoryDialog.Tags(s)) }
            }
            val positive = if (dialog.view == SessionView.OPEN) SessionAction.COMPLETE else SessionAction.RESTORE
            val allowed = data.fresh && s.capabilities?.allows(positive) == true
            RowContextMenuItem(
                label = if (positive == SessionAction.COMPLETE) "Complete" else "Move to Open",
                icon = if (positive == SessionAction.COMPLETE) R.drawable.ic_check_circle else R.drawable.ic_restore,
                enabled = !busy && allowed,
                note = if (!allowed) "This action isn't available in the current session state." else null,
            ) {
                setDialog(null)
                if (positive == SessionAction.COMPLETE) actions.complete(s.id, s.title) else actions.restore(s.id, s.title)
            }
            if (dialog.view != SessionView.TRASH) {
                RowContextMenuItem("Share…", R.drawable.ic_share, enabled = canWrite) { setDialog(DirectoryDialog.Share(s)) }
                // A project's members are listed where its coordinator is, so of its sessions only the coordinator offers Move… (A05-6),
                // unless the list has no row for the project, where the member is a row of its own (option A).
                if (s.projectMembership?.isCoordinator != false || dialog.project != null) {
                    RowContextMenuItem("Move…", R.drawable.ic_folder, enabled = canWrite) { setDialog(DirectoryDialog.Move(s)) }
                }
            }
            RowContextMenuDivider()
            RowContextMenuItem(
                label = if (dialog.view == SessionView.TRASH) "Delete Permanently…" else "Move to Trash",
                icon = R.drawable.ic_trash,
                enabled = canWrite,
                danger = true,
            ) {
                if (dialog.view == SessionView.TRASH) setDialog(DirectoryDialog.Purge(s))
                else { setDialog(null); actions.trash(s.id, s.title) }
            }
        }
    } else if (dialog is DirectoryDialog.FolderMenu) {
        RowContextMenu(
            onDismiss = { if (!busy) setDialog(null) },
            menuModifier = Modifier.testTag("folder-row-menu"),
            preview = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(22.dp), tint = MaterialTheme.colorScheme.primary)
                    Text(dialog.folder.name, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
                }
            },
        ) {
            RowContextMenuItem(SessionListCopy.FOLDER_RENAME, R.drawable.ic_edit, enabled = canWrite) {
                setDialog(DirectoryDialog.EditFolder(dialog.folder))
            }
            RowContextMenuDivider()
            RowContextMenuItem(SessionListCopy.FOLDER_DELETE, R.drawable.ic_trash, enabled = canWrite, danger = true) {
                setDialog(DirectoryDialog.DeleteFolder(dialog.folder))
            }
        }
    } else if (question != null) {
        AlertDialog(onDismissRequest = { if (!busy) setDialog(null) }, title = { Text(question.title) },
            text = {
                Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(question.message)
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (!data.fresh) Text("Refresh the directory before making changes.")
                    if (busy) LoadingMessage(phase ?: "Saving…")
                }
            },
            confirmButton = { TextButton(onClick = question.press, enabled = canWrite) {
                Text(question.action, color = if (question.destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            } },
            dismissButton = { TextButton(onClick = { setDialog(null) }, enabled = !busy) { Text("Cancel") } })
    } else {
        val title = when (dialog) {
            is DirectoryDialog.Rename -> "Rename session"
            is DirectoryDialog.Tags -> "Tags"
            is DirectoryDialog.Move -> "Move session"
            is DirectoryDialog.Share -> "Share session"
            is DirectoryDialog.NewFolder -> "New folder"
            is DirectoryDialog.EditFolder -> "Folder options"
            is DirectoryDialog.SessionMenu, is DirectoryDialog.FolderMenu,
            is DirectoryDialog.Purge, is DirectoryDialog.DeleteFolder, is DirectoryDialog.ConfirmMove -> ""
        }
        AlertDialog(onDismissRequest = { if (!busy) setDialog(null) }, title = { Text(title) },
            confirmButton = { TextButton(onClick = { setDialog(null) }, enabled = !busy) { Text("Close") } },
            text = {
                Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (!data.fresh) Text("Refresh the directory before making changes.")
                    if (busy) LoadingMessage("Saving…")
                    when (dialog) {
                        is DirectoryDialog.Rename -> {
                            OutlinedTextField(draft, { draft = it }, Modifier.fillMaxWidth(), label = { Text("Session name") })
                            ActionButton("Save", canWrite && draft.isNotBlank()) { setDialog(null); actions.rename(dialog.session.id, dialog.session.title, draft) }
                        }
                        is DirectoryDialog.Tags -> {
                            var selected by remember { mutableStateOf(dialog.session.tags.map { it.id }.toSet()) }
                            data.tags.forEach { tag ->
                                Row(Modifier.fillMaxWidth().toggleable(value = tag.id in selected, enabled = canWrite, role = Role.Checkbox,
                                    onValueChange = { checked -> selected = if (checked) selected + tag.id else selected - tag.id }), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Checkbox(tag.id in selected, null, enabled = canWrite)
                                    Text(tag.name, Modifier.padding(top = 12.dp))
                                }
                            }
                            ActionButton("Save tags", canWrite) { perform { api.setTags(dialog.session.id, selected) } }
                            OutlinedTextField(draft, { draft = it.take(40) }, Modifier.fillMaxWidth(), label = { Text("New tag") })
                            ActionButton("Create tag", canWrite && draft.isNotBlank()) { perform { api.createTag(draft) } }
                        }
                        is DirectoryDialog.NewFolder, is DirectoryDialog.EditFolder -> {
                            OutlinedTextField(draft, { draft = it.take(60) }, Modifier.fillMaxWidth(), label = { Text("Folder name") })
                            ActionButton("Save", canWrite && draft.isNotBlank()) { perform {
                                if (dialog is DirectoryDialog.NewFolder) api.createFolder(dialog.workspace, draft)
                                if (dialog is DirectoryDialog.EditFolder) api.renameFolder(dialog.folder.id, draft)
                            } }
                            if (dialog is DirectoryDialog.EditFolder) ActionButton("Delete folder…", canWrite) { setDialog(DirectoryDialog.DeleteFolder(dialog.folder)) }
                        }
                        is DirectoryDialog.Move -> MoveChoices(dialog.session, api, canWrite, setDialog) { folder, from ->
                            setDialog(null); actions.file(dialog.session.id, dialog.session.title, folder, from)
                        }
                        // People who can reply say where a guest's message runs: the workspace's machine, as web `guestContextOf` falls back to.
                        is DirectoryDialog.Share -> io.orbitd.android.management.SessionSharePanel(dialog.session.id,
                            io.orbitd.android.management.SessionGuestContext(data.machineName(dialog.session.workspace) ?: "Shared",
                                dialog.session.permissionMode ?: io.orbitd.android.composer.CursorRuntime.unsetMode(null)))
                        is DirectoryDialog.SessionMenu, is DirectoryDialog.FolderMenu,
                        is DirectoryDialog.Purge, is DirectoryDialog.DeleteFolder, is DirectoryDialog.ConfirmMove -> Unit
                    }
                }
            })
    }
}

/** Where a session can go: a folder of its workspace (or none) — [file] with the folder and the one it leaves — or another
 * workspace, which asks first. */
@Composable
private fun MoveChoices(session: DirectorySession, api: DirectoryApi, enabled: Boolean,
    setDialog: (DirectoryDialog?) -> Unit, file: (MoveFolder?, MoveFolder?) -> Unit) {
    var targets by remember { mutableStateOf<MoveTargets?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(session.id, retry) {
        error = null
        try { targets = api.moveTargets(session.id) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { error = directoryError(failure) }
    }
    error?.let { StatusMessage("Move unavailable", it, { retry++ }) }
    if (targets == null && error == null) LoadingMessage("Loading destinations…")
    targets?.let { result ->
        Text("In this workspace", style = MaterialTheme.typography.titleMedium)
        val current = result.folders.firstOrNull { ObjectId.same(it.id, result.folderId) }
        ActionButton("No folder", enabled && result.folderId != null) { file(null, current) }
        result.folders.forEach { folder -> ActionButton("${folder.name} (${folder.sessionCount})", enabled && !ObjectId.same(folder.id, result.folderId)) { file(folder, current) } }
        Text("Move to another workspace", style = MaterialTheme.typography.titleMedium)
        result.reason?.let { Text(it) }
        result.targets.forEach { target ->
            val available = enabled && result.reason == null && target.reason == null
            ActionButton(target.name, available) { setDialog(DirectoryDialog.ConfirmMove(session, result, target, null)) }
            target.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            target.folders.forEach { folder -> ActionButton("${target.name} / ${folder.name}", available) {
                setDialog(DirectoryDialog.ConfirmMove(session, result, target, folder))
            } }
        }
    }
}

/** Corner radii for iOS-style `.contextMenu` on the session list: an 18 dp lifted row preview over a 26 dp floating menu card
 * (matching [io.orbitd.android.composer.ComposerAddMenu]). */
internal val RowContextPreviewShape = RoundedCornerShape(18.dp)
internal val RowContextMenuShape = RoundedCornerShape(26.dp)

/**
 * Long-press context menu for a session list row (session, project, or folder), modeled on iOS's `.contextMenu`:
 * a lifted row preview card over a 26 dp floating menu card (crisp white in light mode, elevated charcoal `#252527` in dark,
 * hairline border, soft shadow, leading 19 dp icons, regular 17 sp labels, inset group dividers, red destructive action,
 * and dismissal via scrim tap or Back rather than a Material Close button).
 */
@Composable
internal fun RowContextMenu(
    onDismiss: () -> Unit,
    menuModifier: Modifier = Modifier,
    preview: @Composable () -> Unit,
    menu: @Composable ColumnScope.() -> Unit,
) {
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    val container = if (light) Color.White else Color(0xFF252527)
    val border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.08f else 0.14f))
    val shadow = if (light) 14.dp else 10.dp
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            modifier = Modifier
                .widthIn(max = 396.dp)
                .fillMaxWidth()
                .pointerInput(onDismiss) { detectTapGestures { onDismiss() } }
                .padding(horizontal = 16.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.Start,
        ) {
            Surface(
                modifier = Modifier.fillMaxWidth().pointerInput(Unit) { detectTapGestures {} },
                shape = RowContextPreviewShape,
                color = container,
                tonalElevation = 0.dp,
                shadowElevation = shadow,
                border = border,
            ) {
                Box(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) { preview() }
            }
            Spacer(Modifier.height(10.dp))
            Surface(
                modifier = menuModifier.widthIn(min = 250.dp, max = 280.dp).pointerInput(Unit) { detectTapGestures {} },
                shape = RowContextMenuShape,
                color = container,
                tonalElevation = 0.dp,
                shadowElevation = shadow,
                border = border,
            ) {
                Column(Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState()).padding(vertical = 6.dp)) {
                    menu()
                }
            }
        }
    }
}

/** One action row of [RowContextMenu]: 19 dp leading icon, 14 dp gap, 17 sp regular label; red when [danger]. */
@Composable
internal fun RowContextMenuItem(
    label: String,
    @DrawableRes icon: Int,
    enabled: Boolean = true,
    danger: Boolean = false,
    note: String? = null,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    val alpha = if (enabled) 1f else 0.38f
    val labelColor = (if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface).copy(alpha = alpha)
    val iconColor = (when {
        danger -> MaterialTheme.colorScheme.error
        light -> Color(0xFF8A8A8E)
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }).copy(alpha = alpha)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(19.dp), tint = iconColor)
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyLarge, color = labelColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (note != null) Text(note, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f))
        }
    }
}

/** Inset hairline separating action groups in [RowContextMenu]. */
@Composable
internal fun RowContextMenuDivider() {
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    HorizontalDivider(
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
        thickness = 0.75.dp,
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.10f else 0.14f),
    )
}

/** Lifted session row preview shown above the floating menu card, matching iOS `.contextMenu`. */
@Composable
private fun SessionMenuPreview(session: DirectorySession, view: SessionView, machine: String?, project: SessionProjectMark?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val recaps = LocalSessionRecaps.current
    val line = remember(session, view, recaps, machine) {
        SessionLine.make(session, live = view != SessionView.TRASH, recaps = recaps, machine = machine)
    }
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(session.name, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
            SessionListTime.format(session)?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1, softWrap = false)
            }
        }
        if (project != null || line.text.isNotEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                project?.let { SessionProjectMarkChip(it) }
                if (line.text.isNotEmpty()) Text(line.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium, color = lineColor(line.tone))
            }
        }
    }
}

@Composable
internal fun ActionButton(text: String, enabled: Boolean, action: () -> Unit) {
    TextButton(onClick = action, enabled = enabled, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(text) }
}

/** A question the directory asks before a press it cannot take back: the title, what happens, and the press beside Cancel. */
private class DirectoryQuestion(val title: String, val message: String, val action: String, val destructive: Boolean, val press: () -> Unit)

/** A move that didn't happen, in the sentence the confirmation shows. */
internal class DirectoryMoveFailure(message: String) : Exception(message)

/** SessionFolderCopy's Delete Folder… and SessionMoveCopy's confirmation, in iOS's words. */
internal object MoveCopy {
    fun deleteFolderTitle(name: String) = "Delete “$name”?"
    /** It names no number: every session filed in the folder goes back to the list. */
    const val DELETE_FOLDER_MESSAGE = "Its sessions move back to the list. No session is deleted."
    const val DELETE_FOLDER_CONFIRM = "Delete"
    const val MOVING = "Moving…"
    fun confirmTitle(target: MoveTarget) = "Move to ${target.name}?"
    /** Move, also for a session still held: the server lets it go first, which is nothing for the person to decide. */
    const val CONFIRM_ACTION = "Move"

    /** The conversation goes, the agent's memory of it is summarized when another runner rebuilds it, the changes stay on their
     * branch in the old workspace — with how many aren't merged yet when some aren't. An away
     * runner, which iOS says on the workspace's page, is said here, where Android chooses the workspace. */
    fun confirmMessage(targets: MoveTargets, target: MoveTarget, from: String): String {
        val paragraphs = mutableListOf("The conversation moves with it. Your next message continues it in ${target.name}.")
        if (target.conversation == "rebuilt") paragraphs += "Earlier parts of the conversation are summarized for the agent."
        val branch = targets.branch
        if (branch != null && targets.changedFiles > 0) {
            val unmerged = targets.unmergedFiles
            paragraphs += if (unmerged > 0) {
                val files = if (unmerged == 1) "1 changed file isn’t" else "$unmerged changed files aren’t"
                "$files merged into ${targets.mergeTarget ?: "main"} yet. ${if (unmerged == 1) "It stays" else "They stay"} on branch $branch in $from."
            } else "Changes made so far stay on branch $branch in $from."
        }
        if (!target.runnerOnline) paragraphs += "The runner is offline: your next message waits for it."
        return paragraphs.joinToString("\n\n")
    }
}
