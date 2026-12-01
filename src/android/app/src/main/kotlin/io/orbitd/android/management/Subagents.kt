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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.Locale

/** One model of GET providers/subagent-tiers (shared ProviderModelTier). `identity` says which model it is on any provider or
 *  engine (null from an older server); its `quality` is pooled over every row of that identity. */
internal data class SubagentTierModel(val model: String, val levels: List<String>, val source: String?, val editable: Boolean,
                                      val outputPricePerMTok: Double?, val supersededBy: String? = null,
                                      val quality: SubagentQuality = SubagentQuality.NONE,
                                      val identity: SubagentModelIdentity? = null)

/** Which model a row is (shared ProviderModelTier.identity): `key` names the model, `name` is its vendor name when known. */
internal data class SubagentModelIdentity(val key: String, val name: String?)

/** One account listing a model: its provider, and the model as that provider lists it (its id and tier). */
internal data class SubagentAccount(val provider: SubagentProvider, val model: SubagentTierModel)

/** One model of the Model tiers table, as web's Model routing and iOS draw it: the accounts listing it, by the server's identity.
 *  One account's model is one row; several open, closed at first, to a row per account. */
internal data class SubagentModelBlock(val key: String, val name: String, val accounts: List<SubagentAccount>) {
    /** The account, when there is only one. */
    val single: SubagentAccount? get() = accounts.singleOrNull()
}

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
internal data class SubagentSettings(val enabled: Boolean, val maxRunning: Int, val workflowsEnabled: Boolean) {
    companion object {
        fun of(workspace: JsonObject) = SubagentSettings(
            workspace.bool("subagentsEnabled") ?: true,
            (workspace.int("subagentsMaxRunning") ?: 4).coerceIn(1, Subagents.MAX_RUNNING),
            workspace.bool("workflowsEnabled") ?: true,
        )
    }
}

/** The SubAgents settings and the Providers page's Model tiers (docs/subagent-design.md §7, docs/mocks/subagent/05.png). */
internal object Subagents {
    const val GROUP = "SubAgents"
    const val SWITCH = "SubAgents"
    const val SWITCH_DETAIL = "Let this agent hand work to other providers in the same folder"
    const val WORKFLOWS = "Workflows"
    const val WORKFLOWS_DETAIL = "Let this agent run a script that starts many SubAgents and wakes it once"
    const val PROVIDERS = "Providers"
    const val PROVIDERS_DETAIL = "All enabled providers. Block one to keep SubAgents off it."
    const val RUNNING = "Running at once"
    const val RUNNING_DETAIL = "Per session: delegated SubAgents and workflow calls together"
    const val TIERS = "Model tiers"
    const val TIERS_FOOTER = "Preset tiers and prices follow the catalogue. A model with no tier still runs SubAgents, after every model whose tier fits."
    const val NOT_SET = "Not set"
    const val SUBSCRIPTION = "Subscription"
    const val CLEAR = "Clear"
    /** The tag after a tier the owner set (board 2026-11-20). */
    const val YOURS = "Yours"
    const val EDIT = "Edit"
    const val PROVIDERS_LOAD_FAILED = "Couldn't load providers"
    const val SAVE_BLOCKED_FAILED = "Couldn't save blocked providers"
    const val TIER_SAVE_FAILED = "Couldn't save the tier"
    const val QUALITY = "Quality"
    const val NOT_ENOUGH_RATINGS = "Not enough ratings"
    const val NOT_ENOUGH_TASKS = "Not enough tasks"
    const val NO_RUNS_YET = "No runs yet"
    const val NOT_ENOUGH_DATA = "Not enough data"
    /** A model's Tier or Price when its accounts differ. */
    const val VARIES = "Varies"
    const val QUALITY_FOOTER = "Quality is shown, not used for routing. SubAgents: the parent session's 1–5 rating of each result, last 90 days, " +
        "recent ratings weighed more. Tasks: share of done tasks that passed on their first run; runs that hit a usage limit or a model at " +
        "capacity are left out."
    const val MAX_RUNNING = 16
    val LEVELS = listOf("S", "M", "L", "XL")

