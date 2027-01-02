package io.orbitd.android.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.realtime.*
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.DirectoryWorkspace
import io.orbitd.android.directory.Folder
import io.orbitd.android.directory.orderedWorkspaces
import io.orbitd.android.directory.directoryError
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.KeyFix
import io.orbitd.android.management.KeyFixHandoffs
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.TeamMachines
import io.orbitd.android.management.rememberNow
import io.orbitd.android.management.rememberResumed
import io.orbitd.android.navigation.*
import io.orbitd.android.projects.CoordinatorDraft
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.teams.NewSessionAudience
import io.orbitd.android.ui.dismissKeyboardOnTap
import io.orbitd.android.ui.rememberDismissKeyboard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.ui.OrbitDropdownMenu

@Composable
fun NewSessionComposer(
    app: OrbitApplication,
    handle: SessionHandle,
    route: OrbitRoute,
    data: DirectoryData,
    open: (OrbitRoute) -> Unit,
    land: (String, OrbitRoute) -> Unit = { _, next -> open(next) },
    replace: (OrbitRoute) -> Unit = open,
) {
    val l10n = LocalOrbitL10n.current
    val workspaceId = route.workspaceId
    if (workspaceId == null) {
        val runnerId = route.id ?: MachineSetup.firstOnlineRunnerId(data.effectiveRunnerRows, managedStatus = LocalManagedRunnerStatus.current,
            readerId = handle.account.userId) ?: return
        MachineDraftComposer(app, handle, route, runnerId, data, open, land)
        return
    }
    val coordinatorFor = route.coordinatorFor
    val target = remember(workspaceId, route.folderId, coordinatorFor) { DraftTarget(workspaceId, route.folderId, coordinatorFor = coordinatorFor) }
    val model = remember(handle, target) { app.composer(handle, target.key, target) }
    val managementApi = remember(handle) { ManagementApi(app.session, handle, app.processScope) }
    val read by model.state.collectAsState()
    val state = remember(read) { read.withOrbitModels() }
    // Start a new coordinator's draft (board coordinator-replace-model ⑦): it opens ready to send — the project referenced as a `#`
    // pick puts it, and an instruction to take over — unless something is typed already, so picking the model and Send is enough.
    var coordinatorTitle by remember(coordinatorFor) { mutableStateOf<String?>(null) }
    LaunchedEffect(handle, coordinatorFor) {
        val id = coordinatorFor ?: return@LaunchedEffect
        coordinatorTitle = try { ProjectApi(app.session, handle).document(id).text("title") }
            catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
    }
    LaunchedEffect(coordinatorTitle, state.loaded) {
        val id = coordinatorFor ?: return@LaunchedEffect
        val title = coordinatorTitle ?: return@LaunchedEffect
        if (!state.loaded || state.draft.text.isNotBlank()) return@LaunchedEffect
        val text = CoordinatorDraft.takeOverPrompt(title)
        model.edit(text, text.length, text.length, state.draft.refs + (title to PickedReference(ReferenceKind.PROJECT, id)))
    }
    // Fix with an agent (docs/mocks/provider-connect-fix-with-agent ④; iOS NewSessionView `adoptKeyFix`): the message a key's form
    // prepared fills an empty draft, once; over one already typed it waits above the composer, to be used or dismissed. Nothing is sent.
    val keyFix = KeyFixHandoffs.pending
    LaunchedEffect(keyFix, state.loaded) {
        val fix = keyFix ?: return@LaunchedEffect
        if (!state.loaded || state.draft.text.isNotBlank()) return@LaunchedEffect
        model.edit(fix.text, fix.text.length, fix.text.length, emptyMap())
        KeyFixHandoffs.pending = null
    }
    var detail by remember(target) { mutableStateOf<JsonObject?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    // Held outside the workspace's read: the engine list stays open across one.
    var choosingEngine by remember(target) { mutableStateOf(false) }
    // Where an engine or a credential that can't run here is fixed: the runner's page for that engine.
    val openRunner = { runner: String, engine: String -> open(OrbitRoute(Destination.RUNNER, runner, recordId = "engine:$engine")) }
    // The page does not wait for the directory's read (iOS). A read of the directory that lands after a reconnect reads the workspace
    // again behind it, in place.
    LaunchedEffect(handle, target, data.fresh, retry) {
        if (detail != null && !data.fresh) return@LaunchedEffect
        try { detail = ComposerApi(app.session, handle, target.key, target).detail(); error = null }
        catch (cancel: CancellationException) { throw cancel }
        catch (e: Exception) { if (detail == null) error = directoryError(e, l10n) }
    }
    LaunchedEffect(state.draft.createdSessionId, state.acknowledgementPending) {
        state.draft.createdSessionId?.takeUnless { state.acknowledgementPending }?.let { id ->
            state.createdSeed?.takeIf { ObjectId.same(it.id, id) }?.let { seed ->
                app.realtime.seedCreatedSession(handle, id, seed.detail)
                app.composer(handle, id).adoptCreatedSeed(seed)
            }
            // The draft's page becomes the session's, as on iOS (`openCreatedAgentSession`): Back leaves for the page under it.
            replace(OrbitRoute(Destination.SESSION, id, workspaceId = workspaceId, origin = route.origin))
            model.consumeCreated()
        }
    }
    // The workspace's machines (docs/workspace-machines-design.md §9.4): none leaves only Add a machine; two or more offer the pill.
    val machines = detail?.let(ComposerMachine::machines).orEmpty()
    val noMachine = detail?.let(ComposerMachine::hasNoMachine) == true
    val picked = ComposerMachine.override(state.draft.resumeConfig, machines)
    val config = detail?.let { JsonObject(it + state.draft.resumeConfig) }
    val placementKey = listOf(config?.text("engine") ?: config?.text("lastEngine"), config?.text("provider") ?: config?.text("lastProvider"), config?.text("model"))
    var preview by remember(target) { mutableStateOf<ComposerMachine.Preview?>(null) }
    // Auto's live pick and each machine's reason, read again when what the session would run on changes, and every minute.
    val hasSharedRunner = machines.any { it.runner?.teamShared == true } ||
        TeamMachines.isShared(detail?.get("runner") as? JsonObject)
    val previewsPlacement = machines.size > 1 || hasSharedRunner
    LaunchedEffect(handle, target, previewsPlacement, detail?.text("recommendedMachineId"), placementKey, l10n.language) {
        if (!previewsPlacement) { preview = null; return@LaunchedEffect }
        val api = ComposerApi(app.session, handle, target.key, target) { l10n }
        while (true) {
            preview = try { api.resolveMachine(workspaceId, placementKey[0], placementKey[1], placementKey[2]) }
                catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { preview }
            delay(60_000)
        }
    }
    val recommended = detail?.let { d ->
        if (preview?.refusal != null) null else ComposerMachine.recommended(d, preview?.machineId ?: d.text("recommendedMachineId"))
    }
    val composerRunnerId = picked?.runnerId ?: preview?.runnerId ?: recommended?.runnerId ?: machines.firstOrNull()?.runnerId ?: detail?.text("runnerId")
    val actualRunner = data.effectiveRunnerRows.firstOrNull { ObjectId.same(it.text("id"), composerRunnerId) }
    val workspaceRunner = if (machines.isNotEmpty()) (recommended ?: machines.first()).runner?.teamShared == true
        else TeamMachines.isShared(detail?.get("runner") as? JsonObject)
    val teamShared = picked?.let { it.runner?.teamShared ?: TeamMachines.isShared(actualRunner) }
        ?: preview?.teamShared ?: actualRunner?.let(TeamMachines::isShared) ?: workspaceRunner
    val canEnsure = (if (picked == null) preview?.canEnsureOwnMachine else null)
        ?: actualRunner?.flag("canEnsureOwnMachine") ?: false
    // Whether the first message here is offered Orbit's own models: asked again on return to the page, when the machine's engines or
    // sign-ins change, and every few seconds while the card shows the ways to connect a model.
    val resumed = rememberResumed()
    var connecting by remember(target) { mutableStateOf(false) }
    val signIns = state.catalog?.runner?.get("engines")
    LaunchedEffect(model, composerRunnerId, resumed, signIns, connecting && state.draft.held) {
        if (!state.draft.held) connecting = false
        if (composerRunnerId == null || !resumed) return@LaunchedEffect
        do { model.readOrbitOffer(composerRunnerId); delay(5_000) } while (connecting && state.draft.held)
    }
    val addMachine = { open(OrbitRoute(Destination.SETTINGS, "workspace", workspaceId, recordId = ADD_MACHINE_ANCHOR)) }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val composerHeight = if (maxHeight < 320.dp) maxHeight else maxHeight * 0.65f
        Column(Modifier.fillMaxSize()) {
            // The workspace's name is the bar's title (iOS `WorkspaceTitle`), so the page opens on the hero; its folder is the place
            // pill's to say.
            error?.let { Text(it); TextButton(onClick = { retry++ }) { Text(l10n.t(Sessions.composerRetryWorkspace)) } }
            // First the engine — the CLI this session runs on for good — then, in the composer's model menu, the credential it spends.
            // The engine is the hero, as iOS draws it: the vendor's mark, the engine's name as the one tappable identity, then the line
            // that says what to do and the model it starts on.
            // A first message waiting on the server takes the picker's place, top-aligned
            // (docs/mocks/composer-sending-bubble/03-new-session.html): Sending…, then Not sent with Retry / Put back.
            val waiting = state.draft.pending?.takeIf { bubbled(it.endpoint) }
            val dismissKeyboard = rememberDismissKeyboard()
            Box(Modifier.weight(1f).fillMaxWidth().dismissKeyboardOnTap(dismissKeyboard).padding(horizontal = if (waiting != null) 16.dp else 24.dp),
                contentAlignment = if (waiting != null) Alignment.TopEnd else Alignment.Center) {
                if (waiting != null) {
                    val ready = state.loaded && !state.sending && !state.busy
                    Column(Modifier.verticalScroll(rememberScrollState()).padding(top = 12.dp), horizontalAlignment = Alignment.End,
                        verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        io.orbitd.android.reader.PendingSendBubble(waiting.words, waiting.attachments, state.sending, state.notSentReason,
                            retry = if (ready) model::retrySend else null, putBack = if (ready) model::putBackUnsent else null,
                            open = { }, held = state.draft.held)
                        state.orbitStart?.takeIf { state.draft.held }?.let { offer ->
                            OrbitModelCard(offer, state.orbitStarting, state.orbitRefused, managementApi, state.catalog?.runner, handle.account.server,
                                start = model::startOnOrbit, signedIn = model::signedInForHeld, connecting = { connecting = it })
                        }
                    }
                } else if (noMachine) {
                    // Board `empty`: the workspace and its past conversations stay open; only starting a new one waits for a machine.
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.testTag("empty-machine-workspace")) {
                        Text(data.workspaces.firstOrNull { ObjectId.same(it.id, workspaceId) }?.name ?: detail?.text("name").orEmpty(),
                            style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(l10n.t(Sessions.consolePreviousAvailable), style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        TextButton(onClick = { open(OrbitRoute(Destination.WORKSPACE, workspaceId, workspaceId, origin = route.origin)) }) {
                            Text(l10n.t(Sessions.consoleAllConversations))
                        }
                    }
                } else detail?.let { workspace ->
                    val effective = JsonObject(workspace + state.draft.resumeConfig).let { state.orbitStart?.over(it) ?: it }
                    val engine = state.catalog?.engineOf(effective)
                        ?: ProviderEngines.sessionEngine(effective.text("engine") ?: effective.text("lastEngine"), effective.text("provider"), emptyList())
                    val engineName = ProviderEngines.cliName(engine)
                    val choosable = state.loaded && !state.busy && state.draft.pending == null && state.draft.createdSessionId == null
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        ProviderMark(AgentBrand.of(engine), engineName)
                        Spacer(Modifier.height(14.dp))
                        Row(Modifier.clickable(enabled = choosable, role = Role.Button) { choosingEngine = true; model.loadCatalog() }
                            .semantics(mergeDescendants = true) { contentDescription = l10n.t(Sessions.listEngineSwitch, mapOf("engine" to engineName)) }
                            .testTag("new-session-engine"), verticalAlignment = Alignment.CenterVertically) {
                            Text(engineName, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, maxLines = 1,
                                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            Spacer(Modifier.width(7.dp))
                            Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Spacer(Modifier.height(10.dp))
                        PlacePill(
                            workspaces = orderedWorkspaces(data.workspaces).filter { it.isOpenable || ObjectId.same(it.id, workspaceId) },
                            workspaceId = workspaceId,
                            workspaceName = data.workspaces.firstOrNull { ObjectId.same(it.id, workspaceId) }?.name ?: workspace.text("name").orEmpty(),
                            folders = data.folders.sortedBy { it.name.lowercase() },
                            folderId = route.folderId,
                            enabled = choosable,
                            // A workspace and a folder of it, or none: the draft that place keeps (`DraftTarget`), with what was typed there.
                            onPick = { id, folder -> replace(route.copy(workspaceId = id, folderId = folder)) },
                        )
                        if (machines.size > 1) {
                            Spacer(Modifier.height(4.dp))
                            MachinePill(machines, recommended, picked, preview, LocalManagedRunnerStatus.current, enabled = choosable) { machine ->
                                model.pickMachine(machine?.runnerId)
                            }
                        }
                        // A coordinator is seen by whoever sees its project.
                        if (coordinatorFor == null) NewSessionAudience(WorkVisibility.of(state.draft.resumeConfig.text("visibility")), choosable,
                            Modifier.padding(top = 14.dp), model::pickVisibility)
                    }
                    if (choosingEngine) EngineChoices(model, state, effective, handle.account.server, openRunner) { choosingEngine = false }
                }
            }
            val current = detail
            val fresh = current != null && current.flag("enabled") != false
            val session = current?.let { SessionState(target.key, snapshot = SessionSnapshot(it, emptyList(), emptyList(), emptyList(), emptyMap()), fresh = fresh, connection = ConnectionState.CONNECTED) }
            if (noMachine) {
                EmptyMachineComposer(addMachine)
            } else {
                coordinatorFor?.let { projectId ->
                    CoordinatorIntentBanner(coordinatorTitle) {
                        // The coordinator stays as it is: the draft goes, and so does the instruction it opened with.
                        model.edit("", 0, 0, emptyMap())
                        replace(OrbitRoute(Destination.PROJECT, projectId, origin = route.origin))
                    }
                }
                keyFix?.takeIf { state.loaded && state.draft.text.isNotBlank() }?.let { fix ->
                    KeyFixReadyBar(fix.label, use = {
                        model.edit(fix.text, fix.text.length, fix.text.length, emptyMap()); KeyFixHandoffs.pending = null
                    }, dismiss = { KeyFixHandoffs.pending = null })
                }
                // The managed runner asleep is no fault: sending wakes it, and the composer says so (the shared composer line).
                if (coordinatorFor == null && state.draft.pending == null) {
                    TeamMachinePrivateNotice(managementApi, teamShared, canEnsure,
                        WorkVisibility.of(state.draft.resumeConfig.text("visibility"))) {
                        app.realtime.refreshDirectory()
                        retry++
                    }
                }
                ManagedRunnerAsleepLine(composerRunnerId, LocalManagedRunnerStatus.current)
                // The page opens with the box focused and the keyboard up, as iOS's draft does (`focusesComposer`): asked for once the
                // draft is restored, since the box can't take the focus before (it is disabled until then).
                Box(Modifier.heightIn(max = composerHeight)) {
                    SessionComposer(app, handle, target.key, session, target, focusRequest = if (state.loaded) 1 else 0, openRunner = openRunner)
                }
            }
        }
    }
}

/** Which project's coordinator this draft's Send replaces (web `.composer-project-intent`), and ✕ to keep the current one. */
@Composable
private fun CoordinatorIntentBanner(project: String?, keep: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).clip(MaterialTheme.shapes.medium)
        .background(MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f))
        .border(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.3f), MaterialTheme.shapes.medium)
        .padding(start = 12.dp, top = 8.dp, bottom = 8.dp).testTag("coordinator-intent"),
        verticalAlignment = Alignment.CenterVertically) {
        Text(buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                append("◧ " + l10n.t(Sessions.consoleNewCoordinatorFor, mapOf("project" to (project ?: l10n.t(Sessions.consoleThisProject)))))
            }
            withStyle(SpanStyle(color = MaterialTheme.colorScheme.onSurfaceVariant)) { append(" — " + l10n.t(Sessions.consoleNewCoordinatorDetail)) }
        }, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        IconButton(onClick = keep, modifier = Modifier.testTag("coordinator-intent-keep")) {
            Icon(painterResource(R.drawable.ic_close), contentDescription = l10n.t(Sessions.consoleKeepCoordinator), Modifier.size(14.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** A key's fix message over a draft already typed (board provider-connect-fix-with-agent ④; iOS `keyFixStrip`): Use it puts it in the
 * box in place of the draft, Dismiss lets it go. */
@Composable
private fun KeyFixReadyBar(label: String, use: () -> Unit, dismiss: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).clip(MaterialTheme.shapes.medium)
        .background(MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f))
        .border(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.3f), MaterialTheme.shapes.medium)
        .padding(start = 12.dp).testTag("key-fix-ready"), verticalAlignment = Alignment.CenterVertically) {
        Text(KeyFix.ready(label, l10n), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = use, modifier = Modifier.testTag("key-fix-use")) { Text(KeyFix.useIt(l10n)) }
        Text("·", color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = dismiss, modifier = Modifier.testTag("key-fix-dismiss")) { Text(KeyFix.dismiss(l10n)) }
    }
}

