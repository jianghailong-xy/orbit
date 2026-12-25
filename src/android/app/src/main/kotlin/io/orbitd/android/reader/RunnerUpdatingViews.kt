package io.orbitd.android.reader

import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import androidx.compose.foundation.clickable
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.QueuedCapacity
import io.orbitd.android.directory.QueuedClone
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import io.orbitd.android.directory.QueuedAccountPaused
import io.orbitd.android.directory.QueuedDiskLow
import io.orbitd.android.directory.QueuedMemoryLow
import io.orbitd.android.R
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import androidx.compose.ui.res.painterResource
import io.orbitd.android.directory.QueuedGate
import io.orbitd.android.directory.RunningOverLimit
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import kotlinx.coroutines.launch
import io.orbitd.android.directory.RunnerUpdating
import io.orbitd.android.directory.RunnerUpdatingPart
import java.time.Instant
import kotlinx.coroutines.delay

/** A clock that moves every 30 seconds, for the waits counted in minutes (web `useMinuteNow`). */
@Composable
internal fun rememberMinuteNow(): Instant {
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = Instant.now() } }
    return now
}

/**
 * The queued page of a session held by its runner's update (board 2 ②–③, board 5's phone; web `RunnerUpdatingQueued`): why, with the
 * turns it waits for as links, and how long it has waited, centred; then [later], Later… and Update Now… for the session's runner.
 */
@Composable
internal fun RunnerUpdatingQueued(gate: QueuedGate, machine: String?, openSession: (String) -> Unit, modifier: Modifier = Modifier,
    now: Instant = rememberMinuteNow(), later: (@Composable () -> Unit)? = null) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val link = MaterialTheme.colorScheme.primary
    val parts = remember(gate, machine, l10n) { RunnerUpdating.runnerUpdatingDescription(gate, machine, l10n) }
    val waited = RunnerUpdating.runnerUpdatingWaited(gate, now, l10n)
    Column(modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp).testTag("runner-updating"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(RunnerUpdating.runnerUpdatingTitle(gate, l10n), Modifier.testTag("runner-updating:title"), style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        val open by rememberUpdatedState(openSession)
        val text = remember(parts, link) { buildAnnotatedString {
            parts.forEach { part -> when (part) {
                is RunnerUpdatingPart.Words -> append(part.text)
                is RunnerUpdatingPart.Session ->
                    withLink(LinkAnnotation.Clickable(part.id, TextLinkStyles(SpanStyle(color = link))) { open(part.id) }) { append(part.title) }
            } }
        } }
        Text(text, Modifier.testTag("runner-updating:description"), style = MaterialTheme.typography.bodyMedium, color = secondary,
            textAlign = TextAlign.Center)
        waited?.let { Text(it, Modifier.testTag("runner-updating:waited"), style = MaterialTheme.typography.bodySmall, color = secondary) }
        later?.let { Column(Modifier.padding(top = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) { it() } }
    }
}

/**
 * The foot row under the message the update holds (board 2 ⑤; web `RunnerUpdatingTag`): `Queued · runner updating`, in the meta
 * voice, the reason dotted-underlined because a press opens why — the update's account and, on its own line, how long it has waited.
 * A full runner, run or batch is drawn the same way in [QueuedCapacity]'s words, `Queued · runner full` (web `CapacityHeldTag`,
 * docs/mocks/queued-card-runner-full), its popover ending in [runNow] where the session can be started over the limit. Keep Free's
 * hold has no tag: [DiskLowCard] says it. With [cancel] — under an accepted message no runner has taken yet
 * ([cancellableHeldTurn]) — the row ends ` · Cancel`, which takes the message back (web `HeldFoot`).
 */
@Composable
internal fun RunnerUpdatingFoot(gate: QueuedGate, machine: String?, modifier: Modifier = Modifier, now: Instant = rememberMinuteNow(),
    later: (@Composable () -> Unit)? = null, cancel: (() -> Unit)? = null, runNow: (@Composable () -> Unit)? = null) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.labelSmall
    var open by remember { mutableStateOf(false) }
    val full = QueuedCapacity.isCapacityHeld(gate)
    Row(modifier.testTag("runner-updating-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(RunnerUpdating.queued(l10n), style = style, color = secondary)
        Text("·", style = style, color = secondary)
        Text(if (full) QueuedCapacity.tag(gate, l10n) else RunnerUpdating.runnerUpdatingTag(gate, l10n), Modifier.clickable(role = Role.Button) { open = true }
            .drawBehind {
                val y = size.height - 1.dp.toPx()
                drawLine(secondary, Offset(0f, y), Offset(size.width, y), strokeWidth = 1.dp.toPx(),
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 2.dp.toPx())))
            }.testTag("runner-updating-foot:reason"), style = style, color = secondary)
        if (cancel != null) {
            Text("·", style = style, color = secondary)
            Text(l10n.t(Common.cancel), Modifier.clickable(role = Role.Button, onClick = cancel).testTag("runner-updating-foot:cancel"), style = style,
                color = MaterialTheme.colorScheme.primary)
        }
    }
    if (open) Dialog({ open = false }) {
        Surface(shape = RoundedCornerShape(14.dp), tonalElevation = 6.dp, modifier = Modifier.widthIn(max = 320.dp).testTag("runner-updating-pop")) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(if (full) QueuedCapacity.title(gate, l10n) else RunnerUpdating.runnerUpdatingTitle(gate, l10n),
                    style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                if (full) CapacityHeldPopBody(QueuedCapacity.pop(gate, machine, l10n), QueuedCapacity.waited(gate, now, l10n))
                else {
                    val waited = RunnerUpdating.runnerUpdatingWaited(gate, now, l10n)
                    Text(RunnerUpdating.runnerUpdatingMessageText(gate, machine, l10n) +
                        (waited?.let { "\n" + l10n.t(Sessions.transcriptCapacityWaitedSentence, mapOf("waited" to it)) } ?: ""),
                        Modifier.testTag("runner-updating-pop:text"), style = MaterialTheme.typography.bodyMedium)
                }
                if (full) runNow?.invoke() else later?.invoke()
            }
        }
    }
}

