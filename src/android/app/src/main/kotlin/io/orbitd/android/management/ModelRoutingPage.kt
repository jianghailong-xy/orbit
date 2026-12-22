package io.orbitd.android.management

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.cards.SettingChangedLine
import io.orbitd.android.cards.settingRow
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

/**
 * Settings → Providers → Model routing (web `ModelRoutingPage.tsx`): first the account's two routing switches — Route by tier, and
 * Optimize For under it while it is on — then every model with the tier it is routed at, set here, beside how its SubAgent runs went
 * in the period (docs/subagent-design.md §7). The period filters the runs, not the tiers. No Agent filter and no Workflows view here.
 */
@Composable
internal fun ModelRoutingPage(api: ManagementApi, revision: Long) {
    val l10n = LocalOrbitL10n.current
    val record = remember(api) { PersonalRecord { api.get("users/me") } }
    PersonalRecordLifecycle(record, revision)
    val preference = rememberPreferenceWrite(api, record)
    val user = record.value as? JsonObject
    val preferences = user?.get("preferences") as? JsonObject ?: JsonObject(emptyMap())
    var providers by remember(api) { mutableStateOf<List<SubagentProvider>?>(null) }
    var tiersFailure by remember(api) { mutableStateOf<String?>(null) }
    var tierReads by remember { mutableIntStateOf(0) }
    var retries by remember { mutableIntStateOf(0) }
    var editingProviders by remember { mutableStateOf(false) }
    LaunchedEffect(api, revision, tierReads, retries) {
        try { providers = Subagents.decode(api.get("providers/subagent-tiers")); tiersFailure = null }
        catch (e: CancellationException) { throw e } catch (e: Exception) { tiersFailure = ModelRouting.errorMessage(e) }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(l10n.t(Settings.modelRoutingDescription), Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (record.busy || record.stale || record.error != null) PersonalRecordStatus(record)
        SettingsGroup(l10n.t(Settings.modelRoutingSectionRouting)) {
            // On unless the account turned it off: only turning it off is ever written (iOS 9fb3ae6ee).
            SettingsSwitch(l10n.t(Settings.routeByTier), smartModelSelection(preferences), record.ready, Modifier.settingRow("modelRouting"),
                detail = l10n.t(Settings.routeByTierFull)) { preference("modelRouting", JsonPrimitive(it)) }
            SettingChangedLine("modelRouting", user, preference)
            // Account-wide, one answer for every Agent (docs/mocks/routing-mode-account/01-account-wide-optimize-for.png): absent reads
            // as Balance, and a segment writes the preference alone the moment it moves. Only Route by tier reads it, so it shows only
            // while that is on (owner, 2026-11-20); the saved value is kept while it is off.
            if (smartModelSelection(preferences)) {
                HorizontalDivider()
                ListItem(headlineContent = { Text(l10n.t(Settings.optimizeFor)) }, colors = settingsRowColors(), modifier = Modifier.settingRow("optimizeFor"),
                    supportingContent = { Text(l10n.t(Settings.optimizeForDescription)) })
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
                    OPTIMIZE_FOR_VALUES.forEachIndexed { index, value ->
                        val label = when (value) {
                            "cost" -> l10n.t(Settings.optimizeCost)
                            "intelligence" -> l10n.t(Settings.optimizeIntelligence)
                            else -> l10n.t(Settings.optimizeBalance)
                        }
                        SegmentedButton(selected = optimizeFor(preferences) == value, onClick = { preference("optimizeFor", JsonPrimitive(value)) },
                            enabled = record.ready, shape = SegmentedButtonDefaults.itemShape(index, OPTIMIZE_FOR_VALUES.size), icon = {},
                            // M3's 12dp a side clips "Intelligence" on a 393dp phone.
                            contentPadding = PaddingValues(horizontal = 4.dp)) {
                            Text(label, maxLines = 1)
                        }
                    }
                }
                SettingChangedLine("optimizeFor", user, preference)
            }
            HorizontalDivider()
            val relaxBlockedPins = (preferences["relaxBlockedPins"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true
            SettingsSwitch(l10n.t(Settings.runPinnedElsewhere), relaxBlockedPins, record.ready, Modifier.settingRow("relaxBlockedPins"),
                detail = l10n.t(Settings.runPinnedElsewhereDescription)) {
                preference("relaxBlockedPins", JsonPrimitive(it))
            }
            SettingChangedLine("relaxBlockedPins", user, preference)
            HorizontalDivider()
            val blocked = Subagents.blocked(user ?: JsonObject(emptyMap()))
            ListItem(
                headlineContent = { Text(l10n.t(Settings.subagentBlockedProviders)) },
                supportingContent = { Text(Subagents.providersLine(providers, blocked, l10n)) },
                trailingContent = {
                    OutlinedButton(onClick = { editingProviders = true }, enabled = providers != null && record.ready,
                        modifier = Modifier.testTag("model-routing-subagent-providers")) {
                        Text(l10n.t(Common.edit), maxLines = 1)
                    }
                },
                colors = settingsRowColors(),
                modifier = Modifier.settingRow("subagentBlockedProviders")
                    .clickable(enabled = providers != null && record.ready, role = Role.Button) { editingProviders = true },
            )
            SettingChangedLine("subagentBlockedProviders", user, preference)
        }
        val listedProviders = providers
        if (editingProviders && listedProviders != null) {
            SubagentProvidersDialog(listedProviders, Subagents.blocked(user ?: JsonObject(emptyMap())),
                onDismiss = { editingProviders = false }) { list ->
                if (!record.mutate {
                        api.patch("users/me/preferences", buildJsonObject { putJsonArray("subagentBlockedProviders") { list.forEach { add(it) } } })
                    }) throw IllegalStateException(l10n.t(Settings.subagentsSaveBlockedFailed))
            }
        }
        ModelsGroup(api, revision, providers, tiersFailure, onTierSaved = { tierReads++ }, onRetry = { tiersFailure = null; retries++ })
        Spacer(Modifier.height(48.dp))
    }
}

/** The Models group: the period, then every model's row in its section, then the two footnotes. */
@Composable
private fun ModelsGroup(api: ManagementApi, revision: Long, providers: List<SubagentProvider>?, tiersFailure: String?,
                        onTierSaved: () -> Unit, onRetry: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    var period by rememberSaveable { mutableStateOf(ReportPeriod.DEFAULT) }
    var groups by remember(api) { mutableStateOf<List<SubagentReportGroup>?>(null) }
    var reportFailure by remember(api) { mutableStateOf<String?>(null) }
    var saveFailure by remember { mutableStateOf<String?>(null) }
    var retries by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(api, revision, period, retries) {
        val since = ModelRouting.since(period, System.currentTimeMillis())
        try {
            groups = ModelRouting.decode(api.get("tasks/model-routing/report/subagents", listOfNotNull(since?.let { "since" to it })))
            reportFailure = null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { reportFailure = ModelRouting.errorMessage(e) }
    }
    fun setTier(path: String, model: String, tier: String?) {
        scope.launch {
            try {
                api.patch(path, buildJsonObject { put("model", model); put("tier", tier?.let(::JsonPrimitive) ?: JsonNull) })
                onTierSaved(); saveFailure = null
            } catch (e: CancellationException) { throw e } catch (_: Exception) { saveFailure = l10n.t(Settings.subagentsTierSaveFailed) }
        }
    }

    SettingsGroup(l10n.t(Settings.modelRoutingSectionModels)) {
        SettingsPicker(l10n.t(Settings.modelRoutingPeriod), null, period.name, ReportPeriod.entries.map { it.name to it.label(l10n) }, enabled = true) { picked ->
            // A new period's runs are read afresh: the old period's figures are not shown under the new name.
            period = ReportPeriod.valueOf(picked); groups = null; reportFailure = null
        }
        HorizontalDivider()
        Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
            val failure = reportFailure ?: tiersFailure
            val listed = providers
            val report = groups
            when {
                failure != null -> Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(ModelRouting.loadFailed(failure, l10n), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    OutlinedButton(onClick = { onRetry(); reportFailure = null; retries++ }) { Text(l10n.t(Common.retry)) }
                }
                listed == null || report == null -> Box(Modifier.fillMaxWidth().padding(vertical = 16.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(28.dp).testTag("model-routing-loading"))
                }
                else -> ModelsList(listed, report, period, saveFailure, ::setTier)
            }
        }
    }
    listOf(l10n.t(Settings.modelRoutingSubagentsFoot), l10n.t(Settings.subagentsQualityFoot)).forEach {
        Text(it, Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun ModelsList(providers: List<SubagentProvider>, groups: List<SubagentReportGroup>, period: ReportPeriod, saveFailure: String?,
                       setTier: (String, String, String?) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val sections = ModelRouting.sections(providers, groups)
    if (groups.isEmpty() && sections.tiered.isEmpty() && sections.idle.isEmpty()) {
        Text(ModelRouting.noneRan(period, l10n), Modifier.padding(vertical = 8.dp), color = Ink.muted)
        return
    }
    var showIdle by remember { mutableStateOf(false) }
    // The models whose accounts are open, by section; every model starts closed.
    var open by remember { mutableStateOf(emptySet<String>()) }
    val toggle: (String) -> Unit = { key -> open = if (key in open) open - key else open + key }
    val (totals, outside) = ModelRouting.totals(groups, sections, period, l10n)
    Text(buildAnnotatedString {
        append(totals)
        outside?.let { append(" · "); withStyle(SpanStyle(color = Ink.amber)) { append(it) } }
    }, Modifier.padding(vertical = 8.dp).testTag("model-routing-totals"), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
    saveFailure?.let { Text(it, Modifier.padding(vertical = 4.dp), style = MaterialTheme.typography.labelMedium, color = Ink.red) }
    BoxWithConstraints {
        val wide = maxWidth >= 520.dp
        Column {
            TierHeader(wide)
            if (sections.tiered.isNotEmpty()) SectionRow(l10n.t(Settings.modelRoutingRoutedByTier))
            ModelBlocks(wide, sections.tiered, RanAt.TIERS, "tiered", open, toggle, setTier)
            if (sections.named.isNotEmpty()) SectionRow(l10n.t(Settings.modelRoutingCalledByName), l10n.t(Settings.modelRoutingCalledByNameNote))
            ModelBlocks(wide, sections.named, RanAt.NAMED, "named", open, toggle, setTier)
            if (sections.notRouted.isNotEmpty()) SectionRow(l10n.t(Settings.modelRoutingNotRouted))
            ModelBlocks(wide, sections.notRouted, RanAt.NOT_ROUTED, "not-routed", open, toggle, setTier)
            if (sections.idle.isNotEmpty()) {
                HorizontalDivider()
                Text(ModelRouting.idleFold(sections.idle.size, showIdle, l10n),
                    Modifier.fillMaxWidth().clickable(role = Role.Button) { showIdle = !showIdle }.padding(vertical = 10.dp).testTag("model-routing-idle"),
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.muted)
                if (showIdle) ModelBlocks(wide, sections.idle, RanAt.TIERS, "idle", open, toggle, setTier)
            }
        }
    }
}

/** A section's header row: its title, and the note beside it where it has one. */
@Composable
private fun SectionRow(title: String, note: String? = null) {
    HorizontalDivider()
    Column(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface)
        note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
    }
}

/** A section's models, one row each (web ModelBlock); a model on several accounts opens, closed at first, to a row per account. */
@Composable
private fun ModelBlocks(wide: Boolean, blocks: List<RoutingModelBlock>, ranAt: RanAt, section: String, open: Set<String>,
                        toggle: (String) -> Unit, setTier: (String, String, String?) -> Unit) {
    blocks.forEach { block ->
        val key = "$section:${block.key}"
        val isOpen = key in open
        HorizontalDivider()
        ModelRow(wide, block, ranAt, isOpen, onToggle = { toggle(key) }, setTier)
        if (block.single == null && isOpen) block.accounts.forEach { AccountRow(wide, it, ranAt, setTier) }
    }
}

/** The room the open/closed arrow takes; a model that does not open keeps it, so every name lines up. */
private val ARROW = 16.dp

@Composable
private fun TierHeader(wide: Boolean) {
    val l10n = LocalOrbitL10n.current
    val style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold, color = Ink.muted)
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(l10n.t(Settings.modelRoutingColModel), Modifier.weight(if (wide) 2.15f else 1f), style = style)
        Text(l10n.t(Settings.modelRoutingColTier), if (wide) Modifier.weight(1.1f) else Modifier.width(112.dp), style = style)
        if (wide) Text(l10n.t(Settings.modelRoutingColQuality), Modifier.weight(2.1f), style = style)
        Text(l10n.t(Settings.modelRoutingColPrice), if (wide) Modifier.weight(0.75f) else Modifier.width(96.dp), style = style, textAlign = TextAlign.End)
    }
}

/** A model (web ModelBlock, as Model tiers drew it in d462b3f916): the arrow (kept, unseen, where it does not open), its name and
 *  provider or account count, Tier, Quality and Price; then the flag when routing took it outside its tiers, and its runs summed over
 *  its accounts — Ran at, Runs, Done, Cost. With one account its tier is that account's; with several, Tier and Price are theirs when
 *  they agree, else Varies. */
@Composable
private fun ModelRow(wide: Boolean, block: RoutingModelBlock, ranAt: RanAt, isOpen: Boolean, onToggle: () -> Unit,
                     setTier: (String, String, String?) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val varies = l10n.t(Settings.subagentsVaries)
    val body = MaterialTheme.typography.bodyMedium
    val small = if (wide) body else MaterialTheme.typography.bodySmall
    val tag = block.key.replace('\n', ':')
    val name = @Composable {
        Row(if (block.single == null) Modifier.clickable(role = Role.Button, onClick = onToggle).testTag("model:$tag") else Modifier,
            verticalAlignment = Alignment.Top) {
            Text(if (isOpen) "▾" else "▸", Modifier.width(ARROW).alpha(if (block.single == null) 1f else 0f), style = small, color = Ink.muted)
            // The name and, on a wide screen, its provider or account count as one text that wraps rather than cuts a word off.
            Text(buildAnnotatedString {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurface)) { append(block.modelLabel) }
                if (wide) withStyle(SpanStyle(color = Ink.muted)) { append("  " + ModelRouting.accountsText(block, l10n)) }
            }, style = body, maxLines = if (wide) 2 else Int.MAX_VALUE)
        }
    }
    val tier = @Composable {
        val single = block.single
        val provider = single?.provider
        val model = single?.model
        if (provider != null && model != null) TierCell(provider, model, body) { path, t -> setTier(path, model.model, t) }
        else ModelRouting.blockTierText(block, l10n).let {
            Text(it, style = body, color = if (it == varies || it == "—") Ink.muted else MaterialTheme.colorScheme.onSurface, maxLines = 1)
        }
    }
    val price = @Composable {
        val model = block.single?.model
        val text = ModelRouting.blockPriceText(block, l10n)
        val muted = text == varies || text == "—" || (block.single != null && model?.outputPricePerMTok == null)
        Text(text, style = body, maxLines = 1, color = if (muted) Ink.muted else MaterialTheme.colorScheme.onSurface)
    }
    val quality = @Composable {
        val q = block.quality
        if (q != null) QualityCell(block.key, q, small) else Text("—", style = small, color = Ink.muted)
    }
    val flag = @Composable {
        (if (ranAt == RanAt.TIERS) ModelRouting.flag(block, l10n) else null)?.let {
            Text(it, Modifier.padding(start = ARROW).testTag("routing-flag:$tag"), style = MaterialTheme.typography.bodySmall, color = Ink.amber)
        }
    }
    val learned = @Composable { modifier: Modifier -> block.single?.model?.let { LearnedMarks(it, "tier-learned:$tag", modifier) } ?: Unit }
    if (wide) Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(2.15f)) { name(); flag() }
            Column(Modifier.weight(1.1f)) { tier(); learned(Modifier) }
            Box(Modifier.weight(2.1f)) { quality() }
            Box(Modifier.weight(0.75f), contentAlignment = Alignment.CenterEnd) { price() }
        }
        Figures(block, ranAt, "routing-figures:$tag", Modifier.padding(start = ARROW))
    } else Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        // A phone, as iOS: the name on its own line; under it the provider or account count, Tier and Price, the mark of a tier
        // performance set, the flag, the Quality line, then the runs.
        name()
        Row(Modifier.fillMaxWidth().padding(start = ARROW), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(ModelRouting.accountsText(block, l10n), Modifier.weight(1f), style = small, color = Ink.muted, maxLines = 2)
            Box(Modifier.width(112.dp)) { tier() }
            Box(Modifier.width(96.dp), contentAlignment = Alignment.CenterEnd) { price() }
        }
        learned(Modifier.padding(start = ARROW))
        flag()
        Box(Modifier.padding(start = ARROW)) { quality() }
        Figures(block, ranAt, "routing-figures:$tag", Modifier.padding(start = ARROW))
    }
}

