package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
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

    /** The capability chips a machine row shows: its OS by name, then any plain capability (`gpu`), never a protocol version. */
    fun chips(machine: WorkspaceMachine): List<String> {
        val caps = (machine.runner?.capabilities as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        return caps.filter { !it.contains("/v") && !it.endsWith("-v1") }.map { cap ->
            if (cap.startsWith("os:")) when (val os = cap.removePrefix("os:")) {
                "darwin" -> "macOS"; "linux" -> "Linux"; "windows" -> "Windows"; else -> os
            } else cap.uppercase().takeIf { cap == "gpu" } ?: cap
        }
    }

    /** Ready, Pending, Failed, or Cloning with git's percentage when the machine has reported one. */
    fun cloneLabel(state: String?, progress: Int?): String? = when (state) {
        "READY" -> Copy.READY
        "PENDING" -> Copy.PENDING
        "FAILED" -> Copy.FAILED
        "CLONING" -> if (progress != null) "${Copy.CLONING} $progress%" else Copy.CLONING
        else -> null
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

    /** The account's machines not attached to this workspace: what Add a machine lists. */
    fun unattached(runners: List<JsonObject>, machines: List<WorkspaceMachine>): List<JsonObject> =
        runners.filter { r -> machines.none { ObjectId.same(it.runnerId, r.text("id")) } }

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
    LaunchedEffect(id, openAdd, editable) { if (openAdd && editable) adding = true }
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
    FormSection(Copy.MACHINES, footer = when {
        adding -> null
        !editable -> Copy.LOCAL_ONE_MACHINE
        machines.size == 1 -> Copy.LAST_MACHINE
        machines.size > 1 -> Copy.MANUAL_NOTE
        else -> null
    }) {
        // Board frames `add` / `add-existing`: Add a machine is a step of the Machines section (Workspace settings / Machines), not a
        // dialog over it.
        if (adding) AddMachineForm(name, WorkspaceMachinesLogic.unattached(runners, machines), busy, failure, managed,
            dismiss = { adding = false; failure = null }) { runnerId, folder ->
            change("POST", "", WorkspaceMachinesLogic.attachBody(runnerId, folder)) { adding = false }
        } else Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("workspace-machines"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (editable && machines.isNotEmpty()) Copy.MACHINES_REORDER else Copy.MACHINES_LEAD, style = MaterialTheme.typography.bodySmall,
                color = Ink.muted)
            if (editable) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(if (machines.isEmpty()) Copy.NO_MACHINES else Copy.attached(machines.size), Modifier.weight(1f),
                    fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                Button(onClick = { failure = null; adding = true }, enabled = !busy, modifier = Modifier.testTag("machines-add")) { Text(Copy.ADD_MACHINE_BUTTON) }
            }
            ReorderableMachines(machines, editable, busy, managed, onMove = { ids -> change("POST", "/reorder", buildJsonObject {
                putJsonArray("machineIds") { ids.forEach { add(it) } } }) }, onChange = ::change)
            failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        }
    }
}

/** The machine rows, draggable by their handles while there is more than one. */
@Composable
private fun ReorderableMachines(machines: List<WorkspaceMachine>, editable: Boolean, busy: Boolean, managed: ManagedRunner.Status?,
                                onMove: (List<String>) -> Unit, onChange: (String, String, JsonObject, () -> Unit) -> Unit) {
    val ids = machines.map { it.id }
    var dragging by remember(ids) { mutableStateOf<Int?>(null) }
    var offset by remember(ids) { mutableFloatStateOf(0f) }
    var rowHeight by remember { mutableIntStateOf(1) }
    val canMove = editable && !busy && machines.size > 1
    fun move(from: Int, to: Int) { WorkspaceMachinesLogic.reordered(ids, from, to)?.let(onMove) }
    machines.forEachIndexed { index, machine ->
        val lifted = dragging == index
        MachineRow(
            machine, editable, first = index == 0, last = machines.size == 1, busy = busy, managed = managed,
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
            onChange = onChange,
        )
    }
}

