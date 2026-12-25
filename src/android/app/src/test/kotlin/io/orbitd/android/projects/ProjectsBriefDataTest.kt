package io.orbitd.android.projects

import io.orbitd.android.core.cards.ProjectsBrief
import io.orbitd.android.core.cards.ProjectsBrief.Kind
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

/** What the Brief reads from `GET /projects`, `open-items` and the project's document (contract §13.2, §13.8). */
class ProjectsBriefDataTest {
    private fun j(text: String) = Wire.json.parseToJsonElement(text).jsonObject
    private fun item(kind: String, assignee: String = "OWNER", reason: String = "DEFAULT", extra: String = "") =
        j("""{"itemId":"i-$kind-$reason","kind":"$kind","title":"T $kind","assignee":"$assignee","assigneeReason":"$reason","waitingSince":"2026-12-16T10:00:00Z"$extra}""")

    @Test fun anOwnerItemIsWhatTheServersOwnerItemKindSays() {
        assertEquals(Kind.PROMOTION_APPROVAL, ProjectsBriefData.ownerItemKind(item("PROMOTION_APPROVAL")))
        assertEquals(Kind.COORDINATOR_QUESTION, ProjectsBriefData.ownerItemKind(item("COORDINATOR_QUESTION")))
        assertEquals(Kind.FUSE_PAUSED, ProjectsBriefData.ownerItemKind(item("FUSE_PAUSED")))
        assertEquals(Kind.LANDED_WITHOUT_CONFIRMATION, ProjectsBriefData.ownerItemKind(item("LANDED_WITHOUT_CONFIRMATION")))
        for (reason in listOf("NO_COORDINATOR", "COORDINATOR_ENDED", "CHAIN_LIMIT", "ESCALATED", "HANDED_OVER"))
            assertEquals(reason, Kind.ESCALATED, ProjectsBriefData.ownerItemKind(item("TASK_FAILED", reason = reason)))
        // Still in the coordinator's hands, or the owner's for no escalation: not the Brief's.
        assertNull(ProjectsBriefData.ownerItemKind(item("PROMOTION_APPROVAL", assignee = "COORDINATOR")))
        assertNull(ProjectsBriefData.ownerItemKind(item("TASK_FAILED", reason = "DEFAULT")))
    }

