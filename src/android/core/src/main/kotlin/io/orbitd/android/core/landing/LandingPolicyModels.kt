package io.orbitd.android.core.landing

import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.TeamAccounts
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
 * Agent-First Landing DTOs, constants, and UI copy (docs/design/agent-first-landing.md §6, §7, §10.1–10.3, §11.1–11.4). The copy is
 * the catalog's `projects.landing…` keys, the ones Web (`landingPolicy.ts`) and OrbitKit (`LandingPolicyCopy.swift`) draw, held
 * together by `LandingSessionCopyParityTest`.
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
    /** "macos" or "windows"; null for Linux. */
    val kind: String? = null,
) {
    /** The system's own name; null for Linux, and for a kind this build does not know. */
    val system: String? get() = when (kind) {
        "macos" -> "macOS"
        "windows" -> "Windows"
        else -> null
    }
}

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
    /** The person who declined it; null while it is not DECLINED, and from an older server. */
    val decidedById: String? = null,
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
    /** The Policy Agent's live session while it is still writing the plan; null once there is a plan to read. */
    val planningSessionId: String?
        get() = policySessionId?.takeIf { state == LandingCandidateStates.PLANNING && plan == null && it.isNotBlank() }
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
    fun line(candidate: ProjectLandingCandidate, step: ProjectLandingPlanStep, hasCoordinator: Boolean, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        if (candidate.isTerminal || !step.isLeftWithoutResult) return null
        val copy = LandingCandidateWords(l10n)
        if (candidate.isAwaitingOwner) {
            return if (candidate.reviewHolder == LandingReviewHolders.COORDINATOR) copy.noResultCoordinatorHandles else null
        }
        return if (hasCoordinator) copy.noResultYet else null
    }

    /**
     * The checks whose screenshots a candidate's card draws, one row each (board docs/mocks/landing-card-screenshots): failed ones
     * first, then those that need a decision, then the rest, in the plan's order inside each group. A step left to the coordinator
     * ([line] not null) draws none: its verifier note is not evidence for the owner.
     */
    fun evidence(candidate: ProjectLandingCandidate, hasCoordinator: Boolean, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<LandingEvidenceCheck> =
        candidate.plan?.steps.orEmpty().mapNotNull { step ->
            if (step.evidenceFileIds.isEmpty() || line(candidate, step, hasCoordinator) != null) return@mapNotNull null
            val conclusion = step.summary?.takeIf { it.isNotBlank() }
                ?: if (step.isFailed) LandingCandidateWords(l10n).evidenceFailingElement else LandingCandidateWords(l10n).evidenceVerified
            LandingEvidenceCheck(step.id, step.name.trim().ifEmpty { null }, step.evidenceFileIds.filter { it.isNotBlank() }.distinct(),
                conclusion, LandingEvidenceMark.of(step))
        }.filter { it.fileIds.isNotEmpty() }.sortedBy { minOf(it.mark.ordinal, LandingEvidenceMark.PASSED.ordinal) }
}

/** A check's mark on its screenshots row, the check list's own; the first two sort before the rest, in this order. */
enum class LandingEvidenceMark(val glyph: String) {
    FAILED("✕"), NEEDS_DECISION("◆"), PASSED("✓"), RUNNING("↻"), PREEXISTING("="), PENDING("○");

    companion object {
        fun of(step: ProjectLandingPlanStep): LandingEvidenceMark = when {
            step.isPreexisting -> PREEXISTING
            step.needsDecision -> NEEDS_DECISION
            step.isPassed -> PASSED
            step.isFailed -> FAILED
            step.isRunning -> RUNNING
            else -> PENDING
        }
    }
}

