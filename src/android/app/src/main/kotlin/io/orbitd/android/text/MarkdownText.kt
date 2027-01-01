package io.orbitd.android.text

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import io.orbitd.android.core.assistant.AssistantLogic
import io.orbitd.android.core.cards.SettingsFromConversation
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.R
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import org.commonmark.node.*
import org.commonmark.node.Text as MarkdownLiteral
import org.commonmark.parser.Parser
import org.commonmark.ext.autolink.AutolinkExtension
import org.commonmark.ext.gfm.strikethrough.*
import org.commonmark.ext.gfm.tables.*
import org.commonmark.ext.task.list.items.*
import kotlinx.coroutines.*

internal val markdownParser: Parser = Parser.builder().extensions(listOf(TablesExtension.create(),
    StrikethroughExtension.create(), TaskListItemsExtension.create(), AutolinkExtension.create()))
    // Block spans: a paragraph's own source is what the task-card rule reads (TaskLinkPlacement.blocks).
    .includeSourceSpans(org.commonmark.parser.IncludeSourceSpans.BLOCKS).build()
internal fun Node.children(): List<Node> = generateSequence(firstChild) { it.next }.toList()
// Keep clipboard parcels comfortably below Android's transaction limit (UTF-16 plus metadata).
internal const val COPY_TEXT_LIMIT = 200_000

/** Images collected from the enclosing [MarkdownText], used as a fallback gallery outside a session transcript. */
internal val LocalMarkdownImages = compositionLocalOf<List<String>> { emptyList() }

/** Every inline image (`![alt](url)`) and image-file link (`[label](url "shot.png")`) in [nodes], in reading order. */
internal fun collectMarkdownImages(nodes: List<Node>, sessionId: String? = null): List<String> {
    val result = mutableListOf<String>()
    fun walk(node: Node) {
        when (node) {
            is Image -> node.destination?.takeIf { it.isNotBlank() }?.let { result += it }
            is Link -> {
                if (node.children().any { it is Image }) {
                    node.children().forEach(::walk)
                } else {
                    MarkdownFileRef.imageFile(node, sessionId)?.takeIf { it.isImage }?.let { result += it.href }
                }
            }
            else -> node.children().forEach(::walk)
        }
    }
    nodes.forEach(::walk)
    return result.distinct()
}

/** Parses [markdown] only when it can contain a Markdown image or link, returning every picture source in reading order. */
internal fun markdownImages(markdown: String, sessionId: String? = null): List<String> {
    if ("![" !in markdown && "](" !in markdown) return emptyList()
    return collectMarkdownImages(markdownParser.parse(markdown).children(), sessionId)
}

/** Native text/links shared by the transcript and Wiki/details. Raw HTML remains literal text. */
/** [tail]: words drawn at the end of the last line (a translated reply's "Translated · Show both"), or on a line of their own below
 * when the text ends in anything but a paragraph, a heading or a list (code, a table, a quote, a card) — web's `remarkTail`. */
@Composable
fun MarkdownText(source: String, modifier: Modifier = Modifier, open: (String) -> Unit = {}, tail: AnnotatedString? = null,
    bodyStyle: TextStyle = MaterialTheme.typography.bodyLarge) {
    val mended = remember(source) { mendCjkMarkdown(source) }
    val nodes = remember(mended) { markdownParser.parse(mended).children() }
    // In a conversation view a paragraph that is nothing but a task reference is its card, and two or more in a row one list.
    val taskCards = LocalTaskLinkCards.current != null
    val created = LocalCreatedTasks.current?.ids.orEmpty()
    val blocks = remember(nodes, taskCards, created) {
        if (taskCards) TaskLinkPlacement.blocks(nodes, mended, created) else nodes.map { TaskLinkPlacement.Run.Item(it) }
    }
    val sessionId = LocalReaderResources.current?.sessionId
    val docImages = remember(nodes, sessionId) { collectMarkdownImages(nodes, sessionId) }
    val tailNode = (blocks.lastOrNull() as? TaskLinkPlacement.Run.Item)?.item?.takeIf { takesTail(it) }
    val resolvedStyle = if (bodyStyle.color == Color.Unspecified) bodyStyle.copy(color = LocalOrbitColors.current.transcriptInk) else bodyStyle
    CompositionLocalProvider(LocalMarkdownImages provides docImages) {
        SelectionContainer(modifier) {
            Column {
                blocks.forEachIndexed { index, block ->
                    val isHeading = (block as? TaskLinkPlacement.Run.Item)?.item is Heading
                    val prevWasHeading = (blocks.getOrNull(index - 1) as? TaskLinkPlacement.Run.Item)?.item is Heading
                    val topGap = when {
                        index == 0 -> 0.dp
                        isHeading -> 16.dp
                        prevWasHeading -> 6.dp
                        else -> 10.dp
                    }
                    // A paragraph with images or file rows draws several pieces: they stack, never overlap.
                    Column(Modifier.padding(top = topGap), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        when (block) {
                            is TaskLinkPlacement.Run.Item -> MarkdownNode(block.item, open, tail?.takeIf { block.item === tailNode }, resolvedStyle)
                            is TaskLinkPlacement.Run.Card -> TaskLinkCard(block.ref, open)
                            is TaskLinkPlacement.Run.Group -> TaskLinkList(block.refs, open)
                        }
                    }
                }
                if (tailNode == null) tail?.let { Text(it, Modifier.padding(top = if (blocks.isEmpty()) 0.dp else 10.dp), style = resolvedStyle) }
            }
        }
    }
}

