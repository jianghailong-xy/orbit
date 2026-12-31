package io.orbitd.android.reader

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.OrbitApplication
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.OwnerReview
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.landing.*
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.failureReason
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitTheme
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
    val l10n = LocalOrbitL10n.current
    val signature = remember(events) { InlineLandingCalls.signature(events) }
    var candidates by remember(handle, sessionId) { mutableStateOf<Map<String, ProjectLandingCandidate>>(emptyMap()) }
    var lineageByAncestor by remember(handle, sessionId) { mutableStateOf<Map<String, ProjectLandingCandidate>>(emptyMap()) }
    var polledActive by remember(handle, sessionId) { mutableStateOf<ProjectLandingCandidate?>(null) }
    var declinedHere by remember(handle, sessionId) { mutableStateOf<ProjectLandingCandidate?>(null) }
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
    var project by remember(handle, projectId) { mutableStateOf<JsonObject?>(null) }
    var reviewItems by remember(handle, projectId) { mutableStateOf<JsonObject?>(null) }
    LaunchedEffect(handle, projectId, isCoordinator, signature.isEmpty()) {
        if ((!isCoordinator && signature.isEmpty()) || projectId.isNullOrBlank()) return@LaunchedEffect
        project = try {
            projectApi.document(projectId)
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
    }
    val hasCoordinator = isCoordinator || project?.text("coordinatorSessionId") != null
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
                // A poll started before the decline write can still return the pre-write state.
                declinedHere?.let { if (merged[it.id]?.isTerminal != true) merged[it.id] = it }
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
                if (merged.values.any { it.isAwaitingOwner && it.reviewHolder == LandingReviewHolders.COORDINATOR }) {
                    try {
                        reviewItems = projectApi.openItems(projectId)
                    } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
                }
                val liveActive = merged.values.firstOrNull { !it.isTerminal }
                candidates = merged
                lineageByAncestor = nextLineage
                polledActive = liveActive
                if (liveActive != null && liveActive.id != declinedHere?.id) declinedHere = null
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
    val effectiveActive = polledActive ?: openItemsAwaiting?.takeUnless { candidates[it.id]?.isTerminal == true }
    val declinedReceipt = declinedHere?.let { candidates[it.id] ?: it }
    return remember(effectiveCandidates, lineageByAncestor, effectiveActive, declinedReceipt, projectId, projectApi, hasCoordinator, project, reviewItems, openItems) {
        LandingCandidateHost(
            hasCoordinator = hasCoordinator,
            review = landingReviewContext(projectApi, projectId, project, reviewItems ?: openItems, l10n) {
                reviewItems = projectApi.openItems(projectId ?: return@landingReviewContext)
            },
            loadEvidence = projectApi::evidencePicture,
            readLog = projectApi::landingLog,
            candidates = effectiveCandidates,
            lineageByAncestor = lineageByAncestor,
            activeCandidate = effectiveActive,
            declinedHere = declinedReceipt,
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
                            // The approve door answers a receipt, not the candidate: LANDING now, or AWAITING_OWNER with the approval
                            // queued behind the landing ahead.
                            val merged = candidate.copy(state = updated.state, approvalQueued = updated.approvalQueued)
                            candidates = candidates + (merged.id to merged)
                            polledActive = merged.takeUnless { it.isTerminal }
                        }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
                }
            },
            onClearInjection = projectId?.let { pid ->
                { candidate ->
                    try {
                        val updated = projectApi.clearInjectionLandingCandidate(candidate.projectId.ifBlank { pid }, candidate.id)
                        if (updated != null) {
                            candidates = candidates + (updated.id to updated)
                            polledActive = updated.takeUnless { it.isTerminal }
                        }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
                }
            },
            onDecline = projectId?.let { pid ->
                { candidate, kind, reason ->
                    try {
                        val updated = projectApi.declineLandingCandidate(candidate.projectId.ifBlank { pid }, candidate.id, reason, kind)
                        if (updated != null) {
                            candidates = candidates + (updated.id to updated)
                            polledActive = updated.takeUnless { it.isTerminal }
                            declinedHere = updated.takeIf { it.state == LandingCandidateStates.DECLINED }
                        }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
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
                    catch (err: Exception) { failureReason(err, l10n) }
                }
            },
        )
    }
}

