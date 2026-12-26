package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.cards.OwnerAnswerLine
import io.orbitd.android.core.cards.ScheduledRunCard
import io.orbitd.android.core.cards.ScheduledRunCards
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.body
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.wiki.RelativeTime

/**
 * The turn that opens a scheduled run, drawn as the run it starts instead of the account owner's own bubble (board
 * docs/mocks/scheduled-run-opening-card, owner chose ②; web `ScheduledRunCard.tsx`, whose words and fold this keeps): the head and
 * its "Run N" chip, the title, what the person asked, a raised table of what carries over from the runs before — what fired it
 * when its condition did, the last run, the keys already reported with the newest three named and the rest counted, the last run's
 * note folded to three lines — the prompt folded, then the footnote. Show details opens every fold and names each key's
 * first-reported day; the turn the agent was handed stays verbatim one disclosure away at the foot. The schedule's own page is a
 * link away only when the card names it.
 */
@Composable
internal fun ScheduledRunCardView(card: InteractionCard, event: RunEvent?, open: (String) -> Unit, undelivered: Boolean) {
    val model = remember(card.source) { ScheduledRunCards.parse(card.source) } ?: return
    val l10n = LocalOrbitL10n.current
    var shown by rememberSaveable(card.key) { mutableStateOf(false) }
    val primary = MaterialTheme.colorScheme.primary
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.conversationCard().testTag("turn-scheduled-run")
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(8.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp))
        .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(R.drawable.ic_calendar), null, Modifier.size(16.dp), tint = primary)
            Text(ScheduledRunCards.head(model, l10n), Modifier.weight(1f).testTag("turn-scheduled-run:head"),
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = primary)
            Text(ScheduledRunCards.run(model.runNumber, l10n),
                Modifier.border(1.dp, primary.copy(alpha = 0.4f), RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
                style = MaterialTheme.typography.labelSmall, color = primary)
        }
        Text(model.title, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold))
        if (model.intent.isNotBlank()) Text(ScheduledRunCards.asked(model.intent, l10n),
            style = MaterialTheme.typography.bodyMedium, color = secondary)
        // What carries over from the runs before, as the raised table the board draws.
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp).testTag("turn-scheduled-run:facts"),
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            model.firing?.let { firing ->
                Fact(l10n.t(ScheduledRunCards.firedBecause)) {
                    Text(ScheduledRunCards.firingText(firing, l10n),
                        style = MaterialTheme.typography.bodyMedium)
                }
            }
            Fact(l10n.t(ScheduledRunCards.lastRun)) {
                Text(model.lastRun?.let { "${ScheduledRunCards.state(it.state, l10n)} · ${ScheduledRunCards.day(it.date, l10n)}" }
                    ?: l10n.t(ScheduledRunCards.firstRun), style = MaterialTheme.typography.bodyMedium)
            }
            Fact(l10n.t(ScheduledRunCards.reported)) { ReportedKeys(model, shown) }
            model.note?.let { note ->
                Fact(l10n.t(ScheduledRunCards.note)) {
                    Text(note, style = MaterialTheme.typography.bodyMedium,
                        maxLines = if (shown) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (model.prompt.isNotBlank()) {
            Text(l10n.t(ScheduledRunCards.prompt), style = MaterialTheme.typography.labelMedium, color = secondary)
            Text(model.prompt, Modifier.testTag("turn-scheduled-run:prompt"), style = MaterialTheme.typography.bodyMedium,
                maxLines = if (shown) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis)
        }
        // FlowRow: the schedule's link drops to a row of its own whole rather than breaking mid-words beside the button.
        FlowRow {
            TextButton(onClick = { shown = !shown }, Modifier.testTag("turn-scheduled-run:details"),
                colors = ButtonDefaults.textButtonColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                Text(l10n.t(if (shown) ScheduledRunCards.hideDetails else ScheduledRunCards.showDetails), softWrap = false)
            }
            model.scheduleId?.let { scheduleId ->
                TextButton(onClick = { open("orbit://schedule/$scheduleId") }, Modifier.testTag("turn-scheduled-run:open")) {
                    Text(l10n.t(ScheduledRunCards.openSchedule), softWrap = false)
                }
            }
        }
        // The footnote: which run, and when it was planned — or fired — in the schedule's own zone.
        Text(listOfNotNull(ScheduledRunCards.meta(model, l10n),
            event?.ts?.let(RelativeTime::format)).joinToString(" · "),
            style = MaterialTheme.typography.labelSmall, color = secondary)
        if (undelivered) Text(l10n.t(Sessions.ownerAnswerUndelivered), style = MaterialTheme.typography.labelSmall,
            color = LocalOrbitColors.current.needsYou)
        ScheduledRunRaw("${card.key}:raw", event)
    }
}

/** One row of the facts table: its label in the muted column, its value beside it — and at a phone's width the label over its
 * value, so a reported key still fits its chip on one line (the send-back on evidence revision 1). */
@Composable
private fun Fact(label: String, value: @Composable () -> Unit) {
    if (LocalConfiguration.current.screenWidthDp < 600) Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        value()
    } else Row {
        Text(label, Modifier.widthIn(min = 96.dp).padding(end = 12.dp),
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Box(Modifier.weight(1f)) { value() }
    }
}

/** The keys already reported, newest first: the folded card names the newest few and counts the rest; opened, every key names the
 * day it was first reported — or that it is the baseline — as the web's Show details does. */
@Composable
private fun ReportedKeys(model: ScheduledRunCard, shown: Boolean) {
    val newestFirst = model.reported.asReversed()
    val keys = if (shown) newestFirst else newestFirst.take(ScheduledRunCards.foldedKeys)
    val hidden = newestFirst.size - keys.size + model.reportedMore
    val l10n = LocalOrbitL10n.current
    if (keys.isEmpty() && model.reportedMore == 0) {
        Text(l10n.t(ScheduledRunCards.nothingReported), style = MaterialTheme.typography.bodyMedium)
        return
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        keys.forEach { key ->
            // At a phone's width the key takes the chip; opened, its day goes under it rather than squeezed beside it. A key
            // longer than the row ellipsizes rather than breaking mid-token.
            Column(Modifier.background(MaterialTheme.colorScheme.surface, RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 1.dp)) {
                Text(key.key, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                    maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis)
                if (shown) Text(key.firstReported?.let { ScheduledRunCards.day(it, l10n) } ?: l10n.t(ScheduledRunCards.baseline),
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (hidden > 0) Text(ScheduledRunCards.more(hidden, l10n), Modifier.align(Alignment.CenterVertically),
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The turn the agent was handed, verbatim, behind its disclosure (web's `details`/`summary`). */
@Composable
private fun ScheduledRunRaw(tag: String, event: RunEvent?) {
    val text = event?.body()?.takeIf { it.isNotBlank() } ?: return
    val l10n = LocalOrbitL10n.current
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(top = 4.dp).testTag(tag), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.clickable(role = Role.Button) { open = !open }
            .semantics { stateDescription = l10n.t(if (open) Sessions.trayExpanded else Sessions.trayCollapsed) }
            .padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("▸", Modifier.rotate(if (open) 90f else 0f).clearAndSetSemantics { }, color = secondary,
                style = MaterialTheme.typography.labelMedium)
            Text(l10n.t(ScheduledRunCards.raw), color = secondary, style = MaterialTheme.typography.bodySmall)
        }
        if (open) SelectionContainer {
            Text(text, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f), RoundedCornerShape(6.dp))
                .padding(8.dp).testTag("$tag:words"), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
    }
}
