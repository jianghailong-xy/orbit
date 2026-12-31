package io.orbitd.android.cards

import io.orbitd.android.core.cards.EvidenceDecisionReceiptWords
import io.orbitd.android.core.cards.EvidenceFileWords
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.*

/**
 * The record an answered revision of a task's evidence leaves where the decision was made (iOS `EvidenceDecisionReceiptCard`):
 * blue like the evidence card it replaces, compact (its note hidden until asked), and offering the
 * version's files only when it cites any.
 */
@Composable
internal fun EvidenceReceiptCard(card: InteractionCard) {
    val decided = card.source
    val l10n = LocalOrbitL10n.current
    val words = EvidenceDecisionReceiptWords(l10n)
    val blue = MaterialTheme.colorScheme.primary
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val note = remember(decided) { EvidenceDecisionReceipt.note(decided) }
    var noteOpen by rememberSaveable(card.key) { mutableStateOf(false) }

    Column(Modifier.fillMaxWidth().testTag(card.key)
        .background(blue.copy(alpha = 0.07f), RoundedCornerShape(14.dp))
        .border(1.dp, blue.copy(alpha = 0.28f), RoundedCornerShape(14.dp))
        .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(22.dp).background(blue.copy(alpha = 0.16f), RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_check_circle), null, Modifier.size(14.dp), tint = blue)
            }
            Text(words.heading(decided), Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        // Whole, as on web and iOS: tasks filed in a row can differ only in their last words, and cut to one line their
        // records read as one card drawn again.
        Text(decided.text("title").orEmpty(), Modifier.fillMaxWidth().testTag("${card.key}:title"),
            style = MaterialTheme.typography.bodySmall)
        Text(words.receiptLine(decided), Modifier.fillMaxWidth().testTag("${card.key}:line"),
            style = MaterialTheme.typography.bodySmall, color = secondary)
        if (note != null) {
            Row(Modifier.clickable(role = Role.Button) { noteOpen = !noteOpen }
                .semantics { stateDescription = l10n.t(if (noteOpen) Sessions.trayExpanded else Sessions.trayCollapsed) }
                .testTag("${card.key}:note-toggle"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(words.noteToggle(decided, noteOpen),
                    style = MaterialTheme.typography.bodySmall, color = secondary)
                Icon(painterResource(R.drawable.ic_chevron_down), null,
                    Modifier.size(12.dp).rotate(if (noteOpen) 180f else 0f).clearAndSetSemantics {}, tint = secondary)
            }
            if (noteOpen) {
                SelectionContainer {
                    Text(words.noteLine(decided, note),
                        Modifier.fillMaxWidth().testTag("${card.key}:note"),
                        style = MaterialTheme.typography.bodySmall, color = secondary)
                }
            }
        }
        // The one way to an older version's files, and so to where they are seen to expire: the latest version's do not (§2.8),
        // and only the latest is ever a card. Read when it is pressed, not here.
        if (decided.flag("citesFiles")) LocalEvidenceFiles.current?.let { files ->
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { files.open(card.key) }
                .testTag("${card.key}:files"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(EvidenceFileWords(l10n).title, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = blue)
                Icon(painterResource(R.drawable.ic_chevron_forward), null,
                    Modifier.size(12.dp).clearAndSetSemantics {}, tint = secondary)
            }
        }
    }
}