/**
 * A full runner's, run's or batch's popover as the owner picked it (docs/mocks/runner-full-popover ④; web `CapacityHeldTag`): the count,
 * a meter of its slots — turns, slots background jobs hold (striped), free, and any turn past the limit in the warning colour — with a
 * legend where jobs hold any, then when the message is sent and how long it has waited.
 */
@Composable
private fun CapacityHeldPopBody(pop: QueuedCapacity.Pop, waited: String?) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val turn = MaterialTheme.colorScheme.primary
    val job = turn.copy(alpha = 0.35f)
    val stripe = Modifier.drawBehind {
        drawRect(job.copy(alpha = 0.15f))
        val step = 6.dp.toPx()
        var x = -size.height
        while (x < size.width) {
            drawLine(job, Offset(x, size.height), Offset(x + size.height, 0f), strokeWidth = 3.dp.toPx() / 1.414f)
            x += step
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(pop.headline, Modifier.testTag("capacity-pop:headline"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
        pop.meter?.let { meter ->
            val used = meter.turns + meter.jobs
            val free = MaterialTheme.colorScheme.surfaceVariant
            val over = LocalOrbitColors.current.needsYou
            Row(Modifier.fillMaxWidth().height(8.dp).testTag("capacity-meter"), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                repeat(maxOf(used, meter.limit)) { i ->
                    val kind = when { i >= meter.limit -> "over"; i < meter.turns -> "turn"; i < used -> "job"; else -> "free" }
                    val paint = when (kind) {
                        "turn" -> Modifier.background(turn)
                        "job" -> stripe
                        "free" -> Modifier.background(free)
                        else -> Modifier.background(over)
                    }
                    Box(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(2.dp)).then(paint).testTag("capacity-meter:$kind"))
                }
            }
        }
        if (pop.legend.size == 2) Row(Modifier.testTag("capacity-legend"), horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(2.dp)
            listOf(Modifier.clip(shape).background(turn), Modifier.clip(shape).then(stripe)).zip(pop.legend).forEach { (swatch, words) ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Box(Modifier.size(9.dp).then(swatch))
                    Text(words, style = MaterialTheme.typography.bodySmall, color = secondary)
                }
            }
        }
        Text(pop.whenSent + (waited?.let { " " + l10n.t(Sessions.transcriptCapacityWaitedSentence, mapOf("waited" to it)) } ?: ""), Modifier.testTag("runner-updating-pop:text"),
            style = MaterialTheme.typography.bodyMedium, color = secondary)
    }
}

/**
 * A session Keep Free holds ([QueuedDiskLow]), as web draws it under a transcript (`.chat-disk-low`, iOS `DiskLowCardView`): a warning
 * row — the icon, the reason left-aligned, and [QueuedDiskLow.startAnyway] at its end, which starts the session below the floor
 * regardless.
 */
