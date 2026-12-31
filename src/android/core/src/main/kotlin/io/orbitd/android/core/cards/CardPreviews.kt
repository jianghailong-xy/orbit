package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId

/** The tone a card's preview is drawn in (iOS `ApprovalTone`). */
enum class PreviewTone { BLUE, PURPLE, ORANGE }

/** A long decision card as the conversation shows it: its heading, its summary in a few lines, and the press that opens it whole
 * (A08-2; iOS `ApprovalReviewLayout`'s compact preview). A dimmed one is no longer a question, and only opens to be read. */
data class CardPreview(val title: String, val summary: String, val tone: PreviewTone, val dimmed: Boolean = false, val badge: String? = null) {
    val label: String get() = label(englishWords)
    fun label(l10n: OrbitL10n): String = l10n.t(if (dimmed) Sessions.approvalCoordinatorViewDetails else Sessions.approvalViewAndAct)
}

/** What this window pressed in an open review: the card as it was drawn, the press, what was picked or typed with it and when —
 * and, once the door answered, what it said ([state]), kept whatever the reads do to the card after it. */
data class CardPress(val card: InteractionCard, val verb: CardVerb, val input: CardInput, val at: Instant, val state: CardActionState? = null)

/** A review's record (`CardPreviews.record`): its title, and the footer where its buttons were — a round [icon], who did what and
 * when, and what came of it where this window knows. */
data class CardRecord(val title: String, val icon: Icon, val line: String, val detail: String?, val receipt: AcceptanceReceipt? = null) {
    enum class Icon { CHECK, KEPT, REFUSED }
}

/** One row of "What changed" in a receipt's fold: its mark, "4 · New", the words and, for a stricter check, the one it replaced. */
data class ReceiptChange(val mark: String, val kind: String, val text: String, val was: String?)

/** One numbered criterion of a receipt's fold: [text] null = its words are not on record; [tags] from "new", "edited since" and
 * "removed since" — "new" can stand beside either of the others, as on the web. */
data class ReceiptCriterion(val ordinal: Int?, val text: String?, val tags: List<String> = emptyList())

/** What a recorded acceptance confirmation opens to (the web `AcceptanceReceiptFold`): the change rows, the numbered list, a note and the seal. */
data class AcceptanceReceipt(val count: Int, val changes: List<ReceiptChange>, val criteria: List<ReceiptCriterion>, val note: String?, val seal: String) {
    val openLabel get() = CardPreviews.receiptOpenLabel(count)
    fun openLabel(l10n: OrbitL10n) = CardPreviews.receiptOpenLabel(count, l10n)
}

/**
 * Which cards are previews in the conversation, and what a preview says (A08-2; iOS 629e8b87d, 5a2458531). The rule is by kind,
 * never by length: a question, a plan, a batch or a restructure the server previewed, a blocker to resolve, an owner confirmation
 * and the record a reviewer's return left, a criteria decision, the project's criteria, its start, a coordinator's question and a
 * merge to main open into a full-height review where they are answered. Everything else — a tool call, a provider write, a delete,
 * a single create, the merge-check change, evidence, an exception, every receipt — stays whole in the conversation.
 */
object CardPreviews {
    val viewDetails: String get() = englishWords.t(Sessions.approvalCoordinatorViewDetails)
    val viewDetailsAndAct: String get() = englishWords.t(Sessions.approvalViewAndAct)
    val close: String get() = englishWords.t(Common.close)
    val sending: String get() = englishWords.t(Sessions.approvalSending)
    val sendingTitle: String get() = englishWords.t(Sessions.approvalSendingTitle)
    val decisionRecorded: String get() = englishWords.t(Sessions.approvalDecisionRecorded)
    val answeredTitle: String get() = englishWords.t(Sessions.approvalCoordinatorAnswered)
    val sentToTheAgent: String get() = englishWords.t(Sessions.approvalSentToAgent)
    val runningThePlan: String get() = englishWords.t(Sessions.approvalRunningPlan)
    val goesOnPlanning: String get() = englishWords.t(Sessions.approvalGoesOnPlanning)
    val yourAnswer: String get() = englishWords.t(Sessions.approvalYourAnswerCaps)
    val requestClosed: String get() = englishWords.t(Sessions.approvalRequestClosed)
    val noLongerWaiting: String get() = englishWords.t(Sessions.approvalRequestNotWaiting)
    val noLongerOnOffer: String get() = englishWords.t(Sessions.approvalMergeNotOnOffer)