internal fun landingReviewContext(
    api: ProjectApi,
    projectId: String?,
    project: JsonObject?,
    openItems: JsonObject?,
    l10n: OrbitL10n,
    refreshItems: suspend () -> Unit,
): LandingReviewContext = LandingReviewContext(
    project = project,
    openItems = openItems,
    onAnswer = projectId?.let { id ->
        { itemId, option ->
            val error = try {
                api.answerOpenItem(id, itemId, option)
                null
            } catch (cancel: CancellationException) { throw cancel }
            catch (err: Exception) { failureReason(err, l10n) }
            if (error == null) {
                try { refreshItems() }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { }
            }
            error
        }
    },
    replacementSession = projectId?.let { id ->
        { replacement ->
            try {
                val result = api.landings(id, candidateId = replacement, followLineage = true)
                result.latestInLineage?.landingSessionId ?: result.candidates.firstOrNull { it.id == replacement }?.landingSessionId
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { null }
        }
    },
)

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
            onClearInjection = host.onClearInjection,
            onCancel = host.onCancel,
            hasCoordinator = host.hasCoordinator,
            review = host.review,
            loadEvidence = host.loadEvidence,
            readLog = host.readLog,
            compact = true,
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
    onDecline: (suspend (ProjectLandingCandidate, LandingDeclineKind, String) -> String?)? = null,
    onCancel: (suspend (ProjectLandingCandidate) -> String?)? = null,
    now: Instant = Instant.now(),
    modifier: Modifier = Modifier,
    /** E2's "It's safe · let agents continue" ([ProjectLandingCandidate.ownerMayClearInjection]). */
    onClearInjection: (suspend (ProjectLandingCandidate) -> String?)? = null,
    /** Whether the candidate's project has a coordinator: a check left without a result is its to take over while verifying. */
    hasCoordinator: Boolean = false,
    /** Reads one evidence file as a stored picture, or null when it is not one; no reader draws no evidence. */
    loadEvidence: (suspend (String) -> LandingEvidencePicture?)? = null,
    /** Reads what a shell check printed, for a check opened in the steps list. */
    readLog: LandingLogReader? = null,
    /** The conversation's card: compact in every state, the full card in a Details sheet (board landing-card-compact-popup). */
    compact: Boolean = false,
    /** The conversation names the tool call above the compact card; a project page draws the card in its Coordinator section. */
    callLabel: Boolean = true,
    /** The Details sheet's card: a settled receipt drawn open, not folded behind Expand. */
    startExpanded: Boolean = false,
    review: LandingReviewContext = LandingReviewContext(),
) {
    val scope = rememberCoroutineScope()
    val tag = "inline-landing:${candidate.id}"
    val l10n = LocalOrbitL10n.current
    val evidence = remember(candidate, hasCoordinator, l10n.language) { LandingNoResult.evidence(candidate, hasCoordinator, l10n) }
    val accent = MaterialTheme.colorScheme.primary
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    var expanded by rememberSaveable(candidate.id) { mutableStateOf(startExpanded) }
    var acting by remember(candidate.id) { mutableStateOf(false) }
    var actionError by remember(candidate.id) { mutableStateOf<String?>(null) }

    val question = remember(review.openItems, candidate.id) { LandingReviewQuestion.bound(review.openItems, candidate.id) }
    val reviewMode = ownerReviewMode(candidate, question)
    var decideMyself by rememberSaveable(candidate.id, reviewMode) { mutableStateOf(false) }
    var declineOpen by rememberSaveable(candidate.id) { mutableStateOf(false) }

    fun runAction(block: (suspend (ProjectLandingCandidate) -> String?)?, onSuccess: () -> Unit = {}) {
        if (block == null || acting) return
        acting = true
        actionError = null
        scope.launch {
            try {
                actionError = block(candidate)
                if (actionError == null) onSuccess()
            } finally {
                acting = false
            }
        }
    }

    // A landing a newer one took over: one line and a link, no buttons, in the conversation and in Details alike.
    if (candidate.isMovedOn) {
        MovedOnLandingCard(candidate, review, onOpenSession, modifier, tag)
        return
    }

    if (compact) {
        CompactLandingCandidateCard(
            candidate = candidate,
            tag = tag,
            callLabel = callLabel,
            now = now,
            acting = acting,
            actionError = actionError,
            reviewMode = reviewMode,
            question = question,
            coordinatorSessionId = review.project?.text("coordinatorSessionId"),
            onOpenSession = onOpenSession,
            onApprove = onApprove?.let { { runAction(it) } },
            onDecline = onDecline?.let { decline ->
                { kind, note -> runAction({ decline(it, kind, kind.reason(note)) }) }
            },
            onClearInjection = onClearInjection?.let { { runAction(it) } },
            onCancel = onCancel?.let { { runAction(it) } },
            modifier = modifier,
        ) { close ->
            CompositionLocalProvider(LocalLandingLog provides readLog) {
                InlineLandingCandidateCard(
                    candidate = candidate,
                    onOpenSession = { close(); onOpenSession(it) },
                    onApprove = onApprove,
                    onDecline = onDecline,
                    onClearInjection = onClearInjection,
                    onCancel = onCancel,
                    now = now,
                    hasCoordinator = hasCoordinator,
                    loadEvidence = loadEvidence,
                    startExpanded = true,
                    review = review,
                )
            }
        }
        return
    }

    Column(modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // Settled LANDED compact receipt (auto-collapsed in chat, expandable in place)
        if (candidate.isLanded) {
            val shape = RoundedCornerShape(12.dp)
            val totalDuration = InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now, LocalOrbitL10n.current)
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
                        // Short enough for a phone; the task count moves to the summary line below.
                        "✓ ${candidateCopy.landedInto(candidate.targetBranch, candidate.shortLandedSha, 0)}",
                        Modifier.weight(1f).testTag("$tag:title"),
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val pillText = listOfNotNull(candidateCopy.gatePassed, totalDuration).joinToString(" · ")
                    StatusPill(pillText, success, "$tag:status")
                }
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    candidate.shortTreeSha?.let { tree ->
                        Text(
                            "✓ ${candidateCopy.verifiedEqualsLanded(tree)}",
                            Modifier.weight(1f).testTag("$tag:tree-seal"),
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = success,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    } ?: Spacer(Modifier.weight(1f))
                    // The Details sheet shows the receipt open; folding it there would only hide what was asked for.
                    if (!startExpanded) {
                        Text(
                            if (expanded) "${candidateCopy.collapse} ⌃" else "${candidateCopy.expand} ⌄",
                            Modifier.clickable(role = Role.Button) { expanded = !expanded }.testTag("$tag:expand"),
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = accent,
                        )
                    }
                }
                val summary = listOfNotNull(
                    candidate.taskCount.takeIf { it > 0 }?.let { LocalOrbitL10n.current.t(Projects.mergeTaskCount, mapOf("count" to it)) },
                    InlineLandingCalls.compactReceiptSummary(candidate, LocalOrbitL10n.current).ifEmpty { null },
                ).joinToString(" · ")
                if (summary.isNotEmpty()) {
                    Text(summary, Modifier.testTag("$tag:summary"), style = MaterialTheme.typography.labelSmall, color = muted)
                }
                if (expanded) {
                    HorizontalDivider(color = success.copy(alpha = 0.2f))
                    CandidatePolicyAgentBox(candidate, isTurn2 = true, onOpenSession = onOpenSession, tag = "$tag:turn2")
                    CandidateStepsList(candidate, onOpenSession, now, "$tag:steps", hasCoordinator)
                    LandingEvidenceRow(evidence, loadEvidence, "$tag:evidence")
                }
            }
            return
        }

        if (candidate.state == LandingCandidateStates.DECLINED) {
            DeclinedLandingReceipt(candidate, now, hasCoordinator, review, onOpenSession, tag)
            return
        }

        // F · Agents are fixing a check (FAILED · VERIFICATION_INCOMPLETE): not an owner card, no buttons.
        if (candidate.isAgentsFixing) {
            AgentsFixingLandingCard(candidate, now, hasCoordinator, review, onOpenSession, tag)
            return
        }

        // In-flight, Awaiting Owner, or Failed/Terminal card
        val isApproval = candidate.isAwaitingOwner
        val isQueuedToLand = candidate.isQueuedToLand
        val isOwnerQueued = isQueuedToLand && candidate.queuedBy == "OWNER"
        val isApprovalQueued = isApproval && candidate.approvalQueued
        val isFailed = candidate.isFailed
        val cardTint = when {
            isApprovalQueued || isOwnerQueued -> success
            reviewMode == OwnerReviewMode.UNTRUSTED -> danger
            reviewMode != null -> warning
            isApproval -> AgentTone
            isFailed -> danger
            else -> accent
        }
        val shape = RoundedCornerShape(12.dp)
        val elapsed = InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now, LocalOrbitL10n.current)
        val statusText = buildString {
            append(when {
                isQueuedToLand && isOwnerQueued -> candidateCopy.approvedQueuedPos(candidate.queuePosition)
                isQueuedToLand -> candidateCopy.queuedToLandPos(candidate.queuePosition, priority = candidate.isCatchUp)
                isApprovalQueued -> reviewCopy.approved
                reviewMode == OwnerReviewMode.COORDINATOR -> reviewCopy.coordinatorHandling
                reviewMode == null -> candidateCopy.statePill(candidate.state)
                else -> reviewCopy.needsYou
            })
            if (!candidate.isTerminal && !isApproval && !isQueuedToLand && elapsed != null) append(" · $elapsed")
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
                // Review modes say who holds the decision; otherwise the compact card's short title, so a phone shows it whole
                // (the task count is in the call label above).
                val heading = when {
                    reviewMode == OwnerReviewMode.COORDINATOR -> "◐ ${reviewCopy.coordinatorSorting}"
                    reviewMode == OwnerReviewMode.QUESTION -> "◆ ${reviewCopy.oneQuestionBeforeLanding(candidate.targetBranch)}"
                    reviewMode == OwnerReviewMode.UNTRUSTED -> "◆ ${reviewCopy.untrustedTitle}"
                    else -> InlineLandingCalls.compactTitle(candidate, LocalOrbitL10n.current)
                }
                Text(
                    buildAnnotatedString {
                        if (reviewMode != null) {
                            withStyle(SpanStyle(color = cardTint)) { append(heading.take(1)) }
                            append(heading.drop(1))
                        } else {
                            append(heading)
                        }
                    },
                    Modifier.weight(1f).testTag("$tag:title"),
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = if (reviewMode != null) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                )
                StatusPill(statusText, cardTint, "$tag:status")
            }

            if (reviewMode != null) LandingReviewMeta(candidate)
            FiveStageProgressStrip(InlineLandingCalls.reviewStages(candidate, reviewMode, LocalOrbitL10n.current), "$tag:stages")

            if (reviewMode == null) {
                CandidatePolicyAgentBox(candidate, isApproval || candidate.gateVerdict != null, onOpenSession, "$tag:policy-agent")
            } else {
                LandingReviewExplanation(candidate, reviewMode, cardTint)
                if (reviewMode == OwnerReviewMode.COORDINATOR) {
                    val title = review.project?.text("title")?.trim()?.takeIf { it.isNotEmpty() }
                    CoordinatorReviewRow(
                        heading = listOfNotNull(reviewCopy.coordinator, title).joinToString(" · "),
                        detail = reviewCopy.coordinatorWorking,
                        link = review.project?.text("coordinatorSessionId")?.let { id ->
                            { onOpenSession(id) }
                        },
                        linkTitle = reviewCopy.openConversation,
                    )
                }
                if (reviewMode == OwnerReviewMode.QUESTION && question != null) {
                    LandingQuestionBlock(question, review.onAnswer != null, acting, "$tag:question") { itemId, option, answered ->
                        runAction({ review.onAnswer?.invoke(itemId, option) }, answered)
                    }
                }
                if (reviewMode == OwnerReviewMode.OWNER_REVIEW || reviewMode == OwnerReviewMode.UNTRUSTED) {
                    candidate.ownerBriefText?.let { OwnerBriefBlock(it, "$tag:brief") }
                }
            }
            CandidateStepsList(candidate, onOpenSession, now, "$tag:steps", hasCoordinator, foldPassedShell = isApproval)
            if (reviewMode != null) ReviewerFold(candidate, onOpenSession, "$tag:reviewer")
            LandingEvidenceRow(evidence, loadEvidence, "$tag:evidence")

            // Fast-carried or Smart Catch-Up badge if child candidate
            if (candidate.fastCarried) {
                Text(
                    "${candidateCopy.fastCarriedOnto(candidate.targetBranch, candidate.fastCarryFromBaseSha?.take(7), candidate.shortBaseSha)} — ${candidateCopy.fastCarriedRationale}",
                    Modifier
                        .fillMaxWidth()
                        .background(success.copy(alpha = 0.09f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                        .testTag("$tag:fast-carried"),
                    style = MaterialTheme.typography.labelSmall,
                    color = success,
                )
            } else if (candidate.isCatchUp) {
                Text(
                    "⚡ ${candidateCopy.catchUpBanner(candidate.catchUpAttempt.coerceAtLeast(1), candidate.targetBranch)}",
                    Modifier
                        .fillMaxWidth()
                        .background(accent.copy(alpha = 0.09f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                        .testTag("$tag:catchup"),
                    style = MaterialTheme.typography.labelSmall,
                    color = accent,
                )
            }
            if (isQueuedToLand) {
                val queueLine = when {
                    isOwnerQueued -> candidateCopy.approvedQueuedSubtitle(candidate.targetBranch)
                    candidate.isCatchUp -> candidateCopy.queuedPrioritySubtitle(candidate.targetBranch)
                    else -> candidateCopy.queuedWaitingSubtitle(candidate.targetBranch)
                }
                Text(
                    queueLine,
                    Modifier
                        .fillMaxWidth()
                        .background(accent.copy(alpha = 0.08f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                        .testTag("$tag:queued-banner"),
                    style = MaterialTheme.typography.labelSmall,
                    color = muted,
                )
            }
            if (candidate.approvalCarried) {
                Text(
                    candidateCopy.approvalCarried(candidate.candidatePatchDigest?.take(8)),
                    Modifier.testTag("$tag:approval-carried"),
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = success,
                )
            }

            // Footer + inline actions
            if (isApproval) {
                val quiet = reviewMode == OwnerReviewMode.COORDINATOR && !decideMyself
                if (quiet) {
                    FlowRow(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                        itemVerticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(reviewCopy.nothingToDoYet, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = muted)
                        TextButton(
                            onClick = { decideMyself = true },
                            colors = ButtonDefaults.textButtonColors(contentColor = muted),
                            modifier = Modifier.testTag("$tag:decide-myself"),
                        ) { Text("${reviewCopy.decideMyself} ›") }
                    }
                } else {
                    // The tree seal on its own line and the owner's buttons together on the next, so a narrow card never splits them.
                    val unrun = unfinishedInjectionCount(candidate, reviewMode)
                    if (unrun > 0) {
                        Text(reviewCopy.checksDidntRun(unrun), Modifier.testTag("$tag:unrun"), style = MaterialTheme.typography.labelSmall,
                            color = muted)
                    } else {
                        InlineLandingCalls.treeSeal(candidate, LocalOrbitL10n.current)?.let { seal ->
                            Text(
                                "✓ $seal",
                                Modifier.testTag("$tag:verified-tree"),
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                color = success,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                    if (reviewMode != OwnerReviewMode.QUESTION) {
                        FlowRow(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                            itemVerticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (candidate.ownerMayDecline) {
                                OutlinedButton(
                                    onClick = { declineOpen = true },
                                    enabled = !acting && onDecline != null,
                                    modifier = Modifier.testTag("$tag:decline"),
                                ) { Text(reviewCopy.declineEllipsis) }
                            }
                            if (candidate.ownerMayClearInjection) {
                                Button(
                                    onClick = { runAction(onClearInjection) },
                                    enabled = !acting && onClearInjection != null,
                                    modifier = Modifier.testTag("$tag:clear-injection"),
                                ) { Text(reviewCopy.letAgentsContinue) }
                            }
                            if (candidate.approvalQueued) ApprovalQueuedLine("$tag:approval-queued")
                            if (candidate.ownerMayMerge) {
                                Button(
                                    onClick = { runAction(onApprove) },
                                    enabled = !acting && onApprove != null && !candidate.candidateTreeSha.isNullOrBlank(),
                                    modifier = Modifier.testTag("$tag:approve"),
                                ) { Text(candidateCopy.mergeInto(candidate.targetBranch)) }
                            }
                        }
                    }
                }
                if (declineOpen && !quiet && reviewMode != OwnerReviewMode.QUESTION) {
                    LandingDeclineDialog(candidate.targetBranch, acting, { declineOpen = false }) { kind, note ->
                        declineOpen = false
                        runAction({ onDecline?.invoke(it, kind, kind.reason(note)) })
                    }
                }
            } else if (!candidate.isTerminal) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val liveness = if (candidate.isQuiet) {
                        candidateCopy.quietFor(((candidate.quietSeconds ?: 900) / 60).coerceAtLeast(1))
                    } else {
                        candidateCopy.livenessHealthyCompact
                    }
                    val foot = listOfNotNull(
                        candidate.shortTreeSha?.let { candidateCopy.candidateTree(it) },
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
                        ) { Text(candidateCopy.cancel) }
                    }
                }
            }

            actionError?.let { err ->
                Text(err, Modifier.testTag("$tag:error"), style = MaterialTheme.typography.labelSmall, color = danger)
            }
        }
    }
}

/**
 * The conversation's landing card (board docs/mocks/landing-card-compact-popup): title, status pill, the five stage chips,
 * one line and the one action, in every state. A tap anywhere on it, or Details, opens [details] in a bottom sheet.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CompactLandingCandidateCard(
    candidate: ProjectLandingCandidate,
    tag: String,
    callLabel: Boolean,
    now: Instant,
    acting: Boolean,
    actionError: String?,
    reviewMode: OwnerReviewMode?,
    question: LandingReviewQuestion?,
    coordinatorSessionId: String?,
    onOpenSession: (String) -> Unit,
    onApprove: (() -> Unit)?,
    onDecline: ((LandingDeclineKind, String) -> Unit)?,
    onClearInjection: (() -> Unit)?,
    onCancel: (() -> Unit)?,
    modifier: Modifier,
    details: @Composable (close: () -> Unit) -> Unit,
) {
    val accent = MaterialTheme.colorScheme.primary
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    var detailsOpen by rememberSaveable(candidate.id) { mutableStateOf(false) }
    var declineOpen by rememberSaveable(candidate.id) { mutableStateOf(false) }

    val isApproval = candidate.isAwaitingOwner
    val isQueuedToLand = candidate.isQueuedToLand
    val isOwnerQueued = isQueuedToLand && candidate.queuedBy == "OWNER"
    val isApprovalQueued = isApproval && candidate.approvalQueued
    val isDeclined = candidate.state == LandingCandidateStates.DECLINED
    val agentsFixing = candidate.isAgentsFixing
    val tint = when {
        isDeclined || agentsFixing -> muted
        isApprovalQueued || isOwnerQueued -> success
        reviewMode == OwnerReviewMode.UNTRUSTED -> danger
        reviewMode != null -> warning
        candidate.isLanded -> success
        isApproval -> AgentTone
        candidate.isFailed -> danger
        else -> accent
    }
    val elapsed = InlineLandingCalls.durationLabel(candidate.createdAt, candidate.settledAt, now, LocalOrbitL10n.current)
    val heading = when {
        isDeclined -> listOfNotNull("× ${reviewCopy.declinedBy(candidate, LocalAccounts.current.reader)}", candidate.settledAt?.let { OwnerReview.receiptTime(it, now) })
            .joinToString(" · ")
        agentsFixing -> "◐ ${reviewCopy.agentsFixingTitle}"
        reviewMode == OwnerReviewMode.COORDINATOR -> "◐ ${reviewCopy.coordinatorSorting}"
        reviewMode == OwnerReviewMode.QUESTION -> "◆ ${reviewCopy.oneQuestionBeforeLanding(candidate.targetBranch)}"
        reviewMode == OwnerReviewMode.UNTRUSTED -> "◆ ${reviewCopy.untrustedTitle}"
        else -> InlineLandingCalls.compactTitle(candidate, LocalOrbitL10n.current)
    }
    val statusText = when {
        isDeclined -> reviewCopy.declined
        isQueuedToLand && isOwnerQueued -> candidateCopy.approvedQueuedPos(candidate.queuePosition)
        isQueuedToLand -> candidateCopy.queuedToLandPos(candidate.queuePosition, priority = candidate.isCatchUp)
        isApprovalQueued -> reviewCopy.approved
        agentsFixing -> reviewCopy.agentsFixing
        reviewMode == OwnerReviewMode.COORDINATOR -> reviewCopy.coordinatorHandling
        reviewMode != null -> reviewCopy.needsYou
        else -> buildString {
            append(candidateCopy.statePill(candidate.state))
            if ((candidate.isLanded || (!candidate.isTerminal && !isApproval)) && elapsed != null) append(" · $elapsed")
        }
    }
    val shape = RoundedCornerShape(12.dp)

    Column(modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (callLabel) Text(
            buildString {
                append(candidateCopy.toolLabel)
                if (candidate.taskCount > 0) append(" · " + LocalOrbitL10n.current.t(Projects.mergeTaskCount, mapOf("count" to candidate.taskCount)))
            },
            style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
            color = muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Column(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(tint.copy(alpha = 0.06f), shape)
                .border(1.dp, tint.copy(alpha = 0.30f), shape)
                .clickable(role = Role.Button) { detailsOpen = true }
                .padding(12.dp)
                .testTag("$tag:compact"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    buildAnnotatedString {
                        if (reviewMode != null) {
                            withStyle(SpanStyle(color = tint)) { append(heading.take(1)) }
                            append(heading.drop(1))
                        } else {
                            append(heading)
                        }
                    },
                    Modifier.weight(1f).testTag("$tag:title"),
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                StatusPill(statusText, tint, "$tag:status")
            }
            if (!candidate.isLanded && !isDeclined) {
                FiveStageProgressStrip(stages = InlineLandingCalls.reviewStages(candidate, reviewMode, LocalOrbitL10n.current), tag = "$tag:stages")
            }
            // The line keeps the row's width; on a phone Not now and Merge go on their own row below it, so neither the
            // line nor Details is squeezed out and a tap on the card's middle is not a tap on a button.
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (candidate.fastCarried) {
                    Text(
                        candidateCopy.badgeFastCarried,
                        Modifier.testTag("$tag:fast-carried"),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = success,
                    )
                } else if (candidate.isCatchUp) {
                    Text(
                        "⚡ " + LocalOrbitL10n.current.t(Projects.landingCardCatchUpAttempt, mapOf("attempt" to candidate.catchUpAttempt.coerceAtLeast(1).toString())),
                        Modifier.testTag("$tag:catchup"),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = warning,
                    )
                }
                val why = reviewMode?.let { reviewWhy(candidate, it) }
                val line = when {
                    isDeclined -> LandingChatLine.Plain(
                        candidate.shortTreeSha?.let { reviewCopy.treeNothingPushed(it, candidate.targetBranch) }
                            ?: candidateCopy.nothingPushedTo(candidate.targetBranch),
                    )
                    agentsFixing -> LandingChatLine.Plain(reviewCopy.nothingForYouNotInNeedsYou)
                    reviewMode == OwnerReviewMode.UNTRUSTED -> LandingChatLine.Failed(reviewCopy.untrustedLead)
                    reviewMode == OwnerReviewMode.QUESTION && question != null ->
                        LandingChatLine.Lead(reviewCopy.coordinatorAsks, question.text)
                    reviewMode == OwnerReviewMode.OWNER_REVIEW -> candidate.ownerBriefText
                        ?.let { LandingChatLine.Lead(LocalOrbitL10n.current.t(Projects.landingReviewWhatChangesLead), it) }
                        ?: InlineLandingCalls.treeSeal(candidate, LocalOrbitL10n.current)?.let { LandingChatLine.Verified(it) }
                    reviewMode != null -> why?.let { LandingChatLine.Lead(reviewCopy.whyItStopped, it) }
                    else -> InlineLandingCalls.chatLine(candidate, now, LocalOrbitL10n.current)
                }
                val (text, color, mono) = when (line) {
                    null -> Triple("", muted, false)
                    is LandingChatLine.Lead -> Triple("", MaterialTheme.colorScheme.onSurface, false)
                    is LandingChatLine.Running -> Triple(
                        listOfNotNull(line.name, line.duration).joinToString(" · ") +
                            if (line.more > 0) "  ${candidateCopy.moreRunning(line.more)}" else "",
                        accent, false,
                    )
                    is LandingChatLine.Quiet -> Triple(line.text, warning, false)
                    is LandingChatLine.Verified -> Triple("✓ ${line.text}", success, true)
                    is LandingChatLine.Failed -> Triple(line.text, danger, false)
                    is LandingChatLine.Plain -> Triple(line.text, muted, false)
                }
                // A quiet line is a badge, as the board draws it (landing-card-compact-popup, H3).
                val badge = line is LandingChatLine.Quiet
                Box(Modifier.weight(1f)) {
                    Text(
                        if (line is LandingChatLine.Lead) {
                            buildAnnotatedString {
                                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(line.lead) }
                                append(" ${line.text}")
                            }
                        } else {
                            buildAnnotatedString { append(text) }
                        },
                        (if (badge) {
                            Modifier.background(warning.copy(alpha = 0.16f), RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 1.dp)
                        } else {
                            Modifier.fillMaxWidth()
                        }).testTag("$tag:line"),
                        style = MaterialTheme.typography.labelSmall.let {
                            when {
                                mono -> it.copy(fontFamily = FontFamily.Monospace)
                                line is LandingChatLine.Quiet -> it.copy(fontWeight = FontWeight.SemiBold)
                                else -> it
                            }
                        },
                        color = color,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (reviewMode == OwnerReviewMode.COORDINATOR) {
                    coordinatorSessionId?.let { id ->
                        TextButton(
                            onClick = { onOpenSession(id) },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            modifier = Modifier.testTag("$tag:open-conversation"),
                        ) { Text("${reviewCopy.openConversation} ›") }
                    }
                } else if (reviewMode == OwnerReviewMode.QUESTION) {
                    // Answer › below opens the question in Details.
                } else if (!isApproval && !candidate.isTerminal && onCancel != null) {
                    TextButton(
                        onClick = { onCancel() },
                        enabled = !acting,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                        modifier = Modifier.testTag("$tag:cancel"),
                    ) { Text(candidateCopy.cancel) }
                }
                if (reviewMode == OwnerReviewMode.QUESTION) {
                    Button(
                        onClick = { detailsOpen = true },
                        modifier = Modifier.testTag("$tag:answer"),
                    ) { Text("${reviewCopy.answer} ›") }
                } else {
                    TextButton(
                        onClick = { detailsOpen = true },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                        modifier = Modifier.testTag("$tag:details"),
                    ) { Text("${candidateCopy.details} ›") }
                }
            }
            val ownerActs = candidate.ownerMayDecline || candidate.ownerMayClearInjection || candidate.approvalQueued || candidate.ownerMayMerge
            if (isApproval && ownerActs && reviewMode != OwnerReviewMode.COORDINATOR && reviewMode != OwnerReviewMode.QUESTION) {
                FlowRow(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    if (candidate.ownerMayDecline) {
                        OutlinedButton(
                            onClick = { declineOpen = true },
                            enabled = !acting && onDecline != null,
                            modifier = Modifier.testTag("$tag:decline"),
                        ) { Text(reviewCopy.declineEllipsis) }
                    }
                    if (candidate.ownerMayClearInjection) {
                        Button(
                            onClick = { onClearInjection?.invoke() },
                            enabled = !acting && onClearInjection != null,
                            modifier = Modifier.testTag("$tag:clear-injection"),
                        ) { Text(reviewCopy.letAgentsContinue) }
                    }
                    if (candidate.approvalQueued) ApprovalQueuedLine("$tag:approval-queued")
                    if (candidate.ownerMayMerge) {
                        Button(
                            onClick = { onApprove?.invoke() },
                            enabled = !acting && onApprove != null && !candidate.candidateTreeSha.isNullOrBlank(),
                            modifier = Modifier.testTag("$tag:approve"),
                        ) { Text(candidateCopy.mergeInto(candidate.targetBranch)) }
                    }
                }
            }
        }
        actionError?.let { err ->
            Text(err, Modifier.testTag("$tag:error"), style = MaterialTheme.typography.labelSmall, color = danger)
        }
    }

    if (declineOpen && isApproval && onDecline != null) {
        LandingDeclineDialog(candidate.targetBranch, acting, { declineOpen = false }) { kind, note ->
            declineOpen = false
            onDecline(kind, note)
        }
    }

    if (detailsOpen) {
        ModalBottomSheet(
            onDismissRequest = { detailsOpen = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, bottom = 24.dp)
                    .testTag("$tag:details-sheet"),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(candidateCopy.landingDetails, style = MaterialTheme.typography.titleMedium)
                details { detailsOpen = false }
            }
        }
    }
}

/** Tight enough that all five chips fit a phone's width, in the chat card and in the Details sheet, without scrolling. */
@Composable
internal fun FiveStageProgressStrip(stages: List<LandingStageChip>, tag: String) {
    val success = LocalOrbitColors.current.success
    val accent = MaterialTheme.colorScheme.primary
    val danger = MaterialTheme.colorScheme.error
    val warning = LocalOrbitColors.current.needsYou
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    val decision = stages.any { it.state == LandingStageState.DECISION }
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        stages.forEachIndexed { idx, stage ->
            if (idx > 0) {
                Text("→", style = MaterialTheme.typography.labelSmall, color = muted.copy(alpha = 0.6f))
            }
            val (ink, prefix) = when (stage.state) {
                LandingStageState.DONE -> success to "✓ "
                LandingStageState.ACTIVE -> (if (stage.label == candidateCopy.stageApprove) AgentTone else accent) to "↻ "
                LandingStageState.FAILED -> danger to "✕ "
                LandingStageState.DECISION -> warning to "◆ "
                LandingStageState.DECISION_URGENT -> danger to "◆ "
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
                    .padding(horizontal = if (decision) 4.dp else 5.dp, vertical = 3.dp)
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
    val amended = if (isTurn2) emptyList() else candidate.amendedSteps
    val planning = candidate.planningSessionId != null
    if (!planning && note.isNullOrBlank() && plan?.staticDiffFindings.isNullOrEmpty() && amended.isEmpty()) return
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
                "✦ ${if (isTurn2) candidateCopy.policyAgentTurn2 else candidateCopy.policyAgentTurn1}",
                Modifier.weight(1f),
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = AgentTone,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            candidate.policySessionId?.takeIf { it.isNotBlank() }?.let { sessionId ->
                Text(
                    "${if (planning) candidateCopy.watch else candidateCopy.transcript} ›",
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
                LocalOrbitL10n.current.t(Projects.landingCardVerdictLabel, mapOf("verdict" to candidate.gateVerdict.orEmpty())),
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
        // The steps the reviewer replaced stay here as history, struck through, and are never counted.
        amended.forEach { (step, replacedBy) ->
            Text(
                buildAnnotatedString {
                    append("• ")
                    withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { append(step.name) }
                    append(" — ${replacedBy?.let(reviewCopy::replacedByStep) ?: reviewCopy.replacedByReviewer}")
                },
                Modifier.testTag("$tag:amended:${step.id}"),
                style = MaterialTheme.typography.labelSmall,
                color = muted,
            )
        }
    }
}

@Composable
internal fun CandidateStepsList(
    candidate: ProjectLandingCandidate,
    onOpenSession: (String) -> Unit,
    now: Instant,
    tag: String,
    hasCoordinator: Boolean = false,
    foldPassedShell: Boolean = false,
) {
    val steps = candidate.currentSteps
    if (steps.isEmpty()) return
    // Every passed shell check folds into one row; one that fails the same way on main stays on its own row.
    val shellSteps = steps.filter { it.isShell }
    val shell = shellSteps.filter { it.isPassed }.takeIf { passed ->
        foldPassedShell && passed.size >= 2 && shellSteps.all { it.isPassed || it.isPreexisting }
    }.orEmpty()
    // A check that never ran: behind the red above, unrun on an incomplete tree, or to run on the agents' fixed landing.
    val incomplete = candidate.verification == LandingVerification.INCOMPLETE
    val waitText = when {
        candidate.isAgentsFixing -> reviewCopy.didntRunYet
        incomplete -> reviewCopy.didntRun
        else -> reviewCopy.waitsForCheckAbove
    }
    var shellOpen by rememberSaveable(tag) { mutableStateOf(false) }
    val shape = RoundedCornerShape(10.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface, shape)
            .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.22f), shape)
            .testTag(tag),
    ) {
        if (shell.isNotEmpty()) {
            LandingShellFold(shell, shellOpen, { shellOpen = !shellOpen }, "$tag:shell")
        }
        steps.withIndex().filter { shellOpen || it.value !in shell }.forEachIndexed { row, (idx, step) ->
            if (row > 0 || shell.isNotEmpty()) HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.16f))
            CandidateStepRow(
                step = step,
                landingSessionId = candidate.landingSessionId,
                onOpenSession = onOpenSession,
                now = now,
                tag = "$tag:${step.id.ifEmpty { idx.toString() }}",
                noResultLine = LandingNoResult.line(candidate, step, hasCoordinator, LocalOrbitL10n.current),
                waitLine = waitText.takeIf {
                    step.status == LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL ||
                        ((candidate.isAgentsFixing || incomplete) && step.neverRan)
                },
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
    /** [LandingNoResult.line]: set, the check is not the owner's to decide yet — one neutral line, the note folded, no pill. */
    noResultLine: String? = null,
    /** Set on a check that never ran: "Waits for the check above", "Didn't run", or "Didn't run yet · runs on the fixed landing". */
    waitLine: String? = null,
    landingSessionId: String? = null,
) {
    val success = LocalOrbitColors.current.success
    val warning = LocalOrbitColors.current.needsYou
    val danger = MaterialTheme.colorScheme.error
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val waits = waitLine != null
    val handedOver = noResultLine != null && !waits
    // A rule that needs a person's judgment is not a failure: amber ◆ and the full note, never the red ✕ (board frame ⑥).
    val needsDecision = step.needsDecision && !handedOver && !waits
    var noteOpen by rememberSaveable(tag) { mutableStateOf(false) }
    val command = step.spec?.command?.takeIf { step.isShell && it.isNotBlank() }
    var opened by rememberSaveable(tag) { mutableStateOf(false) }

    val (mark, markColor) = when {
        waits -> "○" to muted
        handedOver -> "◇" to muted
        // Fails the same way on main: slate, not red; it does not count against the change (board frame V).
        step.isPreexisting -> "=" to muted
        needsDecision -> "◆" to warning
        step.isPassed -> "✓" to success
        step.isFailed -> "✕" to danger
        step.isRunning -> "↻" to accent
        else -> "○" to muted
    }
    val badgeBg = if (step.isAgentCheck) AgentTone.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceVariant
    val badgeInk = if (step.isAgentCheck) AgentTone else muted
    val duration = if (waits) null else InlineLandingCalls.durationLabel(step.startedAt, step.finishedAt, now, LocalOrbitL10n.current)

    Row(
        Modifier
            .fillMaxWidth()
            .then(if (needsDecision) Modifier.background(warning.copy(alpha = 0.07f)) else Modifier)
            .padding(horizontal = 10.dp, vertical = 8.dp)
            // The whole row answers a press; the chevron is what a screen reader presses.
            .then(if (command != null) Modifier.pointerInput(tag) { detectTapGestures { opened = !opened } } else Modifier)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(mark, Modifier.testTag("$tag:mark"), style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
            color = markColor)
        Text(
            if (step.isAgentCheck) candidateCopy.badgeAgent else candidateCopy.badgeShell,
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
                if (needsDecision) {
                    Box(Modifier.align(Alignment.CenterVertically)) { StatusPill(candidateCopy.needsADecision, warning, "$tag:needs-decision") }
                }
                if (step.isFastCarried) {
                    Box(Modifier.align(Alignment.CenterVertically)) { StatusPill(candidateCopy.badgeFastCarried, success, "$tag:fast-carried") }
                }
                if (step.isPreexisting) {
                    Box(Modifier.align(Alignment.CenterVertically)) { StatusPill(reviewCopy.onMainBadge, muted, "$tag:on-main") }
                }
            }
            if (waitLine != null) {
                Text(waitLine, Modifier.testTag("$tag:sub"), style = MaterialTheme.typography.labelSmall, color = muted)
            } else if (noResultLine != null) {
                Text(noResultLine, Modifier.testTag("$tag:no-result"), style = MaterialTheme.typography.labelSmall, color = muted)
                step.summary?.takeIf { it.isNotBlank() }?.let { note ->
                    Text(
                        "${candidateCopy.verifierNote} ${if (noteOpen) "⌃" else "⌄"}",
                        Modifier.clickable(role = Role.Button) { noteOpen = !noteOpen }.padding(vertical = 2.dp).testTag("$tag:verifier-note"),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = accent,
                    )
                    AnimatedVisibility(noteOpen) {
                        Text(note, Modifier.testTag("$tag:verifier-note:body"), style = MaterialTheme.typography.labelSmall, color = muted)
                    }
                }
            } else if (needsDecision) {
                // The owner decides: the whole note, untruncated.
                (step.summary?.takeIf { it.isNotBlank() } ?: step.why.takeIf { it.isNotBlank() })?.let {
                    Text(it, Modifier.testTag("$tag:sub"), style = MaterialTheme.typography.labelSmall, color = muted)
                }
            } else {
                val baseline = step.baseline
                val origBase = step.originalReceiptBaseSha?.takeIf { it.isNotBlank() }
                val sub = when {
                    step.isFastCarried && origBase != null ->
                        candidateCopy.fastCarriedStepDetail(origBase.take(7))
                    step.isPreexisting -> reviewCopy.failsSameOnMain(
                        baseline?.baseSha7?.takeIf { it.isNotBlank() },
                        baseline?.summary?.trim()?.takeIf { it.isNotEmpty() } ?: step.summary?.trim()?.takeIf { it.isNotEmpty() },
                    )
                    baseline?.outcome == "RUNNING" -> reviewCopy.checkingMain(step.exitCode)
                    step.isQuiet -> candidateCopy.quietFor(((step.quietSeconds ?: 900) / 60).coerceAtLeast(1))
                    !step.summary.isNullOrBlank() -> step.summary
                    step.isShell && !step.spec?.command.isNullOrBlank() -> step.spec!!.command
                    step.isAgentCheck && step.isRunning -> candidateCopy.readOnlyVerifierLive
                    else -> step.why.takeIf { it.isNotBlank() }
                }
                sub?.let {
                    Text(
                        it,
                        Modifier.testTag("$tag:sub"),
                        style = MaterialTheme.typography.labelSmall.copy(
                            fontFamily = if (step.isShell && step.summary.isNullOrBlank() && !step.isPreexisting && baseline == null) {
                                FontFamily.Monospace
                            } else FontFamily.Default,
                        ),
                        color = when {
                            step.isFailed && baseline?.outcome != "RUNNING" -> danger
                            step.isQuiet -> warning
                            else -> muted
                        },
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            duration?.let {
                Text(it, style = MaterialTheme.typography.labelSmall, color = if (step.isRunning) accent else muted)
            }
            val verifierId = step.verifierSessionId
            if (step.isAgentCheck && !verifierId.isNullOrBlank()) {
                val label = if (step.isRunning) candidateCopy.watch else candidateCopy.report
                Text(
                    "$label ›",
                    Modifier.clickable(role = Role.Button) { onOpenSession(verifierId) }.testTag("$tag:action"),
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = accent,
                )
            }
            if (command != null) {
                Text(
                    if (opened) "⌃" else "⌄",
                    Modifier
                        .clickable(role = Role.Button) { opened = !opened }
                        .semantics {
                            contentDescription = step.name
                            if (opened) collapse { opened = false; true } else expand { opened = true; true }
                        }
                        .testTag("$tag:toggle"),
                    style = MaterialTheme.typography.labelLarge,
                    color = muted,
                )
            }
        }
    }
    if (opened && command != null) LandingStepOpened(step, command, landingSessionId, tag)
}

/** One stored evidence picture and the name it was stored under: [image] is scaled down for the card, [bytes] is the stored file. */
internal class LandingEvidencePicture(val image: ImageBitmap, val name: String, val mime: String, val bytes: ByteArray)

/**
 * The card's evidence row ([LandingNoResult.evidence]): a tile per step and text, drawn only once one of its files has loaded as a
 * stored picture — a name with no stored file, or a file that is not a picture, draws nothing. "+N" counts the pictures behind it.
 */
@Composable
internal fun LandingEvidenceRow(
    tiles: List<LandingEvidenceTile>,
    load: (suspend (String) -> LandingEvidencePicture?)?,
    tag: String,
) {
    if (load == null || tiles.isEmpty()) return
    val fileIds = remember(tiles) { tiles.flatMap { it.fileIds }.distinct() }
    var loaded by remember(fileIds, load) { mutableStateOf<Map<String, LandingEvidencePicture?>>(emptyMap()) }
    LaunchedEffect(fileIds, load) {
        for (fileId in fileIds) {
            val picture = try { load(fileId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
            loaded = loaded + (fileId to picture)
        }
    }
    val drawn = tiles.mapNotNull { tile -> tile.fileIds.mapNotNull { loaded[it] }.takeIf { it.isNotEmpty() }?.let { tile to it } }
    if (drawn.isEmpty()) return
    var preview by remember(tiles) { mutableStateOf<Pair<LandingEvidenceTile, List<LandingEvidencePicture>>?>(null) }
    val success = LocalOrbitColors.current.success
    val danger = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        drawn.forEach { (tile, pictures) ->
            val tint = if (tile.failed) danger else success
            val shape = RoundedCornerShape(10.dp)
            Column(
                Modifier
                    .width(172.dp)
                    .clip(shape)
                    .background(tint.copy(alpha = 0.06f), shape)
                    .border(1.dp, tint.copy(alpha = 0.28f), shape)
                    .clickable(role = Role.Button) { preview = tile to pictures }
                    .padding(8.dp)
                    .testTag("$tag:${tile.stepId}"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val cover = pictures.first()
                Image(
                    bitmap = cover.image,
                    contentDescription = cover.name.ifEmpty { tile.caption },
                    alignment = Alignment.TopCenter,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxWidth().height(76.dp).clip(RoundedCornerShape(6.dp)),
                )
                LandingNoResult.tileLabel(pictures.map { it.name }, LocalOrbitL10n.current)?.let {
                    Text(
                        it,
                        Modifier.testTag("$tag:${tile.stepId}:name"),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    tile.caption,
                    Modifier.testTag("$tag:${tile.stepId}:caption"),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (tile.failed) danger else muted,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
    preview?.let { (tile, pictures) ->
        LandingEvidencePreviewDialog(tile, pictures, tag) { preview = null }
    }
}

@Composable
private fun LandingEvidencePreviewDialog(
    tile: LandingEvidenceTile,
    pictures: List<LandingEvidencePicture>,
    tag: String,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        OrbitTheme(darkTheme = true) {
            val pager = rememberPagerState { pictures.size }
            val light = MaterialTheme.colorScheme.onSurface
            val quiet = MaterialTheme.colorScheme.onSurfaceVariant
            var zoomed by remember { mutableStateOf<Int?>(null) }
            Column(
                Modifier
                    .fillMaxSize()
                    .background(Color.Black)
                    .safeDrawingPadding()
                    .testTag("$tag:preview"),
            ) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                    TextButton(onClick = onDismiss, Modifier.align(Alignment.CenterStart).testTag("$tag:preview:done")) {
                        Text(LocalOrbitL10n.current.t(Common.done))
                    }
                    if (pictures.size > 1) {
                        Text(
                            "${pager.currentPage + 1} / ${pictures.size}",
                            Modifier.testTag("$tag:preview:position"),
                            style = MaterialTheme.typography.titleMedium,
                            color = light,
                        )
                    }
                }
                HorizontalPager(pager, Modifier.weight(1f).fillMaxWidth()) { page ->
                    val pic = pictures[page]
                    Box(Modifier.fillMaxSize().padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                        Image(
                            bitmap = pic.image,
                            contentDescription = pic.name.ifEmpty { tile.caption },
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .clickable(role = Role.Button) { zoomed = page }
                                .testTag("$tag:preview:image:$page"),
                        )
                    }
                }
                val current = pictures.getOrNull(pager.currentPage)
                Column(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(max = 140.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    current?.name?.takeIf { it.isNotBlank() }?.let { name ->
                        Text(
                            name,
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = light,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (tile.caption.isNotBlank()) {
                        Text(
                            tile.caption,
                            Modifier.testTag("$tag:preview:caption"),
                            style = MaterialTheme.typography.bodySmall,
                            color = quiet,
                        )
                    }
                }
            }
            val l10n = LocalOrbitL10n.current
            zoomed?.let { page ->
                ImageViewer(
                    pages = pictures.mapIndexed { i, pic ->
                        ImageViewerPage("$i", pic.name.ifEmpty { l10n.t(Projects.landingCardScreenshot) }, pic.mime) { pic.bytes }
                    },
                    startIndex = page,
                    close = { zoomed = null },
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
    val detail = candidateCopy.sandboxDetail(sandbox)
    Text(
        buildAnnotatedString {
            append(candidateCopy.badgeSandbox)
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

/** The card's words in the reader's language (the catalog's `projects.landingCard…` / `landingReview…`). */
private val candidateCopy: LandingCandidateWords
    @Composable @ReadOnlyComposable get() = LandingCandidateWords(LocalOrbitL10n.current)
private val reviewCopy: LandingOwnerReviewWords
    @Composable @ReadOnlyComposable get() = LandingOwnerReviewWords(LocalOrbitL10n.current)
