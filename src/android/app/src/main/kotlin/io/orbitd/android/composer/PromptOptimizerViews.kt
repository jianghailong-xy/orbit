package io.orbitd.android.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.promptoptimizer.PromptOptimization
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.promptoptimizer.PromptOptimizerWords
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.delay

// Prompt optimizer in the composer (board docs/mocks/prompt-optimizer/01-board.png, frames 2–6), as iOS's PromptOptimizerViews.swift
// draws it on a phone: the ✦ Optimize button, the suggestion as a sheet over the composer, the failure line and the Undo toast. Every
// rule is core's (PromptOptimizer, PromptOptimizerState); these only draw it.

/** The tint of text the optimizer added from context (frame 4): iOS's `Color.green.opacity(0.18)`. */
private val AddedTint = Color(0xFF34C759).copy(alpha = 0.18f)

/** How long frame 5's Undo stays offered after Use, as on iOS. */
internal const val PROMPT_OPTIMIZER_UNDO_MILLIS = 8_000L

/** The optimizer's words in the composition's UI language. */
@Composable
internal fun promptOptimizerWords(): PromptOptimizerWords {
    val l10n = LocalOrbitL10n.current
    return remember(l10n.language) { PromptOptimizerWords(l10n) }
}

/** The suggestion's text: what context added tinted and `code` spans monospaced, the backticks dropped. */
internal fun promptOptimizationText(optimization: PromptOptimization): AnnotatedString = buildAnnotatedString {
    PromptOptimizer.runs(optimization.segments).forEach { run ->
        withStyle(SpanStyle(background = if (run.added) AddedTint else Color.Unspecified,
            fontFamily = if (run.code) FontFamily.Monospace else null)) { append(run.text) }
    }
}

/** Frame 2's ✦ Optimize beside Send, and frame 3's busy "Optimizing…", which cancels when pressed. Drawn as iOS's `pill`: 13 sp medium
 * words in a 26 dp capsule, the accent at 10% under a 25% hairline, or — busy — the text colour at 5% and 12%. Where the toolbar has
 * no room for the words (board composer-usage-tap 04, option C), [compact] is the same capsule 32 dp wide with ✦ alone, or the spinner;
 * said aloud as the full button is. Its press reaches the full 48 dp height of the toolbar, and in compact form the 40 dp cell around
 * the capsule ([OPTIMIZE_COMPACT]). */
@Composable
internal fun PromptOptimizeButton(busy: Boolean, enabled: Boolean, compact: Boolean = false, press: () -> Unit) {
    val words = promptOptimizerWords()
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val text = MaterialTheme.colorScheme.onSurface
    val ink = if (busy) muted else accent
    val style = MaterialTheme.typography.labelMedium
    val capsule = RoundedCornerShape(50)
    Box(Modifier.height(48.dp).then(if (compact) Modifier.width(OPTIMIZE_COMPACT.dp) else Modifier.padding(horizontal = 2.dp))
        .clip(RoundedCornerShape(12.dp)).clickable(enabled = enabled, role = Role.Button, onClick = press)
        .semantics { contentDescription = if (busy) "${words.optimizing} ${words.cancelHelp}" else words.optimizeHelp }
        .testTag("composer-optimize"), contentAlignment = Alignment.Center) {
        Row(Modifier.height(26.dp).then(if (compact) Modifier.width(32.dp) else Modifier)
            .background(if (busy) text.copy(alpha = 0.05f) else accent.copy(alpha = 0.10f), capsule)
            .border(1.dp, if (busy) text.copy(alpha = 0.12f) else accent.copy(alpha = 0.25f), capsule)
            .then(if (compact) Modifier else Modifier.padding(horizontal = 9.dp)),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = if (compact) Arrangement.Center else Arrangement.spacedBy(4.dp)) {
            if (busy) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = muted)
            else Text("✦", color = ink, style = style)
            if (!compact) Text(if (busy) words.optimizing else words.optimize, color = ink, style = style, maxLines = 1, softWrap = false)
        }
    }
}