    /** The status a card keeps once the server stopped publishing it (`SessionCards`' stale copies). */
    const val stale = "No longer pending · check the server record"

    fun preview(card: InteractionCard, l10n: OrbitL10n = englishWords): CardPreview? {
        if (card.key.startsWith("receipt:")) return null
        val input = card.source.obj("input") ?: emptyObject
        // A copy kept after the server stopped publishing it asks nothing any more.
        val gone = card.status == stale
        return when (card.family) {
            CardFamily.QUESTION -> {
                val questions = approvalQuestions(input)
                CardPreview(l10n.t(Sessions.approvalQuestionForYou),
                    "${l10n.t(Sessions.approvalQuestionCount, mapOf("count" to questions.size))}\n${questions.firstOrNull()?.question.orEmpty()}",
                    PreviewTone.BLUE, gone)
            }
            CardFamily.PLAN -> CardPreview(l10n.t(Sessions.approvalPlanReview), plainText(input.text("plan") ?: l10n.t(Sessions.approvalPlanReady)),
                PreviewTone.PURPLE, gone)
            CardFamily.BATCH -> input.obj("preview")?.let { preview ->
                CardPreview(batchTitle(preview.number("taskCount") ?: preview.objects("tasks").size, l10n), batchImpactLines(preview, l10n).joinToString(" · "),
                    PreviewTone.ORANGE, gone)
            }
            CardFamily.DAG -> input.obj("preview")?.let { preview ->
                CardPreview(l10n.t(Sessions.approvalDagTitle, mapOf("list" to (preview.text("listTitle") ?: l10n.t(Sessions.approvalThisList)))),
                    l10n.t(Sessions.approvalDagSummary, mapOf("changes" to preview.objects("ops").size, "before" to (preview.number("edgesBefore") ?: 0),
                        "after" to (preview.number("edgesAfter") ?: 0))),
                    PreviewTone.ORANGE, gone)
            }
            CardFamily.BLOCKER -> CardPreview(l10n.t(Sessions.approvalBlockerResolveTitle), input.obj("blocker")?.text("requiredAction").orEmpty(), PreviewTone.ORANGE, gone)
            CardFamily.OWNER_CONFIRMATION -> when (card.context.text("ownerCard")) {
                "question" -> CardPreview(OwnerReviewWords(l10n).heading, ownerSummary(card), PreviewTone.BLUE, gone || card.actions.isEmpty())
                "returned" -> CardPreview(OwnerReviewWords(l10n).heading, ownerSummary(card), PreviewTone.BLUE, dimmed = true)
                else -> null
            }
            CardFamily.CRITERIA_CHANGE -> CardPreview(l10n.t(Sessions.approvalCriteriaWeaken), changeSummary(card.source.obj("diff"), l10n), PreviewTone.ORANGE,
                gone || card.actions.isEmpty(), if (card.actions.isEmpty()) null else l10n.t(Sessions.approvalCriteriaBadge))
            CardFamily.ACCEPTANCE -> {
                val changes = card.source.obj("changesSinceConfirmed")
                val items = card.context.objects("acceptanceCriteriaItems").size
                if (card.source.text("state") == "STALE" && changes != null && card.context["startedAt"].let { it != null && it != JsonNull })
                    CardPreview(l10n.t(Sessions.approvalCriteriaConfirmNew), l10n.t(Sessions.approvalCriteriaWhatChanged,
                        mapOf("count" to listOf("added", "stricter", "revised").sumOf { changes.objects(it).size })),
                        PreviewTone.BLUE, gone || card.actions.isEmpty())
                else CardPreview(l10n.t(Sessions.approvalCriteriaDoneWhen), l10n.t(Sessions.approvalCriteriaSummary,
                    mapOf("title" to card.context.text("title").orEmpty(), "count" to items)), PreviewTone.BLUE,
                    gone || card.actions.isEmpty())
            }
            CardFamily.START -> {
                val items = card.context.objects("acceptanceCriteriaItems").size
                val plan = card.context.obj("plan")
                val tasks = plan?.number("taskCount") ?: plan?.objects("marks")?.count { it.text("kind") == "TASK" } ?: 0
                CardPreview(l10n.t(Sessions.approvalStartTitle), l10n.t(Sessions.approvalStartSummary,
                    mapOf("title" to card.context.text("title").orEmpty(), "criteria" to items, "tasks" to tasks)), PreviewTone.BLUE, gone)
            }
            CardFamily.OWNER_QUESTION -> {
                val open = !gone && card.source.text("assignee") == "OWNER"
                CardPreview(l10n.t(Sessions.approvalCoordinatorHeading), if (open) card.source.obj("question")?.text("question") ?: card.source.text("detailLine").orEmpty()
                    else l10n.t(Sessions.approvalCoordinatorGone), PreviewTone.BLUE, !open)
            }
            CardFamily.PROMOTION -> promotion(card, gone, l10n)
            else -> null
        }
    }