@Composable
private fun MachineRow(machine: WorkspaceMachine, editable: Boolean, first: Boolean, last: Boolean, busy: Boolean, managed: ManagedRunner.Status?,
                       modifier: Modifier, lifted: Boolean, handle: Modifier?,
                       onChange: (String, String, JsonObject, () -> Unit) -> Unit) {
    val name = RunnerPage.nameOf(machine.runnerId, machine.runner?.name, machine.runner?.displayName)
    val presence = ManagedRunner.row(machine.runnerId, managed)?.label ?: if (machine.runner?.online == true) Copy.ONLINE else Copy.OFFLINE
    val shape = RoundedCornerShape(10.dp)
    Row(
        modifier.fillMaxWidth().clip(shape).background(MaterialTheme.colorScheme.surface)
            .border(1.dp, if (lifted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, shape)
            .padding(10.dp).testTag("workspace-machine:${machine.id}").semantics(mergeDescendants = false) { contentDescription = name },
        verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (handle != null) Text("⠿", handle.padding(horizontal = 2.dp, vertical = 2.dp)
            .semantics { contentDescription = Copy.reorder(name) }.testTag("machine-handle:${machine.id}"),
            color = Ink.muted, style = MaterialTheme.typography.titleMedium)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp),
                itemVerticalAlignment = Alignment.CenterVertically) {
                Text(name, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                WorkspaceMachinesLogic.chips(machine).forEach { Chip(it, Ink.muted) }
                if (editable && first) Chip(Copy.FIRST_PRIORITY, MaterialTheme.colorScheme.primary)
            }
            machine.workDir?.takeIf { it.isNotEmpty() }?.let {
                Text(MachineSetup.homeShortPath(it), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = Ink.muted,
                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp),
                itemVerticalAlignment = Alignment.CenterVertically) {
                Chip(presence, if (machine.runner?.online == true) Ink.green else Ink.muted)
                if (editable) WorkspaceMachinesLogic.cloneLabel(machine.cloneState, null)?.let { clone ->
                    Chip(clone, when (machine.cloneState) { "READY" -> Ink.green; "FAILED" -> Ink.red; else -> Ink.amber })
                }
                if (editable && machine.cloneState == "FAILED") TextButton(onClick = { onChange("POST", "/${machine.id}/clone/retry", JsonObject(emptyMap())) {} },
                    enabled = !busy, modifier = Modifier.testTag("machine-retry:${machine.id}")) { Text(Copy.RETRY) }
            }
            if (editable) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RoutingMenu(name, machine.manual, enabled = !busy) { manual ->
                    onChange("PATCH", "/${machine.id}", buildJsonObject { put("schedulingMode", if (manual) "MANUAL" else "AUTO") }) {}
                }
                OutlinedButton(onClick = { onChange("DELETE", "/${machine.id}", JsonObject(emptyMap())) {} }, enabled = !busy && !last,
                    modifier = Modifier.testTag("machine-remove:${machine.id}")) { Text(Copy.REMOVE) }
            }
        }
    }
}

@Composable
private fun Chip(text: String, tone: Color) {
    Text(text, Modifier.background(tone.copy(alpha = 0.12f), RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
        color = tone, style = MaterialTheme.typography.labelSmall, maxLines = 1)
}

/** Auto or Manual only (§2.1): Manual-only machines run sessions only when a person picks them. */
@Composable
private fun RoutingMenu(machine: String, manual: Boolean, enabled: Boolean, onPick: (Boolean) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.semantics { contentDescription = Copy.routing(machine) }) {
            Text(if (manual) Copy.MANUAL_ONLY else Copy.AUTO)
            Text(" ▾", color = Ink.muted)
        }
        OrbitDropdownMenu(open, { open = false }) {
            listOf(false to Copy.AUTO, true to Copy.MANUAL_ONLY).forEach { (value, label) ->
                DropdownMenuItem(text = { Text(label) }, trailingIcon = if (value == manual) { { Text("✓") } } else null,
                    onClick = { open = false; if (value != manual) onPick(value) })
            }
        }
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
    fun line(r: JsonObject) = "${RunnerPage.displayName(r)} · ${ManagedRunner.row(r.text("id"), managed)?.label
        ?: if (RunnerPage.isOffline(r, nowMs)) Copy.OFFLINE else Copy.ONLINE}"
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("add-machine-form"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(Copy.ADD_MACHINE_TITLE, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleMedium)
        Text(Copy.attachTo(workspace), color = Ink.muted, style = MaterialTheme.typography.bodySmall)
        Text(Copy.MACHINE, fontWeight = FontWeight.SemiBold)
        var open by remember { mutableStateOf(false) }
        Box {
            OutlinedButton(onClick = { open = true }, enabled = !busy && target != null, modifier = Modifier.fillMaxWidth().testTag("add-machine-picker")) {
                Text(target?.let(::line) ?: Copy.NO_UNATTACHED, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(" ▾", color = Ink.muted)
            }
            OrbitDropdownMenu(open, { open = false }) {
                available.forEach { r ->
                    DropdownMenuItem(text = { Text(line(r)) }, onClick = { open = false; picked = r.text("id") })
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
