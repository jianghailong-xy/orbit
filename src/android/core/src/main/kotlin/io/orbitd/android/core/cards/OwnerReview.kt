package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/**
 * The review on an owner-confirmation card (A08-1; OrbitKit `OwnerConfirmationReview`, contract
 * docs/owner-confirmation-review-contract.md §5–§9): what the card's review bar draws for one review, what a press says
 * about it, and what a receipt lists afterwards. Read off `GET /tasks/:taskId/owner-confirmation`'s `waiting.review`, a
 * decision's `review`, and `reviewerReturns` — held to `src/shared/src/owner-confirmation-review.fixture.json`, the cases
 * the web and the Apple clients are proved against.
 */
open class OwnerReviewWords(val l10n: OrbitL10n, private val reader: TeamAccounts.Reader? = null) {
    protected fun t(key: String, args: Map<String, Any> = emptyMap()) = l10n.t(key, args)

    // The words (OrbitKit `OwnerConfirmations`, web `OwnerConfirmationReview.tsx`).
    val heading get() = t(Projects.confirmTaskHeading)
    val provenance get() = t(Projects.doneFromOrbit)
    val yours get() = t(Projects.confirmTaskYours)
    val sendBackHint get() = t(Projects.confirmTaskSendBackHint)
    val underReview get() = t(Projects.confirmReviewUnder)
    val reviewHeading get() = t(Projects.confirmReviewHeading)
    val reviewerFallback get() = t(Projects.confirmReviewer)
    val reviewWillAsk get() = t(Projects.confirmReviewWillAsk)
    val reviewWillShowHere get() = t(Projects.confirmReviewWillShow)
    val reviewChecked get() = t(Projects.confirmReviewChecked)
    val reviewNotChecked get() = t(Projects.confirmReviewNotChecked)
    val reviewLeftOpen get() = t(Projects.confirmReviewLeftOpen)
    val reviewProblem get() = t(Projects.confirmReviewProblem)
    val notReviewed get() = t(Projects.confirmNotReviewed)
    val notReviewedTail get() = t(Projects.confirmNotReviewedTail)
    val notReviewedReviewerEnded get() = t(Projects.confirmNotReviewedEnded)
    val notReviewedReviewerStopped get() = t(Projects.confirmNotReviewedStopped)
    val notReviewedCoordinatorPaused get() = t(Projects.confirmNotReviewedPaused)
    val notReviewedAutomaticOff get() = t(Projects.confirmNotReviewedAutomaticOff)
    val notReviewedNoCoordinator get() = t(Projects.confirmNotReviewedNoCoordinator)
    val notReviewedUnreachable get() = t(Projects.confirmNotReviewedUnreachable)
    val reviewOutdated get() = t(Projects.confirmReviewOutdated)
    val reviewEarlierReport get() = t(Projects.confirmReviewEarlierReport)
    val showOldReview get() = t(Projects.confirmReviewShowOld)
    val returnedToAgent get() = t(Projects.confirmReviewReturned)
    val returnedFooter get() = t(Projects.confirmReviewReturnedFooter)
    val sentBackByReviewer get() = t(Projects.confirmReviewSentBack)
    val reviewEvidence get() = t(Projects.taskEvidenceTitle)
    val answersSentWithConfirm get() = t(Projects.confirmReviewAnswersSent)
    val yourAnswers get() = t(Projects.confirmReviewYourAnswers)
    val answerNotShown get() = t(Projects.confirmReviewAnswerNotShown)
    val beforeReview get() = t(Projects.confirmReviewBefore)
    val reviewRequested get() = t(Projects.confirmReviewRequested)
    /** The card the reviewer's conversation draws for the owner's answers handed to it (contract §7 Q5; web `YouConfirmedCard`). */
    val youConfirmed get() = t(Projects.confirmReviewYouConfirmed)
    /** The same on [card], naming the team's member who confirmed where that is not the reader. */
    fun confirmedHeading(card: JsonObject): String =
        member(card)?.let { t(Projects.confirmReviewMemberConfirmed, mapOf("name" to it)) } ?: youConfirmed
    val answersSentToReviewer get() = t(Projects.confirmReviewAnswersToReviewer)
    fun answersSentToReviewer(card: JsonObject): String =
        member(card)?.let { t(Projects.confirmReviewMemberAnswersToReviewer, mapOf("name" to it)) } ?: answersSentToReviewer
    /** Over the answers [decided] recorded. */
    fun answersHeading(decided: JsonObject): String = member(decided)?.let { t(Projects.confirmReviewMemberAnswers, mapOf("name" to it)) } ?: yourAnswers
    fun answerNotShown(decided: JsonObject): String =
        member(decided)?.let { t(Projects.confirmReviewAnswerNotShownToMember, mapOf("name" to it)) } ?: answerNotShown
    val reviewerWasTold get() = t(Projects.confirmReviewerWasTold)
    val openTaskSession get() = t(Sessions.approvalOpenTaskSession)
    val confirmedHeading get() = t(Projects.confirmTaskConfirmed)
    val sentBackHeading get() = t(Projects.confirmTaskSentBack)
    val showWhatSettledIt get() = t(Projects.confirmTaskShowCounted)
    val hideWhatSettledIt get() = t(Projects.confirmTaskHideCounted)
    val recommended get() = t(Sessions.ownerRequestRecommended)
    val otherOwnWords get() = t(Sessions.approvalCoordinatorOther)
    val notRecorded get() = t(Projects.evidenceDecisionRefused)
    val notRecordedStale get() = t(Projects.confirmTaskStale)

