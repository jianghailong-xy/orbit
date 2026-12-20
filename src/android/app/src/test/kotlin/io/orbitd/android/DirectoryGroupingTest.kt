package io.orbitd.android

import io.orbitd.android.cards.NeedsYouLogic
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.*
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class DirectoryGroupingTest {
    private val now = Instant.parse("2026-10-04T00:30:00Z")
    @Test fun bucketsUseLocalCalendarDaysAndHonorPinsOnlyInOpen() {
        val data = listOf(
            DirectorySession("pin", pinnedAt = "2026-01-01"),
            DirectorySession("future", createdAt = "2026-10-05T00:00:00Z"),
            DirectorySession("today", createdAt = "2026-10-03T17:00:00Z"),
            DirectorySession("yesterday", createdAt = "2026-10-03T00:00:00Z"),
            DirectorySession("week", createdAt = "2026-09-27T00:00:00Z"),
            DirectorySession("month", createdAt = "2026-09-04T00:00:00Z"),
            DirectorySession("old", createdAt = "invalid"))
        val groups = directoryGroups(data, SessionView.OPEN, Grouping.RECENCY, now, ZoneId.of("Asia/Shanghai"))
        assertEquals(listOf("Pinned", "Today", "Yesterday", "2–7 days ago", "8–30 days ago", "Older"), groups.map { it.title })
        assertEquals(listOf("future", "today"), groups[1].sessions.map { it.id })
        assertFalse(directoryGroups(data, SessionView.COMPLETED, Grouping.RECENCY, now).any { it.title == "Pinned" })
    }

    @Test fun foldersDoNotDuplicateRowsAndDeletedFoldersDoNotHideSessions() {
        val folders = listOf(Folder("f", "w", "Research"))
        val sessions = listOf(DirectorySession("a", agent = WorkspaceRef("w"), folderId = "f"),
            DirectorySession("b", workspaceId = "w", folderId = "gone"), DirectorySession("c", agentId = "w"),
            DirectorySession("d", agentId = "other"))
        assertEquals(listOf("b", "c"), visibleSessions(sessions, folders, "w", null, SessionView.OPEN, null).map { it.id })
        assertEquals(listOf("a"), visibleSessions(sessions, folders, "w", "f", SessionView.OPEN, null).map { it.id })
        assertEquals(3, visibleSessions(sessions, folders, "w", null, SessionView.TRASH, null).size)
        assertEquals(3, visibleSessions(sessions, folders, "w", null, SessionView.OPEN, null, byTag = true).size)
    }

    @Test fun orderedFoldersSortsNaturallyCaseInsensitivelyWithIdTieBreak() {
        val folders = listOf(
            Folder("f3", "w", "Sprint 10"),
            Folder("f2", "w", "sprint 2"),
            Folder("f5", "w", "alpha"),
            Folder("f1", "w", "Alpha"),
            Folder("f4", "w", "Sprint 1"),
        )
        assertEquals(listOf("f1", "f5", "f4", "f2", "f3"), orderedFolders(folders).map { it.id })
    }

    @Test fun scheduledRunsAreExcludedFromWorkspaceLists() {
        val run = Wire.decode(
            """{"id":"run","agent":{"id":"w"},"folderId":"f","runSource":"SCHEDULE"}""".encodeToByteArray(),
            DirectorySession.serializer(),
        )
        val rows = listOf(run, run.copy(id = "elsewhere", workspaceId = "other"), run.copy(id = "manual", runSource = "MANUAL"),
            run.copy(id = "legacy", runSource = null))
        assertEquals(listOf("manual", "legacy"), rows.withoutScheduledRuns().map { it.id })
    }

    @Test fun aChangeConversationIsNoRunAndShowsInNoList() {
        // A SCHEDULE_CHANGE session (§8.2): a realtime upsert can bring a row in, and it must not appear in an ordinary
        // list or count — exactly where a SCHEDULE run is kept out.
        val change = DirectorySession("change", workspaceId = "w", runSource = "SCHEDULE_CHANGE")
        assertTrue(change.isScheduleChange)
        assertFalse(change.isScheduledRun)
        val rows = listOf(change, DirectorySession("manual", workspaceId = "w"))
        assertEquals(listOf("manual"), rows.withoutScheduledRuns().map { it.id })
    }

    @Test fun tagGroupingUsesOnePrimaryTagPerSessionAndKeepsUntagged() {
        val a = Tag("a", "Later", position = 4); val b = Tag("b", "System", isSystem = true)
        val rows = listOf(DirectorySession("one", tags = listOf(a, b)), DirectorySession("two", tags = listOf(b)), DirectorySession("none"))
        val groups = directoryGroups(rows, SessionView.OPEN, Grouping.TAG)
        assertEquals(listOf("System", "Later", "Untagged"), groups.map { it.title })
        assertEquals(3, groups.sumOf { it.sessions.size })
    }

    @Test fun tagIdentitySurvivesRenameAndCannotCollideWithSyntheticBucket() {
        fun groups(name: String) = directoryGroups(listOf(DirectorySession("a", tags = listOf(Tag("t", name))),
            DirectorySession("b")), SessionView.OPEN, Grouping.TAG)
        val before = groups("Untagged")
        assertEquals(listOf("Untagged", "Untagged"), before.map { it.title })
        assertEquals(2, before.map { it.id }.distinct().size)
        assertEquals(before.map { it.id }, groups("Renamed").map { it.id })
    }

    private fun failed(id: String, vararg facts: Pair<String, Any?>): DirectorySession {
        val f = facts.toMap()
        return DirectorySession(id, createdAt = "2026-10-03T17:00:00Z", status = "FAILED", phase = f["phase"] as String?,
            released = f["released"] as Boolean?, lastTurnOutcome = f["outcome"] as String?, endReason = f["endReason"] as String?,
            retryAt = f["retryAt"] as String?)
    }
    private fun needsYou(s: DirectorySession) =
        directoryGroups(listOf(s), SessionView.OPEN, Grouping.RECENCY, now, ZoneId.of("UTC")).first().title == "Needs you"

    @Test fun anEndTheRunnerNeverConfirmedIsNotUnderNeedsYou() =
        assertFalse(needsYou(failed("a", "phase" to "IDLE", "released" to true, "outcome" to "FAILED", "endReason" to "user_ended")))

    @Test fun aFailedSessionWithoutRetryIsNotUnderNeedsYou() {
        assertFalse(needsYou(failed("a", "phase" to "IDLE", "released" to true, "outcome" to "FAILED")))
        assertEquals("Yesterday", directoryGroups(listOf(failed("a", "phase" to "IDLE", "released" to true, "outcome" to "FAILED")),
            SessionView.OPEN, Grouping.RECENCY, now, ZoneId.of("UTC")).first().title)
    }

    @Test fun aFailureBeingRetriedIsNotUnderNeedsYou() =
        assertFalse(needsYou(failed("a", "phase" to "IDLE", "released" to true, "outcome" to "FAILED", "retryAt" to "2026-10-04T01:00:00Z")))

    @Test fun factsAbsentAlsoKeepsFailuresOutOfNeedsYou() {
        assertFalse(needsYou(failed("a", "endReason" to "user_ended")))
        assertFalse(needsYou(failed("a", "retryAt" to "2026-10-04T01:00:00Z")))
    }

    @Test fun needsYouCountCountsSessionsLikeMenuBadgeAndExcludesStartRequests() {
        val raw = listOf(
            """{"id":"multi","pendingApprovals":3}""",
            """{"id":"start1","pendingApprovals":1,"waitingKind":"START_REQUEST"}""",
            """{"id":"start2","pendingApprovals":2,"waitingKind":"START_REQUEST"}""",
            """{"id":"owner","pendingApprovals":0,"ownerItems":[{"itemId":"i1","kind":"COORDINATOR_QUESTION","title":"Q","since":"2026-10-03T17:00:00Z"}]}""",
            """{"id":"idle","pendingApprovals":0}""",
        )
        val decoded = raw.map { Wire.decode(it.encodeToByteArray(), DirectorySession.serializer()) }
        val jsonRows = raw.map { Json.parseToJsonElement(it).jsonObject }
        assertEquals(2, decoded.needsYouCount())
        assertEquals(2, decoded.folderNeedsYouCount())
        assertEquals(jsonRows.count(NeedsYouLogic::needsYou), decoded.needsYouCount())
    }

    @Test fun queuedSessionsSortBelowRunningOnesInWorking() {
        val rows = listOf(
            DirectorySession("q-newer", status = "PENDING", phase = "PENDING", listedAt = "2026-10-04T00:25:00Z"),
            DirectorySession("sb-mid", status = "AWAITING_INPUT", phase = "IDLE", sandboxQueued = true, listedAt = "2026-10-04T00:20:00Z"),
            DirectorySession("r-older", status = "RUNNING", phase = "RUNNING", listedAt = "2026-10-04T00:10:00Z"),
            DirectorySession("bg-older", status = "AWAITING_INPUT", phase = "RUNNING", listedAt = "2026-10-04T00:05:00Z"),
            DirectorySession("q-older", status = "PENDING", phase = "PENDING", listedAt = "2026-10-04T00:15:00Z"),
            DirectorySession("r-newer", status = "RUNNING", phase = "RUNNING", listedAt = "2026-10-04T00:20:00Z"),
        )
        val groups = directoryGroups(rows, SessionView.OPEN, Grouping.RECENCY, now, ZoneId.of("UTC"))
        assertEquals(listOf("Working"), groups.map { it.title })
        assertEquals(listOf("r-newer", "r-older", "bg-older", "q-newer", "sb-mid", "q-older"), groups[0].sessions.map { it.id })
    }
}
