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
import io.orbitd.android.core.landing.LandingOwnerReviewCopy as ReviewCopy
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant

@Composable
internal fun LandingReviewMeta(candidate: ProjectLandingCandidate) {
    val metadata = listOfNotNull(
        candidate.shortTreeSha?.let(LandingCandidateCopy::candidateTree),
        candidate.shortBaseSha?.let { "base $it" },
        candidate.taskCount.takeIf { it > 0 }?.let { "$it ${if (it == 1) "task" else "tasks"}" },
    ).joinToString(" · ")
    if (metadata.isNotEmpty()) {
        Text(metadata, style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun LandingReviewExplanation(candidate: ProjectLandingCandidate, mode: OwnerReviewMode, tint: Color) {
    if (mode == OwnerReviewMode.QUESTION) return
    val summary = candidate.gateSummary?.trim()?.takeIf { it.isNotEmpty() }
    val (lead, detail) = if (mode == OwnerReviewMode.UNTRUSTED) {
        ReviewCopy.untrustedLead to listOfNotNull(summary, ReviewCopy.untrustedTail).joinToString(" ")
    } else {
        ReviewCopy.whyItStopped to (reviewWhy(candidate, mode) ?: return)
    }
    val message = buildAnnotatedString {
        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(lead) }
        append(" $detail")
    }
    Text(message, Modifier.fillMaxWidth().background(tint.copy(alpha = 0.09f), RoundedCornerShape(8.dp)).padding(8.dp),
        style = MaterialTheme.typography.bodySmall)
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
        Text("C  ${ReviewCopy.coordinatorAsks}", style = MaterialTheme.typography.labelMedium, color = warning)
        Text(question.text, style = MaterialTheme.typography.bodyMedium)
        Column(Modifier.selectableGroup()) {
            question.optionOrder.forEach { index ->
                val option = question.options[index]
                ChoiceRow(option.text("label").orEmpty(), option.text("description"), chosen == index, enabled,
                    recommended = index == question.recommended) { chosen = index }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(question.tree?.let(ReviewCopy::appliesToTree).orEmpty(), Modifier.weight(1f),
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace))
            Button(
                onClick = { chosen?.let { submit(question.itemId, it) { submitted = true } } },
                enabled = enabled && chosen != null,
                modifier = Modifier.testTag("$tag:answer"),
            ) { Text(ReviewCopy.answer) }
        }
    }
}

@Composable
internal fun LandingDeclineDialog(branch: String, acting: Boolean, close: () -> Unit, submit: (LandingDeclineKind, String) -> Unit) {
    var kind by rememberSaveable { mutableStateOf(LandingDeclineKind.NEEDS_CHANGES) }
    var note by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = { if (!acting) close() },
        title = { Text(ReviewCopy.declineTitle) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(ReviewCopy.declineLead(branch))
                Column(Modifier.selectableGroup()) {
                    LandingDeclineKind.entries.forEach { option ->
                        ReviewChoiceRow(option.label, option.hint, kind == option, !acting) { kind = option }
                    }
                }
                OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth().testTag("landing-decline-note"),
                    enabled = !acting, label = { Text(ReviewCopy.declineNote) }, maxLines = 4)
            }
        },
        dismissButton = { TextButton(onClick = close, enabled = !acting) { Text(LandingCandidateCopy.cancel) } },
        confirmButton = {
            TextButton(
                onClick = { submit(kind, note) },
                enabled = !acting,
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) { Text(ReviewCopy.decline) }
        },
    )
}

@Composable
internal fun ReviewerFold(candidate: ProjectLandingCandidate, onOpenSession: (String) -> Unit, tag: String) {
    if (candidate.plan == null && candidate.gateVerdict.isNullOrBlank() && candidate.gateSummary.isNullOrBlank()) return
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    val summary = listOfNotNull(
        candidate.plan?.rationale?.takeIf { it.isNotBlank() }?.let(::firstReviewSentence),
        candidate.gateVerdict?.let { "verdict $it" },
    ).joinToString(" · ")
    Row(Modifier.fillMaxWidth().testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("✦ ${ReviewCopy.reviewerPlanAndSignOff}", style = MaterialTheme.typography.labelMedium, color = AgentTone)
            if (summary.isNotEmpty()) Text(summary, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = { open = !open }) { Text(if (open) "${ReviewCopy.hide} ⌃" else "${ReviewCopy.show} ⌄") }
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
        Text(LandingCandidateCopy.badgeShell, style = MaterialTheme.typography.labelSmall, color = muted)
        Column(Modifier.weight(1f)) {
            Text(ReviewCopy.shellChecksPassed(steps.size), style = MaterialTheme.typography.labelMedium)
            Text(steps.joinToString(" · ") { it.name }, style = MaterialTheme.typography.bodySmall, color = muted,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = toggle, contentPadding = PaddingValues(horizontal = 4.dp)) {
            Text(if (open) "${ReviewCopy.hide} ⌃" else "${ReviewCopy.show} ⌄")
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
        candidate.declineReasonKind == LandingDeclineKind.DO_NOT_LAND.name -> ReviewCopy.coordinatorStopped to ReviewCopy.coordinatorStoppedTail
        candidate.declineReasonKind == LandingDeclineKind.NEEDS_CHANGES.name || replacement != null ->
            ReviewCopy.coordinatorRevising to ReviewCopy.coordinatorRevisingTail
        else -> ReviewCopy.coordinatorNotified to ReviewCopy.coordinatorNotifiedTail
    }
    val time = candidate.settledAt?.let { OwnerReview.receiptTime(it, now) }
    Column(
        Modifier.fillMaxWidth().background(muted.copy(alpha = 0.05f), shape)
            .border(1.dp, muted.copy(alpha = 0.22f), shape).padding(12.dp).testTag("$tag:declined"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(listOfNotNull("× ${ReviewCopy.youDeclined}", time).joinToString(" · "), Modifier.weight(1f).testTag("$tag:title"),
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
            StatusPill(ReviewCopy.declined, muted, "$tag:status")
        }
        candidate.declineReason?.takeIf { it.isNotBlank() }?.let {
            Text("“$it”", style = MaterialTheme.typography.bodySmall, color = muted)
        }
        val link = replacementSession?.let { id -> { onOpenSession(id) } }
            ?: replacement?.let { id -> review.revealReplacement?.let { reveal -> { reveal(id) } } }
        CoordinatorReviewRow(heading, detail, ReviewCopy.newLanding, link)
        if (checksOpen) {
            CandidateStepsList(candidate, onOpenSession, now, "$tag:steps", hasCoordinator, foldPassedShell = true)
            ReviewerFold(candidate, onOpenSession, "$tag:reviewer")
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(candidate.shortTreeSha?.let { ReviewCopy.treeNothingPushed(it, candidate.targetBranch) }
                ?: LandingCandidateCopy.nothingPushedTo(candidate.targetBranch),
                Modifier.weight(1f), style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = muted)
            TextButton(onClick = { checksOpen = !checksOpen }) {
                Text(if (checksOpen) "${ReviewCopy.hideChecks} ⌃" else "${ReviewCopy.showChecks} ⌄")
            }
        }
    }
}
