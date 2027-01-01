package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject

/** Evidence decisions an agent recorded one after another, in one card (iOS `DecisionRecordsCard`). [focused] is the record a link
 * asks for, drawn even when it is one of the earlier ones. */
@Composable
internal fun DecisionRecordsCard(run: List<InteractionCard>, focused: String? = null) {
    val l10n = LocalOrbitL10n.current
    val words = EvidenceDecisionReceiptWords(l10n)
    val blue = MaterialTheme.colorScheme.primary
    val orange = LocalOrbitColors.current.needsYou
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val small = MaterialTheme.typography.bodySmall
    val tag = "records:${run.first().key}"
    val decided = run.map { it.source }
    val earlier = run.dropLast(DecisionRecords.SHOWN)
    var earlierOpen by rememberSaveable(tag) { mutableStateOf(false) }
    LaunchedEffect(focused) { if (earlier.any { it.key == focused }) earlierOpen = true }

    fun summary(line: String, records: List<JsonObject>) = buildAnnotatedString {
        append(line)
        words.recordsSentBack(records)?.let { append(" · "); withStyle(SpanStyle(color = orange)) { append(it) } }
    }

    Column(Modifier.fillMaxWidth().testTag(tag)
        .background(blue.copy(alpha = 0.07f), RoundedCornerShape(14.dp))
        .border(1.dp, blue.copy(alpha = 0.28f), RoundedCornerShape(14.dp))
        .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(words.recordsHeading(run.size), style = small.copy(fontWeight = FontWeight.SemiBold))
            Text(summary(words.recordsSummary(decided), decided), style = small, color = secondary)
        }
        if (earlier.isNotEmpty()) {
            HorizontalDivider(color = blue.copy(alpha = 0.16f))
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { earlierOpen = !earlierOpen }
                .semantics { stateDescription = l10n.t(if (earlierOpen) Sessions.trayExpanded else Sessions.trayCollapsed) }
                .testTag("$tag:earlier"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(summary(words.recordsEarlier(earlier.size, earlierOpen), if (earlierOpen) emptyList() else earlier.map { it.source }),
                    style = small, color = blue)
                Chevron(earlierOpen, blue)
            }
        }
        (if (earlierOpen) run else run.takeLast(DecisionRecords.SHOWN)).forEach { card ->
            key(card.key) {
                HorizontalDivider(color = blue.copy(alpha = 0.16f))
                RecordRow(card, words, blue, orange, secondary)
            }
        }
    }
}

@Composable
private fun RecordRow(card: InteractionCard, words: EvidenceDecisionReceiptWords, blue: Color, orange: Color, secondary: Color) {
    val decided = card.source
    val small = MaterialTheme.typography.bodySmall
    val confirmed = DecisionRecords.confirmed(decided)
    val note = words.note(decided)
    val files = LocalEvidenceFiles.current?.takeIf { decided.flag("citesFiles") }
    val opens = note != null || files != null
    var open by rememberSaveable(card.key) { mutableStateOf(false) }
    val state = words.l10n.t(if (open) Sessions.trayExpanded else Sessions.trayCollapsed)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row((if (opens) Modifier.clickable(role = Role.Button) { open = !open }.semantics { stateDescription = state } else Modifier)
            .fillMaxWidth().testTag(card.key),
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(if (confirmed) R.drawable.ic_check_circle_filled else R.drawable.ic_return_circle_filled), null,
                Modifier.padding(top = 1.dp).size(16.dp), tint = if (confirmed) blue else orange)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(decided.text("title").orEmpty(), style = small)
                Text(words.receiptLine(decided), style = small, color = secondary)
            }
            if (opens) Chevron(open, secondary)
        }
        if (open) {
            if (note != null) SelectionContainer {
                Text(words.noteLine(decided, note), Modifier.padding(start = 24.dp).fillMaxWidth()
                    .background(blue.copy(alpha = 0.08f), RoundedCornerShape(8.dp)).padding(10.dp).testTag("${card.key}:note"),
                    style = small, color = secondary)
            }
            if (files != null) Row(Modifier.padding(start = 24.dp).fillMaxWidth().clickable(role = Role.Button) { files.open(card.key) }.testTag("${card.key}:files"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(EvidenceFileWords(words.l10n).title, Modifier.weight(1f), style = small, color = blue)
                Icon(painterResource(R.drawable.ic_chevron_forward), null,
                    Modifier.size(12.dp).clearAndSetSemantics {}, tint = secondary)
            }
        }
    }
}

@Composable
private fun Chevron(open: Boolean, tint: Color) = Icon(painterResource(R.drawable.ic_chevron_down), null,
    Modifier.padding(top = 3.dp).size(12.dp).rotate(if (open) 180f else 0f).clearAndSetSemantics {}, tint = tint)
