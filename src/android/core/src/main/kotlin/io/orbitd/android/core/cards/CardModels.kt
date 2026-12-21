package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.core.translation.Translation
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
fun JsonObject.obj(key: String): JsonObject? = get(key) as? JsonObject
fun JsonObject.objects(key: String): List<JsonObject> = (get(key) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
fun JsonObject.strings(key: String): List<String> = (get(key) as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
fun JsonObject.flag(key: String): Boolean = (get(key) as? JsonPrimitive)?.booleanOrNull == true
fun JsonObject.number(key: String): Int? = (get(key) as? JsonPrimitive)?.intOrNull
internal val emptyObject = JsonObject(emptyMap())

@Serializable
data class ApprovalDto(val id: String, val sessionId: String? = null, val toolName: String,
    val input: JsonObject = emptyObject, val status: String, val expiresAt: String? = null)
@Serializable
data class QuestionOption(val label: String, val description: String? = null)
@Serializable
data class CardQuestion(val question: String, val header: String? = null,
    val options: List<QuestionOption> = emptyList(), val multiSelect: Boolean = false)
/** [startAfterCreate] is true on the single-task card's Create and start alone; left null, `Wire.json` writes no key for it, so
 * every other yes posts the body it always has. */
@Serializable
data class ApprovalDecision(val behavior: String, val message: String? = null,
    val answers: Map<String, List<String>>? = null, val rememberRules: List<PermissionRule>? = null,
    val startAfterCreate: Boolean? = null, val sendAsWritten: Boolean? = null)
@Serializable
data class EvidenceDecision(val decidingSessionId: String, val evidenceRevision: String, val decision: String, val note: String? = null,
    val sendAsWritten: Boolean? = null)
@Serializable
data class CriteriaDecision(val commitToken: String, val decision: String, val baseSeal: String)
@Serializable
data class OwnerAnswer(val key: String, val option: Int? = null, val text: String? = null)
/** `upstreamRef` is the project's main branch as a full `refs/heads/…` ref: the owner's choice on a press, a suggestion on a
 * coordinator's request, and absent when the card offered none (the project keeps the one it stands on). `deliveryMode` is how the
 * work reaches it (§10.5 O-L1), the owner's choice on a press and absent when the card offered none. `line` is absent from a
 * request that names none (contract §12.15 P-M2): the line is decided when the first task with commits is done. There is no
 * `automatic`: every project is Automatic, and a stored request that still carries it decodes without it. */
@Serializable
data class ProjectStartSettings(val line: String? = null, val maxConcurrentTasks: Int,
    val mergeCheckCommand: String?, val projectBranchName: String? = null, val upstreamRef: String? = null,
    val deliveryMode: String? = null, val landingCheckCommand: String? = null,
    val landingCheckTimeoutSeconds: Int? = null, val mergeCheckTimeoutSeconds: Int? = null,
    val landingPolicy: io.orbitd.android.core.landing.ProjectLandingPolicyInput? = null)

enum class CardFamily {
    TOOL, QUESTION, PLAN, CREATE, BATCH, DAG, BLOCKER, PROVIDER, DELETE, WORKSPACE_WRITE,
    EVIDENCE, OWNER_CONFIRMATION, REVIEW, CRITERIA_CHANGE, ACCEPTANCE, START,
    OWNER_QUESTION, EXCEPTION, PROMOTION, WIKI, SESSION_REQUEST, BACKGROUND,
    /** Evidence handed to the coordinator (`CoordinatorQueue`). */
    COORDINATOR_QUEUE,
    /** A coordinator's question that has ended, drawn as the record it became (`CoordinatorQuestions`). */
    QUESTION_RECORD,
}

enum class CardVerb(val label: String) {
    ALLOW("Allow"), DENY("Deny"), REMEMBER("Allow & remember"), ANSWER("Submit"),
    APPROVE_PLAN("Approve & run"), KEEP_PLANNING("Keep planning"), CREATE_TASK("Create task"),
    /** The single-task card's second yes (web `CREATE_AND_START`): the task is created and its run started in the one press. */
    CREATE_AND_START("Create and start"),
    CREATE_PROJECT("Create project"), CREATE_BATCH("Create tasks"), CHANGE_DAG("Apply changes"),
    RESOLVE_BLOCKER("Resolve blocker"), DELETE_IT("Delete it"), SAVE_CHANGES("Save changes"), CREATE_WORKSPACE("Create it"), ADD_PROVIDER("Add it"), CHAT("Chat about this"), CONFIRM_EVIDENCE("Confirm done"),
    SEND_BACK("Send back"), CONFIRM_OWNER("Confirm done"), APPROVE_CRITERIA("Approve changes"),
    REJECT_CRITERIA("Keep current criteria"), CONFIRM_CRITERIA("Confirm criteria"), START("Start project"),
    OWNER_ANSWER("Send answer"), RETURN_COORDINATOR("Ask the coordinator again"), RESUME("Resume"),
    MARK_HANDLED("Mark as handled"), RETRY_TASK("Retry task"), CANCEL_TASK("Cancel task"), ABANDON("Abandon"),
    /** RETRY on an integration item (A08-17): its task's landing queued again, or the merge candidate's check run again. */
    RETRY_INTEGRATION("Retry"), RERUN_CHECK("Re-run the check"),
    /** §10.8: the owner accepts work that reached main without their confirmation, or has the project's line looked at again. */
    ACCEPT("Accept"), OBSERVE("Observe again"),
    CONFIRM_MERGE("Merge"), DECLINE_MERGE("Not now"), CANCEL_MERGE("Cancel merge"),
    WIKI_ACCEPT("Accept"), WIKI_EDIT("Save edit"), WIKI_REJECT("Reject"), WIKI_CONFIRM("Confirm entry"),
    WIKI_REVERT("Revert run"), WIKI_REJECT_ENTRY("Reject entry"), PLAN_CONFIRM("Confirm plan"), PLAN_ACCEPT("Accept proposal"), PLAN_REJECT("Reject proposal"),
    WIKI_RECONFIRM("Keep entry"), WIKI_AMEND("Amend entry"), WIKI_RETIRE("Retire entry"),
    WATCH_PAUSE("Pause watch"), WATCH_RESUME("Resume watch"), WATCH_CANCEL("Cancel watch"),
    REOPEN_TASK("Reopen"),
    /** The owner's own move on evidence nobody else can move (`ownerAction: RESTART_TASK`): the task starts again (`EvidenceRestart`). */
    RESTART_TASK(EvidenceRestart.action),
}

/** A press's words where a card is drawn: [ApprovalWords.verb]'s, and the ones Orbit's own cards add (evidence, an owner's
 * confirmation, criteria). The presses only a project's, the Wiki's or a watch's card carries stay as the model has them. */
fun CardVerb.labelIn(l10n: OrbitL10n): String = when (this) {
    CardVerb.CONFIRM_EVIDENCE, CardVerb.CONFIRM_OWNER -> l10n.t(Sessions.cardsBusinessConfirmDone)
    CardVerb.SEND_BACK -> l10n.t(Sessions.cardsBusinessSendBack)
    CardVerb.APPROVE_CRITERIA -> l10n.t(Sessions.cardsBusinessApproveCriteria)
    CardVerb.REJECT_CRITERIA -> l10n.t(Sessions.cardsBusinessKeepCriteria)
    CardVerb.CONFIRM_CRITERIA -> l10n.t(Sessions.cardsBusinessConfirmCriteria)
    CardVerb.REOPEN_TASK -> l10n.t(Sessions.ownerRequestReopen)
    CardVerb.RESTART_TASK -> l10n.t(Sessions.cardsBusinessRestartTask)
    else -> ApprovalWords.verb(this, l10n)
}

/** The server address and the exact version drawn. No action is inferred from an event's prose. */
data class InteractionCard(
    val key: String, val family: CardFamily, val title: String, val source: JsonObject,
    val sessionId: String, val projectId: String? = null, val objectId: String,
    val binding: String, val actions: List<CardVerb> = emptyList(), val status: String? = null,
    val context: JsonObject = emptyObject,
)

/** A card's heading where it is drawn: [ApprovalWords.title]'s, and the ones of Orbit's own cards. A title somebody wrote — a project
 * item's — stays as it is. */
fun InteractionCard.titleIn(l10n: OrbitL10n): String = when (family) {
    CardFamily.TOOL -> when (source.text("toolName")) {
        ApprovalRules.mergeCheckChange -> l10n.t(Sessions.cardsBusinessMergeCheckTitle)
        SkipMergeCheckCards.tool -> l10n.t(Sessions.approvalSkipTitle)
        else -> ApprovalWords.title(this, l10n)
    }
    CardFamily.EVIDENCE -> if (key.startsWith("receipt:")) title else l10n.t(Sessions.cardsBusinessEvidenceTitle)
    CardFamily.OWNER_CONFIRMATION -> l10n.t(when (title) {
        OwnerReview.confirmedHeading -> Sessions.approvalConfirmedDone
        OwnerReview.sentBackHeading -> Sessions.cardsBusinessAskedForMore
        else -> Sessions.cardsBusinessConfirmTaskTitle
    })
    CardFamily.CRITERIA_CHANGE -> if (key.startsWith("receipt:")) title else l10n.t(Sessions.cardsBusinessCriteriaTitle)
    CardFamily.ACCEPTANCE -> if (key.startsWith("receipt:")) title else l10n.t(Sessions.cardsBusinessProjectCriteria)
    else -> ApprovalWords.title(this, l10n)
}

/** A card's status line where it is drawn. A state the server names stays the server's word. */
fun InteractionCard.statusIn(l10n: OrbitL10n): String? = when (status) {
    null -> null
    "Recorded" -> l10n.t(Sessions.cardsBusinessRecorded)
    "Expired" -> l10n.t(Sessions.transcriptExpired)
    else -> ApprovalWords.status(status, l10n)
}

data class CardInput(val text: String = "", val selections: Map<String, List<String>> = emptyMap(),
    val custom: Map<String, String> = emptyMap(), val ownerAnswers: List<OwnerAnswer> = emptyList(),
    val option: Int? = null, val settings: ProjectStartSettings? = null,
    val edited: JsonObject? = null, val reason: String? = null, val triggerId: String? = null,
    /** Settings › Translation (1A): the answer again, untranslated, after the server could not translate it (422 TRANSLATION_FAILED). */
    val sendAsWritten: Boolean = false)

fun approvalFamily(tool: String): CardFamily = when (tool) {
    "AskUserQuestion" -> CardFamily.QUESTION
    "ExitPlanMode" -> CardFamily.PLAN
    "orbit_task_create", "orbit_project_create" -> CardFamily.CREATE
    "orbit_task_batch" -> CardFamily.BATCH
    "orbit_dag_change" -> CardFamily.DAG
    "orbit_blocker_resolve" -> CardFamily.BLOCKER
    ProviderWriteCards.createTool, ProviderWriteCards.updateTool, ProviderWriteCards.deleteTool -> CardFamily.PROVIDER
    DeleteCards.runnerTool, DeleteCards.workspaceTool -> CardFamily.DELETE
    WorkspaceWriteCards.createTool, WorkspaceWriteCards.updateTool -> CardFamily.WORKSPACE_WRITE
    else -> CardFamily.TOOL
}

fun approvalQuestions(input: JsonObject): List<CardQuestion> = input.objects("questions").mapNotNull {
    runCatching { Wire.json.decodeFromJsonElement(CardQuestion.serializer(), it) }.getOrNull()
        ?.takeIf { q -> q.question.isNotBlank() }
}

/** A source read, not a UI flag, grants each door. Unknown states/actions stay read-only. */
object CardCatalog {
    /** [engine] is the CLI running the session: the server says it (`engine`); a reader that knows better from the account's keys,
     * on a server that doesn't, says it here. [answered] holds the records of answers pressed in this window, by item, which stand
     * in for their questions until the read carries them (`CoordinatorQuestions.answeredHere`). */
    fun session(id: String, snapshot: SessionSnapshot, now: java.time.Instant = java.time.Instant.now(),
        engine: String? = snapshot.detail.text("engine"), answered: Map<String, JsonObject> = emptyMap()): List<InteractionCard> = buildList {
        val detail = snapshot.detail
        val wireId = detail.text("id") ?: id
        val projectId = detail.text("projectId") ?: detail.obj("project")?.text("id")
        snapshot.approvals.forEach { raw ->
            val approval = runCatching { Wire.json.decodeFromJsonElement(ApprovalDto.serializer(), raw) }.getOrNull() ?: return@forEach
            if (approval.sessionId != null && approval.sessionId != wireId) return@forEach
            val family = approvalFamily(approval.toolName)
            val unexpired = approval.expiresAt == null || runCatching { java.time.Instant.parse(approval.expiresAt) > now }.getOrDefault(false)
            val actions = if (approval.status != "PENDING" || !unexpired) emptyList() else when (family) {
                CardFamily.QUESTION -> listOf(CardVerb.ANSWER, CardVerb.CHAT)
                CardFamily.PLAN -> listOf(CardVerb.APPROVE_PLAN, CardVerb.KEEP_PLANNING)
                // A task nothing would start by itself, on a card whose runner can act on the choice, is offered its start in the
                // same press, ahead of the plain yes; on a task filed held, right after it.
                CardFamily.CREATE -> if (approval.toolName != "orbit_task_create") listOf(CardVerb.CREATE_PROJECT, CardVerb.CHAT)
                    else if (ApprovalRules.createAndStartLeads(approval.toolName, approval.input))
                        listOf(CardVerb.CREATE_AND_START, CardVerb.CREATE_TASK, CardVerb.CHAT)
                    else listOfNotNull(CardVerb.CREATE_TASK,
                        CardVerb.CREATE_AND_START.takeIf { ApprovalRules.offersCreateAndStart(approval.toolName, approval.input) }, CardVerb.CHAT)
                CardFamily.BATCH -> listOf(CardVerb.CREATE_BATCH, CardVerb.CHAT)
                CardFamily.DAG -> listOf(CardVerb.CHANGE_DAG, CardVerb.CHAT)
                CardFamily.BLOCKER -> listOf(CardVerb.RESOLVE_BLOCKER, CardVerb.CHAT)
                CardFamily.DELETE -> listOf(CardVerb.DELETE_IT, CardVerb.CHAT)
                CardFamily.WORKSPACE_WRITE -> listOf(if (approval.toolName == WorkspaceWriteCards.createTool) CardVerb.CREATE_WORKSPACE else CardVerb.SAVE_CHANGES, CardVerb.CHAT)
                // The yes says what it does; the no stays a plain Deny, as on iOS, and there is no standing yes.
                CardFamily.PROVIDER -> listOf(ProviderWriteCards.verb(approval.toolName), CardVerb.DENY)
                // One of Orbit's own asks (iOS `Approvals.isOrbitAsk`): saying no is a conversation, and there is no standing yes.
                // DeepSeek Harness answers each ask once and keeps no rule (iOS cef6c8e0d): there, a card is Allow and Deny alone.
                // Otherwise Allow, Allow & remember, then Deny (iOS `ToolApprovalCard.actions`), keeping destructive Deny last.
                else -> if (approval.toolName == ApprovalRules.mergeCheckChange || approval.toolName == SkipMergeCheckCards.tool) listOf(CardVerb.ALLOW, CardVerb.CHAT)
                    else listOfNotNull(
                        CardVerb.ALLOW,
                        CardVerb.REMEMBER.takeIf { DshRuntime.rememberOffered(engine) && ApprovalRules.remember(approval.toolName, approval.input).isNotEmpty() },
                        CardVerb.DENY,
                    )
            }
            val title = when (family) {
                CardFamily.QUESTION -> "Your input is needed"
                CardFamily.PLAN -> "Plan ready for review"
                // A task that starts on a condition says so in its title (condition-triggers board frame 2).
                CardFamily.CREATE -> if (approval.toolName != "orbit_task_create") "Create this project?"
                    else if (io.orbitd.android.core.schedule.StartWhenCardLines.ofCreateInput(approval.input) != null)
                        io.orbitd.android.core.schedule.ConditionCopy.createTaskTitle
                    else "Create this task?"
                CardFamily.BATCH -> "Create these tasks?"
                CardFamily.DAG -> "Change dependencies?"
                CardFamily.BLOCKER -> "Resolve this blocker?"
                CardFamily.DELETE -> DeleteCards.title(approval.toolName)
                CardFamily.WORKSPACE_WRITE -> WorkspaceWriteCards.title(approval.toolName)
                CardFamily.PROVIDER -> ProviderWriteCards.title(approval.toolName)
                else -> if (approval.toolName == ApprovalRules.mergeCheckChange) LandingCheckCopy.confirmTitle
                    else if (approval.toolName == SkipMergeCheckCards.tool) SkipMergeCheckCards.heading
                    else if (ToolCalls.plain(approval.toolName)) ToolCalls.heading(approval.toolName, approval.input) else approval.toolName
            }
            // Settings › Translation (3A): the card shows its questions, description and plan in the owner's language once the server
            // translated them; the binding stays the input the engine asked with, so a translation arriving changes no press.
            // Orbit's own cards keep the card as it came, so "Show original" can flip back to it (OrbitCardTranslation).
            val shown = Translation.shownApproval(raw)
            add(InteractionCard("approval:${approval.id}", family, title, shown, id, projectId, approval.id,
                approval.input.toString(), actions, if (unexpired) approval.status else "Expired",
                // A plain call's description line puts the agent's own words beside a translation that replaced them.
                approval.input.text("description")?.takeIf { family == CardFamily.TOOL }
                    ?.let { buildJsonObject { put(ToolCalls.originalDescription, it) } }
                    ?: OrbitCardTranslation.context(approval.toolName, raw, shown)))
        }
        val standing = snapshot.standing
        (standing["evidenceDecisions"] as? JsonObject)?.let { queue ->
            queue.objects("pending").forEach { row ->
                val task = row.text("taskId") ?: return@forEach
                val revision = row.text("evidenceRevision") ?: return@forEach
                val ownerCard = row.obj("ownerCard")
                if (ownerCard != null) { if (ownerCard.text("sessionId") != wireId) return@forEach }
                else if (projectId == null || row.text("projectId") != projectId) return@forEach
                val deciding = ownerCard?.text("decidingSessionId") ?: queue.text("decidingSessionId") ?: return@forEach
                val allowed = row.obj("decidability")?.flag("decidable") == true && row.obj("independence")?.flag("independent") == true
                add(InteractionCard("evidence:$task:$revision", CardFamily.EVIDENCE, "Completion evidence", row, id,
                    projectId, task, "$revision:$deciding", if (allowed) listOf(CardVerb.CONFIRM_EVIDENCE, CardVerb.SEND_BACK) else emptyList(),
                    context = buildJsonObject { put("decidingSessionId", deciding) }))
            }
            // An undecidable revision only the owner can move (§3, D2 = A): the server places it in this session's `waitingOnYou`
            // with `ownerAction`, and the card's one press is Restart the task. A row there without it is a run's or nobody's to press.
            queue.objects("waitingOnYou").forEach { row ->
                if (!EvidenceRestart.offered(row)) return@forEach
                val task = row.text("taskId") ?: return@forEach
                val revision = row.text("evidenceRevision") ?: return@forEach
                val deciding = row.obj("ownerCard")?.text("decidingSessionId") ?: queue.text("decidingSessionId") ?: return@forEach
                add(InteractionCard("evidence:$task:$revision", CardFamily.EVIDENCE, "Completion evidence", row, id,
                    projectId, task, "$revision:${EvidenceRestart.ownerAction}", listOf(CardVerb.RESTART_TASK),
                    context = buildJsonObject { put("decidingSessionId", deciding) }))
            }
            queue.objects("sentToCoordinator").forEach { row ->
                val task = row.text("taskId") ?: return@forEach
                val revision = row.text("evidenceRevision") ?: return@forEach
                if (projectId == null || row.text("projectId") != projectId) return@forEach
                add(InteractionCard("evidence:$task:$revision", CardFamily.COORDINATOR_QUEUE, CoordinatorQueue.sent, row, id, projectId,
                    task, "sent:${row.text("deliveredAt")}", context = buildJsonObject { put("coordinatorQueue", "sent") }))
            }
            queue.objects("decided").forEach { receipt ->
                add(receipt(CardFamily.EVIDENCE, EvidenceDecisionReceipt.heading(receipt), receipt, id, receipt.text("taskId") ?: "", receipt.text("evidenceRevision") ?: ""))
            }
        }
        (standing["ownerConfirmation"] as? JsonObject)?.let { view ->
            val task = view.text("taskId") ?: return@let
            // Where a request stands (OrbitKit `OwnerConfirmations.standing`): answered, then returned by its reviewer, then
            // waiting. An answer and a return are drawn where the card was — under its address — as the record it became.
            val decisions = view.objects("decisions").filter { it.text("sessionId") == wireId }
            val returns = OwnerReview.returnsIn(view, wireId)
            val settled = (decisions + returns).mapNotNull { it.text("requestId") }.toSet()
            view.obj("waiting")?.takeIf { it.text("sessionId") == wireId && it.text("requestId") !in settled }?.let { waiting ->
                val requestId = waiting.text("requestId") ?: return@let
                val review = waiting.obj("review")
                val binding = "$requestId:${review?.text("state")}:${review?.obj("review")?.text("recordId")}"
                val allowed = view.text("completionCriterion") == "OWNER_CONFIRMED" && view.text("status") in setOf("OPEN", "IN_PROGRESS", "FAILED")
                add(InteractionCard("owner:$task:$requestId", CardFamily.OWNER_CONFIRMATION, OwnerReview.heading, view, id, projectId, task,
                    binding, if (allowed) listOf(CardVerb.CONFIRM_OWNER, CardVerb.SEND_BACK) else emptyList(), context = ownerContext("question", view)))
            }
            decisions.forEach { decided ->
                val decisionId = decided.text("id") ?: return@forEach
                // Reopen task, once the review found problems after the confirmation and the task has settled (§9 L4).
                val reopen = OwnerReview.readable(decided["review"])?.obj("problems") != null && OwnerReview.reopenOffered(view.text("status"))
                add(InteractionCard("owner:$task:${decided.text("requestId") ?: decisionId}", CardFamily.OWNER_CONFIRMATION,
                    if (decided.text("decision") == "CONFIRM") OwnerReview.confirmedHeading else OwnerReview.sentBackHeading, decided, id, projectId, task,
                    "$decisionId:${decided.obj("review")?.obj("problems")?.text("recordId")}:${view.text("status")}",
                    if (reopen) listOf(CardVerb.REOPEN_TASK) else emptyList(), "Recorded", ownerContext("receipt", view)))
            }
            returns.forEach { returned ->
                val requestId = returned.text("requestId") ?: return@forEach
                add(InteractionCard("owner:$task:$requestId", CardFamily.OWNER_CONFIRMATION, OwnerReview.heading, returned, id, projectId, task,
                    "$requestId:returned", status = "Recorded", context = ownerContext("returned", view)))
            }
        }
        if (projectId != null) addAll(project(id, projectId, standing, answered, detail.text("createdAt")))
    }.filter { CoordinatorCleanStart.drawsCard(snapshot.detail.text("createdAt"), it) }

    private fun receipt(family: CardFamily, title: String, source: JsonObject, session: String, id: String, revision: String) =
        InteractionCard("receipt:$family:$id:$revision", family, title, source, session, objectId = id, binding = revision, status = "Recorded")

    /** Which of the owner card's three shapes this is — the question, the receipt a decision left, the record a reviewer's return
     * left — beside the confirmation read it was drawn from (`OwnerReview`). */
    private fun ownerContext(kind: String, view: JsonObject) = buildJsonObject { put("ownerCard", kind); put("view", view) }

    fun project(session: String, project: String, standing: Map<String, JsonElement>,
        answered: Map<String, JsonObject> = emptyMap(), createdAt: String? = null): List<InteractionCard> = buildList {
        val document = standing["project"] as? JsonObject
        if (document == null || document.text("id") != project) return@buildList
        (standing["criteriaDecisions"] as? JsonObject)?.let { queue ->
            queue.objects("pending").forEach { row ->
                val intent = row.text("intentId") ?: return@forEach
                val allowed = row.obj("decidability")?.flag("decidable") == true && row.text("commitToken") != null &&
                    row.text("currentSeal") != null && row.text("baselineSeal") == row.text("currentSeal") && row["proposed"] is JsonArray && row.obj("diff") != null
                add(InteractionCard("criteria:$intent", CardFamily.CRITERIA_CHANGE, "Change the criteria?", row, session, project, intent,
                    "${row.text("commitToken")}:${row.text("currentSeal")}", if (allowed) listOf(CardVerb.APPROVE_CRITERIA, CardVerb.REJECT_CRITERIA) else emptyList()))
            }
            queue.objects("settled").forEach { add(receipt(CardFamily.CRITERIA_CHANGE, "Criteria decision recorded", it, session, it.text("intentId") ?: "", "")) }
        }
        val confirmation = standing["acceptanceConfirmation"] as? JsonObject
        val digest = confirmation?.obj("currentVersion")?.text("digest")
        val openItems = standing["openItems"] as? JsonObject
        val startItem = openItems?.obj("startRequest")
        // A confirmation on record is its receipt (OrbitKit `AcceptanceConfirmationReceiptCard`): "You started the project on 5 criteria",
        // drawn from the read, so it is here on every device and after every reopen. The question is drawn only while it still asks:
        // once the standing set is confirmed, the receipt says so, and the card that asked is not drawn dimmed beside it (board-4).
        StartReceipt.of(confirmation)?.let { record ->
            add(receipt(CardFamily.ACCEPTANCE, StartReceipt.heading, record, session, project, record.text("confirmedAt") ?: ""))
        }
        if (confirmation != null && digest != null && startItem == null && confirmation.text("state") != "CONFIRMED" &&
            (document.objects("acceptanceCriteriaItems").isNotEmpty() || confirmation.obj("confirmation") != null)) {
            val actions = if (confirmation.text("state") in setOf("UNCONFIRMED", "STALE") && document.objects("acceptanceCriteriaItems").isNotEmpty())
                listOf(CardVerb.CONFIRM_CRITERIA) else emptyList()
            add(InteractionCard("acceptance:$project:$digest", CardFamily.ACCEPTANCE, "Project criteria", confirmation, session, project, project,
                digest, actions, confirmation.text("state"), document))
        }
        startItem?.let { row ->
            val request = row.obj("startRequest") ?: return@let
            val itemId = row.text("itemId") ?: return@let
            val unstarted = document.containsKey("startedAt") && document["startedAt"] == JsonNull
            val allowed = unstarted && digest != null && digest == request.text("criteriaDigest") && request.obj("settings") != null &&
                document.objects("acceptanceCriteriaItems").isNotEmpty()
            add(InteractionCard("start:$itemId", CardFamily.START, "Start this project?", row, session, project, itemId,
                "${request.text("criteriaDigest")}:${request.text("planDigest")}", if (allowed) listOf(CardVerb.START) else emptyList(),
                context = document))
        }
        // A08-13: each question that has ended is the record it became, under its question card's address, the earliest-ended
        // first. A record asks nothing, and it stands for its question: a read that left before an answer here still lists it open.
        val records = CoordinatorQuestions.receipts(openItems, answered)
        records.forEach { record ->
            val itemId = record.text("itemId") ?: return@forEach
            add(InteractionCard("item:$itemId", CardFamily.QUESTION_RECORD, CoordinatorQuestions.recordHeading(record), record, session, project,
                itemId, "record:${record.text("resolvedAt")}:${record["delivery"]}", status = "Recorded"))
        }
        val recorded = records.mapNotNull { it.text("itemId") }.toSet()
        openItems?.objects("needsYou")?.forEach { row ->
            val itemId = row.text("itemId") ?: return@forEach
            val kind = row.text("kind")
            if (kind in setOf("PROMOTION_APPROVAL", "START_REQUEST")) return@forEach
            if (kind == "COORDINATOR_QUESTION" && itemId in recorded) return@forEach
            val verbs = row.strings("actions")
            val owned = row.text("assignee") == "OWNER"
            val actions = buildList {
                if (!owned) return@buildList
                if (kind == "COORDINATOR_QUESTION" && "ANSWER" in verbs && row.obj("question") != null) add(CardVerb.OWNER_ANSWER)
                if ("ASK_COORDINATOR_AGAIN" in verbs) add(CardVerb.RETURN_COORDINATOR)
                if ("RESUME" in verbs && row.text("fuseEpisodeId") != null) add(CardVerb.RESUME)
                // RETRY is three doors under one name, chosen by the item (`ExceptionCards.retryVerb`).
                if ("RETRY" in verbs) ExceptionCards.retryVerb(row)?.let(::add)
                if ("CANCEL_TASK" in verbs && row.text("taskId") != null) add(CardVerb.CANCEL_TASK)
                // §2.9 LS6's reading door opens a session, so it carries no verb; J-T10's Abandon ends the one job the item names.
                if ("ABANDON" in verbs && !row.text("integrationJobId").isNullOrEmpty()) add(CardVerb.ABANDON)
                // §10.8: Accept answers the item itself, and Observe again looks at the project's line — neither needs more of the row.
                if ("ACCEPT" in verbs) add(CardVerb.ACCEPT)
                if ("OBSERVE" in verbs) add(CardVerb.OBSERVE)
                if (kind in setOf("INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR", "TASK_FAILED", "DELIVERY_REVIEW",
                        "LANDING_LEASE_EXPIRED")) add(CardVerb.MARK_HANDLED)
            }
            add(InteractionCard("item:$itemId", if (kind == "COORDINATOR_QUESTION") CardFamily.OWNER_QUESTION else CardFamily.EXCEPTION,
                if (kind == "FUSE_PAUSED") "Project paused" else row.text("title") ?: "Project item", row, session, project, itemId,
                // Returning an OPEN item resets this public timestamp; later escalation reuses its itemId.
                "${row["question"]}:${row["actions"]}:${row["assignee"]}:${row["taskId"]}:${row["promotionId"]}:${row["fuseEpisodeId"]}:" +
                    "${row["waitingSince"]}:${row["landingSessionId"]}:${row["integrationJobId"]}", actions))
        }
        (standing["promotion"] as? JsonObject)?.let { row ->
            val promotion = row.text("promotionId") ?: return@let
            // One line per moment (iOS 6b4bef713): a candidate is a card while it asks, merges or is blocked. A merge that happened is
            // the record the merged read draws, and one still being checked or already answered asks nothing.
            if (PromotionCards.stage(row) !in setOf(PromotionStage.ASKING_YOU, PromotionStage.MERGING, PromotionStage.BLOCKED)) return@let
            val actions = when (row.text("state")) {
                "READY" -> if (row.text("sourceSha") != null) listOf(CardVerb.CONFIRM_MERGE, CardVerb.DECLINE_MERGE) else emptyList()
                "CONFIRMED", "RECHECKING" -> listOf(CardVerb.CANCEL_MERGE)
                else -> emptyList()
            }
            // While it merges, the card says where the merge's own job stands (`PromotionCards`).
            val merging = PromotionCards.isMerging(row)
            add(InteractionCard("promotion:$promotion", CardFamily.PROMOTION, if (merging) PromotionCards.mergingTitle(row) else PromotionCards.mergeTo(PromotionCards.mainBranch(row)), row,
                session, project, promotion, "${row.text("sourceSha")}:${row.text("state")}", actions, if (merging) PromotionCards.mergingStatusLine(row) else row.text("state")))
        }
    }.filter { CoordinatorCleanStart.drawsCard(createdAt, it) }
}

/** Delivery receipts for evidence held by the coordinator. */
object CoordinatorQueue {
    val sent: String = englishWords.t(Sessions.ownerAnswerSentNoTime)
    fun sentLine(time: String?, l10n: OrbitL10n = englishWords): String =
        if (time == null) l10n.t(Sessions.ownerAnswerSentNoTime) else l10n.t(Sessions.ownerAnswerSent, mapOf("time" to time))
    fun isSent(card: InteractionCard) = card.family == CardFamily.COORDINATOR_QUEUE && card.context.text("coordinatorQueue") == "sent"
}
