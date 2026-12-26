package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A LANDING session's read (contract §2.9 LS6): which detail is a landing, and the decode with every optional slot. The landing
 * page's cards, menu, receipt and cadence went with it (web 3a432a788b, Swift 19079501ce).
 */
class LandingSessionModelTest {
    private val now = Instant.parse("2026-10-20T17:36:00Z")
    private fun iso(secondsBefore: Long) = now.minusSeconds(secondsBefore).toString()
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject
    private val project = "123e4567-e89b-12d3-a456-426614174000"

    private fun checkJson(step: Long = 110, budget: Int = 3600, name: String = "TASK_ACCEPTANCE", count: Int = 3) =
        """{"name":"$name","index":1,"count":$count,"budgetSeconds":$budget,"startedAt":"${iso(step)}"}"""

    /** The landing view with one attempt; every field the server sends, so a test can drop the ones it is about. */
    private fun landingJson(
        subject: String = "TASK", taskId: String? = "t-landing", promotionId: String? = null,
        kind: String = "LAND_TASK", state: String = "RUNNING", liveness: String? = "LIVE", timedOut: Boolean = false,
        step: Long = 110, heartbeat: Long? = 0, outputAge: Long? = 6, claim: Int = 1, round: Int? = 1, phase: String? = "CHECK",
        check: String? = checkJson(step), retryable: Boolean = false, pastPush: Boolean = false, protocol: String = "v2",
        limit: Int? = 600, runner: String = "wikova", source: String? = "s-source", settledAt: String? = null,
        settledAs: String? = null, checks: String = "[]", timeline: String? = null, blocking: String? = null,
    ): JsonObject {
        val attempt = """{"jobId":"j-1","kind":"$kind","state":"$state","generation":1,"phase":${phase?.let { "\"$it\"" } ?: "null"},
            "round":${round ?: "null"},"step":null,"claim":$claim,"runnerName":"$runner","sourceSessionId":${source?.let { "\"$it\"" } ?: "null"},
            "targetRef":"refs/heads/project/launch","startedAt":"${iso(step)}","heartbeatAt":${heartbeat?.let { "\"${iso(it)}\"" } ?: "null"},
            "outputMovedAt":${outputAge?.let { "\"${iso(it)}\"" } ?: "null"},"progressProtocol":"$protocol",
            "check":${if (state == "RUNNING") check ?: "null" else "null"},"liveness":${liveness?.let { "\"$it\"" } ?: "null"},
            "blockingReason":${blocking ?: "null"},"timedOut":$timedOut,"limitSeconds":${limit ?: "null"},
            "retryable":$retryable,"pushBoundaryPassed":$pastPush}"""
        return json("""{"sessionId":"s-landing","projectId":"$project","subject":"$subject","taskId":${taskId?.let { "\"$it\"" } ?: "null"},
            "promotionId":${promotionId?.let { "\"$it\"" } ?: "null"},"episode":4,"openedAt":"${iso(3600)}",
            "settledAt":${settledAt?.let { "\"$it\"" } ?: "null"},"settledAs":${settledAs?.let { "\"$it\"" } ?: "null"},
            "phase":${phase?.let { "\"$it\"" } ?: "null"},"round":${round ?: "null"},"checks":$checks,"liveness":${liveness?.let { "\"$it\"" } ?: "null"},
            "blockingReason":null,"currentAttempt":$attempt,"todos":[],"generations":[]${timeline?.let { ""","timeline":$it""" }.orEmpty()}}""")
    }

    // MARK: the decode

    @Test fun theDetailIsALandingOnlyWhenItsOwnSessionKindSaysSo() {
        val detail = json("""{"id":"s","sessionKind":"LANDING","landing":${landingJson()}}""")
        assertTrue(LandingSessionModel.isLanding(detail))
        assertFalse(LandingSessionModel.isLanding(json("""{"id":"s","sessionKind":"CONVERSATION"}""")))
        assertFalse(LandingSessionModel.isLanding(json("""{"id":"s"}""")))
        assertNull("a conversation has no landing view", LandingSessionModel.view(json("""{"id":"s"}""")))
    }

    /** A server before the timeline: the view decodes without it, and each optional field reads as the fact it did not send. */
    @Test fun anOlderServersViewDecodesWithEveryOptionalSlotMissing() {
        val detail = json("""{"id":"s","title":null,"sessionKind":"LANDING","landing":{
            "sessionId":"s","projectId":"$project","subject":"TASK","taskId":"t-landing","episode":1,"openedAt":"${iso(60)}",
            "currentAttempt":{"jobId":"j-1","kind":"LAND_TASK","state":"RUNNING","generation":1,"phase":"CHECK","claim":1,
              "startedAt":"${iso(30)}","heartbeatAt":"${iso(0)}","progressProtocol":"v2"}}}""")
        val view = LandingSessionModel.view(detail)!!
        assertNull(view.timeline)
        assertNull(view.promotionId)
        assertNull(view.settledAt)
        assertEquals(0, view.checks.size)
        val attempt = view.currentAttempt!!
        assertEquals(1, attempt.claim)
        assertNull(attempt.round)
        assertNull(attempt.check)
        assertNull(attempt.liveness)
        assertFalse(attempt.timedOut)
        assertNull(attempt.limitSeconds)
        assertFalse("an older server never says Retry", attempt.retryable)
        assertFalse("…nor the push boundary", attempt.pushBoundaryPassed)
        assertNull(attempt.sourceSessionId)
    }

    /** The timed-out merge card's words in Chinese and in English: the catalog's, and a refused door with the server's reason. */
    @Test fun theTimedOutMergeCardsWordsAreTheCatalogs() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val words = LandingSessionWords(zh)
        assertEquals(zh.t(Projects.mergeAbandon), words.ABANDON)
        assertEquals(zh.t(Projects.mergeRerunCheck), words.RERUN_THE_CHECK)
        assertEquals(zh.t(Projects.mergeMoreJobsQueued, mapOf("count" to 2)), words.moreJobsQueued(3))
        assertNotEquals(LandingSessionCopy.moreJobsQueued(3), words.moreJobsQueued(3))
        assertEquals("Re-run failed — the runner is offline.", LandingSessionCopy.rerunFailed("the runner is offline."))
        assertEquals("Abandon failed — gone.", LandingSessionCopy.abandonFailed("gone"))
        assertEquals(zh.t(Projects.mergeRerunFailedWhy, mapOf("reason" to "x")), words.rerunFailed("x."))
        // The reason the server records stays English whatever the reader reads.
        assertEquals(LandingSessionCopy.RERUN_CHECK_REASON, words.RERUN_CHECK_REASON)
    }
}
