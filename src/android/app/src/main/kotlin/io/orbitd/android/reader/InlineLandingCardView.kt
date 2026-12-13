package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.failureReason
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * Polls live landing candidates for a Coordinator session (or any session that has invoked
 * `landing_submit_candidate`), follows Smart Catch-Up lineage via
 * `GET /projects/:id/landings?candidateId=<id>`, and builds the [LandingCandidateHost] provided via
 * [LocalLandingCandidates]. Extracted from [SessionReader] to keep that composable's bytecode compact.
 */
@Composable
internal fun rememberLandingCandidateHost(
    app: OrbitApplication,
    handle: SessionHandle,
    sessionId: String?,
    events: List<RunEvent>,
    sessionDetail: JsonObject?,
    isCoordinator: Boolean = false,
    openItems: JsonObject? = null,
    snapshotReads: Long = 0L,
    fallbackProjectId: String? = null,
): LandingCandidateHost {
    val signature = remember(events) { InlineLandingCalls.signature(events) }
    var candidates by remember(handle, sessionId) { mutableStateOf<Map<String, ProjectLandingCandidate>>(emptyMap()) }
    var lineageByAncestor by remember(handle, sessionId) { mutableStateOf<Map<String, ProjectLandingCandidate>>(emptyMap()) }
    var polledActive by remember(handle, sessionId) { mutableStateOf<ProjectLandingCandidate?>(null) }
    val sessionProjectId = sessionDetail?.string("projectId")
        ?: (sessionDetail?.get("project") as? JsonObject)?.string("id")
        ?: (sessionDetail?.get("projectMembership") as? JsonObject)?.string("projectId")
        ?: fallbackProjectId
    val projectId = remember(events, sessionProjectId) {
        InlineLandingCalls.extractProjectId(events, sessionProjectId)
    }
    val openItemsAwaiting = remember(openItems) { ProjectOpenItemLandings.awaitingLandingCandidate(openItems) }
    val projectApi = remember(handle) { ProjectApi(app.session, handle) { app.canWrite(handle) } }
    val currentEvents by rememberUpdatedState(events)
    LaunchedEffect(handle, projectId, signature, isCoordinator, snapshotReads) {
        if ((!isCoordinator && signature.isEmpty()) || projectId.isNullOrBlank()) {
            candidates = emptyMap()
            lineageByAncestor = emptyMap()
            polledActive = null
            return@LaunchedEffect
        }
        while (true) {
            try {
                val res = if (signature.isNotEmpty()) {
                    projectApi.landings(projectId)
                } else {
                    projectApi.landings(projectId, state = "active")
                }
                val merged = LinkedHashMap<String, ProjectLandingCandidate>(res.candidates.size)
                res.candidates.forEach { merged[it.id] = it }
                val nextLineage = LinkedHashMap<String, ProjectLandingCandidate>()
                val receipts = InlineLandingCalls.mountedReceipts(currentEvents, projectId)
                for (receipt in receipts) {
                    val resolved = InlineLandingCalls.resolveLineage(receipt.candidateId, merged.values)
                    if (resolved == null || resolved.state == LandingCandidateStates.SUPERSEDED) {
                        val queryProjectId = receipt.projectId?.takeIf { it.isNotBlank() } ?: projectId
                        val byId = try {
                            projectApi.landings(queryProjectId, candidateId = receipt.candidateId)
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (_: Exception) {
                            null
                        }
                        if (byId != null) {
                            byId.candidates.forEach { merged[it.id] = it }
                            byId.latestInLineage?.let { descendant ->
                                merged[descendant.id] = descendant
                                val key = ObjectId.canonical(receipt.candidateId) ?: receipt.candidateId
                                nextLineage[key] = descendant
                            }
                        }
                    }
                }
                val liveActive = merged.values.firstOrNull { !it.isTerminal }
                candidates = merged
                lineageByAncestor = nextLineage
                polledActive = liveActive
                val anyMountedLive = receipts.any { r ->
                    val c = InlineLandingCalls.resolveLineage(r.candidateId, merged.values, nextLineage)
                    c == null || !c.isTerminal
                }
                if (liveActive == null && !anyMountedLive) break
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { break }
            delay(4_000)
        }
    }
    val effectiveCandidates = remember(candidates, openItemsAwaiting) {
        if (openItemsAwaiting == null || candidates.containsKey(openItemsAwaiting.id)) candidates
        else candidates + (openItemsAwaiting.id to openItemsAwaiting)
    }
    val effectiveActive = polledActive ?: openItemsAwaiting
    return remember(effectiveCandidates, lineageByAncestor, effectiveActive, projectId, projectApi) {
        LandingCandidateHost(
            candidates = effectiveCandidates,
            lineageByAncestor = lineageByAncestor,
            activeCandidate = effectiveActive,
            projectId = projectId,
            onApprove = projectId?.let { pid ->
                { candidate ->
                    try {
                        val updated = projectApi.approveLandingCandidate(
                            candidate.projectId.ifBlank { pid },
                            candidate.id,
                            candidate.candidateTreeSha.orEmpty(),
                            candidate.policyRevision,
                        )
                        if (updated != null) {
                            candidates = candidates + (updated.id to updated)
                            polledActive = updated.takeUnless { it.isTerminal }
                        }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err) }
                }
            },
            onDecline = projectId?.let { pid ->
                { candidate ->
                    try {
                        val updated = projectApi.declineLandingCandidate(candidate.projectId.ifBlank { pid }, candidate.id)
                        if (updated != null) {
                            candidates = candidates + (updated.id to updated)
                            polledActive = updated.takeUnless { it.isTerminal }
                        }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err) }
                }
            },
            onCancel = projectId?.let { pid ->
                { candidate ->
                    try {
                        val updated = projectApi.cancelLandingCandidate(candidate.projectId.ifBlank { pid }, candidate.id)
                        if (updated != null) {
                            candidates = candidates + (updated.id to updated)
                            polledActive = updated.takeUnless { it.isTerminal }
                        }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err) }
                }
            },
        )
    }
}

