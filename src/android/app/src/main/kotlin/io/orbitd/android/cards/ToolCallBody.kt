@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.cards.ToolCalls.Shape
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.CodeText
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject

/** A plain tool-call approval's body (iOS `ToolCallBodyView`, web `ToolCallBody`, board docs/mocks/tool-call-card): its one
 * description line, then what it does — a command, a path and its change, a URL, or an unknown tool's fields with its raw input a
 * press away — and the settings that change the risk as capsule chips under it. The tool name badge sits in `ApprovalCardHeader`. */
@Composable
internal fun ToolCallBody(card: InteractionCard, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val tool = card.source.text("toolName").orEmpty()
    val input = card.source.obj("input") ?: JsonObject(emptyMap())
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    ToolCalls.descriptionLine(tool, input, card.context)?.let { line ->
        Text(buildAnnotatedString {
            append(line.shown)
            line.original?.let { withStyle(SpanStyle(color = muted)) { append("  $it") } }
        }, Modifier.testTag("tool-call:description"), style = MaterialTheme.typography.bodyMedium)
    }
    when (ToolCalls.shape(tool, input)) {
        Shape.COMMAND -> FoldedMono(ToolCalls.str(input, "command"), prompt = true)
        Shape.EDIT -> {
            PathLine(ToolCalls.path(input))
            if (input["old_string"] != null || input["new_string"] != null)
                CodeText(ToolCalls.diff(ToolCalls.str(input, "old_string"), ToolCalls.str(input, "new_string"), l10n), "diff")
        }
        Shape.MULTI_EDIT -> {
            PathLine(ToolCalls.path(input))
            input.objects("edits").forEach { CodeText(ToolCalls.diff(ToolCalls.str(it, "old_string"), ToolCalls.str(it, "new_string"), l10n), "diff") }
        }
        Shape.WRITE -> {
            PathLine(ToolCalls.path(input))
            ToolCalls.str(input, "content").takeIf { it.isNotEmpty() }?.let { FoldedMono(it, prompt = false) }
        }
        Shape.FILE -> PathLine(ToolCalls.path(input))
        Shape.FETCH -> Mono(ToolCalls.str(input, "url"))
        Shape.SEARCH -> Mono(ToolCalls.str(input, "query"))
        Shape.PATTERN -> Mono(ToolCalls.str(input, "pattern"))
        Shape.FIELDS -> {
            val fields = ToolCalls.fields(input)
            CardFields(fields, fields.keys.toList(), open)
            var raw by rememberSaveable(card.key) { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth().heightIn(min = 36.dp).clickable(role = Role.Button) { raw = !raw }
                .padding(vertical = 4.dp).testTag("tool-call:raw"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(l10n.t(if (raw) Sessions.approvalToolHideRaw else Sessions.approvalToolShowRaw),
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = muted)
                Icon(painterResource(R.drawable.ic_chevron_down), null,
                    Modifier.size(14.dp).rotate(if (raw) 180f else 0f).clearAndSetSemantics {}, tint = muted)
            }
            if (raw) CodeText(ToolCalls.rawInput(input), "json")
        }
    }
    ToolCalls.chips(tool, input, l10n).takeIf { it.isNotEmpty() }?.let { chips ->
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            chips.forEach { chip ->
                val fg = if (chip.warn) LocalOrbitColors.current.needsYou else muted
                val bg = if (chip.warn) LocalOrbitColors.current.needsYou.copy(alpha = 0.16f)
                    else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
                Text(chip.label, Modifier.background(bg, RoundedCornerShape(50)).padding(horizontal = 7.dp, vertical = 2.dp)
                    .testTag("tool-call:chip"), style = MaterialTheme.typography.labelSmall, color = fg)
            }
        }
    }
}

/** A path, its folder in grey and its file name in full ink. */
@Composable
private fun PathLine(path: String) {
    val shown = ToolCalls.relPath(path)
    val cut = shown.lastIndexOf('/')
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Mono(buildAnnotatedString {
        if (cut >= 0) withStyle(SpanStyle(color = muted)) { append(shown.substring(0, cut + 1)) }
        append(shown.substring(cut + 1))
    })
}

@Composable
private fun Mono(text: String) = Mono(AnnotatedString(text))

@Composable
private fun Mono(text: AnnotatedString) = SelectionContainer {
    val onSurface = MaterialTheme.colorScheme.onSurface
    val shape = RoundedCornerShape(8.dp)
    Text(text, Modifier.fillMaxWidth().background(onSurface.copy(alpha = 0.05f), shape)
        .border(1.dp, onSurface.copy(alpha = 0.12f), shape).padding(horizontal = 10.dp, vertical = 8.dp),
        fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
}

/** A command (after a `$`) or a file's content, folded after [ToolCalls.foldLines] lines; Copy always copies all of it. */
@Composable
private fun FoldedMono(text: String, prompt: Boolean) {
    val l10n = LocalOrbitL10n.current
    var open by rememberSaveable(text) { mutableStateOf(false) }
    val fold = ToolCalls.fold(text, open)
    val clipboard = LocalClipboardManager.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val primary = MaterialTheme.colorScheme.primary
    val onSurface = MaterialTheme.colorScheme.onSurface
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().background(onSurface.copy(alpha = 0.05f), shape)
        .border(1.dp, onSurface.copy(alpha = 0.14f), shape).padding(10.dp)) {
        Box(Modifier.fillMaxWidth()) {
            SelectionContainer(Modifier.horizontalScroll(rememberScrollState()).padding(end = if (prompt) 52.dp else 0.dp)) {
                Text(buildAnnotatedString {
                    if (prompt) withStyle(SpanStyle(color = primary, fontWeight = FontWeight.SemiBold)) { append("$ ") }
                    append(fold.shown)
                }, Modifier.testTag("tool-call:mono"), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, softWrap = false)
            }
            if (prompt) Text(l10n.t(Settings.runnerCopy), Modifier.align(Alignment.TopEnd)
                .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.92f), RoundedCornerShape(6.dp))
                .border(1.dp, onSurface.copy(alpha = 0.12f), RoundedCornerShape(6.dp))
                .clickable(role = Role.Button) { clipboard.setText(AnnotatedString(text)) }
                .padding(horizontal = 7.dp, vertical = 2.dp),
                style = MaterialTheme.typography.labelSmall, color = muted)
        }
        fold.toggle(l10n)?.let { more ->
            Text(if (open) l10n.t(Common.showLess) else more,
                Modifier.padding(top = 6.dp).clickable(role = Role.Button) { open = !open }.testTag("tool-call:fold"),
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = primary)
        }
    }
}
