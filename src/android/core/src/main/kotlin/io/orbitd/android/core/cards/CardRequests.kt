package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

/** Every business door has its own body. These are also used by Tasks/Projects/Wiki surfaces. */
object CardRequests {
    fun build(card: InteractionCard, verb: CardVerb, input: CardInput = CardInput(), l10n: OrbitL10n = englishWords): ApiRequest {
        require(verb in card.actions) { l10n.t(Sessions.approvalRequireAction) }
        val row = card.source
        val project = card.projectId
        fun required(key: String) = requireNotNull(row.text(key)) { l10n.t(Sessions.approvalRequireComplete) }
        fun note(max: Int = 4000) = input.text.trim().also { require(it.isNotEmpty() && it.length <= max) { l10n.t(Sessions.approvalRequireReason, mapOf("count" to max)) } }
        fun request(path: List<String>, body: JsonObject = emptyObject, method: HttpMethod = HttpMethod.POST) =
            ApiRequest(path, method, body = body.toString().encodeToByteArray())
        fun projectPath(vararg parts: String) = listOf("projects", requireNotNull(project)) + parts
        fun encoded(body: String) = Wire.json.parseToJsonElement(body).jsonObject
        if (card.family in setOf(CardFamily.TOOL, CardFamily.QUESTION, CardFamily.PLAN, CardFamily.CREATE,
                CardFamily.BATCH, CardFamily.DAG, CardFamily.BLOCKER, CardFamily.PROVIDER, CardFamily.DELETE, CardFamily.WORKSPACE_WRITE)) {
            val tool = required("toolName")
            val original = row.obj("input") ?: emptyObject
            val answers = if (verb == CardVerb.ANSWER) {
                val questions = approvalQuestions(original)
                require(questions.isNotEmpty() && questions.size == (original["questions"] as? JsonArray)?.size &&
                    questions.map { it.question }.distinct().size == questions.size) { l10n.t(Sessions.approvalRequireQuestions) }
                questions.associate { q ->
                    val selected = input.selections[q.question].orEmpty()
                    require(selected.all { chosen -> q.options.any { it.label == chosen } })
                    val custom = input.custom[q.question]?.trim().orEmpty()
                    require(q.multiSelect || selected.size <= 1 && (selected.isEmpty() || custom.isEmpty()))
                    val values = selected.distinct() + listOfNotNull(custom.takeIf { it.isNotEmpty() })
                    require(values.isNotEmpty()) { l10n.t(Sessions.approvalRequireAnswers) }
                    q.question to values
                }
            } else null
            val rules = if (verb == CardVerb.REMEMBER) ApprovalRules.remember(tool, original).also { require(it.isNotEmpty()) } else null
            val behavior = if (verb in setOf(CardVerb.DENY, CardVerb.KEEP_PLANNING, CardVerb.CHAT)) "deny" else "allow"
            // Create and start is Create task's yes that also starts the task; no other press names the key at all.
            val body = ApprovalDecision(behavior, if (verb == CardVerb.CHAT) note() else null, answers, rules,
                startAfterCreate = if (verb == CardVerb.CREATE_AND_START) true else null, sendAsWritten = if (input.sendAsWritten) true else null)
            return request(listOf("sessions", card.sessionId, "approvals", card.objectId, "decision"), encoded(Wire.json.encodeToString(body)))
        }
        return when (verb) {
            CardVerb.CONFIRM_EVIDENCE, CardVerb.SEND_BACK -> if (card.family == CardFamily.EVIDENCE) {
                val body = EvidenceDecision(requireNotNull(card.context.text("decidingSessionId")), required("evidenceRevision"),
                    if (verb == CardVerb.SEND_BACK) "SEND_BACK" else "CONFIRM", if (verb == CardVerb.SEND_BACK) note() else null,
                    sendAsWritten = if (input.sendAsWritten && verb == CardVerb.SEND_BACK) true else null)
                request(listOf("tasks", card.objectId, "evidence", "decision"), encoded(Wire.json.encodeToString(body)))
            } else owner(card, verb, input, l10n)
            CardVerb.CONFIRM_OWNER -> owner(card, verb, input, l10n)
            CardVerb.APPROVE_CRITERIA, CardVerb.REJECT_CRITERIA -> request(projectPath("acceptance", "criteria-decisions", card.objectId),
                encoded(Wire.json.encodeToString(CriteriaDecision(required("commitToken"), if (verb == CardVerb.APPROVE_CRITERIA) "APPROVE" else "REJECT", required("currentSeal")))))
            CardVerb.CONFIRM_CRITERIA -> request(projectPath("acceptance", "confirmation"), buildJsonObject { put("criteriaDigest", card.binding) })
            CardVerb.START -> {
                val original = requireNotNull(row.obj("startRequest"))
                val settings = input.settings ?: Wire.json.decodeFromJsonElement(ProjectStartSettings.serializer(), requireNotNull(original.obj("settings")))
                require((settings.line == null || settings.line in setOf("MAIN", "PROJECT_BRANCH")) && settings.maxConcurrentTasks in 1..100)
                val body = buildJsonObject {
                    put("criteriaDigest", requireNotNull(original.text("criteriaDigest")))
                    put("requestId", card.objectId)
                    // A request with no line (§12.15 P-M2) is answered with none: the line is decided when the first task commits.
                    settings.line?.let { put("line", it) }
                    put("maxConcurrentTasks", settings.maxConcurrentTasks)
                    put("mergeCheckCommand", settings.mergeCheckCommand?.trim()?.takeIf { it.isNotBlank() }?.let(::JsonPrimitive) ?: JsonNull)
                    if (settings.line == "PROJECT_BRANCH") settings.projectBranchName?.trim()?.takeIf { it.isNotBlank() }?.let { put("projectBranchName", it) }
                    if (settings.line == "PROJECT_BRANCH") {
                        put("landingCheckCommand", settings.landingCheckCommand?.takeIf { it.isNotBlank() }?.let(::JsonPrimitive) ?: JsonNull)
                        put("landingCheckTimeoutSeconds", settings.landingCheckTimeoutSeconds?.let(::JsonPrimitive) ?: JsonNull)
                    }
                    put("mergeCheckTimeoutSeconds", settings.mergeCheckTimeoutSeconds?.let(::JsonPrimitive) ?: JsonNull)
                    // The main branch rides only as the card showed it: a press that brings no settings of its own names none, and
                    // the project keeps the one it stands on rather than taking the coordinator's suggestion as the owner's choice.
                    if (settings.line != null) input.settings?.upstreamRef?.trim()?.takeIf { it.isNotBlank() }?.let { put("upstreamRef", it) }
                    // How the work reaches main, the same way, and with a main line only: the door refuses AGENT_PUSH anywhere else
                    // (409 DELIVERY_MODE_NEEDS_MAIN_LINE), and a card that offered no choice records none.
                    if (settings.line == "MAIN") input.settings?.deliveryMode?.let { put("deliveryMode", it) }
                    settings.landingPolicy?.let { put("landingPolicy", it.toJson()) }
                }
                request(projectPath("start"), body)
            }
            CardVerb.OWNER_ANSWER -> {
                val q = requireNotNull(row.obj("question"))
                require(input.option == null || input.option in q.objects("options").indices)
                require(input.option != null || input.text.isNotBlank()) { l10n.t(Sessions.approvalRequireAnswer) }
                request(projectPath("open-items", card.objectId, "answer"), buildJsonObject {
                    input.option?.let { put("option", it) }
                    input.text.trim().takeIf { it.isNotEmpty() }?.let { put("text", it) }
                    // Settings › Translation (2A): the words again, untranslated, after a 422 TRANSLATION_FAILED.
                    if (input.sendAsWritten) put("sendAsWritten", true)
                })
            }
            CardVerb.RETURN_COORDINATOR -> request(projectPath("open-items", card.objectId, "return-to-coordinator"))
            CardVerb.RESUME -> request(projectPath("fuse", required("fuseEpisodeId"), "resume"))
            CardVerb.MARK_HANDLED -> request(projectPath("open-items", card.objectId, "resolve"), buildJsonObject { put("note", note(2000)) })
            // RETRY's three doors (A08-17, `open-item-doors.ts`): a failed task runs again through Run now's door; an integration
            // item queues its task's landing again, and one that names a merge candidate re-runs that candidate's check — both with
            // the item's own sentence as the reason the door requires.
            CardVerb.RETRY_TASK -> request(listOf("tasks", required("taskId"), "execute"), buildJsonObject {
                put("triggerId", requireNotNull(input.triggerId).also { require(it.isNotBlank()) })
            })
            CardVerb.RETRY_INTEGRATION -> request(projectPath("tasks", required("taskId"), "integration", "retry"),
                buildJsonObject { put("reason", ExceptionCards.retryReason(row)) })
            CardVerb.RERUN_CHECK -> request(projectPath("promotions", required("promotionId"), "integration", "retry"),
                buildJsonObject { put("reason", ExceptionCards.retryReason(row)) })
            CardVerb.CANCEL_TASK -> request(listOf("tasks", required("taskId")), buildJsonObject { put("status", "CANCELLED") }, HttpMethod.PATCH)
            // J-T10's owner end of a timed-out attempt (§4.6 X-E5): the one job the item names, through the same door the landing
            // page's menu presses. It ends it, and nothing is queued again.
            CardVerb.ABANDON -> request(projectPath("integration", "jobs", required("integrationJobId"), "abandon"))
            // §10.8: Accept answers the item itself and takes no body. Observe again queues a look at the project's line — or joins the
            // one already queued — with the reason the door requires, and closes nothing by itself.
            CardVerb.ACCEPT -> request(projectPath("open-items", card.objectId, "accept"))
            CardVerb.OBSERVE -> request(projectPath("integration", "observe"), buildJsonObject { put("reason", note(ExceptionCards.observeReasonMaxLength)) })
            // The task panel's own Reopen task (`TaskReopen`): back to Open, both retirement fields cleared in the one request.
            CardVerb.REOPEN_TASK -> request(listOf("tasks", card.objectId), buildJsonObject {
                put("status", "OPEN"); put("supersededByTaskId", JsonNull); put("terminalReason", JsonNull)
            }, HttpMethod.PATCH)
            // Restart the task (§3, D2 = A): the Run press's own name rides along, so a resend is the same press.
            CardVerb.RESTART_TASK -> request(listOf("tasks", card.objectId, "evidence", required("evidenceRevision"), "restart"), buildJsonObject {
                put("triggerId", requireNotNull(input.triggerId).also { require(it.isNotBlank()) })
            })
            CardVerb.CONFIRM_MERGE -> request(projectPath("promotions", card.objectId, "confirm"), buildJsonObject { put("sourceSha", required("sourceSha")) })
            CardVerb.DECLINE_MERGE -> request(projectPath("promotions", card.objectId, "decline"))
            CardVerb.CANCEL_MERGE -> {
                require(PromotionCards.cancellable(row)) { l10n.t(Sessions.approvalRequirePushing) }
                request(projectPath("promotions", card.objectId, "cancel"))
            }
            CardVerb.WIKI_ACCEPT, CardVerb.WIKI_EDIT, CardVerb.WIKI_REJECT, CardVerb.WIKI_RECONFIRM, CardVerb.WIKI_AMEND, CardVerb.WIKI_RETIRE -> request(listOf("wiki", "changesets", required("changesetId"), "decide"), buildJsonObject {
                putJsonArray("decisions") { add(buildJsonObject {
                    put("opId", card.objectId)
                    put("action", when (verb) { CardVerb.WIKI_ACCEPT -> "accept"; CardVerb.WIKI_EDIT -> "edit"; CardVerb.WIKI_RECONFIRM -> "reconfirm"; CardVerb.WIKI_AMEND -> "amend"; CardVerb.WIKI_RETIRE -> "retire"; else -> "reject" })
                    if (verb in setOf(CardVerb.WIKI_EDIT, CardVerb.WIKI_AMEND)) put("edited", requireNotNull(input.edited).also { require(it.isNotEmpty()) { l10n.t(Sessions.approvalRequireEdit) } })
                    if (verb == CardVerb.WIKI_REJECT) put("reason", requireNotNull(input.reason).also { require(it in wikiRejectReasons) })
                    if (input.text.isNotBlank()) put("note", input.text.trim())
                }) }
            })
            CardVerb.WIKI_CONFIRM -> request(listOf("wiki", "entries", card.objectId, "confirm"))
            CardVerb.WIKI_REJECT_ENTRY -> request(listOf("wiki", "entries", card.objectId, "reject"), buildJsonObject {
                put("reason", requireNotNull(input.reason).also { require(it in wikiRejectReasons) })
            })
            CardVerb.WIKI_REVERT -> request(listOf("wiki", "changesets", card.objectId, "revert"))
            CardVerb.PLAN_CONFIRM -> request(listOf("wiki", "spaces", required("spaceId"), "plan", "versions", required("version"), "confirm"))
            CardVerb.PLAN_ACCEPT, CardVerb.PLAN_REJECT -> request(listOf("wiki", "plan-proposals", card.objectId, "decide"), buildJsonObject {
                put("action", if (verb == CardVerb.PLAN_ACCEPT) "accept" else "reject")
                if (input.text.isNotBlank()) put("note", input.text.trim())
            })
            CardVerb.WATCH_PAUSE, CardVerb.WATCH_RESUME, CardVerb.WATCH_CANCEL -> request(listOf("watches", card.objectId,
                when (verb) { CardVerb.WATCH_PAUSE -> "pause"; CardVerb.WATCH_RESUME -> "resume"; else -> "cancel" }))
            else -> error("Unsupported card action")
        }
    }