    fun decode(body: JsonElement): List<SubagentProvider> = ((body as? JsonObject)?.list("providers")).orEmpty().mapNotNull { row ->
        val slug = row.str("slug")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        SubagentProvider(slug, row.str("label") ?: slug, row.str("kind").orEmpty(), row.str("providerId"), row.str("billing").orEmpty(),
            row.list("models").mapNotNull { model ->
                val name = model.str("model")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                SubagentTierModel(name, model.strings("levels"), model.str("source"), model.bool("editable") == true, model.dbl("outputPricePerMTok"), model.str("supersededBy"),
                    SubagentQuality.of(model.obj("quality")),
                    model.obj("identity")?.let { identity -> identity.str("key")?.let { SubagentModelIdentity(it, identity.str("name")) } })
            })
    }

    /** users/me's preferences.subagentBlockedProviders; absent is none blocked. */
    fun blocked(user: JsonElement): List<String> = (user as? JsonObject)?.obj("preferences")?.strings("subagentBlockedProviders").orEmpty()

    fun tierText(levels: List<String>) = when {
        levels.isEmpty() -> NOT_SET
        levels.containsAll(LEVELS) -> "S–XL by effort"
        else -> levels.joinToString(" · ")
    }

    /** A model's Tier cell: [tierText], but an older family member reads "Older · uses <newest>" in place of Not set. */
    fun modelTierText(model: SubagentTierModel) =
        if (model.levels.isEmpty() && model.supersededBy != null) "Older · uses ${model.supersededBy}" else tierText(model.levels)

    /** Whether the Tier cell reads Older (muted, not a warning). */
    fun isOlder(model: SubagentTierModel) = model.levels.isEmpty() && model.supersededBy != null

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

    /** A model's Quality cell: "4.2 · 18 rated of 40" and "82% first pass · 34 tasks", each "Not enough …" below its minimum, and
     *  "Rated by Opus 5.5 (18)" for the SubAgents line where there is an average. */
    fun qualityLines(quality: SubagentQuality): QualityLines {
        val raters = quality.raters.joinToString(" · ") { "${it.label ?: it.provider} (${it.count})" }
        return QualityLines(
            empty = quality.runCount == 0 && quality.completedTaskCount == 0,
            subagents = quality.averageRating?.let {
                QualityLine(String.format(Locale.US, "%.1f · %d rated of %d", it, quality.ratedCount, quality.runCount), false)
            } ?: QualityLine(NOT_ENOUGH_RATINGS, true),
            raters = if (quality.averageRating != null && raters.isNotEmpty()) "Rated by $raters" else null,
            tasks = quality.firstPassRate?.let {
                QualityLine("${Math.round(it * 100)}% first pass · ${quality.completedTaskCount} tasks", false)
            } ?: QualityLine(NOT_ENOUGH_TASKS, true),
        )
    }

