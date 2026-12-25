package io.orbitd.android.translation

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.LocalTranslation
import io.orbitd.android.text.ChippedText
import io.orbitd.android.text.LocalCreatedTasks
import io.orbitd.android.text.LocalTaskLinkCards
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.text.markdownInlineOnly
import io.orbitd.android.text.TaskLinkList
import io.orbitd.android.text.TaskLinkPlacement
import io.orbitd.android.ui.LocalOrbitColors

/** Settings › Translation's words, identical on Web (`TRANSLATION_COPY`, SettingsPage's Translation card) and iOS/macOS. */
object TranslationCopy {
    // Settings › Sessions › Translation (board frames 1, 2 and 9).
    const val TITLE = "Translation"
    const val TRANSLATE_CONVERSATIONS = "Translate conversations"
    /** The switch's line, naming the language agents work in by its name ("Agents work in"; web `translationEnabledDescription`). */
    fun translateConversationsHint(agentLanguage: String): String =
        "Agents read and write in ${Translation.name(agentLanguage)}; you write and read in your language. Your messages are translated before the agent gets them, its replies before you see them. Tool calls, output and code stay as they are."
    const val UNAVAILABLE = "This server has no DeepSeek key, so it can't translate. Whoever runs it sets DEEPSEEK_API_KEY and restarts it."
    const val YOUR_LANGUAGE = "Your language"
    const val AGENTS_WORK_IN = "Agents work in"
    // "Show both languages" (docs/mocks/session-translation/02-bilingual.png, marks A and B).
    const val SHOW_BOTH_LANGUAGES = "Show both languages"
    const val BILINGUAL_FOOTER = "With both languages on, each translated message also shows the words the agent read or wrote, in the language agents work in."
    const val FOOTER = "Translated by the server's DeepSeek model. Applies to every session from its next message; what's already in a conversation stays as it was."

    // The conversation (board frames 4–6): English. A composable draws [translationWords] in the UI language.
    private val EN = TranslationWords(OrbitL10n(UiLanguage.EN))
    val TRANSLATED: String get() = EN.translated
    val SHOW_ORIGINAL: String get() = EN.showOriginal
    val HIDE_ORIGINAL: String get() = EN.hideOriginal
    val SHOW_BOTH: String get() = EN.showBoth
    val HIDE_TRANSLATION: String get() = EN.hideTranslation
    val SHOW_TRANSLATION: String get() = EN.showTranslation
    val ORIGINAL: String get() = EN.original
    val TRANSLATING: String get() = EN.translating
    val SEND_FAILED: String get() = EN.sendFailed
    val RETRY: String get() = EN.retry
    val SEND_AS_WRITTEN: String get() = EN.sendAsWritten
    val CANCEL: String get() = EN.cancel
    val REPLY_PENDING: String get() = EN.replyPending
    val REPLY_FAILED: String get() = EN.replyFailed

    /** Under the owner's bilingual message: "Sent to the agent in English", naming the agent language (web `sentToAgentLabel`). */
    fun sentToAgentLabel(agentLanguage: String = Translation.DEFAULT_AGENT_LANGUAGE): String = EN.sentToAgentLabel(agentLanguage)

    /** The collapsed original's press (frame 3): "Show English · 9 lines", naming the agent language (web `showEnglishLabel`). */
    fun showEnglishLabel(lines: Int, agentLanguage: String = Translation.DEFAULT_AGENT_LANGUAGE): String =
        EN.showEnglishLabel(lines, agentLanguage)
}

/**
 * The conversation's translation words in one UI language: the catalog's `sessions.translation*` keys, the same ones the web's
 * `TRANSLATION_COPY_KEYS` and OrbitKit's `TranslationCopy.Words` read.
 */
