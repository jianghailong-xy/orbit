package io.orbitd.android.core.landing

import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/**
 * Agent-First Landing DTOs, constants, and English UI copy (docs/design/agent-first-landing.md
 * §6, §7, §10.1–10.3, §11.1–11.4). Locked byte-for-byte against Web (`landingPolicy.ts`) and
 * OrbitKit (`LandingPolicyCopy.swift`) by `LandingSessionCopyParityTest`.
 */

object LandingAuthorities {
    const val AUTOMATIC = "AUTOMATIC"
    const val ASK_OWNER = "ASK_OWNER"
}

object LandingCandidateStates {
    const val PREPARING = "PREPARING"
    const val PLANNING = "PLANNING"
    const val VERIFYING = "VERIFYING"
    const val JUDGING = "JUDGING"
    const val AWAITING_OWNER = "AWAITING_OWNER"
    const val QUEUED_TO_LAND = "QUEUED_TO_LAND"
    const val LANDING = "LANDING"
    const val PULL_REQUEST = "PULL_REQUEST"
    const val LANDED = "LANDED"
    const val CONFLICT = "CONFLICT"
    const val FAILED = "FAILED"
    const val DECLINED = "DECLINED"
    const val CANCELLED = "CANCELLED"
    const val SUPERSEDED = "SUPERSEDED"

    val terminal = setOf(LANDED, CONFLICT, FAILED, DECLINED, CANCELLED, SUPERSEDED)
    val inFlight = setOf(PREPARING, PLANNING, VERIFYING, JUDGING, QUEUED_TO_LAND, LANDING, PULL_REQUEST)
    val live = inFlight + AWAITING_OWNER
}

/** Who works a candidate's `AWAITING_OWNER` review first (`reviewHolder`); null in every other state. */
object LandingReviewHolders {
    const val COORDINATOR = "COORDINATOR"
    const val OWNER = "OWNER"
}

object LandingPlanStepKinds {
    const val SHELL = "SHELL"
    const val AGENT_CHECK = "AGENT_CHECK"
}

object LandingPlanStepStatuses {
    const val PENDING = "PENDING"
    const val RUNNING = "RUNNING"
    const val PASSED = "PASSED"
    const val FAILED = "FAILED"
    const val INCONCLUSIVE = "INCONCLUSIVE"
    const val NEEDS_OWNER = "NEEDS_OWNER"
    const val REUSED = "REUSED"
    const val FAST_CARRIED = "FAST_CARRIED"
    const val SKIPPED_UPSTREAM_FAIL = "SKIPPED_UPSTREAM_FAIL"
    const val CANCELLED = "CANCELLED"
    /** Fails the same way on main (the baseline view matched): does not count against the change. */
    const val PREEXISTING = "PREEXISTING"
    /** Replaced or dropped by a reviewer amendment: history only, never counted. */
    const val AMENDED = "AMENDED"
}

/** `ProjectLandingCandidateDto.verification`: whether the plan's current checks are done (missing from an older server). */
object LandingVerification {
    const val IN_PROGRESS = "IN_PROGRESS"
    const val COMPLETE = "COMPLETE"
    const val INCOMPLETE = "INCOMPLETE"
}

/** Optional non-negotiable floor check on a project's landing policy (D1). */
@Serializable
data class HardGuardrailSpec(
    val kind: String,
    val name: String? = null,
    val command: String? = null,
    val cwd: String? = null,
    val expectedExitCode: Int? = null,
) {
    val isRequireGithubPr: Boolean get() = kind == KIND_REQUIRE_GITHUB_PR
    val isShell: Boolean get() = kind == KIND_SHELL

    fun toJson(): JsonObject = buildJsonObject {
        put("kind", kind)
        if (isShell) {
            name?.let { put("name", it) }
            command?.let { put("command", it) }
            cwd?.takeIf { it.isNotBlank() }?.let { put("cwd", it) }
            expectedExitCode?.let { put("expectedExitCode", it) }
        }
    }

    companion object {
        const val KIND_SHELL = "SHELL"
        const val KIND_REQUIRE_GITHUB_PR = "REQUIRE_GITHUB_PR"

        fun shell(name: String, command: String, cwd: String? = null, expectedExitCode: Int? = null) =
            HardGuardrailSpec(KIND_SHELL, name.trim(), command.trim(), cwd?.trim()?.ifEmpty { null }, expectedExitCode)

        fun requireGithubPr() = HardGuardrailSpec(KIND_REQUIRE_GITHUB_PR)
    }
}

/** Policy proposal carried inside `project_request_start` and `POST /projects/:id/start` (§10.3). */
@Serializable
data class ProjectLandingPolicyInput(
    val upstreamRef: String? = null,
    val authority: String? = null,
    val policyText: String,
    val hardGuardrails: List<HardGuardrailSpec>? = null,
) {
    fun toJson(): JsonObject = buildJsonObject {
        upstreamRef?.takeIf { it.isNotBlank() }?.let { put("upstreamRef", it) }
        authority?.takeIf { it.isNotBlank() }?.let { put("authority", it) }
        put("policyText", policyText.trim())
        hardGuardrails?.let { list ->
            put("hardGuardrails", buildJsonArray { list.forEach { add(it.toJson()) } })
        }
    }
}

/** Body of `PATCH /projects/:id/landing-policy` (owner-interactive only, §9.3, §10.3). */
@Serializable
data class UpdateProjectLandingPolicyBody(
    val upstreamRef: String? = null,
    val authority: String? = null,
    val policyText: String? = null,
    val hardGuardrails: List<HardGuardrailSpec>? = null,
) {
    fun toJson(): JsonObject = buildJsonObject {
        upstreamRef?.let { put("upstreamRef", it) }
        authority?.let { put("authority", it) }
        policyText?.let { put("policyText", it) }
        hardGuardrails?.let { list ->
            put("hardGuardrails", buildJsonArray { list.forEach { add(it.toJson()) } })
        }
    }
}

