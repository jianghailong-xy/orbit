package io.orbitd.android.cards

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.ProjectOpenItemLandings
import io.orbitd.android.directory.SessionHeader
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.ProjectDoc
import io.orbitd.android.projects.ProjectDone
import io.orbitd.android.projects.RunSettings
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import java.time.Instant

/** One of the five owner items a session row carries (OrbitKit `SessionOwnerItem`, §7.6 V13). */
/** `mainBranch` is the project's main branch, short — what a merge approval merges into — null with no repository bound. `need` is
 * the short reason an escalated item carries, which the session row says after "Escalated to you" (A08-17). */
data class OwnerItem(val itemId: String, val kind: String, val title: String, val since: String, val mainBranch: String? = null,
    val need: String? = null, val landingCandidateId: String? = null)

/** What the cross-session bar says, and where its press goes (OrbitKit `NeedsYouBanner`): the session that has
 * waited longest, or — when one of the five owner items is waiting — the card that item is. Two lines (the owner,
 * 2026-10-21, `docs/mocks/needs-you-capsule`): [text] is what is waiting, [detail] where — the project an owner item
 * stops, or the conversation a press opens — and [since] since when, the ISO instant the bar's age is read from. */
data class NeedsYouBanner(val count: Int, val target: JsonObject, val text: String, val detail: String? = null,
    val since: String? = null, val ownerItem: OwnerItem? = null) {
    /** The mark the bar draws: the owner item's kind, or the raised hand of a blocked tool call. */
    val glyph: NeedsYouGlyph get() = ownerItem?.let { NeedsYouGlyph.of(it.kind) } ?: NeedsYouGlyph.HAND
    /** How many other conversations wait behind the one the bar names — its "+2"; none when the first line is itself the
     * count ("2 sessions need you"). */
    val more: Int get() = if (ownerItem == null) 0 else maxOf(0, count - 1)
}

/** One notice that a conversation has just started waiting on the reader (OrbitKit `NeedsYouToast`; the owner, 2026-11-15,
 * `docs/mocks/needs-you-capsule/12-once`): [title] the conversation, [line] what it waits on and its workspace. [id] is the wait it
 * announces (`NeedsYouLogic.waitKey`): one notice per wait. */
data class NeedsYouToast(val id: String, val target: JsonObject, val title: String, val line: String, val ownerItem: OwnerItem? = null) {
    val glyph: NeedsYouGlyph get() = ownerItem?.let { NeedsYouGlyph.of(it.kind) } ?: NeedsYouGlyph.HAND
}

/** Which mark the needs-you bar draws in its circle (OrbitKit `NeedsYouGlyph`): one per owner item kind — work that landed without
 * the owner's confirmation wearing the merge's, since a merge into main is what it is about — the raised hand for a blocked tool call;
 * in the conversation on screen, a question's or an exception's, by the card a press goes to. */
enum class NeedsYouGlyph {
    MERGE, QUESTION, WARNING, PAUSE, HAND;

    companion object {
        fun of(kind: String) = when (kind) {
            "PROMOTION_APPROVAL", "LANDED_WITHOUT_CONFIRMATION" -> MERGE
            "COORDINATOR_QUESTION" -> QUESTION
            "ESCALATED" -> WARNING
            "FUSE_PAUSED" -> PAUSE
            else -> HAND
        }
    }
}

/** Which way the reader has to look for what the bar counts (OrbitKit `ReaderSide`). */
enum class ReaderSide { ABOVE, BELOW }

/** One card waiting in the conversation on screen, and whether the reader answers it by replying (a question) or by
 * pressing a door (an exception that became theirs, a pause only they can lift). [glyph] is the capsule's mark when this row
 * is the one a press goes to and it is neither: a landing waiting for Merge into main carries the merge's. */
data class BelowRow(
    val rowId: String,
    val isQuestion: Boolean,
    val glyph: NeedsYouGlyph? = null,
    val aroundTarget: String? = null,
)