/** One check's screenshots: its row on a landing card, and its pictures in the viewer. */
data class LandingEvidenceCheck(
    val stepId: String,
    /** Null when the files name no check: the total takes its place. */
    val name: String?,
    val fileIds: List<String>,
    val conclusion: String?,
    val mark: LandingEvidenceMark,
    /** The uploader's own label of a file, by id: it follows the check's name in the viewer. */
    val labels: Map<String, String> = emptyMap(),
    /** False where the card prints the conclusion elsewhere: only the viewer says it then. */
    val conclusionInRow: Boolean = true,
) {
    /** The pictures with a place in the row; the last of them carries [hidden] as "+N". */
    val placed: List<String> get() = fileIds.take(MAX_PLACES)
    val hidden: Int get() = fileIds.size - placed.size

    /** The check once [dropped] turned out not to be stored pictures, or null when none is left. */
    fun without(dropped: Set<String>): LandingEvidenceCheck? =
        copy(fileIds = fileIds - dropped).takeIf { it.fileIds.isNotEmpty() }

    fun total(l10n: OrbitL10n): String = l10n.t(Projects.landingCardScreenshots, mapOf("count" to fileIds.size))

    /** "Settings page: screenshot 2 of 3", or "Image 2 of 3" without a check's name. */
    fun pictureLabel(fileId: String, l10n: OrbitL10n): String {
        val place = mapOf("index" to "${fileIds.indexOf(fileId) + 1}", "count" to "${fileIds.size}")
        return if (name == null) l10n.t(Sessions.transcriptImageOf, place) else l10n.t(Projects.landingShotOf, place + ("check" to name))
    }

    /** The viewer's name line: "Settings page · Dark". */
    fun viewerName(fileId: String): String? = name?.let { listOfNotNull(it, labels[fileId]).joinToString(" · ") }

    companion object { const val MAX_PLACES = 3 }
}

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

/**
 * Copy for Project Settings → LANDING, Start Card landing policy, and LANDING_POLICY_CHANGE (§11.1–11.2), in [l10n]'s language: the
 * catalog's `projects.landingSettings…` / `landingStart…` / `landingChange…` keys the web's `landingPolicy.ts` draws too.
 * [LandingPolicyCopy] is the English one.
 */
open class LandingPolicyWords(val l10n: OrbitL10n) {
    private fun t(key: String, params: Map<String, Any> = emptyMap()) = l10n.t(key, params)

    // Settings -> LANDING
    val sectionTitle get() = t(Projects.landingSettingsSection)
    val targetLabel get() = t(Projects.landingSettingsTarget)
    val transportDirectPrFallback get() = t(Projects.landingSettingsTransportDirectPr)
    val transportGithubPr get() = t(Projects.landingSettingsTransportGithubPr)
    val transportPushAsMe get() = t(Projects.landingSettingsTransportPushAsMe)
    val topologyHint get() = t(Projects.landingSettingsTargetHint)

    fun intoTarget(branch: String) = t(Projects.landingIntoBranch, mapOf("branch" to branch))
    val automatic get() = t(Projects.landingSettingsAuthorityAutomatic)
    val askMe get() = t(Projects.landingSettingsAuthorityAskOwner)
    val automaticHint get() = t(Projects.landingSettingsAuthorityAutomaticHint)
    val askMeHint get() = t(Projects.landingSettingsAuthorityAskOwnerHint)

    val landingPolicyLabel get() = t(Projects.landingSettingsPolicyLabel)
    val yourPolicyBadge get() = t(Projects.landingSettingsYourPolicy)
    val confirmedAtStart get() = t(Projects.landingSettingsConfirmedAtStart)
    val confirmed get() = t(Sessions.ownerRequestConfirmed)
    val notConfirmedYet get() = t(Projects.landingSettingsUnconfirmedDraft)
    val editPolicy get() = t(Projects.landingSettingsEditPolicy)
    val doneEditing get() = t(Common.done)
    val savePolicy get() = t(Projects.landingSettingsSavePolicy)
    val cancel get() = t(Common.cancel)
    val policyPlaceholder get() = t(Projects.landingSettingsPolicyPlaceholder)
    val policyEmpty get() = t(Projects.landingSettingsPolicyEmpty)
    val policyWikiHint get() = t(Projects.landingSettingsPolicyHint)
    val notSaved get() = t(Projects.landingSettingsNotSaved)

