package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.*

/**
 * An exception item's delivery to the coordinator (`openItemDelivery`), as its card says it — OrbitKit's `OpenItemDeliveryCard`, word for
 * word, which the web's `OpenItemDeliveryCard.tsx` is held to. Nothing here is derived from the prose the agent read: every line comes from
 * the payload, and that prose stays one disclosure away. The card points at the item's own card, where its doors are pressed (board
 * card-ui-polish ②), rather than naming doors nobody can press here.
 */
object OpenItemDeliveryCopy {
    /** How many conflicting files the card lists before folding the rest away. */
    const val filesShown = 3
    /** The header every delivery is drawn under — what the turn is, before what it is about. */
    const val header = "Exception item"
    const val taskLabel = "Task"
    const val openTask = "Open the task ↗"
    const val openSession = "Open the failed session ↗"
    const val openLanding = "Open the landing ↗"
    /** The link to the item's own card, and what it says in a conversation that does not hold that card. */
    const val goToItemCard = "Go to the item card ↑"
    const val itemCardNotHere = "The item card is not in this conversation."
    /** The foot line: when the item was sent to the coordinator, in the person's own words. */
    const val sentToCoordinator = "Sent to the coordinator"
    const val undelivered = "The session has not confirmed it received this."
    /** The fold the paragraph the agent read stays behind — and, since the agent is the only reader of the item's id, the id with it. */
    const val rawSummary = "What the coordinator was told"

    fun header(l10n: OrbitL10n) = l10n.t(Sessions.openItemHeader)
    fun taskLabel(l10n: OrbitL10n) = l10n.t(Sessions.openItemTaskLabel)
    fun openTask(l10n: OrbitL10n) = l10n.t(Sessions.openItemOpenTask)
    fun openSession(l10n: OrbitL10n) = l10n.t(Sessions.openItemOpenSession)
    fun goToItemCard(l10n: OrbitL10n) = l10n.t(Sessions.openItemGoToCard)
    fun itemCardNotHere(l10n: OrbitL10n) = l10n.t(Sessions.openItemCardNotHere)
    fun undelivered(l10n: OrbitL10n) = l10n.t(Sessions.ownerAnswerUndelivered)
    fun rawSummary(l10n: OrbitL10n) = l10n.t(Sessions.ownerAnswerTold)

