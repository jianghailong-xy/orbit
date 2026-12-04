package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.BackgroundRow
import io.orbitd.android.core.cards.SessionSandbox
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.watch.WatchIcons
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant

/** The Sandboxes row's own copy (web SessionSandboxesStrip.tsx, OrbitKit SessionSandboxesBand); the row's other words
 *  are the shared [SessionSandbox] port's, identical with the web and the Apple clients. */
internal object SandboxesCopy {
    const val STOP = "Stop"
    const val DELETE = "Delete"
    const val CANCEL = "Cancel"
    const val STOP_TITLE = "Stop this sandbox?"
    const val STOP_BODY = "Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was."
    const val HIDE = "Hide sandboxes"
    /** What a refused Stop or Delete says in a toast when the server's own words do not say it. */
    const val ACTION_FAILED = "The sandbox action failed."
    fun refusal(error: Exception): String =
        (error as? ApiError)?.messages?.joinToString("\n")?.ifEmpty { null } ?: ACTION_FAILED
}

internal enum class SandboxAction(val verb: String) { STOP(SandboxesCopy.STOP), DELETE(SandboxesCopy.DELETE) }

/**
 * The Sandboxes row of the session panel (docs/sandbox-design.md §9; web `SessionSandboxesStrip`, OrbitKit
 * `SessionSandboxesBand`), in the same band as the Background row and folded by the same shared rule: hidden while the
 * session has none and while the server has sandboxes off (the route is a 404, answered once, never retried). Folded it
 * names one sandbox — a running one, several taking turns newest first every 3 s, else the one that stopped last — with
 * "N running" beside it only when more than one is listed and any runs, and a spinner at the trailing edge only while
 * any runs (owner decision 2026-12-04: no ✕, stop or dash mark otherwise). Opened it lists them running first, then
 * stopped and failed, then deleted, each newest first, with Stop on a running one and Delete on every kept one, both
 * behind their question, and a deleted row muted with no actions. It reads again every 3 s while any sandbox is between
 * states, else every 30 s, and right after a Stop or Delete.
 */
@Composable
internal fun SandboxesTray(door: SandboxDoor, sessionId: String, folded: Boolean = false, clock: () -> Instant = { Instant.now() }) {
    var rows by remember(sessionId) { mutableStateOf<List<SessionSandbox>>(emptyList()) }
    var off by remember(sessionId) { mutableStateOf(false) }
    var tick by remember(sessionId) { mutableIntStateOf(0) }
    var now by remember { mutableStateOf(clock()) }
    LaunchedEffect(door, sessionId, tick) {
        while (true) {
            try {
                val list = door.list()
                if (list == null) { off = true; return@LaunchedEffect }
                rows = SessionSandbox.ordered(list.map(SessionSandbox::of), sessionId)
                now = clock()
            } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {}
            delay(if (rows.any { it.transitioning }) 3_000L else 30_000L)
        }
    }
    if (off) return
    val row = remember(rows) { SessionSandbox.fold(rows) } ?: return
    var open by rememberSaveable { mutableStateOf(false) }
    // Which rotating name shows: kept here, above the folded row, so a pause holds it and it goes on from there.
    val names = (row.name as? BackgroundRow.Name.Rotate)?.items?.takeIf { it.size > 1 }
    val ids = names?.map { it.id }.orEmpty()
    // A new set of running names starts again from the newest.
    var turn by remember(ids) { mutableIntStateOf(0) }
    val paused = BackgroundTrayLogic.paused(open, rememberForeground(), folded)
    LaunchedEffect(ids, paused) {
        if (names == null || paused) return@LaunchedEffect
        while (true) {
            delay(BackgroundRow.ROTATE_PER_NAME_MS.toLong())
            turn = (turn + 1) % names.size
        }
    }
    val item = when (val name = row.name) {
        is BackgroundRow.Name.One -> name.item
        is BackgroundRow.Name.Rotate -> name.items[turn % name.items.size]
    }
    // The rule names a running sandbox whenever one runs (web: rotate mode, or the one name wearing the running mark).
    val anyRunning = row.name is BackgroundRow.Name.Rotate || item.mark == BackgroundRow.Mark.RUNNING
    var question by remember { mutableStateOf<Pair<SessionSandbox, SandboxAction>?>(null) }
    question?.let { (sandbox, action) -> SandboxQuestion(sandbox, action, door, refresh = { tick++ }) { question = null } }
    val shape = RoundedCornerShape(8.dp)
    val accent = MaterialTheme.colorScheme.primary
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp).clip(shape)
        .background(accent.copy(alpha = 0.04f)).border(1.dp, accent.copy(alpha = 0.10f), shape).testTag("sandboxes-tray")) {
        if (open) {
            SandboxesHeader(row.countLine) { open = false }
            HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
            Column(Modifier.fillMaxWidth().heightIn(max = 320.dp).verticalScroll(rememberScrollState()).testTag("sandboxes-tray:list")) {
                rows.forEachIndexed { index, sandbox ->
                    if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f))
                    SandboxRow(sandbox, now) { action -> question = sandbox to action }
                }
            }
        } else {
            FoldedRow(row, item, R.drawable.ic_cloud, "sandboxes-tray", open = { open = true }) {
                // A spinner at the trailing edge only while any sandbox runs; with none running there is no mark.
                if (anyRunning) StatusIcon("running")
            }
        }
    }
}

