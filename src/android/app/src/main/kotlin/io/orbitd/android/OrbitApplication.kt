package io.orbitd.android

import android.app.Application
import android.util.Log
import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.GoogleSignIn
import io.orbitd.android.core.net.OkHttpTransport
import io.orbitd.android.storage.AndroidCredentialStore
import io.orbitd.android.storage.AndroidEmailStore
import io.orbitd.android.storage.AndroidInstanceStore
import io.orbitd.android.storage.AndroidLastAccountStore
import io.orbitd.android.storage.AndroidSessionDataStore
import io.orbitd.android.core.realtime.ConnectionState
import io.orbitd.android.core.realtime.RealtimeStore
import io.orbitd.android.realtime.RealtimeLifecycle
import io.orbitd.android.realtime.RealtimeLines
import io.orbitd.android.realtime.p06ProcessStart
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.composer.ComposerModel
import io.orbitd.android.composer.DraftTarget
import io.orbitd.android.attachments.clearAttachmentHandoffs
import io.orbitd.android.attachments.clearAttachmentImports
import io.orbitd.android.directory.SessionListViews
import io.orbitd.android.directory.TrashingSessions
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.teams.AccountsStore
import io.orbitd.android.text.ReaderImageCache
import io.orbitd.android.toast.OrbitToasts

/** One process-wide session owns all HTTP requests and token rotations, across activity recreation. */
open class OrbitApplication : Application() {
    val l10nStore by lazy { io.orbitd.android.i18n.OrbitL10nStore(this) }
    val session: AuthSession by lazy { createSession() }
    /** The Google sign-in this process started, if any: its verifier is in memory only. */
    val googleSignIn = GoogleSignIn()
    internal val processScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val realtime: RealtimeStore by lazy {
        RealtimeStore(session, processScope, Dispatchers.Default, RealtimeLines).also { realtimeLifecycle = RealtimeLifecycle(this, it) }
    }
    /** [realtime]'s Android side, installed with it: what the session page asks about a relaunch (D09 P06). */
    internal var realtimeLifecycle: RealtimeLifecycle? = null
        private set
    /** The sessions on their way to Trash from this device, kept out of every list until their move has settled (A05-9). */
    internal val trashing = TrashingSessions()
    /** Open / Completed / Trash for each workspace's list, which its folders' pages share (iOS `AppModel.sessionListView`). */
    internal val sessionListViews = SessionListViews()
    /** What the realtime stream said about GitHub workspaces' clones (docs/github-workspace-design.md §5.4): git's percentage is
     *  heard here and stored nowhere else. */
    val clones = io.orbitd.android.composer.CloneLedger()
    /** Account-scoped live + persisted index of unsent Composer drafts for existing sessions. */
    val sessionDrafts = io.orbitd.android.composer.SessionDraftIndex()
    /** The accounts the signed-in person is in, and the one the app shows (docs/team-design.md). */
    val accounts by lazy { AccountsStore(session, processScope, workChanged = { realtime.refreshSession(); realtime.refreshDirectory() }) }
    val push: io.orbitd.android.push.PushController by lazy { createPush() }
    val updates: io.orbitd.android.update.AppUpdater by lazy { createUpdates() }
    private var composerHandle: SessionHandle? = null
    private val composers = mutableMapOf<String, ComposerModel>()
    /** Account-scoped warm catalog cache keyed by canonical runner ID so opening another session or draft shows models immediately (iOS parity). */
    private val catalogsByRunner = java.util.concurrent.ConcurrentHashMap<String, io.orbitd.android.composer.ComposerCatalog>()
    private var imageCacheHandle: SessionHandle? = null
    private var imageCacheInstance: ReaderImageCache? = null

    @Synchronized
    fun imageCache(handle: SessionHandle): ReaderImageCache {
        if ((session.state.value as? AuthState.SignedIn)?.handle !== handle) return ReaderImageCache()
        if (imageCacheHandle !== handle) {
            imageCacheInstance?.clear()
            imageCacheInstance = ReaderImageCache()
            imageCacheHandle = handle
        }
        return imageCacheInstance!!
    }

    fun cachedCatalog(handle: SessionHandle, runnerId: String?): io.orbitd.android.composer.ComposerCatalog? {
        if (runnerId.isNullOrEmpty() || composerHandle !== handle) return null
        return catalogsByRunner[ObjectId.canonical(runnerId) ?: runnerId]
    }

