package io.orbitd.android.attachments

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.rememberScrollableState
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.annotation.SuppressLint
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.ui.viewinterop.AndroidView
import io.orbitd.android.R
import io.orbitd.android.core.attachments.MonospaceLineIndex
import io.orbitd.android.core.attachments.ScrubRailGeometry
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.MarkdownText
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.ceil
import kotlin.math.roundToInt
import java.text.NumberFormat

/** Width of the trailing scrub rail and right text inset that keeps output clear of it (iOS `outputRailWidth`). */
private val OUTPUT_RAIL_WIDTH = 24.dp

/**
 * iOS `MonospaceOutputViewer` body (`MonospaceOutputViewer.swift`):
 * - Subheader with live line count (`"107 lines"` / `"Line 42 of 107"`), optional Markdown Preview/Source
 *   segmented control, `Wrap` capsule pill, and `Find` magnifying-glass capsule pill.
 * - Optional collapsible in-file Find bar with match counter and prev/next jumping.
 * - Rendered Markdown preview (when Markdown & Preview selected), or a monospace viewport with a pinned
 *   left line-number gutter, unwrapped horizontal panning with right-edge overflow fade, trailing scrub rail
 *   with floating `Line N / M` HUD, and transient circular jump-to-end / jump-to-top puck.
 */