    /** The table's models, one per identity (a model the server names none of, from an older server, is its provider's own), by name
     *  with the numbers in it as numbers: GPT-5.6 Sol, GPT-6.1 Sol, GPT-6.2 Sol. */
    fun tableModels(providers: List<SubagentProvider>): List<SubagentModelBlock> {
        val accounts = LinkedHashMap<String, MutableList<SubagentAccount>>()
        providers.forEach { provider ->
            provider.models.forEach { model ->
                accounts.getOrPut(model.identity?.key ?: "${provider.slug}\n${model.model}") { mutableListOf() }.add(SubagentAccount(provider, model))
            }
        }
        return accounts.map { (key, listed) ->
            SubagentModelBlock(key, listed.firstNotNullOfOrNull { it.model.identity?.name } ?: listed.first().model.model, listed)
        }.sortedWith { a, b -> compareNatural(a.name, b.name) }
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

    /** Beside a model's name: its provider when it has one account, else how many. */
    fun accountsText(block: SubagentModelBlock) = block.single?.provider?.label ?: "${block.accounts.size} accounts"

    /** A model's Tier, its accounts' when they all agree, else Varies. */
    fun blockTierText(block: SubagentModelBlock) = block.accounts.map { modelTierText(it.model) }.distinct().singleOrNull() ?: VARIES

    /** A model's Price, its accounts' when they all agree, else Varies. */
    fun blockPriceText(block: SubagentModelBlock) =
        block.accounts.map { priceText(it.model, it.provider.billing) }.distinct().singleOrNull() ?: VARIES

    /** A model's Quality on one line (web's qualitySummary). */
    fun qualitySummary(quality: SubagentQuality): QualitySummary {
        val lines = qualityLines(quality)
        if (lines.empty) return QualitySummary(NO_RUNS_YET, true, null)
        val parts = listOfNotNull(
            quality.averageRating?.let { String.format(Locale.US, "Rated %.1f (%d)", it, quality.ratedCount) },
            quality.firstPassRate?.let { "${Math.round(it * 100)}% first pass · ${quality.completedTaskCount} tasks" },
        )
        val detail = listOfNotNull("SubAgents: ${lines.subagents.text}", "Tasks: ${lines.tasks.text}", lines.raters).joinToString("\n")
        return if (parts.isEmpty()) QualitySummary(NOT_ENOUGH_DATA, true, detail) else QualitySummary(parts.joinToString(" · "), false, detail)
    }

    fun priceText(model: SubagentTierModel, billing: String) = when {
        model.outputPricePerMTok != null -> String.format(Locale.US, "$%.2f", model.outputPricePerMTok)
        billing == "subscription" -> SUBSCRIPTION
        else -> "—"
    }

    /** "N of M": the providers SubAgents may use of all of them. */
    fun allowedLine(providers: List<SubagentProvider>, blocked: Collection<String>) =
        "${providers.count { it.slug !in blocked }} of ${providers.size}"

    /** The Providers row's button: "5 of 6 · Edit". */
    fun providersButton(providers: List<SubagentProvider>, blocked: Collection<String>) = "${allowedLine(providers, blocked)} · $EDIT"

    /** The blocked list after one provider's switch moves: on removes it, off adds it (once), at the end (iOS SubagentSettings.blocked). */
    fun blocked(blocked: List<String>, slug: String, allowed: Boolean): List<String> =
        blocked.filter { it != slug }.let { if (allowed) it else it + slug }
}

/**
 * The Agent form's SubAgents group (docs/mocks/subagent/05.png, its Workflows row from docs/mocks/subagent-workflow part 5): the
 * switch, Workflows, the Providers SubAgents may use, and how many run at once. The switches and Running at once are the Agent's
 * and saved with the form's Done; the providers blocked are the account's (users/me/preferences) and saved from their own list.
 * Workflows follows SubAgents: every call of a workflow is a SubAgent, so with SubAgents off it reads off and cannot be turned on.
 */
@Composable
internal fun SubagentsSection(api: ManagementApi, enabled: Boolean, setEnabled: (Boolean) -> Unit,
                              workflowsEnabled: Boolean, setWorkflowsEnabled: (Boolean) -> Unit,
                              maxRunning: Int, setMaxRunning: (Int) -> Unit) {
    var providers by remember(api) { mutableStateOf<List<SubagentProvider>?>(null) }
    var blocked by remember(api) { mutableStateOf<List<String>>(emptyList()) }
    var failure by remember(api) { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf(false) }
    LaunchedEffect(api) {
        try {
            blocked = Subagents.blocked(api.get("users/me"))
            providers = Subagents.decode(api.get("providers/subagent-tiers"))
            failure = null
        } catch (e: CancellationException) { throw e } catch (_: Exception) { failure = Subagents.PROVIDERS_LOAD_FAILED }
    }
    FormSection(Subagents.GROUP) {
        Row(Modifier.fillMaxWidth().toggleable(enabled, role = Role.Switch) { setEnabled(it) }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(Subagents.SWITCH)
                Text(Subagents.SWITCH_DETAIL, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            Switch(checked = enabled, onCheckedChange = null)
        }
        HorizontalDivider()
        val workflows = enabled && workflowsEnabled
        Row(Modifier.fillMaxWidth().toggleable(workflows, enabled = enabled, role = Role.Switch) { setWorkflowsEnabled(it) }
            .padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(Subagents.WORKFLOWS)
                Text(Subagents.WORKFLOWS_DETAIL, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            Switch(checked = workflows, onCheckedChange = null, enabled = enabled)
        }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(Subagents.PROVIDERS)
                Text(Subagents.PROVIDERS_DETAIL, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                failure?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
            }
            val listed = providers
            OutlinedButton(onClick = { editing = true }, enabled = listed != null, modifier = Modifier.testTag("subagent-providers")) {
                Text(listed?.let { Subagents.providersButton(it, blocked) } ?: Subagents.EDIT, maxLines = 1)
            }
        }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(Subagents.RUNNING)
                Text(Subagents.RUNNING_DETAIL, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            Stepper(maxRunning, 1..Subagents.MAX_RUNNING, setMaxRunning)
        }
    }
    val listed = providers
    if (editing && listed != null) SubagentProvidersDialog(listed, blocked, onDismiss = { editing = false }) { list ->
        api.patch("users/me/preferences", buildJsonObject { putJsonArray("subagentBlockedProviders") { list.forEach { add(it) } } })
        blocked = list
    }
}

/** − value +, kept within [range]. */
@Composable
private fun Stepper(value: Int, range: IntRange, set: (Int) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedButton(onClick = { set(value - 1) }, enabled = value > range.first, contentPadding = PaddingValues(0.dp),
            modifier = Modifier.size(40.dp).semantics { contentDescription = "Fewer" }) { Text("−") }
        Text("$value", Modifier.widthIn(min = 32.dp).testTag("subagents-running"), style = MaterialTheme.typography.titleMedium,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        OutlinedButton(onClick = { set(value + 1) }, enabled = value < range.last, contentPadding = PaddingValues(0.dp),
            modifier = Modifier.size(40.dp).semantics { contentDescription = "More" }) { Text("+") }
    }
}

/** Every provider with a switch, on while SubAgents may use it. Each switch writes the account's whole blocked list at once (iOS
 * SubagentProvidersSheet); one that could not be saved goes back. */
@Composable
internal fun SubagentProvidersDialog(providers: List<SubagentProvider>, blocked: List<String>, onDismiss: () -> Unit,
                                     save: suspend (List<String>) -> Unit) {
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
            catch (e: CancellationException) { throw e } catch (_: Exception) { list = before; failure = Subagents.SAVE_BLOCKED_FAILED }
            finally { saving = false }
        }
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(Subagents.PROVIDERS) }, text = {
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
            Text(Subagents.PROVIDERS_DETAIL, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
    }, confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } })
}