    /** "Create 3 tasks?" — iOS writes the plural whatever the count (`ToolApprovalCard.reviewTitle`). */
    fun batchTitle(count: Int, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalBatchTitle, mapOf("count" to count))

    private fun ownerSummary(card: InteractionCard) = (card.context.obj("view") ?: card.source).text("title") ?: card.objectId

    /** "2 reworded, 1 dropped, 1 added, 5 unchanged" (OrbitKit `CriteriaDecisions.changeSummary`). */
    fun changeSummary(diff: JsonObject?, l10n: OrbitL10n = englishWords): String {
        fun counted(key: String, count: Int) = l10n.t(key, mapOf("count" to count))
        if (diff == null || diff.objects("entries").isEmpty()) return l10n.t(Sessions.approvalDiffUnreadable)
        val moved = buildList {
            (diff.number("changedCount") ?: 0).takeIf { it > 0 }?.let { add(counted(Sessions.approvalDiffReworded, it)) }
            (diff.number("removedCount") ?: 0).takeIf { it > 0 }?.let { add(counted(Sessions.approvalDiffDropped, it)) }
            (diff.number("newCount") ?: 0).takeIf { it > 0 }?.let { add(counted(Sessions.approvalDiffAdded, it)) }
        }
        return "${if (moved.isEmpty()) l10n.t(Sessions.approvalDiffNothingMoves) else moved.joinToString(", ")}, " +
            counted(Sessions.approvalDiffUnchanged, diff.number("sameCount") ?: 0)
    }

    /** The merge to main as the conversation previews it (OrbitKit `PromotionCards.previewTitle`, `previewCounts`, `previewChecks`). */
    private fun promotion(card: InteractionCard, gone: Boolean, l10n: OrbitL10n): CardPreview {
        val view = card.source
        val into = PromotionCards.shortRef(view.text("upstreamRef") ?: "main")
        val state = view.text("state")
        val title = when {
            gone -> l10n.t(Sessions.approvalMergeNotOnOffer)
            state == "READY" -> l10n.t(Sessions.approvalMergeTo, mapOf("branch" to into))
            state in setOf("CONFIRMED", "RECHECKING") -> "${PromotionCards.mergingActionLabel(view)} · $into"
            state == "BLOCKED" -> l10n.t(Sessions.approvalMergeBlocked, mapOf("branch" to into))
            state == "MERGED" -> l10n.t(Sessions.approvalMergeDone, mapOf("branch" to into))
            else -> l10n.t(Sessions.approvalMergeNotOnOffer)
        }
        val tasks = view.objects("tasks").size.takeIf { it > 0 } ?: view.strings("taskIds").size
        val taskCount = l10n.t(Sessions.approvalMergeTasks, mapOf("count" to tasks))
        val counts = view.number("commitsAhead")?.let { "${l10n.t(Sessions.approvalMergeCommits, mapOf("count" to it))} · $taskCount" } ?: taskCount
        val checks = view.objects("checks")
        val checked = when {
            checks.isEmpty() -> l10n.t(Sessions.approvalMergeChecksNone)
            checks.any { it.flag("timedOut") } -> l10n.t(Sessions.approvalMergeChecksTimedOut)
            checks.all { it.flag("passed") } -> l10n.t(Sessions.approvalMergeChecksPassed)
            else -> l10n.t(Sessions.approvalMergeChecksFailed)
        }
        val summary = listOf(PromotionCards.shortRef(view.text("sourceRef").orEmpty()), counts, if (state == "READY") checked else null)
            .filterNot { it.isNullOrBlank() }.joinToString("\n")
        val asking = !gone && state == "READY"
        return CardPreview(title, summary, PreviewTone.ORANGE, !asking, if (asking) l10n.t(Common.needsYou) else null)
    }

