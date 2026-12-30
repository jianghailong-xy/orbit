package io.orbitd.android.wiki

import android.icu.text.Collator
import android.icu.text.Transliterator
import android.icu.util.ULocale
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import io.orbitd.android.core.teams.TeamAccounts
import java.net.URLEncoder
import java.time.ZoneId

// The reading pages' derivations, ported from OrbitKit `WikiArticleLogic` and `WikiDocLogic`.

internal object WikiArticleLogic {
    /** An article page's sections, top to bottom — the web phone's order (`WIKI_ARTICLE_SECTIONS`), and the one the
     * native page iterates. */
    enum class Section { CRUMB, TITLE, TAGS, UPDATED, BODY, FOOTNOTES, ENTRIES; val raw: String get() = name.lowercase() }

    /** The index letter bar: A to Z, then `#`. */
    val indexLetters: List<String> = ('A'..'Z').map(Char::toString) + "#"
    /** The subtopic articles Browse shows of a topic before `N more`, on the phone. */
    const val browseShown = 5

    data class DirectoryTopic(val slug: String, val title: String, val count: Int?, val parts: List<Part>) {
        data class Part(val part: Int, val title: String)
    }
    data class DirectoryGroup(val key: String, val title: String, val topics: List<DirectoryTopic>)

    /** The server's categories in its order, under its titles, with their topics, an empty one left out, the uncategorized
     * last under `Other` — keyed with the empty string, which no category of the server's is. */
    fun directoryGroups(directory: WikiArticleDirectory, l10n: OrbitL10n = wikiEnL10n): List<DirectoryGroup> {
        fun row(topic: WikiArticleDirectory.Topic) = DirectoryTopic(topic.slug, topic.title?.takeIf { it.isNotEmpty() } ?: topic.slug,
            topic.article?.let { it.entryCount ?: 0 }, topic.parts.orEmpty().map { DirectoryTopic.Part(it.part, it.title ?: "") })
        val groups = directory.categories.orEmpty().mapNotNull { category ->
            val topics = category.topics.orEmpty()
            if (topics.isEmpty()) null else DirectoryGroup(category.key, category.title?.takeIf { it.isNotEmpty() } ?: category.key, topics.map(::row))
        }.toMutableList()
        val other = directory.uncategorized.orEmpty()
        if (other.isNotEmpty()) groups += DirectoryGroup("", WikiArticleCopy.other(l10n), other.map(::row))
        return groups
    }

    data class BrowseTopic(val slug: String, val title: String, val description: String?, val entries: Int, val articles: Int,
        val parts: List<WikiArticlePartRef>, val hasArticle: Boolean)
    data class BrowseCategory(val key: String, val title: String, val topics: Int, val articles: Int, val entries: Int, val rows: List<BrowseTopic>)

    fun browseCategories(directory: WikiArticleDirectory, l10n: OrbitL10n = wikiEnL10n): List<BrowseCategory> {
        val all = directory.categories.orEmpty().flatMap { it.topics.orEmpty() } + directory.uncategorized.orEmpty()
        val bySlug = LinkedHashMap<String, WikiArticleDirectory.Topic>().apply { all.forEach { putIfAbsent(it.slug, it) } }
        return directoryGroups(directory, l10n).map { group ->
            val rows = group.topics.mapNotNull { row ->
                val topic = bySlug[row.slug] ?: return@mapNotNull null
                val parts = topic.parts.orEmpty()
                BrowseTopic(topic.slug, row.title, topic.description, topic.article?.entryCount ?: 0,
                    (if (topic.article == null) 0 else 1) + parts.size, parts, topic.article != null)
            }
            BrowseCategory(group.key, group.title, rows.size, rows.sumOf { it.articles }, rows.sumOf { it.entries }, rows)
        }
    }
    data class Totals(val articles: Int, val topics: Int, val entries: Int)
    fun browseTotals(categories: List<BrowseCategory>) =
        Totals(categories.sumOf { it.articles }, categories.sumOf { it.topics }, categories.sumOf { it.entries })

    fun isHan(codePoint: Int) = codePoint in 0x3400..0x4DBF || codePoint in 0x4E00..0x9FFF ||
        codePoint in 0xF900..0xFAFF || codePoint in 0x20000..0x2FFFF

    private val pinyin by lazy { Transliterator.getInstance("Han-Latin; Latin-ASCII") }
    private val collator by lazy { Collator.getInstance(ULocale("zh@collation=pinyin")) }

    /** Its first letter, a Chinese first character's pinyin initial, or `#` (web `wikiIndexInitial`). */
    fun indexInitial(title: String): String {
        val trimmed = title.trim()
        if (trimmed.isEmpty()) return "#"
        val first = trimmed.codePointAt(0)
        if (first < 128 && Character.isLetter(first)) return String(Character.toChars(first)).uppercase()
        if (!isHan(first)) return "#"
        val letter = pinyin.transliterate(String(Character.toChars(first))).firstOrNull() ?: return "#"
        return if (letter.code < 128 && letter.isLetter()) letter.uppercase() else "#"
    }
    /** Chinese by pinyin, the Latin letters after the Chinese of the same letter (`zh-u-co-pinyin`). */
    fun pinyinOrder(a: String, b: String): Int = collator.compare(a, b)

