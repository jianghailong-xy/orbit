package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.landing.LandingLogEntry
import io.orbitd.android.core.landing.LandingLogPage
import io.orbitd.android.core.landing.LandingStepOutput
import io.orbitd.android.core.landing.ProjectLandingPlanStep
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** Reads one page of a landing check's output: the landing session, the check's job, and the page's cursor. */
internal typealias LandingLogReader = suspend (sessionId: String, jobId: String, cursor: String?) -> LandingLogPage

/** Who reads a check's output for the card around it; null draws the command alone. */
internal val LocalLandingLog = compositionLocalOf<LandingLogReader?> { null }

/** How many lines of an opened command show before "Show all". */
private const val FIRST_LINES = 10

/** What an opened shell check shows: why it was planned, what it ran and what it printed, as in the web's landing details. */
@Composable
internal fun LandingStepOpened(step: ProjectLandingPlanStep, command: String, landingSessionId: String?, tag: String) {
    val l10n = LocalOrbitL10n.current
    val readLog = LocalLandingLog.current
    val jobId = step.integrationJobId
    Column(
        Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp).testTag("$tag:opened"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (step.why.isNotBlank()) {
            Text(l10n.t(Projects.landingDetailsWhy, mapOf("why" to step.why)), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val shape = RoundedCornerShape(8.dp)
        Column(Modifier.fillMaxWidth().clip(shape).border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.3f), shape)) {
            Command(command, tag)
            if (readLog != null && landingSessionId != null && jobId != null && step.startedAt != null) {
                Output(readLog, landingSessionId, jobId, running = step.isRunning, failed = step.isFailed || step.isPreexisting,
                    exitCode = step.exitCode, tag = "$tag:output")
            }
        }
    }
}

@Composable
private fun mono(): TextStyle = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace)

@Composable
private fun Line(color: Color = MaterialTheme.colorScheme.outline) = HorizontalDivider(color = color.copy(alpha = 0.2f))

