package io.orbitd.android.cards

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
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
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.describeNote
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.delay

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
    /** A short tag on the line after its name (`waited 27 s`). */
    badge: String? = null,
    /** How to open a fact's sandbox in the session's Sandboxes: null for one the session does not list. */
    openSandbox: (String) -> (() -> Unit)? = { null },
) {
    val hasFacts = facts.isNotEmpty()
    var open by rememberSaveable(note) { mutableStateOf(false) }
    var raw by rememberSaveable(note, hasFacts) { mutableStateOf(!hasFacts) }
    val orbit = LocalOrbitColors.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val label = MaterialTheme.typography.bodySmall
    val l10n = LocalOrbitL10n.current
    val name = remember(note, named, l10n) { named ?: OrbitEvent.name(describeNote(note), l10n) }
    val displayTitle = titleText ?: l10n.t(Sessions.transcriptFromOrbit)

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
            badge?.let {
                Text(it, Modifier.background(secondary.copy(alpha = 0.12f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 1.dp)
                    .testTag("orbit-event:badge"), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
            }
            ts?.let { BackgroundWakeCard.relative(it) }?.let { Text(SpanWords.ago(it, l10n), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1) }
            Text(l10n.t(Sessions.transcriptDetails), style = MaterialTheme.typography.labelSmall, color = secondary, maxLines = 1)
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
                                            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                verticalAlignment = Alignment.CenterVertically) {
                                                SelectionContainer(Modifier.weight(1f, fill = false)) {
                                                    Text(
                                                        buildAnnotatedString {
                                                            append(fact.value)
                                                            fact.detail?.let { withStyle(SpanStyle(fontFamily = FontFamily.Default, color = secondary)) { append(" $it") } }
                                                        },
                                                        style = if (fact.mono) MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
                                                            else MaterialTheme.typography.bodySmall,
                                                        color = MaterialTheme.colorScheme.onSurface,
                                                    )
                                                }
                                                fact.sandboxId?.let { SandboxIdActions(it, openSandbox(it)) }
                                            }
                                        }
                                    }
                                }
                            }
                            Disclosure(l10n.t(Sessions.transcriptWhatAgentRead), raw, "orbit-event:raw") { raw = !raw }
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
        if (undelivered) Text(l10n.t(Sessions.messageUndelivered), Modifier.padding(start = 12.dp), style = MaterialTheme.typography.labelSmall,
            color = orbit.needsYou)
        steerState?.let { Text(it, Modifier.padding(start = 12.dp), style = MaterialTheme.typography.labelSmall, color = secondary) }
    }
}

/** A sandbox's id in a fact: a button that copies it, and the way to it in the session's Sandboxes when the session lists it. */
@Composable
private fun SandboxIdActions(id: String, open: (() -> Unit)?) {
    val clipboard = LocalClipboardManager.current
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    var copied by remember(id) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1_500); copied = false } }
    Icon(
        painterResource(if (copied) R.drawable.ic_check else R.drawable.ic_copy),
        l10n.t(if (copied) Sessions.transcriptCopied else Sessions.transcriptCopySandboxId),
        Modifier.size(14.dp).clickable(role = Role.Button) { clipboard.setText(AnnotatedString(id)); copied = true }
            .testTag("orbit-event:copy-sandbox"),
        tint = secondary,
    )
    open?.let {
        Text(l10n.t(Sessions.transcriptOpenInSandboxes), Modifier.clickable(role = Role.Button, onClick = it).testTag("orbit-event:open-sandbox"),
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary, maxLines = 1)
    }
}