/** Workspace settings' anchor that opens Machines with its Add a machine dialog up (web `?addMachine=1`). */
internal const val ADD_MACHINE_ANCHOR = "add-machine"

/**
 * Where the session runs, under the engine (docs/mocks/new-session-place, option A's pill, board 02 option D's menu; web's
 * `PlacePill`): one bordered pill, `[workspace] / [folder] ▾`, naming the folder only when one is picked — a folder is a sidebar
 * group, so none is the quiet default. Its menu lists the workspaces alone, this one first; a workspace with folders opens them in
 * place of the list (the board's phone drill-in, ③), under None and a way back, so a folder of any workspace is one pick.
 */
@Composable
private fun PlacePill(
    workspaces: List<DirectoryWorkspace>,
    workspaceId: String,
    workspaceName: String,
    /** Every workspace's folders. */
    folders: List<Folder>,
    folderId: String?,
    enabled: Boolean,
    onPick: (String, String?) -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    var open by remember { mutableStateOf(false) }
    // The workspace whose folders the menu shows in place of the workspaces; null is the workspaces.
    var level by remember { mutableStateOf<String?>(null) }
    val folder = folders.firstOrNull { ObjectId.same(it.workspaceId, workspaceId) && ObjectId.same(it.id, folderId) }
    val label = folder?.let { "$workspaceName / ${it.name}" } ?: workspaceName
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val close = { open = false; level = null }
    val pick = { id: String, f: String? ->
        close()
        if (!ObjectId.same(id, workspaceId) || !ObjectId.same(f, folder?.id)) onPick(id, f)
    }
    val foldersOf = { id: String -> folders.filter { ObjectId.same(it.workspaceId, id) } }
    Box {
        Row(
            Modifier.clip(CircleShape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape)
                .clickable(enabled = enabled, role = Role.Button) { open = true }
                .semantics(mergeDescendants = true) { contentDescription = l10n.t(Sessions.pickerPlaceRunsIn, mapOf("place" to label)) }
                .testTag("new-session-place")
                .heightIn(min = 32.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_terminal), null, Modifier.size(15.dp), tint = muted)
            Spacer(Modifier.width(6.dp))
            Text(workspaceName, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 140.dp))
            folder?.let {
                Text(" / ", style = MaterialTheme.typography.bodyMedium, color = muted.copy(alpha = 0.6f))
                Icon(painterResource(R.drawable.ic_folder), null, Modifier.size(15.dp), tint = muted)
                Spacer(Modifier.width(6.dp))
                Text(it.name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 120.dp))
            }
            Spacer(Modifier.width(6.dp))
            Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp), tint = muted)
        }
        OrbitDropdownMenu(open, onDismissRequest = close, modifier = Modifier.testTag("new-session-place-menu").widthIn(min = 240.dp)) {
            val shown = level?.let { id -> workspaces.firstOrNull { ObjectId.same(it.id, id) } }
            if (shown == null) {
                (listOfNotNull(workspaces.firstOrNull { ObjectId.same(it.id, workspaceId) }) +
                    workspaces.filterNot { ObjectId.same(it.id, workspaceId) }).forEach { w ->
                    val count = foldersOf(w.id).size
                    val here = ObjectId.same(w.id, workspaceId)
                    DropdownMenuItem(
                        text = { Text(w.name, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (here) FontWeight.SemiBold else null) },
                        onClick = { if (count > 0) level = w.id else pick(w.id, null) },
                        leadingIcon = { Icon(painterResource(R.drawable.ic_terminal), null, Modifier.size(18.dp), tint = muted) },
                        trailingIcon = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (here) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                                if (count > 0) {
                                    Text("$count", Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodySmall, color = muted)
                                    Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(16.dp), tint = muted)
                                }
                            }
                        },
                    )
                }
            } else {
                val here = ObjectId.same(shown.id, workspaceId)
                DropdownMenuItem(
                    text = { Text(l10n.t(Common.navWorkspaces), color = MaterialTheme.colorScheme.primary) },
                    onClick = { level = null },
                    leadingIcon = { Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(16.dp).rotate(180f),
                        tint = MaterialTheme.colorScheme.primary) },
                )
                PlaceHeading(l10n.t(Sessions.pickerPlaceFoldersIn, mapOf("workspace" to shown.name)))
                PlaceRow(l10n.t(Common.none), null, here && folder == null) { pick(shown.id, null) }
                foldersOf(shown.id).forEach { f -> PlaceRow(f.name, R.drawable.ic_folder, here && ObjectId.same(f.id, folder?.id)) { pick(shown.id, f.id) } }
            }
        }
    }
}

