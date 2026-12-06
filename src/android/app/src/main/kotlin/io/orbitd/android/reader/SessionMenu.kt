package io.orbitd.android.reader

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.protocol.SessionAction
import io.orbitd.android.directory.DirectoryDialog
import io.orbitd.android.directory.DirectorySession
import io.orbitd.android.directory.SessionActions
import io.orbitd.android.directory.SessionView
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.Origin
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.taskprojects.SharePanelCopy
import io.orbitd.android.tasks.resolvedRunState
import io.orbitd.android.toast.OrbitToasts
import kotlinx.serialization.json.JsonObject

/** A run that is live — queued, running, waiting for input or interrupted — is what completing the session or moving it
 * to Trash stops (OrbitKit `SessionRunState.isLive`). */
private val LIVE = setOf("QUEUED", "RUNNING", "AWAITING_INPUT", "INTERRUPTED")

/** Corner radius of the session overflow menu, matching iOS's floating menu card (`ComposerAddMenu` / `RowContextMenu`). */
internal val SessionMenuShape = RoundedCornerShape(26.dp)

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
    open: (OrbitRoute) -> Unit, dialog: (DirectoryDialog) -> Unit, settings: () -> Unit, left: () -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val enabled = session != null
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    Box(
        modifier = Modifier
            .size(SESSION_HEADER_PILL_HEIGHT)
            .clickable(enabled = enabled, role = Role.Button, onClick = { expanded = true })
            .semantics { contentDescription = "Session actions" },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(R.drawable.ic_more_horiz),
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.38f),
        )
        if (session != null) DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            modifier = Modifier.widthIn(min = 250.dp, max = 280.dp).testTag("session-menu"),
            offset = DpOffset((-8).dp, 6.dp),
            shape = SessionMenuShape,
            containerColor = if (light) Color.White else Color(0xFF252527),
            tonalElevation = 0.dp,
            shadowElevation = if (light) 14.dp else 10.dp,
            border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.08f else 0.14f)),
        ) {
            fun press(action: () -> Unit): () -> Unit = { expanded = false; action() }
            val view = SessionView.entries.firstOrNull { it.name == session.lifecycleState } ?: SessionView.OPEN
            val restorable = writable && session.capabilities?.allows(SessionAction.RESTORE) != false
            val restore = press { actions.restore(session.id, session.title) }
            Spacer(Modifier.height(2.dp))
            if (view == SessionView.TRASH) {
                SessionMenuItem("Settings", R.drawable.ic_settings, onClick = press(settings))
                SessionMenuDivider()
                SessionMenuItem("Move to Open", R.drawable.ic_tray_arrow_up, restorable, onClick = restore)
                SessionMenuDivider()
                SessionMenuItem("Delete Permanently", R.drawable.ic_trash_slash, writable, danger = true,
                    onClick = press { dialog(DirectoryDialog.Purge(session)) })
            } else {
                val stops = if (detail?.let(::resolvedRunState) in LIVE) "Stops the current run" else null
                SessionMenuItem(SharePanelCopy.share, R.drawable.ic_share, onClick = press { dialog(DirectoryDialog.Share(session)) })
                SessionMenuItem(SharePanelCopy.copyLink, R.drawable.ic_link,
                    onClick = press { clipboard.setText(AnnotatedString(link)); OrbitToasts.show(SharePanelCopy.linkCopied) })
                SessionMenuDivider()
                SessionMenuItem("Rename…", R.drawable.ic_edit, writable, onClick = press { dialog(DirectoryDialog.Rename(session)) })
                SessionMenuItem(
                    title = if (session.pinnedAt == null) "Pin" else "Unpin",
                    icon = if (session.pinnedAt == null) R.drawable.ic_pin else R.drawable.ic_pin_slash,
                    enabled = writable,
                    onClick = press { actions.pin(session.id, session.pinnedAt == null) },
                )
                SessionMenuItem("Move…", R.drawable.ic_folder, writable && session.workspace != null,
                    onClick = press { dialog(DirectoryDialog.Move(session)) })
                SessionMenuItem("Tags…", R.drawable.ic_tag, writable, onClick = press { dialog(DirectoryDialog.Tags(session)) })
                SessionMenuItem("Settings", R.drawable.ic_settings, onClick = press(settings))
                val task = detail?.string("taskId")
                val project = detail?.string("projectId")
                if (task != null || project != null) SessionMenuDivider()
                if (task != null) SessionMenuItem("Open Task", R.drawable.ic_arrow_up_right,
                    onClick = press { open(OrbitRoute(Destination.TASK, task, origin = Origin.LINK)) })
                else if (project != null) SessionMenuItem("Open Project", R.drawable.ic_arrow_up_right,
                    onClick = press { open(OrbitRoute(Destination.PROJECT, project, origin = Origin.LINK)) })
                SessionMenuDivider()
                if (view == SessionView.COMPLETED) SessionMenuItem("Move to Open", R.drawable.ic_tray_arrow_up, restorable, onClick = restore)
                else SessionMenuItem("Complete Session", R.drawable.ic_check_circle,
                    writable && session.capabilities?.allows(SessionAction.COMPLETE) != false, stops,
                    onClick = press { actions.complete(session.id, session.title, left) })
                SessionMenuDivider()
                SessionMenuItem("Move to Trash", R.drawable.ic_trash, writable, stops, danger = true,
                    onClick = press { actions.trash(session.id, session.title, left) })
            }
            Spacer(Modifier.height(2.dp))
        }
    }
}

/** One action row of [SessionMenu]: 19 dp leading icon, 14 dp gap, 17 sp regular label, optional muted subtitle, red when [danger]. */
@Composable
private fun SessionMenuItem(
    title: String,
    @DrawableRes icon: Int,
    enabled: Boolean = true,
    note: String? = null,
    danger: Boolean = false,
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
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 43.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(19.dp), tint = iconColor)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = labelColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (note != null) Text(
                note,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = if (enabled) 0.8f else 0.38f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Subtle inset hairline separating action groups in [SessionMenu], matching iOS's section dividers. */
@Composable
private fun SessionMenuDivider() {
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    HorizontalDivider(
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
        thickness = 0.75.dp,
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.10f else 0.14f),
    )
}