    fun composer(handle: SessionHandle, sessionId: String, target: DraftTarget? = null): ComposerModel {
        check((session.state.value as? AuthState.SignedIn)?.handle === handle)
        if (composerHandle !== handle) {
            composers.values.forEach { it.close() }
            composers.clear()
            catalogsByRunner.clear()
            composerHandle = handle
        }
        val key = ObjectId.canonical(sessionId) ?: sessionId
        val cache = imageCache(handle)
        return composers.getOrPut(key) {
            ComposerModel(
                session, handle, key, processScope, target,
                seedImage = { remoteId, loadBytes -> cache.seedAttachmentIfMissing(remoteId, loadBytes) },
                onCatalogLoaded = { catalog ->
                    if (composerHandle === handle) {
                        val id = (catalog.runner["id"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.takeIf { it.isNotEmpty() }
                        if (id != null) catalogsByRunner[ObjectId.canonical(id) ?: id] = catalog
                        catalog.fleet?.forEach { runner ->
                            val rId = (runner["id"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.takeIf { it.isNotEmpty() }
                            if (rId != null) {
                                val canonical = ObjectId.canonical(rId) ?: rId
                                if (canonical != (id?.let { ObjectId.canonical(it) ?: it })) {
                                    catalogsByRunner.putIfAbsent(canonical, catalog.copy(runner = runner))
                                }
                            }
                        }
                    }
                },
                onDraftChanged = { sid, text, mimes ->
                    if ((session.state.value as? AuthState.SignedIn)?.handle === handle &&
                        sessionDrafts.update(sid, text, mimes)) {
                        processScope.launch { runCatching { sessionDrafts.save(session, handle) } }
                    }
                },
            ) { realtime.refreshSession(); realtime.refreshDirectory() }
        }
    }
    override fun onCreate() {
        super.onCreate()
        p06ProcessStart()
        startUsageAnalytics()
        realtime // Register lifecycle/network callbacks before the first Activity starts.
        // D09 P03: each window's frames, while `log.tag.OrbitPerf` is D; otherwise one property read per Activity callback.
        registerActivityLifecycleCallbacks(io.orbitd.android.perf.WindowFrames)
        processScope.launch {
            session.state.collect { state ->
                when (state) {
                    is AuthState.SignedIn -> l10nStore.activate(state.handle.account)
                    is AuthState.SignedOut, is AuthState.SigningIn -> l10nStore.activate(null)
                    else -> Unit
                }
            }
        }
        push.start()
        processScope.launch {
            l10nStore.language.collect {
                push.notifications.updateLocale()
                io.orbitd.android.drive.DriveUploads.channel(this@OrbitApplication, createIfMissing = false)
                push.registration.updateLocale()
            }
        }
        updates.start()
        clearAttachmentHandoffs(this)
        OrbitToasts.clear()
        // A clone frame: its percentage is drawn from what is heard here; a state that moved is what the server stored, so the open
        // conversation that made that workspace reads its detail again.
        processScope.launch { realtime.controlEvents.collect { event ->
            val open = io.orbitd.android.composer.WorkspaceClone.workspaceOf(realtime.state.value.session?.snapshot?.detail)
            if (clones.hearFrame(event.type, event.data, event.agentId, open)) realtime.refreshSession()
        } }
        var toastsFor: SessionHandle? = null
        processScope.launch { session.state.collect { state ->
            // Another account's outcomes never show under this one (A05-4).
            val signedIn = (state as? AuthState.SignedIn)?.handle
            if (state is AuthState.SignedOut || signedIn != null && signedIn !== toastsFor) {
                OrbitToasts.clear(); clones.clear(); sessionDrafts.clear(); toastsFor = signedIn
                if (signedIn != null) processScope.launch { runCatching { sessionDrafts.load(session, signedIn) } }
            }
            when (state) {
                is AuthState.SignedIn -> accounts.enter(state.handle, state.user)
                is AuthState.SignedOut -> accounts.clear()
                else -> Unit
            }
            if (state is AuthState.SignedOut || composerHandle != null && state is AuthState.SignedIn && state.handle !== composerHandle) {
                clearAttachmentImports(this@OrbitApplication)
            }
            if ((state as? AuthState.SignedIn)?.handle !== composerHandle) {
                composers.values.forEach { it.close() }; composers.clear(); composerHandle = null
                clearAttachmentHandoffs(this@OrbitApplication)
            }
            synchronized(this@OrbitApplication) {
                if ((state as? AuthState.SignedIn)?.handle !== imageCacheHandle) {
                    imageCacheInstance?.clear()
                    imageCacheInstance = null
                    imageCacheHandle = null
                }
            }
        } }
        processScope.launch { accounts.follow(realtime.state.map { it.handle != null && it.controlConnection != ConnectionState.STOPPED }.distinctUntilChanged()) }
        // The server says the reader is not in the team this app acts in: they left it, or were removed.
        processScope.launch { session.lostAccount.collect { it?.let { handle -> accounts.lost(handle) } } }
    }
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        l10nStore.refreshSystem()
    }

    /** Google Analytics, when the build carries a measurement ID and an API secret; otherwise nothing is sent. */
    private fun startUsageAnalytics() {
        if (BuildConfig.GA_MEASUREMENT_ID.isEmpty() || BuildConfig.GA_API_SECRET.isEmpty()) return
        val prefs = getSharedPreferences("orbit_analytics", MODE_PRIVATE)
        val clientId = prefs.getString("client_id", null)
            ?: java.util.UUID.randomUUID().toString().also { prefs.edit().putString("client_id", it).apply() }
        io.orbitd.android.core.analytics.UsageAnalytics.sink = io.orbitd.android.core.analytics.MeasurementProtocolSender(
            BuildConfig.GA_MEASUREMENT_ID, BuildConfig.GA_API_SECRET, clientId, "android", BuildConfig.VERSION_NAME,
        )
    }

    protected open fun createSession() = AuthSession(
        OkHttpTransport { l10nStore.language.value }, AndroidCredentialStore(this), AndroidInstanceStore(this),
        AndroidSessionDataStore(this), BuildConfig.VERSION_NAME,
        emails = AndroidEmailStore(this), lastAccounts = AndroidLastAccountStore(this), log = { Log.i("OrbitAuth", it) },
    )
    protected open fun createPush() = io.orbitd.android.push.PushController(this, session, realtime, processScope)
    protected open fun createUpdates() = io.orbitd.android.update.AppUpdater(this, processScope, io.orbitd.android.update.UpdateConfig.forBuild())
}
