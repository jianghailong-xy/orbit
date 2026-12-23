package io.orbitd.android.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.directory.MoveTargets
import io.orbitd.android.directory.SessionMoveMachine
import io.orbitd.android.directory.Tag
import io.orbitd.android.directory.directoryError
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.ShareCopy
import io.orbitd.android.management.sharingPublicUrl
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.tasks.TaskDetailLogic
import io.orbitd.android.tasks.resolvedRunState
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.reader.SessionSettings as S

private enum class SettingsPage { MAIN, MACHINE, VARIABLES, WORK }

/**
 * The session's Settings (docs/mocks/session-settings, Android ⑤-⑦): a whole page over the conversation, its back arrow closing it.
 * Session (labels, public link), Environment (working directory, Compact at, variables and the restart they wait for), Notifications
 * and Info — where Session details' worktree, diff and background work now live, a page down. Each change is sent as it is made.
 * [writable]: a fresh session and directory, as every Android write waits for.
 */
@Composable
internal fun SessionSettingsPage(session: SessionState?, api: DirectoryApi, server: String, allTags: List<Tag>, writable: Boolean,
    open: (String) -> Unit, refresh: () -> Unit, close: () -> Unit) {
    val detail = session?.snapshot?.detail ?: return
    val id = session.id
    var page by remember(id) { mutableStateOf(SettingsPage.MAIN) }
    // What the last write answered, until the session's own detail catches up.
    var answered by remember(id) { mutableStateOf<S.State?>(null) }
    var labels by remember(id) { mutableStateOf<List<S.Label>?>(null) }
    val state = answered ?: S.state(detail["settings"])
    LaunchedEffect(detail) { answered = null; labels = null }
    val scope = rememberCoroutineScope()
    val l10n = LocalOrbitL10n.current
    var busy by remember { mutableStateOf(false) }
    val canWrite = writable && !busy
    fun write(request: suspend () -> Unit) {
        busy = true
        scope.launch {
            try { request(); refresh() }
            catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) { OrbitToasts.show(l10n.t(Sessions.transcriptSettingsSaveFailed), detail = directoryError(failure, l10n), tone = ToastTone.ERROR) }
            finally { busy = false }
        }
    }
    fun patch(body: JsonObject) = write {
        val reply = Wire.json.parseToJsonElement(api.mutate(listOf("sessions", id, "settings"), HttpMethod.PATCH, body).decodeToString())
        S.state((reply as? JsonObject)?.let { it["settings"] ?: it })?.let { answered = it }
    }
    val running = resolvedRunState(detail) == "RUNNING"
    fun restart() = write {
        try {
            val reply = Wire.json.parseToJsonElement(api.mutate(listOf("sessions", id, "restart")).decodeToString()) as? JsonObject
            OrbitToasts.show(S.restartToast(reply?.string("afterTurn") == "true", l10n), tone = ToastTone.INFO)
        } catch (refused: ApiError) {
            if (refused.code != "ENGINE_NOT_RUNNING") throw refused
            OrbitToasts.show(l10n.t(Sessions.transcriptSettingsEngineEnded), tone = ToastTone.INFO)
        }
    }
    var moveTargets by remember(id) { mutableStateOf<MoveTargets?>(null) }
    var destination by remember(id) { mutableStateOf<SessionMoveMachine?>(null) }
    var moving by remember(id) { mutableStateOf<SessionMoveMachine?>(null) }
    var movedFrom by remember(id) { mutableStateOf<Pair<String, SessionMoveMachine>?>(null) }
    var moveError by remember(id) { mutableStateOf<String?>(null) }
    var moveRevision by remember(id) { mutableIntStateOf(0) }
    val assignedRunner = detail["assignedRunner"] as? JsonObject
    val assignedRunnerId = detail.string("assignedRunnerId")
    LaunchedEffect(api, id, assignedRunnerId, moveRevision) {
        try { moveTargets = api.moveTargets(id) }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { moveTargets = null }
    }
    val current = moveTargets?.currentMachine ?: movedFrom?.second
    val machineName = current?.runnerName
        ?: RunnerPage.nameOf(assignedRunnerId, assignedRunner?.string("name"), assignedRunner?.string("displayName"))
            .ifEmpty { "—" }
    val machineHint = moving?.let { l10n.t(Sessions.consoleSettingsMachineMovingTo, mapOf("name" to it.runnerName)) }
        ?: movedFrom?.takeIf { it.second.machineId == current?.machineId }?.let { l10n.t(Sessions.consoleSettingsMachineMovedFrom, mapOf("name" to it.first)) }
        ?: l10n.t(if (moveTargets?.machines?.size == 1) Sessions.consoleSettingsMachineOnly else Sessions.consoleSettingsMachineWhere)
    val canPick = moveTargets?.offersMachinePicker == true && moving == null
    val workspace = detail["workspace"] as? JsonObject
    val workspaceName = workspace?.string("name") ?: (detail["agent"] as? JsonObject)?.string("name")
    fun moveMachine(target: SessionMoveMachine) {
        if (!canWrite || moving != null || moveTargets?.canMoveTo(target) != true) return
        destination = null
        moving = target
        moveError = null
        val source = machineName
        scope.launch {
            try {
                api.moveToMachine(id, target.machineId)
                movedFrom = source to target
                moveTargets = null
                page = SettingsPage.MAIN
                refresh()
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                moveError = machineMoveError(failure)
                moveTargets = null
                refresh()
            } finally {
                moving = null
                moveRevision++
            }
        }
    }
    val back = { if (page == SettingsPage.MAIN) { if (moving == null) close() } else page = SettingsPage.MAIN }
    Dialog(back, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize()) { Column(Modifier.fillMaxSize().safeDrawingPadding()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = back) {
                    Icon(painterResource(R.drawable.ic_back),
                        l10n.t(if (page == SettingsPage.MAIN) Sessions.transcriptSettingsClose else Sessions.transcriptSettingsBack))
                }
                Text(l10n.t(when (page) { SettingsPage.MAIN -> Sessions.consoleSessionSettings; SettingsPage.MACHINE -> Sessions.consoleSettingsMachine; SettingsPage.VARIABLES -> Sessions.consoleSettingsVariables
                    SettingsPage.WORK -> Sessions.transcriptSettingsWork }),
                    style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            when (page) {
                SettingsPage.MAIN -> LazyColumn(Modifier.fillMaxSize().testTag("session-settings"), contentPadding = PaddingValues(bottom = 24.dp)) {
                    sessionGroup(id, labels ?: S.labels(detail), allTags, server, api, canWrite, l10n) { next ->
                        labels = next; write { api.mutate(listOf("sessions", id, "tags"), HttpMethod.PUT, S.tagsBody(next.map { it.id })) }
                    }
                    item { Header(l10n.t(Sessions.consoleSettingsEnvironment), l10n.t(Sessions.consoleSettingsEnvironmentNote)) }
                    item {
                        MachineRow(if (moving != null) l10n.t(Sessions.consoleSettingsMachineMoving) else machineName, machineHint,
                            current?.runnerOnline, { page = SettingsPage.MACHINE }.takeIf { canPick })
                        moveError?.let { MachineExplanation(it, error = true) }
                    }
                    item {
                        val worktree = !S.branch(detail).isNullOrEmpty()
                        val path = if (worktree) "~/.orbit/worktrees/${ObjectId.canonical(id) ?: id}"
                            else current?.workDir ?: S.workingDirectory(detail)
                        val hint = l10n.t(if (worktree) Sessions.consoleSettingsWorktree else Sessions.consoleSettingsFolder)
                        Row2(l10n.t(Sessions.listFormWorkDir), path ?: l10n.t(Sessions.transcriptSettingsNotReported), sub = hint.takeIf { path != null }, mono = true)
                    }
                    if (state != null) {
                        environmentGroup(state, running, canWrite, l10n, { patch(S.envPatch(it)) }, { page = SettingsPage.VARIABLES }, ::restart)
                        notificationsGroup(state, canWrite, l10n, ::patch)
                    } else {
                        item { HorizontalDivider(Modifier.padding(top = 8.dp)) }
                    }
                    infoGroup(id, detail, session.fresh, l10n, open) { page = SettingsPage.WORK }
                }
                SettingsPage.MACHINE -> MachinePicker(workspaceName, moveTargets, moveError, canWrite && moving == null) {
                    destination = it
                }
                SettingsPage.VARIABLES -> if (state != null) VariablesPage(state, running, canWrite, { patch(S.envPatch(it)) }, ::restart)
                SettingsPage.WORK -> SessionWorkContent(session, api, Modifier.fillMaxSize())
            }
        } }
        destination?.let { target ->
            AlertDialog(
                onDismissRequest = { destination = null },
                title = { Text(l10n.t(Sessions.consoleSettingsMoveTitle, mapOf("name" to target.runnerName))) },
                text = {
                    Text(machineMoveMessage(machineName, target.runnerName, moveTargets?.branch ?: S.branch(detail),
                        detail.string("engine") == "claude", l10n), Modifier.verticalScroll(rememberScrollState()))
                },
                confirmButton = {
                    Button(onClick = { moveMachine(target) }, enabled = canWrite && moveTargets?.canMoveTo(target) == true) {
                        Text(l10n.t(Sessions.consoleSettingsMove))
                    }
                },
                dismissButton = { TextButton(onClick = { destination = null }) { Text(l10n.t(Common.cancel)) } },
            )
        }
    }
}

