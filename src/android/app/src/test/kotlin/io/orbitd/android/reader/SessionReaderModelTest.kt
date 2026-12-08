package io.orbitd.android.reader

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SessionReaderModelTest {
    private class Rig(val test: TestScope) {
        val saved = mutableMapOf<String, ByteArray>()
        val calls = mutableListOf<ApiRequest>()
        var held: CompletableDeferred<Unit>? = null
        var olderEmpty = false
        var aroundMissing = false
        var firstPage: CompletableDeferred<Unit>? = null
        var empty = false
        private fun rows(first: Int, last: Int) = (first..last).map { RunEvent("assistant", it.toLong(), buildJsonObject { put("text", "Record $it") }) }
        val auth = AuthSession(HttpTransport { request ->
            val api = request.api; calls += api
            val data = when {
                api.path.first() == "auth" -> """{"accessToken":"access","refreshToken":"refresh","user":{"id":"u","email":"a@example.test","name":"A"}}"""
                api.path == listOf("sessions", "s") -> """{"id":"s","status":"RUNNING"}"""
                api.path.last() == "page" -> {
                    val query = api.query.toMap()
                    val page = when {
                        "before" in query -> {
                            held?.let { withContext(NonCancellable) { it.await() } }
                            if (olderEmpty) EventPage(emptyList(), false) else {
                                val end = query.getValue("before").toInt() - 1
                                EventPage(rows(maxOf(1, end-199), end), end > 200)
                            }
                        }
                        "around" in query -> {
                            if (aroundMissing) return@HttpTransport ApiResponse(404, "{}".toByteArray())
                            EventPage(rows(100, 299), true, 299, 100, RecordAnchor("event", "record", 180))
                        }
                        "after" in query -> EventPage(emptyList())
                        else -> { firstPage?.await(); if (empty) EventPage(emptyList()) else EventPage(rows(801, 1000), true) }
                    }
                    Wire.json.encodeToString(EventPage.serializer(), page)
                }
                else -> "[]"
            }
            ApiResponse(200, data.toByteArray())
        }, object : CredentialStore {
            var value: StoredSession? = null
            override suspend fun load() = value
            override suspend fun save(session: StoredSession) { value = session }
            override suspend fun clear() { value = null }
        }, object : InstanceStore {
            override suspend fun load(): String? = null
            override suspend fun save(server: String) { }
        }, object : SessionDataStore {
            override suspend fun read(account: AccountKey, kind: DataKind, key: String) = saved[key]
            override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) { saved[key] = bytes }
            override suspend fun clearAll() { saved.clear() }
        }, "test", dispatcher = StandardTestDispatcher(test.testScheduler), eventTransport = object : EventTransport {
            override suspend fun stream(request: HttpRequest, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit) { onOpen(); awaitCancellation() }
        })
        lateinit var store: RealtimeStore
        val handle get() = (auth.state.value as AuthState.SignedIn).handle
        suspend fun start(): SessionReaderModel {
            auth.login(ServerAddress.parse("https://fixture.test"), "a@example.test", "password")
            store = RealtimeStore(auth, test.backgroundScope)
            store.selectSession("s"); store.setForeground(true); store.setNetwork(true)
            test.runCurrent()
            return reader().also { test.runCurrent() }
        }
        fun reader(record: String? = null, restoreSavedRecord: Boolean = false) = SessionReaderModel(auth, handle, store, "s", test.backgroundScope, record, restoreSavedRecord)
    }
    @Test fun emptyFirstPageFinishesLoadingEvenWhenEventListIdentityDoesNotChange() = runTest {
        val rig = Rig(this); rig.empty = true; rig.firstPage = CompletableDeferred()
        val reader = rig.start()
        assertFalse(reader.state.value.window.seeded)
        rig.firstPage!!.complete(Unit); runCurrent()
        assertTrue(reader.state.value.session!!.fresh)
        assertTrue(reader.state.value.window.seeded)
        assertTrue(reader.state.value.window.events.isEmpty())
    }
    @Test fun bookmarkRestoresHistoryOfflineBySequenceAndOffset() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.position(850, 37, false); reader.older(); runCurrent()
        assertEquals(601L, reader.state.value.window.events.first().seq)
        reader.close(); runCurrent()
        rig.store.setNetwork(false); runCurrent()
        val before = rig.calls.size
        val restored = rig.reader(); runCurrent()
        assertEquals(850L, restored.state.value.targetSeq)
        assertEquals(37, restored.state.value.targetOffset)
        assertFalse(restored.following)
        assertTrue(restored.state.value.window.events.any { it.seq == 850L })
        assertEquals(before, rig.calls.size)
    }
    /** A reader resting on the cards, with no transcript row in view, still tells the model they are not following: a resync must not reseed under them. */
    @Test fun aReaderRestingOnTheCardsStopsFollowingAndSavesIt() = runTest {
        val rig = Rig(this); val reader = rig.start()
        assertTrue(reader.following)
        reader.reading(false)
        assertFalse(reader.following)
        advanceTimeBy(400); runCurrent()
        val bookmark = rig.saved.entries.single { it.key.contains("reader-") }.let { Wire.decode(it.value, ReadingBookmark.serializer()) }
        assertFalse("the saved position no longer follows the tail", bookmark.following)
        reader.reading(true)
        assertTrue(reader.following)
    }
    @Test fun oneOlderRequestAndLateResponseCannotReplaceJumpToLatest() = runTest {
        val rig = Rig(this); val reader = rig.start()
        rig.held = CompletableDeferred()
        reader.position(801, -20, false)
        reader.older(); runCurrent(); reader.older(); runCurrent()
        assertEquals(1, rig.calls.count { it.query.any { q -> q.first == "before" } })
        reader.latest(); runCurrent()
        rig.held!!.complete(Unit); runCurrent()
        assertEquals(801L, reader.state.value.window.events.first().seq)
        assertTrue(reader.following)
        assertFalse(reader.state.value.loading)
    }
    @Test fun metadataOnlyBookmarkLoadsItsSequenceInsteadOfSubstitutingLatest() = runTest {
        val rig = Rig(this); rig.start().close(); runCurrent()
        val cacheKey = rig.saved.keys.single { it.startsWith("reader-") }
        rig.saved[cacheKey] = Wire.json.encodeToString(ReadingBookmark.serializer(), ReadingBookmark(42, 13, false)).toByteArray()
        val restored = rig.reader(); runCurrent()
        assertEquals(42L, restored.state.value.targetSeq)
        assertEquals(13, restored.state.value.targetOffset)
        assertTrue(restored.state.value.window.events.any { it.seq == 42L })
        assertEquals(42L, restored.state.value.window.newerAfter)
        assertTrue(rig.calls.any { it.query.contains("before" to "43") })
    }
    @Test fun aroundRecordDetachesUntilNewerOrLatestAndMissingTargetKeepsMessages() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.openRecord("record"); runCurrent()
        assertEquals(180L, reader.state.value.targetSeq)
        assertEquals(299L, reader.state.value.window.newerAfter)
        assertFalse(reader.following)
        rig.aroundMissing = true
        reader.openRecord("wrong"); runCurrent()
        assertEquals("That message is not in this session", reader.state.value.error)
        assertEquals(100L, reader.state.value.window.events.first().seq)
        assertFalse(reader.state.value.denied)
    }
    @Test fun recordReadingRestoresItsOwnPositionWithoutReplacingTheReturnSource() = runTest {
        val rig = Rig(this); val source = rig.start()
        source.position(850, 37, false); source.close(); runCurrent()
        val linked = rig.reader("record"); runCurrent()
        linked.position(150, 22, false); linked.close(); runCurrent()
        val restoredLink = rig.reader("record", restoreSavedRecord = true); runCurrent()
        assertEquals(150L, restoredLink.state.value.targetSeq)
        assertEquals(22, restoredLink.state.value.targetOffset)
        val restoredSource = rig.reader(); runCurrent()
        assertEquals(850L, restoredSource.state.value.targetSeq)
        assertEquals(37, restoredSource.state.value.targetOffset)
        val explicitLink = rig.reader("record"); runCurrent()
        assertEquals(180L, explicitLink.state.value.targetSeq)
    }
    @Test fun olderDoesNotHighlightTheScrollAnchor() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.position(801, -20, false)
        reader.older(); runCurrent()
        assertEquals(801L, reader.state.value.targetSeq)
        assertNull(reader.state.value.highlightSeq)
    }
    @Test fun olderWhileFollowingStaysPinnedToTail() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.position(801, 0, true)
        reader.older(); runCurrent()
        assertEquals(601L, reader.state.value.window.events.first().seq)
        assertTrue(reader.following)
        assertNull(reader.state.value.targetSeq)
    }
    @Test fun emptyOlderPageClearsHasOlderWithoutYankingScroll() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.position(801, -20, false)
        val tickBefore = reader.state.value.targetTick
        rig.olderEmpty = true
        reader.older(); runCurrent()
        assertFalse(reader.state.value.window.hasOlder)
        assertNull(reader.state.value.targetSeq)
        assertEquals(tickBefore, reader.state.value.targetTick)
    }
    @Test fun showWithoutHighlightJumpsWithoutHighlightingAndClearsPriorHighlight() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.show(950)
        assertEquals(950L, reader.state.value.targetSeq)
        assertEquals(950L, reader.state.value.highlightSeq)
        reader.show(900, highlight = false)
        assertEquals(900L, reader.state.value.targetSeq)
        assertNull(reader.state.value.highlightSeq)
    }
    @Test fun showAndOpenRecordHighlightsClearAfterDuration() = runTest {
        val rig = Rig(this); val reader = rig.start()
        reader.show(950)
        assertEquals(950L, reader.state.value.highlightSeq)
        advanceTimeBy(SessionReaderModel.HIGHLIGHT_DURATION_MS - 1); runCurrent()
        assertEquals(950L, reader.state.value.highlightSeq)
        advanceTimeBy(1); runCurrent()
        assertNull(reader.state.value.highlightSeq)

        reader.openRecord("record"); runCurrent()
        assertEquals(180L, reader.state.value.highlightSeq)
        advanceTimeBy(SessionReaderModel.HIGHLIGHT_DURATION_MS - 1); runCurrent()
        assertEquals(180L, reader.state.value.highlightSeq)
        advanceTimeBy(1); runCurrent()
        assertNull(reader.state.value.highlightSeq)
    }
    @Test fun emptySavedBookmarkReopeningAfterHistoryGrowsKeepsHasOlder() = runTest {
        val rig = Rig(this); rig.empty = true
        val initial = rig.start()
        assertTrue(initial.state.value.window.seeded)
        assertTrue(initial.state.value.window.events.isEmpty())
        initial.close(); runCurrent()
        rig.store.close(); runCurrent()

        rig.empty = false
        rig.store = RealtimeStore(rig.auth, backgroundScope)
        rig.store.selectSession("s"); rig.store.setForeground(true); rig.store.setNetwork(true)
        runCurrent()
        val reopened = rig.reader(); runCurrent()
        assertEquals(801L, reopened.state.value.window.events.first().seq)
        assertTrue("tail seeded into previously empty bookmark must expose older history", reopened.state.value.window.hasOlder)
        reopened.position(801, 0, false)
        reopened.older(); runCurrent()
        assertEquals(601L, reopened.state.value.window.events.first().seq)
    }
    @Test fun savedBookmarkMidHistoryWithFalseHasOlderReopensOlderEdge() = runTest {
        val rig = Rig(this); rig.start().close(); runCurrent()
        val cacheKey = rig.saved.keys.single { it.startsWith("reader-") }
        val midEvents = (801L..1000L).map { RunEvent("assistant", it, buildJsonObject { put("text", "Record $it") }) }
        val corrupted = ReadingBookmark(seq = 801, offset = 0, following = false,
            window = ReadingWindow(events = midEvents, hasOlder = false, seeded = true))
        rig.saved[cacheKey] = Wire.json.encodeToString(ReadingBookmark.serializer(), corrupted).toByteArray()

        val restored = rig.reader(); runCurrent()
        assertTrue("restoring a mid-history bookmark with hasOlder=false must reopen older paging", restored.state.value.window.hasOlder)
        restored.older(); runCurrent()
        assertEquals(601L, restored.state.value.window.events.first().seq)
    }
    @Test fun savedBookmarkStartingAtSeq1KeepsHasOlderFalse() = runTest {
        val rig = Rig(this); rig.start().close(); runCurrent()
        val cacheKey = rig.saved.keys.single { it.startsWith("reader-") }
        val fullStart = (1L..5L).map { RunEvent("assistant", it, buildJsonObject { put("text", "Record $it") }) }
        val complete = ReadingBookmark(seq = 1, offset = 0, following = false,
            window = ReadingWindow(events = fullStart, hasOlder = false, seeded = true))
        rig.saved[cacheKey] = Wire.json.encodeToString(ReadingBookmark.serializer(), complete).toByteArray()
        rig.store.setNetwork(false); runCurrent()

        val restored = rig.reader(); runCurrent()
        assertFalse(restored.state.value.window.hasOlder)
    }
}