/** What is waiting in THIS conversation: how many, the row a press goes to, the bar's line, and the mark of the card a press
 * goes to (OrbitKit `WaitingBelow`). [aroundTarget] is non-nil when the row lies outside the loaded window and a press jumps via `?around=`. */
data class WaitingBelow(
    val count: Int,
    val rowId: String,
    val text: String,
    val side: ReaderSide? = null,
    val glyph: NeedsYouGlyph = NeedsYouGlyph.QUESTION,
    val aroundTarget: String? = null,
)

/** The needs-you bar's rules (OrbitKit `NeedsYouLogic`, `SessionGrouping`), read off the Open snapshot the directory
 * already holds and the cards this conversation draws — so the bar costs no request. */
object NeedsYouLogic {
    val belowHint: String get() = OrbitL10n(UiLanguage.EN).t(Sessions.ownerRequestShowsWaitingHere)

    /** The bar for what is waiting in this conversation, or null when nothing is. The press goes to the first row. */
    fun below(rows: List<BelowRow>, side: ReaderSide?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): WaitingBelow? {
        val first = rows.firstOrNull() ?: return null
        return WaitingBelow(rows.size, first.rowId, belowText(rows.size, rows.all { it.isQuestion }, side, l10n), side,
            first.glyph ?: if (first.isQuestion) NeedsYouGlyph.QUESTION else NeedsYouGlyph.WARNING,
            aroundTarget = first.aroundTarget)
    }

