package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant
import org.junit.Assert.assertNotEquals

class CoordinatorWaitingStripTest {
    private val now = Instant.parse("2026-12-09T12:30:00Z")

    private fun detail(
        role: String = "COORDINATOR",
        released: Boolean = true,
        lastTurnOutcome: String = "FAILED",
        endReason: String? = null,
        retryAt: String? = null,
        handoffState: String? = null,
    ) = buildJsonObject {
        put("id", "s-coord")
        put("projectId", "p1")
        put("released", released)
        put("lastTurnOutcome", lastTurnOutcome)
        if (endReason != null) put("endReason", endReason)
        if (retryAt != null) put("retryAt", retryAt)
        put("projectMembership", buildJsonObject {
            put("projectId", "p1")
            put("role", role)
        })
        if (handoffState != null) {
            put("coordinatorHandoff", buildJsonObject { put("state", handoffState) })
        }
    }

    @Test fun modeDetectsFailedAndCoordinatorEndedAndIgnoresRetryingOrWorkers() {
        assertEquals(CoordinatorWaitingMode.FAILED, CoordinatorWaitingLogic.mode(detail(), null))
        assertNull(CoordinatorWaitingLogic.mode(detail(retryAt = "2026-12-09T12:35:00Z"), null))
        assertNull(CoordinatorWaitingLogic.mode(detail(role = "TASK"), null))
        assertNull(CoordinatorWaitingLogic.mode(detail(handoffState = "COMPLETED"), null))

        val endedProject = buildJsonObject {
            put("pausedAt", "2026-12-09T12:00:00Z")
            put("pausedReason", "COORDINATOR_ENDED")
        }
        assertEquals(
            CoordinatorWaitingMode.ENDED,
            CoordinatorWaitingLogic.mode(detail(lastTurnOutcome = "SUCCEEDED", endReason = "completed"), endedProject),
        )
    }

    @Test fun entriesCombineOpenItemsAndWaitingEvidenceOldestFirst() {
        val openItems = buildJsonObject {
            put("withCoordinator", buildJsonArray {
                add(buildJsonObject {
                    put("itemId", "i1")
                    put("kind", "TASK_FAILED")
                    put("title", "Native window chrome parity")
                    put("waitingSince", "2026-12-09T12:16:00Z")
                    put("taskId", "t1")
                })
                add(buildJsonObject {
                    put("itemId", "i2")
                    put("kind", "INTEGRATION_CHECK_FAILED")
                    put("title", "Sidebar keyboard navigation")
                    put("waitingSince", "2026-12-09T12:24:00Z")
                    put("taskId", "t2")
                })
            })
        }
        val evidence = buildJsonObject {
            put("waitingOnCoordinator", buildJsonArray {
                add(buildJsonObject {
                    put("taskId", "t3")
                    put("title", "Stripe retry backfill")
                    put("evidenceRevision", "2")
                    put("submittedAt", "2026-12-09T12:20:00Z")
                    put("ageSeconds", 600)
                })
            })
        }

        val entries = CoordinatorWaitingLogic.entries(openItems, evidence, now)
        assertEquals(3, entries.size)
        assertEquals("Task failed", entries[0].kindLabel)
        assertEquals("Native window chrome parity", entries[0].title)
        assertEquals("Evidence waiting", entries[1].kindLabel)
        assertEquals("Stripe retry backfill (rev 2)", entries[1].title)
        assertEquals("Check failed", entries[2].kindLabel)
        assertEquals("Sidebar keyboard navigation", entries[2].title)

        assertEquals("Coordinator failed", CoordinatorWaitingCopy().failedTitle(0, false))
        assertEquals("2 exceptions waiting for this coordinator", CoordinatorWaitingCopy().failedTitle(2, false))
        assertEquals("3 items waiting for this coordinator", CoordinatorWaitingCopy().failedTitle(3, true))
        assertEquals("Project paused — coordinator ended · 2 items waiting", CoordinatorWaitingCopy().endedTitle(2))
        assertEquals("Resume coordinator", CoordinatorWaitingCopy().resumeCoordinator)
        assertEquals("Complete and start new", CoordinatorWaitingCopy().replaceConfirmAction)

        // The same strip in Simplified Chinese: the labels and titles are the catalog's, an item's own title is not translated.
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val chinese = CoordinatorWaitingLogic.entries(openItems, evidence, now, zh)
        assertEquals(listOf(Projects.projectItemTaskFailed, Projects.coordWaitEvidence, Projects.landingFixCheckFailed).map { zh.t(it) },
            chinese.map { it.kindLabel })
        assertEquals("Native window chrome parity", chinese[0].title)
        assertEquals(zh.t(Projects.coordWaitEvidenceTitle, mapOf("title" to "Stripe retry backfill", "revision" to "2")), chinese[1].title)
        val copy = CoordinatorWaitingCopy(zh)
        assertEquals(zh.t(Projects.coordWaitExceptions, mapOf("count" to 2)), copy.failedTitle(2, false))
        assertEquals(zh.t(Projects.coordWaitItems, mapOf("count" to 3)), copy.failedTitle(3, true))
        assertEquals(zh.t(Projects.coordWaitPausedItems, mapOf("count" to 2)), copy.endedTitle(2))
        listOf<(CoordinatorWaitingCopy) -> String>({ it.failedTitle(0, false) }, { it.failedTitle(2, false) }, { it.failedHint(2) }, { it.endedTitle(2) },
            { it.endedHint(0) }, { it.resumeCoordinator }, { it.replaceConfirmText }, { it.replaceConfirmAction })
            .forEach { assertNotEquals(it(CoordinatorWaitingCopy()), it(copy)) }
    }
}
