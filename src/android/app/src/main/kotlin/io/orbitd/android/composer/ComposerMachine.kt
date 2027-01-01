package io.orbitd.android.composer

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.DirectoryWorkspace
import io.orbitd.android.directory.WorkspaceMachine
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.Ink
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.ui.OrbitDropdownMenu
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull

/**
 * Which machine a workspace's new session reads its engines, models and accounts from, and where it runs (docs/workspace-machines-design.md
 * §9.4, web `composerMachine.ts`). Auto is a policy, not a pin: the composer reads the server's `recommendedMachineId` (the primary machine
 * when it names none) and the first message goes out with no `assignedRunnerId`, so the server places it in priority order. Only the
 * owner's explicit pick, kept in the draft's config as [PICK], pins the session to a machine.
 */
internal object ComposerMachine {
    /** The draft's override: the runner its first message pins, sent as `POST /sessions` `assignedRunnerId`. */
    const val PICK = "assignedRunnerId"

    /** The workspace a draft's detail is, or null for any other detail (a session, a machine's setup draft). */
    /** Only the machine fields are read, so a detail missing others (a draft's own) still yields its machines. */
    fun workspace(detail: JsonObject): DirectoryWorkspace = DirectoryWorkspace(detail.text("id").orEmpty(), detail.text("name").orEmpty(),
        runnerId = detail.text("runnerId"), source = detail.text("source"), recommendedMachineId = detail.text("recommendedMachineId"),
        machines = (detail["machines"] as? JsonArray)?.let { rows ->
            runCatching { Wire.json.decodeFromJsonElement(ListSerializer(WorkspaceMachine.serializer()), rows) }.getOrNull() })

    fun machines(detail: JsonObject): List<WorkspaceMachine> = workspace(detail).machines.orEmpty()

    /** A GitHub workspace left with no machine: nothing new can start, so the composer is not drawn (and its catalog is never read). */
    fun hasNoMachine(detail: JsonObject): Boolean = workspace(detail).hasNoMachine

    fun recommended(detail: JsonObject, machineId: String? = workspace(detail).recommendedMachineId): WorkspaceMachine? =
        machines(detail).firstOrNull { ObjectId.same(it.id, machineId) }

    /** The runner the composer reads: the session's own, else the draft's pick, else the recommended machine's, the primary machine's,
     * and the legacy single runner last. Null with none of them, which a workspace with no machine is. */
    fun runnerId(detail: JsonObject): String? = detail.text(PICK)
        ?: (recommended(detail) ?: machines(detail).firstOrNull())?.runnerId
        ?: detail.text("runnerId") ?: (detail["agent"] as? JsonObject)?.text("runnerId")

    /** The machine the owner picked for this draft: only among two or more, and only while it is still attached. */
    fun override(config: JsonObject, machines: List<WorkspaceMachine>): WorkspaceMachine? =
        machines.takeIf { it.size > 1 }?.firstOrNull { ObjectId.same(it.runnerId, config.text(PICK)) }

    /** What the catalog is read against: the draft's detail with its pick, which wins over Auto. */
    fun withPick(detail: JsonObject, config: JsonObject): JsonObject =
        config.text(PICK)?.let { pick -> JsonObject(detail + (PICK to config[PICK]!!)) } ?: detail

    fun name(machine: WorkspaceMachine): String =
        RunnerPage.nameOf(machine.runnerId, machine.runner?.name, machine.runner?.displayName)

    /** Online, Offline, or Orbit Cloud's own lifecycle word (Asleep, Starting…), as the web's picker says it. */
    fun presence(machine: WorkspaceMachine, managed: ManagedRunner.Status?, l10n: OrbitL10n = ENGLISH): String =
        ManagedRunner.row(machine.runnerId, managed, l10n)?.label ?: l10n.t(if (machine.runner?.online == true) Common.online else Common.offline)

    /** A machine row's second line in the pill's menu: presence, clone, then Manual only or the placement's reason for it. */
    fun detailLine(machine: WorkspaceMachine, managed: ManagedRunner.Status?, reason: String?, l10n: OrbitL10n = ENGLISH): String = listOfNotNull(
        presence(machine, managed, l10n),
        when (machine.cloneState) { "FAILED" -> l10n.t(Sessions.pickerMachineCloneFailed); "CLONING" -> l10n.t(Sessions.pickerMachineCloning); else -> null },
        if (machine.manual) l10n.t(Sessions.pickerMachineManual) else reason,
    ).joinToString(" · ")

