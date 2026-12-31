package io.orbitd.android.reader

import android.content.Context
import android.provider.Settings
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.orbitd.android.R
import io.orbitd.android.core.cards.BackgroundRow
import io.orbitd.android.core.cards.BgJob
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.cards.transcriptCards
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.tasks.TaskTime
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.watch.WatchIcons
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject

/** The Background row's reading of the session, and how its names move (board v2, project 34yq7HVPsPDGBiMEm8sL2; iOS `BackgroundTrayView`). */
internal object BackgroundTrayLogic {
    private val en = OrbitL10n(UiLanguage.EN)

    /** How one name gives way to the next: pushed up from below, or — with animations removed — a crossfade in place. */
    enum class Change { PUSH, CROSSFADE }

    fun change(animationsRemoved: Boolean) = if (animationsRemoved) Change.CROSSFADE else Change.PUSH

    /** Developer options' Remove animations (and the accessibility setting that writes it): the animator duration scale is 0. */
    fun animationsRemoved(context: Context): Boolean =
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

    /** The names stop while the list is open, while the app is not in front and while the band is folded away. */
    fun paused(open: Boolean, foreground: Boolean, folded: Boolean) = open || !foreground || folded

    /** Whether the session's run is not over: a session that is not live has nothing running, whatever its list last said. */
    fun sessionLive(detail: JsonObject?): Boolean =
        (detail?.text("runStatus") ?: detail?.text("status")) !in setOf("SUCCEEDED", "FAILED", "CANCELLED")

    /**
     * When the person last sent a message: the newest user turn somebody typed (OrbitKit `BackgroundRowRule.lastUserMessageAt`). A
     * turn Orbit opened — a wake, a job's news, a task's start, a card — is nobody's message and clears nothing.
     */
    fun lastUserMessageAt(events: List<RunEvent>): String? = events.lastOrNull { e ->
        e.type == "user" && e.ts != null && transcriptCards(e).let { cards -> StickySummary.isAnchor(e, cards) && !StickySummary.isOrbits(cards) }
    }?.ts

    /**
     * When the agent's latest turn started (web `lastAgentTurnStartedAt`): the earliest event of the turn the newest non-user event
     * belongs to, so a wake's turn counts from its recorded note. Null while no agent event carries a turn.
     */
    fun lastAgentTurnStartedAt(events: List<RunEvent>): String? {
        val turnId = events.lastOrNull { it.type != "user" && it.turnId != null && it.ts != null }?.turnId ?: return null
        return events.filter { it.turnId == turnId && it.ts != null }
            .minByOrNull { runCatching { java.time.Instant.parse(it.ts!!) }.getOrDefault(java.time.Instant.MAX) }?.ts
    }

    /** The open list's header count (iOS `countText`): "N running · N total". */
    fun countText(procs: List<JsonObject>, sessionLive: Boolean, l10n: OrbitL10n = en): String {
        val running = procs.count { status(it, sessionLive) == "running" }
        return listOfNotNull(l10n.t(Sessions.displayCountRunning, mapOf("count" to running)).takeIf { running > 0 },
            l10n.t(Sessions.transcriptBackgroundTotal, mapOf("count" to procs.size))).joinToString(" · ")
    }

    /** A row's status in the list: a running one on a session that is no longer live is stale, so unknown. */
    fun status(proc: JsonObject, sessionLive: Boolean): String {
        val status = proc.text("status") ?: "unknown"
        return if (status == "running" && !sessionLive) "unknown" else status
    }

    /** Whether a row takes Stop (R3): a bg_run job still running on a live session, which the list marks stoppable. */
    fun stoppable(proc: JsonObject, sessionLive: Boolean): Boolean =
        proc.text("kind") == "job" && status(proc, sessionLive) == "running" && proc["stoppable"] == kotlinx.serialization.json.JsonPrimitive(true)

    /** A list row's name: its description, else its command (iOS `BackgroundRow`). */
    fun name(proc: JsonObject, l10n: OrbitL10n = en): String =
        proc.text("description")?.takeIf { it.isNotBlank() } ?: proc.text("command")?.takeIf { it.isNotBlank() }
            ?: l10n.t(Sessions.transcriptBackgroundProcess)

