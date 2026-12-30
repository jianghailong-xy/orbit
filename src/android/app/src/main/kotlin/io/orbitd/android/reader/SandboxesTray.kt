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
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.BackgroundRow
import io.orbitd.android.core.cards.SessionSandbox
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.ui.sandboxMachine
import io.orbitd.android.ui.sandboxOsIcon
import io.orbitd.android.watch.WatchIcons
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant

/** What a refused Stop says in a toast: the server's own words, or that it failed where it said none. */
private fun refusal(error: Exception, l10n: OrbitL10n): String =
    (error as? ApiError)?.messages?.joinToString("\n")?.ifEmpty { null } ?: l10n.t(Sessions.transcriptSandboxActionFailed)

/**
 * The Sandboxes row of the session panel (docs/sandbox-design.md §9; web `SessionSandboxesStrip`, OrbitKit
 * `SessionSandboxesBand`), in the same band as the Background row and folded by the same shared rule: hidden while the
 * session has none and while the server has sandboxes off (the route is a 404, answered once, never retried). Folded it
 * names one sandbox — a running one, several taking turns newest first every 3 s, else the one that stopped last — with
 * "N running" beside it only when more than one is listed and any runs, and a spinner at the trailing edge only while
 * any runs (owner decision 2026-12-04: no ✕, stop or dash mark otherwise). Opened it lists them running first, then
 * stopped and failed, then deleted, each newest first; the only action is Stop on a running one, behind its question
 * (owner ruling 2026-12-04: no Delete here — a stopped sandbox is deleted by itself 30 days after its last stop, and
 * Settings keeps Delete), and a deleted row is muted with no actions. A queued one (§16.8) says it waits for room, with
 * its place and since when, and has Stop waiting in Stop's place: the same stop. It reads again every 3 s while any
 * sandbox is between states, else every 30 s, and right after a Stop.
 */
/** One press of a notice's `Open in Sandboxes ›`: a fresh request each press, so the same sandbox can be asked for again. */
internal data class SandboxReveal(val id: String, val token: Long = System.nanoTime())

