package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.LocalManagedRunnerStatus
import io.orbitd.android.composer.MachineSetup
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.DirectoryWorkspace
import io.orbitd.android.directory.WorkspaceMachine
import io.orbitd.android.directory.WorkspaceMachinesCopy as Copy
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.ui.OrbitDropdownMenu
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import kotlin.math.roundToInt

/** What the Machines panel works out before it draws (docs/workspace-machines-design.md §9.3, web `WorkspaceMachinesPanel`). */
internal object WorkspaceMachinesLogic {
    /** The workspace as `GET /workspaces/:id` answers it, or null for a body this build cannot read. */
    fun workspace(body: JsonObject): DirectoryWorkspace? =
        runCatching { Wire.json.decodeFromJsonElement(DirectoryWorkspace.serializer(), body) }.getOrNull()

    /** How a status reads (web `.wm-status-*`): green when ready, grey when off, amber while cloning, red when it failed. */
    enum class Tone { READY, OFF, BUSY, ERROR }
    data class Status(val label: String, val tone: Tone)

    /** The web's `PROVIDER_NAMES`: a runner's `provider:` capability as people read it. */
    private val providerNames = mapOf("claude" to "Claude", "codex" to "Codex", "opencode" to "OpenCode", "antigravity" to "Antigravity",
        "dsh" to "DeepSeek Harness", "cursor" to "Cursor", "grok" to "Grok", "kimi" to "Kimi")

