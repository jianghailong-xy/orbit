package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.CodeText

/** The agent tone iOS draws the SubAgent's rail and ✦ in (`ToolTone.agent`). */
internal val AgentTone = Color(0xFFAF52DE)

/**
 * Orbit's own SubAgent — a `mcp__orbit__delegate` call — as one folded block (board docs/mocks/subagent/03.png, iOS `ToolCardView`'s
 * delegate branch): ✦ SubAgent and the call's description with its status, the grey second line ([SubagentBlock.detailLine]) and, for a
 * run still going, the italic line saying what it is on. A tap opens the grey Why line, the SubAgent's own steps and what it handed back.
 * A background run is this one card from start to end (board docs/mocks/subagent-card-and-end-line): once it ends, the row says how and
 * the line under it becomes the ending, the opened block closes on its end ([SubagentEndBlock]), and while its end turn waits on the queue
 * the card says so. [child] draws a nested record as the transcript does. [startOpen]: the block as a workflow call's detail page draws
 * it, already opened.
 */
@Composable
internal fun SubagentBlockView(row: TranscriptRow, highlighted: Boolean, startOpen: Boolean = false, child: @Composable (TranscriptRow) -> Unit) {
    val event = row.event
    val l10n = LocalOrbitL10n.current
    val id = event.toolId()
    val run = id?.let { LocalSubagentRuns.current[it] }
    val resultText = row.result?.let { contentText(it.fields["content"]) ?: it.fields.string("result") }
    // How the run ended, read off the run itself: DONE ✓, failed and interrupted red, stopped grey (never ✓ for a run that did not finish).
    val endStatus = run?.status?.takeIf { it in SubagentEnd.ENDS }
    val callFailed = row.result?.fields?.string("isError") == "true" || row.result?.fields?.string("is_error") == "true"
    val block = SubagentBlock.describe(event.fields["input"], run, callRunning = row.result == null, l10n = l10n)
    // A background SubAgent that has ended: its card draws the end, joined to its end turn by run id (web `SubagentCardEnd`).
    val ended = SubagentEnd.ended(run)
    val runId = remember(run?.runId, resultText) { run?.runId ?: SubagentEnd.runId(resultText) }
    val endWake = runId?.let { LocalSubagentWakes.current[it] }
    val queuedWakes = LocalSubagentQueuedWakes.current
    val nested = row.children
    // What the opened block ends with; left out when the child's last message already says it (web `DelegateResult`), and for an
    // interrupted run, whose result is only the runner saying it was interrupted: its end says that, once.
    val handedBack = SubagentResult.text(resultText, run)?.takeIf { text ->
        val last = nested.lastOrNull()?.event
        ended?.status != "INTERRUPTED" && !(last?.type == "assistant" && last.body().trim() == text.trim())
    }
    var open by rememberSaveable(row.key) { mutableStateOf(startOpen) }
    val canOpen = block.why != null || nested.isNotEmpty() || handedBack != null || ended != null || block.queued
    val grey = MaterialTheme.colorScheme.onSurfaceVariant
    val description = (event.fields["input"] as? kotlinx.serialization.json.JsonObject)?.string("description")
    Column(Modifier.fillMaxWidth().background(if (highlighted) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface)
        .padding(horizontal = 10.dp, vertical = 6.dp).testTag(row.key)) {
        Column(Modifier.fillMaxWidth()
            .then(if (open) Modifier.background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp)) else Modifier)
            .drawBehind { drawRect(if (block.queued) AgentTone.copy(alpha = 0.45f) else AgentTone, size = size.copy(width = 3.dp.toPx())) }
            .padding(start = 11.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth().testTag("subagent-row")
                .then(if (canOpen) Modifier.clickable(onClickLabel = l10n.t(if (open) Sessions.transcriptHideSteps else Sessions.transcriptShowSteps), role = Role.Button) { open = !open }
                    .semantics { stateDescription = l10n.t(if (open) Sessions.trayExpanded else Sessions.trayCollapsed) } else Modifier),
                horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("›", Modifier.rotate(if (open) 90f else 0f).clearAndSetSemantics { }, color = MaterialTheme.colorScheme.outline,
                    style = MaterialTheme.typography.titleMedium)
                Text("✦", Modifier.clearAndSetSemantics { }, color = AgentTone, style = MaterialTheme.typography.labelLarge)
                Text(l10n.t(Sessions.approvalAgent), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelLarge)
                description?.let { Text(it, Modifier.weight(1f, fill = false), color = grey, fontWeight = FontWeight.Normal,
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1, overflow = TextOverflow.Ellipsis) }
                when {
                    block.queued -> SubagentQueuedStatus()
                    block.running -> CircularProgressIndicator(Modifier.size(14.dp).testTag("subagent-running"), color = grey, strokeWidth = 2.dp)
                    // ✓ for DONE; the word and the mark for every other end, grey for a stop (web `SubagentEndStatus`).
                    endStatus != null -> SubagentEndStatus(endStatus)
                    callFailed -> SubagentEndStatus("FAILED")
                    else -> SubagentEndStatus("DONE")
                }
            }
            // Board 03's narrow-screen line: type (or Background), tier, model and, once ended, duration and cost.
            Text(block.detailLine, Modifier.padding(start = 30.dp).testTag("subagent-detail"), color = grey,
                style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            // Where a cross-machine run went and what it synced (board `sync` frame): the target and checkpoint, then what came back.
            run?.syncBadges(l10n)?.takeIf { it.isNotEmpty() }?.let { badges ->
                FlowRow(Modifier.padding(start = 30.dp).testTag("subagent-sync"), horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    badges.forEachIndexed { i, badge ->
                        val tone = if (i == 0) MaterialTheme.colorScheme.primary else io.orbitd.android.management.Ink.green
                        Text(badge, Modifier.background(tone.copy(alpha = 0.12f), RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
                            color = tone, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, maxLines = 1)
                    }
                }
            }
            // Folded and queued for a runner slot, or actively running with a live activity line.
            if (!open && block.queued && block.slotWait != null) {
                SubagentQueuedLine(block.slotWait, Modifier.padding(start = 30.dp))
            } else if (!open && block.running) {
                SubagentLiveLine.of(nested, l10n)?.let {
                    Text(it, Modifier.padding(start = 30.dp).testTag("subagent-live-line"), color = grey, fontFamily = FontFamily.Monospace,
                        fontStyle = FontStyle.Italic, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            // Folded and ended, the ending where the live line was: two lines of its result, or why it did not finish and what it left.
            if (!open && ended != null) SubagentFoldedEnd(ended, Modifier.padding(start = 30.dp)) { open = true }
            if (open) {
                if (block.queued && block.slotWait != null) {
                    SubagentQueuedDetail(block.slotWait, runId)
                }
                // The router's reasons first, then the steps, then the result (board 03).
                // The server's one-line Why in at most two lines; every reason and removed candidate behind Details (web `SubagentWhy`).
                block.why?.let { why ->
                    Text(buildAnnotatedString { withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(l10n.t(Sessions.subagentWhy)) }; append(" · $why") },
                        Modifier.testTag("subagent-why"), color = grey, style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (block.details.isNotEmpty()) {
                        var details by rememberSaveable(row.key, "why") { mutableStateOf(false) }
                        Text(l10n.t(if (details) Sessions.transcriptHide else Sessions.transcriptDetails), Modifier.testTag("subagent-why-more")
                            .clickable(role = Role.Button) { details = !details }
                            .semantics { stateDescription = l10n.t(if (details) Sessions.trayExpanded else Sessions.trayCollapsed) },
                            color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                        if (details) Column(Modifier.testTag("subagent-why-list"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            block.details.forEach { Text(it, color = grey, style = MaterialTheme.typography.bodySmall) }
                        }
                    }
                }
                if (nested.isNotEmpty()) Column(Modifier.drawBehind { drawRect(grey.copy(alpha = 0.3f), size = size.copy(width = 1.dp.toPx())) }
                    .padding(start = 6.dp)) {
                    remember(nested) { Steps.group(nested) }.forEach { child(it) }
                }
                handedBack?.let { Text(l10n.t(Sessions.transcriptOutput), style = MaterialTheme.typography.labelMedium); CodeText(it) }
                ended?.let { SubagentEndBlock(it, runId, endWake) }
            }
            // Its end turn still on the queue: the agent has not read it, and the reader can keep it back.
            if (ended != null && runId != null && queuedWakes.containsKey(runId)) {
                SubagentWakeQueued(Modifier.padding(start = 30.dp), queuedWakes[runId])
            }
        }
    }
}