/** A node that draws a tail itself: at its last line's end, or (a paragraph ending in an image) under it. */
private fun takesTail(node: Node): Boolean = when (node) {
    is Heading, is org.commonmark.node.Paragraph -> true
    is BulletList, is OrderedList -> node.lastChild?.lastChild?.let(::takesTail) == true
    else -> false
}

@Composable
private fun MarkdownNode(node: Node, open: (String) -> Unit, tail: AnnotatedString? = null,
    bodyStyle: TextStyle = MaterialTheme.typography.bodyLarge) {
    when (node) {
        is Heading -> ChippedText(if (tail != null) inline(node, open) + tail else inline(node, open), style = when (node.level) {
            1 -> MaterialTheme.typography.headlineMedium
            2 -> MaterialTheme.typography.titleLarge
            else -> MaterialTheme.typography.titleMedium
        }.let { if (bodyStyle.color != Color.Unspecified) it.copy(color = bodyStyle.color) else it },
            modifier = Modifier.semantics { heading() })
        is FencedCodeBlock -> CodeText(node.literal.trimEnd('\n'), node.info.substringBefore(' '))
        is IndentedCodeBlock -> CodeText(node.literal.trimEnd('\n'))
        is ThematicBreak -> HorizontalDivider()
        is BlockQuote -> Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) { node.children().forEach { MarkdownNode(it, open, bodyStyle = bodyStyle) } }
        }
        is BulletList, is OrderedList -> {
            val markerColor = LocalOrbitColors.current.transcriptInk.copy(alpha = 0.72f)
            val markerWidth = if (node is OrderedList) 24.dp else 16.dp
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                node.children().forEachIndexed { index, child ->
                    Row {
                        Text(if (node is OrderedList) "${node.startNumber + index}. " else "• ", Modifier.widthIn(min = markerWidth), style = bodyStyle, color = markerColor)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            val items = node.children()
                            child.children().forEach { MarkdownNode(it, open, tail?.takeIf { _ -> child === items.last() && it === child.lastChild }, bodyStyle) }
                        }
                    }
                }
            }
        }
        is TableBlock -> MarkdownTable(node, open, bodyStyle.color)
        is HtmlBlock -> Text(node.literal, style = bodyStyle)
        else -> {
            // A paragraph that is nothing but an `orbit-settings:` link is the Open in Settings row (design §6).
            val settingsRow = ((node as? org.commonmark.node.Paragraph)?.children()?.singleOrNull() as? Link)?.destination
                ?.takeIf { it.startsWith("orbit-settings:") }?.removePrefix("orbit-settings:")?.let(SettingsFromConversation::place)
            if (settingsRow != null) { io.orbitd.android.cards.SettingsLinkRow(settingsRow, open); tail?.let { Text(it, style = bodyStyle) }; return }
            // Split images out of inline prose so they remain visible, including images inside links,
            // and a link to an image file the session can serve (a saved screenshot) as its file row.
            val sessionId = LocalReaderResources.current?.sessionId
            val chunks = remember(node, sessionId) { inlineChunks(node) {
                MarkdownFileRef.imageFile(it, sessionId) != null || MarkdownFileRef.attachmentLink(it) != null } }
            val endsInText = chunks.lastOrNull()?.singleOrNull().let { last ->
                !(last is Image || last is Link && (last.children().any { it is Image } || MarkdownFileRef.imageFile(last, sessionId) != null
                    || MarkdownFileRef.attachmentLink(last) != null))
            }
            chunks.forEachIndexed { index, chunk ->
                val image = chunk.singleOrNull() as? Image
                val link = (chunk.singleOrNull() as? Link)?.takeIf { it.children().any { child -> child is Image } }
                val attachment = (chunk.singleOrNull() as? Link)?.let { MarkdownFileRef.attachmentLink(it) }
                val file = (chunk.singleOrNull() as? Link)?.let { MarkdownFileRef.imageFile(it, sessionId) }
                if (image != null) TranscriptImage(image.destination, plain(image))
                else if (link != null) {
                    MarkdownNode(link, open, bodyStyle = bodyStyle)
                    TextButton(onClick = { open(link.destination) }) { Text(LocalOrbitL10n.current.t(Sessions.readerLinkOpen)) }
                }
                else if (attachment != null) AttachmentLinkRow(attachment, open)
                else if (file != null) ImageFileRow(file, open)
                else if (tail != null && endsInText && index == chunks.lastIndex) ChippedText(inlineNodes(chunk, open) + tail, style = bodyStyle)
                else ChippedText(inlineNodes(chunk, open), style = bodyStyle)
            }
            // A paragraph that ends in an image or a file row: the tail under it.
            if (tail != null && !endsInText) Text(tail, style = bodyStyle)
        }
    }
}

private class TableLayoutMetrics {
    var colWidths: IntArray = IntArray(0)
    var rowHeights: IntArray = IntArray(0)
}