    /** The automatic pick's slot counts when every one is taken and the session would wait for one (`full` on the preview). */
    data class SlotUse(val busy: Int, val waiting: Int, val total: Int)

    /** `POST /workspaces/:id/resolve-machine`'s answer (or its 400/409 refusal's body): the Auto pick and each machine's reason. */
    data class Preview(
        val machineId: String?,
        val reasons: Map<String, String>,
        val refusal: String? = null,
        val full: SlotUse? = null,
        val runnerId: String? = null,
        val teamShared: Boolean? = null,
        val canEnsureOwnMachine: Boolean? = null,
    ) {
        companion object {
            fun of(body: JsonObject, refusal: String? = null): Preview {
                val full = (if (refusal == null) body["full"] as? JsonObject else null)?.let { f ->
                    val total = (f["total"] as? JsonPrimitive)?.intOrNull ?: return@let null
                    SlotUse(
                        busy = (f["busy"] as? JsonPrimitive)?.intOrNull ?: total,
                        waiting = (f["waiting"] as? JsonPrimitive)?.intOrNull ?: 0,
                        total = total,
                    )
                }
                return Preview(
                    machineId = if (refusal != null) null else body.text("machineId"),
                    reasons = body.objects("machines").mapNotNull { row ->
                        row.text("machineId")?.let { id -> row.text("reason")?.let { id to it } }
                    }.toMap(),
                    refusal = refusal,
                    full = full,
                    runnerId = body.text("runnerId"),
                    teamShared = (body["teamShared"] as? JsonPrimitive)?.booleanOrNull,
                    canEnsureOwnMachine = (body["canEnsureOwnMachine"] as? JsonPrimitive)?.booleanOrNull,
                )
            }
        }
    }

    /** Full only describes the automatic pick: a pinned session waits on the machine its owner chose. */
    fun activeFull(recommended: WorkspaceMachine?, picked: WorkspaceMachine?, preview: Preview?): SlotUse? =
        if (picked == null && recommended != null && preview?.refusal == null) preview?.full else null

    fun pillLabel(recommended: WorkspaceMachine?, picked: WorkspaceMachine?, l10n: OrbitL10n = ENGLISH): String = when {
        picked != null -> name(picked)
        recommended != null -> "${l10n.t(Sessions.pickerMachineForMe)} · ${name(recommended)}"
        else -> l10n.t(Sessions.pickerMachineNone)
    }

    fun autoDetail(recommended: WorkspaceMachine?, picked: WorkspaceMachine?, preview: Preview?, l10n: OrbitL10n = ENGLISH): String? {
        preview?.refusal?.let { return it }
        recommended ?: return null
        val full = activeFull(recommended, picked, preview)
        return if (full != null) l10n.t(Sessions.pickerMachineNowFull, mapOf("machine" to name(recommended), "total" to full.total))
            else l10n.t(Sessions.pickerMachineNowFirst, mapOf("machine" to name(recommended)))
    }

    fun machineReason(
        machine: WorkspaceMachine,
        recommended: WorkspaceMachine?,
        picked: WorkspaceMachine?,
        preview: Preview?,
        l10n: OrbitL10n = ENGLISH,
    ): String? {
        val full = activeFull(recommended, picked, preview)
        return if (full != null && ObjectId.same(machine.id, recommended?.id)) {
            listOfNotNull(l10n.t(Sessions.pickerMachineAllBusy, mapOf("total" to full.total)),
                full.waiting.takeIf { it > 0 }?.let { l10n.t(Sessions.pickerMachineWaiting, mapOf("count" to it)) }).joinToString(" · ")
        } else {
            preview?.reasons?.get(machine.id)
        }
    }
}

/**
 * The composer's machine line, quietly seated under the place pill without a competing border: "Pick for me · <machine>" when
 * automatic (with inline amber "· Full" if all slots are busy), or "<machine>" with a leading pin glyph when pinned — shown only
 * when the workspace has two or more machines. With none ready it warns "No machine ready". Its menu opens with Pick for me and
 * the recommendation, then every attached machine — Manual-only ones included — with its live availability.
 */
