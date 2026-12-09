package io.orbitd.android.reader

import androidx.compose.runtime.compositionLocalOf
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
        projectId = projectId,
        landingId = landingId.orEmpty(),
        landingSessionId = landingSessionId,
        policyRevision = policyRevision,
        upstreamRef = upstreamRef,
        sourceTaskIds = List(taskCount) { "task-$it" },
        state = state,
    )
}

enum class LandingStageState { DONE, ACTIVE, PENDING, FAILED }

data class LandingStageChip(
    val id: String,
    val label: String,
    val state: LandingStageState,
)

object InlineLandingCalls {
    val TOOL_NAMES = setOf(
        "mcp__orbit__landing_submit_candidate",
        "orbit__landing_submit_candidate",
        "landing_submit_candidate",
    )

    fun isSubmitCandidateTool(toolName: String?): Boolean = toolName != null && toolName in TOOL_NAMES

    /** Parse `SubmitLandingCandidateResponse` from a `landing_submit_candidate` tool result text. */
    fun parseReceipt(resultText: String?, input: JsonObject? = null): SubmittedCandidateReceipt? {
        val trimmed = resultText?.trim().orEmpty()
        val obj = if (trimmed.startsWith("{")) {
            runCatching { Json.parseToJsonElement(trimmed) as? JsonObject }.getOrNull()
        } else null
        val candidateId = obj?.str("candidateId") ?: return null
        val sourceTaskCount = (obj["sourceTaskIds"] as? JsonArray)?.size
            ?: (obj["sourceCommits"] as? JsonArray)?.size
            ?: (input?.get("taskIds") as? JsonArray)?.size
            ?: (input?.get("commits") as? JsonArray)?.size
            ?: 0
        return SubmittedCandidateReceipt(
            candidateId = candidateId,
            landingId = obj.str("landingId"),
            landingSessionId = obj.str("landingSessionId"),
            upstreamRef = obj.str("upstreamRef") ?: "refs/heads/main",
            policyRevision = (obj["policyRevision"] as? JsonPrimitive)?.intOrNull ?: 0,
            state = obj.str("state") ?: LandingCandidateStates.PREPARING,
            taskCount = sourceTaskCount,
        )
    }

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
    fun stages(candidate: ProjectLandingCandidate): List<LandingStageChip> {
        val steps = candidate.plan?.steps.orEmpty()
        val passedCount = steps.count { it.isPassed }
        val totalSteps = steps.size
        val verifyLabel = if (totalSteps > 0) "${LandingCandidateCopy.stageVerify} $passedCount/$totalSteps" else LandingCandidateCopy.stageVerify
        val judgeLabel = when (candidate.gateVerdict) {
            "PASS" -> "${LandingCandidateCopy.stageJudge} PASS"
            "FAIL" -> "${LandingCandidateCopy.stageJudge} FAIL"
            "NEEDS_OWNER" -> "${LandingCandidateCopy.stageJudge} REVIEW"
            else -> LandingCandidateCopy.stageJudge
        }
        val finalLabel = if (candidate.isAwaitingOwner) LandingCandidateCopy.stageApprove else LandingCandidateCopy.stageLand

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
            LandingStageChip("prepare", LandingCandidateCopy.stagePrepare, stage(0, activeIndex, failedAt)),
            LandingStageChip("plan", LandingCandidateCopy.stagePlan, stage(1, activeIndex, failedAt)),
            LandingStageChip("verify", verifyLabel, stage(2, activeIndex, failedAt)),
            LandingStageChip("judge", judgeLabel, stage(3, activeIndex, failedAt)),
            LandingStageChip("land", finalLabel, stage(4, activeIndex, failedAt)),
        )
    }

    /** Compact step & evidence tally line shown on the Approval and Settled cards. */
    fun compactReceiptSummary(candidate: ProjectLandingCandidate): String {
        val steps = candidate.plan?.steps.orEmpty()
        val shells = steps.filter { it.isShell }
        val agents = steps.filter { it.isAgentCheck }
        val screenshotCount = agents.sumOf { it.evidenceFileIds.size }
        val skipped = candidate.plan?.explicitlySkipped.orEmpty()
        return buildList {
            if (shells.isNotEmpty()) {
                val mark = if (shells.all { it.isPassed }) "✓ " else ""
                add("$mark${shells.size} Shell")
            }
            if (agents.isNotEmpty()) {
                val mark = if (agents.all { it.isPassed }) "✓ " else ""
                val shots = if (screenshotCount > 0) " (${LandingCandidateCopy.screenshotsCount(screenshotCount)})" else ""
                add("$mark${agents.size} Agent$shots")
            }
            if (skipped.isNotEmpty()) {
                add("Skipped: ${skipped.joinToString(", ") { it.checkName }}")
            } else if (candidate.gateVerdict == "PASS") {
                add("Policy Agent signed PASS")
            }
        }.joinToString(" · ")
    }

    /** Format elapsed duration between two ISO timestamps (or start -> now), e.g. `34s`, `2m 14s`. */
    fun durationLabel(startedAt: String?, finishedAt: String?, now: Instant = Instant.now()): String? {
        val start = startedAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
        val end = finishedAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: now
        val secs = Duration.between(start, end).seconds.coerceAtLeast(0)
        return when {
            secs < 60 -> "${secs}s"
            secs < 3_600 -> "${secs / 60}m ${secs % 60}s"
            else -> "${secs / 3_600}h ${(secs % 3_600) / 60}m"
        }
    }

    private fun JsonObject.str(key: String): String? =
        (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotEmpty() }
}

/**
 * Live candidate lookup + owner actions provided by `SessionReader` to `InlineLandingCardView`.
 */
internal data class LandingCandidateHost(
    val candidates: Map<String, ProjectLandingCandidate> = emptyMap(),
    val projectId: String? = null,
    val onApprove: (suspend (ProjectLandingCandidate) -> String?)? = null,
    val onDecline: (suspend (ProjectLandingCandidate) -> String?)? = null,
    val onCancel: (suspend (ProjectLandingCandidate) -> String?)? = null,
    val onOpenSession: (String) -> Unit = {},
) {
    fun find(candidateId: String): ProjectLandingCandidate? {
        candidates[candidateId]?.let { return it }
        val canonical = ObjectId.canonical(candidateId) ?: candidateId
        return candidates.entries.firstOrNull { (k, _) ->
            (ObjectId.canonical(k) ?: k) == canonical
        }?.value
    }
}

internal val LocalLandingCandidates = compositionLocalOf { LandingCandidateHost() }
