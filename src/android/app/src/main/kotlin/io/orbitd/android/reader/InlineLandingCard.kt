package io.orbitd.android.reader

import androidx.compose.runtime.compositionLocalOf
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import java.time.Duration
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * Pure parsing and stage-projection logic for inline `landing_submit_candidate` cards in the
 * Coordinator's session dialog (docs/design/agent-first-landing.md §11.3, mockup
 * `05-coordinator-chat-inline-landing.png`).
 */

data class SubmittedCandidateReceipt(
    val candidateId: String,
    val projectId: String? = null,
    val landingId: String? = null,
    val landingSessionId: String? = null,
    val upstreamRef: String = "refs/heads/main",
    val policyRevision: Int = 0,
    val state: String = LandingCandidateStates.PREPARING,
    val taskCount: Int = 0,
) {
    val targetBranch: String get() = upstreamRef.removePrefix("refs/heads/").ifEmpty { "main" }

    fun toFallbackCandidate(projectId: String = ""): ProjectLandingCandidate = ProjectLandingCandidate(
        id = candidateId,
        projectId = this.projectId?.takeIf { it.isNotBlank() } ?: projectId,
        landingId = landingId.orEmpty(),
        landingSessionId = landingSessionId,
        policyRevision = policyRevision,
        upstreamRef = upstreamRef,
        sourceTaskIds = List(taskCount) { "task-$it" },
        state = state,
    )
}

enum class LandingStageState { DONE, ACTIVE, PENDING, FAILED, DECISION, DECISION_URGENT }

/**
 * Who an `AWAITING_OWNER` candidate is in front of (web `ownerReviewMode`): the coordinator (C), its bound question (D),
 * untrusted content only the owner decides (E1/E2), or the owner's decision on a mergeable candidate (N1, [OWNER_REVIEW]):
 * a NEEDS_OWNER verdict, or a PASS that carries a brief for the owner. Null for a PASS with no brief.
 */
internal enum class OwnerReviewMode { COORDINATOR, QUESTION, UNTRUSTED, OWNER_REVIEW }

internal fun ownerReviewMode(candidate: ProjectLandingCandidate, question: LandingReviewQuestion?): OwnerReviewMode? = when {
    !candidate.isAwaitingOwner -> null
    candidate.reviewHolder == LandingReviewHolders.COORDINATOR ->
        if (question == null) OwnerReviewMode.COORDINATOR else OwnerReviewMode.QUESTION
    candidate.needsOwnerReason == "PROMPT_INJECTION" -> OwnerReviewMode.UNTRUSTED
    // A queued approval keeps its decision frame: the card then says it lands after the landing ahead.
    !candidate.ownerMayMerge && !candidate.approvalQueued -> null
    candidate.gateVerdict == "NEEDS_OWNER" -> OwnerReviewMode.OWNER_REVIEW
    candidate.gateVerdict == "PASS" && candidate.ownerBriefText != null -> OwnerReviewMode.OWNER_REVIEW
    else -> null
}

internal data class LandingReviewQuestion(
    val itemId: String,
    val text: String,
    val options: List<JsonObject>,
    val recommended: Int?,
    val tree: String?,
) {
    val optionOrder: List<Int> get() = options.indices.sortedBy { it != recommended }

    companion object {
        fun bound(items: JsonObject?, candidateId: String): LandingReviewQuestion? {
            val row = items?.objects("needsYou")?.firstOrNull {
                it.text("kind") == "COORDINATOR_QUESTION" && it.obj("question") != null &&
                    it.obj("landingApproval")?.text("candidateId") == candidateId
            } ?: return null
            val question = row.obj("question") ?: return null
            val options = question.objects("options")
            return LandingReviewQuestion(
                row.text("itemId") ?: return null,
                question.text("question") ?: return null,
                options,
                question.number("recommendedOption")?.takeIf { it in options.indices },
                row.obj("landingApproval")?.text("candidateTreeSha")?.take(7),
            )
        }
    }
}

data class LandingStageChip(
    val id: String,
    val label: String,
    val state: LandingStageState,
)

