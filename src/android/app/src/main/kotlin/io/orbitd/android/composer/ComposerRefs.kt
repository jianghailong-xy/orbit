package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitLinks
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** What a chip names: `@` a session, `#` a project or a task (docs/composer-references-design.md, revision 3). */
@Serializable
enum class ReferenceKind {
    SESSION, PROJECT, TASK;
    /** The `orbit-<kind>:` scheme's word. */
    val wire get() = name.lowercase()
    /** A session is who did the work, everything else what it is about. */
    val sigil get() = if (this == SESSION) '@' else '#'
}

@Serializable
data class PickedReference(val kind: ReferenceKind, val id: String)

/**
 * `@` and `#` references in the session composer, as web's `lib/composerRefs.ts` and `ComposerRefMenu.tsx` define them.
 *
 * The box holds a short `@<title>` the person can read; the draft remembers which id that title was picked for ([ComposerDraft.refs]),
 * and send turns it into the `[title](orbit-session:<id>)` link the server expands at delivery. A chip whose title is edited no longer
 * matches anything remembered and goes out as the literal text. Nothing here draws: the composer paints the chips and the menu from it.
 */
object ComposerRefs {
    /** The query typed at the end of [text] after [sigil] — at the start or after whitespace, up to the end of the line and stopping at
     * either sigil, so whichever was typed last owns the menu — or null when that menu stays closed. `\z`, not `$`: Java's `$` also
     * matches before a final newline, which would keep a menu open on a line already left. A sigil followed by a title already picked
     * under it is that chip, not a query (web 562eef1160): otherwise a pick's own `@<title> ` reads as a new search and the menu reopens
     * on the session just chosen, and keeps searching while words are typed after the chip. */
    fun token(text: String, sigil: Char, refs: Map<String, PickedReference> = emptyMap()): String? {
        val token = queryRe(sigil).find(text)?.groupValues?.get(2) ?: return null
        return if (refs.any { (title, ref) -> ref.kind.sigil == sigil && token.startsWith(title) }) null else token
    }

    private fun queryRe(sigil: Char) = if (sigil == '#') Regex("""(^|\s)#([^#@\n]*)\z""") else Regex("""(^|\s)@([^#@\n]*)\z""")

    /** The draft after a pick: the query being typed before [caret] replaced by `<sigil><title> `, anything after the caret kept, and the
     * id remembered under the title. A title picked twice for different ids keeps the newer one. */
    data class Edit(val text: String, val caret: Int, val refs: Map<String, PickedReference>)

    fun pick(text: String, caret: Int, title: String, ref: PickedReference, refs: Map<String, PickedReference>): Edit {
        val at = caret.coerceIn(0, text.length)
        val before = text.substring(0, at)
        val match = queryRe(ref.kind.sigil).find(before)
        val head = if (match == null) before else before.substring(0, match.range.first) + match.groupValues[1]
        val joined = head + "${ref.kind.sigil}$title "
        return Edit(joined + text.substring(at), joined.length, refs + (title to ref))
    }

    /** One run of the box: plain text, or a chip. The runs concatenate back to the text exactly. */
    data class Segment(val start: Int, val end: Int, val ref: PickedReference?)

    /** Every remembered token with its own kind's sigil, longest first, so titles that are prefixes of each other resolve to the one
     * picked; matches never overlap. */
    fun segments(text: String, refs: Map<String, PickedReference>): List<Segment> {
        if (refs.isEmpty()) return listOf(Segment(0, text.length, null))
        val tokens = refs.keys.sortedByDescending { it.length }
        val matcher = Regex(tokens.joinToString("|") { Regex.escape("${refs.getValue(it).kind.sigil}$it") })
        val out = mutableListOf<Segment>()
        var at = 0
        for (m in matcher.findAll(text)) {
            if (m.range.first > at) out += Segment(at, m.range.first, null)
            out += Segment(m.range.first, m.range.last + 1, refs.getValue(m.value.substring(1)))
            at = m.range.last + 1
        }
        if (at < text.length) out += Segment(at, text.length, null)
        return out
    }

    /** The text as it is sent: each chip as `[title](orbit-<kind>:<id>)`, brackets in the title escaped so the person's own bubble
     * renders the link whole. */
    fun materialize(text: String, refs: Map<String, PickedReference>): String = segments(text, refs).joinToString("") { seg ->
        val piece = text.substring(seg.start, seg.end)
        val ref = seg.ref ?: return@joinToString piece
        val label = piece.substring(1).replace(Regex("""[\[\]]"""), """\\$0""")
        "[$label](orbit-${ref.kind.wire}:${ref.id})"
    }

