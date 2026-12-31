@file:OptIn(ExperimentalMaterial3Api::class)

package io.orbitd.android.teams

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.cards.ToolCallBody
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.cards.ToolCalls
import io.orbitd.android.core.cards.approvalFamily
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.core.teams.PushAsMeAnswer
import io.orbitd.android.core.teams.MoveRequest
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.TeamAccounts.InviteCopy
import io.orbitd.android.core.teams.TeamAccounts.PushAsMeCopy
import io.orbitd.android.core.teams.WaitingApproval
import io.orbitd.android.management.AccountAvatar
import io.orbitd.android.management.LocalSignedInUser
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.rememberAccountPhoto
import io.orbitd.android.management.text
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

// The account a person is in, as every page shows it: the row at the top of the drawer with the team's colour over it, the accounts it
// opens, and the chip a page's header carries (docs/mocks/team-accounts, boards 1 to 3; iOS AccountViews.swift).

private fun rgb(value: Int) = Color(0xFF000000.toInt() or value)

/** A team's colour, from its name: the line over the drawer and the ground of its monogram. */
fun teamColor(name: String): Color = rgb(TeamAccounts.palette[TeamAccounts.colorIndex(name)].solid)

/** The same as text, legible in both appearances. */
@Composable
fun teamInk(name: String): Color = TeamAccounts.palette[TeamAccounts.colorIndex(name)].let {
    rgb(if (MaterialTheme.colorScheme.surface.luminance() < 0.5f) it.onDark else it.solid)
}

/** The person's own picture, once read: other people are drawn with a letter. */
internal val LocalOwnPhoto = compositionLocalOf<Bitmap?> { null }

/** The accounts of the signed-in person for everything under it, and what an account puts over the whole app: the sheet that switches
 * it, and an invitation a link opened. Both outlive the shell, which is rebuilt with each change of account. */
@Composable
fun TeamAccountsHost(app: OrbitApplication, logout: () -> Unit, content: @Composable () -> Unit) {
    val store = app.accounts
    val accounts by store.state.collectAsState()
    val auth by app.session.state.collectAsState()
    val handle = (auth as? AuthState.SignedIn)?.handle
    val photo = handle?.let {
        rememberAccountPhoto(remember(it) { ManagementApi(app.session, it, app.processScope) }, LocalSignedInUser.current)
    }
    CompositionLocalProvider(LocalAccountsStore provides store, LocalAccounts provides accounts, LocalOwnPhoto provides photo) {
        content()
        if (handle != null) {
            if (store.switching) AccountSwitcher(store)
            store.invite?.let { token -> key(token) { TeamInviteSheet(store, token, logout) } }
        }
    }
}

@Composable
internal fun markStyle(size: Dp): TextStyle = with(LocalDensity.current) {
    MaterialTheme.typography.labelLarge.copy(fontSize = (size * 0.47f).toSp(), lineHeight = 1.em, fontWeight = FontWeight.SemiBold)
}

/** Which account: a round picture is you, a square with a letter is a team. */
@Composable
fun AccountMark(account: AccountSummary, size: Dp = 32.dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clearAndSetSemantics {}, Alignment.Center) {
        if (account.isTeam) Box(Modifier.fillMaxSize().background(teamColor(account.name), RoundedCornerShape(size * 0.27f)), Alignment.Center) {
            Text(TeamAccounts.monogram(account.name), color = Color.White, style = markStyle(size), maxLines = 1)
        } else AccountAvatar(account.name, LocalOwnPhoto.current, size, markStyle(size))
    }
}