    private fun owner(card: InteractionCard, verb: CardVerb, input: CardInput, l10n: OrbitL10n): ApiRequest {
        require(card.family == CardFamily.OWNER_CONFIRMATION)
        val waiting = requireNotNull(card.source.obj("waiting"))
        // The review the card drew: one this build cannot read is no review at all, as on the card (`OwnerReview.readable`).
        val review = OwnerReview.readable(waiting["review"])
        val confirm = verb == CardVerb.CONFIRM_OWNER
        val body = buildJsonObject {
            put("decision", if (confirm) "CONFIRM" else "SEND_BACK")
            put("requestId", requireNotNull(waiting.text("requestId")))
            if (confirm) {
                OwnerReview.questions(review).forEach { q ->
                    val chosen = OwnerReview.choice(q, input.ownerAnswers)
                    require(chosen.option == null || chosen.option in q.objects("options").indices)
                }
                require(OwnerReview.complete(review, input.ownerAnswers)) { l10n.t(Sessions.approvalRequireReviewAnswers) }
                // The record the card showed — the old one under an outdated review — and an answer to each of its questions.
                val (record, answers) = OwnerReview.answered(review, input.ownerAnswers)
                put("reviewRecordId", record)
                if (answers.isNotEmpty()) put("answers", JsonArray(answers))
            } else put("note", input.text.trim().also { require(it.isNotEmpty() && it.length <= 4000) { l10n.t(Sessions.approvalRequireReason, mapOf("count" to 4000)) } })
            // Settings › Translation (2A): the owner's words again, untranslated, after a 422 TRANSLATION_FAILED.
            if (input.sendAsWritten) put("sendAsWritten", true)
        }
        return ApiRequest(listOf("tasks", card.objectId, "owner-confirmation"), HttpMethod.POST, body = body.toString().encodeToByteArray())
    }

    val wikiRejectReasons = setOf("not_true", "not_useful", "duplicate", "too_specific")
}