/**
 * Inline Live Landing Card rendered directly under a Coordinator's `landing_submit_candidate` tool
 * call in the session transcript (docs/design/agent-first-landing.md §11.3, mockup
 * `05-coordinator-chat-inline-landing.png`).
 */
@Composable
internal fun InlineLandingToolRowView(
    row: TranscriptRow,
    highlighted: Boolean,
    open: (String) -> Unit,
) {
    val host = LocalLandingCandidates.current
    val input = row.event.fields["input"] as? JsonObject
    val resultText = row.result?.let { contentText(it.fields["content"]) ?: it.fields.string("result") }
    val receipt = remember(resultText, input, host.projectId) {
        InlineLandingCalls.parseReceipt(resultText, input, host.projectId)
    }
    val candidate = receipt?.let { host.find(it.candidateId) ?: it.toFallbackCandidate(host.projectId.orEmpty()) }
        ?: ProjectLandingCandidate(
            id = row.event.toolId() ?: row.key,
            projectId = host.projectId.orEmpty(),
            sourceTaskIds = List(InlineLandingCalls.inputTaskCount(input)) { "task-$it" },
            state = LandingCandidateStates.PREPARING,
        )
    val openSession: (String) -> Unit = { sessionId ->
        host.onOpenSession(sessionId)
        open("orbit-session:$sessionId")
    }
    Column(
        Modifier
            .fillMaxWidth()
            .background(if (highlighted) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface)
            .padding(horizontal = 10.dp, vertical = 6.dp)
            .testTag(row.key),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        InlineLandingCandidateCard(
            candidate = candidate,
            onOpenSession = openSession,
            onApprove = host.onApprove,
            onDecline = host.onDecline,
            onCancel = host.onCancel,
        )
    }
}