    /** Agents and workflows wear a small kind label; a shell and a bg_run job are drawn alike. */
    fun kindLabel(proc: JsonObject, l10n: OrbitL10n = en): String? = when (proc.text("kind")) {
        "agent" -> l10n.t(Sessions.approvalAgent)
        "workflow" -> l10n.t(Sessions.transcriptToolWorkflow)
        else -> null
    }

    /** What the folded row shows now and how its names change, for tests: the screen reader reads neither. */
    val ShownName = SemanticsPropertyKey<String>("BackgroundShownName")
    val NameChange = SemanticsPropertyKey<Change>("BackgroundNameChange")
}

/**
 * The session's background processes in the composer band, between Watching and Tasks (iOS `BackgroundTrayView`, board v2). Folded
 * it is the row the shared rule draws ([BackgroundRow]): "Background", the name in the tint and its mark, several running names
 * rotating newest first, and the count; nothing at all when the rule shows nothing. Tapped open it is the list — "Background
 * processes · N running · N total", each row (status · name · age) opening to that process's output tail.
 */
@Composable
internal fun BackgroundTray(procs: List<JsonObject>, clearedAt: String?, sessionLive: Boolean, folded: Boolean = false,
    jumpToJob: (String) -> (() -> Unit)? = { null }) {
    val l10n = LocalOrbitL10n.current
    val row = remember(procs, clearedAt, sessionLive, l10n) { BackgroundRow.rowOf(procs, clearedAt, sessionLive, l10n) } ?: return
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
    val shape = RoundedCornerShape(8.dp)
    // iOS `composerBandCard` (`Color.primary` 4% fill / 10% border) in `ComposerBand`'s 16dp gutter, matching `WorktreeBar` and `SessionTasksCard`.
    val ink = MaterialTheme.colorScheme.onSurface
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp).clip(shape)
        .background(ink.copy(alpha = 0.04f)).border(1.dp, ink.copy(alpha = 0.1f), shape).testTag("background-tray")) {
        if (open) {
            OpenHeader(procs, sessionLive) { open = false }
            HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
            Column(Modifier.fillMaxWidth().heightIn(max = 320.dp).verticalScroll(rememberScrollState()).testTag("background-tray:list")) {
                var expanded by rememberSaveable { mutableStateOf<String?>(null) }
                procs.forEachIndexed { index, proc ->
                    val id = proc.text("shellId").orEmpty()
                    if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f))
                    // Every row opens in place; an opened bg_run job's row offers Go to card when its card is drawn (owner,
                    // 2026-12-17, replacing R1's tap-to-scroll; web `BgShellRow`, iOS `BackgroundRow`).
                    val jump = if (proc.text("kind") == "job") jumpToJob(id) else null
                    ProcRow(proc, sessionLive, expanded == id, goToCard = jump?.let { { open = false; it() } }) {
                        expanded = if (expanded == id) null else id
                    }
                }
            }
        } else {
            FoldedRow(row, item, R.drawable.ic_terminal, "background-tray", open = { open = true })
        }
    }
}

