package io.orbitd.android.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import io.orbitd.android.cards.conversationCard
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.withLink
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import kotlinx.coroutines.launch
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.ui.OrbitDropdownMenu
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import io.orbitd.android.management.Ink
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.TeamMachines
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject

/**
 * Create workspace, source first (docs/workspace-machines-design.md §9.1, board docs/mocks/workspace-machines `github` / `local` frames,
 * web `MachineSetupCard.tsx`): From GitHub and From a machine are peers. From a machine picks the machine, then an existing folder (its
 * full path, checked on the machine) or a new one (a name in the machine's home, checked as it is typed: a folder there is used, one
 * that isn't is made with the workspace), and stays on that machine. From GitHub picks a repository, cloned into the Repos Folder of
 * every machine ticked under Run on — shown only when there is a choice — and more can be attached later. The workspace's name follows
 * the folder's or the repository's until it is edited. Signing in a coding CLI is not asked here: sessions ask where they need it.
 *
 * Opened on a machine ([runner]) — its setup page, or Add workspace from its page — the card starts on that machine.
 */
@Composable
internal fun MachineSetupCard(
    runner: JsonObject,
    online: Boolean,
    /** Ask [runnerId] about a folder. */
    probeDir: suspend (runnerId: String, path: String, ask: Boolean) -> DirProbeRelay.Outcome,
    /** Make the workspace from this folder, under this name (trimmed), on these machines in priority order. */
    onCreate: (PickedFolder, String, List<String>) -> Unit,
    /** The workspace is being made: the fields and the button wait. */
    creating: Boolean,
    /** Why the last Create workspace was refused, said on the card until the next try. */
    createError: String?,
    onOpenMachine: () -> Unit,
    /** A new account's first machine (docs/mocks/new-user-onboarding): the card greets it. */
    welcome: Boolean = false,
    welcomeName: String? = null,
    /** The GitHub routes From GitHub asks; null offers no From GitHub. */
    github: GithubSource? = null,
    /** From GitHub's Change: Settings → GitHub. */
    onOpenGithubSettings: () -> Unit = {},
    managedSetup: String? = null,
    /** New workspace on a machine that has one (docs/mocks/new-workspace-form/02-apple-entry, owner A): the folder hint says a full path
     *  is taken too, and the card draws no head under the page's title bar, which names the machine (iOS's phone card). */
    addsWorkspace: Boolean = false,
    /** Every machine of the account, [runner] among them: From a machine's picker and From GitHub's Run on. */
    runners: List<JsonObject> = listOf(runner),
    /** From a machine's Connect a machine: the Machines page. */
    onConnectMachine: () -> Unit = {},
) {
    val l10n = LocalOrbitL10n.current
    val initialId = runner.text("id").orEmpty()
    val choices = remember(runners, runner) { if (runners.any { ObjectId.same(it.text("id"), initialId) }) runners else listOf(runner) + runners }
    val managedStatus = LocalManagedRunnerStatus.current

    // From GitHub: offered only where the deployment has a GitHub App. Read again each time the app comes back to the front, which is
    // where a sign-in in the browser ends; the last answer stands while it is read.
    var integration by remember(initialId, github) { mutableStateOf<GithubIntegration?>(null) }
    val resumes = rememberResumes()
    LaunchedEffect(initialId, github, resumes) {
        val source = github ?: return@LaunchedEffect
        integration = try { source.integration() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { integration }
    }
    val offered = integration?.takeIf { it.available }
    // Kept across the page being made again, which is where a sign-in in the browser comes back to: the card opens on the picker. Unset,
    // a new account starts on GitHub and any other on its machine (web).
    var githubOpen by rememberSaveable(initialId) { mutableStateOf<Boolean?>(null) }
    var repository by remember(initialId) { mutableStateOf<PickedFolder?>(null) }
    val fromGithub = offered != null && (githubOpen ?: welcome)

    // From a machine's machine, and From GitHub's ticked machines in the order ticked (the first is the workspace's priority one).
    var localId by rememberSaveable(initialId) { mutableStateOf(initialId) }
    var tickedIds by rememberSaveable(initialId) { mutableStateOf(listOf(initialId)) }
    val runOn = if (choices.size == 1) listOfNotNull(choices[0].text("id")) else tickedIds.filter { id -> choices.any { ObjectId.same(it.text("id"), id) } }
    // The page's own row for its machine: it is read again every 2 s while the machine connects, the directory's list is not.
    val current = choices.firstOrNull { ObjectId.same(it.text("id"), if (fromGithub) runOn.firstOrNull() else localId) }
        ?.takeUnless { ObjectId.same(it.text("id"), initialId) } ?: runner
    val runnerId = current.text("id") ?: initialId
    val isInitial = ObjectId.same(runnerId, initialId)
    val machine = RunnerPage.displayName(current, l10n = l10n)
    val setup = if (isInitial) managedSetup else ManagedRunner.managedSetupState(runnerId, managedStatus)
    val nowMs = System.currentTimeMillis()
    val offline = !(if (isInitial) online else !RunnerPage.isOffline(current, nowMs))

    var existingFolder by remember(runnerId) { mutableStateOf(false) }
    val usable = MachineSetup.answersDirProbe(current) && (existingFolder || MachineSetup.makesNewFolders(current))
    val disabled = setup == null && (offline || !usable)
    val root = MachineSetup.setupFolderRoot(current, setup != null)

    var typed by remember(runnerId) { mutableStateOf("") }
    // The answer, with the path it is about: an answer about a name since changed says nothing.
    var answer by remember(runnerId) { mutableStateOf<Pair<String, DirProbeRelay.Outcome>?>(null) }
    // Check again.
    var attempt by remember(runnerId) { mutableIntStateOf(0) }
    // The workspace's name once edited: from then on what was typed, empty included.
    var editedName by remember(runnerId) { mutableStateOf<String?>(null) }

    val folder = typed.trim()
    // An existing folder is its full path; a new one, a name. A full path typed as a new folder's name is still taken as one.
    val fullPath = existingFolder || MachineSetup.isFolderPath(folder)
    val notAPath = existingFolder && !MachineSetup.isFolderPath(folder)
    // A full path is asked about as typed; a name where it would go, as it is typed: a folder, or a file, may be there already
    // (docs/mocks/new-workspace-form, decision 2 A).
    val query = if (fromGithub || notAPath) null else MachineSetup.folderQuestion(folder, root, canAsk = setup == null && !disabled)
    LaunchedEffect(runnerId, query, attempt) {
        if (query == null) return@LaunchedEffect
        delay(300)
        val outcome = try {
            probeDir(runnerId, query, true)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (e: Exception) {
            DirProbeRelay.Outcome.Answered(DirProbe(path = query, exists = false, isDir = false, isGit = false, isHome = false, error = e.message ?: "Request failed"))
        }
        answer = query to outcome
    }
    val outcome = answer?.takeIf { query != null && it.first == query }?.second
    val found = (outcome as? DirProbeRelay.Outcome.Answered)?.probe
    // A managed runner that isn't up takes a name unchecked, but a full path only once it is checked.
    val typedPick = if (notAPath) null else MachineSetup.typedPick(folder, found, root, machine, setup)

    val candidate = if (fromGithub) repository else typedPick
    // Not the folder field's lock: a machine too old to make folders may clone, and the picker says when it can't.
    val locked = if (fromGithub) offline && setup == null else disabled

    val followed = if (fromGithub) (repository as? PickedFolder.Github)?.pick?.name.orEmpty() else MachineSetup.followedName(folder)
    val shownName = MachineSetup.shownName(editedName, followed)
    val (nameLine, nameBad) = MachineSetup.nameLine(editedName, l10n)
    val canCreate = MachineSetup.canCreate(candidate, shownName, usable = !locked, creating = creating) && runOn.isNotEmpty()
    val create = { if (canCreate && candidate != null) onCreate(candidate, shownName.trim(), if (fromGithub) runOn else listOf(runnerId)) }

    val notice = when {
        setup != null -> if (fromGithub && setup == "preparing") null else ManagedRunner.Setup.notice(setup, l10n)
        // Never heard from is a machine still coming up, not one gone away, nor one too old to check folders.
        offline -> if (MachineSetup.isConnecting(current)) MachineSetupCopy.setupConnectingCreate(machine, l10n) else MachineSetupCopy.setupOfflineCreate(machine, l10n)
        !fromGithub && !usable -> if (MachineSetup.updatesItself(current)) MachineSetupCopy.setupUpdatingCreate(machine, l10n)
            else MachineSetupCopy.setupNeedsUpdate(machine, l10n)
        else -> null
    }

    Surface(
        modifier = Modifier.conversationCard().testTag("machine-setup-card"),
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 1.dp,
        shadowElevation = 2.dp,
        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp)) {
            if (welcome) WelcomeHead(welcomeName)
            else if (!addsWorkspace) Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(l10n.t(Settings.machineSetupCreate), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(l10n.t(Projects.machineSetupChooseStart), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }

            if (offered != null) {
                ChoicePair(
                    label = l10n.t(Projects.machineSetupSource),
                    first = Choice(MachineSetupCopy.fromGithub(l10n = l10n), R.drawable.ic_github, "setup-source-github"),
                    second = Choice(l10n.t(Projects.machineSetupFromMachine), R.drawable.ic_runner, "setup-source-machine"),
                    firstOn = fromGithub,
                    enabled = !creating,
                    modifier = Modifier.padding(top = 12.dp),
                ) { github ->
                    githubOpen = github
                    if (!github) repository = null
                }
            }
            Text(if (fromGithub) l10n.t(Projects.machineSetupGithubSub) else l10n.t(Projects.machineSetupLocalSub),
                Modifier.padding(top = 8.dp).testTag("setup-source-help"), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)

            if (!fromGithub) MachinePicker(choices, current, managedStatus, nowMs, enabled = !creating, onConnect = onConnectMachine) { localId = it }

            if (notice != null || (fromGithub && setup == "preparing")) {
                Column(
                    Modifier
                        .padding(top = 10.dp)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(Ink.amber.copy(alpha = 0.12f))
                        .padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (notice == null) {
                        Text(l10n.t(Projects.machineSetupCloudReady), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = Ink.amber)
                        Text(l10n.t(Projects.machineSetupCloudReadySub), style = MaterialTheme.typography.bodySmall, color = Ink.amber)
                    } else Text(notice, style = MaterialTheme.typography.bodySmall, color = Ink.amber)
                    if (!fromGithub && setup == null && !offline && !usable && !MachineSetup.updatesItself(current)) {
                        Text(
                            MachineSetupCopy.openMachine(l10n = l10n),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.clickable(role = Role.Button, onClick = onOpenMachine),
                        )
                    }
                }
            }

            HorizontalDivider(Modifier.padding(top = 12.dp))

            if (fromGithub && offered != null && github != null) {
                GithubFolderStep(
                    runner = current,
                    integration = offered,
                    github = github,
                    disabled = locked || creating,
                    createError = createError,
                    repository = repository,
                    probeDir = { path, ask -> probeDir(runnerId, path, ask) },
                    onCandidate = { repository = it },
                    onEnter = create,
                    onOpenSettings = onOpenGithubSettings,
                )
            } else Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                ChoicePair(
                    label = l10n.t(Settings.machineSetupFolder),
                    first = Choice(l10n.t(Projects.machineSetupExistingFolder), null, "setup-folder-existing"),
                    second = Choice(l10n.t(Sessions.folderDialogNew), null, "setup-folder-new"),
                    firstOn = fullPath,
                    enabled = !creating,
                    modifier = Modifier.padding(bottom = 6.dp),
                ) { existing ->
                    existingFolder = existing
                    typed = ""
                }
                Text(if (fullPath) MachineSetupCopy.folder(l10n = l10n) else l10n.t(Sessions.folderDialogName), fontWeight = FontWeight.SemiBold)
                OutlinedTextField(
                    value = typed,
                    onValueChange = { typed = it },
                    // The folder it goes in is fixed; on a phone a long one is cut from its start, so the field keeps room to type in.
                    prefix = if (fullPath) null else ({
                        Text(
                            MachineSetup.newFolderPath(root, ""),
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.StartEllipsis,
                            modifier = Modifier.widthIn(max = 160.dp),
                        )
                    }),
                    placeholder = { Text(if (existingFolder) "/path/to/folder" else MachineSetupCopy.newFolderName(l10n = l10n)) },
                    singleLine = true,
                    enabled = !disabled && !creating,
                    isError = notAPath && folder.isNotEmpty() || folder.isNotEmpty() && !fullPath && !MachineSetup.isValidNewFolder(folder),
                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                        imeAction = ImeAction.Done,
                    ),
                    keyboardActions = KeyboardActions(onDone = { create() }),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = MachineSetupCopy.folder(l10n = l10n) }
                        .testTag("setup-new-folder-name"),
                )
                when {
                    createError == null && notAPath && folder.isEmpty() -> MetaText(l10n.t(Projects.machineSetupFullPath))
                    createError == null && notAPath -> VerdictText(l10n.t(Projects.machineSetupFullPath), FolderVerdict.Tone.BAD)
                    else -> when (val line = MachineSetup.folderLine(folder, createError, found, unanswered = outcome != null && found == null, machine,
                        setup, pathHintRoot = root.takeIf { addsWorkspace }, l10n = l10n)) {
                        is MachineSetup.FolderLine.Meta -> MetaText(line.text)
                        is MachineSetup.FolderLine.Verdict -> VerdictText(line.text, line.tone)
                        MachineSetup.FolderLine.NoAnswer -> NoAnswerRow(machine) { attempt++ }
                        MachineSetup.FolderLine.Checking -> CheckingText(machine)
                    }
                }
            }

            Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(l10n.t(Settings.machineSetupCreatedRenameLabel), fontWeight = FontWeight.SemiBold)
                OutlinedTextField(
                    value = shownName,
                    onValueChange = { editedName = it },
                    placeholder = { Text(followed.ifEmpty { MachineSetupCopy.namePlaceholder(l10n = l10n) }) },
                    singleLine = true,
                    enabled = !locked && !creating,
                    isError = nameBad,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { create() }),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = MachineSetupCopy.name(l10n = l10n) }
                        .testTag("setup-workspace-name"),
                )
                if (nameBad) VerdictText(nameLine, FolderVerdict.Tone.BAD) else MetaText(nameLine)
            }

            if (fromGithub && choices.size > 1) RunOn(RunnerPage.managedRunnerFirst(choices), runOn, enabled = !creating) { tickedIds = it }

            Button(
                onClick = create,
                enabled = canCreate,
                shape = CircleShape,
                modifier = Modifier.padding(top = 12.dp).testTag("setup-create"),
            ) {
                if (creating) {
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = LocalContentColor.current)
                    Spacer(Modifier.width(8.dp))
                }
                Text(MachineSetupCopy.create(l10n = l10n))
            }
        }
    }
}

