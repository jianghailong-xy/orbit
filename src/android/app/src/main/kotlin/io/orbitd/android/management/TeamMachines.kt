package io.orbitd.android.management

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** Whose a team's Cloud Machine is, and whose the sign-ins on a team's runner are (docs/team-design.md §6.1 and §6.2,
 * docs/mocks/team-accounts, boards 11 and 12). Nothing of it in a personal account. */
internal object TeamMachines {
    const val SECTION = "Assigned to"
    const val ASSIGN = "Assign…"
    const val ASSIGN_CONFIRM = "Assign"
    const val NOBODY = "Nobody"
    const val HAS_IT = "Has it now"
    fun assignTitle(machine: String) = "Assign $machine"

    /** A team's Cloud Machine: the server says whose it is, somebody's or nobody's (`assignedTo` null). It is absent from every other
     * runner, and in a personal account. */
    fun isCloudMachine(runner: JsonObject) = "assignedTo" in runner || isShared(runner)
    fun isShared(runner: JsonObject?) = runner?.bool("teamShared") == true
    fun canSetUp(accounts: AccountsState, runner: JsonObject?) =
        accounts.role >= AccountRole.MEMBER && runner?.bool("canEnsureOwnMachine") == true

    fun addKeyUrl(server: String, teamSlug: String) =
        "${server.trimEnd('/')}/a/${android.net.Uri.encode(teamSlug)}/settings/providers/new"

    /** The member it is assigned to, or null for nobody. */
    fun holder(runner: JsonObject): JsonObject? = runner.obj("assignedTo")

    /** A Cloud Machine assigned to somebody other than [readerId]. */
    fun isAnothers(runner: JsonObject, readerId: String?) = holder(runner) != null && notTheReaders(runner, readerId)

    /** A team's Cloud Machine that is not assigned to [readerId], nobody's included. */
    fun notTheReaders(runner: JsonObject, readerId: String?) =
        isCloudMachine(runner) && !ObjectId.same(holder(runner)?.text("id"), readerId)

    const val NOT_SIGNED_IN = "You're not signed in here"
    const val NOT_SIGNED_IN_DETAIL = "Your sessions can't run on a subscription here until you sign in."

    /** What a list of machines says of whose it is; null for a machine that is not a team's Cloud Machine. */
    fun listLine(runner: JsonObject, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = when {
        isShared(runner) -> l10n.t(Settings.sharedByTeam)
        !isCloudMachine(runner) -> null
        else -> holder(runner)?.let { "Assigned to ${it.text("name")}" } ?: "Assigned to nobody yet"
    }

    fun holderTitle(runner: JsonObject) = holder(runner)?.text("name") ?: "Nobody yet"

    fun holderLine(runner: JsonObject, readerId: String?): String {
        val holder = holder(runner) ?: return "An admin can assign it to a member."
        return if (ObjectId.same(holder.text("id"), readerId)) "Your Cloud Machine. Your sessions start here." else "Their sessions start here."
    }

    /** What assigning it from [former] to [next] changes and leaves as it is; null is nobody. */
    fun effects(next: String?, former: String?) = listOf(
        if (next != null) "$next's next sessions start on this machine." else "No member's sessions start on this machine by default.",
        "What runs here now goes on.",
        "The disk stays as it is.",
        if (former != null) "$former's sign-ins stay theirs." else "Members' sign-ins stay theirs.",
        "The machine's browser is cleared.",
    )

    /** Why this member gets no Cloud Machine made for them, in the server's words, once every seat of the team has its own. */
    fun seatsTaken(accounts: AccountsState, status: ManagedRunner.Status?): String? =
        status?.reasonMessage?.takeIf { status.reasonCode == "MANAGED_RUNNER_SEATS_TAKEN" && accounts.role >= AccountRole.MEMBER && it.isNotEmpty() }

    const val SIGN_INS_NOTE = "Your sign-ins here are used only for sessions you ask for."
    const val MEMBER_SIGN_INS = "Members' sign-ins"
    const val NO_SIGN_INS = "No member has signed in here yet."
    const val SIGN_INS_FOOTER = "Only the member who signed in can change a sign-in."
    /** Under the question before a member's own sign-in is removed or signed out. */
    fun removeDetail(machine: String) = "Its sign-in is deleted from $machine. Your sessions that need it wait until you sign in again."

    fun signInTitle(login: JsonObject) = login.obj("member")?.text("name") ?: "Somebody who left the team"
    fun signInLine(login: JsonObject, zone: ZoneId = ZoneId.systemDefault()) = listOfNotNull(
        RunnerPage.engineName(login.text("engine")),
        runCatching { Instant.parse(login.text("signedInAt")).atZone(zone).format(DAY) }.getOrNull()?.let { "Since $it" },
        "Still to be signed out".takeIf { login.obj("member") == null },
    ).joinToString(" · ")
    private val DAY = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.ENGLISH)
}