@Composable
internal fun DiskLowCard(pending: Boolean, press: () -> Unit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val warning = LocalOrbitColors.current.needsYou
    val shape = RoundedCornerShape(12.dp)
    Row(modifier.fillMaxWidth().background(warning.copy(alpha = 0.1f), shape).border(1.dp, warning.copy(alpha = 0.4f), shape)
        .padding(start = 14.dp, end = 10.dp, top = 10.dp, bottom = 10.dp).testTag("disk-low-card"),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_badge_exclamation), null, Modifier.size(18.dp), tint = warning)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(QueuedDiskLow.title(l10n), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(QueuedDiskLow.wait(l10n), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        OutlinedButton(press, Modifier.testTag("start-anyway"), enabled = !pending,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
            if (pending) CircularProgressIndicator(Modifier.padding(end = 8.dp).size(14.dp), strokeWidth = 2.dp)
            Text(QueuedDiskLow.startAnyway(l10n))
        }
    }
}

/**
 * A session held by its Cloud Runner's memory ([QueuedMemoryLow]): warning row matching [DiskLowCard] and [AccountPausedCard] with no
 * button — it starts automatically once memory frees up.
 */
@Composable
internal fun MemoryLowCard(modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val warning = LocalOrbitColors.current.needsYou
    val shape = RoundedCornerShape(12.dp)
    Row(modifier.fillMaxWidth().background(warning.copy(alpha = 0.1f), shape).border(1.dp, warning.copy(alpha = 0.4f), shape)
        .padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 10.dp).testTag("memory-low-card"),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_badge_exclamation), null, Modifier.size(18.dp), tint = warning)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(QueuedMemoryLow.title(l10n), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(QueuedMemoryLow.wait(l10n), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/**
 * A session its paused account holds ([QueuedAccountPaused]), as web draws it above the composer (`AccountPausedCard`, Apple
 * `AccountPausedCardView`): the Keep Free card's warning row, saying the account was paused, with [QueuedAccountPaused.settings] at its
 * end, which opens the runner's accounts where it can be resumed. Null [openSettings] (no runner known yet) draws no press.
 */
@Composable
internal fun AccountPausedCard(openSettings: (() -> Unit)?, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val warning = LocalOrbitColors.current.needsYou
    val shape = RoundedCornerShape(12.dp)
    Row(modifier.fillMaxWidth().background(warning.copy(alpha = 0.1f), shape).border(1.dp, warning.copy(alpha = 0.4f), shape)
        .padding(start = 14.dp, end = 10.dp, top = 10.dp, bottom = 10.dp).testTag("account-paused-card"),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_badge_exclamation), null, Modifier.size(18.dp), tint = warning)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(QueuedAccountPaused.title(l10n), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(QueuedAccountPaused.text(null, l10n), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (openSettings != null) OutlinedButton(openSettings, Modifier.testTag("account-paused-settings"),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) { Text(QueuedAccountPaused.settings(l10n)) }
    }
}

/**
 * Run now in a full runner's, run's or batch's popover (docs/mocks/queued-run-now ① and ③; web `CapacityHeldTag`): the button, and
 * under it what pressing does, or the server's sentence beside a disabled one. Nothing where [QueuedCapacity.runNowNote] has none.
 */
@Composable
internal fun RunNowAction(gate: QueuedGate, machine: String?, runnerActive: Int?, runnerLimit: Int?, pending: Boolean, press: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val note = QueuedCapacity.runNowNote(gate, machine, runnerActive, runnerLimit, l10n) ?: return
    // Under a hairline, what pressing does beside the button it explains (docs/mocks/runner-full-popover ④).
    HorizontalDivider(Modifier.padding(top = 4.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(note, Modifier.weight(1f).testTag("run-now:note"), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(press, Modifier.testTag("run-now"), enabled = !pending && gate.runNowAvailable && gate.runNowRefusal.isNullOrEmpty()) {
            if (pending) CircularProgressIndicator(Modifier.padding(end = 8.dp).size(16.dp), strokeWidth = 2.dp)
            Text(l10n.t(Sessions.transcriptCapacityRunNow))
        }
    }
}

/** The seq of the message that opened the turn still running: the last one sent that was not a steer, null once a `turn_end` follows
 *  it (web `lastUserEventSeq(events, true)`). */
internal fun openTurnUserSeq(events: List<RunEvent>): Long? {
    for (event in events.asReversed()) {
        if (event.type == "turn_end") return null
        if (event.type == "user" && (event.fields["steer"] as? JsonPrimitive)?.booleanOrNull != true) return event.seq
    }
    return null
}

/**
 * Under the message whose turn was started over its runner's limit, while it runs (board ②; web `RunningOverLimitFoot`):
 * `Running` and an amber `over limit · 17/16`, which a press explains.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RunningOverLimitFoot(overflow: RunningOverLimit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val style = MaterialTheme.typography.labelSmall
    // A step smaller than `Running` and nearly flat, as on the board (docs/mocks/queued-run-now, frame 2) and the web.
    val tag = style.copy(fontSize = 10.sp, lineHeight = 13.sp)
    // The web's --warning, --warning-bg and --warning-border.
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    val ink = if (light) Color(0xFFC2710C) else Color(0xFFE0A23B)
    val fill = if (light) Color(0xFFFFF4E6) else Color(0x26FA8C16)
    val edge = if (light) Color(0xFFFFD591) else Color(0x61FA8C16)
    val hint = rememberTooltipState(isPersistent = true)
    val scope = rememberCoroutineScope()
    Row(modifier.testTag("over-limit-foot"), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(l10n.t(Sessions.displayRunning), style = style, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TooltipBox(TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
            tooltip = { PlainTooltip { Text(QueuedCapacity.overLimitHint(overflow, l10n), Modifier.testTag("over-limit:hint")) } }, state = hint) {
            Text(QueuedCapacity.overLimitTag(overflow, l10n), Modifier.clickable(role = Role.Button) { scope.launch { hint.show() } }
                .background(fill, RoundedCornerShape(5.dp)).border(1.dp, edge, RoundedCornerShape(5.dp))
                .padding(horizontal = 6.dp, vertical = 1.dp).testTag("over-limit"), style = tag, color = ink)
        }
    }
}

/**
 * The waiting card of a session held by its workspace's clone (web `CloneWaitNotice`, board docs/mocks/clone-progress-wait-card ②):
 * what is cloning and where, then the stage and git's percentage over a bar, under both lines. Before git has said a percentage the
 * bar moves without a number. [clone] is null for a failed clone, which says its two plain sentences. [compact] is the card under a
 * transcript.
 */
@Composable
internal fun CloneWaitNotice(clone: QueuedClone.Wait?, failed: Boolean, machine: String?, compact: Boolean, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val title = when {
        clone != null -> QueuedClone.waitTitle(clone.state, clone.repository, l10n)
        failed -> QueuedClone.failedTitle(l10n)
        else -> QueuedClone.title(l10n)
    }
    // Both cards are centred, as web and iOS draw them.
    val align = Alignment.CenterHorizontally
    val pad = if (compact) Modifier.padding(horizontal = 16.dp, vertical = 14.dp) else Modifier.padding(horizontal = 24.dp, vertical = 32.dp)
    Column(modifier.fillMaxWidth().then(pad).testTag("clone-wait"), horizontalAlignment = align, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, Modifier.testTag("clone-wait:title"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center)
        val where = machine?.takeIf { clone != null }
        Text(
            when {
                clone == null && failed -> QueuedClone.failedWait(l10n)
                where != null -> QueuedClone.startsOn(where, l10n)
                else -> QueuedClone.starts(l10n)
            },
            Modifier.testTag("clone-wait:description"), style = MaterialTheme.typography.bodyMedium, color = secondary,
            textAlign = TextAlign.Center)
        if (clone != null) {
            Column(Modifier.padding(top = 4.dp).widthIn(max = 280.dp).fillMaxWidth().testTag("clone-wait:meter"),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(QueuedClone.stage(clone.state, clone.progress, l10n), Modifier.testTag("clone-wait:stage"),
                        style = MaterialTheme.typography.bodySmall, color = secondary)
                    clone.progress?.let {
                        Text("$it%", Modifier.testTag("clone-wait:percent"), style = MaterialTheme.typography.bodySmall, color = secondary)
                    }
                }
                val bar = Modifier.fillMaxWidth().height(6.dp).semantics { contentDescription = title }.testTag("clone-wait:bar")
                val progress = clone.progress
                if (progress != null) {
                    LinearProgressIndicator(progress = { progress / 100f }, modifier = bar, strokeCap = StrokeCap.Round,
                        drawStopIndicator = {}, gapSize = 0.dp)
                } else {
                    LinearProgressIndicator(modifier = bar, strokeCap = StrokeCap.Round, gapSize = 0.dp)
                }
            }
        }
    }
}
