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
import androidx.compose.ui.unit.dp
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
    var hits by remember(api) { mutableStateOf<List<JsonObject>?>(null) }
    var projects by remember(api) { mutableStateOf<List<JsonObject>?>(null) }
    var tasks by remember(api) { mutableStateOf<List<JsonObject>>(emptyList()) }
    val mentionQ = mention?.trim()
    LaunchedEffect(api, mentionQ) {
        val q = mentionQ ?: return@LaunchedEffect
        // A keystroke's worth of quiet before each search after the first.
        if (hits != null) delay(150)
        hits = read(hits.orEmpty()) { api.searchSessions(q) }
    }
    val hashOpen = hash != null
    LaunchedEffect(api, hashOpen) {
        if (hashOpen) projects = read(projects.orEmpty()) { api.sidebarProjects() }
    }
    val hashQ = hash?.trim()
    LaunchedEffect(api, hashQ) {
        if (hashQ.isNullOrEmpty()) { tasks = emptyList(); return@LaunchedEffect }
        delay(150)
        tasks = read(tasks) { api.searchTasks(hashQ) }
    }
    val now = System.currentTimeMillis()
    return when {
        mention != null && mention != dismissed -> {
            val rows = ComposerRefs.sessionRows(hits.orEmpty(), sessionId, now)
            val loading = hits == null
            RefMenu(if (mention.isBlank()) "Recent sessions" else "Sessions", mention, rows, loading)
                .takeIf { rows.isNotEmpty() || loading || ComposerRefs.showsEmpty(mention) }
        }
        hash != null && hash != dismissed -> {
            val rows = ComposerRefs.projectRows(projects.orEmpty(), ownProjectId, hash, tasks, now)
            val loading = projects == null
            // A blank `#` with no open project shows nothing: there is nothing to pick and nothing typed.
            RefMenu(if (hash.isBlank()) "Projects" else "Projects and tasks", hash, rows, loading)
                .takeIf { rows.isNotEmpty() || loading || (hash.isNotBlank() && ComposerRefs.showsEmpty(hash)) }
        }
        else -> null
    }
}

/** A read that failed lists what was there before, so the menu says nothing matches rather than spinning on. */
private suspend fun <T> read(fallback: T, block: suspend () -> T): T =
    try { block() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { fallback }

/** The popup above the composer's card (board docs/mocks/session-at-references/board-at-menu.html; iPhone frame 04): one list of rows,
 * not the `/` command list. Three placeholder rows while the first answer is out; the "nothing matches" line when there is none. */
@Composable
internal fun ComposerRefMenu(menu: RefMenu, pick: (ComposerRefs.Row) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(shape).background(composerCardColor())
        .border(1.dp, colors.onSurface.copy(alpha = 0.12f), shape).padding(vertical = 6.dp).testTag("composer-ref-menu")) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(menu.heading, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
            menu.query.trim().takeIf { it.isNotEmpty() }?.let {
                Text("matching “$it”", style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        when {
            menu.loading && menu.rows.isEmpty() -> repeat(3) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp).height(40.dp).clip(RoundedCornerShape(8.dp))
                    .background(colors.surfaceVariant).testTag("composer-ref-placeholder"))
            }
            menu.rows.isEmpty() -> Text(ComposerRefs.NOTHING_MATCHES, Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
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

/** The chips painted in the box: the brand colour on a light wash of it. Colour only — every character stays where it is, so the caret
 * and the text the keyboard edits are the box's own. */
internal class ChipTransformation(private val refs: Map<String, PickedReference>, private val brand: Color) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        if (refs.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        val styled = buildAnnotatedString {
            append(text)
            ComposerRefs.segments(text.text, refs).filter { it.ref != null }.forEach {
                addStyle(SpanStyle(color = brand, background = brand.copy(alpha = 0.12f)), it.start, it.end)
            }
        }
        return TransformedText(styled, OffsetMapping.Identity)
    }
    override fun equals(other: Any?) = other is ChipTransformation && other.refs == refs && other.brand == brand
    override fun hashCode() = refs.hashCode() * 31 + brand.hashCode()
}