    // Hard guardrails (D1)
    val hardGuardrailsLabel get() = t(Projects.landingSettingsHardGuardrails)
    val hardGuardrailsSub get() = t(Projects.landingSettingsHardGuardrailsHint)
    val none get() = t(Common.none)
    val requireGithubPrLabel get() = t(Projects.landingSettingsGuardrailRequirePr)
    val requireGithubPrHint get() = t(Projects.landingSettingsGuardrailRequirePrHint)
    val addShellGuardrail get() = t(Projects.landingSettingsGuardrailAddCommand)
    val guardrailNameLabel get() = t(Projects.landingSettingsGuardrailCheckName)
    val guardrailNamePlaceholder get() = t(Projects.landingSettingsGuardrailNamePlaceholder)
    val guardrailCommandLabel get() = t(Projects.landingSettingsGuardrailShellCommand)
    val guardrailCommandPlaceholder get() = t(Projects.landingSettingsGuardrailCommandPlaceholder)
    val removeGuardrail get() = t(Projects.landingSettingsGuardrailRemove)
    val legacyGuardrailBadge get() = t(Projects.landingSettingsLegacyMergeCheck)
    val legacyGuardrailNote get() = t(Projects.landingSettingsLegacyMergeCheckNote)
    val saveGuardrails get() = t(Projects.landingSettingsSaveGuardrails)
    fun guardrailSummary(count: Int, hasLegacy: Boolean): String = when {
        count == 0 -> none
        hasLegacy && count == 1 -> t(Projects.landingSettingsOneLegacy)
        else -> t(Projects.landingSettingsHardGuardrailsCount, mapOf("count" to count))
    }

    // Start Card (§11.2, docs/design/start-card-system.md §5)
    val startComesToYou get() = t(Projects.landingStartComesToYouPolicy)
    val startLandsInto get() = t(Projects.landingStartLandsInto)
    val startAutomaticWhenPolicyPasses get() = t(Projects.landingStartAuthorityAutomaticValue)
    val startAskMeBeforeMerging get() = t(Projects.landingStartAuthorityAskOwnerValue)
    val startPolicyProposed get() = t(Projects.landingStartPolicyProposed)
    val startPolicyCustom get() = t(Projects.landingStartPolicyCustom)
    val startPolicyEditorHint get() = t(Projects.landingStartPolicyEditorHint)
    val startPolicyPlaceholder get() = t(Projects.landingStartPolicyPlaceholder)
    val startSealsLandingPolicy get() = t(Projects.landingStartSealsLandingPolicy)
    fun groundedInWikiGuides(count: Int) = t(Projects.landingStartGroundedInWiki, mapOf("count" to count))
    fun startFooterCriteriaAndPolicy(criteriaCount: Int): String = t(Projects.startBarConfirmsPolicy, mapOf("count" to criteriaCount))

    // LANDING_POLICY_CHANGE owner request card
    val changeTag get() = t(Sessions.ownerRequestTagLandingPolicy)
    val changePrimary get() = t(Projects.landingChangePrimary)
    val changeDecline get() = t(Projects.landingChangeDecline)
    val changeKeep get() = t(Projects.landingChangeKeep)
    val changeChat get() = t(Projects.landingChangeChat)
    val changeDeclinePlaceholder get() = t(Projects.landingChangeDeclinePlaceholder)
    val changeProposedLabel get() = t(Projects.landingChangeProposedPolicy)
    val changeViewChanges get() = t(Projects.landingChangeViewChanges)
    val changeViewProposed get() = t(Projects.landingChangeViewProposed)
    val changeViewPrevious get() = t(Projects.landingChangeViewPrevious)
    val changeTextUnchanged get() = t(Projects.landingChangeTextUnchanged)
    val changeReasonLead get() = t(Projects.landingChangeReasonLead)
    val changeAuthorityLabel get() = t(Projects.landingChangeProposedAuthority)
    val changeGuardrailsLabel get() = t(Projects.landingChangeProposedGuardrails)
    val changeNoPreviousPolicy get() = t(Projects.landingChangeNoPreviousPolicy)
    val changeFoot get() = t(Projects.landingChangeFoot)
    val changeAppliedOutcome get() = t(Projects.landingChangeApplied)
    val changeDeclinedOutcome get() = t(Projects.landingChangeDeclined)
    val changeStaleNote get() = t(Projects.landingChangeStale)
    val changeNone get() = t(Common.none)
    val changeShowMore get() = t(Projects.landingChangeShowMore)
    val changeShowLess get() = t(Common.showLess)
    fun authorityLabel(authority: String) = if (authority == LandingAuthorities.AUTOMATIC) automatic else askMe

    /** Lines a folded policy text and a folded reason keep. */
    val foldedPolicyLines = 6
    val foldedReasonLines = 4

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

/** The English [LandingPolicyWords]. */
object LandingPolicyCopy : LandingPolicyWords(OrbitL10n(UiLanguage.EN))

/** Web `ownerReviewLandingCopy(t)` (`projects.landingReview…`), shared by the Android review and decline states. */
open class LandingOwnerReviewWords(val l10n: OrbitL10n) {
    private fun t(key: String, params: Map<String, Any> = emptyMap()) = l10n.t(key, params)