@Composable
internal fun MachinePill(
    machines: List<WorkspaceMachine>,
    recommended: WorkspaceMachine?,
    picked: WorkspaceMachine?,
    preview: ComposerMachine.Preview?,
    managed: ManagedRunner.Status?,
    enabled: Boolean,
    onPick: (WorkspaceMachine?) -> Unit,
) {
    if (machines.size < 2) return
    val l10n = LocalOrbitL10n.current
    var open by remember { mutableStateOf(false) }
    val refused = picked == null && recommended == null
    val full = ComposerMachine.activeFull(recommended, picked, preview)
    val label = ComposerMachine.pillLabel(recommended, picked, l10n)
    val spoken = when {
        picked != null -> l10n.t(Sessions.pickerMachinePinned, mapOf("machine" to ComposerMachine.name(picked)))
        recommended != null -> l10n.t(if (full != null) Sessions.pickerMachineAutoFull else Sessions.pickerMachineAuto,
            mapOf("machine" to ComposerMachine.name(recommended)))
        else -> l10n.t(Sessions.pickerMachineChoose)
    }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val amber = Ink.amber
    val lineInk = if (refused) amber else muted
    val leadIcon = when {
        refused -> R.drawable.ic_warning
        picked != null -> R.drawable.ic_pin_filled
        else -> R.drawable.ic_runner
    }
    Box {
        Row(
            Modifier.clip(RoundedCornerShape(8.dp))
                .clickable(enabled = enabled, role = Role.Button) { open = true }
                .semantics(mergeDescendants = true) { contentDescription = spoken }
                .testTag("new-session-machine")
                .heightIn(min = 28.dp).padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(leadIcon), null, Modifier.size(13.dp), tint = lineInk)
            Spacer(Modifier.width(5.dp))
            Text(label, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                color = lineInk, modifier = Modifier.widthIn(max = 240.dp))
            if (full != null) {
                Spacer(Modifier.width(4.dp))
                Text("· ${l10n.t(Sessions.pickerMachineFull)}", style = MaterialTheme.typography.bodySmall, color = amber)
            }
            Spacer(Modifier.width(5.dp))
            Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(12.dp), tint = lineInk)
        }
        OrbitDropdownMenu(open, onDismissRequest = { open = false }, modifier = Modifier.testTag("new-session-machine-menu").widthIn(min = 260.dp)) {
            MachineOption(l10n.t(Sessions.pickerMachineForMe), ComposerMachine.autoDetail(recommended, picked, preview, l10n),
                on = picked == null) { open = false; onPick(null) }
            machines.forEach { machine ->
                MachineOption(ComposerMachine.name(machine),
                    ComposerMachine.detailLine(machine, managed, ComposerMachine.machineReason(machine, recommended, picked, preview, l10n), l10n),
                    on = picked?.id == machine.id) { open = false; onPick(machine) }
            }
        }
    }
}

@Composable
private fun MachineOption(title: String, detail: String?, on: Boolean, pick: () -> Unit) {
    DropdownMenuItem(
        text = {
            Column {
                Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (on) FontWeight.SemiBold else null)
                detail?.takeIf { it.isNotEmpty() }?.let {
                    Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2,
                        overflow = TextOverflow.Ellipsis)
                }
            }
        },
        onClick = pick,
        trailingIcon = if (on) { { Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary) } } else null,
    )
}

/**
 * A GitHub workspace with no machine (board `empty` frame, web `EmptyMachineComposer`): what was said before stays readable, Send is
 * off, and the way back is one press — Add a machine, which opens the workspace's Machines with its Add dialog up.
 */
@Composable
internal fun EmptyMachineComposer(onAddMachine: () -> Unit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    Column(modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).testTag("empty-machine-composer"),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                .border(1.dp, Ink.amber.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(l10n.t(Sessions.consoleMachinesNone), style = MaterialTheme.typography.bodyMedium)
            Button(onClick = onAddMachine, shape = CircleShape, modifier = Modifier.testTag("empty-machine-add")) { Text(l10n.t(Settings.addMachine)) }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(value = "", onValueChange = {}, enabled = false, placeholder = { Text(l10n.t(Sessions.composerAttachMachine)) },
                modifier = Modifier.weight(1f).semantics { contentDescription = l10n.t(Sessions.exchangeMessage) })
            Button(onClick = {}, enabled = false, shape = CircleShape) { Text(l10n.t(Sessions.composerSend)) }
        }
    }
}
