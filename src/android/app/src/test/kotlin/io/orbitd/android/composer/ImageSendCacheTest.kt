package io.orbitd.android.composer

import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.*
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.FakeReaderServer
import io.orbitd.android.text.ReaderImageCache
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReaderImageCacheTest {
    @Test fun canonicalAttachmentIdsShareOneCacheEntryAndIsolateGuests() = runBlocking {
        val cache = ReaderImageCache(maxKiB = 1024)
        val uuid = "0195c0de-0000-7000-8000-0000000000a1"
        val publicId = ObjectId.toPublic(uuid)
        assertNotEquals(uuid, publicId)

        cache.seedAttachment(uuid, FakeReaderServer.png)
        val fromPublic = cache.get(ReaderImageCache.sourceKey("orbit-attachment:$publicId", sessionId = "s1", guestSessionId = null))
        val fromUuid = cache.get(ReaderImageCache.sourceKey("orbit-attachment:$uuid", sessionId = "s2", guestSessionId = null))
        assertNotNull("seeded UUID hits Base62 lookup across sessions", fromPublic)
        assertSame(fromPublic, fromUuid)

        val guestKey = ReaderImageCache.sourceKey("orbit-attachment:$publicId", sessionId = null, guestSessionId = "guest-1")
        assertNull("owner cache entry is isolated from guest sessions", cache.get(guestKey))

        cache.seedAttachment(publicId, FakeReaderServer.png, guestSessionId = "guest-1")
        assertNotNull(cache.get(guestKey))

        cache.clear()
        assertNull(cache.get(ReaderImageCache.sourceKey("orbit-attachment:$publicId", sessionId = "s1", guestSessionId = null)))
        assertNull(cache.get(guestKey))
    }

    @Test fun concurrentLoadsCoalesceEvenWhenFirstCallerCancels() = runBlocking {
        val cache = ReaderImageCache(maxKiB = 1024)
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val loads = AtomicInteger(0)
        val key = ReaderImageCache.sourceKey("orbit-attachment:0195c0de-0000-7000-8000-0000000000a2", "s1", null)

        val first = launch {
            cache.getOrLoad(key) {
                loads.incrementAndGet()
                started.complete(Unit)
                release.await()
                FakeReaderServer.png
            }
        }
        started.await()
        val second = async {
            cache.getOrLoad(key) {
                loads.incrementAndGet()
                FakeReaderServer.png
            }
        }
        // Cancelling the first composable mid-flight must not cancel the shared fetch for its replacement.
        first.cancel()
        release.complete(Unit)
        val bitmap = second.await()
        assertEquals(2, bitmap.width)
        assertEquals(2, bitmap.height)
        assertEquals("only one fetch runs across coalesced callers", 1, loads.get())
        assertSame(bitmap, cache.get(key))
    }
}