/** Owner-confirmed landing ruler for a project (`GET` / `PATCH /projects/:id/landing-policy`). */
@Serializable
data class ProjectLandingPolicy(
    val id: String? = null,
    val projectId: String = "",
    val upstreamRef: String = "refs/heads/main",
    val pendingUpstreamRef: String? = null,
    val authority: String = LandingAuthorities.ASK_OWNER,
    val policyText: String = "",
    val hardGuardrails: List<HardGuardrailSpec> = emptyList(),
    val legacyMergeCheckGuardrail: HardGuardrailSpec? = null,
    val policyRevision: Int = 0,
    val confirmedAt: String? = null,
    val confirmedByUserId: String? = null,
    val updatedAt: String? = null,
) {
    val targetBranch: String get() = upstreamRef.removePrefix("refs/heads/").ifEmpty { "main" }
    val isAutomatic: Boolean get() = authority == LandingAuthorities.AUTOMATIC
    val isConfirmed: Boolean get() = !confirmedAt.isNullOrBlank()
    val hasRequireGithubPr: Boolean get() = hardGuardrails.any { it.isRequireGithubPr }
    val shellGuardrails: List<HardGuardrailSpec> get() = hardGuardrails.filter { it.isShell }
    val effectiveGuardrailCount: Int get() = hardGuardrails.size + (if (legacyMergeCheckGuardrail != null) 1 else 0)
}

/** Where a sandboxed SHELL step runs (§6.4.1): no image means the default image, no cpu the default size. */
@Serializable
data class ShellStepSandboxSpec(
    val image: String? = null,
    val cpu: Double? = null,
)

/** Specification of one step inside `ProjectLandingPlanStep.spec` (§6.4). */
@Serializable
data class InspectionStepSpec(
    val kind: String = LandingPlanStepKinds.SHELL,
    val id: String = "",
    val name: String = "",
    val command: String? = null,
    val cwd: String? = null,
    val expectedExitCode: Int? = null,
    val mode: String? = null,
    val instructions: String? = null,
    val focusPaths: List<String> = emptyList(),
    val expectedEvidence: String? = null,
    val why: String = "",
    val fromHardGuardrail: Boolean = false,
    /** Present when the step runs in its own Orbit sandbox rather than on the runner host. */
    val sandbox: ShellStepSandboxSpec? = null,
)

@Serializable
data class WikiSourceUsed(
    val wikiId: String = "",
    val title: String = "",
    val verified: Boolean = false,
)

@Serializable
data class ExplicitlySkippedCheck(
    val checkName: String = "",
    val reason: String = "",
)

/** How a failing SHELL step compared in the baseline view (main's files, candidate HEAD): `SAME` made it PREEXISTING. */
@Serializable
data class LandingStepBaseline(
    /** `RUNNING` while main is being checked, else the server's baseline outcome. */
    val outcome: String = "",
    /** The candidate's base commit, shortened to 7 characters. */
    val baseSha7: String = "",
    val exitCode: Int? = null,
    /** The problem lines both runs share. */
    val summary: String? = null,
)

/** One persisted plan step and its immutable verification receipt (`project_landing_plan_step`). */
@Serializable
data class ProjectLandingPlanStep(
    val id: String = "",
    val planId: String = "",
    val candidateId: String = "",
    val stageIndex: Int = 0,
    val kind: String = LandingPlanStepKinds.SHELL,
    val name: String = "",
    val why: String = "",
    val spec: InspectionStepSpec? = null,
    val fromHardGuardrail: Boolean = false,
    val status: String = LandingPlanStepStatuses.PENDING,
    val integrationJobId: String? = null,
    val verifierSessionId: String? = null,
    val verifierRetryCount: Int = 0,
    val reusedStepId: String? = null,
    val originalReceiptBaseSha: String? = null,
    val exitCode: Int? = null,
    val summary: String? = null,
    val evidenceFileIds: List<String> = emptyList(),
    val outputMovedAt: String? = null,
    val quiet: Boolean? = null,
    val quietSeconds: Int? = null,
    val startedAt: String? = null,
    val finishedAt: String? = null,
    /** Null until a failing run reports a comparison, and from an older server. */
    val baseline: LandingStepBaseline? = null,
    val planRevision: Int? = null,
    /** On an AMENDED step: the step that replaced it, or null when the amendment dropped it. */
    val amendedByStepId: String? = null,
) {
    val isShell: Boolean get() = kind == LandingPlanStepKinds.SHELL
    val isAgentCheck: Boolean get() = kind == LandingPlanStepKinds.AGENT_CHECK
    val isPassed: Boolean get() = status == LandingPlanStepStatuses.PASSED ||
        status == LandingPlanStepStatuses.REUSED || status == LandingPlanStepStatuses.FAST_CARRIED
    val isFastCarried: Boolean get() = status == LandingPlanStepStatuses.FAST_CARRIED
    val isFailed: Boolean get() = status == LandingPlanStepStatuses.FAILED || status == LandingPlanStepStatuses.INCONCLUSIVE
    val isRunning: Boolean get() = status == LandingPlanStepStatuses.RUNNING
    val isPreexisting: Boolean get() = status == LandingPlanStepStatuses.PREEXISTING
    val isAmended: Boolean get() = status == LandingPlanStepStatuses.AMENDED
    /** A step that never ran (web `stepNeverRan`): skipped behind a red, still pending, or cancelled. */
    val neverRan: Boolean get() = status == LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL ||
        status == LandingPlanStepStatuses.PENDING || status == LandingPlanStepStatuses.CANCELLED
    val isQuiet: Boolean get() = quiet == true
    /** A rule that needs a person's judgment (web `stepNeedsDecision`): NEEDS_OWNER or INCONCLUSIVE, never a failure. */
    val needsDecision: Boolean get() = status == LandingPlanStepStatuses.NEEDS_OWNER || status == LandingPlanStepStatuses.INCONCLUSIVE
    /**
     * An agent check the verifier left without a result (web `stepLeftWithoutResult`): it reported NEEDS_OWNER (it could not run
     * the step — a tool it lacks, a machine it cannot reach) or settled INCONCLUSIVE. The server records no separate status for it.
     */
    val isLeftWithoutResult: Boolean get() = isAgentCheck && needsDecision
}

/** One step a reviewer amendment replaced (`byStepId`), or dropped (null). */
@Serializable
data class LandingPlanReplacedStep(
    val stepId: String = "",
    val byStepId: String? = null,
    val why: String = "",
)