    private fun capabilities(machine: WorkspaceMachine) =
        (machine.runner?.capabilities as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

    /** "Claude", "OpenCode": each `provider:` capability, in the order the runner lists them. */
    fun providers(machine: WorkspaceMachine): List<String> = providers(capabilities(machine))
    fun providers(capabilities: List<String>): List<String> = capabilities.filter { it.startsWith("provider:") }.map {
        val slug = it.removePrefix("provider:")
        providerNames[slug] ?: slug.replaceFirstChar(Char::uppercase)
    }

    /** "macOS", "Linux": the runner's `os:` capability, or null when it reports none. */
    fun os(machine: WorkspaceMachine): String? = os(capabilities(machine))
    fun os(capabilities: List<String>): String? = capabilities.firstOrNull { it.startsWith("os:") }?.let {
        when (val os = it.removePrefix("os:")) { "darwin" -> "macOS"; "linux" -> "Linux"; "windows" -> "Windows"; else -> os }
    }

    /** Each machine's priority: 1, 2… down the list for the Auto ones; null for a Manual only one, which Auto never picks. */
    fun ranks(machines: List<WorkspaceMachine>): List<Int?> {
        var next = 0
        return machines.map { if (it.manual) null else ++next }
    }

    /** One status: the presence when the machine is not up, the clone while it is not done (only where the workspace clones, from
     *  GitHub), else Ready. [presence] is what the machine reads as elsewhere (Online, Offline, or a managed runner's own word). */
    fun status(online: Boolean, presence: String, cloneState: String?, clones: Boolean, progress: Int? = null): Status = when {
        !online -> Status(presence, Tone.OFF)
        clones && cloneState == "FAILED" -> Status(Copy.CLONE_FAILED, Tone.ERROR)
        clones && cloneState == "CLONING" -> Status(progress?.let(Copy::cloning) ?: Copy.CLONING_NOW, Tone.BUSY)
        clones && cloneState == "PENDING" -> Status(Copy.WAITING_TO_CLONE, Tone.BUSY)
        else -> Status(if (presence == Copy.ONLINE) Copy.READY else presence, Tone.READY)
    }

    /** The machine ids in their new order once [from] moves to [to], or null when nothing moves (web `reorderedWorkspaceIds`). */
    fun reordered(ids: List<String>, from: Int, to: Int): List<String>? {
        if (from !in ids.indices || to !in ids.indices || from == to) return null
        return ids.toMutableList().apply { add(to, removeAt(from)) }
    }

    /** `POST /workspaces/:id/machines`: clone by default, or attach the folder already there. */
    fun attachBody(runnerId: String, existingFolder: String?): JsonObject = buildJsonObject {
        put("runnerId", runnerId)
        existingFolder?.trim()?.takeIf { it.isNotEmpty() }?.let { put("workDir", it) }
    }

    /** The account's machines not attached to this workspace: what Add a machine lists. Orbit Cloud leads when it can be added; the
     *  rest keep the machines list's order. */
    fun unattached(runners: List<JsonObject>, machines: List<WorkspaceMachine>): List<JsonObject> =
        runners.filter { r -> machines.none { ObjectId.same(it.runnerId, r.text("id")) } }.sortedBy { !RunnerPage.isManaged(it) }

    /** A machine in Add a machine's list, before it is attached (web `MachineChoice`): a managed runner's own word and tone, else Online
     *  or Offline. Ready waits for the clone, which only attaching starts. */
    fun choiceStatus(offline: Boolean, managed: ManagedRunner.Row?): Status = when {
        managed != null -> Status(managed.label, when (managed.tone) {
            ManagedRunner.Tone.READY -> Tone.READY
            ManagedRunner.Tone.PROGRESS -> Tone.BUSY
            ManagedRunner.Tone.IDLE -> Tone.OFF
            ManagedRunner.Tone.ATTENTION -> Tone.ERROR
        })
        offline -> Status(Copy.OFFLINE, Tone.OFF)
        else -> Status(Copy.ONLINE, Tone.READY)
    }

    fun anyCloning(machines: List<WorkspaceMachine>) = machines.any { it.cloneState == "PENDING" || it.cloneState == "CLONING" }
}

/**
 * Workspace settings → Machines (board `machines`, `add`, `add-existing`, `last`, `local-settings`, `empty-settings` frames): a GitHub
 * workspace's machines in priority order — drag the handle (or Move up / Move down) to reorder, Auto or Manual only per machine, Remove
 * (never the last), Retry on a failed clone — and Add a machine; a local-folder workspace's one machine and folder, read-only. Reads the
 * workspace itself, again after every change and every few seconds while a clone runs. [openAdd]: opened from the composer's Add a
 * machine, with its Add a machine step open.
 */
@Composable
internal fun WorkspaceMachinesPanel(api: ManagementApi, id: String, name: String, revision: Long, openAdd: Boolean, changed: () -> Unit) {
    var workspace by remember(id) { mutableStateOf<DirectoryWorkspace?>(null) }
    var runners by remember(id) { mutableStateOf<List<JsonObject>>(emptyList()) }
    var reads by remember(id) { mutableIntStateOf(0) }
    var busy by remember(id) { mutableStateOf(false) }
    var failure by remember(id) { mutableStateOf<String?>(null) }
    var adding by remember(id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(id, revision, reads) {
        while (true) {
            try {
                workspace = WorkspaceMachinesLogic.workspace(api.get("workspaces/$id").jsonObject)
                runners = providerObjects(api.get("runners"))
            } catch (e: CancellationException) { throw e } catch (_: Exception) { }
            if (!WorkspaceMachinesLogic.anyCloning(workspace?.machines.orEmpty())) break
            delay(5_000)
        }
    }
    val shown = workspace ?: return
    val machines = shown.machines ?: return
    val source = shown.source ?: return
    val editable = source == "GITHUB"
    // Machines sits under Landing, so the composer's Add a machine opens the page scrolled to its add form.
    val requester = remember { BringIntoViewRequester() }
    LaunchedEffect(id, openAdd, editable) {
        if (openAdd && editable) { adding = true; delay(100); requester.bringIntoView() }
    }
    fun change(method: String, path: String, body: JsonObject = JsonObject(emptyMap()), then: () -> Unit = {}) {
        busy = true; failure = null
        scope.launch {
            try {
                val at = "workspaces/$id/machines$path"
                when (method) {
                    "PATCH" -> api.patch(at, body)
                    "DELETE" -> api.delete(at)
                    else -> api.post(at, body)
                }
                then(); changed(); reads++
            } catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) } finally { busy = false }
        }
    }
    val managed = LocalManagedRunnerStatus.current
    // A Column, not a Box: FormSection draws its header and its card one under the other.
    Column(Modifier.bringIntoViewRequester(requester)) { FormSection(Copy.MACHINES, footer = when {
        adding -> null
        !editable -> Copy.LOCAL_ONE_MACHINE
        machines.size == 1 -> Copy.LAST_MACHINE
        else -> null
    }) {
        // Board frames `add` / `add-existing`: Add a machine is a step of the Machines section (Workspace settings / Machines), not a
        // dialog over it.
        if (adding) AddMachineForm(name, WorkspaceMachinesLogic.unattached(runners, machines), busy, failure, managed,
            dismiss = { adding = false; failure = null }) { runnerId, folder ->
            change("POST", "", WorkspaceMachinesLogic.attachBody(runnerId, folder)) { adding = false }
        } else Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("workspace-machines")) {
            // Board docs/mocks/workspace-settings-redesign: the lead and + Add machine head the card, one row a machine under them.
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(when {
                    !editable -> Copy.MACHINES_LEAD
                    machines.isEmpty() -> Copy.NO_MACHINES
                    machines.size > 1 -> Copy.MACHINES_REORDER
                    else -> Copy.MACHINES_LEAD
                }, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                if (editable) TextButton(onClick = { failure = null; adding = true }, enabled = !busy,
                    modifier = Modifier.testTag("machines-add")) { Text(Copy.ADD_MACHINE_BUTTON) }
            }
            ReorderableMachines(machines, editable, busy, managed, onMove = { ids -> change("POST", "/reorder", buildJsonObject {
                putJsonArray("machineIds") { ids.forEach { add(it) } } }) }, onChange = ::change)
            failure?.let { Text(it, Modifier.padding(top = 4.dp), color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        }
    } }
}

/** The machine rows, draggable by their handles while there is more than one. */
@Composable
private fun ReorderableMachines(machines: List<WorkspaceMachine>, editable: Boolean, busy: Boolean, managed: ManagedRunner.Status?,
                                onMove: (List<String>) -> Unit, onChange: (String, String, JsonObject, () -> Unit) -> Unit) {
    val ids = machines.map { it.id }
    val ranks = WorkspaceMachinesLogic.ranks(machines)
    var dragging by remember(ids) { mutableStateOf<Int?>(null) }
    var offset by remember(ids) { mutableFloatStateOf(0f) }
    var rowHeight by remember { mutableIntStateOf(1) }
    val canMove = editable && !busy && machines.size > 1
    fun move(from: Int, to: Int) { WorkspaceMachinesLogic.reordered(ids, from, to)?.let(onMove) }
    machines.forEachIndexed { index, machine ->
        val lifted = dragging == index
        if (index > 0) HorizontalDivider()
        MachineRow(
            machine, editable, rank = ranks[index], last = machines.size == 1, busy = busy, managed = managed,
            modifier = Modifier.onSizeChanged { rowHeight = it.height.coerceAtLeast(1) }
                .graphicsLayer { translationY = if (lifted) offset else 0f; shadowElevation = if (lifted) 8f else 0f },
            lifted = lifted,
            handle = if (!canMove) null else Modifier
                .pointerInput(ids, index) {
                    detectDragGestures(
                        onDragStart = { dragging = index; offset = 0f },
                        onDragEnd = {
                            val to = (index + (offset / rowHeight).roundToInt()).coerceIn(0, ids.lastIndex)
                            dragging = null; offset = 0f
                            move(index, to)
                        },
                        onDragCancel = { dragging = null; offset = 0f },
                    ) { change, amount -> change.consume(); offset += amount.y }
                }
                .semantics {
                    customActions = listOfNotNull(
                        CustomAccessibilityAction(Copy.MOVE_UP) { move(index, index - 1); true }.takeIf { index > 0 },
                        CustomAccessibilityAction(Copy.MOVE_DOWN) { move(index, index + 1); true }.takeIf { index < ids.lastIndex },
                    )
                },
            moveUp = if (canMove && index > 0) ({ move(index, index - 1) }) else null,
            moveDown = if (canMove && index < ids.lastIndex) ({ move(index, index + 1) }) else null,
            onChange = onChange,
        )
    }
}

/** One machine (board docs/mocks/workspace-settings-redesign): handle, rank, name and OS with one merged status, its folder and
 *  providers in words (or why its clone failed, with Retry), then its routing and a ⋯ that moves and removes it. */
@Composable
private fun MachineRow(machine: WorkspaceMachine, editable: Boolean, rank: Int?, last: Boolean, busy: Boolean, managed: ManagedRunner.Status?,
                       modifier: Modifier, lifted: Boolean, handle: Modifier?, moveUp: (() -> Unit)?, moveDown: (() -> Unit)?,
                       onChange: (String, String, JsonObject, () -> Unit) -> Unit) {
    val name = RunnerPage.nameOf(machine.runnerId, machine.runner?.name, machine.runner?.displayName)
    val online = machine.runner?.online == true
    val presence = ManagedRunner.row(machine.runnerId, managed)?.label ?: if (online) Copy.ONLINE else Copy.OFFLINE
    val status = WorkspaceMachinesLogic.status(online, presence, machine.cloneState, clones = editable)
    val failed = editable && machine.cloneState == "FAILED"
    val providers = WorkspaceMachinesLogic.providers(machine)
    Row(
        modifier.fillMaxWidth().background(if (lifted) MaterialTheme.colorScheme.surface else Color.Transparent, RoundedCornerShape(8.dp))
            .padding(vertical = 10.dp).testTag("workspace-machine:${machine.id}").semantics(mergeDescendants = false) { contentDescription = name },
        verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (handle != null) Text("⠿", handle.padding(horizontal = 2.dp)
            .semantics { contentDescription = Copy.reorder(name) }.testTag("machine-handle:${machine.id}"),
            color = Ink.muted, style = MaterialTheme.typography.titleMedium)
        if (editable) Rank(rank)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                // Name and OS take what the status leaves; the name alone gives way when that is too little.
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(name, Modifier.weight(1f, fill = false), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    WorkspaceMachinesLogic.os(machine)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1) }
                }
                StatusLabel(status, Modifier.testTag("machine-status:${machine.id}"))
            }
            if (failed) Row(verticalAlignment = Alignment.CenterVertically) {
                Text(Copy.cloneFailure(machine.cloneError), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = Ink.red)
                TextButton(onClick = { onChange("POST", "/${machine.id}/clone/retry", JsonObject(emptyMap())) {} },
                    enabled = !busy, modifier = Modifier.testTag("machine-retry:${machine.id}")) { Text(Copy.RETRY) }
            } else {
                machine.workDir?.takeIf { it.isNotEmpty() }?.let {
                    Text(MachineSetup.homeShortPath(it), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = Ink.muted,
                        maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                }
                if (providers.isNotEmpty()) Text(providers.joinToString(", "), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
            if (editable) Row(verticalAlignment = Alignment.CenterVertically) {
                RoutingMenu(name, machine.manual, enabled = !busy) { manual ->
                    onChange("PATCH", "/${machine.id}", buildJsonObject { put("schedulingMode", if (manual) "MANUAL" else "AUTO") }) {}
                }
                Spacer(Modifier.weight(1f))
                MoreMenu(machine.id, name, last, busy, moveUp, moveDown) { onChange("DELETE", "/${machine.id}", JsonObject(emptyMap())) {} }
            }
        }
    }
}