/** One side of a [ChoicePair]: its words, its mark (none for a folder's kind), and its test tag. */
private data class Choice(val text: String, val icon: Int?, val tag: String)

/** Two peers, one on (board `github` / `local` frames' source pair, and the folder kind under From a machine). */
@Composable
private fun ChoicePair(label: String, first: Choice, second: Choice, firstOn: Boolean, enabled: Boolean, modifier: Modifier = Modifier,
                       onPick: (Boolean) -> Unit) {
    Row(modifier.fillMaxWidth().selectableGroup().semantics { contentDescription = label }, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf(first to true, second to false).forEach { (choice, isFirst) ->
            val on = firstOn == isFirst
            val shape = RoundedCornerShape(10.dp)
            Row(
                Modifier
                    .weight(1f)
                    .clip(shape)
                    .border(if (on) 1.5.dp else 1.dp, if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, shape)
                    .background(if (on) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else Color.Transparent)
                    .alpha(if (enabled) 1f else 0.6f)
                    .selectable(selected = on, enabled = enabled, role = Role.Tab) { if (!on) onPick(isFirst) }
                    .padding(horizontal = 10.dp, vertical = 10.dp)
                    .testTag(choice.tag),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
            ) {
                choice.icon?.let { Icon(painterResource(it), null, Modifier.size(16.dp), tint = if (on) MaterialTheme.colorScheme.primary else LocalContentColor.current) }
                Text(choice.text, style = MaterialTheme.typography.bodyMedium, fontWeight = if (on) FontWeight.SemiBold else null, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** From a machine's Machine (board `local` frame): every machine of the account with how it stands, and Connect a machine. */
@Composable
private fun MachinePicker(choices: List<JsonObject>, current: JsonObject, managed: ManagedRunner.Status?, nowMs: Long, enabled: Boolean,
                          onConnect: () -> Unit, onPick: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val manages = LocalAccounts.current.manages
    var open by remember { mutableStateOf(false) }
    fun line(r: JsonObject) = "${RunnerPage.displayName(r, l10n = l10n)} · ${ManagedRunner.row(r.text("id"), managed, l10n)?.label
        ?: if (RunnerPage.isOffline(r, nowMs)) l10n.t(Settings.runnerOffline) else l10n.t(Settings.runnerOnline)}" +
        TeamMachines.listLine(r, l10n)?.let { " · $it" }.orEmpty()
    Column(Modifier.fillMaxWidth().padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(l10n.t(Settings.secretsColMachine), fontWeight = FontWeight.SemiBold)
        Box {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
                    .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp))
                    .clickable(enabled = enabled, role = Role.DropdownList) { open = true }
                    .padding(horizontal = 12.dp, vertical = 12.dp)
                    .testTag("setup-machine-picker"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(line(current), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            OrbitDropdownMenu(open, onDismissRequest = { open = false }) {
                choices.forEach { r ->
                    DropdownMenuItem(text = { Text(line(r), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        trailingIcon = if (ObjectId.same(r.text("id"), current.text("id"))) { { Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp)) } } else null,
                        onClick = { open = false; r.text("id")?.let(onPick) })
                }
                if (manages) DropdownMenuItem(text = { Text("${l10n.t(Projects.machineSetupConnect)}…", color = MaterialTheme.colorScheme.primary) },
                    onClick = { open = false; onConnect() })
            }
        }
    }
}

/** From GitHub's Run on (board `github` frame): the machines the clone goes to, Orbit Cloud listed first, ticked in priority order, only when there is a choice. */
@Composable
private fun RunOn(choices: List<JsonObject>, ticked: List<String>, enabled: Boolean, onChange: (List<String>) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(top = 12.dp).testTag("setup-run-on"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(l10n.t(Projects.machineSetupRunOn), fontWeight = FontWeight.SemiBold)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            choices.forEach { r ->
                val id = r.text("id") ?: return@forEach
                val on = ticked.any { ObjectId.same(it, id) }
                Row(
                    Modifier.toggleable(on, enabled = enabled, role = Role.Checkbox) { now ->
                        onChange(if (now) ticked + id else ticked.filterNot { ObjectId.same(it, id) })
                    }.padding(vertical = 4.dp).testTag("setup-run-on:$id"),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(checked = on, onCheckedChange = null, enabled = enabled)
                    Spacer(Modifier.width(6.dp))
                    Text(listOfNotNull(RunnerPage.displayName(r, l10n = l10n), TeamMachines.listLine(r, l10n)).joinToString(" · "), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        MetaText(l10n.t(Projects.machineSetupAddMore))
    }
}

/** The folder field on From GitHub (P3's picker): the repository and the folder it is cloned into, where it goes once one is found. The
 *  card's Create workspace sends it. */
@Composable
private fun GithubFolderStep(
    runner: JsonObject,
    integration: GithubIntegration,
    github: GithubSource,
    disabled: Boolean,
    createError: String?,
    repository: PickedFolder?,
    probeDir: suspend (path: String, ask: Boolean) -> DirProbeRelay.Outcome,
    onCandidate: (PickedFolder?) -> Unit,
    onEnter: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(MachineSetupCopy.folder(l10n = l10n), fontWeight = FontWeight.SemiBold)
        GithubFolderOption(
            runner = runner,
            integration = integration,
            github = github,
            disabled = disabled,
            probeDir = probeDir,
            onCandidate = onCandidate,
            onEnter = onEnter,
            onOpenSettings = onOpenSettings,
        )
        val clone = (repository as? PickedFolder.Github)?.pick
        when {
            createError != null -> VerdictText(MachineSetupCopy.setupCreateFailed(createError, l10n), FolderVerdict.Tone.BAD)
            clone != null -> Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    MachineSetupCopy.setupGithubDonePath(clone.repository, MachineSetup.homeShortPath(clone.path), l10n),
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                )
                MetaText(MachineSetupCopy.githubDone(l10n = l10n))
            }
        }
    }
}

@Composable
internal fun SetupStepRow(number: Int, done: Boolean, content: @Composable ColumnScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 9.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (done) {
            Box(
                Modifier.size(22.dp).clip(CircleShape).background(Ink.green),
                contentAlignment = Alignment.Center,
            ) {
                Text("✓", color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
            }
        } else {
            Box(
                Modifier
                    .size(22.dp)
                    .border(1.dp, MaterialTheme.colorScheme.outline, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    number.toString(),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp), content = content)
    }
}

@Composable
internal fun MetaText(text: String) {
    Text(text, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun CheckingText(machine: String) = MetaText(MachineSetupCopy.setupChecking(machine, LocalOrbitL10n.current))

/** A check the machine gave no answer to, and the way to ask it again. */
@Composable
internal fun NoAnswerRow(machine: String, onAgain: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        VerdictText(MachineSetupCopy.setupNoAnswer(machine, l10n), FolderVerdict.Tone.BAD)
        Text(
            MachineSetupCopy.checkAgain(l10n = l10n),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.clickable(role = Role.Button, onClick = onAgain),
        )
    }
}

@Composable
internal fun VerdictText(text: String, tone: FolderVerdict.Tone) {
    val color = when (tone) {
        FolderVerdict.Tone.OK -> Ink.green
        FolderVerdict.Tone.WARN -> Ink.amber
        FolderVerdict.Tone.BAD -> Ink.red
    }
    Text(text, style = MaterialTheme.typography.labelSmall, color = color)
}

/**
 * The first line of a conversation that made its workspace (rule 8): what was made, where, and Rename · Settings. A workspace cloned
 * from GitHub draws the same line while its clone has not finished ([clone], what [WorkspaceClone.now] makes of the detail and the
 * stream), and once it has, the repository it came from.
 */
@Composable
internal fun CreatedWorkspaceLineView(
    line: CreatedWorkspaceLine,
    settingsEnabled: Boolean,
    onRename: (String) -> Unit,
    onOpenSettings: () -> Unit,
    clone: CloneHeard? = null,
    github: GithubSource? = null,
    /** Retry: `POST /workspaces/:id/clone/retry`, then PENDING heard here and the session read again. Throws what refused it. */
    onRetry: suspend () -> Unit = {},
) {
    val l10n = LocalOrbitL10n.current
    val repository = line.repository?.takeIf { clone != null }
    if (clone != null && repository != null && line.live && clone.state != CloneState.READY) {
        CloneStatusLine(line, repository, clone, settingsEnabled, onOpenSettings, github, onRetry)
        return
    }
    var renaming by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    val uri = LocalUriHandler.current
    val linkColor = MaterialTheme.colorScheme.primary

    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .testTag("created-workspace"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(
            buildAnnotatedString {
                append("${MachineSetupCopy.createdWorkspace(l10n = l10n)} ")
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)) {
                    append(line.name)
                }
                append(" ${MachineSetupCopy.createdOn(l10n = l10n)} ${line.machine}")
                if (!line.path.isNullOrEmpty()) {
                    append(" · ${line.path}")
                }
                if (repository != null) {
                    append(" · ")
                    val url = "https://github.com/$repository"
                    withLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = linkColor))) { uri.openUri(url) }) {
                        append(repository)
                    }
                }
            },
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        if (renaming) {
            Row(
                Modifier.padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    label = { Text(MachineSetupCopy.createdRenameLabel(l10n = l10n)) },
                    singleLine = true,
                    modifier = Modifier.widthIn(min = 160.dp, max = 240.dp).testTag("created-workspace-rename-input"),
                )
                TextButton(onClick = {
                    val next = draft.trim()
                    renaming = false
                    if (next.isNotEmpty() && next != line.name) onRename(next)
                }) { Text(l10n.t(Common.save)) }
                TextButton(onClick = { renaming = false }) { Text(l10n.t(Common.cancel)) }
            }
        } else if (line.live) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    MachineSetupCopy.createdRename(l10n = l10n),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.clickable(role = Role.Button) {
                        draft = line.name
                        renaming = true
                    },
                )
                Text("·", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    MachineSetupCopy.createdSettings(l10n = l10n),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier
                        .alpha(if (settingsEnabled) 1f else 0.38f)
                        .clickable(enabled = settingsEnabled, role = Role.Button, onClick = onOpenSettings),
                )
            }
        }
    }
}

