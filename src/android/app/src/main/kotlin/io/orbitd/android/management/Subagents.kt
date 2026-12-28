package io.orbitd.android.management

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.Locale
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.OrbitDropdownMenu

/** One model of GET providers/subagent-tiers (shared ProviderModelTier). `identity` says which model it is on any provider or
 *  engine (null from an older server); its `quality` is pooled over every row of that identity. `inheritedFrom` names the model
 *  tier table row a later version takes its tiers from (null on every other model, and from an older server). `learned` is what
 *  performance did to its tiers (empty on every other model, and from an older server). */
internal data class SubagentTierModel(val model: String, val levels: List<String>, val source: String?, val editable: Boolean,
                                      val outputPricePerMTok: Double?, val inheritedFrom: String? = null,
                                      val quality: SubagentQuality = SubagentQuality.NONE,
                                      val identity: SubagentModelIdentity? = null,
                                      val learned: List<SubagentLearnedTier> = emptyList())

/** One tier of a model that performance set (shared ProviderModelTierLearned, docs/model-tier-adaptive-design.md §7.6): added to the
 *  model, or `removed` from it, on the strength of `runs` first runs. */
internal data class SubagentLearnedTier(val tier: String, val removed: Boolean, val runs: Int)

/** Which model a row is (shared ProviderModelTier.identity): `key` names the model, `name` is its vendor name when known. */
internal data class SubagentModelIdentity(val key: String, val name: String?)

/** A model's Quality on one line (web's qualitySummary): the figures there are, "Not enough data" with neither, "No runs yet" with no
 *  run at all. `detail` is what a tap shows: both lines in full, and who rated. */
internal data class QualitySummary(val text: String, val muted: Boolean, val detail: String?)

/** Who rated a model's SubAgent runs (shared ModelQualityRater): a parent's own model and how many ratings it gave. */
internal data class SubagentQualityRater(val provider: String, val label: String?, val count: Int)

/** A model's Quality (shared ModelQuality, docs/subagent-design.md §7.1): shown beside its tier, never read by routing. The
 *  average is null below 5 ratings and the rate below 10 done tasks. */
internal data class SubagentQuality(val averageRating: Double?, val ratedCount: Int, val runCount: Int, val raters: List<SubagentQualityRater>,
                                    val firstPassRate: Double?, val firstPassTaskCount: Int, val completedTaskCount: Int) {
    companion object {
        val NONE = SubagentQuality(null, 0, 0, emptyList(), null, 0, 0)

        fun of(quality: JsonObject?): SubagentQuality {
            val subagent = quality?.obj("subagent")
            val tasks = quality?.obj("tasks")
            return SubagentQuality(
                subagent?.dbl("averageRating"), subagent?.int("ratedCount") ?: 0, subagent?.int("runCount") ?: 0,
                subagent?.list("raters").orEmpty().map { SubagentQualityRater(it.str("provider").orEmpty(), it.str("label"), it.int("count") ?: 0) },
                tasks?.dbl("firstPassRate"), tasks?.int("firstPassTaskCount") ?: 0, tasks?.int("completedTaskCount") ?: 0,
            )
        }
    }
}

/** One line of the Quality cell: its figure, or why there is none (muted). */
internal data class QualityLine(val text: String, val muted: Boolean)

/** The Quality cell (board docs/mocks/model-quality/01-board.png, owner's A1·B1·C1), as iOS and web read it: a SubAgents line and a
 *  Tasks line, or "No runs yet" alone; `raters` is what a tap on the SubAgents line shows. */
internal data class QualityLines(val empty: Boolean, val subagents: QualityLine, val raters: String?, val tasks: QualityLine)

/** One provider of GET providers/subagent-tiers (shared ProviderTierRow), in the owner's provider order. */
internal data class SubagentProvider(val slug: String, val label: String, val kind: String, val providerId: String?, val billing: String,
                                     val models: List<SubagentTierModel>)

/** An Agent's SubAgents fields as GET workspaces/:id carries them, each with its default when absent (docs/subagent-design.md §7),
 * and its Workflows switch (docs/subagent-workflow-design.md §6). */
internal data class SubagentSettings(val enabled: Boolean, val workflowsEnabled: Boolean) {
    companion object {
        fun of(workspace: JsonObject) = SubagentSettings(
            workspace.bool("subagentsEnabled") ?: true,
            workspace.bool("workflowsEnabled") ?: true,
        )
    }
}

