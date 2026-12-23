package io.orbitd.android.wiki

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.directory.StatusMessage
import io.orbitd.android.text.SessionFindLogic

// The wiki search's results (docs/wiki-page-search-design.md): the documents' sections, then the entries, as OrbitKit
// `WikiSearchLogic` and iOS `WikiSearchResults` list them under the home's search line.

/** Word for word OrbitKit's `WikiSearchCopy`, which its tests hold to the web's. */
internal object WikiSearchCopy {
    const val documents = "Documents"
    const val entries = "Entries"
    const val failed = "Search failed"
    /** The documents were left out of the search: a path, or a query too short for them. */
    const val pathOnly = "Entries only: a file path does not search documents."
    const val tooShort = "Entries only: type more to search documents."
    fun showAll(sent: Int, total: Int) = if (sent < total) "Show top $sent of $total sections" else "Show all $total sections"
    fun top(sent: Int, total: Int) = "Top $sent of $total sections"
}

internal object WikiSearchLogic {
    /** How many sections show before "Show all". */
    const val DOCS_FIRST = 5

    fun docs(answer: WikiSearchResponse?, all: Boolean): List<WikiDocSearchHit> =
        answer?.docs?.hits.orEmpty().let { if (all) it else it.take(DOCS_FIRST) }

    /** The row that opens the rest of the sections, while some that were sent are not on show. */
    fun more(answer: WikiSearchResponse?, all: Boolean): String? {
        val sent = answer?.docs?.hits.orEmpty().size
        return if (all || sent <= DOCS_FIRST) null else WikiSearchCopy.showAll(sent, maxOf(answer?.docs?.total ?: 0, sent))
    }

    /** What to say when only entries were searched; null when the documents were too, or the server predates them. */
    fun entriesOnly(answer: WikiSearchResponse?, query: String): String? =
        if (answer?.docs?.searched != false) null else if ('/' in query) WikiSearchCopy.pathOnly else WikiSearchCopy.tooShort

    /** That more sections matched than were sent, once every one sent is on show. */
    fun capped(answer: WikiSearchResponse?, all: Boolean): String? {
        val docs = answer?.docs ?: return null
        val sent = docs.hits.orEmpty().size
        val total = docs.total ?: return null
        return if (sent < total && (all || sent <= DOCS_FIRST)) WikiSearchCopy.top(sent, total) else null
    }
}

/** A search's results, as the home's list draws them. [query] is the one that was answered. */
internal fun LazyListScope.wikiSearchResults(answer: WikiSearchResponse, query: String, all: Boolean, showAll: () -> Unit,
    openEntry: (String) -> Unit, openSection: (WikiDocSearchHit) -> Unit) {
    val docs = WikiSearchLogic.docs(answer, all)
    val entries = answer.hits.orEmpty()
    if (docs.isEmpty() && entries.isEmpty()) item(key = "no-results") {
        // iOS's system `ContentUnavailableView.search(text:)`, in its English words.
        StatusMessage("No Results for “$query”", "Check the spelling or try a new search.")
    }
    if (docs.isNotEmpty()) {
        item(key = "search-docs") { WikiBandHeader(WikiSearchCopy.documents, count = answer.docs?.total) }
        items(docs, key = { "doc:${it.docSlug}#${it.sectionKey}" }) { hit ->
            WikiRowButton("wiki-doc-hit:${hit.docSlug}#${hit.sectionKey}", onClick = { openSection(hit) }) { WikiDocHitLabel(hit, answer.docs?.words.orEmpty()) }
        }
        WikiSearchLogic.more(answer, all)?.let { text ->
            item(key = "search-more") {
                WikiRowButton("wiki-search-more", onClick = showAll) { Text(text, style = WikiType.subtext, color = MaterialTheme.colorScheme.primary) }
            }
        }
        WikiSearchLogic.capped(answer, all)?.let { text -> item(key = "search-capped") { WikiEmptyLine(text) } }
    }
    if (entries.isNotEmpty()) {
        item(key = "search-entries") { WikiBandHeader(WikiSearchCopy.entries, count = entries.size) }
        items(entries, key = { "hit:${it.id}" }) { hit ->
            WikiRowButton("wiki-hit:${hit.id}", onClick = { openEntry(hit.id) }) {
                WikiRowLabel(hit.title ?: hit.id, detail = listOf(WikiCopy.kindLabel(hit.kind), hit.summary ?: "").filter { it.isNotEmpty() }.joinToString(" · "))
            }
        }
    }
    WikiSearchLogic.entriesOnly(answer, query)?.let { text -> item(key = "search-entries-only") { WikiEmptyLine(text) } }
}

/** A section: its document and title, and the sentence that matched with the server's words marked. */
@Composable
private fun WikiDocHitLabel(hit: WikiDocSearchHit, words: List<String>) {
    val quiet = WikiPalette.secondary
    val marked = SpanStyle(color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
    Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(painterResource(R.drawable.ic_doc_text), null, Modifier.padding(top = 2.dp).size(18.dp), tint = quiet)
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(buildAnnotatedString {
                append(hit.docTitle)
                withStyle(SpanStyle(color = quiet)) { append(" › ") }
                append(hit.sectionTitle)
            }, style = WikiType.prose, maxLines = 2, overflow = TextOverflow.Ellipsis)
            hit.snippet?.let { snippet ->
                Text(buildAnnotatedString {
                    for (part in SessionFindLogic.splitHighlight(snippet, words.joinToString(" ")))
                        if (part.match) withStyle(marked) { append(part.text) } else append(part.text)
                }, style = WikiType.subtext, color = quiet, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
