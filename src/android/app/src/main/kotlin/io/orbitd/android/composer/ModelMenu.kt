package io.orbitd.android.composer

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.EngineAccounts
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import kotlinx.serialization.json.*

private sealed interface ModelSubmenu {
    data object Provider : ModelSubmenu
    data object Effort : ModelSubmenu
    data object Speed : ModelSubmenu
    data class CursorSetting(val id: String) : ModelSubmenu
}

/**
 * The composer's model menu, anchored to the model chip as a floating [OrbitDropdownMenu] card (iOS `ComposerView.modelMenu`):
 * opens on the session's engine name, then an optional Provider submenu (when another credential or account exists), the
 * current provider's models with "Current" under the active one, and one-level-down submenus for Effort, Cursor CLI model
 * parameters (Context / Speed), and fast-lane Speed so secondary settings stay reachable without scrolling past long model lists.
 * [openOnProvider] opens it on the Provider list (the composer's Use another provider). On a key with no models configured, the
 * models give way to a note and Add a model, which [addModel] opens (board provider-key-no-models ④).
 */
@Composable
internal fun ModelMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    model: ComposerModel,
    state: ComposerState,
    detail: JsonObject,
    usable: Boolean,
    smart: JsonObject?,
    taskId: String?,
    openTask: ((String) -> Unit)?,
    openRunner: ((String, String) -> Unit)?,
    isDriveDraft: Boolean,
    openOnProvider: Boolean = false,
    addModel: ((JsonObject) -> Unit)? = null,
) {
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    var submenu by remember(expanded) { mutableStateOf<ModelSubmenu?>(if (expanded && openOnProvider) ModelSubmenu.Provider else null) }
    val catalog = state.catalog
    val provider = detail.text("provider") ?: ""
    val engine = catalog?.engineOf(detail) ?: ProviderEngines.sessionEngine(detail.text("engine") ?: detail.text("lastEngine"), provider, emptyList())
    val chosen = detail.text("model") ?: ""
    val enabled = usable && !state.busy && catalog != null && state.draft.pending == null
    val draft = model.target != null
    val amber = LocalOrbitColors.current.needsYou

    fun change(key: String, value: String) {
        model.config(buildJsonObject { put(key, value) })
    }

    val antigravityKey = catalog?.antigravityKeyAvailable(detail) == true
    val options = catalog?.credentials(engine, antigravityKey).orEmpty()
    val currentProvider = catalog?.current(engine, provider, antigravityKey)
    val gone = catalog?.gone(engine, provider)
    val hasAccountRows = catalog != null && options.any { option ->
        val here = option.id == provider
        option.kind == CredentialKind.LOGIN &&
            (option.unavailable == null || here) &&
            !option.regionBlocked &&
            catalog.accountChoices(engine).size >= 2 &&
            (draft || here && (catalog.movesAccounts(engine) || engine == CursorRuntime.ENGINE))
    }
    val unlistedCurrent = options.none { it.id == provider } && provider.isNotEmpty()
    val showProvider = catalog != null && !isDriveDraft && (options.size > 1 || hasAccountRows || gone != null || unlistedCurrent)
    val providerValue = if (catalog != null && currentProvider != null) {
        gone?.let(words::word) ?: catalog.providerValue(currentProvider, engine, detail, state.draft.resumeConfig, draft)
            .let { if (currentProvider.kind == CredentialKind.POOL || currentProvider.kind == CredentialKind.KEY) it else words.word(it) }
    } else ""

    val cursorPick = if (engine == CursorRuntime.ENGINE) CursorRuntime.pick(chosen, catalog, provider) else null
    val cursorAuto = CursorRuntime.onAuto(engine, chosen)
    val chosenName = cursorPick?.model ?: chosen
    val levels = catalog?.efforts(engine, provider, chosen).orEmpty()
    val cursorSettings = if (cursorPick != null && !cursorAuto) CursorRuntime.settingRows(cursorPick) else emptyList()
    val showsFast = catalog?.fast(engine, provider, chosen) == true

    OrbitDropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        modifier = Modifier.widthIn(min = 250.dp, max = 280.dp).testTag("composer-model-menu"),
        offset = DpOffset(0.dp, (-6).dp),
    ) {
        when (val active = submenu) {
            null -> {
                // Engine title header (iOS `engineTitleLabel`): the CLI this session runs on for good.
                Text(
                    text = ProviderEngines.cliName(engine),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 10.dp)
                        .testTag("composer-engine-title"),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)

                // Task run routed by smart selection: opens on the tier, its first reason, and scope note.
                smart?.let {
                    Box(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
                        SmartRouteNote(it)
                    }
                    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
                }

                // Provider submenu trigger, shown only when there is another credential/account or a gone key.
                if (showProvider) {
                    ModelSubmenuTrigger(
                        title = l10n.t(Sessions.pickerProvider),
                        value = providerValue,
                        valueColor = if (gone != null) amber else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.testTag("composer-provider"),
                        valueModifier = Modifier.testTag("composer-provider-value"),
                        onClick = { submenu = ModelSubmenu.Provider },
                    )
                    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
                }

                if (state.catalogLoading && catalog == null) {
                    Box(
                        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp).testTag("composer-model-loading"),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    }
                }
                state.catalogError?.let { errorText ->
                    ModelMenuNote(errorText)
                    ModelMenuChoiceRow(
                        label = l10n.t(Sessions.pickerRetryCatalog),
                        selected = false,
                        enabled = true,
                        onClick = model::loadCatalog,
                    )
                }

                val rows = catalog?.models(engine, provider).orEmpty()
                val noModelsKey = KeyNoModels.shown(engine, provider, catalog)
                if (noModelsKey != null) {
                    ModelMenuNote(KeyNoModels.menuNote(l10n), Modifier.testTag("composer-no-models-menu-note"))
                    if (addModel != null) ModelMenuChoiceRow(
                        label = KeyNoModels.menuAddModel(l10n),
                        selected = false,
                        enabled = true,
                        modifier = Modifier.testTag("composer-add-model-menu"),
                        onClick = { onDismissRequest(); addModel(noModelsKey) },
                    )
                } else if (catalog != null) {
                    Column(Modifier.fillMaxWidth().testTag("composer-model-list")) {
                        rows.forEach { row ->
                            val id = row.text("value")
                            val label = row.text("label") ?: id.orEmpty()
                            val isSelected = id == chosenName
                            ModelMenuChoiceRow(
                                label = label,
                                subtitle = accountSubtitle(if (provider == OrbitModels.PROVIDER) OrbitModels.price(id.orEmpty(), l10n) else null, isSelected, l10n),
                                selected = isSelected,
                                enabled = enabled,
                                onClick = {
                                    if (id == null) return@ModelMenuChoiceRow
                                    model.config(buildJsonObject {
                                        put("model", id)
                                        val effort = detail.text("effort") ?: ""
                                        if (row.strings("reasoningLevels").isNotEmpty() && effort !in row.strings("reasoningLevels")) {
                                            put("effort", row.text("defaultReasoningLevel") ?: "")
                                        } else if (engine == CursorRuntime.ENGINE && row.strings("reasoningLevels").isEmpty() && effort.isNotEmpty()) {
                                            put("effort", "")
                                        }
                                    })
                                    onDismissRequest()
                                },
                            )
                        }
                        if (rows.isEmpty()) {
                            ModelMenuNote(l10n.t(Sessions.pickerNoReportedModels))
                        }
                    }
                }

                val hasSettings = cursorAuto || levels.isNotEmpty() || cursorSettings.isNotEmpty() || showsFast
                if (hasSettings) {
                    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
                    if (cursorAuto) {
                        ModelMenuNote(CursorRuntime.autoNote(l10n), Modifier.testTag("composer-cursor-auto-note"))
                    } else {
                        if (levels.isNotEmpty()) {
                            ModelSubmenuTrigger(
                                title = l10n.t(Sessions.pickerEffort),
                                value = words.effort(detail.text("effort")),
                                enabled = enabled,
                                modifier = Modifier.testTag("composer-effort"),
                                onClick = { submenu = ModelSubmenu.Effort },
                            )
                        }
                        cursorSettings.forEach { setting ->
                            ModelSubmenuTrigger(
                                title = words.word(setting.title),
                                value = words.word(setting.label),
                                enabled = enabled,
                                modifier = Modifier.testTag("composer-cursor-${setting.title.lowercase()}"),
                                onClick = { submenu = ModelSubmenu.CursorSetting(setting.id) },
                            )
                        }
                    }
                    if (showsFast) {
                        ModelSubmenuTrigger(
                            title = l10n.t(Sessions.pickerSpeed),
                            value = l10n.t(if (detail.flag("fastMode") == true) Sessions.pickerFast else Sessions.pickerStandard),
                            enabled = enabled,
                            modifier = Modifier.testTag("composer-speed"),
                            onClick = { submenu = ModelSubmenu.Speed },
                        )
                    }
                }

                if (smart != null && taskId != null && openTask != null) {
                    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
                    ModelMenuChoiceRow(
                        label = l10n.t(Sessions.pickerOpenTask),
                        selected = false,
                        enabled = true,
                        modifier = Modifier.testTag("composer-open-task"),
                        onClick = { onDismissRequest(); openTask(taskId) },
                    )
                }
            }

            ModelSubmenu.Provider -> {
                ModelSubmenuHeader(
                    title = l10n.t(Sessions.pickerProvider),
                    value = providerValue,
                    valueColor = if (gone != null) amber else MaterialTheme.colorScheme.onSurfaceVariant,
                    valueModifier = Modifier.testTag("composer-provider-value"),
                    onBack = { submenu = null },
                )
                if (catalog != null && currentProvider != null) {
                    ProviderSubmenuContent(
                        model = model,
                        catalog = catalog,
                        engine = engine,
                        provider = provider,
                        options = options,
                        current = currentProvider,
                        gone = gone,
                        detail = detail,
                        held = state.draft.resumeConfig,
                        enabled = enabled,
                        fix = openRunner?.let { open ->
                            { fixEngine: String ->
                                catalog.runner.text("id")?.let { runner ->
                                    onDismissRequest()
                                    open(runner, fixEngine)
                                }
                            }
                        },
                        close = onDismissRequest,
                    )
                }
            }

            ModelSubmenu.Effort -> {
                val currentEffort = detail.text("effort").orEmpty()
                ModelSubmenuHeader(
                    title = l10n.t(Sessions.pickerEffort),
                    value = words.effort(currentEffort),
                    onBack = { submenu = null },
                )
                (listOf("") + levels).forEach { effort ->
                    val isSelected = effort == currentEffort
                    ModelMenuChoiceRow(
                        label = words.effort(effort),
                        subtitle = if (isSelected) l10n.t(Sessions.pickerCurrent) else null,
                        selected = isSelected,
                        enabled = enabled,
                        modifier = Modifier.testTag("composer-effort:${effort.ifBlank { "default" }}"),
                        onClick = { change("effort", effort); onDismissRequest() },
                    )
                }
            }

            ModelSubmenu.Speed -> {
                val currentFast = detail.flag("fastMode") == true
                ModelSubmenuHeader(
                    title = l10n.t(Sessions.pickerSpeed),
                    value = l10n.t(if (currentFast) Sessions.pickerFast else Sessions.pickerStandard),
                    onBack = { submenu = null },
                )
                listOf(false to l10n.t(Sessions.pickerStandard), true to l10n.t(Sessions.pickerFast)).forEach { (fast, label) ->
                    val isSelected = fast == currentFast
                    ModelMenuChoiceRow(
                        label = label,
                        subtitle = if (isSelected) l10n.t(Sessions.pickerCurrent) else null,
                        selected = isSelected,
                        enabled = enabled,
                        modifier = Modifier.testTag("composer-speed:${if (fast) "fast" else "standard"}"),
                        onClick = {
                            model.config(buildJsonObject { put("fastMode", fast) })
                            onDismissRequest()
                        },
                    )
                }
            }

            is ModelSubmenu.CursorSetting -> {
                val setting = cursorSettings.firstOrNull { it.id == active.id }
                if (setting == null || cursorPick == null) {
                    LaunchedEffect(active.id) { submenu = null }
                } else {
                    ModelSubmenuHeader(
                        title = words.word(setting.title),
                        value = words.word(setting.label),
                        onBack = { submenu = null },
                    )
                    setting.values.forEach { (value, label) ->
                        val isSelected = value == setting.value
                        ModelMenuChoiceRow(
                            label = words.word(label),
                            subtitle = if (isSelected) l10n.t(Sessions.pickerCurrent) else null,
                            selected = isSelected,
                            enabled = enabled,
                            modifier = Modifier.testTag("composer-cursor-${setting.title.lowercase()}:$value"),
                            onClick = {
                                change("model", CursorRuntime.encodeModel(cursorPick.model, cursorPick.parameters + (setting.id to value), cursorPick.row))
                                onDismissRequest()
                            },
                        )
                    }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun ProviderSubmenuContent(
    model: ComposerModel,
    catalog: ComposerCatalog,
    engine: String,
    provider: String,
    options: List<ProviderOption>,
    current: ProviderOption,
    gone: String?,
    detail: JsonObject,
    held: JsonObject,
    enabled: Boolean,
    fix: ((engine: String) -> Unit)?,
    close: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    val runnerName = RunnerPage.displayName(catalog.runner)
    val amber = LocalOrbitColors.current.needsYou
    val draft = model.target != null
    val moveBlocked = CursorRuntime.moveBlocked(engine, detail, catalog.runner, draft)
    var hasGroupAbove = false

    fun pick(option: ProviderOption, account: String? = null) {
        model.config(buildJsonObject {
            put("provider", option.id); put("engine", engine)
            account?.let { put("account", it) }
            put("model", if (draft) catalog.newSessionModel(engine, option.id, detail) else catalog.defaultModel(engine, option.id))
            put("effort", "")
        })
        close()
    }

    @Composable
    fun optionRow(option: ProviderOption) {
        val here = option.id == provider
        val blocked = option.unavailable != null && !here
        val repair = option.fixEngine?.takeIf { blocked && fix != null }
        val rowEnabled = enabled && (!blocked || repair != null) && !(moveBlocked && !here)
        val label = if (blocked) {
            val fixSuffix = option.fixEngine?.takeUnless { option.regionBlocked }?.let { ProviderChoices.fixSuffix(it, option.unavailable) }
            l10n.t(Sessions.pickerUnavailable, mapOf("name" to words.name(option), "reason" to words.reason(option.unavailable.orEmpty(), fixSuffix.orEmpty())))
        } else {
            words.name(option)
        }
        // A key with no models configured says so where a sign-in says its account (board provider-key-no-models ②).
        val noModels = !blocked && option.noModels
        val subtitle = if (blocked) null else accountSubtitle(if (noModels) "⚠ ${KeyNoModels.configured(l10n)}" else option.detail?.let(words::word), selected = here, l10n)
        ModelMenuChoiceRow(
            label = label,
            subtitle = subtitle,
            subtitleColor = if (noModels) amber else MaterialTheme.colorScheme.onSurfaceVariant,
            selected = here && !blocked,
            enabled = rowEnabled,
            maxTitleLines = 3,
            modifier = Modifier.testTag("composer-provider:${option.id}"),
            onClick = {
                if (repair != null) fix?.invoke(repair)
                else if (!here) pick(option)
                else close()
            },
        )
        option.notice?.let { ModelMenuNote(words.word(it)) }
    }

    if (options.none { it.id == provider } && provider.isNotEmpty()) {
        if (current.kind == CredentialKind.KEY) ModelSubmenuSectionHeader(l10n.t(Sessions.pickerSessionKey))
        val statusText = gone?.let { if (it == EngineCopy.KEY_DELETED) l10n.t(Sessions.pickerDeleted) else words.word(it) } ?: current.detail?.let(words::word)
        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 9.dp)
                .testTag("composer-provider-current"),
        ) {
            Text(words.name(current), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            statusText?.let {
                Text(
                    text = if (gone != null) it else accountSubtitle(it, selected = true, l10n).orEmpty(),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (gone != null) amber else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        hasGroupAbove = true
    }

    val own = options.filter { it.kind in setOf(CredentialKind.LOGIN, CredentialKind.OPENCODE, CredentialKind.PI, CredentialKind.TEAM) }
    if (own.isNotEmpty()) {
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelSubmenuSectionHeader(
            l10n.t(if (own.any { it.kind == CredentialKind.LOGIN && it.unavailable == null }) Sessions.pickerSignedInOn else Sessions.pickerOnRunner,
                mapOf("runner" to runnerName)),
        )
        own.forEach { option ->
            val here = option.id == provider
            val accounts = if (option.kind != CredentialKind.LOGIN || option.unavailable != null && !here || option.regionBlocked) emptyList()
            else catalog.accountChoices(engine, detail.text("model")).takeIf {
                it.size >= 2 && (draft || here && (catalog.movesAccounts(engine) || engine == CursorRuntime.ENGINE))
            }.orEmpty()
            if (accounts.isEmpty()) {
                optionRow(option)
                return@forEach
            }
            val on = if (here) catalog.accountOn(engine, detail, held, draft) else null
            val automaticSelected = on != null && on.automatic
            fun take(account: String) {
                if (here) {
                    model.config(buildJsonObject { put("account", account) }, true)
                    close()
                } else {
                    pick(option, account)
                }
            }
            val spokenAuto = l10n.t(if (engine == CursorRuntime.ENGINE) Sessions.pickerAutomaticStarts else Sessions.pickerAutomaticMoves,
                mapOf("engine" to ProviderEngines.cliName(engine)))
            ModelMenuChoiceRow(
                label = l10n.t(Sessions.pickerAutomatic),
                // Matches iOS `accountItems`: once Automatic is active, "Current" says it; unselected explains what it does.
                subtitle = l10n.t(if (automaticSelected) Sessions.pickerCurrent else Sessions.pickerSoonestReset),
                selected = automaticSelected,
                enabled = enabled && !moveBlocked,
                modifier = Modifier.testTag("composer-account:automatic"),
                spoken = spokenAuto,
                onClick = { take(EngineAccounts.AUTOMATIC) },
            )
            accounts.forEach { account ->
                val isSelected = on != null && !on.automatic && on.account == account.id
                val detailText = account.unavailable?.let { words.reason(it, ", sign in →") } ?: account.quota?.let(words::quota)
                ModelMenuChoiceRow(
                    label = words.word(account.label),
                    subtitle = accountSubtitle(detailText, selected = isSelected, l10n),
                    subtitleColor = if (account.nearLimit && account.unavailable == null) amber else MaterialTheme.colorScheme.onSurfaceVariant,
                    selected = isSelected,
                    enabled = enabled && !moveBlocked && (account.unavailable == null || fix != null),
                    onClick = {
                        if (account.unavailable == null) take(account.id) else fix?.invoke(engine)
                    },
                )
            }
        }
        hasGroupAbove = true
    }

    options.filter { it.kind == CredentialKind.POOL }.takeIf { it.isNotEmpty() }?.let { pools ->
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelSubmenuSectionHeader(l10n.t(Settings.providersAccountPools))
        pools.forEach { optionRow(it) }
        hasGroupAbove = true
    }

    // Orbit's own models are no key of the person's, so they stand in a group of their own (web `pickerGroupOrbit`).
    val (orbit, ownKeys) = options.filter { it.kind == CredentialKind.KEY }.partition { it.id == OrbitModels.PROVIDER }
    if (orbit.isNotEmpty()) {
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelSubmenuSectionHeader(l10n.t(Sessions.pickerGroupOrbit))
        orbit.forEach { optionRow(it) }
        hasGroupAbove = true
    }

    ownKeys.takeIf { it.isNotEmpty() }?.let { keys ->
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelSubmenuSectionHeader(l10n.t(Settings.providersApiKeys))
        keys.forEach { optionRow(it) }
        hasGroupAbove = true
    }

    if (moveBlocked) {
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelMenuNote(CursorRuntime.moveBlockedNote(l10n), Modifier.testTag("composer-provider-move-blocked"))
        hasGroupAbove = true
    }

    if (engine == ProviderEngines.OPENCODE) {
        catalog.providers.filter {
            it.flag("pool") != true && it.text("runtime") == ProviderEngines.CLAUDE &&
                it["engines"] is JsonArray && catalog.providerEngines(it.text("slug")) == listOf(ProviderEngines.CLAUDE)
        }.mapNotNull { it.text("label") ?: it.text("slug") }.takeIf { it.isNotEmpty() }?.let { labels ->
            if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
            // A Claude subscription token is the one key on Anthropic's protocol OpenCode does not run: its absence here is said.
            ModelMenuNote(l10n.t(Sessions.pickerSubscriptionOnly, mapOf("count" to labels.size, "labels" to labels.joinToString(", "))),
                Modifier.testTag("composer-provider-note"))
        }
    }
}

private fun accountSubtitle(detail: String?, selected: Boolean, l10n: OrbitL10n): String? = when {
    selected && !detail.isNullOrEmpty() -> l10n.t(Sessions.pickerCurrentDetail, mapOf("detail" to detail))
    selected -> l10n.t(Sessions.pickerCurrent)
    else -> detail
}

@Composable
private fun ModelSubmenuTrigger(
    title: String,
    value: String,
    modifier: Modifier = Modifier,
    valueModifier: Modifier = Modifier,
    valueColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val alpha = if (enabled) 1f else 0.38f
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = alpha),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (value.isNotEmpty()) {
                Text(
                    text = value,
                    modifier = valueModifier,
                    style = MaterialTheme.typography.bodySmall,
                    color = valueColor.copy(alpha = if (enabled) 1f else 0.38f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Icon(
            painter = painterResource(R.drawable.ic_chevron_forward),
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 0.72f else 0.38f),
        )
    }
}

@Composable
private fun ModelSubmenuHeader(
    title: String,
    value: String,
    valueColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    valueModifier: Modifier = Modifier,
    onBack: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .testTag("composer-submenu-back")
            .clickable(role = Role.Button, onClick = onBack)
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (value.isNotEmpty()) {
                Text(
                    text = value,
                    modifier = valueModifier,
                    style = MaterialTheme.typography.bodySmall,
                    color = valueColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Icon(
            painter = painterResource(R.drawable.ic_chevron_down),
            contentDescription = LocalOrbitL10n.current.t(Common.back),
            modifier = Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.onSurface,
        )
    }
    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
}

@Composable
private fun ModelSubmenuSectionHeader(text: String) {
    Text(
        text = text,
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 4.dp),
        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
private fun ModelMenuChoiceRow(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    subtitleColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    maxTitleLines: Int = 1,
    spoken: String? = null,
    onClick: () -> Unit,
) {
    val alpha = if (enabled) 1f else 0.38f
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 43.dp)
            .semantics {
                this.selected = selected
                if (spoken != null) contentDescription = spoken
            }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = alpha),
                maxLines = maxTitleLines,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrEmpty()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = subtitleColor.copy(alpha = if (enabled) 0.9f else 0.38f),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun ModelMenuNote(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