    val coordinatorSorting get() = t(Projects.landingReviewCoordinatorSorting)
    val coordinatorHandling get() = t(Projects.landingReviewCoordinatorHandling)
    val whyItStopped get() = t(Projects.landingReviewWhyItStopped)
    val coordinator get() = t(Projects.landingReviewCoordinator)
    val coordinatorWorking get() = t(Projects.landingReviewCoordinatorWorking)
    val openConversation get() = t(Projects.landingReviewOpenConversation)
    val nothingToDoYet get() = t(Projects.landingReviewNothingToDoYet)
    val decideMyself get() = t(Projects.landingReviewDecideMyself)
    val waitsForCheckAbove get() = t(Projects.landingReviewWaitsForCheckAbove)
    val show get() = t(Projects.landingReviewShow)
    val hide get() = t(Projects.landingReviewHide)
    val reviewerPlanAndSignOff get() = t(Projects.landingReviewReviewerPlanAndSignOff)
    val needsYou get() = t(Common.needsYou)
    val coordinatorAsks get() = t(Projects.landingReviewCoordinatorAsks)
    val recommended get() = t(Projects.landingReviewRecommended)
    val answer get() = t(Projects.landingReviewAnswer)
    val yourAnswerStage get() = t(Projects.landingReviewYourAnswerStage)
    val yourDecisionStage get() = t(Projects.landingReviewYourDecisionStage)
    val untrustedTitle get() = t(Projects.landingReviewUntrustedTitle)
    val untrustedLead get() = t(Projects.landingReviewUntrustedLead)
    val untrustedTail get() = t(Projects.landingReviewUntrustedTail)
    val declineEllipsis get() = t(Projects.landingReviewDeclineEllipsis)
    val declineTitle get() = t(Projects.landingReviewDeclineTitle)
    val declineNeedsChanges get() = t(Projects.landingReviewDeclineNeedsChanges)
    val declineNeedsChangesHint get() = t(Projects.landingReviewDeclineNeedsChangesHint)
    val declineDoNotLand get() = t(Projects.landingReviewDeclineDoNotLand)
    val declineDoNotLandHint get() = t(Projects.landingReviewDeclineDoNotLandHint)
    val declineNote get() = t(Projects.landingReviewDeclineNote)
    val decline get() = t(Projects.landingReviewDecline)
    val youDeclined get() = t(Projects.landingReviewYouDeclined)
    /** [youDeclined], naming the team's member who declined [candidate] where that is not the reader. */
    fun declinedBy(candidate: ProjectLandingCandidate, reader: TeamAccounts.Reader?): String =
        reader?.decidedBy(candidate.decidedById, l10n)?.let { t(Projects.landingReviewMemberDeclined, mapOf("name" to it)) } ?: youDeclined
    val declined get() = t(Projects.landingReviewDeclined)
    val coordinatorStopped get() = t(Projects.landingReviewCoordinatorStopped)
    val coordinatorStoppedTail get() = t(Projects.landingReviewCoordinatorStoppedTail)
    val coordinatorRevising get() = t(Projects.landingReviewCoordinatorRevising)
    val coordinatorRevisingTail get() = t(Projects.landingReviewCoordinatorRevisingTail)
    val newLanding get() = t(Projects.landingReviewNewLanding)
    val coordinatorNotified get() = t(Projects.landingReviewCoordinatorNotified)
    val coordinatorNotifiedTail get() = t(Projects.landingReviewCoordinatorNotifiedTail)
    val showChecks get() = t(Projects.landingReviewShowChecks)
    val hideChecks get() = t(Projects.landingReviewHideChecks)
    // docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first).
    val whatChangesForYou get() = t(Projects.landingReviewWhatChangesForYou)
    val onMainBadge get() = t(Projects.landingReviewOnMainBadge)
    val alreadyFailingOnMain get() = t(Projects.landingReviewAlreadyFailingOnMain)
    val cantMergeYet get() = t(Projects.landingReviewCantMergeYet)
    val didntRun get() = t(Projects.landingReviewDidntRun)
    val didntRunYet get() = t(Projects.landingReviewDidntRunYet)
    val letAgentsContinue get() = t(Projects.landingReviewLetAgentsContinue)
    val agentsFixingTitle get() = t(Projects.landingReviewAgentsFixingTitle)
    val agentsFixing get() = t(Projects.landingReviewAgentsFixing)
    val agents get() = t(Projects.landingReviewAgents)
    val nothingForYouNotInNeedsYou get() = t(Projects.landingReviewNothingForYouNotInNeedsYou)
    // design §3.6 / §10: a queued approval, a landing that moved on, and a step the reviewer replaced.
    val approved get() = t(Projects.landingReviewApproved)
    val approvedWaitsForLine get() = t(Projects.landingReviewApprovedWaitsForLine)
    val movedOn get() = t(Projects.landingReviewMovedOn)
    val movedOnLine get() = t(Projects.landingReviewMovedOnLine)
    val newerLanding get() = t(Projects.landingReviewNewerLanding)
    val replacedByReviewer get() = t(Projects.landingReviewReplacedByReviewer)

