package io.orbitd.android.reader

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.projects.ProjectTime
import io.orbitd.android.text.StreamingText
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filter
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.util.Locale
import kotlin.math.roundToLong

/**
 * What a settled stretch of reasoning says on its folded row (A06-11; OrbitKit `ThinkingSummary`, web `thinkingDraft.ts`,
 * word for word): `Thought for 1m 47s · 3 blocks · 21k chars`. A bare "Thinking" told a reader nothing about whether opening it
 * was worth it, and a turn stacks ten of them.
 *
 * The duration is the runner's: it times the stretch while its deltas pass through and stores `thinkingMs` on the durable
 * `thinking` that closes it (runner-go `thinking_clock.go`, iOS d55e9900b), which is what a reload still has. A block an older
 * runner stored has no such figure and states its size alone; while streaming, the first `thinking_delta`'s own runner timestamp
 * drives the live clock when present, and a replayed prefix without one omits the clock rather than guessing.
 */
internal object ThinkingSummary {
    private val en = OrbitL10n(UiLanguage.EN)

    /** Whole seconds under a minute. Never "0s": rounding a 400 ms block to zero reads as "it did not happen". */
    fun duration(seconds: Double): String {
        val total = maxOf(1L, seconds.roundToLong())
        if (total < 60) return "${total}s"
        val rest = total % 60
        return if (rest == 0L) "${total / 60}m" else "${total / 60}m ${rest}s"
    }

    /** Size in characters rather than words: the reasoning is as often CJK as English, and a word count reads as 1 for a whole
     * Chinese paragraph. */
    fun size(chars: Int, l10n: OrbitL10n = en): String = l10n.t(Sessions.transcriptThinkingSize, mapOf("size" to
        if (chars < 1000) "$chars" else String.format(Locale.ROOT, "%.1f", chars / 1000.0).removeSuffix(".0") + "k"))

    /** The row of a stretch still being written, folded by default (docs/mocks/thinking-fold-live): `Thinking… 12s · 1.4k chars`
     * when the first `thinking_delta` carried the runner's clock, or `Thinking… 1.4k chars` without it (e.g. a replayed prefix
     * on reconnect, or when this device's clock sits behind the runner's). Matches OrbitKit `ThinkingSummary.liveLabel`. */
    fun liveLabel(chars: Int, startedTs: String? = null, nowMs: Long = System.currentTimeMillis(), l10n: OrbitL10n = en): String {
        val start = ProjectTime.parse(startedTs)?.toEpochMilli()
        val elapsed = if (start != null && nowMs > start) "${SpanWords.span(duration((nowMs - start) / 1000.0), l10n)} · " else ""
        return "${l10n.t(Sessions.transcriptThinking)} $elapsed${size(chars, l10n)}"
    }

    /** The whole row: the block count only when blocks were folded together, the duration only when the runner stored one. */
    fun settledLabel(chars: Int, blocks: Int, thinkingMs: Long?, l10n: OrbitL10n = en): String = buildList {
        add(thought(thinkingMs, l10n))
        if (blocks > 1) add(l10n.t(Sessions.transcriptThinkingBlocks, mapOf("count" to blocks)))
        add(size(chars, l10n))
    }.joinToString(" · ")

    /** "Thought for 1m 47s", or "Thought" where the runner stored no time. */
    fun thought(thinkingMs: Long?, l10n: OrbitL10n = en): String =
        if (thinkingMs != null && thinkingMs > 0) l10n.t(Sessions.transcriptThoughtFor, mapOf("duration" to SpanWords.span(duration(thinkingMs / 1000.0), l10n)))
        else l10n.t(Sessions.transcriptThought)
}

/** The reasoning a thinking row holds: its block's words, and the words of each adjacent block folded into it. */
internal fun TranscriptRow.thinkingText(): String = (listOf(event) + folded).map { it.body() }.filter { it.isNotEmpty() }.joinToString("\n\n")

/** How long the runner timed the row's blocks, summed; null when none of them says. */
internal fun TranscriptRow.thinkingMs(): Long? = (listOf(event) + folded).mapNotNull { block ->
    (block.fields["thinkingMs"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.roundToLong()
}.ifEmpty { null }?.sum()

/** How many blocks the row folds together. */
internal val TranscriptRow.blocks: Int get() = 1 + folded.size

/**
 * A thinking row's one tap line (iOS `ThinkingView.row`): a chevron turned rather than swapped, so the line never jumps, the
 * monochrome brain glyph (`ic_brain`, iOS `systemImage: "brain"`), and what the stretch says at label size (`bodySmall`, 13sp
 * regular with tabular numerals, matching iOS `.orbitLabel.monospacedDigit()`). The whole line folds and opens it.
 */
@Composable
internal fun ThinkingFold(label: String, expanded: Boolean, toggle: () -> Unit) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().heightIn(min = 32.dp)
        .clickable(onClickLabel = l10n.t(if (expanded) Sessions.transcriptHideThinking else Sessions.transcriptShowThinking), role = Role.Button, onClick = toggle)
        .semantics { stateDescription = l10n.t(if (expanded) Sessions.trayExpanded else Sessions.trayCollapsed) }.testTag("thinking-fold"),
        horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_chevron_forward), null,
            Modifier.size(12.dp).rotate(if (expanded) 90f else 0f),
            tint = MaterialTheme.colorScheme.outline)
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(R.drawable.ic_brain), null, Modifier.size(15.dp), tint = secondary)
            Text(label, color = secondary, style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * A stretch of reasoning still being written (iOS `ThinkingView` before it settles): folded by default, one row whose clock and
 * size grow as it streams (owner, 2026-11-11, docs/mocks/thinking-fold-live — a box of reasoning scrolling at the tail of every turn
 * was the biggest moving thing on screen and the least read). A tap opens it, held to about 160 dp that keep themselves at the newest
 * line — unbounded, it pushed the answer and the calls on the way to it out of a transcript pinned to its tail (a DeepSeek turn
 * writes 23k characters of reasoning at the median). Sticky but not forced, as the web holds it: a reader who scrolls up inside
 * it stays there.
 */
@Composable
internal fun LiveThinking(parent: String, text: String, startedTs: String? = null, open: (String) -> Unit) {
    var pinned by rememberSaveable(parent) { mutableStateOf<Boolean?>(null) }
    val expanded = pinned ?: false
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    if (startedTs != null) LaunchedEffect(startedTs) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    val l10n = LocalOrbitL10n.current
    val label = ThinkingSummary.liveLabel(text.length, startedTs, now, l10n)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        ThinkingFold(if (parent.isEmpty()) label else l10n.t(Sessions.transcriptSubagentLabel, mapOf("label" to label)), expanded) { pinned = !expanded }
        if (expanded) {
            val scroll = rememberScrollState()
            LaunchedEffect(scroll) {
                // Unmeasured, the box opens at its newest line; after that it follows only a reader still at the end.
                var end: Int? = null
                snapshotFlow { scroll.maxValue }.filter { it != Int.MAX_VALUE }.collect { max ->
                    if (end.let { it == null || scroll.value >= it - 1 }) scroll.scrollTo(max)
                    end = max
                }
            }
            CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant) {
                Box(Modifier.fillMaxWidth().heightIn(max = 160.dp).verticalScroll(scroll).testTag("thinking-live")) {
                    StreamingText(text, open, bodyStyle = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}