internal fun machineMoveError(error: Throwable): String =
    (error as? ApiError)?.takeIf { it.status == 409 }?.messages?.firstOrNull() ?: directoryError(error)

internal fun machineMoveMessage(source: String, destination: String, branch: String?, claude: Boolean,
                                l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = buildList {
    add(branch?.let { l10n.t(Sessions.consoleSettingsMoveDesc, mapOf("branch" to it, "machine" to source, "name" to destination)) }
        ?: l10n.t(Sessions.consoleSettingsMoveDescNoBranch))
    if (claude) add(l10n.t(Sessions.consoleSettingsMoveSummarized))
    add(l10n.t(Sessions.consoleSettingsMoveCache))
}.joinToString("\n\n")

@Composable
private fun MachineExplanation(text: String, error: Boolean = false) {
    Text(text, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = MaterialTheme.typography.bodySmall,
        color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun MachineDot(online: Boolean) {
    Box(Modifier.size(8.dp).background(if (online) Color(0xFF16A34A) else MaterialTheme.colorScheme.outline, CircleShape))
}

@Composable
private fun MachineRow(name: String, hint: String, online: Boolean?, open: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth().testTag("session-machine").heightIn(min = 48.dp)
        .let { if (open == null) it else it.clickable(role = Role.Button, onClick = open) }
        .padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(LocalOrbitL10n.current.t(Sessions.consoleSettingsMachine))
            Text(hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
            verticalAlignment = Alignment.CenterVertically) {
            online?.let { MachineDot(it) }
            Text(name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false), color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (open != null) Icon(painterResource(R.drawable.ic_chevron_forward), null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun MachinePicker(workspace: String?, targets: MoveTargets?, error: String?, writable: Boolean,
    choose: (SessionMoveMachine) -> Unit) {
    val l10n = LocalOrbitL10n.current
    LazyColumn(Modifier.fillMaxSize().testTag("session-machine-picker"), contentPadding = PaddingValues(bottom = 24.dp)) {
        item { Header(workspace?.let { l10n.t(Sessions.consoleSettingsMachinesIn, mapOf("workspace" to it)) } ?: l10n.t(Sessions.consoleSettingsMachines)) }
        targets?.machineReason?.let { item { MachineExplanation(it) } }
        error?.let { item { MachineExplanation(it, error = true) } }
        targets?.machines.orEmpty().forEach { machine ->
            item(machine.machineId) {
                val enabled = writable && targets?.canMoveTo(machine) == true
                val dimmed = !enabled && !machine.current
                val nameColor = if (dimmed) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface
                Row(Modifier.fillMaxWidth().selectable(machine.current, enabled = enabled, role = Role.RadioButton) { choose(machine) }
                    .padding(horizontal = 16.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    machine.runnerOnline?.let { MachineDot(it) }
                    Column(Modifier.weight(1f)) {
                        Text(machine.runnerName, color = nameColor)
                        machine.status(l10n)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        if (!machine.current && targets?.machineReason == null) {
                            machine.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                    }
                    if (machine.current) Text("✓", color = MaterialTheme.colorScheme.primary)
                }
                HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            }
        }
        item { MachineExplanation(l10n.t(Sessions.consoleSettingsMachinePickerFooter)) }
    }
}

// ---- Groups ----

private fun LazyListScope.sessionGroup(id: String, labels: List<S.Label>, allTags: List<Tag>, server: String, api: DirectoryApi,
    enabled: Boolean, l10n: OrbitL10n, setLabels: (List<S.Label>) -> Unit) {
    item { Header(l10n.t(Sessions.listSession)) }
    item { LabelsRow(labels, allTags, enabled, setLabels) }
    item { PublicLinkRow(id, server, api, enabled) }
    item { HorizontalDivider(Modifier.padding(top = 8.dp)) }
}

private fun LazyListScope.environmentGroup(state: S.State, running: Boolean, enabled: Boolean, l10n: OrbitL10n,
    setEnv: (Map<String, String>) -> Unit, variables: () -> Unit, restart: () -> Unit) {
    item {
        var choosing by remember { mutableStateOf(false) }
        val title = l10n.t(Sessions.consoleSettingsCompactAt)
        Row2(title, S.compactLabel(state, l10n), onClick = { choosing = true }.takeIf { enabled })
        if (choosing) ChoiceDialog(title, S.compactChoices(state, l10n), state.env[S.COMPACT_VARIABLE], { choosing = false }) {
            setEnv(S.withCompact(state.env, it))
        }
    }
    item { Row2(l10n.t(Sessions.consoleSettingsVariables), S.variablesSummary(state, l10n), onClick = variables, chevron = true) }
    if (state.envPendingRestart) item { RestartCard(running, enabled, restart) }
    item { HorizontalDivider(Modifier.padding(top = 8.dp)) }
}

private fun LazyListScope.notificationsGroup(state: S.State, enabled: Boolean, l10n: OrbitL10n, patch: (JsonObject) -> Unit) {
    item { Header(l10n.t(Settings.pageNotifications), l10n.t(Sessions.consoleSettingsNotificationsNote)) }
    listOf(false to l10n.t(Sessions.consoleSettingsWhenFinishes), true to l10n.t(Sessions.consoleSettingsWhenNeedsYou)).forEach { (needsYou, title) ->
        item {
            var choosing by remember { mutableStateOf(false) }
            val value = if (needsYou) state.notifyNeedsYou else state.notifyTurnFinished
            Row2(title, value.label(l10n), onClick = { choosing = true }.takeIf { enabled })
            if (choosing) ChoiceDialog(title, S.Notify.entries.map { it.wire to it.label(l10n) }, value.wire, { choosing = false }) {
                patch(S.notifyPatch(needsYou, S.Notify.of(it)))
            }
        }
    }
    item {
        Row(Modifier.fillMaxWidth().toggleable(state.muted, enabled = enabled, role = Role.Switch) { patch(S.mutePatch(it)) }
            .padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(l10n.t(Sessions.consoleSettingsMute))
                Text(l10n.t(Sessions.consoleSettingsMuteHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(state.muted, null, enabled = enabled)
        }
    }
    item { HorizontalDivider(Modifier.padding(top = 8.dp)) }
}

private fun LazyListScope.infoGroup(id: String, detail: JsonObject, fresh: Boolean, l10n: OrbitL10n, open: (String) -> Unit, work: () -> Unit) {
    item { Header(l10n.t(Sessions.consoleSettingsInfo)) }
    item { Row2(l10n.t(Sessions.listEngine), S.engineLine(detail) ?: l10n.t(Sessions.transcriptSettingsNotReported)) }
    S.account(detail)?.let { item { Row2(l10n.t(Common.account), it) } }
    S.branch(detail)?.let { item { Row2(l10n.t(Settings.machineSetupBranch), it, mono = true) } }
    S.created(detail.string("createdAt"), l10n = l10n)?.let { item { Row2(l10n.t(Settings.accessTokensColCreated), it) } }
    S.usage(detail)?.let { u ->
        item { Row2(l10n.t(Sessions.consoleSettingsTokens), S.tokens(S.tokensTotal(u)), sub = S.tokensLine(u, l10n)) }
        item { Row2(l10n.t(Settings.modelRoutingColCost), S.cost(u), sub = S.turns(u, l10n)) }
    }
    item {
        val clipboard = LocalClipboardManager.current
        Row2(l10n.t(Sessions.consoleSettingsSessionId), S.shortId(id) + "  ⧉", mono = true, onClick = {
            clipboard.setText(AnnotatedString(ObjectId.toPublic(id))); OrbitToasts.show(l10n.t(Sessions.consoleSettingsSessionIdCopied))
        })
    }
    TaskDetailLogic.forkSource(detail)?.let { source -> item { Text(source, Modifier.padding(horizontal = 24.dp, vertical = 8.dp)
        .testTag("session-fork-source"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) } }
    listOf("taskId" to "task", "projectId" to "project", "parentSessionId" to "session").forEach { (key, kind) ->
        detail.string(key)?.let { target ->
            val title = l10n.t(when (kind) { "session" -> Sessions.transcriptSettingsOpenParent; "task" -> Sessions.consoleOpenTask; else -> Sessions.consoleOpenProject })
            item { Row2(title, "", onClick = { open("orbit-$kind:$target") }.takeIf { fresh }, chevron = true) }
        }
    }
    item { Row2(l10n.t(Sessions.transcriptSettingsWork), S.branch(detail) ?: l10n.t(Sessions.transcriptSettingsNoBranch), onClick = work, chevron = true) }
}

// ---- Rows ----

@Composable
private fun Header(title: String, note: String? = null) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp), verticalAlignment = Alignment.Bottom) {
        Text(title, Modifier.weight(1f), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
        note?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

/** A row: its name, what it is set to — beside the name, or under it when long — and, pressed, what it opens. */
@Composable
private fun Row2(title: String, value: String, sub: String? = null, mono: Boolean = false, chevron: Boolean = false, onClick: (() -> Unit)? = null) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).let { if (onClick != null) it.clickable(role = Role.Button, onClick = onClick) else it }
        .padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        val under = chevron || value.length > 28
        Column(Modifier.weight(1f)) {
            Text(title)
            sub?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted) }
            if (under && value.isNotEmpty()) Text(value, style = MaterialTheme.typography.bodySmall, color = muted,
                fontFamily = if (mono) FontFamily.Monospace else null, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (!under) Text(value, Modifier.padding(start = 12.dp), color = muted, style = MaterialTheme.typography.bodyMedium,
            fontFamily = if (mono) FontFamily.Monospace else null, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (chevron) Icon(painterResource(R.drawable.ic_chevron_forward), null, tint = muted)
    }
}

@Composable
private fun LabelsRow(labels: List<S.Label>, allTags: List<Tag>, enabled: Boolean, set: (List<S.Label>) -> Unit) {
    var adding by remember { mutableStateOf(false) }
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(l10n.t(Sessions.consoleSettingsLabels))
        @OptIn(ExperimentalLayoutApi::class)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            labels.forEach { label ->
                Chip(Modifier.testTag("label-chip")) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(tagColor(label.color)))
                    Text(label.name, style = MaterialTheme.typography.labelLarge)
                    Text("×", Modifier.clickable(enabled, role = Role.Button) { set(labels - label) }.padding(horizontal = 2.dp),
                        style = MaterialTheme.typography.labelLarge)
                }
            }
            Chip(Modifier.clickable(enabled, role = Role.Button) { adding = true }) { Text(l10n.t(Sessions.transcriptSettingsAddChip), style = MaterialTheme.typography.labelLarge) }
        }
    }
    if (adding) {
        val on = labels.map { it.id }.toSet()
        val offered = allTags.filter { tag -> on.none { ObjectId.same(it, tag.id) } }
        AlertDialog(onDismissRequest = { adding = false }, title = { Text(l10n.t(Sessions.transcriptSettingsAddLabel)) }, text = {
            Column {
                if (offered.isEmpty()) Text(l10n.t(Sessions.transcriptSettingsNoLabels))
                offered.forEach { tag ->
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { adding = false; set(labels + S.Label(tag.id, tag.name, tag.color)) }
                        .padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(tagColor(tag.color))); Text(tag.name)
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = { adding = false }) { Text(l10n.t(Common.cancel)) } })
    }
}

@Composable
private fun Chip(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    Surface(shape = RoundedCornerShape(8.dp), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Row(modifier.padding(horizontal = 10.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

private fun tagColor(hex: String?): Color =
    hex?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() } ?: Color(0xFF3B82F6)

/** Public link: on makes one (`PUT /sessions/:id/share`), off — asked first — ends it; the address and Copy while it is live. */
@Composable
private fun PublicLinkRow(id: String, server: String, api: DirectoryApi, enabled: Boolean) {
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val l10n = LocalOrbitL10n.current
    var token by remember(id) { mutableStateOf<String?>(null) }
    var loaded by remember(id) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var confirmingOff by remember { mutableStateOf(false) }
    fun live(link: JsonElement?) = (link as? JsonObject)?.takeIf { it.string("state") != "ENDED" }?.string("token")
    val path = listOf("sessions", id, "share")
    LaunchedEffect(id) {
        try { token = live(api.objectRead(path)["link"]); loaded = true }
        catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
    }
    fun change(on: Boolean) {
        busy = true
        scope.launch {
            try {
                if (on) {
                    val reply = Wire.json.parseToJsonElement(api.mutate(path, HttpMethod.PUT, JsonObject(emptyMap())).decodeToString()) as? JsonObject
                    token = live(reply?.get("link") ?: reply)
                } else { api.mutate(path, HttpMethod.DELETE); token = null }
            }
            catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) { OrbitToasts.show(l10n.t(Sessions.transcriptSettingsLinkFailed), detail = directoryError(failure, l10n), tone = ToastTone.ERROR) }
            finally { busy = false }
        }
    }
    val switchable = enabled && loaded && !busy
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(Modifier.fillMaxWidth().toggleable(token != null, enabled = switchable, role = Role.Switch) { on ->
            if (on) change(true) else confirmingOff = true
        }, verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(l10n.t(Settings.sharePublicLinkInput))
                Text(l10n.t(if (token != null) Sessions.consoleSettingsLinkLive else if (loaded) Sessions.transcriptSettingsLinkOff else Common.loading),
                    style = MaterialTheme.typography.bodySmall, color = if (token != null) Color(0xFF16A34A) else MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(token != null, null, enabled = switchable)
        }
        token?.let { t ->
            val url = sharingPublicUrl(server, t)
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(url, Modifier.weight(1f), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                TextButton(onClick = { clipboard.setText(AnnotatedString(url)); OrbitToasts.show(l10n.t(Settings.sharedLinksLinkCopied)) }) { Text(l10n.t(Settings.runnerCopy)) }
            }
        }
    }
    if (confirmingOff) AlertDialog(onDismissRequest = { confirmingOff = false }, title = { Text(l10n.t(Settings.sharedLinksTurnOffTitle)) },
        text = { Text(l10n.t(Settings.sharedLinksTurnOffDetail)) },
        confirmButton = { TextButton(onClick = { confirmingOff = false; change(false) }) { Text(l10n.t(Settings.sharedLinksTurnOff), color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = { confirmingOff = false }) { Text(l10n.t(Common.cancel)) } })
}

/** The restart the new variables wait for, while the engine runs: after the turn when one is running, else now. */
@Composable
private fun RestartCard(running: Boolean, enabled: Boolean, restart: () -> Unit) {
    val amber = Color(0xFFB45309)
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).clip(RoundedCornerShape(10.dp))
        .background(amber.copy(alpha = 0.10f)).padding(12.dp).testTag("restart-card"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(l10n.t(Sessions.transcriptSettingsRestartWaiting), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
        Text(S.restartDetail(running, l10n), style = MaterialTheme.typography.bodySmall)
        Button(onClick = restart, enabled = enabled) { Text(S.restartAction(running, l10n)) }
    }
}

/** A single choice, saved on the press. */
@Composable
private fun ChoiceDialog(title: String, choices: List<Pair<String?, String>>, selected: String?, dismiss: () -> Unit, choose: (String?) -> Unit) {
    AlertDialog(onDismissRequest = dismiss, title = { Text(title) }, text = {
        Column {
            choices.forEach { (value, label) ->
                Row(Modifier.fillMaxWidth().selectable(value == selected, role = Role.RadioButton) {
                    dismiss(); if (value != selected) choose(value)
                }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(value == selected, null); Spacer(Modifier.width(12.dp)); Text(label)
                }
            }
        }
    }, confirmButton = { TextButton(onClick = dismiss) { Text(LocalOrbitL10n.current.t(Common.cancel)) } })
}

/** iOS ③: this session's variables, which it can add, change and delete; the workspace's under them, read-only. */
@Composable
private fun VariablesPage(state: S.State, running: Boolean, enabled: Boolean, setEnv: (Map<String, String>) -> Unit, restart: () -> Unit) {
    var editing by remember { mutableStateOf<Pair<String, String>?>(null) }
    var replacing by remember { mutableStateOf<String?>(null) }
    val l10n = LocalOrbitL10n.current
    val own = S.sessionVariables(state)
    LazyColumn(Modifier.fillMaxSize().testTag("session-variables"), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Header(l10n.t(Sessions.transcriptSettingsThisSession)) }
                TextButton(onClick = { replacing = null; editing = "" to "" }, enabled = enabled) { Text(l10n.t(Sessions.composerAdd)) }
            }
        }
        if (own.isEmpty()) item { Text(l10n.t(Sessions.transcriptSettingsNoVariables), Modifier.padding(horizontal = 16.dp, vertical = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        own.forEach { (key, value) ->
            item(key) {
                Row(Modifier.fillMaxWidth().clickable(enabled, role = Role.Button) { replacing = key; editing = key to value }
                    .padding(start = 16.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(key, fontFamily = FontFamily.Monospace)
                        Text(value, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = { setEnv(state.env - key) }, enabled = enabled) {
                        Icon(painterResource(R.drawable.ic_close), l10n.t(Sessions.transcriptSettingsDeleteNamed, mapOf("name" to key)))
                    }
                }
            }
        }
        if (state.envPendingRestart) item { RestartCard(running, enabled, restart) }
        val inherited = S.workspaceVariables(state)
        if (inherited.isNotEmpty()) {
            item { Header(l10n.t(Sessions.transcriptSettingsFromWorkspace)) }
            inherited.forEach { (key, value) ->
                item("ws:$key") {
                    val muted = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = if (key in own) 0.45f else 0.8f)
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
                        Text(key + if (key in own) "  · ${l10n.t(Sessions.transcriptSettingsReplaced)}" else "", fontFamily = FontFamily.Monospace, color = muted)
                        Text(value, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        item {
            Text(l10n.t(Sessions.transcriptSettingsReplaceNote),
                Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    editing?.let { (startKey, startValue) ->
        var key by remember { mutableStateOf(startKey) }
        var value by remember { mutableStateOf(startValue) }
        val problem = S.keyProblem(key, l10n)
        AlertDialog(onDismissRequest = { editing = null }, title = {
            Text(l10n.t(if (replacing == null) Sessions.transcriptSettingsAddVariable else Sessions.transcriptSettingsEditVariable))
        }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(key, { key = it }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Settings.name)) }, singleLine = true,
                    isError = key.isNotEmpty() && problem != null, supportingText = problem?.takeIf { key.isNotEmpty() }?.let { { Text(it) } })
                OutlinedTextField(value, { value = it }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Sessions.transcriptSettingsValue)) })
            }
        }, confirmButton = {
            TextButton(enabled = problem == null && enabled, onClick = { editing = null; setEnv(S.withVariable(state.env, key, value, replacing)) }) { Text(l10n.t(Common.save)) }
        }, dismissButton = { TextButton(onClick = { editing = null }) { Text(l10n.t(Common.cancel)) } })
    }
}
