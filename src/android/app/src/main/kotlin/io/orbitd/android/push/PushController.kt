package io.orbitd.android.push

import io.orbitd.android.core.i18n.generated.Notifications
import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.realtime.RealtimeStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import io.orbitd.android.navigation.ObjectId

/** One process-owned coordinator. Business state always stays in the authenticated REST/SSE stores. */
class PushController(
    private val app: Application,
    private val session: AuthSession,
    private val realtime: RealtimeStore,
    private val scope: CoroutineScope,
    private val tokenSource: PushTokenSource = FirebaseTokenSource(app),
) : Application.ActivityLifecycleCallbacks {
    val notifications = PushNotifications(app)
    private val storage = PushStorage(File(app.noBackupFilesDir, "push"))
    val registration = PushRegistration(session, storage, app.packageName, {
        notifications.clear()
    }, locale = { io.orbitd.android.i18n.OrbitL10nStore.of(app).language.value })
    val configured: Boolean get() = tokenSource.available
    val signedIn = session.state.map { it is AuthState.SignedIn }.distinctUntilChanged()

    /** iOS asks at launch (NotificationManager.configure). Android 13+ shows nothing until asked, so
     * a configured build asks once per installation, in context: the first signed-in foreground.
     * A refusal is final here; asking again is the user's choice from NotificationSettings.
     * Main-thread safe: nothing is written until the system request has been answered. */
    fun claimPermissionPrompt(): Boolean = configured && Build.VERSION.SDK_INT >= 33 &&
        session.state.value is AuthState.SignedIn && !notifications.permitted() && !storage.permissionPrompted() &&
        permissionRequest.compareAndSet(false, true)
    private val permissionRequest = AtomicBoolean()

    /** The system request was shown and answered. A failed write only means asking once more later. */
    fun permissionPromptFinished() {
        scope.launch(Dispatchers.IO) { safely { storage.setPermissionPrompted() } }
        requestReconcile()
    }
    private val work = Mutex()
    private val refresh = Channel<Unit>(Channel.CONFLATED)
    /** Whether a reconcile asked for since the last one began reads the Open list ([requestReconcile]). */
    private val openWanted = AtomicBoolean()
    @Volatile private var foreground = false
    private var started = 0
    private val tokenRevision = AtomicLong()
    private val tokenWork = Mutex()

    fun start() {
        app.registerActivityLifecycleCallbacks(this)
        scope.launch {
            session.state.collect {
                safely { withContext(Dispatchers.IO) {
                    if (configured) registration.onAuthStateChanged()
                    else if (it != AuthState.Restoring) registration.beforeSignOut()
                } }
                if (it is AuthState.SignedIn) { fetchToken(); requestReconcile() }
            }
        }
        scope.launch {
            realtime.state.map { Triple(it.handle, it.invalidationRevision, it.session?.id) }.distinctUntilChanged().collect {
                if (foreground) {
                    safely { if (configured) registration.ensureRegistered() }
                    // An account event: each notification is checked against its own record, never against a second read of the
                    // Open list, which the store reads for the same event (docs/list-freshness-design.md D2).
                    refresh.trySend(Unit)
                }
            }
        }
        scope.launch(Dispatchers.IO) { for (ignored in refresh) safely { reconcile(openWanted.getAndSet(false)) } }
    }

    private fun fetchToken() {
        val revision = tokenRevision.get()
        tokenSource.requestToken { token ->
            scope.launch(Dispatchers.IO) { safely {
                tokenWork.withLock {
                    if (revision == tokenRevision.get()) {
                        if (registration.hasToken(token)) registration.ensureRegistered() else registration.updateToken(token)
                    }
                }
            } }
        }
        // Failed token acquisition is retried on the next foreground/sign-in; no blocking login dependency.
    }

    suspend fun tokenChanged(token: String): Boolean {
        if (!configured) return true
        val revision = tokenRevision.incrementAndGet()
        session.restore()
        tokenWork.withLock { if (revision == tokenRevision.get()) registration.updateToken(token) }
        return session.state.value !is AuthState.SignedIn || registration.activeBinding() != null
    }

    suspend fun beforeSignOut() = withContext(Dispatchers.IO) { tokenRevision.incrementAndGet(); registration.beforeSignOut() }

    /** false means authority could not be read yet; the bounded background worker may retry. */
    suspend fun receive(data: Map<String, String>): Boolean {
        if (!configured) return true
        session.restore()
        registration.onAuthStateChanged()
        return work.withLock {
            val message = PushMessage.parse(data) ?: return true
            if (!registration.accepts(message.registrationKey)) return true
            if (notifications.hasSeen(message)) return true
            refreshBusiness()
            if (message.type == PushType.SYNC) {
                // clearSessions/badge are hints, including zero/same-count changes. A delayed sync
                // must not erase a newer approval edge; re-read the owner state before removal.
                val complete = reconcileLocked()
                if (complete && registration.accepts(message.registrationKey)) notifications.remember(message)
                return complete
            }
            val handle = (session.state.value as? AuthState.SignedIn)?.handle ?: return true
            val result = PushAuthority(session, handle).check(message)
            if (!registration.accepts(message.registrationKey)) return true
            when (result) {
                PushCheck.ACTIVE -> {
                    if (foreground) {
                        // iOS lists every foreground alert in Notification Center without a banner. Here
                        // it stays in the tray silently; only the focused session's own approval, whose
                        // card is on screen, is left out. An approval elsewhere is noticed in the app from the Open snapshot, as
                        // anything that starts waiting on you is (`NeedsYouToasts`), not from the push.
                        val approval = message.payload.kind == "approval"
                        val focused = message.payload.sessionId != null &&
                            ObjectId.same(message.payload.sessionId, realtime.state.value.session?.id)
                        if (!(approval && focused)) {
                            notifications.show(message, data, silent = true)
                        }
                        notifications.remember(message)
                    } else if (notifications.show(message, data)) notifications.remember(message)
                    // A logout/token update may clear notifications while the system notify call runs.
                    if (!registration.accepts(message.registrationKey)) notifications.cancel(message)
                }
                PushCheck.STALE, PushCheck.MISSING, PushCheck.FORBIDDEN -> {
                    notifications.cancel(message); notifications.remember(message)
                }
                PushCheck.UNKNOWN -> return false // Offline cannot authorize a new actionable banner.
            }
            true
        }
    }

    /** An owner request put off with Later is due: its notification comes back, as an alert, while the request still waits on the owner
     * and its binding is this device's. */
    suspend fun repost(data: Map<String, String>, l10n: io.orbitd.android.core.i18n.OrbitL10n = io.orbitd.android.i18n.OrbitL10nStore.of(app).l10n) {
        if (!configured) return
        session.restore()
        registration.onAuthStateChanged()
        work.withLock {
            val message = PushMessage.parse(data)?.takeIf { it.payload.isOwnerRequest } ?: return
            if (!registration.accepts(message.registrationKey)) return
            val handle = (session.state.value as? AuthState.SignedIn)?.handle ?: return
            if (PushAuthority(session, handle).check(message) == PushCheck.ACTIVE && registration.accepts(message.registrationKey)) {
                val payload = message.payload.copy(
                    title = l10n.t(Notifications.reminderTitle, mapOf("title" to (message.payload.body ?: ""))),
                    body = l10n.t(Notifications.reminded),
                )
                notifications.show(message.copy(payload = payload), data)
            }
        }
    }

    suspend fun messagesDeleted(): Boolean {
        if (!configured) return true
        session.restore(); registration.onAuthStateChanged(); refreshBusiness()
        if (session.state.value is AuthState.SignedIn && registration.activeBinding() == null) return false
        return reconcile()
    }
    /** A reconcile that reads the Open list for its reminders. One an account event asks for checks each notification by itself. */
    fun requestReconcile() { openWanted.set(true); refresh.trySend(Unit) }
    suspend fun reconcile(readOpen: Boolean = true) = work.withLock { reconcileLocked(readOpen) }

    /** Without [readOpen], no reminder is let go for the Open list's say: each is read on its own, as every other notification is. */
    private suspend fun reconcileLocked(readOpen: Boolean = true): Boolean {
        val handle = (session.state.value as? AuthState.SignedIn)?.handle ?: return true
        val binding = registration.activeBinding() ?: return true
        val active = notifications.active().distinctBy { it.notificationKey }
        if (active.isEmpty()) return true
        val authority = PushAuthority(session, handle)
        val needsYou = if (!readOpen) null else try { authority.needsYou(openRows(handle)) } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { null }
        // Lazily read `GET /account/approvals` once per reconcile if an approval in the shown account is absent from Open:
        // in a team its session may have become hidden while the approval still waits on this member.
        var waitingRead = false
        var waitingSessionIds: Set<String>? = null
        suspend fun waitingInShownAccount(): Set<String>? {
            if (!waitingRead) {
                waitingRead = true
                waitingSessionIds = try {
                    authority.waitingApprovals().filter { it.pending }.mapNotNull { it.sessionId }.toSet()
                } catch (cancel: CancellationException) { throw cancel }
                catch (error: ApiError) { if (error.status == 404) emptySet() else null }
                catch (_: Exception) { null }
            }
            return waitingSessionIds
        }
        var complete = true
        for (message in active) {
            if (!registration.accepts(binding.registrationKey)) return true
            if (message.registrationKey != binding.registrationKey) { remove(message); continue }
            val sessionId = message.payload.sessionId
            val missingFromOpen = message.payload.isReminder && needsYou != null && authority.shows(message.payload) &&
                sessionId != null && sessionId !in needsYou
            val result = when {
                !missingFromOpen -> authority.check(message)
                message.payload.kind == "approval" -> {
                    val waiting = waitingInShownAccount()
                    when {
                        waiting == null -> authority.check(message)
                        sessionId in waiting -> PushCheck.ACTIVE
                        else -> PushCheck.STALE
                    }
                }
                else -> PushCheck.STALE
            }
            if (!registration.accepts(binding.registrationKey)) return true
            if (result == PushCheck.UNKNOWN) complete = false
            if (result in setOf(PushCheck.STALE, PushCheck.MISSING, PushCheck.FORBIDDEN)) remove(message)
        }
        return complete
    }

    /** The Open rows by one `since=` read on the store's cursor, whether or not the stream is up: a SYNC push arrives while the Activity is
     * stopped and the stream closed, and still has to clear the reminders the owner answered elsewhere. */
    private suspend fun openRows(handle: SessionHandle): List<JsonObject> = realtime.readOpen(handle)

    private fun remove(message: PushMessage) = notifications.cancel(message)

    private fun refreshBusiness() { realtime.refreshDirectory(); realtime.refreshSession() }
    private suspend fun safely(block: suspend () -> Unit) {
        try { block() } catch (_: CancellationException) { currentCoroutineContext().ensureActive() }
        catch (_: Exception) { /* Isolate push failures from foreground business and login. */ }
    }
    override fun onActivityStarted(activity: Activity) {
        started++; foreground = true
        fetchToken(); refreshBusiness(); requestReconcile()
    }
    override fun onActivityStopped(activity: Activity) { started--; foreground = started > 0 || activity.isChangingConfigurations }
    override fun onActivityResumed(activity: Activity) { requestReconcile() }
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit

}