/**
 * The three visual states of the inline Coordinator chat Landing Card:
 *  1. In-flight (`PREPARING`, `PLANNING`, `VERIFYING`, `JUDGING`, `LANDING`, `PULL_REQUEST`)
 *  2. Approval (`AWAITING_OWNER`)
 *  3. Settled (`LANDED` — automatically collapsed to a compact receipt with `Expand ⌄`, or terminal non-landed states)
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun InlineLandingCandidateCard(
    candidate: ProjectLandingCandidate,
    onOpenSession: (String) -> Unit = {},
    onApprove: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onDecline: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onCancel: (suspend (ProjectLandingCandidate) -> String?)? = null,
    now: Instant = Instant.now(),
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val tag = "inline-landing:${candidate.id}"
    val accent = MaterialTheme.colorScheme.primary
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    var expanded by rememberSaveable(candidate.id) { mutableStateOf(false) }
    var acting by remember(candidate.id) { mutableStateOf(false) }
    var actionError by remember(candidate.id) { mutableStateOf<String?>(null) }

    fun runAction(block: (suspend (ProjectLandingCandidate) -> String?)?) {
        if (block == null || acting) return
        acting = true
        actionError = null
        scope.launch {
            try {
                actionError = block(candidate)
            } finally {
                acting = false
            }
        }
    }

    Column(modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // Call header strip above the card (matching mockup 05)
        if (!candidate.isLanded) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    buildString {
                        append("landing_submit_candidate")
                        if (candidate.taskCount > 0) append(" · ${candidate.taskCount} ${if (candidate.taskCount == 1) "task" else "tasks"}")
                    },
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
                    color = muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        // Settled LANDED compact receipt (auto-collapsed in chat, expandable in place)
        if (candidate.isLanded) {
            val shape = RoundedCornerShape(12.dp)
            val totalDuration = InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now)
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(success.copy(alpha = 0.08f), shape)
                    .border(1.dp, success.copy(alpha = 0.35f), shape)
                    .padding(12.dp)
                    .testTag("$tag:settled"),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        "✓ ${LandingCandidateCopy.landedInto(candidate.targetBranch, candidate.shortLandedSha, candidate.taskCount)}",
                        Modifier.weight(1f).testTag("$tag:title"),
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val pillText = listOfNotNull(LandingCandidateCopy.gatePassed, totalDuration).joinToString(" · ")
                    StatusPill(pillText, success, "$tag:status")
                }
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    candidate.shortTreeSha?.let { tree ->
                        Text(
                            "✓ ${LandingCandidateCopy.verifiedEqualsLanded(tree)}",
                            Modifier.weight(1f).testTag("$tag:tree-seal"),
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = success,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    } ?: Spacer(Modifier.weight(1f))
                    Text(
                        if (expanded) "${LandingCandidateCopy.collapse} ⌃" else "${LandingCandidateCopy.expand} ⌄",
                        Modifier.clickable(role = Role.Button) { expanded = !expanded }.testTag("$tag:expand"),
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = accent,
                    )
                }
                val summary = InlineLandingCalls.compactReceiptSummary(candidate)
                if (summary.isNotEmpty()) {
                    Text(summary, Modifier.testTag("$tag:summary"), style = MaterialTheme.typography.labelSmall, color = muted)
                }
                if (expanded) {
                    HorizontalDivider(color = success.copy(alpha = 0.2f))
                    CandidatePolicyAgentBox(candidate, isTurn2 = true, onOpenSession = onOpenSession, tag = "$tag:turn2")
                    CandidateStepsList(candidate, onOpenSession, now, "$tag:steps")
                }
            }
            return
        }

        // In-flight, Awaiting Owner, or Failed/Terminal card
        val isApproval = candidate.isAwaitingOwner
        val isFailed = candidate.isFailed
        val cardTint = when {
            isApproval -> AgentTone
            isFailed -> danger
            else -> accent
        }
        val shape = RoundedCornerShape(12.dp)
        val elapsed = InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now)
        val statusText = buildString {
            append(LandingCandidateCopy.statePill(candidate.state))
            if (!candidate.isTerminal && !isApproval && elapsed != null) append(" · $elapsed")
        }

        Column(
            Modifier
                .fillMaxWidth()
                .background(cardTint.copy(alpha = 0.06f), shape)
                .border(1.dp, cardTint.copy(alpha = 0.30f), shape)
                .padding(12.dp)
                .testTag(if (isApproval) "$tag:approval" else "$tag:live"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Card header
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val heading = when {
                    isApproval -> "◆ ${LandingCandidateCopy.readyToMerge(candidate.targetBranch, candidate.taskCount)}"
                    isFailed -> "✕ ${LandingCandidateCopy.blockedTitle(candidate.failureCode, LandingCandidateCopy.statePill(candidate.state))}"
                    else -> "↻ ${LandingCandidateCopy.landingInto(candidate.targetBranch, candidate.taskCount)}"
                }
                Text(
                    heading,
                    Modifier.weight(1f).testTag("$tag:title"),
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                StatusPill(statusText, cardTint, "$tag:status")
            }

            // 5-stage progress strip
            FiveStageProgressStrip(
                stages = InlineLandingCalls.stages(candidate),
                tag = "$tag:stages",
            )

            // Policy Agent Turn 1 (in-flight) or Turn 2 (approval / judging sign-off) box
            CandidatePolicyAgentBox(
                candidate = candidate,
                isTurn2 = isApproval || candidate.gateVerdict != null,
                onOpenSession = onOpenSession,
                tag = "$tag:policy-agent",
            )

            // Step rows (in-flight / failed) or compact summary (approval)
            if (isApproval) {
                val summary = InlineLandingCalls.compactReceiptSummary(candidate)
                if (summary.isNotEmpty()) {
                    Text(summary, Modifier.testTag("$tag:summary"), style = MaterialTheme.typography.bodySmall, color = muted)
                }
            } else {
                CandidateStepsList(candidate, onOpenSession, now, "$tag:steps")
            }

            // Smart Catch-Up badge if child candidate
            if (candidate.isCatchUp) {
                Text(
                    "⚡ ${LandingCandidateCopy.catchUpBanner(candidate.catchUpAttempt.coerceAtLeast(1), candidate.targetBranch)}",
                    Modifier
                        .fillMaxWidth()
                        .background(accent.copy(alpha = 0.09f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                        .testTag("$tag:catchup"),
                    style = MaterialTheme.typography.labelSmall,
                    color = accent,
                )
            }

            // Footer + inline actions
            if (isApproval) {
                FlowRow(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    candidate.shortTreeSha?.let { tree ->
                        Text(
                            "✓ ${LandingCandidateCopy.verifiedTree(tree)}",
                            Modifier.testTag("$tag:verified-tree"),
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = success,
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    OutlinedButton(
                        onClick = { runAction(onDecline) },
                        enabled = !acting && onDecline != null,
                        modifier = Modifier.testTag("$tag:decline"),
                    ) { Text(LandingCandidateCopy.notNow) }
                    if (candidate.ownerMayMerge) {
                        Button(
                            onClick = { runAction(onApprove) },
                            enabled = !acting && onApprove != null && !candidate.candidateTreeSha.isNullOrBlank(),
                            modifier = Modifier.testTag("$tag:approve"),
                        ) { Text(LandingCandidateCopy.mergeInto(candidate.targetBranch)) }
                    }
                }
            } else if (!candidate.isTerminal) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val liveness = if (candidate.isQuiet) {
                        LandingCandidateCopy.quietFor(((candidate.quietSeconds ?: 900) / 60).coerceAtLeast(1))
                    } else {
                        LandingCandidateCopy.livenessHealthyCompact
                    }
                    val foot = listOfNotNull(
                        candidate.shortTreeSha?.let { LandingCandidateCopy.candidateTree(it) },
                        liveness,
                    ).joinToString(" · ")
                    Text(
                        foot,
                        Modifier.weight(1f).testTag("$tag:liveness"),
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                        color = if (candidate.isQuiet) warning else muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (onCancel != null) {
                        TextButton(
                            onClick = { runAction(onCancel) },
                            enabled = !acting,
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            modifier = Modifier.testTag("$tag:cancel"),
                        ) { Text(LandingCandidateCopy.cancel) }
                    }
                }
            }

            actionError?.let { err ->
                Text(err, Modifier.testTag("$tag:error"), style = MaterialTheme.typography.labelSmall, color = danger)
            }
        }
    }
}

@Composable
internal fun FiveStageProgressStrip(stages: List<LandingStageChip>, tag: String) {
    val success = LocalOrbitColors.current.success
    val accent = MaterialTheme.colorScheme.primary
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        stages.forEachIndexed { idx, stage ->
            if (idx > 0) {
                Text("→", style = MaterialTheme.typography.labelSmall, color = muted.copy(alpha = 0.6f))
            }
            val (ink, prefix) = when (stage.state) {
                LandingStageState.DONE -> success to "✓ "
                LandingStageState.ACTIVE -> (if (stage.label == LandingCandidateCopy.stageApprove) AgentTone else accent) to "↻ "
                LandingStageState.FAILED -> danger to "✕ "
                LandingStageState.PENDING -> muted to "○ "
            }
            val bg = when (stage.state) {
                LandingStageState.PENDING -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                else -> ink.copy(alpha = 0.12f)
            }
            Text(
                "$prefix${stage.label}",
                Modifier
                    .background(bg, RoundedCornerShape(6.dp))
                    .border(1.dp, ink.copy(alpha = if (stage.state == LandingStageState.PENDING) 0.2f else 0.4f), RoundedCornerShape(6.dp))
                    .padding(horizontal = 7.dp, vertical = 3.dp)
                    .testTag("$tag:${stage.id}"),
                style = MaterialTheme.typography.labelSmall.copy(
                    fontWeight = if (stage.state == LandingStageState.ACTIVE || stage.state == LandingStageState.DONE) FontWeight.SemiBold else FontWeight.Normal,
                ),
                color = ink,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

@Composable
internal fun CandidatePolicyAgentBox(
    candidate: ProjectLandingCandidate,
    isTurn2: Boolean,
    onOpenSession: (String) -> Unit,
    tag: String,
) {
    val plan = candidate.plan
    val note = if (isTurn2) {
        candidate.gateSummary?.takeIf { it.isNotBlank() } ?: plan?.requiresOwnerNote ?: plan?.rationale
    } else {
        plan?.rationale
    }
    if (note.isNullOrBlank() && plan?.staticDiffFindings.isNullOrEmpty()) return
    val shape = RoundedCornerShape(10.dp)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier
            .fillMaxWidth()
            .background(AgentTone.copy(alpha = 0.08f), shape)
            .border(1.dp, AgentTone.copy(alpha = 0.28f), shape)
            .padding(10.dp)
            .testTag(tag),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                "✦ ${if (isTurn2) LandingCandidateCopy.policyAgentTurn2 else LandingCandidateCopy.policyAgentTurn1}",
                Modifier.weight(1f),
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = AgentTone,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            candidate.policySessionId?.takeIf { it.isNotBlank() }?.let { sessionId ->
                Text(
                    "${LandingCandidateCopy.transcript} ›",
                    Modifier.clickable(role = Role.Button) { onOpenSession(sessionId) }.testTag("$tag:transcript"),
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
        note?.takeIf { it.isNotBlank() }?.let {
            Text(it, Modifier.testTag("$tag:note"), style = MaterialTheme.typography.bodySmall)
        }
        if (isTurn2 && !candidate.gateVerdict.isNullOrBlank()) {
            Text(
                "Verdict: ${candidate.gateVerdict}",
                Modifier.testTag("$tag:verdict"),
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = AgentTone,
            )
        }
        if (!isTurn2 && !plan?.staticDiffFindings.isNullOrEmpty()) {
            plan!!.staticDiffFindings.take(3).forEach { finding ->
                Text("• $finding", style = MaterialTheme.typography.labelSmall, color = muted)
            }
        }
    }
}

@Composable
internal fun CandidateStepsList(
    candidate: ProjectLandingCandidate,
    onOpenSession: (String) -> Unit,
    now: Instant,
    tag: String,
) {
    val steps = candidate.plan?.steps.orEmpty()
    if (steps.isEmpty()) return
    val shape = RoundedCornerShape(10.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface, shape)
            .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.22f), shape)
            .testTag(tag),
    ) {
        steps.forEachIndexed { idx, step ->
            if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.16f))
            CandidateStepRow(
                step = step,
                onOpenSession = onOpenSession,
                now = now,
                tag = "$tag:${step.id.ifEmpty { idx.toString() }}",
            )
        }
    }
}

@Composable
internal fun CandidateStepRow(
    step: ProjectLandingPlanStep,
    onOpenSession: (String) -> Unit,
    now: Instant,
    tag: String,
) {
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    val danger = MaterialTheme.colorScheme.error
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    val (mark, markColor) = when {
        step.isPassed -> "✓" to success
        step.isFailed -> "✕" to danger
        step.isRunning -> "↻" to accent
        else -> "○" to muted
    }
    val badgeBg = if (step.isAgentCheck) AgentTone.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceVariant
    val badgeInk = if (step.isAgentCheck) AgentTone else muted
    val duration = InlineLandingCalls.durationLabel(step.startedAt, step.finishedAt, now)

    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 8.dp)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(mark, style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold), color = markColor)
        Text(
            if (step.isAgentCheck) LandingCandidateCopy.badgeAgent else LandingCandidateCopy.badgeShell,
            Modifier
                .background(badgeBg, RoundedCornerShape(4.dp))
                .padding(horizontal = 6.dp, vertical = 2.dp)
                .testTag("$tag:kind"),
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = badgeInk,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            @OptIn(ExperimentalLayoutApi::class)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    step.name,
                    Modifier.testTag("$tag:name"),
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                val sandbox = step.spec?.sandbox
                if (step.isShell && sandbox != null) {
                    SandboxBadge(sandbox, Modifier.align(Alignment.CenterVertically).testTag("$tag:sandbox"))
                }
            }
            val sub = when {
                step.isQuiet -> LandingCandidateCopy.quietFor(((step.quietSeconds ?: 900) / 60).coerceAtLeast(1))
                !step.summary.isNullOrBlank() -> step.summary
                step.isShell && !step.spec?.command.isNullOrBlank() -> step.spec!!.command
                step.isAgentCheck && step.isRunning -> LandingCandidateCopy.readOnlyVerifierLive
                else -> step.why.takeIf { it.isNotBlank() }
            }
            sub?.let {
                Text(
                    it,
                    Modifier.testTag("$tag:sub"),
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontFamily = if (step.isShell && step.summary.isNullOrBlank()) FontFamily.Monospace else FontFamily.Default,
                    ),
                    color = when {
                        step.isFailed -> danger
                        step.isQuiet -> warning
                        else -> muted
                    },
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            duration?.let {
                Text(it, style = MaterialTheme.typography.labelSmall, color = if (step.isRunning) accent else muted)
            }
            val verifierId = step.verifierSessionId
            if (step.isAgentCheck && !verifierId.isNullOrBlank()) {
                val label = if (step.isRunning) LandingCandidateCopy.watch else LandingCandidateCopy.report
                Text(
                    "$label ›",
                    Modifier.clickable(role = Role.Button) { onOpenSession(verifierId) }.testTag("$tag:action"),
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = accent,
                )
            }
        }
    }
}

/** The teal Sandbox badge on a SHELL step that runs in its own Orbit sandbox (§6.4.1); text only, like the other chips. */
@Composable
private fun SandboxBadge(sandbox: ShellStepSandboxSpec, modifier: Modifier = Modifier) {
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val ink = if (dark) Color(0xFF67E8F9) else Color(0xFF0E7490)
    val fill = if (dark) Color(0xFF22D3EE).copy(alpha = 0.18f) else Color(0xFF0891B2).copy(alpha = 0.13f)
    val detail = LandingCandidateCopy.sandboxDetail(sandbox)
    Text(
        buildAnnotatedString {
            append(LandingCandidateCopy.badgeSandbox)
            if (detail != null) {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium)) { append(" · $detail") }
            }
        },
        modifier
            .clip(RoundedCornerShape(50))
            .background(fill)
            .padding(horizontal = 7.dp, vertical = 1.dp),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
        color = ink,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
internal fun StatusPill(text: String, tint: Color, tag: String) {
    Text(
        text,
        Modifier
            .clip(RoundedCornerShape(50))
            .background(tint.copy(alpha = 0.14f))
            .padding(horizontal = 8.dp, vertical = 3.dp)
            .testTag(tag),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
        color = tint,
        maxLines = 1,
        softWrap = false,
    )
}
