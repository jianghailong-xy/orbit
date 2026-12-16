package io.orbitd.android.management

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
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
 * The workspace edit form (iOS AgentSettingsSheet / AgentFormContent), in the sections of the web's Settings page: Machines,
 * General (name, working directory), Landing, Sessions (effort), SubAgents, Agent environment (instructions, a read-only
 * environment) and Danger zone (Disable workspace, Delete). Cancel writes
 * nothing; Done saves only when something changed and the name is not blank. Blank instructions or path
 * mean "unchanged", as on iOS and the web.
 */
@Composable
fun WorkspaceSettings(api: ManagementApi, workspaceId: String?, revision: Long, done: () -> Unit, deleted: () -> Unit, changed: () -> Unit,
                      open: (io.orbitd.android.navigation.OrbitRoute) -> Unit = {}) {
    val id = workspaceId ?: return
    // The record as this opening of the form found it (iOS prefill): the fields start from it and Done compares with it,
    // so a change made elsewhere meanwhile is neither shown as an edit here nor written back over.
    var prefill by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var runner by remember(id) { mutableStateOf<JsonObject?>(null) }
    // The record as it is now, for the switches that save at once (Worktree isolation) rather than with Done.
    var live by remember(id) { mutableStateOf<JsonObject?>(null) }
    var failure by remember(id) { mutableStateOf<String?>(null) }
    var saving by remember(id) { mutableStateOf(false) }
    var confirmingDelete by remember(id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(id, revision) {
        try {
            val loaded = api.get("workspaces/$id").jsonObject
            if (prefill == null) prefill = loaded.toString()
            live = loaded
            runner = try { providerObjects(api.get("runners")).firstOrNull { ObjectId.same(it.text("id"), loaded.text("runnerId")) } }
                catch (e: CancellationException) { throw e } catch (_: Exception) { null }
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
    var effort by rememberSaveable(id) { mutableStateOf(prefilledEffort) }
    var instructions by rememberSaveable(id) { mutableStateOf(saved.text("appendSystemPrompt")) }
    var workDir by rememberSaveable(id) { mutableStateOf(saved.text("workDir")) }
    var enabled by rememberSaveable(id) { mutableStateOf(saved.bool("enabled") ?: true) }
    val savedSubagents = SubagentSettings.of(saved)
    var subagentsEnabled by rememberSaveable(id) { mutableStateOf(savedSubagents.enabled) }
    var workflowsEnabled by rememberSaveable(id) { mutableStateOf(savedSubagents.workflowsEnabled) }
    val subagents = SubagentSettings(subagentsEnabled, workflowsEnabled)
    val dirty = name != saved.text("name") || effort != prefilledEffort || instructions != saved.text("appendSystemPrompt") ||
        workDir != saved.text("workDir") || enabled != (saved.bool("enabled") ?: true) ||
        subagents != savedSubagents
    val options = WorkspaceEffort.options(engine, runner).let { if (effort in it) it else listOf(effort) + it }
    fun commit() {
        if (!dirty || name.isBlank()) { done(); return }
        saving = true; failure = null
        scope.launch {
            try {
                // Attached machines keep their own folders: the legacy single path is not written over them.
                api.patch("workspaces/$id", workspacePatch(saved, name, effort, instructions, if (saved["machines"] is JsonArray) "" else workDir, enabled, subagents))
                changed(); done()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { failure = personalFailure(e) }
            finally { saving = false }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = done, enabled = !saving) { Text("Cancel") }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = ::commit, enabled = !saving) { Text("Done") }
        }
        failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        // The sections of the workspace's Settings page, in its order (board docs/mocks/workspace-settings-redesign): Machines,
        // General, Landing, Sessions, SubAgents, Agent environment and Danger zone.
        // A workspace with attached machines (docs/workspace-machines-design.md §9.3) manages where it runs here, and no longer by one path.
        val attached = saved["machines"] is JsonArray
        if (attached) WorkspaceMachinesPanel(api, id, saved.text("name"), revision,
            openAdd = io.orbitd.android.cards.LocalSettingsAnchor.current == io.orbitd.android.composer.ADD_MACHINE_ANCHOR, changed = changed)
        FormSection("General") {
            OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth().padding(vertical = 6.dp), label = { Text("Name") },
                placeholder = { Text("e.g. tea-cli builder") }, singleLine = true)
            if (!attached) OutlinedTextField(workDir, { workDir = it }, Modifier.fillMaxWidth().padding(vertical = 6.dp),
                label = { Text("Working directory") }, placeholder = { Text("/path/to/project on the runner (optional)") }, singleLine = true)
        }
        WorkspaceLandingSetting(api, id, saved, open, changed) { failure = personalFailure(it) }
        FormSection("Sessions") {
            var expanded by remember { mutableStateOf(false) }
            Box {
                Row(Modifier.fillMaxWidth().clickable(role = Role.DropdownList) { expanded = true }.padding(vertical = 12.dp)) {
                    Text("Effort", Modifier.weight(1f)); Text(WorkspaceEffort.label(effort), color = Ink.muted)
                }
                OrbitDropdownMenu(expanded, { expanded = false }) {
                    options.forEach { value ->
                        DropdownMenuItem(text = { Text(WorkspaceEffort.label(value)) }, trailingIcon = if (value == effort) { { Text("✓") } } else null,
                            onClick = { expanded = false; effort = value })
                    }
                }
            }
            HorizontalDivider()
            // Saved at once, apart from Done, as on the web's Sessions section and the runner page's workspace rows.
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(io.orbitd.android.reader.MainCheckout.ISO_LABEL)
                    Text("Each session runs in its own git worktree.", style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                }
                WorktreeIsolationSwitch(api, live ?: saved, reload = { live = api.get("workspaces/$id").jsonObject; changed() },
                    failed = { failure = it })
            }
        }
        SubagentsSection(api, subagentsEnabled, { subagentsEnabled = it }, workflowsEnabled, { workflowsEnabled = it })
        FormSection("Agent environment") {
            Text("Instructions", Modifier.padding(top = 8.dp))
            OutlinedTextField(instructions, { instructions = it }, Modifier.fillMaxWidth().heightIn(min = 90.dp).padding(vertical = 6.dp))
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
        FormSection("Danger zone", headerColor = Ink.red) {
            // The working copy's Enabled, read the other way round as the web's Danger zone switch.
            Row(Modifier.fillMaxWidth().toggleable(!enabled, role = Role.Switch) { enabled = !it }.padding(vertical = 8.dp),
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
