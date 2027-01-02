package io.orbitd.android.core.assistant

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatDay
import io.orbitd.android.core.i18n.formatTime
import io.orbitd.android.core.i18n.generated.Common
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.TimeZone
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** A source an answer cites: its number, and the article's path on the web (`/help/<category>/<slug>`). */
data class AssistantSource(val n: Int, val title: String, val path: String)

/** An in-app `orbit:/…` link, drawn as a button under the answer. */
data class AssistantLinkButton(val label: String, val href: String)

/** An answer as it is drawn: [body] is its Markdown without the source list, each `[n]` a `[n](cite:n)` link. */
data class AssistantAnswer(val body: String, val sources: List<AssistantSource>, val buttons: List<AssistantLinkButton>)

/** One question, and the answer it got or why there is none. */
data class AssistantExchange(
    val question: String,
    val images: List<String>,
    /** The question's place in the messages: what an answer's Yes / No is counted under. */
    val index: Int,
    val at: String,
    val answer: String = "",
    val error: String? = null,
    val card: AssistantCard? = null,
)

/** What the account has, for resolving an `orbit:/` link. */
data class AssistantAccount(
    val admin: Boolean = false,
    /** The machines in the account's order, each with whether it is offline. */
    val machines: List<Pair<String, Boolean>> = emptyList(),
    val workspaces: List<String> = emptyList(),
)

/**
 * The assistant's rules with no view in them, the web's own (src/web/src/lib/help/helpAsk.ts, helpContent.ts `resolveOrbitLink`):
 * how an answer reads, what stands under each question, and the questions a new conversation suggests.
 */
object AssistantLogic {
    /** The longest question, and the most images one message carries. */
    const val QUESTION_CHARS = 4_000
    const val IMAGES = 4
    const val FEEDBACK_TITLE_CHARS = 120
    const val FEEDBACK_REPORT_CHARS = 4_000
    /** The longest reply on a report. */
    const val FEEDBACK_REPLY_CHARS = 1_000
    /** How often a conversation is read again while its answer is written, and while a machine collects checks for it. */
    const val DRAFT_POLL_MS = 300L
    const val POLL_MS = 1_000L

    private const val ORBIT_LINK = "orbit:/"
    private const val CITE = "cite:"

    // ── an answer ───────────────────────────────────────────────────────────────────────────────────────────────────

    private val SOURCES_HEADING = Regex("""^\s*(?:#+\s*)?\**(?:sources|参考来源|来源)[:：]?\**\s*$""", RegexOption.IGNORE_CASE)
    private val SOURCE_LINE = Regex("""^\s*(?:[-*]\s*)?\[(\d{1,2})\]:?\s*\[([^\]]+)\]\((orbit:/help/[^)\s]+)\)""")
    private val APP_LINK = Regex("""\[([^\]]+)\]\((orbit:/(?!help/(?!questions(?:/|\))))[^)\s]*)\)""")
    private val LINK_SEPARATORS = Regex("""[\s·•|,-]""")
    private val BLANK_LINES = Regex("""\n{3,}""")
    /** `[1][2]` is two citations, not a reference-style link. */
    private val PAIRED_CITATION = Regex("""\[(\d{1,2})\](?=\[\d{1,2}\])""")
    /** `[n]` that is not already a link or a reference definition. */
    private val CITATION = Regex("""\[(\d{1,2})\](?![(:\[])""")

