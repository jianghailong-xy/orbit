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
import io.orbitd.android.management.EngineAccounts
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.tasks.TaskDetailCopy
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
        gone ?: catalog.providerValue(currentProvider, engine, detail, state.draft.resumeConfig, draft)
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
                        title = EngineCopy.PROVIDER,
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
                        label = "Retry model catalog",
                        selected = false,
                        enabled = true,
                        onClick = model::loadCatalog,
                    )
                }

                val rows = catalog?.models(engine, provider).orEmpty()
                val noModelsKey = KeyNoModels.shown(engine, provider, catalog)
                if (noModelsKey != null) {
                    ModelMenuNote(KeyNoModels.MENU_NOTE, Modifier.testTag("composer-no-models-menu-note"))
                    if (addModel != null) ModelMenuChoiceRow(
                        label = KeyNoModels.MENU_ADD_MODEL,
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
                                subtitle = if (isSelected) "Current" else null,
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
                            ModelMenuNote("This provider has not reported available models.")
                        }
                    }
                }

                val hasSettings = cursorAuto || levels.isNotEmpty() || cursorSettings.isNotEmpty() || showsFast
                if (hasSettings) {
                    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
                    if (cursorAuto) {
                        ModelMenuNote(CursorRuntime.AUTO_NOTE, Modifier.testTag("composer-cursor-auto-note"))
                    } else {
                        if (levels.isNotEmpty()) {
                            ModelSubmenuTrigger(
                                title = "Effort",
                                value = effortLabel(detail.text("effort")),
                                enabled = enabled,
                                modifier = Modifier.testTag("composer-effort"),
                                onClick = { submenu = ModelSubmenu.Effort },
                            )
                        }
                        cursorSettings.forEach { setting ->
                            ModelSubmenuTrigger(
                                title = setting.title,
                                value = setting.label,
                                enabled = enabled,
                                modifier = Modifier.testTag("composer-cursor-${setting.title.lowercase()}"),
                                onClick = { submenu = ModelSubmenu.CursorSetting(setting.id) },
                            )
                        }
                    }
                    if (showsFast) {
                        ModelSubmenuTrigger(
                            title = "Speed",
                            value = if (detail.flag("fastMode") == true) "Fast" else "Standard",
                            enabled = enabled,
                            modifier = Modifier.testTag("composer-speed"),
                            onClick = { submenu = ModelSubmenu.Speed },
                        )
                    }
                }

                if (smart != null && taskId != null && openTask != null) {
                    OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
                    ModelMenuChoiceRow(
                        label = TaskDetailCopy.openTask,
                        selected = false,
                        enabled = true,
                        modifier = Modifier.testTag("composer-open-task"),
                        onClick = { onDismissRequest(); openTask(taskId) },
                    )
                }
            }

            ModelSubmenu.Provider -> {
                ModelSubmenuHeader(
                    title = EngineCopy.PROVIDER,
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
                    title = "Effort",
                    value = effortLabel(currentEffort),
                    onBack = { submenu = null },
                )
                (listOf("") + levels).forEach { effort ->
                    val isSelected = effort == currentEffort
                    ModelMenuChoiceRow(
                        label = effortLabel(effort),
                        subtitle = if (isSelected) "Current" else null,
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
                    title = "Speed",
                    value = if (currentFast) "Fast" else "Standard",
                    onBack = { submenu = null },
                )
                listOf(false to "Standard", true to "Fast").forEach { (fast, label) ->
                    val isSelected = fast == currentFast
                    ModelMenuChoiceRow(
                        label = label,
                        subtitle = if (isSelected) "Current" else null,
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
                        title = setting.title,
                        value = setting.label,
                        onBack = { submenu = null },
                    )
                    setting.values.forEach { (value, label) ->
                        val isSelected = value == setting.value
                        ModelMenuChoiceRow(
                            label = label,
                            subtitle = if (isSelected) "Current" else null,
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
            "${option.label} — ${option.unavailable}" +
                (option.fixEngine?.takeUnless { option.regionBlocked }?.let { ProviderChoices.fixSuffix(it, option.unavailable) } ?: "")
        } else {
            option.label
        }
        // A key with no models configured says so where a sign-in says its account (board provider-key-no-models ②).
        val noModels = !blocked && option.noModels
        val subtitle = if (blocked) null else accountSubtitle(if (noModels) "⚠ ${KeyNoModels.CONFIGURED}" else option.detail, selected = here)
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
        option.notice?.let { ModelMenuNote(it) }
    }

    if (options.none { it.id == provider } && provider.isNotEmpty()) {
        if (current.kind == CredentialKind.KEY) ModelSubmenuSectionHeader(EngineCopy.THIS_SESSIONS_KEY)
        val statusText = gone?.let { if (it == EngineCopy.KEY_DELETED) "Deleted" else it } ?: current.detail
        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 9.dp)
                .testTag("composer-provider-current"),
        ) {
            Text(current.label, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            statusText?.let {
                Text(
                    text = if (gone != null) it else accountSubtitle(it, selected = true).orEmpty(),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (gone != null) amber else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        hasGroupAbove = true
    }

    val own = options.filter { it.kind == CredentialKind.LOGIN || it.kind == CredentialKind.OPENCODE || it.kind == CredentialKind.PI }
    if (own.isNotEmpty()) {
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelSubmenuSectionHeader(
            if (own.any { it.kind == CredentialKind.LOGIN && it.unavailable == null }) EngineCopy.signedInOn(runnerName) else EngineCopy.on(runnerName),
        )
        own.forEach { option ->
            val here = option.id == provider
            val accounts = if (option.kind != CredentialKind.LOGIN || option.unavailable != null && !here || option.regionBlocked) emptyList()
            else catalog.accountChoices(engine).takeIf {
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
            val spokenAuto = "Automatic: starts on the ${ProviderEngines.cliName(engine)} account whose quota resets soonest" +
                if (engine == CursorRuntime.ENGINE) "" else ", and switches when it hits its limit"
            ModelMenuChoiceRow(
                label = EngineCopy.AUTOMATIC,
                // Matches iOS `accountItems`: once Automatic is active, "Current" says it; unselected explains what it does.
                subtitle = if (automaticSelected) "Current" else EngineCopy.AUTOMATIC_DETAIL,
                selected = automaticSelected,
                enabled = enabled && !moveBlocked,
                modifier = Modifier.testTag("composer-account:automatic"),
                spoken = spokenAuto,
                onClick = { take(EngineAccounts.AUTOMATIC) },
            )
            accounts.forEach { account ->
                val isSelected = on != null && !on.automatic && on.account == account.id
                val detailText = account.unavailable?.let { "$it, sign in →" } ?: account.quota
                ModelMenuChoiceRow(
                    label = account.label,
                    subtitle = accountSubtitle(detailText, selected = isSelected),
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
        ModelSubmenuSectionHeader(EngineCopy.ACCOUNT_POOLS)
        pools.forEach { optionRow(it) }
        hasGroupAbove = true
    }

    options.filter { it.kind == CredentialKind.KEY }.takeIf { it.isNotEmpty() }?.let { keys ->
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelSubmenuSectionHeader(EngineCopy.API_KEYS)
        keys.forEach { optionRow(it) }
        hasGroupAbove = true
    }

    if (moveBlocked) {
        if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
        ModelMenuNote(CursorRuntime.MOVE_BLOCKED_NOTE, Modifier.testTag("composer-provider-move-blocked"))
        hasGroupAbove = true
    }

    if (engine == ProviderEngines.OPENCODE) {
        catalog.providers.filter {
            it.flag("pool") != true && it.text("runtime") == ProviderEngines.CLAUDE &&
                it["engines"] is JsonArray && catalog.providerEngines(it.text("slug")) == listOf(ProviderEngines.CLAUDE)
        }.mapNotNull { it.text("label") ?: it.text("slug") }.takeIf { it.isNotEmpty() }?.let { labels ->
            if (hasGroupAbove) OrbitMenuDivider(horizontalPadding = 20.dp, verticalPadding = 4.dp)
            ModelMenuNote(EngineCopy.subscriptionOnly(labels), Modifier.testTag("composer-provider-note"))
        }
    }
}

private fun accountSubtitle(detail: String?, selected: Boolean): String? = when {
    selected && !detail.isNullOrEmpty() -> "Current · $detail"
    selected -> "Current"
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
            contentDescription = "Back",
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
