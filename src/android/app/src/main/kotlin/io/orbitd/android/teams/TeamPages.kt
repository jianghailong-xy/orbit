package io.orbitd.android.teams

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.auth.DEFAULT_INSTANCE
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.protocol.SignInMethods
import io.orbitd.android.core.teams.AccountInviteSent
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.core.teams.AccountsApi
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.TeamInvitation
import io.orbitd.android.core.teams.TeamJoinRequest
import io.orbitd.android.core.teams.TeamJoinStanding
import io.orbitd.android.core.teams.TeamLink
import io.orbitd.android.core.teams.TeamLinkView
import io.orbitd.android.core.teams.TeamPage
import io.orbitd.android.core.teams.TeamSetup
import io.orbitd.android.core.teams.WorkKind
import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitDropdownMenu
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Making a team and getting people into it (docs/team-onboarding-design.md, docs/mocks/team-create; iOS TeamPages.swift): Create a team,
// Get started, Invite people, the first visit, and the page of a link into a team. They cover the whole app, signed in or not. What each
// decides is core's `TeamSetup`.

/** The page on screen, over the app. A change of account under it leaves nothing to draw for a moment, and the ground stays. */
@Composable
internal fun TeamPagesLayer(app: OrbitApplication, store: AccountsStore, auth: AuthState, logout: () -> Unit) {
    BackHandler { store.back() }
    Surface(Modifier.fillMaxSize().testTag("team-pages"), color = MaterialTheme.colorScheme.background) {
        val link = store.link
        val team = LocalAccounts.current.team
        if (link != null) {
            val handle = (auth as? AuthState.SignedIn)?.handle
            val server = handle?.account?.server?.let(ServerAddress::parse) ?: (auth as? AuthState.SignedOut)?.server ?: ServerAddress.parse(DEFAULT_INSTANCE)
            // Another person signed in stands elsewhere with the same link.
            key(link, handle) { TeamLinkPage(store, link, server, signedIn = handle != null, logout) }
        } else when (store.pages.lastOrNull()) {
            TeamPage.CREATE -> CreateTeamPage(store)
            TeamPage.GET_STARTED -> if (team != null) GetStartedPage(store, team) { app.realtime.refreshDirectory() }
            TeamPage.INVITE -> if (team != null) InvitePeoplePage(store, team)
            TeamPage.WELCOME -> if (team != null) TeamWelcomePage(store, team)
            TeamPage.WAITING -> if (team != null) PageFrame(store::back) {
                PageTitle(LocalOrbitL10n.current.t(Sessions.ownerRequestWaitingOnYou))
                WaitingCards(store, close = store::back, joinRequest = store.joinRequest)
            }
            null -> Unit
        }
    }
}

// What the pages share

/** The way back over a page that scrolls, its words no wider than they read well. */
@Composable
private fun PageFrame(back: () -> Unit, centred: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        IconButton(onClick = back, Modifier.padding(horizontal = 4.dp).size(48.dp).testTag("team-page-close")) {
            Icon(painterResource(R.drawable.ic_close), l10n.t(Common.close), Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.widthIn(max = if (centred) 400.dp else 560.dp).fillMaxWidth().padding(horizontal = 24.dp).padding(top = if (centred) 24.dp else 8.dp, bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp), horizontalAlignment = if (centred) Alignment.CenterHorizontally else Alignment.Start, content = content)
        }
    }
}

@Composable
private fun PageTitle(title: String, lead: String? = null) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold))
    lead?.let { Muted(it, large = true) }
}

@Composable
private fun Muted(text: String, modifier: Modifier = Modifier, large: Boolean = false) =
    Text(text, modifier, style = if (large) MaterialTheme.typography.bodyLarge else MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Label(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))

/** What to know before going on, on a quiet ground. */
@Composable
private fun Facts(vararg facts: String) = Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)) {
    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { facts.forEach { Muted(it) } }
}

