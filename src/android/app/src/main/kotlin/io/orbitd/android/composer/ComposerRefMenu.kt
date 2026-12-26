package io.orbitd.android.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject

/** The `@` or `#` popup the draft before the caret opens: its heading, the query, the rows, and whether the first answer is still out. */
internal data class RefMenu(val heading: String, val query: String, val rows: List<ComposerRefs.Row>, val loading: Boolean)

/**
 * Reads what the menu lists as the person types (web SessionComposer's `@` and `#` blocks): `@` searches sessions, a blank one answering
 * the most recent; `#` reads the open projects once, and tasks once something is typed. Null while no menu is open — or after Esc
 * [dismissed] the query being typed.
 */
@Composable
internal fun rememberRefMenu(api: ComposerApi, before: String?, refs: Map<String, PickedReference>, sessionId: String, ownProjectId: String?,
    dismissed: String?): RefMenu? {
    val mention = before?.let { ComposerRefs.token(it, '@', refs) }
    val hash = before?.let { ComposerRefs.token(it, '#', refs) }
    // Each answer is kept under the query it answers, as web's query cache keys it: a menu lists only its own query's answer, and
    // placeholder rows until that is in, never the last query's rows under the new one's heading.
    val hits = remember(api) { mutableStateMapOf<String, List<JsonObject>>() }
    var projects by remember(api) { mutableStateOf<List<JsonObject>?>(null) }
    val tasks = remember(api) { mutableStateMapOf<String, List<JsonObject>>() }
    val mentionQ = mention?.trim()
    LaunchedEffect(api, mentionQ) {
        val q = mentionQ ?: return@LaunchedEffect
        // A keystroke's worth of quiet before each search after the first.
        if (q !in hits && hits.isNotEmpty()) delay(150)
        hits[q] = read(hits[q].orEmpty()) { api.searchSessions(q) }
    }
    val hashOpen = hash != null
    LaunchedEffect(api, hashOpen) {
        if (hashOpen) projects = read(projects.orEmpty()) { api.sidebarProjects() }
    }
    val hashQ = hash?.trim()
    LaunchedEffect(api, hashQ) {
        if (hashQ.isNullOrEmpty()) return@LaunchedEffect
        if (hashQ !in tasks) delay(150)
        tasks[hashQ] = read(tasks[hashQ].orEmpty()) { api.searchTasks(hashQ) }
    }
    val now = System.currentTimeMillis()
    val l10n = LocalOrbitL10n.current
    return when {
        mention != null && mention != dismissed -> {
            val answer = hits[mention.trim()]
            val rows = ComposerRefs.sessionRows(answer.orEmpty(), sessionId, now, l10n)
            val loading = answer == null
            RefMenu(l10n.t(if (mention.isBlank()) Sessions.listRecentSessions else Sessions.title), mention, rows, loading)
                .takeIf { rows.isNotEmpty() || loading || ComposerRefs.showsEmpty(mention) }
        }
        hash != null && hash != dismissed -> {
            val rows = ComposerRefs.projectRows(projects.orEmpty(), ownProjectId, hash, tasks[hash.trim()].orEmpty(), now, l10n)
            val loading = projects == null
            // A blank `#` with no open project shows nothing: there is nothing to pick and nothing typed.
            RefMenu(l10n.t(if (hash.isBlank()) Common.navProjects else Sessions.composerRefProjectsAndTasks), hash, rows, loading)
                .takeIf { rows.isNotEmpty() || loading || (hash.isNotBlank() && ComposerRefs.showsEmpty(hash)) }
        }
        else -> null
    }
}

/** A read that failed lists what was there before, so the menu says nothing matches rather than spinning on. */
private suspend fun <T> read(fallback: T, block: suspend () -> T): T =
    try { block() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { fallback }

/** Placed where the card's top edge is: the menu is drawn over the conversation above it, as web's is, so it never takes height from the
 * composer — which the page caps at 65% of the room above the keyboard (ComposerFold) — and the card keeps its text line. Not focusable:
 * the box keeps the keyboard while a row is tapped. */
@Composable
internal fun ComposerRefMenuAbove(menu: RefMenu, pick: (ComposerRefs.Row) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val width = maxWidth
        Popup(popupPositionProvider = AboveAnchor, properties = PopupProperties(focusable = false)) {
            ComposerRefMenu(menu, pick, Modifier.width(width))
        }
    }
}

private object AboveAnchor : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize) =
        IntOffset(anchorBounds.left, maxOf(0, anchorBounds.top - popupContentSize.height))
}

/** The popup above the composer's card (board docs/mocks/session-at-references/board-at-menu.html; iPhone frame 04): one list of rows,
 * not the `/` command list. Three placeholder rows while the first answer is out; the "nothing matches" line when there is none. */
@Composable
internal fun ComposerRefMenu(menu: RefMenu, pick: (ComposerRefs.Row) -> Unit, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    val l10n = LocalOrbitL10n.current
    val shape = RoundedCornerShape(16.dp)
    Column(modifier.padding(bottom = 6.dp).clip(shape).background(composerCardColor())
        .border(1.dp, colors.onSurface.copy(alpha = 0.12f), shape).padding(vertical = 6.dp).testTag("composer-ref-menu")) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(menu.heading, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
            menu.query.trim().takeIf { it.isNotEmpty() }?.let {
                Text(l10n.t(Sessions.composerRefMatchingQuery, mapOf("query" to it)), style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        when {
            menu.loading && menu.rows.isEmpty() -> repeat(3) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp).height(40.dp).clip(RoundedCornerShape(8.dp))
                    .background(colors.surfaceVariant).testTag("composer-ref-placeholder"))
            }
            menu.rows.isEmpty() -> Text(l10n.t(Sessions.composerRefNothing), Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
            // The keyboard leaves room for about three rows; the rest scroll.
            else -> Column(Modifier.heightIn(max = 210.dp).verticalScroll(rememberScrollState())) {
                menu.rows.forEach { row -> RefMenuRow(row, menu.query) { pick(row) } }
            }
        }
    }
}

