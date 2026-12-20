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
import kotlinx.coroutines.launch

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

/** A task card's start press (the Tasks list's Run, Retry for a failed task), drawn only where the server says the task would start
 * now and the view can start one. Busy while the run is asked for; a refusal goes to [failed] for the card to say under itself. */
@Composable
private fun RunPress(cards: TaskLinkCards, ref: TaskLinkRef, task: TaskLinkPreview, failed: (String?) -> Unit) {
    if (!cards.canRun || !TaskLinkCopy.startable(task)) return
    val scope = rememberCoroutineScope()
    val busy = ref.id in cards.starting
    TextButton(onClick = { failed(null); scope.launch { failed(cards.run(ref)) } }, enabled = !busy,
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp), modifier = Modifier.heightIn(min = 32.dp).testTag("task-link-run")) {
        if (busy) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp)
        else Icon(painterResource(if (task.status == "FAILED") R.drawable.ic_refresh else R.drawable.ic_play), null, Modifier.size(14.dp))
        Spacer(Modifier.width(4.dp))
        Text(TaskLinkCopy.runLabel(task), style = MaterialTheme.typography.labelMedium)
    }
}

@Composable
private fun RunFailure(text: String?, modifier: Modifier = Modifier) {
    if (text != null) Text(text, modifier, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}

/** Registers [refs] with the view's reader; the answers come back through [TaskLinkCards.answer]. */
@Composable
private fun Registered(cards: TaskLinkCards, refs: List<TaskLinkRef>) {
    LaunchedEffect(cards, refs) { cards.register(refs) }
}

/** One task reference on its own (board A): two lines in a bordered card — the state's glyph, the title and the state's word, then
 * the project, the facts and the time under the title. */
@Composable
fun TaskLinkCard(ref: TaskLinkRef, open: (String) -> Unit, modifier: Modifier = Modifier) {
    if (ref.kind == "project") { ProjectLinkCard(ref, open, modifier); return }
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
            TaskLinkCards.Unavailable, is TaskLinkCards.ReadyProject -> {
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
                var failure by remember(ref.id) { mutableStateOf<String?>(null) }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(glyphGap)) {
                    StateGlyph(state.glyph, tone)
                    Text(task.title.ifBlank { ref.reference.substringAfter(':') }, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    RunPress(cards, ref, task) { failure = it }
                    Text(state.word, style = MaterialTheme.typography.labelMedium, color = tone, maxLines = 1)
                }
                Text(TaskLinkCopy.cardLine(task, TaskLinkCopy.time(task)), Modifier.padding(start = glyphSize + glyphGap),
                    style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                RunFailure(failure, Modifier.padding(start = glyphSize + glyphGap))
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
            TaskLinkRow(cards, ref, answers[index], shared, open)
        }
    }
}

@Composable
private fun TaskLinkRow(cards: TaskLinkCards, ref: TaskLinkRef, answer: TaskLinkCards.Answer?, shared: String?, open: (String) -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    var failure by remember(ref.id) { mutableStateOf<String?>(null) }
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
                    RunFailure(failure)
                }
            }
        }
        if (task != null) RunPress(cards, ref, task) { failure = it }
        if (task != null && state != null) Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(state.word, style = MaterialTheme.typography.labelMedium, color = toneColor(state.tone), maxLines = 1)
            TaskLinkCopy.time(task)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1) }
        }
    }
}

/** A project reference on its own (OrbitKit `projectCard`, drawn as iOS's `OrbitLinkCardView` draws it): the type's tile and name,
 * the title, the meter (done green, ready amber, failed red, over the whole), the progress line, the stalled line when ready work has
 * nothing running, and the coordinator under a rule. */
@Composable
fun ProjectLinkCard(ref: TaskLinkRef, open: (String) -> Unit, modifier: Modifier = Modifier) {
    val cards = LocalTaskLinkCards.current ?: return
    Registered(cards, listOf(ref))
    val answer = cards.answer(ref.id)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val project = (answer as? TaskLinkCards.ReadyProject)?.project
    Column(modifier.fillMaxWidth().clip(cardShape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, cardShape)
        .opens(ref, open).padding(horizontal = 12.dp, vertical = 9.dp).testTag("project-link-card"),
        verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            val unavailable = answer != null && project == null
            val tint = if (unavailable) muted else MaterialTheme.colorScheme.primary
            Box(Modifier.size(20.dp).background(tint.copy(alpha = if (unavailable) 0.08f else 0.12f), RoundedCornerShape(5.dp)),
                contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_project), null, Modifier.size(12.dp), tint = tint)
            }
            Text(TaskLinkCopy.PROJECT, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = muted, maxLines = 1)
        }
        when {
            answer == null -> { SkeletonBar(0.78f); SkeletonBar(0.46f) }
            project == null -> {
                Text(TaskLinkCopy.NOT_AVAILABLE, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = muted)
                Text(TaskLinkCopy.UNAVAILABLE_REASON, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
            }
            else -> {
                Text(project.title.ifBlank { ref.reference.substringAfter(':') }, style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
                ProjectMeter(project)
                Text(TaskLinkCopy.progressLine(project), style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
                if (project.stalled) {
                    val amber = LocalOrbitColors.current.needsYou
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(12.dp), tint = amber)
                        Text(TaskLinkCopy.stalled(project.ready), style = MaterialTheme.typography.bodySmall, color = amber, maxLines = 1,
                            overflow = TextOverflow.Ellipsis)
                    }
                }
                project.coordinatorWord?.let { word ->
                    HorizontalDivider(Modifier.padding(top = 2.dp), color = MaterialTheme.colorScheme.outlineVariant)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(painterResource(R.drawable.ic_chat), null, Modifier.size(12.dp), tint = muted)
                        Text(TaskLinkCopy.coordinatorLine(word), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        project.coordinatorAt?.let { io.orbitd.android.tasks.TaskTime.relative(it) }?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1)
                        }
                        Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(10.dp), tint = muted)
                    }
                }
            }
        }
    }
}

/** The project page's meter: done, ready and failed over the whole; a lane nothing is in draws nothing, and an empty project no bar. */
@Composable
private fun ProjectMeter(project: ProjectLinkPreview) {
    if (project.total <= 0) return
    val lanes = listOf(project.done to LocalOrbitColors.current.success, project.ready to LocalOrbitColors.current.needsYou,
        project.failed to MaterialTheme.colorScheme.error).filter { it.first > 0 }
    Row(Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp))
        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)).testTag("project-link-meter")) {
        lanes.forEach { (count, color) -> Box(Modifier.weight(count.toFloat()).fillMaxHeight().background(color)) }
        val rest = project.total - lanes.sumOf { it.first }
        if (rest > 0) Spacer(Modifier.weight(rest.toFloat()))
    }
}