/** Something that did not work, over why. */
@Composable
private fun Problem(title: String, detail: String) = Column(Modifier.semantics(mergeDescendants = true) {}) {
    Text(title, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
    FailureLine(detail)
}

/** Copies what [text] answers, and says so where it was pressed. Null copies nothing. */
@Composable
private fun CopyButton(title: String, modifier: Modifier = Modifier, enabled: Boolean = true, prominent: Boolean = false, describe: String? = null, text: suspend () -> String?) {
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(2_000); copied = false } }
    val press: () -> Unit = { scope.launch { text()?.let { clipboard.setText(AnnotatedString(it)); copied = true } } }
    val described = if (describe == null) modifier else modifier.semantics { contentDescription = describe }
    val label: @Composable RowScope.() -> Unit = { Text(if (copied) LocalOrbitL10n.current.t(Settings.teamInviteCopied) else title) }
    if (prominent) Button(press, described, enabled, content = label) else OutlinedButton(press, described, enabled, content = label)
}

/** The team's link and its Copy link, for an owner or admin. The link is made the first time it is copied. [manage] adds replacing it and
 * turning it off. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TeamLinkRow(store: AccountsStore, manage: Boolean = false, prominent: Boolean = false, more: @Composable () -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val accounts = LocalAccounts.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var replacing by remember { mutableStateOf(false) }
    var ending by remember { mutableStateOf(false) }
    LaunchedEffect(accounts.team?.id) { store.loadJoinLink() }
    fun act(work: suspend () -> String?) { busy = true; scope.launch { failure = work(); busy = false } }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        accounts.joinLink?.let { link ->
            Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)) {
                SelectionContainer { Text(link, Modifier.padding(horizontal = 10.dp, vertical = 8.dp), fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val enabled = !busy && accounts.joinLinkRead
            CopyButton(l10n.t(Settings.teamInviteCopy), Modifier.testTag("copy-team-link"), enabled, prominent) {
                accounts.joinLink ?: run {
                    busy = true
                    val made = store.makeJoinLink()
                    busy = false
                    failure = (made as? TeamResult.Refused)?.message
                    (made as? TeamResult.Done)?.value
                }
            }
            if (manage && accounts.joinLink != null) {
                OutlinedButton(onClick = { replacing = true }, enabled = enabled) { Text(l10n.t(Settings.teamLinkReplace)) }
                OutlinedButton(onClick = { ending = true }, enabled = enabled) { Text(l10n.t(Settings.teamLinkEnd)) }
            }
            more()
        }
        failure?.let { Problem(l10n.t(Settings.teamLinkFailed), it) }
    }
    if (replacing) Confirm(l10n.t(Settings.teamLinkReplaceTitle), l10n.t(Settings.teamLinkReplaceText), l10n.t(Settings.teamLinkReplace).trimEnd('…'), { replacing = false }) {
        act { (store.makeJoinLink(replace = true) as? TeamResult.Refused)?.message }
    }
    if (ending) Confirm(l10n.t(Settings.teamLinkEndTitle), l10n.t(Settings.teamLinkEndText), l10n.t(Settings.teamLinkEnd).trimEnd('…'), { ending = false }) {
        act { store.endJoinLink() }
    }
}

/** The answer to somebody who asks to join: with which role they are let in, or not at all. */
@Composable
internal fun JoinRequestAnswer(request: TeamJoinRequest, store: AccountsStore) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    var role by remember { mutableStateOf(AccountRole.MEMBER) }
    var choosing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    fun answer(role: AccountRole?) { busy = true; scope.launch { failure = store.answerJoin(request, role); busy = false } }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box {
            val named = l10n.t(Settings.teamAskRole, mapOf("email" to request.email))
            TextButton(onClick = { choosing = true }, Modifier.semantics { contentDescription = "$named: ${role.label}" }, enabled = !busy) {
                Text(role.label); Spacer(Modifier.width(4.dp)); Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp))
            }
            OrbitDropdownMenu(choosing, { choosing = false }) {
                listOf(AccountRole.MEMBER, AccountRole.VIEWER).forEach { each ->
                    DropdownMenuItem(text = { Text(each.label) }, trailingIcon = if (each == role) { { Text("✓") } } else null, onClick = { choosing = false; role = each })
                }
            }
        }
        Spacer(Modifier.weight(1f))
        OutlinedButton(onClick = { answer(null) }, enabled = !busy) { Text(l10n.t(Settings.teamAskDecline)) }
        Button(onClick = { answer(role) }, enabled = !busy) { Text(l10n.t(Settings.teamAskLetIn)) }
    }
    failure?.let { Problem(l10n.t(Settings.teamAskAnswerFailed), it) }
}