class TranslationWords(val l10n: OrbitL10n) {
    val translated: String get() = l10n.t(Sessions.translationTranslated)
    val showOriginal: String get() = l10n.t(Sessions.translationShowOriginal)
    // Both languages on, one message's original hidden and back (docs/mocks/translation-hide-original). Not showOriginal, which
    // swaps the translation for the original.
    val hideOriginal: String get() = l10n.t(Sessions.translationHideOriginal)
    val showBoth: String get() = l10n.t(Sessions.translationShowBoth)
    // Its mirror for a reply: hides the translation, leaving the original alone (docs/mocks/translation-original-only).
    val hideTranslation: String get() = l10n.t(Sessions.translationHideTranslation)
    val showTranslation: String get() = l10n.t(Sessions.translationShowTranslation)
    val original: String get() = l10n.t(Sessions.translationOriginal)
    val translating: String get() = l10n.t(Sessions.translationTranslating)
    val sendFailed: String get() = l10n.t(Sessions.translationFailGenericMessage)
    val retry: String get() = l10n.t(Sessions.translationRetry)
    val sendAsWritten: String get() = l10n.t(Sessions.translationSendAsWritten)
    val cancel: String get() = l10n.t(Sessions.translationCancel)
    val replyPending: String get() = l10n.t(Sessions.translationReplyPending)
    val replyFailed: String get() = l10n.t(Sessions.translationReplyFailed)

    fun sentToAgentLabel(agentLanguage: String = Translation.DEFAULT_AGENT_LANGUAGE): String =
        l10n.t(Sessions.translationSentToAgent, mapOf("language" to Translation.name(agentLanguage, l10n)))

    fun showEnglishLabel(lines: Int, agentLanguage: String = Translation.DEFAULT_AGENT_LANGUAGE): String =
        l10n.t(Sessions.translationShowAgentOriginal, mapOf("language" to Translation.name(agentLanguage, l10n), "count" to lines))
}

/** The translation words in the composition's UI language. */
@Composable
fun translationWords(): TranslationWords {
    val l10n = LocalOrbitL10n.current
    return remember(l10n.language) { TranslationWords(l10n) }
}

/**
 * Why the owner's words were not sent (policy board docs/ux/translation-failure-policy.html, frame 7's B column): the sentence before
 * "· Retry · Send as written" on a held message (4B) and, naming "your answer", on a card answer refused 422 TRANSLATION_FAILED (5).
 * The catalog's `sessions.translationFail*` keys, the web's `TRANSLATION_FAILURE_LINES`. No reason, or one the board has no line for
 * (NO_KEY, HTTP without a 4xx/5xx status), is null: the drawing says today's generic [TranslationWords.sendFailed].
 */
object TranslationFailureCopy {
    /** The line's catalog keys (message, answer), or null for none: HTTP 429 and 5xx were retried and read as unreachable, any other
     *  4xx as refused, and HTTP without a status (or with one outside those) is null, like NO_KEY: frame 7 names no other, so the
     *  drawing does not guess why. */
    fun keys(reason: Translation.FailureReason?, httpStatus: Int?): Pair<String, String>? = when (reason) {
        Translation.FailureReason.TIMEOUT -> Sessions.translationFailTimeoutMessage to Sessions.translationFailTimeoutAnswer
        Translation.FailureReason.NETWORK -> Sessions.translationFailUnreachableMessage to Sessions.translationFailUnreachableAnswer
        Translation.FailureReason.HTTP -> when {
            httpStatus == null -> null
            httpStatus == 429 || httpStatus >= 500 -> Sessions.translationFailUnreachableMessage to Sessions.translationFailUnreachableAnswer
            httpStatus in 400..499 -> Sessions.translationFailRefusedMessage to Sessions.translationFailRefusedAnswer
            else -> null
        }
        Translation.FailureReason.TRUNCATED -> Sessions.translationFailTruncatedMessage to Sessions.translationFailTruncatedAnswer
        Translation.FailureReason.MANGLED, Translation.FailureReason.EMPTY ->
            Sessions.translationFailDamagedMessage to Sessions.translationFailDamagedAnswer
        Translation.FailureReason.UNAVAILABLE -> Sessions.translationFailUnavailableMessage to Sessions.translationFailUnavailableAnswer
        Translation.FailureReason.NO_KEY, null -> null
    }

