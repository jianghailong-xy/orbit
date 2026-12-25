package io.orbitd.android.composer

import androidx.compose.ui.test.*
import io.orbitd.android.core.cards.WatchWakeQueue
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage

private val EN = OrbitL10n(UiLanguage.EN)

/**
 * A07-14 with A08-14 (iOS 0588fe262, f8fdf50f0 `WatchWakeCardView`) over the controlled server: a watch's wake is one row in two
 * states. While it waits it is the tail's — its line dashed, the queue's own line under it, and a withdraw that asks first, from the
 * line and from the composer's queue alike — and once the runner has it, the accepted head: the same line, solid, with nothing to
 * withdraw and nothing counted.
 */
class WatchWakeQueueShellTest : ComposerShellTest() {
    private val turnId = "01a0cca7-8609-70ed-a0e2-d4b55b8314a8"
    private val watchId = "0199a8f0-1111-7aaa-8bbb-0000deadbeef"
    private val wake = "Orbit Watch $watchId matched at generation 1: ALL TASK_DONE 1/1\n" +
        "This turn was queued by the watch, not typed by a person.\n```json\n{\"watchId\":\"$watchId\",\"changedTargets\":" +
        "[{\"kind\":\"TASK\",\"id\":\"0199a8f0-2222-7aaa-8bbb-00000000c0de\",\"observed\":{\"status\":\"DONE\"}}]}\n```"
    private val tail = hasTestTag("queued:$turnId")
    private val head = hasTestTag("accepted:$turnId")

    /** The listing the conversation reads, the wake in it as [placement] says. */
    private fun listing(placement: String) {
        val json = """[{"turnId":"$turnId","kind":"message","placement":"$placement","content":${JsonPrimitive(wake)},"attachments":[],
            "authoredByOrbit":true,"createdAt":"2026-10-15T02:00:00.000Z"}]"""
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/turns"] = { ApiResponse(200, json.encodeToByteArray()) }
    }