    /**
     * The source list after "Sources:" read into rows, `[n]` in the text made links to source n, and every in-app link collected into
     * the buttons under the answer, its words staying in the sentence.
     */
    fun parseAnswer(text: String): AssistantAnswer {
        val lines = text.replace("\r\n", "\n").split("\n")
        val heading = lines.indexOfFirst(SOURCES_HEADING::matches)
        var end = if (heading >= 0) heading else lines.size
        var sourceLines = if (heading >= 0) lines.drop(heading + 1) else emptyList()
        // A list written with no heading still reads as one when it closes the answer.
        if (heading < 0) {
            val last = lines.indexOfLast { it.isNotBlank() && !SOURCE_LINE.containsMatchIn(it) }
            val tail = lines.drop(last + 1)
            if (tail.any(SOURCE_LINE::containsMatchIn)) { sourceLines = tail; end = last + 1 }
        }
        val sources = sourceLines.mapNotNull { line ->
            SOURCE_LINE.find(line)?.destructured?.let { (n, title, href) -> articlePath(href)?.let { AssistantSource(n.toInt(), title.trim(), it) } }
        }
        val buttons = mutableListOf<AssistantLinkButton>()
        fun collect(match: MatchResult): String {
            val (label, href) = match.destructured
            if (buttons.none { it.href == href }) buttons += AssistantLinkButton(label.trim(), href)
            return label
        }
        // A line that is nothing but in-app links is said by the buttons, so it leaves the body.
        fun linksAlone(line: String) = APP_LINK.containsMatchIn(line) && line.replace(APP_LINK, "").replace(LINK_SEPARATORS, "").isEmpty()
        val (alone, kept) = lines.take(end).partition(::linksAlone)
        alone.forEach { line -> APP_LINK.findAll(line).forEach(::collect) }
        val known = sources.map { it.n }.toSet()
        val body = kept.joinToString("\n").replace(BLANK_LINES, "\n\n").trimEnd()
            .replace(APP_LINK, ::collect)
            .replace(PAIRED_CITATION, "[$1] ")
            .replace(CITATION) { if (it.groupValues[1].toInt() in known) cite(it) else it.value }
        return AssistantAnswer(body, sources, buttons)
    }

    private fun cite(match: MatchResult) = match.groupValues[1].let { "[$it]($CITE$it)" }

    /** A last line that may still become the "Sources:" heading or a source under it. */
    private val SOURCE_STARTED = Regex("""^\s*(?:[-*]\s*)?\[\d{1,2}\]:?\s*(?:\[.*)?$""")
    private val HEADING_MARKS = Regex("""^[\s#*]+""")
    private val CHINESE_HEADING_STARTED = Regex("""^(?:参|参考|参考来|参考来源|来|来源)[:：]?$""")
    private fun headingStarted(line: String): Boolean {
        val words = line.replace(HEADING_MARKS, "").lowercase()
        return line.isNotBlank() && ("sources:".startsWith(words) || CHINESE_HEADING_STARTED.matches(words))
    }
    /** A link, or a citation, the text ends inside of. */
    private val LINK_STARTED = Regex("""\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$""")

    /**
     * An answer still being written: [parseAnswer]'s body without what is only half there — a link, the source list — and with every
     * `[n]` a citation already, as the list that names its source comes last. Sources and buttons wait for the whole answer.
     */
    fun parseDraft(text: String): AssistantAnswer {
        val cut = text.lastIndexOf('\n') + 1
        val last = text.substring(cut)
        val shown = if (SOURCE_STARTED.matches(last) || headingStarted(last)) text.take(cut) else text.replace(LINK_STARTED, "")
        return AssistantAnswer(parseAnswer(shown).body.replace(CITATION, ::cite), emptyList(), emptyList())
    }

    /** The source number of a citation link made by [parseAnswer], else null. */
    fun citation(href: String): Int? = href.takeIf { it.startsWith(CITE) }?.removePrefix(CITE)?.toIntOrNull()

    private val QUESTIONS_LINK = Regex("""^orbit:/help/questions(?:/|$)""")

    /** An article's path, or null for any other link: the person's own questions, under `/help/questions`, are none (web `helpArticleLink`). */
    private fun articlePath(href: String): String? =
        href.takeIf { it.startsWith("${ORBIT_LINK}help/") && !QUESTIONS_LINK.containsMatchIn(it) }?.drop(ORBIT_LINK.length - 1)