/** What the compact chat card says on its one line ([InlineLandingCalls.chatLine]). */
sealed interface LandingChatLine {
    data class Running(val name: String, val duration: String?, val more: Int) : LandingChatLine
    data class Quiet(val text: String) : LandingChatLine
    data class Verified(val text: String) : LandingChatLine
    data class Failed(val text: String) : LandingChatLine
    data class Plain(val text: String) : LandingChatLine
    /** A bold lead and its text: "Why it stopped:" or "Coordinator asks" on an owner-review card. */
    data class Lead(val lead: String, val text: String) : LandingChatLine
}

object InlineLandingCalls {
    val TOOL_NAMES = setOf(
        "mcp__orbit__landing_submit_candidate",
        "orbit__landing_submit_candidate",
        "landing_submit_candidate",
    )

    fun isSubmitCandidateTool(toolName: String?): Boolean = toolName != null && toolName in TOOL_NAMES

    /** Parse `SubmitLandingCandidateResponse` from a `landing_submit_candidate` tool result text,
     * falling back to tool [input] `projectId` and then [fallbackProjectId] when absent. */
    fun parseReceipt(
        resultText: String?,
        input: JsonObject? = null,
        fallbackProjectId: String? = null,
    ): SubmittedCandidateReceipt? {
        val trimmed = resultText?.trim().orEmpty()
        val obj = if (trimmed.startsWith("{")) {
            runCatching { Json.parseToJsonElement(trimmed) as? JsonObject }.getOrNull()
        } else null
        val candidateId = obj?.str("candidateId") ?: return null
        val projectId = obj.str("projectId")
            ?: input?.str("projectId")
            ?: fallbackProjectId?.takeIf { it.isNotBlank() }
        val sourceTaskCount = (obj["sourceTaskIds"] as? JsonArray)?.size
            ?: (obj["sourceCommits"] as? JsonArray)?.size
            ?: (input?.get("taskIds") as? JsonArray)?.size
            ?: (input?.get("commits") as? JsonArray)?.size
            ?: 0
        return SubmittedCandidateReceipt(
            candidateId = candidateId,
            projectId = projectId,
            landingId = obj.str("landingId"),
            landingSessionId = obj.str("landingSessionId"),
            upstreamRef = obj.str("upstreamRef") ?: "refs/heads/main",
            policyRevision = (obj["policyRevision"] as? JsonPrimitive)?.intOrNull ?: 0,
            state = obj.str("state") ?: LandingCandidateStates.PREPARING,
            taskCount = sourceTaskCount,
        )
    }

    /** Resolve the project ID for polling landings: session's bound [sessionProjectId] first, else
     * `projectId` from any mounted `landing_submit_candidate` result or tool input. */
    fun extractProjectId(events: List<RunEvent>, sessionProjectId: String?): String? {
        sessionProjectId?.takeIf { it.isNotBlank() }?.let { return it }
        val calls = events.filter {
            it.type == "tool_use" && it.parent() == null &&
                isSubmitCandidateTool(it.fields.string("name") ?: it.fields.string("toolName"))
        }
        if (calls.isEmpty()) return null
        val resultsByCallId = events
            .filter { it.type == "tool_result" }
            .mapNotNull { e -> e.toolId()?.let { it to e } }
            .toMap()
        for (call in calls.asReversed()) {
            val input = call.fields["input"] as? JsonObject
            val res = call.toolId()?.let { resultsByCallId[it] }
            val resultText = res?.let { contentText(it.fields["content"]) ?: it.fields.string("result") }
            val receipt = parseReceipt(resultText, input)
            receipt?.projectId?.takeIf { it.isNotBlank() }?.let { return it }
            input?.str("projectId")?.let { return it }
        }
        return null
    }

    /** Parsed receipts for all mounted top-level `landing_submit_candidate` calls in [events]. */
    fun mountedReceipts(events: List<RunEvent>, fallbackProjectId: String? = null): List<SubmittedCandidateReceipt> {
        val calls = events.filter {
            it.type == "tool_use" && it.parent() == null &&
                isSubmitCandidateTool(it.fields.string("name") ?: it.fields.string("toolName"))
        }
        if (calls.isEmpty()) return emptyList()
        val resultsByCallId = events
            .filter { it.type == "tool_result" }
            .mapNotNull { e -> e.toolId()?.let { it to e } }
            .toMap()
        return calls.mapNotNull { call ->
            val input = call.fields["input"] as? JsonObject
            val res = call.toolId()?.let { resultsByCallId[it] }
            val resultText = res?.let { contentText(it.fields["content"]) ?: it.fields.string("result") }
            parseReceipt(resultText, input, fallbackProjectId)
        }
    }

