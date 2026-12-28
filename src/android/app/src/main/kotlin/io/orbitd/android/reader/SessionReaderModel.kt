package io.orbitd.android.reader

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.*
import io.orbitd.android.directory.directoryError
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.realtime.RestoredPosition
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

@Serializable
internal data class ReadingBookmark(val seq: Long = 0, val offset: Int = 0, val following: Boolean = true,
    val window: ReadingWindow = ReadingWindow(), val accessRevision: Long = 0)
internal data class ReadingState(
    val window: ReadingWindow = ReadingWindow(),
    val session: SessionState? = null,
    val ready: Boolean = false,
    val loading: Boolean = false,
    val error: String? = null,
    val targetSeq: Long? = null,
    val targetOffset: Int = 0,
    val targetTick: Long = 0,
    val targetMarkerId: String? = null,
    val targetHead: Boolean = false,
    val highlightSeq: Long? = null,
    val denied: Boolean = false,
    val firstSeed: ReadingSource? = null,
)

/** Where a reading window's first content came from, kept once it is seeded (D09 P02 `source`): the device's saved copies — the
 * reader's bookmark, or the store's transcript as RealtimeCache held it — or a read from the server. */
internal enum class ReadingSource(val wire: String) { CACHE("cache"), NETWORK("network") }