/** The command on one line, which opens to the whole script. */
@Composable
private fun Command(command: String, tag: String) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val lines = remember(command) { command.trim().lines() }
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    var all by rememberSaveable(tag) { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(start = 10.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clickable(role = Role.Button) { open = !open }.heightIn(min = 36.dp).testTag("$tag:command"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Text("$", style = mono(), color = LocalOrbitColors.current.success)
            Text(remember(command) { LandingStepOutput.commandPreview(command) }, Modifier.weight(1f), style = mono(), maxLines = 1,
                overflow = TextOverflow.Ellipsis)
            if (lines.size > 1) {
                Text(l10n.t(Sessions.approvalToolLines, mapOf("count" to lines.size)), style = MaterialTheme.typography.labelSmall, color = muted)
            }
            Text(if (open) "▾" else "▸", style = MaterialTheme.typography.labelSmall, color = muted)
        }
        CopyText(command, "$tag:copy-command")
    }
    if (open) {
        Line()
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.03f)).padding(vertical = 8.dp)) {
            (if (all) lines else lines.take(FIRST_LINES)).forEachIndexed { index, line ->
                Row(Modifier.padding(horizontal = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("${index + 1}", style = mono(), color = muted.copy(alpha = 0.7f))
                    Text(line, style = mono())
                }
            }
            if (!all && lines.size > FIRST_LINES) {
                Text(l10n.t(Sessions.transcriptJobShowAll, mapOf("count" to lines.size.toString())),
                    Modifier.clickable(role = Role.Button) { all = true }.padding(horizontal = 10.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

/** What the check printed, followed while it runs and held at its newest line until the reader scrolls up. */
@Composable
private fun Output(readLog: LandingLogReader, sessionId: String, jobId: String, running: Boolean, failed: Boolean, exitCode: Int?, tag: String) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val danger = MaterialTheme.colorScheme.error
    val warning = LocalOrbitColors.current.needsYou
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val read by rememberUpdatedState(readLog)
    var output by remember(sessionId, jobId) { mutableStateOf<LandingStepOutput?>(null) }
    var quietSeconds by remember(sessionId, jobId) { mutableLongStateOf(0L) }
    var unreadable by remember(sessionId, jobId) { mutableStateOf(false) }
    // Every page once, then again from the last one, so a long check's whole output is not fetched each time. A check that ended
    // is read once more, whole.
    LaunchedEffect(sessionId, jobId, running, lifecycle) {
        val kept = mutableListOf<LandingLogEntry>()
        var cursor: String? = null
        var done = false
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (!done) {
                try {
                    while (true) {
                        val page = read(sessionId, jobId, cursor)
                        val next = page.nextCursor?.takeIf { it.isNotEmpty() }
                        if (next == null) {
                            val entries = kept + page.entries
                            output = LandingStepOutput.of(entries)
                            quietSeconds = entries.lastOrNull()
                                ?.let { runCatching { Instant.now().epochSecond - Instant.parse(it.at).epochSecond }.getOrNull() } ?: 0L
                            break
                        }
                        kept += page.entries
                        cursor = next
                    }
                    unreadable = false
                    done = !running
                } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { unreadable = true }
                if (!done) delay(if (unreadable) 30_000L else 5_000L)
            }
        }
    }

    val shown = output ?: LandingStepOutput()
    var opened by remember(sessionId, jobId) { mutableStateOf(emptySet<String>()) }
    val lines = remember(shown, opened) { LandingStepOutput.fold(shown.lines, opened) }
    val list = rememberLazyListState()
    var following by remember(sessionId, jobId) { mutableStateOf(true) }
    LaunchedEffect(list) {
        snapshotFlow { list.isScrollInProgress to list.canScrollForward }.collect { (moving, more) -> if (moving) following = !more }
    }
    LaunchedEffect(lines, following) { if (following && lines.isNotEmpty()) list.scrollToItem(lines.size) }

    Line()
    Box(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f))) {
        if (lines.isEmpty()) {
            val empty = when {
                unreadable -> Sessions.jobOutputError
                output == null -> Sessions.jobOutputReading
                running -> Sessions.jobOutputNoneYet
                else -> Sessions.jobOutputNone
            }
            Text(l10n.t(empty), Modifier.padding(horizontal = 10.dp, vertical = 8.dp).testTag("$tag:empty"),
                style = MaterialTheme.typography.labelSmall, color = muted)
        } else {
            // The lines are drawn as they come into view: the widest holds the width they scroll across, up to a bound.
            val measurer = rememberTextMeasurer()
            val style = mono()
            val density = LocalDensity.current
            val width = remember(shown, style, density) {
                with(density) { measurer.measure(shown.widestLine.take(2_000), style, softWrap = false).size.width.toDp() } + 20.dp
            }
            Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), propagateMinConstraints = true) {
                LazyColumn(Modifier.widthIn(min = width).heightIn(max = 300.dp).testTag(tag), state = list,
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)) {
                    itemsIndexed(lines) { index, line ->
                        if (index == 0 && shown.earlier) {
                            Text(l10n.t(Sessions.jobOutputEarlier), style = MaterialTheme.typography.labelSmall, color = muted)
                        }
                        // A line stays whole, as a terminal prints it: a long one scrolls sideways (web `.job-out-line`).
                        Text(ansiText(line.text), Modifier.testTag("$tag:line"), softWrap = false, style = style, color = when {
                            failed && LandingStepOutput.isFailureLine(line.text) -> danger
                            index == lines.lastIndex -> MaterialTheme.colorScheme.onSurface
                            else -> muted
                        })
                        if (line.hidden > 0 || line.foldable) {
                            Text(
                                if (line.hidden > 0) l10n.t(Sessions.jobOutputAlike, mapOf("count" to line.hidden.toString())) else l10n.t(Sessions.jobOutputFold),
                                Modifier.clickable(role = Role.Button) {
                                    opened = if (line.shape in opened) opened - line.shape else opened + line.shape
                                }.testTag("$tag:fold"),
                                style = MaterialTheme.typography.labelSmall, color = muted,
                            )
                        }
                    }
                    // What following scrolls to: the end of the last line.
                    item { Spacer(Modifier.height(1.dp)) }
                }
            }
            if (!following) {
                Text(l10n.t(Sessions.jobOutputNewest),
                    Modifier.align(Alignment.BottomEnd).padding(8.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant)
                        .clickable(role = Role.Button) { following = true }.padding(horizontal = 9.dp, vertical = 4.dp).testTag("$tag:newest"),
                    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
    Line()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 36.dp).padding(start = 10.dp, end = 4.dp).testTag("$tag:foot"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        val small = MaterialTheme.typography.labelSmall
        if (unreadable) {
            if (lines.isNotEmpty()) Text(l10n.t(Sessions.jobOutputError), style = small, color = warning)
        } else if (running) {
            Box(Modifier.size(7.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
            Text(LandingStepOutput.liveFoot(quietSeconds, l10n), style = small, color = muted)
        } else {
            exitCode?.let { Text(l10n.t(Sessions.transcriptJobExit, mapOf("code" to it.toString())), style = small, color = muted) }
            val failures = remember(shown) { shown.failureCount }
            if (failed && failures > 0) {
                Text(l10n.t(Projects.landingDetailsFailureLines, mapOf("count" to failures)), style = small, color = danger)
            }
        }
        Spacer(Modifier.weight(1f))
        if (lines.isNotEmpty()) CopyText(shown.plainText, "$tag:copy")
    }
}

@Composable
private fun CopyText(text: String, tag: String) {
    val l10n = LocalOrbitL10n.current
    val clipboard = LocalClipboardManager.current
    // What was copied, so output that has grown since can be copied again.
    var copied by remember { mutableStateOf<String?>(null) }
    Text(l10n.t(if (copied == text) Common.guideCopied else Settings.runnerCopy),
        Modifier.clickable(role = Role.Button) { clipboard.setText(AnnotatedString(text)); copied = text }
            .padding(horizontal = 6.dp, vertical = 8.dp).testTag(tag),
        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
}

/** A line in the colours the program printed: the terminal's eight, and grey, in the theme's own. */
@Composable
private fun ansiText(line: String): AnnotatedString {
    val colors = MaterialTheme.colorScheme
    val dark = colors.surface.luminance() < 0.5f
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    return remember(line, colors, success, warning) {
        fun color(code: Int) = when (code) {
            1 -> colors.error
            2 -> success
            3 -> warning
            4 -> colors.primary
            5 -> if (dark) Color(0xFFC39BFF) else Color(0xFF8A3FFC)
            6 -> if (dark) Color(0xFF4FC3D9) else Color(0xFF0B7285)
            8 -> colors.outline
            else -> colors.onSurface
        }
        buildAnnotatedString {
            for (span in LandingStepOutput.spans(line)) {
                val back = span.background
                val ink = if (back != null) colors.surface else span.foreground?.let(::color)
                    ?: if (span.dim) colors.onSurfaceVariant else Color.Unspecified
                withStyle(SpanStyle(
                    color = if (span.dim && ink != Color.Unspecified) ink.copy(alpha = 0.7f) else ink,
                    background = back?.let(::color) ?: Color.Unspecified,
                    fontWeight = if (span.bold) FontWeight.SemiBold else null,
                )) { append(span.text) }
            }
        }
    }
}
