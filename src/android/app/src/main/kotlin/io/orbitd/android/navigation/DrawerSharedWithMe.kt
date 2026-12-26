package io.orbitd.android.navigation

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.guests.GuestCopy
import io.orbitd.android.core.guests.GuestSessionSummary
import io.orbitd.android.core.guests.SharedWithMe
import io.orbitd.android.core.guests.guestSessions
import io.orbitd.android.directory.directoryError
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.toast.OrbitToasts
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider

/** Whether [id] is one of the rows, in either id spelling — what highlights the open row (OrbitKit `SharedWithMe.contains`). */
internal fun sharedWithMeContains(sessions: List<GuestSessionSummary>, id: String?): Boolean =
    id != null && sessions.any { ObjectId.same(it.id, id) }

/** Shared with me as `GET /guest-sessions` last answered: read as the drawer is composed, then every minute while the app is on screen
 * (web `SHARED_WITH_ME_POLL_MS`) — a session can be shared with you, or stop being, at any time. A failed read keeps the last rows; a
 * Leave drops its row at once. */
@Composable
internal fun rememberSharedWithMe(api: OrbitApi, handle: SessionHandle): MutableState<List<GuestSessionSummary>> {
    val rows = remember(handle) { mutableStateOf<List<GuestSessionSummary>>(emptyList()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, handle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try { rows.value = api.guestSessions(handle) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { }
                delay(SharedWithMe.REFRESH_MS)
            }
        }
    }
    return rows
}

/** Shared with me (web `SharedWithMeGroup`, boards docs/mocks/share-links/10-session-guests-3 and 15-shared-with-me-tidy): the drawer's
 * last group, every session other people invited you to reply in, whatever its owner filed it as. Each row is one line, the title and
 * how long ago it last moved; a press opens its guest view, and the row of the one open now ([openId]) is highlighted. A long press
 * opens its menu: who shared it and how it stands, then Open, Copy link ([link]) and Leave…, which asks first and then [leave]s. No
 * group while there is none. */
@Composable
internal fun DrawerSharedWithMe(sessions: List<GuestSessionSummary>, openId: String?, link: (String) -> String,
    leave: suspend (GuestSessionSummary) -> Unit, select: (String, OrbitRoute) -> Unit) {
    if (!SharedWithMe.showsGroup(sessions)) return
    var leaving by remember { mutableStateOf<GuestSessionSummary?>(null) }
    DrawerGroupLabel(GuestCopy.SHARED_WITH_ME, sessions.size)
    sessions.forEach { session ->
        key(session.id) {
            SharedWithMeRow(session, ObjectId.same(session.id, openId), link(session.id), open = {
                select(guestDestination(session.id), OrbitRoute(Destination.GUEST_SESSION, session.id, origin = Origin.DRAWER))
            }, askLeave = { leaving = session })
        }
    }
    leaving?.let { session -> LeaveDialog(session, { leaving = null }) { leave(session) } }
}

@Composable
private fun SharedWithMeRow(session: GuestSessionSummary, selected: Boolean, link: String, open: () -> Unit, askLeave: () -> Unit) {
    var menuOpen by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val title = SharedWithMe.title(session)
    val about = SharedWithMe.about(session)
    Box {
        DrawerRow(selected, open, Modifier.testTag("shared-with-me:${session.id}").semantics { contentDescription = "$title, $about" },
            onLongClick = { menuOpen = true }, longClickLabel = "Options for $title") {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(SharedWithMe.ago(session), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        OrbitDropdownMenu(menuOpen, { menuOpen = false }, Modifier.testTag("shared-with-me-menu")) {
            // What the web's tooltip says: the row is one line, so who shared it and how it stands head its menu.
            Text(about, Modifier.padding(horizontal = 12.dp, vertical = 8.dp), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            OrbitMenuDivider()
            DropdownMenuItem(text = { Text(SharedWithMeCopy.OPEN) }, onClick = { menuOpen = false; open() })
            DropdownMenuItem(text = { Text(SharedWithMeCopy.COPY_LINK) }, onClick = {
                menuOpen = false; clipboard.setText(AnnotatedString(link)); OrbitToasts.show(SharedWithMeCopy.LINK_COPIED)
            })
            OrbitMenuDivider()
            DropdownMenuItem(text = { Text(SharedWithMeCopy.LEAVE, color = MaterialTheme.colorScheme.error) },
                onClick = { menuOpen = false; askLeave() }, modifier = Modifier.testTag("shared-with-me-leave"))
        }
    }
}

/** Leave… asks first: it cannot be undone, only its owner inviting you again brings it back (web's confirm, same words). A failed
 * leave keeps the row and says why in the dialog. */
@Composable
private fun LeaveDialog(session: GuestSessionSummary, dismiss: () -> Unit, leave: suspend () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismissRequest = { if (!busy) dismiss() }, modifier = Modifier.testTag("shared-with-me-leave-dialog"),
        title = { Text(SharedWithMeCopy.leaveTitle(SharedWithMe.title(session))) },
        text = {
            Column {
                Text(SharedWithMeCopy.leaveBody(session.ownerName))
                error?.let { Text(it, Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy, modifier = Modifier.testTag("shared-with-me-leave-confirm"), onClick = {
                busy = true; error = null
                scope.launch {
                    try { leave(); dismiss() }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (failure: Exception) { error = directoryError(failure, l10n) }
                    finally { busy = false }
                }
            }) { Text(SharedWithMeCopy.LEAVE_CONFIRM, color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = dismiss) { Text(SharedWithMeCopy.CANCEL) } })
}

/** The words of a Shared with me row's menu and its Leave confirm, the web's (SharedWithMe.tsx). */
internal object SharedWithMeCopy {
    const val OPEN = "Open"
    const val COPY_LINK = "Copy link"
    const val LINK_COPIED = "Link copied"
    const val LEAVE = "Leave…"
    const val LEAVE_CONFIRM = "Leave"
    const val CANCEL = "Cancel"
    fun leaveTitle(title: String) = "Leave “$title”?"
    fun leaveBody(owner: String) = "It leaves Shared with me, and you can no longer open it or reply in it. " +
        "Your messages still waiting to be sent are withdrawn. $owner can invite you again."
}
