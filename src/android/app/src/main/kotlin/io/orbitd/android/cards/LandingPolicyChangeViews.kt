package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.landing.LandingPolicyChangeFacts
import io.orbitd.android.core.landing.LandingPolicyCopy
import io.orbitd.android.core.landing.LandingPolicyDiff
import io.orbitd.android.teams.AnswersToStrip
import io.orbitd.android.teams.LocalCardAnswerer
import io.orbitd.android.core.landing.LandingPolicyWords
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.launch

/**
 * Dedicated owner-request card for `LANDING_POLICY_CHANGE` (docs/design/agent-first-landing.md
 * §9.3, §10.3): a coordinator's proposal to edit a project's sealed landing policy. Never a
 * generic Approval card; only the account owner interactively may apply (`POST
 * /owner-requests/:id/apply-landing-policy`) or decline it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LandingPolicyChangeCard(
    request: OwnerRequest,
    store: OwnerRequestStore,
    discuss: ((String) -> Unit)? = null,
    onApplied: () -> Unit = {},
) {
    val tag = "owner-request:${request.id}"
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    val copy = remember(l10n.language) { LandingPolicyWords(l10n) }
    if (!request.pending) {
        val done = request.state == "DONE"
        Column(Modifier.fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().testTag("$tag:resolved").padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    painterResource(if (done) R.drawable.ic_check_circle else R.drawable.ic_x_circle),
                    null,
                    Modifier.size(16.dp),
                    tint = if (done) LocalOrbitColors.current.success else secondary,
                )
                Text(
                    OwnerRequests.outcomeLine(request, "", l10n),
                    Modifier.testTag("$tag:outcome"),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            OwnerRequestDetails(tag) { LandingPolicyChangeAsked(request, tag) }
        }
        return
    }
    val scope = rememberCoroutineScope()
    var declining by remember(request.id) { mutableStateOf(false) }
    var reason by remember(request.id) { mutableStateOf("") }
    var busy by remember(request.id) { mutableStateOf(false) }
    val answersHere = LocalCardAnswerer.current == null
    var failure by remember(request.id) { mutableStateOf<String?>(null) }
    val tone = LocalOrbitColors.current.needsYou
    val shape = RoundedCornerShape(14.dp)

    Column(
        Modifier.fillMaxWidth().testTag(tag)
            .background(tone.copy(alpha = 0.07f), shape)
            .border(1.dp, tone.copy(alpha = 0.30f), shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.size(8.dp).background(tone, RoundedCornerShape(50)))
            Text(
                l10n.t(Sessions.ownerRequestWaitingOnYou),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = tone,
            )
            Spacer(Modifier.weight(1f))
            Text(
                copy.changeTag,
                Modifier.background(tone.copy(alpha = 0.16f), RoundedCornerShape(50))
                    .padding(horizontal = 8.dp, vertical = 2.dp)
                    .testTag("$tag:kind"),
                style = MaterialTheme.typography.labelSmall,
                color = tone,
            )
        }
        Text(
            OwnerRequests.displayTitle(request, l10n),
            Modifier.testTag("$tag:title"),
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
        )
        LandingPolicyChangeAsked(request, tag)
        failure?.let {
            Text(
                l10n.t(Sessions.ownerRequestNotRecordedDetail, mapOf("error" to it)),
                Modifier.testTag("$tag:error"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }
        AnswersToStrip()
        if (declining) {
            OutlinedTextField(
                reason,
                { reason = it.take(2000) },
                Modifier.fillMaxWidth().testTag("$tag:reason"),
                placeholder = { Text(l10n.t(Sessions.ownerRequestDeclinePrompt)) },
                minLines = 2,
                maxLines = 6,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = {
                        busy = true; failure = null
                        scope.launch { failure = store.act { decline(request.id, reason.trim()) }; busy = false }
                    },
                    Modifier.testTag("$tag:decline-send"),
                    enabled = reason.isNotBlank() && !busy && answersHere,
                ) { Text(l10n.t(Sessions.ownerRequestDecline)) }
                TextButton(onClick = { declining = false }, Modifier.testTag("$tag:keep")) {
                    Text(l10n.t(Sessions.ownerRequestKeepIt))
                }
            }
        } else {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Button(
                    onClick = {
                        busy = true; failure = null
                        scope.launch {
                            failure = store.act { applyLandingPolicy(request.id) }
                            if (failure == null) onApplied()
                            busy = false
                        }
                    },
                    Modifier.testTag("$tag:primary"),
                    enabled = !busy && answersHere,
                ) { Text(copy.changePrimary) }
                if (discuss != null) {
                    OutlinedButton(
                        onClick = { discuss(OwnerRequests.chatContext(request) + "\n\n") },
                        Modifier.testTag("$tag:chat"),
                        enabled = !busy && answersHere,
                    ) { Text(l10n.t(Sessions.ownerRequestChat)) }
                }
                TextButton(
                    onClick = { declining = true },
                    Modifier.testTag("$tag:decline"),
                        enabled = !busy && answersHere,
                ) { Text(OwnerRequests.declineLabel(request.kind, l10n)) }
            }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}

/** What was asked: the policy text's change, the proposed settings, and the coordinator's reason. */
@Composable
internal fun LandingPolicyChangeAsked(request: OwnerRequest, tag: String) {
    val l10n = LocalOrbitL10n.current
    val copy = remember(l10n.language) { LandingPolicyWords(l10n) }
    val facts = remember(request) { LandingPolicyChangeFacts.of(request) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val accent = MaterialTheme.colorScheme.primary
    val whyText = facts?.reason?.takeIf { it.isNotBlank() } ?: request.why
    if (facts != null) {
        PolicyTextChange(facts.previousPolicyText, facts.proposedPolicyText, tag)
        facts.proposedAuthority?.let { auth ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    l10n.t(Projects.landingChangeProposedAuthorityLead),
                    style = MaterialTheme.typography.labelMedium,
                    color = secondary,
                )
                Text(
                    copy.authorityLabel(auth),
                    Modifier.testTag("$tag:authority"),
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = accent,
                )
            }
        }
        facts.proposedHardGuardrails?.let { guardrails ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.testTag("$tag:guardrails")) {
                Text(
                    copy.changeGuardrailsLabel,
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = secondary,
                )
                if (guardrails.isEmpty()) {
                    Text(copy.changeNone, style = MaterialTheme.typography.bodySmall, color = secondary)
                } else {
                    guardrails.forEach { g ->
                        val line = if (g.isRequireGithubPr) copy.requireGithubPrLabel
                        else "${g.name.orEmpty()}: ${g.command.orEmpty()}"
                        Text(
                            "• $line",
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontFamily = if (g.isShell) FontFamily.Monospace else FontFamily.Default,
                            ),
                        )
                    }
                }
            }
        }
    }
    // The change comes first; the coordinator's reason for it follows (docs/mocks/landing-policy-diff).
    if (whyText.isNotBlank()) {
        val folds = copy.reasonFolds(whyText)
        var open by remember(request.id) { mutableStateOf(false) }
        Column {
            Text(
                l10n.t(Projects.landingChangeReason, mapOf("text" to whyText)),
                Modifier.testTag("$tag:why"),
                style = MaterialTheme.typography.bodyMedium,
                color = secondary,
                maxLines = if (folds && !open) copy.foldedReasonLines else Int.MAX_VALUE,
                overflow = TextOverflow.Ellipsis,
            )
            if (folds) FoldButton(open, "$tag:why-fold") { open = !open }
        }
    }
}

