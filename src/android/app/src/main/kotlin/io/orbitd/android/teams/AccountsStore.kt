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
import io.orbitd.android.core.auth.DataKind
import io.orbitd.android.core.auth.SessionChanged
import io.orbitd.android.core.auth.SessionHandle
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
import io.orbitd.android.core.teams.WaitingApproval
import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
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
    val waitingElsewhere: Int get() = TeamAccounts.others(all, current).sumOf { it.waitingCount }
    /** The cards that have nowhere else to be answered: the reader does not see their conversation. */
    val waitingOutOfSight: List<WaitingApproval> get() = waiting.filter { it.sessionTitle == null }
    /** What Waiting on you holds in a team. A viewer decides nothing, so nothing waits on them. */
    val waitingCount: Int get() = (if (pushAsMe?.ask == true) 1 else 0) + waitingOutOfSight.size + moveRequests.size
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
    /** The token of the invitation a link opened, over the whole app; signed out it waits for the sign-in. */
    var invite by mutableStateOf<String?>(null)
    private var notBefore = 0L
    /** What the next account opens with: a change of account clears the toasts of the one left. */
    private var say: (() -> Unit)? = null

    /** The app shows [handle]'s account. What was read of the last one goes; the accounts themselves stay, for the same person. */
    fun enter(handle: SessionHandle, user: User) {
        if (state.value.handle === handle) { mutable.update { it.copy(user = user) }; return }
        mutable.update { AccountsState(if (it.user != null && ObjectId.same(it.user.id, user.id)) it.all else emptyList(), handle, user) }
        say?.invoke(); say = null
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
        switching = false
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
        if (handle.account.accountId != null && read.none { it.isAccount(handle.account.accountId) }) lost(handle, was?.name)
        else if (state.value.team != null) loadTeam()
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
        at(handle) { it.copy(pushAsMe = push ?: it.pushAsMe, waiting = cards ?: it.waiting, moveRequests = moves ?: it.moveRequests) }
    }

    suspend fun loadVisibilityDefault() {
        val handle = state.value.handle ?: return
        if (state.value.team == null) return
        quietly { AccountsApi(session, handle).visibilityDefault() }?.let { read -> at(handle) { it.copy(visibilityDefault = read) } }
    }

    fun show(scope: WorkScope) = mutable.update { it.copy(sessionScope = scope) }

    // Which account

    /** Puts [account] on screen, at [route] or [link] where it is opened for one. */
    fun switchTo(account: AccountSummary, message: String? = null, route: OrbitRoute? = null, link: String? = null) {
        val from = state.value.handle ?: return
        scope.launch {
            if (account.id != state.value.current?.id) {
                say = { OrbitToasts.show(message ?: TeamAccounts.switched(account)) }
                val opened = quietly { session.switchAccount(from, account.id.takeIf { account.isTeam }) }
                if (opened == null) say = null else arrive(opened, route, link)
            } else arrive(from, route, link)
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
        switching = false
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

    suspend fun createTeam(name: String): TeamResult<AccountSummary> = attempt { api -> api.create(name).also { load() } }

    /** Joins the team and shows it. The error is the caller's to read: a refused invitation says why in its own words. */
    suspend fun acceptInvite(token: String, l10n: OrbitL10n): Throwable? {
        val handle = state.value.handle ?: return IllegalStateException(SIGNED_OUT)
        return try {
            val team = AccountsApi(session, handle).acceptInvite(token)
            load()
            switchTo(state.value.all.firstOrNull { it.id == team.id } ?: team, TeamAccounts.InviteCopy.joined(team.name, l10n))
            null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { e }
    }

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