/** One account of an open model: its provider, indented under the name, its own tier (a menu where the owner may set it) and price,
 *  its flag, and its own runs. */
@Composable
private fun AccountRow(wide: Boolean, account: RoutingModelRow, ranAt: RanAt, setTier: (String, String, String?) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val body = MaterialTheme.typography.bodyMedium
    val provider = account.provider
    val model = account.model
    val tag = account.key.replace('\n', ':')
    val indent = ARROW + 16.dp
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("account:$tag"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(account.providerLabel ?: "—", (if (wide) Modifier.weight(2.15f) else Modifier.weight(1f)).padding(start = indent),
                style = body, color = Ink.muted, maxLines = 2)
            Column(if (wide) Modifier.weight(1.1f) else Modifier.width(112.dp)) {
                if (provider != null && model != null) TierCell(provider, model, body) { path, t -> setTier(path, model.model, t) }
                else Text("—", style = body, color = Ink.muted)
                if (wide && model != null) LearnedMarks(model, "tier-learned:$tag")
            }
            if (wide) Spacer(Modifier.weight(2.1f))
            Box(if (wide) Modifier.weight(0.75f) else Modifier.width(96.dp), contentAlignment = Alignment.CenterEnd) {
                if (provider != null && model != null) Text(Subagents.priceText(model, provider.billing, l10n), style = body, maxLines = 1,
                    color = if (model.outputPricePerMTok == null) Ink.muted else MaterialTheme.colorScheme.onSurface)
                else Text("—", style = body, color = Ink.muted)
            }
        }
        if (!wide && model != null) LearnedMarks(model, "tier-learned:$tag", Modifier.padding(start = indent))
        (if (ranAt == RanAt.TIERS) ModelRouting.flag(account, l10n) else null)?.let {
            Text(it, Modifier.padding(start = indent).testTag("routing-account-flag:$tag"), style = MaterialTheme.typography.bodySmall,
                color = Ink.amber)
        }
        Figures(account, ranAt, "routing-account-figures:$tag", Modifier.padding(start = indent))
    }
}