/**
 * The Providers page's Model tiers (docs/subagent-design.md §7), as web's Model routing and iOS draw it: a row per model, by name, with
 * its provider (or how many accounts list it), its tier, its Quality on one line and its price. A model on several accounts reads Tier
 * and Price "Varies" where they differ and opens, closed at first, to a row per account: its provider, its tier and its price. A model
 * the owner may tier (a key's own, or any of a built-in engine's catalogue) opens a menu of the four, and Clear where the owner's tier
 * can be cleared; a tier the owner set carries a Yours tag. On a phone the provider and the Quality line sit under the name.
 */
@Composable
internal fun ModelTiersSection(api: ManagementApi, revision: Long) {
    var providers by remember(api) { mutableStateOf<List<SubagentProvider>?>(null) }
    var failure by remember(api) { mutableStateOf<String?>(null) }
    var reads by remember { mutableIntStateOf(0) }
    var open by remember { mutableStateOf(emptySet<String>()) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(api, revision, reads) {
        try { providers = Subagents.decode(api.get("providers/subagent-tiers")); failure = null }
        catch (e: CancellationException) { throw e } catch (_: Exception) { if (providers == null) failure = Subagents.PROVIDERS_LOAD_FAILED }
    }
    val rows = providers.orEmpty().filter { it.models.isNotEmpty() }
    if (providers != null && rows.isEmpty() && failure == null) return
    val setTier: (SubagentTierModel, String, String?) -> Unit = { model, path, tier ->
        scope.launch {
            try {
                api.patch(path, buildJsonObject { put("model", model.model); put("tier", tier?.let(::JsonPrimitive) ?: JsonNull) })
                reads++; failure = null
            } catch (e: CancellationException) { throw e } catch (_: Exception) { failure = Subagents.TIER_SAVE_FAILED }
        }
    }
    FormSection(Subagents.TIERS, footer = Subagents.TIERS_FOOTER + "\n\n" + Subagents.QUALITY_FOOTER) {
        failure?.let { Text(it, Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.labelMedium, color = Ink.red) }
        if (providers == null && failure == null) Text("Loading…", Modifier.padding(vertical = 8.dp), color = Ink.muted)
        if (rows.isNotEmpty()) BoxWithConstraints {
            val wide = maxWidth >= 520.dp
            Column {
                TierHeader(wide)
                Subagents.tableModels(rows).forEach { block ->
                    HorizontalDivider()
                    val isOpen = block.key in open
                    ModelRow(wide, block, isOpen, onToggle = { open = if (isOpen) open - block.key else open + block.key }, setTier)
                    if (block.single == null && isOpen) block.accounts.forEach { AccountRow(wide, it, setTier) }
                }
            }
        }
    }
}

/** The room the open/closed arrow takes; a model that does not open keeps it, so every name lines up. */
private val ARROW = 16.dp

@Composable
private fun TierHeader(wide: Boolean) {
    val style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold, color = Ink.muted)
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Model", Modifier.weight(if (wide) 2.15f else 1f), style = style)
        Text("Tier", if (wide) Modifier.weight(1.1f) else Modifier.width(112.dp), style = style)
        if (wide) Text(Subagents.QUALITY, Modifier.weight(2.1f), style = style)
        Text("Price / M out", if (wide) Modifier.weight(0.75f) else Modifier.width(96.dp), style = style, textAlign = TextAlign.End)
    }
}