/** Whether the app is in front: its lifecycle at least started. Shared with the Sandboxes row, which pauses the same way. */
@Composable
internal fun rememberForeground(): Boolean {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var foreground by remember(lifecycle) { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, _ -> foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    return foreground
}

/**
 * The composer band's folded row of the shared rule ([BackgroundRow.Row]): label and icon, the name in the tint (rotating
 * while several run), the count, the mark and the chevron. The Background row and the Sandboxes row both draw it; each
 * passes its own icon, test tag and what the mark slot shows ([mark] gets the shown item).
 */
@Composable
internal fun FoldedRow(row: BackgroundRow.Row, item: BackgroundRow.Item, icon: Int, tagPrefix: String,
    open: () -> Unit, mark: @Composable (BackgroundRow.Item) -> Unit = { StatusIcon(it.mark.name.lowercase()) }) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val change = BackgroundTrayLogic.change(BackgroundTrayLogic.animationsRemoved(LocalContext.current))
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open)
        // The screen reader reads the row's own label, never a name that changes every 3 s.
        .clearAndSetSemantics {
            contentDescription = row.accessibilityLabel; role = Role.Button; onClick { open(); true }
            set(SemanticsProperties.TestTag, "$tagPrefix:row"); set(BackgroundTrayLogic.ShownName, item.name); set(BackgroundTrayLogic.NameChange, change)
        }
        .heightIn(min = 30.dp).padding(horizontal = 10.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(icon), null, Modifier.size(14.dp), tint = secondary)
        Text(row.label, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
        val ms = BackgroundRow.ROTATE_CHANGE_MS
        AnimatedContent(item, Modifier.weight(1f).clipToBounds(),
            transitionSpec = {
                when (change) {
                    BackgroundTrayLogic.Change.CROSSFADE -> fadeIn(tween(ms)) togetherWith fadeOut(tween(ms))
                    BackgroundTrayLogic.Change.PUSH -> (slideInVertically(tween(ms)) { it } + fadeIn(tween(ms))) togetherWith
                        (slideOutVertically(tween(ms)) { -it } + fadeOut(tween(ms)))
                }
            }, contentKey = { it.id }, label = "background-name") { shown ->
            Text(shown.name, Modifier.fillMaxWidth(), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.primary, maxLines = 1,
                overflow = if (shown.truncate == BackgroundRow.Truncate.MIDDLE) TextOverflow.MiddleEllipsis else TextOverflow.Ellipsis)
        }
        // The count, then the mark, at the right edge before the chevron, as the web and Apple Agents rows end.
        if (row.countParts.isNotEmpty()) Text(buildAnnotatedString {
            row.countParts.forEachIndexed { i, part ->
                if (i > 0) withStyle(SpanStyle(color = secondary)) { append(" · ") }
                withStyle(SpanStyle(color = secondary)) { append(part.text) }
            }
        }, style = MaterialTheme.typography.labelSmall, maxLines = 1)
        mark(item)
        Icon(WatchIcons.chevronRight, null, Modifier.size(14.dp), tint = secondary)
    }
}

/** The folded row's mark: the list row's own spinner and icons. The spinner is drawn as iOS draws it (`SpinnerGlyph`: 13pt, a
 * 2pt stroke, the accent), the app's running mark, not a quieter grey of its own. The Sandboxes row uses its spinner too. */
@Composable
internal fun StatusIcon(status: String) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Box(Modifier.size(18.dp).testTag("background-status:$status"), contentAlignment = Alignment.Center) {
        when (status) {
            "running" -> CircularProgressIndicator(Modifier.size(13.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.primary)
            "done" -> Icon(painterResource(R.drawable.ic_check_circle), null, Modifier.size(14.dp), tint = LocalOrbitColors.current.success)
            "failed" -> Icon(painterResource(R.drawable.ic_x_circle), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.error)
            "killed" -> Icon(painterResource(R.drawable.ic_stop), null, Modifier.size(14.dp), tint = secondary)
            else -> Icon(painterResource(R.drawable.ic_remove_circle), null, Modifier.size(14.dp), tint = secondary)
        }
    }
}

@Composable
private fun OpenHeader(procs: List<JsonObject>, sessionLive: Boolean, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = l10n.t(Sessions.transcriptBackgroundHide), onClick = close)
        .heightIn(min = 30.dp).padding(horizontal = 10.dp, vertical = 3.dp).testTag("background-tray:header"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.ic_terminal), null, Modifier.size(14.dp), tint = secondary)
        Text(l10n.t(Sessions.transcriptBackgroundTitle), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
        Text(BackgroundTrayLogic.countText(procs, sessionLive, l10n), Modifier.weight(1f), style = MaterialTheme.typography.labelSmall,
            color = secondary, maxLines = 1)
        Icon(WatchIcons.chevronDown, null, Modifier.size(14.dp), tint = secondary)
    }
}