    /**
     * Where an in-app `orbit:/…` link goes for this reader, as a path under the server; null when its target does not exist for them: an
     * administrator's page for a member, or a placeholder the account has nothing to put in. A machine placeholder takes the first
     * offline machine, else the first.
     */
    fun resolveLink(href: String, account: AssistantAccount): String? {
        if (!href.startsWith(ORBIT_LINK)) return null
        articlePath(href)?.let { return it }
        val path = href.drop(ORBIT_LINK.length - 1)
        val segments = path.substringBefore('#').split('/')
        if (segments.getOrNull(1) == "admin" && !account.admin) return null
        val machine = (account.machines.firstOrNull { it.second } ?: account.machines.firstOrNull())?.first
        val resolved = segments.mapIndexed { i, segment ->
            if (!segment.startsWith(":")) segment else when (segments[i - 1]) {
                "machines", "runners" -> machine
                "workspaces" -> account.workspaces.firstOrNull()
                else -> null
            } ?: return null
        }
        return resolved.joinToString("/") + path.substringAfter('#', "").let { if (it.isEmpty()) "" else "#$it" }
    }

    // ── the conversation ────────────────────────────────────────────────────────────────────────────────────────────

    /** Each question, and the answer it got or why there is none. */
    fun exchanges(messages: List<AssistantMessage>): List<AssistantExchange> {
        val out = mutableListOf<AssistantExchange>()
        messages.forEachIndexed { index, m ->
            when (m.role) {
                "user" -> out += AssistantExchange(m.text, m.attachmentIds, index, m.at)
                "assistant" -> out.removeLastOrNull()?.let { current ->
                    val card = AssistantCard.of(m.card)
                    out += if (m.error != null) current.copy(error = m.error, card = card) else current.copy(answer = m.text, card = card)
                }
            }
        }
        return out
    }

    /** The change an answer proposed, and where it stands. */
    fun actionUnder(conversation: AssistantConversation, exchange: AssistantExchange): AssistantAction? =
        (exchange.card as? AssistantCard.Change)?.let { card -> conversation.actions.firstOrNull { it.id == card.actionId } }

    /** The Send feedback card an answer offered, and where it stands. */
    fun feedbackUnder(conversation: AssistantConversation, exchange: AssistantExchange): AssistantFeedback? =
        (exchange.card as? AssistantCard.SendFeedback)?.let { card -> conversation.feedback.firstOrNull { it.id == card.feedbackId } }

    /** The reply to a report an answer drafted, and where it stands. */
    fun replyUnder(conversation: AssistantConversation, exchange: AssistantExchange): AssistantReply? =
        (exchange.card as? AssistantCard.ReplyFeedback)?.let { card -> conversation.replies.firstOrNull { it.id == card.replyId } }

    /**
     * Whether a drafted report folds to one line: the conversation has a later card, so that one problem is not sent twice, and the
     * person has not [opened] this one again.
     */
    fun foldsDraft(card: AssistantFeedback, cards: List<AssistantFeedback>, opened: Boolean): Boolean =
        card.state != "sent" && !opened && cards.lastOrNull()?.id != card.id

    /** The same for a drafted reply, so that one thing is not said twice. */
    fun foldsReply(card: AssistantReply, cards: List<AssistantReply>, opened: Boolean): Boolean =
        card.state != "sent" && !opened && cards.lastOrNull()?.id != card.id

    /**
     * A sent report's discussion as its card shows it, oldest first, and how many earlier entries it folds: from the first unread one, or
     * else the newest, with the other side's words just before it. [fresh] are those that were unread when the card was drawn: a card on
     * screen counts as read. Web: `GuideFeedbackView`.
     */
    fun updates(card: AssistantFeedback, fresh: Collection<String>, all: Boolean): Pair<List<AssistantFeedbackUpdate>, Int> {
        val updates = card.updates
        val start = updates.indexOfFirst { it.unread || it.id in fresh }.takeIf { it >= 0 } ?: maxOf(0, updates.size - 1)
        val answers = start > 0 && updates[start - 1].sender != updates[start].sender
        val earlier = if (all) 0 else start - (if (answers) 1 else 0)
        return updates.drop(earlier) to earlier
    }