/** Another person of the team: round, as every person is. Only one's own picture can be read, so theirs is a letter. */
@Composable
fun MemberMark(member: AccountMember, isYou: Boolean = false, size: Dp = 26.dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size), Alignment.Center) {
        if (isYou) AccountAvatar(member.shownName, LocalOwnPhoto.current, size, markStyle(size))
        else Box(Modifier.fillMaxSize().background(teamColor(member.shownName).copy(alpha = 0.18f), CircleShape), Alignment.Center) {
            Text(TeamAccounts.monogram(member.shownName), Modifier.clearAndSetSemantics {}, color = teamInk(member.shownName),
                style = markStyle(size), maxLines = 1)
        }
    }
}

/** An account's name with its mark, on a wash of its colour. */
@Composable
fun AccountChip(account: AccountSummary, modifier: Modifier = Modifier, framed: Boolean = true) {
    val solid = if (account.isTeam) teamColor(account.name) else MaterialTheme.colorScheme.primary
    Row(modifier.clip(CircleShape).background(if (framed) solid.copy(alpha = 0.14f) else Color.Transparent)
        .padding(start = if (framed) 3.dp else 0.dp, end = if (framed) 8.dp else 0.dp, top = if (framed) 3.dp else 0.dp, bottom = if (framed) 3.dp else 0.dp)
        .clearAndSetSemantics { contentDescription = "Account: ${account.name}" }.testTag("account-chip"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        AccountMark(account, 16.dp)
        Text(account.name, color = if (account.isTeam) teamInk(account.name) else MaterialTheme.colorScheme.primary,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The account a page is in, in its header. Nothing for a person in one account, who has only one it could be. */
@Composable
fun PageAccountChip(modifier: Modifier = Modifier, maxWidth: Dp = 120.dp, /** Where the header has no room for the name. */ markOnly: Boolean = false) {
    val accounts = LocalAccounts.current
    val account = accounts.current?.takeIf { accounts.several } ?: return
    if (markOnly) Box(modifier.semantics { contentDescription = "Account: ${account.name}" }.testTag("account-chip")) { AccountMark(account, 22.dp) }
    else AccountChip(account, modifier.widthIn(max = maxWidth))
}

/** The team's colour along the top of the drawer. A person's own account has none, so its absence means "just me". */
@Composable
fun TeamColorLine(modifier: Modifier = Modifier) {
    LocalAccounts.current.team?.let { Box(modifier.fillMaxWidth().height(3.dp).background(teamColor(it.name)).testTag("team-color-line")) }
}

/** The card at the top of the drawer: whose account this is, and the way to the others. Somebody in no team sees their name in it, and
 * finds Create a team under it. */
@Composable
fun AccountSwitchRow(account: AccountSummary, modifier: Modifier = Modifier) {
    val accounts = LocalAccounts.current
    val store = LocalAccountsStore.current
    val waiting = accounts.waitingElsewhere > 0
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(10.dp)
    Row(modifier.clip(shape).background(if (colors.surface.luminance() < 0.5f) colors.surfaceVariant else Color.White)
        .border(1.dp, colors.onSurface.copy(alpha = 0.12f), shape)
        .clickable(role = Role.Button) { store?.switching = true }
        .semantics(mergeDescendants = true) {
            contentDescription = "Account: ${account.name}, ${if (account.isTeam) "team" else "personal"}"
            if (waiting) stateDescription = "Something is waiting on you in another account"
        }
        .testTag("account-row").padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        AccountMark(account, 32.dp)
        Column(Modifier.weight(1f).clearAndSetSemantics {}) {
            Text(account.name, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold, lineHeight = MaterialTheme.typography.bodyLarge.fontSize * 1.25f),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (accounts.several) Text(if (account.isTeam) TeamAccounts.subtitle(account) else "Personal",
                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (waiting) Box(Modifier.size(8.dp).background(LocalOrbitColors.current.needsYou, CircleShape).testTag("account-row-waiting"))
        Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(16.dp), tint = colors.onSurfaceVariant)
    }
}

/** How many answers wait on the person, amber. */
@Composable
fun WaitingCount(count: Int, modifier: Modifier = Modifier) {
    val amber = LocalOrbitColors.current.needsYou
    Text("$count", modifier.background(amber.copy(alpha = 0.14f), CircleShape).padding(horizontal = 8.dp, vertical = 2.dp)
        .semantics { contentDescription = "$count waiting on you" },
        color = amber, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold))
}

private enum class SwitcherPage { ACCOUNTS, CREATE, WAITING }

/** Every account with what waits on the person in each. Create a team and Waiting on you open in the same place. */
@Composable
private fun AccountSwitcher(store: AccountsStore) {
    var page by rememberSaveable { mutableStateOf(SwitcherPage.ACCOUNTS) }
    val close = { store.switching = false }
    LaunchedEffect(Unit) { store.load() }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background, modifier = Modifier.testTag("account-switcher")) {
        when (page) {
            SwitcherPage.ACCOUNTS -> AccountList(store, close, create = { page = SwitcherPage.CREATE }) { page = SwitcherPage.WAITING }
            SwitcherPage.CREATE -> CreateTeamForm(store) { page = SwitcherPage.ACCOUNTS }
            SwitcherPage.WAITING -> WaitingOnYou(store, back = { page = SwitcherPage.ACCOUNTS }, close = close)
        }
    }
}

@Composable
private fun AccountList(store: AccountsStore, close: () -> Unit, create: () -> Unit, waiting: () -> Unit) {
    val accounts = LocalAccounts.current
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 10.dp).padding(bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text("Accounts", Modifier.padding(horizontal = 10.dp).padding(bottom = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        accounts.all.forEach { account ->
            val current = account.id == accounts.current?.id
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                .background(if (current) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f) else Color.Transparent)
                .clickable(role = Role.Button) { close(); store.switchTo(account) }
                .semantics(mergeDescendants = true) { selected = current }.testTag("account-${account.slug ?: account.id}")
                .padding(horizontal = 10.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AccountMark(account, 32.dp)
                Column(Modifier.weight(1f)) {
                    Text(account.name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(TeamAccounts.sheetSubtitle(account), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (current) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
                else if (account.waitingCount > 0) WaitingCount(account.waitingCount)
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 6.dp))
        // Somebody in no team decides nothing outside their conversations, as before there were teams.
        if (accounts.several) SwitcherAction("Waiting on you", accounts.waitingCount, waiting)
        SwitcherAction("Create a team", 0, create)
    }
}

@Composable
private fun SwitcherAction(title: String, count: Int, press: () -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = press)
        .heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
        if (count > 0) WaitingCount(count)
    }
}

/** Name a team and be its owner. The app opens it. */
@Composable
private fun CreateTeamForm(store: AccountsStore, back: () -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    val trimmed = name.trim()
    val ready = trimmed.isNotEmpty() && trimmed.length <= 80 && !busy
    fun create() {
        if (!ready) return
        busy = true; failure = null
        scope.launch {
            when (val made = store.createTeam(trimmed)) {
                is TeamResult.Done -> {
                    store.switching = false
                    store.switchTo(made.value, route = OrbitRoute(Destination.SETTINGS, TEAM_MEMBERS))
                }
                is TeamResult.Refused -> { failure = made.message; busy = false }
            }
        }
    }
    Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = 20.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Create a team", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Text("A team has its own projects, workspaces and machines, beside your own account. Your own work stays yours, and nobody in the team can see it.",
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth().focusRequester(focus).testTag("team-name"), label = { Text("Team name") },
            singleLine = true, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions { create() })
        failure?.let { FailureLine(it) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedButton(onClick = back) { Text("Cancel") }
            Spacer(Modifier.weight(1f))
            Button(onClick = ::create, enabled = ready) { BusyLabel(busy, "Create team") }
        }
    }
}

/** What waits on the person that has no conversation of theirs to be answered in: may the team push under their name, and the cards of
 * work they answer for and do not see. Under them, the other accounts with something waiting (boards ⑩ and ㉗). */
@Composable
private fun ColumnScope.WaitingOnYou(store: AccountsStore, back: () -> Unit, close: () -> Unit) {
    val accounts = LocalAccounts.current
    LaunchedEffect(Unit) { store.loadTeam() }
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp).padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = back) { Icon(painterResource(R.drawable.ic_back), "Accounts", tint = MaterialTheme.colorScheme.primary) }
        Text("Waiting on you", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        PageAccountChip(Modifier.padding(end = 8.dp))
    }
    HorizontalDivider()
    Column(Modifier.fillMaxWidth().heightIn(min = 320.dp).weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        accounts.team?.takeIf { accounts.pushAsMe?.ask == true }?.let { PushAsMeCard(it, store) }
        accounts.waitingOutOfSight.forEach { card -> key(card.id) { WaitingApprovalCard(card, store) } }
        accounts.team?.let { team -> accounts.moveRequests.forEach { request -> key(request.id) { MoveRequestCard(request, team, store) } } }
        if (accounts.waitingCount == 0) Text("Nothing here${accounts.current?.let { " in ${it.name}" }.orEmpty()} outside your conversations",
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TeamAccounts.waitingElsewhere(accounts.all, accounts.current)?.let { line ->
            Text(line, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            TeamAccounts.others(accounts.all, accounts.current).filter { it.waitingCount > 0 }.forEach { account ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AccountChip(account, Modifier.weight(1f, fill = false))
                    WaitingCount(account.waitingCount)
                    Spacer(Modifier.weight(1f))
                    OutlinedButton(onClick = { close(); store.switchTo(account) }) { Text("Open") }
                }
            }
        }
    }
}

/** May this team push to GitHub under my name (board ㉗): asked in the team it is about, once, and only while an answer would change
 * something. Until it is answered nothing waits for it: landings open pull requests. */
@Composable
internal fun PushAsMeCard(team: AccountSummary, store: AccountsStore) {
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun answer(answer: PushAsMeAnswer) { busy = true; scope.launch { failure = store.answerPushAsMe(answer); busy = false } }
    TeamCard(Modifier.testTag("push-as-me")) {
        Text(PushAsMeCopy.question(team.name), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Text(PushAsMeCopy.LEAD)
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            PushAsMeCopy.points(team.name).forEach { Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text("•"); Text(it) } }
        }
        Text(PushAsMeCopy.changeLater(team.name), color = MaterialTheme.colorScheme.onSurfaceVariant)
        failure?.let { FailureLine(it) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End)) {
            OutlinedButton(onClick = { answer(PushAsMeAnswer.REFUSED) }, enabled = !busy) { Text(PushAsMeCopy.REFUSE) }
            Button(onClick = { answer(PushAsMeAnswer.ALLOWED) }, enabled = !busy) { Text(PushAsMeCopy.ALLOW) }
        }
    }
}