/** The SubAgents settings and the models' tiers Model routing lists (docs/subagent-design.md §7, docs/mocks/subagent/05.png). */
internal object Subagents {
    private val EN = OrbitL10n(UiLanguage.EN)

    val GROUP: String get() = EN.t(Settings.subagentsGroup)
    val SWITCH: String get() = EN.t(Settings.subagentsGroup)
    val SWITCH_DETAIL: String get() = EN.t(Settings.subagentsEnabledDetail)
    val WORKFLOWS: String get() = EN.t(Settings.subagentsWorkflows)
    val WORKFLOWS_DETAIL: String get() = EN.t(Settings.subagentsWorkflowsDetail)
    /** Workflows' line while SubAgents is off (board docs/mocks/workspace-settings-redesign). */
    val WORKFLOWS_NEEDS_SUBAGENTS: String get() = EN.t(Settings.subagentsWorkflowsNeedsSubagents)
    val PROVIDERS: String get() = EN.t(Settings.subagentsProviders)
    val PROVIDERS_DETAIL: String get() = EN.t(Settings.subagentsProvidersDetail)
    val PROVIDERS_ACCOUNT_NOTE: String get() = EN.t(Settings.subagentsProvidersAccountNote)
    val NOT_SET: String get() = EN.t(Settings.subagentsNotSet)
    val SUBSCRIPTION: String get() = EN.t(Settings.subagentsSubscription)
    val CLEAR: String get() = EN.t(Common.clear)
    /** The tag after a tier the owner set (board 2026-11-20). */
    val YOURS: String get() = EN.t(Settings.subagentsYours)
    val EDIT: String get() = EN.t(Common.edit)
    val PROVIDERS_LOAD_FAILED: String get() = EN.t(Settings.subagentsProvidersLoadFailed)
    val SAVE_BLOCKED_FAILED: String get() = EN.t(Settings.subagentsSaveBlockedFailed)
    val TIER_SAVE_FAILED: String get() = EN.t(Settings.subagentsTierSaveFailed)
    val QUALITY: String get() = EN.t(Settings.modelRoutingColQuality)
    val NOT_ENOUGH_RATINGS: String get() = EN.t(Settings.subagentsNotEnoughRatings)
    val NOT_ENOUGH_TASKS: String get() = EN.t(Settings.subagentsNotEnoughTasks)
    val NO_RUNS_YET: String get() = EN.t(Settings.subagentsNoRunsYet)
    val NOT_ENOUGH_DATA: String get() = EN.t(Settings.subagentsNotEnoughData)
    /** A model's Tier or Price when its accounts differ. */
    val VARIES: String get() = EN.t(Settings.subagentsVaries)
    val QUALITY_FOOTER: String get() = EN.t(Settings.subagentsQualityFoot)
    val LEVELS = listOf("S", "M", "L", "XL")

    fun decode(body: JsonElement): List<SubagentProvider> = ((body as? JsonObject)?.list("providers")).orEmpty().mapNotNull { row ->
        val slug = row.str("slug")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        SubagentProvider(slug, row.str("label") ?: slug, row.str("kind").orEmpty(), row.str("providerId"), row.str("billing").orEmpty(),
            row.list("models").mapNotNull { model ->
                val name = model.str("model")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                SubagentTierModel(name, model.strings("levels"), model.str("source"), model.bool("editable") == true, model.dbl("outputPricePerMTok"), model.str("inheritedFrom"),
                    SubagentQuality.of(model.obj("quality")),
                    model.obj("identity")?.let { identity -> identity.str("key")?.let { SubagentModelIdentity(it, identity.str("name")) } },
                    model.list("learned").mapNotNull { mark ->
                        val tier = mark.str("tier") ?: return@mapNotNull null
                        mark.int("runs")?.let { SubagentLearnedTier(tier, mark.bool("removed") == true, it) }
                    })
            })
    }

    /** users/me's preferences.subagentBlockedProviders; absent is none blocked. */
    fun blocked(user: JsonElement): List<String> = (user as? JsonObject)?.obj("preferences")?.strings("subagentBlockedProviders").orEmpty()

    fun tierText(levels: List<String>, l10n: OrbitL10n = EN) = when {
        levels.isEmpty() -> l10n.t(Settings.subagentsNotSet)
        levels.containsAll(LEVELS) -> l10n.t(Settings.subagentsAllLevels)
        else -> levels.joinToString(" · ")
    }