// Create a team

/** Naming a team and being its owner (board 2 ①). It opens on what a new team needs next. */
@Composable
private fun CreateTeamPage(store: AccountsStore) {
    val l10n = LocalOrbitL10n.current
    var name by rememberSaveable { mutableStateOf("") }
    // One team however often it is sent: an answer that was lost is asked for again, not made again.
    val key = rememberSaveable { UUID.randomUUID().toString() }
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
            when (val made = store.createTeam(trimmed, key)) {
                // Busy until the team is on screen.
                is TeamResult.Done -> store.enter(made.value, TeamPage.GET_STARTED)
                is TeamResult.Refused -> { failure = made.message; busy = false }
            }
        }
    }
    PageFrame(store::back) {
        PageTitle(l10n.t(Settings.teamCreateTitle), l10n.t(Settings.teamCreateLead))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (trimmed.isEmpty()) Box(Modifier.size(34.dp).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(9.dp)))
            else AccountMark(teamNamed(trimmed), 34.dp)
            OutlinedTextField(name, { name = it }, Modifier.weight(1f).focusRequester(focus).testTag("team-name"), enabled = !busy,
                label = { Text(l10n.t(Settings.teamCreateName)) }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done), keyboardActions = KeyboardActions { create() })
        }
        Facts(l10n.t(Settings.teamCreateOwnStays), l10n.t(Settings.teamCreatePrivate))
        failure?.let { Problem(l10n.t(Settings.teamCreateFailed), it) }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = ::create, Modifier.testTag("create-team-send"), enabled = ready) { BusyLabel(busy, l10n.t(Settings.teamCreateAction)) }
            OutlinedButton(onClick = store::back, enabled = !busy) { Text(l10n.t(Common.cancel)) }
        }
    }
}

// Get started

/** What a new team still needs, read from the team itself, so any owner or admin can finish it (board 2 ②). */
@Composable
private fun GetStartedPage(store: AccountsStore, team: AccountSummary, readWorkspaces: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val accounts = LocalAccounts.current
    val progress = accounts.progress ?: TeamSetup.Progress(people = true, workspace = null, shared = null)
    val waiting = accounts.members?.invites.orEmpty().count { !TeamAccounts.expired(it, Instant.now()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(team.id, lifecycle) {
        // While it is read, somebody who joins or a machine that connects ticks its own line.
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { while (true) { store.load(); readWorkspaces(); delay(20_000) } }
    }
    PageFrame(store::back) {
        PageTitle(l10n.t(Settings.teamStartTitle, mapOf("team" to team.name)), l10n.t(progress.lead))
        Step(progress.people, l10n.t(Settings.teamStartInvite), listOfNotNull(l10n.t(Settings.teamLinkText),
            if (waiting > 0) l10n.t(Settings.teamStartInviteWaiting, mapOf("count" to waiting)) else null).joinToString(" ")) {
            TeamLinkRow(store, prominent = !progress.people) {
                OutlinedButton(onClick = { store.open(TeamPage.INVITE) }) { Text(l10n.t(Settings.teamInviteByEmail)) }
            }
        }
        Step(progress.workspace == true, l10n.t(Settings.teamStartWorkspace), l10n.t(Settings.teamStartWorkspaceText)) {
            if (progress.workspace != true) OutlinedButton(onClick = { store.leaveFor(TeamErrand.SET_UP_WORKSPACE) }) { Text(l10n.t(Settings.teamStartWorkspaceAction)) }
        }
        Step(progress.shared == true, l10n.t(Settings.teamStartShare), l10n.t(Settings.teamStartShareText)) {
            if (progress.shared != true) OutlinedButton(onClick = { store.sharesNextDraft = true; store.leaveFor(TeamErrand.NEW_SESSION) },
                enabled = progress.workspace == true) { Text(l10n.t(Settings.teamNewSession)) }
        }
    }
}

@Composable
private fun Step(done: Boolean, title: String, text: String, actions: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    TeamCard {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (done) Icon(painterResource(R.drawable.ic_check_circle_filled), l10n.t(Settings.teamStartDone), Modifier.size(24.dp), tint = LocalOrbitColors.current.success)
            else Box(Modifier.padding(2.dp).size(20.dp).border(1.5.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(50))
                .semantics { contentDescription = l10n.t(Settings.teamStartToDo) })
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(title, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold))
                Muted(text)
                actions()
            }
        }
    }
}