    /** "1 open question below" while every card counted is a question; "2 waiting below" otherwise. The direction word
     * is dropped rather than guessed when nothing has reported where the reader is. */
    fun belowText(count: Int, allQuestions: Boolean, side: ReaderSide?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        l10n.t(when (side) {
            ReaderSide.ABOVE -> if (allQuestions) Sessions.lineOpenQuestionsAbove else Sessions.lineWaitingAbove
            ReaderSide.BELOW -> if (allQuestions) Sessions.lineOpenQuestionsBelow else Sessions.lineWaitingBelow
            null -> if (allQuestions) Sessions.lineOpenQuestions else Sessions.lineWaitingCount
        }, mapOf("count" to count))

    /** The cards this conversation's rail draws that are still waiting on the reader (iOS `ConsoleModel.openBelowRows`), in
     * the rail's order. Approvals are not among them: an approval stops the turn, so it is the conversation's tail. A
     * receipt is a record, not a question; a card under review is not asking the owner yet; a merge counts only while it
     * asks (`READY`); an item counts only when it is the owner's. [doneAsking] is the project-done card's address while
     * "Is this project done?" asks — drawn after the rail's cards. */
    fun belowRows(cards: List<InteractionCard>, doneAsking: String? = null): List<BelowRow> = buildList {
        cards.forEach { card ->
            if (card.key.startsWith("receipt:")) return@forEach
            val owned = card.source.text("assignee") == "OWNER"
            when (card.family) {
                CardFamily.CRITERIA_CHANGE, CardFamily.ACCEPTANCE, CardFamily.EVIDENCE ->
                    if (card.actions.isNotEmpty()) add(BelowRow(card.key, true))
                CardFamily.START -> add(BelowRow(card.key, true))
                CardFamily.OWNER_CONFIRMATION -> if (CardVerb.CONFIRM_OWNER in card.actions &&
                    card.source.obj("waiting")?.obj("review")?.text("state") != "UNDER_REVIEW") add(BelowRow(card.key, true))
                CardFamily.OWNER_QUESTION -> if (owned) add(BelowRow(card.key, true))
                CardFamily.EXCEPTION -> if (owned) add(BelowRow(
                    card.key,
                    isQuestion = false,
                    aroundTarget = SessionCardPlacement.markerIdOf(card),
                ))
                CardFamily.PROMOTION -> if (card.source.text("state") == "READY" && card.actions.isNotEmpty()) add(BelowRow(card.key, true))
                else -> Unit
            }
        }
        doneAsking?.let { add(BelowRow(it, true)) }
    }

    /** The rows a conversation's needs-you bar counts, read off its session snapshot: the rail's cards, then the coordinator's
     * "Is this project done?" while it asks (iOS `doneCardAsking`: a request or `RECORD_AS_DONE`, not yet recorded). [answered] are
     * the answers sent in this window, whose questions no longer count (A08-13). */
    fun belowRows(sessionId: String, snapshot: SessionSnapshot, answered: Map<String, JsonObject> = emptyMap()): List<BelowRow> {
        val project = snapshot.detail.text("projectId")
        val doc = snapshot.standing["project"] as? JsonObject
        val asking = if (project == null || doc == null) null else {
            val live = ProjectDone.live(snapshot.standing["openItems"] as? JsonObject, ProjectDoc.status(doc))
            val slot = ProjectDone.slot(doc, live, snapshot.detail.text("waitingKind"), null)
            if (slot is ProjectDone.Slot.Done && !ProjectDone.recorded(doc, null)) doneKey(project) else null
        }
        val openItems = snapshot.standing["openItems"] as? JsonObject
        val rows = belowRows(CardCatalog.session(sessionId, snapshot, answered = answered), asking).toMutableList()
        val awaitingCandidate = ProjectOpenItemLandings.awaitingLandingCandidate(openItems)?.takeIf { it.waitsOnOwner }
        if (awaitingCandidate != null && rows.none { it.rowId.startsWith("promotion:") || it.rowId.startsWith(CardFocus.LANDING) }) {
            rows += BelowRow(CardFocus.landing(awaitingCandidate.id), isQuestion = false, glyph = NeedsYouGlyph.MERGE)
        }
        return rows
    }

    /** This conversation's own approvals still asking, at its tail (`approval:<id>` cards): the capsule in its header counts them
     * after the rail's cards (the owner, 2026-11-15, `docs/mocks/needs-you-capsule/07-console-one-capsule`). */
    fun approvalRows(sessionId: String, snapshot: SessionSnapshot, answered: Map<String, JsonObject> = emptyMap()): List<BelowRow> =
        CardCatalog.session(sessionId, snapshot, answered = answered)
            .filter { it.key.startsWith("approval:") && it.actions.isNotEmpty() }.map { BelowRow(it.key, false) }

    /** What the conversation's own capsule says (OrbitKit `here`): its cards, then its approvals — which lie below wherever the
     * reader is, so alone they say "below" and carry the raised hand. Only this conversation: what waits elsewhere is the lists'. */
    fun here(rows: List<BelowRow>, approvals: List<BelowRow>, side: ReaderSide?,
        l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): WaitingBelow? {
        val said = below(rows + approvals, if (rows.isEmpty()) ReaderSide.BELOW else side, l10n) ?: return null
        return if (rows.isEmpty()) said.copy(glyph = NeedsYouGlyph.HAND) else said
    }

    /** The prefix of an owner request's row address: the pending request this conversation filed, drawn inline where it was filed. */
    const val ownerRequestPrefix = "owner-request:"

    /**
     * Pending owner requests for this conversation: in-window ones ordered by their placed row index,
     * plus off-window pending ones carrying `aroundTarget = owner_request:<publicId>` so tapping the
     * waiting capsule jumps directly to their page via `GET /sessions/:id/events/page?around=`.
     */
    fun ownerRequestRows(
        placed: Map<Int, List<OwnerRequest>>,
        hasOlder: Boolean = false,
        allRequests: List<OwnerRequest> = emptyList(),
        detached: Boolean = false,
    ): List<BelowRow> {
        val inWindowIds = placed.values.flatten().mapTo(HashSet()) { it.id }
        val preWindow = if (hasOlder || detached) {
            allRequests.filter { it.pending && it.id !in inWindowIds }.map { req ->
                BelowRow(
                    rowId = ownerRequestPrefix + req.id,
                    isQuestion = false,
                    aroundTarget = io.orbitd.android.core.realtime.TimelineMarker.id(
                        io.orbitd.android.core.realtime.TimelineMarkerKind.OWNER_REQUEST,
                        io.orbitd.android.core.realtime.TimelineMarker.toPublicId(req.id),
                    ),
                )
            }
        } else emptyList()
        val inWindow = placed.entries.filter { !(it.key < 0 && hasOlder) }.sortedBy { it.key }
            .flatMap { entry -> entry.value.filter { it.pending }.map { BelowRow(ownerRequestPrefix + it.id, false) } }
        return if (hasOlder && !detached) preWindow + inWindow else inWindow + preWindow
    }

    /** The address the coordinator's done card is drawn under (`CardFocus`). */
    fun doneKey(projectId: String) = "done:$projectId"

    /** Whether one Open row needs you (OrbitKit `SessionGrouping.bucket`): approvals pending — unless all it counts is a
     * project waiting to be started — or one of the five owner items on it. */
    fun needsYou(row: JsonObject): Boolean =
        ((row.number("pendingApprovals") ?: 0) > 0 && row.text("waitingKind") != "START_REQUEST") || ownerItems(row).isNotEmpty()

    fun ownerItems(row: JsonObject): List<OwnerItem> = ownerItems(row.objects("ownerItems"))

    fun ownerItems(items: List<JsonObject>): List<OwnerItem> = items.mapNotNull { item ->
        OwnerItem(item.text("itemId") ?: return@mapNotNull null, item.text("kind") ?: "UNKNOWN",
            item.text("title").orEmpty(), item.text("since").orEmpty(), item.text("mainBranch"), item.text("need"),
            ProjectOpenItemLandings.landingCandidateId(item))
    }

    /** The cross-session bar for a screen showing [focused], or null when nothing elsewhere is waiting. An owner item wins
     * whatever else is waiting, the oldest by when the server says it has waited since; otherwise the session that has
     * waited longest, by the recency key Recents orders by. */
    fun banner(open: List<JsonObject>, focused: String? = null, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): NeedsYouBanner? {
        val elsewhere = open.filter { needsYou(it) && !(focused != null && ObjectId.same(it.text("id"), focused)) }
        oldestOwnerItem(elsewhere)?.let { (session, item) ->
            return NeedsYouBanner(elsewhere.size, session, ownerItemWord(item, l10n), detail = named(session.text("projectTitle")),
                since = item.since.takeIf { it.isNotEmpty() }, ownerItem = item)
        }
        val target = elsewhere.minByOrNull(::recency) ?: return null
        // Aged from the conversation's last state move — when it stopped to ask — on the recency key's own fallbacks.
        return NeedsYouBanner(elsewhere.size, target, text(elsewhere.size, target, l10n), detail = detail(elsewhere.size, target),
            since = target.text("lastTurnAt") ?: target.text("updatedAt") ?: target.text("createdAt"))
    }

    /** One wait: the conversation, and when it started waiting — its oldest owner item's instant, or its last turn's (OrbitKit
     * `waitKey`). The same conversation stopping again is a new wait. A wait the server names a kind for (an owner request, a
     * confirmation, …) is keyed by that kind instead: it stops no turn, so keying it by the last turn announced the same request
     * again after every turn the conversation took while it waited. */
    fun waitKey(row: JsonObject): String {
        oldestOwnerItem(listOf(row))?.second?.since?.takeIf { it.isNotEmpty() }?.let { return "${row.text("id")}|$it" }
        row.text("waitingKind")?.takeIf { it.isNotEmpty() && it != "UNKNOWN" }?.let { return "${row.text("id")}|$it" }
        val since = row.text("lastTurnAt") ?: row.text("updatedAt") ?: row.text("createdAt") ?: ""
        return "${row.text("id")}|$since"
    }

    /** The notices for what has started waiting since [seen] (the keys of the last look), leaving out the conversation on screen
     * — its own card is in front of the reader (OrbitKit `newlyWaiting`). Each names the conversation and what it waits on: an
     * owner item's word, or a reply to a tool call, then the workspace. [announced] holds the conversations already noticed once:
     * each is announced the first time it waits on the reader and never again (the owner, 2026-12-03: "it should only pop up the
     * first time"); its row and the ☰ count still say it waits. */
    fun newlyWaiting(open: List<JsonObject>, seen: Set<String>, focused: String? = null, announced: Set<String> = emptySet(),
        l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<NeedsYouToast> =
        entries(open, focused, l10n).mapNotNull { entry ->
            val key = waitKey(entry.target)
            if (key in seen || entry.target.text("id") in announced) return@mapNotNull null
            val session = entry.target
            val workspace = named(session.obj("agent")?.text("name"))
            NeedsYouToast(key, session, named(session.text("title")) ?: workspace ?: l10n.t(Sessions.listASession),
                listOfNotNull(entry.ownerItem?.let { ownerItemWord(it, l10n) } ?: noticeWord(session, l10n), workspace).joinToString(" · "), entry.ownerItem)
        }

    /** What a blocked tool call waits on, in the push's own words. */
    val replyWord: String get() = OrbitL10n(UiLanguage.EN).t(Sessions.lineNeedsReply)

    /** What a conversation with no owner item waits on (OrbitKit `noticeWord`): the row's own words for a wait the server names a
     * kind for, and the push's for a blocked tool call. */
    fun noticeWord(row: JsonObject, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val kind = row.text("waitingKind")?.takeIf { it.isNotEmpty() && it != "UNKNOWN" } ?: return l10n.t(Sessions.lineNeedsReply)
        return SessionHeader.waitingWord(kind, ownerItems(row), row["ownerRequests"] as? JsonArray, row["taskMoves"] as? JsonArray, l10n = l10n)
    }

    /** At most this many notices at once; the rest are said as "and N more" (12-once). */
    const val toastLimit = 3

    /** The conversations already announced are kept here, newline-joined, the last [announcedLimit] of them (iOS `AppModel.needsYouAnnounced`). */
    const val announcedPreferences = "orbit.needsYou"
    const val announcedKey = "announced"
    const val announcedLimit = 500

    /** How long a notice stays, unpressed (12-once). */
    const val toastMillis = 6_000L

    /** The bar unfolded (OrbitKit `entries`; the owner, 2026-11-13, option B of `docs/mocks/needs-you-capsule/03-expand.html`):
     * one line per waiting conversation, in the order the folded bar picks its target by, so the first is the one it names. The
     * conversations on an owner item first, oldest item first, each named by its own oldest item; then the blocked tool calls,
     * longest-waiting first. Each line is a bar for one conversation (count 1, no "+N"). */
    fun entries(open: List<JsonObject>, focused: String? = null, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<NeedsYouBanner> {
        val elsewhere = open.filter { needsYou(it) && !(focused != null && ObjectId.same(it.text("id"), focused)) }
        val owned = mutableListOf<Pair<JsonObject, OwnerItem>>()
        val plain = mutableListOf<JsonObject>()
        elsewhere.forEach { row ->
            val found = oldestOwnerItem(listOf(row))
            if (found != null) owned += found else plain += row
        }
        val items = owned.sortedBy { parse(it.second.since) ?: Instant.MAX }.map { (session, item) ->
            NeedsYouBanner(1, session, ownerItemWord(item, l10n), detail = named(session.text("projectTitle")),
                since = item.since.takeIf { it.isNotEmpty() }, ownerItem = item)
        }
        val sessions = plain.sortedBy(::recency).map {
            NeedsYouBanner(1, it, text(1, it, l10n), detail = detail(1, it),
                since = it.text("lastTurnAt") ?: it.text("updatedAt") ?: it.text("createdAt"))
        }
        return items + sessions
    }

    /** The words the bar and a session row share for one of the five; null for a kind this build does not know. A merge approval
     * names the branch it merges into, [main]. The fifth (§10.7, owner 2026-10-28) is the kind word every client copies verbatim: the
     * bar says it over the project, `Landed without your confirmation · <project>` (§7.6 V13). */
    fun kindWord(kind: String, main: String = RunSettings.defaultMainBranch, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = when (kind) {
        "PROMOTION_APPROVAL" -> l10n.t(Sessions.lineApproveMerge, mapOf("branch" to main))
        "COORDINATOR_QUESTION" -> l10n.t(Sessions.lineCoordinatorQuestion)
        "ESCALATED" -> l10n.t(Sessions.lineEscalated)
        "FUSE_PAUSED" -> l10n.t(Sessions.linePaused)
        "LANDED_WITHOUT_CONFIRMATION" -> l10n.t(Sessions.lineLandedUnconfirmed)
        else -> null
    }

    /** The word of the item that has waited longest, for a row the server says waits on one of the five (OrbitKit
     * `oldestItemWord`); null when none is a kind this build knows. An unparseable instant sorts last, as for the bar. An escalated
     * item says its need as well — "Escalated to you · the check on the combined tree failed" — where the bar says the word alone. */
    fun oldestItemWord(items: List<OwnerItem>, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = items.mapNotNull { item -> word(item, l10n)?.let { itemWord(item, it) to (parse(item.since) ?: Instant.MAX) } }
        .fold(null as Pair<String, Instant>?) { oldest, next -> if (oldest == null || next.second < oldest.second) next else oldest }?.first

    /** What separates the word for a kind from the need an escalated item carries (the browser's `OWNER_ITEM_NEED_SEPARATOR`). */
    const val needSeparator = " · "

    /** One item's word on a session row: the kind's word, and for an escalated item its need after it, when it has one. */
    fun itemWord(item: OwnerItem, base: String): String {
        val need = item.need?.trim()?.takeIf { it.isNotEmpty() && item.kind == "ESCALATED" } ?: return base
        return base + needSeparator + need
    }

    /** The bar's first line for one owner item: which of the five, its merge named by the item's main branch (OrbitKit
     * `ownerItemWord`). The project is the second line. */
    fun ownerItemWord(item: OwnerItem, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = word(item, l10n) ?: l10n.t(Common.needsYou)

    /** An item's word, its merge named by the main branch the item carries. */
    private fun word(item: OwnerItem, l10n: OrbitL10n) = kindWord(item.kind, RunSettings.mainBranchName(item.mainBranch), l10n)

    /** The card an owner item is drawn as in its coordinator conversation (`CardFocus` addresses). */
    fun cardKey(item: OwnerItem): String = if (item.kind == "PROMOTION_APPROVAL") {
        item.landingCandidateId?.let(CardFocus::landing) ?: "promotion:"
    } else "item:${item.itemId}"

    private fun oldestOwnerItem(sessions: List<JsonObject>): Pair<JsonObject, OwnerItem>? {
        var oldest: Triple<JsonObject, OwnerItem, Instant>? = null
        sessions.forEach { session ->
            ownerItems(session).filter { kindWord(it.kind) != null }.forEach { item ->
                // An unparseable instant sorts last: it must not beat an item whose wait is known.
                val at = parse(item.since) ?: Instant.MAX
                if (oldest == null || at < oldest!!.third) oldest = Triple(session, item, at)
            }
        }
        return oldest?.let { it.first to it.second }
    }

    /** OrbitKit `RecentsLogic.recency`: seconds since 2001 of the last turn (or update, or creation); 0 when unreadable. */
    private fun recency(row: JsonObject): Double =
        parse(row.text("lastTurnAt") ?: row.text("updatedAt") ?: row.text("createdAt"))?.let { it.epochSecond - 978_307_200.0 + it.nano / 1e9 } ?: 0.0

    private fun parse(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }

    /** One session names its workspace; several collapse to a count. */
    private fun text(count: Int, target: JsonObject, l10n: OrbitL10n): String {
        if (count != 1) return l10n.t(Sessions.lineSessionsNeedYou, mapOf("count" to count))
        return l10n.t(Sessions.lineSessionNeedsYou,
            mapOf("name" to (target.obj("agent")?.text("name") ?: target.text("title") ?: l10n.t(Sessions.listASession))))
    }

    /** The conversation a press opens, by its title — unless the first line already named it by that title, for a session
     * with no workspace name. */
    private fun detail(count: Int, target: JsonObject): String? {
        if (count == 1 && target.obj("agent")?.text("name") == null) return null
        return named(target.text("title"))
    }

    /** A name worth a line: null for none, and for one that is only whitespace. */
    private fun named(name: String?): String? = name?.takeIf { it.isNotBlank() }
}