    data class IndexGroup<T>(val letter: String, val items: List<T>)

    fun indexGroups(items: List<WikiArticleIndex.Item>): List<IndexGroup<WikiArticleIndex.Item>> {
        val sorted = items.sortedWith { a, b ->
            val order = pinyinOrder(a.title ?: "", b.title ?: "")
            when {
                order != 0 -> order
                a.topic.slug != b.topic.slug -> a.topic.slug.compareTo(b.topic.slug)
                else -> a.part.compareTo(b.part)
            }
        }
        val byLetter = sorted.groupBy { indexInitial(it.title ?: "") }
        return indexLetters.mapNotNull { letter -> byLetter[letter]?.let { IndexGroup(letter, it) } }
    }
    fun indexMeta(item: WikiArticleIndex.Item, l10n: OrbitL10n = wikiEnL10n): String =
        if (item.part == 0) WikiArticleCopy.topicOverview(l10n)
        else "${item.topic.title ?: item.topic.slug} · ${WikiArticleCopy.entryCount(item.entryCount ?: 0, l10n)}"

    data class Segment(val kind: Kind, val text: String) { enum class Kind { TEXT, CODE, STRONG } }

    /** Backticked code and `**strong**` words, nothing else; an unpaired mark stays the character it is. */
    fun segments(text: String): List<Segment> {
        val out = mutableListOf<Segment>()
        fun push(kind: Segment.Kind, value: String) {
            if (value.isEmpty()) return
            val last = out.lastOrNull()
            if (kind == Segment.Kind.TEXT && last?.kind == Segment.Kind.TEXT) out[out.lastIndex] = Segment(Segment.Kind.TEXT, last.text + value)
            else out += Segment(kind, value)
        }
        var at = 0
        while (at < text.length) {
            if (text[at] == '`') {
                val end = text.indexOf('`', at + 1)
                if (end > at + 1) { push(Segment.Kind.CODE, text.substring(at + 1, end)); at = end + 1; continue }
            }
            if (at + 1 < text.length && text[at] == '*' && text[at + 1] == '*') {
                val end = text.indexOf("**", at + 2)
                if (end > at + 2) { push(Segment.Kind.STRONG, text.substring(at + 2, end)); at = end + 2; continue }
            }
            push(Segment.Kind.TEXT, text[at].toString()); at++
        }
        return out
    }

    private val kindCountKeys = listOf(
        "principle" to Wiki.kindCountPrinciple, "convention" to Wiki.kindCountConvention,
        "decision" to Wiki.kindCountDecision, "pitfall" to Wiki.kindCountPitfall,
        "recipe" to Wiki.kindCountRecipe, "concept" to Wiki.kindCountConcept,
        "assumption" to Wiki.kindCountAssumption,
    )
    fun kindTags(kinds: List<String?>, l10n: OrbitL10n = wikiEnL10n): List<String> = kindCountKeys.mapNotNull { (kind, key) ->
        val n = kinds.count { it == kind }
        if (n == 0) null else l10n.t(key, mapOf("count" to n, "formatted" to WikiArticleCopy.count(n, l10n)))
    }

    data class EntryGroupKind(val title: String, val note: String, val kinds: List<String>)
    fun entryGroupKinds(l10n: OrbitL10n = wikiEnL10n) = listOf(
        EntryGroupKind(WikiArticleCopy.groupPrinciples(l10n), WikiArticleCopy.notePrinciples(l10n), listOf("principle", "convention")),
        EntryGroupKind(WikiArticleCopy.groupDecisions(l10n), WikiArticleCopy.noteDecisions(l10n), listOf("decision")),
        EntryGroupKind(WikiArticleCopy.groupPitfalls(l10n), WikiArticleCopy.notePitfalls(l10n), listOf("pitfall")),
        EntryGroupKind(WikiArticleCopy.groupRecipes(l10n), WikiArticleCopy.noteRecipes(l10n), listOf("recipe")),
        EntryGroupKind(WikiArticleCopy.groupConcepts(l10n), WikiArticleCopy.noteConcepts(l10n), listOf("concept")),
    )
    val entryGroupKinds: List<EntryGroupKind> get() = entryGroupKinds(wikiEnL10n)
    data class EntryGroup(val title: String, val note: String, val entries: List<WikiEntry>)

