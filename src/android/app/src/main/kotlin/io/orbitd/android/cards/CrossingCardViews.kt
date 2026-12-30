package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.OwnerCardTranslation
import io.orbitd.android.core.cards.text
import io.orbitd.android.management.LocalTranslation
import io.orbitd.android.projects.CrossingBatch
import io.orbitd.android.projects.CrossingCards
import io.orbitd.android.projects.CrossingCardsWords
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.projects.CrossingReceipt
import io.orbitd.android.projects.ProjectCrossings
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.translation.CardTranslationFoot
import io.orbitd.android.ui.LocalOrbitColors

/**
 * A batch of cross-project requests drawn inline in the conversation with no modal sheet: while live, the full warning-toned card
 * shows provenance, From/To, up to three tasks with "Show k more", the agent's reasons, what approving does, and Approve/Refuse
 * right in place. Once answered, it folds into a neutral record card with its receipt inside that unfolds and collapses in place
 * ("View details" / "Hide details"), matching [QuestionRecordCard] and web/Apple `CrossingDecisionCard`.
 */
@Composable
fun CrossingCardView(asked: CrossingBatch, state: CrossingCardStore.State, onDecide: (Boolean) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val cards = CrossingCardsWords(l10n)
    // Each crossing's title and reason in the owner's language (Settings › Translation), the whole card flipped to the agent's
    // words by one foot; the answer goes by the rows' ids, which a translation does not change.
    var showOriginal by rememberSaveable(asked.id) { mutableStateOf(false) }
    val owner = LocalTranslation.current.cardLanguage
    val translated = remember(asked, owner) { asked.rows.map { OwnerCardTranslation.crossing(it, owner) } }
    val batch = if (translated.any { it != null } && !showOriginal) asked.copy(rows = asked.rows.mapIndexed { i, row -> translated[i] ?: row }) else asked
    var all by rememberSaveable(batch.id) { mutableStateOf(false) }
    val shape = RoundedCornerShape(14.dp)

    if (batch.live) {
        val tone = LocalOrbitColors.current.needsYou
        val sending = batch.id in state.sending
        val refused = state.refused(batch).size
        Column(Modifier.fillMaxWidth().testTag(batch.id)
            .background(tone.copy(alpha = 0.07f), shape).border(1.dp, tone.copy(alpha = 0.28f), shape).clip(shape)
            .padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(22.dp).background(tone.copy(alpha = 0.16f), RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_swap), null, Modifier.size(14.dp).clearAndSetSemantics {}, tint = tone)
                }
                Text(cards.title(batch), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(cards.waitingLine(batch), Modifier.background(tone.copy(alpha = 0.16f), RoundedCornerShape(50))
                    .padding(horizontal = 8.dp, vertical = 2.dp).testTag("${batch.id}:badge"),
                    style = MaterialTheme.typography.labelSmall, color = tone, maxLines = 1)
            }
            CrossingDetails(batch, state, all, { all = true }, translated.any { it != null }, showOriginal, { showOriginal = !showOriginal })
            if (refused > 0) Text(cards.notRecorded(refused), Modifier.testTag("${batch.id}:not-recorded"),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            state.batchRefusals[batch.id]?.let { BatchRefusal(it, "${batch.id}:refused") }
            HorizontalDivider(color = tone.copy(alpha = 0.28f))
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { onDecide(true) }, enabled = !sending,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("${batch.id}:approve")) {
                    Text(cards.approveLabel(batch))
                }
                OutlinedButton(onClick = { onDecide(false) }, enabled = !sending,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("${batch.id}:refuse")) {
                    Text(cards.refuseLabel(batch))
                }
            }
        }
        return
    }

    var expanded by rememberSaveable(batch.id) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val line = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)
    val receipt = state.receipt(batch, l10n, LocalAccounts.current.reader)
    Column(Modifier.fillMaxWidth().testTag(batch.id)
        .background(MaterialTheme.colorScheme.surfaceVariant, shape).border(1.dp, line, shape).clip(shape)) {
        Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }
            .semantics { stateDescription = l10n.t(if (expanded) Sessions.trayExpanded else Sessions.trayCollapsed) }
            .testTag("${batch.id}:preview").padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(22.dp).background(secondary.copy(alpha = 0.16f), RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_swap), null, Modifier.size(14.dp).clearAndSetSemantics {}, tint = secondary)
                }
                Text(cards.title(batch), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(cards.badge(batch), Modifier.background(secondary.copy(alpha = 0.14f), RoundedCornerShape(50))
                    .padding(horizontal = 8.dp, vertical = 2.dp).testTag("${batch.id}:badge"),
                    style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
            }
            Text(cards.summary(batch), Modifier.testTag("${batch.id}:summary"), style = MaterialTheme.typography.bodySmall,
                color = secondary, maxLines = 3, overflow = TextOverflow.Ellipsis)
            receipt?.let { ReceiptLine(it, Modifier.testTag("${batch.id}:receipt")) }
            if (!expanded) {
                HorizontalDivider(color = line)
                Row(Modifier.testTag("${batch.id}:details"), verticalAlignment = Alignment.CenterVertically) {
                    Text(cards.viewDetails, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.primary)
                    Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
        if (expanded) {
            HorizontalDivider(color = line)
            Column(Modifier.fillMaxWidth().padding(14.dp).testTag("${batch.id}:unfolded"),
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                CrossingDetails(batch, state, all, { all = true }, translated.any { it != null }, showOriginal, { showOriginal = !showOriginal })
                Row(Modifier.clickable(role = Role.Button) { expanded = false }.padding(vertical = 4.dp).testTag("${batch.id}:hide"),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(cards.hideDetails, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.primary)
                    Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp).rotate(180f), tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

/** Provenance, From/To, the task list (first three, then "Show k more"), the agent's reasons, and (while live) the consequence. */
@Composable
private fun CrossingDetails(
    batch: CrossingBatch,
    state: CrossingCardStore.State,
    all: Boolean,
    onShowAll: () -> Unit,
    hasTranslation: Boolean,
    showOriginal: Boolean,
    onToggleOriginal: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val cards = CrossingCardsWords(l10n)
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val tag = batch.id
    Text(cards.fromOrbit, style = MaterialTheme.typography.labelLarge, color = secondary)
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(buildAnnotatedString { withStyle(SpanStyle(color = secondary)) { append("${l10n.t(Sessions.messageFrom)} ") }; append(cards.sourceTitle(batch)) },
            Modifier.testTag("$tag:from"), style = MaterialTheme.typography.bodyMedium)
        Text(buildAnnotatedString { withStyle(SpanStyle(color = secondary)) { append("${l10n.t(Projects.criteriaMoveTo)} ") }; append(cards.toText(batch)) },
            Modifier.testTag("$tag:to"), style = MaterialTheme.typography.bodyMedium)
    }
    Text(cards.listHead(batch), style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold), color = secondary)
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
            val shown = if (all) batch.rows else batch.rows.take(CrossingCards.shownRows)
            shown.forEachIndexed { index, row ->
                if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                CrossingRow(row, state.refusals[ProjectCrossings.doorId(row)].takeIf { ProjectCrossings.isAnswerable(row.text("state")) },
                    "$tag:row:${ProjectCrossings.doorId(row)}", CrossingCards.showsRowStates(batch))
            }
            if (!all) cards.showMore(batch)?.let { more ->
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(more, Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onShowAll).padding(vertical = 10.dp).testTag("$tag:more"),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
    val reasons = CrossingCards.reasons(batch)
    if (reasons.isNotEmpty()) Text(cards.reasonsHead(reasons.size), Modifier.testTag("$tag:reasons-head"),
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold), color = secondary)
    reasons.forEach { reason ->
        Text(reason, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primary.copy(alpha = 0.08f), RoundedCornerShape(10.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp), style = MaterialTheme.typography.bodyMedium)
    }
    // What a yes does, only while there is a yes to give.
    if (batch.live) Text(cards.consequence(batch), Modifier.testTag("$tag:consequence"), style = MaterialTheme.typography.bodySmall, color = secondary)
    if (hasTranslation) CardTranslationFoot(showOriginal, onToggleOriginal)
}

/** The batch door's refusal of a move batch's one answer: its code and its sentence, which names every move whose crossing key no
 * longer matched. Nothing was written, so the card still asks. */
@Composable
private fun BatchRefusal(refusal: ProjectCrossings.Refusal, tag: String) {
    val l10n = LocalOrbitL10n.current
    val cards = CrossingCardsWords(l10n)
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.error.copy(alpha = 0.08f), RoundedCornerShape(8.dp)).padding(8.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(cards.refusalHead(refusal), Modifier.testTag("$tag:head"), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.error)
        Text(refusal.message, style = MaterialTheme.typography.bodySmall)
    }
}

/** "Decision recorded · ✓ Approved by you at 17:34", the outcome in green when it approved; "Refused at another end". */
@Composable
private fun ReceiptLine(receipt: CrossingReceipt, modifier: Modifier = Modifier) {
    val outcome = if (receipt.verdict == CrossingCards.Verdict.APPROVED && receipt.head != null) LocalOrbitColors.current.success
        else MaterialTheme.colorScheme.onSurfaceVariant
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Text(buildAnnotatedString {
        receipt.head?.let { withStyle(SpanStyle(color = secondary)) { append("$it · ") } }
        withStyle(SpanStyle(color = outcome, fontWeight = FontWeight.SemiBold)) { append(receipt.outcome) }
    }, modifier, style = MaterialTheme.typography.bodyMedium)
}

/** One crossing in the list: its subject, the criteria lines, its state once answered, and the door's refusal. */
@Composable
private fun CrossingRow(row: kotlinx.serialization.json.JsonObject, refusal: ProjectCrossings.Refusal?, tag: String, showState: Boolean) {
    val l10n = LocalOrbitL10n.current
    val cards = CrossingCardsWords(l10n)
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(tag), verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(CrossingCards.subject(row), style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        cards.rowNotes(row, showState).forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = secondary) }
        refusal?.let {
            Text(cards.refusalHead(it), Modifier.testTag("$tag:refused"), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.error)
            Text(it.message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}