/** The mark of each tier performance set on a model, a line apiece under its tier (docs/model-tier-adaptive-design.md §7.6). */
@Composable
private fun LearnedMarks(model: SubagentTierModel, tag: String, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val texts = Subagents.learnedTexts(model, l10n)
    if (texts.isEmpty()) return
    Column(modifier.testTag(tag)) {
        texts.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary) }
    }
}

/** A model's Quality on one line (docs/subagent-design.md §7.1, Subagents.qualitySummary); a tap shows both lines in full and who
 *  rated, as the iOS popover does. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QualityCell(key: String, quality: SubagentQuality, style: androidx.compose.ui.text.TextStyle) {
    val l10n = LocalOrbitL10n.current
    val summary = Subagents.qualitySummary(quality, l10n)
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

/** "Ran at S 3 · L 1 ⚑   Runs 4   Done 75%   Cost $0.42": the web's four columns, a phone's width allowing, on one line, of a model or
 *  one of its accounts. A tier the model is not set to now is in the flag colour and carries the flag mark. */
@Composable
private fun Figures(row: RoutingRuns, ranAt: RanAt, tag: String, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val muted = Ink.muted
    val amber = Ink.amber
    val on = MaterialTheme.colorScheme.onSurface
    val text = buildAnnotatedString {
        fun label(word: String) = withStyle(SpanStyle(color = muted)) { append(word); append(" ") }
        label(l10n.t(Settings.modelRoutingColRanAt))
        ModelRouting.ranAtSegments(row, ranAt, l10n).forEachIndexed { index, (segment, outside) ->
            if (index > 0) withStyle(SpanStyle(color = muted)) { append(" · ") }
            withStyle(SpanStyle(color = if (outside) amber else if (row.runs == 0 || ranAt != RanAt.TIERS) muted else on)) { append(segment) }
        }
        append("   "); label(l10n.t(Settings.modelRoutingColRuns))
        withStyle(SpanStyle(color = if (row.runs == 0) muted else on)) { append("${row.runs}") }
        append("   "); label(l10n.t(Settings.modelRoutingColDone))
        val done = ModelRouting.doneText(row)
        withStyle(SpanStyle(color = if (done == "—") muted else on)) { append(done) }
        append("   "); label(l10n.t(Settings.modelRoutingColCost))
        val cost = ModelRouting.costCell(row)
        withStyle(SpanStyle(color = if (cost == "—") muted else on)) { append(cost) }
    }
    Text(text, modifier.padding(top = 2.dp).testTag(tag).semantics { contentDescription = ModelRouting.figuresDescription(row, ranAt, l10n) },
        style = MaterialTheme.typography.bodySmall)
}