private enum class PolicyView { CHANGES, PROPOSED, PREVIOUS }

/**
 * The proposed policy text against the one it replaces (docs/mocks/landing-policy-diff): a summary line
 * and only the clauses that change, marked, with the exact proposed and previous texts one switch away.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PolicyTextChange(previous: String, proposed: String, tag: String) {
    val l10n = LocalOrbitL10n.current
    val copy = remember(l10n.language) { LandingPolicyWords(l10n) }
    val diff = remember(previous, proposed, l10n.language) { LandingPolicyDiff.of(previous, proposed, l10n) }
    var view by remember(previous, proposed) { mutableStateOf(PolicyView.CHANGES) }
    var open by remember(previous, proposed) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    if (diff !is LandingPolicyDiff.Changed) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                if (diff == LandingPolicyDiff.First) copy.changeProposedLabel else copy.changeTextUnchanged,
                Modifier.testTag("$tag:summary"),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            )
            if (diff == LandingPolicyDiff.First) {
                Text(copy.changeNoPreviousPolicy, style = MaterialTheme.typography.bodySmall, color = secondary)
            }
            FoldingPolicyBox(proposed, highlight = true, open = open, tag = "$tag:proposed") { open = !open }
        }
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            diff.summary,
            Modifier.testTag("$tag:summary"),
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        )
        val views = listOf(
            PolicyView.CHANGES to copy.changeViewChanges,
            PolicyView.PROPOSED to copy.changeViewProposed,
            PolicyView.PREVIOUS to copy.changeViewPrevious,
        )
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            views.forEachIndexed { i, (each, label) ->
                SegmentedButton(
                    selected = view == each,
                    onClick = { view = each },
                    shape = SegmentedButtonDefaults.itemShape(i, views.size),
                    modifier = Modifier.testTag("$tag:view:${each.name.lowercase()}"),
                    icon = {},
                ) { Text(label, maxLines = 1) }
            }
        }
        when (view) {
            PolicyView.CHANGES -> PolicyBox(marked(diff.clauses), highlight = true, tag = "$tag:changes")
            PolicyView.PROPOSED -> FoldingPolicyBox(proposed, highlight = true, open = open, tag = "$tag:proposed") { open = !open }
            PolicyView.PREVIOUS -> FoldingPolicyBox(previous, highlight = false, open = open, tag = "$tag:previous") { open = !open }
        }
    }
}

/** The changed clauses, one paragraph each, with insertions in green and removals struck through in red. */
@Composable
private fun marked(clauses: List<LandingPolicyDiff.Clause>): AnnotatedString {
    val colors = LocalOrbitColors.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    return buildAnnotatedString {
        clauses.forEachIndexed { index, clause ->
            if (index > 0) append("\n\n")
            clause.runs.forEach { run ->
                when (run.op) {
                    LandingPolicyDiff.Op.KEPT -> append(run.text)
                    LandingPolicyDiff.Op.INSERTED -> withStyle(
                        SpanStyle(background = colors.success.copy(alpha = 0.2f), textDecoration = TextDecoration.Underline),
                    ) { append(run.text) }
                    LandingPolicyDiff.Op.REMOVED -> withStyle(
                        SpanStyle(
                            color = secondary,
                            background = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
                            textDecoration = TextDecoration.LineThrough,
                        ),
                    ) { append(run.text) }
                }
            }
        }
    }
}