    /** A field written as Markdown, as plain text that keeps its lines (OrbitKit `OwnerConfirmations.plainText`). */
    fun plainText(markdown: String?): String {
        var text = markdown?.takeIf { it.isNotEmpty() } ?: return ""
        fun replace(pattern: String, with: String) { text = Regex(pattern).replace(text, with) }
        replace("\\r\\n?", "\n")
        replace("(?m)^[ \\t]*(?:`{3,}|~{3,}).*$", "")
        replace("(?m)^[ \\t]*(?:(?:\\*[ \\t]*){3,}|(?:-[ \\t]*){3,}|(?:_[ \\t]*){3,})$", "")
        replace("(?m)^[ \\t]*=+[ \\t]*$", "")
        replace("(?m)^[ \\t]{0,3}#{1,6}[ \\t]+", "")
        replace("(?m)[ \\t]+#+[ \\t]*$", "")
        replace("(?m)^[ \\t]*(?:>[ \\t]?)+", "")
        replace("(?m)^([ \\t]*)[-*+][ \\t]+", "$1• ")
        replace("!\\[([^\\]]*)\\]\\([^)]*\\)", "$1")
        replace("\\[([^\\]]*)\\]\\([^)]*\\)", "$1")
        replace("\\[([^\\]]*)\\]\\[[^\\]]*\\]", "$1")
        replace("<((?:https?|mailto):[^>\\s]+)>", "$1")
        replace("(`+)([^`]*?)\\1", "$2")
        replace("(\\*{1,3})(\\S(?:[^*]*\\S)?)\\1", "$2")
        replace("~~(\\S(?:[^~]*\\S)?)~~", "$1")
        replace("(^|[^\\p{L}\\p{N}_])(_{1,2})(\\S(?:[^_]*\\S)?)\\2(?![\\p{L}\\p{N}_])", "$1$3")
        text = text.replace("`", "")
        replace("(?m)[ \\t]+$", "")
        replace("\\n{3,}", "\n\n")
        return text.trim()
    }

    // The record (the owner's boards record-1…8): once this window's own press is recorded the review draws it, its card read-only
    // as it was asked, and where its buttons were, who did what and when. It lives only while the review is open, and the review
    // leaves on its own about 2 s after it (`CardReviewSheet`, the owner's call of 2026-11-02).

    enum class Phase { CARD, SENDING, RECORDED, CLOSED }

    private val allows = setOf(CardVerb.ALLOW, CardVerb.REMEMBER, CardVerb.ANSWER, CardVerb.APPROVE_PLAN, CardVerb.CREATE_TASK,
        CardVerb.CREATE_PROJECT, CardVerb.CREATE_BATCH, CardVerb.CHANGE_DAG, CardVerb.RESOLVE_BLOCKER,
        CardVerb.DELETE_IT, CardVerb.SAVE_CHANGES, CardVerb.CREATE_WORKSPACE, CardVerb.ADD_PROVIDER)
    private val denies = setOf(CardVerb.DENY, CardVerb.KEEP_PLANNING, CardVerb.CHAT)