/** A card of work the reader answers for in a conversation they do not see: what is asked, and yes or no. */
@Composable
private fun WaitingApprovalCard(waiting: WaitingApproval, store: AccountsStore) {
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun decide(allow: Boolean) { busy = true; scope.launch { failure = store.decide(waiting, allow); busy = false } }
    val tool = waiting.approval.text("toolName")
    val heading = ToolCalls.heading(tool, waiting.approval["input"] as? JsonObject ?: JsonObject(emptyMap()))
    val card = remember(waiting) {
        InteractionCard("waiting:${waiting.id}", approvalFamily(tool), heading, waiting.approval, waiting.sessionId.orEmpty(), objectId = waiting.id, binding = waiting.id)
    }
    val asker = LocalAccounts.current.reader?.name(waiting.requestedById)?.let { if (it == "you") " of yours" else " of $it" }.orEmpty()
    TeamCard(Modifier.testTag("waiting-approval:${waiting.id}")) {
        Text(heading, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Text("Asked in a private session$asker. You answer for this work.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        ToolCallBody(card) {}
        failure?.let { FailureLine(it) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End)) {
            OutlinedButton(onClick = { decide(false) }, enabled = !busy) { Text("Decline") }
            Button(onClick = { decide(true) }, enabled = !busy) { Text("Allow") }
        }
    }
}

/** Taking a task out of the team (web `MoveRequestCard`): an Admin sees who asks and not what is in it. */
@Composable
private fun MoveRequestCard(request: MoveRequest, team: AccountSummary, store: AccountsStore) {
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun answer(approve: Boolean) { busy = true; scope.launch { failure = store.answerMove(request, approve); busy = false } }
    TeamCard(Modifier.testTag("move-request:${request.id}")) {
        Text(TeamAccounts.moveRequestTitle(request, LocalAccounts.current.reader, team.name), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Text(TeamAccounts.MOVE_REQUEST_BODY, color = MaterialTheme.colorScheme.onSurfaceVariant)
        failure?.let { FailureLine(it) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End)) {
            OutlinedButton(onClick = { answer(false) }, enabled = !busy) { Text("Decline") }
            Button(onClick = { answer(true) }, enabled = !busy) { Text("Approve") }
        }
    }
}

/** A bordered card on a team's pages. */
@Composable
internal fun TeamCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    CompositionLocalProvider(LocalTextStyle provides MaterialTheme.typography.bodyMedium) {
        Column(modifier.fillMaxWidth().border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.16f), RoundedCornerShape(12.dp)).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
}