    /** A model's Tier cell: [tierText], and for a later version that inherits its row's tiers "<tiers> · Inherits <row> · Unmeasured"
     *  (docs/model-tier-table-design.md §6). */
    fun modelTierText(model: SubagentTierModel, l10n: OrbitL10n = EN) =
        if (inherits(model)) l10n.t(Settings.subagentsInheritsUnmeasured, mapOf("tiers" to tierText(model.levels, l10n), "row" to model.inheritedFrom.orEmpty()))
        else tierText(model.levels, l10n)

    /** Whether the model takes its tiers from a model tier table row as a later version: its Tier cell reads as a warning. */
    fun inherits(model: SubagentTierModel) = model.levels.isNotEmpty() && model.inheritedFrom != null

    /** Where a model's tier is written: a built-in engine's catalogue, or a key of the owner's own; null when it is not the owner's to set. */
    fun tierPath(provider: SubagentProvider, model: SubagentTierModel): String? = when {
        !model.editable -> null
        provider.kind == "builtin" -> "providers/builtin/${provider.slug}/model-tier"
        else -> provider.providerId?.let { "providers/mine/$it/model-tier" }
    }

    /** Whether the menu offers Clear: a key's model with a tier, or a built-in engine's model the owner tiered. */
    fun offersClear(provider: SubagentProvider, model: SubagentTierModel) =
        if (provider.kind == "builtin") model.source == "owner" else model.levels.isNotEmpty()

    /** Whether the Tier cell carries the Yours tag: a tier the owner set. */
    fun showsYours(model: SubagentTierModel) = model.source == "owner"

    /** The mark of a tier performance set (board model-tier-adaptive part 6): "L · learned from 32 runs", or
     *  "XL removed · learned from 16 runs". */
    fun learnedTexts(model: SubagentTierModel, l10n: OrbitL10n = EN) = model.learned.map {
        l10n.t(
            if (it.removed) Settings.subagentsLearnedRemoved else Settings.subagentsLearnedAdded,
            mapOf("tier" to it.tier, "count" to it.runs),
        )
    }

    /** A model's Quality cell: "4.2 · 18 rated of 40" and "82% first pass · 34 tasks", each "Not enough …" below its minimum, and
     *  "Rated by Opus 5.5 (18)" for the SubAgents line where there is an average. */
    fun qualityLines(quality: SubagentQuality, l10n: OrbitL10n = EN): QualityLines {
        val raters = quality.raters.joinToString(" · ") { "${it.label ?: it.provider} (${it.count})" }
        return QualityLines(
            empty = quality.runCount == 0 && quality.completedTaskCount == 0,
            subagents = quality.averageRating?.let {
                QualityLine(
                    l10n.t(
                        Settings.subagentsQualitySubagentsLine,
                        mapOf("rating" to String.format(Locale.US, "%.1f", it), "rated" to quality.ratedCount, "runs" to quality.runCount),
                    ),
                    false,
                )
            } ?: QualityLine(l10n.t(Settings.subagentsNotEnoughRatings), true),
            raters = if (quality.averageRating != null && raters.isNotEmpty()) l10n.t(Settings.subagentsQualityRatedBy, mapOf("raters" to raters)) else null,
            tasks = quality.firstPassRate?.let {
                QualityLine(
                    l10n.t(Settings.subagentsQualityTasksLine, mapOf("percent" to Math.round(it * 100), "count" to quality.completedTaskCount)),
                    false,
                )
            } ?: QualityLine(l10n.t(Settings.subagentsNotEnoughTasks), true),
        )
    }

    /** Names compared case-blind, a run of digits as one number: "GPT-6.1" before "GPT-6.2", "K3" before "K12". */
    fun compareNatural(a: String, b: String): Int {
        val chunk = Regex("\\d+|\\D+")
        val x = chunk.findAll(a.lowercase()).map { it.value }.toList()
        val y = chunk.findAll(b.lowercase()).map { it.value }.toList()
        for (i in 0 until minOf(x.size, y.size)) {
            val (p, q) = x[i] to y[i]
            val order = if (p[0].isDigit() && q[0].isDigit()) p.toBigInteger().compareTo(q.toBigInteger()) else p.compareTo(q)
            if (order != 0) return order
        }
        return x.size - y.size
    }