/** One route/account lifetime; the application's A04 store continues to own all SSE and authority. */
internal class SessionReaderModel(private val auth: AuthSession, private val handle: SessionHandle,
    private val store: RealtimeStore, val id: String, private val scope: CoroutineScope, record: String?,
    restoreSavedRecord: Boolean = false) : AutoCloseable, FullEvents {
    private val job = SupervisorJob(scope.coroutineContext[Job])
    private val owner = CoroutineScope(scope.coroutineContext + job)
    private val api = TranscriptApi(auth, handle, id)
    private val mutable = MutableStateFlow(ReadingState())
    val state = mutable.asStateFlow()
    /** The language this page's read failures are said in; the reader sets it. */
    @Volatile var l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)
    var following: Boolean = record == null
        private set
    /** The reading position this page restored from disk, if it did (D09 P06's `p06_restored` checks the list against it). */
    var restored: RestoredPosition? = null
        private set
    private var bookmark = ReadingBookmark()
    private var pageJob: Job? = null
    private var saveJob: Job? = null
    private var highlightJob: Job? = null
    private var generation = 0L
    private val canonicalId = ObjectId.canonical(id) ?: id
    private val cacheKey = "reader-$canonicalId" + (record?.let { "-${ObjectId.canonical(it) ?: it}" } ?: "")
    private val cache = ReadingCache(auth, handle, canonicalId)
    private var access = ReadingAccess()

    init {
        owner.launch {
            val saved = try { val (permission, bytes) = cache.read(cacheKey); access = permission
                bytes?.takeIf { it.size <= CACHE_LIMIT }
                ?.let { Wire.decode(it, ReadingBookmark.serializer()) } } catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            val restoreSaved = (record == null || restoreSavedRecord) && saved != null &&
                !access.denied && saved.accessRevision == access.revision && saved.window.events.size <= ReadingWindow.LIMIT
            if (restoreSaved) {
                bookmark = saved; following = saved.following
                restored = RestoredPosition(saved.seq, saved.offset, saved.following)
                // Repair bookmarks persisted with hasOlder=false mid-history (mirroring OrbitKit `reopenUnsettledOlderEdge`).
                val restoredWindow = saved.window.let { w ->
                    if (!w.hasOlder && (w.events.firstOrNull()?.seq ?: 0L) > 1L) w.copy(hasOlder = true) else w
                }
                mutable.value = ReadingState(window = restoredWindow, ready = true,
                    targetSeq = saved.seq.takeIf { !saved.following }, targetOffset = saved.offset, targetTick = 1,
                    firstSeed = ReadingSource.CACHE.takeIf { restoredWindow.seeded })
                if (!saved.following && !restoredWindow.seeded) restore(saved.seq, saved.offset)
            } else mutable.value = ReadingState(ready = true, denied = access.denied)
            if (record != null && !restoreSaved && !access.denied) openRecord(record)
            var previousEvents: List<RunEvent>? = null
            var previousMarkers: List<TimelineMarker>? = null
            store.state.collect { live ->
                val s = live.session?.takeIf { live.handle === handle && it.id == id } ?: return@collect
                val denied = s.accessDenied
                if (denied) {
                    withdraw(s)
                    previousEvents = null
                } else if (access.denied) {
                    // Only a fresh authority response may release the session-wide marker.
                    if (!s.fresh || s.snapshot == null) return@collect
                    access = cache.authorize(access.revision)
                    if (access.denied) return@collect
                    mutable.value = ReadingState(session = s, ready = true)
                    previousEvents = null
                    if (record != null) openRecord(record) else latest()
                } else {
                    val old = mutable.value
                    val restoring = !old.window.seeded && old.targetSeq != null
                    val window = if ((previousEvents !== s.transcript.events || previousMarkers !== s.transcript.markers || !old.window.seeded && s.transcript.seeded) && !old.loading && !restoring) old.window.live(s.transcript, following) else old.window
                    previousEvents = if (!old.loading) s.transcript.events else previousEvents
                    previousMarkers = if (!old.loading) s.transcript.markers else previousMarkers
                    val seed = old.firstSeed ?: if (!window.seeded) null else if (s.seededFromCache) ReadingSource.CACHE else ReadingSource.NETWORK
                    mutable.value = old.copy(window = window, session = s, denied = false, firstSeed = seed)
                }
            }
        }
    }
    fun position(seq: Long, offset: Int, follow: Boolean) {
        if (bookmark.seq == seq && bookmark.offset == offset && bookmark.following == follow) return
        following = follow
        bookmark = ReadingBookmark(seq, offset, follow)
        saveJob?.cancel()
        saveJob = owner.launch { delay(300); save() }
    }
    /** The reader rests where no transcript row is in view (on the cards): whether they follow still decides if a resync reseeds under them. */
    fun reading(follow: Boolean) {
        if (following == follow) return
        following = follow
        bookmark = bookmark.copy(following = follow)
        saveJob?.cancel()
        saveJob = owner.launch { delay(300); save() }
    }
    private suspend fun save() {
        if (mutable.value.denied) return
        val window = mutable.value.window
        val index = window.events.indexOfFirst { it.seq >= bookmark.seq }.coerceAtLeast(0)
        var count = 200
        fun slice(): ReadingBookmark {
            val from = if (bookmark.following) (window.events.size - count).coerceAtLeast(0) else (index - count / 3).coerceAtLeast(0)
            val events = window.events.drop(from).take(count)
            val nextHasOlder = window.hasOlder || from > 0
            val nextMarkers = TimelineMarker.merge(
                window.markers,
                emptyList(),
                hasOlder = nextHasOlder,
                minSeq = events.firstOrNull()?.seq,
                maxSeq = if (from + events.size < window.events.size) events.lastOrNull()?.seq else null,
            )
            return bookmark.copy(accessRevision = access.revision, window = window.copy(
                events = events,
                hasOlder = nextHasOlder,
                newerAfter = if (from + events.size < window.events.size) events.lastOrNull()?.seq else window.newerAfter,
                markers = nextMarkers,
            ))
        }
        var saved = slice()
        var bytes = Wire.json.encodeToString(saved).encodeToByteArray()
        while (bytes.size > CACHE_LIMIT && count > 1) {
            count /= 2; saved = slice(); bytes = Wire.json.encodeToString(saved).encodeToByteArray()
        }
        if (bytes.size > CACHE_LIMIT) {
            // No giant payloads in saved state; online restore can page around the saved sequence.
            saved = saved.copy(window = ReadingWindow())
            bytes = Wire.json.encodeToString(saved).encodeToByteArray()
        }
        try { cache.write(cacheKey, saved.accessRevision, bytes) }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { mutable.update { it.copy(error = "Couldn't save reading position. Keep this session open and retry.") } }
    }
    fun older() {
        val window = mutable.value.window
        if (!window.hasOlder) return
        val before = window.events.firstOrNull()?.seq ?: return
        page { old ->
            val loaded = read { api.page("before" to "$before") }
            val next = old.window.older(loaded)
            val grew = next.events.firstOrNull()?.seq != before
            val anchorSeq = if (following || !grew) null else bookmark.seq.takeIf { it > 0 } ?: before
            val anchorOffset = if (anchorSeq != null && bookmark.seq > 0) bookmark.offset else 0
            old.copy(window = next, targetSeq = anchorSeq, targetOffset = anchorOffset,
                targetTick = if (grew || following) old.targetTick + 1 else old.targetTick)
        }
    }
    fun newer() {
        val after = mutable.value.window.newerAfter ?: return
        page { old ->
            val loaded = read { api.page("after" to "$after") }
            val prevFirst = old.window.events.firstOrNull()?.seq
            val next = old.window.newer(loaded)
            val trimmedHead = prevFirst != null && next.events.firstOrNull()?.seq != prevFirst
            val anchorSeq = if (trimmedHead) bookmark.seq.takeIf { it > 0 } ?: after else null
            val anchorOffset = if (anchorSeq != null && bookmark.seq > 0) bookmark.offset else 0
            old.copy(
                window = next,
                targetSeq = anchorSeq,
                targetOffset = anchorOffset,
                targetTick = if (trimmedHead) old.targetTick + 1 else old.targetTick,
            )
        }
    }
    fun show(seq: Long, highlight: Boolean = true) {
        following = false
        val mark = seq.takeIf { highlight }
        mutable.update { it.copy(targetSeq = seq, targetOffset = 0, targetTick = it.targetTick + 1, highlightSeq = mark) }
        scheduleHighlightClear(mark)
    }
    /** Search this session's entire persisted history (`GET /sessions/:id/events/search`). */
    suspend fun searchEvents(q: String, limit: Int = io.orbitd.android.text.SessionFindLogic.SEARCH_LIMIT): EventSearchResponse =
        read { api.searchEvents(q, limit) }
    /** Jump to a matching event by [seq], loading older (or newer, when detached) pages until [seq]
     * sits in the reading window, then unpinning, scrolling to it, and flashing it. */
    fun jumpToSeq(seq: Long, onDone: () -> Unit = {}) {
        val currentWindow = mutable.value.window
        val first = currentWindow.events.firstOrNull()?.seq
        val last = currentWindow.events.lastOrNull()?.seq
        if (first != null && last != null && seq in first..last) {
            show(seq, highlight = true)
            onDone()
            return
        }
        following = false
        page(replace = true, onFinish = onDone) { old ->
            var window = old.window
            for (step in 0 until io.orbitd.android.text.SessionFindLogic.MAX_LOAD_PAGES) {
                val oldest = window.events.firstOrNull()?.seq ?: break
                if (seq >= oldest || !window.hasOlder) break
                val loaded = read { api.page("before" to "$oldest") }
                val next = window.older(loaded)
                if (next.events.firstOrNull()?.seq == oldest) break
                window = next
            }
            for (step in 0 until io.orbitd.android.text.SessionFindLogic.MAX_LOAD_PAGES) {
                val newest = window.events.lastOrNull()?.seq ?: break
                val after = window.newerAfter ?: break
                if (seq <= newest) break
                val loaded = read { api.page("after" to "$after") }
                val next = window.newer(loaded)
                if (next.newerAfter == after && next.events.lastOrNull()?.seq == newest) break
                window = next
            }
            old.copy(window = window, targetSeq = seq, targetOffset = 0, targetTick = old.targetTick + 1, highlightSeq = seq)
        }
    }
    private fun scheduleHighlightClear(seq: Long?) {
        highlightJob?.cancel()
        if (seq == null) return
        highlightJob = owner.launch {
            delay(HIGHLIGHT_DURATION_MS)
            mutable.update { if (it.highlightSeq == seq) it.copy(highlightSeq = null) else it }
        }
    }
    override suspend fun full(seq: Long): RunEvent {
        val version = generation
        val event = read(recordScoped = true) { api.full(seq) }
        if (version != generation || mutable.value.denied || !cache.valid(access.revision)) throw CancellationException("Reading access changed")
        return event
    }
    fun openRecord(record: String) {
        following = false
        page(replace = true) { old ->
            try {
                val page = read(recordScoped = true) { api.page("around" to record) }
                val anchor = page.anchor ?: error("Missing anchor")
                val anchorSeq = anchor.seq ?: anchor.afterSeq?.seqOrNull
                val isHead = anchor.afterSeq == TimelineMarkerPlacement.Head || anchorSeq == null
                val markerId = anchor.id.takeIf { anchor.kind == "marker" }
                old.copy(
                    window = ReadingWindow().seed(page),
                    targetSeq = anchorSeq,
                    targetOffset = 0,
                    targetTick = old.targetTick + 1,
                    targetMarkerId = markerId,
                    targetHead = isHead,
                    highlightSeq = anchorSeq,
                )
            } catch (error: ApiError) {
                if (error.status == 404) old.copy(error = "That message is not in this session") else throw error
            }
        }
    }
    fun latest() {
        following = true
        page(replace = true) { old -> old.copy(window = ReadingWindow().seed(read { api.page("tail" to "200") }),
            targetSeq = null, targetMarkerId = null, targetHead = false, targetTick = old.targetTick + 1, highlightSeq = null) }
    }
    private fun restore(seq: Long, offset: Int) {
        page(replace = true) { old ->
            val loaded = read { api.page("before" to "${seq + 1}") }
            old.copy(window = ReadingWindow().seed(loaded).copy(newerAfter = loaded.events.lastOrNull()?.seq),
                targetSeq = seq, targetOffset = offset, targetTick = old.targetTick + 1)
        }
    }
    fun retry() {
        store.refreshSession()
        val state = mutable.value
        if (!state.window.seeded && state.targetSeq != null) restore(state.targetSeq, state.targetOffset)
        else if (!state.window.seeded) latest() else mutable.update { it.copy(error = null) }
    }
    private fun page(replace: Boolean = false, onFinish: (() -> Unit)? = null, load: suspend (ReadingState) -> ReadingState) {
        if (mutable.value.denied || pageJob?.isActive == true && !replace) { onFinish?.invoke(); return }
        if (replace) { generation++; pageJob?.cancel() }
        val version = generation
        pageJob = owner.launch {
            mutable.update { it.copy(loading = true, error = null) }
            try {
                val old = mutable.value
                val loaded = load(old)
                ensureActive()
                if (version == generation) {
                    mutable.update {
                        val window = it.session?.transcript?.let { tail -> loaded.window.live(tail, following) } ?: loaded.window
                        loaded.copy(session = it.session, loading = false, window = window,
                            firstSeed = it.firstSeed ?: ReadingSource.NETWORK.takeIf { window.seeded })
                    }
                    if (replace) scheduleHighlightClear(loaded.highlightSeq)
                }
                save()
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (version == generation) mutable.update { it.copy(loading = false, error = directoryError(error, l10n)) }
            } finally {
                onFinish?.invoke()
            }
        }
    }
    private suspend fun withdraw(session: SessionState?) {
        generation++; pageJob?.cancel(); saveJob?.cancel(); highlightJob?.cancel()
        mutable.value = ReadingState(session = session, ready = true, denied = true)
        bookmark = ReadingBookmark()
        // Finishing a denial must survive removal of the row/route that initiated the request.
        withContext(NonCancellable) { access = cache.revoke() }
    }
    private suspend fun <T> read(recordScoped: Boolean = false, load: suspend () -> T): T {
        try { return load() }
        catch (error: ApiError) {
            var denial: ApiError? = error.takeIf { it.status == 403 || it.status == 404 && !recordScoped }
            if (recordScoped && error.status == 404) {
                // around/full can fail for one missing record in an otherwise accessible session.
                try { auth.request(handle, ApiRequest(listOf("sessions", id))) }
                catch (check: ApiError) { if (check.status in setOf(403, 404)) denial = check else throw check }
            }
            denial?.let {
                store.reportReadDenial(handle, id, it)
                withdraw(store.state.value.session?.takeIf { s -> s.id == id && s.accessDenied })
            }
            throw error
        }
    }
    override fun close() { generation++; owner.cancel(); scope.launch { save() } }
    companion object {
        private const val CACHE_LIMIT = 1024 * 1024
        /** How long a jumped-to record stays tinted before clearing (iOS `ConsoleModel.recordRequestFollowed`, web `.record-flash`). */
        internal const val HIGHLIGHT_DURATION_MS = 2_400L
    }
}