/** One reviewer amendment of a landing plan (`policy_gate_amend_plan`). */
@Serializable
data class LandingPlanAmendment(
    val round: Int = 0,
    val reason: String = "",
    val replaced: List<LandingPlanReplacedStep> = emptyList(),
    val added: List<String> = emptyList(),
    val at: String = "",
)

/** Persisted InspectionPlan row (`project_landing_plan`) with its steps. */
@Serializable
data class ProjectLandingPlan(
    val id: String = "",
    val candidateId: String = "",
    val candidateCommitSha: String = "",
    val candidateTreeSha: String = "",
    val riskLevel: String = "LOW",
    val rationale: String = "",
    val staticDiffFindings: List<String> = emptyList(),
    val wikiSourcesUsed: List<WikiSourceUsed> = emptyList(),
    val explicitlySkipped: List<ExplicitlySkippedCheck> = emptyList(),
    val requiresOwnerNote: String? = null,
    val revision: Int? = null,
    val amendments: List<LandingPlanAmendment> = emptyList(),
    val createdAt: String = "",
    val steps: List<ProjectLandingPlanStep> = emptyList(),
) {
    val isHighRisk: Boolean get() = riskLevel == "HIGH"
    val verifiedWikiSources: List<WikiSourceUsed> get() = wikiSourcesUsed.filter { it.verified }
}

@Serializable
data class LandingCandidateSourceCommit(
    val taskId: String? = null,
    val sha: String = "",
    val ref: String? = null,
)

/** `ProjectLandingCandidateDto.ownerActions`: what the owner may do on an `AWAITING_OWNER` candidate. */
@Serializable
data class LandingCandidateOwnerActions(
    val merge: Boolean = true,
    val decline: Boolean = true,
    val clearInjection: Boolean = false,
)

/** Persisted landing candidate row (`project_landing_candidate`, §10.1). */
@Serializable
data class ProjectLandingCandidate(
    val id: String = "",
    val projectId: String = "",
    val codebaseId: String = "",
    val landingId: String = "",
    val landingSessionId: String? = null,
    val serialKey: String = "",
    val policyRevision: Int = 0,
    val upstreamRef: String = "refs/heads/main",
    val sourceTaskIds: List<String> = emptyList(),
    val sourceCommits: List<LandingCandidateSourceCommit> = emptyList(),
    val baseSha: String? = null,
    val candidateCommitSha: String? = null,
    val candidateTreeSha: String? = null,
    val candidateRef: String? = null,
    val state: String = LandingCandidateStates.PREPARING,
    val failureCode: String? = null,
    val catchUpFromId: String? = null,
    val catchUpAttempt: Int = 0,
    val policySessionId: String? = null,
    val policyRetryCount: Int = 0,
    val gateVerdict: String? = null,
    val gateSummary: String? = null,
    /** Who works an `AWAITING_OWNER` review first ([LandingReviewHolders]); null in every other state and from an older server. */
    val reviewHolder: String? = null,
    val needsOwnerReason: String? = null,
    val declineReason: String? = null,
    val declineReasonKind: String? = null,
    val replacedByCandidateId: String? = null,
    val pullRequestId: String? = null,
    val pullRequest: JsonObject? = null,
    val landedSha: String? = null,
    val quiet: Boolean? = null,
    val quietSeconds: Int? = null,
    val createdAt: String = "",
    val settledAt: String? = null,
    val plan: ProjectLandingPlan? = null,
    /** The owner's actions on an `AWAITING_OWNER` candidate; null in other states and from an older server. */
    val ownerActions: LandingCandidateOwnerActions? = null,
    /** [LandingVerification]: whether the plan's current checks are done; null from an older server. */
    val verification: String? = null,
    /** What changes for the owner once this lands, written by the reviewer for them; null when none. */
    val ownerBrief: String? = null,
    val planAmendCount: Int? = null,
    /** True while an owner approval waits for the serial line to free. */
    val approvalQueued: Boolean = false,
    val queuedToLandAt: String? = null,
    val queuePosition: Int? = null,
    val queueLength: Int? = null,
    val queuedBy: String? = null,
    val fastCarried: Boolean = false,
    val fastCarryFromBaseSha: String? = null,
    val candidatePatchDigest: String? = null,
    val approvalCarried: Boolean = false,
) {
    /**
     * Merge is drawn unless the server says the merge door would refuse it (choice 9A); missing reads as allowed. An approval already
     * queued behind the landing ahead is not pressed twice.
     */
    val ownerMayMerge: Boolean get() = (ownerActions?.merge ?: true) && !approvalQueued
    val ownerMayDecline: Boolean get() = ownerActions?.decline ?: true
    /** E2: "It's safe · let agents continue" on a flagged prompt injection whose checks did not all finish. */
    val ownerMayClearInjection: Boolean get() = ownerActions?.clearInjection == true
    /** "What changes for you": the reviewer's brief for the owner, falling back to the plan's owner note. */
    val ownerBriefText: String?
        get() = ownerBrief?.trim()?.takeIf { it.isNotEmpty() } ?: plan?.requiresOwnerNote?.trim()?.takeIf { it.isNotEmpty() }
    /** Frame F: agents are fixing a check before this can land (`FAILED` with `VERIFICATION_INCOMPLETE`). */
    val isAgentsFixing: Boolean get() = state == LandingCandidateStates.FAILED && failureCode == "VERIFICATION_INCOMPLETE"
    /** A landing a newer one took over: "This landing moved on". */
    val isMovedOn: Boolean get() = state == LandingCandidateStates.SUPERSEDED
    /** The plan's current steps: an AMENDED step was replaced by the reviewer and is history only. */
    val currentSteps: List<ProjectLandingPlanStep> get() = plan?.steps.orEmpty().filter { !it.isAmended }
    /** The steps the reviewer replaced, each with the name of the step that replaced it (null when the amendment dropped it). */
    val amendedSteps: List<Pair<ProjectLandingPlanStep, String?>>
        get() {
            val all = plan?.steps.orEmpty()
            val byAmendment = plan?.amendments.orEmpty().flatMap { it.replaced }.associate { it.stepId to it.byStepId }
            return all.filter { it.isAmended }.map { step ->
                val by = step.amendedByStepId ?: byAmendment[step.id]
                step to by?.let { id -> all.firstOrNull { it.id == id }?.name }
            }
        }
    val targetBranch: String get() = upstreamRef.removePrefix("refs/heads/").ifEmpty { "main" }
    val isTerminal: Boolean get() = state in LandingCandidateStates.terminal
    val isAwaitingOwner: Boolean get() = state == LandingCandidateStates.AWAITING_OWNER
    val isQueuedToLand: Boolean get() = state == LandingCandidateStates.QUEUED_TO_LAND
    val isWaitingForOwnerApproval: Boolean get() = isAwaitingOwner && reviewHolder != LandingReviewHolders.COORDINATOR
    /** Whether the conversation's capsule counts it and a press scrolls to its card, as an approval's does (OrbitKit
     * `OwnerReviewLanding.waitsOnOwner`): waiting for the owner with a button to press — not once their approval is queued. */
    val waitsOnOwner: Boolean
        get() = isWaitingForOwnerApproval && !approvalQueued && (ownerMayDecline || ownerMayClearInjection || ownerMayMerge)
    val isLanded: Boolean get() = state == LandingCandidateStates.LANDED
    val isFailed: Boolean get() = state == LandingCandidateStates.FAILED || state == LandingCandidateStates.CONFLICT
    val isQuiet: Boolean get() = quiet == true
    val isCatchUp: Boolean get() = catchUpAttempt > 0 || !catchUpFromId.isNullOrBlank()
    val shortTreeSha: String? get() = candidateTreeSha?.take(7)?.takeIf { it.isNotEmpty() }
    val shortBaseSha: String? get() = baseSha?.take(7)?.takeIf { it.isNotEmpty() }
    val shortLandedSha: String? get() = landedSha?.take(7)?.takeIf { it.isNotEmpty() }
    val taskCount: Int get() = sourceTaskIds.size.takeIf { it > 0 } ?: sourceCommits.size

    companion object {
        fun decode(obj: JsonObject?): ProjectLandingCandidate? = obj?.let {
            runCatching { Wire.json.decodeFromJsonElement(serializer(), it) }.getOrNull()
        }
    }
}

