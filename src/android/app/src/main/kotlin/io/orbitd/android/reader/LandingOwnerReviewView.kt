package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.cards.ChoiceRow
import io.orbitd.android.cards.ReviewChoiceRow
import io.orbitd.android.core.cards.OwnerReview
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant

@Composable
internal fun LandingReviewMeta(candidate: ProjectLandingCandidate) {
    val metadata = listOfNotNull(
        candidate.shortTreeSha?.let(candidateCopy::candidateTree),
        candidate.shortBaseSha?.let { LocalOrbitL10n.current.t(Projects.landingCardBase, mapOf("sha" to it)) },
        candidate.taskCount.takeIf { it > 0 }?.let { LocalOrbitL10n.current.t(Projects.mergeTaskCount, mapOf("count" to it)) },
    ).joinToString(" · ")
    if (metadata.isNotEmpty()) {
        Text(metadata, style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * The banner under the stage strip: untrusted content (E1/E2, with the checks E2 never ran) or why the coordinator holds it (C).
 * The owner's decision (N1) has none: what it needs is "What changes for you", and the reviewer's reasoning is in its fold.
 */
@Composable
internal fun LandingReviewExplanation(candidate: ProjectLandingCandidate, mode: OwnerReviewMode, tint: Color) {
    if (mode == OwnerReviewMode.QUESTION || mode == OwnerReviewMode.OWNER_REVIEW) return
    val summary = candidate.gateSummary?.trim()?.takeIf { it.isNotEmpty() }
    val (lead, detail) = if (mode == OwnerReviewMode.UNTRUSTED) {
        val unrun = unfinishedInjectionCount(candidate, mode)
        reviewCopy.untrustedLead to listOfNotNull(
            summary,
            reviewCopy.untrustedTail,
            if (unrun > 0) LocalOrbitL10n.current.t(Projects.landingReviewUnfinished, mapOf("count" to unrun)) else null,
        ).joinToString(" ")
    } else {
        reviewCopy.whyItStopped to (reviewWhy(candidate, mode) ?: return)
    }
    val message = buildAnnotatedString {
        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(lead) }
        append(" $detail")
    }
    Text(message, Modifier.fillMaxWidth().background(tint.copy(alpha = 0.09f), RoundedCornerShape(8.dp)).padding(8.dp),
        style = MaterialTheme.typography.bodySmall)
}

/** E2: the checks an untrusted landing never ran (its verification INCOMPLETE), 0 otherwise. */
internal fun unfinishedInjectionCount(candidate: ProjectLandingCandidate, mode: OwnerReviewMode?): Int =
    if (mode == OwnerReviewMode.UNTRUSTED && candidate.verification == LandingVerification.INCOMPLETE) {
        candidate.currentSteps.count { it.neverRan }
    } else 0

/** N1 · "What changes for you": the reviewer's brief for the owner, in owner terms. */
@Composable
internal fun OwnerBriefBlock(brief: String, tag: String) {
    val accent = MaterialTheme.colorScheme.primary
    Column(
        Modifier.fillMaxWidth().background(accent.copy(alpha = 0.05f), RoundedCornerShape(10.dp))
            .border(1.dp, accent.copy(alpha = 0.35f), RoundedCornerShape(10.dp)).padding(10.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(reviewCopy.whatChangesForYou, Modifier.testTag("$tag:head"),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = accent)
        Text(brief, Modifier.testTag("$tag:body"), style = MaterialTheme.typography.bodySmall)
    }
}

/** An approval recorded while another landing holds the line: it lands when the line frees, so there is no Merge to press. */
@Composable
internal fun ApprovalQueuedLine(tag: String) {
    Text(
        "✓ ${reviewCopy.approvedWaitsForLine}",
        Modifier.testTag(tag),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
        color = LocalOrbitColors.current.success,
    )
}

/** A landing a newer one took over (superseded): "This landing moved on", one line and "Newer landing ›", no buttons. */
@Composable
internal fun MovedOnLandingCard(
    candidate: ProjectLandingCandidate,
    review: LandingReviewContext,
    onOpenSession: (String) -> Unit,
    modifier: Modifier,
    tag: String,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(12.dp)
    val replacement = candidate.replacedByCandidateId
    var replacementSession by remember(replacement) { mutableStateOf<String?>(null) }
    LaunchedEffect(replacement, review.replacementSession) {
        replacementSession = replacement?.let { review.replacementSession?.invoke(it) }
    }
    val link = replacementSession?.let { id -> { onOpenSession(id) } }
        ?: replacement?.let { id -> review.revealReplacement?.let { reveal -> { reveal(id) } } }
    Column(
        modifier.fillMaxWidth().background(muted.copy(alpha = 0.05f), shape)
            .border(1.dp, muted.copy(alpha = 0.22f), shape).padding(12.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("↷ ${reviewCopy.movedOn}", Modifier.testTag("$tag:title"),
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
        Row(Modifier.fillMaxWidth().testTag("$tag:moved-on"), verticalAlignment = Alignment.CenterVertically) {
            val pushed = candidate.shortTreeSha?.let { reviewCopy.treeNothingPushed(it, candidate.targetBranch) }
                ?: candidateCopy.nothingPushedTo(candidate.targetBranch)
            Text("${reviewCopy.movedOnLine} $pushed", Modifier.weight(1f).testTag("$tag:line"),
                style = MaterialTheme.typography.labelSmall, color = muted)
            if (link != null) {
                TextButton(onClick = link, contentPadding = PaddingValues(horizontal = 4.dp), modifier = Modifier.testTag("$tag:newer-landing")) {
                    Text("${reviewCopy.newerLanding} ›", style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }
}

/**
 * F · Agents are fixing a check before this can land (`FAILED` · `VERIFICATION_INCOMPLETE`): the coordinator or the author's session
 * holds it, so it is not an owner card: no buttons, nothing pushed, and the checks that never ran wait for the fixed landing.
 */
@Composable
internal fun AgentsFixingLandingCard(
    candidate: ProjectLandingCandidate,
    now: Instant,
    hasCoordinator: Boolean,
    review: LandingReviewContext,
    onOpenSession: (String) -> Unit,
    tag: String,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(12.dp)
    val coordinatorSessionId = review.project?.text("coordinatorSessionId")
    val projectName = review.project?.text("name")?.trim()?.takeIf { it.isNotEmpty() }
    val steps = candidate.currentSteps
    val fixing = steps.firstOrNull { it.isFailed }
    Column(
        Modifier.fillMaxWidth().background(muted.copy(alpha = 0.05f), shape)
            .border(1.dp, muted.copy(alpha = 0.22f), shape).padding(12.dp).testTag("$tag:agents-fixing"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("◐ ${reviewCopy.agentsFixingTitle}", Modifier.weight(1f).testTag("$tag:title"),
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
            StatusPill(reviewCopy.agentsFixing, muted, "$tag:status")
        }
        Text(
            listOfNotNull(candidate.shortTreeSha?.let(candidateCopy::candidateTree), candidateCopy.nothingPushedTo(candidate.targetBranch))
                .joinToString(" · "),
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = muted,
        )
        CoordinatorReviewRow(
            heading = listOfNotNull(if (coordinatorSessionId != null) reviewCopy.coordinator else reviewCopy.agents, projectName)
                .joinToString(" · "),
            detail = reviewCopy.agentsFixingLine(fixing?.name, steps.count { it.neverRan }),
            linkTitle = reviewCopy.openConversation,
            link = coordinatorSessionId?.let { id -> { onOpenSession(id) } },
        )
        CandidateStepsList(candidate, onOpenSession, now, "$tag:steps", hasCoordinator, foldPassedShell = true)
        ReviewerFold(candidate, onOpenSession, "$tag:reviewer")
        Text(reviewCopy.nothingForYouNotInNeedsYou, Modifier.testTag("$tag:foot"), style = MaterialTheme.typography.labelSmall, color = muted)
    }
}

/** "Why it stopped": the gate's summary, else the deciding step's note (its first sentence while the coordinator holds it). */
internal fun reviewWhy(candidate: ProjectLandingCandidate, mode: OwnerReviewMode): String? {
    candidate.gateSummary?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    val stepNote = candidate.plan?.steps?.firstOrNull { it.needsDecision }?.summary?.trim()?.takeIf { it.isNotEmpty() }
    return if (mode == OwnerReviewMode.COORDINATOR) stepNote?.let(::firstReviewSentence) else stepNote
}

private fun firstReviewSentence(text: String) = text.trim().split(Regex("(?<=[.!?])\\s+"), limit = 2).first()

@Composable
internal fun CoordinatorReviewRow(
    heading: String,
    detail: String,
    linkTitle: String? = null,
    link: (() -> Unit)? = null,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("C", Modifier.background(AgentTone.copy(alpha = 0.12f), RoundedCornerShape(50)).padding(6.dp),
            style = MaterialTheme.typography.labelMedium, color = AgentTone)
        Column(Modifier.weight(1f)) {
            Text(heading, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold))
            Text(detail, style = MaterialTheme.typography.bodySmall, color = muted)
        }
        if (link != null && linkTitle != null) {
            TextButton(onClick = link, contentPadding = PaddingValues(horizontal = 4.dp)) {
                Text("$linkTitle ›", style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
internal fun LandingQuestionBlock(
    question: LandingReviewQuestion,
    canAnswer: Boolean,
    acting: Boolean,
    tag: String,
    submit: (String, Int, () -> Unit) -> Unit,
) {
    var chosen by rememberSaveable(question.itemId) { mutableStateOf(question.recommended) }
    var submitted by rememberSaveable(question.itemId) { mutableStateOf(false) }
    val enabled = !acting && !submitted && canAnswer
    val warning = LocalOrbitColors.current.needsYou
    Column(
        Modifier.fillMaxWidth().background(warning.copy(alpha = 0.06f), RoundedCornerShape(8.dp))
            .padding(8.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text("C  ${reviewCopy.coordinatorAsks}", style = MaterialTheme.typography.labelMedium, color = warning)
        Text(question.text, style = MaterialTheme.typography.bodyMedium)
        Column(Modifier.selectableGroup()) {
            question.optionOrder.forEach { index ->
                val option = question.options[index]
                ChoiceRow(option.text("label").orEmpty(), option.text("description"), chosen == index, enabled,
                    recommended = index == question.recommended) { chosen = index }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(question.tree?.let(reviewCopy::appliesToTree).orEmpty(), Modifier.weight(1f),
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace))
            Button(
                onClick = { chosen?.let { submit(question.itemId, it) { submitted = true } } },
                enabled = enabled && chosen != null,
                modifier = Modifier.testTag("$tag:answer"),
            ) { Text(reviewCopy.answer) }
        }
    }
}

@Composable
internal fun LandingDeclineDialog(branch: String, acting: Boolean, close: () -> Unit, submit: (LandingDeclineKind, String) -> Unit) {
    var kind by rememberSaveable { mutableStateOf(LandingDeclineKind.NEEDS_CHANGES) }
    var note by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = { if (!acting) close() },
        title = { Text(reviewCopy.declineTitle) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(reviewCopy.declineLead(branch))
                Column(Modifier.selectableGroup()) {
                    LandingDeclineKind.entries.forEach { option ->
                        val (label, hint) = reviewCopy.declineKind(option)
                        ReviewChoiceRow(label, hint, kind == option, !acting) { kind = option }
                    }
                }
                OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth().testTag("landing-decline-note"),
                    enabled = !acting, label = { Text(reviewCopy.declineNote) }, maxLines = 4)
            }
        },
        dismissButton = { TextButton(onClick = close, enabled = !acting) { Text(candidateCopy.cancel) } },
        confirmButton = {
            TextButton(
                onClick = { submit(kind, note) },
                enabled = !acting,
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) { Text(reviewCopy.decline) }
        },
    )
}

@Composable
internal fun ReviewerFold(candidate: ProjectLandingCandidate, onOpenSession: (String) -> Unit, tag: String) {
    if (candidate.plan == null && candidate.gateVerdict.isNullOrBlank() && candidate.gateSummary.isNullOrBlank()) return
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    val summary = listOfNotNull(
        candidate.plan?.rationale?.takeIf { it.isNotBlank() }?.let(::firstReviewSentence),
        candidate.gateVerdict?.let { LocalOrbitL10n.current.t(Projects.landingCardVerdictClause, mapOf("verdict" to it)) },
    ).joinToString(" · ")
    Row(Modifier.fillMaxWidth().testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("✦ ${reviewCopy.reviewerPlanAndSignOff}", style = MaterialTheme.typography.labelMedium, color = AgentTone)
            if (summary.isNotEmpty()) Text(summary, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = { open = !open }) { Text(if (open) "${reviewCopy.hide} ⌃" else "${reviewCopy.show} ⌄") }
    }
    if (open) {
        CandidatePolicyAgentBox(candidate, false, onOpenSession, "$tag:plan")
        CandidatePolicyAgentBox(candidate, true, onOpenSession, "$tag:sign-off")
    }
}

@Composable
internal fun LandingShellFold(steps: List<ProjectLandingPlanStep>, open: Boolean, toggle: () -> Unit, tag: String) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp).testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("✓", color = LocalOrbitColors.current.success)
        Text(candidateCopy.badgeShell, style = MaterialTheme.typography.labelSmall, color = muted)
        Column(Modifier.weight(1f)) {
            Text(reviewCopy.shellChecksPassed(steps.size), style = MaterialTheme.typography.labelMedium)
            Text(steps.joinToString(" · ") { it.name }, style = MaterialTheme.typography.bodySmall, color = muted,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = toggle, contentPadding = PaddingValues(horizontal = 4.dp)) {
            Text(if (open) "${reviewCopy.hide} ⌃" else "${reviewCopy.show} ⌄")
        }
    }
}

@Composable
internal fun DeclinedLandingReceipt(
    candidate: ProjectLandingCandidate,
    now: Instant,
    hasCoordinator: Boolean,
    review: LandingReviewContext,
    onOpenSession: (String) -> Unit,
    tag: String,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(12.dp)
    val replacement = candidate.replacedByCandidateId
    var replacementSession by remember(replacement) { mutableStateOf<String?>(null) }
    LaunchedEffect(replacement, review.replacementSession) {
        replacementSession = replacement?.let { review.replacementSession?.invoke(it) }
    }
    var checksOpen by rememberSaveable(candidate.id) { mutableStateOf(false) }
    val (heading, detail) = when {
        candidate.declineReasonKind == LandingDeclineKind.DO_NOT_LAND.name -> reviewCopy.coordinatorStopped to reviewCopy.coordinatorStoppedTail
        candidate.declineReasonKind == LandingDeclineKind.NEEDS_CHANGES.name || replacement != null ->
            reviewCopy.coordinatorRevising to reviewCopy.coordinatorRevisingTail
        else -> reviewCopy.coordinatorNotified to reviewCopy.coordinatorNotifiedTail
    }
    val time = candidate.settledAt?.let { OwnerReview.receiptTime(it, now) }
    Column(
        Modifier.fillMaxWidth().background(muted.copy(alpha = 0.05f), shape)
            .border(1.dp, muted.copy(alpha = 0.22f), shape).padding(12.dp).testTag("$tag:declined"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(listOfNotNull("× ${reviewCopy.declinedBy(candidate, LocalAccounts.current.reader)}", time).joinToString(" · "), Modifier.weight(1f).testTag("$tag:title"),
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
            StatusPill(reviewCopy.declined, muted, "$tag:status")
        }
        candidate.declineReason?.takeIf { it.isNotBlank() }?.let {
            Text("“${reviewCopy.recordedReason(it)}”", style = MaterialTheme.typography.bodySmall, color = muted)
        }
        val link = replacementSession?.let { id -> { onOpenSession(id) } }
            ?: replacement?.let { id -> review.revealReplacement?.let { reveal -> { reveal(id) } } }
        CoordinatorReviewRow(heading, detail, reviewCopy.newLanding, link)
        if (checksOpen) {
            CandidateStepsList(candidate, onOpenSession, now, "$tag:steps", hasCoordinator, foldPassedShell = true)
            ReviewerFold(candidate, onOpenSession, "$tag:reviewer")
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(candidate.shortTreeSha?.let { reviewCopy.treeNothingPushed(it, candidate.targetBranch) }
                ?: candidateCopy.nothingPushedTo(candidate.targetBranch),
                Modifier.weight(1f), style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = muted)
            TextButton(onClick = { checksOpen = !checksOpen }) {
                Text(if (checksOpen) "${reviewCopy.hideChecks} ⌃" else "${reviewCopy.showChecks} ⌄")
            }
        }
    }
}

/** The review's words in the reader's language (the catalog's `projects.landingCard…` / `landingReview…`). */
private val candidateCopy: LandingCandidateWords
    @Composable @ReadOnlyComposable get() = LandingCandidateWords(LocalOrbitL10n.current)
private val reviewCopy: LandingOwnerReviewWords
    @Composable @ReadOnlyComposable get() = LandingOwnerReviewWords(LocalOrbitL10n.current)