@Composable
internal fun FailureLine(message: String, modifier: Modifier = Modifier) =
    Text(message, modifier, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)

/** A button's word, or a spinner while what it asked for is under way. */
@Composable
internal fun BusyLabel(busy: Boolean, label: String) {
    if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(label)
}

/** The invitation a link opened (boards ㉓ and ㉔): signed in it is accepted here, signed out it waits for the sign-in. */
@Composable
private fun TeamInviteSheet(store: AccountsStore, token: String, logout: () -> Unit) {
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var refusal by remember { mutableStateOf<Pair<String, String>?>(null) }
    // It was sent to an address other than the one signed in.
    var isAnothers by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val close = { store.invite = null }
    fun join() {
        busy = true; failure = null
        scope.launch {
            val error = store.acceptInvite(token)
            if (error == null) close()
            else {
                refusal = InviteCopy.refusal(error); isAnothers = (error as? ApiError)?.code == "TEAM_INVITE_OTHER_EMAIL"
                if (refusal == null) failure = teamSentence(error); busy = false
            }
        }
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background, modifier = Modifier.testTag("team-invite")) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Icon(painterResource(if (refusal == null) R.drawable.ic_people else R.drawable.ic_mail), null, Modifier.padding(top = 12.dp).size(48.dp),
                tint = MaterialTheme.colorScheme.primary)
            Text(refusal?.first ?: InviteCopy.TITLE, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
            Text(refusal?.second ?: InviteCopy.body(LocalAccounts.current.user?.email), style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            failure?.let { FailureLine(it) }
            if (refusal == null) Button(onClick = ::join, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = !busy) { BusyLabel(busy, InviteCopy.JOIN) }
            // Out to the sign-in with the invitation kept: it opens again once somebody is in.
            if (isAnothers) Button(onClick = logout, Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(InviteCopy.USE_ANOTHER_ACCOUNT) }
            OutlinedButton(onClick = close, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = !busy) {
                Text(if (refusal == null || isAnothers) InviteCopy.NOT_NOW else "Close")
            }
        }
    }
}

internal const val TEAM_MEMBERS = "team-members"
internal const val TEAM_VISIBILITY = "team-visibility"
internal const val TEAM_PUSHING = "team-pushing"

/** Whether [member] is the person reading. */
internal fun AccountsState.isYou(member: AccountMember) = ObjectId.same(member.userId, user?.id)