    /** A held message's line: "The translator didn't answer in time, so it wasn't sent"; null without a reason (draw SEND_FAILED). */
    fun message(reason: Translation.FailureReason?, httpStatus: Int?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        keys(reason, httpStatus)?.let { l10n.t(it.first) }

    /** A card answer's line: "The translator was unreachable, so your answer wasn't sent"; null without a reason (draw SEND_FAILED). */
    fun answer(reason: Translation.FailureReason?, httpStatus: Int?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        keys(reason, httpStatus)?.let { l10n.t(it.second) }

    /** The composer tag: "Chinese → English", and while [unavailable] "Chinese → English · unavailable, messages will wait". */
    fun composerTag(language: String, agentLanguage: String, unavailable: Boolean, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        Translation.tag(language, agentLanguage, l10n).let {
            if (unavailable) l10n.t(Sessions.translationTagUnavailable, mapOf("tag" to it)) else it
        }
}

/** The English under a translated message with both languages on: null draws no block (held, failed, pending, sent as written, or off). */
object BilingualShown {
    fun userEnglish(english: String, turn: Translation.Turn?, bilingual: Boolean): String? =
        if (bilingual && turn?.state == Translation.TurnState.DONE) Translation.bilingualEnglish(english).ifEmpty { null } else null

    /** A reply drawn whole under the divider: only when its blocks do not pair with its translation's ([replyPairs], frame 4). */
    fun replyEnglish(english: String, reply: Translation.Reply?, bilingual: Boolean): String? {
        val translated = reply?.text
        return if (bilingual && translated != null && Translation.bilingualPairs(translated, english) == null)
            Translation.bilingualEnglish(english).ifEmpty { null } else null
    }

    /** A reply drawn block by block, each original under its translation (03-interleaved.png); null draws it as before. */
    fun replyPairs(english: String, reply: Translation.Reply?, bilingual: Boolean): List<Translation.BilingualPair>? {
        val translated = reply?.text
        return if (bilingual && translated != null) Translation.bilingualPairs(translated, english) else null
    }

    fun collapses(english: String): Boolean = Translation.bilingualLineCount(english) > Translation.BILINGUAL_COLLAPSE_LINES
}

/**
 * "Show both languages", interleaved (docs/mocks/session-translation/03-interleaved.png): a reply drawn pair by pair — each block in the
 * owner's language with its original right under it, a size smaller and grey, no divider inside a pair and the usual block gap between
 * pairs. An item's original sits under its own words, indented with them; a heading's under the heading, in the regular weight. Code,
 * tables and images are drawn once, from the translation. Never collapsed.
 */
@Composable
fun InterleavedReply(pairs: List<Translation.BilingualPair>, open: (String) -> Unit, modifier: Modifier = Modifier, tail: AnnotatedString? = null) {
    // In a conversation view a pair whose translation is nothing but a task reference is its card (no bullet beside it), and two or
    // more in a row one task list, drawn once from the translation (TaskLinkPlacement.interleaved).
    val taskCards = LocalTaskLinkCards.current != null
    val created = LocalCreatedTasks.current?.ids.orEmpty()
    val runs = remember(pairs, taskCards, created) {
        if (taskCards) TaskLinkPlacement.interleaved(pairs, created) else pairs.map { TaskLinkPlacement.Run.Item(it) }
    }
    // The tail ends the last pair's original; a reply ending in a task list or a pair with none (code, a table) has it on its own line.
    val lastPair = (runs.lastOrNull() as? TaskLinkPlacement.Run.Item)?.item?.takeIf { it.original != null }
    val markerColor = LocalOrbitColors.current.transcriptInk.copy(alpha = 0.72f)
    Column(modifier.fillMaxWidth().testTag("translation-interleaved")) {
        runs.forEachIndexed { index, run ->
            val prevWasHeading = (runs.getOrNull(index - 1) as? TaskLinkPlacement.Run.Item)?.item?.kind == Translation.BlockKind.HEADING
            val isHeading = (run as? TaskLinkPlacement.Run.Item)?.item?.kind == Translation.BlockKind.HEADING
            // Mirror iOS InterleavedReplyView: 20dp above a heading, 8dp below a heading, 14dp between ordinary pairs.
            val topGap = when {
                index == 0 -> 0.dp
                isHeading -> 20.dp
                prevWasHeading -> 8.dp
                else -> 14.dp
            }
            val pair = when (run) {
                is TaskLinkPlacement.Run.Item -> run.item
                is TaskLinkPlacement.Run.Card -> { InterleavedWords(run.item, open, Modifier.padding(start = (run.item.depth * 16).dp, top = topGap)); return@forEachIndexed }
                is TaskLinkPlacement.Run.Group -> { Column(Modifier.padding(top = topGap)) { TaskLinkList(run.refs, open) }; return@forEachIndexed }
            }
            val indent = Modifier.padding(start = (pair.depth * 16).dp, top = topGap)
            when (pair.kind) {
                // The marker drawn here, as MarkdownText draws a list's, so the original sits under the item's words.
                Translation.BlockKind.ITEM -> Row(indent) {
                    val markerWidth = if (pair.number != null) 24.dp else 16.dp
                    Text(pair.number?.let { "$it. " } ?: "• ", Modifier.widthIn(min = markerWidth), style = MaterialTheme.typography.bodyLarge, color = markerColor)
                    InterleavedWords(pair, open, Modifier.weight(1f), tail?.takeIf { pair === lastPair })
                }
                Translation.BlockKind.QUOTE -> Row(indent.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp)) {
                    InterleavedWords(pair, open, tail = tail?.takeIf { pair === lastPair })
                }
                else -> InterleavedWords(pair, open, indent, tail?.takeIf { pair === lastPair })
            }
        }
        if (lastPair == null) tail?.let { Text(it, Modifier.padding(top = if (runs.isEmpty()) 0.dp else 14.dp), style = MaterialTheme.typography.bodySmall) }
    }
}

/** One pair's words: the translated block, and its original right under it in the bilingual style. */
@Composable
private fun InterleavedWords(pair: Translation.BilingualPair, open: (String) -> Unit, modifier: Modifier = Modifier, tail: AnnotatedString? = null) {
    val muted = LocalOrbitColors.current.bilingualInk
    Column(modifier, verticalArrangement = Arrangement.spacedBy(5.dp)) {
        MarkdownText(pair.text, open = open)
        pair.original?.let { original ->
            val words = markdownInlineOnly(original, open, bilingual = true)
            ChippedText(if (tail != null) words + tail else words, Modifier.testTag("translation-original"),
                color = muted, style = MaterialTheme.typography.bodySmall.copy(lineHeight = 19.5.sp))
        }
    }
}

/**
 * "Show both languages" (02-bilingual.png): the English the agent read or wrote, under a dashed divider, a size smaller and grey — the
 * owner's message, and a reply whose blocks do not pair (frame 4 of 03-interleaved.png). A reply's English over [Translation.BILINGUAL_COLLAPSE_LINES] lines starts as a two-line faded preview with "Show English · N lines",
 * which opens it in place (frame 3); per message, never kept.
 */
@Composable
fun BilingualEnglish(english: String, collapsible: Boolean = false, modifier: Modifier = Modifier,
    agentLanguage: String = LocalTranslation.current.agentLanguage, tail: AnnotatedString? = null, open: (String) -> Unit = {}) {
    val w = translationWords()
    var expanded by remember(english) { mutableStateOf(false) }
    val lines = Translation.bilingualLineCount(english)
    val collapsed = collapsible && !expanded && lines > Translation.BILINGUAL_COLLAPSE_LINES
    val muted = LocalOrbitColors.current.bilingualInk
    val divider = MaterialTheme.colorScheme.outlineVariant
    Column(modifier.testTag("translation-english").padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Canvas(Modifier.fillMaxWidth().height(1.dp)) {
            drawLine(divider, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), strokeWidth = 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 3.dp.toPx())))
        }
        val words = markdownInlineOnly(english, open, bilingual = true)
        // A reply's tail ends the English's last line; while that line is out of sight, it follows "Show English · N lines".
        ChippedText(if (tail != null && !collapsed) words + tail else words, Modifier.testTag(if (collapsed) "translation-english-collapsed" else "translation-english-text")
            .then(if (collapsed) Modifier.graphicsLayer { alpha = 0.99f }.drawWithContent {
                drawContent()
                drawRect(Brush.verticalGradient(0.4f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
            } else Modifier),
            color = muted, style = MaterialTheme.typography.bodySmall.copy(lineHeight = 19.5.sp), maxLines = if (collapsed) 2 else Int.MAX_VALUE)
        if (collapsed) Row(verticalAlignment = Alignment.CenterVertically) {
            FootAction(w.showEnglishLabel(lines, agentLanguage), muted) { expanded = true }
            tail?.let { Text(it, style = MaterialTheme.typography.labelSmall) }
        }
    }
}

/**
 * A reply's foot drawn at the end of its last line (docs/mocks/translation-bilingual-hover, web `.chat-translate-foot.is-tail`):
 * "  Translated · Hide original", in the line but clear and inert until [shown], so showing it never re-wraps the text. [extra] is a
 * second press after it, "· Hide translation" (docs/mocks/translation-original-only).
 */
@Composable
fun replyTail(lead: String, action: String, shown: Boolean, onPress: () -> Unit, extra: String? = null, onExtra: (() -> Unit)? = null): AnnotatedString {
    val color = if (shown) footColor() else Color.Transparent
    val size = MaterialTheme.typography.labelSmall.fontSize
    return buildAnnotatedString {
        withStyle(SpanStyle(color = color, fontSize = size)) {
            append("  $lead · ")
            val actionStyle = SpanStyle(color = color, fontSize = size, textDecoration = TextDecoration.Underline)
            fun press(label: String, onPress: () -> Unit) {
                if (shown) withLink(LinkAnnotation.Clickable("translation-action:$label", TextLinkStyles(actionStyle)) { onPress() }) { append(label) }
                else withStyle(actionStyle) { append(label) }
            }
            press(action, onPress)
            if (extra != null && onExtra != null) { append(" · "); press(extra, onExtra) }
        }
    }
}

/**
 * Which messages show their original, by key. Per message and never persisted: the conversation opened again shows every one
 * translated (board frame 5). Held by the reader rather than the row, so a row the list recycles keeps its side.
 */
class ShownOriginals(private val keys: SnapshotStateMap<String, Boolean> = mutableStateMapOf()) {
    fun has(key: String): Boolean = keys[key] == true
    fun toggle(key: String) { if (keys.remove(key) == null) keys[key] = true }
    companion object {
        fun user(seq: Long, turnId: String?) = "user:${turnId ?: seq}"
        fun reply(seq: Long) = "reply:$seq"
        /** Both languages on: this message's original hidden ("Hide original"). */
        fun hidden(key: String) = "hidden:$key"
    }
}

val LocalShownOriginals = compositionLocalOf<ShownOriginals?> { null }

/** What a translated message draws as its words: the owner's own (or the reply's translation), unless flipped to the English. */
object TranslationShown {
    fun userWords(english: String, turn: Translation.Turn?, flipped: Boolean): String = when {
        turn == null -> english
        turn.held -> turn.original
        turn.state == Translation.TurnState.DONE && !flipped -> turn.original
        else -> english
    }

