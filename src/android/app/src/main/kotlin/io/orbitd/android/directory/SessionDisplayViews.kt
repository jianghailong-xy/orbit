package io.orbitd.android.directory

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.BackgroundTrayLogic
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/* How Android draws what [SessionDisplay] decides (the approved board, docs/mocks/session-display-three-states): the state icon, and the
 * marks as small labelled chips after the state word. Drawing only: neither decides anything about the session. */

/** A list row's facts. */
internal val DirectorySession.displayFacts: SessionDisplay.Facts get() = SessionDisplay.Facts(phase, released, lastTurnOutcome, waitingOn,
    endReason, workFinished, activity, pendingApprovals, runningBgCount ?: 0, runnerUnreachable, holdReason, sandboxQueued,
    failureReasonClass = (failureReason?.get("class") as? JsonPrimitive)?.contentOrNull,
    failureReasonCode = (failureReason?.get("code") as? JsonPrimitive)?.contentOrNull)

/** A search hit's facts. A hit carries no approval count: `waitingOn` says who it waits on. */
internal val SearchHit.displayFacts: SessionDisplay.Facts get() = SessionDisplay.Facts(phase, released, lastTurnOutcome, waitingOn,
    endReason, workFinished, activity, runningBgCount = runningBgCount ?: 0, holdReason = holdReason)

/** The state icon, in the quiet tone of the slot it sits in: a clock for Queued, the row's spinner for Running, a speech bubble for Idle. */
@Composable
internal fun SessionStateGlyph(state: SessionDisplayState, modifier: Modifier = Modifier) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val tagged = modifier.testTag("session-state-icon:${state.name}")
    when (state.icon) {
        SessionDisplayState.Icon.SPINNER -> RowSpinner(tagged)
        SessionDisplayState.Icon.CLOCK -> Icon(painterResource(R.drawable.ic_clock), null, tagged.size(14.dp), tint = muted)
        SessionDisplayState.Icon.MESSAGE -> Icon(painterResource(R.drawable.ic_state_idle), null, tagged.size(14.dp), tint = muted)
    }
}

@Composable
internal fun SessionMark.color(): Color = when (tone) {
    SessionMark.Tone.AMBER -> LocalOrbitColors.current.needsYou
    SessionMark.Tone.RED -> MaterialTheme.colorScheme.error
    SessionMark.Tone.GREY -> MaterialTheme.colorScheme.onSurfaceVariant
}

private val SessionMark.icon: Int get() = when (this) {
    SessionMark.NEEDS_YOU -> R.drawable.ic_mark_needs_you
    SessionMark.FAILED -> R.drawable.ic_mark_failed
    SessionMark.RETRYING -> R.drawable.ic_mark_retrying
    SessionMark.ON_HOLD, SessionMark.ACCOUNT_PAUSED -> R.drawable.ic_mark_on_hold
    SessionMark.RUNNER_UNREACHABLE -> R.drawable.ic_mark_runner_unreachable
    // A failure class's mark by what its tone asks (sessionFailureCopy): the x of Failed, the hand of Needs you, or a clock
    // for one that is only a wait.
    SessionMark.ORBIT_ERROR, SessionMark.CHECK_FAILED -> R.drawable.ic_mark_failed
    SessionMark.SIGN_IN_NEEDED, SessionMark.ACCOUNT_NEEDS_ACTION, SessionMark.SETUP_NEEDED, SessionMark.MESSAGE_REFUSED -> R.drawable.ic_mark_needs_you
    SessionMark.LIMIT_REACHED, SessionMark.PROVIDER_UNAVAILABLE, SessionMark.WAITING_FOR_PREREQUISITE -> R.drawable.ic_clock
}

/** A list row's title-line icons ([SessionDisplay.rowIcons]): glyphs before the state icon, red for Failed and grey otherwise, each
 * saying its [SessionRowIcon.tip] to a screen reader. Failed, Retrying and On hold are their chips' glyphs; the terminal and the eye
 * are the glyphs the row drew for the same facts before the session facts. */
@Composable
internal fun SessionRowIcons(icons: List<SessionRowIcon>) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    icons.forEach { icon ->
        val drawable = when (icon) {
            SessionRowIcon.FAILED -> R.drawable.ic_mark_failed
            SessionRowIcon.RETRYING -> R.drawable.ic_mark_retrying
            SessionRowIcon.ON_HOLD -> R.drawable.ic_mark_on_hold
            SessionRowIcon.BACKGROUND -> R.drawable.ic_terminal
            SessionRowIcon.WILL_RESUME -> R.drawable.ic_eye
        }
        Icon(painterResource(drawable), icon.localizedTip(l10n), Modifier.size(14.dp).testTag("session-row-icon:${icon.name}"),
            tint = if (icon.red) MaterialTheme.colorScheme.error else muted)
    }
}

/** The Tasks mark after the title-line icons (docs/mocks/session-row-task-progress, B): a progress ring and `done/total`, in the running
 *  blue while a task is in flight and grey while none is (docs/mocks/session-row-task-idle); from an older server the checkbox and the
 *  in-flight count. Saying [badgeTip]. Nothing once every task has finished. */