/**
 * GFM table rendered as a 6dp rounded bordered grid matching iOS `MarkdownTableView`:
 * content-hugging columns (capped at 240dp), full-row height with cells aligned to the top,
 * subtle tinted header fill with SemiBold header text, inner-only 1dp dividers, and chipped inline code.
 */
@Composable
private fun MarkdownTable(table: TableBlock, open: (String) -> Unit, textColor: Color) {
    val rows = remember(table) {
        table.children().flatMap { section -> section.children() }.map { row ->
            row.children().filterIsInstance<TableCell>()
        }.filter { it.isNotEmpty() }
    }
    val colCount = rows.maxOfOrNull { it.size } ?: 0
    if (rows.isEmpty() || colCount == 0) return

    val borderColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.30f)
    val headerFill = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)
    val shape = RoundedCornerShape(6.dp)
    val baseCellStyle = MaterialTheme.typography.bodyMedium
    val metrics = remember(rows) { TableLayoutMetrics() }

    Box(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .testTag("markdown-table")
    ) {
        Layout(
            modifier = Modifier
                .clip(shape)
                .drawBehind {
                    val widths = metrics.colWidths
                    val heights = metrics.rowHeights
                    if (widths.isEmpty() || heights.isEmpty()) return@drawBehind
                    val dividerPx = 1.dp.toPx()
                    var rowY = 0f
                    for (r in rows.indices) {
                        val rowH = heights[r].toFloat()
                        if (rows[r].any { it.isHeader } && rowH > 0f) {
                            drawRect(
                                color = headerFill,
                                topLeft = Offset(0f, rowY),
                                size = Size(size.width, rowH),
                            )
                        }
                        rowY += rowH
                    }
                    var x = 0f
                    for (c in 0 until widths.lastIndex) {
                        x += widths[c].toFloat()
                        drawLine(
                            color = borderColor,
                            start = Offset(x, 0f),
                            end = Offset(x, size.height),
                            strokeWidth = dividerPx,
                        )
                    }
                    var y = 0f
                    for (r in 0 until heights.lastIndex) {
                        y += heights[r].toFloat()
                        drawLine(
                            color = borderColor,
                            start = Offset(0f, y),
                            end = Offset(size.width, y),
                            strokeWidth = dividerPx,
                        )
                    }
                }
                .border(1.dp, borderColor, shape),
            content = {
                rows.forEach { row ->
                    for (c in 0 until colCount) {
                        val cell = row.getOrNull(c)
                        val alignment = when (cell?.alignment) {
                            TableCell.Alignment.CENTER -> Alignment.TopCenter
                            TableCell.Alignment.RIGHT -> Alignment.TopEnd
                            else -> Alignment.TopStart
                        }
                        val textAlign = when (cell?.alignment) {
                            TableCell.Alignment.CENTER -> TextAlign.Center
                            TableCell.Alignment.RIGHT -> TextAlign.Right
                            else -> TextAlign.Start
                        }
                        Box(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                            contentAlignment = alignment,
                        ) {
                            if (cell != null) {
                                ChippedText(
                                    text = inline(cell, open),
                                    color = textColor,
                                    style = baseCellStyle.copy(
                                        fontWeight = if (cell.isHeader) FontWeight.SemiBold else null,
                                        textAlign = textAlign,
                                    ),
                                )
                            }
                        }
                    }
                }
            },
        ) { measurables, _ ->
            val maxColWidthPx = 240.dp.roundToPx()
            val minColWidthPx = 40.dp.roundToPx()
            val widthSlackPx = 2.dp.roundToPx()
            val colWidths = IntArray(colCount) { c ->
                var maxW = minColWidthPx
                for (r in rows.indices) {
                    val intrinsic = measurables[r * colCount + c].maxIntrinsicWidth(Constraints.Infinity) + widthSlackPx
                    if (intrinsic > maxW) maxW = intrinsic
                }
                maxW.coerceAtMost(maxColWidthPx)
            }
            val placeables = Array(rows.size) { r ->
                Array(colCount) { c ->
                    val w = colWidths[c]
                    measurables[r * colCount + c].measure(Constraints(minWidth = w, maxWidth = w))
                }
            }
            val rowHeights = IntArray(rows.size) { r ->
                placeables[r].maxOf { it.height }
            }
            metrics.colWidths = colWidths
            metrics.rowHeights = rowHeights

            val totalWidth = colWidths.sum()
            val totalHeight = rowHeights.sum()
            layout(totalWidth, totalHeight) {
                var y = 0
                for (r in rows.indices) {
                    var x = 0
                    val rowH = rowHeights[r]
                    for (c in 0 until colCount) {
                        val p = placeables[r][c]
                        p.placeRelative(x, y)
                        x += colWidths[c]
                    }
                    y += rowH
                }
            }
        }
    }
}