    /**
     * What the review draws for a card after [pressed] was sent from it. An approval is "Sending your answer…" while it goes, then
     * its record — but only when the decision the server recorded is this press's: when another end answered first, the card
     * stays and says what was recorded. A Chat about this or a Deny that went through closes the review, as it did before. A
     * decision card is its record once the server took it. Anything uncertain, refused or not pressed here is the card itself.
     */
    fun phase(card: InteractionCard, state: CardActionState, pressed: CardVerb?): Phase {
        if (pressed == null || state.uncertain) return Phase.CARD
        if (card.key.startsWith("approval:")) {
            if (state.busy) return Phase.SENDING
            if (!state.settled) return Phase.CARD
            val recorded = state.response?.text("status")
            return when {
                recorded == "ALLOWED" && pressed in allows || recorded == "DENIED" && pressed == CardVerb.KEEP_PLANNING -> Phase.RECORDED
                recorded == "DENIED" && pressed in denies -> Phase.CLOSED
                else -> Phase.CARD
            }
        }
        val decision = card.family in setOf(CardFamily.CRITERIA_CHANGE, CardFamily.ACCEPTANCE, CardFamily.START) ||
            card.family == CardFamily.OWNER_CONFIRMATION && pressed == CardVerb.CONFIRM_OWNER
        return if (decision && state.settled && !state.busy) Phase.RECORDED else Phase.CARD
    }