/** A model: the arrow (kept, unseen, where it does not open), its name and provider or account count, Tier, Quality and Price. With
 *  one account its tier is that account's; with several, Tier and Price are theirs when they agree, else Varies. */
@Composable
private fun ModelRow(wide: Boolean, block: SubagentModelBlock, isOpen: Boolean, onToggle: () -> Unit,
                     setTier: (SubagentTierModel, String, String?) -> Unit) {
    val body = MaterialTheme.typography.bodyMedium
    val small = if (wide) body else MaterialTheme.typography.bodySmall
    val name = @Composable {
        Row(if (block.single == null) Modifier.clickable(role = Role.Button, onClick = onToggle).testTag("model:${block.key}") else Modifier,
            verticalAlignment = Alignment.Top) {
            Text(if (isOpen) "▾" else "▸", Modifier.width(ARROW).alpha(if (block.single == null) 1f else 0f), style = small, color = Ink.muted)
            // The name and, on a wide screen, its provider or account count as one text that wraps rather than cuts a word off.
            Text(buildAnnotatedString {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurface)) { append(block.name) }
                if (wide) withStyle(SpanStyle(color = Ink.muted)) { append("  " + Subagents.accountsText(block)) }
            }, style = body, maxLines = if (wide) 2 else Int.MAX_VALUE)
        }
    }
    val tier = @Composable {
        val single = block.single
        if (single != null) TierCell(single.provider, single.model, body) { path, t -> setTier(single.model, path, t) }
        else Subagents.blockTierText(block).let { Text(it, style = body, color = if (it == Subagents.VARIES) Ink.muted else MaterialTheme.colorScheme.onSurface, maxLines = 1) }
    }
    val price = @Composable {
        val single = block.single
        val text = if (single != null) Subagents.priceText(single.model, single.provider.billing) else Subagents.blockPriceText(block)
        val muted = text == Subagents.VARIES || (single != null && single.model.outputPricePerMTok == null)
        Text(text, style = body, maxLines = 1, color = if (muted) Ink.muted else MaterialTheme.colorScheme.onSurface)
    }
    val quality = block.accounts.first().model.quality
    if (wide) Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.weight(2.15f)) { name() }
        Box(Modifier.weight(1.1f)) { tier() }
        Box(Modifier.weight(2.1f)) { QualityCell(block.key, quality, small) }
        Box(Modifier.weight(0.75f), contentAlignment = Alignment.CenterEnd) { price() }
    } else Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        // A phone, as iOS: the name on its own line; under it the provider or account count, Tier and Price, then the Quality line.
        name()
        Row(Modifier.fillMaxWidth().padding(start = ARROW), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Subagents.accountsText(block), Modifier.weight(1f), style = small, color = Ink.muted, maxLines = 2)
            Box(Modifier.width(112.dp)) { tier() }
            Box(Modifier.width(96.dp), contentAlignment = Alignment.CenterEnd) { price() }
        }
        Box(Modifier.padding(start = ARROW)) { QualityCell(block.key, quality, small) }
    }
}