    /** The span one keystroke deletes when the caret touches a chip: the whole chip and the space after it. Backspace takes the chip
     * ending at the caret (or just before the space before it); forward delete the one starting at it. Null leaves the key alone. */
    fun deletionRange(text: String, refs: Map<String, PickedReference>, caret: Int, forward: Boolean): IntRange? {
        for (seg in segments(text, refs)) {
            if (seg.ref == null) continue
            val withSpace = if (text.getOrNull(seg.end) == ' ') seg.end + 1 else seg.end
            if (!forward && (caret == seg.end || caret == withSpace)) return seg.start until withSpace
            if (forward && caret == seg.start) return seg.start until withSpace
        }
        return null
    }

    /** A soft keyboard's delete arrives as a new value, not a key: when [new] is [old] with the one character before (backspace) or
     * after (forward delete) a collapsed caret removed, and that touches a chip, the whole chip goes instead. Null for any other edit. */
    fun chipDeletion(old: String, oldCaret: Int, new: String, newCaret: Int, refs: Map<String, PickedReference>): Edit? {
        if (refs.isEmpty() || new.length != old.length - 1) return null
        val forward = when {
            oldCaret > 0 && newCaret == oldCaret - 1 && new == old.removeRange(oldCaret - 1, oldCaret) -> false
            oldCaret < old.length && newCaret == oldCaret && new == old.removeRange(oldCaret, oldCaret + 1) -> true
            else -> return null
        }
        val range = deletionRange(old, refs, oldCaret, forward) ?: return null
        return Edit(old.removeRange(range), range.first, refs)
    }

    /** A page URL pasted into the box: the text [new] has over [old] at one place, when it is a whole URL of this deployment's own
     * pages naming a session, project or task (the shared rule in src/shared/src/orbit-link.fixture.json, read by [OrbitLinks]). */
    data class PastedLink(val url: String, val kind: ReferenceKind, val canonicalId: String) {
        /** The id the chip sends: the public spelling the deployment's own routes use, as web's `publicId`. */
        val id get() = ObjectId.toPublic(canonicalId)
    }

    fun pastedLink(old: String, new: String, server: String?): PastedLink? {
        if (server == null || new.length <= old.length + 1) return null
        val prefix = old.commonPrefixWith(new).length
        val suffix = old.substring(prefix).commonSuffixWith(new.substring(prefix)).length
        if (prefix + suffix != old.length) return null
        val url = new.substring(prefix, new.length - suffix).trim()
        if (url.isEmpty() || url.any { it.isWhitespace() }) return null
        if (!url.startsWith("https://", ignoreCase = true) && !url.startsWith("http://", ignoreCase = true)) return null
        val route = OrbitLinks.parse(url, server) ?: return null
        val kind = when (route.destination) {
            Destination.SESSION -> ReferenceKind.SESSION
            Destination.PROJECT -> ReferenceKind.PROJECT
            Destination.TASK -> ReferenceKind.TASK
            else -> return null
        }
        return PastedLink(url, kind, route.id ?: return null)
    }

    /** The title the link preview answered for a pasted link, or null when it could not be read (and the URL stays). */
    fun previewTitle(preview: JsonObject?): String? {
        if (preview?.text("state") != "ok") return null
        val kind = preview.text("kind") ?: return null
        return (preview[kind] as? JsonObject)?.text("title")?.trim()?.takeIf { it.isNotEmpty() }
    }

    /** The box once the pasted [link]'s title is in: the first occurrence of its URL replaced by the chip, the id remembered, and the
     * [caret] kept where it was relative to the text around it. Null when the URL has left the box since. */
    fun chipPasted(text: String, caret: Int, link: PastedLink, title: String, refs: Map<String, PickedReference>): Edit? {
        val at = text.indexOf(link.url).takeIf { it >= 0 } ?: return null
        val end = at + link.url.length
        val chip = "${link.kind.sigil}$title"
        val moved = when { caret >= end -> caret - link.url.length + chip.length; caret > at -> at + chip.length; else -> caret }
        return Edit(text.replaceRange(at, end, chip), moved, refs + (title to PickedReference(link.kind, link.id)))
    }

    // ── The menu ────────────────────────────────────────────────────────────────────────────────────────────

    enum class Tone { RUN, FAIL, WAIT, IDLE }

    /** One row: a status mark (round for a session, square for a project or task), the title, where it lives, and on the right its time
     * with a state word only for Running, Failed and Waiting on you. */
    data class Row(val ref: PickedReference, val title: String, val round: Boolean, val tone: Tone, val sub: String,
        val state: String?, val time: String?)

    /** Up to here a query with nothing found still says so; past it the person is writing prose and the menu closes. */
    fun showsEmpty(query: String): Boolean = query.trim().split(Regex("""\s+""")).count { it.isNotEmpty() } < 3