internal fun inlineChunks(node: Node, isImageFile: (Link) -> Boolean = { false }): List<List<Node>> {
    fun imageFile(child: Node) = child is Link && child.children().none { it is Image } && isImageFile(child)
    if (node.children().none { it is Image || it is Link && it.children().any { c -> c is Image } || imageFile(it) }) return listOf(listOf(node))
    val result = mutableListOf<List<Node>>()
    var run = mutableListOf<Node>()
    fun flush() { if (run.isNotEmpty()) result.add(run); run = mutableListOf() }
    node.children().forEach { child ->
        if (child is Image) { flush(); result += listOf(child) }
        else if (child is Link && child.children().any { it is Image }) { flush(); result += listOf(child) }
        else if (imageFile(child)) { flush(); result += listOf(child) }
        else run += child
    }
    flush()
    // Prose that is only the punctuation around a file row ("See [shot](…).") reads as a stray mark on its own line.
    return result.filterIndexed { index, chunk ->
        val besideFile = listOf(index - 1, index + 1).any { i -> result.getOrNull(i)?.singleOrNull()?.let(::imageFile) == true }
        !besideFile || chunk.singleOrNull()?.let(::imageFile) == true || chunk.joinToString("") { plain(it) }.any { it !in PROSE_PUNCTUATION && !it.isWhitespace() }
    }
}

private const val PROSE_PUNCTUATION = "，。；：、,.;:!?！？"

private fun plain(node: Node): String = when (node) {
    is MarkdownLiteral -> node.literal
    is Code -> node.literal
    else -> node.children().joinToString("") { plain(it) }
}

@Composable
private fun inline(node: Node, open: (String) -> Unit): AnnotatedString {
    return inlineNodes(listOf(node), open)
}

private const val CODE_CHIP_TAG = "orbit_code_chip"
private const val ORBIT_REF_INLINE_PREFIX = "orbit_ref_"
private const val ORBIT_REF_ALT = "\u2060"
private const val FILE_ICON_ACTIVE_ID = "orbit_file_icon_active"
private const val FILE_ICON_MUTED_ID = "orbit_file_icon_muted"
private const val LINK_GAP_ID = "orbit_link_gap"

/** A zero-width space, so a line may still end where the gap stands. */
private const val LINK_GAP_ALT = "\u200B"
private val ENDS_IN_WORD = Regex("[\\p{L}\\p{N}]\\z")
private val STARTS_WITH_WORD = Regex("\\A[\\p{L}\\p{N}]")
private val SOURCE_LINE_SUFFIX = Regex(":\\d+(?::\\d+)?(?:-\\d+(?::\\d+)?)?$")

private val ORBIT_REFERENCE_KINDS = mapOf(
    "session" to R.drawable.ic_chat,
    "task" to R.drawable.ic_square_check,
    "project" to R.drawable.ic_project,
    "list" to R.drawable.ic_contents,
    "workspace" to R.drawable.ic_folder,
    "machine" to R.drawable.ic_runner,
)

/** Reference kind for an inline `orbit-<kind>:<id>` link (web `ORBIT_REFERENCE_RE` parity), or null for any other URL. */
internal fun orbitReferenceKind(dest: String): String? {
    val trimmed = dest.trim()
    if (!trimmed.startsWith("orbit-")) return null
    val colon = trimmed.indexOf(':')
    if (colon <= "orbit-".length) return null
    val kind = trimmed.substring("orbit-".length, colon).lowercase()
    return kind.takeIf { it in ORBIT_REFERENCE_KINDS }
}

/** Drawable resource for an Orbit reference kind (web `REFERENCE_KIND_ICONS` parity). */
internal fun orbitReferenceIconRes(kind: String): Int? = ORBIT_REFERENCE_KINDS[kind.lowercase()]

/** Inline icon placeholders for Orbit references in [Text] (blue text after its kind's icon, no pill), and the room beside them. */
@Composable
internal fun orbitReferenceInlineContent(tint: Color = MaterialTheme.colorScheme.primary): Map<String, InlineTextContent> =
    remember(tint) {
        ORBIT_REFERENCE_KINDS.map { (kind, iconRes) ->
            "$ORBIT_REF_INLINE_PREFIX$kind" to InlineTextContent(
                Placeholder(
                    width = 1.12.em,
                    height = 0.87.em,
                    placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
                )
            ) {
                Box(Modifier.fillMaxSize().padding(end = 3.dp), contentAlignment = Alignment.CenterStart) {
                    Icon(
                        painter = painterResource(iconRes),
                        contentDescription = null,
                        tint = tint,
                        modifier = Modifier.fillMaxHeight(),
                    )
                }
            }
        }.toMap() +
            // The room beside an icon link (web `margin: 0 0.2em`).
            (LINK_GAP_ID to InlineTextContent(Placeholder(0.2.em, 0.1.em, PlaceholderVerticalAlign.TextCenter)) {})
    }

internal fun isSourceFileLink(dest: String): Boolean {
    if (dest.startsWith("orbit-attachment:") || dest.startsWith("file://", ignoreCase = true)) return true
    if (dest.contains("://") || dest.startsWith("orbit-") || dest.startsWith("mailto:")) return false
    val leaf = SOURCE_LINE_SUFFIX.replace(dest.substringBefore('#').substringBefore('?'), "").substringAfterLast('/')
    val ext = leaf.substringAfterLast('.', "").lowercase()
    return ext.isNotEmpty() && ext.length <= 8 && ext.all { it.isLetterOrDigit() }
}

/**
 * Text wrapper that draws baseline-anchored rounded bordered chips behind inline `code` spans
 * (`ChipLayoutManager` parity on iOS / `ProseChips` on macOS) and inline paperclip icons for
 * pill-free file references without altering selection, copy, or test semantics.
 */