    /** What opened the item, named the way the rest of the product names it; a kind the web has no word for is the header's. */
    fun kindLabel(kind: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = when (kind) {
        "INTEGRATION_CONFLICT" -> l10n.t(Sessions.openItemKindConflict)
        "INTEGRATION_CHECK_FAILED" -> l10n.t(Sessions.openItemKindCheckFailed)
        "INTEGRATION_ERROR" -> l10n.t(Sessions.openItemKindIntegrationError)
        "DELIVERY_REVIEW" -> l10n.t(Sessions.openItemKindDeliveryReview)
        "TASK_FAILED" -> l10n.t(Sessions.openItemKindTaskFailed)
        "PROMOTION_APPROVAL" -> l10n.t(Sessions.openItemKindPromotionApproval)
        "COORDINATOR_QUESTION" -> l10n.t(Sessions.openItemKindCoordinatorQuestion)
        "FUSE_PAUSED" -> l10n.t(Sessions.openItemKindFusePaused)
        else -> header(l10n)
    }

    /** Why an attempt failed, in the words a reader acts on. */
    fun how(how: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = l10n.t(when (how) {
        "ACCEPTANCE_EXIT_MISMATCH" -> Sessions.openItemHowExitMismatch
        "RUN_FAILED" -> Sessions.openItemHowRunFailed
        "RUNNER_FINALIZED_FAILED" -> Sessions.openItemHowRunnerFinalizedFailed
        "REAPED_API_ERROR" -> Sessions.openItemHowReapedApiError
        "ATTEMPT_LOST_RUNNER_OFFLINE" -> Sessions.openItemHowLostOffline
        "ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED" -> Sessions.openItemHowLostRuntime
        "ATTEMPT_LOST_CHECKOUT_NOT_PREPARED" -> Sessions.openItemHowLostCheckout
        "REPORTED_FAILED" -> Sessions.openItemHowReportedFailed
        else -> Sessions.openItemHowTaskFailed
    })

    /** The one line that says what happened, out of the kind's own fields; null for a kind whose fields say nothing the title did not.
     * A conflict names the branch by its name and leaves the agent's "will not retry" half in the disclosure. */
    fun headline(card: JsonObject, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        val targetRef = card.text("targetRef")?.takeIf { it.isNotEmpty() }
        val target = targetRef?.let { l10n.t(Sessions.openItemIntoTarget, mapOf("target" to it)) }.orEmpty()
        val failure = card.obj("failure")
        when (card.text("kind")) {
            "TASK_FAILED" -> if (failure != null && failure.number("attempt") != null && failure.number("limit") != null) {
                val exit = failure.number("exitCode")?.let {
                    l10n.t(Sessions.openItemExitDetail, mapOf("exit" to it.toString(), "expected" to (failure.number("expectedExitCode") ?: 0).toString()))
                }.orEmpty()
                return l10n.t(Sessions.openItemTaskFailedHeadline, mapOf(
                    "how" to how(failure.text("how"), l10n),
                    "exit" to exit,
                    "attempt" to failure.number("attempt").toString(),
                    "limit" to failure.number("limit").toString(),
                ))
            }
            "INTEGRATION_CONFLICT" -> {
                val branch = targetRef?.removePrefix("refs/heads/").orEmpty()
                return if (branch.isNotEmpty()) l10n.t(Sessions.openItemConflictBranch, mapOf("branch" to branch))
                else l10n.t(Sessions.openItemConflictNoBranch)
            }
            "INTEGRATION_CHECK_FAILED" -> card.obj("check")?.takeIf { !it.text("name").isNullOrEmpty() }?.let { check ->
                return l10n.t(Sessions.openItemCheckFailedHeadline, mapOf(
                    "name" to check.text("name").orEmpty(),
                    "exit" to (check.number("exitCode")?.toString() ?: "?"),
                    "expected" to (check.number("expectedExitCode")?.toString() ?: "?"),
                ))
            }
            "INTEGRATION_ERROR" ->
                return l10n.t(Sessions.openItemIntegrationErrorHeadline, mapOf(
                    "error" to (card.text("errorCode")?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.openItemAnError)),
                    "into" to target,
                ))
            "DELIVERY_REVIEW" -> return l10n.t(Sessions.openItemDeliveryReviewHeadline)
        }
        return null
    }

    /** What the platform already knew about the landing when it handed the item over, and whether that is a landing: no receipt is no
     * EVIDENCE, never "it did not land". */
    fun landingLine(card: JsonObject, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): Pair<String, Boolean>? {
        val landing = card.obj("landing") ?: return null
        val receipts = landing.number("receipts") ?: return null
        val upstream = landing.text("upstream") ?: "main"
        val integration = landing.text("integration") ?: "main"
        return when (landing.text("state")) {
            "ON_UPSTREAM" -> l10n.t(Sessions.openItemLandingOnUpstream, mapOf("upstream" to upstream)) to true
            "ON_INTEGRATION_LINE" -> l10n.t(Sessions.openItemLandingOnIntegration, mapOf("integration" to integration, "upstream" to upstream)) to true
            "NOT_KNOWN" -> (if (receipts == 0) l10n.t(Sessions.openItemLandingNoReceipts)
                else l10n.t(Sessions.openItemLandingReceipts, mapOf("count" to receipts, "upstream" to upstream))) to false
            else -> null
        }
    }

    /** "Show 2 more files" / "Show fewer files"; null when every file is already on screen. */
    fun filesToggle(total: Int, expanded: Boolean, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        if (total <= filesShown) null
        else if (expanded) l10n.t(Sessions.openItemShowFewerFiles)
        else l10n.t(Sessions.openItemShowMoreFiles, mapOf("count" to (total - filesShown)))

    /** "Sent to the coordinator · 3m ago", or null for a delivery with no clock. */
    fun meta(ts: String?, now: java.time.Instant = java.time.Instant.now(), l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        ts?.let { BackgroundWakeCard.relative(it, now) }?.let { l10n.t(Sessions.ownerAnswerSent, mapOf("time" to SpanWords.ago(it, l10n))) }

    /** "Item 34ShSQc0zVFxWSokxZive", the id line inside the disclosure, in the public spelling the caller hands in. */
    fun rawItemId(publicId: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) = l10n.t(Sessions.openItemItemId, mapOf("id" to publicId))
}

/** Only the protocol's explicit projections produce cards. Agent prose cannot grant an action. */
fun transcriptCards(event: RunEvent): List<InteractionCard> = buildList {
    val payload = event.fields
    fun addProjection(field: String, title: String, family: CardFamily, required: List<String>) {
        val source = payload.obj(field) ?: return
        if (required.any { source.text(it).isNullOrBlank() }) return
        add(InteractionCard("record:${event.seq}:$field", family, title, source, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
    }
    if (event.type == "user") {
        watchWake(payload.text("text").orEmpty())?.let { wake ->
            val title = when (wake.text("state")) { "MATCHED" -> "Watch triggered"; "EXPIRED" -> "Watch expired"; "REVOKED" -> "Watch stopped: access lost"; else -> "Watch stopped: every target is gone" }
            add(InteractionCard("record:${event.seq}:watch", CardFamily.BACKGROUND, title, wake, "", objectId = wake.text("watchId")!!, binding = "", status = "Recorded"))
        }
        // An Orbit workflow's end is its own strip (board docs/mocks/subagent-workflow part 4 ②), drawn before any other news the note carries.
        payload.text("controlPlaneNote")?.takeIf { WorkflowFinished.parse(it) != null }?.let { note ->
            add(InteractionCard("record:${event.seq}:workflow", CardFamily.BACKGROUND, "Workflow finished",
                buildJsonObject { put("note", note) }, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        // A SubAgent's end: Orbit's turn, never the reader's bubble or the From Orbit line, and drawn as nothing — its card is the end
        // (docs/mocks/subagent-card-and-end-line). A wakeup the same note carries keeps its own line.
        payload.text("controlPlaneNote")?.takeIf { SubagentFinished.parse(it) != null }?.let { note ->
            add(InteractionCard("record:${event.seq}:subagent", CardFamily.BACKGROUND, "SubAgent ended",
                buildJsonObject { put("note", note) }, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        // A background job's news or a wakeup coming due: Orbit's turn. Only the wakeup draws a line; a job's end, new output or stall
        // draws nothing, as its card says it (board C1, BgJob.wakeupsOnly).
        backgroundWake(payload.text("controlPlaneNote").orEmpty())?.let { wake ->
            add(InteractionCard("record:${event.seq}:wake", CardFamily.BACKGROUND, "Background update", wake, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        // A failed landing handed to this task's own session (revision 42, W6): its card, never the reader's bubble. The server sends
        // the turn's words alone, so the card is read back from them (`LandingFixTurns`).
        payload.text("text")?.takeIf { LandingFixTurns.parse(it) != null }?.let { text ->
            add(InteractionCard("record:${event.seq}:landingFix", CardFamily.SESSION_REQUEST, LandingFixCopy.FROM_ORBIT_LANDING,
                buildJsonObject { put("text", text) }, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        addProjection("confirmationReviewRequest", "Review requested", CardFamily.REVIEW, listOf("requestId", "taskId", "title", "runSessionId"))
        addProjection("confirmationReturn", "Sent back by the reviewer", CardFamily.REVIEW, listOf("requestId", "reason"))
        // The owner's answers handed to the reviewer once they confirmed (contract §7 Q5): "You confirmed", with at least one answer.
        if (payload.obj("confirmationAnswers")?.let(OwnerReview::confirmationAnswers)?.isNotEmpty() == true) {
            addProjection("confirmationAnswers", OwnerReview.youConfirmed, CardFamily.REVIEW, listOf("taskId", "title", "decidedAt"))
        }
        // Five more of Orbit's own turns (docs/mocks/orbit-turn-cards/, `OrbitTurnCards`): each its card, never the reader's bubble.
        fun addTurnCard(field: String, title: String, family: CardFamily, valid: (JsonObject) -> Boolean) {
            val source = payload.obj(field)?.takeIf(valid) ?: return
            add(InteractionCard("record:${event.seq}:$field", family, title, source, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        addTurnCard("evidenceReview", OrbitTurnCards.evidenceToReview, CardFamily.REVIEW, OrbitTurnCards::isEvidenceReview)
        addTurnCard("evidenceSendBack", OrbitTurnCards.evidenceSentBack, CardFamily.REVIEW, OrbitTurnCards::isEvidenceSendBack)
        addTurnCard("runQuestion", OrbitTurnCards.questionFromRun, CardFamily.SESSION_REQUEST, OrbitTurnCards::isRunQuestion)
        addTurnCard("runNotice", OrbitTurnCards.noticeFromRun, CardFamily.SESSION_REQUEST, OrbitTurnCards::isRunNotice)
        addTurnCard("taskFailure", OrbitTurnCards.taskRunFailed, CardFamily.REVIEW, OrbitTurnCards::isTaskFailure)
        addTurnCard("sessionOpening", "Orbit started this session", CardFamily.SESSION_REQUEST, OrbitTurnCards::isSessionOpening)
        addProjection("taskStart", "Task started", CardFamily.SESSION_REQUEST, listOf("taskId", "title"))
        // A scheduled run's opening turn (docs/mocks/scheduled-run-opening-card; web `ScheduledRunCard`): the run it starts, never
        // the reader's bubble. A payload that is not a card parses as nothing and the turn keeps its bubble (`ScheduledRunCards.parse`).
        payload.obj("scheduledRun")?.let(ScheduledRunCards::parse)?.let { card ->
            add(InteractionCard("record:${event.seq}:scheduledRun", CardFamily.SESSION_REQUEST, ScheduledRunCards.head(card),
                payload.obj("scheduledRun")!!, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        // A payload that is not a card parses as nothing and leaves the turn the bubble it was (OrbitKit `ProjectStarted.parse`).
        addTurnCard("projectStarted", ProjectStartedCopy.startedLabel, CardFamily.SESSION_REQUEST) { ProjectStarted.parse(it) != null }
        addProjection("openItemDelivery", "Project item delivered", CardFamily.SESSION_REQUEST, listOf("itemId", "kind", "title"))
        // The owner's answer handed to the coordinator: one line that opens to the words the agent read (`OwnerAnswerLine`).
        payload.obj("ownerAnswer")?.takeIf(OwnerAnswerLine::isCard)?.let { answer ->
            add(InteractionCard("record:${event.seq}:ownerAnswer", CardFamily.SESSION_REQUEST, CoordinatorQueue.sent, answer, "",
                objectId = "${event.seq}", binding = "", status = "Recorded"))
        }
        // A fact told to this session — the coordinator told of one, or a session the answer to its criteria proposal: one line, its
        // sentence, that opens to the words the agent read (`CoordinatorDeliveryLine`).
        payload.obj("coordinatorDelivery")?.let { delivery -> CoordinatorDeliveryLine.parse(delivery)?.let { card ->
            add(InteractionCard("record:${event.seq}:coordinatorDelivery", CardFamily.SESSION_REQUEST, CoordinatorDeliveryLine.sentence(card),
                delivery, "", objectId = "${event.seq}", binding = "", status = "Recorded"))
        } }
        addProjection("sessionMessage", "Message from another session", CardFamily.SESSION_REQUEST, listOf("fromSessionId"))
        payload.objects("sessionReplies").forEach { row ->
            if (row.text("requestId").isNullOrBlank() || row.text("fromSessionId").isNullOrBlank() ||
                row.text("outcome") !in setOf("REPLIED", "NO_REPLY", "RECIPIENT_ENDED", "EXPIRED", "UNDELIVERED")) return@forEach
            add(InteractionCard("record:${event.seq}:reply:${row.text("requestId")}", CardFamily.SESSION_REQUEST,
                "Session reply · ${row.text("outcome")}", row, "", objectId = row.text("requestId")!!, binding = "", status = "Recorded"))
        }
    }
}
