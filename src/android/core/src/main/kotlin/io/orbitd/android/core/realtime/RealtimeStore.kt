package io.orbitd.android.core.realtime

import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionChanged
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountReader
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** One per application. Auth owns credentials and disk namespaces; this store owns foreground
 * connections, bounded transcript/cache state, and authority refreshes. UI must match state.handle
 * by identity with its captured AuthState handle. Neither background execution nor a live-only
 * event is needed to recover pending cards on the next foreground connection. [background] is where the cache records are
 * encoded and decoded and directory lists are decoded; the application's store runs on the main thread and passes a background
 * dispatcher. [witness] is told what the streams and pages brought in, for a measurement. [midRound] runs as each round
 * of the directory loop begins, where the account stream can open on another thread: a test holds the round there. */
class RealtimeStore(
    private val auth: AuthSession,
    scope: CoroutineScope,
    private val background: CoroutineContext = EmptyCoroutineContext,
    private val witness: RealtimeWitness? = null,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000L },
    private val midRound: suspend () -> Unit = {},
) : AutoCloseable {
    private data class Network(val available: Boolean = false, val identity: String? = null)
    private data class Wanted(val lists: Set<DirectoryList>, val connects: Long)
    private data class Selection(val id: String?, val revision: Long, val handle: SessionHandle? = null)
    private class Resync : Exception()
    private val job = SupervisorJob(scope.coroutineContext[Job])
    private val owner = CoroutineScope(scope.coroutineContext + job)
    private val foreground = MutableStateFlow(false)
    private val network = MutableStateFlow(Network())
    private val selection = MutableStateFlow(Selection(null, 0))
    private val directoryRevision = MutableStateFlow(0L)
    /** Moved by every [refreshDirectory] and [rereadDirectory]: someone changed something. What a list the store does not read
     * (Completed, Trash) reads itself again behind. */
    val directoryAsks: StateFlow<Long> = directoryRevision.asStateFlow()
    /** The revision the last directory read that landed left at: what [rereadDirectory] waits on. */
    private val directoryLanded = MutableStateFlow(0L)
    private val sessionRevision = MutableStateFlow(0L)
    /** One-shot detail returned by `POST /sessions`, consumed when that session is first selected so the page opens with its
     * model/engine/mode immediately before the first snapshot read returns (iOS `registerCreatedAgentSession`). */
    private val createdDetails = java.util.concurrent.ConcurrentHashMap<String, Pair<SessionHandle, JsonObject>>()
    private val mutableState = MutableStateFlow(RealtimeState())
    val state: StateFlow<RealtimeState> = mutableState.asStateFlow()
    private val rest = RealtimeRest(auth, background)
    private val freshnessLock = Any()
    private var openListFreshness = OpenListFreshness()
    private var openListClockMs = Long.MIN_VALUE
    private var openListStatusJob: Job? = null
    private val controlFrames = MutableSharedFlow<ControlEvent>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    /** Every account event the control stream brings but `ping`, as it arrives: what a page reads out of a frame that no list holds
     * (a GitHub workspace's clone and git's percentage, docs/github-workspace-design.md §5.4). A collector that is behind loses the
     * oldest it has not taken; nothing here is replayed. */
    val controlEvents: SharedFlow<ControlEvent> = controlFrames.asSharedFlow()

    init {
        owner.launch {
            auth.state.map { (it as? AuthState.SignedIn)?.handle }.distinctUntilChanged().collectLatest { handle ->
                resetOpenListFreshness()
                mutableState.value = RealtimeState(handle = handle)
                if (handle != null) account(handle) else selection.update {
                    // Preserve a pending-login deep link; retire only a spent account's choice.
                    if (it.handle != null && !current(it.handle)) Selection(null, 0) else it
                }
            }
        }
    }

    fun setForeground(value: Boolean) { foreground.value = value }
    fun setNetwork(available: Boolean, identity: String? = null) { network.value = Network(available, identity) }
    fun seedCreatedSession(handle: SessionHandle, id: String, detail: JsonObject) {
        if (!current(handle)) return
        createdDetails[canonicalId(id) ?: id] = handle to detail
    }
    /** Whether [id] was just seeded by a local `POST /sessions` (before the directory refresh lists it). */
    fun isSeededCreatedSession(handle: SessionHandle, id: String): Boolean {
        val key = canonicalId(id) ?: id
        return createdDetails[key]?.first === handle ||
            state.value.let { it.handle === handle && it.session?.let { s -> (canonicalId(s.id) ?: s.id) == key } == true }
    }
    fun selectSession(id: String?) {
        val handle = (auth.state.value as? AuthState.SignedIn)?.handle
        selection.update {
            if (it.revision != 0L && it.id == id && it.handle === handle) it
            else Selection(id, it.revision + 1, handle)
        }
    }
    /** Clears the selected session only if [id] is still selected, so an exiting session's dispose during a page
     *  transition does not clear a newly opened session's subscription. */
    fun deselectSession(id: String?) {
        if (id == null) return
        val handle = (auth.state.value as? AuthState.SignedIn)?.handle
        selection.update {
            if (it.id == id && it.handle === handle) Selection(null, it.revision + 1, handle) else it
        }
    }
    /** The Open rows by one `since=` read on the store's cursor, connected or not (the first read has none, and is answered whole with
     * a cursor the next builds on). For a reconcile that must not wait for the stream, which a stopped Activity has closed. */
    suspend fun readOpen(handle: SessionHandle): List<JsonObject> = rest.open(handle, state.value.directory?.sessions?.get("open"))
    fun refreshDirectory() { directoryRevision.update { it + 1 } }
    /** "Offline · Tap to retry" (iOS `AppModel.retryOpenList`): begin a new freshness round at once and read the directory. */
    fun retryOpenList() {
        val handle = (auth.state.value as? AuthState.SignedIn)?.handle ?: return
        beginOpenListRound(handle)
        refreshDirectory()
    }
    /** Reads the directory again and returns once a read that left after this call has landed — one that saw a write the
     * caller already had answered. A read still on the wire from before is not it: the revision this bumps makes the loop
     * drop that answer and read again. Offline or in the background it waits for the next connection's read. */
    suspend fun rereadDirectory() {
        val asked = directoryRevision.updateAndGet { it + 1 }
        directoryLanded.first { it >= asked }
    }
    fun refreshSession() { sessionRevision.update { it + 1 } }
    /** Reads the open conversation's tail page again for its [EventPage.markers] alone. The stream carries events and never
     * markers, so a card its door served after the page was read has no place until this lands. The events and the frontier the
     * stream resumes from are left as they are. */
    suspend fun refreshMarkers(handle: SessionHandle, sessionId: String) {
        val focus = selection.value
        if (!current(handle) || focus.handle !== handle || focus.id != sessionId) return
        val page = rest.page(handle, sessionId)
        updateSession(handle, focus) { session ->
            if (session.accessDenied || !session.transcript.seeded) session
            else session.copy(transcript = session.transcript.copy(markers = TimelineMarker.merge(
                session.transcript.markers, page.markers, hasOlder = session.transcript.hasMore)))
        }
    }
    /** Mutations check the live inputs too: collectors may not yet have withdrawn `fresh`. */
    fun canAct(handle: SessionHandle, sessionId: String): Boolean {
        val focus = selection.value
        val live = state.value
        return current(handle) && foreground.value && network.value.available &&
            focus.handle === handle && focus.id == sessionId && live.handle === handle &&
            live.session?.let { it.id == sessionId && it.fresh && !it.accessDenied && it.snapshot != null } == true
    }
    /** A reader's REST denial is authority too; invalidate pending snapshots and live content. */
    suspend fun reportReadDenial(handle: SessionHandle, id: String, error: ApiError) {
        require(error.status == 403 || error.status == 404)
        if (!current(handle)) return
        val focus = selection.value
        if (focus.handle === handle && focus.id == id) {
            updateSession(handle, focus) { it.copy(accessDenied = true, fresh = false, snapshot = null,
                transcript = Transcript(), error = RealtimeError.from(error), seededFromCache = false) }
            refreshSession()
        }
        // A route can disappear before its UI collector runs. The store persists this decision
        // independently, and a new process/route must read it before restoring any transcript.
        withContext(NonCancellable) { ReadingCache(auth, handle, id).revoke() }
    }
    override fun close() { owner.cancel() }

    private fun current(handle: SessionHandle) = (auth.state.value as? AuthState.SignedIn)?.handle === handle
    private fun publish(handle: SessionHandle, change: (RealtimeState) -> RealtimeState) {
        mutableState.update { if (current(handle) && it.handle === handle) change(it) else it }
    }

    private fun freshnessNow(floor: Long = Long.MIN_VALUE): Long {
        val now = maxOf(clock(), floor, openListClockMs)
        openListClockMs = now
        return now
    }

    private fun currentFreshnessRound(): Int = synchronized(freshnessLock) { openListFreshness.round }

    private fun resetOpenListFreshness() {
        synchronized(freshnessLock) {
            openListFreshness = OpenListFreshness()
            openListClockMs = Long.MIN_VALUE
        }
        openListStatusJob?.cancel()
        openListStatusJob = null
    }

    private fun beginOpenListRound(handle: SessionHandle) {
        if (!current(handle)) return
        synchronized(freshnessLock) { openListFreshness.begin(freshnessNow()) }
        redrawOpenListStatus(handle)
    }

    private fun finishOpenListRound(handle: SessionHandle, round: Int, ok: Boolean) {
        if (!current(handle)) return
        synchronized(freshnessLock) { openListFreshness.finish(round, ok, freshnessNow()) }
        redrawOpenListStatus(handle)
    }

    private fun redrawOpenListStatus(handle: SessionHandle, floor: Long = Long.MIN_VALUE) {
        val (status, waitMs, target) = synchronized(freshnessLock) {
            val now = freshnessNow(floor)
            val s = openListFreshness.status(now)
            val next = openListFreshness.nextChange(now)
            Triple(s, next?.let { (it - now).coerceAtLeast(1L) }, next)
        }
        publish(handle) { if (it.openListStatus == status) it else it.copy(openListStatus = status) }
        openListStatusJob?.cancel()
        openListStatusJob = if (waitMs != null && target != null && current(handle)) {
            owner.launch {
                delay(waitMs)
                if (current(handle)) redrawOpenListStatus(handle, floor = target)
            }
        } else null
    }

    private suspend fun account(handle: SessionHandle) = coroutineScope {
        // The rows first: the first frame wants them, and only this account's transcripts come after.
        val restored = try { SavedDirectory.read(auth, handle, background) } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            publish(handle) { it.copy(directoryError = RealtimeError.from(error)) }
            null
        }
        if (!current(handle)) throw SessionChanged()
        publish(handle) { it.copy(directory = restored, directoryCached = restored != null, directoryRestored = true) }
        val loaded = try { RealtimeCache.read(auth, handle, background) } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            publish(handle) { it.copy(directoryError = RealtimeError.from(error)) }
            RealtimeCache()
        }
        if (!current(handle)) throw SessionChanged()
        val cache = MutableStateFlow(loaded)
        val writes = Channel<Unit>(Channel.CONFLATED)
        // Explicit navigation (including selecting the directory) wins over cold-start restoration.
        selection.update {
            // StateFlow may conflate SignedOut during a fast login. Selection ownership, not
            // observing that intermediate value, decides whether this account may inherit it.
            if (it.revision != 0L && (it.handle == null || it.handle === handle)) it.copy(handle = handle)
            else Selection(loaded.lastSessionId, 1, handle)
        }
        launch {
            for (ignored in writes) {
                delay(100) // Coalesce a durable burst, never serialize every animation delta.
                try { RealtimeCache.write(auth, handle, cache.value, background) }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) { publish(handle) { it.copy(directoryError = RealtimeError.from(error)) } }
            }
        }
        launch {
            state.map { it.session?.takeIf { s -> s.accessDenied }?.id }.distinctUntilChanged().collect { id ->
                if (id != null) { cache.update { it.copy(sessions = it.sessions - id) }; writes.trySend(Unit) }
            }
        }
        launch {
            // Once, as the app leaves the foreground (iOS `persistLaunchSnapshot`), and only what a read of this run brought: a run
            // that never reached the server leaves the copy it started from. A failed write costs the next launch newer rows, no more.
            var kept = restored
            foreground.collect { visible ->
                val snapshot = state.value.directory
                if (visible || snapshot == null || state.value.directoryCached || !current(handle)) return@collect
                if (withContext(background) { snapshot == kept }) return@collect
                try { SavedDirectory.write(auth, handle, snapshot, background); kept = snapshot }
                catch (cancelled: CancellationException) { throw cancelled } catch (_: Exception) { }
            }
        }
        if (foreground.value) beginOpenListRound(handle)
        launch {
            foreground.collect { visible ->
                if (visible) beginOpenListRound(handle)
                else { openListStatusJob?.cancel(); openListStatusJob = null }
            }
        }
        launch {
            combine(foreground, network) { visible, path -> visible to path }.collectLatest { (visible, path) ->
                if (visible && path.available) control(handle, path)
                else publish(handle) { it.copy(controlConnection = ConnectionState.STOPPED,
                    directoryFresh = false, directoryRefreshing = false) }
            }
        }
        selection.collectLatest { focus ->
            if (focus.handle !== handle) return@collectLatest
            cache.update { it.copy(lastSessionId = focus.id) }
            writes.trySend(Unit)
            val denied = focus.id?.let { ReadingCache(auth, handle, it).permission().denied } == true
            val initialConnection = if (foreground.value && network.value.available) ConnectionState.CONNECTING else ConnectionState.STOPPED
            publish(handle) { it.copy(session = focus.id?.let { id ->
                val saved = if (denied) Transcript() else cache.value.sessions[id]?.withoutLive() ?: Transcript()
                val seeded = if (denied) null else createdDetails.remove(canonicalId(id) ?: id)?.takeIf { it.first === handle }?.second
                val snapshot = seeded?.let { SessionSnapshot(it, emptyList(), emptyList(), emptyList(), emptyMap()) }
                SessionState(id, saved, snapshot = snapshot, connection = initialConnection, accessDenied = denied, seededFromCache = saved.seeded)
            }) }
            if (focus.id == null) return@collectLatest
            combine(foreground, network) { visible, path -> visible to path }.collectLatest { (visible, path) ->
                if (visible && path.available) session(handle, focus, path, cache, writes)
                else updateSession(handle, focus) { it.copy(connection = ConnectionState.STOPPED, fresh = false,
                    transcript = it.transcript.withoutLive()) }
            }
        }
    }

    private fun active(handle: SessionHandle, path: Network): Boolean =
        current(handle) && foreground.value && network.value == path

    private suspend fun control(handle: SessionHandle, path: Network) = coroutineScope {
        val refresh = Channel<Unit>(Channel.CONFLATED)
        // The lists the next read brings besides an ask's: every one for a connect, which replays nothing, and for an account event
        // only those it moved (R5). The loop below is the only reader, so no list is read twice at once. With them, the last connect
        // that asked for its lists: a round takes the two together, so it knows whose read it makes.
        val wanted = MutableStateFlow(Wanted(emptySet(), state.value.controlConnects))
        fun want(lists: Set<DirectoryList>) { if (lists.isNotEmpty()) { wanted.update { it.copy(lists = it.lists + lists) }; refresh.trySend(Unit) } }
        // The account events of the window open now, by type: a burst is one read of what it moved, [EVENT_WINDOW_MS] after its first
        // event (R1), and one invalidation of what the pages read.
        val held = MutableStateFlow<Set<String>>(emptySet())
        // Whether one of the window's events concerns the open conversation ([concerns]): only then are its snapshot and cards read.
        val touched = MutableStateFlow(false)
        // This connection has had a [LIST_CHANGED] hint: the server sends one about a second after connecting, so it has the delta read
        // and the hint, and from then on the Open list is read on hints and the fallback alone — not on every session event.
        var hinted = false
        val window = Channel<Unit>(Channel.CONFLATED)
        launch {
            for (ignored in window) {
                delay(EVENT_WINDOW_MS)
                window.tryReceive() // The burst's later events are this window's.
                val types = held.getAndUpdate { emptySet() }
                val concerned = touched.getAndUpdate { false }
                if (types.isEmpty()) continue
                val lists = types.flatMapTo(mutableSetOf(), ::directoryListsMovedBy)
                if (hinted) lists -= DirectoryList.OPEN
                want(lists)
                if (types.any { it in INVALIDATING_EVENTS }) invalidate(handle, session = concerned)
            }
        }
        // A hint reads the Open list at once, and the hints of the second after it are one read behind it (R1).
        val hints = Channel<Unit>(Channel.CONFLATED)
        launch {
            for (ignored in hints) {
                want(setOf(DirectoryList.OPEN))
                delay(HINT_WINDOW_MS)
            }
        }
        // R1's slow safety read: with the stream up, the Open list is read [OPEN_FALLBACK_MS] after its last read landed, which on a
        // server with the delta read costs one version probe when nothing moved. Offline or in the background nothing is read (R2, R3).
        val openLanded = MutableStateFlow(0L)
        launch {
            combine(state.map { it.controlConnection == ConnectionState.CONNECTED }.distinctUntilChanged(), openLanded) { up, _ -> up }
                .collectLatest { up -> if (up) { delay(OPEN_FALLBACK_MS); want(setOf(DirectoryList.OPEN)) } }
        }
        launch { directoryRevision.collect { refresh.trySend(Unit) } }
        launch {
            val retry = ReconnectPolicy()
            var asked: Long? = null
            for (ignored in refresh) {
                val revision = directoryRevision.value
                midRound()
                // An ask — Retry, or a write's re-read — reads every list; so does the first read of a connection.
                val (taken, connects) = wanted.getAndUpdate { it.copy(lists = emptySet()) }
                val lists = taken + if (revision != asked) DirectoryList.ALL else emptySet()
                if (lists.isEmpty()) continue
                // An account with work running is never quiet for as long as its lists take to read, so an event costs neither
                // the read on the wire nor the rows on screen: the read lands and this loop reads again behind it. Only an ask
                // outranks a read, which may have left before the write the ask follows.
                if (revision != asked || !state.value.directoryFresh) publish(handle) { it.copy(directoryRefreshing = true, directoryFresh = false) }
                asked = revision
                val freshnessRound = if (DirectoryList.OPEN in lists) currentFreshnessRound() else null
                try {
                    // Rows the published directory already holds are kept, not read into a second tree beside it; a list this read
                    // does not bring is the published one.
                    val snapshot = rest.directory(handle, state.value.directory, lists)
                    currentCoroutineContext().ensureActive()
                    if (!active(handle, path)) return@launch
                    if (directoryRevision.value != revision) { refresh.trySend(Unit); continue }
                    // A read that left before the stream opened may lack what happened with no stream: its rows are the newest
                    // there are, and the connection's own read is still to come.
                    publish(handle) {
                        val current = it.controlConnects == connects
                        it.copy(directory = snapshot, directoryCached = false, directoryRefreshing = !current,
                            directoryFresh = current, directoryError = null)
                    }
                    freshnessRound?.let { finishOpenListRound(handle, it, ok = true) }
                    directoryLanded.update { maxOf(it, revision) }
                    if (DirectoryList.OPEN in lists) openLanded.update { it + 1 }
                    retry.healthy()
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) {
                    wanted.update { it.copy(lists = it.lists + lists) }
                    publish(handle) { it.copy(directoryRefreshing = false, directoryFresh = false,
                        directoryError = RealtimeError.from(error)) }
                    freshnessRound?.let { finishOpenListRound(handle, it, ok = false) }
                    // Someone asking (a press of Retry, a write) is read for now, not after the backoff.
                    withTimeoutOrNull(retry.delayMs(true)) { directoryRevision.first { it != revision } }
                    refresh.trySend(Unit)
                }
            }
        }
        val policy = ReconnectPolicy()
        while (isActive) {
            publish(handle) { it.copy(controlConnection = ConnectionState.CONNECTING) }
            var failed = false
            try {
                // The hint is declared: an undeclared stream never receives it (docs/realtime-control-plane-stream.md §4.8).
                auth.stream(handle, ApiRequest(listOf("events"), query = listOf("hints" to LIST_CHANGED_HINT)), onOpen = {
                    if (!active(handle, path)) throw CancellationException()
                    publish(handle) { it.copy(controlConnects = it.controlConnects + 1, directoryFresh = false) }
                    // Nothing is replayed: every list is read now, which also answers whatever the open window held.
                    held.value = emptySet()
                    touched.value = false
                    hinted = false
                    wanted.value = Wanted(DirectoryList.ALL, state.value.controlConnects)
                    refresh.trySend(Unit)
                    invalidate(handle)
                    publish(handle) { it.copy(controlConnection = ConnectionState.CONNECTED, controlError = null) }
                }, onFrame = { frame ->
                    if (!active(handle, path)) throw CancellationException()
                    val event = Wire.decode(frame.data.encodeToByteArray(), ControlEvent.serializer())
                    policy.healthy()
                    if (event.type != "ping") {
                        publish(handle) { it.copy(accountEvents = it.accountEvents + (event.type to (it.accountEvents[event.type] ?: 0L) + 1)) }
                        if (witness?.enabled == true) witness.account(event.type, event.sessionId)
                        controlFrames.tryEmit(event)
                        if (event.type == LIST_CHANGED) {
                            hinted = true
                            hints.trySend(Unit)
                        } else {
                            if (event.type == "session.updated" || event.type == "session.created") {
                                val open = state.value.directory?.sessions?.get("open")
                                if (rest.resetOpenForSandboxQueue(handle, event.data, open)) want(setOf(DirectoryList.OPEN))
                            }
                            if (event.type == "session.updated" && event.data.isNotEmpty()) {
                                val id = event.data.text("id")?.takeIf { it.isNotEmpty() } ?: event.sessionId.takeIf { it.isNotEmpty() }
                                if (id != null) {
                                    rest.mergeOpenSession(handle, id) { AccountReader.forReader(mergeSessionSummary(it, event.data), handle.account.userId) }
                                    publish(handle) { old ->
                                        val dir = old.directory?.let { d ->
                                            val rows = d.sessions["open"] ?: return@let d
                                            var rowChanged = false
                                            val nextRows = rows.map { row ->
                                                if (!sameId(row.text("id"), id)) row
                                                else AccountReader.forReader(mergeSessionSummary(row, event.data), handle.account.userId).also { if (it !== row) rowChanged = true }
                                            }
                                            if (rowChanged) d.copy(sessions = d.sessions + ("open" to nextRows)) else d
                                        }
                                        val ses = old.session?.let { s ->
                                            val snap = s.snapshot
                                            if (s.accessDenied || snap == null || !sameId(s.id, id)) s
                                            else {
                                                val nextDetail = mergeSessionSummary(snap.detail, event.data)
                                                if (nextDetail === snap.detail) s else s.copy(snapshot = snap.copy(detail = nextDetail))
                                            }
                                        }
                                        if (dir === old.directory && ses === old.session) old else old.copy(directory = dir, session = ses)
                                    }
                                }
                            }
                            if (event.concerns(state.value.session)) touched.value = true
                            held.update { it + event.type }
                            window.trySend(Unit)
                        }
                    }
                })
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                failed = true
                publish(handle) { it.copy(controlError = RealtimeError.from(error)) }
            }
            publish(handle) { it.copy(controlConnection = ConnectionState.BACKOFF, directoryFresh = false) }
            delay(policy.delayMs(failed))
        }
    }

    /** The pages read again: after a connect, and once for a window of account events. The open conversation's snapshot and cards
     * with them only when [session]: on a connect, or for a window holding an event that concerns it. Neither withdraws `fresh` on a
     * live connection — just as an account event reads the directory again behind its rows in place — so a send or a live event never
     * flashes "Saved messages · Reconnecting…" or "Reconnect to send". */
    private fun invalidate(handle: SessionHandle, session: Boolean = true) {
        publish(handle) { it.copy(invalidationRevision = it.invalidationRevision + 1) }
        if (session) refreshSession()
    }

    private fun updateSession(handle: SessionHandle, focus: Selection, change: (SessionState) -> SessionState) {
        publish(handle) { old ->
            if (selection.value == focus && old.session != null && old.session.id == focus.id) old.copy(session = change(old.session)) else old
        }
    }

    private suspend fun session(handle: SessionHandle, focus: Selection, path: Network,
        cache: MutableStateFlow<RealtimeCache>, writes: Channel<Unit>) = coroutineScope {
        val id = focus.id!!
        fun check() { if (!active(handle, path) || selection.value != focus) throw CancellationException() }
        fun save() {
            check()
            if (state.value.session?.accessDenied == true) return
            val transcript = state.value.session?.transcript ?: return
            cache.update { it.remember(id, transcript) }
            writes.trySend(Unit)
        }
        // A page's durable events for the witness, once they are in the window: whether it held each already ([before]).
        fun witnessed(before: Transcript?, page: EventPage, via: String) {
            if (witness?.enabled != true) return
            val after = state.value.session?.takeUnless { it.accessDenied }?.transcript
            if (after == null || after === before) return
            for (event in page.events) if (event.durable) witness.durable(id, event.seq, via == "page" && before?.holds(event.seq) == true, via)
        }
        val refresh = Channel<Unit>(Channel.CONFLATED)
        launch { sessionRevision.collect { refresh.trySend(Unit) } }
        launch {
            val policy = ReconnectPolicy()
            for (ignored in refresh) {
                val revision = sessionRevision.value
                try {
                    val snapshot = rest.session(handle, id)
                    currentCoroutineContext().ensureActive()
                    check()
                    if (revision != sessionRevision.value) { refresh.trySend(Unit); continue }
                    val wasDenied = state.value.session?.accessDenied == true
                    updateSession(handle, focus) { it.copy(snapshot = snapshot, fresh = true, error = null, accessDenied = false,
                        snapshotReads = it.snapshotReads + 1) }
                    if (wasDenied) {
                        val tail = rest.page(handle, id)
                        check()
                        val before = state.value.session?.transcript
                        updateSession(handle, focus) { it.copy(transcript = it.transcript.tail(tail), seededFromCache = false) }
                        witnessed(before, tail, "tail")
                        save()
                    }
                    policy.healthy()
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) {
                    val denied = error is ApiError && error.status in setOf(403, 404)
                    updateSession(handle, focus) { it.copy(fresh = false, error = RealtimeError.from(error),
                        accessDenied = it.accessDenied || denied,
                        snapshot = if (denied) null else it.snapshot,
                        transcript = if (denied) Transcript() else it.transcript, seededFromCache = it.seededFromCache && !denied) }
                    if (denied) {
                        withContext(NonCancellable) { ReadingCache(auth, handle, id).revoke() }
                        cache.update { it.copy(sessions = it.sessions - id) }; writes.trySend(Unit)
                    }
                    delay(policy.delayMs(true))
                    refresh.trySend(Unit)
                }
            }
        }
        // Standing review deadlines can expire without a push, and a task of the project no event names can move a card. This
        // refresh exists only while the session is foregrounded; reconnect always performs its own unthrottled read.
        launch { while (isActive) { delay(SESSION_FALLBACK_MS); refreshSession() } }
        fun land(page: EventPage) {
            check()
            val before = state.value.session?.transcript
            updateSession(handle, focus) { if (it.accessDenied) it else it.copy(transcript = it.transcript.page(page)) }
            witnessed(before, page, "page")
            save()
        }
        // Close the gap over one REST page before the stream opens. The gateway gzips JSON but never
        // text/event-stream, and a replay is all-or-nothing: a drop mid-replay re-sends the whole gap.
        // A gap that fits the page lands in one publish and moves the frontier. A wider one is not paged
        // through (each page would move a following reader's window forward once more): the caller re-seeds
        // from the tail at once, so the window changes once. A failed read is not retried here; the stream
        // attempt right after it is the retry, from the current frontier. Returns false when the gap is wider.
        suspend fun catchUp(): Boolean {
            val after = state.value.session!!.transcript.resumeSeq
            val page = try { rest.page(handle, id, after) } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { return true }
            if (page.after != null) return false
            land(page)
            return true
        }
        suspend fun seedTail() {
            val tail = rest.page(handle, id)
            check()
            val before = state.value.session?.transcript
            updateSession(handle, focus) { if (it.accessDenied) it else it.copy(transcript = it.transcript.tail(tail), seededFromCache = false) }
            witnessed(before, tail, "tail")
            save()
        }
        val policy = ReconnectPolicy()
        var reseed = false
        while (isActive) {
            check()
            updateSession(handle, focus) { it.copy(connection = ConnectionState.CONNECTING,
                transcript = it.transcript.withoutLive()) }
            var failed = false
            try {
                if (reseed || state.value.session?.transcript?.let { !it.seeded || it.resumeSeq == 0L } != false) {
                    seedTail()
                    reseed = false
                } else {
                    // Live frames never move the frontier, so a window seeded before this attempt (restored
                    // from the cache, or carried over a drop or a clean close) is behind by all they carried.
                    if (!catchUp()) seedTail()
                }
                val cursor = state.value.session!!.transcript.resumeSeq
                auth.stream(handle, ApiRequest(listOf("sessions", id, "events"),
                    query = listOf("sinceSeq" to "$cursor", "maxPayload" to "2048")), onOpen = {
                    check()
                    refreshSession()
                    // One REST page verifies the frontier where the stream began, while SSE already
                    // buffers the replay/live seam on the server. Future live events cannot move this
                    // frontier. Never a loop: the gap was closed before connecting, and the replay
                    // carries whatever is newer than this page.
                    land(rest.page(handle, id, cursor))
                    updateSession(handle, focus) { it.copy(connection = ConnectionState.CONNECTED) }
                }, onFrame = { frame ->
                    check()
                    val event = RunEvent.decode(frame)
                    if (event.type == "resync") throw Resync()
                    // An opening heartbeat alone does not prove that the replay window works.
                    if (event.type != "ping") policy.healthy()
                    val before = state.value.session?.transcript
                    if (event.type == "status") {
                        publish(handle) { old ->
                            val ses = old.session?.let { s ->
                                if (selection.value != focus || s.id != focus.id || s.accessDenied) s
                                else {
                                    val nextTranscript = s.transcript.apply(event)
                                    val nextSnapshot = s.snapshot?.let { snap ->
                                        val nextDetail = applyStatusEvent(snap.detail, event.fields)
                                        if (nextDetail === snap.detail) snap else snap.copy(detail = nextDetail)
                                    }
                                    s.copy(transcript = nextTranscript, snapshot = nextSnapshot)
                                }
                            }
                            val dir = old.directory?.let { d ->
                                val rows = d.sessions["open"] ?: return@let d
                                var rowChanged = false
                                val nextRows = rows.map { row ->
                                    if (!sameId(row.text("id"), id)) row
                                    else applyStatusEvent(row, event.fields).also { if (it !== row) rowChanged = true }
                                }
                                if (rowChanged) d.copy(sessions = d.sessions + ("open" to nextRows)) else d
                            }
                            if (ses === old.session && dir === old.directory) old else old.copy(session = ses, directory = dir)
                        }
                    } else {
                        updateSession(handle, focus) { if (it.accessDenied) it else it.copy(transcript = it.transcript.apply(event)) }
                    }
                    // A durable frame the window kept as it was is one it held already (or one older than the trimmed window).
                    if (event.durable && witness?.enabled == true && state.value.session?.accessDenied == false)
                        witness.durable(id, event.seq, state.value.session?.transcript === before, "sse")
                    // A translation folded into an event the window holds is part of what the device keeps of it.
                    if (event.durable || event.type == "translation") save()
                    if (event.type in SNAPSHOT_EVENTS || event.reportsMode()) refreshSession()
                })
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Resync) {
                reseed = true
                failed = true // Repeated resyncs must back off, even if each socket opens cleanly.
                updateSession(handle, focus) { it.copy(transcript = Transcript(), fresh = false, seededFromCache = false) }
                save()
            } catch (error: Exception) {
                failed = true
                if (error is ApiError && error.status in setOf(403, 404)) reportReadDenial(handle, id, error)
                updateSession(handle, focus) { it.copy(error = RealtimeError.from(error), fresh = false) }
            }
            updateSession(handle, focus) { it.copy(connection = ConnectionState.BACKOFF, fresh = false,
                transcript = it.transcript.withoutLive()) }
            delay(policy.delayMs(failed))
        }
    }

    /** The window is sorted by sequence. */
    private fun Transcript.holds(seq: Long) = events.binarySearchBy(seq) { it.seq } >= 0

    companion object {
        /** How long a burst of account events is gathered for, from its first event, before the lists it moved are read once
         * (docs/list-freshness-design.md §4 R1). */
        const val EVENT_WINDOW_MS = 500L
        /** How long the [LIST_CHANGED] hints after one that was read are gathered into one more read (§4 R1: at least a second). */
        const val HINT_WINDOW_MS = 1_000L
        /** With the stream up, the Open list's safety read after its last read (§3 point 5, R1). */
        const val OPEN_FALLBACK_MS = 60_000L
        /** The open conversation's snapshot and cards, read again with no event that concerns them. */
        const val SESSION_FALLBACK_MS = 60_000L
        private val SNAPSHOT_EVENTS = setOf("approval_request", "approval_resolved", "queued_turns_changed",
            "background_task", "user", "user_delivery", "turn_end", "status", "result", "interrupt")
        /** The runner's word on the mode the engine runs in — the Agent Tools report Claude Code's init frame rides in, a correction the
         * runner made itself — which the server has recorded by the time it is heard: the detail's actual mode moved. */
        private val MODE_REPORTS = setOf("agent_tools", "permission_mode_corrected")
        private fun RunEvent.reportsMode() = type == "system" && fields.text("subtype") in MODE_REPORTS
    }
}