@Composable
internal fun ChippedText(
    text: AnnotatedString,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    style: TextStyle = LocalTextStyle.current,
    maxLines: Int = Int.MAX_VALUE,
) {
    val orbitColors = LocalOrbitColors.current
    val linkColor = MaterialTheme.colorScheme.primary
    val mutedIconColor = MaterialTheme.colorScheme.onSurfaceVariant
    var layout by remember(text) { mutableStateOf<TextLayoutResult?>(null) }
    val hasChips = remember(text) {
        text.getStringAnnotations(CODE_CHIP_TAG, 0, text.length).isNotEmpty()
    }
    val refInlineContent = orbitReferenceInlineContent(linkColor)
    val inlineContent = remember(refInlineContent, linkColor, mutedIconColor) {
        refInlineContent + mapOf(
            FILE_ICON_ACTIVE_ID to InlineTextContent(
                Placeholder(
                    width = 0.92.em,
                    height = 0.92.em,
                    placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
                ),
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_paperclip),
                    contentDescription = null,
                    modifier = Modifier.fillMaxSize(),
                    tint = linkColor,
                )
            },
            FILE_ICON_MUTED_ID to InlineTextContent(
                Placeholder(
                    width = 0.92.em,
                    height = 0.92.em,
                    placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
                ),
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_paperclip),
                    contentDescription = null,
                    modifier = Modifier.fillMaxSize(),
                    tint = mutedIconColor,
                )
            },
        )
    }
    val chipModifier = if (!hasChips) modifier else modifier.drawBehind {
        val l = layout ?: return@drawBehind
        val fontSp = if (style.fontSize.isSp) style.fontSize else 16.sp
        val chipFontPx = fontSp.toPx() * 0.88f
        val strokePx = 0.75.dp.toPx()
        val vPad = 1.5.dp.toPx()
        val lineInset = 1.dp.toPx()

        fun drawSpans(
            tag: String,
            radiusPx: Float,
            hPadPx: Float,
            primaryFill: Color,
            primaryBorder: Color,
            mutedFill: Color,
            mutedBorder: Color,
        ) {
            val annotations = text.getStringAnnotations(tag, 0, text.length)
            for (ann in annotations) {
                val start = ann.start.coerceIn(0, text.length)
                val end = ann.end.coerceIn(start, text.length)
                if (start >= end || l.lineCount <= 0) continue
                val muted = ann.item == "muted"
                val fill = if (muted) mutedFill else primaryFill
                val border = if (muted) mutedBorder else primaryBorder
                val firstLine = l.getLineForOffset(start)
                val lastLine = minOf(l.getLineForOffset(end - 1), l.lineCount - 1)
                for (line in firstLine..lastLine) {
                    val segStart = maxOf(start, l.getLineStart(line))
                    val segEnd = minOf(end, l.getLineEnd(line, visibleEnd = true))
                    if (segStart >= segEnd) continue
                    val startBox = l.getBoundingBox(segStart)
                    val endBox = l.getBoundingBox(segEnd - 1)
                    val left = (minOf(startBox.left, endBox.left) - hPadPx).coerceAtLeast(0f)
                    val right = (maxOf(startBox.right, endBox.right) + hPadPx).coerceAtMost(size.width)
                    if (right <= left) continue
                    val baseline = l.getLineBaseline(line)
                    val lineTop = l.getLineTop(line) + lineInset
                    val lineBottom = l.getLineBottom(line) - lineInset
                    val top = (baseline - chipFontPx * 0.92f - vPad).coerceAtLeast(lineTop)
                    val bottom = (baseline + chipFontPx * 0.24f + vPad)
                        .coerceAtMost(lineBottom)
                        .coerceAtLeast(top + 8.dp.toPx())
                    val half = strokePx / 2f
                    val topLeft = Offset(left + half, top + half)
                    val chipSize = Size((right - left - strokePx).coerceAtLeast(1f), (bottom - top - strokePx).coerceAtLeast(1f))
                    val corner = CornerRadius(radiusPx, radiusPx)
                    drawRoundRect(color = fill, topLeft = topLeft, size = chipSize, cornerRadius = corner)
                    drawRoundRect(color = border, topLeft = topLeft, size = chipSize, cornerRadius = corner, style = Stroke(strokePx))
                }
            }
        }

        drawSpans(
            tag = CODE_CHIP_TAG,
            radiusPx = 4.dp.toPx(),
            hPadPx = 2.dp.toPx(),
            primaryFill = orbitColors.codeChipBg,
            primaryBorder = orbitColors.codeChipBorder,
            mutedFill = orbitColors.bilingualCodeBg,
            mutedBorder = orbitColors.bilingualCodeBorder,
        )
    }
    Text(
        text = text,
        modifier = chipModifier,
        color = color,
        style = style,
        maxLines = maxLines,
        inlineContent = inlineContent,
        onTextLayout = { layout = it },
    )
}

/**
 * Whether a link drawn as an icon and a name (an Orbit reference, an inline file) needs room before and after it: only where it
 * touches a letter, digit or ideograph (web `rehypeReferenceGaps`). Chinese prose has no spaces, so the link runs into the words
 * on either side; beside a space or punctuation the gap is already there, and adding one would double it.
 */