    fun shellChecksPassed(count: Int) = t(Projects.landingReviewShellChecksPassed, mapOf("count" to count))
    fun oneQuestionBeforeLanding(branch: String) = t(Projects.landingReviewOneQuestionBeforeLanding, mapOf("branch" to branch))
    fun appliesToTree(sha7: String) = t(Projects.landingReviewAppliesToTree, mapOf("sha" to sha7))
    fun declineLead(branch: String) = t(Projects.landingReviewDeclineLead, mapOf("branch" to branch))
    fun treeNothingPushed(sha7: String, branch: String) = t(Projects.landingReviewTreeNothingPushed, mapOf("sha" to sha7, "branch" to branch))
    fun failsSameOnMain(sha7: String?, detail: String?) = when {
        sha7 != null && detail != null -> t(Projects.landingReviewFailsSameOnMainShaDetail, mapOf("sha" to sha7, "detail" to detail))
        sha7 != null -> t(Projects.landingReviewFailsSameOnMainSha, mapOf("sha" to sha7))
        detail != null -> t(Projects.landingReviewFailsSameOnMainDetail, mapOf("detail" to detail))
        else -> t(Projects.landingReviewFailsSameOnMain)
    }
    fun checkingMain(exitCode: Int?) =
        if (exitCode != null) t(Projects.landingReviewCheckingMainExit, mapOf("code" to exitCode.toString())) else t(Projects.landingReviewCheckingMain)
    fun checksDone(count: Int, sha7: String) = t(Projects.landingReviewChecksDone, mapOf("count" to count, "sha" to sha7))
    fun alreadyOnMain(count: Int) = t(Projects.landingReviewAlreadyOnMain, mapOf("count" to count.toString()))
    fun checksDidntRun(count: Int) = t(Projects.landingReviewChecksDidntRun, mapOf("count" to count))
    fun agentsFixingLine(stepName: String?, toRun: Int) = listOfNotNull(
        if (stepName != null) t(Projects.landingReviewFixingStep, mapOf("step" to stepName)) else t(Projects.landingReviewFixingChecks),
        if (toRun > 0) t(Projects.landingReviewStillToRun, mapOf("count" to toRun)) else null,
    ).joinToString(" · ")
    fun replacedByStep(stepName: String) = t(Projects.landingReviewReplacedByStep, mapOf("step" to stepName))
    /** A recorded decline reason ([LandingDeclineKind.reason]) as the receipt shows it: the choice in this language, the note as written. */
    fun recordedReason(reason: String): String {
        for (kind in LandingDeclineKind.entries) {
            val label = declineKind(kind).first
            if (reason == kind.label) return label
            if (reason.startsWith("${kind.label}: ")) {
                return t(Projects.landingReviewDeclineReason, mapOf("reason" to label, "note" to reason.removePrefix("${kind.label}: ")))
            }
        }
        return reason
    }
    /** The decline dialog's choice in this language; the reason it records stays [LandingDeclineKind.reason]. */
    fun declineKind(kind: LandingDeclineKind) = when (kind) {
        LandingDeclineKind.NEEDS_CHANGES -> declineNeedsChanges to declineNeedsChangesHint
        LandingDeclineKind.DO_NOT_LAND -> declineDoNotLand to declineDoNotLandHint
    }
}

/** The English [LandingOwnerReviewWords]. */
object LandingOwnerReviewCopy : LandingOwnerReviewWords(OrbitL10n(UiLanguage.EN))

/** [label] and [hint] are English: [reason] is what the coordinator reads. The dialog draws [LandingOwnerReviewWords.declineKind]. */
enum class LandingDeclineKind(val label: String, val hint: String) {
    NEEDS_CHANGES(LandingOwnerReviewCopy.declineNeedsChanges, LandingOwnerReviewCopy.declineNeedsChangesHint),
    DO_NOT_LAND(LandingOwnerReviewCopy.declineDoNotLand, LandingOwnerReviewCopy.declineDoNotLandHint);