// Invite people

/** Inviting by the link or by email, several addresses at once (board 3 ③). What was sent leaves the field; what was not stays, with why. */
@Composable
private fun InvitePeoplePage(store: AccountsStore, team: AccountSummary) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    var typed by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf(AccountRole.MEMBER) }
    var busy by remember { mutableStateOf(false) }
    var sent by remember { mutableIntStateOf(0) }
    // Shown this once, so one not sent on yet stays through the next send.
    var links by remember { mutableStateOf<List<AccountInviteSent>>(emptyList()) }
    var problems by remember { mutableStateOf<List<String>>(emptyList()) }
    val (good, bad) = TeamSetup.addresses(typed).partition(TeamSetup::isAddress)
    fun send() {
        if (good.isEmpty() || busy) return
        busy = true; problems = emptyList(); sent = 0
        scope.launch {
            val outcome = store.invite(good, role)
            sent = outcome.sent
            links = links.filter { old -> outcome.links.none { it.email == old.email } } + outcome.links
            typed = (bad + outcome.left).joinToString(", ")
            problems = bad.map { l10n.t(Settings.teamInviteNotAddress, mapOf("email" to it)) } + outcome.refused +
                // Those refused one by one said why already.
                outcome.stopped?.let { listOf(it, l10n.t(Settings.teamInviteNotSent, mapOf("count" to outcome.left.size - outcome.refused.size))) }.orEmpty()
            busy = false
        }
    }
    PageFrame(store::back) {
        PageTitle(l10n.t(Settings.teamInviteTitle, mapOf("team" to team.name)))
        Section(l10n.t(Settings.teamInviteByLink), l10n.t(Settings.teamLinkText))
        TeamLinkRow(store)
        HorizontalDivider()
        Section(l10n.t(Settings.teamInviteByEmail), l10n.t(Settings.teamInviteLead))
        if (sent > 0 && !busy) Text(l10n.t(Settings.teamInviteSent, mapOf("count" to sent)), color = LocalOrbitColors.current.success, style = MaterialTheme.typography.bodyMedium)
        if (links.isNotEmpty()) TeamCard(Modifier.testTag("invite-links")) {
            Text(l10n.t(Settings.teamInviteLinksText))
            links.forEach { link ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(link.email, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    CopyButton(l10n.t(Settings.teamInviteCopy), describe = l10n.t(Settings.teamInviteCopyFor, mapOf("email" to link.email))) { link.link }
                }
            }
            if (links.size > 1) CopyButton(l10n.t(Settings.teamInviteCopyAll)) { links.joinToString("\n") { "${it.email}: ${it.link}" } }
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            OutlinedTextField(typed, { typed = it }, Modifier.fillMaxWidth().testTag("invite-emails"), enabled = !busy, label = { Text(l10n.t(Settings.teamInviteEmails)) },
                placeholder = { Text("name@company.com") }, minLines = 2, maxLines = 6,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Email))
            Text(l10n.t(Settings.teamInviteEmailsHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            problems.forEach { FailureLine(it) }
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Label(l10n.t(Settings.teamInviteAs))
            ChoiceCard(l10n.t(Settings.teamInviteMember), l10n.t(Settings.teamInviteMemberText), role == AccountRole.MEMBER, !busy) { role = AccountRole.MEMBER }
            ChoiceCard(l10n.t(Settings.teamInviteViewer), l10n.t(Settings.teamInviteViewerText), role == AccountRole.VIEWER, !busy) { role = AccountRole.VIEWER }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = ::send, Modifier.testTag("invite-send"), enabled = good.isNotEmpty() && !busy) {
                BusyLabel(busy, l10n.t(Settings.teamInviteSend, mapOf("count" to good.size.coerceAtLeast(1))))
            }
            OutlinedButton(onClick = store::back, enabled = !busy) { Text(l10n.t(if (sent > 0 || links.isNotEmpty()) Common.done else Common.back)) }
        }
    }
}

@Composable
private fun Section(title: String, text: String) = Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    Muted(text)
}