    /** Each group leads with the entries the article cites, in footnote order, then the rest newest first. */
    fun entryGroups(entries: List<WikiEntry>, cited: List<String>, l10n: OrbitL10n = wikiEnL10n): List<EntryGroup> {
        val rank = mutableMapOf<String, Int>()
        cited.forEachIndexed { i, id -> rank.putIfAbsent(wikiKey(id), i) }
        return entryGroupKinds(l10n).mapNotNull { group ->
            val held = entries.filter { it.kind in group.kinds }
            val first = held.filter { rank[wikiKey(it.id)] != null }.sortedBy { rank.getValue(wikiKey(it.id)) }
            val rest = held.filter { rank[wikiKey(it.id)] == null }.sortedWith(WikiLogic::changedFirst)
            val all = first + rest
            if (all.isEmpty()) null else EntryGroup(group.title, group.note, all)
        }
    }
    /** A turn cited from its session names that session (`wikiSourceCounts`). */
    fun sourceCounts(sources: List<WikiSource>): Pair<Int, Int> {
        val sessions = sources.filter { it.kind == "turn" && it.locator["turnId"].text() != null }.mapNotNull { it.ref }.toSet()
        return sources.size to sessions.size
    }
}

internal object WikiDocLogic {
    /** A document page's blocks, top to bottom — the web phone's order (`WIKI_DOC_SECTIONS`), and the one the native
     * page iterates. */
    enum class Section { CRUMB, TITLE, TAGS, UPDATED, REVIEW, SCOPE, BODY, FOOTNOTES, ENTRIES; val raw: String get() = name.lowercase() }
    /** The footnote card's parts, top to bottom — the sheet's (`WIKI_FOOTNOTE_CARD_PARTS`). */
    enum class CardPart { HEAD, QUOTE, PROBLEM, PLACE, VIA, OPEN; val raw: String get() = name.lowercase() }

    private fun counted(key: String, n: Int, l10n: OrbitL10n) = l10n.t(key, mapOf("count" to n, "formatted" to WikiArticleCopy.count(n, l10n)))
    private val quoteGroups = listOf(
        setOf("turn", "event", "tool_call") to Wiki.quoteSession,
        setOf("design_doc", "code", "contract") to Wiki.quoteCodeDoc,
        setOf("task", "task_comment") to Wiki.quoteTask,
        setOf("approval", "owner_decision", "merge_receipt") to Wiki.quoteRecord,
        setOf("note") to Wiki.quoteNote,
    )
    fun quoteCounts(footnotes: List<WikiDocFootnote>, l10n: OrbitL10n = wikiEnL10n) = quoteGroups.mapNotNull { (kinds, key) ->
        val n = footnotes.count { it.kind in kinds }
        if (n > 0) counted(key, n, l10n) else null
    }
    fun tags(doc: WikiDoc, l10n: OrbitL10n = wikiEnL10n): List<String> {
        val footnotes = doc.footnotes.orEmpty()
        val tags = mutableListOf(counted(Wiki.sectionCount, doc.sections.orEmpty().size, l10n))
        if (footnotes.isNotEmpty()) tags += listOf(counted(Wiki.footnoteCount, footnotes.size, l10n)) + quoteCounts(footnotes, l10n)
        return tags
    }
    fun updatedParts(doc: WikiDoc, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): List<String> {
        if (!doc.written) return emptyList()
        val day = doc.updatedAt?.let { WikiModeLogic.monthDay(it, zone, l10n) } ?: ""
        val updated = doc.repoSha?.let { l10n.t(Wiki.docUpdatedAt, mapOf("day" to day, "ref" to WikiLogic.shortSha(it))) }
            ?: l10n.t(Wiki.docUpdated, mapOf("day" to day))
        val version = doc.writtenFromPlanVersion ?: doc.planVersion ?: 0
        return listOf(updated, l10n.t(Wiki.docWrittenByPlan, mapOf("by" to WikiCopy.historyMaintenance(l10n), "version" to version)),
            counted(Wiki.sentenceCount, doc.counts?.sentences ?: 0, l10n))
    }
    fun updatedWarn(doc: WikiDoc, l10n: OrbitL10n = wikiEnL10n): String? {
        if (!doc.written || doc.status == "needs_review") return null
        val parts = mutableListOf<String>()
        doc.counts?.unsourced?.takeIf { it > 0 }?.let { parts += l10n.t(Wiki.docWithoutSource, mapOf("count" to WikiArticleCopy.count(it, l10n))) }
        doc.counts?.unverified?.takeIf { it > 0 }?.let { parts += l10n.t(Wiki.docNotVerifiedCount, mapOf("count" to WikiArticleCopy.count(it, l10n))) }
        return if (parts.isEmpty()) null else parts.joinToString(" · ")
    }
    const val needsReviewThreshold = "5%"
    fun needsReviewText(doc: WikiDoc, l10n: OrbitL10n = wikiEnL10n): String {
        val counts = doc.counts
        val marked = (counts?.unsourced ?: 0) + (counts?.unverified ?: 0)
        val share = "%.1f".format(java.util.Locale.ROOT, Math.round((doc.unsourcedShare ?: 0.0) * 1000) / 10.0)
        return l10n.t(Wiki.docNeedsReviewText, mapOf(
            "marked" to WikiArticleCopy.count(marked, l10n),
            "sentences" to counted(Wiki.sentenceCount, counts?.sentences ?: 0, l10n),
            "share" to share,
            "threshold" to needsReviewThreshold,
        ))
    }