    fun reason(note: String): String = note.trim().takeIf { it.isNotEmpty() }?.let { "$label: $it" } ?: label
}

/**
 * Copy for the Inline Live Landing Card in Coordinator Chat and Landings Window candidate receipts (§11.3–11.4), in [l10n]'s language:
 * web `inlineLandingCopy(t)` (`projects.landingCard…`). [LandingCandidateCopy] is the English one.
 */
open class LandingCandidateWords(val l10n: OrbitL10n) {
    private fun t(key: String, params: Map<String, Any> = emptyMap()) = l10n.t(key, params)

    /** The tool's own name: never translated. */
    val toolLabel = "landing_submit_candidate"
    val transcript get() = t(Projects.landingCardTranscript)
    val log get() = t(Projects.landingCardLog)
    val watch get() = t(Projects.landingCardWatch)
    val report get() = t(Projects.landingCardReport)
    val notes get() = t(Projects.landingCardNotes)
    val screenshot get() = t(Projects.landingCardScreenshot)
    val pr get() = t(Projects.landingCardPr)
    val viewDiff get() = t(Projects.landingCardViewDiff)
    val cancel get() = t(Common.cancel)
    val cancelLanding get() = t(Projects.landingCardCancelLanding)
    val notNow get() = t(Projects.landingCardNotNow)
    val expand get() = t(Projects.landingCardExpand)
    val collapse get() = t(Projects.landingCardCollapse)
    val details get() = t(Projects.landingCardDetails)
    val landingDetails get() = t(Projects.landingCardLandingDetails)
    val openTaskSession get() = t(Projects.landingCardOpenTaskSession)

    val stagePrepare get() = t(Projects.landingCardPrepare)
    val stagePlan get() = t(Projects.landingCardPlan)
    val stageVerify get() = t(Projects.landingCardVerify)
    val stageJudge get() = t(Projects.landingCardJudge)
    val stageLand get() = t(Projects.landingCardLand)
    val stageApprove get() = t(Projects.landingCardApprove)

    val badgeShell get() = t(Projects.landingCardShellBadge)
    val badgeAgent get() = t(Projects.landingCardAgentBadge)
    val badgeGithub get() = t(Projects.landingCardGithubBadge)
    val badgeReused get() = t(Projects.landingCardReusedBadge)
    val badgeFastCarried get() = t(Projects.landingCardFastCarriedBadge)
    val queuedToLand get() = t(Projects.landingCardQueuedToLand)
    val fastCarriedRationale get() = t(Projects.landingCardFastCarriedRationale)
    val badgeSandbox get() = t(Projects.landingCardSandboxBadge)
    val sandboxTitleDefault get() = t(Projects.landingCardSandboxTitleDefault)
    val badgeQuiet get() = t(Projects.landingCardQuietBadge)

    val landingBlockedBase get() = t(Projects.landingCardLandingBlocked)
    val landingBlockedAgent get() = t(Projects.landingCardLandingBlockedAgent)
    val landingBlockedShell get() = t(Projects.landingCardLandingBlockedShell)
    val landingBlockedSandbox get() = t(Projects.landingCardLandingBlockedSandbox)
    val landingBlockedConflict get() = t(Projects.landingCardLandingBlockedConflict)

    val policyAgentIndependentGate get() = t(Projects.landingCardPolicyAgentIndependent)
    val policyAgentEscalatedDepth get() = t(Projects.landingCardPolicyAgentEscalated)
    val policyAgentTurn1 get() = t(Projects.landingCardPolicyAgentTurn1)
    val policyAgentTurn2 get() = t(Projects.landingCardPolicyAgentTurn2)
    val wikiTrapMatched get() = t(Projects.landingCardWikiTrapMatched)
    val highRiskDiff get() = t(Projects.landingCardHighRiskDiff)
    val gatePassed get() = t(Projects.landingCardGatePassed)
    val awaitingYourApproval get() = t(Projects.landingCardAwaitingApproval)
    val fixingInAuthorSession get() = t(Projects.landingCardFixingInAuthor)

