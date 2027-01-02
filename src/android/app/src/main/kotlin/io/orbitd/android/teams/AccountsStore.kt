package io.orbitd.android.teams

import android.os.SystemClock
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import io.orbitd.android.cards.failureReason
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.DataKind
import io.orbitd.android.core.auth.SessionChanged
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.protocol.SignInMethods
import io.orbitd.android.core.protocol.User
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountInvite
import io.orbitd.android.core.teams.AccountInviteSent
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountMembers
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.core.teams.AccountsApi
import io.orbitd.android.core.teams.MoveRequest
import io.orbitd.android.core.teams.PushAsMe
import io.orbitd.android.core.teams.PushAsMeAnswer
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.WorkStanding
import io.orbitd.android.core.teams.TeamInvitation
import io.orbitd.android.core.teams.TeamJoinRequest
import io.orbitd.android.core.teams.TeamLink
import io.orbitd.android.core.teams.TeamLinksApi
import io.orbitd.android.core.teams.TeamPage
import io.orbitd.android.core.teams.TeamSetup
import io.orbitd.android.core.teams.WaitingApproval
import io.orbitd.android.core.teams.WorkKind
import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The accounts the person is in, the one this app shows, and what a team needs beside its lists: its people, the reader's own choices
 * there, and the cards that wait on them (docs/team-design.md, docs/mocks/team-accounts; iOS `AccountsModel`). The default is a person
 * in no team, before the accounts are read. */
data class AccountsState(
    val all: List<AccountSummary> = emptyList(),
    val handle: SessionHandle? = null,
    val user: User? = null,
    val members: AccountMembers? = null,
    val visibilityDefault: WorkVisibility? = null,
    val pushAsMe: PushAsMe? = null,
    /** Every approval waiting on the reader in this team, the ones in conversations they do not see among them. */
    val waiting: List<WaitingApproval> = emptyList(),
    /** The tasks members ask to take out of the team; read for an Admin or Owner alone. */
    val moveRequests: List<MoveRequest> = emptyList(),
    /** The people who ask to join by the team's link, for an Admin or Owner to answer. */
    val joinRequests: List<TeamJoinRequest> = emptyList(),
    /** The team's own link, as an Admin or Owner last read or made it; [joinLinkRead] tells none from not read yet. */
    val joinLink: String? = null,
    val joinLinkRead: Boolean = false,
    /** Whether anything at all is shared with the team. Asked for an Admin or Owner, until it is. */
    val anyShared: Boolean? = null,
    /** Whether the team has a workspace, as the shell last read them. */
    val hasWorkspace: Boolean? = null,
    /** The invitations sent to the reader's own address. */
    val myInvites: List<TeamInvitation> = emptyList(),
    /** Whose sessions the workspaces' lists show, in a team. Every list opens on Mine. */
    val sessionScope: WorkScope = WorkScope.MINE,
) {
    /** The team this app is in; null in the person's own account. */
    val actingId: String? get() = handle?.account?.accountId
    val current: AccountSummary? get() = TeamAccounts.current(all, actingId)
    val team: AccountSummary? get() = current?.takeIf { it.isTeam }
    /** Whether the person has more than their own account. One who does not sees no chip and no colour anywhere. */
    val several: Boolean get() = all.size > 1
    /** What the reader may do here. In their own account everything, as before there were teams. */
    val role: AccountRole get() = team?.role ?: AccountRole.OWNER
    /** Whether the machines, keys, workspaces and members here are the reader's to change. */
    val manages: Boolean get() = role >= AccountRole.ADMIN
    /** Whether the reader may start and change work here: everybody but a team's viewer. */
    val mayWork: Boolean get() = role >= AccountRole.MEMBER
    /** Whether the reader may pause or resume a project (`assertInCharge` on the server). */
    fun mayDecide(standing: WorkStanding?) = TeamAccounts.mayDecide(standing, role, reader)
    val waitingElsewhere: Int get() = TeamAccounts.others(all, current).sumOf { it.waiting }
    /** Whether the way to the accounts says something is waiting there: in another, or somebody to let in, or an invitation. */
    val calls: Boolean get() = waitingElsewhere > 0 || (current?.joinRequests ?: 0) > 0 || myInvites.isNotEmpty()
    /** How far the team is set up, for the Owners and Admins who can finish it: null for anybody else. */
    val progress: TeamSetup.Progress? get() = team?.takeIf { manages }?.let { TeamSetup.Progress(it.memberCount > 1, hasWorkspace, anyShared) }
    /** The cards that have nowhere else to be answered: the reader does not see their conversation. */
    val waitingOutOfSight: List<WaitingApproval> get() = waiting.filter { it.sessionTitle == null }
    /** What Waiting on you holds in a team. A viewer decides nothing, so nothing waits on them. */
    val waitingCount: Int get() = (if (pushAsMe?.ask == true) 1 else 0) + waitingOutOfSight.size + moveRequests.size + joinRequests.size
    val reader: TeamAccounts.Reader? get() = team?.let { TeamAccounts.Reader(user?.id, it.name, members) }

    /** What an empty Team list says; null on Mine, and in the reader's own account. */
    fun nothingShared(noun: String, scope: WorkScope): String? =
        if (scope == WorkScope.TEAM) team?.let { TeamAccounts.nothingShared(noun, it.name) } else null
}

