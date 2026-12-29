package io.orbitd.android.teams

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.teams.AccountInvite
import io.orbitd.android.core.teams.AccountInviteSent
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.core.teams.PushAsMeAnswer
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.TeamAccounts.PushAsMeCopy
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.ui.OrbitDropdownMenu
import java.time.Instant
import kotlinx.coroutines.launch

// Settings' part for the team on screen: its members, who sees new work of the reader's, and whether it may push to GitHub under their
// name (docs/mocks/team-accounts ㉒, ㉕ and ㉘; iOS TeamSettingsViews.swift).

/** A page of the team's part. Nothing while the app is in the person's own account, which has no such part. */
@Composable
internal fun TeamSettingsPage(page: String) {
    val team = LocalAccounts.current.team ?: return
    val store = LocalAccountsStore.current ?: return
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp).testTag(page), verticalArrangement = Arrangement.spacedBy(22.dp)) {
        when (page) {
            TEAM_MEMBERS -> TeamMembers(team, store)
            TEAM_VISIBILITY -> NewWorkVisibility(team, store)
            TEAM_PUSHING -> PushingToGithub(team, store)
        }
        Spacer(Modifier.height(8.dp))
    }
}

/** A block of a team page: what it holds, over its cards. */
@Composable
private fun TeamBlock(title: String, note: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        content()
    }
}

@Composable
private fun Note(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** Two choices, one of them this person's: a card each, with what it means under it. */
@Composable
internal fun ChoiceCard(title: String, detail: String, chosen: Boolean, enabled: Boolean = true, modifier: Modifier = Modifier, choose: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(12.dp)
    Row(modifier.fillMaxWidth().clip(shape).border(if (chosen) 2.dp else 1.dp, if (chosen) colors.onSurface else colors.onSurface.copy(alpha = 0.16f), shape)
        .selectable(chosen, enabled = enabled, role = Role.RadioButton, onClick = choose).alpha(if (enabled) 1f else 0.6f).padding(14.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        RadioButton(chosen, onClick = null, Modifier.padding(top = 2.dp), colors = RadioButtonDefaults.colors(selectedColor = colors.onSurface))
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
            Text(detail, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
        }
    }
}

@Composable
private fun NewWorkVisibility(team: AccountSummary, store: AccountsStore) {
    val chosen = LocalAccounts.current.visibilityDefault
    val viewer = team.role == AccountRole.VIEWER
    val scope = rememberCoroutineScope()
    var failure by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(team.id) { store.loadVisibilityDefault() }
    fun choose(visibility: WorkVisibility) { if (visibility != chosen) scope.launch { failure = store.setVisibilityDefault(visibility) } }
    TeamBlock(TeamAccounts.newWorkHeader(team.name)) {
        val enabled = !viewer && chosen != null
        ChoiceCard(TeamAccounts.ONLY_ME, TeamAccounts.NEW_WORK_ONLY_ME, chosen == WorkVisibility.ONLY_ME, enabled, Modifier.testTag("visibility:only-me")) { choose(WorkVisibility.ONLY_ME) }
        ChoiceCard("Team", TeamAccounts.newWorkTeam(team.memberCount), chosen == WorkVisibility.TEAM, enabled, Modifier.testTag("visibility:team")) { choose(WorkVisibility.TEAM) }
        failure?.let { FailureLine(it) }
        Note(if (viewer) "A viewer creates nothing, so there is nothing to choose." else TeamAccounts.newWorkFooter(team.name))
    }
}

@Composable
private fun PushingToGithub(team: AccountSummary, store: AccountsStore) {
    val pushAsMe = LocalAccounts.current.pushAsMe
    val scope = rememberCoroutineScope()
    var failure by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(team.id) { store.loadTeam() }
    fun choose(answer: PushAsMeAnswer) {
        if (answer == pushAsMe?.answer) return
        busy = true
        scope.launch { failure = store.answerPushAsMe(answer); busy = false }
    }
    TeamBlock(PushAsMeCopy.header(team.name)) {
        if (team.role == AccountRole.VIEWER) Note("Nothing a viewer does lands, so there is nothing to choose.")
        else {
            val allowed = pushAsMe?.answer == PushAsMeAnswer.ALLOWED
            val enabled = !busy && pushAsMe != null
            ChoiceCard(PushAsMeCopy.PULL_REQUEST, PushAsMeCopy.PULL_REQUEST_DETAIL, pushAsMe != null && !allowed, enabled) { choose(PushAsMeAnswer.REFUSED) }
            ChoiceCard(PushAsMeCopy.MY_NAME, PushAsMeCopy.myNameDetail(team.name), allowed, enabled) { choose(PushAsMeAnswer.ALLOWED) }
            failure?.let { FailureLine(it) }
            Note(PushAsMeCopy.footer(team.name))
        }
    }
}

/** Who is in the team and who was asked. An owner or admin changes it; for everybody else it is a list. */
@Composable
private fun TeamMembers(team: AccountSummary, store: AccountsStore) {
    val accounts = LocalAccounts.current
    val people = accounts.members
    val manages = accounts.manages
    val scope = rememberCoroutineScope()
    // The invitation Orbit could not email: its link is shown once, for the inviter to send.
    var unsent by remember { mutableStateOf<AccountInviteSent?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<AccountMember?>(null) }
    var leaving by remember { mutableStateOf(false) }
    LaunchedEffect(team.id) { store.loadTeam() }
    fun act(write: suspend () -> String?) { busy = true; scope.launch { failure = write(); busy = false } }

    if (manages) {
        key(team.name) { TeamNameField(team, store) }
        InviteForm(team, store) { unsent = it }
    }
    unsent?.let { sent -> key(sent.link) { InviteLinkCard(sent) } }
    failure?.let { FailureLine(it) }
    TeamBlock("In the team") {
        TeamCard {
            if (people == null) CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally).padding(12.dp).size(24.dp), strokeWidth = 2.dp)
            val owners = people?.members.orEmpty().count { it.role == AccountRole.OWNER }
            people?.members?.forEachIndexed { index, member ->
                if (index > 0) HorizontalDivider()
                MemberRow(team, member, accounts.isYou(member), manages, owners, enabled = !busy,
                    setRole = { role -> act { store.setRole(role, member) } }, leave = { leaving = true }, remove = { removing = member })
            }
        }
    }
    people?.invites?.takeIf { it.isNotEmpty() }?.let { invites ->
        TeamBlock("Invited") {
            TeamCard {
                invites.forEachIndexed { index, invite ->
                    if (index > 0) HorizontalDivider()
                    InviteRow(invite, withdraw = if (manages && TeamAccounts.manages(team.role, invite.role)) ({ act { store.revoke(invite) } }) else null, enabled = !busy)
                }
            }
        }
    }
    removing?.let { member ->
        Confirm("Remove ${member.shownName}?", "They lose access to ${team.name} at once. What they shared stays, and their private work here passes to the owners.",
            "Remove", { removing = null }) { act { store.remove(member) } }
    }
    if (leaving) Confirm("Leave ${team.name}?", "What you shared stays with the team, and your private work there passes to its owners. You can come back only if you are invited again.",
        "Leave team", { leaving = false }) { act { store.leave() } }
}