@Composable
private fun SandboxesHeader(count: String?, close: () -> Unit) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = SandboxesCopy.HIDE, onClick = close)
        .heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 3.dp).testTag("sandboxes-tray:header"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.ic_cloud), null, Modifier.size(14.dp), tint = secondary)
        Text(SessionSandbox.LABEL, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
        if (count != null) Text(count, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
        else androidx.compose.foundation.layout.Spacer(Modifier.weight(1f))
        Icon(WatchIcons.chevronDown, null, Modifier.size(14.dp), tint = secondary)
    }
}

/** One sandbox: purpose (or its image line) headed, its state beside it, Stop and Delete where they belong; under the
 * head the image's short name and digest (when the purpose heads it), its disk and the time left or how long it is kept. */
@Composable
private fun SandboxRow(sandbox: SessionSandbox, now: Instant, ask: (SandboxAction) -> Unit) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val facts = listOfNotNull(
        if (sandbox.purposeLine != null) sandbox.imageLine else null,
        sandbox.diskLine,
        sandbox.timeLine(now),
    ).joinToString(" · ")
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 5.dp).testTag("sandbox-row:${sandbox.id}")) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(sandbox.purposeLine ?: sandbox.imageLine, Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                color = if (sandbox.deleted) secondary else MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(sandbox.stateLine(now), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
            if (sandbox.state == "RUNNING") TextButton(onClick = { ask(SandboxAction.STOP) },
                Modifier.testTag("sandbox-row:${sandbox.id}:stop")) {
                Text(SandboxesCopy.STOP, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
            if (!sandbox.deleted) TextButton(onClick = { ask(SandboxAction.DELETE) },
                Modifier.testTag("sandbox-row:${sandbox.id}:delete")) {
                Text(SandboxesCopy.DELETE, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
        Text(facts, style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Stop and Delete ask first (web `Popconfirm`, OrbitKit `SessionSandboxesBand.alert`): what it does and that Delete
 * cannot be undone, then act and read the list again. */
@Composable
private fun SandboxQuestion(sandbox: SessionSandbox, action: SandboxAction, door: SandboxDoor, refresh: () -> Unit, done: () -> Unit) {
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf(false) }
    val tag = "sandbox-${action.name.lowercase()}"
    AlertDialog(onDismissRequest = { if (!pending) done() }, modifier = Modifier.testTag("$tag-dialog"),
        title = { Text(if (action == SandboxAction.STOP) SandboxesCopy.STOP_TITLE else sandbox.deleteTitle) },
        text = { Text(if (action == SandboxAction.STOP) SandboxesCopy.STOP_BODY else sandbox.deleteDescription) },
        confirmButton = { TextButton(enabled = !pending, modifier = Modifier.testTag("$tag-confirm"), onClick = {
            pending = true
            scope.launch {
                try {
                    if (action == SandboxAction.STOP) door.stop(sandbox.id) else door.delete(sandbox.id)
                    refresh()
                    done()
                } catch (cancel: CancellationException) { throw cancel }
                catch (error: Exception) { OrbitToasts.show(SandboxesCopy.refusal(error), tone = ToastTone.ERROR) }
                finally { pending = false }
            }
        }) { Text(action.verb, color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(enabled = !pending, modifier = Modifier.testTag("$tag-cancel"), onClick = done) {
            Text(SandboxesCopy.CANCEL) } })
}
