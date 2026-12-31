package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId

/**
 * What a coordinator's question becomes once it has ended — answered, here or at another end, or withdrawn (A08-13; OrbitKit
 * `CoordinatorQuestions`, contract §5.2 R10, R12). The open-items read carries each as a record (`closedQuestions`, newest first):
 * the question as it was asked, every option, what the owner chose and wrote, and where the answer went. The conversation draws it
 * where its question card was, under the same address, as a record that asks nothing: the card says what was asked and how it ended,
 * and its review replays the question with the answer ticked. An answer pressed here is drawn from what was sent until the read has
 * it. The words are iOS's (`CoordinatorQuestionsTest` reads OrbitKit's source).
 */
object CoordinatorQuestions {
    val answeredHeading: String get() = englishWords.t(Sessions.approvalCoordinatorAnswered)
    val withdrawnHeading: String get() = englishWords.t(Sessions.approvalCoordinatorWithdrawn)
    val provenance: String get() = englishWords.t(Sessions.approvalCoordinatorFrom)
    val recommended: String get() = englishWords.t(Sessions.ownerRequestRecommended)
    val deliveredToCoordinator: String get() = englishWords.t(Sessions.approvalCoordinatorDelivered)
    val waitingForCoordinator: String get() = englishWords.t(Sessions.approvalCoordinatorWaiting)
    /** An answer on the queue behind the turn its coordinator is running: told, but not read yet (web `QUEUED_FOR_COORDINATOR`). */
    val queuedForCoordinator: String get() = englishWords.t(Sessions.approvalCoordinatorQueued)
    val freeAnswerPrompt: String get() = englishWords.t(Sessions.ownerRequestYourAnswer)
    val otherOption: String get() = englishWords.t(Sessions.approvalCoordinatorOther)
    val answeredByYou: String get() = englishWords.t(Sessions.approvalCoordinatorAnsweredByYou)
    val withdrawnByCoordinator: String get() = englishWords.t(Sessions.approvalCoordinatorWithdrawnByCoordinator)
    val withdrawnByYou: String get() = englishWords.t(Sessions.approvalCoordinatorWithdrawnByYou)
    val coordinatorWithdrew: String get() = englishWords.t(Sessions.approvalCoordinatorItWithdrew)
    val youWithdrew: String get() = englishWords.t(Sessions.approvalCoordinatorYouWithdrew)
    val yourNote: String get() = englishWords.t(Sessions.approvalCoordinatorYourNote)
    val viewDetails: String get() = englishWords.t(Sessions.approvalCoordinatorViewDetails)
    /** The unfolded record's last row, folding it back (board card-ui-polish ③; OrbitKit's `hideDetails`, the web's `HIDE_DETAILS`). */
    val hideDetails: String get() = englishWords.t(Sessions.approvalCoordinatorHideDetails)
    /** What the card calls a file the question links when the question itself gave no name (web `ATTACHED_FILE`). */
    val attachedFile: String get() = englishWords.t(Sessions.approvalCoordinatorAttachedFile)

    /** A file the question links rather than draws: `[name](orbit-attachment:<id> "title")`. */
    private val attachmentLink = Regex("""\[([^\]]*)\]\(\s*<?orbit-attachment:([0-9a-zA-Z-]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)""")
    /** An id written as bare prose — not a link's target, not inside code (the web's `BARE_ATTACHMENT`). */
    private val bareAttachment = Regex("""(^|[^(<`\w:/-])orbit-attachment:([0-9a-zA-Z-]+)""")

    /**
     * The files a question links, each turned into the `[name](orbit-attachment:<id>)` link the Markdown renderer draws as the file
     * row (`MarkdownFileRef`). A coordinator often writes the id bare, and a translation may flatten the link into prose — [shown]
     * then differs from [asked] — and either way an id is nothing a person can open. The name is read from the question as asked:
     * the link's title, else its text, else [attachedFile] (the web's `linkQuestionFiles`, OrbitKit's `linkingFiles`). Ids inside
     * inline code and links that are still links are left alone.
     */
    fun linkFiles(asked: String, shown: String = asked, l10n: OrbitL10n = englishWords): String {
        val names = mutableMapOf<String, String>()
        attachmentLink.findAll(asked).forEach { match ->
            val name = listOf(3, 4, 1).map { match.groupValues[it].trim() }.firstOrNull { it.isNotEmpty() } ?: return@forEach
            names.putIfAbsent(match.groupValues[2], name)
        }
        val escape = Regex("""[\[\]\\]""")
        return bareAttachment.replace(shown) { match ->
            val name = (names[match.groupValues[2]] ?: l10n.t(Sessions.approvalCoordinatorAttachedFile)).replace(escape) { "\\${it.value}" }
            "${match.groupValues[1]}[$name](orbit-attachment:${match.groupValues[2]})"
        }
    }