/**
 * Sending an image must never flash a loading spinner or re-download `GET /attachments/:id` as the message moves
 * across pending -> sent -> queued (held translation) -> accepted -> echoed transcript rows, or across
 * `NewSessionComposer` -> `SessionReader` navigation.
 */
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ImageSendShellTest : ComposerShellTest() {
    private val turns = "POST sessions/${ComposerShell.SESSION}/turns"
    private val sending = hasTestTag("pending-send:sending")
    private val sent = hasTestTag("pending-send:sent")
    private val inList = hasAnyAncestor(hasTestTag("transcript-list"))
    private val userImage = hasTestTag("user-turn-image")
    private val spinner = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)

    private fun attachmentGets() = ComposerShell.calls.count { it.startsWith("GET attachments/") }

    private fun stageImage(model: ComposerModel, localId: String = "img-1") {
        val placeholder = StagedAttachment(localId, "photo.png", "image/png", source = "photo")
        val ready = placeholder.copy(size = FakeReaderServer.png.size)
        compose.runOnIdle { model.importAttachment(placeholder, { ready to FakeReaderServer.png }, {}) }
        await {
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
            model.state.value.uploads.isEmpty() && model.state.value.draft.attachments.any { it.id == localId && it.remoteId != null }
        }
    }

    @Test fun existingSessionImageSendNeverRedownloadsAcrossAllBubbleTransitions() {
        val attachmentUuid = "0195c0de-0000-7000-8000-0000000000c1"
        val attachmentPublic = ObjectId.toPublic(attachmentUuid)
        val turnId = "0195c0de-0000-7000-8000-0000000000d1"
        val words = "Make the settings buttons consistent with iOS."
        ComposerShell.attachments = mapOf(attachmentUuid to FakeReaderServer.png)
        ComposerShell.answers["POST attachments"] = { ApiResponse(200, """{"id":"$attachmentUuid"}""".encodeToByteArray()) }
        ComposerShell.answers[turns] = { ApiResponse(200, """{"turnId":"$turnId","kind":"message","status":"PENDING"}""".encodeToByteArray()) }
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Hi"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-0","payload":{"text":"Hello"}}"""),
        )
        val heldPost = CompletableDeferred<Unit>()
        ComposerShell.gates[turns] = heldPost

        signIn(); openSession()
        await { has(hasText("Hello")) }

        val handle = (app().session.state.value as AuthState.SignedIn).handle
        val model = app().composer(handle, ComposerShell.SESSION)
        stageImage(model)

        compose.onNodeWithTag("composer-input").performTextInput(words)
        await { has(hasTestTag("composer-send") and isEnabled()) }
        compose.onNodeWithTag("composer-send").performClick()

        // 1. PendingSendBubble (Sending…) renders the image immediately from the seeded cache, with no spinner.
        await { has(sending and inList) }
        assertTrue(has(userImage and hasAnyAncestor(sending), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(sending), unmerged = true))
        assertEquals(0, attachmentGets())

        // 2. Server accepts POST -> SentBubble renders immediately from cache.
        heldPost.complete(Unit)
        await { has(sent and inList) && !has(sending) }
        assertTrue(has(userImage and hasAnyAncestor(sent), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(sent), unmerged = true))
        assertEquals(0, attachmentGets())

        // 3. turns?view=active reports the turn held for translation -> QueuedTurnRow renders immediately from cache.
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/turns"] = {
            ApiResponse(200, """[{"turnId":"$turnId","kind":"message","placement":"queued","content":"$words",
                "attachments":[{"id":"$attachmentPublic","name":"photo.png","mimeType":"image/png"}],
                "createdAt":"2026-12-07T05:25:00.000Z","translation":{"state":"TRANSLATING","from":"zh-Hans","original":"$words"}}]""".encodeToByteArray())
        }
        compose.runOnIdle { app().realtime.refreshSession() }
        val queuedRow = hasTestTag("queued:${ObjectId.canonical(turnId)}")
        await { has(queuedRow and inList) && !has(sent) }
        assertTrue(has(userImage and hasAnyAncestor(queuedRow), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(queuedRow), unmerged = true))
        assertEquals(0, attachmentGets())

        // 4. Runner accepts the turn -> accepted head renders immediately from cache.
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/turns"] = {
            ApiResponse(200, """[{"turnId":"$turnId","kind":"message","placement":"accepted","content":"$words",
                "attachments":[{"id":"$attachmentUuid","name":"photo.png","mimeType":"image/png"}],
                "createdAt":"2026-12-07T05:25:00.000Z"}]""".encodeToByteArray())
        }
        compose.runOnIdle { app().realtime.refreshSession() }
        val acceptedRow = hasTestTag("accepted:$turnId")
        await { has(acceptedRow and inList) && !has(queuedRow) }
        assertTrue(has(userImage and hasAnyAncestor(acceptedRow), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(acceptedRow), unmerged = true))
        assertEquals(0, attachmentGets())

        // 5. Runner echoes durable user event -> transcript row renders immediately from cache.
        ComposerShell.push("""{"type":"user","seq":3,"turnId":"$turnId","payload":{"text":"$words",
            "attachments":[{"id":"$attachmentPublic","name":"photo.png","mime":"image/png"}]}}""")
        val echoedRow = hasTestTag("event:3")
        await { has(echoedRow and inList) && !has(acceptedRow) }
        assertTrue(has(userImage and hasAnyAncestor(echoedRow), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(echoedRow), unmerged = true))
        assertEquals("zero attachment downloads across the entire send lifecycle", 0, attachmentGets())
    }

    @Test fun newSessionImageSendSharesCacheAcrossNavigationAndSettling() {
        val created = "34A07cCreatedImgSess01"
        val attachmentId = "0195c0de-0000-7000-8000-0000000000e1"
        val openingId = "0195c0de-0000-7000-8000-0000000000f1"
        val words = "Check this screenshot"
        val createdDetail = """{"id":"$created","title":"$words","status":"PENDING","runState":"PENDING","lifecycleState":"OPEN",
            "provider":"claude","model":"claude-opus-5-5","assignedRunnerId":"${ComposerShell.RUNNER}",
            "agent":{"id":"${ComposerShell.WORKSPACE}","name":"Alpha"},"agentId":"${ComposerShell.WORKSPACE}",
            "capabilities":{"canSend":true,"canResume":false,"canComplete":true}}"""
        val heldCreate = CompletableDeferred<Unit>()
        val heldSnapshot = CompletableDeferred<Unit>()
        ComposerShell.attachments = mapOf(attachmentId to FakeReaderServer.png)
        ComposerShell.answers["POST attachments"] = { ApiResponse(200, """{"id":"$attachmentId"}""".encodeToByteArray()) }
        ComposerShell.gates["POST sessions"] = heldCreate
        ComposerShell.answers["POST sessions"] = { ApiResponse(200, createdDetail.encodeToByteArray()) }
        ComposerShell.gates["GET sessions/$created"] = heldSnapshot
        ComposerShell.answers["GET sessions/$created"] = { ApiResponse(200, createdDetail.encodeToByteArray()) }
        ComposerShell.answers["GET sessions/$created/events/page"] = { ApiResponse(200, """{"events":[],"hasMore":false}""".encodeToByteArray()) }
        ComposerShell.answers["GET sessions/$created/turns"] = {
            ApiResponse(200, """[{"turnId":"$openingId","kind":"message","placement":"queued","opening":true,"content":"$words",
                "attachments":[{"id":"$attachmentId","name":"photo.png","mimeType":"image/png"}],
                "createdAt":"2026-12-07T05:25:00.000Z","translation":{"state":"TRANSLATING","from":"zh-Hans","original":"$words"}}]""".encodeToByteArray())
        }

        signIn(); openDraft()
        val handle = (app().session.state.value as AuthState.SignedIn).handle
        val target = DraftTarget(ComposerShell.WORKSPACE)
        val draftModel = app().composer(handle, target.key, target)
        stageImage(draftModel, localId = "draft-img-1")

        compose.onNodeWithTag("composer-input").performTextInput(words)
        await { has(hasTestTag("composer-send") and isEnabled()) }
        compose.onNodeWithTag("composer-send").performClick()

        // 1. Sending bubble in NewSessionComposer shows the image immediately.
        await { has(sending) }
        assertTrue(has(userImage and hasAnyAncestor(sending), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(sending), unmerged = true))
        assertEquals(0, attachmentGets())

        // 2. Create finishes -> navigates to SessionReader; SentBubble shares the same login-epoch cache.
        heldCreate.complete(Unit)
        await { app().realtime.state.value.session?.id == created && has(sent and inList) }
        assertTrue(has(userImage and hasAnyAncestor(sent), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(sent), unmerged = true))
        assertEquals(0, attachmentGets())

        // 3. Snapshot lands with held translation opening turn -> QueuedTurnRow still renders immediately from cache.
        heldSnapshot.complete(Unit)
        val queuedRow = hasTestTag("queued:${ObjectId.canonical(openingId)}")
        await { has(queuedRow and inList) && !has(sent) }
        assertTrue(has(userImage and hasAnyAncestor(queuedRow), unmerged = true))
        assertFalse(has(spinner and hasAnyAncestor(queuedRow), unmerged = true))
        assertEquals("zero attachment downloads across new-session navigation and settling", 0, attachmentGets())
    }
}