/**
 * A check the verifier left without a result, read by who holds it (web `noResultLine`, board
 * docs/mocks/landing-card-needs-owner-native step 1), and the evidence a candidate's card draws.
 */
object LandingNoResult {
    /**
     * The one line such a check reads in place of its note, or null when it keeps the full note and "Needs a decision": while the
     * candidate verifies in a project with a coordinator, "No result from the verifier yet"; once the coordinator holds the review,
     * that the coordinator is handling it. The owner holding it, or a project with no coordinator, gets null.
     */
    fun line(candidate: ProjectLandingCandidate, step: ProjectLandingPlanStep, hasCoordinator: Boolean): String? {
        if (candidate.isTerminal || !step.isLeftWithoutResult) return null
        if (candidate.isAwaitingOwner) {
            return if (candidate.reviewHolder == LandingReviewHolders.COORDINATOR) LandingCandidateCopy.noResultCoordinatorHandles else null
        }
        return if (hasCoordinator) LandingCandidateCopy.noResultYet else null
    }

    /**
     * The evidence tiles of a candidate's steps: one per step and text, so entries of one step that carry the same text draw once.
     * A step left to the coordinator ([line] not null) draws none: its verifier note is not evidence for the owner.
     */
    fun evidence(candidate: ProjectLandingCandidate, hasCoordinator: Boolean): List<LandingEvidenceTile> =
        candidate.plan?.steps.orEmpty().mapNotNull { step ->
            if (step.evidenceFileIds.isEmpty() || line(candidate, step, hasCoordinator) != null) return@mapNotNull null
            val failed = step.status == LandingPlanStepStatuses.FAILED || step.status == LandingPlanStepStatuses.INCONCLUSIVE
            val caption = step.summary?.takeIf { it.isNotBlank() }
                ?: if (failed) LandingCandidateCopy.evidenceFailingElement else LandingCandidateCopy.evidenceVerified
            LandingEvidenceTile(step.id, step.evidenceFileIds.filter { it.isNotBlank() }.distinct(), caption, failed)
        }.filter { it.fileIds.isNotEmpty() }

    /** A tile's name: its first picture's stored name, and "+N" for the others behind it (web `EvidenceThumbnailStrip`). */
    fun tileLabel(names: List<String>): String? = when {
        names.isEmpty() -> null
        names.size == 1 -> names[0].trim().ifEmpty { null }
        else -> "${names[0].trim().ifEmpty { LandingCandidateCopy.screenshot }} +${names.size - 1}"
    }
}

/** One evidence tile: every file of one step whose entries carry this same text. Drawn only once one of them is a stored image. */
data class LandingEvidenceTile(val stepId: String, val fileIds: List<String>, val caption: String, val failed: Boolean)

/** Response of `GET /projects/:id/landings` (§10.3, Phase 1 read-model parity). */
@Serializable
data class ProjectLandingsResponse(
    val projectId: String = "",
    val landingPolicy: ProjectLandingPolicy? = null,
    val candidates: List<ProjectLandingCandidate> = emptyList(),
    val latestInLineage: ProjectLandingCandidate? = null,
) {
    /** The active (non-terminal) candidate, if one exists in [candidates]. */
    val activeCandidate: ProjectLandingCandidate?
        get() = candidates.firstOrNull { !it.isTerminal }

    /** Resolved candidate when querying by `candidateId`, preferring Smart Catch-Up [latestInLineage]. */
    val resolvedCandidate: ProjectLandingCandidate?
        get() = latestInLineage ?: candidates.firstOrNull()
}

/** Step progress rollup carried on [ProjectListActiveCandidate]. */
@Serializable
data class ActiveCandidateStepProgress(
    val completed: Int = 0,
    val total: Int = 0,
)