internal fun linkGaps(link: Link): Pair<Boolean, Boolean> =
    (link.previous?.let { ENDS_IN_WORD.containsMatchIn(plain(it)) } == true) to
        (link.next?.let { STARTS_WITH_WORD.containsMatchIn(plain(it)) } == true)

@Composable
private fun inlineNodes(nodes: List<Node>, open: (String) -> Unit, bilingual: Boolean = false): AnnotatedString {
    val color = MaterialTheme.colorScheme.primary
    val mutedColor = MaterialTheme.colorScheme.onSurfaceVariant
    val orbitColors = LocalOrbitColors.current
    val strongWeight = if (bilingual) FontWeight.Medium else FontWeight.SemiBold
    val resources = LocalReaderResources.current
    val findHighlight = LocalFindHighlight.current
    val base = remember(nodes, color, mutedColor, orbitColors, strongWeight, bilingual, open, resources) { buildAnnotatedString {
        fun spaced(link: Link, content: () -> Unit) {
            val (before, after) = linkGaps(link)
            if (before) appendInlineContent(LINK_GAP_ID, LINK_GAP_ALT)
            content()
            if (after) appendInlineContent(LINK_GAP_ID, LINK_GAP_ALT)
        }
        fun appendNode(n: Node) {
            fun children() { n.children().forEach { appendNode(it) } }
            when (n) {
                is MarkdownLiteral -> append(n.literal)
                is SoftLineBreak, is HardLineBreak -> append("\n")
                is StrongEmphasis -> withStyle(SpanStyle(fontWeight = strongWeight)) { children() }
                is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { children() }
                is Strikethrough -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { children() }
                is Code -> {
                    pushStringAnnotation(CODE_CHIP_TAG, if (bilingual) "muted" else "primary")
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 0.88.em)) { append(n.literal) }
                    pop()
                }
                is Link -> {
                    val dest = n.destination
                    // An `orbit-settings:` link naming no Settings row reads as its words (web `ReferenceLink`).
                    val settingsKey = dest.takeIf { it.startsWith("orbit-settings:") }?.removePrefix("orbit-settings:")
                    if (settingsKey != null && SettingsFromConversation.place(settingsKey) == null) children()
                    // The Orbit Assistant's `[n](cite:n)`: a small tinted number, the web's `.help-ask-cite`.
                    else if (AssistantLogic.citation(dest) != null) withLink(LinkAnnotation.Clickable(dest,
                        TextLinkStyles(SpanStyle(color = color, background = color.copy(alpha = 0.12f), fontSize = 0.75.em))) { open(dest) }) {
                        append("\u00A0"); children(); append("\u00A0")
                    }
                    else {
                        val linkName = if (dest.startsWith("orbit-attachment:")) n.title?.ifEmpty { null } ?: plain(n).trim().ifEmpty { null } else null
                        val click: () -> Unit = {
                            if (linkName != null) resources?.rememberFileMetadata(dest, linkName)
                            open(dest)
                        }
                        val refKind = orbitReferenceKind(dest)
                        when {
                            bilingual && isSourceFileLink(dest) ->
                                withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { children() }
                            !bilingual && isSourceFileLink(dest) -> spaced(n) {
                                val reachable = resourceRequest(dest, resources?.sessionId, resources?.guestSessionId) != null
                                if (reachable) {
                                    withLink(LinkAnnotation.Clickable(dest,
                                        TextLinkStyles(SpanStyle(color = color))) { click() }) {
                                        appendInlineContent(FILE_ICON_ACTIVE_ID, "\u2060")
                                        append("\u202F")
                                        children()
                                    }
                                } else {
                                    withStyle(SpanStyle(color = mutedColor)) {
                                        appendInlineContent(FILE_ICON_MUTED_ID, "\u2060")
                                        append("\u202F")
                                        children()
                                    }
                                }
                            }
                            refKind != null -> spaced(n) {
                                // An inline Orbit reference reads as the composer's chip does: its kind's icon,
                                // then the title in the link colour, with no pill or underline (web `.md-reference` parity).
                                withLink(LinkAnnotation.Clickable(dest, TextLinkStyles(SpanStyle(color = color))) { click() }) {
                                    appendInlineContent("$ORBIT_REF_INLINE_PREFIX$refKind", ORBIT_REF_ALT)
                                    children()
                                }
                            }
                            else -> withLink(LinkAnnotation.Clickable(dest,
                                TextLinkStyles(SpanStyle(color = color, textDecoration = TextDecoration.Underline))) { click() }) { children() }
                        }
                    }
                }
                is Image -> append(plain(n))
                is HtmlInline -> append(n.literal)
                is TaskListItemMarker -> append(if (n.isChecked) "☑ " else "☐ ")
                else -> children()
            }
        }
        nodes.forEach { appendNode(it) }
    } }
    return remember(base, findHighlight) { applyFindHighlight(base, findHighlight) }
}

private val inlineOnlyParser: Parser = Parser.builder()
    .enabledBlockTypes(emptySet())
    .extensions(listOf(StrikethroughExtension.create(), AutolinkExtension.create()))
    .build()