    /** Whether a closed question is one this build can draw: an address, the question asked, and when and how it ended. */
    fun readable(record: JsonObject): Boolean = record.text("itemId") != null && record.obj("question")?.text("question") != null &&
        record.text("resolvedAt") != null && record.text("resolution") in setOf("ANSWERED", "WITHDRAWN")

    /**
     * The records a conversation draws, oldest first by the moment each ended — the read is newest first, and two answered seconds
     * apart read top-down in the order they were answered — with [answered], the answers pressed here, standing in for any the read
     * does not carry yet. A record the read does carry is the read's.
     */
    fun receipts(items: JsonObject?, answered: Map<String, JsonObject> = emptyMap()): List<JsonObject> {
        val read = items?.objects("closedQuestions").orEmpty().filter(::readable)
        val known = read.mapNotNull { it.text("itemId") }.toSet()
        val local = answered.filterKeys { it !in known }.values.filter(::readable)
        return (read.reversed() + local).withIndex()
            .sortedWith(compareBy<IndexedValue<JsonObject>, Instant?>(nullsLast()) { parse(it.value.text("resolvedAt")) }.thenBy { it.index })
            .map { it.value }
    }

    /** The answer this device just sent, as the record the read will publish: the question it answered, what was chosen and written,
     * who sent it ([readerId]), and where the door says it went. */
    fun answeredHere(row: JsonObject, option: Int?, text: String?, response: JsonObject?, at: Instant = Instant.now(),
        readerId: String? = null): JsonObject = buildJsonObject {
        val moment = at.toString()
        put("itemId", row.text("itemId"))
        row.obj("question")?.let { put("question", it) }
        put("askedAt", row.text("waitingSince"))
        put("resolution", "ANSWERED"); put("resolvedBy", "USER"); put("resolvedAt", moment)
        put("resolvedByUserId", readerId)
        putJsonObject("answer") {
            put("option", option?.let(::JsonPrimitive) ?: JsonNull)
            put("text", text?.trim()?.takeIf { it.isNotEmpty() }?.let(::JsonPrimitive) ?: JsonNull)
        }
        val delivered = response?.obj("delivery")?.text("sessionId")
        put("delivery", if (delivered == null) JsonNull else buildJsonObject { put("sessionId", delivered); put("at", moment) })
        put("withdrawReason", JsonNull)
    }

    fun withdrawn(record: JsonObject) = record.text("resolution") == "WITHDRAWN"

    fun recordHeading(record: JsonObject, l10n: OrbitL10n = englishWords) =
        l10n.t(if (withdrawn(record)) Sessions.approvalCoordinatorWithdrawn else Sessions.approvalCoordinatorAnswered)

    /** The question's opening as one run of plain text — the Markdown's marks gone, its lines joined — which the card cuts at two.
     * A linked file is named ([linkFiles]) first: flattened, a bare `orbit-attachment:<id>` would be the preview's words. */
    fun lead(question: JsonObject?, l10n: OrbitL10n = englishWords): String = CardPreviews.plainText(question?.text("question")?.let { linkFiles(it, l10n = l10n) })
        .replace(Regex("(?m)^[ \\t]*(?:•|[0-9]{1,9}[.)])[ \\t]+"), "")
        .replace(Regex("\\s+"), " ").trim()

    private fun options(record: JsonObject) = record.obj("question")?.objects("options").orEmpty()

    /** The option the owner chose, when it is one the question offered. */
    fun chosenOption(record: JsonObject): Int? = record.obj("answer")?.number("option")?.takeIf { it in options(record).indices }

    /** What the owner wrote, trimmed; null when they wrote nothing. */
    private fun words(record: JsonObject): String? = record.obj("answer")?.text("text")?.trim()?.takeIf { it.isNotEmpty() }

    /** The card's answer line: the chosen option's label, or the owner's own words in quotes; null when withdrawn. */
    fun answerLine(record: JsonObject): String? {
        if (withdrawn(record)) return null
        chosenOption(record)?.let { return options(record)[it].text("label").orEmpty() }
        return words(record)?.let { "“$it”" }
    }

    /** The note under the answer line, in quotes: what the owner wrote beside the option they chose. */
    fun noteLine(record: JsonObject): String? =
        if (withdrawn(record) || chosenOption(record) == null) null else words(record)?.let { "“$it”" }