/** One process: status · name · age, opening to its command (when a description names it) and its output tail. */
@Composable
private fun ProcRow(proc: JsonObject, sessionLive: Boolean, expanded: Boolean, goToCard: (() -> Unit)? = null, toggle: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val id = proc.text("shellId").orEmpty()
    val status = BackgroundTrayLogic.status(proc, sessionLive)
    val kindLabel = BackgroundTrayLogic.kindLabel(proc, l10n)
    val isTask = kindLabel != null
    val progress = if (isTask) LocalTaskActivity.current?.progress(proc.text("toolUseId")) ?: TaskProgress.from(proc["progress"]) else null
    var confirming by remember { mutableStateOf(false) }
    if (confirming) StopJobDialog(id) { confirming = false }
    Column(Modifier.fillMaxWidth().testTag("background-proc:$id")) {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = l10n.t(if (expanded) Sessions.transcriptHidesOutput else Sessions.transcriptShowsOutput), onClick = toggle)
            .heightIn(min = 31.dp).padding(horizontal = 12.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatusIcon(status)
            kindLabel?.let {
                Text(it, Modifier.background(secondary.copy(alpha = 0.14f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 1.dp),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = secondary, maxLines = 1)
            }
            Text(BackgroundTrayLogic.name(proc, l10n), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            proc.text("startedTs")?.let { TaskTime.relative(it) }?.let {
                Text(SpanWords.ago(it, l10n), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
            }
            // A running bg_run job its runner can stop (R3): Stop, behind the Job card's own confirmation (iOS `.buttonStyle(.plain).font(.orbitMeta).foregroundStyle(.tint)`).
            if (BackgroundTrayLogic.stoppable(proc, sessionLive) && LocalJobCards.current.stop != null) {
                Text(l10n.t(Sessions.transcriptStop), Modifier.clickable(role = Role.Button) { confirming = true }
                    .padding(horizontal = 4.dp, vertical = 2.dp).testTag("background-proc:$id:stop"),
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
            Icon(if (expanded) WatchIcons.chevronDown else WatchIcons.chevronRight, null, Modifier.size(12.dp), tint = secondary.copy(alpha = 0.6f))
        }
        // Where a running workflow is, or what a running agent is on — the row's second line (iOS `BackgroundRow`).
        if (isTask && status == "running") progress?.let { TaskProgressCopy.trayLine(it, l10n) }?.let { line ->
            Text(line, Modifier.padding(start = 38.dp, end = 12.dp, bottom = 5.dp),
                style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (expanded) Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp).testTag("background-proc:$id:output"),
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (isTask) {
                if (progress != null) TaskProgressView(progress)
                else Text(l10n.t(Sessions.transcriptNoProgress), style = MaterialTheme.typography.labelSmall, color = secondary)
            } else {
                val command = proc.text("command")?.takeIf { it.isNotBlank() }
                if (!proc.text("description").isNullOrBlank() && command != null) Text("$ $command", style = MaterialTheme.typography.labelSmall
                    .copy(fontFamily = FontFamily.Monospace), color = secondary)
                val tail = proc.text("latestOutput").orEmpty()
                if (tail.isEmpty()) Text(l10n.t(Sessions.transcriptBackgroundNoOutput), style = MaterialTheme.typography.labelSmall, color = secondary)
                else Text(tail.lines().takeLast(16).joinToString("\n"), Modifier.fillMaxWidth()
                    .background(secondary.copy(alpha = 0.08f), RoundedCornerShape(6.dp)).padding(horizontal = 9.dp, vertical = 6.dp)
                    // A line stays whole, as a terminal prints it: a long one scrolls sideways (web `.job-out-line`).
                    .horizontalScroll(rememberScrollState()).testTag("background-proc:$id:tail"),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), softWrap = false)
                if (goToCard != null) Text(l10n.t(Sessions.transcriptGoToCard), Modifier.clickable(role = Role.Button, onClick = goToCard)
                    .padding(vertical = 2.dp).testTag("background-proc:$id:go-to-card"),
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}
