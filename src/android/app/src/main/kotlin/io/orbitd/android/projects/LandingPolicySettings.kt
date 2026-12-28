package io.orbitd.android.projects

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.landing.HardGuardrailSpec
import io.orbitd.android.core.landing.LandingAuthorities
import io.orbitd.android.core.landing.LandingPolicyCopy
import io.orbitd.android.core.landing.LandingPolicyWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.landing.ProjectLandingPolicy
import io.orbitd.android.core.landing.UpdateProjectLandingPolicyBody
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * Project Settings -> `LANDING` (docs/design/agent-first-landing.md §11.1, D1, R6;
 * mockup 01-settings-before-after.png):
 *  - Target branch selector + transport chip (`Direct push · PR fallback`, `GitHub PR`, or `Push as me`)
 *  - Into `<branch>` segmented `[ Automatic | Ask me ]`
 *  - Editable Landing policy card with `Your policy` badge and `Edit policy`
 *  - Collapsed optional `Hard guardrails` (`None ›` by default, D1)
 *  - Zero `Escalate after`, zero `Landing check` 3-way toggle, zero static timeouts.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun LandingPolicySettingsSection(
    policy: ProjectLandingPolicy,
    integration: JsonObject?,
    now: Instant,
    enabled: Boolean,
    updatePolicy: suspend (UpdateProjectLandingPolicyBody) -> String?,
) {
    val scope = rememberCoroutineScope()
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val target = policy.targetBranch
    val l10n = LocalOrbitL10n.current
    val transportLabel = remember(policy, integration, l10n.language) { transportChipLabel(policy, integration, LandingPolicyWords(l10n)) }

    var pickingTarget by remember { mutableStateOf(false) }
    var editingPolicy by remember(policy.policyRevision) { mutableStateOf(false) }
    var policyDraft by remember(policy.policyRevision, policy.policyText) { mutableStateOf(policy.policyText) }
    var guardrailsOpen by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun submit(body: UpdateProjectLandingPolicyBody, onSuccess: () -> Unit = {}) {
        if (saving || !enabled) return
        saving = true
        error = null
        scope.launch {
            try {
                val failure = updatePolicy(body)
                if (failure == null) onSuccess() else error = failure
            } finally {
                saving = false
            }
        }
    }

    Column(Modifier.fillMaxWidth().testTag("project-landing-settings"), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text(
            policyCopy.sectionTitle,
            Modifier.testTag("project-landing-heading"),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = muted,
        )

        // 1. Target branch + transport chip
        Column(Modifier.fillMaxWidth().testTag("project-landing-target"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(policyCopy.targetLabel, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.35f), RoundedCornerShape(8.dp))
                        .clickable(enabled = enabled && !saving, role = Role.Button) { pickingTarget = true }
                        .padding(horizontal = 12.dp, vertical = 7.dp)
                        .testTag("project-landing-target-branch"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(target, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("▾", color = muted, style = MaterialTheme.typography.labelMedium)
                }
                Text(
                    transportLabel,
                    Modifier
                        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(50))
                        .padding(horizontal = 10.dp, vertical = 5.dp)
                        .testTag("project-landing-transport-chip"),
                    style = MaterialTheme.typography.labelMedium,
                    color = muted,
                    maxLines = 1,
                )
            }
            Text(policyCopy.topologyHint, style = MaterialTheme.typography.labelMedium, color = muted)
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.18f))

        // 2. Into <target>: [ Automatic | Ask me ]
        Column(Modifier.fillMaxWidth().testTag("project-landing-authority"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(policyCopy.intoTarget(target), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
            AuthoritySegmentedControl(
                selectedAuthority = policy.authority,
                enabled = enabled && !saving,
                onSelect = { next ->
                    if (next != policy.authority) {
                        submit(UpdateProjectLandingPolicyBody(authority = next))
                    }
                },
            )
            Text(
                if (policy.isAutomatic) policyCopy.automaticHint else policyCopy.askMeHint,
                Modifier.testTag("project-landing-authority-hint"),
                style = MaterialTheme.typography.labelMedium,
                color = muted,
            )
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.18f))

        // 3. Landing policy card + inline editor
        Column(Modifier.fillMaxWidth().testTag("project-landing-policy"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(policyCopy.landingPolicyLabel, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
            if (editingPolicy) {
                OutlinedTextField(
                    value = policyDraft,
                    onValueChange = { policyDraft = it },
                    modifier = Modifier.fillMaxWidth().testTag("project-landing-policy-input"),
                    enabled = enabled && !saving,
                    placeholder = { Text(policyCopy.policyPlaceholder) },
                    minLines = 4,
                    maxLines = 12,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            submit(UpdateProjectLandingPolicyBody(policyText = policyDraft.trim())) {
                                editingPolicy = false
                            }
                        },
                        enabled = enabled && !saving && policyDraft.trim() != policy.policyText.trim(),
                        modifier = Modifier.testTag("project-landing-policy-save"),
                    ) { Text(policyCopy.savePolicy) }
                    OutlinedButton(
                        onClick = {
                            policyDraft = policy.policyText
                            editingPolicy = false
                        },
                        enabled = !saving,
                        modifier = Modifier.testTag("project-landing-policy-cancel"),
                    ) { Text(policyCopy.cancel) }
                }
            } else {
                val cardShape = RoundedCornerShape(10.dp)
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.surface, cardShape)
                        .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.25f), cardShape)
                        .padding(12.dp)
                        .testTag("project-landing-policy-card"),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (policy.policyText.isBlank()) {
                        Text(policyCopy.policyEmpty, style = MaterialTheme.typography.bodySmall, color = muted)
                    } else {
                        Text(policy.policyText, Modifier.testTag("project-landing-policy-text"), style = MaterialTheme.typography.bodySmall)
                    }
                }
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        policyCopy.yourPolicyBadge,
                        Modifier
                            .background(accent.copy(alpha = 0.12f), RoundedCornerShape(50))
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                            .testTag("project-landing-policy-badge"),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = accent,
                    )
                    val confirmedLabel = remember(policy.confirmedAt, policy.policyRevision, now, l10n.language) {
                        confirmedStatusLine(policy, now, l10n)
                    }
                    Text(
                        confirmedLabel,
                        Modifier.weight(1f).testTag("project-landing-policy-confirmed"),
                        style = MaterialTheme.typography.labelSmall,
                        color = muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    TextButton(
                        onClick = {
                            policyDraft = policy.policyText
                            editingPolicy = true
                        },
                        enabled = enabled && !saving,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                        modifier = Modifier.testTag("project-landing-policy-edit"),
                    ) { Text(policyCopy.editPolicy) }
                }
            }
            Text(policyCopy.policyWikiHint, style = MaterialTheme.typography.labelMedium, color = muted)
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.18f))

        // 4. Hard guardrails (collapsed by default: None ›, D1)
        HardGuardrailsDisclosure(
            policy = policy,
            expanded = guardrailsOpen,
            enabled = enabled && !saving,
            onToggle = { guardrailsOpen = !guardrailsOpen },
            onSave = { nextGuardrails ->
                submit(UpdateProjectLandingPolicyBody(hardGuardrails = nextGuardrails)) {
                    guardrailsOpen = false
                }
            },
        )

        error?.let {
            Text(it, Modifier.testTag("project-landing-error"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
        }
    }

    if (pickingTarget) {
        MainBranchPicker(
            value = target,
            branches = ProjectMainBranch.branches(integration),
            remembered = ProjectMainBranch.lastChoice(integration)?.branch,
            tag = "project-landing-target",
            close = { pickingTarget = false },
        ) { chosen ->
            pickingTarget = false
            if (chosen != target) {
                submit(UpdateProjectLandingPolicyBody(upstreamRef = RunSettings.mainBranchRef(chosen)))
            }
        }
    }
}

