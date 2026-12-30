package io.orbitd.android.management

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.navigation.ObjectId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.ui.OrbitDropdownMenu

/** AgentDefaults.efforts(for:model:catalog:) and Effort.label, for the workspace form's picker. Asked of the engine the workspace's
 * next session runs on, never of the provider's slug: a key on Codex's protocol offers Codex's levels (contract §2.3). */
internal object WorkspaceEffort {
    private fun static(engine: String) = when (engine) {
        "codex" -> listOf("", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")
        "kimi" -> listOf("", "low", "high", "max")
        "opencode" -> listOf("", "minimal", "low", "medium", "high", "xhigh", "max")
        "antigravity" -> listOf("", "low", "medium", "high")
        // DeepSeek Harness's, Cursor CLI's and Grok Build's levels are their ACP catalogue's alone: a model the runner hasn't reported
        // — Cursor's Auto among them, which takes none — offers Default only.
        "dsh", ProviderEngines.CURSOR, ProviderEngines.GROK -> listOf("")
        ProviderEngines.PI -> listOf("", "off", "minimal", "low", "medium", "high")
        else -> listOf("", "low", "medium", "high", "xhigh", "max", "ultra")
    }
    private val antigravityAliases = mapOf("none" to "low", "minimal" to "low", "xhigh" to "high", "max" to "high", "ultra" to "high")

    fun label(effort: String) = when (effort) { "" -> "Default"; "xhigh" -> "xHigh"; else -> effort.replaceFirstChar { it.uppercase() } }

    /** The engine's runner-reported levels for its default model; the static list when the catalog has no row. */
    fun options(engine: String, runner: JsonObject?): List<String> {
        if (engine !in setOf("codex", "opencode", "kimi", "antigravity", "dsh", ProviderEngines.CURSOR, ProviderEngines.GROK, ProviderEngines.PI)) return static(engine)
        val model = runner?.obj("runtimeDefaultModels")?.str(engine)
        val row = runner?.obj("modelCatalog")?.list(engine)?.firstOrNull { it.str("value") == model } ?: return static(engine)
        return listOf("") + (row["reasoningLevels"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            .filter { it.isNotEmpty() }.distinct()
    }

    /** normalizeEffort: a level carried across engines maps onto the smaller vocabulary. */
    fun normalize(effort: String, engine: String) = when (engine) {
        "kimi" -> when (effort) { "minimal" -> "low"; "medium" -> "high"; "xhigh" -> "max"; else -> effort }
        "antigravity" -> antigravityAliases[effort] ?: effort
        else -> effort
    }
}

/**
 * The workspace edit form (iOS AgentFormContent), in the sections of the web's Settings page: Machines,
 * General (name, working directory), Landing, Sessions (effort, worktree isolation), SubAgents, Agent environment
 * (instructions, read-only environment) and Danger zone (Disable workspace, Delete). Each switch and picker saves
 * immediately on change; text fields (Name, Working directory, Instructions) save on focus loss or keyboard Done
 * (docs/mocks/mobile-workspace-settings Q2 A). When opened from Settings Home ([fromSettings]), shows the workspace
 * subtitle and an "Open workspace ›" link.
 */
@Composable
fun WorkspaceSettings(api: ManagementApi, workspaceId: String?, revision: Long, done: () -> Unit, deleted: () -> Unit, changed: () -> Unit,
                      open: (io.orbitd.android.navigation.OrbitRoute) -> Unit = {},
                      fromSettings: Boolean = false, openWorkspace: (() -> Unit)? = null) {
    val id = workspaceId ?: return
    // The record as this opening of the form found it (iOS prefill): the fields start from it so a refresh does not
    // overwrite in-progress typing.
    var prefill by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var runners by remember(id) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var runner by remember(id) { mutableStateOf<JsonObject?>(null) }
    // The record as it is now, for live switches and header metadata.
    var live by remember(id) { mutableStateOf<JsonObject?>(null) }
    var failure by remember(id) { mutableStateOf<String?>(null) }
    var saving by remember(id) { mutableStateOf(false) }
    var confirmingDelete by remember(id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current
    LaunchedEffect(id, revision) {
        try {
            val loaded = api.get("workspaces/$id").jsonObject
            if (prefill == null) prefill = loaded.toString()
            live = loaded
            val allRunners = try { providerObjects(api.get("runners")) }
                catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            runners = allRunners
            runner = allRunners.firstOrNull { ObjectId.same(it.text("id"), loaded.text("runnerId")) }
            failure = null
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { failure = personalFailure(e) }
    }
    val saved = remember(prefill) { prefill?.let { Json.parseToJsonElement(it).jsonObject } }
    if (saved == null) {
        Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(failure ?: "Loading…", color = Ink.muted)
        }
        return
    }
    // The engine the workspace's next session runs on: its last session's, else its provider's default (contract §3.4).
    val engine = ProviderEngines.sessionEngine(saved.str("lastEngine"), saved.str("lastProvider") ?: saved.str("provider"), emptyList())
    val prefilledEffort = WorkspaceEffort.normalize(saved.str("effort").orEmpty(), engine)
    var name by rememberSaveable(id) { mutableStateOf(saved.text("name")) }
    var savedName by rememberSaveable(id) { mutableStateOf(saved.text("name")) }
    var effort by rememberSaveable(id) { mutableStateOf(prefilledEffort) }
    var instructions by rememberSaveable(id) { mutableStateOf(saved.text("appendSystemPrompt")) }
    var savedInstructions by rememberSaveable(id) { mutableStateOf(saved.text("appendSystemPrompt")) }
    var workDir by rememberSaveable(id) { mutableStateOf(saved.text("workDir")) }
    var savedWorkDir by rememberSaveable(id) { mutableStateOf(saved.text("workDir")) }
    var enabled by rememberSaveable(id) { mutableStateOf(saved.bool("enabled") ?: true) }
    val savedSubagents = SubagentSettings.of(saved)
    var subagentsEnabled by rememberSaveable(id) { mutableStateOf(savedSubagents.enabled) }
    var workflowsEnabled by rememberSaveable(id) { mutableStateOf(savedSubagents.workflowsEnabled) }
    var hadNameFocus by remember(id) { mutableStateOf(false) }
    var hadWorkDirFocus by remember(id) { mutableStateOf(false) }
    var hadInstructionsFocus by remember(id) { mutableStateOf(false) }
    val attached = saved["machines"] is JsonArray
    val options = WorkspaceEffort.options(engine, runner).let { if (effort in it) it else listOf(effort) + it }
    fun patchField(body: JsonObject, onError: () -> Unit = {}) {
        saving = true; failure = null
        scope.launch {
            try {
                api.patch("workspaces/$id", body)
                live = runCatching { api.get("workspaces/$id").jsonObject }.getOrElse { live }
                changed()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { failure = personalFailure(e); onError() }
            finally { saving = false }
        }
    }
    fun commitName() {
        val trimmed = name.trim()
        if (trimmed.isEmpty() || trimmed == savedName) return
        val prev = savedName
        savedName = trimmed
        patchField(buildJsonObject { put("name", trimmed) }, onError = { savedName = prev })
    }
    fun commitWorkDir() {
        if (attached) return
        val trimmed = workDir.trim()
        if (trimmed.isEmpty() || trimmed == savedWorkDir) return
        val prev = savedWorkDir
        savedWorkDir = trimmed
        patchField(buildJsonObject { put("workDir", trimmed) }, onError = { savedWorkDir = prev })
    }
    fun commitInstructions() {
        if (instructions.isEmpty() || instructions == savedInstructions) return
        val prev = savedInstructions
        savedInstructions = instructions
        patchField(buildJsonObject { put("appendSystemPrompt", instructions) }, onError = { savedInstructions = prev })
    }
    fun flushTextEdits() {
        commitName()
        commitWorkDir()
        commitInstructions()
    }
    val subtitleL10n = io.orbitd.android.i18n.LocalOrbitL10n.current
    val subtitle = remember(live, saved, runners, subtitleL10n) {
        val managedId = runners.firstOrNull { it.flag("managed") && !TeamMachines.isCloudMachine(it) }?.text("id")
        settingsWorkspaceSubtitle(live ?: saved, runners, managedId, subtitleL10n)
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (fromSettings && (subtitle != null || openWorkspace != null)) {
            Row(
                Modifier.fillMaxWidth().padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (subtitle != null) {
                    Text(
                        subtitle,
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                if (openWorkspace != null) {
                    Row(
                        Modifier
                            .testTag("workspace-open-from-settings")
                            .clickable(role = Role.Button) { flushTextEdits(); openWorkspace() }
                            .padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(SETTINGS_OPEN_WORKSPACE, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                        Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.primary)
                    }
                }
            }
        }
        failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        // The sections of the workspace's Settings page, in its order (board docs/mocks/workspace-settings-redesign): General,
        // Landing, Machines, Sessions, SubAgents, Agent environment and Danger zone.
        // A workspace with attached machines (docs/workspace-machines-design.md §9.3) manages where it runs here, and no longer by one path.
        FormSection("General") {
            OutlinedTextField(
                name, { name = it },
                Modifier.fillMaxWidth().padding(vertical = 6.dp).onFocusChanged {
                    if (hadNameFocus && !it.isFocused) commitName()
                    hadNameFocus = it.isFocused
                },
                label = { Text("Name") },
                placeholder = { Text("e.g. tea-cli builder") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { commitName(); focusManager.clearFocus() }),
            )
            if (!attached) OutlinedTextField(
                workDir, { workDir = it },
                Modifier.fillMaxWidth().padding(vertical = 6.dp).onFocusChanged {
                    if (hadWorkDirFocus && !it.isFocused) commitWorkDir()
                    hadWorkDirFocus = it.isFocused
                },
                label = { Text(io.orbitd.android.i18n.LocalOrbitL10n.current.t(io.orbitd.android.core.i18n.generated.Sessions.listFormWorkDir)) },
                placeholder = { Text(io.orbitd.android.i18n.LocalOrbitL10n.current.t(io.orbitd.android.core.i18n.generated.Sessions.listFormWorkDirExample)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { commitWorkDir(); focusManager.clearFocus() }),
            )
        }
        WorkspaceLandingSetting(api, id, saved, open, changed) { failure = personalFailure(it) }
        if (attached) WorkspaceMachinesPanel(api, id, saved.text("name"), revision,
            openAdd = io.orbitd.android.cards.LocalSettingsAnchor.current == io.orbitd.android.composer.ADD_MACHINE_ANCHOR, changed = changed)
        FormSection("Sessions") {
            var expanded by remember { mutableStateOf(false) }
            Box {
                Row(Modifier.fillMaxWidth().clickable(role = Role.DropdownList) { expanded = true }.padding(vertical = 12.dp)) {
                    Text("Effort", Modifier.weight(1f)); Text(WorkspaceEffort.label(effort), color = Ink.muted)
                }
                OrbitDropdownMenu(expanded, { expanded = false }) {
                    options.forEach { value ->
                        DropdownMenuItem(text = { Text(WorkspaceEffort.label(value)) }, trailingIcon = if (value == effort) { { Text("✓") } } else null,
                            onClick = {
                                expanded = false
                                if (value != effort) {
                                    val prev = effort
                                    effort = value
                                    patchField(buildJsonObject { put("effort", value) }, onError = { effort = prev })
                                }
                            })
                    }
                }
            }
            HorizontalDivider()
            // Saved at once, as on the web's Sessions section and the runner page's workspace rows.
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    val l10n = io.orbitd.android.i18n.LocalOrbitL10n.current
                    Text(l10n.t(io.orbitd.android.core.i18n.generated.Projects.worktreeIsolationSwitch))
                    Text(l10n.t(io.orbitd.android.core.i18n.generated.Projects.worktreeIsolationShortDetail), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                }
                WorktreeIsolationSwitch(api, live ?: saved, reload = { live = api.get("workspaces/$id").jsonObject; changed() },
                    failed = { failure = it })
            }
        }
        SubagentsSection(
            api,
            subagentsEnabled,
            { next ->
                if (next != subagentsEnabled) {
                    val prev = subagentsEnabled
                    subagentsEnabled = next
                    patchField(buildJsonObject { put("subagentsEnabled", next) }, onError = { subagentsEnabled = prev })
                }
            },
            workflowsEnabled,
            { next ->
                if (next != workflowsEnabled) {
                    val prev = workflowsEnabled
                    workflowsEnabled = next
                    patchField(buildJsonObject { put("workflowsEnabled", next) }, onError = { workflowsEnabled = prev })
                }
            },
        )
        FormSection("Agent environment") {
            Text("Instructions", Modifier.padding(top = 8.dp))
            OutlinedTextField(
                instructions, { instructions = it },
                Modifier.fillMaxWidth().heightIn(min = 90.dp).padding(vertical = 6.dp).onFocusChanged {
                    if (hadInstructionsFocus && !it.isFocused) commitInstructions()
                    hadInstructionsFocus = it.isFocused
                },
            )
            Text("Added to every run's runtime instructions (optional).", Modifier.padding(bottom = 8.dp),
                style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            val env = (saved["env"] as? JsonObject)?.entries?.sortedBy { it.key }.orEmpty()
            if (env.isNotEmpty()) {
                HorizontalDivider()
                env.forEach { (key, value) ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                        Text(key, Modifier.weight(1f)); SelectionContainer { Text((value as? JsonPrimitive)?.contentOrNull.orEmpty(), color = Ink.muted) }
                    }
                }
                Text("Env editing is coming in a follow-up.", Modifier.padding(bottom = 8.dp), style = MaterialTheme.typography.labelMedium,
                    color = Ink.muted)
            }
        }
        FormSection(io.orbitd.android.i18n.LocalOrbitL10n.current.t(io.orbitd.android.core.i18n.generated.Settings.dangerZone), headerColor = Ink.red) {
            // The working copy's Enabled, read the other way round as the web's Danger zone switch.
            Row(Modifier.fillMaxWidth().toggleable(!enabled, role = Role.Switch) { disabled ->
                val nextEnabled = !disabled
                if (nextEnabled != enabled) {
                    val prev = enabled
                    enabled = nextEnabled
                    patchField(buildJsonObject { put("enabled", nextEnabled) }, onError = { enabled = prev })
                }
            }.padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("Disable workspace")
                    Text("Park it: no new sessions start here until you turn it back on.", style = MaterialTheme.typography.labelMedium,
                        color = Ink.muted)
                }
                Switch(checked = !enabled, onCheckedChange = null)
            }
            HorizontalDivider()
            TextButton(onClick = { confirmingDelete = true }, enabled = !saving) { Text("Delete workspace", color = Ink.red) }
        }
        Spacer(Modifier.height(48.dp))
    }
    if (confirmingDelete) AlertDialog(onDismissRequest = { confirmingDelete = false }, title = { Text("Delete ${saved.text("name")}?") },
        text = { Text("This removes the workspace from your Workspaces list. Its sessions are kept.") }, confirmButton = {
            TextButton(onClick = {
                confirmingDelete = false
                scope.launch {
                    try { api.delete("workspaces/$id"); changed(); deleted() }
                    catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) }
                }
            }) { Text("Delete workspace", color = Ink.red) }
        }, dismissButton = { TextButton(onClick = { confirmingDelete = false }) { Text("Cancel") } })
}

/** UpdateAgentRequest as iOS sends it: name trimmed, effort and enabled always, the rest only when they mean a change. */
internal fun workspacePatch(saved: JsonObject, name: String, effort: String, instructions: String, workDir: String,
                            enabled: Boolean, subagents: SubagentSettings = SubagentSettings.of(saved)) = buildJsonObject {
    put("name", name.trim())
    if (instructions.isNotEmpty()) put("appendSystemPrompt", instructions)
    put("effort", effort)
    if (workDir.isNotEmpty()) put("workDir", workDir)
    put("enabled", enabled)
    val savedSubagents = SubagentSettings.of(saved)
    if (subagents.enabled != savedSubagents.enabled) put("subagentsEnabled", subagents.enabled)
    if (subagents.workflowsEnabled != savedSubagents.workflowsEnabled) put("workflowsEnabled", subagents.workflowsEnabled)
}