/** The web's `.wm-rank`: the machine's place among the Auto ones, or "–" for a Manual only one. */
@Composable
private fun Rank(rank: Int?) {
    val tone = if (rank == null) Ink.muted else MaterialTheme.colorScheme.primary
    Box(Modifier.padding(top = 1.dp).size(22.dp).background(tone.copy(alpha = 0.14f), CircleShape)
        .semantics { contentDescription = rank?.let(Copy::priority) ?: Copy.MANUAL_RANK }, contentAlignment = Alignment.Center) {
        Text(rank?.toString() ?: "–", color = tone, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
    }
}

/** The web's `.wm-status`: a dot in the status's tone and its word. */
@Composable
private fun StatusLabel(status: WorkspaceMachinesLogic.Status, modifier: Modifier, ownNode: Boolean = true) {
    val dot = when (status.tone) {
        WorkspaceMachinesLogic.Tone.READY -> Ink.green
        WorkspaceMachinesLogic.Tone.OFF -> Ink.muted
        WorkspaceMachinesLogic.Tone.BUSY -> Ink.amber
        WorkspaceMachinesLogic.Tone.ERROR -> Ink.red
    }
    // One node for TalkBack: the dot says nothing on its own. Inside a choice ([ownNode] false) the word joins the choice's node instead,
    // so the machine is read as one: "Spare box, Linux, Claude, Codex, Online".
    Row(if (ownNode) modifier.semantics(mergeDescendants = true) {} else modifier, verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Box(Modifier.size(8.dp).background(dot, CircleShape))
        Text(status.label, style = MaterialTheme.typography.bodySmall, maxLines = 1, color = when (status.tone) {
            WorkspaceMachinesLogic.Tone.ERROR -> Ink.red
            WorkspaceMachinesLogic.Tone.OFF -> Ink.muted
            else -> MaterialTheme.colorScheme.onSurface
        })
    }
}

/** Auto or Manual only (§2.1), each with what it means: Manual-only machines run sessions only when a person picks them. */
@Composable
private fun RoutingMenu(machine: String, manual: Boolean, enabled: Boolean, onPick: (Boolean) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        // A text menu, as iOS draws it: the row keeps its height for the machine's own lines.
        TextButton(onClick = { open = true }, enabled = enabled, contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp),
            modifier = Modifier.heightIn(min = 32.dp).semantics { contentDescription = Copy.routing(machine) }) {
            Text(if (manual) Copy.MANUAL_ONLY else Copy.AUTO)
            Text(" ▾")
        }
        OrbitDropdownMenu(open, { open = false }) {
            listOf(Triple(false, Copy.AUTO, Copy.AUTO_TIP), Triple(true, Copy.MANUAL_ONLY, Copy.MANUAL_TIP)).forEach { (value, label, tip) ->
                DropdownMenuItem(text = {
                    Column(Modifier.widthIn(max = 260.dp)) {
                        Text(label)
                        Text(tip, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                    }
                }, trailingIcon = if (value == manual) { { Text("✓") } } else null,
                    onClick = { open = false; if (value != manual) onPick(value) })
            }
        }
    }
}