    fun refusalTitle(code: String?) = if (code != null && code in OwnerReview.staleCodes) notRecordedStale else notRecorded

    fun reviewerName(title: String?): String = title?.trim()?.ifEmpty { null } ?: reviewerFallback

    /** A review window as `No answer within <window>.` says it: `30 min`, `2 h`, `1 h 30 min`. */
    fun windowWords(seconds: Int): String {
        val minutes = maxOf(1, Math.round(seconds / 60.0).toInt())
        val hours = minutes / 60
        val rest = minutes % 60
        if (hours == 0) return t(Projects.confirmReviewMinutes, mapOf("count" to rest))
        return if (rest == 0) t(Projects.confirmReviewHours, mapOf("count" to hours))
            else t(Projects.confirmReviewHoursMinutes, mapOf("hours" to hours, "minutes" to rest))
    }

    /** Why nobody reviewed it, then who has checked it; a reason this build does not know says the second half alone. */
    fun notReviewedNote(reason: String?, windowSeconds: Int): String {
        val why = when (reason) {
            "TIMED_OUT" -> t(Projects.confirmReviewNoAnswer, mapOf("window" to windowWords(windowSeconds)))
            "REVIEWER_ENDED" -> notReviewedReviewerEnded
            "REVIEWER_STOPPED" -> notReviewedReviewerStopped
            "COORDINATOR_PAUSED" -> notReviewedCoordinatorPaused
            "AUTOMATIC_OFF" -> notReviewedAutomaticOff
            "NO_COORDINATOR" -> notReviewedNoCoordinator
            "UNREACHABLE" -> notReviewedUnreachable
            else -> ""
        }
        return "$why$notReviewedTail".trim()
    }

    /** The member of a team who made [decision], where that is not the reader. */
    private fun member(decision: JsonObject) = reader?.decidedBy(decision.text("decidedById"), l10n)

    fun problemsFoundLine(problems: Int, name: String? = null) =
        if (name != null) t(Projects.confirmReviewProblemsFoundByMember, mapOf("count" to problems, "name" to name))
        else t(Projects.confirmReviewProblemsFound, mapOf("count" to problems))