/** A Markdown source as one styled text — each block's inline content, a blank line between — for a preview that is cut by lines and
 * ends in an ellipsis, which a column of blocks cannot do. */
@Composable
internal fun markdownInline(source: String, open: (String) -> Unit = {}): AnnotatedString {
    val nodes = remember(source) { markdownParser.parse(mendCjkMarkdown(source)).children() }
    val parts = nodes.map { inlineNodes(listOf(it), open) }
    return remember(parts) { buildAnnotatedString { parts.forEachIndexed { i, part -> if (i > 0) append("\n\n"); append(part) } } }
}

/** Inline-only Markdown (code spans, emphasis, strikethrough, links) with line breaks kept (iOS `BilingualEnglishView.inline`). */
@Composable
internal fun markdownInlineOnly(source: String, open: (String) -> Unit = {}, bilingual: Boolean = false): AnnotatedString {
    val nodes = remember(source) { inlineOnlyParser.parse(mendCjkMarkdown(source)).children() }
    val parts = nodes.map { inlineNodes(listOf(it), open, bilingual = bilingual) }
    return remember(parts) { buildAnnotatedString { parts.forEachIndexed { i, part -> if (i > 0) append("\n\n"); append(part) } } }
}

/**
 * A reply still being written, in the parts it is drawn in; together they are the source exactly.
 *
 * [open] is a code fence or a table still being written, drawn as the block it already is: drawn as prose until it completed, the
 * whole block changed font and height at once and the transcript jumped. [undecided] is not drawn: what looks like a table's first
 * line, while the `|---|` line that decides it is on its way, or the bar a table's next row starts with (iOS `StreamingMarkdownParts`).
 */
internal data class StreamingParts(val stable: String, val tail: String, val open: String, val undecided: String = "")

/**
 * Completed blocks stay parsed while only the unfinished one changes at stream cadence. A block completes at a blank line, a code
 * fence at its closing line (iOS `splitStreamingMarkdown`).
 */
internal fun streamingSplit(source: String): StreamingParts {
    var cut = 0; var offset = 0; var fence: Char? = null; var fenceLength = 0; var fenceStart = 0; var fenceIndent = 0
    var header: Int? = null // a line that may be a table's first, or its next row's bar
    var table: Int? = null // the first line of the table being written
    while (offset < source.length) {
        val end = source.indexOf('\n', offset)
        val ended = end >= 0
        val line = source.substring(offset, if (ended) end else source.length)
        val next = if (ended) end + 1 else source.length
        val trimmed = line.trimStart()
        val marker = trimmed.firstOrNull()
        val length = if (marker == '`' || marker == '~') trimmed.takeWhile { it == marker }.length else 0
        if (fence != null) {
            if (fence == marker && length >= fenceLength && trimmed.drop(length).isBlank()) { fence = null; cut = next }
        // Backticks followed by another backtick on the line are inline code, not a fence.
        } else if (length >= 3 && !(marker == '`' && '`' in trimmed.drop(length))) {
            if (table != null) cut = offset // a fence ends the table above it
            header = null; table = null
            fence = marker; fenceLength = length; fenceStart = offset
            fenceIndent = line.takeWhile { it.isWhitespace() }.sumOf { c -> if (c == '\t') 4 else 1 }
        } else if (line.isBlank() && (ended || header == null)) {
            cut = next
            header = null; table = null
        } else if (table == null) {
            if (header != null && isTableDelimiter(line, ended)) { if (ended) { table = header; header = null } }
            else header = offset.takeIf { isTableRow(line) }
        } else if (!ended && line.all { it in "| \t" }) header = offset
        offset = next
    }
    // Four columns in (a fence in a nested list item), the fence read on its own is an indented code block with its marks showing:
    // it stays plain until it closes.
    val undecided = header ?: source.length
    val open = if (fence != null && fenceIndent < 4) fenceStart else table ?: undecided
    return StreamingParts(source.substring(0, cut), source.substring(cut, open), source.substring(open, undecided), source.substring(undecided))
}

/** A line written as a table's row, with its leading bar. A table written without them completes like any other block: its first
 * line reads as prose. */
private fun isTableRow(line: String) = line.takeWhile { it == ' ' }.length < 4 && line.trimStart(' ').startsWith('|')

/** The line under a table's first (`|---|:-:|`), or, while it is still being written, the start of one. */
private fun isTableDelimiter(line: String, ended: Boolean) = line.all { it in "|:- \t\r" } && (!ended || '-' in line)

@Composable
fun StreamingText(source: String, open: (String) -> Unit, bodyStyle: TextStyle = MaterialTheme.typography.bodyLarge) {
    val parts = remember(source) { streamingSplit(source) }
    // The gap finished blocks have (`MarkdownText`), so a block does not jump when it ends.
    val gap = when {
        parts.stable.isEmpty() -> 0.dp
        HEADING_LINE.containsMatchIn(parts.stable.trimEnd().substringAfterLast('\n')) -> 6.dp
        else -> 10.dp
    }
    Column {
        if (parts.stable.isNotEmpty()) MarkdownText(parts.stable, open = open, bodyStyle = bodyStyle)
        // The newline before a fence or a table ends the paragraph; drawn, it would be an empty line.
        if (parts.tail.isNotEmpty()) SelectionContainer(Modifier.padding(top = gap)) {
            Text(if (parts.open.isEmpty() && parts.undecided.isEmpty()) parts.tail else parts.tail.removeSuffix("\n"), style = bodyStyle)
        }
        if (parts.open.isNotEmpty()) MarkdownText(parts.open, Modifier.padding(top = if (parts.tail.isEmpty()) gap else 10.dp),
            open = open, bodyStyle = bodyStyle)
    }
}