    fun replyWords(english: String, reply: Translation.Reply?, flipped: Boolean): String =
        reply?.text?.takeIf { !flipped } ?: english
}

@Composable
private fun footColor() = MaterialTheme.colorScheme.onSurfaceVariant

@Composable
private fun Sep(color: Color) = Text("·", color = color, style = MaterialTheme.typography.labelSmall)

@Composable
private fun FootAction(label: String, color: Color, onPress: (() -> Unit)?) {
    Text(label, Modifier.testTag("translation-action:$label").then(if (onPress != null) Modifier.clickable(role = Role.Button, onClick = onPress) else Modifier),
        color = color, style = MaterialTheme.typography.labelSmall, textDecoration = TextDecoration.Underline)
}

/**
 * One of Orbit's own cards drawn in the owner's language (board 04-owner-cards.html, part 2): one foot for the whole card, as a reply's,
 * "Translated · Show original" ↔ "Original · Show translation".
 */
@Composable
fun CardTranslationFoot(flipped: Boolean, onFlip: () -> Unit, modifier: Modifier = Modifier) {
    val w = translationWords()
    val muted = footColor()
    Row(modifier.testTag("translation-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (flipped) w.original else w.translated, color = muted, style = MaterialTheme.typography.labelSmall)
        Sep(muted); FootAction(if (flipped) w.showTranslation else w.showOriginal, muted, onFlip)
    }
}

/**
 * An owner card's answer the server could not translate (422 TRANSLATION_FAILED, board 04-owner-cards.html mark B): nothing was
 * recorded, and the card says why ([TranslationFailureCopy.answer], policy board frame 5: "The translator was unreachable, so your
 * answer wasn't sent"), or without a reason "Couldn't translate, so it wasn't sent", then "· Retry · Send as written".
 * Send as written sends the words again untranslated (`sendAsWritten: true`).
 */
@Composable
fun AnswerNotTranslated(retry: () -> Unit, sendAsWritten: () -> Unit, enabled: Boolean, modifier: Modifier = Modifier,
    reason: Translation.FailureReason? = null, httpStatus: Int? = null) {
    val w = translationWords()
    val error = MaterialTheme.colorScheme.error
    Row(modifier.testTag("card-translation-failed"), verticalAlignment = Alignment.CenterVertically) {
        Text(TranslationFailureCopy.answer(reason, httpStatus, w.l10n) ?: w.sendFailed, Modifier.weight(1f, fill = false), color = error, style = MaterialTheme.typography.bodySmall)
        Sep(error)
        androidx.compose.material3.TextButton(onClick = retry, enabled = enabled) { Text(w.retry) }
        Sep(error)
        androidx.compose.material3.TextButton(onClick = sendAsWritten, enabled = enabled) { Text(w.sendAsWritten) }
    }
}

/** Both languages on: " · Hide original", or " · Show both" once this message's original is hidden (docs/mocks/translation-hide-original). */
@Composable
private fun HideOriginal(hidden: Boolean, onPress: (() -> Unit)?, color: Color) {
    val w = translationWords()
    if (onPress == null) return
    Sep(color); FootAction(if (hidden) w.showBoth else w.hideOriginal, color, onPress)
}

@Composable
fun TranslationChip(text: String) {
    Text(text, Modifier.testTag("translation-chip").clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceVariant)
        .padding(horizontal = 8.dp, vertical = 2.dp), color = footColor(), style = MaterialTheme.typography.labelSmall)
}

/**
 * The owner's message (board frames 4–6, web `UserTranslationFoot`): "Show original" ↔ "Show translation" once delivered, the press
 * alone (docs/mocks/translation-foot-one-line, B); the "Translating…" chip while held; and, held because the translation failed (1A), why
 * ([TranslationFailureCopy.message], e.g. "The translator didn't answer in time, so it wasn't sent") · Retry · Send as written · Cancel
 * (only where [cancel] can withdraw it). A message sent as written has no foot.
 */
@Composable
fun UserTranslationFoot(turn: Translation.Turn, flipped: Boolean, onFlip: () -> Unit, retry: (() -> Unit)?, sendAsWritten: (() -> Unit)?,
    modifier: Modifier = Modifier, bilingual: Boolean = false, originalHidden: Boolean = false, onHideOriginal: (() -> Unit)? = null, cancel: (() -> Unit)? = null,
    stacked: Boolean = false) {
    val w = translationWords()
    val muted = footColor()
    // Both languages on: the English is in the message, so there is nothing to flip to (mark C); "Hide original" hides it.
    if (bilingual && turn.state == Translation.TurnState.DONE) {
        Row(modifier.testTag("translation-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(w.sentToAgentLabel(LocalTranslation.current.agentLanguage), color = muted, style = MaterialTheme.typography.labelSmall)
            HideOriginal(originalHidden, onHideOriginal, muted)
        }
        return
    }
    when (turn.state) {
        Translation.TurnState.TRANSLATING -> Row(modifier.testTag("translation-foot")) { TranslationChip(w.translating) }
        Translation.TurnState.FAILED -> {
            val error = MaterialTheme.colorScheme.error
            // The guest's held message (iOS `TranslationFootView`, board docs/mocks/guest-held-message): the sentence on a line of its own,
            // the presses on the line under it, both on the bubble's trailing edge.
            if (stacked) Column(modifier.testTag("translation-foot"), horizontalAlignment = Alignment.End) {
                Text(TranslationFailureCopy.message(turn.failureReason, turn.httpStatus, w.l10n) ?: w.sendFailed,
                    color = error, style = MaterialTheme.typography.labelSmall, textAlign = androidx.compose.ui.text.style.TextAlign.End)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    FootAction(w.retry, error, retry)
                    Sep(error); FootAction(w.sendAsWritten, error, sendAsWritten)
                    cancel?.let { Sep(error); FootAction(w.cancel, error, it) }
                }
            } else Row(modifier.testTag("translation-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                // The reason's sentence wraps on a narrow phone; the presses keep their width beside it.
                Text(TranslationFailureCopy.message(turn.failureReason, turn.httpStatus, w.l10n) ?: w.sendFailed, Modifier.weight(1f, fill = false),
                    color = error, style = MaterialTheme.typography.labelSmall)
                Sep(error); FootAction(w.retry, error, retry)
                Sep(error); FootAction(w.sendAsWritten, error, sendAsWritten)
                cancel?.let { Sep(error); FootAction(w.cancel, error, it) }
            }
        }
        Translation.TurnState.DONE -> Row(modifier.testTag("translation-foot"), verticalAlignment = Alignment.CenterVertically) {
            FootAction(if (flipped) w.showTranslation else w.showOriginal, muted, onFlip)
        }
        Translation.TurnState.SENT_AS_WRITTEN -> Unit
    }
}

/**
 * An agent reply (board frames 5–6, web `ReplyTranslationFoot`): "Translated · Show original" ↔ "Original · Show translation"; failed
 * (2A), "Couldn't translate this reply · Retry"; still to be translated ([pending]), the chip "Translates when the reply is done".
 * Both languages on: "Translated · Hide original · Hide translation", then "Translated · Show both" or, [flipped], "Original · Show both"
 * (docs/mocks/translation-original-only).
 */
@Composable
fun ReplyTranslationFoot(reply: Translation.Reply?, pending: Boolean, flipped: Boolean, onFlip: () -> Unit, retry: (() -> Unit)?,
    modifier: Modifier = Modifier, bilingual: Boolean = false, originalHidden: Boolean = false, onHideOriginal: (() -> Unit)? = null) {
    val w = translationWords()
    val muted = footColor()
    when {
        bilingual && reply?.text != null -> Row(modifier.testTag("translation-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (flipped) {
                Text(w.original, color = muted, style = MaterialTheme.typography.labelSmall)
                Sep(muted); FootAction(w.showBoth, muted, onFlip)
            } else {
                Text(w.translated, color = muted, style = MaterialTheme.typography.labelSmall)
                HideOriginal(originalHidden, onHideOriginal, muted)
                if (!originalHidden) { Sep(muted); FootAction(w.hideTranslation, muted, onFlip) }
            }
        }
        reply?.failed == true -> {
            val error = MaterialTheme.colorScheme.error
            Row(modifier.testTag("translation-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(w.replyFailed, color = error, style = MaterialTheme.typography.labelSmall)
                Sep(error); FootAction(w.retry, error, retry)
            }
        }
        reply?.text != null -> Row(modifier.testTag("translation-foot"), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (flipped) w.original else w.translated, color = muted, style = MaterialTheme.typography.labelSmall)
            Sep(muted); FootAction(if (flipped) w.showTranslation else w.showOriginal, muted, onFlip)
        }
        pending -> Row(modifier.testTag("translation-foot")) { TranslationChip(w.replyPending) }
    }
}