/** A whole policy text: cut to a few lines with Show more while it is long and not opened. */
@Composable
private fun FoldingPolicyBox(text: String, highlight: Boolean, open: Boolean, tag: String, onToggle: () -> Unit) {
    val folds = LandingPolicyCopy.policyTextFolds(text)
    Column {
        PolicyBox(
            AnnotatedString(text), highlight, tag,
            maxLines = if (folds && !open) LandingPolicyCopy.foldedPolicyLines else Int.MAX_VALUE,
        )
        if (folds) FoldButton(open, "$tag-fold", onToggle)
    }
}

@Composable
private fun FoldButton(open: Boolean, tag: String, onToggle: () -> Unit) {
    TextButton(onClick = onToggle, Modifier.testTag(tag), contentPadding = PaddingValues(horizontal = 0.dp)) {
        val l10n = LocalOrbitL10n.current
        Text(l10n.t(if (open) Common.showLess else Projects.landingChangeShowMore))
    }
}

@Composable
private fun PolicyBox(body: AnnotatedString, highlight: Boolean, tag: String, maxLines: Int = Int.MAX_VALUE) {
    val accent = MaterialTheme.colorScheme.primary
    val bg = if (highlight) accent.copy(alpha = 0.08f) else MaterialTheme.colorScheme.surface
    val border = if (highlight) accent.copy(alpha = 0.30f) else MaterialTheme.colorScheme.outline.copy(alpha = 0.22f)
    Text(
        body,
        Modifier.fillMaxWidth()
            .background(bg, RoundedCornerShape(10.dp))
            .border(1.dp, border, RoundedCornerShape(10.dp))
            .padding(10.dp)
            .testTag(tag),
        style = MaterialTheme.typography.bodySmall,
        color = if (highlight) Color.Unspecified else MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}