    enum class Mark {
        UNSOURCED, UNVERIFIED, WITHDRAWN;
        fun label(l10n: OrbitL10n = wikiEnL10n): String = when (this) {
            UNSOURCED -> WikiDocCopy.noSource(l10n)
            UNVERIFIED -> WikiDocCopy.notVerified(l10n)
            WITHDRAWN -> WikiDocCopy.withdrawn(l10n)
        }
        val label: String get() = label(wikiEnL10n)
    }
    fun mark(sentence: WikiDocSentence) = when (sentence.status) {
        "unsourced" -> Mark.UNSOURCED; "unverified" -> Mark.UNVERIFIED; "withdrawn" -> Mark.WITHDRAWN; else -> null
    }
    data class Legend(val mark: Mark, val label: String, val count: Int)
    fun legend(doc: WikiDoc, l10n: OrbitL10n = wikiEnL10n): List<Legend> = Mark.entries.mapNotNull { mark ->
        val n = when (mark) { Mark.UNSOURCED -> doc.counts?.unsourced; Mark.UNVERIFIED -> doc.counts?.unverified; Mark.WITHDRAWN -> doc.counts?.withdrawn } ?: 0
        if (n > 0) Legend(mark, mark.label(l10n), n) else null
    }
    fun rewriteNote(sections: List<WikiDocSection>, l10n: OrbitL10n = wikiEnL10n): String? {
        val stale = sections.filter { it.stale == true }.mapNotNull { it.number }
        return if (stale.isEmpty()) null else l10n.t(Wiki.docRewriteNote, mapOf("sections" to WikiDocCopy.sectionList(stale, l10n)))
    }
    fun notWrittenNote(written: Int?, total: Int?, l10n: OrbitL10n = wikiEnL10n): String {
        if (written != null && total != null) {
            return l10n.t(Wiki.docNotWrittenNoteCount, mapOf(
                "written" to WikiArticleCopy.count(written, l10n),
                "total" to total,
                "totalFormatted" to WikiArticleCopy.count(total, l10n),
            ))
        }
        return l10n.t(Wiki.docNotWrittenNote)
    }
    fun scopeCounts(doc: WikiDoc, l10n: OrbitL10n = wikiEnL10n) = listOf(doc.audience.orEmpty().size, doc.scopeIn.orEmpty().size, doc.scopeOut.orEmpty().size)
        .joinToString(" · ") { WikiArticleCopy.count(it, l10n) }
    fun scopeTarget(target: WikiDoc.Target) = "→ ${target.number ?: target.title ?: target.slug}"

    private fun originWord(note: WikiDocFootnote, l10n: OrbitL10n) = when (note.kind) {
        "code" -> l10n.t(Wiki.originCode); "design_doc" -> l10n.t(Wiki.originDesignDoc)
        "contract" -> l10n.t(Wiki.originContract); else -> l10n.t(Wiki.originRecord)
    }
    fun recordName(note: WikiDocFootnote, l10n: OrbitL10n = wikiEnL10n) = when (note.kind) {
        "turn" -> note.seq?.let { l10n.t(Wiki.recordTurnSeq, mapOf("seq" to it)) } ?: l10n.t(Wiki.recordTurn)
        "event" -> note.seq?.let { l10n.t(Wiki.recordEventSeq, mapOf("seq" to it)) } ?: l10n.t(Wiki.recordEvent)
        "tool_call" -> note.label?.let { l10n.t(Wiki.recordToolCallLabel, mapOf("label" to it)) } ?: l10n.t(Wiki.recordToolCall)
        "task" -> l10n.t(Wiki.recordTask); "task_comment" -> l10n.t(Wiki.recordComment)
        "approval" -> note.label?.let { l10n.t(Wiki.recordApprovalLabel, mapOf("label" to it)) } ?: l10n.t(Wiki.recordApproval)
        "owner_decision" -> l10n.t(Wiki.recordDecision); "merge_receipt" -> l10n.t(Wiki.recordMergeReceipt)
        "note" -> l10n.t(Wiki.recordNote); else -> l10n.t(Wiki.recordLines)
    }
    // A rejected entry keeps nobody: a team says a member rejected it.
    private fun withdrawClause(reason: String, l10n: OrbitL10n, reader: TeamAccounts.Reader?) = when (reason) {
        "rejected" -> reader?.decidedBy(null, l10n)?.let { l10n.t(Wiki.withdrawRejectedByMember, mapOf("name" to it)) } ?: l10n.t(Wiki.withdrawRejected)
        "retired" -> l10n.t(Wiki.withdrawRetired)
        "superseded" -> l10n.t(Wiki.withdrawSuperseded); "anchor_changed" -> l10n.t(Wiki.withdrawAnchorChanged)
        "anchor_missing" -> l10n.t(Wiki.withdrawAnchorMissing); else -> l10n.t(Wiki.withdrawLeft)
    }
    data class MarkNote(val title: String, val text: String, val see: Int?, val entryId: String?)
    fun markNote(sentence: WikiDocSentence, section: WikiDocSection, doc: WikiDoc, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n,
        reader: TeamAccounts.Reader? = null): MarkNote? {
        val number = section.number ?: 0
        return when (mark(sentence)) {
            Mark.UNSOURCED -> MarkNote(l10n.t(Wiki.markNoSourceTitle), l10n.t(Wiki.markNoSourceText, mapOf("section" to number)), null, null)
            Mark.UNVERIFIED -> {
                val notes = doc.footnotes.orEmpty().associateBy { it.n }
                val failed = sentence.notes.orEmpty().mapNotNull { notes[it] }.firstOrNull { it.verdict != "verified" }
                val text = when (failed?.verdict) {
                    "no_quote" -> l10n.t(Wiki.markNotVerifiedNoQuote, mapOf("origin" to originWord(failed, l10n)))
                    "not_found" -> l10n.t(Wiki.markNotVerifiedNotFound, mapOf("record" to recordName(failed, l10n)))
                    "unresolved" -> l10n.t(Wiki.markNotVerifiedUnresolved)
                    else -> l10n.t(Wiki.markNotVerifiedDefault)
                }
                MarkNote(l10n.t(Wiki.markNotVerifiedTitle), text, failed?.n, null)
            }
            Mark.WITHDRAWN -> {
                val withdrawn = sentence.withdrawn ?: return null
                if (withdrawn.reason == "out_of_scope") {
                    return MarkNote(l10n.t(Wiki.markWithdrawnTitle), l10n.t(Wiki.markWithdrawnOutOfScope, mapOf("section" to number)), null, null)
                }
                val entry = doc.entries.orEmpty().firstOrNull { it.id == withdrawn.entryId }
                val name = entry?.let { "「${it.title}」" } ?: l10n.t(Wiki.anEntryQuoteFallback)
                val day = withdrawn.at?.let { WikiModeLogic.monthDay(it, zone, l10n) }
                val clause = withdrawClause(withdrawn.reason, l10n, reader)
                val text = if (day != null) {
                    l10n.t(Wiki.markWithdrawnEntryOn, mapOf("name" to name, "clause" to clause, "day" to day, "section" to number))
                } else {
                    l10n.t(Wiki.markWithdrawnEntry, mapOf("name" to name, "clause" to clause, "section" to number))
                }
                MarkNote(l10n.t(Wiki.markWithdrawnTitle), text, null, withdrawn.entryId)
            }
            null -> null
        }
    }

