package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.MultiContentMeasurePolicy
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.plainPreview
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.text.TranscriptImage
import io.orbitd.android.translation.BilingualEnglish
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The reader's own turn, drawn as iOS draws it (OrbitApp `UserBubbleView`, web `.chat-user-wrap`): on the trailing side behind a
 * 60 dp gutter, a sender's line when it was not the reader, then its images and files, then its words in a tinted bubble that hugs
 * them, then [content] — the meta line and whatever states hang under it, each on the trailing edge.
 */
@Composable
internal fun UserTurnColumn(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Row(modifier.fillMaxWidth()) {
        Spacer(Modifier.width(60.dp))
        Column(Modifier.weight(1f).testTag("user-turn"), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp),
            content = content)
    }
}

/** Who sent it when it was not the reader (`From Feishu · <name>`): one muted line over the bubble, as on iOS. */
@Composable
internal fun UserTurnSender(label: String) =
    Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)

/** The tint of a person's bubble, as iOS's `.tint.opacity(0.15)` reads on an iPhone (measured: light #E0E9FF, dark #071026). */
@Composable
internal fun userBubbleColor(): Color = if (MaterialTheme.colorScheme.surface.luminance() > 0.5f) Color(0xFFE0E9FF) else Color(0xFF071026)

/** The words, and under them the English the agent read when both languages are shown: 12dp corners, 12 by 8 inside. */
@Composable
internal fun UserWordsBubble(words: String, english: String?, open: (String) -> Unit, repliedTo: String? = null) {
    Column(Modifier.testTag("user-bubble").clip(RoundedCornerShape(12.dp)).background(userBubbleColor())
        .padding(horizontal = 12.dp, vertical = 8.dp)) {
        repliedTo?.let { RepliedToQuote(it) }
        if (words.isNotBlank()) MarkdownText(words, open = open)
        english?.let { BilingualEnglish(it, open = open) }
    }
}