@Composable
internal fun MonospaceFileViewerBody(
    preview: TextFilePreview,
    open: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val l10n = LocalOrbitL10n.current
    val lineIndex = remember(preview.text) { MonospaceLineIndex(preview.text) }
    var showingSource by rememberSaveable(preview) { mutableStateOf(false) }
    var wrapLines by rememberSaveable(preview) { mutableStateOf(false) }
    var findOpen by rememberSaveable(preview) { mutableStateOf(false) }
    var findQuery by rememberSaveable(preview) { mutableStateOf("") }
    var activeMatchIdx by remember(preview, findQuery) { mutableIntStateOf(0) }

    val hasRenderedPreview = preview.isMarkdown || preview.isHtml
    val showingTextSource = !hasRenderedPreview || showingSource
    val matches = remember(lineIndex, findOpen, findQuery) {
        if (findOpen && findQuery.isNotEmpty()) lineIndex.findMatches(findQuery) else emptyList()
    }
    if (matches.isNotEmpty() && activeMatchIdx !in matches.indices) {
        activeMatchIdx = 0
    }
    val matchesByLine = remember(matches) {
        if (matches.isEmpty()) emptyMap()
        else matches.withIndex().groupBy { it.value.lineIndex }
    }

    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()

    var isScrubbing by remember { mutableStateOf(false) }
    var scrubProgress by remember { mutableDoubleStateOf(0.0) }
    var scrubLine by remember { mutableIntStateOf(1) }
    var showsJumpPuck by remember { mutableStateOf(false) }

    val scrollMetrics by remember(lineIndex, listState) {
        derivedStateOf { computeScrollMetrics(lineIndex, listState) }
    }

    val effectiveProgress = if (isScrubbing) scrubProgress else scrollMetrics.progress
    val effectiveLine = if (isScrubbing) scrubLine else scrollMetrics.activeLine
    val isScrolledOrScrubbing = isScrubbing || scrollMetrics.isScrolled

    // Show the transient jump puck while scrolling or scrubbing; auto-hide 1.8 s after settling.
    LaunchedEffect(listState.isScrollInProgress, isScrubbing, scrollMetrics.canScrollVertically) {
        if (!scrollMetrics.canScrollVertically) {
            showsJumpPuck = false
        } else if (listState.isScrollInProgress || isScrubbing) {
            showsJumpPuck = true
        } else if (showsJumpPuck) {
            delay(1_800L)
            if (!listState.isScrollInProgress && !isScrubbing) {
                showsJumpPuck = false
            }
        }
    }

    // Jump to the active find match whenever the query or active match changes.
    LaunchedEffect(matches, activeMatchIdx, showingTextSource) {
        if (showingTextSource && matches.isNotEmpty()) {
            val target = matches[activeMatchIdx.coerceIn(0, matches.lastIndex)]
            listState.scrollToItem((target.lineIndex - 2).coerceAtLeast(0))
        }
    }

    val lineLabel = if (showingTextSource) {
        headerLabel(
            lineCount = lineIndex.lineCount,
            activeLine = effectiveLine.takeIf { isScrolledOrScrubbing },
            l10n = l10n,
        )
    } else {
        headerLabel(lineCount = lineIndex.lineCount, activeLine = null, l10n = l10n)
    }

    Column(modifier.fillMaxSize()) {
        MonospaceSubheader(
            lineLabel = lineLabel,
            isMarkdown = hasRenderedPreview,
            showingSource = showingSource,
            onShowingSourceChange = { showingSource = it },
            showingTextSource = showingTextSource,
            wrapLines = wrapLines,
            onToggleWrap = { wrapLines = !wrapLines },
            findOpen = findOpen,
            onToggleFind = {
                findOpen = !findOpen
                if (!findOpen) findQuery = ""
            },
        )
        if (showingTextSource && findOpen) {
            MonospaceFindBar(
                query = findQuery,
                onQueryChange = { findQuery = it },
                matchCount = matches.size,
                activeMatchIndex = activeMatchIdx,
                onPrevious = {
                    if (matches.isNotEmpty()) {
                        activeMatchIdx = if (activeMatchIdx <= 0) matches.lastIndex else activeMatchIdx - 1
                    }
                },
                onNext = {
                    if (matches.isNotEmpty()) {
                        activeMatchIdx = if (activeMatchIdx >= matches.lastIndex) 0 else activeMatchIdx + 1
                    }
                },
                onClose = {
                    findOpen = false
                    findQuery = ""
                },
            )
        }
        HorizontalDivider(
            thickness = 0.5.dp,
            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
        )
        if (preview.isHtml && !showingSource) {
            HtmlFileWebPreview(
                html = preview.text,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .testTag("attachment-html"),
            )
        } else if (preview.isMarkdown && !showingSource) {
            Column(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .navigationBarsPadding()
                    .padding(horizontal = 20.dp, vertical = 16.dp)
                    .testTag("attachment-markdown"),
            ) {
                MarkdownText(preview.text, open = open)
            }
        } else {
            MonospaceTextViewport(
                lineIndex = lineIndex,
                wrapLines = wrapLines,
                listState = listState,
                matchesByLine = matchesByLine,
                activeMatchIdx = activeMatchIdx,
                canScrollVertically = scrollMetrics.canScrollVertically,
                visibleLineSpan = scrollMetrics.visibleLineSpan,
                progress = effectiveProgress,
                activeLine = effectiveLine,
                isScrubbing = isScrubbing,
                showsJumpPuck = showsJumpPuck,
                onScrubBegin = { target ->
                    isScrubbing = true
                    showsJumpPuck = true
                    scrubProgress = target
                    scrubLine = lineIndex.lineNumber(forProgress = target)
                    val topLine = lineIndex.targetTopLine(forProgress = target, visibleLineSpan = scrollMetrics.visibleLineSpan)
                    scope.launch { listState.scrollToItem((topLine - 1).coerceAtLeast(0)) }
                },
                onScrubChange = { target ->
                    scrubProgress = target
                    scrubLine = lineIndex.lineNumber(forProgress = target)
                    val topLine = lineIndex.targetTopLine(forProgress = target, visibleLineSpan = scrollMetrics.visibleLineSpan)
                    scope.launch { listState.scrollToItem((topLine - 1).coerceAtLeast(0)) }
                },
                onScrubEnd = { target ->
                    scrubProgress = target
                    scrubLine = lineIndex.lineNumber(forProgress = target)
                    scope.launch {
                        when {
                            target <= 0.001 -> listState.scrollToItem(0)
                            target >= 0.999 && lineIndex.lineCount > 0 -> listState.scrollToItem(lineIndex.lineCount - 1)
                            else -> {
                                val topLine = lineIndex.targetTopLine(forProgress = target, visibleLineSpan = scrollMetrics.visibleLineSpan)
                                listState.scrollToItem((topLine - 1).coerceAtLeast(0))
                            }
                        }
                    }
                    isScrubbing = false
                },
                onJumpToTop = {
                    scope.launch { listState.animateScrollToItem(0) }
                },
                onJumpToEnd = {
                    if (lineIndex.lineCount > 0) {
                        scope.launch { listState.animateScrollToItem(lineIndex.lineCount - 1) }
                    }
                },
                modifier = Modifier.weight(1f).fillMaxWidth(),
            )
        }
    }
}