    /** A transcript whose last turn has ended, the wake next. */
    private fun before() {
        ComposerShell.events = listOf(ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Watch the release task"}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":2,"turnId":"t-0","payload":{"subtype":"success"}}"""))
    }

    private fun withdrawals() = ComposerShell.calls.count { it == "DELETE sessions/${ComposerShell.SESSION}/turns/$turnId" }

    @Test fun theSameWakeIsTheTailsDashedLineUntilTheRunnerTakesItThenTheAcceptedHead() {
        before(); listing("queued")
        signIn(); openSession()
        await { has(hasTestTag("watch-wake:queued") and hasAnyAncestor(tail), unmerged = true) }
        assertTrue(has(hasText(EN.t(WatchWakeQueue.status)) and hasAnyAncestor(tail), unmerged = true))
        assertFalse("queued, it is no head", has(head))
        // Withdrawing asks first; keeping it withdraws nothing.
        compose.onNodeWithTag("watch-wake:withdraw").performClick()
        await { shows(EN.t(WatchWakeQueue.confirmTitle)) }
        compose.onNodeWithTag("watch-wake:keep").performClick()
        await { !shows(EN.t(WatchWakeQueue.confirmTitle)) }
        assertEquals(0, withdrawals())

        // The runner takes it: the listing the next event makes the page read names it accepted.
        listing("accepted")
        ComposerShell.push("""{"type":"turn_end","seq":3,"turnId":"t-other","payload":{"subtype":"success"}}""")
        await { has(head) }
        assertFalse("no row of the queue's", has(tail))
        assertTrue("the same line", has(hasTestTag("watch-wake:line") and hasAnyAncestor(head), unmerged = true))
        assertFalse("solid", has(hasTestTag("watch-wake:queued"), unmerged = true))
        assertFalse("nothing withdraws it", has(hasTestTag("watch-wake:withdraw"), unmerged = true))
        assertFalse(shows(EN.t(WatchWakeQueue.status)))
        assertFalse("nothing in the pending tray", has(hasTestTag("pending-tray")))
    }

    @Test fun withdrawingAQueuedWakeAsksFirstFromTheLine() {
        before(); listing("queued")
        signIn(); openSession()
        await { has(hasTestTag("watch-wake:withdraw")) }
        compose.onNodeWithTag("watch-wake:withdraw").performClick()
        await { shows(EN.t(WatchWakeQueue.confirmTitle)) }
        assertTrue(shows(EN.t(WatchWakeQueue.consequence)))
        compose.onNodeWithTag("watch-wake:keep").performClick()
        await { !shows(EN.t(WatchWakeQueue.confirmTitle)) }
        assertEquals("keeping it withdraws nothing", 0, withdrawals())
        compose.onNodeWithTag("watch-wake:withdraw").performClick()
        await { shows(EN.t(WatchWakeQueue.confirmTitle)) }
        compose.onNodeWithTag("watch-wake:confirm-withdraw").performClick()
        await { withdrawals() == 1 }
    }

    /** A session observing watches matches iOS (`ConsoleView`): live watches appear in `WatchingCardStack` (`session-watches`),
     * fired wakes appear as `WatchWakeLine` using `WatchStore`'s target titles, and no raw "Watch" `BusinessCard` renders in
     * `SessionCards` ("Decisions and requests") — whether the watch is live or already `MATCHED`. */
    @Test fun sessionWatchesDoNotRenderRawWatchCardsInTheInteractionRail() {
        val targetUuid = "0199a8f0-3333-7aaa-8bbb-00000000cafe"
        val targetPublic = ObjectId.toPublic(targetUuid)
        val matchedWatchPublic = ObjectId.toPublic(watchId)
        val activeWatchId = "35ActiveWatch00000001"
        val activeTargetId = "35ActiveSession000001"
        val matchedWake = "Orbit Watch $watchId matched at generation 1: ALL SESSION_QUIESCENT 1/1\n" +
            "This turn was queued by the watch, not typed by a person.\n```json\n{\"watchId\":\"$watchId\",\"changedTargets\":" +
            "[{\"kind\":\"SESSION\",\"id\":\"$targetUuid\",\"state\":\"SATISFIED\",\"observed\":{\"status\":\"IDLE\"}}]}\n```"
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Run subagent"}}"""),
            ComposerShell.obj("""{"type":"user","seq":2,"turnId":"t-1","payload":{"text":${JsonPrimitive(matchedWake)}}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":3,"turnId":"t-1","payload":{"subtype":"success"}}"""),
        )
        val matchedWatchJson = """{"id":"$matchedWatchPublic","observerType":"SESSION","observerSessionId":"${ComposerShell.SESSION}",
            "predicateVersion":4,"predicate":{"kind":"ALL","over":"ALL_TARGETS","leaf":"SESSION_QUIESCENT"},"mode":"ONE_SHOT",
            "action":"RESUME_SESSION","state":"MATCHED","generation":1,"expiresAt":"2026-12-07T15:57:20.000Z",
            "lastEvaluatedAt":"2026-12-06T15:57:20.125Z","createdAt":"2026-12-06T15:50:00.000Z","updatedAt":"2026-12-06T15:57:20.125Z",
            "targets":[{"targetKind":"SESSION","targetResourceId":"$targetPublic","state":"SATISFIED","targetEpoch":0,
            "lastEvaluatedAt":"2026-12-06T15:57:20.125Z","targetTitle":"Subagent session","targetStatus":{"status":"IDLE","running":false,"queued":false}}],
            "matches":[],"expiryDeliveries":[]}"""
        val activeWatchJson = """{"id":"$activeWatchId","observerType":"SESSION","observerSessionId":"${ComposerShell.SESSION}",
            "predicateVersion":1,"predicate":{"kind":"ALL","over":"ALL_TARGETS","leaf":"SESSION_TURN_SETTLED"},"mode":"ONE_SHOT",
            "action":"RESUME_SESSION","state":"ACTIVE","generation":0,"expiresAt":"2026-12-08T15:57:20.000Z",
            "lastEvaluatedAt":"2026-12-06T15:57:20.125Z","createdAt":"2026-12-06T15:55:00.000Z","updatedAt":"2026-12-06T15:57:20.125Z",
            "targets":[{"targetKind":"SESSION","targetResourceId":"$activeTargetId","state":"OBSERVED","targetEpoch":0,
            "targetTitle":"Running worker","targetStatus":{"status":"RUNNING","running":true,"queued":false}}],
            "matches":[],"expiryDeliveries":[]}"""
        ComposerShell.answers["GET watches"] = { ApiResponse(200, "[$activeWatchJson,$matchedWatchJson]".encodeToByteArray()) }
        ComposerShell.answers["GET watches?state=ACTIVE"] = { ApiResponse(200, "[$activeWatchJson]".encodeToByteArray()) }
        ComposerShell.answers["GET watches?state=PAUSED"] = { ApiResponse(200, "[]".encodeToByteArray()) }
        ComposerShell.answers["GET watches?needsAttention=true"] = { ApiResponse(200, "[]".encodeToByteArray()) }
        signIn(); openSession()
        // Live watch renders in WatchingCardStack above the composer; fired wake resolves target name from WatchStore.
        await { has(hasTestTag("session-watches")) && has(hasText("Subagent session") and hasAnyAncestor(hasTestTag("watch-wake")), unmerged = true) }
        assertTrue(has(hasText("Running worker") and hasAnyAncestor(hasTestTag("session-watches")), unmerged = true))
        // Neither the MATCHED watch nor the ACTIVE watch renders a raw BusinessCard in the interaction rail.
        assertFalse("no matched watch card in rail", has(hasTestTag("watch:$matchedWatchPublic")))
        assertFalse("no active watch card in rail", has(hasTestTag("watch:$activeWatchId")))
        assertFalse("no Decisions and requests heading for watches alone", shows("Decisions and requests"))
        assertFalse("no raw From Orbit BusinessCard for watches", shows("From Orbit"))
    }
}