    val intentionallySkippedHead get() = t(Projects.landingCardIntentionallySkipped)
    val smartCatchUpPrefix get() = t(Projects.landingCardSmartCatchUp)
    val noActiveJob get() = t(Projects.landingCardNoActiveJob)
    val verificationPending get() = t(Projects.landingCardVerificationPending)
    val awaitingJobResult get() = t(Projects.landingCardAwaitingJobResult)
    val livenessHealthy get() = t(Projects.landingCardLivenessHealthyFull)
    val livenessHealthyCompact get() = t(Projects.landingCardLivenessHealthy)
    val readOnlyVerifierLive get() = t(Projects.landingCardVerifierLive)

    // A check the verifier left without a result (web OWNER_REVIEW_LANDING_COPY).
    val noResult get() = t(Projects.landingReviewNoResult)
    val noResultYet get() = t(Projects.landingReviewNoResultYet)
    val noResultCoordinatorHandles get() = t(Projects.landingReviewNoResultCoordinatorHandles)
    val verifierNote get() = t(Projects.landingReviewVerifierNote)
    val needsADecision get() = t(Projects.landingReviewNeedsADecision)
    // An evidence row's text when its step has no summary (web `candidateEvidenceItems`).
    val evidenceFailingElement get() = t(Projects.landingCardFailingElement)
    val evidenceVerified get() = t(Projects.landingCardVerifiedEvidence)

    fun landingInto(branch: String, taskCount: Int, batched: Boolean = taskCount > 1): String = when {
        taskCount <= 0 -> t(Projects.landingCardLandingIntoBranch, mapOf("branch" to branch))
        batched && taskCount > 1 -> t(Projects.landingCardLandingIntoBatched, mapOf("branch" to branch, "count" to taskCount))
        else -> t(Projects.landingCardLandingInto, mapOf("branch" to branch, "count" to taskCount))
    }

    fun landedInto(branch: String, sha7: String?, taskCount: Int): String = when {
        taskCount > 0 && sha7 != null -> t(Projects.landingCardLandedIntoSha, mapOf("branch" to branch, "sha" to sha7, "count" to taskCount))
        taskCount > 0 -> t(Projects.landingCardLandedInto, mapOf("branch" to branch, "count" to taskCount))
        sha7 != null -> t(Projects.landingCardLandedIntoBranchSha, mapOf("branch" to branch, "sha" to sha7))
        else -> t(Projects.landingCardLandedIntoBranch, mapOf("branch" to branch))
    }

    fun readyToMerge(branch: String, taskCount: Int): String =
        if (taskCount > 0) t(Projects.landingCardReadyToMerge, mapOf("branch" to branch, "count" to taskCount))
        else readyForApproval(branch)
    fun readyToMergeInto(branch: String) = t(Projects.mergeRecoveryReadyToMerge, mapOf("branch" to branch))

    fun readyForApproval(branch: String) = t(Projects.landingCardReadyForApproval, mapOf("branch" to branch))
    fun mergeInto(branch: String) = t(Projects.landingCardMergeInto, mapOf("branch" to branch))
    fun candidateTree(sha7: String) = t(Projects.landingCardCandidateTree, mapOf("sha" to sha7))
    fun verifiedTree(sha7: String) = t(Projects.landingCardVerifiedTree, mapOf("sha" to sha7))
    fun verifiedEqualsLanded(tree7: String) = t(Projects.landingCardVerifiedEqualsLanded, mapOf("tree" to tree7, "landed" to tree7))
    fun allChecksVerified(count: Int, sha7: String) = t(Projects.landingCardAllChecksVerified, mapOf("count" to count, "sha" to sha7))
    fun quietFor(minutes: Int) = t(Projects.landingCardQuietFor, mapOf("minutes" to minutes.coerceAtLeast(1).toString()))
    /** The compact card's quiet badge (board landing-card-compact-popup, H3). */
    fun quietNoOutputFor(minutes: Int) = t(Projects.landingCompactQuietNoOutput, mapOf("minutes" to minutes.coerceAtLeast(1).toString()))
    fun moreRunning(count: Int) = t(Projects.landingCardMoreRunning, mapOf("count" to count.toString()))
    fun nothingPushedTo(branch: String) = t(Projects.landingCardNothingPushed, mapOf("branch" to branch))
    /** "2 CPU", "0.5 CPU" — the way web prints a step sandbox's cpu. */
    fun sandboxCpu(cpu: Double) = t(Projects.landingCardSandboxCpu, mapOf("count" to if (cpu % 1.0 == 0.0) cpu.toLong().toString() else cpu.toString()))
    /** The Sandbox badge's detail: the system when it is not Linux, a custom image's last path segment and a set cpu; null for the defaults. */
    fun sandboxDetail(sandbox: ShellStepSandboxSpec): String? =
        listOfNotNull(sandbox.system, sandbox.image?.substringAfterLast('/'), sandbox.cpu?.let { sandboxCpu(it) })
            .joinToString(" · ").ifEmpty { null }
    /** Drawn by no view: kept English. */
    fun autoRoutedToTaskSession(title: String) = "Auto-routed to task session “$title”: Fixing on its own branch with the failing evidence attached. Orbit will re-verify once it commits."
    fun screenshotsCount(count: Int) = t(Projects.criteriaScreenshots, mapOf("count" to count))
    fun catchUpBanner(attempt: Int, branch: String) =
        t(Projects.landingCardCatchUpBanner, mapOf("branch" to branch, "attempt" to attempt.toString()))