/** Whose a team's Cloud Machine is, on its page, and for the team's owners and admins the way to assign it: [assign] gives it to a
 * member, or with null to nobody, and answers why it did not go through. Nothing on any other machine. */
@Composable
internal fun MachineAssigneeSection(runner: JsonObject, machine: String, assign: suspend (String?) -> String?) {
    if (!TeamMachines.isCloudMachine(runner)) return
    val accounts = LocalAccounts.current
    val l10n = LocalOrbitL10n.current
    if (TeamMachines.isShared(runner)) {
        FormSection(l10n.t(Settings.teamMachineSharedBy), footer = runner.str("sharedNotice")) {
            Column(Modifier.fillMaxWidth().padding(vertical = 10.dp).testTag("team-machine-shared-by")) {
                Text(accounts.team?.name.orEmpty())
                Text(l10n.t(Settings.teamMachineStartsHere), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
        }
        return
    }
    var assigning by remember { mutableStateOf(false) }
    FormSection(TeamMachines.SECTION) {
        Column(Modifier.fillMaxWidth().padding(vertical = 10.dp).testTag("machine-assignee"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(TeamMachines.holderTitle(runner))
            Text(TeamMachines.holderLine(runner, accounts.user?.id), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
        if (accounts.manages) {
            HorizontalDivider()
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { assigning = true }.padding(vertical = 10.dp).testTag("machine-assign")) {
                Text(TeamMachines.ASSIGN, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
    if (assigning) AssignMachineSheet(runner, machine, accounts.members?.members.orEmpty(), assign) { assigning = false }
}

/** Team keys are managed on the web, as on the Providers page. */
@Composable
internal fun TeamMachineAddKey(server: String, inList: Boolean = false) {
    val accounts = LocalAccounts.current
    val uri = LocalUriHandler.current
    val slug = accounts.team?.slug ?: return
    if (!accounts.manages) return
    val l10n = LocalOrbitL10n.current
    TextButton(onClick = { uri.openUri(TeamMachines.addKeyUrl(server, slug)) }, modifier = Modifier.testTag("team-machine-add-key")) {
        Column {
            Text(l10n.t(Settings.teamMachineAddKey))
            if (inList) Text(l10n.t(Settings.teamMachineAddKeyDetail), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
    }
}

@Composable
internal fun TeamMachineSetupRow(busy: Boolean, setUp: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    TextButton(onClick = setUp, enabled = !busy, modifier = Modifier.testTag("team-machine-set-up")) {
        Column {
            Text(l10n.t(Settings.teamMachineSetUp))
            Text(l10n.t(Settings.teamMachineSetUpDetail), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
    }
}

@Composable
internal fun TeamMachineEngines(api: ManagementApi, runner: JsonObject, onlyEngine: String? = null, actions: @Composable () -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val resumed = rememberResumed()
    var keys by remember(api) { mutableStateOf<List<JsonObject>?>(null) }
    LaunchedEffect(api, resumed) {
        if (resumed) keys = try { providerObjects(api.get("providers/mine")).filter { it.bool("enabled") != false } }
        catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
        catch (_: Exception) { keys }
    }
    val engines = onlyEngine?.let(::listOf) ?: (listOf("claude", "codex")
        + RunnerPage.engines(runner).filter { it.bool("installed") == true }.map { it.text("engine") }
        + keys.orEmpty().flatMap(KeyEngines::engines)).distinct()
    FormSection(l10n.t(Settings.runnerEngines), footer = l10n.t(Settings.teamMachineEnginesNote)) {
        engines.forEachIndexed { index, engine ->
            if (index > 0) HorizontalDivider()
            val key = keys?.firstOrNull { engine in KeyEngines.engines(it) }
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(RunnerPage.engineName(engine))
                    if (keys != null) Text(
                        if (key == null) l10n.t(Settings.teamMachineNoKey)
                        else l10n.t(Settings.teamMachineKey, mapOf("name" to (key.str("label") ?: key.text("slug")))),
                        style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                if (key != null) Text(l10n.t(Projects.landingPageReady), color = Ink.green)
                else if (keys != null) TeamMachineAddKey(api.handle.account.server)
            }
        }
        actions()
    }
}

/** Who has the machine next, and what that changes and leaves as it is. A refusal stays on the sheet, in the server's words. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AssignMachineSheet(runner: JsonObject, machine: String, members: List<AccountMember>, assign: suspend (String?) -> String?, close: () -> Unit) {
    // Whose it was as the sheet opened: the page under it reads the machine again every few seconds.
    val holder = remember { TeamMachines.holder(runner) }
    val now = members.firstOrNull { ObjectId.same(it.userId, holder?.text("id")) }?.userId ?: holder?.text("id")
    var chosen by remember { mutableStateOf(now) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.testTag("machine-assign-sheet")) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(TeamMachines.assignTitle(machine), style = MaterialTheme.typography.titleLarge)
            Column(Modifier.selectableGroup()) {
                @Composable fun choice(id: String?, name: String, note: String?) = Row(
                    Modifier.fillMaxWidth().selectable(chosen == id, enabled = !busy, role = Role.RadioButton) { chosen = id; failure = null }
                        .heightIn(min = 48.dp).testTag("machine-assign:${id ?: "nobody"}"),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    RadioButton(selected = chosen == id, onClick = null, enabled = !busy)
                    Text(name, Modifier.weight(1f))
                    note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
                }
                members.forEach { choice(it.userId, it.shownName, if (it.userId == now) TeamMachines.HAS_IT else it.role.label) }
                choice(null, TeamMachines.NOBODY, TeamMachines.HAS_IT.takeIf { now == null })
            }
            if (chosen != now) Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                TeamMachines.effects(members.firstOrNull { it.userId == chosen }?.shownName, holder?.text("name")).forEach {
                    Text("• $it", style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
            }
            failure?.let { Text(it, Modifier.testTag("machine-assign-failure"), color = Ink.red) }
            Button({
                busy = true
                scope.launch {
                    failure = assign(chosen)
                    busy = false
                    if (failure == null) close()
                }
            }, Modifier.fillMaxWidth().testTag("machine-assign-confirm"), enabled = !busy && chosen != now) { Text(TeamMachines.ASSIGN_CONFIRM) }
        }
    }
}

/** The sign-ins members have on a team's runner (`memberLogins`), which the server sends its owners and admins alone: that each is
 * there and whose, with nothing to press. */
@Composable
internal fun MemberSignInsSection(runner: JsonObject) {
    if (!LocalAccounts.current.manages || "memberLogins" !in runner) return
    val logins = runner.list("memberLogins")
    FormSection(TeamMachines.MEMBER_SIGN_INS, footer = TeamMachines.SIGN_INS_FOOTER) {
        if (logins.isEmpty()) Text(TeamMachines.NO_SIGN_INS, Modifier.padding(vertical = 8.dp), color = Ink.muted)
        logins.forEachIndexed { index, login ->
            if (index > 0) HorizontalDivider()
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("member-sign-in:$index"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(TeamMachines.signInTitle(login))
                Text(TeamMachines.signInLine(login), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
        }
    }
}