private data class ScrollMetrics(
    val canScrollVertically: Boolean,
    val progress: Double,
    val activeLine: Int,
    val isScrolled: Boolean,
    val visibleLineSpan: Int,
)

private fun computeScrollMetrics(index: MonospaceLineIndex, listState: LazyListState): ScrollMetrics {
    if (index.isEmpty) {
        return ScrollMetrics(
            canScrollVertically = false,
            progress = 0.0,
            activeLine = 1,
            isScrolled = false,
            visibleLineSpan = 1,
        )
    }
    val layout = listState.layoutInfo
    val visible = layout.visibleItemsInfo
    val topLine = (visible.firstOrNull()?.index ?: listState.firstVisibleItemIndex) + 1
    val bottomLine = (visible.lastOrNull()?.index ?: (topLine - 1)) + 1
    val visibleSpan = maxOf(1, bottomLine - topLine + 1)
    val canScroll = listState.canScrollForward || listState.canScrollBackward
    val atTop = !listState.canScrollBackward
    val atBottom = canScroll && !listState.canScrollForward
    val progress = if (!canScroll) {
        0.0
    } else {
        index.progress(topVisibleLine = topLine, bottomVisibleLine = bottomLine, atTop = atTop, atBottom = atBottom)
            ?: if (atBottom) 1.0 else 0.0
    }
    val activeLine = if (atBottom) index.lineCount else topLine.coerceIn(1, index.lineCount)
    return ScrollMetrics(
        canScrollVertically = canScroll,
        progress = progress,
        activeLine = activeLine,
        isScrolled = canScroll && !atTop,
        visibleLineSpan = visibleSpan,
    )
}

@Composable
private fun MonospaceSubheader(
    lineLabel: String,
    isMarkdown: Boolean,
    showingSource: Boolean,
    onShowingSourceChange: (Boolean) -> Unit,
    showingTextSource: Boolean,
    wrapLines: Boolean,
    onToggleWrap: () -> Unit,
    findOpen: Boolean,
    onToggleFind: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            lineLabel,
            Modifier
                .weight(1f)
                .testTag("attachment-line-count"),
            style = MaterialTheme.typography.labelMedium.copy(
                fontSize = 12.sp,
                fontWeight = FontWeight.Normal,
                fontFeatureSettings = "tnum",
            ),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (isMarkdown) {
            SegmentedMarkdownToggle(
                showingSource = showingSource,
                onShowingSourceChange = onShowingSourceChange,
            )
        }
        if (showingTextSource) {
            WrapTogglePill(wrapLines = wrapLines, onToggle = onToggleWrap)
            FindButtonPill(active = findOpen, onToggle = onToggleFind)
        }
    }
}

/** `MonospaceLineIndex.headerLabel` in the reader's language: "Line 248 of 678" while scrolled, else "678 lines". */
internal fun headerLabel(lineCount: Int, activeLine: Int?, l10n: OrbitL10n): String {
    val fmt = NumberFormat.getIntegerInstance()
    if (activeLine != null && lineCount > 0) return l10n.t(Sessions.transcriptLineOf,
        mapOf("line" to fmt.format(activeLine.coerceIn(1, lineCount)), "total" to fmt.format(lineCount)))
    return l10n.t(Sessions.transcriptLineCount, mapOf("count" to lineCount, "total" to fmt.format(lineCount)))
}

/** `MonospaceLineIndex.scrubHUDLabel` in the reader's language: "Line 248 / 678". */
internal fun scrubHUDLabel(line: Int, lineCount: Int, l10n: OrbitL10n): String {
    val fmt = NumberFormat.getIntegerInstance()
    val total = maxOf(1, lineCount)
    return l10n.t(Sessions.transcriptLineHud, mapOf("line" to fmt.format(line.coerceIn(1, total)), "total" to fmt.format(total)))
}