/** The message a Feishu reply was made to (`repliedTo`, sessions/turn-cards.ts), when the turn carries one. */
internal fun repliedToOf(fields: JsonObject): String? =
    (fields["repliedTo"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }

internal val REPLIED_TO_HEADING: String get() = OrbitL10n(UiLanguage.EN).t(Sessions.repliedToHeading)

/** That message, at the top of the reply's bubble (web `RepliedToQuote`): plain text on two lines, and a press shows the rest. */
@Composable
private fun RepliedToQuote(text: String) {
    val l10n = LocalOrbitL10n.current
    var expanded by rememberSaveable(text) { mutableStateOf(false) }
    val shown = remember(text) { plainPreview(text).ifEmpty { text } }
    val rule = MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)
    Column(Modifier.testTag("replied-to").padding(bottom = 7.dp)
        .clickable(role = Role.Button, onClickLabel = if (expanded) l10n.t(Common.showLess) else l10n.t(Sessions.messageShowMore)) { expanded = !expanded }
        .drawBehind { drawRect(rule, size = Size(3.dp.toPx(), size.height)) }.padding(start = 12.dp)) {
        Text(l10n.t(Sessions.repliedToHeading), color = userMetaColor(), style = MaterialTheme.typography.labelSmall)
        Text(shown, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
            maxLines = if (expanded) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
    }
}

/** Something sent with a message: where a tap opens it, what it was called (null when nobody said), and its MIME type. */
internal data class SentFile(val source: String, val name: String?, val mime: String?) {
    /** A video, which the bubble plays in place (web `AttachmentVideo`, iOS `ChatAttachmentVideo`). */
    val isVideo: Boolean get() = mime?.lowercase()?.startsWith("video/") == true
}

/** A sent image is a fitted thumbnail a tap opens; two or more wrap as a trailing-aligned square grid
 * (2×2 for four images, up to 3 columns otherwise, matching iOS `SentImageGrid`). Files are cards a tap opens. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun UserTurnAttachments(sent: List<SentFile>, open: (String) -> Unit, hasFollowingText: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val (pictures, others) = sent.partition { it.mime?.startsWith("image/") == true }
    val (videos, files) = others.partition { it.isVideo }
    val images = pictures.map { it.source to (it.name ?: l10n.t(Sessions.composerAttachmentName)) }
    val gapBelowImages = if (hasFollowingText || files.isNotEmpty() || videos.isNotEmpty()) (SentImageGrid.BUBBLE_GAP_DP - 3).dp else 0.dp
    if (images.size == 1) {
        Box(Modifier.padding(bottom = gapBelowImages)) {
            TranscriptImage(images[0].first, images[0].second, inBubble = true)
        }
    } else if (images.isNotEmpty()) {
        val cols = SentImageGrid.columns(images.size)
        val sideDp = SentImageGrid.tileSideDp(images.size)
        FlowRow(
            modifier = Modifier.padding(bottom = gapBelowImages).testTag("user-turn-image-grid"),
            horizontalArrangement = Arrangement.spacedBy(SentImageGrid.SPACING_DP.dp, Alignment.End),
            verticalArrangement = Arrangement.spacedBy(SentImageGrid.SPACING_DP.dp),
            maxItemsInEachRow = cols,
        ) {
            images.forEach { (source, name) ->
                TranscriptImage(source, name, inBubble = true, square = true, squareSizeDp = sideDp)
            }
        }
    }
    videos.forEach { SentVideo(it, open) }
    if (files.isNotEmpty()) FlowRow(
        horizontalArrangement = Arrangement.spacedBy(SentImageGrid.SPACING_DP.dp, Alignment.End),
        verticalArrangement = Arrangement.spacedBy(SentImageGrid.SPACING_DP.dp),
    ) {
        files.forEach { SentFileCard(it, open) }
    }
}

/**
 * A file sent with a message, as a card (docs/mocks/chat-file-attachment, option A; iOS `ChatAttachmentFile`, web
 * `.chat-file.is-card`): a badge for its kind, the name, and the kind under it.
 */
@Composable
internal fun SentFileCard(file: SentFile, open: (String) -> Unit) {
    val resources = LocalReaderResources.current
    val kind = FileKind.of(file.name, file.mime)
    val shape = RoundedCornerShape(14.dp)
    Row(Modifier.testTag("sent-file").width(260.dp).clip(shape).background(MaterialTheme.colorScheme.surface)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
        .clickable(role = Role.Button) {
            resources?.rememberFileMetadata(file.source, file.name, file.mime)
            open(file.source)
        }.padding(start = 9.dp, top = 9.dp, bottom = 9.dp, end = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        FileKindIcon(kind)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(file.name ?: LocalOrbitL10n.current.t(Sessions.transcriptUntitledFile), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            Text(kind.kind, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** A sent file's icon: a page in its kind's colour, a folded corner, and the badge along its foot (iOS `FileKindIcon`). */
@Composable
internal fun FileKindIcon(kind: FileKind, modifier: Modifier = Modifier, scale: Float = 1f) {
    val color = when (kind.tone) {
        FileKind.Tone.GREY -> Color(0xFF8E8E93)
        FileKind.Tone.RED -> Color(0xFFE5483B)
        FileKind.Tone.BROWN -> Color(0xFFB07A2A)
        FileKind.Tone.GREEN -> Color(0xFF2F9E5B)
        FileKind.Tone.BLUE -> Color(0xFF3A7BD5)
    }
    Box(modifier.size(34.dp * scale, 42.dp * scale).clip(RoundedCornerShape(topStart = 5.dp * scale, topEnd = 11.dp * scale, bottomEnd = 5.dp * scale, bottomStart = 5.dp * scale)).background(color)) {
        Box(Modifier.align(Alignment.TopEnd).size(11.dp * scale).clip(RoundedCornerShape(bottomStart = 4.dp * scale)).background(Color.White.copy(alpha = 0.45f)))
        Text(kind.badge, Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp * scale, start = 2.dp * scale, end = 2.dp * scale), color = Color.White,
            fontSize = 9.5.sp * scale, fontWeight = FontWeight.Bold, letterSpacing = 0.3.sp * scale, maxLines = 1, softWrap = false)
    }
}

/** Soft secondary ink for the meta row under a person's bubble (iOS `.foregroundStyle(.secondary)`). */
@Composable
internal fun userMetaColor(): Color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f)

/** The copy glyph of the meta line, a check for a moment once pressed (iOS `doc.on.doc` → `checkmark` at `.orbitMeta`
 *  in a 28 pt trailing-aligned hit target so the extra touch area falls to its left without shifting the row). */
@Composable
internal fun UserTurnCopy(copy: () -> Unit) {
    var copied by remember { mutableStateOf(false) }
    val label = LocalOrbitL10n.current.t(Sessions.messageCopy)
    LaunchedEffect(copied) { if (copied) { delay(1_600); copied = false } }
    Box(
        Modifier.testTag("user-turn-copy").width(28.dp).heightIn(min = 16.dp)
            .semantics { contentDescription = label }
            .clickable(role = Role.Button, onClickLabel = label) { copy(); copied = true },
        contentAlignment = Alignment.CenterEnd,
    ) {
        Icon(painterResource(if (copied) R.drawable.ic_check else R.drawable.ic_copy), null,
            Modifier.size(12.dp), tint = userMetaColor())
    }
}

/**
 * The meta line under the bubble: [lead] (copy, the time), then a delivered translation's [foot]. On one line, after a dot when
 * [dotted], where all of it fits; otherwise the foot drops to a line of its own under them, and the dot goes with it rather than
 * hanging off the time (iOS `meta`'s ViewThatFits). Both lines sit on the trailing edge.
 */
@Composable
internal fun UserTurnMetaLine(lead: @Composable () -> Unit, foot: (@Composable () -> Unit)?, dotted: Boolean) {
    Layout(listOf<@Composable () -> Unit>(lead, { if (foot != null && dotted) UserTurnMetaText("·") }, { foot?.invoke() }), Modifier.testTag("user-turn-meta"),
        MultiContentMeasurePolicy { parts, constraints ->
        val (leadPart, dotPart, footPart) = parts
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val gap = 6.dp.roundToPx()
        val minHeight = 16.dp.roundToPx()
        val l = leadPart.firstOrNull()?.measure(loose)
        val d = dotPart.firstOrNull()?.measure(loose)
        val f = footPart.firstOrNull()?.measure(loose)
        val lw = l?.width ?: 0
        val fw = f?.width ?: 0
        val dw = if (lw > 0 && fw > 0) d?.width ?: 0 else 0
        val widths = listOf(lw, dw, fw).filter { it > 0 }
        val inline = widths.sum() + gap * (widths.size - 1).coerceAtLeast(0)
        if (inline <= constraints.maxWidth) {
            val height = maxOf(minHeight, l?.height ?: 0, d?.height ?: 0, f?.height ?: 0)
            layout(inline, height) {
                var x = 0
                listOfNotNull(l, d.takeIf { dw > 0 }, f).filter { it.width > 0 }.forEach { part ->
                    part.place(x, (height - part.height) / 2); x += part.width + gap
                }
            }
        } else {
            val width = maxOf(lw, fw)
            val top = maxOf(minHeight, l?.height ?: 0)
            val between = 2.dp.roundToPx()
            layout(width, top + between + (f?.height ?: 0)) {
                l?.place(width - lw, (top - l.height) / 2)
                f?.place(width - fw, top + between)
            }
        }
    })
}

/** The meta line's muted words: the send time, or the state that stands in for it. */
@Composable
internal fun UserTurnMetaText(text: String) =
    Text(text, color = userMetaColor(), style = MaterialTheme.typography.labelSmall)

/** `⊕ Orbit attached: Folder · Scans` under the owner's message: what Orbit told the agent beside their words (a page chat's note). */
@Composable
internal fun OrbitAttachedLine(label: String) = Row(Modifier.testTag("orbit-attached"), horizontalArrangement = Arrangement.spacedBy(5.dp),
    verticalAlignment = Alignment.CenterVertically) {
    Icon(painterResource(R.drawable.ic_add_circle), null, Modifier.size(15.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(LocalOrbitL10n.current.t(Sessions.transcriptOrbitAttached, mapOf("label" to label)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