/** One account of an open model: its provider, indented under the name, its own tier (a menu where the owner may set it) and price. */
@Composable
private fun AccountRow(wide: Boolean, account: SubagentAccount, setTier: (SubagentTierModel, String, String?) -> Unit) {
    val body = MaterialTheme.typography.bodyMedium
    val (provider, model) = account
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("account:${provider.slug}:${model.model}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(provider.label, (if (wide) Modifier.weight(2.15f) else Modifier.weight(1f)).padding(start = ARROW + 16.dp),
            style = body, color = Ink.muted, maxLines = 2)
        Box(if (wide) Modifier.weight(1.1f) else Modifier.width(112.dp)) { TierCell(provider, model, body) { path, t -> setTier(model, path, t) } }
        if (wide) Spacer(Modifier.weight(2.1f))
        Box(if (wide) Modifier.weight(0.75f) else Modifier.width(96.dp), contentAlignment = Alignment.CenterEnd) {
            Text(Subagents.priceText(model, provider.billing), style = body, maxLines = 1,
                color = if (model.outputPricePerMTok == null) Ink.muted else MaterialTheme.colorScheme.onSurface)
        }
    }
}

/** A model's Quality on one line (docs/subagent-design.md §7.1, Subagents.qualitySummary); a tap shows both lines in full and who
 *  rated, as the iOS popover does. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QualityCell(key: String, quality: SubagentQuality, style: androidx.compose.ui.text.TextStyle) {
    val summary = Subagents.qualitySummary(quality)
    val text = @Composable { modifier: Modifier ->
        Text(summary.text, modifier.testTag("quality:$key"), style = style, maxLines = 2,
            color = if (summary.muted) Ink.muted else MaterialTheme.colorScheme.onSurface)
    }
    val detail = summary.detail
    if (detail == null) { text(Modifier); return }
    val state = rememberTooltipState(isPersistent = true)
    val scope = rememberCoroutineScope()
    TooltipBox(TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above), tooltip = { PlainTooltip { Text(detail) } },
        state = state) {
        text(Modifier.clickable { scope.launch { if (state.isVisible) state.dismiss() else state.show() } }
            .semantics { contentDescription = detail })
    }
}

@Composable
private fun TierCell(provider: SubagentProvider, model: SubagentTierModel, style: androidx.compose.ui.text.TextStyle,
                     set: (String, String?) -> Unit) {
    val text = Subagents.modelTierText(model)
    val color = if (Subagents.isOlder(model)) Ink.muted else if (model.levels.isEmpty()) Ink.amber else MaterialTheme.colorScheme.onSurface
    val path = Subagents.tierPath(provider, model)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // "Older · uses <model>" is longer than the Tier column: it wraps there, every other value stays on one line.
        val lines = if (Subagents.isOlder(model)) 3 else 1
        if (path == null) Text(text, style = style, color = color, maxLines = lines)
        else {
            var open by remember { mutableStateOf(false) }
            Box {
                Text("$text ▾", Modifier.clickable(role = Role.DropdownList) { open = true }.testTag("tier:${provider.slug}:${model.model}"),
                    style = style, color = color, maxLines = lines)
                DropdownMenu(open, { open = false }) {
                    Subagents.LEVELS.forEach { level ->
                        DropdownMenuItem(text = { Text(level) }, trailingIcon = if (model.levels == listOf(level)) { { Text("✓") } } else null,
                            onClick = { open = false; set(path, level) })
                    }
                    if (Subagents.offersClear(provider, model)) {
                        DropdownMenuItem(text = { Text(Subagents.CLEAR) }, onClick = { open = false; set(path, null) })
                    }
                }
            }
        }
        // A tier the owner set (board 2026-11-20), as iOS draws it.
        if (Subagents.showsYours(model)) Text(Subagents.YOURS,
            Modifier.border(1.dp, Ink.muted.copy(alpha = 0.35f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp)
                .testTag("tier-yours:${provider.slug}:${model.model}"),
            style = MaterialTheme.typography.labelSmall, color = Ink.muted, maxLines = 1)
    }
}