/** The row's ⋯: Move up and Move down while there is more than one machine, then Remove from workspace, never for the last one. */
@Composable
private fun MoreMenu(id: String, machine: String, last: Boolean, busy: Boolean, moveUp: (() -> Unit)?, moveDown: (() -> Unit)?,
                     remove: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        // iOS's ellipsis.circle: the ⋯ in a ring, in the accent, so the row's actions read as one.
        val tint = if (busy) Ink.muted else MaterialTheme.colorScheme.primary
        Box(Modifier.size(40.dp).clip(CircleShape).clickable(enabled = !busy, role = Role.Button) { open = true }
            .semantics { contentDescription = Copy.more(machine) }.testTag("machine-more:$id"), contentAlignment = Alignment.Center) {
            Box(Modifier.size(22.dp).border(1.5.dp, tint, CircleShape), contentAlignment = Alignment.Center) {
                Text("⋯", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = tint)
            }
        }
        OrbitDropdownMenu(open, { open = false }) {
            if (moveUp != null || moveDown != null) {
                DropdownMenuItem(text = { Text(Copy.MOVE_UP) }, enabled = moveUp != null, onClick = { open = false; moveUp?.invoke() })
                DropdownMenuItem(text = { Text(Copy.MOVE_DOWN) }, enabled = moveDown != null, onClick = { open = false; moveDown?.invoke() })
                HorizontalDivider()
            }
            DropdownMenuItem(text = {
                Column {
                    Text(Copy.REMOVE, color = if (last) Ink.muted else Ink.red)
                    if (last) Text(Copy.LAST_MACHINE, Modifier.widthIn(max = 260.dp), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
            }, enabled = !last, onClick = { open = false; remove() }, modifier = Modifier.testTag("machine-remove:$id"))
        }
    }
}

/** A machine in Add a machine's picker, drawn as the Machines rows are (board docs/mocks/workspace-settings-redesign, web
 *  `MachineChoice`): name and OS, its providers under them in the open list, and its status dot and word at the end. */
@Composable
private fun MachineChoice(runner: JsonObject, managed: ManagedRunner.Status?, nowMs: Long, open: Boolean, modifier: Modifier) {
    val capabilities = runner.strings("capabilities")
    val providers = WorkspaceMachinesLogic.providers(capabilities)
    val status = WorkspaceMachinesLogic.choiceStatus(RunnerPage.isOffline(runner, nowMs), ManagedRunner.row(runner.text("id"), managed))
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(RunnerPage.displayName(runner), Modifier.weight(1f, fill = false), fontWeight = if (open) FontWeight.SemiBold else null,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                WorkspaceMachinesLogic.os(capabilities)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1) }
            }
            if (open && providers.isNotEmpty()) Text(providers.joinToString(", "), style = MaterialTheme.typography.bodySmall, color = Ink.muted,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        StatusLabel(status, Modifier, ownNode = false)
    }
}