    /** The update that has to be on screen for the unread ones to count as read: the newest of them, which stands lowest. */
    fun updateToSee(card: AssistantFeedback): AssistantFeedbackUpdate? = card.updates.lastOrNull { it.unread }

    /** Whether an answer is asked about ("Did this answer it?", and Still stuck after a No). Under a sent report or reply it would read as "is the bug fixed?". */
    fun asksVerdict(conversation: AssistantConversation, exchange: AssistantExchange): Boolean =
        exchange.answer.isNotEmpty() && feedbackUnder(conversation, exchange)?.state != "sent" && replyUnder(conversation, exchange)?.state != "sent"

    /** The collections drawn under exchange [i]: those asked for after its question and before the next one. A discarded one is gone. */
    fun checksUnder(checks: List<AssistantCheck>, exchanges: List<AssistantExchange>, i: Int): List<AssistantCheck> {
        val until = exchanges.getOrNull(i + 1)?.at
        return checks.filter { it.state != "discarded" && it.askedAt >= exchanges[i].at && (until == null || it.askedAt < until) }
    }

    /** What an answer's Yes / No is counted under: the conversation and the question's place in it. */
    fun answerId(askId: String, index: Int) = "$askId:$index"

    private val CAMEL = Regex("""([a-z0-9])([A-Z])""")

    /** A check's facts as the person reads them, one `name: value` each: `signedIn` reads "signed in", a flag yes or no. */
    fun factLines(facts: JsonObject?): List<String> = facts.orEmpty().map { (key, value) ->
        val name = key.replace(CAMEL, "$1 $2").lowercase()
        val shown = when {
            value is JsonNull -> "unknown"
            value !is JsonPrimitive -> value.toString()
            else -> value.takeUnless { it.isString }?.booleanOrNull?.let { if (it) "yes" else "no" } ?: value.content
        }
        "$name: $shown"
    }

    /** Three questions a new conversation suggests: an offline machine by its name first, then what anybody starts with. */
    fun suggestions(offlineMachine: String?, l10n: OrbitL10n): List<String> = (listOfNotNull(
        offlineMachine?.let { l10n.t(Common.helpAskOfflineMachineQ, mapOf("name" to it)) }) +
        listOf(Common.helpAskFallbackQ1, Common.helpAskFallbackQ2, Common.helpAskFallbackQ3).map { l10n.t(it) }).take(3)

    // ── past conversations ──────────────────────────────────────────────────────────────────────────────────────────

    /** What a row says at its end: the time, today, or the day; how it ended instead, unless it was simply answered. */
    fun rowWhen(row: AssistantRow, now: Instant, l10n: OrbitL10n, zone: ZoneId = ZoneId.systemDefault()): String {
        when (row.outcome) {
            "working" -> return l10n.t(Common.helpOutcomeWorking)
            "failed" -> return l10n.t(Common.helpOutcomeFailed)
            "with-admin" -> return l10n.t(Common.helpOutcomeWithAdmin)
        }
        val day = runCatching { Instant.parse(row.createdAt).atZone(zone).toLocalDate() }.getOrNull() ?: return ""
        val today = now.atZone(zone).toLocalDate()
        return if (day == today) clock(row.createdAt, zone) else l10n.formatDay(day, today)
    }

    /** When something on a card happened: the time, after its day unless that is today; "" for a time that cannot be read. */
    fun saidAt(iso: String?, now: Instant, l10n: OrbitL10n, zone: ZoneId = ZoneId.systemDefault()): String {
        val at = runCatching { Instant.parse(iso) }.getOrNull() ?: return ""
        val time = l10n.formatTime(Date.from(at), TimeZone.getTimeZone(zone))
        return if (at.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate()) time
            else l10n.formatDate(Date.from(at), TimeZone.getTimeZone(zone)) + " " + time
    }

    /** `10:12`; "" for a time that cannot be read. */
    fun clock(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String =
        runCatching { DateTimeFormatter.ofPattern("HH:mm").format(Instant.parse(iso).atZone(zone)) }.getOrDefault("")
}