    fun queuedToLandPos(pos: Int?, priority: Boolean = false): String =
        if (pos != null && pos > 0) {
            t(if (priority) Projects.landingCardQueuedToLandPriorityPos else Projects.landingCardQueuedToLandPos,
                mapOf("position" to pos.toString()))
        } else queuedToLand
    fun approvedQueuedPos(pos: Int?): String =
        if (pos != null && pos > 0) t(Projects.landingCardApprovedQueuedPos, mapOf("position" to pos.toString()))
        else t(Projects.landingCardApprovedQueued)
    fun queuedWaitingSubtitle(branch: String) = t(Projects.landingCardQueuedWaitingSubtitle, mapOf("branch" to branch))
    fun approvedQueuedSubtitle(branch: String) = t(Projects.landingCardApprovedQueuedSubtitle, mapOf("branch" to branch))
    fun queuedPrioritySubtitle(branch: String) = t(Projects.landingCardQueuedPrioritySubtitle, mapOf("branch" to branch))
    fun fastCarriedOnto(branch: String, fromBase7: String? = null, toBase7: String? = null): String =
        if (!fromBase7.isNullOrBlank() && !toBase7.isNullOrBlank()) {
            t(Projects.landingCardFastCarriedOntoRebased, mapOf("branch" to branch, "from" to fromBase7, "to" to toBase7))
        } else t(Projects.landingCardFastCarriedOnto, mapOf("branch" to branch))
    fun fastCarriedStepDetail(origBase7: String) = t(Projects.landingCardFastCarriedStepDetail, mapOf("sha" to origBase7))
    fun approvalCarried(digest8: String? = null): String =
        if (!digest8.isNullOrBlank()) t(Projects.landingCardApprovalCarriedDigest, mapOf("digest" to digest8))
        else t(Projects.landingCardApprovalCarried)

    fun statePill(state: String): String = when (state) {
        LandingCandidateStates.PREPARING -> t(Projects.landingStatePreparing)
        LandingCandidateStates.PLANNING -> t(Projects.landingStatePlanning)
        LandingCandidateStates.VERIFYING -> t(Projects.landingStateVerifying)
        LandingCandidateStates.JUDGING -> t(Projects.landingStateJudging)
        LandingCandidateStates.AWAITING_OWNER -> awaitingYourApproval
        LandingCandidateStates.QUEUED_TO_LAND -> queuedToLand
        LandingCandidateStates.LANDING -> t(Projects.landingStateLanding)
        LandingCandidateStates.PULL_REQUEST -> t(Projects.landingStatePullRequest)
        LandingCandidateStates.LANDED -> gatePassed
        LandingCandidateStates.CONFLICT -> t(Projects.landingFixConflict)
        LandingCandidateStates.FAILED -> t(Common.statusFailed)
        LandingCandidateStates.DECLINED -> t(Projects.landingReviewDeclined)
        LandingCandidateStates.CANCELLED -> t(Common.statusCancelled)
        LandingCandidateStates.SUPERSEDED -> t(Projects.projectTagSuperseded)
        else -> state
    }
}

/** The English [LandingCandidateWords]. */
object LandingCandidateCopy : LandingCandidateWords(OrbitL10n(UiLanguage.EN))
