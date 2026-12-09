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
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.landing.LandingPolicyChangeFacts
import io.orbitd.android.core.landing.LandingPolicyCopy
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
    if (!request.pending) {
        val done = request.state == "DONE"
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
                OwnerRequests.outcomeLine(request, ""),
                Modifier.testTag("$tag:outcome"),
                style = MaterialTheme.typography.bodySmall,
            )
        }
        return
    }
    val scope = rememberCoroutineScope()
    val facts = remember(request) { LandingPolicyChangeFacts.of(request) }
    var declining by remember(request.id) { mutableStateOf(false) }
    var reason by remember(request.id) { mutableStateOf("") }
    var busy by remember(request.id) { mutableStateOf(false) }
    var failure by remember(request.id) { mutableStateOf<String?>(null) }
    val tone = LocalOrbitColors.current.needsYou
    val accent = MaterialTheme.colorScheme.primary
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
                OwnerRequests.waitingOnYou,
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = tone,
            )
            Spacer(Modifier.weight(1f))
            Text(
                LandingPolicyCopy.changeTag,
                Modifier.background(tone.copy(alpha = 0.16f), RoundedCornerShape(50))
                    .padding(horizontal = 8.dp, vertical = 2.dp)
                    .testTag("$tag:kind"),
                style = MaterialTheme.typography.labelSmall,
                color = tone,
            )
        }
        Text(
            request.title,
            Modifier.testTag("$tag:title"),
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
        )
        val whyText = facts?.reason?.takeIf { it.isNotBlank() } ?: request.why
        if (whyText.isNotBlank()) {
            Text(whyText, Modifier.testTag("$tag:why"), style = MaterialTheme.typography.bodyMedium)
        }
        if (facts != null) {
            if (facts.previousPolicyText.isNotBlank()) {
                PolicyDiffBlock(
                    label = LandingPolicyCopy.changeCurrentLabel,
                    body = facts.previousPolicyText,
                    highlight = false,
                    tag = "$tag:previous",
                )
            }
            PolicyDiffBlock(
                label = LandingPolicyCopy.changeProposedLabel,
                body = facts.proposedPolicyText,
                highlight = true,
                tag = "$tag:proposed",
            )
            facts.proposedAuthority?.let { auth ->
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${LandingPolicyCopy.changeAuthorityLabel}:",
                        style = MaterialTheme.typography.labelMedium,
                        color = secondary,
                    )
                    Text(
                        LandingPolicyCopy.authorityLabel(auth),
                        Modifier.testTag("$tag:authority"),
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = accent,
                    )
                }
            }
            facts.proposedHardGuardrails?.let { guardrails ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.testTag("$tag:guardrails")) {
                    Text(
                        LandingPolicyCopy.changeGuardrailsLabel,
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = secondary,
                    )
                    if (guardrails.isEmpty()) {
                        Text(LandingPolicyCopy.changeNone, style = MaterialTheme.typography.bodySmall, color = secondary)
                    } else {
                        guardrails.forEach { g ->
                            val line = if (g.isRequireGithubPr) LandingPolicyCopy.requireGithubPrLabel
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
        failure?.let {
            Text(
                "${OwnerRequests.notRecorded}: $it",
                Modifier.testTag("$tag:error"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }
        if (declining) {
            OutlinedTextField(
                reason,
                { reason = it.take(2000) },
                Modifier.fillMaxWidth().testTag("$tag:reason"),
                placeholder = { Text(OwnerRequests.declineReason) },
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
                    enabled = reason.isNotBlank() && !busy,
                ) { Text(OwnerRequests.decline) }
                TextButton(onClick = { declining = false }, Modifier.testTag("$tag:keep")) {
                    Text(OwnerRequests.keepIt)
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
                    enabled = !busy,
                ) { Text(LandingPolicyCopy.changePrimary) }
                if (discuss != null) {
                    OutlinedButton(
                        onClick = { discuss(OwnerRequests.chatContext(request) + "\n\n") },
                        Modifier.testTag("$tag:chat"),
                        enabled = !busy,
                    ) { Text(OwnerRequests.chatAction) }
                }
                TextButton(
                    onClick = { declining = true },
                    Modifier.testTag("$tag:decline"),
                    enabled = !busy,
                ) { Text(OwnerRequests.declineLabel(request.kind)) }
            }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}

@Composable
private fun PolicyDiffBlock(label: String, body: String, highlight: Boolean, tag: String) {
    val accent = MaterialTheme.colorScheme.primary
    val bg = if (highlight) accent.copy(alpha = 0.08f) else MaterialTheme.colorScheme.surface
    val border = if (highlight) accent.copy(alpha = 0.30f) else MaterialTheme.colorScheme.outline.copy(alpha = 0.22f)
    Column(
        Modifier.fillMaxWidth()
            .background(bg, RoundedCornerShape(10.dp))
            .border(1.dp, border, RoundedCornerShape(10.dp))
            .padding(10.dp)
            .testTag(tag),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            label.uppercase(),
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = if (highlight) accent else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(body, style = MaterialTheme.typography.bodySmall)
    }
}