    /** Canonical candidate IDs claimed by mounted `landing_submit_candidate` tool calls in [events]. */
    fun mountedCandidateIds(events: List<RunEvent>): Set<String> =
        mountedReceipts(events).map { canonicalKey(it.candidateId) }.toSet()

    /**
     * Follow Smart Catch-Up lineage for [candidateId]:
     *  1. Check explicit [lineageByAncestor] (from `GET /projects/:id/landings?candidateId=<id>` `latestInLineage`).
     *  2. Walk forward across `catchUpFromId` edges in [candidates] (preferring active non-terminal children,
     *     then newest child), cycle-safe up to 32 hops.
     */
    fun resolveLineage(
        candidateId: String,
        candidates: Collection<ProjectLandingCandidate>,
        lineageByAncestor: Map<String, ProjectLandingCandidate> = emptyMap(),
    ): ProjectLandingCandidate? {
        val startKey = canonicalKey(candidateId)
        val byKey = LinkedHashMap<String, ProjectLandingCandidate>(candidates.size + lineageByAncestor.size)
        for (c in candidates) byKey[canonicalKey(c.id)] = c
        for (c in lineageByAncestor.values) byKey.putIfAbsent(canonicalKey(c.id), c)

        val childrenByParent = HashMap<String, MutableList<ProjectLandingCandidate>>()
        for (c in byKey.values) {
            val parent = c.catchUpFromId?.takeIf { it.isNotBlank() } ?: continue
            childrenByParent.getOrPut(canonicalKey(parent)) { mutableListOf() } += c
        }

        val override = lineageByAncestor[candidateId]
            ?: lineageByAncestor.entries.firstOrNull { (k, _) -> canonicalKey(k) == startKey }?.value
        var current = override ?: byKey[startKey] ?: return null
        val visited = mutableSetOf(startKey, canonicalKey(current.id))
        var depth = 0
        while (depth < 32) {
            val kids = childrenByParent[canonicalKey(current.id)]?.filter { canonicalKey(it.id) !in visited }.orEmpty()
            if (kids.isEmpty()) break
            val next = kids.sortedWith(
                compareBy<ProjectLandingCandidate> { if (!it.isTerminal) 0 else 1 }
                    .thenByDescending { it.catchUpAttempt }
                    .thenByDescending { it.createdAt }
                    .thenByDescending { it.id },
            ).first()
            visited += canonicalKey(next.id)
            current = next
            depth++
        }
        return current
    }

    /**
     * Canonical ID of [candidate] plus all `catchUpFromId` ancestors reachable via [allCandidates]
     * and any ancestor mapped to [candidate] in [lineageByAncestor].
     */
    fun lineageIds(
        candidate: ProjectLandingCandidate,
        allCandidates: Collection<ProjectLandingCandidate> = emptyList(),
        lineageByAncestor: Map<String, ProjectLandingCandidate> = emptyMap(),
    ): Set<String> {
        val byKey = allCandidates.associateBy { canonicalKey(it.id) }
        val visited = mutableSetOf<String>()
        var cursor: ProjectLandingCandidate? = candidate
        var hops = 0
        while (cursor != null && hops < 32) {
            val key = canonicalKey(cursor.id)
            if (!visited.add(key)) break
            val parentId = cursor.catchUpFromId?.takeIf { it.isNotBlank() } ?: break
            val parentKey = canonicalKey(parentId)
            visited += parentKey
            cursor = byKey[parentKey]
            hops++
        }
        val targetKey = canonicalKey(candidate.id)
        for ((ancestor, resolved) in lineageByAncestor) {
            if (canonicalKey(resolved.id) == targetKey) {
                visited += canonicalKey(ancestor)
            }
        }
        return visited
    }