    /** What the bar draws for one review, where it is drawn (§6 H3, §8 B6, §9 L3). [clock] writes an instant as the card writes
     * its times, and answers null for one it cannot read. [decided] is the decision whose receipt it is under. */
    fun bar(review: JsonObject, place: OwnerReview.Place, decided: JsonObject? = null, clock: (String) -> String?): OwnerReview.Bar {
        fun bar(time: String?, sha: String?, lines: List<OwnerReview.Line>, shaStruck: Boolean = false, folded: List<OwnerReview.Line> = emptyList(),
            reopen: Boolean = false) =
            OwnerReview.Bar(reviewerName(review.obj("reviewer")?.text("title")), time, shortSha(sha), shaStruck, lines, folded, reopen)
        // Under a receipt, problems found after the confirmation outrank whatever state the review is in.
        val found = review.obj("problems")
        if (place == OwnerReview.Place.RECEIPT && found != null) {
            return bar(found.text("recordedAt")?.let(clock), found.text("reviewedSha"),
                listOf(OwnerReview.Line("HEADLINE", problemsFoundLine(found.objects("problems").size, decided?.let(::member)), warn = true)) +
                    problemRows(found.objects("problems")), reopen = true)
        }
        val record = review.obj("review")
        return when (review.text("state")) {
            "UNDER_REVIEW" -> bar(null, null, listOf(
                OwnerReview.Line("STATUS", review.text("since")?.let(clock)?.let { t(Projects.confirmReviewSince, mapOf("time" to it)) } ?: underReview,
                    icon = "CLOCK", warn = false),
                OwnerReview.Line("NOTE", if (place == OwnerReview.Place.CARD) reviewWillAsk else reviewWillShowHere)))
            "NOT_REVIEWED" -> bar(null, null, listOf(
                OwnerReview.Line("STATUS", notReviewed, icon = "DASH", warn = false),
                OwnerReview.Line("NOTE", notReviewedNote(review.text("notReviewedReason"), review.number("windowSeconds") ?: 0))))
            "RETURNED" -> {
                val returned = review.obj("returned")
                val lines = buildList {
                    add(OwnerReview.Line("STATUS", returnedToAgent, warn = false))
                    returned?.text("reason")?.takeIf { it.isNotBlank() }?.let { add(OwnerReview.Line("QUOTE", it)) }
                    addAll(problemRows(returned?.objects("problems").orEmpty()))
                    add(OwnerReview.Line("FOOTER", returnedFooter))
                }
                bar(returned?.text("recordedAt")?.let(clock), returned?.text("reviewedSha"), lines)
            }
            "OUTDATED" -> {
                val outdated = review.obj("outdated")
                val reviewed = shortSha(record?.text("reviewedSha"))
                val now = shortSha(outdated?.text("branchSha"))
                val note = when {
                    outdated?.text("cause") == "NEWER_REPORT" -> reviewEarlierReport
                    reviewed != null && now != null -> t(Projects.confirmReviewWrittenFor, mapOf("reviewed" to reviewed, "now" to now))
                    else -> null
                }
                bar(record?.text("recordedAt")?.let(clock), record?.text("reviewedSha"),
                    listOfNotNull(OwnerReview.Line("STATUS", reviewOutdated, warn = true), note?.let { OwnerReview.Line("NOTE", it) }),
                    shaStruck = true, folded = recordLines(review, answers = false))
            }
            else -> bar(record?.text("recordedAt")?.let(clock), record?.text("reviewedSha"),
                recordLines(review, answers = place == OwnerReview.Place.CARD))
        }
    }

    /** A REVIEW record's lines in their order: Orbit's first line, the card's answers, the lists, the reviewer's quote. */
    private fun recordLines(review: JsonObject, answers: Boolean): List<OwnerReview.Line> {
        val record = review.obj("review") ?: return emptyList()
        return buildList {
            headline(review, record)?.let { add(it) }
            if (answers && record.objects("needsYou").isNotEmpty()) add(OwnerReview.Line("ANSWERS", ""))
            listOf(Triple("CHECKED", reviewChecked, "checked"), Triple("NOT_CHECKED", reviewNotChecked, "notChecked"),
                Triple("LEFT_OPEN", reviewLeftOpen, "leftOpen")).forEach { (row, label, key) ->
                val items = record.objects(key)
                if (items.isNotEmpty()) add(OwnerReview.Line("ROW", items.joinToString(" · ") { it.text("text").orEmpty() }, row = row, label = label,
                    keys = items.map { it.text("key").orEmpty() }))
            }
            record.text("judgment")?.takeIf { it.isNotBlank() }?.let { add(OwnerReview.Line("QUOTE", it)) }
        }
    }

    /** The record's own headline: the server's, unless that one is about problems found later; otherwise worked out here. */
    private fun headline(review: JsonObject, record: JsonObject): OwnerReview.Line? {
        val server = review.obj("headline")?.takeIf { it.text("kind") in setOf("NEEDS_YOU", "NOTHING_NEEDS_YOU") }
        return when {
            server?.text("kind") == "NEEDS_YOU" -> needsYouLine(server.text("text").orEmpty(), server.number("more") ?: 0)
            server != null -> nothingNeedsYouLine(server.number("notChecked") ?: 0)
            record.objects("needsYou").isNotEmpty() -> needsYouLine(record.objects("needsYou").first().text("text").orEmpty(), record.objects("needsYou").size - 1)
            else -> nothingNeedsYouLine(record.objects("notChecked").size)
        }
    }
    private fun needsYouLine(text: String, more: Int) = OwnerReview.Line("HEADLINE",
        if (more > 0) t(Projects.confirmReviewNeedsYouMore, mapOf("text" to text, "count" to more)) else t(Projects.confirmReviewNeedsYou, mapOf("text" to text)),
        warn = true)
    private fun nothingNeedsYouLine(notChecked: Int) = OwnerReview.Line("HEADLINE", t(Projects.confirmReviewNothingNeedsYou, mapOf("count" to notChecked)), warn = false)