    /** A model's Quality on one line (web's qualitySummary). */
    fun qualitySummary(quality: SubagentQuality, l10n: OrbitL10n = EN): QualitySummary {
        val lines = qualityLines(quality, l10n)
        if (lines.empty) return QualitySummary(l10n.t(Settings.subagentsNoRunsYet), true, null)
        val parts = listOfNotNull(
            quality.averageRating?.let {
                l10n.t(Settings.subagentsQualityRatedShort, mapOf("rating" to String.format(Locale.US, "%.1f", it), "count" to quality.ratedCount))
            },
            quality.firstPassRate?.let {
                l10n.t(Settings.subagentsQualityTasksLine, mapOf("percent" to Math.round(it * 100), "count" to quality.completedTaskCount))
            },
        )
        val detail = listOfNotNull(
            l10n.t(Settings.subagentsQualityDetailSubagents, mapOf("text" to lines.subagents.text)),
            l10n.t(Settings.subagentsQualityDetailTasks, mapOf("text" to lines.tasks.text)),
            lines.raters,
        ).joinToString("\n")
        return if (parts.isEmpty()) QualitySummary(l10n.t(Settings.subagentsNotEnoughData), true, detail)
        else QualitySummary(parts.joinToString(" · "), false, detail)
    }

    fun priceText(model: SubagentTierModel, billing: String, l10n: OrbitL10n = EN) = when {
        model.outputPricePerMTok != null -> String.format(Locale.US, "$%.2f", model.outputPricePerMTok)
        billing == "subscription" -> l10n.t(Settings.subagentsSubscription)
        else -> "—"
    }

    /** "N of M": the providers SubAgents may use of all of them. */
    fun allowedLine(providers: List<SubagentProvider>, blocked: Collection<String>, l10n: OrbitL10n = EN) =
        l10n.t(Settings.subagentsProvidersAllowedCount, mapOf("allowed" to providers.count { it.slug !in blocked }, "total" to providers.size))

    /** The Providers row's line (board docs/mocks/workspace-settings-redesign): "5 of 6 enabled providers. Block one to keep SubAgents
     *  off it.", or the general line until the providers are read. Its button says Edit. */
    fun providersLine(providers: List<SubagentProvider>?, blocked: Collection<String>, l10n: OrbitL10n = EN) =
        providers?.let {
            l10n.t(Settings.subagentsProvidersLine, mapOf("allowed" to it.count { p -> p.slug !in blocked }, "total" to it.size))
        } ?: l10n.t(Settings.subagentsProvidersDetail)

    /** The blocked list after one provider's switch moves: on removes it, off adds it (once), at the end (iOS SubagentSettings.blocked). */
    fun blocked(blocked: List<String>, slug: String, allowed: Boolean): List<String> =
        blocked.filter { it != slug }.let { if (allowed) it else it + slug }
}

/**
 * The Agent form's SubAgents group (docs/mocks/subagent/05.png, its Workflows row from docs/mocks/subagent-workflow part 5): the
 * switch, Workflows, and the Providers SubAgents may use. The switches are the Agent's and saved with the form's Done; the
 * providers blocked are the account's (users/me/preferences) and saved from their own list. Concurrency follows the runner's
 * shared Max Concurrent limit. Workflows follows SubAgents: every call of a workflow is a SubAgent, so with SubAgents off it
 * reads off and cannot be turned on.
 */