    /**
     * Decide whether Coordinator chat must render an unanchored live candidate card at the tail
     * above the composer. Returns [liveCandidate] only when it is non-terminal AND neither its own
     * ID nor any of its `catchUpFromId` ancestors is claimed by a mounted `landing_submit_candidate`
     * tool call in [events]; returns null otherwise (zero duplication).
     */
    fun unanchoredLiveCandidate(
        liveCandidate: ProjectLandingCandidate?,
        events: List<RunEvent>,
        allCandidates: Collection<ProjectLandingCandidate> = emptyList(),
        lineageByAncestor: Map<String, ProjectLandingCandidate> = emptyMap(),
        keepDeclined: Boolean = false,
    ): ProjectLandingCandidate? {
        if (liveCandidate == null || (liveCandidate.isTerminal &&
                !(keepDeclined && liveCandidate.state == LandingCandidateStates.DECLINED))) return null
        val mounted = mountedCandidateIds(events)
        if (mounted.isNotEmpty()) {
            val chain = lineageIds(liveCandidate, allCandidates, lineageByAncestor)
            if (mounted.any { it in chain }) return null
        }
        return liveCandidate
    }

    private fun canonicalKey(id: String): String = ObjectId.canonical(id) ?: id

    /** Count tasks requested in the `landing_submit_candidate` tool_use input (before result arrives). */
    fun inputTaskCount(input: JsonObject?): Int {
        if (input == null) return 0
        return (input["taskIds"] as? JsonArray)?.size
            ?: (input["commits"] as? JsonArray)?.size
            ?: 0
    }

    /** Signature over transcript events that determines whether `SessionReader` should poll `/projects/:id/landings`. */
    fun signature(events: List<RunEvent>): String {
        val calls = events.filter {
            it.type == "tool_use" && it.parent() == null &&
                isSubmitCandidateTool(it.fields.string("name") ?: it.fields.string("toolName"))
        }
        if (calls.isEmpty()) return ""
        val callIds = calls.mapNotNull { it.toolId() }.toSet()
        return buildList {
            calls.forEach { add(it.toolId() ?: "seq:${it.seq}") }
            events.forEach { event ->
                if (event.type == "tool_result" && event.toolId() in callIds) {
                    add("${event.toolId()}:res:${event.seq}")
                }
            }
        }.joinToString(",")
    }