    /** One row per problem: each is a thing to fix, not one of a list. */
    private fun problemRows(problems: List<JsonObject>) = problems.map {
        OwnerReview.Line("ROW", it.text("text").orEmpty(), row = "PROBLEM", label = reviewProblem, keys = listOf(it.text("key").orEmpty()))
    }

    private fun shortSha(sha: String?) = sha?.takeIf { it.isNotEmpty() }?.take(7)

    /** The receipt's line: which answer, by whom, and when. */
    fun receiptLine(decided: JsonObject, time: String?): String {
        val confirmed = decided.text("decision") == "CONFIRM"
        val name = member(decided)
        return when {
            name != null -> t(if (confirmed) Projects.confirmTaskConfirmedByMember else Projects.confirmTaskSentBackByMember,
                mapOf("name" to name, "time" to (time ?: decided.text("decidedAt").orEmpty())))
            time == null -> t(if (confirmed) Projects.confirmTaskConfirmedByYouUntimed else Projects.confirmTaskSentBackByYouUntimed)
            else -> t(if (confirmed) Projects.confirmTaskConfirmedByYou else Projects.confirmTaskSentBackByYou, mapOf("time" to time))
        }
    }
}

object OwnerReview : OwnerReviewWords(OrbitL10n(UiLanguage.EN)) {
    /** The door's refusals that mean "this card is out of date" (`OWNER_CONFIRMATION_STALE_CODES`). */
    val staleCodes = listOf("OWNER_CONFIRMATION_STALE", "OWNER_CONFIRMATION_NOTHING_TO_SEND_BACK", "OWNER_CONFIRMATION_TASK_SETTLED",
        "OWNER_CONFIRMATION_REVIEW_STALE", "OWNER_CONFIRMATION_ANSWERS_REQUIRED")

    private val states = setOf("UNDER_REVIEW", "REVIEWED", "NOT_REVIEWED", "OUTDATED", "RETURNED")

    /** The review as this build can read it, or null: an unknown state, or a missing field the server always sends, costs the
     * bar and never the card. */
    fun readable(review: JsonElement?): JsonObject? {
        val value = review as? JsonObject ?: return null
        if (value.text("state") !in states || value.text("reviewId") == null || value.obj("reviewer") == null ||
            value.text("since") == null || (value["dueAt"] != JsonNull && value.text("dueAt") == null) || value.number("windowSeconds") == null) return null
        return value
    }

    // the bar, as data

    enum class Place { CARD, RECEIPT }

    /** One line of the bar, in the order it is drawn (`ReviewBar.Line`). */
    data class Line(val kind: String, val text: String, val icon: String? = null, val warn: Boolean? = null,
        val row: String? = null, val label: String? = null, val keys: List<String>? = null) {
        fun json() = buildJsonObject {
            put("kind", kind); icon?.let { put("icon", it) }; put("text", text); warn?.let { put("warn", it) }
            row?.let { put("row", it) }; label?.let { put("label", it) }; keys?.let { k -> putJsonArray("keys") { k.forEach { add(it) } } }
        }
    }

    /** What the bar draws for one review (`ReviewBar`): the heading's reviewer, time and commit, its lines, the old review behind
     * `Show the old review`, and whether it offers Reopen task. */
    data class Bar(val reviewer: String, val time: String?, val sha: String?, val shaStruck: Boolean, val lines: List<Line>,
        val folded: List<Line> = emptyList(), val reopen: Boolean = false) {
        fun json() = buildJsonObject {
            put("reviewer", reviewer); put("time", time); put("sha", sha); put("shaStruck", shaStruck)
            put("lines", JsonArray(lines.map { it.json() })); put("folded", JsonArray(folded.map { it.json() })); put("reopen", reopen)
        }
    }

    /** Every item the bar's rows can name, by key: the review's lists, its questions and either kind of problem. */
    fun itemsByKey(review: JsonObject): Map<String, JsonObject> = buildMap {
        review.obj("review")?.let { record ->
            (record.objects("checked") + record.objects("notChecked") + record.objects("leftOpen") + record.objects("needsYou"))
                .forEach { item -> item.text("key")?.let { put(it, item) } }
        }
        (review.obj("returned")?.objects("problems").orEmpty() + review.obj("problems")?.objects("problems").orEmpty())
            .forEach { item -> item.text("key")?.let { put(it, item) } }
    }

    // the owner's answers (§7)

    /** The questions the card asks: those of a review it draws as REVIEWED. An outdated review's old questions are not answerable. */
    fun questions(review: JsonObject?): List<JsonObject> =
        if (review?.text("state") == "REVIEWED") review.obj("review")?.objects("needsYou").orEmpty() else emptyList()