@Composable
internal fun SandboxesTray(
    door: SandboxDoor,
    sessionId: String,
    folded: Boolean = false,
    reveal: SandboxReveal? = null,
    clock: () -> Instant = { Instant.now() },
    onRows: (List<SessionSandbox>) -> Unit = {},
) {
    var rows by remember(sessionId) { mutableStateOf<List<SessionSandbox>>(emptyList()) }
    var off by remember(sessionId) { mutableStateOf(false) }
    var tick by remember(sessionId) { mutableIntStateOf(0) }
    var now by remember { mutableStateOf(clock()) }
    LaunchedEffect(door, sessionId, tick) {
        while (true) {
            try {
                val list = door.list()
                if (list == null) { off = true; onRows(emptyList()); return@LaunchedEffect }
                rows = SessionSandbox.ordered(list.map(SessionSandbox::of), sessionId)
                onRows(rows)
                now = clock()
            } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {}
            delay(if (rows.any { it.transitioning }) 3_000L else 30_000L)
        }
    }
    if (off) return
    val l10n = LocalOrbitL10n.current
    val row = remember(rows, l10n) { SessionSandbox.fold(rows)?.let { SandboxWords.row(it, l10n) } } ?: return
    var open by rememberSaveable { mutableStateOf(false) }
    var marked by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(reveal) {
        val asked = reveal ?: return@LaunchedEffect
        open = true
        marked = asked.id
        delay(2_000)
        if (marked == asked.id) marked = null
    }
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
    var stopping by remember { mutableStateOf<SessionSandbox?>(null) }
    // Stop waiting is the same stop with nothing running to ask about.
    val scope = rememberCoroutineScope()
    val stopWaiting: (SessionSandbox) -> Unit = { sandbox ->
        scope.launch {
            try {
                door.stop(sandbox.id)
                tick++
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { OrbitToasts.show(refusal(error, l10n), tone = ToastTone.ERROR) }
        }
    }
    stopping?.let { sandbox -> StopQuestion(sandbox, door, refresh = { tick++ }) { stopping = null } }
    val shape = RoundedCornerShape(8.dp)
    // iOS `composerBandCard` (`Color.primary` 4% fill / 10% border) in `ComposerBand`'s 16dp gutter, matching `SessionAgentsCard`, `BackgroundTray`, `SessionTasksCard`, and `WorktreeBar`.
    val ink = MaterialTheme.colorScheme.onSurface
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp).clip(shape)
        .background(ink.copy(alpha = 0.04f)).border(1.dp, ink.copy(alpha = 0.1f), shape).testTag("sandboxes-tray")) {
        if (open) {
            SandboxesHeader(row.countLine) { open = false }
            HorizontalDivider(color = ink.copy(alpha = 0.08f))
            Column(Modifier.fillMaxWidth().heightIn(max = 320.dp).verticalScroll(rememberScrollState()).testTag("sandboxes-tray:list")) {
                rows.forEachIndexed { index, sandbox ->
                    if (index > 0) HorizontalDivider(color = ink.copy(alpha = 0.06f))
                    SandboxRow(sandbox, now, stop = { stopping = sandbox }, stopWaiting = { stopWaiting(sandbox) },
                        marked = marked == sandbox.id)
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
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = l10n.t(Sessions.transcriptHideSandboxes), onClick = close)
        .heightIn(min = 30.dp).padding(horizontal = 10.dp, vertical = 3.dp).testTag("sandboxes-tray:header"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.ic_cloud), null, Modifier.size(14.dp), tint = secondary)
        Text(l10n.t(Sessions.transcriptSandboxes), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
        if (count != null) Text(count, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
        else androidx.compose.foundation.layout.Spacer(Modifier.weight(1f))
        Icon(WatchIcons.chevronDown, null, Modifier.size(14.dp), tint = secondary)
    }
}

/** One sandbox: its system's logo, purpose (or its system and image) headed, its state beside it, Stop on a running one, Stop waiting on a
 * queued one and nothing else
 * (owner ruling 2026-12-04: no Delete here); under the head its system and image (when the purpose heads
 * it), its CPU and memory, its disk and the time left or how long it is kept. A discarded Windows or macOS sandbox or Android device says why and
 * when it stopped on that second line instead of beside the head: "Stopped: stopped by you · Files deleted 45m ago" left
 * the head a few letters (owner, W10 board Q4). */
@Composable
private fun SandboxRow(sandbox: SessionSandbox, now: Instant, stop: () -> Unit, stopWaiting: () -> Unit, marked: Boolean = false) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val stateBelow = sandbox.deleted && sandbox.isEphemeral
    val l10n = LocalOrbitL10n.current
    // A team's viewer stops nothing.
    val mayStop = LocalAccounts.current.mayWork
    val machine = sandboxMachine(sandbox.kind, sandbox.machineDetail,
        if (sandbox.deleted) secondary else MaterialTheme.colorScheme.onSurface, l10n)
    val said = listOfNotNull(
        sandbox.computeLine(l10n),
        SandboxWords.disk(sandbox, l10n),
        SandboxWords.time(sandbox, now, l10n),
        sandbox.failureLine,
        if (stateBelow) SandboxWords.state(sandbox, now, l10n) else null,
    ).joinToString(" · ")
    val facts = buildAnnotatedString {
        if (sandbox.purposeLine != null) {
            append(machine)
            if (said.isNotEmpty()) append(" · ")
        }
        append(said)
    }
    Column(Modifier.fillMaxWidth()
        .background(if (marked) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f) else androidx.compose.ui.graphics.Color.Transparent)
        .padding(horizontal = 12.dp, vertical = 5.dp).testTag("sandbox-row:${sandbox.id}")) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(sandboxOsIcon(sandbox.kind)), null, Modifier.size(15.dp), tint = secondary)
            Text(sandbox.purposeLine ?: sandbox.machineLabel, Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                color = if (sandbox.deleted) secondary else MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!stateBelow) Text(SandboxWords.state(sandbox, now, l10n), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
            if (mayStop && sandbox.state == "RUNNING") TextButton(onClick = stop,
                Modifier.testTag("sandbox-row:${sandbox.id}:stop")) {
                Text(l10n.t(Settings.sandboxesStop), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
            if (mayStop && sandbox.state == "QUEUED") TextButton(onClick = stopWaiting,
                Modifier.testTag("sandbox-row:${sandbox.id}:stop-waiting")) {
                Text(l10n.t(Settings.sandboxesStopWaiting), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
        // With its CPU and memory the line rarely fits a phone, and the time left comes last: it may take a second one.
        // Why a macOS one failed is said whole.
        Text(facts, style = MaterialTheme.typography.labelSmall, color = secondary,
            maxLines = if (sandbox.failureLine != null) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
    }
}

/** Stop asks first (web `Popconfirm`): what stopping does, then act and read the list again. */
@Composable
private fun StopQuestion(sandbox: SessionSandbox, door: SandboxDoor, refresh: () -> Unit, done: () -> Unit) {
    val scope = rememberCoroutineScope()
    val l10n = LocalOrbitL10n.current
    var pending by remember { mutableStateOf(false) }
    AlertDialog(onDismissRequest = { if (!pending) done() }, modifier = Modifier.testTag("sandbox-stop-dialog"),
        title = { Text(l10n.t(Settings.sandboxesStopTitle)) },
        text = { Text(SandboxWords.stopQuestion(sandbox, l10n)) },
        confirmButton = { TextButton(enabled = !pending, modifier = Modifier.testTag("sandbox-stop-confirm"), onClick = {
            pending = true
            scope.launch {
                try {
                    door.stop(sandbox.id)
                    refresh()
                    done()
                } catch (cancel: CancellationException) { throw cancel }
                catch (error: Exception) { OrbitToasts.show(refusal(error, l10n), tone = ToastTone.ERROR) }
                finally { pending = false }
            }
        }) { Text(l10n.t(Settings.sandboxesStop), color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(enabled = !pending, modifier = Modifier.testTag("sandbox-stop-cancel"), onClick = done) {
            Text(l10n.t(Common.cancel)) } })
}