/** Compact live-candidate summary carried on `ProjectListIntegration` and `ProjectIntegrationView`. */
@Serializable
data class ProjectListActiveCandidate(
    val candidateId: String = "",
    val state: String = LandingCandidateStates.PREPARING,
    val upstreamRef: String = "main",
    val taskCount: Int = 0,
    val startedAt: String = "",
    val stepProgress: ActiveCandidateStepProgress? = null,
    val quiet: Boolean = false,
    val quietSeconds: Int? = null,
    val queuePosition: Int? = null,
    val queueLength: Int? = null,
    val queuedBy: String? = null,
    val fastCarried: Boolean = false,
) {
    val targetBranch: String get() = upstreamRef.removePrefix("refs/heads/").ifEmpty { "main" }
    val isAwaitingOwner: Boolean get() = state == LandingCandidateStates.AWAITING_OWNER
    val isTerminal: Boolean get() = state in LandingCandidateStates.terminal
    val isMoving: Boolean get() = state in LandingCandidateStates.inFlight
    val isLive: Boolean get() = state in LandingCandidateStates.live

    companion object {
        fun decode(obj: JsonObject?): ProjectListActiveCandidate? = obj?.let {
            runCatching { Wire.json.decodeFromJsonElement(serializer(), it) }.getOrNull()
        }

        /** Decode `integration.activeCandidate` from a `ProjectListIntegration` or `ProjectIntegrationView` JSON object. */
        fun fromIntegration(integration: JsonObject?): ProjectListActiveCandidate? =
            decode(integration?.get("activeCandidate") as? JsonObject)?.takeIf { it.candidateId.isNotEmpty() }
    }
}

/** Response of `landing_submit_candidate` (§10.3, Phase 1 `projectId` parity). */
@Serializable
data class SubmitLandingCandidateResponse(
    val projectId: String? = null,
    val candidateId: String = "",
    val landingId: String? = null,
    val landingSessionId: String? = null,
    val prepareJobId: String? = null,
    val candidateRef: String? = null,
    val upstreamRef: String = "refs/heads/main",
    val policyRevision: Int = 0,
    val state: String = LandingCandidateStates.PREPARING,
    val sourceTaskIds: List<String> = emptyList(),
    val sourceCommits: List<LandingCandidateSourceCommit> = emptyList(),
    val note: String? = null,
) {
    companion object {
        fun decode(raw: String?): SubmitLandingCandidateResponse? = raw?.trim()?.takeIf { it.startsWith("{") }?.let { text ->
            runCatching { Wire.json.decodeFromString(serializer(), text) }.getOrNull()
        }
    }
}

/** Readers for Phase 1 Agent-First Landing fields on `ProjectOpenItemsView` and `ProjectOpenItemRow`. */
object ProjectOpenItemLandings {
    /** Full DTO of the project's live `AWAITING_OWNER` landing candidate from `openItems.awaitingLandingCandidate`. */
    fun awaitingLandingCandidate(openItems: JsonObject?): ProjectLandingCandidate? =
        ProjectLandingCandidate.decode(openItems?.get("awaitingLandingCandidate") as? JsonObject)
            ?.takeIf { it.id.isNotEmpty() && !it.isTerminal }

    /** `landingCandidateId` on a synthesized `PROMOTION_APPROVAL` open-item row, or null for legacy rows. */
    fun landingCandidateId(row: JsonObject?): String? =
        (row?.get("landingCandidateId") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotEmpty() }
}

