package io.orbitd.android.cards

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.BackgroundWakeCard
import io.orbitd.android.core.cards.OrbitEvent
import io.orbitd.android.core.cards.OrbitEventFact
import io.orbitd.android.core.cards.OrbitEventKind
import io.orbitd.android.core.cards.OrbitEventTone
import io.orbitd.android.reader.describeNote
import io.orbitd.android.ui.LocalOrbitColors

/**
 * A turn Orbit opened whose note is a block no dedicated line knows ([OrbitEvent]), or a turn Orbit wrote in prose (`authoredByOrbit`)
 * such as a sandbox lifecycle notice or an unreachable reply-file wake. Drawn as a compact left-aligned bordered system strip with
 * semantic tone, human-readable title/summary, relative time, and Details opening structured facts (when recognised) above the folded raw
 * text. Never the reader's own row (owner rule 2026-11-16).
 */
@Composable
internal fun OrbitEventLine(
    note: String,
    ts: String?,
    steerState: String? = null,
    undelivered: Boolean = false,
    titleText: String? = null,
    named: String? = null,
    tone: OrbitEventTone = OrbitEventTone.NEUTRAL,
    kind: OrbitEventKind = OrbitEventKind.ORBIT,
    facts: List<OrbitEventFact> = emptyList(),
) {
    val hasFacts = facts.isNotEmpty()
    var open by rememberSaveable(note) { mutableStateOf(false) }
    var raw by rememberSaveable(note, hasFacts) { mutableStateOf(!hasFacts) }
    val orbit = LocalOrbitColors.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val label = MaterialTheme.typography.bodySmall
    val name = remember(note, named) { named ?: OrbitEvent.name(describeNote(note)) }
    val displayTitle = titleText ?: OrbitEvent.title

    val containerColor = when (tone) {
        OrbitEventTone.NEUTRAL, OrbitEventTone.OK -> MaterialTheme.colorScheme.surfaceVariant
        OrbitEventTone.WARN -> orbit.needsYou.copy(alpha = 0.10f)
        OrbitEventTone.ERROR -> MaterialTheme.colorScheme.error.copy(alpha = 0.09f)
    }
    val borderColor = when (tone) {
        OrbitEventTone.NEUTRAL, OrbitEventTone.OK -> MaterialTheme.colorScheme.outline.copy(alpha = 0.25f)
        OrbitEventTone.WARN -> orbit.needsYou.copy(alpha = 0.35f)
        OrbitEventTone.ERROR -> MaterialTheme.colorScheme.error.copy(alpha = 0.35f)
    }
    val markColor = when (tone) {
        OrbitEventTone.NEUTRAL -> secondary
        OrbitEventTone.OK -> orbit.success
        OrbitEventTone.WARN -> orbit.needsYou
        OrbitEventTone.ERROR -> MaterialTheme.colorScheme.error
    }
    val titleColor = when (tone) {
        OrbitEventTone.NEUTRAL, OrbitEventTone.OK -> MaterialTheme.colorScheme.onSurface
        OrbitEventTone.WARN -> orbit.needsYou
        OrbitEventTone.ERROR -> MaterialTheme.colorScheme.error
    }
    val markGlyph = when (kind) {
        OrbitEventKind.SANDBOX -> "▣"
        OrbitEventKind.REPLY_FILE -> "⚠"
        OrbitEventKind.ORBIT -> OrbitEvent.mark
    }

    val mark = @Composable {
        Text(markGlyph, Modifier.clearAndSetSemantics { testTag = "orbit-event:mark" }, color = markColor,
            style = MaterialTheme.typography.labelLarge)
    }
    val title = @Composable {
        Text(displayTitle, style = label.copy(fontWeight = FontWeight.SemiBold), color = titleColor, maxLines = 1)
    }
    val nameText = @Composable { modifier: Modifier ->
        Text(name, modifier.testTag("orbit-event:name"), style = label, color = secondary,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    val closing = @Composable {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            ts?.let { BackgroundWakeCard.relative(it) }?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1) }
            Text(OrbitEvent.details, style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
            Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(12.dp).rotate(if (open) 90f else 0f), tint = secondary.copy(alpha = 0.6f))
        }
    }

    Column(Modifier.conversationCard().testTag("orbit-event"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(10.dp),
            color = containerColor,
            border = BorderStroke(1.dp, borderColor),
        ) {
            Column(Modifier.fillMaxWidth()) {
                FitsOrStack(
                    Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                        .testTag("orbit-event:line"),
                    wide = {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
                            mark()
                            title()
                            Text("·", Modifier.clearAndSetSemantics { }, style = label, color = secondary.copy(alpha = 0.6f))
                            nameText(Modifier.weight(1f))
                            closing()
                        }
                    },
                    narrow = {
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
                                mark()
                                title()
                                Spacer(Modifier.weight(1f))
                                closing()
                            }
                            nameText(Modifier.padding(start = 20.dp))
                        }
                    },
                )
                if (open) {
                    HorizontalDivider(color = borderColor.copy(alpha = 0.7f))
                    Surface(color = MaterialTheme.colorScheme.surface) {
                        Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp).testTag("orbit-event:fold"),
                            verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (hasFacts) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    facts.forEach { fact ->
                                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                            Text(fact.label, Modifier.widthIn(min = 88.dp),
                                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium), color = secondary)
                                            SelectionContainer(Modifier.weight(1f)) {
                                                Text(
                                                    fact.value,
                                                    style = if (fact.mono) MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
                                                        else MaterialTheme.typography.bodySmall,
                                                    color = MaterialTheme.colorScheme.onSurface,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            Disclosure(OrbitEvent.rawSummary, raw, "orbit-event:raw") { raw = !raw }
                            if (raw) SelectionContainer {
                                Text(note, Modifier.testTag("orbit-event:raw-text"),
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    color = secondary)
                            }
                        }
                    }
                }
            }
        }
        if (undelivered) Text(BackgroundWakeCard.undelivered, Modifier.padding(start = 12.dp), style = MaterialTheme.typography.labelSmall,
            color = orbit.needsYou)
        steerState?.let { Text(it, Modifier.padding(start = 12.dp), style = MaterialTheme.typography.labelSmall, color = secondary) }
    }
}