@Composable
private fun Confirm(title: String, body: String, confirm: String, close: () -> Unit, act: () -> Unit) = AlertDialog(onDismissRequest = close,
    title = { Text(title) }, text = { Text(body) },
    confirmButton = { TextButton(onClick = { close(); act() }) { Text(confirm, color = MaterialTheme.colorScheme.error) } },
    dismissButton = { TextButton(onClick = close) { Text("Cancel") } })

@Composable
private fun MemberRow(team: AccountSummary, member: AccountMember, you: Boolean, manages: Boolean, owners: Int, enabled: Boolean,
    setRole: (AccountRole) -> Unit, leave: () -> Unit, remove: () -> Unit) {
    // Only an owner touches an owner, and the last one stays.
    val changeable = manages && TeamAccounts.manages(team.role, member.role) && (member.role != AccountRole.OWNER || owners > 1)
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        MemberMark(member, you, 28.dp)
        Column(Modifier.weight(1f)) {
            Text(member.shownName, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (you) "You" else member.email.orEmpty(), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (changeable || you) Box {
            Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = enabled, role = Role.DropdownList) { open = true }
                .semantics { contentDescription = "Role of ${member.shownName}: ${member.role.label}" }
                .heightIn(min = 40.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(member.role.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
                Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.primary)
            }
            OrbitDropdownMenu(open, { open = false }) {
                if (changeable) RoleItems(team.role, member.role) { open = false; if (it != member.role) setRole(it) }
                if (you) DropdownMenuItem({ Text("Leave team…", color = MaterialTheme.colorScheme.error) }, { open = false; leave() },
                    enabled = member.role != AccountRole.OWNER || owners > 1)
                else DropdownMenuItem({ Text("Remove…", color = MaterialTheme.colorScheme.error) }, { open = false; remove() })
            }
        } else Text(member.role.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun RoleItems(by: AccountRole, current: AccountRole, choose: (AccountRole) -> Unit) = TeamAccounts.grantable(by).forEach { role ->
    DropdownMenuItem(text = { Text(role.label) }, trailingIcon = if (role == current) { { Text("✓") } } else null, onClick = { choose(role) })
}

@Composable
private fun InviteRow(invite: AccountInvite, withdraw: (() -> Unit)?, enabled: Boolean) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.weight(1f)) {
            Text(invite.email, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${invite.role.label} · ${TeamAccounts.expiry(invite.expiresAt, Instant.now())}", style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        withdraw?.let { OutlinedButton(onClick = it, enabled = enabled) { Text("Withdraw") } }
    }
}

@Composable
private fun InviteLinkCard(sent: AccountInviteSent) {
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    TeamCard {
        Text("Send this link yourself", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
        Note("Orbit couldn’t email ${sent.email}, so nobody has it yet. It is shown only once, works for that address, and lasts 7 days.")
        SelectionContainer { Text(sent.link, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }
        Button(onClick = { clipboard.setText(AnnotatedString(sent.link)); copied = true }, Modifier.testTag("copy-invite-link")) { Text(if (copied) "Copied" else "Copy link") }
    }
}

@Composable
private fun TeamNameField(team: AccountSummary, store: AccountsStore) {
    var name by rememberSaveable { mutableStateOf(team.name) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val trimmed = name.trim()
    val ready = !busy && trimmed.isNotEmpty() && trimmed.length <= 80 && trimmed != team.name
    fun rename() { if (ready) { busy = true; scope.launch { failure = store.rename(trimmed); busy = false } } }
    TeamBlock("Team name", "The team’s colour comes from its name.") {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(name, { name = it }, Modifier.weight(1f).semantics { contentDescription = "Team name" }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done), keyboardActions = KeyboardActions { rename() })
            OutlinedButton(onClick = ::rename, enabled = ready) { Text("Rename") }
        }
        failure?.let { FailureLine(it) }
    }
}

/** [invited] is told the link to send by hand where Orbit could not email it; null once an invitation went out by email. */
@Composable
private fun InviteForm(team: AccountSummary, store: AccountsStore, invited: (AccountInviteSent?) -> Unit) {
    var email by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf(AccountRole.MEMBER) }
    var choosing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val address = email.trim()
    fun invite() {
        if (busy || address.isEmpty()) return
        busy = true; failure = null
        scope.launch {
            when (val sent = store.invite(address, role)) {
                is TeamResult.Done -> {
                    email = ""
                    if (sent.value.emailQueued) OrbitToasts.show("Invitation sent", subtitle = address)
                    invited(sent.value.takeIf { !it.emailQueued })
                }
                is TeamResult.Refused -> failure = sent.message
            }
            busy = false
        }
    }
    TeamBlock("Invite somebody", "They join with their own Orbit account. An invitation lasts 7 days.") {
        OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth().testTag("invite-email"), label = { Text("Email") },
            placeholder = { Text("name@company.com") }, singleLine = true,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Email, imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions { invite() })
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box {
                TextButton(onClick = { choosing = true }, Modifier.semantics { contentDescription = "Role: ${role.label}" }) {
                    Text(role.label); Spacer(Modifier.width(4.dp)); Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp))
                }
                OrbitDropdownMenu(choosing, { choosing = false }) { RoleItems(team.role, role) { choosing = false; role = it } }
            }
            Spacer(Modifier.weight(1f))
            Button(onClick = ::invite, Modifier.testTag("invite-send"), enabled = !busy && address.isNotEmpty()) { BusyLabel(busy, "Invite") }
        }
        failure?.let { FailureLine(it) }
    }
}

