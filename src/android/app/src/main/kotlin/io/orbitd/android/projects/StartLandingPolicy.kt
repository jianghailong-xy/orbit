package io.orbitd.android.projects

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.landing.HardGuardrailSpec
import io.orbitd.android.core.landing.LandingAuthorities
import io.orbitd.android.core.landing.LandingPolicyCopy
import io.orbitd.android.core.landing.ProjectLandingPolicyInput
import io.orbitd.android.reader.AgentTone

/**
 * Editable landing-policy state on the Start Card (`StartProjectCopy.Draft.landingPolicy`).
 */
data class LandingPolicyDraft(
    val authority: String = LandingAuthorities.ASK_OWNER,
    val policyText: String = "",
    val proposedPolicyText: String = "",
    val hardGuardrails: List<HardGuardrailSpec> = emptyList(),
    val verifiedWikiCount: Int = 0,
) {
    val isAutomatic: Boolean get() = authority == LandingAuthorities.AUTOMATIC
    val isCustomized: Boolean get() = policyText.trim() != proposedPolicyText.trim()

    val rowValue: String
        get() = when {
            policyText.isBlank() -> LandingPolicyCopy.none
            proposedPolicyText.isNotBlank() && !isCustomized -> LandingPolicyCopy.startPolicyProposed
            else -> LandingPolicyCopy.startPolicyCustom
        }

    val authorityRowValue: String
        get() = if (isAutomatic) LandingPolicyCopy.startAutomaticWhenPolicyPasses else LandingPolicyCopy.startAskMeBeforeMerging

    fun toInput(upstream: String?): ProjectLandingPolicyInput = ProjectLandingPolicyInput(
        upstreamRef = upstream?.takeIf { it.isNotBlank() }?.let(RunSettings::mainBranchRef),
        authority = authority,
        policyText = policyText.trim(),
        hardGuardrails = hardGuardrails,
    )
}

/**
 * Pure helpers for the Agent-First Start Card (§11.2, `docs/design/start-card-system.md` §5,
 * mockup `02-start-card-landing-policy.png`). Kept outside `StartProjectCopy` so legacy v1
 * reflection parity tests stay green until P3d.
 */
object StartLandingPolicy {
    enum class Row { LANDS_INTO, INTO_MAIN, LANDING_POLICY, AT_MOST }

    fun rows(hasTarget: Boolean): List<Row> = buildList {
        if (hasTarget) add(Row.LANDS_INTO)
        add(Row.INTO_MAIN)
        add(Row.LANDING_POLICY)
        add(Row.AT_MOST)
    }

    fun rowLabelAndValue(row: Row, draft: StartProjectCopy.Draft, policy: LandingPolicyDraft): Pair<String, String> = when (row) {
        Row.LANDS_INTO -> LandingPolicyCopy.startLandsInto to draft.main
        Row.INTO_MAIN -> LandingPolicyCopy.intoTarget(draft.main) to policy.authorityRowValue
        Row.LANDING_POLICY -> LandingPolicyCopy.landingPolicyLabel to policy.rowValue
        Row.AT_MOST -> RunSettings.atMost to "${draft.maxConcurrentTasks} ${RunSettings.tasksAtATime(draft.maxConcurrentTasks)}"
    }

    /** Pinned footer caption retaining `start-card-system.md` §2 structure while naming the landing policy seal. */
    fun barCaption(opensCoordinator: Boolean, startsNow: List<String>, criteria: Int, seal: String): String {
        val parts = buildList {
            if (opensCoordinator) add("opens a coordinator")
            if (startsNow.isNotEmpty()) add("starts ${StartProjectCopy.joinAnd(startsNow)} now")
            add(LandingPolicyCopy.startFooterCriteriaAndPolicy(criteria))
            if (!opensCoordinator) add("seal $seal")
        }
        val line = parts.joinToString(" · ")
        return line.take(1).uppercase() + line.drop(1)
    }
}

