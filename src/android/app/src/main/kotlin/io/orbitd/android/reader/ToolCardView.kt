package io.orbitd.android.reader

import androidx.annotation.DrawableRes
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.core.cards.ToolReceiptError
import io.orbitd.android.core.cards.ToolReceiptLinks
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.realtime.Transcript
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.LongTextDialog
import io.orbitd.android.text.LocalCreatedTasks
import io.orbitd.android.text.LocalTaskLinkCards
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.text.TaskLinkPlacement
import io.orbitd.android.text.TranscriptImage
import io.orbitd.android.text.UnifiedCreateToolCard
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Compact, iOS-parity tool call row and in-place expanded detail card (`ToolCards.swift` `ToolCardView`,
 * board `docs/mocks/android-tool-rows/01-board.png`). Folded, each call is one tappable line with a 3 dp
 * tone accent bar, tinted icon badge, monospace tool label, inline path or summary, optional meta pill, and
 * status glyph. Tapping opens the 8 dp rounded card in place with formatted input/diff and tinted OUTPUT/ERROR
 * panels.
 */
@Composable
internal fun ToolCardView(
    row: TranscriptRow,
    shown: RunEvent,
    result: RunEvent?,
    resultText: String?,
    isError: Boolean,
    model: FullEvents,
    live: Transcript?,
    open: (String) -> Unit,
    highlighted: Boolean,
    detailOnly: Boolean,
    loading: Boolean,
    error: Boolean,
    onLoadFull: () -> Unit,
    onCopy: () -> Unit,
    onOpenChildren: () -> Unit,
) {
    val event = row.event
    val l10n = LocalOrbitL10n.current
    val toolName = shown.fields.string("name") ?: shown.fields.string("toolName")
    val taskKind = toolName.takeIf { event.type == "tool_use" && it in setOf("Agent", "Task", "Workflow") }
    val activity = LocalTaskActivity.current
    val progress = if (taskKind != null) activity?.progress(event.toolId()) else null
    val taskRunning = taskKind != null && activity?.isRunning(event.toolId()) == true
    val liveOutput = live?.toolOutputs?.get(event.toolId())?.string("content")

    val display = remember(event.type, toolName, shown.fields["input"], event.toolId(), l10n) {
        if (event.type == "tool_result") {
            ToolDisplay(label = l10n.t(Sessions.transcriptToolOutput), icon = ToolIcon.WRENCH, tone = ToolTone.PLAIN)
        } else {
            ToolDisplay.describe(toolName ?: l10n.t(Sessions.approvalTool), shown.fields["input"], event.toolId().orEmpty(), l10n)
        }
    }

    val shownAgents = progress?.agents.orEmpty().mapNotNull { it.transcriptKey }.toSet()
    val nested = row.children.filter { !(it.event.type == "tool_use" && it.event.toolId() in shownAgents) }

    val receipt = !isError && resultText != null && (if (taskKind == "Workflow") BackgroundReceipt.workflow(resultText) != null
        else taskKind != null && BackgroundReceipt.agentId(resultText) != null)
    val output = (if (receipt && (progress != null || taskKind != "Workflow")) null else resultText)
        ?: (if (result == null) contentText(shown.fields["content"]) ?: shown.fields.string("result") ?: liveOutput else null)
    val images = remember(result, shown) { contentImages((result ?: shown).fields["content"]) }

    val summaryText = if (taskKind == "Workflow") {
        TaskProgressCopy.workflowTitle(shown.fields["input"], resultText, progress) ?: display.summary
    } else display.summary
    val badgeText = progress?.let(TaskProgressCopy::badge) ?: display.meta

    val hasResult = !output.isNullOrEmpty() || images.isNotEmpty() || result?.truncated == true
    val rawFallback = if (!display.hasBody && !hasResult && nested.isEmpty() && progress == null) {
        (shown.fields["input"] as? JsonObject)?.takeIf { it.isNotEmpty() }?.toString()
    } else null
    val hasDetail = display.hasBody || hasResult || nested.isNotEmpty() || progress != null || shown.truncated || rawFallback != null

    // What an Orbit create wrote, read off its receipt even while folded, so a clipped one is loaded whole.
    val createCall = event.type == "tool_use" && toolName in ToolReceiptLinks.createTools
    val created = remember(createCall, isError, resultText) {
        if (createCall && !isError) TaskLinkPlacement.created(ToolReceiptLinks.written(resultText)) else emptyList()
    }
    val unifiedCreate = !detailOnly && createCall && created.isNotEmpty() && LocalTaskLinkCards.current != null
    var manualOpen by rememberSaveable(row.key) { mutableStateOf<Boolean?>(null) }
    val defaultOpen = if (unifiedCreate && toolName == "mcp__orbit__task_create_batch") false else display.autoOpen && hasDetail
    val expanded = manualOpen ?: defaultOpen
    val isOpen = (expanded && hasDetail) || detailOnly
    LaunchedEffect(row.key, isOpen) {
        if (isOpen && (shown.truncated || result?.truncated == true)) onLoadFull()
    }
    LaunchedEffect(row.key, createCall, result?.truncated) {
        if (createCall && !isOpen && result?.truncated == true) onLoadFull()
    }
    // A clipped receipt is only read here, once loaded whole: tell the conversation, so the reply's own link to the task is not a
    // second card.
    val createdTasks = LocalCreatedTasks.current
    LaunchedEffect(created) { if (created.isNotEmpty()) createdTasks?.note(created.map { it.id }) }

    val liveLine = if (taskKind != null && !isOpen && (taskRunning || result == null)) SubagentLiveLine.of(nested, l10n) else null
    val status = when {
        isError -> ToolRowStatus.ERROR
        taskRunning -> ToolRowStatus.RUNNING
        result != null || event.type == "tool_result" -> ToolRowStatus.OK
        else -> ToolRowStatus.RUNNING
    }

    val toneColor = display.tone.color()
    val onSurface = MaterialTheme.colorScheme.onSurface
    val cardShape = RoundedCornerShape(if (isOpen && !detailOnly) 8.dp else 0.dp)
    val cardBg = when {
        highlighted -> MaterialTheme.colorScheme.secondaryContainer
        isOpen && !detailOnly -> onSurface.copy(alpha = 0.055f)
        else -> Color.Transparent
    }

    val containerModifier = if (detailOnly) {
        Modifier.fillMaxWidth().testTag(row.key)
    } else {
        Modifier
            .fillMaxWidth()
            .clip(cardShape)
            .background(cardBg)
            .then(if (isOpen) Modifier.border(1.dp, onSurface.copy(alpha = 0.12f), cardShape) else Modifier)
            .drawBehind { drawRect(toneColor, size = size.copy(width = 3.dp.toPx())) }
            .padding(start = 11.dp, end = 10.dp, top = 6.dp, bottom = 6.dp)
            .testTag(row.key)
            .semantics {
                customActions = listOf(CustomAccessibilityAction(l10n.t(Sessions.messageCopy)) { onCopy(); true })
            }
    }

    val detailBlock: @Composable ColumnScope.() -> Unit = {
        if (isError && !output.isNullOrEmpty()) {
            ToolOutputPanel(text = output, isError = true)
        }
        if (taskKind == "Workflow" && progress != null) {
            TaskProgressView(progress, row) { card ->
                TranscriptRowView(card, model, live, open, detailOnly = true)
            }
        }
        val script = ((shown.fields["input"] as? JsonObject)?.get("script") as? JsonPrimitive)?.contentOrNull
        if (taskKind == "Workflow" && script != null) {
            var scriptOpen by rememberSaveable(row.key) { mutableStateOf(false) }
            Row(
                Modifier.fillMaxWidth().heightIn(min = 32.dp)
                    .clickable(role = Role.Button) { scriptOpen = !scriptOpen },
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    painterResource(R.drawable.ic_chevron_forward),
                    null,
                    Modifier.size(11.dp).rotate(if (scriptOpen) 90f else 0f).clearAndSetSemantics {},
                    tint = MaterialTheme.colorScheme.outline,
                )
                Text(l10n.t(Sessions.transcriptWorkflowScript), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (scriptOpen) CollapsibleMono(script, viewerTitle = "Workflow script")
        } else if (display.hasBody) {
            ToolBodyView(display.body, open)
        } else if (rawFallback != null) {
            CollapsibleMono(rawFallback, viewerTitle = "Input")
        }

        if (taskKind != null && taskKind != "Workflow" && progress != null) {
            TaskProgressView(progress)
        }

        images.forEach { TranscriptImage(it, l10n.t(Sessions.transcriptResultImage)) }

        if (!isError && !output.isNullOrEmpty()) {
            ToolOutputPanel(text = output, isError = false)
        }

        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (error) {
            TextButton(onClick = onLoadFull) { Text(l10n.t(Sessions.transcriptFullOutputFailed)) }
        }

        if (nested.isNotEmpty()) {
            Text(l10n.t(Sessions.transcriptSubagentRecords, mapOf("count" to nested.size)), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            nested.take(4).forEach { child -> TranscriptRowView(child, model, live, open) }
            if (nested.size > 4) {
                Text(
                    l10n.t(Sessions.transcriptOpenSubagent),
                    Modifier.clickable(role = Role.Button, onClick = onOpenChildren).padding(vertical = 4.dp),
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                )
            }
        }
    }

    if (unifiedCreate) {
        Column(
            Modifier
                .fillMaxWidth()
                .testTag(row.key)
                .semantics {
                    customActions = listOf(CustomAccessibilityAction(l10n.t(Sessions.messageCopy)) { onCopy(); true })
                },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            UnifiedCreateToolCard(
                label = display.label,
                iconRes = display.icon.drawableRes(),
                toneColor = toneColor,
                fallbackTitle = summaryText,
                batchSummary = if (toolName == "mcp__orbit__task_create_batch") summaryText else null,
                refs = created,
                hasDetail = hasDetail,
                expanded = isOpen,
                onToggle = { manualOpen = !expanded },
                open = open,
                detailContent = if (isOpen) detailBlock else null,
            )
            ownerChatWords(row)?.let { words ->
                Column(
                    Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(6.dp))
                        .padding(10.dp).testTag("owner-chat-reply"),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(l10n.t(Sessions.lineYou), style = MaterialTheme.typography.labelMedium)
                    MarkdownText(words, open = open)
                }
            }
        }
        return
    }

    Column(containerModifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!detailOnly) {
            ToolRowHeader(
                display = display,
                summaryText = summaryText,
                badgeText = badgeText,
                status = status,
                toneColor = toneColor,
                hasDetail = hasDetail,
                expanded = isOpen,
                onToggle = { manualOpen = !expanded },
            )
            if (!isOpen) {
                if (liveLine != null) {
                    Text(
                        liveLine,
                        Modifier.padding(start = 18.dp).testTag("subagent-live-line"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontFamily = FontFamily.Monospace,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else if (taskRunning) {
                    progress?.let { TaskProgressCopy.trayLine(it, l10n) }?.let { tray ->
                        Text(
                            tray,
                            Modifier.padding(start = 18.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                } else if (liveOutput != null) {
                    Text(
                        liveOutput.takeLast(240),
                        Modifier.padding(start = 18.dp),
                        maxLines = 3,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontFamily = FontFamily.Monospace,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
            ownerChatWords(row)?.let { words ->
                Column(
                    Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(6.dp))
                        .padding(10.dp).testTag("owner-chat-reply"),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(l10n.t(Sessions.lineYou), style = MaterialTheme.typography.labelMedium)
                    MarkdownText(words, open = open)
                }
            }
        }

        if (isOpen) {
            detailBlock()
        }
    }
}

private enum class ToolRowStatus { RUNNING, OK, ERROR }

@Composable
private fun ToolRowHeader(
    display: ToolDisplay,
    summaryText: String?,
    badgeText: String?,
    status: ToolRowStatus,
    toneColor: Color,
    hasDetail: Boolean,
    expanded: Boolean,
    onToggle: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val toggleModifier = if (hasDetail) {
        Modifier
            .clickable(onClickLabel = l10n.t(if (expanded) Sessions.approvalCoordinatorHideDetails else Sessions.approvalShowDetails), role = Role.Button, onClick = onToggle)
            .semantics { stateDescription = l10n.t(if (expanded) Sessions.trayExpanded else Sessions.trayCollapsed) }
    } else Modifier

    Row(
        Modifier.fillMaxWidth().heightIn(min = 24.dp).then(toggleModifier).testTag("tool-row"),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (hasDetail) {
            Icon(
                painterResource(R.drawable.ic_chevron_forward),
                null,
                Modifier.size(11.dp).rotate(if (expanded) 90f else 0f).clearAndSetSemantics {},
                tint = MaterialTheme.colorScheme.outline,
            )
        }
        Box(
            Modifier.size(20.dp).background(toneColor.copy(alpha = 0.14f), RoundedCornerShape(5.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(display.icon.drawableRes()),
                null,
                Modifier.size(12.dp).clearAndSetSemantics {},
                tint = toneColor,
            )
        }
        Text(
            display.label,
            fontFamily = FontFamily.Monospace,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            softWrap = false,
        )
        when {
            display.path != null -> PathSummaryRow(display.path, Modifier.weight(1f, fill = false))
            !summaryText.isNullOrEmpty() -> Text(
                summaryText,
                Modifier.weight(1f, fill = false),
                fontFamily = if (display.summaryMono) FontFamily.Monospace else null,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (badgeText != null) {
            Text(
                badgeText,
                Modifier
                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f), RoundedCornerShape(4.dp))
                    .padding(horizontal = 5.dp, vertical = 1.dp),
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                softWrap = false,
            )
        }
        ToolStatusGlyph(status)
    }
}

/**
 * Two-part path summary (`base` bold + `dir` dimmed), giving the filename layout priority over the parent
 * directory so the directory shrinks/truncates first (matching iOS `ToolCardView.summary`).
 */
@Composable
private fun PathSummaryRow(path: PathParts, modifier: Modifier = Modifier) {
    if (path.dir.isEmpty()) {
        Text(
            path.base,
            modifier,
            fontFamily = FontFamily.Monospace,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        return
    }
    Layout(
        modifier = modifier,
        content = {
            Text(
                path.base,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                path.dir,
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.StartEllipsis,
            )
        },
    ) { measurables, constraints ->
        val gap = 5.dp.roundToPx()
        val maxW = constraints.maxWidth
        val basePlaceable = measurables[0].measure(Constraints(minWidth = 0, maxWidth = maxW, minHeight = 0, maxHeight = constraints.maxHeight))
        val remaining = (maxW - basePlaceable.width - gap).coerceAtLeast(0)
        val dirPlaceable = if (remaining > 0) {
            measurables[1].measure(Constraints(minWidth = 0, maxWidth = remaining, minHeight = 0, maxHeight = constraints.maxHeight))
        } else null
        val width = (basePlaceable.width + (dirPlaceable?.let { if (it.width > 0) gap + it.width else 0 } ?: 0)).coerceAtMost(maxW)
        val height = maxOf(basePlaceable.height, dirPlaceable?.height ?: 0)
        layout(width, height) {
            basePlaceable.placeRelative(0, (height - basePlaceable.height) / 2)
            if (dirPlaceable != null && dirPlaceable.width > 0) {
                dirPlaceable.placeRelative(basePlaceable.width + gap, (height - dirPlaceable.height) / 2)
            }
        }
    }
}

@Composable
private fun ToolStatusGlyph(status: ToolRowStatus) {
    val l10n = LocalOrbitL10n.current
    when (status) {
        ToolRowStatus.RUNNING -> CircularProgressIndicator(
            Modifier.size(13.dp).semantics { contentDescription = l10n.t(Sessions.displayRunning) },
            strokeWidth = 1.8.dp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        ToolRowStatus.OK -> Icon(
            painterResource(R.drawable.ic_check_circle_filled),
            contentDescription = l10n.t(Sessions.transcriptResultComplete),
            modifier = Modifier.size(14.dp),
            tint = LocalOrbitColors.current.success,
        )
        ToolRowStatus.ERROR -> Icon(
            painterResource(R.drawable.ic_x_circle_filled),
            contentDescription = l10n.t(Sessions.transcriptFailed),
            modifier = Modifier.size(14.dp),
            tint = MaterialTheme.colorScheme.error,
        )
    }
}

@Composable
private fun ToolBodyView(body: ToolBody, open: (String) -> Unit) {
    val onSurface = MaterialTheme.colorScheme.onSurface
    when (body) {
        ToolBody.None -> Unit
        is ToolBody.Command -> {
            val shape = RoundedCornerShape(6.dp)
            Box(
                Modifier.fillMaxWidth()
                    .background(onSurface.copy(alpha = 0.06f), shape)
                    .border(1.dp, onSurface.copy(alpha = 0.14f), shape)
                    .padding(8.dp),
            ) {
                CollapsibleMono(body.command, showsShellPrompt = true, viewerTitle = "Command")
            }
        }
        is ToolBody.Code -> CollapsibleMono(body.code, viewerTitle = "Tool input")
        is ToolBody.Markdown -> MarkdownText(body.text, open = open, bodyStyle = MaterialTheme.typography.bodyMedium)
        is ToolBody.Diff -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            body.hunks.forEach { hunk -> DiffHunkView(ToolDisplay.numbered(hunk)) }
        }
    }
}

@Composable
private fun ToolOutputPanel(text: String, isError: Boolean) {
    val bg = if (isError) MaterialTheme.colorScheme.error.copy(alpha = 0.10f)
        else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)
    val labelColor = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
    val receiptError = remember(text) { ToolReceiptError.parse(text) }
    val l10n = LocalOrbitL10n.current
    val heading = l10n.t(if (isError) Sessions.transcriptResultError else Sessions.transcriptResultOutput).uppercase()
    var showRawReceipt by rememberSaveable(text.hashCode(), text.length) { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth()
            .background(bg, RoundedCornerShape(6.dp))
            .padding(horizontal = 9.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (receiptError != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    heading,
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.4.sp),
                    color = labelColor,
                )
                receiptError.code?.let { code ->
                    Text(
                        code,
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            SelectionContainer {
                Text(
                    StoredWords.failureReason(receiptError.message, l10n),
                    Modifier.fillMaxWidth(),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
            Text(
                l10n.t(if (showRawReceipt) Sessions.transcriptHideRawReceipt else Sessions.transcriptShowRawReceipt),
                Modifier.clickable(role = Role.Button) { showRawReceipt = !showRawReceipt }.padding(vertical = 2.dp),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            if (showRawReceipt) {
                CollapsibleMono(text, viewerTitle = if (isError) "Error output" else "Tool output")
            }
        } else {
            Text(
                heading,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.4.sp),
                color = labelColor,
            )
            CollapsibleMono(text, viewerTitle = if (isError) "Error output" else "Tool output")
        }
    }
}

@Composable
private fun CollapsibleMono(
    text: String,
    showsShellPrompt: Boolean = false,
    viewerTitle: String = "Tool output",
) {
    val layout = remember(text) { MonospaceOutputLayout(text) }
    var inlineOpen by rememberSaveable(text.hashCode(), text.length) { mutableStateOf(false) }
    var viewerOpen by rememberSaveable(text.hashCode(), text.length, viewerTitle) { mutableStateOf(false) }
    val shown = layout.transcriptText(expanded = inlineOpen)
    val primary = MaterialTheme.colorScheme.primary
    val onSurface = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SelectionContainer {
            if (showsShellPrompt) {
                Text(
                    buildAnnotatedString {
                        withStyle(SpanStyle(color = primary, fontWeight = FontWeight.SemiBold)) { append("$ ") }
                        withStyle(SpanStyle(color = onSurface)) { append(shown) }
                    },
                    Modifier.fillMaxWidth(),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                )
            } else {
                Text(
                    shown,
                    Modifier.fillMaxWidth(),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                    color = muted,
                )
            }
        }
        if (layout.isCollapsible) {
            val label = if (layout.requiresDedicatedViewer) layout.viewerLabel(l10n) else layout.inlineToggleLabel(inlineOpen, l10n)
            Text(
                label,
                Modifier
                    .clickable(role = Role.Button) {
                        if (layout.requiresDedicatedViewer) viewerOpen = true else inlineOpen = !inlineOpen
                    }
                    .padding(vertical = 2.dp),
                color = primary,
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
            )
        }
    }
    if (viewerOpen) {
        LongTextDialog(layout.text) { viewerOpen = false }
    }
}

@Composable
private fun DiffHunkView(lines: List<NumberedDiffLine>) {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val onSurface = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val outline = MaterialTheme.colorScheme.outline
    val addFg = if (dark) Color(0xFF4ADE80) else Color(0xFF15803D)
    val addBg = if (dark) Color(0x244ADE80) else Color(0x1F22C55E)
    val delFg = if (dark) Color(0xFFF87171) else Color(0xFFB91C1C)
    val delBg = if (dark) Color(0x24F87171) else Color(0x1FEF4444)
    val gutterBg = onSurface.copy(alpha = 0.055f)
    val shape = RoundedCornerShape(6.dp)
    val l10n = LocalOrbitL10n.current

    SelectionContainer {
        Box(
            Modifier.fillMaxWidth()
                .clip(shape)
                .border(1.dp, onSurface.copy(alpha = 0.16f), shape)
                .horizontalScroll(rememberScrollState()),
        ) {
            Column(Modifier.width(IntrinsicSize.Max)) {
                lines.forEach { nl ->
                    val line = nl.line
                    if (line.kind == DiffLine.Kind.GAP) {
                        Row(Modifier.fillMaxWidth().background(gutterBg).padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                            DiffGutter("", gutterBg, outline)
                            DiffGutter("", gutterBg, outline)
                            Text(
                                l10n.t(Sessions.transcriptDiffUnchanged, mapOf("count" to line.gapCount)),
                                Modifier.padding(start = 6.dp, end = 8.dp),
                                fontFamily = FontFamily.Monospace,
                                fontStyle = FontStyle.Italic,
                                style = MaterialTheme.typography.labelSmall,
                                color = outline,
                                softWrap = false,
                            )
                        }
                    } else {
                        val fg = when (line.kind) {
                            DiffLine.Kind.ADD -> addFg
                            DiffLine.Kind.DEL -> delFg
                            else -> muted
                        }
                        val bg = when (line.kind) {
                            DiffLine.Kind.ADD -> addBg
                            DiffLine.Kind.DEL -> delBg
                            else -> Color.Transparent
                        }
                        val sign = when (line.kind) {
                            DiffLine.Kind.ADD -> "+"
                            DiffLine.Kind.DEL -> "-"
                            else -> " "
                        }
                        Row(Modifier.fillMaxWidth().background(bg).padding(vertical = 1.dp), verticalAlignment = Alignment.Top) {
                            DiffGutter(nl.oldNumber?.toString().orEmpty(), gutterBg, outline)
                            DiffGutter(nl.newNumber?.toString().orEmpty(), gutterBg, outline)
                            Text(
                                sign,
                                Modifier.width(14.dp),
                                textAlign = TextAlign.Center,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 12.sp,
                                lineHeight = 16.sp,
                                color = fg,
                            )
                            Text(
                                line.text.ifEmpty { " " },
                                Modifier.padding(end = 8.dp),
                                fontFamily = FontFamily.Monospace,
                                fontSize = 12.sp,
                                lineHeight = 16.sp,
                                color = fg,
                                softWrap = false,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DiffGutter(text: String, bg: Color, fg: Color) {
    Text(
        text,
        Modifier.width(28.dp).background(bg).padding(end = 4.dp),
        textAlign = TextAlign.End,
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.labelSmall,
        color = fg,
        softWrap = false,
    )
}

@Composable
private fun ToolTone.color(): Color {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return when (this) {
        ToolTone.READ -> if (dark) Color(0xFF3B9EFF) else Color(0xFF007AFF)
        ToolTone.EXEC -> if (dark) Color(0xFF2DD4BF) else Color(0xFF0D9488)
        ToolTone.WRITE -> if (dark) Color(0xFFFF9F0A) else Color(0xFFE07A00)
        ToolTone.AGENT -> if (dark) Color(0xFFC084FC) else Color(0xFF9333EA)
        ToolTone.PLAIN -> MaterialTheme.colorScheme.onSurfaceVariant
    }
}

@DrawableRes
private fun ToolIcon.drawableRes(): Int = when (this) {
    ToolIcon.DOC_TEXT -> R.drawable.ic_doc_text
    ToolIcon.DOC_PLUS -> R.drawable.ic_doc
    ToolIcon.TERMINAL -> R.drawable.ic_terminal
    ToolIcon.EDIT -> R.drawable.ic_edit
    ToolIcon.FOLDER -> R.drawable.ic_folder
    ToolIcon.SEARCH -> R.drawable.ic_search
    ToolIcon.GLOBE -> R.drawable.ic_globe
    ToolIcon.PUZZLE -> R.drawable.ic_puzzle
    ToolIcon.CHECKLIST -> R.drawable.ic_task
    ToolIcon.AGENT -> R.drawable.ic_sessions
    ToolIcon.WORKFLOW -> R.drawable.ic_project
    ToolIcon.PLAN -> R.drawable.ic_clipboard
    ToolIcon.QUESTION -> R.drawable.ic_question_bubble
    ToolIcon.FOLDER_PLUS -> R.drawable.ic_folder_plus
    ToolIcon.WRENCH -> R.drawable.ic_wrench
}
