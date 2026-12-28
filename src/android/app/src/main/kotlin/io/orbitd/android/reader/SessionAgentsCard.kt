package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.watch.WatchIcons
import io.orbitd.android.wiki.RelativeTime
import io.orbitd.android.wiki.WikiRunsLogic
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.Instant

/**
 * The composer band's Agents row (iOS `AgentsBandRow`, web `SessionAgentsStrip`, docs/mocks/agents-band-models):
 * sits between the Tasks card and the Sandboxes/Worktree bars. Folded, it says what the running SubAgent is doing
 * and where, or with none running how many ran and where the work went (machines, then models most runs first).
 * Opened, it lists every run the session started (running first, then newest first, no cost); tapping a row closes
 * the list and scrolls the conversation to its `delegate` block when loaded. Absent until the session has started one.
 */
@Composable
internal fun SessionAgentsCard(
    sessionId: String,
    runs: List<SubagentRun>,
    parentEngine: String? = null,
    parentModel: String? = null,
    liveLine: (String) -> String? = { null },
    onReveal: (String) -> Unit = {},
) {
    val summary = remember(runs, parentEngine, parentModel) {
        SubagentSessionSummary.make(runs, parentEngine = parentEngine, parentModel = parentModel)
    } ?: return
    var opened by rememberSaveable(sessionId) { mutableStateOf(false) }
    SessionAgentsCardView(
        summary = summary,
        parentEngine = parentEngine,
        opened = opened,
        onToggle = { opened = !opened },
        liveLine = liveLine,
        onReveal = { id ->
            opened = false
            onReveal(id)
        },
    )
}

@Composable
internal fun SessionAgentsCardView(
    summary: SubagentSessionSummary,
    parentEngine: String?,
    opened: Boolean,
    onToggle: () -> Unit,
    liveLine: (String) -> String? = { null },
    onReveal: (String) -> Unit = {},
) {
    val shape = RoundedCornerShape(8.dp)
    val ink = MaterialTheme.colorScheme.onSurface
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    Column(
        Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, bottom = 8.dp)
            .clip(shape)
            .background(ink.copy(alpha = 0.04f))
            .border(1.dp, ink.copy(alpha = 0.1f), shape)
            .testTag("session-agents"),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(
                    role = Role.Button,
                    onClickLabel = l10n.t(if (opened) Sessions.subagentHidesAgents else Sessions.subagentShowsAgents),
                    onClick = onToggle,
                )
                .semantics { contentDescription = summary.spokenWords(l10n) }
                .heightIn(min = 30.dp)
                .padding(horizontal = 10.dp, vertical = 3.dp)
                .testTag("session-agents:line"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                "✦",
                Modifier.clearAndSetSemantics { },
                color = AgentTone,
                style = MaterialTheme.typography.labelMedium,
            )
            Text(
                l10n.t(Sessions.subagentAgents),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                maxLines = 1,
                softWrap = false,
            )
            if (summary.running > 0 || summary.queued > 0) {
                Row(
                    Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        summary.bandWords(l10n),
                        Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.labelSmall,
                        color = secondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    AgentsBandCurrent(summary)
                }
                if (summary.running > 0) {
                    CircularProgressIndicator(
                        Modifier
                            .size(13.dp)
                            .semantics { contentDescription = l10n.t(Sessions.displayRunning) }
                            .testTag("session-agents:spinner"),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.primary,
                    )
                } else {
                    Icon(
                        painterResource(R.drawable.ic_clock),
                        l10n.t(Sessions.displayQueued),
                        Modifier.size(13.dp).testTag("session-agents:queued"),
                        tint = secondary,
                    )
                }
            } else {
                Text(
                    summary.bandWords(l10n),
                    style = MaterialTheme.typography.labelSmall,
                    color = secondary,
                    maxLines = 1,
                    softWrap = false,
                )
                if (summary.spread) {
                    AgentsBandSpread(summary, Modifier.weight(1f))
                } else {
                    Spacer(Modifier.weight(1f))
                }
            }
            Icon(
                if (opened) WatchIcons.chevronDown else WatchIcons.chevronRight,
                null,
                Modifier.size(14.dp),
                tint = secondary,
            )
        }
        if (opened) {
            HorizontalDivider(color = ink.copy(alpha = 0.08f))
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp)
                    .verticalScroll(rememberScrollState())
                    .testTag("session-agents:list"),
            ) {
                summary.rows.forEachIndexed { index, run ->
                    if (index > 0) HorizontalDivider(color = ink.copy(alpha = 0.06f))
                    AgentListRow(
                        run = run,
                        parentEngine = parentEngine,
                        live = if (run.isRunning) liveLine(run.toolUseId) else null,
                        onClick = { onReveal(run.toolUseId) },
                    )
                }
            }
        }
    }
}