/** A page of the team's machines, keys or workspaces, for somebody who may read it and not change it: what it says stays in sight, under
 * who can change it, and it scrolls, but nothing on it can be pressed. [changes] is who may change it, and [opens] who may press what is
 * there all the same: the pools' list opens for the members, who put keys and accounts of their own in. */
@Composable
fun TeamAdminOnly(changes: AccountRole = AccountRole.ADMIN, opens: AccountRole = changes, content: @Composable () -> Unit) {
    val accounts = LocalAccounts.current
    val team = accounts.team?.takeIf { accounts.role < changes }
    if (team == null) { content(); return }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).testTag("team-admin-only"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Note(TeamAccounts.adminOnly(team.name))
        }
        Box(if (accounts.role < opens) Modifier.weight(1f).pressesOff() else Modifier.weight(1f)) { content() }
    }
}

/** A runner's page, where every member signs in for themselves and has their own Cloud Machine: it closes what is an admin's part by
 * part ([AdminsPart]). A viewer, who can do no more there than sign out, is told who changes the rest. */
@Composable
fun TeamMemberPage(content: @Composable () -> Unit) {
    val accounts = LocalAccounts.current
    val team = accounts.team?.takeIf { accounts.role < AccountRole.MEMBER }
    if (team == null) { content(); return }
    Column(Modifier.fillMaxSize()) { AdminOnlyLine(team.name); Box(Modifier.weight(1f)) { content() } }
}

/** A part of a page members use that only an admin changes: for everybody else it reads as it is, and nothing on it can be pressed. */
@Composable
fun AdminsPart(content: @Composable () -> Unit) {
    if (LocalAccounts.current.manages) content() else Column(Modifier.pressesOff()) { content() }
}

/** Who can change what the page below shows. */
@Composable
private fun AdminOnlyLine(team: String) =
    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).testTag("team-admin-only"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Note(TeamAccounts.adminOnly(team))
    }

/** A finger that lifts where it came down presses nothing under this; one that moves scrolls as ever. */
internal fun Modifier.pressesOff() = pointerInput(Unit) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        while (true) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            val change = event.changes.firstOrNull { it.id == down.id } ?: break
            val moved = (change.position - down.position).getDistance() > viewConfiguration.touchSlop
            if (!change.pressed) { if (!moved) change.consume(); break }
            // A press held long enough is a press too.
            if (!moved && change.uptimeMillis - down.uptimeMillis >= viewConfiguration.longPressTimeoutMillis) change.consume()
        }
    }
}
