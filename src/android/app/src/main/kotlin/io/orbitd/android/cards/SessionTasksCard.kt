package io.orbitd.android.cards

import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.text
import io.orbitd.android.tasks.TaskTime
import io.orbitd.android.watch.*

/**
 * The session's one Tasks card above its composer (A08-6; iOS 516ac3389 `CreatedTasksCard`): the tasks this conversation created and
 * the tasks its watches wait on, one row per task. Folded, it reads "Tasks", the eye with how many rows are watched — orange while a
 * watch over them goes unchecked — and what the Agents line would say of them (the newest running task, or the count and the newest
 * task, with that task's pill and a red "N failed" first while any failed), or the one task by name and pill; opened, each row's pill, eye, title and
 * age ("elsewhere" for a watched task created elsewhere), each opening its task. The Watching card keeps only the waits on anything
 * else. Nothing at all when the session neither created nor waits on any task.
 */
@Composable
fun SessionTasksCard(app: OrbitApplication, handle: SessionHandle, sessionId: String, cards: SessionCardsModel, open: (String) -> Unit) {
    val store = remember(handle) { WatchStore.of(app.session, handle, app.processScope) }
    val watches by store.state.collectAsState()
    val now = rememberWatchClock()
    val summary = watches.summaries[watchKey(sessionId)]
    val l10n = LocalOrbitL10n.current
    val card = SessionTaskCard.of(cards.created, summary?.watchedTasks(now, l10n).orEmpty()) ?: return
    val staleLines = summary?.taskStaleLines(now, l10n).orEmpty()
    var opened by rememberSaveable(sessionId) { mutableStateOf(false) }
    SessionTasksCardView(card, staleLines, now, opened, onToggle = { opened = !opened }, open = open)
}

@Composable
internal fun SessionTasksCardView(card: SessionTaskCard, staleLines: List<String>, now: java.time.Instant,
    opened: Boolean, onToggle: () -> Unit, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val shape = RoundedCornerShape(8.dp)
    // iOS `composerBandCard` (`Color.primary` 4% fill / 10% border) in `ComposerBand`'s 16dp gutter, matching `WorktreeBar`.
    val ink = MaterialTheme.colorScheme.onSurface
    val accent = MaterialTheme.colorScheme.primary
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp).clip(shape)
        .background(ink.copy(alpha = 0.04f)).border(1.dp, ink.copy(alpha = 0.1f), shape).testTag("session-tasks")) {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = l10n.t(if (opened) Projects.taskCreatedHides else Projects.taskCreatedShows), onClick = onToggle)
            .heightIn(min = 30.dp).padding(horizontal = 10.dp, vertical = 3.dp).testTag("session-tasks:line"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(R.drawable.ic_created_tasks), null, Modifier.size(14.dp), tint = secondary)
            Text(l10n.t(Sessions.transcriptTasks), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
            val single = card.single
            if (single != null) {
                Text(single.title, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (single.watched) Eye(single.stale)
                single.pill?.let { LineEnd(it) }
            } else {
                if (card.watching > 0) Row(Modifier.testTag("session-tasks:watching"), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    Eye(card.stale)
                    Text("${card.watching}", style = MaterialTheme.typography.labelSmall, color = if (card.stale) LocalOrbitColorsNeedsYou() else accent)
                }
                val band = card.band(l10n)
                if (band != null) {
                    BandLine(band, Modifier.weight(1f))
                    band.row.pill?.let { LineEnd(it) }
                } else Spacer(Modifier.weight(1f))
            }
            Icon(if (opened) WatchIcons.chevronDown else WatchIcons.chevronRight, null, Modifier.size(14.dp), tint = secondary)
        }
        if (opened) {
            HorizontalDivider(color = ink.copy(alpha = 0.08f))
            Column(Modifier.fillMaxWidth().heightIn(max = 170.dp).verticalScroll(rememberScrollState()).testTag("session-tasks:list")) {
                staleLines.forEach { line ->
                    Text(line, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp), style = MaterialTheme.typography.labelSmall,
                        color = LocalOrbitColorsNeedsYou())
                    HorizontalDivider(color = ink.copy(alpha = 0.08f))
                }
                card.rows.forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider(color = ink.copy(alpha = 0.08f))
                    TaskRow(row, now, open)
                }
            }
        }
    }
}

@Composable
private fun LocalOrbitColorsNeedsYou() = io.orbitd.android.ui.LocalOrbitColors.current.needsYou

/** The line's right edge: a running task is the spinner alone, the Background row's running mark (13dp, a 2dp stroke, the accent) in
 * the same column; any other state is its pill. The opened list keeps every pill. */
@Composable
internal fun LineEnd(pill: WatchTaskPill) {
    if (pill.kind == WatchTaskPill.Kind.RUNNING)
        CircularProgressIndicator(Modifier.size(13.dp).semantics { contentDescription = pill.label }.testTag("session-tasks:spinner"),
            strokeWidth = 2.dp, color = MaterialTheme.colorScheme.primary)
    else WatchTaskStatusPill(pill)
}

/** The eye a watched row carries, orange while the watch over it goes unchecked. */
@Composable
private fun Eye(stale: Boolean) {
    val watching = LocalOrbitL10n.current.t(Sessions.transcriptTasksWatching)
    Icon(WatchIcons.eye, null, Modifier.size(12.dp).semantics { contentDescription = watching },
        tint = if (stale) LocalOrbitColorsNeedsYou() else MaterialTheme.colorScheme.primary)
}

/** "1 failed · 3 running · Deploy the gateway", the failed part red; the task's name is what truncates. */
@Composable
private fun BandLine(band: SessionTaskCard.Band, modifier: Modifier) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val red = MaterialTheme.colorScheme.error
    val l10n = LocalOrbitL10n.current
    Text(buildAnnotatedString {
        if (band.failed > 0) {
            withStyle(SpanStyle(color = red)) { append(l10n.t(Sessions.displayCountFailed, mapOf("count" to "${band.failed}"))) }
            withStyle(SpanStyle(color = secondary)) { append(WatchCountCopy.SEPARATOR) }
        }
        withStyle(SpanStyle(color = secondary)) { append(band.text) }
    }, modifier.testTag("session-tasks:count"), style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** One task: its pill, its eye, its title (and what it replaced), its age — or "elsewhere" — and the press that opens it. */
@Composable
private fun TaskRow(row: SessionTaskCard.Row, now: java.time.Instant, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = l10n.t(Projects.taskOpensTask)) { open("orbit-task:${row.id}") }
        .heightIn(min = 31.dp).padding(horizontal = 12.dp).testTag("created-task:${row.id}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.widthIn(min = 70.dp)) { row.pill?.let { WatchTaskStatusPill(it) } }
        Box(Modifier.width(14.dp), contentAlignment = Alignment.Center) { if (row.watched) Eye(row.stale) }
        Text(buildAnnotatedString {
            append(row.title)
            row.replaces?.text("title")?.let { withStyle(SpanStyle(color = secondary)) { append(" · ${l10n.t(Sessions.transcriptTasksReplaces, mapOf("title" to it))}") } }
        }, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val age = if (row.elsewhere) l10n.t(Sessions.transcriptTasksElsewhere) else row.createdAt?.let { TaskTime.relative(it, now, l10n = l10n) }
        if (!age.isNullOrEmpty()) Text(age, style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
        Icon(WatchIcons.chevronRight, null, Modifier.size(12.dp), tint = secondary.copy(alpha = 0.6f))
    }
}
