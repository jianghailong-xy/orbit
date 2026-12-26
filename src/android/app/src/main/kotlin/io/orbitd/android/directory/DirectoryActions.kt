package io.orbitd.android.directory

import androidx.annotation.DrawableRes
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
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.SessionAction
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.LocalSessionRecaps
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.failureReason
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastGlyph
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.toast.toastTitle
import io.orbitd.android.ui.OrbitMenuDivider
import io.orbitd.android.ui.OrbitMenuItem
import io.orbitd.android.ui.OrbitMenuShape
import io.orbitd.android.ui.orbitMenuBorder
import io.orbitd.android.ui.orbitMenuContainerColor
import io.orbitd.android.ui.orbitMenuShadowElevation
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
    setDialog: (DirectoryDialog?) -> Unit, openSessions: (String) -> Unit = {},
    openNewSessionInFolder: (Folder) -> Unit = {}, onChanged: () -> Unit) = key(dialog) {
    val l10n = LocalOrbitL10n.current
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
    fun perform(next: DirectoryDialog? = null, describe: (Exception) -> String = { directoryError(it, l10n) }, block: suspend () -> Unit) {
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
        is DirectoryDialog.Purge -> DirectoryQuestion(l10n.t(Sessions.listDeletePermanentlyTitle),
            l10n.t(Sessions.listDeletePermanentlyDetail), l10n.t(Sessions.listDeletePermanently), destructive = true) {
            perform { api.delete(dialog.session.id, true) }
        }
        is DirectoryDialog.DeleteFolder -> DirectoryQuestion(MoveCopy.deleteFolderTitle(dialog.folder.name, l10n), MoveCopy.DELETE_FOLDER_MESSAGE(l10n),
            MoveCopy.DELETE_FOLDER_CONFIRM(l10n), destructive = true) { perform { api.deleteFolder(dialog.folder.id) } }
        is DirectoryDialog.ConfirmMove -> {
            val from = data.workspaces.firstOrNull { ObjectId.same(it.id, dialog.session.workspace) }?.name ?: l10n.t(Sessions.folderThisWorkspace)
            DirectoryQuestion(MoveCopy.confirmTitle(dialog.target, l10n), MoveCopy.confirmMessage(dialog.targets, dialog.target, from, l10n),
                MoveCopy.CONFIRM_ACTION(l10n), destructive = false) {
                perform(describe = { "${l10n.t(Sessions.folderMoveFailed)}\n${failureReason(it, l10n)}" }) {
                    // One request: the server lets a session still held go first and waits for it (SessionsService.releaseForMove).
                    phase = MoveCopy.MOVING(l10n)
                    api.move(dialog.session.id, dialog.target.workspaceId, dialog.folder?.id)
                    OrbitToasts.show(l10n.t(Sessions.folderMovedToWorkspace, mapOf("workspace" to dialog.target.name)), toastTitle(dialog.session.title), dialog.session.id,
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
            if (!data.fresh) Text(l10n.t(Sessions.listRefreshFirst),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
            // The project's sessions, in a group of their own above this session's actions (iOS's long press).
            dialog.project?.let { project ->
                RowContextMenuItem(SessionProjectCopy.sessions(l10n), R.drawable.ic_sessions, enabled = !busy) {
                    setDialog(null); openSessions(project.projectId)
                }
                RowContextMenuDivider()
            }
            if (dialog.view != SessionView.TRASH) {
                RowContextMenuItem(l10n.t(Sessions.listRename), R.drawable.ic_edit, enabled = canWrite) { setDialog(DirectoryDialog.Rename(s)) }
                RowContextMenuItem(l10n.t(if (s.pinnedAt == null) Sessions.listPin else Sessions.listUnpin),
                    if (s.pinnedAt == null) R.drawable.ic_pin else R.drawable.ic_pin_filled, enabled = canWrite) {
                    setDialog(null); actions.pin(s.id, s.pinnedAt == null)
                }
                RowContextMenuItem(l10n.t(Sessions.tagTagsEllipsis), R.drawable.ic_tag, enabled = canWrite) { setDialog(DirectoryDialog.Tags(s)) }
            }
            val positive = if (dialog.view == SessionView.OPEN) SessionAction.COMPLETE else SessionAction.RESTORE
            val allowed = data.fresh && s.capabilities?.allows(positive) == true
            RowContextMenuItem(
                label = l10n.t(if (positive == SessionAction.COMPLETE) Sessions.listComplete else Sessions.listMoveToOpen),
                icon = if (positive == SessionAction.COMPLETE) R.drawable.ic_check_circle else R.drawable.ic_restore,
                enabled = !busy && allowed,
                note = if (!allowed) l10n.t(Sessions.listActionUnavailable) else null,
            ) {
                setDialog(null)
                if (positive == SessionAction.COMPLETE) actions.complete(s.id, s.title) else actions.restore(s.id, s.title)
            }
            if (dialog.view != SessionView.TRASH) {
                RowContextMenuItem(l10n.t(Sessions.listShareEllipsis), R.drawable.ic_share, enabled = canWrite) { setDialog(DirectoryDialog.Share(s)) }
                // A project's members are listed where its coordinator is, so of its sessions only the coordinator offers Move… (A05-6),
                // unless the list has no row for the project, where the member is a row of its own (option A).
                if (s.projectMembership?.isCoordinator != false || dialog.project != null) {
                    RowContextMenuItem(l10n.t(Sessions.folderMoveEllipsis), R.drawable.ic_folder, enabled = canWrite) { setDialog(DirectoryDialog.Move(s)) }
                }
            }
            RowContextMenuDivider()
            RowContextMenuItem(
                label = l10n.t(if (dialog.view == SessionView.TRASH) Sessions.listDeletePermanentlyEllipsis else Sessions.listMoveToTrash),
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
            RowContextMenuItem(l10n.t(Sessions.folderNewSession), R.drawable.ic_compose, enabled = canWrite) {
                setDialog(null)
                openNewSessionInFolder(dialog.folder)
            }
            RowContextMenuItem(
                if (dialog.folder.isPinned) SessionSwipeCopy.UNPIN(l10n) else SessionSwipeCopy.PIN(l10n),
                if (dialog.folder.isPinned) R.drawable.ic_pin_slash else R.drawable.ic_pin,
                enabled = canWrite,
            ) {
                setDialog(null)
                actions.pinFolder(dialog.folder.id, !dialog.folder.isPinned)
            }
            RowContextMenuItem(SessionListCopy.FOLDER_RENAME(l10n), R.drawable.ic_edit, enabled = canWrite) {
                setDialog(DirectoryDialog.EditFolder(dialog.folder))
            }
            RowContextMenuDivider()
            RowContextMenuItem(SessionListCopy.FOLDER_DELETE(l10n), R.drawable.ic_trash, enabled = canWrite, danger = true) {
                setDialog(DirectoryDialog.DeleteFolder(dialog.folder))
            }
        }
    } else if (question != null) {
        AlertDialog(onDismissRequest = { if (!busy) setDialog(null) }, title = { Text(question.title) },
            text = {
                Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(question.message)
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (!data.fresh) Text(l10n.t(Sessions.listRefreshFirst))
                    if (busy) LoadingMessage(phase ?: l10n.t(Sessions.listSaving))
                }
            },
            confirmButton = { TextButton(onClick = question.press, enabled = canWrite) {
                Text(question.action, color = if (question.destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            } },
            dismissButton = { TextButton(onClick = { setDialog(null) }, enabled = !busy) { Text(l10n.t(Common.cancel)) } })
    } else {
        val title = when (dialog) {
            is DirectoryDialog.Rename -> l10n.t(Sessions.listRenameSession)
            is DirectoryDialog.Tags -> l10n.t(Sessions.tagTags)
            is DirectoryDialog.Move -> l10n.t(Sessions.folderMoveSession)
            is DirectoryDialog.Share -> l10n.t(Sessions.listShareSession)
            is DirectoryDialog.NewFolder -> l10n.t(Sessions.folderDialogNew)
            is DirectoryDialog.EditFolder -> l10n.t(Sessions.folderDialogOptions)
            is DirectoryDialog.SessionMenu, is DirectoryDialog.FolderMenu,
            is DirectoryDialog.Purge, is DirectoryDialog.DeleteFolder, is DirectoryDialog.ConfirmMove -> ""
        }
        AlertDialog(onDismissRequest = { if (!busy) setDialog(null) }, title = { Text(title) },
            confirmButton = { TextButton(onClick = { setDialog(null) }, enabled = !busy) { Text(l10n.t(Common.close)) } },
            text = {
                Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (!data.fresh) Text(l10n.t(Sessions.listRefreshFirst))
                    if (busy) LoadingMessage(l10n.t(Sessions.listSaving))
                    when (dialog) {
                        is DirectoryDialog.Rename -> {
                            OutlinedTextField(draft, { draft = it }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Sessions.listSessionName)) })
                            ActionButton(l10n.t(Common.save), canWrite && draft.isNotBlank()) { setDialog(null); actions.rename(dialog.session.id, dialog.session.title, draft) }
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
                            ActionButton(l10n.t(Sessions.tagSave), canWrite) { perform { api.setTags(dialog.session.id, selected) } }
                            OutlinedTextField(draft, { draft = it.take(40) }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Sessions.tagNew)) })
                            ActionButton(l10n.t(Sessions.tagCreate), canWrite && draft.isNotBlank()) { perform { api.createTag(draft) } }
                        }
                        is DirectoryDialog.NewFolder, is DirectoryDialog.EditFolder -> {
                            OutlinedTextField(draft, { draft = it.take(60) }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Sessions.folderDialogName)) })
                            ActionButton(l10n.t(Common.save), canWrite && draft.isNotBlank()) { perform {
                                if (dialog is DirectoryDialog.NewFolder) api.createFolder(dialog.workspace, draft)
                                if (dialog is DirectoryDialog.EditFolder) api.renameFolder(dialog.folder.id, draft)
                            } }
                            if (dialog is DirectoryDialog.EditFolder) ActionButton(l10n.t(Sessions.folderDialogDelete), canWrite) { setDialog(DirectoryDialog.DeleteFolder(dialog.folder)) }
                        }
                        is DirectoryDialog.Move -> MoveChoices(dialog.session, api, canWrite, setDialog) { folder, from ->
                            setDialog(null); actions.file(dialog.session.id, dialog.session.title, folder, from)
                        }
                        // People who can reply say where a guest's message runs: the workspace's machine, as web `guestContextOf` falls back to.
                        is DirectoryDialog.Share -> io.orbitd.android.management.SessionSharePanel(dialog.session.id,
                            io.orbitd.android.management.SessionGuestContext(data.machineName(dialog.session.workspace) ?: l10n.t(Sessions.listShared),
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
    val l10n = LocalOrbitL10n.current
    var targets by remember { mutableStateOf<MoveTargets?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(session.id, retry) {
        error = null
        try { targets = api.moveTargets(session.id) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { error = directoryError(failure, l10n) }
    }
    error?.let { StatusMessage(l10n.t(Sessions.folderMoveUnavailable), it, { retry++ }) }
    if (targets == null && error == null) LoadingMessage(l10n.t(Sessions.folderLoadingDestinations))
    targets?.let { result ->
        Text(l10n.t(Sessions.folderInThisWorkspace), style = MaterialTheme.typography.titleMedium)
        val current = result.folders.firstOrNull { ObjectId.same(it.id, result.folderId) }
        ActionButton(l10n.t(Sessions.folderNoFolderSentence), enabled && result.folderId != null) { file(null, current) }
        result.folders.forEach { folder -> ActionButton("${folder.name} (${folder.sessionCount})", enabled && !ObjectId.same(folder.id, result.folderId)) { file(folder, current) } }
        Text(l10n.t(Sessions.folderAnotherWorkspaceSentence), style = MaterialTheme.typography.titleMedium)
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
internal val RowContextMenuShape = OrbitMenuShape

/**
 * Long-press context menu for a session list row (session, project, or folder), modeled on iOS's `.contextMenu`:
 * a lifted row preview card over a 26 dp floating menu card sharing [io.orbitd.android.ui.OrbitDropdownMenu]'s
 * surface, border, shadow, row typography, and inset dividers.
 */
@Composable
internal fun RowContextMenu(
    onDismiss: () -> Unit,
    menuModifier: Modifier = Modifier,
    preview: @Composable () -> Unit,
    menu: @Composable ColumnScope.() -> Unit,
) {
    val container = orbitMenuContainerColor()
    val border = orbitMenuBorder()
    val shadow = orbitMenuShadowElevation()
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

/** One action row of [RowContextMenu]: delegates to [OrbitMenuItem]. */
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
    OrbitMenuItem(
        label = label,
        icon = icon,
        enabled = enabled,
        danger = danger,
        note = note,
        modifier = modifier,
        onClick = onClick,
    )
}

/** Inset hairline separating action groups in [RowContextMenu]. */
@Composable
internal fun RowContextMenuDivider() {
    OrbitMenuDivider()
}

/** Lifted session row preview shown above the floating menu card, matching iOS `.contextMenu`. */
@Composable
private fun SessionMenuPreview(session: DirectorySession, view: SessionView, machine: String?, project: SessionProjectMark?) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val recaps = LocalSessionRecaps.current
    val line = remember(session, view, recaps, machine, l10n) {
        SessionLine.make(session, live = view != SessionView.TRASH, recaps = recaps, machine = machine, l10n = l10n)
    }
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(session.localizedName(l10n), Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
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

/** SessionFolderCopy's Delete Folder… and SessionMoveCopy's confirmation, off iOS's catalog keys. */
internal object MoveCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun deleteFolderTitle(name: String, l10n: OrbitL10n = en) = l10n.t(Sessions.folderDeleteTitle, mapOf("name" to name))
    /** It names no number: every session filed in the folder goes back to the list. */
    val DELETE_FOLDER_MESSAGE: String get() = DELETE_FOLDER_MESSAGE(en)
    fun DELETE_FOLDER_MESSAGE(l10n: OrbitL10n) = l10n.t(Sessions.folderDeleteMessage)
    val DELETE_FOLDER_CONFIRM: String get() = DELETE_FOLDER_CONFIRM(en)
    fun DELETE_FOLDER_CONFIRM(l10n: OrbitL10n) = l10n.t(Sessions.listDelete)
    val MOVING: String get() = MOVING(en)
    fun MOVING(l10n: OrbitL10n) = l10n.t(Sessions.folderMoving)
    fun confirmTitle(target: MoveTarget, l10n: OrbitL10n = en) = l10n.t(Sessions.folderConfirmTitle, mapOf("workspace" to target.name))
    /** Move, also for a session still held: the server lets it go first, which is nothing for the person to decide. */
    val CONFIRM_ACTION: String get() = CONFIRM_ACTION(en)
    fun CONFIRM_ACTION(l10n: OrbitL10n) = l10n.t(Sessions.folderMove)

    /** What the agent keeps when another runner rebuilds Claude's own conversation (web `MOVE_REBUILT`). */
    val REBUILT: String get() = en.t(Sessions.folderConfirmSummarized)
    /** What the agent keeps when its engine starts a new conversation led by Orbit's handoff (web `MOVE_HANDED_OVER`). */
    val HANDED_OVER: String get() = en.t(Sessions.folderConfirmHandedOver)

    /** The conversation goes, what the agent keeps of it when it is rebuilt or handed over, the changes stay on their
     * branch in the old workspace — with how many aren't merged yet when some aren't. An away
     * runner, which iOS says on the workspace's page, is said here, where Android chooses the workspace. */
    fun confirmMessage(targets: MoveTargets, target: MoveTarget, from: String, l10n: OrbitL10n = en): String {
        val paragraphs = mutableListOf(l10n.t(Sessions.folderConfirmConversation, mapOf("workspace" to target.name)))
        when (target.conversation) {
            "rebuilt" -> paragraphs += l10n.t(Sessions.folderConfirmSummarized)
            "handedOver" -> paragraphs += l10n.t(Sessions.folderConfirmHandedOver)
        }
        val branch = targets.branch
        if (branch != null && targets.changedFiles > 0) {
            val unmerged = targets.unmergedFiles
            paragraphs += if (unmerged > 0) {
                l10n.t(Sessions.folderFilesUnmerged, mapOf("count" to unmerged, "target" to (targets.mergeTarget ?: "main"), "branch" to branch, "workspace" to from))
            } else l10n.t(Sessions.folderFilesStay, mapOf("branch" to branch, "workspace" to from))
        }
        if (!target.runnerOnline) paragraphs += l10n.t(Sessions.folderTheRunnerOffline)
        return paragraphs.joinToString("\n\n")
    }
}