@Composable
private fun RefMenuRow(row: ComposerRefs.Row, query: String, pick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val tone = toneColor(row.tone)
    Row(Modifier.fillMaxWidth().clickable(onClick = pick).padding(horizontal = 14.dp, vertical = 8.dp).testTag("composer-ref-row"),
        verticalAlignment = Alignment.CenterVertically) {
        // A session is a round mark, a project or task a square one, so the two never read alike.
        Box(Modifier.size(9.dp).clip(if (row.round) CircleShape else RoundedCornerShape(2.dp)).background(tone))
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(marked(row.title, query, colors.primary), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (row.sub.isNotEmpty()) Text(row.sub, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Column(Modifier.padding(start = 10.dp), horizontalAlignment = Alignment.End) {
            row.state?.let { Text(it, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = tone) }
            row.time?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant) }
        }
    }
}

/** Blue Running, red Failed, amber Waiting on you, grey otherwise. */
@Composable
private fun toneColor(tone: ComposerRefs.Tone): Color = when (tone) {
    ComposerRefs.Tone.RUN -> LocalOrbitColors.current.running
    ComposerRefs.Tone.FAIL -> MaterialTheme.colorScheme.error
    ComposerRefs.Tone.WAIT -> LocalOrbitColors.current.needsYou
    ComposerRefs.Tone.IDLE -> MaterialTheme.colorScheme.outline.copy(alpha = 0.6f)
}

/** The title with the query's letters bold in the brand colour. */
private fun marked(title: String, query: String, brand: Color): AnnotatedString = buildAnnotatedString {
    val range = ComposerRefs.matched(title, query)
    if (range == null) { append(title); return@buildAnnotatedString }
    append(title.substring(0, range.first))
    withStyle(SpanStyle(color = brand, fontWeight = FontWeight.SemiBold)) { append(title.substring(range.first, range.last + 1)) }
    append(title.substring(range.last + 1))
}

/** Visual span of one composer chip's unpainted sigil slot in [ChipTransformation]'s transformed text. */
internal data class VisualChip(val sigilStart: Int, val sigilEnd: Int, val kind: ReferenceKind)

/**
 * The chips painted in the box (web `.composer-chip` parity): blue text after the kind's icon,
 * with no pill. Each chip's `@`/`#` sigil expands visually to `<sigil>\u00A0` in transparent ink so
 * the composer can paint the kind's vector icon over that slot without shifting the backing text or
 * breaking caret/selection offsets.
 */
internal class ChipTransformation(private val refs: Map<String, PickedReference>, private val brand: Color) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        if (refs.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        val segs = ComposerRefs.segments(text.text, refs)
        val sigilOrigOffsets = segs.filter { it.ref != null && it.end - it.start >= 2 }.map { it.start }.toIntArray()
        if (sigilOrigOffsets.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        val styled = buildAnnotatedString {
            for (seg in segs) {
                val ref = seg.ref
                if (ref == null || seg.end - seg.start < 2) {
                    append(text.text.substring(seg.start, seg.end))
                } else {
                    withStyle(SpanStyle(color = Color.Transparent)) {
                        append(text.text[seg.start])
                        append('\u00A0')
                    }
                    withStyle(SpanStyle(color = brand)) {
                        append(text.text.substring(seg.start + 1, seg.end))
                    }
                }
            }
        }
        val origLen = text.length
        val transLen = styled.length
        val mapping = object : OffsetMapping {
            override fun originalToTransformed(offset: Int): Int {
                val o = offset.coerceIn(0, origLen)
                var shift = 0
                for (s in sigilOrigOffsets) {
                    if (s < o) shift++ else break
                }
                return (o + shift).coerceIn(0, transLen)
            }

            override fun transformedToOriginal(offset: Int): Int {
                val t = offset.coerceIn(0, transLen)
                var shift = 0
                for (s in sigilOrigOffsets) {
                    if (s + shift + 1 < t) shift++ else break
                }
                return (t - shift).coerceIn(0, origLen)
            }
        }
        return TransformedText(styled, mapping)
    }

    override fun equals(other: Any?) = other is ChipTransformation && other.refs == refs && other.brand == brand
    override fun hashCode() = refs.hashCode() * 31 + brand.hashCode()

    companion object {
        /** Visual `[sigilStart, sigilEnd)` spans in transformed text coordinates for drawing each chip's kind icon. */
        fun visualChips(text: String, refs: Map<String, PickedReference>): List<VisualChip> {
            if (refs.isEmpty() || text.isEmpty()) return emptyList()
            val out = mutableListOf<VisualChip>()
            var shift = 0
            for (seg in ComposerRefs.segments(text, refs)) {
                val ref = seg.ref ?: continue
                if (seg.end - seg.start < 2) continue
                val start = seg.start + shift
                out += VisualChip(sigilStart = start, sigilEnd = start + 2, kind = ref.kind)
                shift++
            }
            return out
        }
    }
}
