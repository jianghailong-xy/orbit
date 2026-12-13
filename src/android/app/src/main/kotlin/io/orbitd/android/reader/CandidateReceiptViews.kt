package io.orbitd.android.reader

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.attachments.decodeAttachmentImage
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.landing.*
import io.orbitd.android.ui.LocalOrbitColors
import java.io.ByteArrayInputStream
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Landings Window candidate receipt cards (docs/design/agent-first-landing.md §11.4, mockups
 * `03-live-inspection-and-receipt.png` and `04-failure-routing-and-escalation.png`):
 *  - Live inspection card (mixed SHELL + AGENT steps, Policy Agent Independent Gate, Intentionally skipped, liveness, Cancel landing)
 *  - Completed receipt card (Gate Passed, Smart Catch-Up banner, mixed receipts, evidence thumbnails, verified_tree == landed_tree)
 *  - High-risk / Ask me approval card (Escalated depth + Wiki trap matched, SHELL/AGENT/GITHUB rows, Not now / Merge into main)
 *  - Single-task failure routing card (AGENT_CHECK failure screenshot + Auto-routed to task session + Open task session ›)
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CandidateReceiptCard(
    candidate: ProjectLandingCandidate,
    onOpenSession: (String) -> Unit = {},
    onApprove: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onDecline: (suspend (ProjectLandingCandidate) -> String?)? = null,
    onCancel: (suspend (ProjectLandingCandidate) -> String?)? = null,
    loadAttachment: (suspend (String) -> ByteArray?)? = null,
    routedTaskTitle: String? = null,
    routedSessionId: String? = null,
    routedRound: Int? = null,
    now: Instant = Instant.now(),
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val tag = "candidate-receipt:${candidate.id}"
    val accent = MaterialTheme.colorScheme.primary
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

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

    val plan = candidate.plan
    val isHighRisk = plan?.isHighRisk == true
    val isFailed = candidate.isFailed
    val isLanded = candidate.isLanded
    val isApproval = candidate.isAwaitingOwner
    val hasFailedAgentStep = plan?.steps?.any { it.isAgentCheck && it.isFailed } == true

    val borderTint = when {
        isLanded -> success
        isFailed -> danger
        isApproval && isHighRisk -> warning
        isApproval -> AgentTone
        else -> accent
    }
    val shape = RoundedCornerShape(14.dp)

    Column(
        modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface, shape)
            .border(1.dp, borderTint.copy(alpha = 0.35f), shape)
            .padding(14.dp)
            .testTag(tag),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // 1. Header row + status pill
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val heading = when {
                isLanded -> "✓ ${LandingCandidateCopy.landedInto(candidate.targetBranch, null, candidate.taskCount)}"
                isFailed -> "✕ ${if (candidate.failureCode == "STEP_SANDBOX_FAILED") LandingCandidateCopy.landingBlockedSandbox else LandingCandidateCopy.landingBlocked(if (hasFailedAgentStep) "Agent check failed" else candidate.failureCode ?: "Check failed")}"
                isApproval -> "◆ ${LandingCandidateCopy.readyToMerge(candidate.targetBranch, 0)}"
                else -> "↻ ${LandingCandidateCopy.landingInto(candidate.targetBranch, candidate.taskCount)}"
            }
            Text(
                heading,
                Modifier.weight(1f).testTag("$tag:title"),
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val elapsed = InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now)
            val pillLabel = when {
                isFailed && routedSessionId != null -> LandingCandidateCopy.fixingInAuthorSession
                isApproval && isHighRisk -> LandingCandidateCopy.highRiskDiff
                isLanded -> LandingCandidateCopy.gatePassed
                !candidate.isTerminal && !isApproval && elapsed != null -> "${LandingCandidateCopy.statePill(candidate.state)} · $elapsed"
                else -> LandingCandidateCopy.statePill(candidate.state)
            }
            StatusPill(pillLabel, borderTint, "$tag:status")
        }

        // 2. Monospace metadata line
        val metaLine = when {
            isLanded -> listOfNotNull(
                candidate.shortLandedSha?.let { "commit $it" },
                InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now)?.let { "$it total" },
            ).joinToString(" · ")
            isFailed -> listOfNotNull(
                candidate.shortTreeSha?.let { LandingCandidateCopy.candidateTree(it) },
                LandingCandidateCopy.nothingPushedTo(candidate.targetBranch),
            ).joinToString(" · ")
            isApproval -> listOfNotNull(
                candidate.shortTreeSha?.let { LandingCandidateCopy.candidateTree(it) },
                if (candidate.taskCount > 0) "${candidate.taskCount} ${if (candidate.taskCount == 1) "task" else "tasks"}" else null,
                "Ask me mode",
            ).joinToString(" · ")
            else -> listOfNotNull(
                candidate.shortTreeSha?.let { LandingCandidateCopy.candidateTree(it) },
                candidate.shortBaseSha?.let { "base $it" },
                if ((plan?.steps?.map { it.stageIndex }?.distinct()?.size ?: 0) > 1) "staged fast-first" else null,
            ).joinToString(" · ")
        }
        if (metaLine.isNotEmpty()) {
            Text(
                metaLine,
                Modifier.testTag("$tag:meta"),
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = muted,
            )
        }

        // 3. Smart Catch-Up banner (D3)
        if (candidate.isCatchUp) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(accent.copy(alpha = 0.08f), RoundedCornerShape(10.dp))
                    .border(1.dp, accent.copy(alpha = 0.28f), RoundedCornerShape(10.dp))
                    .padding(10.dp)
                    .testTag("$tag:catchup"),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text("⚡", style = MaterialTheme.typography.bodySmall)
                Text(
                    LandingCandidateCopy.catchUpBanner(candidate.catchUpAttempt.coerceAtLeast(1), candidate.targetBranch),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }

        // 4. Policy Agent assessment / escalated depth box (shown for live, approval, and completed with Turn 2 notes)
        if (plan != null && (!isFailed || !candidate.gateSummary.isNullOrBlank())) {
            val escalated = isHighRisk || plan.verifiedWikiSources.isNotEmpty()
            val header = when {
                escalated && isApproval -> LandingCandidateCopy.policyAgentEscalatedDepth
                isLanded && !candidate.gateSummary.isNullOrBlank() -> LandingCandidateCopy.policyAgentTurn2
                else -> LandingCandidateCopy.policyAgentIndependentGate
            }
            val bodyText = if ((isLanded || isApproval) && !candidate.gateSummary.isNullOrBlank()) {
                candidate.gateSummary
            } else {
                plan.rationale
            }
            if (!bodyText.isNullOrBlank()) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(AgentTone.copy(alpha = 0.08f), RoundedCornerShape(10.dp))
                        .border(1.dp, AgentTone.copy(alpha = 0.28f), RoundedCornerShape(10.dp))
                        .padding(10.dp)
                        .testTag("$tag:policy-agent"),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            "✦ $header",
                            Modifier.weight(1f),
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = AgentTone,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (plan.verifiedWikiSources.isNotEmpty()) {
                            Text(
                                LandingCandidateCopy.wikiTrapMatched,
                                Modifier.testTag("$tag:wiki-trap"),
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = AgentTone,
                            )
                        }
                        candidate.policySessionId?.takeIf { it.isNotBlank() }?.let { sessionId ->
                            Text(
                                "${LandingCandidateCopy.transcript} ›",
                                Modifier.clickable(role = Role.Button) { onOpenSession(sessionId) }.testTag("$tag:transcript"),
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = accent,
                            )
                        }
                    }
                    Text(bodyText, Modifier.testTag("$tag:rationale"), style = MaterialTheme.typography.bodySmall)
                    plan.staticDiffFindings.take(3).forEach { finding ->
                        Text("• $finding", style = MaterialTheme.typography.labelSmall, color = muted)
                    }
                }
            }
        }

        // 5. Mixed SHELL + AGENT (+ optional GITHUB PR) step receipt rows
        if (plan != null && plan.steps.isNotEmpty()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(10.dp))
                    .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
                    .testTag("$tag:steps"),
            ) {
                plan.steps.forEachIndexed { idx, step ->
                    if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.16f))
                    CandidateStepRow(
                        step = step,
                        onOpenSession = onOpenSession,
                        now = now,
                        tag = "$tag:step:${step.id.ifEmpty { idx.toString() }}",
                    )
                }
                candidate.pullRequest?.let { pr ->
                    HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.16f))
                    val prNumber = pr.number("number")
                    val prState = pr.text("state") ?: "OPEN"
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp).testTag("$tag:step:github"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            if (prState == "MERGED" || prState == "GREEN") "✓" else "↻",
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                            color = if (prState == "MERGED" || prState == "GREEN") success else accent,
                        )
                        Text(
                            LandingCandidateCopy.badgeGithub,
                            Modifier.background(accent.copy(alpha = 0.12f), RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = accent,
                        )
                        Text(
                            "PR ${prNumber?.let { "#$it " } ?: ""}required checks",
                            Modifier.weight(1f),
                            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                        )
                        Text(prState, style = MaterialTheme.typography.labelSmall, color = muted)
                    }
                }
            }
        }

        // 6. Evidence thumbnails (for AGENT_CHECK screenshots — green for passed, red for failed)
        val evidenceEntries = remember(plan) {
            plan?.steps.orEmpty().flatMap { step ->
                step.evidenceFileIds.map { fileId -> Triple(fileId, step.name, step.isFailed) }
            }
        }
        if (evidenceEntries.isNotEmpty()) {
            CandidateEvidenceRow(
                entries = evidenceEntries,
                loadAttachment = loadAttachment,
                tag = "$tag:evidence",
            )
        }

        // 7. Intentionally skipped (declared by Policy Agent)
        val skipped = plan?.explicitlySkipped.orEmpty()
        if (skipped.isNotEmpty()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f), RoundedCornerShape(10.dp))
                    .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
                    .padding(10.dp)
                    .testTag("$tag:skipped"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    LandingCandidateCopy.intentionallySkippedHead,
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = muted,
                )
                skipped.forEachIndexed { idx, item ->
                    Text(
                        "• ${item.checkName} — ${item.reason}",
                        Modifier.testTag("$tag:skipped:$idx"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        // 8. Author-session auto-routing callout on single-task failure (mockup 04)
        if (isFailed && !routedTaskTitle.isNullOrBlank()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(warning.copy(alpha = 0.10f), RoundedCornerShape(10.dp))
                    .border(1.dp, warning.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
                    .padding(10.dp)
                    .testTag("$tag:routed"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    LandingCandidateCopy.autoRoutedToTaskSession(routedTaskTitle),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }

        // 9. Footer & owner actions
        when {
            isLanded -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    candidate.shortTreeSha?.let { tree ->
                        Text(
                            "✓ ${LandingCandidateCopy.verifiedEqualsLanded(tree)}",
                            Modifier.weight(1f).testTag("$tag:tree-seal"),
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = success,
                        )
                    }
                }
            }
            isApproval -> {
                FlowRow(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    candidate.shortTreeSha?.let { tree ->
                        val count = plan?.steps?.size ?: 0
                        val sealText = if (count > 0) "✓ All $count checks verified on tree $tree" else "✓ ${LandingCandidateCopy.verifiedTree(tree)}"
                        Text(
                            sealText,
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
                    Button(
                        onClick = { runAction(onApprove) },
                        enabled = !acting && onApprove != null && !candidate.candidateTreeSha.isNullOrBlank(),
                        modifier = Modifier.testTag("$tag:approve"),
                    ) { Text(LandingCandidateCopy.mergeInto(candidate.targetBranch)) }
                }
            }
            isFailed && !routedSessionId.isNullOrBlank() -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val roundText = routedRound?.let { "Round $it of 2 · coordinator not interrupted" } ?: "Coordinator not interrupted"
                    Text(roundText, Modifier.weight(1f).testTag("$tag:round"), style = MaterialTheme.typography.labelSmall, color = muted)
                    Text(
                        "${LandingCandidateCopy.openTaskSession} ›",
                        Modifier.clickable(role = Role.Button) { onOpenSession(routedSessionId) }.testTag("$tag:open-task-session"),
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = accent,
                    )
                }
            }
            !candidate.isTerminal -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val liveness = if (candidate.isQuiet) {
                        LandingCandidateCopy.quietFor(((candidate.quietSeconds ?: 900) / 60).coerceAtLeast(1))
                    } else {
                        LandingCandidateCopy.livenessHealthy
                    }
                    Text(
                        liveness,
                        Modifier.weight(1f).testTag("$tag:liveness"),
                        style = MaterialTheme.typography.labelSmall,
                        color = if (candidate.isQuiet) warning else muted,
                    )
                    if (onCancel != null) {
                        TextButton(
                            onClick = { runAction(onCancel) },
                            enabled = !acting,
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            modifier = Modifier.testTag("$tag:cancel"),
                        ) { Text(LandingCandidateCopy.cancelLanding) }
                    }
                }
            }
        }

        actionError?.let { err ->
            Text(err, Modifier.testTag("$tag:error"), style = MaterialTheme.typography.labelSmall, color = danger)
        }
    }
}