@Composable
internal fun SubagentsSection(api: ManagementApi, enabled: Boolean, setEnabled: (Boolean) -> Unit,
                              workflowsEnabled: Boolean, setWorkflowsEnabled: (Boolean) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var providers by remember(api) { mutableStateOf<List<SubagentProvider>?>(null) }
    var blocked by remember(api) { mutableStateOf<List<String>>(emptyList()) }
    var failure by remember(api) { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf(false) }
    LaunchedEffect(api) {
        try {
            blocked = Subagents.blocked(api.get("users/me"))
            providers = Subagents.decode(api.get("providers/subagent-tiers"))
            failure = null
        } catch (e: CancellationException) { throw e } catch (_: Exception) { failure = l10n.t(Settings.subagentsProvidersLoadFailed) }
    }
    FormSection(l10n.t(Settings.subagentsGroup)) {
        Row(Modifier.fillMaxWidth().toggleable(enabled, role = Role.Switch) { setEnabled(it) }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(l10n.t(Settings.subagentsGroup))
                Text(l10n.t(Settings.subagentsEnabledDetail), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            Switch(checked = enabled, onCheckedChange = null)
        }
        HorizontalDivider()
        // Under SubAgents (board docs/mocks/workspace-settings-redesign), and saying why while it is off.
        val workflows = enabled && workflowsEnabled
        Row(Modifier.fillMaxWidth().toggleable(workflows, enabled = enabled, role = Role.Switch) { setWorkflowsEnabled(it) }
            .padding(start = 16.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text("↳ ${l10n.t(Settings.subagentsWorkflows)}", color = if (enabled) Color.Unspecified else Ink.muted)
                Text(l10n.t(if (enabled) Settings.subagentsWorkflowsDetail else Settings.subagentsWorkflowsNeedsSubagents),
                    style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            Switch(checked = workflows, onCheckedChange = null, enabled = enabled)
        }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(l10n.t(Settings.subagentsProviders))
                Text(Subagents.providersLine(providers, blocked, l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                Text(l10n.t(Settings.subagentsProvidersAccountNote), style = MaterialTheme.typography.labelSmall, color = Ink.muted)
                failure?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
            }
            val listed = providers
            OutlinedButton(onClick = { editing = true }, enabled = listed != null, modifier = Modifier.testTag("subagent-providers")) {
                Text(l10n.t(Common.edit), maxLines = 1)
            }
        }
    }
    val listed = providers
    if (editing && listed != null) SubagentProvidersDialog(listed, blocked, onDismiss = { editing = false }) { list ->
        api.patch("users/me/preferences", buildJsonObject { putJsonArray("subagentBlockedProviders") { list.forEach { add(it) } } })
        blocked = list
    }
}

/** Every provider with a switch, on while SubAgents may use it. Each switch writes the account's whole blocked list at once (iOS
 * SubagentProvidersSheet); one that could not be saved goes back. */
@Composable
internal fun SubagentProvidersDialog(providers: List<SubagentProvider>, blocked: List<String>, onDismiss: () -> Unit,
                                     save: suspend (List<String>) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var list by remember { mutableStateOf(blocked) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun move(slug: String, allowed: Boolean) {
        val before = list
        val after = Subagents.blocked(before, slug, allowed)
        list = after; saving = true; failure = null
        scope.launch {
            try { save(after) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { list = before; failure = l10n.t(Settings.subagentsSaveBlockedFailed) }
            finally { saving = false }
        }
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(l10n.t(Settings.subagentsProviders)) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            providers.forEach { provider ->
                val allowed = provider.slug !in list
                Row(Modifier.fillMaxWidth().toggleable(allowed, enabled = !saving, role = Role.Switch) { move(provider.slug, it) }
                    .padding(vertical = 8.dp).testTag("subagent-provider:${provider.slug}"), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(provider.label)
                        if (provider.label != provider.slug) Text(provider.slug, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                    }
                    Switch(checked = allowed, onCheckedChange = null)
                }
            }
            failure?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
            Text(l10n.t(Settings.subagentsProvidersDetail), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
    }, confirmButton = { TextButton(onClick = onDismiss) { Text(l10n.t(Common.done)) } })
}

@Composable
internal fun TierCell(provider: SubagentProvider, model: SubagentTierModel, style: androidx.compose.ui.text.TextStyle,
                     set: (String, String?) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val text = Subagents.modelTierText(model, l10n)
    val color = if (Subagents.inherits(model) || model.levels.isEmpty()) Ink.amber else MaterialTheme.colorScheme.onSurface
    val path = Subagents.tierPath(provider, model)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // "<tiers> · Inherits <row> · Unmeasured" is longer than the Tier column: it wraps there, every other value stays on one line.
        val lines = if (Subagents.inherits(model)) 3 else 1
        if (path == null) Text(text, style = style, color = color, maxLines = lines)
        else {
            var open by remember { mutableStateOf(false) }
            Box {
                Text("$text ▾", Modifier.clickable(role = Role.DropdownList) { open = true }.testTag("tier:${provider.slug}:${model.model}"),
                    style = style, color = color, maxLines = lines)
                OrbitDropdownMenu(open, { open = false }) {
                    Subagents.LEVELS.forEach { level ->
                        DropdownMenuItem(text = { Text(level) }, trailingIcon = if (model.levels == listOf(level)) { { Text("✓") } } else null,
                            onClick = { open = false; set(path, level) })
                    }
                    if (Subagents.offersClear(provider, model)) {
                        DropdownMenuItem(text = { Text(l10n.t(Common.clear)) }, onClick = { open = false; set(path, null) })
                    }
                }
            }
        }
        // A tier the owner set (board 2026-11-20), as iOS draws it.
        if (Subagents.showsYours(model)) Text(l10n.t(Settings.subagentsYours),
            Modifier.border(1.dp, Ink.muted.copy(alpha = 0.35f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp)
                .testTag("tier-yours:${provider.slug}:${model.model}"),
            style = MaterialTheme.typography.labelSmall, color = Ink.muted, maxLines = 1)
    }
}
