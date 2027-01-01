package io.orbitd.android.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.guests.GuestSession
import io.orbitd.android.core.guests.guestSession
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.teams.AccountsApi
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.coroutines.CancellationException

@Composable
fun SessionDestination(app: OrbitApplication, handle: SessionHandle, route: OrbitRoute, api: DirectoryApi, data: DirectoryData,
    open: (OrbitRoute) -> Unit, listedElsewhere: (String) -> Boolean = { false }, swap: (OrbitRoute) -> Unit = open, leave: () -> Unit = {}) {
    val id = route.id ?: return
    val listed = remember(data.sessions, id) {
        data.sessions.values.any { rows -> rows.any { ObjectId.same(it.id, id) } } ||
            listedElsewhere(id) || app.realtime.isSeededCreatedSession(handle, id)
    }
    var kind by remember(id) { mutableStateOf<SessionKind?>(if (listed) SessionKind.Conversation else null) }
    LaunchedEffect(id, listed) {
        if (listed) { kind = SessionKind.Conversation; return@LaunchedEffect }
        if (kind != null) return@LaunchedEffect
        kind = try { if (LandingSessionModel.isLanding(api.objectRead(listOf("sessions", id)))) SessionKind.Landing else SessionKind.Conversation }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) {
            if (failure is ApiError && failure.status in setOf(403, 404)) {
                guestKind(app, handle, id)
                    ?: waitingApprovalKind(app, handle, id)
                    ?: SessionKind.Conversation
            } else SessionKind.Conversation
        }
    }
    when (val shown = kind) {
        null -> Box(Modifier.fillMaxSize().testTag("session-opening"), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        SessionKind.Landing -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(LocalOrbitL10n.current.t(Sessions.transcriptLandingGone))
        }
        SessionKind.WaitingApproval -> LaunchedEffect(id) {
            // The session is hidden from this member, while an approval in it still waits on them:
            // open Waiting on you where they can answer it, never an error page.
            leave()
            app.accounts.openWaiting()
        }
        SessionKind.Conversation -> SessionReader(app, handle, route, api, data, open, leave, swap)
        is SessionKind.Guest -> GuestSessionPage(app, handle, route, id, shown.root)
    }
}

/** The guest door's answer for [id], when it has one: the root the guest view opens on. */
private suspend fun guestKind(app: OrbitApplication, handle: SessionHandle, id: String): SessionKind? =
    try { SessionKind.Guest(app.session.guestSession(handle, id)) }
    catch (cancel: CancellationException) { throw cancel }
    catch (_: Exception) { null }

/** Whether [id] is a hidden team session with an approval still waiting on this member (`GET /account/approvals`). */
private suspend fun waitingApprovalKind(app: OrbitApplication, handle: SessionHandle, id: String): SessionKind? =
    if (handle.account.accountId == null) null else try {
        val waiting = AccountsApi(app.session, handle).approvalsWaitingOnYou()
        if (waiting.any { ObjectId.same(it.sessionId, id) }) SessionKind.WaitingApproval else null
    } catch (cancel: CancellationException) { throw cancel }
    catch (_: Exception) { null }

private sealed interface SessionKind {
    data object Conversation : SessionKind
    data object Landing : SessionKind
    data object WaitingApproval : SessionKind
    data class Guest(val root: GuestSession) : SessionKind
}