val LocalAccounts = compositionLocalOf { AccountsState() }
/** What changes them; null where a page is drawn without the app's shell. */
val LocalAccountsStore = staticCompositionLocalOf<AccountsStore?> { null }

/** Where the shell goes once it shows [handle]'s account: a page of its own, or a [link] as it arrived. */
data class AccountArrival(val handle: SessionHandle, val route: OrbitRoute? = null, val link: String? = null)

/** What one of the team's pages asks of the shell under it. */
enum class TeamErrand { SET_UP_WORKSPACE, NEW_SESSION, SHARED_SESSIONS, SHARED_PROJECTS, SHARED_TASKS }

/** What came of inviting several people at once. */
data class Invited(val sent: Int = 0,
    /** Invited, but Orbit could not email them: whoever invites sends the link, which is shown this once. */
    val links: List<AccountInviteSent> = emptyList(),
    val refused: List<String> = emptyList(), val stopped: String? = null,
    /** The addresses that were not invited, for another try. */
    val left: List<String> = emptyList())

/** What a write answers: null once done, else why it was not. */
sealed interface TeamResult<out T> {
    data class Done<T>(val value: T) : TeamResult<T>
    data class Refused(val message: String) : TeamResult<Nothing>
}

/** One for the whole process, pointed at a new handle on each change of account ([enter]). Used from the main thread. */
class AccountsStore(private val session: AuthSession, private val scope: CoroutineScope,
    /** Who sees a piece of work, or who is in charge of it, was changed here: what says so is read again. */
    private val workChanged: () -> Unit = {},
    private val now: () -> Long = SystemClock::elapsedRealtime) {
    private val mutable = MutableStateFlow(AccountsState())
    val state = mutable.asStateFlow()
    private val arriving = MutableStateFlow<AccountArrival?>(null)
    val arrival = arriving.asStateFlow()
    /** The accounts' sheet is up. */
    var switching by mutableStateOf(false)
    /** Whether the accounts' sheet opens directly on Waiting on you (e.g. from a hidden-session approval alert). */
    var switchingWaiting by mutableStateOf(false)
        private set

    fun openSwitcher() { switchingWaiting = false; switching = true }
    fun openWaiting() { switchingWaiting = true; switching = true }
    fun closeSwitcher() { switching = false; switchingWaiting = false }
    /** The pages that make a team or welcome somebody to one, over the whole app (`TeamPages.kt`): the last is on screen. */
    var pages by mutableStateOf<List<TeamPage>>(emptyList())
        private set
    /** The link somebody opened to get into a team, over the whole app until it is answered. It is kept through a sign-in. */
    var link by mutableStateOf<TeamLink?>(null)
        private set
    /** Signed out, that link's page gave way to the sign-in, and comes back after it. */
    var linkSigningIn by mutableStateOf(false)
        private set
    /** The next session's draft starts shared with the team: Get started's third line. */
    var sharesNextDraft = false
    /** The next list of tasks or projects opens on what the team shares. */
    var opensShared by mutableStateOf(false)
    var errand by mutableStateOf<TeamErrand?>(null)
    /** What the next account opens on, as [say]. */
    private var then: TeamPage? = null
    /** The account whose landing was looked at already. */
    private var landed: SessionHandle? = null
    private var notBefore = 0L
    /** What the next account opens with: a change of account clears the toasts of the one left. */
    private var say: (() -> Unit)? = null

    /** The app shows [handle]'s account. What was read of the last one goes; the accounts themselves stay, for the same person. */
    fun enter(handle: SessionHandle, user: User) {
        if (state.value.handle === handle) { mutable.update { it.copy(user = user) }; return }
        mutable.update { if (it.user != null && ObjectId.same(it.user.id, user.id)) AccountsState(it.all, handle, user, myInvites = it.myInvites)
            else AccountsState(handle = handle, user = user) }
        say?.invoke(); say = null
        pages = listOfNotNull(then); then = null
        opensShared = false; errand = null
        scope.launch {
            // What the last launch knew, until this one's read answers.
            if (state.value.all.isEmpty()) try {
                val saved = session.readData(handle, DataKind.CACHE, CACHE_KEY)?.let { Wire.decode(it, accounts) }
                if (saved != null) at(handle) { if (it.all.isEmpty()) it.copy(all = saved) else it }
            } catch (e: CancellationException) { throw e } catch (_: Exception) { /* The read below says. */ }
            load()
        }
    }

    /** Signed out: the next person here may be somebody else. */
    fun clear() {
        mutable.value = AccountsState()
        arriving.value = null
        say = null
        closeSwitcher()
        pages = emptyList(); then = null
    }

    /** Keeps the accounts current while [live], the app being in front: a minute apart. */
    suspend fun follow(live: Flow<Boolean>) = live.collectLatest { on ->
        while (on) { if (now() >= notBefore) load(); delay(POLL_MILLIS) }
    }

    /** The accounts, and in a team its people and the reader's own part. */
    suspend fun load(): Boolean {
        val handle = state.value.handle ?: return false
        notBefore = now() + EVERY_MILLIS
        val read = quietly { AccountsApi(session, handle).accounts() }
        if (read == null || state.value.handle !== handle) {
            // Without the list there is no account row and no way to a team, so a miss is not left for the minute.
            notBefore = minOf(notBefore, now() + AFTER_MISS_MILLIS)
            return false
        }
        val was = state.value.team
        at(handle) { it.copy(all = read) }
        quietly { session.writeData(handle, DataKind.CACHE, CACHE_KEY, Wire.json.encodeToString(accounts, read).encodeToByteArray()) }
        // A server from before these answers 404, and the last answer stays.
        quietly { AccountsApi(session, handle).myInvites() }?.let { mine -> at(handle) { it.copy(myInvites = mine) } }
        if (handle.account.accountId != null && read.none { it.isAccount(handle.account.accountId) }) lost(handle, was?.name)
        else if (state.value.team != null) { loadTeam(); loadAnyShared() }
        return true
    }

    suspend fun loadTeam() {
        val handle = state.value.handle ?: return
        if (state.value.team == null) return
        val api = AccountsApi(session, handle)
        quietly { api.members() }?.let { people -> at(handle) { it.copy(members = people) } }
        // A viewer creates nothing, answers nothing and pushes nothing.
        if (state.value.role == AccountRole.VIEWER) return
        val push = quietly { api.pushAsMe() }
        val cards = quietly { api.approvalsWaitingOnYou() }
        val moves = if (state.value.manages) quietly { api.moveRequests() } else emptyList()
        val asking = if (state.value.manages) quietly { api.joinRequests() } else emptyList()
        at(handle) { it.copy(pushAsMe = push ?: it.pushAsMe, waiting = cards ?: it.waiting, moveRequests = moves ?: it.moveRequests,
            joinRequests = asking ?: it.joinRequests) }
    }

    suspend fun loadJoinLink() {
        val handle = managed() ?: return
        // None is an answer too, so the read is told from its failure here.
        try { AccountsApi(session, handle).joinLink().let { link -> at(handle) { it.copy(joinLink = link, joinLinkRead = true) } } }
        catch (_: SessionChanged) {} catch (e: CancellationException) { throw e } catch (_: Exception) { /* Read again with the page. */ }
    }

    /** A kind at a time, so a team at work answers with its first; once something is shared, it is not asked again. */
    private suspend fun loadAnyShared() {
        val handle = managed()?.takeIf { state.value.anyShared != true } ?: return
        val api = AccountsApi(session, handle)
        quietly { listOf(WorkKind.SESSION, WorkKind.TASK, WorkKind.PROJECT).any { api.shared(it, 1).isNotEmpty() } }
            ?.let { shared -> at(handle) { it.copy(anyShared = shared) } }
    }

    private fun managed(): SessionHandle? = state.value.let { now -> now.handle.takeIf { now.team != null && now.manages } }

    /** The newest of what the members shared, [limit] of each kind: projects, sessions, tasks. Null where it could not be read. */
    suspend fun sharedWork(limit: Int): List<WorkRef>? {
        val handle = state.value.handle ?: return null
        val api = AccountsApi(session, handle)
        return quietly { coroutineScope { listOf(WorkKind.PROJECT, WorkKind.SESSION, WorkKind.TASK).map { async { api.shared(it, limit) } }.awaitAll().flatten() } }
    }

    suspend fun loadVisibilityDefault() {
        val handle = state.value.handle ?: return
        if (state.value.team == null) return
        quietly { AccountsApi(session, handle).visibilityDefault() }?.let { read -> at(handle) { it.copy(visibilityDefault = read) } }
    }

    fun show(scope: WorkScope) = mutable.update { it.copy(sessionScope = scope) }

    // The pages over the app

    fun showsPages(auth: AuthState): Boolean = when (auth) {
        is AuthState.SignedIn -> link != null || pages.isNotEmpty()
        is AuthState.SignedOut -> link != null && !linkSigningIn
        else -> false
    }
    fun open(page: TeamPage) { switching = false; pages = pages + page }
    /** The request to join a notification is about, which [TeamPage.WAITING] opens on. */
    var joinRequest by mutableStateOf<String?>(null)
        private set
    /** Only a team has requests to join. */
    fun openJoinRequest(id: String) { if (state.value.actingId != null) { joinRequest = id; open(TeamPage.WAITING) } }
    fun open(to: TeamLink) { switching = false; linkSigningIn = false; link = to }
    /** Back from the page on screen. */
    fun back() { if (link != null) link = null else pages = pages.dropLast(1) }
    /** The app goes elsewhere: a notification, a link to a page, something shared to it. */
    fun leavePages() { pages = emptyList(); if (state.value.handle != null) link = null }

    /** Out to the sign-in with the link kept: its page is back once somebody is in. */
    fun signInForLink(logout: () -> Unit) { linkSigningIn = true; if (state.value.handle != null) logout() }

    /** From one of the pages to a page of the shell under it. */
    fun leaveFor(what: TeamErrand) { leavePages(); errand = what }
    fun leaveFor(route: OrbitRoute) { leavePages(); state.value.handle?.let { arrive(it, route, null) } }

    /** What the shell found in the account it opened. A team with no workspace opens on what it needs next, or, for who cannot give it
     * that, on what it shares; once, and not over a page somebody opened. */
    fun landed(handle: SessionHandle, hasWorkspace: Boolean, atHome: Boolean) {
        val now = state.value
        if (now.handle !== handle) return
        at(handle) { it.copy(hasWorkspace = hasWorkspace) }
        if (now.team == null || landed === handle) return
        landed = handle
        if (!hasWorkspace && atHome && pages.isEmpty()) pages = listOf(if (now.manages) TeamPage.GET_STARTED else TeamPage.WELCOME)
    }

    /** Into a team just made or joined, on [page]. The answer itself is enough to open it, whatever the list says. */
    suspend fun enter(team: AccountSummary, page: TeamPage?) {
        load()
        switchTo(state.value.all.firstOrNull { it.isAccount(team.id) } ?: team, page = page)
    }

    // Which account

    /** Puts [account] on screen, at [route] or [link] where it is opened for one, or under [page]. */
    fun switchTo(account: AccountSummary, route: OrbitRoute? = null, link: String? = null, page: TeamPage? = null) {
        val from = state.value.handle ?: return
        scope.launch {
            if (account.id != state.value.current?.id) {
                say = { OrbitToasts.show(TeamAccounts.switched(account)) }
                then = page
                val opened = quietly { session.switchAccount(from, account.id.takeIf { account.isTeam }) }
                if (opened == null) { say = null; then = null; leavePages() } else { this@AccountsStore.link = null; arrive(opened, route, link) }
            } else {
                leavePages(); pages = listOfNotNull(page)
                arrive(from, route, link)
            }
        }
    }

    /** Opens [link] in the account [id], which a notification names: a team's, or the person's own by theirs. */
    fun openIn(id: String, link: String) {
        val here = state.value
        fun own(account: AccountSummary) = !account.isTeam && (account.isAccount(id) || ObjectId.same(here.user?.id, id))
        val shown = if (here.actingId == null) ObjectId.same(here.user?.id, id) || here.all.any(::own) else ObjectId.same(here.actingId, id)
        if (shown) here.handle?.let { arrive(it, null, link) } else openIn(link) { own(it) || it.isTeam && it.isAccount(id) }
    }

    fun openIn(link: String, match: (AccountSummary) -> Boolean) {
        scope.launch {
            if (state.value.all.none(match)) load()
            state.value.all.firstOrNull(match)?.let { switchTo(it, link = link) }
                ?: OrbitToasts.show(TeamAccounts.NOT_A_MEMBER, tone = ToastTone.ERROR)
        }
    }

    private fun arrive(handle: SessionHandle, route: OrbitRoute?, link: String?) {
        if (route != null || link != null) arriving.value = AccountArrival(handle, route, link)
    }
    fun arrived(arrival: AccountArrival) { arriving.compareAndSet(arrival, null) }

    /** The reader is no longer in [handle]'s team: back to their own account, with nothing read of the team kept on this device. */
    suspend fun lost(handle: SessionHandle, named: String? = null) {
        if (state.value.handle !== handle || handle.account.accountId == null) return
        val team = named ?: state.value.team?.name
        val own = state.value.all.firstOrNull { !it.isTeam }
        closeSwitcher()
        say = { OrbitToasts.show(TeamAccounts.lost(team), subtitle = own?.let(TeamAccounts::switched), tone = ToastTone.INFO) }
        if (quietly { session.leaveAccount(handle) } == null) say = null
    }

    suspend fun leave(): String? {
        val handle = state.value.handle ?: return SIGNED_OUT
        val team = state.value.team ?: return null
        write { it.leave() }?.let { return it }
        lost(handle, team.name)
        return null
    }

    // Writes: each answers null once done, else why it was not.

    suspend fun createTeam(name: String, key: String): TeamResult<AccountSummary> = attempt { it.create(name, key) }

    /** The person's side of a link into a team; null signed out. Its errors are the caller's to read: a refusal has words of its own. */
    fun joining(): AccountsApi? = state.value.handle?.let { AccountsApi(session, it) }
    /** What a link says it is for, asked with no sign-in of [server]. */
    fun links(server: ServerAddress) = TeamLinksApi { session.requestPublic(server, it) }
    suspend fun signInMethods(server: ServerAddress): SignInMethods? = quietly { session.signInMethods(server) }

    suspend fun setVisibilityDefault(visibility: WorkVisibility): String? {
        val userId = state.value.user?.id ?: return SIGNED_OUT
        val before = state.value.visibilityDefault
        mutable.update { it.copy(visibilityDefault = visibility) }
        return write { it.setVisibilityDefault(visibility, userId) }?.also { mutable.update { now -> now.copy(visibilityDefault = before) } }
    }

    suspend fun answerPushAsMe(answer: PushAsMeAnswer): String? = write { api ->
        val saved = api.answerPushAsMe(answer)
        mutable.update { it.copy(pushAsMe = saved) }
    }

    suspend fun decide(card: WaitingApproval, allow: Boolean): String? =
        write { it.decide(card.id, buildJsonObject { put("behavior", if (allow) "allow" else "deny") }) }.also { loadTeam() }
    suspend fun answerMove(request: MoveRequest, approve: Boolean): String? = write { it.answerMove(request.id, approve) }.also { loadTeam() }
    suspend fun rename(name: String): String? = write(thenRead = true) { it.rename(name) }
    suspend fun invite(email: String, role: AccountRole): TeamResult<AccountInviteSent> =
        attempt { api -> api.invite(email, role).also { loadTeam() } }
    /** Invites one address after another. One refused does not stop the rest; what would refuse them all does. */
    suspend fun invite(emails: List<String>, role: AccountRole): Invited {
        val handle = state.value.handle ?: return Invited(stopped = SIGNED_OUT, left = emails)
        val api = AccountsApi(session, handle)
        var outcome = Invited()
        for ((index, email) in emails.withIndex()) {
            try {
                val sent = api.invite(email, role)
                outcome = if (sent.emailQueued) outcome.copy(sent = outcome.sent + 1) else outcome.copy(links = outcome.links + sent)
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                if (TeamSetup.stopsAll(e)) { outcome = outcome.copy(stopped = teamSentence(e), left = outcome.left + emails.drop(index)); break }
                outcome = outcome.copy(refused = outcome.refused + "$email: ${teamSentence(e)}", left = outcome.left + email)
            }
        }
        loadTeam()
        return outcome
    }
    /** The team's link, made the first time it is asked for. */
    suspend fun makeJoinLink(replace: Boolean = false): TeamResult<String?> =
        attempt { api -> api.makeJoinLink(replace).also { link -> mutable.update { it.copy(joinLink = link, joinLinkRead = true) } } }
    suspend fun endJoinLink(): String? = write { api -> api.endJoinLink(); mutable.update { it.copy(joinLink = null) } }
    /** Lets somebody in with [role]; with none, declines. The first answer counts, so the list is read again either way. */
    suspend fun answerJoin(request: TeamJoinRequest, role: AccountRole?): String? = write { it.answerJoin(request.id, role) }.also { load() }
    suspend fun revoke(invite: AccountInvite): String? = write(thenRead = true) { it.revokeInvite(invite.id) }
    suspend fun setRole(role: AccountRole, member: AccountMember): String? = write(thenRead = true) { it.setRole(member.userId, role) }
    suspend fun remove(member: AccountMember): String? = write(thenRead = true) { it.removeMember(member.userId) }
    suspend fun setVisibility(work: WorkRef, visibility: WorkVisibility): String? = changeWork { it.setVisibility(work, visibility) }
    suspend fun putInCharge(work: WorkRef, member: AccountMember): String? = changeWork { it.putInCharge(work, member.userId) }
    private suspend fun changeWork(work: suspend (AccountsApi) -> Unit): String? = write(work = work).also { if (it == null) workChanged() }

    private suspend fun write(thenRead: Boolean = false, work: suspend (AccountsApi) -> Unit): String? =
        when (val result = attempt { work(it); if (thenRead) load() }) {
            is TeamResult.Done -> null
            is TeamResult.Refused -> result.message
        }

    private suspend fun <T> attempt(work: suspend (AccountsApi) -> T): TeamResult<T> {
        val handle = state.value.handle ?: return TeamResult.Refused(SIGNED_OUT)
        return try { TeamResult.Done(work(AccountsApi(session, handle))) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { TeamResult.Refused(teamSentence(e)) }
    }

    private fun at(handle: SessionHandle, change: (AccountsState) -> AccountsState) =
        mutable.update { if (it.handle === handle) change(it) else it }

    private companion object {
        const val CACHE_KEY = "accounts-v1"
        const val EVERY_MILLIS = 60_000L
        const val AFTER_MISS_MILLIS = 10_000L
        const val POLL_MILLIS = 5_000L
        const val SIGNED_OUT = "You're signed out."
        val accounts = ListSerializer(AccountSummary.serializer())
    }
}

/** What a team says of a refusal, else the server's own sentence as it wrote it, and a reason of the client's as one. */
internal fun teamSentence(error: Throwable): String {
    TeamAccounts.refusal(error)?.let { return it }
    val said = failureReason(error, OrbitL10n(UiLanguage.EN)).replaceFirstChar(Char::uppercase)
    return if (said.lastOrNull() in setOf('.', '!', '?')) said else "$said."
}

/** A read nobody waits for an error of. A change of account under it ends the read, not the coroutine that asked. */
internal suspend fun <T> quietly(work: suspend () -> T): T? =
    try { work() } catch (_: SessionChanged) { null } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