/**
 * The same first line while a GitHub workspace's clone has not finished (board 01, P5; web `CloneStatusLine`): Cloning with git's
 * percentage, or why it failed with the way out — Retry always, and before it what the reason asks for: the App installed again, GitHub
 * connected again, or the workspace's settings.
 */
@Composable
private fun CloneStatusLine(
    line: CreatedWorkspaceLine,
    repository: String,
    clone: CloneHeard,
    settingsEnabled: Boolean,
    onOpenSettings: () -> Unit,
    github: GithubSource?,
    onRetry: suspend () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val failure = if (clone.state == CloneState.FAILED) WorkspaceClone.failureOf(line.cloneError) else null
    var retrying by remember { mutableStateOf(false) }
    // Where to install the App again: only asked for when the App is what is missing.
    var installUrl by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(failure == CloneFailure.APP_REMOVED, github) {
        if (failure != CloneFailure.APP_REMOVED || github == null) return@LaunchedEffect
        installUrl = try { github.integration().installUrl } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
    }
    fun retry() {
        retrying = true
        scope.launch {
            try {
                onRetry()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (e: Exception) {
                OrbitToasts.show(MachineSetupCopy.cloneRetryFailed(l10n = l10n), detail = githubWhy(e, l10n), tone = ToastTone.ERROR)
            } finally {
                retrying = false
            }
        }
    }
    fun reconnect() {
        val source = github ?: return
        scope.launch {
            try {
                uri.openUri(source.start())
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (e: Exception) {
                OrbitToasts.show(MachineSetupCopy.setupGithubConnectFailed(githubWhy(e, l10n), l10n), tone = ToastTone.ERROR)
            }
        }
    }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    @Composable
    fun sep() = Text("·", style = MaterialTheme.typography.labelSmall, color = muted)

    FlowRow(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .testTag("created-workspace-clone")
            .semantics { stateDescription = failure?.name ?: clone.state.wire },
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(4.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        if (failure != null) {
            val reason = when (failure) {
                CloneFailure.APP_REMOVED -> MachineSetupCopy.cloneAppRemoved(repository, l10n)
                CloneFailure.SIGN_IN_EXPIRED -> MachineSetupCopy.cloneSignInExpired(l10n = l10n)
                else -> MachineSetupCopy.cloneCouldNot(repository, WorkspaceClone.reason(line.cloneError), l10n)
            }
            Text(
                buildAnnotatedString {
                    append("⚠ ")
                    append(reason)
                },
                style = MaterialTheme.typography.labelSmall,
                color = Ink.red,
                textAlign = TextAlign.Center,
                modifier = Modifier.testTag("created-workspace-clone-reason"),
            )
            when (failure) {
                CloneFailure.APP_REMOVED -> installUrl?.let { url ->
                    ChangeLink("${MachineSetupCopy.cloneInstallOnGithub(l10n = l10n)} ↗", enabled = true, tag = "clone-install") { uri.openUri(url) }
                    sep()
                }
                CloneFailure.SIGN_IN_EXPIRED -> {
                    ChangeLink(MachineSetupCopy.cloneReconnect(l10n = l10n), enabled = github != null, tag = "clone-reconnect", onClick = ::reconnect)
                    sep()
                }
                else -> Unit
            }
            ChangeLink(MachineSetupCopy.cloneRetry(l10n = l10n), enabled = !retrying, tag = "clone-retry", onClick = ::retry)
            if (failure != CloneFailure.APP_REMOVED && failure != CloneFailure.SIGN_IN_EXPIRED) {
                sep()
                ChangeLink(MachineSetupCopy.createdSettings(l10n = l10n), enabled = settingsEnabled, tag = "clone-settings", onClick = onOpenSettings)
            }
        } else {
            CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp)
            Text(
                buildAnnotatedString {
                    append(if (clone.state == CloneState.CLONING) MachineSetupCopy.cloneCloning(l10n = l10n) else MachineSetupCopy.cloneWaiting(l10n = l10n))
                    append(" ")
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)) { append(repository) }
                    append(" ${MachineSetupCopy.createdOn(l10n = l10n)} ")
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)) { append(line.machine) }
                },
                style = MaterialTheme.typography.labelSmall,
                color = muted,
            )
            clone.progress?.let { progress ->
                LinearProgressIndicator(
                    progress = { progress / 100f },
                    modifier = Modifier
                        .width(72.dp)
                        .height(4.dp)
                        .semantics { contentDescription = "${MachineSetupCopy.cloneCloning(l10n = l10n)} $repository" }
                        .testTag("created-workspace-clone-bar"),
                    drawStopIndicator = {},
                    gapSize = 0.dp,
                )
                Text("$progress%", style = MaterialTheme.typography.labelSmall, color = muted)
            }
        }
    }
}