// The first visit

/** The first page of somebody who joined, and their home while the team has no workspace (board 4 ⑦). */
@Composable
private fun TeamWelcomePage(store: AccountsStore, team: AccountSummary) {
    val l10n = LocalOrbitL10n.current
    val accounts = LocalAccounts.current
    var shared by remember { mutableStateOf<List<WorkRef>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) { failed = false; store.sharedWork(SHARED_ROWS)?.let { shared = it } ?: run { failed = true } }
    PageFrame(store::leavePages) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AccountMark(team, 34.dp)
            PageTitle(l10n.t(Settings.teamWelcomeTitle, mapOf("team" to team.name)))
        }
        Muted(l10n.t(if (accounts.mayWork) Settings.teamWelcomeMember else Settings.teamWelcomeViewer), large = true)
        if (accounts.hasWorkspace == false) {
            val managers = accounts.members?.members.orEmpty().filter { it.role >= AccountRole.ADMIN }.joinToString(", ") { it.shownName }
            Facts(listOfNotNull(l10n.t(Settings.teamWelcomeNoWorkspace, mapOf("team" to team.name)),
                if (managers.isEmpty()) null else l10n.t(Settings.teamWelcomeManagers, mapOf("names" to managers))).joinToString(" "))
        }
        val work = shared
        Column(Modifier.fillMaxWidth()) {
            Text(l10n.t(Settings.teamWelcomeShared), Modifier.padding(bottom = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            when {
                work != null && work.isNotEmpty() -> work.forEach { SharedRow(it, accounts.reader?.name(it.standing.responsibleId)) { store.leaveFor(it.route()) } }
                work != null -> Muted(l10n.t(Settings.teamWelcomeNothing))
                failed -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Muted(l10n.t(Settings.teamWelcomeLoadFailed), Modifier.weight(1f))
                    OutlinedButton(onClick = { attempt += 1 }) { Text(l10n.t(Common.retry)) }
                }
                else -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally).size(24.dp), strokeWidth = 2.dp)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (accounts.mayWork && accounts.hasWorkspace == true) Button(onClick = { store.leaveFor(TeamErrand.NEW_SESSION) }) { Text(l10n.t(Settings.teamNewSession)) }
            work?.firstOrNull()?.let { first ->
                OutlinedButton(onClick = {
                    store.leaveFor(when {
                        first.kind == WorkKind.PROJECT -> TeamErrand.SHARED_PROJECTS
                        // Sessions have no list of their own: a workspace's is it.
                        first.kind == WorkKind.SESSION && accounts.hasWorkspace == true -> TeamErrand.SHARED_SESSIONS
                        else -> TeamErrand.SHARED_TASKS
                    })
                }) { Text(l10n.t(Settings.teamWelcomeSeeAll)) }
            }
        }
    }
}

private const val SHARED_ROWS = 5

private fun WorkRef.route() = OrbitRoute(when (kind) { WorkKind.PROJECT -> Destination.PROJECT; WorkKind.SESSION -> Destination.SESSION; else -> Destination.TASK }, id)

