package io.orbitd.android.core.realtime

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

/** How long the store gathers a burst of account events before it reads what they moved (RealtimeStore.EVENT_WINDOW_MS, R1). */
private const val WINDOW_MS = 500L

@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeStoreTest {
    /** [readsBefore] is how many REST reads had been made when this stream connected. */
    private class Connection(val request: HttpRequest, val readsBefore: Int) {
        val frames = Channel<SseFrame>(Channel.UNLIMITED)
        var closed = false
        suspend fun emit(json: String) { frames.send(SseFrame(json, null, null)) }
    }
    private class Streams(private val reads: () -> Int) : EventTransport {
        val all = mutableListOf<Connection>()
        /** Holds the account stream's opening, as a slow connection does. */
        var heldControl: CompletableDeferred<Unit>? = null
        override suspend fun stream(request: HttpRequest, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit) {
            val connection = Connection(request, reads()).also { all += it }
            if (request.api.path == listOf("events")) heldControl?.await()
            try { onOpen(); for (frame in connection.frames) onFrame(frame) } finally { connection.closed = true }
        }
        fun session() = all.last { it.request.api.path.size > 1 }
        fun control() = all.last { it.request.api.path == listOf("events") }
    }
    private class Rig(val scope: TestScope) {
        val credentials = MemoryCredentials()
        val instances = MemoryInstances()
        val data = MemoryData()
        val streams = Streams { reads.size }
        val reads = mutableListOf<HttpRequest>()
        var markers = "[]"
        var rows = listOf("""{"seq":1,"type":"user","payload":{"text":"initial"}}""")
        /** One-shot statuses for `after=` page reads, keyed by their cursor. */
        val pageFailures = mutableMapOf<Long, Int>()
        var pending = true
        var title = "original"
        var openResponse: String? = null
        var workspaces = """[{"id":"w1","name":"Alpha"}]"""
        var directoryError: Int? = null
        var detailError: Int? = null
        var project = false
        /** The server's own null: a 200 with no body, as `promotions/current` answers for a project asking nothing. */
        var emptyPromotion = false
        /** `promotions/current` answering a candidate in this state instead. */
        var promotionState: String? = null
        /** The project document's `startedAt` as raw JSON — `null` for a project nobody has started — or no document of its own. */
        var projectStartedAt: String? = null
        /** How `projects/p1/integration` answers. */
        var integrationStatus = 200
        var heldDirectory: CompletableDeferred<Unit>? = null
        var heldDetail: CompletableDeferred<Unit>? = null
        fun response(json: String) = ApiResponse(200, json.encodeToByteArray())
        fun row(seq: Long) = """{"seq":$seq,"type":"assistant","payload":{"text":"row $seq"}}"""
        fun event(seq: Long) = Wire.decode(row(seq).encodeToByteArray(), RunEvent.serializer())
        fun seq(row: String) = Wire.decode(row.encodeToByteArray(), RunEvent.serializer()).seq
        /** The queries of the `after=` page reads in `reads[from until until]`, to compare with [page]. */
        fun pages(from: Int = 0, until: Int = reads.size) =
            reads.subList(from, until).map { it.api.query.toMap() }.filter { "after" in it }
        /** The query the store sends for the page past [after]. */
        fun page(after: Long) = mapOf("maxPayload" to "2048", "after" to "$after", "limit" to "200")
        /** The directory's list reads in `reads[from until]`, in order: `sessions?view=open`, `workspaces`, `session-folders`,
         * `session-tags`, `runners`. A session's own reads (`sessions/s1/…`) are not lists. The Open list's `since=` cursor is left
         * out: [openReads] has it. */
        fun lists(from: Int) = reads.subList(from, reads.size).map { it.api }.filter { it.path.size == 1 && it.path[0] in directoryPaths }
            .map { api -> api.query.filter { it.first != "since" }.let { query ->
                api.path[0] + query.joinToString("&", prefix = if (query.isEmpty()) "" else "?") { (k, v) -> "$k=$v" } } }
        /** The Open list's reads in `reads[from until]`, by the `since=` cursor each asked against (null: none). */
        fun openReads(from: Int) = reads.subList(from, reads.size).map { it.api }
            .filter { it.path == listOf("sessions") && it.query.toMap()["view"] == "open" }.map { it.query.toMap()["since"] }
        /** The open conversation's snapshot reads in `reads[from until]`: its detail, `sessions/<id>`. */
        fun snapshots(from: Int, id: String = "s1") = reads.subList(from, reads.size).count { it.api.path == listOf("sessions", id) }
        private val directoryPaths = setOf("sessions", "workspaces", "session-folders", "session-tags", "runners")
        /** One account event of [type] on the account stream, and the store's turn to take it. */
        suspend fun event(type: String, sessionId: String = "s2", data: String = "{}") {
            streams.control().emit("""{"type":"$type","sessionId":"$sessionId","data":$data}""")
            scope.runCurrent()
        }
        fun client(dispatcher: CoroutineDispatcher = StandardTestDispatcher(scope.testScheduler)) = AuthSession(HttpTransport { request ->
            reads += request
            val path = request.api.path
            when {
                path == listOf("auth", "logout") -> response("{}")
                path.first() == "auth" -> response(Wire.json.encodeToString(io.orbitd.android.core.protocol.LoginResponse.serializer(), tokens("bob")))
                path == listOf("sessions") -> {
                    val captured = title
                    heldDirectory?.let { withContext(NonCancellable) { it.await() } }
                    directoryError?.let { return@HttpTransport ApiResponse(it, "{}".encodeToByteArray()) }
                    openResponse?.let { return@HttpTransport response(it) }
                    response("""[{"id":"s1","title":"$captured","status":"RUNNING","capabilities":{"canSend":true},"permissionMode":"safe"}]""")
                }
                path == listOf("workspaces") -> response(workspaces)
                path.size == 1 -> response("[]")
                path.last() == "page" -> {
                    val query = request.api.query.toMap()
                    val after = query["after"]?.toLong()
                    after?.let { pageFailures.remove(it) }?.let { return@HttpTransport ApiResponse(it, "{}".encodeToByteArray()) }
                    val selected = rows.filter { after == null || seq(it) > after }
                    // As the server pages: `limit` events above `after` and the cursor past them, or the newest `tail`.
                    val limit = query["limit"]?.toInt()
                    val page = if (limit != null) selected.take(limit) else selected.takeLast(query["tail"]?.toInt() ?: selected.size)
                    val next = if (limit != null && selected.size > limit) seq(page.last()) else null
                    response("""{"events":[${page.joinToString()}],"hasMore":false,"after":$next,"markers":$markers}""")
                }
                path == listOf("sessions", "s1") || path == listOf("sessions", "s2") -> {
                    val captured = detailError
                    heldDetail?.let { withContext(NonCancellable) { it.await() } }
                    captured?.let { return@HttpTransport ApiResponse(it, "{}".encodeToByteArray()) }
                    response("""{"id":"${path.last()}","status":"RUNNING"${if (project) ",\"taskId\":\"t1\",\"projectId\":\"p1\"" else ""}}""")
                }
                emptyPromotion && path.takeLast(2) == listOf("promotions", "current") -> ApiResponse(200, ByteArray(0))
                promotionState != null && path.takeLast(2) == listOf("promotions", "current") ->
                    response("""{"promotionId":"pr-1","state":"$promotionState","sourceRef":"refs/heads/project/p1","upstreamRef":"refs/heads/main"}""")
                projectStartedAt != null && path == listOf("projects", "p1") -> response("""{"id":"p1","startedAt":$projectStartedAt}""")
                path == listOf("projects", "p1", "integration") -> if (integrationStatus != 200) ApiResponse(integrationStatus, "{}".encodeToByteArray())
                    else response("""{"repository":"acme/payments-api","upstreamRef":null,"lastMainBranch":{"branch":"master"}}""")
                path.last() in setOf("approvals", "turns", "background") ->
                    response(if (pending) """[{"id":"pending-card-marker","status":"PENDING"}]""" else "[]")
                else -> response(if (pending) """{"pending":[{"id":"standing-card-marker"}]}""" else "null")
            }
        }, credentials, instances, data, "test", dispatcher = dispatcher, eventTransport = streams)

        /** The saved list's record, which its text is empty before anything has written. */
        fun savedKey() = data.values.keys.first { it.third == "directory-v1" }
        fun saved() = data.values.entries.firstOrNull { it.key.third == "directory-v1" }?.value?.decodeToString().orEmpty()

        suspend fun start(witness: RealtimeWitness? = null, midRound: suspend () -> Unit = {}): Pair<AuthSession, RealtimeStore> {
            credentials.value = StoredSession(serverA.value, tokens())
            instances.value = serverA.value
            val auth = client()
            auth.restore()
            val store = RealtimeStore(auth, scope.backgroundScope, witness = witness, midRound = midRound)
            store.selectSession("s1")
            store.setNetwork(true, "wifi")
            store.setForeground(true)
            scope.runCurrent()
            return auth to store
        }
    }

    @Test fun bothStreamsAndEveryNonReplayableReadRecoverOnForeground() = runTest {
        val rig = Rig(this)
        rig.project = true
        val (_, store) = rig.start()
        assertEquals(2, rig.streams.all.count { !it.closed })
        assertTrue(store.state.value.directoryFresh)
        assertTrue(store.state.value.session!!.fresh)
        assertEquals(1, store.state.value.session!!.snapshot!!.approvals.size)
        val paths = rig.reads.map { it.api.path.joinToString("/") }.toSet()
        assertTrue(paths.containsAll(setOf("sessions/s1/approvals", "sessions/s1/turns", "sessions/s1/background",
            "tasks/evidence-decisions/pending", "tasks/t1/owner-confirmation", "projects/p1/open-items",
            "projects/p1/acceptance/criteria-decisions/pending", "projects/p1/acceptance/confirmation",
            "projects/p1/promotions/current", "projects/p1")))
        store.setForeground(false)
        runCurrent()
        assertTrue(rig.streams.all.all { it.closed })
        assertFalse(store.state.value.session!!.fresh)
        rig.pending = false
        rig.title = "changed while backgrounded"
        store.setForeground(true)
        runCurrent()
        assertEquals(2, rig.streams.all.count { !it.closed })
        assertEquals("changed while backgrounded", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        assertTrue(store.state.value.session!!.snapshot!!.approvals.isEmpty())
        assertTrue(store.state.value.session!!.snapshot!!.queuedTurns.isEmpty())
        assertTrue(store.state.value.session!!.snapshot!!.background.isEmpty())
        assertEquals("null", store.state.value.session!!.snapshot!!.standing["ownerConfirmation"].toString())
    }

    /** One AuthSession's reading-access step that never resumes holds up no other AuthSession's store. In the app's Robolectric tests
     * such a step is a resume the main looper's reset dropped as its test ended: while one lock served the process, every later test's
     * store waited on it before the open conversation's snapshot, stream and transcript, for the rest of the JVM. */
    @Test fun aReadingAccessStepThatNeverResumesHoldsUpNoOtherSessionsStore() = runTest {
        val never = CompletableDeferred<Unit>()
        val stalled = AuthSession(HttpTransport { ApiResponse(200, "{}".encodeToByteArray()) },
            MemoryCredentials().apply { value = StoredSession(serverA.value, tokens()) },
            MemoryInstances().apply { value = serverA.value }, object : SessionDataStore {
                override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? { never.await(); return null }
                override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) = Unit
                override suspend fun clearAll() = Unit
            }, "test", dispatcher = StandardTestDispatcher(testScheduler))
        stalled.restore()
        val handle = (stalled.state.value as AuthState.SignedIn).handle
        val step = backgroundScope.launch { ReadingCache(stalled, handle, "s1").permission() }
        runCurrent()
        assertTrue(step.isActive)
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertNotNull("the open conversation never reached its snapshot", store.state.value.session?.snapshot)
        assertTrue(rig.reads.any { it.api.path == listOf("sessions", "s1", "approvals") })
        assertTrue(rig.reads.any { it.api.path.takeLast(2) == listOf("events", "page") })
    }

    /** A07-14 (iOS 0588fe262): the snapshot reads the turns in their active view, which lists the head a runner has taken beside the
     * queue — the bare view leaves it out — and every read of it does, a re-read included. */
    /** The stream never carries a marker: this read is how one projected after the tail page reaches the open conversation. */
    @Test fun refreshedMarkersJoinTheOpenTranscriptWithoutMovingItsEvents() = runTest {
        val rig = Rig(this)
        val (auth, store) = rig.start()
        val before = store.state.value.session!!.transcript
        assertTrue(before.markers.isEmpty())
        rig.markers = """[{"id":"open_item:i1","kind":"open_item","refId":"i1","at":"2026-12-22T08:00:00.000Z","afterSeq":1}]"""
        store.refreshMarkers((auth.state.value as AuthState.SignedIn).handle, "s2"); runCurrent()
        assertTrue("another session's read is not this one's", store.state.value.session!!.transcript.markers.isEmpty())
        store.refreshMarkers((auth.state.value as AuthState.SignedIn).handle, "s1"); runCurrent()
        val after = store.state.value.session!!.transcript
        assertEquals(listOf("open_item:i1"), after.markers.map { it.id })
        assertSame(before.events, after.events)
        assertEquals(before.resumeSeq, after.resumeSeq)
    }

    @Test fun theTurnsAreReadInTheirActiveView() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        store.refreshSession(); runCurrent()
        val turns = rig.reads.filter { it.api.path == listOf("sessions", "s1", "turns") }
        assertTrue(turns.size >= 2)
        assertTrue(turns.all { it.api.query == listOf("view" to "active") })
    }

    /** A project nobody has started has no promotion: the server's null for it is a read like any other, and the
     * conversation stays fresh with its cards (the coordinator's start request among them). */
    @Test fun aReadAnsweredWithNoBodyIsNullNotAFailedSnapshot() = runTest {
        val rig = Rig(this)
        rig.project = true; rig.pending = false; rig.emptyPromotion = true
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.fresh)
        assertEquals(kotlinx.serialization.json.JsonNull, store.state.value.session!!.snapshot!!.standing["promotion"])
        assertTrue(rig.reads.any { it.api.path.joinToString("/") == "projects/p1/promotions/current" })
    }

    /** The start card's Main branch row is drawn from the project's integration read, which a project nobody has started reads with
     * its conversation — so the card is never drawn on main and then moved — and a started one does not read at all. */
    @Test fun anUnstartedProjectsConversationReadsItsIntegration() = runTest {
        val rig = Rig(this)
        rig.project = true; rig.pending = false; rig.projectStartedAt = "null"
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.fresh)
        val read = store.state.value.session!!.snapshot!!.standing["integration"] as kotlinx.serialization.json.JsonObject
        assertEquals("acme/payments-api", (read["repository"] as kotlinx.serialization.json.JsonPrimitive).content)
    }

    @Test fun aStartedProjectsConversationDoesNotReadItsIntegration() = runTest {
        val rig = Rig(this)
        rig.project = true; rig.pending = false; rig.projectStartedAt = "\"2026-10-10T00:00:00Z\""
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.fresh)
        assertNull(store.state.value.session!!.snapshot!!.standing["integration"])
        assertFalse(rig.reads.any { it.api.path == listOf("projects", "p1", "integration") })
    }

    /** A started project's conversation reads its line while its merge candidate is BLOCKED (A11-11, iOS befc9694c): the review names
     * the landing in front of the candidate off it. A candidate in any other state reads nothing more (below). */
    @Test fun aBlockedCandidatesConversationReadsTheLineItIsBehind() = runTest {
        val rig = Rig(this)
        rig.project = true; rig.pending = false; rig.projectStartedAt = "\"2026-10-10T00:00:00Z\""; rig.promotionState = "BLOCKED"
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.fresh)
        assertTrue(rig.reads.any { it.api.path == listOf("projects", "p1", "integration") })
        assertTrue(store.state.value.session!!.snapshot!!.standing["integration"] is kotlinx.serialization.json.JsonObject)
    }

    @Test fun aCandidateThatIsNotBlockedReadsNoLine() = runTest {
        val rig = Rig(this)
        rig.project = true; rig.pending = false; rig.projectStartedAt = "\"2026-10-10T00:00:00Z\""; rig.promotionState = "READY"
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.fresh)
        assertFalse(rig.reads.any { it.api.path == listOf("projects", "p1", "integration") })
        assertNull(store.state.value.session!!.snapshot!!.standing["integration"])
    }

    @Test fun deselectSessionOnlyClearsMatchingSelection() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertEquals("s1", store.state.value.session?.id)
        store.selectSession("s2"); runCurrent()
        assertEquals("s2", store.state.value.session?.id)
        // Exiting s1 disposes after s2 already mounted: s2 must stay selected.
        store.deselectSession("s1"); runCurrent()
        assertEquals("s2", store.state.value.session?.id)
        // Exiting s2 clears the selection once it matches.
        store.deselectSession("s2"); runCurrent()
        assertNull(store.state.value.session)
    }

    /** A read of it that fails costs the conversation nothing: the snapshot is fresh without it, and the card draws no row. */
    @Test fun aFailedIntegrationReadLeavesTheConversationFresh() = runTest {
        val rig = Rig(this)
        rig.project = true; rig.pending = false; rig.projectStartedAt = "null"; rig.integrationStatus = 503
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.fresh)
        assertTrue(rig.reads.any { it.api.path == listOf("projects", "p1", "integration") })
        assertNull(store.state.value.session!!.snapshot!!.standing["integration"])
    }

    @Test fun forbiddenAndMissingSessionWithdrawTranscriptAndCacheUntilAuthorityRecovers() = runTest {
        for (status in listOf(403, 404)) {
            val rig = Rig(this)
            val (auth, store) = rig.start()
            rig.detailError = status
            store.refreshSession(); runCurrent(); advanceTimeBy(101); runCurrent()
            assertTrue(store.state.value.session!!.accessDenied)
            assertNull(store.state.value.session!!.snapshot)
            assertTrue(store.state.value.session!!.transcript.events.isEmpty())
            rig.streams.session().emit("""{"seq":2,"type":"assistant","payload":{"text":"must stay hidden"}}""")
            runCurrent()
            assertTrue(store.state.value.session!!.transcript.events.isEmpty())
            val cache = RealtimeCache.read(auth, (auth.state.value as AuthState.SignedIn).handle)
            assertFalse(cache.sessions.containsKey("s1"))
            rig.detailError = null
            advanceTimeBy(1_001); runCurrent()
            assertFalse(store.state.value.session!!.accessDenied)
            assertTrue(store.state.value.session!!.fresh)
            assertEquals("initial", store.state.value.session!!.transcript.events.single().fields.text("text"))
            store.close(); runCurrent()
        }
    }

    @Test fun readDenialWithoutAReaderSurvivesColdAuthAndStoreRestoration() = runTest {
        val rig = Rig(this)
        val (auth, store) = rig.start()
        val handle = (auth.state.value as AuthState.SignedIn).handle
        store.selectSession(null); runCurrent()
        store.reportReadDenial(handle, "s1", ApiError.parse(403, "{}".toByteArray()))
        store.close(); runCurrent()
        val restoredAuth = rig.client()
        restoredAuth.restore()
        val restored = RealtimeStore(restoredAuth, backgroundScope)
        restored.selectSession("s1"); runCurrent()
        assertTrue(restored.state.value.session!!.accessDenied)
        assertTrue(restored.state.value.session!!.transcript.events.isEmpty())
        restored.setForeground(true); restored.setNetwork(true); runCurrent()
        assertFalse(restored.state.value.session!!.accessDenied)
        assertTrue(restored.state.value.session!!.fresh)
        assertEquals("initial", restored.state.value.session!!.transcript.events.single().fields.text("text"))
    }

    @Test fun readingCacheRevocationRejectsLateWritesButLeavesOtherScopesIntact() = runTest {
        val rig = Rig(this)
        val (auth, _) = rig.start()
        val handle = (auth.state.value as AuthState.SignedIn).handle
        val cache = ReadingCache(auth, handle, "s1")
        val other = ReadingCache(auth, handle, "s2")
        cache.write("reader-s1", 0, "default".toByteArray())
        cache.write("reader-s1-record", 0, "record".toByteArray())
        other.write("reader-s2", 0, "other".toByteArray())
        val denied = cache.revoke()
        assertNull(cache.read("reader-s1").second)
        assertNull(cache.read("reader-s1-record").second)
        cache.write("reader-s1", 0, "late write".toByteArray())
        assertEquals("other", other.read("reader-s2").second!!.decodeToString())
        cache.authorize(denied.revision)
        assertFalse(cache.valid(0))
        cache.write("reader-s1", 0, "late after recovery".toByteArray())
        assertEquals("default", cache.read("reader-s1").second!!.decodeToString())
        cache.write("reader-s1", denied.revision, "fresh".toByteArray())
        assertEquals("fresh", cache.read("reader-s1").second!!.decodeToString())
    }

    @Test fun authorityResponseStartedBeforeReadDenialCannotReleaseIt() = runTest {
        val rig = Rig(this)
        val (auth, store) = rig.start()
        rig.heldDetail = CompletableDeferred()
        store.refreshSession(); runCurrent()
        rig.detailError = 503
        store.reportReadDenial((auth.state.value as AuthState.SignedIn).handle, "s1", ApiError.parse(404, "{}".toByteArray()))
        val oldRequest = rig.heldDetail!!
        rig.heldDetail = null; oldRequest.complete(Unit); runCurrent()
        assertTrue(store.state.value.session!!.accessDenied)
        assertFalse(store.state.value.session!!.fresh)
        assertNull(store.state.value.session!!.snapshot)
        assertTrue(store.state.value.session!!.transcript.events.isEmpty())
    }

    @Test fun temporarySessionErrorRetainsOnlyStaleReadContent() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        rig.detailError = 503
        store.refreshSession(); runCurrent()
        assertFalse(store.state.value.session!!.fresh)
        assertFalse(store.state.value.session!!.accessDenied)
        assertEquals("initial", store.state.value.session!!.transcript.events.single().fields.text("text"))
    }

    /** The old stream delivered seq 3 but never the late seq 2, and live frames never moved the persisted frontier
     * past 1. The restored window reads that overlap over REST before its stream connects, which finds seq 2; the
     * stream then resumes from the frontier those pages proved, and onOpen reads one seam page from there. */
    @Test fun processRestoreReplaysOverlapToRecoverMissingOutOfOrderDurableEvent() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        rig.streams.session().emit("""{"seq":3,"type":"assistant","payload":{"text":"third"}}""")
        rig.streams.session().emit("""{"seq":0,"type":"text_delta","payload":{"text":"uncommitted animation"}}""")
        runCurrent()
        advanceTimeBy(101); runCurrent()
        assertEquals(1, store.state.value.session!!.transcript.resumeSeq)
        assertEquals(3, store.state.value.session!!.transcript.maxSeq)
        val persisted = rig.data.values.values.single().decodeToString()
        assertFalse(persisted.contains("uncommitted animation"))
        assertFalse(persisted.contains("pending-card-marker"))
        assertFalse(persisted.contains("standing-card-marker"))
        store.setForeground(false); runCurrent()
        store.close(); runCurrent()
        rig.rows = rig.rows + listOf("""{"seq":2,"type":"assistant","payload":{"text":"late second"}}""",
            """{"seq":3,"type":"assistant","payload":{"text":"third"}}""")
        val auth2 = rig.client()
        auth2.restore()
        val restored = RealtimeStore(auth2, backgroundScope)
        runCurrent()
        assertNotNull(restored.state.value.directory)
        assertFalse(restored.state.value.directoryFresh)
        assertNull(restored.state.value.session!!.snapshot)
        assertTrue(restored.state.value.session!!.transcript.textDrafts.isEmpty())
        val start = rig.reads.size
        restored.setNetwork(true, "cellular"); restored.setForeground(true); runCurrent()
        val stream = rig.streams.session()
        assertEquals(listOf(rig.page(1)), rig.pages(start, stream.readsBefore))
        assertEquals("3", stream.request.api.query.toMap()["sinceSeq"])
        assertEquals(listOf(rig.page(3)), rig.pages(stream.readsBefore))
        assertEquals(listOf(1L, 2L, 3L), restored.state.value.session!!.transcript.events.map { it.seq })
        assertEquals(3, restored.state.value.session!!.transcript.resumeSeq)
        rig.streams.session().emit(rig.rows[1]); runCurrent()
        assertEquals(3, restored.state.value.session!!.transcript.events.size)
    }

    /** P01's fully-drawn report names where the directory's rows came from: the copy the cache restored, until a read from the
     * server replaces it — not while one is still on the wire. */
    @Test fun aRestoredDirectoryIsCachedUntilAServerReadReplacesIt() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertTrue(store.state.value.directoryFresh)
        assertFalse(store.state.value.directoryCached)
        store.setForeground(false); runCurrent()
        store.close(); runCurrent()
        val auth = rig.client()
        auth.restore()
        val restored = RealtimeStore(auth, backgroundScope)
        runCurrent()
        assertNotNull(restored.state.value.directory)
        assertTrue(restored.state.value.directoryCached)
        rig.heldDirectory = CompletableDeferred()
        restored.setNetwork(true, "wifi"); restored.setForeground(true); runCurrent()
        assertTrue(restored.state.value.directoryRefreshing)
        assertTrue(restored.state.value.directoryCached)
        rig.heldDirectory!!.complete(Unit); runCurrent()
        assertTrue(restored.state.value.directoryFresh)
        assertFalse(restored.state.value.directoryCached)
    }

    /** The next launch's first frame (iOS `persistLaunchSnapshot`): written as the app leaves the foreground, and never by a read, which
     * on an account with work running comes every few seconds. What a launch reads is the list, not the transcripts beside it. */
    @Test fun theListIsSavedAsTheAppLeavesTheForegroundAndNotByAnyRead() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertTrue(store.state.value.directoryFresh)
        advanceTimeBy(101); runCurrent()
        assertFalse("a read wrote the list", rig.saved().contains("original"))
        assertFalse("the transcripts' record holds no list", rig.data.values.values.any { it.decodeToString().contains("Alpha") })
        store.setForeground(false); runCurrent()
        assertTrue(rig.saved().contains("original"))
        assertTrue(rig.saved().contains("Alpha"))
        store.close(); runCurrent()
        val auth = rig.client()
        auth.restore()
        val restored = RealtimeStore(auth, backgroundScope)
        assertFalse("not read yet", restored.state.value.directoryRestored)
        runCurrent()
        assertTrue(restored.state.value.directoryRestored)
        assertEquals("original", restored.state.value.directory!!.sessions["open"]!![0].text("title"))
        assertEquals(listOf("Alpha"), restored.state.value.directory!!.workspaces.map { it.text("name") })
    }

    /** Leaving the foreground again with the same rows writes nothing: an unchanged list of thousands of sessions costs no write. */
    @Test fun aListThatHasNotChangedIsNotWrittenAgain() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        store.setForeground(false); runCurrent()
        val first = rig.saved()
        rig.data.values[rig.savedKey()] = "not written again".encodeToByteArray()
        store.setForeground(true); runCurrent()
        assertTrue(store.state.value.directoryFresh)
        store.setForeground(false); runCurrent()
        assertEquals("not written again", rig.saved())
        rig.title = "moved"
        store.setForeground(true); runCurrent()
        assertTrue(store.state.value.directoryFresh)
        store.setForeground(false); runCurrent()
        assertTrue(rig.saved(), rig.saved().contains("moved"))
        assertNotEquals(first, rig.saved())
    }

    /** A run that never reached the server has nothing newer than the copy it started from, and leaves it as it was. */
    @Test fun aRunThatReadNothingLeavesTheSavedListAsItWas() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        store.setForeground(false); runCurrent()
        store.close(); runCurrent()
        rig.data.values[rig.savedKey()] = rig.data.values.getValue(rig.savedKey()).decodeToString().replace("original", "still the copy").encodeToByteArray()
        val auth = rig.client()
        auth.restore()
        val offline = RealtimeStore(auth, backgroundScope)
        runCurrent()
        offline.setForeground(true); runCurrent()
        offline.setForeground(false); runCurrent()
        assertTrue(rig.saved().contains("still the copy"))
    }

    /** A launch reads Open, and so does an event or a connect. Completed and Trash are the page's to read when it shows them. */
    @Test fun theStoreReadsTheOpenListAndNoOther() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        store.refreshDirectory(); runCurrent()
        val views = rig.reads.filter { it.api.path == listOf("sessions") }.map { it.api.query.toMap()["view"] }.toSet()
        assertEquals(setOf("open"), views)
        assertEquals(setOf("open"), store.state.value.directory!!.sessions.keys)
    }

    /** Retry does what it says: it does not wait out the backoff the failure started, which grows to many seconds. */
    @Test fun aRetryPressedDuringTheBackoffReadsNow() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        rig.directoryError = 500
        store.refreshDirectory(); runCurrent()
        assertEquals(500, store.state.value.directoryError?.httpStatus)
        rig.directoryError = null
        // No time passes.
        store.refreshDirectory(); runCurrent()
        assertNull(store.state.value.directoryError)
        assertTrue(store.state.value.directoryFresh)
    }

    /** A saved list naming no workspace is no list to draw from: an empty account's landing is the server's to decide. */
    @Test fun anEmptyAccountStartsFromNoCopy() = runTest {
        val rig = Rig(this)
        rig.workspaces = "[]"
        val (_, store) = rig.start()
        store.setForeground(false); runCurrent()
        store.close(); runCurrent()
        val auth = rig.client()
        auth.restore()
        val restored = RealtimeStore(auth, backgroundScope)
        runCurrent()
        assertTrue(restored.state.value.directoryRestored)
        assertNull(restored.state.value.directory)
        assertFalse(restored.state.value.directoryCached)
    }

    /** Live frames never move the REST frontier, so the next connect after a drop or a clean close would replay all
     * they carried over the uncompressed stream. It closes that gap over REST pages first and resumes past it. */
    @Test fun aDroppedOrClosedStreamClosesItsGapOverRestBeforeReconnecting() = runTest {
        for (cause in listOf(NetworkException(), null)) {
            val rig = Rig(this)
            val (_, store) = rig.start()
            val ended = rig.streams.session()
            rig.rows = rig.rows + (2L..150L).map { rig.row(it) }
            rig.rows.subList(1, 10).forEach { ended.emit(it) }
            runCurrent()
            assertEquals(10, store.state.value.session!!.transcript.maxSeq)
            assertEquals(1, store.state.value.session!!.transcript.resumeSeq)
            val start = rig.reads.size
            ended.frames.close(cause)
            runCurrent(); advanceTimeBy(1_001); runCurrent()
            val stream = rig.streams.session()
            assertNotSame(ended, stream)
            assertEquals(listOf(rig.page(1)), rig.pages(start, stream.readsBefore))
            assertEquals("150", stream.request.api.query.toMap()["sinceSeq"])
            assertEquals((1L..150L).toList(), store.state.value.session!!.transcript.events.map { it.seq })
            store.close(); runCurrent()
        }
    }

    /** Restores a saved transcript of event 1, then adds rows up to [last] on the server; returns the restored store. */
    private suspend fun TestScope.reopen(rig: Rig, last: Long): RealtimeStore {
        rig.rows = rig.rows + (2L..last).map { rig.row(it) }
        val auth = rig.client()
        auth.restore()
        return RealtimeStore(auth, backgroundScope)
    }

    /** Every distinct set of events the window held while [block] ran, in order: what a reader's list would have drawn. */
    private fun TestScope.drawn(store: RealtimeStore, into: MutableList<List<Long>>) {
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            store.state.collect { s ->
                val seqs = s.session?.transcript?.events?.map { it.seq } ?: return@collect
                if (seqs.isNotEmpty() && into.lastOrNull() != seqs) into += seqs
            }
        }
    }

    /** A gap that fits one page is read with one page request and lands in one publish before the stream opens. */
    @Test fun aReopenWhoseGapFitsOnePageIsCaughtUpWithOnePageAndOnePublish() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        advanceTimeBy(101); runCurrent()
        store.close(); runCurrent()
        val restored = reopen(rig, 150)
        val start = rig.reads.size
        val seen = mutableListOf<List<Long>>()
        drawn(restored, seen)
        restored.setNetwork(true); restored.setForeground(true); runCurrent()
        val stream = rig.streams.session()
        assertEquals(listOf(rig.page(1)), rig.pages(start, stream.readsBefore))
        assertEquals("150", stream.request.api.query.toMap()["sinceSeq"])
        assertEquals(listOf(listOf(1L), (1L..150L).toList()), seen)
        assertEquals((1L..150L).toList(), restored.state.value.session!!.transcript.events.map { it.seq })
    }

    /** A gap wider than one page is not paged through: one tail request re-seeds the window at once, with no empty window
     * between and no backoff, so a following reader's window ends at the latest event after one change of content. */
    @Test fun aReopenWhoseGapIsWiderThanOnePageReseedsFromTheTailAtOnce() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        advanceTimeBy(101); runCurrent()
        store.close(); runCurrent()
        val restored = reopen(rig, 1_001)
        val start = rig.reads.size
        val seen = mutableListOf<List<Long>>()
        drawn(restored, seen)
        restored.setNetwork(true); restored.setForeground(true); runCurrent()
        val stream = rig.streams.session()
        assertEquals(listOf(rig.page(1)), rig.pages(start, stream.readsBefore))
        assertEquals(1, rig.reads.subList(start, stream.readsBefore).count { it.api.query.toMap()["tail"] == "200" })
        assertEquals("1001", stream.request.api.query.toMap()["sinceSeq"])
        assertEquals(listOf(listOf(1L), (802L..1_001L).toList()), seen)
        val transcript = restored.state.value.session!!.transcript
        // The reader's window, following, goes straight to the latest event; in history it keeps what it had.
        val window = ReadingWindow().seed(EventPage(listOf(rig.event(1)), false))
        assertEquals(1_001L, window.live(transcript, true).events.last().seq)
        assertEquals(listOf(1L), window.live(transcript, false).events.map { it.seq })
    }

    /** A catch-up read that fails is not retried before the stream: the stream attempt right after it is the retry,
     * from the current frontier. onOpen reads one seam page and does not follow its cursor; the replay carries the rest. */
    @Test fun aFailedCatchUpReadLeavesTheRetryToTheStreamFromTheCurrentFrontier() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        advanceTimeBy(101); runCurrent()
        store.close(); runCurrent()
        rig.pageFailures[1] = 503
        val restored = reopen(rig, 600)
        val start = rig.reads.size
        restored.setNetwork(true); restored.setForeground(true); runCurrent()
        val stream = rig.streams.session()
        assertEquals(listOf(rig.page(1)), rig.pages(start, stream.readsBefore))
        assertEquals("1", stream.request.api.query.toMap()["sinceSeq"])
        assertEquals(listOf(rig.page(1)), rig.pages(stream.readsBefore))
        assertEquals(ConnectionState.CONNECTED, restored.state.value.session!!.connection)
        assertEquals(201, restored.state.value.session!!.transcript.resumeSeq)
    }

    @Test fun resyncDropsWindowAndSeedsTailBeforeUsingNewCursor() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        rig.rows = listOf("""{"seq":2001,"type":"assistant","payload":{"text":"latest tail"}}""")
        rig.streams.session().emit("""{"type":"resync","seq":0,"payload":{}}""")
        runCurrent()
        assertTrue(store.state.value.session!!.transcript.events.isEmpty())
        advanceTimeBy(1001); runCurrent()
        assertEquals("2001", rig.streams.session().request.api.query.toMap()["sinceSeq"])
        assertEquals(listOf(2001L), store.state.value.session!!.transcript.events.map { it.seq })
    }

    /** D09 P02's `source`: a transcript the server's tail seeded is not the cache's; one restored from RealtimeCache is, through
     * the pages that close its gap, until a resync re-seeds it from the tail. */
    @Test fun aTranscriptSaysWhetherItsSeedCameFromTheCache() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertEquals(listOf(1L), store.state.value.session!!.transcript.events.map { it.seq })
        assertFalse("the cold open read its tail", store.state.value.session!!.seededFromCache)
        advanceTimeBy(101); runCurrent()
        store.close(); runCurrent()
        rig.rows = rig.rows + rig.row(2)
        val auth2 = rig.client()
        auth2.restore()
        val restored = RealtimeStore(auth2, backgroundScope)
        runCurrent()
        assertEquals(listOf(1L), restored.state.value.session!!.transcript.events.map { it.seq })
        assertTrue("restored from the device", restored.state.value.session!!.seededFromCache)
        restored.setNetwork(true, "wifi"); restored.setForeground(true); runCurrent()
        assertEquals(listOf(1L, 2L), restored.state.value.session!!.transcript.events.map { it.seq })
        assertTrue("the gap's pages leave the seed the cache's", restored.state.value.session!!.seededFromCache)
        rig.streams.session().emit("""{"type":"resync","seq":0,"payload":{}}""")
        runCurrent(); advanceTimeBy(1001); runCurrent()
        assertEquals(listOf(1L, 2L), restored.state.value.session!!.transcript.events.map { it.seq })
        assertFalse("a resync re-seeds it from the tail", restored.state.value.session!!.seededFromCache)
    }

    @Test fun openingPingCannotResetRepeatedResyncBackoff() = runTest {
        val rig = Rig(this)
        rig.start()
        suspend fun rejectWindow() {
            rig.streams.session().emit("""{"type":"ping","seq":0}""")
            rig.streams.session().emit("""{"type":"resync","seq":0}""")
            runCurrent()
        }
        rejectWindow()
        advanceTimeBy(1001); runCurrent()
        val connections = rig.streams.all.size
        rejectWindow()
        advanceTimeBy(1100); runCurrent()
        assertEquals(connections, rig.streams.all.size)
        advanceTimeBy(1000); runCurrent()
        assertEquals(connections + 1, rig.streams.all.size)
    }

    @Test fun accountEventsAreCountedByTypeAndTheConnectIsCounted() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertEquals(1L, store.state.value.controlConnects)
        assertEquals(emptyMap<String, Long>(), store.state.value.accountEvents)
        listOf("wiki.changed", "session.updated", "wiki.changed", "ping").forEach { type ->
            rig.streams.control().emit("""{"type":"$type","sessionId":"","data":{}}""")
        }
        runCurrent()
        assertEquals("pings are not account events", mapOf("wiki.changed" to 2L, "session.updated" to 1L), store.state.value.accountEvents)
    }

    /** docs/list-freshness-design.md §4 R1 and R5: a session's event is read once its window closes, half a second after it, and what
     * is read is the Open list alone — never the workspaces, folders, tags or runners, which no session event moves. */
    @Test fun aSessionEventReadsTheOpenListOnceItsWindowClosesAndNoOtherList() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val start = rig.reads.size
        val revision = store.state.value.invalidationRevision
        rig.event("session.updated")
        advanceTimeBy(WINDOW_MS - 1); runCurrent()
        assertEquals("nothing is read inside the window", emptyList<String>(), rig.lists(start))
        assertEquals(revision, store.state.value.invalidationRevision)
        advanceTimeBy(1); runCurrent()
        assertEquals(listOf("sessions?view=open"), rig.lists(start))
        assertEquals("the pages are asked once", revision + 1, store.state.value.invalidationRevision)
        // Short of the minute's safety read (OPEN_FALLBACK_MS).
        advanceTimeBy(59_000); runCurrent()
        assertEquals("and nothing more", listOf("sessions?view=open"), rig.lists(start))
    }

    /** A burst is one read: ten session events within 400 ms close one window and read the Open list once. */
    @Test fun tenEventsWithin400MsAreOneRead() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val start = rig.reads.size
        val revision = store.state.value.invalidationRevision
        repeat(10) { index ->
            rig.event(if (index % 2 == 0) "session.updated" else "approval.requested", "s$index")
            if (index < 9) advanceTimeBy(40)
        }
        advanceTimeBy(WINDOW_MS); runCurrent()
        advanceTimeBy(10_000); runCurrent()
        assertEquals(listOf("sessions?view=open"), rig.lists(start))
        assertEquals(revision + 1, store.state.value.invalidationRevision)
        assertEquals(5L, store.state.value.accountEvents["session.updated"])
    }

    /** Each library event reads its own list and nothing else; a workspace's is `agent.changed`. */
    @Test fun aLibraryEventReadsItsOwnListAndNothingElse() = runTest {
        for ((type, list) in listOf("tag.changed" to "session-tags", "folder.changed" to "session-folders", "agent.changed" to "workspaces")) {
            val rig = Rig(this)
            val (_, store) = rig.start()
            val start = rig.reads.size
            rig.event(type, "")
            advanceTimeBy(WINDOW_MS); runCurrent()
            assertEquals(type, listOf(list), rig.lists(start))
            store.close(); runCurrent()
        }
    }

    /** An event that moves none of the store's lists reads none of them: a task's or a project's asks the pages (the invalidation), the
     * wiki's only the wiki, and a type this build does not know asks for nothing at all. */
    @Test fun anEventThatMovesNoListOfTheStoresReadsNone() = runTest {
        for ((type, invalidates) in listOf("task.changed" to true, "project.changed" to true, "watch.changed" to true,
            "wiki.changed" to false, "made.up" to false)) {
            val rig = Rig(this)
            val (_, store) = rig.start()
            val start = rig.reads.size
            val revision = store.state.value.invalidationRevision
            rig.event(type, "")
            advanceTimeBy(WINDOW_MS); runCurrent()
            assertEquals(type, emptyList<String>(), rig.lists(start))
            assertEquals(type, if (invalidates) revision + 1 else revision, store.state.value.invalidationRevision)
            assertEquals(type, 1L, store.state.value.accountEvents[type])
            store.close(); runCurrent()
        }
    }

    /** A list is read once at a time: windows that close while its read is on the wire leave one more read behind it, not one each. */
    @Test fun aListIsOnTheWireOnceAtATime() = runTest {
        val rig = Rig(this)
        rig.start()
        val start = rig.reads.size
        val held = CompletableDeferred<Unit>()
        rig.heldDirectory = held
        repeat(3) {
            rig.event("session.updated")
            advanceTimeBy(WINDOW_MS); runCurrent()
        }
        assertEquals(listOf("sessions?view=open"), rig.lists(start))
        rig.heldDirectory = null
        held.complete(Unit); runCurrent()
        assertEquals(listOf("sessions?view=open", "sessions?view=open"), rig.lists(start))
    }

    /** A connect replays nothing, so it still reads every list at once, without waiting out a window. */
    @Test fun aConnectReadsEveryListAtOnce() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val start = rig.reads.size
        rig.streams.control().frames.close()
        runCurrent(); advanceTimeBy(301); runCurrent()
        assertEquals(2L, store.state.value.controlConnects)
        assertEquals(setOf("workspaces", "session-folders", "session-tags", "runners", "sessions?view=open"), rig.lists(start).toSet())
        assertEquals(5, rig.lists(start).size)
    }

    /** docs/realtime-control-plane-stream.md §4.8: the account stream declares the hint, and a `sessions.list_changed` is one
     * conditional read of the Open list, asked against its cursor — no other list, and no page asked to read again. */
    @Test fun aListChangedHintIsOneSinceReadOfTheOpenListAndNothingElse() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        assertEquals("the stream declares the hint", listOf("hints" to "list_changed"), rig.streams.control().request.api.query)
        val start = rig.reads.size
        val revision = store.state.value.invalidationRevision
        rig.event("sessions.list_changed", "", """{"version":"v2"}""")
        advanceTimeBy(5_000); runCurrent()
        assertEquals(listOf("sessions?view=open"), rig.lists(start))
        assertEquals("asked as a delta", 1, rig.openReads(start).count { it != null })
        assertEquals("a hint asks the pages nothing", revision, store.state.value.invalidationRevision)
        assertEquals(0, rig.snapshots(start))
        assertEquals(1L, store.state.value.accountEvents["sessions.list_changed"])
    }

    /** R1: hints are gathered for at least a second — the first is read at once, the ones of the second after it are one read behind. */
    @Test fun theHintsOfASecondAreOneReadBehindTheFirst() = runTest {
        val rig = Rig(this)
        rig.start()
        val start = rig.reads.size
        listOf(0L, 200L, 300L, 400L).forEach { wait ->
            advanceTimeBy(wait); rig.event("sessions.list_changed", "", """{"version":"v$wait"}""")
        }
        assertEquals("the first, at once", 1, rig.openReads(start).size)
        advanceTimeBy(100); runCurrent()
        assertEquals("then the rest of its second, once", 2, rig.openReads(start).size)
        advanceTimeBy(5_000); runCurrent()
        assertEquals(2, rig.openReads(start).size)
    }

    /** Once the connection has had a hint, a session's event moves its row on the next hint, not by a read of its own: the pages are
     * still asked, the Open list is not read. */
    @Test fun aHintedStreamsSessionEventsDoNotReadTheOpenList() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        rig.event("sessions.list_changed", "", """{"version":"v1"}""")
        advanceTimeBy(2_000); runCurrent()
        val start = rig.reads.size
        val revision = store.state.value.invalidationRevision
        rig.event("session.updated")
        advanceTimeBy(WINDOW_MS); runCurrent()
        advanceTimeBy(5_000); runCurrent()
        assertEquals(emptyList<String>(), rig.lists(start))
        assertEquals(revision + 1, store.state.value.invalidationRevision)
    }

    @Test fun aSandboxQueueChangeRefreshesTheOpenListWithoutItsCursor() = runTest {
        val rig = Rig(this)
        rig.openResponse = """{"full":true,"sessions":[{"id":"s1","phase":"IDLE"}],"cursor":"c0"}"""
        val (_, store) = rig.start()
        rig.event("sessions.list_changed", "", """{"version":"v1"}""")
        val start = rig.reads.size
        rig.openResponse = """{"full":true,"sessions":[{"id":"s1","phase":"IDLE","sandboxQueued":true}],"cursor":"c1"}"""
        rig.event("session.updated", "s1", """{"id":"s1","phase":"IDLE","sandboxQueued":true}""")
        assertEquals(listOf(""), rig.openReads(start))
        assertEquals("true", store.state.value.directory?.sessions?.get("open")?.single()?.text("sandboxQueued"))
        val next = rig.reads.size
        rig.openResponse = """{"full":true,"sessions":[{"id":"s1","phase":"IDLE"}],"cursor":"c2"}"""
        rig.event("session.updated", "s1", """{"id":"s1","phase":"IDLE"}""")
        assertEquals(listOf(""), rig.openReads(next))
        assertNull(store.state.value.directory?.sessions?.get("open")?.single()?.text("sandboxQueued"))
    }

    /** R1's safety read: the stream up and no hint, the Open list is read at most once a minute — and it is read. */
    @Test fun withTheStreamUpAndNoHintTheOpenListIsReadAtMostOnceAMinute() = runTest {
        val rig = Rig(this)
        rig.start()
        val start = rig.reads.size
        advanceTimeBy(59_999); runCurrent()
        assertEquals("nothing within the minute", 0, rig.openReads(start).size)
        advanceTimeBy(1); runCurrent()
        assertEquals("the safety read, by its cursor", listOf(true), rig.openReads(start).map { it != null })
        advanceTimeBy(59_999); runCurrent()
        assertEquals(1, rig.openReads(start).size)
        advanceTimeBy(3 * 60_000L); runCurrent()
        assertEquals("four minutes, four reads", 4, rig.openReads(start).size)
        assertEquals("and no other list", rig.lists(start).toSet(), setOf("sessions?view=open"))
    }

    /** Offline or in the background there is no safety read (R2, R3). */
    @Test fun theSafetyReadNeedsTheStreamUp() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        store.setForeground(false); runCurrent()
        val start = rig.reads.size
        advanceTimeBy(5 * 60_000L); runCurrent()
        assertEquals(0, rig.openReads(start).size)
    }

    /** D1 left the open conversation's snapshot (and the reader's cards behind it) read on every account event. An event about
     * another session, or another project, reads neither; one about this session or its project reads the snapshot exactly once. */
    @Test fun anEventAboutAnotherSessionDoesNotReadTheOpenConversationsSnapshot() = runTest {
        val rig = Rig(this)
        rig.project = true
        val (_, store) = rig.start()
        val start = rig.reads.size
        rig.event("session.updated", "s2")
        rig.event("approval.requested", "s2")
        rig.event("background.task", "s2")
        rig.event("project.changed", "", """{"id":"p9"}""")
        rig.event("task.changed", "s3", """{"taskId":"t9","taskIds":["t9"],"resync":false}""")
        advanceTimeBy(WINDOW_MS); runCurrent()
        advanceTimeBy(5_000); runCurrent()
        assertEquals("no snapshot read, so no card read behind one", 0, rig.snapshots(start))
        assertTrue(store.state.value.session!!.fresh)
        for ((type, session, data) in listOf(Triple("session.updated", "s1", "{}"), Triple("project.changed", "", """{"id":"p1"}"""),
            Triple("task.changed", "s3", """{"taskId":"t1","taskIds":["t1"],"resync":false}"""))) {
            val before = rig.reads.size
            rig.event(type, session, data)
            advanceTimeBy(WINDOW_MS); runCurrent()
            advanceTimeBy(5_000); runCurrent()
            assertEquals(type, 1, rig.snapshots(before))
        }
    }

    /** The runner's word on the mode the engine runs in — the Agent Tools report Claude Code's init frame rides in, a correction the
     * runner made — moved the detail's actual mode: the conversation's snapshot is read again then, not a minute later. Any other
     * engine notice reads nothing. */
    @Test fun aReportOfTheModeRunningReadsTheSnapshotAgain() = runTest {
        val rig = Rig(this)
        rig.start()
        val start = rig.reads.size
        rig.streams.session().emit("""{"seq":2,"type":"system","payload":{"subtype":"resumed"}}""")
        runCurrent(); advanceTimeBy(5_000); runCurrent()
        assertEquals("a notice that says nothing of the mode", 0, rig.snapshots(start))
        for ((seq, payload) in listOf(3 to """{"subtype":"permission_mode_corrected","mode":"auto"}""",
                4 to """{"subtype":"agent_tools","agentTools":{"engine":"claude","permissionMode":"default"}}""")) {
            val before = rig.reads.size
            rig.streams.session().emit("""{"seq":$seq,"type":"system","payload":$payload}""")
            runCurrent(); advanceTimeBy(5_000); runCurrent()
            assertEquals(payload, 1, rig.snapshots(before))
        }
    }

    @Test fun emptySessionIdNudgesRefetchAndDirectoryErrorRetainsRows() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val revision = store.state.value.invalidationRevision
        val start = rig.reads.size
        rig.streams.control().emit("""{"type":"folder.changed","sessionId":"","data":{"id":"f1"}}""")
        runCurrent(); advanceTimeBy(WINDOW_MS); runCurrent()
        assertTrue(store.state.value.invalidationRevision > revision)
        assertEquals(listOf("session-folders"), rig.lists(start))
        rig.directoryError = 403
        rig.event("session.updated")
        advanceTimeBy(WINDOW_MS); runCurrent()
        assertFalse(store.state.value.directoryFresh)
        assertEquals(403, store.state.value.directoryError!!.httpStatus)
        assertEquals(ConnectionState.CONNECTED, store.state.value.controlConnection)
        assertEquals("original", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        rig.directoryError = null
        rig.title = "new"
        advanceTimeBy(1001); runCurrent()
        assertTrue(store.state.value.directoryFresh)
        assertEquals("new", store.state.value.directory!!.sessions["open"]!![0].text("title"))
    }

    /** A05-9: a write's re-read is a read that left after the write was answered. One still on the wire from before — the
     * list poll, or the re-read of an earlier write — is not it: it is dropped rather than published, and read again. */
    @Test fun aRereadReturnsOnceAReadThatLeftAfterItHasLandedNotOneAlreadyOnTheWire() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val earlier = CompletableDeferred<Unit>()
        rig.title = "before the write"; rig.heldDirectory = earlier
        store.refreshDirectory(); runCurrent()
        val behind = CompletableDeferred<Unit>()
        rig.title = "after the write"; rig.heldDirectory = behind
        val reread = async { store.rereadDirectory() }
        runCurrent()
        earlier.complete(Unit); runCurrent()
        assertFalse("the read from before the write does not count", reread.isCompleted)
        assertEquals("nor is it published", "original", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        behind.complete(Unit); runCurrent()
        assertTrue(reread.isCompleted)
        assertEquals("after the write", store.state.value.directory!!.sessions["open"]!![0].text("title"))
    }

    /** An account with work running is never quiet for as long as its lists take to read. A read an account event overtakes is
     * still the newest there is, so it lands and the directory is read again behind it. Dropped, no read ever landed, and a
     * phone with no copy of its directory sat on the spinner with nothing wrong to show. */
    @Test fun aReadAccountEventsAlwaysOvertakeStillLands() = runTest {
        val rig = Rig(this)
        var held = CompletableDeferred<Unit>()
        rig.heldDirectory = held
        val (_, store) = rig.start()
        assertNull(store.state.value.directory)
        repeat(4) { round ->
            rig.event("session.updated")
            advanceTimeBy(WINDOW_MS); runCurrent()
            rig.title = "read $round"
            val next = CompletableDeferred<Unit>()
            rig.heldDirectory = next
            held.complete(Unit); runCurrent()
            held = next
            assertNotNull("read $round was overtaken and is still what there is to show", store.state.value.directory)
        }
        assertEquals("the rows keep moving behind the events", "read 2", store.state.value.directory!!.sessions["open"]!![0].text("title"))
    }

    /** A write's re-read still outranks an event: the read from before the write stays dropped when an event overtook it as well. */
    @Test fun aReadFromBeforeAWriteIsDroppedEvenWhenAnAccountEventOvertookItToo() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val earlier = CompletableDeferred<Unit>()
        rig.title = "before the write"; rig.heldDirectory = earlier
        store.refreshDirectory(); runCurrent()
        rig.event("session.updated")
        advanceTimeBy(WINDOW_MS); runCurrent()
        val behind = CompletableDeferred<Unit>()
        rig.title = "after the write"; rig.heldDirectory = behind
        val reread = async { store.rereadDirectory() }
        runCurrent()
        earlier.complete(Unit); runCurrent()
        assertFalse(reread.isCompleted)
        assertEquals("not published", "original", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        behind.complete(Unit); runCurrent()
        assertTrue(reread.isCompleted)
        assertEquals("after the write", store.state.value.directory!!.sessions["open"]!![0].text("title"))
    }

    /** An event says the rows are about to move, not that they stopped being good: nothing that draws from them goes back to
     * loading for it (`NewSessionComposer` blanks on `fresh`). On a busy account each of those would last as long as a read. */
    @Test fun anAccountEventReadsTheDirectoryAgainBehindTheRowsInPlace() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val read = CompletableDeferred<Unit>()
        rig.title = "moved"; rig.heldDirectory = read
        rig.event("session.updated")
        advanceTimeBy(WINDOW_MS); runCurrent()
        assertTrue(store.state.value.directoryFresh)
        assertFalse(store.state.value.directoryRefreshing)
        read.complete(Unit); runCurrent()
        assertEquals("moved", store.state.value.directory!!.sessions["open"]!![0].text("title"))
    }

    /** Nothing is replayed across a drop, so `fresh` takes a read that left after the stream opened (P06 `reconciled`). One from
     * before lands its rows, which are still the newest there are, and leaves the page loading the connection's own. */
    @Test fun aReadFromBeforeTheStreamOpenedLandsItsRowsButIsNotTheConnectionsRead() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val before = CompletableDeferred<Unit>()
        rig.title = "before the stream"; rig.heldDirectory = before
        store.refreshDirectory(); runCurrent()
        val behind = CompletableDeferred<Unit>()
        rig.title = "behind the stream"; rig.heldDirectory = behind
        rig.streams.control().frames.close()
        advanceTimeBy(301); runCurrent()
        assertEquals(ConnectionState.CONNECTED, store.state.value.controlConnection)
        before.complete(Unit); runCurrent()
        assertEquals("before the stream", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        assertFalse(store.state.value.directoryFresh)
        assertTrue(store.state.value.directoryRefreshing)
        behind.complete(Unit); runCurrent()
        assertEquals("behind the stream", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        assertTrue(store.state.value.directoryFresh)
        assertFalse(store.state.value.directoryRefreshing)
    }

    /** The stream can open on another thread as the first round of the directory loop is about to take the lists to read. That round
     * then takes the connection's lists, so its read is the connection's own, and there is no other. */
    @Test fun aStreamThatOpensAsTheFirstRoundTakesItsListsGetsThatRoundsRead() = runTest {
        val rig = Rig(this)
        val opening = CompletableDeferred<Unit>()
        rig.streams.heldControl = opening
        var rounds = 0
        val (_, store) = rig.start(midRound = {
            // The first round only: the stream opens, and asks for its lists, while the round stands here.
            if (rounds++ == 0) { opening.complete(Unit); yield(); yield() }
        })
        runCurrent()
        assertEquals(ConnectionState.CONNECTED, store.state.value.controlConnection)
        assertEquals(1L, store.state.value.controlConnects)
        assertEquals("original", store.state.value.directory!!.sessions["open"]!![0].text("title"))
        assertTrue("the connection's own read was lost", store.state.value.directoryFresh)
        assertFalse(store.state.value.directoryRefreshing)
        assertEquals("one read, the round's", 1, rig.openReads(0).size)
    }

    /** A read can land with the stream down, and be fresh for as long as that lasts. It does not stand in for the next connection's. */
    @Test fun aReadThatLandedWhileTheStreamWasDownDoesNotStandInForTheConnectionsRead() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val quiet = CompletableDeferred<Unit>()
        rig.heldDirectory = quiet
        rig.event("session.updated")
        advanceTimeBy(WINDOW_MS); runCurrent()
        rig.streams.control().frames.close(); runCurrent()
        assertEquals(ConnectionState.BACKOFF, store.state.value.controlConnection)
        quiet.complete(Unit); runCurrent()
        val own = CompletableDeferred<Unit>()
        rig.heldDirectory = own
        advanceTimeBy(301); runCurrent()
        assertEquals(ConnectionState.CONNECTED, store.state.value.controlConnection)
        assertFalse(store.state.value.directoryFresh)
        assertTrue(store.state.value.directoryRefreshing)
        own.complete(Unit); runCurrent()
        assertTrue(store.state.value.directoryFresh)
        assertFalse(store.state.value.directoryRefreshing)
    }

    /** Asked for (Refresh, or behind a write) it is a read the page shows, as it is when the connection comes back. */
    @Test fun aReadSomeoneAskedForStillShows() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val read = CompletableDeferred<Unit>()
        rig.heldDirectory = read
        store.refreshDirectory(); runCurrent()
        assertFalse(store.state.value.directoryFresh)
        assertTrue(store.state.value.directoryRefreshing)
        read.complete(Unit); runCurrent()
        assertTrue(store.state.value.directoryFresh)
        assertFalse(store.state.value.directoryRefreshing)
    }

    /** In the background no read can land: the re-read waits for the first one of the next connection. */
    @Test fun aRereadAskedInTheBackgroundReturnsWithTheNextConnectionsRead() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        store.setForeground(false); runCurrent()
        rig.title = "moved while away"
        val reread = async { store.rereadDirectory() }
        advanceTimeBy(60_000); runCurrent()
        assertFalse(reread.isCompleted)
        store.setForeground(true); runCurrent()
        assertTrue(reread.isCompleted)
        assertEquals("moved while away", store.state.value.directory!!.sessions["open"]!![0].text("title"))
    }

    @Test fun defaultNetworkIdentityChangesReconnectEvenWithoutOfflineTransition() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val previous = rig.streams.all.toList()
        store.setNetwork(true, "cellular"); runCurrent()
        assertTrue(previous.all { it.closed })
        assertEquals(2, rig.streams.all.count { !it.closed })
        val size = rig.streams.all.size
        store.setNetwork(true, "cellular"); runCurrent()
        assertEquals(size, rig.streams.all.size)
        store.setNetwork(false); runCurrent()
        advanceTimeBy(60_000); runCurrent()
        assertEquals(size, rig.streams.all.size)
        assertTrue(rig.streams.all.all { it.closed })
    }

    @Test fun oldFocusEventsCannotRepopulateTheNewSession() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val old = rig.streams.session()
        store.selectSession("s2"); runCurrent()
        old.emit("""{"seq":99,"type":"assistant","payload":{"text":"wrong session"}}"""); runCurrent()
        assertTrue(old.closed)
        assertEquals("s2", store.state.value.session!!.id)
        assertFalse(store.state.value.session!!.transcript.events.any { it.seq == 99L })
    }

    @Test fun logoutClearsCacheAndLateRestResponseCannotPublishOrWrite() = runTest {
        val rig = Rig(this)
        val (auth, store) = rig.start()
        advanceTimeBy(101); runCurrent()
        assertTrue(rig.data.values.isNotEmpty())
        val held = CompletableDeferred<Unit>()
        rig.heldDirectory = held
        store.refreshDirectory(); runCurrent()
        auth.logout(); runCurrent()
        held.complete(Unit); runCurrent()
        advanceTimeBy(200); runCurrent()
        assertNull(store.state.value.handle)
        assertNull(store.state.value.directory)
        assertNull(store.state.value.session)
        assertTrue(rig.data.values.isEmpty())
        assertTrue(rig.streams.all.all { it.closed })
    }

    @Test fun accountAndServerSwitchFenceOldEventsRestAndCache() = runTest {
        for (server in listOf(serverA, serverB)) {
            val rig = Rig(this)
            val (auth, store) = rig.start()
            advanceTimeBy(101); runCurrent()
            val oldHandle = store.state.value.handle!!
            val oldStreams = rig.streams.all.toList()
            val held = CompletableDeferred<Unit>()
            rig.heldDirectory = held
            store.refreshDirectory(); runCurrent()
            val next = auth.login(server, "bob@example.test", "fixture-password")
            rig.heldDirectory = null
            rig.title = "new account only"
            held.complete(Unit)
            runCurrent()
            store.selectSession("s2"); runCurrent()
            oldStreams.last().emit("""{"seq":99,"type":"assistant","payload":{"text":"old account secret"}}""")
            advanceTimeBy(201); runCurrent()
            assertNotSame(oldHandle, next)
            assertSame(next, store.state.value.handle)
            assertTrue(oldStreams.all { it.closed })
            assertEquals("new account only", store.state.value.directory!!.sessions["open"]!![0].text("title"))
            assertEquals("s2", store.state.value.session!!.id)
            assertFalse(store.state.value.session!!.transcript.events.any { it.seq == 99L })
            assertFalse(rig.data.values.values.any { it.decodeToString().contains("old account secret") })
            assertTrue(runCatching { auth.readData(oldHandle, DataKind.CACHE, "realtime-v1") }.isFailure)
            assertNotNull(auth.readData(next, DataKind.CACHE, "realtime-v1"))
            store.close(); auth.logout(); runCurrent()
        }
    }

    @Test fun conflatedAccountSwitchDoesNotCarryThePreviousSelectionIntoNewCache() = runTest {
        for (server in listOf(serverA, serverB)) {
            val rig = Rig(this)
            rig.credentials.value = StoredSession(serverA.value, tokens())
            rig.instances.value = serverA.value
            val auth = rig.client(UnconfinedTestDispatcher(testScheduler))
            auth.restore()
            val old = auth.state.value as AuthState.SignedIn
            val store = RealtimeStore(auth, backgroundScope)
            store.selectSession("s1"); runCurrent()
            assertEquals("s1", store.state.value.session!!.id)
            val next = auth.login(server, "bob@example.test", "fixture-password")
            // No collector turn occurred between the old and new SignedIn values.
            assertSame(old.handle, store.state.value.handle)
            runCurrent(); advanceTimeBy(201); runCurrent()
            assertSame(next, store.state.value.handle)
            assertNull(RealtimeCache.read(auth, next).lastSessionId)
            assertNull(store.state.value.session)
            assertTrue(RealtimeCache.read(auth, next).sessions.isEmpty())
            store.close(); auth.logout(); runCurrent()
        }
    }

    @Test fun pendingLoginDeepLinkAndExplicitNewHandleSelectionWinOverRestore() = runTest {
        val rig = Rig(this)
        val auth = rig.client(UnconfinedTestDispatcher(testScheduler))
        auth.restore()
        val store = RealtimeStore(auth, backgroundScope)
        // An explicit deep link can arrive before the store observes SignedOut.
        store.selectSession("s1"); runCurrent()
        val first = auth.login(serverA, "bob@example.test", "fixture-password")
        runCurrent()
        assertSame(first, store.state.value.handle)
        assertEquals("s1", store.state.value.session?.id)
        val next = auth.login(serverB, "bob@example.test", "fixture-password")
        store.selectSession("s2") // New handle is already current, collector has not caught up.
        runCurrent(); advanceTimeBy(201); runCurrent()
        assertSame(next, store.state.value.handle)
        assertEquals("s2", store.state.value.session?.id)
        assertEquals("s2", RealtimeCache.read(auth, next).lastSessionId)
    }

    /** D09 P06's witness (A15): each durable event the window took in, by frame or page, says whether the window held it already;
     * live deltas and pings say nothing; each account event is told; and while the witness is off the store asks nothing more. */
    @Test fun theWitnessIsToldEachDurableEventWithItsDuplicateFlagAndEachAccountEvent() = runTest {
        class Recorded(override val enabled: Boolean) : RealtimeWitness {
            val lines = mutableListOf<String>()
            override fun durable(sessionId: String, seq: Long, duplicate: Boolean, via: String) { lines += "$sessionId $seq $duplicate $via" }
            override fun account(type: String, sessionId: String) { lines += "account $type $sessionId" }
        }
        for (on in listOf(true, false)) {
            val rig = Rig(this)
            val witness = Recorded(on)
            val (_, store) = rig.start(witness)
            val first = rig.streams.session()
            first.emit(rig.row(2)); first.emit(rig.row(2))
            first.emit("""{"seq":0,"type":"text_delta","payload":{"delta":"live only"}}""")
            runCurrent()
            rig.streams.control().emit("""{"type":"session.updated","sessionId":"s1","data":{}}""")
            rig.streams.control().emit("""{"type":"ping","sessionId":"","data":{}}""")
            runCurrent()
            rig.rows = rig.rows + (2L..5L).map { rig.row(it) }
            first.frames.close(NetworkException())
            runCurrent(); advanceTimeBy(1_001); runCurrent()
            assertEquals((1L..5L).toList(), store.state.value.session!!.transcript.events.map { it.seq })
            assertEquals(if (!on) emptyList() else listOf("s1 1 false tail", "s1 2 false sse", "s1 2 true sse",
                "account session.updated s1", "s1 2 true page", "s1 3 false page", "s1 4 false page", "s1 5 false page"), witness.lines)
            store.close(); runCurrent()
        }
    }

    @Test fun corruptOrVersionedCacheRestoresAsColdOpen() = runTest {
        val rig = Rig(this)
        val (auth, store) = rig.start()
        store.close(); runCurrent()
        val handle = (auth.state.value as AuthState.SignedIn).handle
        for (bad in listOf("{broken", """{"schema":999}""",
            """{"sessions":{"s1":{"resumeSeq":9007199254740991}}}""")) {
            auth.writeData(handle, DataKind.CACHE, "realtime-v1", bad.encodeToByteArray())
            assertEquals(RealtimeCache(), RealtimeCache.read(auth, handle))
        }
    }

    /** A background snapshot refresh behind a send or a live event keeps `session.fresh` true while connected, as the directory does
     * for account events — never flashing "Saved messages · Reconnecting…" or "Reconnect to send" on every turn. */
    @Test fun aSessionRefreshOrAccountEventKeepsFreshWhileConnected() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        val beforeReads = store.state.value.session!!.snapshotReads
        val held = CompletableDeferred<Unit>()
        rig.heldDetail = held
        store.refreshSession(); runCurrent()
        assertTrue("refreshing while connected keeps session fresh", store.state.value.session!!.fresh)
        rig.event("session.updated", sessionId = "s1")
        advanceTimeBy(WINDOW_MS); runCurrent()
        assertTrue("account event while connected keeps session fresh", store.state.value.session!!.fresh)
        rig.heldDetail = null
        held.complete(Unit); runCurrent()
        assertTrue(store.state.value.session!!.fresh)
        assertTrue(store.state.value.session!!.snapshotReads > beforeReads)
    }

    /** Seeding a freshly created session's detail supplies its snapshot immediately on `selectSession` in `CONNECTING` state so the
     * session page renders its model/engine right away and never treats its first load as disconnected. */
    @Test fun seedCreatedSessionProvidesDetailImmediatelyOnSelect() = runTest {
        val rig = Rig(this)
        val (auth, store) = rig.start()
        val handle = (auth.state.value as AuthState.SignedIn).handle
        val held = CompletableDeferred<Unit>()
        rig.heldDetail = held
        val detail = Wire.decode("""{"id":"s2","status":"PENDING","provider":"claude","model":"claude-opus-5-5"}""".encodeToByteArray(),
            kotlinx.serialization.json.JsonObject.serializer())
        store.seedCreatedSession(handle, "s2", detail)
        store.selectSession("s2"); runCurrent()
        val opening = store.state.value.session!!
        assertEquals("s2", opening.id)
        assertTrue("connecting or connected, never stopped/backoff", opening.connection in setOf(ConnectionState.CONNECTING, ConnectionState.CONNECTED))
        assertEquals("claude-opus-5-5", opening.snapshot?.detail?.text("model"))
        assertEquals(0L, opening.snapshotReads)
        assertFalse(opening.fresh)
        rig.heldDetail = null
        held.complete(Unit); runCurrent()
        val settled = store.state.value.session!!
        assertTrue(settled.fresh)
        assertTrue(settled.snapshotReads >= 1L)
    }

    /** iOS `OpenListFreshness` in `RealtimeStore`: a quick launch shows nothing; a slow foreground read steps Updating -> Connecting
     * -> Offline; a failure switches to Offline at once; retryOpenList shows Updating immediately and holds it for the minimum. */
    @Test fun openListFreshnessFollowsForegroundRoundsAndRetry() = runTest {
        val rig = Rig(this)
        rig.credentials.value = StoredSession(serverA.value, tokens())
        rig.instances.value = serverA.value
        val auth = rig.client()
        auth.restore()
        val store = RealtimeStore(auth, backgroundScope, clock = { testScheduler.currentTime })
        store.setNetwork(true, "wifi")
        store.setForeground(true)
        runCurrent()
        // Quick launch read (< 0.4 s) never shows the line.
        assertNull(store.state.value.openListStatus)

        // Mid-session refreshDirectory does not start a freshness round.
        val midHeld = CompletableDeferred<Unit>()
        rig.heldDirectory = midHeld
        store.refreshDirectory(); runCurrent()
        advanceTimeBy(5_000); runCurrent()
        assertNull(store.state.value.openListStatus)
        rig.heldDirectory = null
        midHeld.complete(Unit); runCurrent()

        // Returning from background starts a round: silent < 400ms, Updating at 400ms, Connecting at 4s, Offline at 15s.
        store.setForeground(false); runCurrent()
        val fgHeld = CompletableDeferred<Unit>()
        rig.heldDirectory = fgHeld
        store.setForeground(true); runCurrent()
        advanceTimeBy(399); runCurrent()
        assertNull(store.state.value.openListStatus)
        advanceTimeBy(1); runCurrent()
        assertEquals(OpenListFreshness.Status.UPDATING, store.state.value.openListStatus)
        advanceTimeBy(3_600); runCurrent()
        assertEquals(OpenListFreshness.Status.CONNECTING, store.state.value.openListStatus)
        advanceTimeBy(11_000); runCurrent()
        assertEquals(OpenListFreshness.Status.OFFLINE, store.state.value.openListStatus)
        rig.heldDirectory = null
        fgHeld.complete(Unit); runCurrent()
        assertNull(store.state.value.openListStatus)

        // A failed foreground read switches to Offline immediately; retryOpenList switches to Updating at once and holds >= 600ms.
        store.setForeground(false); runCurrent()
        rig.directoryError = 500
        store.setForeground(true); runCurrent()
        assertEquals(OpenListFreshness.Status.OFFLINE, store.state.value.openListStatus)
        rig.directoryError = null
        val retryHeld = CompletableDeferred<Unit>()
        rig.heldDirectory = retryHeld
        store.retryOpenList(); runCurrent()
        assertEquals(OpenListFreshness.Status.UPDATING, store.state.value.openListStatus)
        advanceTimeBy(100); runCurrent()
        rig.heldDirectory = null
        retryHeld.complete(Unit); runCurrent()
        assertEquals("stays up for its 0.6 s minimum", OpenListFreshness.Status.UPDATING, store.state.value.openListStatus)
        advanceTimeBy(499); runCurrent()
        assertEquals(OpenListFreshness.Status.UPDATING, store.state.value.openListStatus)
        advanceTimeBy(1); runCurrent()
        assertNull(store.state.value.openListStatus)
    }

    /** A session previously seeded while empty (resumeSeq == 0) seeds from the tail on reopen instead of issuing after=0 catch-up. */
    @Test fun emptySeededSessionReseedsFromTailOnReopen() = runTest {
        val rig = Rig(this)
        rig.rows = emptyList()
        val (_, store) = rig.start()
        assertTrue(store.state.value.session!!.transcript.seeded)
        assertEquals(0L, store.state.value.session!!.transcript.resumeSeq)
        advanceTimeBy(101); runCurrent()
        store.close(); runCurrent()

        rig.rows = (1L..300L).map { rig.row(it) }
        val auth = rig.client()
        auth.restore()
        val reopened = RealtimeStore(auth, backgroundScope)
        val start = rig.reads.size
        reopened.setNetwork(true); reopened.setForeground(true); runCurrent()
        val stream = rig.streams.session()
        assertTrue("no after=0 catch-up before tail seed: ${rig.pages(start, stream.readsBefore)}", rig.pages(start, stream.readsBefore).isEmpty())
        assertEquals(1, rig.reads.subList(start, stream.readsBefore).count { it.api.query.toMap()["tail"] == "200" })
        assertEquals(101L, reopened.state.value.session!!.transcript.events.first().seq)
        assertEquals(300L, reopened.state.value.session!!.transcript.events.last().seq)
        reopened.close(); runCurrent()
    }

    @Test fun sessionUpdatedMergesErrorNumTurnsAndQueuedReasonLiveAndClearsNulls() = runTest {
        val rig = Rig(this)
        rig.openResponse = """{"full":true,"sessions":[{"id":"s1","title":"original","status":"PENDING","runStatus":"PENDING","runState":"QUEUED","numTurns":0,"error":null,"queuedReason":null}],"cursor":"c0"}"""
        rig.heldDetail = CompletableDeferred()
        val (_, store) = rig.start()
        // Release initial snapshot read cleanly.
        rig.heldDetail!!.complete(Unit)
        rig.heldDetail = null
        runCurrent()
        // Hold subsequent REST refreshes so we assert live merge before REST lands.
        rig.heldDetail = CompletableDeferred()
        rig.heldDirectory = CompletableDeferred()

        rig.event("session.updated", "s1", """{"id":"s1","status":"PENDING","runStatus":"PENDING","runState":"QUEUED","error":"runner busy","numTurns":2,"queuedReason":"runner_memory_low"}""")
        val openRow = store.state.value.directory!!.sessions["open"]!!.single()
        val detail = store.state.value.session!!.snapshot!!.detail
        assertEquals("runner busy", openRow.text("error"))
        assertEquals("runner_memory_low", openRow.text("queuedReason"))
        assertEquals("2", openRow.text("numTurns"))
        assertEquals("runner busy", detail.text("error"))
        assertEquals("runner_memory_low", detail.text("queuedReason"))
        assertEquals("2", detail.text("numTurns"))

        // Explicit nulls clear stale error and queuedReason immediately.
        rig.event("session.updated", "s1", """{"id":"s1","status":"PENDING","runStatus":"PENDING","runState":"QUEUED","error":null,"numTurns":2,"queuedReason":null}""")
        val clearedRow = store.state.value.directory!!.sessions["open"]!!.single()
        val clearedDetail = store.state.value.session!!.snapshot!!.detail
        assertNull(clearedRow.text("error"))
        assertNull(clearedRow.text("queuedReason"))
        assertNull(clearedDetail.text("error"))
        assertNull(clearedDetail.text("queuedReason"))

        // The failure's class arrives with the error it classes.
        rig.event("session.updated", "s1", """{"id":"s1","status":"FAILED","runStatus":"FAILED","runState":"FAILED","error":"engine exited","failureReason":{"class":"HARNESS","code":"ENGINE_EXITED","said":null,"canRetry":true}}""")
        assertEquals("HARNESS", store.state.value.directory!!.sessions["open"]!!.single().obj("failureReason")!!.text("class"))
        assertEquals("HARNESS", store.state.value.session!!.snapshot!!.detail.obj("failureReason")!!.text("class"))

        rig.heldDetail!!.complete(Unit)
        rig.heldDirectory!!.complete(Unit)
    }

    @Test fun liveQueuedReasonSurvivesOpenListDeltaThatDoesNotUpsertRow() = runTest {
        val rig = Rig(this)
        rig.openResponse = """{"full":true,"sessions":[{"id":"s1","title":"original","status":"PENDING","runStatus":"PENDING","runState":"QUEUED","queuedReason":null}],"cursor":"c0"}"""
        val (_, store) = rig.start()
        // Merge runner_memory_low into openBase + state.
        rig.event("session.updated", "s1", """{"id":"s1","queuedReason":"runner_memory_low"}""")
        assertEquals("runner_memory_low", store.state.value.directory!!.sessions["open"]!!.single().text("queuedReason"))

        // A subsequent delta touching only s2 must not revert s1's live-merged queuedReason.
        rig.openResponse = """{"full":false,"upserts":[{"id":"s2","title":"other","status":"RUNNING"}],"removedIds":[],"order":["s1","s2"],"cursor":"c1"}"""
        rig.event("sessions.list_changed", "", """{"version":"v1"}""")
        runCurrent()
        val s1AfterDelta = store.state.value.directory!!.sessions["open"]!!.first { it.text("id") == "s1" }
        assertEquals("runner_memory_low", s1AfterDelta.text("queuedReason"))

        // Clearing back to null also survives a later unrelated delta.
        rig.event("session.updated", "s1", """{"id":"s1","queuedReason":null}""")
        rig.openResponse = """{"full":false,"upserts":[{"id":"s2","title":"other 2","status":"RUNNING"}],"removedIds":[],"order":["s1","s2"],"cursor":"c2"}"""
        rig.event("sessions.list_changed", "", """{"version":"v2"}""")
        runCurrent()
        val s1Cleared = store.state.value.directory!!.sessions["open"]!!.first { it.text("id") == "s1" }
        assertNull(s1Cleared.text("queuedReason"))
    }

    @Test fun liveSseStatusUpdatesReasonAndPreservesErrorOnBareFailed() = runTest {
        val rig = Rig(this)
        val (_, store) = rig.start()
        // Hold subsequent snapshot refresh so we verify immediate SSE adoption.
        rig.heldDetail = CompletableDeferred()
        rig.streams.session().emit("""{"type":"status","seq":9007199254740991,"payload":{"status":"FAILED","final":true,"reason":"antigravity runtime not initialized"}}""")
        runCurrent()
        val failedDetail = store.state.value.session!!.snapshot!!.detail
        assertEquals("FAILED", failedDetail.text("status"))
        assertEquals("FAILED", failedDetail.text("runStatus"))
        assertEquals("FAILED", failedDetail.text("runState"))
        assertEquals("antigravity runtime not initialized", failedDetail.text("error"))
        assertEquals("antigravity runtime not initialized", store.state.value.directory!!.sessions["open"]!!.single().text("error"))

        // Bare FAILED with no reason (e.g. announceSettled) must preserve the existing error.
        rig.streams.session().emit("""{"type":"status","seq":9007199254740991,"payload":{"status":"FAILED","final":true}}""")
        runCurrent()
        assertEquals("antigravity runtime not initialized", store.state.value.session!!.snapshot!!.detail.text("error"))

        // Transitioning back to RUNNING clears stale error and queuedReason.
        rig.event("session.updated", "s1", """{"id":"s1","queuedReason":"runner_memory_low","phase":"RUNNING","released":false}""")
        rig.streams.session().emit("""{"type":"status","seq":9007199254740991,"payload":{"status":"RUNNING"}}""")
        runCurrent()
        val runningDetail = store.state.value.session!!.snapshot!!.detail
        assertEquals("RUNNING", runningDetail.text("status"))
        assertEquals("RUNNING", runningDetail.text("phase"))
        assertEquals("false", runningDetail.text("released"))
        assertNull(runningDetail.text("error"))
        assertNull(runningDetail.text("queuedReason"))

        // FAILED updates phase/released/lastTurnOutcome when phase/released are present.
        rig.streams.session().emit("""{"type":"status","seq":9007199254740991,"payload":{"status":"FAILED","reason":"runner offline"}}""")
        runCurrent()
        val failedAgain = store.state.value.session!!.snapshot!!.detail
        assertEquals("IDLE", failedAgain.text("phase"))
        assertEquals("true", failedAgain.text("released"))
        assertEquals("FAILED", failedAgain.text("lastTurnOutcome"))
        assertEquals("runner offline", failedAgain.text("error"))

        rig.heldDetail!!.complete(Unit)
    }
}