@Composable
private fun CandidateEvidenceRow(
    entries: List<Triple<String, String, Boolean>>,
    loadAttachment: (suspend (String) -> ByteArray?)?,
    tag: String,
) {
    val success = LocalOrbitColors.current.success
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        entries.forEachIndexed { idx, (fileId, stepName, failed) ->
            var bitmap by remember(fileId) { mutableStateOf<Bitmap?>(null) }
            LaunchedEffect(fileId, loadAttachment) {
                if (loadAttachment == null) return@LaunchedEffect
                bitmap = try {
                    val bytes = loadAttachment(fileId) ?: return@LaunchedEffect
                    withContext(Dispatchers.Default) { decodeAttachmentImage({ ByteArrayInputStream(bytes) }, maxDimension = 640) }
                } catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            }
            val tint = if (failed) danger else success
            Column(
                Modifier
                    .width(172.dp)
                    .background(if (failed) danger.copy(alpha = 0.06f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
                    .border(1.dp, if (failed) danger.copy(alpha = 0.30f) else MaterialTheme.colorScheme.outline.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
                    .padding(8.dp)
                    .testTag("$tag:$idx"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (bitmap != null) {
                    Image(
                        bitmap = bitmap!!.asImageBitmap(),
                        contentDescription = stepName,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxWidth().height(76.dp).clip(RoundedCornerShape(6.dp)),
                    )
                } else {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(56.dp)
                            .background(tint.copy(alpha = 0.08f), RoundedCornerShape(6.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            LandingCandidateCopy.screenshot,
                            style = MaterialTheme.typography.labelSmall,
                            color = tint,
                        )
                    }
                }
                Text(
                    fileId.take(20),
                    Modifier.testTag("$tag:$idx:id"),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    if (failed) "✕ $stepName" else "✓ $stepName",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (failed) danger else muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
