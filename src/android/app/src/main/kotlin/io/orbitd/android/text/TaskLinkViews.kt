package io.orbitd.android.text

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.text.TaskLinkCopy.Glyph
import io.orbitd.android.text.TaskLinkCopy.Tone
import io.orbitd.android.ui.LocalOrbitColors

private val cardShape = RoundedCornerShape(8.dp)
private val glyphSize = 16.dp
private val glyphGap = 10.dp

@Composable
private fun toneColor(tone: Tone): Color = when (tone) {
    Tone.LIVE -> LocalOrbitColors.current.running
    Tone.DONE -> LocalOrbitColors.current.success
    Tone.FAILED -> MaterialTheme.colorScheme.error
    Tone.IDLE -> MaterialTheme.colorScheme.onSurfaceVariant
}

@Composable
private fun StateGlyph(glyph: Glyph, color: Color) {
    if (glyph == Glyph.SPINNER) {
        Box(Modifier.size(glyphSize), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(12.dp), color = color, strokeWidth = 1.5.dp)
        }
        return
    }
    val icon = when (glyph) {
        Glyph.CLOCK -> R.drawable.ic_clock
        Glyph.CHECKED -> R.drawable.ic_square_check
        Glyph.CROSSED -> R.drawable.ic_square_x
        Glyph.MINUS -> R.drawable.ic_square_minus
        else -> R.drawable.ic_square
    }
    Icon(painterResource(icon), null, Modifier.size(glyphSize), tint = color)
}

@Composable
private fun SkeletonBar(width: Float) {
    Box(Modifier.fillMaxWidth(width).height(10.dp).clip(RoundedCornerShape(3.dp))
        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)).testTag("task-link-skeleton"))
}

private fun Modifier.opens(ref: TaskLinkRef, open: (String) -> Unit) = clickable(role = Role.Button) { open(ref.reference) }

/** Registers [refs] with the view's reader; the answers come back through [TaskLinkCards.answer]. */
@Composable
private fun Registered(cards: TaskLinkCards, refs: List<TaskLinkRef>) {
    LaunchedEffect(cards, refs) { cards.register(refs) }
}

/** One task reference on its own (board A): two lines in a bordered card — the state's glyph, the title and the state's word, then
 * the project, the facts and the time under the title. */
@Composable
fun TaskLinkCard(ref: TaskLinkRef, open: (String) -> Unit, modifier: Modifier = Modifier) {
    val cards = LocalTaskLinkCards.current ?: return
    Registered(cards, listOf(ref))
    val answer = cards.answer(ref.id)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier.fillMaxWidth().clip(cardShape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, cardShape)
        .opens(ref, open).padding(horizontal = 12.dp, vertical = 8.dp).testTag("task-link-card"),
        verticalArrangement = Arrangement.spacedBy(2.dp)) {
        when (answer) {
            null -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(glyphGap)) {
                    StateGlyph(Glyph.EMPTY, muted.copy(alpha = 0.5f)); SkeletonBar(0.6f)
                }
                Box(Modifier.padding(start = glyphSize + glyphGap, top = 4.dp)) { SkeletonBar(0.4f) }
            }
            TaskLinkCards.Unavailable -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(glyphGap)) {
                    StateGlyph(Glyph.EMPTY, muted)
                    Text(TaskLinkCopy.NOT_AVAILABLE, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 1)
                }
                Text(TaskLinkCopy.UNAVAILABLE_REASON, Modifier.padding(start = glyphSize + glyphGap), style = MaterialTheme.typography.bodySmall,
                    color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            is TaskLinkCards.Ready -> {
                val task = answer.task
                val state = TaskLinkCopy.state(task)
                val tone = toneColor(state.tone)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(glyphGap)) {
                    StateGlyph(state.glyph, tone)
                    Text(task.title.ifBlank { ref.reference.substringAfter(':') }, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(state.word, style = MaterialTheme.typography.labelMedium, color = tone, maxLines = 1)
                }
                Text(TaskLinkCopy.cardLine(task, TaskLinkCopy.time(task)), Modifier.padding(start = glyphSize + glyphGap),
                    style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** Two or more task references in a row, as one list (board B): a header with the project every row shares and the count, then one
 * row per task — glyph, title over facts, and the state's word over the time. */
@Composable
fun TaskLinkList(refs: List<TaskLinkRef>, open: (String) -> Unit, modifier: Modifier = Modifier) {
    val cards = LocalTaskLinkCards.current ?: return
    Registered(cards, refs)
    val answers = refs.map { cards.answer(it.id) }
    val shared = TaskLinkCopy.sharedProject(answers.map { (it as? TaskLinkCards.Ready)?.task })
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val line = MaterialTheme.colorScheme.outlineVariant
    Column(modifier.fillMaxWidth().clip(cardShape).border(1.dp, line, cardShape).testTag("task-link-list")) {
        Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (shared != null) {
                Icon(painterResource(R.drawable.ic_project), null, Modifier.size(14.dp), tint = muted)
                Text(shared, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
            } else Spacer(Modifier.weight(1f))
            Text(TaskLinkCopy.taskCount(refs.size), style = MaterialTheme.typography.labelMedium, color = muted)
        }
        refs.forEachIndexed { index, ref ->
            HorizontalDivider(color = line, thickness = 0.5.dp)
            TaskLinkRow(ref, answers[index], shared, open)
        }
    }
}

@Composable
private fun TaskLinkRow(ref: TaskLinkRef, answer: TaskLinkCards.Answer?, shared: String?, open: (String) -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().opens(ref, open).padding(horizontal = 12.dp, vertical = 8.dp).testTag("task-link-row"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(glyphGap)) {
        val task = (answer as? TaskLinkCards.Ready)?.task
        val state = task?.let(TaskLinkCopy::state)
        StateGlyph(state?.glyph ?: Glyph.EMPTY, state?.let { toneColor(it.tone) } ?: muted)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            when {
                answer == null -> { SkeletonBar(0.7f); SkeletonBar(0.4f) }
                task == null -> {
                    Text(TaskLinkCopy.NOT_AVAILABLE, style = MaterialTheme.typography.bodyMedium, maxLines = 1)
                    Text(TaskLinkCopy.UNAVAILABLE_REASON, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1,
                        overflow = TextOverflow.Ellipsis)
                }
                else -> {
                    Text(task.title.ifBlank { ref.reference.substringAfter(':') }, style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(TaskLinkCopy.rowLine(task, shared), style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1,
                        overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (task != null && state != null) Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(state.word, style = MaterialTheme.typography.labelMedium, color = toneColor(state.tone), maxLines = 1)
            TaskLinkCopy.time(task)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1) }
        }
    }
}