@Composable
private fun AgentsBandCurrent(summary: SubagentSessionSummary) {
    val run = summary.current ?: return
    val place = run.place
    if (place != null) {
        AgentFactChip(text = place)
    } else if (!summary.currentIsOwnModel) {
        val label = SubagentSessionSummary.modelLabel(run)
        if (label != null) {
            AgentBandChip(engine = run.engine, label = label)
        }
    }
}

@Composable
private fun AgentsBandSpread(summary: SubagentSessionSummary, modifier: Modifier = Modifier) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (summary.elsewhere) {
            AgentFactChip(text = "${summary.machines.size}")
        }
        val first = summary.models.firstOrNull()
        val extra = (summary.models.size - 1).coerceAtLeast(0)
        if (first != null) {
            AgentBandChip(engine = first.engine, label = first.label, count = first.count, compactLabel = true)
        }
        if (extra > 0) {
            Text(
                "+$extra",
                Modifier
                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), RoundedCornerShape(6.dp))
                    .padding(horizontal = 5.dp, vertical = 2.dp),
                style = MaterialTheme.typography.labelSmall,
                color = secondary,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

@Composable
private fun AgentFactChip(text: String) {
    val ink = MaterialTheme.colorScheme.onSurface
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier
            .background(ink.copy(alpha = 0.07f), RoundedCornerShape(6.dp))
            .padding(horizontal = 5.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(painterResource(R.drawable.ic_runner), null, Modifier.size(11.dp), tint = secondary)
        Text(
            text,
            style = MaterialTheme.typography.labelSmall,
            color = secondary,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun AgentBandChip(engine: String?, label: String?, count: Int? = null, compactLabel: Boolean = false) {
    val tint = agentEngineTint(engine)
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier
            .background(tint.copy(alpha = 0.12f), RoundedCornerShape(6.dp))
            .padding(start = if (engine == null) 6.dp else 3.dp, end = if (label == null && count == null) 3.dp else 6.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (!engine.isNullOrEmpty()) {
            EngineBadge(engine = engine, tint = tint)
        }
        if (!label.isNullOrEmpty()) {
            Text(
                label,
                Modifier.then(if (compactLabel) Modifier.widthIn(max = 120.dp) else Modifier),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (count != null) {
            Text(
                "×$count",
                style = MaterialTheme.typography.labelSmall,
                color = secondary,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

@Composable
private fun EngineBadge(engine: String, tint: Color) {
    val letter = SubagentBlock.shortName(engine).firstOrNull()?.uppercaseChar()?.toString() ?: "?"
    Box(
        Modifier
            .size(14.dp)
            .background(tint, RoundedCornerShape(4.dp)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            letter,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 9.sp,
                lineHeight = 10.sp,
                fontWeight = FontWeight.ExtraBold,
            ),
            color = Color.White,
            maxLines = 1,
        )
    }
}

@Composable
private fun AgentListRow(
    run: SubagentRun,
    parentEngine: String?,
    live: String?,
    onClick: () -> Unit,
) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    val engine = run.engine?.takeIf { it.isNotEmpty() } ?: parentEngine?.takeIf { it.isNotEmpty() }
    val tone = SubagentEnd.tone(run.status)
    val failed = !run.isRunning && tone == SubagentEnd.Tone.FAILED
    val stopped = !run.isRunning && tone == SubagentEnd.Tone.STOPPED
    val parts = buildList {
        SubagentSessionSummary.sheetModelLabel(run)?.let(::add)
        run.place?.let(::add)
        if (!run.isRunning && !run.readonly && tone == SubagentEnd.Tone.OK && run.changedFiles.isNotEmpty()) {
            add(l10n.t(Sessions.trayFiles, mapOf("count" to run.changedFiles.size)))
        }
    }
    val ending = when {
        run.isRunning || tone == SubagentEnd.Tone.OK -> null
        run.status == "INTERRUPTED" -> l10n.t(Sessions.displayInterrupted)
        run.status == "STOPPED" -> l10n.t(Sessions.transcriptStopped)
        else -> l10n.t(Sessions.transcriptFailed)
    }
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp)
            .testTag("session-agents:row:${run.toolUseId}"),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.width(18.dp).padding(top = 2.dp), contentAlignment = Alignment.Center) {
            when {
                run.isQueued -> Icon(
                    painterResource(R.drawable.ic_clock),
                    l10n.t(Sessions.displayQueued),
                    Modifier.size(13.dp),
                    tint = secondary,
                )
                run.isRunning -> CircularProgressIndicator(
                    Modifier.size(13.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.primary,
                )
                tone == SubagentEnd.Tone.OK -> Icon(
                    painterResource(R.drawable.ic_check),
                    l10n.t(Common.statusDone),
                    Modifier.size(13.dp),
                    tint = secondary.copy(alpha = 0.7f),
                )
                stopped -> Box(
                    Modifier
                        .size(13.dp)
                        .background(secondary, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.size(5.dp).background(MaterialTheme.colorScheme.surface, RoundedCornerShape(1.dp)))
                }
                else -> Icon(
                    painterResource(R.drawable.ic_x_circle_filled),
                    ending ?: l10n.t(Sessions.transcriptFailed),
                    Modifier.size(14.dp),
                    tint = MaterialTheme.colorScheme.error,
                )
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    run.description?.takeIf { it.isNotBlank() } ?: run.type.ifBlank { l10n.t(Sessions.approvalAgent) },
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                AgentRunTime(run)
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (engine != null) {
                    EngineBadge(engine = engine, tint = agentEngineTint(engine))
                }
                if (parts.isNotEmpty()) {
                    Text(
                        parts.joinToString(" · "),
                        Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.labelSmall,
                        color = secondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (ending != null) {
                    Text(
                        if (parts.isNotEmpty()) "· $ending" else ending,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (failed) MaterialTheme.colorScheme.error else secondary,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
            if (run.isQueued && run.slotWait != null) {
                Text(
                    SubagentBlock.queuedLine(run.slotWait, l10n),
                    style = MaterialTheme.typography.labelSmall,
                    color = secondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            } else if (!live.isNullOrBlank()) {
                Text(
                    live,
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontFamily = FontFamily.Monospace,
                        fontStyle = FontStyle.Italic,
                    ),
                    color = secondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Icon(
            WatchIcons.chevronRight,
            null,
            Modifier.size(14.dp).padding(top = 2.dp),
            tint = secondary.copy(alpha = 0.6f),
        )
    }
}

@Composable
private fun AgentRunTime(run: SubagentRun) {
    val l10n = LocalOrbitL10n.current
    if (run.isQueued && run.slotWait != null) {
        var now by remember { mutableStateOf(Instant.now()) }
        LaunchedEffect(run.toolUseId, run.slotWait.since) {
            while (true) {
                delay(1_000L)
                now = Instant.now()
            }
        }
        Text(
            SubagentBlock.waitingElapsed(run.slotWait.since, now, l10n),
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            softWrap = false,
        )
    } else if (run.isRunning) {
        val anchor = run.startedAt ?: run.createdAt
        val start = remember(anchor) { RelativeTime.parse(anchor) } ?: return
        var now by remember { mutableStateOf(Instant.now()) }
        LaunchedEffect(run.toolUseId, anchor) {
            while (true) {
                delay(1_000L)
                now = Instant.now()
            }
        }
        val secs = maxOf(0.0, Duration.between(start, now).toMillis() / 1000.0)
        Text(
            SpanWords.span(WikiRunsLogic.duration(secs), l10n),
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.primary,
            maxLines = 1,
            softWrap = false,
        )
    } else {
        val elapsed = remember(run.startedAt, run.createdAt, run.endedAt) { SubagentBlock.duration(run) } ?: return
        Text(
            SpanWords.span(elapsed, l10n),
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
private fun agentEngineTint(engine: String?): Color = when (engine) {
    "claude" -> Color(0xFFD97757)
    "dsh" -> Color(0xFF4D6BFF)
    "kimi" -> Color(0xFF1A73F2)
    "antigravity" -> Color(0xFF4285F4)
    "cursor", "codex", "opencode", "grok", "pi" -> MaterialTheme.colorScheme.onSurface
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}