    /** A press's anchor finds its own row, its id in either spelling, and no other (contract §13.5). */
    @Test fun anAnchorNamesItsOwnRowInEitherSpelling() {
        val uuid = "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4"
        val public = ObjectId.toPublic(uuid)
        fun row(kind: String, reason: String = "DEFAULT", extra: String = "") =
            j("""{"itemId":"$uuid","kind":"$kind","assignee":"OWNER","assigneeReason":"$reason"$extra}""")
        for ((prefix, row) in listOf("question-" to row("COORDINATOR_QUESTION"), "fuse-" to row("FUSE_PAUSED"),
            "open-item-" to row("LANDED_WITHOUT_CONFIRMATION"), "open-item-" to row("TASK_FAILED", "HANDED_OVER"),
            "promotion-" to row("PROMOTION_APPROVAL", extra = ""","promotionId":"$uuid""""))) {
            assertTrue(prefix, ProjectsBriefData.named(prefix + uuid, row))
            assertTrue(prefix, ProjectsBriefData.named(prefix + public, row))
            assertFalse(prefix, ProjectsBriefData.named(prefix + "another", row))
            assertFalse(prefix, ProjectsBriefData.named("blocker-$uuid", row))
        }
        val candidate = row("PROMOTION_APPROVAL", extra = ""","landingCandidateId":"cand-1"""")
        assertTrue(ProjectsBriefData.named("promotion", candidate))
        assertFalse(ProjectsBriefData.named("promotion-$uuid", candidate))
    }

    @Test fun aProjectCarriesItsBlockersItemsAndRequests() {
        val row = j("""{"id":"p1","title":"Launch","status":"OPEN","mainBranch":"refs/heads/trunk","lastActivityAt":"2026-12-16T08:00:00Z",
            "coordinatorActivity":{"working":false,"lastTurnAt":"2026-12-16T09:00:00Z"},"_count":{"tasks":8},
            "attention":{"userBlockers":1,"ownerItems":[{"kind":"COORDINATOR_QUESTION","count":1,"oldestWaitingSince":"2026-12-16T10:00:00Z"}]}}""")
        val openItems = j("""{"needsYou":[
            ${item("COORDINATOR_QUESTION", extra = ""","question":{"question":"Which region?"},"translation":{"lang":"de","question":"Welche Region?"}""")},
            ${item("TASK_FAILED", reason = "HANDED_OVER")},
            ${item("PROMOTION_APPROVAL", extra = ""","landingCandidateId":"cand-1"""")},
            ${item("TASK_FAILED", assignee = "COORDINATOR")}],
            "startRequest":{"itemId":"start-1","waitingSince":"2026-12-15T10:00:00Z"},
            "doneRequest":{"itemId":"done-1","waitingSince":"2026-12-14T10:00:00Z","doneRequest":{"gaps":[{"criterion":"a"},{"criterion":"b"}]}}}""")
        val document = j("""{"blockers":{"open":[
            {"id":"b1","owner":"USER","severity":"CRITICAL","requiredAction":"Grant access","firstSeenAt":"2026-12-10T00:00:00Z","escalatedAt":"2026-12-11T00:00:00Z"},
            {"id":"b2","owner":"COORDINATOR","severity":"WARNING","requiredAction":"Retry","firstSeenAt":"2026-12-10T00:00:00Z"}]}}""")
        assertTrue(ProjectsBriefData.asksThroughOpenItems(row))
        assertTrue(ProjectsBriefData.asksThroughBlockers(row))

        val project = ProjectsBriefData.project(row, openItems, document)
        assertEquals("trunk", project.mainBranch)
        assertEquals("the later of the task write and the coordinator's turn", "2026-12-16T09:00:00Z", project.lastActivityAt)
        assertTrue(project.hasCoordinator)
        assertEquals(listOf(Kind.BLOCKER, Kind.COORDINATOR_QUESTION, Kind.ESCALATED, Kind.PROMOTION_APPROVAL, Kind.START_REQUEST, Kind.DONE_REQUEST),
            project.items.map { it.kind })
        val blocker = project.items[0]
        assertEquals(ProjectsBrief.Item(Kind.BLOCKER, "b1", "2026-12-11T00:00:00Z", text = "Grant access", severity = "CRITICAL"), blocker)
        assertEquals("Welche Region?", project.items[1].text)
        assertEquals("T TASK_FAILED", project.items[2].text)
        assertEquals("cand-1", project.items[3].landingCandidateId)
        assertEquals(8, project.items[4].taskCount)
        assertEquals(2, project.items[5].gapCount)
    }

    @Test fun aClosedOrQuietProjectAsksNothingAndTheRestSplitsByTheDay() {
        val closed = j("""{"id":"c","title":"C","status":"DONE","attention":{"userBlockers":2,"startRequest":{"waitingSince":"2026-12-16T10:00:00Z"}}}""")
        assertFalse(ProjectsBriefData.asksThroughOpenItems(closed))
        assertFalse(ProjectsBriefData.asksThroughBlockers(closed))
        val rows = Wire.json.parseToJsonElement("""[$closed,
            {"id":"m","title":"M","status":"OPEN","lastActivityAt":"2026-12-16T10:00:00Z"},
            {"id":"q","title":"Q","status":"OPEN","lastActivityAt":"2026-12-14T10:00:00Z"}]""").jsonArray.map { it.jsonObject }
        val projects = ProjectsBriefData.projects(rows, emptyMap(), emptyMap())
        assertEquals(listOf("m", "q"), projects.map { it.id })
        val now = Instant.parse("2026-12-16T12:00:00Z")
        assertTrue(ProjectsBriefData.matches(projects[0], ProjectsBriefData.RestFilter.MOVED_TODAY, now))
        assertTrue(ProjectsBriefData.matches(projects[1], ProjectsBriefData.RestFilter.QUIET, now))
        assertFalse(ProjectsBriefData.matches(projects[1], ProjectsBriefData.RestFilter.MOVED_TODAY, now))
    }

    /** `projects-brief-candidate.fixture.json`: the merge approval's task count, read as the web, macOS and iOS read it. */
    @Test fun aMergeApprovalCountsItsCandidatesTasksOnlyWhenTheCandidateIsItsOwn() {
        val path = "src/shared/src/projects-brief-candidate.fixture.json"
        val file = generateSequence(java.io.File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { java.io.File(it, path) }.firstOrNull { it.isFile }
        assertNotNull("$path was not found above ${System.getProperty("user.dir")}", file)
        val fixture = j(file!!.readText())
        val now = fixture.text("now")!!
        val row = j("""{"id":"p1","title":"Launch","status":"OPEN"}""")
        val cases = fixture.objects("cases")
        assertEquals(5, cases.size)
        for (c in cases) {
            val name = c.text("case")
            val project = ProjectsBriefData.project(row, c.obj("openItems")!!, null)
            assertEquals(name, 1, project.items.size)
            val item = project.items[0]
            val expect = c.obj("expect")!!
            assertEquals(name, expect.number("taskCount"), item.taskCount)
            assertEquals(name, expect.text("context"), ProjectsBrief.context(item, project.title, now))
        }
    }
}