/** Compact iOS-style segmented control for Markdown Preview / Source (`maxWidth = 156 dp`). */
@Composable
private fun SegmentedMarkdownToggle(
    showingSource: Boolean,
    onShowingSourceChange: (Boolean) -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val trackColor = MaterialTheme.colorScheme.onSurface.copy(alpha = if (dark) 0.14f else 0.08f)
    val thumbColor = if (dark) Color(0xFF3A3A3C) else Color.White
    Row(
        Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(trackColor)
            .padding(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        listOf(false to l10n.t(Common.preview), true to l10n.t(Sessions.transcriptFileSource)).forEach { (isSource, label) ->
            val isSelected = showingSource == isSource
            Box(
                Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .then(
                        if (isSelected) {
                            Modifier
                                .shadow(if (dark) 0.dp else 1.dp, RoundedCornerShape(6.dp))
                                .background(thumbColor)
                        } else Modifier
                    )
                    .clickable(role = Role.Tab) { onShowingSourceChange(isSource) }
                    .semantics { selected = isSelected }
                    .padding(horizontal = 10.dp, vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    fontSize = 12.sp,
                    lineHeight = 15.sp,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (isSelected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun WrapTogglePill(wrapLines: Boolean, onToggle: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val primary = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val fg = if (wrapLines) primary else muted
    val fill = if (wrapLines) primary.copy(alpha = 0.14f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
    val stroke = if (wrapLines) primary.copy(alpha = 0.38f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.15f)
    Row(
        Modifier
            .clip(CircleShape)
            .background(fill)
            .border(0.75.dp, stroke, CircleShape)
            .clickable(role = Role.Button, onClick = onToggle)
            .semantics {
                contentDescription = l10n.t(Sessions.transcriptWrapLines)
                stateDescription = l10n.t(if (wrapLines) Common.on else Common.off)
            }
            .testTag("attachment-wrap")
            .padding(horizontal = 9.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(
            painterResource(R.drawable.ic_wrap_text),
            contentDescription = null,
            modifier = Modifier.size(12.dp),
            tint = fg,
        )
        Text(
            l10n.t(Sessions.transcriptWrap),
            fontSize = 12.sp,
            lineHeight = 15.sp,
            fontWeight = if (wrapLines) FontWeight.SemiBold else FontWeight.Normal,
            color = fg,
            maxLines = 1,
        )
    }
}

@Composable
private fun FindButtonPill(active: Boolean, onToggle: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val primary = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val fg = if (active) primary else muted
    val fill = if (active) primary.copy(alpha = 0.14f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
    val stroke = if (active) primary.copy(alpha = 0.38f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.15f)
    Box(
        Modifier
            .size(width = 30.dp, height = 24.dp)
            .clip(CircleShape)
            .background(fill)
            .border(0.75.dp, stroke, CircleShape)
            .clickable(role = Role.Button, onClick = onToggle)
            .semantics {
                contentDescription = l10n.t(Sessions.transcriptFileFind)
                stateDescription = l10n.t(if (active) Common.on else Common.off)
            }
            .testTag("attachment-find"),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(R.drawable.ic_search),
            contentDescription = null,
            modifier = Modifier.size(13.dp),
            tint = fg,
        )
    }
}

@Composable
private fun MonospaceFindBar(
    query: String,
    onQueryChange: (String) -> Unit,
    matchCount: Int,
    activeMatchIndex: Int,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val onSurface = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val hasMatches = matchCount > 0
    Row(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .testTag("attachment-find-bar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            Modifier
                .weight(1f)
                .clip(RoundedCornerShape(8.dp))
                .background(MaterialTheme.colorScheme.surface)
                .border(0.75.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp))
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                painterResource(R.drawable.ic_search),
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = muted,
            )
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) {
                    Text(
                        l10n.t(Sessions.transcriptFileFind),
                        style = MaterialTheme.typography.bodySmall,
                        color = muted.copy(alpha = 0.7f),
                        maxLines = 1,
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodySmall.copy(color = onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    modifier = Modifier.fillMaxWidth().testTag("attachment-find-input"),
                )
            }
            if (query.isNotEmpty()) {
                Text(
                    if (hasMatches) "${activeMatchIndex + 1} / $matchCount" else "0 / 0",
                    Modifier.testTag("attachment-find-count"),
                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                    color = muted,
                    maxLines = 1,
                )
            }
        }
        IconButton(
            onClick = onPrevious,
            enabled = hasMatches,
            modifier = Modifier.size(32.dp).testTag("attachment-find-prev"),
        ) {
            Icon(
                painterResource(R.drawable.ic_chevron_down),
                contentDescription = l10n.t(Sessions.transcriptFindPrevious),
                modifier = Modifier.size(16.dp).rotate(180f),
                tint = if (hasMatches) onSurface else muted.copy(alpha = 0.35f),
            )
        }
        IconButton(
            onClick = onNext,
            enabled = hasMatches,
            modifier = Modifier.size(32.dp).testTag("attachment-find-next"),
        ) {
            Icon(
                painterResource(R.drawable.ic_chevron_down),
                contentDescription = l10n.t(Sessions.transcriptFindNext),
                modifier = Modifier.size(16.dp),
                tint = if (hasMatches) onSurface else muted.copy(alpha = 0.35f),
            )
        }
        IconButton(
            onClick = onClose,
            modifier = Modifier.size(32.dp).testTag("attachment-find-close"),
        ) {
            Icon(
                painterResource(R.drawable.ic_close),
                contentDescription = l10n.t(Sessions.transcriptFindClose),
                modifier = Modifier.size(16.dp),
                tint = muted,
            )
        }
    }
}

@Composable
private fun MonospaceTextViewport(
    lineIndex: MonospaceLineIndex,
    wrapLines: Boolean,
    listState: LazyListState,
    matchesByLine: Map<Int, List<IndexedValue<MonospaceLineIndex.TextMatch>>>,
    activeMatchIdx: Int,
    canScrollVertically: Boolean,
    visibleLineSpan: Int,
    progress: Double,
    activeLine: Int,
    isScrubbing: Boolean,
    showsJumpPuck: Boolean,
    onScrubBegin: (Double) -> Unit,
    onScrubChange: (Double) -> Unit,
    onScrubEnd: (Double) -> Unit,
    onJumpToTop: () -> Unit,
    onJumpToEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val textMeasurer = rememberTextMeasurer()
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f

    val codeStyle = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontSize = 12.5.sp,
        lineHeight = 18.sp,
        color = MaterialTheme.colorScheme.onSurface,
    )
    val gutterStyle = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontSize = 11.sp,
        lineHeight = 18.sp,
        fontFeatureSettings = "tnum",
        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
    )

    val gutterWidthPx = remember(lineIndex.gutterDigits, density) {
        if (lineIndex.isEmpty) 0
        else {
            val sample = "8".repeat(lineIndex.gutterDigits)
            val measured = textMeasurer.measure(sample, style = gutterStyle).size.width
            measured + with(density) { 16.dp.roundToPx() }
        }
    }
    val gutterWidthDp = with(density) { gutterWidthPx.toDp() }
    val charAdvancePx = remember(density) {
        textMeasurer.measure("M", style = codeStyle).size.width.toFloat().coerceAtLeast(1f)
    }

    var viewportSize by remember { mutableStateOf(IntSize.Zero) }
    var horizontalOffsetPx by remember(lineIndex) { mutableFloatStateOf(0f) }

    val codeLeftInsetPx = with(density) { 10.dp.toPx() }
    val railWidthPx = with(density) { OUTPUT_RAIL_WIDTH.toPx() }
    val maxCapPx = with(density) { 24_000.dp.toPx() }
    val codeViewportWidthPx = (viewportSize.width - gutterWidthPx - codeLeftInsetPx - railWidthPx).coerceAtLeast(1f)
    val naturalWidthPx = (ceil(lineIndex.maxLineColumns * charAdvancePx) + with(density) { 24.dp.toPx() })
        .coerceAtMost(maxCapPx)
    val maxHorizontalOffsetPx = if (wrapLines) 0f else (naturalWidthPx - codeViewportWidthPx).coerceAtLeast(0f)

    LaunchedEffect(wrapLines, maxHorizontalOffsetPx) {
        if (wrapLines) {
            horizontalOffsetPx = 0f
        } else if (horizontalOffsetPx > maxHorizontalOffsetPx) {
            horizontalOffsetPx = maxHorizontalOffsetPx
        }
    }

    val horizontalScrollState = rememberScrollableState { delta ->
        val old = horizontalOffsetPx
        val next = (old + delta).coerceIn(0f, maxHorizontalOffsetPx)
        horizontalOffsetPx = next
        next - old
    }

    val showsRightFade = !wrapLines && maxHorizontalOffsetPx > 4f && horizontalOffsetPx < maxHorizontalOffsetPx - 2f
    val gutterBg = if (dark) Color(0xFF1C1C1E).copy(alpha = 0.65f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
    val gutterBorder = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)
    val matchBg = if (dark) Color(0x55FFD60A) else Color(0x66FFD60A)
    val activeMatchBg = if (dark) Color(0xCCFF9F0A) else Color(0xBBFF9500)
    val activeMatchFg = if (dark) Color.Black else Color.Black

    Box(
        modifier
            .onSizeChanged { viewportSize = it }
            .clipToBounds(),
    ) {
        // Continuous gutter backdrop behind the whole height of the viewport (even past the last short line).
        if (!lineIndex.isEmpty && gutterWidthPx > 0) {
            Box(
                Modifier
                    .align(Alignment.CenterStart)
                    .width(gutterWidthDp)
                    .fillMaxHeight()
                    .background(gutterBg)
                    .drawBehind {
                        val stroke = 0.5.dp.toPx()
                        drawLine(
                            color = gutterBorder,
                            start = Offset(size.width - stroke / 2f, 0f),
                            end = Offset(size.width - stroke / 2f, size.height),
                            strokeWidth = stroke,
                        )
                    }
                    .testTag("attachment-gutter"),
            )
        }

        val bottomPadding = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + 72.dp
        val panModifier = if (!wrapLines && maxHorizontalOffsetPx > 1f) {
            Modifier.scrollable(
                state = horizontalScrollState,
                orientation = Orientation.Horizontal,
                reverseDirection = true,
            )
        } else Modifier

        SelectionContainer {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .then(panModifier)
                    .testTag("attachment-text"),
                contentPadding = PaddingValues(top = 10.dp, bottom = bottomPadding),
            ) {
                items(
                    count = lineIndex.lineCount,
                    key = { it },
                ) { index ->
                    val rawLine = lineIndex.lines[index]
                    val lineMatches = matchesByLine[index]
                    val styledLine = remember(rawLine, lineMatches, activeMatchIdx, matchBg, activeMatchBg) {
                        if (lineMatches.isNullOrEmpty()) {
                            AnnotatedString(rawLine)
                        } else {
                            buildAnnotatedString {
                                append(rawLine)
                                lineMatches.forEach { indexed ->
                                    val m = indexed.value
                                    val isActive = indexed.index == activeMatchIdx
                                    addStyle(
                                        SpanStyle(
                                            background = if (isActive) activeMatchBg else matchBg,
                                            color = if (isActive) activeMatchFg else Color.Unspecified,
                                        ),
                                        start = m.start.coerceIn(0, rawLine.length),
                                        end = m.end.coerceIn(0, rawLine.length),
                                    )
                                }
                            }
                        }
                    }

                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Top,
                    ) {
                        // Line number sits cleanly inside the gutter strip; wrapped continuation lines stay blank.
                        Text(
                            text = "${index + 1}",
                            modifier = Modifier
                                .width(gutterWidthDp)
                                .padding(end = 8.dp),
                            style = gutterStyle,
                            textAlign = TextAlign.End,
                            maxLines = 1,
                            softWrap = false,
                        )
                        if (wrapLines) {
                            Text(
                                text = styledLine,
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(start = 10.dp, end = OUTPUT_RAIL_WIDTH),
                                style = codeStyle,
                                softWrap = true,
                            )
                        } else {
                            Box(
                                Modifier
                                    .weight(1f)
                                    .padding(end = OUTPUT_RAIL_WIDTH)
                                    .clipToBounds(),
                            ) {
                                Text(
                                    text = styledLine,
                                    modifier = Modifier
                                        .wrapContentWidth(align = Alignment.Start, unbounded = true)
                                        .graphicsLayer { translationX = -horizontalOffsetPx }
                                        .padding(start = 10.dp, end = 12.dp),
                                    style = codeStyle,
                                    softWrap = false,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
        }

        // Right-edge fade when unwrapped lines extend past the viewport, parked clear of the scrub rail.
        if (showsRightFade) {
            val bg = MaterialTheme.colorScheme.background
            Box(
                Modifier
                    .align(Alignment.CenterEnd)
                    .fillMaxHeight()
                    .padding(end = OUTPUT_RAIL_WIDTH)
                    .width(22.dp)
                    .background(
                        Brush.horizontalGradient(
                            colors = listOf(bg.copy(alpha = 0f), bg.copy(alpha = 0.92f)),
                        ),
                    ),
            )
        }

        // Trailing scrub rail, floating line HUD pill while scrubbing, and transient jump-to-top/end puck.
        if (canScrollVertically) {
            ScrubRailOverlay(
                progress = progress,
                activeLine = activeLine,
                lineCount = lineIndex.lineCount,
                isScrubbing = isScrubbing,
                showsJumpPuck = showsJumpPuck,
                onScrubBegin = onScrubBegin,
                onScrubChange = onScrubChange,
                onScrubEnd = onScrubEnd,
                onJumpToTop = onJumpToTop,
                onJumpToEnd = onJumpToEnd,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

@Composable
private fun ScrubRailOverlay(
    progress: Double,
    activeLine: Int,
    lineCount: Int,
    isScrubbing: Boolean,
    showsJumpPuck: Boolean,
    onScrubBegin: (Double) -> Unit,
    onScrubChange: (Double) -> Unit,
    onScrubEnd: (Double) -> Unit,
    onJumpToTop: () -> Unit,
    onJumpToEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val l10n = LocalOrbitL10n.current
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f

    val restThumbH = 42.dp
    val activeThumbH = 54.dp
    val trackPaddingV = 8.dp
    val hudHeight = 30.dp

    val latestOnBegin by rememberUpdatedState(onScrubBegin)
    val latestOnChange by rememberUpdatedState(onScrubChange)
    val latestOnEnd by rememberUpdatedState(onScrubEnd)

    BoxWithConstraints(modifier) {
        val totalHeightPx = with(density) { maxHeight.toPx() }
        val trackPadPx = with(density) { trackPaddingV.toPx() }
        val thumbHPx = with(density) { (if (isScrubbing) activeThumbH else restThumbH).toPx() }
        val trackHeightPx = (totalHeightPx - trackPadPx * 2f).coerceAtLeast(0f)
        val rail = ScrubRailGeometry(trackHeight = trackHeightPx.toDouble(), thumbHeight = thumbHPx.toDouble())
        val thumbTopPx = trackPadPx + rail.thumbTop(forProgress = progress).toFloat()
        val hudHeightPx = with(density) { hudHeight.toPx() }
        val hudTopPx = (thumbTopPx + (thumbHPx - hudHeightPx) / 2f)
            .coerceIn(trackPadPx, (totalHeightPx - trackPadPx - hudHeightPx).coerceAtLeast(trackPadPx))

        // Interactive right-edge scrub rail strip.
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .width(OUTPUT_RAIL_WIDTH)
                .fillMaxHeight()
                .pointerInput(trackHeightPx, trackPadPx) {
                    val activePx = activeThumbH.toPx()
                    val dragRail = ScrubRailGeometry(
                        trackHeight = (size.height - trackPadPx * 2f).coerceAtLeast(0f).toDouble(),
                        thumbHeight = activePx.toDouble(),
                    )
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        down.consume()
                        var lastEdge: Int? = null
                        val startTarget = dragRail.progress(forThumbCenter = (down.position.y - trackPadPx).toDouble())
                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        latestOnBegin(startTarget)
                        var currentTarget = startTarget
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: event.changes.firstOrNull() ?: break
                            if (!change.pressed) {
                                change.consume()
                                break
                            }
                            change.consume()
                            currentTarget = dragRail.progress(forThumbCenter = (change.position.y - trackPadPx).toDouble())
                            val edge: Int? = when {
                                currentTarget <= 0.001 -> 0
                                currentTarget >= 0.999 -> 1
                                else -> null
                            }
                            if (edge != null && edge != lastEdge) {
                                lastEdge = edge
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            } else if (edge == null) {
                                lastEdge = null
                            }
                            latestOnChange(currentTarget)
                        }
                        latestOnEnd(currentTarget)
                    }
                }
                .testTag("attachment-scrub-rail"),
            contentAlignment = Alignment.TopCenter,
        ) {
            if (isScrubbing) {
                Box(
                    Modifier
                        .padding(vertical = trackPaddingV)
                        .width(6.dp)
                        .fillMaxHeight()
                        .clip(CircleShape)
                        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)),
                )
            }
            Box(
                Modifier
                    .offset { IntOffset(0, thumbTopPx.roundToInt()) }
                    .width(if (isScrubbing) 7.dp else 4.dp)
                    .height(if (isScrubbing) activeThumbH else restThumbH)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = if (isScrubbing) 0.82f else 0.28f)),
            )
        }

        // Floating line HUD pill while actively scrubbing.
        AnimatedVisibility(
            visible = isScrubbing && lineCount > 0,
            enter = fadeIn() + scaleIn(initialScale = 0.94f),
            exit = fadeOut() + scaleOut(targetScale = 0.94f),
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(end = OUTPUT_RAIL_WIDTH + 10.dp)
                .offset { IntOffset(0, hudTopPx.roundToInt()) },
        ) {
            Box(
                Modifier
                    .shadow(8.dp, CircleShape)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.92f))
                    .padding(horizontal = 12.dp, vertical = 6.dp)
                    .testTag("attachment-scrub-hud"),
            ) {
                Text(
                    scrubHUDLabel(line = activeLine, lineCount = lineCount, l10n = l10n),
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                    color = MaterialTheme.colorScheme.background,
                    maxLines = 1,
                )
            }
        }

        // Transient floating circular Jump-to-end / Jump-to-top puck.
        val nearBottom = progress >= 0.98
        AnimatedVisibility(
            visible = showsJumpPuck,
            enter = fadeIn() + scaleIn(initialScale = 0.88f),
            exit = fadeOut() + scaleOut(targetScale = 0.88f),
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .navigationBarsPadding()
                .padding(end = OUTPUT_RAIL_WIDTH + 6.dp, bottom = 16.dp),
        ) {
            val puckSurface = if (dark) Color(0xFF2C2C2E) else Color.White
            Box(
                Modifier
                    .size(40.dp)
                    .shadow(7.dp, CircleShape)
                    .clip(CircleShape)
                    .background(puckSurface)
                    .border(0.75.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), CircleShape)
                    .clickable(role = Role.Button) {
                        if (nearBottom) onJumpToTop() else onJumpToEnd()
                    }
                    .semantics { contentDescription = l10n.t(if (nearBottom) Sessions.transcriptJumpToTop else Sessions.transcriptJumpToEnd) }
                    .testTag("attachment-jump-puck"),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painterResource(if (nearBottom) R.drawable.ic_arrow_up_to_line else R.drawable.ic_arrow_down_to_line),
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                    tint = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

/**
 * Sandboxed HTML attachment viewer matching web `HtmlFrame` (`sandbox="allow-scripts"`) and iOS
 * `HTMLPreviewWebView`: inline scripts run so interactive mock boards render, while network loads,
 * file/content URIs, and external navigations are blocked.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun HtmlFileWebPreview(html: String, modifier: Modifier = Modifier) {
    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            WebView(ctx).apply {
                setBackgroundColor(android.graphics.Color.WHITE)
                settings.apply {
                    javaScriptEnabled = true
                    allowFileAccess = false
                    allowContentAccess = false
                    blockNetworkLoads = true
                    domStorageEnabled = false
                    databaseEnabled = false
                    builtInZoomControls = true
                    displayZoomControls = false
                    loadWithOverviewMode = true
                    useWideViewPort = true
                }
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val uri = request?.url?.toString()?.lowercase() ?: return true
                        return !(uri.startsWith("about:blank#") || uri.startsWith("about:#"))
                    }

                    override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                        val scheme = request?.url?.scheme?.lowercase()
                        if (scheme == "about" || scheme == "data") return null
                        return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                    }
                }
                tag = html
                loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
            }
        },
        update = { webView ->
            if (webView.tag != html) {
                webView.tag = html
                webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
            }
        },
    )
}
