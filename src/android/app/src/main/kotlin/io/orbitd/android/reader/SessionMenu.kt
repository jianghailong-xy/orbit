package io.orbitd.android.reader

import androidx.annotation.DrawableRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.generated.Macos
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.SessionAction
import io.orbitd.android.directory.DirectoryDialog
import io.orbitd.android.directory.DirectorySession
import io.orbitd.android.directory.SessionActions
import io.orbitd.android.directory.SessionView
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.Origin
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.taskprojects.SharePanelCopy
import io.orbitd.android.tasks.resolvedRunState
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import io.orbitd.android.ui.OrbitMenuItem
import io.orbitd.android.ui.OrbitMenuShape
import kotlinx.serialization.json.JsonObject

/** A run that is live — queued, running, waiting for input or interrupted — is what completing the session or moving it
 * to Trash stops (OrbitKit `SessionRunState.isLive`). */
private val LIVE = setOf("QUEUED", "RUNNING", "AWAITING_INPUT", "INTERRUPTED")

/** Corner radius of the session overflow menu, shared with [OrbitDropdownMenu]. */
internal val SessionMenuShape = OrbitMenuShape

/**
 * The session page's horizontal `⋯` in the floating header bar (iOS d2858a5e8, `ConsoleView.sessionMenu`), in iOS's order and
 * floating card style: Share… and Copy Link; Rename…, Pin/Unpin, Move…, Tags… and Settings; Open Task or Open Project for a
 * session one of them runs; Complete Session, or Move to Open for a completed one; Move to Trash. A trashed session offers
 * Settings, Move to Open and, asked first, Delete Permanently. What would stop a live run says so. Its writes wait for a fresh
 * session and directory ([writable]), as every Android write does; [left] takes the page away once the session is completed,
 * and on the press of Move to Trash — before its request goes, as the row leaves every list then (A05-9).
 *
 * Settings ([settings], docs/mocks/session-settings ⑤) follows Tags…, and heads a trashed one's: its page took in what Android's
 * own Session details showed (worktree and git, the diff, background work), under Info.
 */
@Composable
internal fun SessionMenu(session: DirectorySession?, detail: JsonObject?, link: String, writable: Boolean, actions: SessionActions,
    open: (OrbitRoute) -> Unit, dialog: (DirectoryDialog) -> Unit, settings: () -> Unit, left: () -> Unit, find: (() -> Unit)? = null) {
    var expanded by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val enabled = session != null
    val l10n = LocalOrbitL10n.current
    Box(
        modifier = Modifier
            .size(SESSION_HEADER_PILL_HEIGHT)
            .clickable(enabled = enabled, role = Role.Button, onClick = { expanded = true })
            .semantics { contentDescription = l10n.t(Sessions.transcriptSessionActions) },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(R.drawable.ic_more_horiz),
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.38f),
        )
        if (session != null) OrbitDropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            modifier = Modifier.widthIn(min = 250.dp, max = 280.dp).testTag("session-menu"),
            offset = DpOffset((-8).dp, 6.dp),
        ) {
            fun press(action: () -> Unit): () -> Unit = { expanded = false; action() }
            val view = SessionView.entries.firstOrNull { it.name == session.lifecycleState } ?: SessionView.OPEN
            val restorable = writable && session.capabilities?.allows(SessionAction.RESTORE) != false
            val restore = press { actions.restore(session.id, session.title) }
            if (view == SessionView.TRASH) {
                SessionMenuItem(l10n.t(Sessions.listSettings), R.drawable.ic_settings, onClick = press(settings))
                SessionMenuDivider()
                SessionMenuItem(l10n.t(Sessions.listMoveToOpen), R.drawable.ic_tray_arrow_up, restorable, onClick = restore)
                SessionMenuDivider()
                SessionMenuItem(l10n.t(Sessions.listDeletePermanently), R.drawable.ic_trash_slash, writable, danger = true,
                    onClick = press { dialog(DirectoryDialog.Purge(session)) })
            } else {
                val stops = if (detail?.let(::resolvedRunState) in LIVE) l10n.t(Sessions.transcriptStopsRun) else null
                SessionMenuItem(SharePanelCopy.share(l10n), R.drawable.ic_share, onClick = press { dialog(DirectoryDialog.Share(session)) })
                SessionMenuItem(SharePanelCopy.copyLink(l10n), R.drawable.ic_link,
                    onClick = press { clipboard.setText(AnnotatedString(link)); OrbitToasts.show(SharePanelCopy.linkCopied(l10n)) })
                if (find != null) {
                    SessionMenuDivider()
                    SessionMenuItem(l10n.t(Sessions.consoleFindInSession), R.drawable.ic_search, onClick = press(find))
                }
                SessionMenuDivider()
                SessionMenuItem(l10n.t(Sessions.listRename), R.drawable.ic_edit, writable, onClick = press { dialog(DirectoryDialog.Rename(session)) })
                SessionMenuItem(
                    title = l10n.t(if (session.pinnedAt == null) Sessions.listPin else Sessions.listUnpin),
                    icon = if (session.pinnedAt == null) R.drawable.ic_pin else R.drawable.ic_pin_slash,
                    enabled = writable,
                    onClick = press { actions.pin(session.id, session.pinnedAt == null) },
                )
                SessionMenuItem(l10n.t(Sessions.folderMoveEllipsis), R.drawable.ic_folder, writable && session.workspace != null,
                    onClick = press { dialog(DirectoryDialog.Move(session)) })
                SessionMenuItem(l10n.t(Sessions.tagTagsEllipsis), R.drawable.ic_tag, writable, onClick = press { dialog(DirectoryDialog.Tags(session)) })
                SessionMenuItem(l10n.t(Sessions.listSettings), R.drawable.ic_settings, onClick = press(settings))
                val task = detail?.string("taskId")
                val project = detail?.string("projectId")
                if (task != null || project != null) SessionMenuDivider()
                if (task != null) SessionMenuItem(l10n.t(Sessions.transcriptOpenTask), R.drawable.ic_arrow_up_right,
                    onClick = press { open(OrbitRoute(Destination.TASK, task, origin = Origin.LINK)) })
                else if (project != null) SessionMenuItem(l10n.t(Sessions.projectOpenProject), R.drawable.ic_arrow_up_right,
                    onClick = press { open(OrbitRoute(Destination.PROJECT, project, origin = Origin.LINK)) })
                SessionMenuDivider()
                if (view == SessionView.COMPLETED) SessionMenuItem(l10n.t(Sessions.listMoveToOpen), R.drawable.ic_tray_arrow_up, restorable, onClick = restore)
                else SessionMenuItem(l10n.t(Macos.completeSession), R.drawable.ic_check_circle,
                    writable && session.capabilities?.allows(SessionAction.COMPLETE) != false, stops,
                    onClick = press { actions.complete(session.id, session.title, left) })
                SessionMenuDivider()
                SessionMenuItem(l10n.t(Sessions.listMoveToTrash), R.drawable.ic_trash, writable, stops, danger = true,
                    onClick = press { actions.trash(session.id, session.title, left) })
            }
        }
    }
}

/** One action row of [SessionMenu]: delegates to [OrbitMenuItem]. */
@Composable
private fun SessionMenuItem(
    title: String,
    @DrawableRes icon: Int,
    enabled: Boolean = true,
    note: String? = null,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    OrbitMenuItem(
        label = title,
        icon = icon,
        enabled = enabled,
        note = note,
        danger = danger,
        onClick = onClick,
    )
}

/** Subtle inset hairline separating action groups in [SessionMenu]. */
@Composable
private fun SessionMenuDivider() {
    OrbitMenuDivider()
}