    /**
     * The record [card] became under this window's [pressed], sent [at] and answered with [state]: the review's title and the
     * footer where its buttons were. The time is the server's where its answer says it, the press's otherwise; a detail this
     * window cannot know — a seal the answer did not carry, a report with no time — is left out rather than guessed.
     */
    fun record(card: InteractionCard, pressed: CardVerb, state: CardActionState, at: Instant, now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = englishWords): CardRecord {
        val response = state.response ?: emptyObject
        fun time(iso: String?) = listOfNotNull(iso, at.toString()).firstNotNullOfOrNull { OwnerReview.receiptTime(it, now, zone) }.orEmpty()
        fun byYou(key: String, iso: String? = response.text("decidedAt")) = l10n.t(key, mapOf("time" to time(iso)))
        val answeredTitle = l10n.t(Sessions.approvalCoordinatorAnswered)
        val decisionRecorded = l10n.t(Sessions.approvalDecisionRecorded)
        val sentToTheAgent = l10n.t(Sessions.approvalSentToAgent)
        if (card.key.startsWith("approval:")) return when {
            pressed == CardVerb.KEEP_PLANNING ->
                CardRecord(answeredTitle, CardRecord.Icon.KEPT, byYou(Sessions.approvalRecordKept), l10n.t(Sessions.approvalGoesOnPlanning))
            card.family == CardFamily.QUESTION -> CardRecord(answeredTitle, CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordAnswered), sentToTheAgent)
            card.family == CardFamily.PLAN -> CardRecord(answeredTitle, CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordApproved), l10n.t(Sessions.approvalRunningPlan))
            else -> CardRecord(answeredTitle, CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordApproved), sentToTheAgent)
        }
        return when (card.family) {
            CardFamily.OWNER_CONFIRMATION -> CardRecord(l10n.t(Sessions.approvalConfirmedDone), CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordDone),
                (card.context.obj("view") ?: card.source).obj("waiting")?.obj("report")?.text("reportedAt")
                    ?.let { OwnerReview.receiptTime(it, now, zone) }?.let { l10n.t(Sessions.approvalRecordOnReport, mapOf("time" to it)) })
            CardFamily.START -> {
                val count = response.number("criteriaCount") ?: card.context.objects("acceptanceCriteriaItems").size
                val seal = response.text("criteriaDigest") ?: card.source.obj("startRequest")?.text("criteriaDigest")
                CardRecord(decisionRecorded, CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordStarted, response.text("startedAt")),
                    startedLine(count, l10n), receipt(response.obj("confirmation"), count, seal, l10n))
            }
            CardFamily.ACCEPTANCE -> {
                val version = response.obj("currentVersion")
                val count = version?.objects("material")?.takeIf { it.isNotEmpty() }?.size ?: card.context.objects("acceptanceCriteriaItems").size
                // What this confirmation changed is the record's own (`confirmation.changes`), read off the answer.
                val confirmation = response.obj("confirmation")
                val total = confirmation?.objects("criteriaMaterial")?.takeIf { it.isNotEmpty() }?.size ?: count
                val seal = confirmation?.text("criteriaDigest") ?: version?.text("digest") ?: card.binding
                CardRecord(decisionRecorded, CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordConfirmed, confirmation?.text("confirmedAt")),
                    if (confirmation?.obj("startedWith") != null) startedLine(total, l10n) else reconfirmedLine(total, confirmation?.obj("changes"), l10n),
                    receipt(confirmation, total, seal, l10n))
            }
            // The criteria decision ("Weaken this ruler?"): its two answers, and the seals the server says they left.
            else -> {
                val base = response.text("baseSeal") ?: card.source.text("currentSeal")
                if (pressed == CardVerb.REJECT_CRITERIA) CardRecord(decisionRecorded, CardRecord.Icon.REFUSED, byYou(Sessions.approvalRecordRefused),
                    base?.let { l10n.t(Sessions.approvalRecordSealStays, mapOf("seal" to shortSeal(it, l10n))) })
                else CardRecord(decisionRecorded, CardRecord.Icon.CHECK, byYou(Sessions.approvalRecordApproved),
                    response.text("resultingSeal")?.let { resulting -> base?.let {
                        l10n.t(Sessions.approvalRecordResealed, mapOf("from" to shortSeal(it, l10n), "to" to shortSeal(resulting, l10n))) } })
            }
        }
    }

    /** "You started the project on 3 criteria" (web `acceptanceConfirmedLine`). [name] is the team's member who did, where not the reader. */
    fun startedLine(count: Int, l10n: OrbitL10n = englishWords, name: String? = null) =
        if (name != null) l10n.t(Sessions.approvalReceiptStartedByMember, mapOf("name" to name, "count" to count))
        else l10n.t(Sessions.approvalReceiptStarted, mapOf("count" to count))

    /** "You confirmed 7 criteria · 1 new, 6 unchanged" (web `acceptanceReconfirmedLine`): [changes] null says the count alone. */
    fun reconfirmedLine(count: Int, changes: JsonObject?, l10n: OrbitL10n = englishWords, name: String? = null): String {
        val line = if (name != null) l10n.t(Sessions.approvalReceiptConfirmedByMember, mapOf("name" to name, "count" to count))
            else l10n.t(Sessions.approvalReceiptConfirmed, mapOf("count" to count))
        if (changes == null) return line
        val moved = listOf("added" to Sessions.approvalReceiptMovedNew, "stricter" to Sessions.approvalReceiptMovedStricter,
            "revised" to Sessions.approvalReceiptMovedChanged, "removed" to Sessions.approvalReceiptMovedRemoved)
            // Counted as arrays: `removed` lists keys (strings), the other three list objects.
            .mapNotNull { (key, word) -> (changes[key] as? JsonArray)?.size?.takeIf { it > 0 }?.let { l10n.t(word, mapOf("count" to it)) } }.joinToString(", ")
        val unchanged = (changes["unchanged"] as? JsonArray)?.size?.takeIf { it > 0 }?.let { l10n.t(Sessions.approvalDiffUnchanged, mapOf("count" to it)) } ?: ""
        val summary = listOf(moved, unchanged).filter { it.isNotEmpty() }.joinToString(", ")
        return if (summary.isEmpty()) line else "$line · $summary"
    }

    /** The fold's toggle, closed (web `acceptanceReceiptOpenLabel`). */
    fun receiptOpenLabel(count: Int, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalReceiptOpen, mapOf("count" to count))
    val receiptCloseLabel: String get() = englishWords.t(Sessions.approvalReceiptHide)
    val receiptWordsGone: String get() = englishWords.t(Sessions.approvalReceiptWordsGone)
    val receiptTagNew: String get() = englishWords.t(Sessions.approvalReceiptTagNew)
    val receiptTagEdited: String get() = englishWords.t(Sessions.approvalReceiptTagEdited)
    val receiptTagRemoved: String get() = englishWords.t(Sessions.approvalReceiptTagRemoved)
    val receiptWordingNotKept: String get() = englishWords.t(Sessions.approvalReceiptNotKept)

    /** After [receiptWordingNotKept]: how many of those criteria have lost the words that were confirmed. */
    fun receiptWordsGone(n: Int, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalReceiptNotKeptGone, mapOf("count" to n))

    /** Under a record whose words were kept, once some have moved: which, by number. */
    fun receiptMovedNote(ordinals: List<Int>, l10n: OrbitL10n = englishWords, name: String? = null): String {
        val sorted = ordinals.sorted()
        val by = if (name != null) mapOf("name" to name) else emptyMap()
        return if (sorted.size == 1) l10n.t(if (name != null) Sessions.approvalReceiptMovedOneByMember else Sessions.approvalReceiptMovedOne,
            by + mapOf("ordinal" to sorted[0]))
        else l10n.t(if (name != null) Sessions.approvalReceiptMovedManyByMember else Sessions.approvalReceiptMovedMany,
            by + mapOf("ordinals" to sorted.dropLast(1).joinToString(", "), "last" to sorted.last()))
    }

    /** "Seal d49d35d7511e": the last line of the fold. */
    fun receiptSeal(seal: String, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalReceiptSeal, mapOf("seal" to shortSeal(seal, l10n)))

    /**
     * The fold a recorded [confirmation] opens to, or null when it lists no criteria (an older server, or none read): absent
     * `criteria` ⇒ none, absent `wordingRecorded` ⇒ false, absent `changes` ⇒ no change rows (web `AcceptanceReceiptFold`).
     */
    fun receipt(confirmation: JsonObject?, count: Int, seal: String?, l10n: OrbitL10n = englishWords, name: String? = null): AcceptanceReceipt? {
        val items = confirmation?.objects("criteria").orEmpty().takeIf { it.isNotEmpty() } ?: return null
        val changes = confirmation?.obj("changes")
        val added = changes?.objects("added").orEmpty()
        val addedKeys = added.mapNotNull { it.text("key") }.toSet()
        fun byOrdinal(list: List<JsonObject>) = list.sortedBy { it.number("ordinal") ?: Int.MAX_VALUE }
        fun kind(key: String, row: JsonObject) = l10n.t(key, mapOf("ordinal" to row.number("ordinal").toString()))
        val rows = byOrdinal(added).map { ReceiptChange("+", kind(Sessions.approvalReceiptRowNew, it), it.text("text") ?: "", null) } +
            byOrdinal(changes?.objects("stricter").orEmpty()).map {
                ReceiptChange("↑", kind(Sessions.approvalReceiptRowStricter, it), it.text("verificationMethod") ?: "",
                    l10n.t(Sessions.approvalReceiptRowWas, mapOf("check" to it.text("confirmedVerificationMethod").orEmpty())))
            } +
            byOrdinal(changes?.objects("revised").orEmpty()).map { ReceiptChange("~", kind(Sessions.approvalReceiptRowChanged, it), it.text("text") ?: "", null) }
        val criteria = items.map {
            val since = it.text("since")
            ReceiptCriterion(it.number("ordinal"), it.text("text"), listOfNotNull(
                l10n.t(Sessions.approvalReceiptTagNew).takeIf { _ -> it.text("key") in addedKeys },
                when (since) { "EDITED" -> l10n.t(Sessions.approvalReceiptTagEdited); "REMOVED" -> l10n.t(Sessions.approvalReceiptTagRemoved); else -> null },
            ))
        }
        val note = if (confirmation?.get("wordingRecorded")?.let { (it as? JsonPrimitive)?.booleanOrNull } != true) {
            val gone = items.count { it["text"] == null || it["text"] is JsonNull }
            l10n.t(Sessions.approvalReceiptNotKept) + if (gone > 0) receiptWordsGone(gone, l10n) else ""
        } else items.filter { it.text("since").let { s -> s == "EDITED" || s == "REMOVED" } }.mapNotNull { it.number("ordinal") }
            .takeIf { it.isNotEmpty() }?.let { receiptMovedNote(it, l10n, name) }
        return AcceptanceReceipt(count, rows, criteria, note, receiptSeal(confirmation?.text("criteriaDigest") ?: seal.orEmpty(), l10n))
    }

    /** "1 criterion", "3 criteria" (OrbitKit `ReviewRecords`). */
    private fun criteriaCount(count: Int) = "$count ${if (count == 1) "criterion" else "criteria"}"

    /** A seal as the cards name it (`StartProjectCopy.shortSeal`, OrbitKit `CriteriaDecisions.shortSeal`). */
    private fun shortSeal(seal: String, l10n: OrbitL10n) = if (seal.isEmpty()) l10n.t(Sessions.approvalReceiptSealUnreadable) else seal.take(12)
}