    /** `GET /sessions/search` hits as the `@` menu lists them: not this conversation, not a task run (the agents' work, reached by
     * pasting its link), nothing untitled; eight at most. */
    fun sessionRows(hits: List<JsonObject>, currentSessionId: String, now: Long, l10n: OrbitL10n = ENGLISH): List<Row> = hits
        .filter { hit -> hit.text("title")?.isNotBlank() == true && hit.text("taskId").isNullOrEmpty() && !ObjectId.same(hit.text("id"), currentSessionId) }
        .take(8)
        .mapNotNull { hit ->
            val id = hit.text("id") ?: return@mapNotNull null
            val (tone, state) = when {
                hit.text("waitingOn") == "PERSON" -> Tone.WAIT to l10n.t(Sessions.ownerRequestWaitingOnYou)
                hit.text("lastTurnOutcome") == "FAILED" -> Tone.FAIL to l10n.t(Common.statusFailed)
                hit.text("phase") == "RUNNING" -> Tone.RUN to l10n.t(Common.running)
                else -> Tone.IDLE to null
            }
            // A match on the branch says so, or nothing on the row explains why it is here.
            val snippet = hit.text("snippet")
            val sub = if (hit.text("matchField") == "branch" && snippet != null) l10n.t(Sessions.composerRefBranch, mapOf("branch" to snippet))
                else (hit["agent"] as? JsonObject)?.text("name").orEmpty()
            Row(PickedReference(ReferenceKind.SESSION, id), hit.text("title")!!, round = true, tone, sub, state,
                rowTime(hit.text("lastTurnAt") ?: hit.text("listedAt") ?: hit.text("createdAt"), now, l10n))
        }

    /** The `#` menu: the conversation's own project first, then open projects (`GET /projects/sidebar`) by latest activity, those whose
     * title holds the query, six at most; once something is typed, up to four tasks from `GET /tasks/page` after them. */
    fun projectRows(projects: List<JsonObject>, ownProjectId: String?, query: String, tasks: List<JsonObject>, now: Long,
        l10n: OrbitL10n = ENGLISH): List<Row> {
        val q = query.trim().lowercase()
        val own = { p: JsonObject -> ownProjectId != null && ObjectId.same(p.text("id"), ownProjectId) }
        // The sidebar read also lists a closed project whose landing is still running; `#` offers open ones.
        val listed = projects.filter { it.text("id") != null && it.text("title") != null && it.text("status").let { s -> s == null || s == "OPEN" } }
            .sortedWith(compareBy<JsonObject> { if (own(it)) 0 else 1 }.thenByDescending { it.text("lastActivityAt") ?: it.text("createdAt").orEmpty() })
            .filter { it.text("title")!!.lowercase().contains(q) }
            .take(6)
            .map { p ->
                val running = ((p["buckets"] as? JsonObject)?.get("running") as? JsonPrimitive)?.intOrNull?.let { it > 0 } == true
                val counts = p["taskCounts"] as? JsonObject
                val done = (counts?.get("done") as? JsonPrimitive)?.intOrNull
                val total = (counts?.get("total") as? JsonPrimitive)?.intOrNull
                val sub = listOfNotNull(l10n.t(if (own(p)) Sessions.composerRefOwnProject else Common.project),
                    if (done != null && total != null) l10n.t(Sessions.composerRefTasksDone, mapOf("done" to done, "total" to total)) else null).joinToString(" · ")
                Row(PickedReference(ReferenceKind.PROJECT, p.text("id")!!), p.text("title")!!, round = false,
                    if (running) Tone.RUN else Tone.IDLE, sub, if (running) l10n.t(Common.running) else null,
                    rowTime(p.text("lastActivityAt") ?: p.text("createdAt"), now, l10n))
            }
        val found = if (q.isEmpty()) emptyList() else tasks.filter { it.text("id") != null && it.text("title") != null }.take(4).map { t ->
            Row(PickedReference(ReferenceKind.TASK, t.text("id")!!), t.text("title")!!, round = false, Tone.IDLE, l10n.t(Sessions.composerRefTask), null, null)
        }
        return listed + found
    }

    /** "now", "12m", "3h", "Yesterday", "5d", or the date: short enough for the row's right edge. */
    fun rowTime(iso: String?, now: Long, l10n: OrbitL10n = ENGLISH): String? {
        val at = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: return null
        val minutes = (now - at) / 60_000
        if (minutes < 1) return l10n.t(Sessions.composerRefNow)
        if (minutes < 60) return l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to minutes))
        val hours = minutes / 60
        if (hours < 24) return l10n.t(Sessions.ownerRequestSpanHours, mapOf("count" to hours))
        val days = hours / 24
        if (days == 1L) return l10n.t(Sessions.listYesterday)
        if (days < 7) return l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to days))
        return DateTimeFormatter.ofPattern(l10n.t(Settings.machineSetupDateSameYearPattern)).withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(at))
    }

    /** Where the query's letters sit in a row's title, case-insensitively, to draw them bold in the brand colour. */
    fun matched(title: String, query: String): IntRange? {
        val q = query.trim()
        if (q.isEmpty()) return null
        val at = title.lowercase().indexOf(q.lowercase())
        return if (at < 0) null else at until at + q.length
    }
}