@Composable
private fun AuthoritySegmentedControl(
    selectedAuthority: String,
    enabled: Boolean,
    onSelect: (String) -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    val accent = MaterialTheme.colorScheme.primary
    val options = listOf(
        LandingAuthorities.AUTOMATIC to policyCopy.automatic,
        LandingAuthorities.ASK_OWNER to policyCopy.askMe,
    )
    Row(
        Modifier
            .clip(shape)
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f), shape)
            .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.25f), shape)
            .padding(3.dp)
            .testTag("project-landing-authority-toggle"),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        options.forEach { (value, label) ->
            val active = selectedAuthority == value
            Box(
                Modifier
                    .clip(RoundedCornerShape(7.dp))
                    .background(if (active) MaterialTheme.colorScheme.surface else Color.Transparent)
                    .then(if (active) Modifier.border(1.dp, accent.copy(alpha = 0.5f), RoundedCornerShape(7.dp)) else Modifier)
                    .clickable(enabled = enabled, role = Role.RadioButton) { onSelect(value) }
                    .semantics { selected = active }
                    .padding(horizontal = 16.dp, vertical = 7.dp)
                    .testTag("project-landing-authority:$value"),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (active) accent else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun HardGuardrailsDisclosure(
    policy: ProjectLandingPolicy,
    expanded: Boolean,
    enabled: Boolean,
    onToggle: () -> Unit,
    onSave: (List<HardGuardrailSpec>) -> Unit,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val accent = MaterialTheme.colorScheme.primary
    val shape = RoundedCornerShape(10.dp)
    val summary = policyCopy.guardrailSummary(policy.effectiveGuardrailCount, policy.legacyMergeCheckGuardrail != null)

    var requirePr by remember(policy.policyRevision, policy.hardGuardrails) { mutableStateOf(policy.hasRequireGithubPr) }
    var shells by remember(policy.policyRevision, policy.hardGuardrails) { mutableStateOf(policy.shellGuardrails) }
    var newName by remember { mutableStateOf("") }
    var newCommand by remember { mutableStateOf("") }

    Column(Modifier.fillMaxWidth().testTag("project-landing-guardrails"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(policyCopy.hardGuardrailsLabel, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
        Column(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.30f), shape)
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.25f), shape),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable(enabled = enabled, role = Role.Button, onClick = onToggle)
                    .padding(horizontal = 12.dp, vertical = 12.dp)
                    .testTag("project-landing-guardrails-toggle"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    policyCopy.hardGuardrailsSub,
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall,
                    color = muted,
                )
                Text(
                    "$summary ${if (expanded) "⌄" else "›"}",
                    Modifier.testTag("project-landing-guardrails-summary"),
                    style = MaterialTheme.typography.labelLarge,
                    color = if (policy.effectiveGuardrailCount > 0) accent else muted,
                )
            }

            if (expanded) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.18f))
                Column(
                    Modifier.fillMaxWidth().padding(12.dp).testTag("project-landing-guardrails-editor"),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    policy.legacyMergeCheckGuardrail?.let { legacy ->
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .background(LocalOrbitColors.current.needsYou.copy(alpha = 0.08f), RoundedCornerShape(8.dp))
                                .padding(10.dp)
                                .testTag("project-landing-guardrail-legacy"),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                policyCopy.legacyGuardrailBadge,
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = LocalOrbitColors.current.needsYou,
                            )
                            Text(
                                legacy.command.orEmpty(),
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            )
                        }
                    }

                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clickable(enabled = enabled, role = Role.Checkbox) { requirePr = !requirePr }
                            .testTag("project-landing-guardrail-pr"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Checkbox(checked = requirePr, onCheckedChange = null, enabled = enabled)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(policyCopy.requireGithubPrLabel, style = MaterialTheme.typography.bodyMedium)
                            Text(policyCopy.requireGithubPrHint, style = MaterialTheme.typography.labelSmall, color = muted)
                        }
                    }

                    shells.forEachIndexed { index, spec ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(8.dp))
                                .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.2f), RoundedCornerShape(8.dp))
                                .padding(horizontal = 10.dp, vertical = 8.dp)
                                .testTag("project-landing-guardrail-shell:$index"),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(spec.name.orEmpty(), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                                Text(spec.command.orEmpty(), style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), color = muted)
                            }
                            TextButton(
                                onClick = { shells = shells.filterIndexed { i, _ -> i != index } },
                                enabled = enabled,
                                modifier = Modifier.testTag("project-landing-guardrail-remove:$index"),
                            ) { Text(policyCopy.removeGuardrail) }
                        }
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(policyCopy.addShellGuardrail, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                        OutlinedTextField(
                            value = newName,
                            onValueChange = { newName = it },
                            modifier = Modifier.fillMaxWidth().testTag("project-landing-guardrail-name"),
                            enabled = enabled,
                            label = { Text(policyCopy.guardrailNameLabel) },
                            placeholder = { Text(policyCopy.guardrailNamePlaceholder) },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = newCommand,
                            onValueChange = { newCommand = it },
                            modifier = Modifier.fillMaxWidth().testTag("project-landing-guardrail-command"),
                            enabled = enabled,
                            label = { Text(policyCopy.guardrailCommandLabel) },
                            placeholder = { Text(policyCopy.guardrailCommandPlaceholder) },
                            textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
                            singleLine = true,
                        )
                        OutlinedButton(
                            onClick = {
                                if (newName.isNotBlank() && newCommand.isNotBlank()) {
                                    shells = shells + HardGuardrailSpec.shell(newName, newCommand)
                                    newName = ""
                                    newCommand = ""
                                }
                            },
                            enabled = enabled && newName.isNotBlank() && newCommand.isNotBlank(),
                            modifier = Modifier.testTag("project-landing-guardrail-add"),
                        ) { Text(policyCopy.addShellGuardrail) }
                    }

                    val nextList = buildList {
                        if (requirePr) add(HardGuardrailSpec.requireGithubPr())
                        addAll(shells)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { onSave(nextList) },
                            enabled = enabled && nextList != policy.hardGuardrails,
                            modifier = Modifier.testTag("project-landing-guardrails-save"),
                        ) { Text(policyCopy.saveGuardrails) }
                        TextButton(
                            onClick = {
                                requirePr = policy.hasRequireGithubPr
                                shells = policy.shellGuardrails
                                onToggle()
                            },
                            enabled = enabled,
                        ) { Text(policyCopy.cancel) }
                    }
                }
            }
        }
    }
}

internal fun transportChipLabel(policy: ProjectLandingPolicy, integration: JsonObject?, copy: LandingPolicyWords = LandingPolicyCopy): String = when {
    policy.hasRequireGithubPr -> copy.transportGithubPr
    integration?.text("deliveryMode") == "AGENT_PUSH" -> copy.transportPushAsMe
    integration?.text("transport") == "GITHUB_PR" -> copy.transportGithubPr
    integration?.text("transport") == "PUSH_AS_ME" -> copy.transportPushAsMe
    else -> copy.transportDirectPrFallback
}

internal fun confirmedStatusLine(policy: ProjectLandingPolicy, now: Instant, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
    val copy = LandingPolicyWords(l10n)
    val confirmedAt = policy.confirmedAt ?: return copy.notConfirmedYet
    val ago = ProjectTime.ago(confirmedAt, now, l10n)
    val prefix = if (policy.policyRevision <= 1) copy.confirmedAtStart else copy.confirmed
    return if (ago != null) "$prefix · $ago" else prefix
}

/** The section's words in the reader's language (the catalog's `projects.landingSettings…`). */
private val policyCopy: LandingPolicyWords
    @Composable @ReadOnlyComposable get() = LandingPolicyWords(LocalOrbitL10n.current)