/**
 * Frame 4 on a phone: a sheet as tall as what it holds (matching iOS `PromptOptimizationSheet`). A standard header — × to dismiss,
 * ✦ Optimized prompt, ↻ to try again — then the owner's own language first: the gloss (what Use inserts), with "Sent to the agent in
 * English · Show" opening the prompt the agent receives beneath, smaller and muted. Without a gloss the prompt itself is the text.
 * Then what was used as one grey line, and Use / Edit full width where the thumb is.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PromptOptimizationSheet(optimization: PromptOptimization, basedOnEarlierDraft: Boolean, showingPrompt: Boolean,
    togglePrompt: () -> Unit, use: () -> Unit, edit: () -> Unit, tryAgain: () -> Unit, dismiss: () -> Unit) {
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    val sheetSurface = if (light) Color(0xFFFDFDFE) else Color(0xFF1C1C1E)
    val handleColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.32f)
    ModalBottomSheet(
        onDismissRequest = dismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = sheetSurface,
        dragHandle = {
            Box(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 10.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(width = 36.dp, height = 4.dp).clip(CircleShape).background(handleColor))
            }
        },
        modifier = Modifier.testTag("composer-optimization-sheet"),
    ) {
        PromptOptimizationCard(optimization, basedOnEarlierDraft, showingPrompt, togglePrompt, use, edit, tryAgain, dismiss)
    }
}

/** The sheet's body: standard header, owner-language words with optional prompt preview beneath, used line, and full-width actions. */
@Composable
internal fun PromptOptimizationCard(optimization: PromptOptimization, basedOnEarlierDraft: Boolean, showingPrompt: Boolean,
    togglePrompt: () -> Unit, use: () -> Unit, edit: () -> Unit, tryAgain: () -> Unit, dismiss: () -> Unit) {
    val words = promptOptimizerWords()
    val accent = MaterialTheme.colorScheme.primary
    val ink = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val subtleFill = ink.copy(alpha = 0.08f)
    // Fits its content naturally; long prompts scroll inside up to 88% of screen height with header and actions always in view.
    val tallest = (LocalConfiguration.current.screenHeightDp * 0.88f).dp
    Column(Modifier.fillMaxWidth().heightIn(max = tallest).testTag("composer-optimization-card")) {
        Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            SheetCircleIconButton(R.drawable.ic_close, words.dismiss, subtleFill, ink,
                Modifier.align(Alignment.CenterStart).testTag("composer-optimization-dismiss"), dismiss)
            Row(Modifier.align(Alignment.Center), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("✦", style = MaterialTheme.typography.titleMedium, color = ink)
                Text(words.cardTitle, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = ink)
            }
            SheetCircleIconButton(R.drawable.ic_refresh, words.tryAgain, subtleFill, ink,
                Modifier.align(Alignment.CenterEnd).testTag("composer-optimization-retry"), tryAgain)
        }
        Column(Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp).padding(top = 16.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (basedOnEarlierDraft) Text(words.basedOnEarlierDraft, style = MaterialTheme.typography.bodySmall, color = muted)
            SelectionContainer {
                val gloss = optimization.gloss
                if (gloss != null) Text(gloss, Modifier.testTag("composer-optimization-text"), style = MaterialTheme.typography.bodyLarge, color = ink)
                else Text(promptOptimizationText(optimization), Modifier.testTag("composer-optimization-text"), style = MaterialTheme.typography.bodyLarge, color = ink)
            }
            if (optimization.gloss != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(painterResource(R.drawable.ic_globe), contentDescription = null, modifier = Modifier.size(14.dp), tint = muted)
                    Text("${words.sentToAgent(optimization.promptLanguage)} ·",
                        Modifier.weight(1f, fill = false).testTag("composer-optimization-agent-note"),
                        style = MaterialTheme.typography.bodySmall, color = muted)
                    Text(if (showingPrompt) words.hide else words.show,
                        Modifier.testTag("composer-optimization-gloss").clickable(role = Role.Button, onClick = togglePrompt).padding(horizontal = 2.dp, vertical = 2.dp),
                        style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, color = accent)
                }
                if (showingPrompt) {
                    val bar = muted.copy(alpha = 0.35f)
                    SelectionContainer {
                        Text(promptOptimizationText(optimization),
                            Modifier.fillMaxWidth().drawBehind { drawRect(bar, size = Size(2.dp.toPx(), size.height)) }
                                .padding(start = 12.dp).testTag("composer-optimization-prompt"),
                            style = MaterialTheme.typography.bodyMedium, color = muted)
                    }
                }
            }
            if (optimization.chips.isNotEmpty()) {
                Text(words.usedLine(optimization.chipWords(words.l10n)), Modifier.testTag("composer-optimization-used"),
                    style = MaterialTheme.typography.bodySmall, color = muted)
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(top = 14.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = use, modifier = Modifier.fillMaxWidth().height(48.dp).testTag("composer-optimization-use"), shape = CircleShape) {
                Text(words.use, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            }
            FilledTonalButton(onClick = edit, modifier = Modifier.fillMaxWidth().height(48.dp).testTag("composer-optimization-edit"), shape = CircleShape,
                colors = ButtonDefaults.filledTonalButtonColors(containerColor = subtleFill, contentColor = ink)) {
                Text(words.edit, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun SheetCircleIconButton(iconRes: Int, label: String, fill: Color, tint: Color, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick)
        .semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(40.dp).clip(CircleShape).background(fill), contentAlignment = Alignment.Center) {
            Icon(painterResource(iconRes), contentDescription = null, modifier = Modifier.size(18.dp), tint = tint)
        }
    }
}

/** Frame 6: "Couldn't optimize this draft. Try again" over the box. The draft is untouched. */
@Composable
internal fun PromptOptimizationFailureLine(retry: () -> Unit, dismiss: () -> Unit) {
    val words = promptOptimizerWords()
    val red = MaterialTheme.colorScheme.error
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("composer-optimization-failed")
        .background(red.copy(alpha = 0.08f), RoundedCornerShape(8.dp)).border(1.dp, red.copy(alpha = 0.25f), RoundedCornerShape(8.dp))
        .padding(start = 12.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(words.failed, color = red, style = MaterialTheme.typography.bodySmall)
        Text(words.tryAgain, Modifier.testTag("composer-optimization-failed-retry").clickable(role = Role.Button, onClick = retry)
            .padding(vertical = 8.dp), color = red, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium,
            textDecoration = TextDecoration.Underline)
        Spacer(Modifier.weight(1f))
        IconButton(onClick = dismiss, modifier = Modifier.size(36.dp).semantics { contentDescription = words.dismiss }) {
            Text("✕", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** Frame 5: "Draft replaced with the optimized prompt · Undo", for [PROMPT_OPTIMIZER_UNDO_MILLIS] after Use, then [expired].
 * Drawn as iOS's centred phone capsule, Undo in bold accent rather than an underlined link. */
@Composable
internal fun PromptOptimizationUndoToast(undo: () -> Unit, expired: () -> Unit) {
    val words = promptOptimizerWords()
    LaunchedEffect(Unit) { delay(PROMPT_OPTIMIZER_UNDO_MILLIS); expired() }
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    Box(Modifier.fillMaxWidth().padding(vertical = 4.dp), contentAlignment = Alignment.Center) {
        Surface(
            modifier = Modifier.testTag("composer-optimization-undo-toast"),
            shape = CircleShape,
            color = if (light) Color(0xFFF6F7F9) else Color(0xFF26272B),
            shadowElevation = 4.dp,
            border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.10f else 0.16f)),
        ) {
            Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(words.replaced, color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.bodySmall)
                Text(words.undo, Modifier.testTag("composer-optimization-undo").clip(CircleShape)
                    .clickable(role = Role.Button, onClick = undo).padding(horizontal = 8.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
