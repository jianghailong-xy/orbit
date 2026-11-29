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
import androidx.compose.runtime.Composable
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

/* How Android draws what [SessionDisplay] decides (the approved board, docs/mocks/session-display-three-states): the state icon, and the
 * marks as small labelled chips after the state word. Drawing only: neither decides anything about the session. */

/** A list row's facts. */
internal val DirectorySession.displayFacts: SessionDisplay.Facts get() = SessionDisplay.Facts(phase, released, lastTurnOutcome, waitingOn,
    endReason, workFinished, activity, pendingApprovals, runningBgCount ?: 0)

/** A search hit's facts. A hit carries no approval count: `waitingOn` says who it waits on. */
internal val SearchHit.displayFacts: SessionDisplay.Facts get() = SessionDisplay.Facts(phase, released, lastTurnOutcome, waitingOn,
    endReason, workFinished, activity, runningBgCount = runningBgCount ?: 0)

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
    SessionMark.ON_HOLD -> R.drawable.ic_mark_on_hold
}

/** A list row's title-line icons ([SessionDisplay.rowIcons]): glyphs before the state icon, red for Failed and grey otherwise, each
 * saying its [SessionRowIcon.tip] to a screen reader. Failed, Retrying and On hold are their chips' glyphs; the terminal and the eye
 * are the glyphs the row drew for the same facts before the session facts. */
@Composable
internal fun SessionRowIcons(icons: List<SessionRowIcon>) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    icons.forEach { icon ->
        val drawable = when (icon) {
            SessionRowIcon.FAILED -> R.drawable.ic_mark_failed
            SessionRowIcon.RETRYING -> R.drawable.ic_mark_retrying
            SessionRowIcon.ON_HOLD -> R.drawable.ic_mark_on_hold
            SessionRowIcon.BACKGROUND -> R.drawable.ic_terminal
            SessionRowIcon.WILL_RESUME -> R.drawable.ic_eye
        }
        Icon(painterResource(drawable), icon.tip, Modifier.size(14.dp).testTag("session-row-icon:${icon.name}"),
            tint = if (icon.red) MaterialTheme.colorScheme.error else muted)
    }
}

/** The Tasks mark after the title-line icons: the Tasks checkbox and the count of tasks this session created that run or wait, in the
 *  running blue, saying [SessionCreatedTasksActive.tip]. Nothing when none is. */
@Composable
internal fun SessionCreatedTasksMark(active: SessionCreatedTasksActive) {
    val count = active.markCount() ?: return
    val blue = LocalOrbitColors.current.running
    Row(Modifier.testTag("session-created-tasks").clearAndSetSemantics { contentDescription = active.tip() },
        horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_created_tasks), null, Modifier.size(12.dp), tint = blue)
        Text("$count", color = blue, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
    }
}

/** The marks after the state word, in the order given. [max] (a phone row) draws the first ones and "+N" for the rest. The words are
 * the row's value already, so the chips say nothing themselves. */
@Composable
internal fun SessionMarkChips(marks: List<SessionMark>?, modifier: Modifier = Modifier, max: Int? = null) {
    if (marks.isNullOrEmpty()) return
    val shown = if (max != null) marks.take(max) else marks
    val more = if (max != null && marks.size > max) marks.size - max else 0
    Row(modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        shown.forEach { mark -> MarkChip(mark.word, mark.color(), mark.tone != SessionMark.Tone.GREY, mark.icon, Modifier.testTag("session-mark:${mark.name}")) }
        if (more > 0) MarkChip("+$more", MaterialTheme.colorScheme.onSurfaceVariant, false, null, Modifier.testTag("session-mark-more"))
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