@Composable
private fun PlaceHeading(text: String) {
    Text(text.uppercase(), Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
        overflow = TextOverflow.Ellipsis)
}

/** A row of the place menu: its name, ticked when it is the draft's; None has no icon. */
@Composable
private fun PlaceRow(name: String, icon: Int?, on: Boolean, pick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (on) FontWeight.SemiBold else null) },
        onClick = pick,
        leadingIcon = icon?.let { { Icon(painterResource(it), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) } },
        trailingIcon = if (on) { { Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary) } } else null,
    )
}

/**
 * A machine with no workspace (owner 2026-11-16, docs/mocks/new-folder-in-home/workspace-card-with-name): its page is the setup card
 * alone, which makes the workspace with `POST /workspaces`, and then moves on to the new workspace's new session page. Opened as New
 * workspace on a machine that has one ([addsWorkspace]), the same card makes one more.
 */
@Composable
private fun MachineDraftComposer(
    app: OrbitApplication,
    handle: SessionHandle,
    route: OrbitRoute,
    runnerId: String,
    data: DirectoryData,
    open: (OrbitRoute) -> Unit,
    land: (String, OrbitRoute) -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val target = remember(runnerId) { DraftTarget(workspaceId = "", runnerId = runnerId) }
    val api = remember(handle, target) { ComposerApi(app.session, handle, target.key, target) }
    val managementApi = remember(handle) { ManagementApi(app.session, handle, app.processScope) }
    val scope = rememberCoroutineScope()
    val resumed = rememberResumed()
    val nowMs = rememberNow()

    var liveRunner by remember(runnerId) { mutableStateOf<JsonObject?>(null) }
    val directoryRunner = data.effectiveRunnerRows.firstOrNull { ObjectId.same(it.text("id"), runnerId) }
    val runner = liveRunner ?: directoryRunner
    var creating by remember(runnerId) { mutableStateOf(false) }
    var createError by remember(runnerId) { mutableStateOf<String?>(null) }

    LaunchedEffect(api, runnerId, resumed) {
        if (!resumed) return@LaunchedEffect
        runCatching { api.runner(runnerId) }.getOrNull()?.let { liveRunner = it }
        while (true) {
            // More often while it is still connecting: its first heartbeat opens the folder field.
            delay(MachineSetup.refreshMs(liveRunner))
            runCatching { api.runner(runnerId) }.getOrNull()?.let { liveRunner = it }
        }
    }

    val online = runner != null && !RunnerPage.isOffline(runner, nowMs)
    // Opened as New workspace on a machine that has one (docs/mocks/new-workspace-form/02-apple-entry): the page makes one more, so it
    // neither moves on to the first nor greets a new account.
    val addsWorkspace = route.addsWorkspace
    val existingWorkspace = data.workspaces.firstOrNull { it.usesRunner(runnerId) }
    val bare = data.ready && existingWorkspace == null && !addsWorkspace
    // A new account's first machine: the setup card greets it (docs/mocks/new-user-onboarding).
    val machineWelcome = rememberNewAccount(managementApi, bare) && bare
    val welcomeName = rememberAccountName(managementApi, machineWelcome)

    // The machine has a workspace (made here, or elsewhere meanwhile): on to its new session page.
    LaunchedEffect(existingWorkspace?.id, creating) {
        val ws = existingWorkspace ?: return@LaunchedEffect
        if (creating || addsWorkspace) return@LaunchedEffect
        land(ws.id, OrbitRoute(Destination.DRAFT, workspaceId = ws.id, origin = route.origin))
    }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
        if (runner != null) {
            MachineSetupCard(
                runner = runner,
                managedSetup = ManagedRunner.managedSetupState(runnerId, LocalManagedRunnerStatus.current),
                online = online,
                probeDir = { id, path, ask -> api.probeDir(id, path, ask) },
                onCreate = { folder, name, runnerIds ->
                    creating = true
                    createError = null
                    scope.launch {
                        try {
                            val made = api.createWorkspace(MachineSetup.createWorkspaceBody(name, runnerIds, folder))
                            val id = made.text("id") ?: error(l10n.t(Sessions.composerWorkspaceNoId))
                            app.realtime.refreshDirectory()
                            land(id, OrbitRoute(Destination.DRAFT, workspaceId = id, origin = route.origin))
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (e: Exception) {
                            createError = if (e is ApiError) e.messages.firstOrNull() ?: directoryError(e, l10n) else directoryError(e, l10n)
                        } finally {
                            creating = false
                        }
                    }
                },
                creating = creating,
                createError = createError,
                onOpenMachine = { open(OrbitRoute(Destination.RUNNER, runner.text("id") ?: runnerId)) },
                welcome = machineWelcome,
                welcomeName = welcomeName,
                github = remember(managementApi) { ManagementGithub(managementApi) },
                onOpenGithubSettings = { open(OrbitRoute(Destination.SETTINGS, "github")) },
                addsWorkspace = addsWorkspace,
                runners = data.effectiveRunnerRows,
                onConnectMachine = { open(OrbitRoute(Destination.RUNNER)) },
            )
        } else if (data.ready) {
            Text(l10n.t(Sessions.composerRunnerGone), color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            CircularProgressIndicator()
        }
    }
}