@Composable
private fun SharedRow(work: WorkRef, person: String?, open: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val kind = l10n.t(when (work.kind) { WorkKind.PROJECT -> Settings.teamWelcomeProject; WorkKind.SESSION -> Settings.teamWelcomeSession; else -> Settings.teamWelcomeTask })
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = open).semantics(mergeDescendants = true) {}) {
        Column(Modifier.padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(work.title.ifEmpty { l10n.t(Settings.teamWelcomeUntitled) }, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOfNotNull(kind, person).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        HorizontalDivider()
    }
}

// A link into a team

/** How often somebody waiting on their answer is told whether they are in. */
private const val ANSWER_EVERY_MILLIS = 15_000L

/** The page of an invitation or of a team's link (board 4 ⑤ and ⑥): what it is for before any sign-in, then joining, or asking to and
 * what came of it. Nobody is in by the team's link: an owner or admin lets them in. */
@Composable
private fun TeamLinkPage(store: AccountsStore, link: TeamLink, server: ServerAddress, signedIn: Boolean, logout: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val email = LocalAccounts.current.user?.email ?: "…"
    val token = when (link) { is TeamLink.Invitation -> link.token; is TeamLink.Join -> link.token; is TeamLink.Mine -> null }
    val asks = link is TeamLink.Join
    var invitation by remember { mutableStateOf((link as? TeamLink.Mine)?.invitation) }
    var teamLink by remember { mutableStateOf<TeamLinkView?>(null) }
    var standing by remember { mutableStateOf<TeamJoinStanding?>(null) }
    var methods by remember { mutableStateOf<SignInMethods?>(null) }
    // Nothing more to do with it, and why.
    var over by remember { mutableStateOf<Pair<String, String>?>(null) }
    // It was sent to an address other than the one signed in.
    var isAnothers by remember { mutableStateOf(false) }
    var loadFailure by remember { mutableStateOf<String?>(null) }
    var failure by remember { mutableStateOf<Pair<String, String>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }

    /** Whether [error] is the end of this link, said on its own page. */
    fun refused(error: Exception): Boolean {
        val code = (error as? ApiError)?.code
        over = if (code == "TEAM_LINK_NOT_FOUND") l10n.t(Settings.teamAskGoneTitle) to l10n.t(Settings.teamAskGoneText) else TeamAccounts.InviteCopy.refusal(error, l10n)
        isAnothers = code == "TEAM_INVITE_OTHER_EMAIL"
        return over != null
    }
    LaunchedEffect(attempt) {
        loadFailure = null
        try {
            when (link) {
                is TeamLink.Mine -> Unit
                is TeamLink.Invitation -> invitation = store.links(server).invitation(link.token)
                is TeamLink.Join -> {
                    // Somebody who asked already is told what came of it, whether or not the link still works.
                    if (signedIn) standing = store.joining()?.joinStanding(link.token)
                    if (standing?.account == null && standing?.request == null) teamLink = store.links(server).link(link.token)
                }
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { if (!refused(e)) loadFailure = teamSentence(e) }
    }
    LaunchedEffect(Unit) { if (!signedIn) methods = store.signInMethods(server) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(standing?.request, lifecycle) {
        if (token == null || standing?.request?.declined != false) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) { delay(ANSWER_EVERY_MILLIS); quietly { store.joining()?.joinStanding(token) }?.let { standing = it } }
        }
    }

    fun run(title: String, work: suspend (AccountsApi) -> Unit) {
        val api = store.joining()
        if (api == null || busy) return
        busy = true; failure = null
        scope.launch {
            try { work(api) } catch (e: CancellationException) { throw e } catch (e: Exception) { if (!refused(e)) failure = l10n.t(title) to teamSentence(e) }
            busy = false
        }
    }
    fun enter(team: AccountSummary) = run(Settings.teamJoinFailed) { store.enter(team, TeamSetup.firstPage(team.role)) }
    fun join() = run(Settings.teamJoinFailed) { api ->
        val team = if (token == null) api.acceptMyInvite((link as TeamLink.Mine).invitation.id.orEmpty()) else api.acceptInvite(token)
        store.enter(team, TeamSetup.firstPage(team.role))
    }
    fun ask() = run(Settings.teamAskFailed) { api ->
        standing = try { api.askToJoin(token!!) } catch (e: ApiError) {
            // In already, or declined: that is what it says once read again.
            quietly { api.joinStanding(token!!) }?.takeIf { it.account != null || it.request != null } ?: throw e
        }
    }
    fun withdraw(id: String) = run(Settings.teamAskWithdrawFailed) { api ->
        try { api.withdrawJoin(id); standing = null } catch (e: ApiError) { quietly { api.joinStanding(token!!) }?.let { standing = it }; throw e } finally { attempt += 1 }
    }

    @Composable fun Primary(title: String, action: () -> Unit) =
        Button(onClick = action, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("team-link-action"), enabled = !busy) { BusyLabel(busy, title) }
    @Composable fun Said(text: String) = Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    @Composable fun Hint(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    @Composable fun Title(text: String) = Text(text, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), textAlign = TextAlign.Center)
    @Composable fun Head(team: String, title: String) { AccountMark(teamNamed(team), 64.dp); Title(title) }
    @Composable fun Message(icon: Int, title: String, text: String) {
        Icon(painterResource(icon), null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Title(title); Said(text)
    }
    fun invitedBy(name: String?) = listOfNotNull(name?.let { l10n.t(Settings.teamJoinInvited, mapOf("name" to it)) }, l10n.t(Settings.teamJoinWhat).takeIf { !signedIn }).joinToString(" ")
    @Composable fun SignedIn(title: String, action: () -> Unit) {
        listOf(Settings.teamJoinSees, Settings.teamJoinDoesNotSee).forEach { fact -> TeamCard { Text(l10n.t(fact)) } }
        failure?.let { Problem(it.first, it.second) }
        Primary(title, action)
        Hint(l10n.t(Settings.teamJoinAs, mapOf("email" to email)))
        Row {
            // An invitation to the reader's own address is nobody else's.
            if (token != null) TextButton(onClick = { store.signInForLink(logout) }, enabled = !busy) { Text(l10n.t(Settings.teamJoinOtherAccount)) }
            TextButton(onClick = store::back, enabled = !busy) { Text(l10n.t(Settings.teamJoinNotNow)) }
        }
    }
    @Composable fun SignedOut(title: String) {
        Primary(l10n.t(title)) { store.signInForLink(logout) }
        methods?.let { Hint(l10n.t(TeamSetup.signupLine(it))) }
    }

    PageFrame(store::back, centred = true) {
        val ended = over
        val unread = loadFailure
        val invited = invitation
        val joined = standing?.account
        val request = standing?.request
        val asked = teamLink
        when {
            ended != null -> {
                Message(R.drawable.ic_mail, ended.first, ended.second)
                if (isAnothers) Primary(l10n.t(Settings.teamJoinOtherAccount)) { store.signInForLink(logout) }
                OutlinedButton(onClick = store::back, Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(l10n.t(if (isAnothers) Settings.teamJoinNotNow else Settings.teamAskHome)) }
            }
            unread != null -> {
                Message(R.drawable.ic_warning, l10n.t(if (asks) Settings.teamAskLoadFailed else Settings.teamJoinLoadFailed), unread)
                Primary(l10n.t(Common.retry)) { attempt += 1 }
            }
            invited != null -> {
                Head(invited.teamName, l10n.t(Settings.teamJoinTitle, mapOf("team" to invited.teamName)))
                invitedBy(invited.invitedBy).takeIf { it.isNotEmpty() }?.let { Said(it) }
                Said(l10n.t(TeamSetup.joinsAs(invited.role)))
                if (signedIn) SignedIn(l10n.t(Settings.teamJoinAction, mapOf("team" to invited.teamName)), ::join)
                else { Said(l10n.t(Settings.teamJoinAddress, mapOf("email" to invited.email))); SignedOut(Settings.teamJoinSignIn) }
            }
            joined != null -> {
                Head(joined.name, l10n.t(Settings.teamAskIn, mapOf("team" to joined.name)))
                failure?.let { Problem(it.first, it.second) }
                Primary(l10n.t(Settings.teamAskOpen, mapOf("team" to joined.name))) { enter(joined) }
            }
            request != null -> {
                Head(request.teamName, l10n.t(if (request.declined) Settings.teamAskDeclinedTitle else Settings.teamAskedTitle, mapOf("team" to request.teamName)))
                Said(l10n.t(if (request.declined) Settings.teamAskDeclinedText else Settings.teamAskedText))
                failure?.let { Problem(it.first, it.second) }
                Primary(l10n.t(Settings.teamAskHome), store::back)
                if (!request.declined) {
                    Hint(l10n.t(Settings.teamJoinAs, mapOf("email" to email)))
                    TextButton(onClick = { withdraw(request.id) }, enabled = !busy) { Text(l10n.t(Settings.teamAskWithdraw)) }
                }
            }
            asked != null -> {
                Head(asked.teamName, l10n.t(if (signedIn) Settings.teamAskTitle else Settings.teamJoinTitle, mapOf("team" to asked.teamName)))
                invitedBy(asked.invitedBy).takeIf { it.isNotEmpty() }?.let { Said(it) }
                Said(l10n.t(Settings.teamAskHow))
                if (signedIn) SignedIn(l10n.t(Settings.teamAskAction), ::ask) else SignedOut(Settings.teamAskSignIn)
            }
            else -> CircularProgressIndicator(Modifier.padding(top = 80.dp))
        }
    }
}