    /** The orange line an answer carries while no coordinator has had it. */
    fun waitingLine(record: JsonObject, l10n: OrbitL10n = englishWords): String? =
        if (withdrawn(record) || record.obj("delivery") != null) null else l10n.t(Sessions.approvalCoordinatorWaiting)

    /** The member of a team who ended it, where that is not the reader. */
    private fun member(record: JsonObject, l10n: OrbitL10n, reader: TeamAccounts.Reader?) = reader?.decidedBy(record.text("resolvedByUserId"), l10n)

    /** Who took a withdrawn question back. */
    fun withdrewLine(record: JsonObject, l10n: OrbitL10n = englishWords, reader: TeamAccounts.Reader? = null): String? = when {
        !withdrawn(record) -> null
        record.text("resolvedBy") != "USER" -> l10n.t(Sessions.approvalCoordinatorItWithdrew)
        else -> member(record, l10n, reader)?.let { l10n.t(Sessions.approvalCoordinatorWithdrawnByMember, mapOf("name" to it)) }
            ?: l10n.t(Sessions.approvalCoordinatorYouWithdrew)
    }

    /** The reason it was withdrawn with, in quotes. */
    fun withdrawReasonLine(record: JsonObject): String? =
        if (!withdrawn(record)) null else record.text("withdrawReason")?.trim()?.takeIf { it.isNotEmpty() }?.let { "“$it”" }

    /** When it ended: the clock on the day, the date as well after (the receipts' rule). */
    fun time(record: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String? =
        record.text("resolvedAt")?.let { OwnerReview.receiptTime(it, now, zone) }

    /** The sheet's line beside FROM COORDINATOR: "asked 08:10". */
    fun askedAtLine(record: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = englishWords): String? =
        record.text("askedAt")?.let { OwnerReview.receiptTime(it, now, zone) }?.let { l10n.t(Sessions.approvalCoordinatorAskedAt, mapOf("time" to it)) }

    /** Whether the sheet ticks the Other row: words alone, on a question that offered options. */
    fun choseOther(record: JsonObject): Boolean =
        !withdrawn(record) && options(record).isNotEmpty() && chosenOption(record) == null && words(record) != null

    /** The note the sheet puts inside the chosen option, under "Your note". */
    fun note(record: JsonObject): String? = if (chosenOption(record) != null && !withdrawn(record)) words(record) else null

    /** Over the note inside the chosen option: whose it is. */
    fun noteLabel(record: JsonObject, l10n: OrbitL10n = englishWords, reader: TeamAccounts.Reader? = null): String =
        member(record, l10n, reader)?.let { l10n.t(Sessions.approvalCoordinatorMemberNote, mapOf("name" to it)) }
            ?: l10n.t(Sessions.approvalCoordinatorYourNote)

    /** Over the read-only box of a question asked without options: whose answer it is. */
    fun ownWordsLabel(record: JsonObject, l10n: OrbitL10n = englishWords, reader: TeamAccounts.Reader? = null): String =
        member(record, l10n, reader)?.let { l10n.t(Sessions.ownerRequestMemberAnswer, mapOf("name" to it)) }
            ?: l10n.t(Sessions.ownerRequestYourAnswer)

    /** The words under the ticked Other row, or in the read-only "Your answer" box of a question asked without options. */
    fun ownWords(record: JsonObject): String? = if (chosenOption(record) == null && !withdrawn(record)) words(record) else null

    /** The sheet footer's first line, where Send answer was: who ended it, and when. */
    fun footerLine(record: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = englishWords,
        reader: TeamAccounts.Reader? = null): String {
        val name = member(record, l10n, reader)
        val who = when {
            withdrawn(record) && record.text("resolvedBy") != "USER" -> l10n.t(Sessions.approvalCoordinatorWithdrawnByCoordinator)
            name != null -> l10n.t(if (withdrawn(record)) Sessions.approvalCoordinatorWithdrawnByMember else Sessions.approvalCoordinatorAnsweredByMember,
                mapOf("name" to name))
            else -> l10n.t(if (withdrawn(record)) Sessions.approvalCoordinatorWithdrawnByYou else Sessions.approvalCoordinatorAnsweredByYou)
        }
        return time(record, now, zone)?.let { "$who · $it" } ?: who
    }

    /** The footer's second line: where the answer went, or the reason it was withdrawn with. */
    fun footerDetail(record: JsonObject, l10n: OrbitL10n = englishWords): String? =
        if (withdrawn(record)) withdrawReasonLine(record)
        else l10n.t(if (record.obj("delivery") != null) Sessions.approvalCoordinatorDelivered else Sessions.approvalCoordinatorWaiting)

    private fun parse(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }
}