private val HEADING_LINE = Regex("^ {0,3}#{1,6}(\\s|$)")

@Composable
fun CodeText(source: String, language: String = "", preview: Boolean = true) {
    val l10n = LocalOrbitL10n.current
    var full by rememberSaveable { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val lines = remember(source) { source.lines() }
    val clipped = preview && (lines.size > 24 || source.length > 4_000)
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(10.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(language.ifBlank { l10n.t(Common.shareTextItem) }, style = MaterialTheme.typography.labelMedium)
            TextButton(onClick = { if (source.length > COPY_TEXT_LIMIT) full = true else clipboard.setText(AnnotatedString(source)) }) {
                Text(l10n.t(if (source.length > COPY_TEXT_LIMIT) Sessions.markdownOutputSave else Sessions.ownerRequestStepCopy))
            }
        }
        SelectionContainer {
            Text(codeSpans(if (clipped) lines.take(24).joinToString("\n").take(4_000) else source, language),
                Modifier.horizontalScroll(rememberScrollState()), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium, softWrap = false)
        }
        if (clipped) TextButton(onClick = { full = true }) { Text(if (lines.size == 1) l10n.t(Sessions.transcriptOutputViewFull)
            else l10n.t(Sessions.transcriptOutputViewAll, mapOf("count" to "${lines.size}"))) }
    }
    if (full) LongTextDialog(source, language) { full = false }
}

@Composable
private fun codeSpans(source: String, language: String): AnnotatedString {
    val added = io.orbitd.android.ui.LocalOrbitColors.current.success
    val removed = MaterialTheme.colorScheme.error
    val keyword = MaterialTheme.colorScheme.primary
    val findHighlight = LocalFindHighlight.current
    val base = remember(source, language, added, removed, keyword) { buildAnnotatedString {
        if (language in setOf("diff", "patch")) source.splitToSequence('\n').forEachIndexed { i, line ->
            if (i > 0) append("\n")
            withStyle(SpanStyle(color = when { line.startsWith('+') -> added; line.startsWith('-') -> removed; line.startsWith("@@") -> keyword; else -> Color.Unspecified })) { append(line) }
        } else {
            append(source)
            if (language.isNotBlank()) Regex("\\b(fun|val|var|class|const|let|function|return|if|else|import|from|def|public|private|true|false|null|SELECT|FROM|WHERE)\\b").findAll(source)
                .forEach { addStyle(SpanStyle(color = keyword, fontWeight = FontWeight.SemiBold), it.range.first, it.range.last + 1) }
        }
    } }
    return remember(base, findHighlight) { applyFindHighlight(base, findHighlight) }
}

@Composable
fun LongTextDialog(source: String, language: String = "", close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var saveError by remember { mutableStateOf(false) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        if (uri != null) scope.launch {
            saveError = false
            try { withContext(Dispatchers.IO) { context.contentResolver.openOutputStream(uri)?.use { it.write(source.toByteArray()) } ?: error("Unavailable destination") } }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { saveError = true }
        }
    }
    val chunks = remember(source) { outputChunks(source) }
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
            Column(Modifier.padding(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton(onClick = close) { Text(l10n.t(Sessions.markdownOutputClose)) }
                    if (source.length <= COPY_TEXT_LIMIT) TextButton(onClick = { clipboard.setText(AnnotatedString(source)) }) { Text(l10n.t(Sessions.transcriptCopyAll)) }
                    TextButton(onClick = { save.launch("orbit-output.txt") }) { Text(l10n.t(Sessions.markdownOutputSave)) }
                }
                if (source.length > COPY_TEXT_LIMIT) Text(l10n.t(Sessions.markdownOutputSelect), style = MaterialTheme.typography.bodySmall)
                if (saveError) Text(l10n.t(Sessions.markdownOutputSaveFailed))
                SelectionContainer { LazyColumn(Modifier.fillMaxSize().testTag("long-output")) {
                    itemsIndexed(chunks, key = { index, _ -> index }) { _, chunk ->
                        Text(codeSpans(chunk, language), Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 2.dp),
                            fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium, softWrap = false)
                    }
                } }
            }
        }
    }
}

/** Bound paragraph width even for a 512 KiB single line. Continuations only affect display;
 * Copy all and Save text always use the original source. Do not split a surrogate pair. */
internal fun outputChunks(source: String): List<String> = source.lines().flatMap { line ->
    if (line.length <= 2_048) listOf(line) else buildList {
        var start = 0
        while (start < line.length) {
            var end = minOf(start + 2_048, line.length)
            if (end < line.length && line[end - 1].isHighSurrogate()) end--
            add(line.substring(start, end)); start = end
        }
    }
}.chunked(32).map { it.joinToString("\n") }