/**
 * Agent-First `How it runs` panel on the Start Card (`docs/design/start-card-system.md` §5 &
 * `agent-first-landing.md` §11.2):
 *  - `COMES TO YOU` tinted block at top
 *  - Strictly one row per setting (`Lands into`, `Into <main>`, `Landing policy`, `At most`),
 *    with zero sub-row text or badges outside an open in-place editor
 *  - Verified Repo Wiki chip strictly inside the open `Landing policy` editor.
 */
@Composable
internal fun StartLandingPolicySettings(
    policy: LandingPolicyDraft,
    plan: StartProjectCopy.PlanView,
    hasCoordinator: Boolean,
    draft: StartProjectCopy.Draft,
    onDraft: (StartProjectCopy.Draft) -> Unit,
    editable: Boolean,
    tag: String,
    branches: ProjectMainBranch.Branches?,
    lastChoice: ProjectMainBranch.LastChoice?,
) {
    var openRow by rememberSaveable { mutableStateOf<String?>(null) }
    val main = draft.main
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    Column(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(12.dp))
            .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.18f), RoundedCornerShape(12.dp))
            .testTag("$tag-policy-settings"),
    ) {
        // COMES TO YOU tinted block
        Column(
            Modifier.padding(12.dp).testTag("$tag-coordinator"),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!hasCoordinator) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("✦", Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.bodySmall, color = muted)
                    Text(StartProjectCopy.opensCoordinator, Modifier.testTag("$tag-opens"), style = MaterialTheme.typography.bodySmall, color = muted)
                }
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(accent.copy(alpha = 0.10f), RoundedCornerShape(8.dp))
                    .padding(horizontal = 10.dp, vertical = 8.dp)
                    .testTag("$tag-comes-to-you"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    StartProjectCopy.comesToYou.uppercase(),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = accent,
                )
                Text(
                    LandingPolicyCopy.startComesToYou,
                    Modifier.testTag("$tag-comes-to-you-text"),
                    style = MaterialTheme.typography.bodySmall,
                )
                plan.ownerConfirmed.take(3).forEach { task ->
                    Text(
                        buildAnnotatedString {
                            append("• ${task.label} · ${task.title}")
                            withStyle(SpanStyle(color = muted)) { append(" · ${StartProjectCopy.youConfirm}") }
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (plan.ownerConfirmed.size > 3) {
                    Text("• ${StartProjectCopy.tasksYouConfirm(plan.ownerConfirmed.size)}", style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        // Single-row settings (one editor open at a time)
        StartLandingPolicy.rows(hasTarget = true).forEach { row ->
            HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.18f))
            val (name, value) = StartLandingPolicy.rowLabelAndValue(row, draft, policy)
            val key = row.name
            val isOpen = openRow == key
            val rowTag = when (row) {
                StartLandingPolicy.Row.LANDS_INTO -> "$tag-lands-into"
                StartLandingPolicy.Row.INTO_MAIN -> "$tag-into-main"
                StartLandingPolicy.Row.LANDING_POLICY -> "$tag-landing-policy"
                StartLandingPolicy.Row.AT_MOST -> "$tag-at-most-row"
            }
            val valueTag = if (row == StartLandingPolicy.Row.AT_MOST) "$tag-at-most" else "$rowTag-value"

            Column(
                Modifier
                    .fillMaxWidth()
                    .then(if (isOpen) Modifier.background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)) else Modifier),
            ) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clickable(enabled = editable, role = Role.Button) { openRow = if (isOpen) null else key }
                        .testTag(rowTag)
                        .heightIn(min = 48.dp)
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(name)
                    Text(
                        value,
                        Modifier.weight(1f).testTag(valueTag),
                        color = muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.End,
                        fontFamily = if (row == StartLandingPolicy.Row.LANDS_INTO) FontFamily.Monospace else null,
                    )
                    Text(StartProjectCopy.rowChevron(isOpen), Modifier.clearAndSetSemantics {}, color = muted)
                }

                if (isOpen) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(start = 12.dp, end = 12.dp, bottom = 12.dp)
                            .testTag("$rowTag-editor"),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        when (row) {
                            StartLandingPolicy.Row.LANDS_INTO -> {
                                MainBranchChoices(
                                    value = main,
                                    branches = branches,
                                    remembered = lastChoice?.branch,
                                    tag = "$tag-main-branch-picker",
                                    inline = true,
                                    enabled = editable,
                                ) { chosen ->
                                    openRow = null
                                    onDraft(draft.copy(upstream = chosen))
                                }
                                if (lastChoice != null && main == lastChoice.branch) {
                                    Text(
                                        RunSettings.lastChoiceFor(lastChoice.repository),
                                        Modifier.testTag("$tag-main-branch-last"),
                                        style = MaterialTheme.typography.labelMedium,
                                        color = muted,
                                    )
                                }
                            }
                            StartLandingPolicy.Row.INTO_MAIN -> {
                                val choices = listOf(
                                    Triple(LandingAuthorities.AUTOMATIC, LandingPolicyCopy.startAutomaticWhenPolicyPasses, LandingPolicyCopy.automaticHint),
                                    Triple(LandingAuthorities.ASK_OWNER, LandingPolicyCopy.startAskMeBeforeMerging, LandingPolicyCopy.askMeHint(main)),
                                )
                                choices.forEach { (authValue, title, hint) ->
                                    val chosen = policy.authority == authValue
                                    Column(
                                        Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(8.dp))
                                            .clickable(enabled = editable, role = Role.Button) {
                                                openRow = null
                                                onDraft(draft.copy(landingPolicy = policy.copy(authority = authValue)))
                                            }
                                            .padding(vertical = 6.dp, horizontal = 4.dp)
                                            .testTag("$tag-into-main:$authValue"),
                                    ) {
                                        Text(
                                            if (chosen) "✓ $title" else title,
                                            fontWeight = if (chosen) FontWeight.SemiBold else null,
                                        )
                                        Text(hint, style = MaterialTheme.typography.labelMedium, color = muted)
                                    }
                                }
                            }
                            StartLandingPolicy.Row.LANDING_POLICY -> {
                                // Verified Repo Wiki chip strictly INSIDE the open editor (§11.2, start-card-system.md §5).
                                if (policy.verifiedWikiCount > 0) {
                                    Row(
                                        Modifier
                                            .background(AgentTone.copy(alpha = 0.12f), RoundedCornerShape(50))
                                            .border(1.dp, AgentTone.copy(alpha = 0.30f), RoundedCornerShape(50))
                                            .padding(horizontal = 10.dp, vertical = 4.dp)
                                            .testTag("$tag-landing-policy-wiki-chip"),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Text("✦", style = MaterialTheme.typography.labelSmall, color = AgentTone)
                                        Text(
                                            LandingPolicyCopy.groundedInWikiGuides(policy.verifiedWikiCount),
                                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = AgentTone,
                                        )
                                    }
                                }
                                OutlinedTextField(
                                    value = policy.policyText,
                                    onValueChange = { nextText ->
                                        onDraft(draft.copy(landingPolicy = policy.copy(policyText = nextText)))
                                    },
                                    modifier = Modifier.fillMaxWidth().testTag("$tag-landing-policy-input"),
                                    enabled = editable,
                                    placeholder = { Text(LandingPolicyCopy.policyPlaceholder) },
                                    minLines = 4,
                                    maxLines = 12,
                                )
                                Text(
                                    LandingPolicyCopy.startPolicyEditorHint,
                                    Modifier.testTag("$tag-landing-policy-hint"),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = muted,
                                )
                            }
                            StartLandingPolicy.Row.AT_MOST -> {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        "${draft.maxConcurrentTasks} ${RunSettings.tasksAtATime(draft.maxConcurrentTasks)}",
                                        Modifier.weight(1f),
                                        color = muted,
                                    )
                                    Stepper(
                                        draft.maxConcurrentTasks,
                                        1..StartProjectCopy.maxConcurrentTasks,
                                        editable,
                                        "$tag-at-most",
                                    ) { onDraft(draft.copy(maxConcurrentTasks = it)) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