/** Parsed payload of a `LANDING_POLICY_CHANGE` owner request (`ownerRequestLandingPolicy.ts`). */
data class LandingPolicyChangeFacts(
    val projectId: String,
    val basePolicyRevision: Int,
    val previousPolicyText: String,
    val proposedPolicyText: String,
    val proposedAuthority: String?,
    val proposedHardGuardrails: List<HardGuardrailSpec>?,
    val reason: String,
) {
    companion object {
        const val KIND = "LANDING_POLICY_CHANGE"
        const val STALE_CODE = "LANDING_POLICY_CHANGE_STALE"

        fun of(request: OwnerRequest): LandingPolicyChangeFacts? {
            if (request.kind != KIND) return null
            val payload = request.payload as? JsonObject ?: return null
            fun str(key: String) = (payload[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val projectId = str("projectId") ?: request.projectId ?: return null
            val proposedText = str("proposedPolicyText") ?: return null
            val guardrails = (payload["proposedHardGuardrails"] as? JsonArray)?.mapNotNull { el ->
                runCatching { Wire.json.decodeFromJsonElement(HardGuardrailSpec.serializer(), el) }.getOrNull()
            }
            return LandingPolicyChangeFacts(
                projectId = projectId,
                basePolicyRevision = (payload["basePolicyRevision"] as? JsonPrimitive)?.intOrNull ?: 0,
                previousPolicyText = str("previousPolicyText").orEmpty(),
                proposedPolicyText = proposedText,
                proposedAuthority = str("proposedAuthority"),
                proposedHardGuardrails = guardrails,
                reason = str("reason") ?: request.why,
            )
        }
    }
}

/** English copy for Project Settings → LANDING, Start Card landing policy, and LANDING_POLICY_CHANGE (§11.1–11.2). */
object LandingPolicyCopy {
    // Settings -> LANDING
    const val sectionTitle = "LANDING"
    const val targetLabel = "Target"
    const val transportDirectPrFallback = "Direct push · PR fallback"
    const val transportGithubPr = "GitHub PR"
    const val transportPushAsMe = "Push as me"
    const val topologyHint = "Staging topology is fluid — the coordinator may batch tasks, use a staging branch, or land directly."

    fun intoTarget(branch: String) = "Into $branch"
    const val automatic = "Automatic"
    const val askMe = "Ask me"
    const val automaticHint = "Merges automatically once an independent Policy Agent verifies the candidate tree against your policy below."
    const val askMeHint = "Waits for your approval once an independent Policy Agent verifies the candidate tree against your policy below."

    const val landingPolicyLabel = "Landing policy"
    const val yourPolicyBadge = "Your policy"
    const val confirmedAtStart = "Confirmed at start"
    const val confirmed = "Confirmed"
    const val notConfirmedYet = "Not confirmed yet"
    const val editPolicy = "Edit policy"
    const val doneEditing = "Done"
    const val savePolicy = "Save policy"
    const val cancel = "Cancel"
    const val policyPlaceholder = "Describe verification expectations, staging cadence, and high-risk paths…"
    const val policyEmpty = "No landing policy written yet. Add rules so the independent Policy Agent knows what to verify before landing."
    const val policyWikiHint = "Repo testing commands & known pitfalls are read from verified Repo Wiki. The coordinator cannot edit this policy without your confirmation."
    const val notSaved = "Landing policy was not saved"

    // Hard guardrails (D1)
    const val hardGuardrailsLabel = "Hard guardrails"
    const val hardGuardrailsSub = "Optional floor (e.g. GitHub PR checks or mandatory command)"
    const val none = "None"
    const val requireGithubPrLabel = "Require GitHub PR checks"
    const val requireGithubPrHint = "Always open a GitHub pull request instead of pushing directly."
    const val addShellGuardrail = "Add mandatory command"
    const val guardrailNameLabel = "Check name"
    const val guardrailNamePlaceholder = "Guardrail name (e.g. Migration dry-run)"
    const val guardrailCommandLabel = "Shell command"
    const val guardrailCommandPlaceholder = "Command (e.g. npm run test:migrations)"
    const val removeGuardrail = "Remove"
    const val legacyGuardrailBadge = "Legacy merge check"
    const val legacyGuardrailNote = "Legacy merge check guardrail is active until you seal a landing policy."
    const val saveGuardrails = "Save guardrails"
    fun guardrailSummary(count: Int, hasLegacy: Boolean): String = when {
        count == 0 -> none
        hasLegacy && count == 1 -> "1 legacy"
        count == 1 -> "1 guardrail"
        else -> "$count guardrails"
    }

    // Start Card (§11.2, docs/design/start-card-system.md §5)
    const val startComesToYou = "Policy edits, coordinator stalls, and anything the Policy Agent flags as needing human judgment."
    const val startLandsInto = "Lands into"
    const val startAutomaticWhenPolicyPasses = "Automatic when policy passes"
    const val startAskMeBeforeMerging = "Ask me before merging"
    const val startPolicyProposed = "Proposed"
    const val startPolicyCustom = "Custom"
    const val startPolicyEditorHint = "Proposed by coordinator for this project’s scope. Press Start to seal it as the immutable landing ruler."
    const val startPolicyPlaceholder = "Describe verification rules and staging cadence for this project…"
    const val startSealsLandingPolicy = "& landing policy"
    fun groundedInWikiGuides(count: Int) = "Grounded in $count verified Repo Wiki ${if (count == 1) "guide" else "guides"}"
    fun startFooterCriteriaAndPolicy(criteriaCount: Int): String =
        if (criteriaCount == 1) "confirms this criterion & landing policy"
        else "confirms these $criteriaCount criteria & landing policy"

    // LANDING_POLICY_CHANGE owner request card
    const val changeTag = "LANDING POLICY"
    const val changePrimary = "Confirm policy update"
    const val changeDecline = "Decline"
    const val changeKeep = "Keep it"
    const val changeChat = "Chat about this"
    const val changeDeclinePlaceholder = "Why? The coordinator reads this."
    const val changeProposedLabel = "Proposed policy"
    const val changeViewChanges = "Changes"
    const val changeViewProposed = "Proposed"
    const val changeViewPrevious = "Previous"
    const val changeTextUnchanged = "Policy text unchanged"
    const val changeReasonLead = "Coordinator says"
    const val changeAuthorityLabel = "Proposed merge setting for main"
    const val changeGuardrailsLabel = "Hard guardrails"
    const val changeNoPreviousPolicy = "No policy sealed yet."
    const val changeFoot = "Only you can edit a project’s sealed landing policy. Confirming bumps the policy revision and applies to future candidates."
    const val changeAppliedOutcome = "Landing policy updated"
    const val changeDeclinedOutcome = "Declined landing policy change"
    const val changeStaleNote = "The landing policy changed since this proposal was filed."
    const val changeNone = "None"
    const val changeShowMore = "Show more"
    const val changeShowLess = "Show less"
    fun authorityLabel(authority: String) = if (authority == LandingAuthorities.AUTOMATIC) automatic else askMe

    /** Lines a folded policy text and a folded reason keep. */
    const val foldedPolicyLines = 6
    const val foldedReasonLines = 4

    /**
     * Whether the card folds a whole policy text (Proposed / Previous) under Show more, so its buttons stay near
     * its title on a phone. Decided from the text, the same thresholds as web and Mac/iOS. The Changes view never
     * folds: its marked stretch is what the owner approves (docs/mocks/landing-policy-diff).
     */
    fun policyTextFolds(text: String): Boolean = folds(text, foldedPolicyLines, 320)
    fun reasonFolds(text: String): Boolean = folds(text, foldedReasonLines, 240)
    private fun folds(text: String, lines: Int, characters: Int) =
        text.length > characters || text.split('\n').size > lines
}

/** Web OWNER_REVIEW_LANDING_COPY, shared by the Android review and decline states. */
object LandingOwnerReviewCopy {
    const val coordinatorSorting = "Coordinator is sorting out one check"
    const val coordinatorHandling = "Coordinator handling"
    const val whyItStopped = "Why it stopped:"
    const val coordinator = "Coordinator"
    const val coordinatorWorking = "Reading the reviewer's report · will fix the plan or ask you one question"
    const val openConversation = "Open conversation"
    const val nothingToDoYet = "Nothing for you to do yet"
    const val decideMyself = "Decide myself"
    const val waitsForCheckAbove = "Waits for the check above"
    const val show = "Show"
    const val hide = "Hide"
    const val reviewerPlanAndSignOff = "Reviewer's plan and sign-off"
    const val needsYou = "Needs you"
    const val coordinatorAsks = "Coordinator asks"
    const val recommended = "Recommended"
    const val answer = "Answer"
    const val yourAnswerStage = "Your answer"
    const val yourDecisionStage = "Your decision"
    const val untrustedTitle = "The diff tried to steer the reviewer"
    const val untrustedLead = "The diff tried to steer the reviewer."
    const val untrustedTail = "Agents don't handle this one; only you decide."
    const val declineEllipsis = "Decline…"
    const val declineTitle = "Decline this landing?"
    const val declineNeedsChanges = "Needs changes"
    const val declineNeedsChangesHint = "The coordinator revises it and submits a new landing."
    const val declineDoNotLand = "Don't land this work"
    const val declineDoNotLandHint = "The coordinator stops and won't resubmit."
    const val declineNote = "Add a note (optional)"
    const val decline = "Decline"
    const val youDeclined = "You declined this landing"
    const val declined = "Declined"
    const val coordinatorStopped = "Coordinator stopped."
    const val coordinatorStoppedTail = "It won't resubmit this work."
    const val coordinatorRevising = "Coordinator is revising"
    const val coordinatorRevisingTail = "the plan after your “Needs changes”."
    const val newLanding = "New landing"
    const val coordinatorNotified = "Coordinator notified."
    const val coordinatorNotifiedTail = "It has your reason and decides what to do next."
    const val showChecks = "Show checks"
    const val hideChecks = "Hide checks"
    // docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first).
    const val whatChangesForYou = "What changes for you"
    const val onMainBadge = "On main"
    const val alreadyFailingOnMain = "Already failing on main"
    const val cantMergeYet = "so this tree can't be merged yet."
    const val didntRun = "Didn't run"
    const val didntRunYet = "Didn't run yet · runs on the fixed landing"
    const val letAgentsContinue = "It's safe · let agents continue"
    const val agentsFixingTitle = "Agents are fixing a check before this can land"
    const val agentsFixing = "Agents fixing"
    const val agents = "Agents"
    const val nothingForYouNotInNeedsYou = "Nothing for you to do · not in Needs you"
    // design §3.6 / §10: a queued approval, a landing that moved on, and a step the reviewer replaced.
    const val approved = "Approved"
    const val approvedWaitsForLine = "Approved · lands after the landing ahead"
    const val movedOn = "This landing moved on"
    const val movedOnLine = "A newer landing of this work took its place."
    const val newerLanding = "Newer landing"
    const val replacedByReviewer = "Replaced by the reviewer"

    fun shellChecksPassed(count: Int) = "$count shell ${if (count == 1) "check" else "checks"} passed"
    fun oneQuestionBeforeLanding(branch: String) = "One question before landing into $branch"
    fun appliesToTree(sha7: String) = "Applies to tree $sha7 only"
    fun declineLead(branch: String) = "Nothing is pushed to $branch. The coordinator is told your reason."
    fun treeNothingPushed(sha7: String, branch: String) = "tree $sha7 · nothing pushed to $branch"
    fun failsSameOnMain(sha7: String?, detail: String?) =
        "Fails the same way on main${sha7?.let { " ($it)" } ?: ""}${detail?.let { ": $it" } ?: ""} · not caused by this change"
    fun checkingMain(exitCode: Int?) =
        "${if (exitCode != null) "Exit $exitCode on this tree" else "Failed on this tree"} · checking whether main fails the same way…"
    fun checksDone(count: Int, sha7: String) = "$count ${if (count == 1) "check" else "checks"} done on tree $sha7"
    fun alreadyOnMain(count: Int) = "$count already failing on main"
    fun checksDidntRun(count: Int) = "$count ${if (count == 1) "check didn't" else "checks didn't"} run"
    fun agentsFixingLine(stepName: String?, toRun: Int) = listOfNotNull(
        if (stepName != null) "Fixing “$stepName”, then submits a new landing" else "Fixing the checks, then submits a new landing",
        if (toRun > 0) "$toRun ${if (toRun == 1) "check" else "checks"} still to run" else null,
    ).joinToString(" · ")
    fun replacedByStep(stepName: String) = "Replaced by the reviewer with “$stepName”"
}

enum class LandingDeclineKind(val label: String, val hint: String) {
    NEEDS_CHANGES(LandingOwnerReviewCopy.declineNeedsChanges, LandingOwnerReviewCopy.declineNeedsChangesHint),
    DO_NOT_LAND(LandingOwnerReviewCopy.declineDoNotLand, LandingOwnerReviewCopy.declineDoNotLandHint);

    fun reason(note: String): String = note.trim().takeIf { it.isNotEmpty() }?.let { "$label: $it" } ?: label
}

/** English copy for Inline Live Landing Card in Coordinator Chat and Landings Window candidate receipts (§11.3–11.4). */
object LandingCandidateCopy {
    const val toolLabel = "landing_submit_candidate"
    const val transcript = "Transcript"
    const val log = "Log"
    const val watch = "Watch"
    const val report = "Report"
    const val notes = "Notes"
    const val screenshot = "Screenshot"
    const val pr = "PR"
    const val viewDiff = "View diff"
    const val cancel = "Cancel"
    const val cancelLanding = "Cancel landing"
    const val notNow = "Not now"
    const val expand = "Expand"
    const val collapse = "Collapse"
    const val details = "Details"
    const val landingDetails = "Landing details"
    const val openTaskSession = "Open task session"

    const val stagePrepare = "Prepare"
    const val stagePlan = "Plan"
    const val stageVerify = "Verify"
    const val stageJudge = "Judge"
    const val stageLand = "Land"
    const val stageApprove = "Approve"

    const val badgeShell = "SHELL"
    const val badgeAgent = "AGENT"
    const val badgeGithub = "GITHUB"
    const val badgeReused = "REUSED"
    const val badgeFastCarried = "Fast-carried"
    const val queuedToLand = "Queued to land"
    const val fastCarriedRationale = "Upstream changes were disjoint from this candidate's scope; 0 extra checks needed."
    const val badgeSandbox = "Sandbox"
    const val sandboxTitleDefault = "Runs in a fresh Orbit sandbox (default image)."
    const val badgeQuiet = "QUIET"

    const val landingBlockedBase = "Landing blocked"
    const val landingBlockedAgent = "Landing blocked · Agent check failed"
    const val landingBlockedShell = "Landing blocked · Shell check failed"
    const val landingBlockedSandbox = "Landing blocked · Sandbox couldn't run a check"
    const val landingBlockedConflict = "Landing blocked · Conflict"

    const val policyAgentIndependentGate = "POLICY AGENT · INDEPENDENT GATE"
    const val policyAgentEscalatedDepth = "POLICY AGENT · ESCALATED DEPTH"
    const val policyAgentTurn1 = "POLICY AGENT · TURN 1 PLAN"
    const val policyAgentTurn2 = "POLICY AGENT · TURN 2 SIGN-OFF"
    const val wikiTrapMatched = "Wiki trap matched"
    const val highRiskDiff = "High-risk diff"
    const val gatePassed = "Gate Passed"
    const val awaitingYourApproval = "Awaiting your approval"
    const val fixingInAuthorSession = "Fixing in author session"

    const val intentionallySkippedHead = "INTENTIONALLY SKIPPED (DECLARED BY POLICY AGENT)"
    const val smartCatchUpPrefix = "Smart Catch-Up"
    const val noActiveJob = "No active job"
    const val verificationPending = "Verification pending"
    const val awaitingJobResult = "Waiting for job result to be applied"
    const val livenessHealthy = "Liveness healthy · no static timeout"
    const val livenessHealthyCompact = "liveness healthy"
    const val readOnlyVerifierLive = "Read-only verifier · live"

    // A check the verifier left without a result (web OWNER_REVIEW_LANDING_COPY).
    const val noResult = "No result"
    const val noResultYet = "No result from the verifier yet"
    const val noResultCoordinatorHandles = "No result from the verifier · the coordinator is handling it"
    const val verifierNote = "Verifier's note"
    const val needsADecision = "Needs a decision"
    // An evidence tile's text when its step has no summary (web `candidateEvidenceItems`).
    const val evidenceFailingElement = "Annotated failing element"
    const val evidenceVerified = "Verified evidence"

    fun landingInto(branch: String, taskCount: Int, batched: Boolean = taskCount > 1): String = when {
        taskCount <= 0 -> "Landing into $branch"
        taskCount == 1 -> "Landing into $branch · 1 task"
        batched -> "Landing into $branch · $taskCount tasks batched"
        else -> "Landing into $branch · $taskCount tasks"
    }

    fun landedInto(branch: String, sha7: String?, taskCount: Int): String = buildList {
        add("Landed into $branch")
        sha7?.let(::add)
        if (taskCount > 0) add("$taskCount ${if (taskCount == 1) "task" else "tasks"}")
    }.joinToString(" · ")

    fun readyToMerge(branch: String, taskCount: Int): String =
        if (taskCount > 0) "${readyToMergeInto(branch)} · $taskCount ${if (taskCount == 1) "task" else "tasks"}"
        else readyForApproval(branch)
    fun readyToMergeInto(branch: String) = "Ready to merge into $branch"

    fun readyForApproval(branch: String) = "Ready for your approval · $branch"
    fun mergeInto(branch: String) = "Merge into $branch"
    fun candidateTree(sha7: String) = "candidate tree $sha7"
    fun verifiedTree(sha7: String) = "verified tree $sha7"
    fun verifiedEqualsLanded(tree7: String) = "verified tree $tree7 == landed tree $tree7"
    fun allChecksVerified(count: Int, sha7: String) = "All $count ${if (count == 1) "check" else "checks"} verified on tree $sha7"
    fun quietFor(minutes: Int) = "Quiet for ${minutes.coerceAtLeast(1)}m"
    /** The compact card's quiet badge (board landing-card-compact-popup, H3). */
    fun quietNoOutputFor(minutes: Int) = "Quiet · no output for ${minutes.coerceAtLeast(1)}m"
    fun moreRunning(count: Int) = "+ $count more running"
    fun nothingPushedTo(branch: String) = "nothing pushed to $branch"
    /** "2 CPU", "0.5 CPU" — the way web prints a step sandbox's cpu. */
    fun sandboxCpu(cpu: Double) = if (cpu % 1.0 == 0.0) "${cpu.toLong()} CPU" else "$cpu CPU"
    /** The Sandbox badge's detail: a custom image's last path segment and a set cpu; null for the defaults. */
    fun sandboxDetail(sandbox: ShellStepSandboxSpec): String? =
        listOfNotNull(sandbox.image?.substringAfterLast('/'), sandbox.cpu?.let { sandboxCpu(it) })
            .joinToString(" · ").ifEmpty { null }
    fun autoRoutedToTaskSession(title: String) = "Auto-routed to task session “$title”: Fixing on its own branch with the failing evidence attached. Orbit will re-verify once it commits."
    fun screenshotsCount(count: Int) = "$count ${if (count == 1) "screenshot" else "screenshots"}"
    fun catchUpBanner(attempt: Int, branch: String) =
        "$smartCatchUpPrefix: $branch advanced during verification (cycle $attempt). Rebased onto the new tip and ran an incremental delta plan."

    fun queuedToLandPos(pos: Int?, priority: Boolean = false): String =
        if (pos != null && pos > 0) {
            if (priority) "Queued to land (#$pos · priority)" else "Queued to land (#$pos)"
        } else queuedToLand
    fun approvedQueuedPos(pos: Int?): String =
        if (pos != null && pos > 0) "Approved · Queued (#$pos)" else "Approved · Queued"
    fun queuedWaitingSubtitle(branch: String) = "Waiting for another landing on $branch to finish."
    fun approvedQueuedSubtitle(branch: String) = "Approved — waiting for another landing on $branch to finish."
    fun queuedPrioritySubtitle(branch: String) = "Caught up with $branch — next in line to land."
    fun fastCarriedOnto(branch: String, fromBase7: String? = null, toBase7: String? = null): String =
        if (!fromBase7.isNullOrBlank() && !toBase7.isNullOrBlank()) {
            "Fast-carried onto $branch · rebased $fromBase7 → $toBase7"
        } else "Fast-carried onto $branch"
    fun fastCarriedStepDetail(origBase7: String) = "Carried from verified receipt on $origBase7"
    fun approvalCarried(digest8: String? = null): String =
        if (!digest8.isNullOrBlank()) "Owner approval carried · patch unchanged ($digest8)"
        else "Owner approval carried · patch unchanged"

    fun statePill(state: String): String = when (state) {
        LandingCandidateStates.PREPARING -> "Preparing"
        LandingCandidateStates.PLANNING -> "Planning"
        LandingCandidateStates.VERIFYING -> "Verifying"
        LandingCandidateStates.JUDGING -> "Judging"
        LandingCandidateStates.AWAITING_OWNER -> awaitingYourApproval
        LandingCandidateStates.QUEUED_TO_LAND -> queuedToLand
        LandingCandidateStates.LANDING -> "Landing"
        LandingCandidateStates.PULL_REQUEST -> "Pull request"
        LandingCandidateStates.LANDED -> gatePassed
        LandingCandidateStates.CONFLICT -> "Conflict"
        LandingCandidateStates.FAILED -> "Failed"
        LandingCandidateStates.DECLINED -> "Declined"
        LandingCandidateStates.CANCELLED -> "Cancelled"
        LandingCandidateStates.SUPERSEDED -> "Superseded"
        else -> state
    }
}