@Composable
internal fun SessionCreatedTasksMark(active: SessionCreatedTasksActive) {
    if (!active.showsMark()) return
    val progress = active.progress()
    val idle = progress != null && progress.inFlight == 0
    val color = if (idle) MaterialTheme.colorScheme.onSurfaceVariant else LocalOrbitColors.current.running
    Row(Modifier.testTag("session-created-tasks").clearAndSetSemantics { contentDescription = active.badgeTip() },
        horizontalArrangement = Arrangement.spacedBy(if (progress != null) 3.dp else 2.dp), verticalAlignment = Alignment.CenterVertically) {
        if (progress != null) {
            CreatedTasksRing(progress, flow = active.animates() && !BackgroundTrayLogic.animationsRemoved(LocalContext.current))
            Text(buildAnnotatedString {
                append("${progress.done}")
                withStyle(SpanStyle(color = color.copy(alpha = 0.55f), fontWeight = FontWeight.Medium)) { append("/${progress.total}") }
            }, color = color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false,
                style = TextStyle(fontFeatureSettings = "tnum"))
        } else {
            Icon(painterResource(R.drawable.ic_created_tasks), null, Modifier.size(12.dp), tint = color)
            Text("${active.markCount()}", color = color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
        }
    }
}

private const val RING_R = 5f
private const val RING_LENGTH = (2 * Math.PI * RING_R).toFloat()
private const val FLOW_LENGTH = 3.4f
private const val ARC_GAP = 0.9f
private val FlowEasing = CubicBezierEasing(0.45f, 0f, 0.55f, 1f)

/** The ring's arcs as (start, length) in ring units, clockwise from 12 o'clock: done, failed, in flight. */
internal fun ringArcs(progress: SessionCreatedTasksProgress): List<Triple<String, Float, Float>> {
    var at = 0f
    return listOf("done" to progress.done, "failed" to progress.failed, "inFlight" to progress.inFlight).filter { it.second > 0 }.map { (part, n) ->
        val length = n.toFloat() / progress.total * RING_LENGTH
        val drawn = if (n == progress.total) length else maxOf(length - ARC_GAP, 0.01f)
        Triple(part, at, drawn).also { at += length }
    }
}

/** A 12dp ring on a grey track: an arc each for done (green), failed (red) and in flight (blue). While [flow], a light segment runs
 *  along the blue arc only (docs/mocks/session-row-task-motion, A), once every 2.4 s. */
@Composable
private fun CreatedTasksRing(progress: SessionCreatedTasksProgress, flow: Boolean) {
    val orbit = LocalOrbitColors.current
    val track = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.3f)
    val error = MaterialTheme.colorScheme.error
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val sheen = if (dark) Color(0xFF0B1530).copy(alpha = 0.55f) else Color.White.copy(alpha = 0.9f)
    val t = if (flow) rememberInfiniteTransition(label = "tasks-flow").animateFloat(0f, 1f,
        infiniteRepeatable(tween(2400, easing = FlowEasing), RepeatMode.Restart), label = "tasks-flow-t").value else 0f
    val arcs = remember(progress) { ringArcs(progress) }
    Canvas(Modifier.size(12.dp).testTag("session-created-tasks-ring")) {
        val unit = size.width / 16f
        val stroke = 2.2f * unit
        val topLeft = Offset(8f * unit - RING_R * unit, 8f * unit - RING_R * unit)
        val box = Size(2 * RING_R * unit, 2 * RING_R * unit)
        fun arc(color: Color, start: Float, length: Float) = drawArc(color, -90f + start / RING_LENGTH * 360f, length / RING_LENGTH * 360f,
            false, topLeft, box, style = Stroke(stroke))
        drawCircle(track, RING_R * unit, style = Stroke(stroke))
        arcs.forEach { (part, start, length) -> arc(when (part) { "done" -> orbit.success; "failed" -> error; else -> orbit.running }, start, length) }
        if (flow) arcs.firstOrNull { it.first == "inFlight" }?.let { (_, start, length) ->
            // From just before the blue arc's start to its end, clipped to the arc.
            val from = start - FLOW_LENGTH + t * (length + FLOW_LENGTH)
            val s = maxOf(from, start)
            val e = minOf(from + FLOW_LENGTH, start + length)
            if (e > s) arc(sheen, s, e - s)
        }
    }
}

/** The marks after the state word, in the order given. [max] (a phone row) draws the first ones and "+N" for the rest. The words are
 * the row's value already, so the chips say nothing themselves. */
@Composable
internal fun SessionMarkChips(marks: List<SessionMark>?, modifier: Modifier = Modifier, max: Int? = null) {
    if (marks.isNullOrEmpty()) return
    val l10n = LocalOrbitL10n.current
    val shown = if (max != null) marks.take(max) else marks
    val more = if (max != null && marks.size > max) marks.size - max else 0
    Row(modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        shown.forEach { mark -> MarkChip(mark.localizedWord(l10n), mark.color(), mark.tone != SessionMark.Tone.GREY, mark.icon, Modifier.testTag("session-mark:${mark.name}")) }
        if (more > 0) Text("+$more", Modifier.testTag("session-mark-more"), style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, softWrap = false)
    }
}

@Composable
private fun MarkChip(word: String, color: Color, filled: Boolean, icon: Int?, modifier: Modifier) {
    Row(modifier.background(if (filled) color.copy(alpha = 0.10f) else Color.Transparent, CircleShape)
        .border(BorderStroke(0.75.dp, color.copy(alpha = 0.45f)), CircleShape).padding(horizontal = 6.dp, vertical = 1.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
        icon?.let { Icon(painterResource(it), null, Modifier.size(10.dp), tint = color) }
        Text(word, style = MaterialTheme.typography.labelSmall, color = color, maxLines = 1, softWrap = false)
    }
}