    /** What a question is answered with now: the owner's choice, or its recommendation untouched. */
    fun choice(question: JsonObject, choices: List<OwnerAnswer>): OwnerAnswer {
        val key = question.text("key").orEmpty()
        return choices.lastOrNull { it.key == key } ?: OwnerAnswer(key, question.number("recommendedOption"))
    }

    /** What a confirmation from the card says about the review it drew (§7 Q3): the record it showed — the old one, for an outdated
     * review — and an answer to each of that record's questions, exactly one of `option` and `text`. */
    fun answered(review: JsonObject?, choices: List<OwnerAnswer>): Pair<JsonElement, List<JsonObject>> {
        if (review?.text("state") !in setOf("REVIEWED", "OUTDATED")) return JsonNull to emptyList()
        val answers = questions(review).map { question ->
            val chosen = choice(question, choices)
            buildJsonObject {
                put("key", question.text("key").orEmpty())
                if (chosen.option != null) put("option", chosen.option) else put("text", chosen.text.orEmpty().trim())
            }
        }
        return (review!!.obj("review")?.get("recordId") ?: JsonNull) to answers
    }

    /** Whether every question has an answer the door would take: an Other with no words has none, and Confirm done waits (§6 H4). */
    fun complete(review: JsonObject?, choices: List<OwnerAnswer>): Boolean =
        questions(review).all { question -> choice(question, choices).let { it.option != null || !it.text.isNullOrBlank() } }

    /** The receipt's `Your answers`: each question, then what was chosen or said (§7 Q5); the flag marks an answer an app
     * recorded for the owner without showing them the question. */
    fun answerLines(decided: JsonObject): List<Pair<String, Boolean>> {
        val questions = decided.obj("review")?.obj("review")?.objects("needsYou").orEmpty().associateBy { it.text("key") }
        return decided.objects("answers").map { answer ->
            val key = answer.text("key").orEmpty()
            val question = questions[key]
            val option = answer.number("option")
            val said = if (option != null) question?.objects("options")?.getOrNull(option)?.text("label") ?: "${option + 1}"
                else answer.text("text").orEmpty()
            "${question?.text("text") ?: key} — $said" to (answer.text("source") == "NOT_SHOWN")
        }
    }

    /** Whether the review's first record came in after the decision: `Before the review came in`. */
    fun cameInAfter(decided: JsonObject): Boolean {
        val review = decided.obj("review") ?: return false
        val at = parse(decided.text("decidedAt")) ?: return false
        val first = listOf(review.obj("review")?.text("recordedAt"), review.obj("returned")?.text("recordedAt"),
            review.obj("problems")?.text("recordedAt")).mapNotNull(::parse).minOrNull() ?: return false
        return first > at
    }

    /** The moment as every review surface writes it: "16:00", or "9/10 16:00" on another day — a fixed 24-hour clock in the
     * device's zone (OrbitKit `receiptTime`); null for an instant it cannot read. */
/** One answer on a `confirmationAnswers` card: the question, what the owner gave — the option's label, or their own words in
     * quotes — and whether their app never showed the question. */
    data class ConfirmationAnswer(val question: String, val answer: String, val notShown: Boolean)

    /** The answers a `confirmationAnswers` payload carries; an entry with no question or no answer is left out. */
    fun confirmationAnswers(card: JsonObject): List<ConfirmationAnswer> = card.objects("answers").mapNotNull { row ->
        val question = row.text("question") ?: return@mapNotNull null
        val answer = row.text("choice") ?: row.text("text")?.let { "“$it”" } ?: return@mapNotNull null
        ConfirmationAnswer(question, answer, row["notShown"] == JsonPrimitive(true))
    }

        /** The reader's own short clock — the one the transcript's own times use (`ExchangeFold`, web `decisionReceiptTime`) — and the day before it when it was another day. */
        fun receiptTime(iso: String, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String? {
        val at = parse(iso)?.atZone(zone) ?: return null
        val clock = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(at)
        return if (at.toLocalDate() == ZonedDateTime.ofInstant(now, zone).toLocalDate()) clock else "${at.monthValue}/${at.dayOfMonth} $clock"
    }

    /** Whether a receipt's Reopen task may be offered: the bar found problems, and the task has settled. */
    fun reopenOffered(status: String?) = status in setOf("DONE", "CANCELLED", "FAILED")

    /** The reports of this session's run that its reviewer sent back: each was a card here, and is drawn as the record it became. */
    fun returnsIn(view: JsonObject?, sessionId: String): List<JsonObject> =
        view?.objects("reviewerReturns").orEmpty().filter { it.text("sessionId") == sessionId && readable(it["review"]) != null }

    private fun parse(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }
}