/** Add a machine (board `add` / `add-existing`): an unattached machine, cloned onto by default or attached to a folder already there. */
@Composable
private fun AddMachineForm(workspace: String, available: List<JsonObject>, busy: Boolean, failure: String?, managed: ManagedRunner.Status?,
                             dismiss: () -> Unit, add: (String, String?) -> Unit) {
    var picked by remember { mutableStateOf<String?>(null) }
    var existing by remember { mutableStateOf(false) }
    var folder by remember { mutableStateOf("") }
    val target = available.firstOrNull { ObjectId.same(it.text("id"), picked) } ?: available.firstOrNull()
    val nowMs = System.currentTimeMillis()
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("add-machine-form"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(Copy.ADD_MACHINE_TITLE, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleMedium)
        Text(Copy.attachTo(workspace), color = Ink.muted, style = MaterialTheme.typography.bodySmall)
        Text(Copy.MACHINE, fontWeight = FontWeight.SemiBold)
        var open by remember { mutableStateOf(false) }
        Box {
            OutlinedButton(onClick = { open = true }, enabled = !busy && target != null, modifier = Modifier.fillMaxWidth().testTag("add-machine-picker")) {
                if (target != null) MachineChoice(target, managed, nowMs, open = false, Modifier.weight(1f))
                else Text(Copy.NO_UNATTACHED, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(" ▾", color = Ink.muted)
            }
            OrbitDropdownMenu(open, { open = false }) {
                available.forEach { r ->
                    val chosen = r === target
                    DropdownMenuItem(text = { MachineChoice(r, managed, nowMs, open = true, Modifier.widthIn(min = 260.dp, max = 360.dp)) },
                        onClick = { open = false; picked = r.text("id") },
                        modifier = Modifier.testTag("add-machine-option:${r.text("id")}")
                            .background(if (chosen) MaterialTheme.colorScheme.primary.copy(alpha = 0.12f) else Color.Transparent))
                }
            }
        }
        listOf(false to Copy.CLONE_AUTOMATICALLY, true to Copy.USE_EXISTING_FOLDER).forEach { (value, label) ->
            Row(Modifier.fillMaxWidth().selectable(existing == value, enabled = !busy, role = Role.RadioButton) { existing = value }
                .testTag(if (value) "add-machine-existing" else "add-machine-clone"),
                verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = existing == value, onClick = null, enabled = !busy)
                Spacer(Modifier.width(8.dp))
                Text(label)
            }
        }
        if (existing) {
            OutlinedTextField(folder, { folder = it }, Modifier.fillMaxWidth().testTag("add-machine-folder"), label = { Text(Copy.FOLDER) },
                singleLine = true, enabled = !busy, textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace))
            Text(Copy.FOLDER_ROOTS, color = Ink.muted, style = MaterialTheme.typography.bodySmall)
        } else target?.let { Text(Copy.clonesOnto(RunnerPage.displayName(it)), color = Ink.muted, style = MaterialTheme.typography.bodySmall) }
        failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            OutlinedButton(onClick = dismiss, enabled = !busy) { Text(Copy.CANCEL) }
            Button(onClick = { target?.text("id")?.let { add(it, folder.takeIf { existing }) } },
                enabled = !busy && target != null && (!existing || folder.isNotBlank()), modifier = Modifier.testTag("add-machine-confirm")) { Text(Copy.ADD) }
        }
    }
}