    /**
     * Build the 5-stage progress strip (`Prepare → Plan → Verify → Judge → Land` or `Approve`)
     * for one candidate (§11.3, mockup `05-coordinator-chat-inline-landing.png`).
     */
    fun stages(candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<LandingStageChip> {
        val card = LandingCandidateWords(l10n)
        val steps = candidate.currentSteps
        val passedCount = steps.count { it.isPassed || it.isPreexisting }
        val totalSteps = steps.size
        val verifyLabel = if (totalSteps > 0) "${card.stageVerify} $passedCount/$totalSteps" else card.stageVerify
        val judgeLabel = when (candidate.gateVerdict) {
            "PASS" -> "${card.stageJudge} PASS"
            "FAIL" -> "${card.stageJudge} FAIL"
            "NEEDS_OWNER" -> "${card.stageJudge} REVIEW"
            else -> card.stageJudge
        }
        val finalLabel = if (candidate.isAwaitingOwner && !candidate.approvalQueued) card.stageApprove else card.stageLand

        fun stage(index: Int, activeIndex: Int, failedAt: Int? = null): LandingStageState = when {
            failedAt != null && index == failedAt -> LandingStageState.FAILED
            failedAt != null && index < failedAt -> LandingStageState.DONE
            failedAt != null -> LandingStageState.PENDING
            index < activeIndex -> LandingStageState.DONE
            index == activeIndex -> LandingStageState.ACTIVE
            else -> LandingStageState.PENDING
        }

        val (activeIndex, failedAt) = when (candidate.state) {
            LandingCandidateStates.PREPARING -> 0 to null
            LandingCandidateStates.PLANNING -> 1 to null
            LandingCandidateStates.VERIFYING -> 2 to null
            LandingCandidateStates.JUDGING -> 3 to null
            LandingCandidateStates.AWAITING_OWNER,
            LandingCandidateStates.QUEUED_TO_LAND,
            LandingCandidateStates.LANDING,
            LandingCandidateStates.PULL_REQUEST -> 4 to null
            LandingCandidateStates.LANDED -> 5 to null
            LandingCandidateStates.CONFLICT -> -1 to 0
            LandingCandidateStates.FAILED -> when {
                candidate.gateVerdict == "FAIL" -> -1 to 3
                candidate.plan != null -> -1 to 2
                candidate.candidateCommitSha != null -> -1 to 1
                else -> -1 to 0
            }
            LandingCandidateStates.DECLINED -> -1 to 4
            LandingCandidateStates.CANCELLED,
            LandingCandidateStates.SUPERSEDED -> -1 to when {
                candidate.gateVerdict != null -> 4
                candidate.plan != null -> 2
                candidate.candidateCommitSha != null -> 1
                else -> 0
            }
            else -> 0 to null
        }

        return listOf(
            LandingStageChip("prepare", card.stagePrepare, stage(0, activeIndex, failedAt)),
            LandingStageChip("plan", card.stagePlan, stage(1, activeIndex, failedAt)),
            LandingStageChip("verify", verifyLabel, stage(2, activeIndex, failedAt)),
            LandingStageChip("judge", judgeLabel, stage(3, activeIndex, failedAt)),
            LandingStageChip(
                "land",
                finalLabel,
                if ((candidate.isAwaitingOwner && candidate.approvalQueued) || candidate.isQueuedToLand) {
                    LandingStageState.PENDING
                } else stage(4, activeIndex, failedAt),
            ),
        )
    }

    /**
     * The landing card's title, compact or full. The task count is left to the call label above the card (or a landed
     * receipt's summary line), so a phone fits it on one line;
     * a blocked landing says which kind of check stopped it, as web does, not the raw failure code.
     */
    fun compactTitle(candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val card = LandingCandidateWords(l10n)
        val branch = candidate.targetBranch
        val failed = candidate.plan?.steps.orEmpty().filter { it.isFailed }
        return when {
            candidate.isLanded -> "✓ ${card.landedInto(branch, candidate.shortLandedSha, 0)}"
            candidate.isAwaitingOwner -> "◆ ${card.readyToMergeInto(branch)}"
            candidate.isFailed -> "✕ " + when {
                candidate.state == LandingCandidateStates.CONFLICT -> card.landingBlockedConflict
                candidate.failureCode == "STEP_SANDBOX_FAILED" -> card.landingBlockedSandbox
                failed.any { it.kind == LandingPlanStepKinds.AGENT_CHECK } -> card.landingBlockedAgent
                failed.any { it.kind == LandingPlanStepKinds.SHELL } -> card.landingBlockedShell
                else -> card.landingBlockedBase
            }
            else -> "↻ ${card.landingInto(branch, 0)}"
        }
    }

    /**
     * The one line the conversation's compact card keeps under its stage chips (board
     * docs/mocks/landing-card-compact-popup); everything else is in the Details sheet.
     */
    fun chatLine(candidate: ProjectLandingCandidate, now: Instant = Instant.now(), l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): LandingChatLine {
        val card = LandingCandidateWords(l10n)
        val steps = candidate.plan?.steps.orEmpty()
        val tree = candidate.shortTreeSha
        return when {
            candidate.isLanded -> compactReceiptSummary(candidate, l10n).ifEmpty { null }?.let { LandingChatLine.Plain(it) }
                ?: tree?.let { LandingChatLine.Verified(card.verifiedEqualsLanded(it)) }
                ?: LandingChatLine.Plain(card.gatePassed)
            candidate.isQueuedToLand -> LandingChatLine.Plain(
                when {
                    candidate.queuedBy == "OWNER" -> card.approvedQueuedSubtitle(candidate.targetBranch)
                    candidate.isCatchUp -> card.queuedPrioritySubtitle(candidate.targetBranch)
                    else -> card.queuedWaitingSubtitle(candidate.targetBranch)
                },
            )
            candidate.isAwaitingOwner -> treeSeal(candidate, l10n)?.let { LandingChatLine.Verified(it) }
                ?: LandingChatLine.Plain(card.awaitingYourApproval)
            candidate.isFailed -> steps.firstOrNull { it.isFailed }?.let { step ->
                val first = step.summary?.lineSequence()?.firstOrNull()?.takeIf { it.isNotBlank() }
                LandingChatLine.Failed("✕ ${step.name}${first?.let { " — $it" } ?: ""}")
            } ?: LandingChatLine.Plain(
                listOfNotNull(tree?.let(card::candidateTree), card.nothingPushedTo(candidate.targetBranch))
                    .joinToString(" · "),
            )
            candidate.isTerminal -> LandingChatLine.Plain(
                listOfNotNull(tree?.let(card::candidateTree), card.nothingPushedTo(candidate.targetBranch))
                    .joinToString(" · "),
            )
            candidate.isQuiet -> LandingChatLine.Quiet(card.quietNoOutputFor(((candidate.quietSeconds ?: 900) / 60)))
            else -> {
                val running = steps.filter { it.isRunning }
                running.firstOrNull()?.let { step ->
                    LandingChatLine.Running(step.name, durationLabel(step.startedAt, null, now, l10n), running.size - 1)
                } ?: LandingChatLine.Plain(
                    listOfNotNull(tree?.let(card::candidateTree), card.livenessHealthyCompact)
                        .joinToString(" · "),
                )
            }
        }
    }

    /**
     * The tree seal (web `treeSeal`, design §3.4), without its ✓: only once every check is done, naming the reds already on main;
     * null with no tree or unfinished checks. An older server sends no verification and keeps "verified tree".
     */
    fun treeSeal(candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        val card = LandingCandidateWords(l10n)
        val review = LandingOwnerReviewWords(l10n)
        val tree = candidate.shortTreeSha ?: return null
        val verification = candidate.verification
        if (verification != null && verification != LandingVerification.COMPLETE) return null
        val steps = candidate.currentSteps
        if (verification == null || steps.isEmpty()) return card.verifiedTree(tree)
        val preexisting = steps.count { it.isPreexisting }
        return review.checksDone(steps.size, tree) + if (preexisting > 0) " · ${review.alreadyOnMain(preexisting)}" else ""
    }

    internal fun reviewStages(candidate: ProjectLandingCandidate, mode: OwnerReviewMode?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<LandingStageChip> {
        val card = LandingCandidateWords(l10n)
        val review = LandingOwnerReviewWords(l10n)
        val stages = stages(candidate, l10n)
        if (mode == null) return stages
        // A signed PASS that waits on the owner's approval (N1) keeps "✓ Judge PASS → Approve".
        if (mode == OwnerReviewMode.OWNER_REVIEW && candidate.gateVerdict == "PASS") return stages
        return stages.take(3) + LandingStageChip("judge", card.stageJudge, LandingStageState.DECISION) +
            if (candidate.approvalQueued) {
                LandingStageChip("land", card.stageLand, LandingStageState.PENDING)
            } else {
                when (mode) {
                    OwnerReviewMode.COORDINATOR -> LandingStageChip("land", card.stageLand, LandingStageState.PENDING)
                    OwnerReviewMode.QUESTION -> LandingStageChip("land", review.yourAnswerStage, LandingStageState.DECISION)
                    OwnerReviewMode.OWNER_REVIEW -> LandingStageChip("land", review.yourDecisionStage, LandingStageState.DECISION)
                    OwnerReviewMode.UNTRUSTED -> LandingStageChip("land", review.yourDecisionStage, LandingStageState.DECISION_URGENT)
                }
            }
    }

    /** Compact step & evidence tally line shown on the Approval and Settled cards. */
    fun compactReceiptSummary(candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val steps = candidate.currentSteps
        val shells = steps.filter { it.isShell }
        val agents = steps.filter { it.isAgentCheck }
        val screenshotCount = agents.sumOf { it.evidenceFileIds.size }
        val skipped = candidate.plan?.explicitlySkipped.orEmpty()
        return buildList {
            if (candidate.fastCarried) add(LandingCandidateWords(l10n).fastCarriedOnto(candidate.targetBranch))
            if (shells.isNotEmpty()) {
                val mark = if (shells.all { it.isPassed }) "✓ " else ""
                add(mark + l10n.t(Projects.landingCardShellCount, mapOf("count" to shells.size.toString())))
            }
            if (agents.isNotEmpty()) {
                val mark = if (agents.all { it.isPassed }) "✓ " else ""
                add(mark + if (screenshotCount > 0) {
                    l10n.t(Projects.landingCardAgentCountScreenshots, mapOf("agents" to agents.size.toString(), "count" to screenshotCount))
                } else l10n.t(Projects.landingCardAgentCount, mapOf("count" to agents.size.toString())))
            }
            if (skipped.isNotEmpty()) {
                add(l10n.t(Projects.landingCardSkippedChecks,
                    mapOf("checks" to skipped.joinToString(l10n.t(Sessions.ownerRequestListSeparator)) { it.checkName })))
            } else if (candidate.gateVerdict == "PASS") {
                add(l10n.t(Projects.landingCardPolicySigned, mapOf("verdict" to "PASS")))
            }
        }.joinToString(" · ")
    }

    /** Format elapsed duration between two ISO timestamps (or start -> now), e.g. `34s`, `2m 14s`. */
    fun durationLabel(startedAt: String?, finishedAt: String?, now: Instant = Instant.now(), l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        val start = startedAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
        val end = finishedAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: now
        val secs = Duration.between(start, end).seconds.coerceAtLeast(0)
        return when {
            secs < 60 -> l10n.t(Sessions.ownerRequestSpanSeconds, mapOf("count" to secs.toString()))
            secs < 3_600 -> l10n.t(Sessions.transcriptSpanMinutesSeconds, mapOf("minutes" to (secs / 60).toString(), "seconds" to (secs % 60).toString()))
            else -> l10n.t(Sessions.ownerRequestSpanHoursMinutes, mapOf("hours" to (secs / 3_600).toString(), "minutes" to ((secs % 3_600) / 60).toString()))
        }
    }

    private fun JsonObject.str(key: String): String? =
        (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotEmpty() }
}

/**
 * Live candidate lookup + Smart Catch-Up lineage + owner actions provided by `SessionReader` to `InlineLandingCardView`.
 */
internal data class LandingCandidateHost(
    val candidates: Map<String, ProjectLandingCandidate> = emptyMap(),
    val lineageByAncestor: Map<String, ProjectLandingCandidate> = emptyMap(),
    val activeCandidate: ProjectLandingCandidate? = null,
    val declinedHere: ProjectLandingCandidate? = null,
    val projectId: String? = null,
    val onApprove: (suspend (ProjectLandingCandidate) -> String?)? = null,
    val onDecline: (suspend (ProjectLandingCandidate, LandingDeclineKind, String) -> String?)? = null,
    /** E2's "It's safe · let agents continue" (`POST /projects/:id/landings/:candidateId/clear-injection`). */
    val onClearInjection: (suspend (ProjectLandingCandidate) -> String?)? = null,
    val review: LandingReviewContext = LandingReviewContext(),
    val onCancel: (suspend (ProjectLandingCandidate) -> String?)? = null,
    val onOpenSession: (String) -> Unit = {},
    /** Whether the project has a coordinator (`coordinatorSessionId`), for a check left without a result. */
    val hasCoordinator: Boolean = false,
    val loadEvidence: (suspend (String) -> LandingEvidencePicture?)? = null,
    val readLog: LandingLogReader? = null,
) {
    /** Look up [candidateId], following Smart Catch-Up lineage to its active/latest descendant when superseded. */
    fun find(candidateId: String): ProjectLandingCandidate? =
        InlineLandingCalls.resolveLineage(candidateId, candidates.values, lineageByAncestor)

    /** Unanchored live candidate for the Coordinator chat tail slot above the composer (null if claimed or settled). */
    fun unanchoredLiveCandidate(events: List<RunEvent>): ProjectLandingCandidate? =
        InlineLandingCalls.unanchoredLiveCandidate(activeCandidate ?: declinedHere, events, candidates.values, lineageByAncestor,
            keepDeclined = true)
}

internal data class LandingReviewContext(
    val project: JsonObject? = null,
    val openItems: JsonObject? = null,
    val onAnswer: (suspend (String, Int) -> String?)? = null,
    val replacementSession: (suspend (String) -> String?)? = null,
    val revealReplacement: ((String) -> Unit)? = null,
)

internal val LocalLandingCandidates = compositionLocalOf { LandingCandidateHost() }