    fun isRepo(note: WikiDocFootnote) = note.kind == "design_doc" || note.kind == "code" || note.kind == "contract"
    private fun eventSubLabel(label: String, l10n: OrbitL10n): String? = when (label) {
        "assistant" -> l10n.t(Wiki.fnSubAgentReply); "user" -> l10n.t(Wiki.fnSubUserMessage)
        "tool_use" -> l10n.t(Wiki.fnSubToolCall); "tool_result" -> l10n.t(Wiki.fnSubCommandOutput)
        "error" -> l10n.t(Wiki.fnSubError); "thinking" -> l10n.t(Wiki.fnSubThinking)
        "result" -> l10n.t(Wiki.fnSubRunResult); "status" -> l10n.t(Wiki.fnSubStatus); else -> null
    }
    fun subLabel(note: WikiDocFootnote, l10n: OrbitL10n = wikiEnL10n): String? = when (note.kind) {
        "turn" -> if (note.label == "steer") l10n.t(Wiki.fnSubSteer) else l10n.t(Wiki.fnSubUserMessage)
        "event" -> note.label?.let { eventSubLabel(it, l10n) }
        "tool_call" -> l10n.t(Wiki.fnSubCommandOutput)
        "task_comment" -> when (note.label) { "AGENT" -> l10n.t(Wiki.fnSubAgentComment); "USER" -> l10n.t(Wiki.fnSubYourComment); else -> null }
        else -> null
    }
    fun lineRange(start: Int?, end: Int?): String? = when {
        start == null -> null
        end != null && end != start -> "L$start–$end"
        else -> "L$start"
    }
    private fun repoWhere(note: WikiDocFootnote): String {
        val path = note.path ?: note.location ?: ""
        if (note.kind == "design_doc" && note.section != null) return "$path § ${note.section}"
        if (note.kind == "code" && note.symbol != null) return "$path · ${note.symbol}"
        return path
    }
    private fun recordParts(note: WikiDocFootnote, withProject: Boolean, zone: ZoneId, l10n: OrbitL10n): List<String> {
        val parts = mutableListOf<String>()
        when (note.kind) {
            "turn", "event", "tool_call", "approval" -> {
                note.sessionTitle?.let { parts += it }
                if (withProject) note.projectTitle?.let { parts += it }
            }
            "task", "task_comment" -> {
                note.taskTitle?.let { parts += it }
                if (withProject) note.projectTitle?.let { parts += it }
            }
            "merge_receipt" -> (note.taskTitle ?: note.sessionTitle)?.let { parts += it }
            "owner_decision" -> note.projectTitle?.let { parts += it }
            "note" -> return listOf(note.notePath ?: note.location ?: "")
        }
        parts += recordName(note, l10n)
        WikiDocCopy.monthDayTime(note.at, zone, l10n)?.let { parts += it }
        return parts
    }
    fun footnoteWhere(note: WikiDocFootnote, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n) =
        if (isRepo(note)) repoWhere(note) else recordParts(note, false, zone, l10n).joinToString(" · ")
    fun footnotePlace(note: WikiDocFootnote, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String {
        if (isRepo(note)) return lineRange(note.lineStart, note.lineEnd)?.let { "${repoWhere(note)} · $it" } ?: repoWhere(note)
        return recordParts(note, true, zone, l10n).joinToString(" · ")
    }
    fun githubRepo(repoUrlNorm: String?): String? {
        val match = Regex("^github\\.com/([^/\\s]+)/([^/\\s]+?)(?:\\.git)?/?$").matchEntire(repoUrlNorm ?: return null) ?: return null
        return "https://github.com/${match.groupValues[1]}/${match.groupValues[2]}"
    }

    sealed interface OpenTarget {
        data class SessionRecord(val session: String, val record: String) : OpenTarget
        data class Task(val id: String) : OpenTarget
        data class Session(val id: String) : OpenTarget
        data class Project(val id: String) : OpenTarget
        data class External(val url: String) : OpenTarget
    }
    data class FootnoteOpen(val label: String, val target: OpenTarget)

    private fun uriComponent(segment: String) = URLEncoder.encode(segment, "UTF-8").replace("+", "%20")
        .replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%7E", "~")

    fun footnoteOpen(note: WikiDocFootnote, github: String?, l10n: OrbitL10n = wikiEnL10n): FootnoteOpen? {
        if (isRepo(note)) {
            val path = note.path; val sha = note.sha
            if (github == null || path == null || sha == null) return null
            var lines = ""
            note.lineStart?.let { start -> lines = "#L$start"; note.lineEnd?.takeIf { it != start }?.let { lines += "-L$it" } }
            val encoded = path.split('/').joinToString("/") { uriComponent(it) }
            return FootnoteOpen(l10n.t(Wiki.openOnGithub, mapOf("ref" to WikiLogic.shortSha(sha))), OpenTarget.External("$github/blob/$sha/$encoded$lines"))
        }
        val record = note.sessionRecord?.let { OpenTarget.SessionRecord(it.first, it.second) }
        return when (note.kind) {
            "turn" -> record?.let { FootnoteOpen(l10n.t(Wiki.openAtTurn), it) }
            "event" -> record?.let { FootnoteOpen(l10n.t(Wiki.openAtEvent), it) }
            "tool_call" -> record?.let { FootnoteOpen(l10n.t(Wiki.openAtToolCall), it) }
            "task" -> note.taskId?.let { FootnoteOpen(l10n.t(Wiki.openTheTask), OpenTarget.Task(it)) }
            "task_comment" -> note.taskId?.let { FootnoteOpen(l10n.t(Wiki.openTheComment), OpenTarget.Task(it)) }
            "approval", "merge_receipt" -> note.sessionId?.let { FootnoteOpen(l10n.t(Wiki.openTheSession), OpenTarget.Session(it)) }
            "owner_decision" -> note.projectId?.let { FootnoteOpen(l10n.t(Wiki.openTheProject), OpenTarget.Project(it)) }
            else -> null
        }
    }
    fun footnoteProblem(note: WikiDocFootnote, l10n: OrbitL10n = wikiEnL10n): String? = when (note.verdict) {
        "not_found" -> l10n.t(Wiki.fnProblemNotFound, mapOf("record" to recordName(note, l10n)))
        "no_quote" -> {
            val what = if (isRepo(note)) when (note.kind) {
                "design_doc" -> l10n.t(Wiki.fnProblemNoQuoteDesignDoc)
                "code" -> l10n.t(Wiki.fnProblemNoQuoteCode)
                else -> l10n.t(Wiki.fnProblemNoQuoteContract)
            } else l10n.t(Wiki.fnProblemNoQuoteRecord)
            l10n.t(Wiki.fnProblemNoQuote, mapOf("what" to what))
        }
        "unresolved" -> l10n.t(Wiki.fnProblemUnresolved)
        else -> null
    }
    fun quoted(quote: String) = "“$quote”"

    data class ExcerptLine(val n: Int, val text: String, val quoted: Boolean)
    private fun lineCore(text: String): String = text.replace(Regex("^\\s*(?:/\\*\\*?|\\*/|\\*|//+|#+|--)\\s?"), "")
        .replace(Regex("\\s*\\*/\\s*$"), "").replace(Regex("\\s+"), " ").trim()
    fun excerptLines(note: WikiDocFootnote, shown: Int): Pair<List<ExcerptLine>, Int> {
        var excerpt = note.excerpt?.takeIf { it.isNotEmpty() } ?: return emptyList<ExcerptLine>() to 0
        if (excerpt.endsWith("\n")) excerpt = excerpt.dropLast(1)
        val all = excerpt.split("\n")
        val start = note.lineStart ?: 1
        val quote = note.quote?.replace(Regex("\\s+"), " ")?.trim() ?: ""
        val lines = all.mapIndexed { i, text ->
            val core = lineCore(text)
            ExcerptLine(start + i, text, quote.isNotEmpty() && core.isNotEmpty() && (core.contains(quote) || (core.length >= 8 && quote.contains(core))))
        }
        return lines.take(shown) to maxOf(0, lines.size - shown)
    }
    fun footnotesSummary(footnotes: List<WikiDocFootnote>, l10n: OrbitL10n = wikiEnL10n) =
        (listOf(WikiArticleCopy.count(footnotes.size, l10n)) + quoteCounts(footnotes, l10n)).joinToString(" · ")

    fun viaEntryStatus(entry: WikiDocViaEntry, l10n: OrbitL10n = wikiEnL10n, reader: TeamAccounts.Reader? = null) = when (entry.status) {
        "rejected" -> reader?.decidedBy(null, l10n)?.let { l10n.t(Wiki.viaRejectedByMember, mapOf("name" to it)) } ?: l10n.t(Wiki.viaRejectedByYou)
        "retired" -> l10n.t(Wiki.viaRetired)
        "superseded" -> l10n.t(Wiki.viaSuperseded); else -> null
    }
    fun viaEntryNote(entry: WikiDocViaEntry, doc: WikiDoc, l10n: OrbitL10n = wikiEnL10n, reader: TeamAccounts.Reader? = null): String? {
        val withdrawn = mutableListOf<Int>(); var count = 0
        doc.sections.orEmpty().forEach { section -> section.blocks.orEmpty().forEach { block -> block.sentences.orEmpty().forEach { sentence ->
            if (sentence.withdrawn?.entryId == entry.id) { count++; withdrawn += section.number ?: 0 }
        } } }
        val parts = listOfNotNull(viaEntryStatus(entry, l10n, reader)).toMutableList()
        if (count == 1) parts += l10n.t(Wiki.viaSentenceWithdrawn, mapOf("sections" to WikiDocCopy.sectionList(withdrawn, l10n)))
        else if (count > 1) parts += l10n.t(Wiki.viaSentencesWithdrawn, mapOf("sections" to WikiDocCopy.sectionList(withdrawn, l10n)))
        return if (parts.isEmpty()) null else parts.joinToString(" · ")
    }
    data class EntryGroup(val title: String, val note: String, val entries: List<WikiDocViaEntry>)
    fun entryGroups(entries: List<WikiDocViaEntry>, l10n: OrbitL10n = wikiEnL10n): List<EntryGroup> {
        fun first(entry: WikiDocViaEntry) = entry.notes.orEmpty().minOrNull() ?: Int.MAX_VALUE
        return WikiArticleLogic.entryGroupKinds(l10n).mapNotNull { group ->
            val held = entries.filter { it.kind in group.kinds }.sortedWith(compareBy<WikiDocViaEntry> { first(it) }.thenBy { it.id })
            if (held.isEmpty()) null else EntryGroup(group.title, group.note, held)
        }
    }

    data class DirectorySection(val key: String, val number: Int, val title: String, val written: Boolean, val stale: Boolean)
    data class DirectoryDoc(val slug: String, val number: String, val title: String, val written: Boolean, val needsReview: Boolean,
        val sections: List<DirectorySection>)
    data class DirectoryGroup(val key: String, val number: Int, val title: String, val docs: List<DirectoryDoc>)
    fun directoryGroups(directory: WikiDocsDirectory): List<DirectoryGroup> = directory.categories.mapNotNull { category ->
        val docs = category.docs.orEmpty()
        if (docs.isEmpty()) null else DirectoryGroup(category.key, category.number ?: 0, category.title.ifEmpty { category.key },
            docs.map { doc -> DirectoryDoc(doc.slug, doc.number ?: "", doc.title.ifEmpty { doc.slug }, doc.written ?: false,
                doc.status == "needs_review", doc.sections.orEmpty().map { DirectorySection(it.key, it.number ?: 0, it.title, it.written ?: false, it.stale ?: false) }) })
    }
    fun readsByDocs(directory: WikiDocsDirectory?) = directory?.plan != null

    fun homeLine(directory: WikiDocsDirectory?, articles: Int, l10n: OrbitL10n = wikiEnL10n): String {
        if (directory != null && readsByDocs(directory)) {
            val docs = directory.categories.flatMap { it.docs.orEmpty() }
            return WikiDocCopy.docsWritten(directory.docs?.total ?: docs.size, directory.docs?.written ?: docs.count { it.written == true }, l10n)
        }
        return if (articles > 0) WikiArticleCopy.articleCount(articles, l10n) else WikiCopy.noDocuments(l10n)
    }

    data class HomeDoc(val slug: String, val number: String, val title: String, val lead: String?, val fresh: Boolean)
    data class HomeTodo(val slug: String, val number: String, val title: String)
    data class HomeCategory(val key: String, val number: Int, val title: String, val written: List<HomeDoc>, val notWritten: List<HomeTodo>)

    fun homeCategories(directory: WikiDocsDirectory, seen: Double?): List<HomeCategory> = directory.categories.mapNotNull { category ->
        val docs = category.docs.orEmpty()
        if (docs.isEmpty()) null else HomeCategory(category.key, category.number ?: 0, category.title.ifEmpty { category.key },
            docs.filter { it.written == true }.map { doc ->
                HomeDoc(doc.slug, doc.number ?: "", doc.title.ifEmpty { doc.slug }, doc.lead, seen?.let { WikiSeenLog.isNew(doc.updatedAt, it) } ?: false)
            },
            docs.filter { it.written != true }.map { doc -> HomeTodo(doc.slug, doc.number ?: "", doc.title.ifEmpty { doc.slug }) })
    }

    fun notWrittenRow(category: HomeCategory, l10n: OrbitL10n = wikiEnL10n): String? = when {
        category.notWritten.isEmpty() -> null
        category.written.isEmpty() -> WikiDocCopy.docsNotWrittenYet(category.notWritten.size, l10n)
        else -> WikiDocCopy.notWrittenYet(category.notWritten.size, l10n)
    }
    private fun sectionCount(docs: List<WikiDocsDirectory.Doc>) = docs.sumOf { it.sections.orEmpty().size }
    fun browseSummary(directory: WikiDocsDirectory, l10n: OrbitL10n = wikiEnL10n): List<String> {
        val categories = directory.categories.filter { it.docs.orEmpty().isNotEmpty() }
        val docs = directory.categories.flatMap { it.docs.orEmpty() }
        val parts = mutableListOf("${WikiCopy.documentCount(docs.size, l10n)} · ${counted(Wiki.categoryCount, categories.size, l10n)} · " +
            counted(Wiki.sectionCount, sectionCount(docs), l10n))
        directory.plan?.let { parts += l10n.t(Wiki.planVersionShort, mapOf("version" to it.version)) }
        return parts
    }
    fun categoryLine(category: WikiDocsDirectory.Category, l10n: OrbitL10n = wikiEnL10n): String {
        val docs = category.docs.orEmpty()
        return "${WikiCopy.documentCount(docs.size, l10n)} · ${counted(Wiki.sectionCount, sectionCount(docs), l10n)}"
    }
    enum class DocState {
        NEEDS_REVIEW, NOT_WRITTEN;
        fun text(l10n: OrbitL10n = wikiEnL10n): String = if (this == NEEDS_REVIEW) WikiDocCopy.needsReview(l10n) else WikiDocCopy.notWrittenShort(l10n)
        val text: String get() = text(wikiEnL10n)
        val tone: String get() = if (this == NEEDS_REVIEW) "warn" else "muted"
    }
    fun docLine(doc: WikiDocsDirectory.Doc, l10n: OrbitL10n = wikiEnL10n): Pair<String, DocState?> {
        val sections = counted(Wiki.sectionCount, doc.sections.orEmpty().size, l10n)
        if (doc.written != true) return sections to DocState.NOT_WRITTEN
        return sections to (if (doc.status == "needs_review") DocState.NEEDS_REVIEW else null)
    }
    fun indexSummary(items: List<WikiDocsIndex.Item>, l10n: OrbitL10n = wikiEnL10n): String {
        val docs = items.count { it.kind == "doc" }
        return l10n.t(Wiki.docsIndexSummary, mapOf(
            "docs" to WikiCopy.documentCount(docs, l10n),
            "sections" to counted(Wiki.sectionCount, items.size - docs, l10n),
        ))
    }
    fun indexMeta(item: WikiDocsIndex.Item, l10n: OrbitL10n = wikiEnL10n): String =
        if (item.kind == "doc") l10n.t(Wiki.docsIndexMetaDoc, mapOf(
            "number" to (item.docNumber ?: ""),
            "category" to (item.category?.title ?: item.category?.key ?: ""),
        ))
        else l10n.t(Wiki.docsIndexMetaSection, mapOf(
            "section" to (item.sectionNumber ?: 0),
            "docNumber" to (item.docNumber ?: ""),
            "docTitle" to (item.docTitle ?: item.docSlug),
        ))
    fun indexGroups(items: List<WikiDocsIndex.Item>): List<WikiArticleLogic.IndexGroup<WikiDocsIndex.Item>> {
        val sorted = items.sortedWith { a, b ->
            val order = WikiArticleLogic.pinyinOrder(a.title, b.title)
            when {
                order != 0 -> order
                a.kind != b.kind -> if (a.kind == "doc") -1 else 1
                else -> WikiArticleLogic.pinyinOrder(a.docNumber ?: "", b.docNumber ?: "").takeIf { it != 0 }
                    ?: (a.sectionNumber ?: 0).compareTo(b.sectionNumber ?: 0)
            }
        }
        val byLetter = sorted.groupBy { WikiArticleLogic.indexInitial(it.title) }
        return WikiArticleLogic.indexLetters.mapNotNull { letter -> byLetter[letter]?.let { WikiArticleLogic.IndexGroup(letter, it) } }
    }
}
