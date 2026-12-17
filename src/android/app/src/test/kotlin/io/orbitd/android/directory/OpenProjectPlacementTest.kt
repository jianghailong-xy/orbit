package io.orbitd.android.directory

import io.orbitd.android.core.protocol.Wire
import org.junit.Assert.*
import org.junit.Test

/** The Open list's placement of a project whose coordinator was completed in another workspace (iOS
 *  `CompletedListReadTests.testACompletedCoordinatorInAnotherWorkspaceStillPlacesTheOpenList`). */
class OpenProjectPlacementTest {
    private fun session(id: String, role: String, workspace: String, projectId: String = "p1", lifecycle: String = "OPEN") =
        DirectorySession(id, id, lifecycleState = lifecycle, agentId = workspace,
            projectMembership = SessionProjectMembership(projectId, "Project one", "DONE", role))

    @Test fun asksOnlyForProjectsWhoseCoordinatorTheOpenListDoesNotHold() {
        val member = session("s1", "TASK", "w1")
        val placedElsewhere = session("s2", "TASK", "w1", projectId = "p2")
        val openCoordinator = session("c2", "COORDINATOR", "w2", projectId = "p2")
        val open = listOf(member, placedElsewhere, openCoordinator)

        assertEquals(listOf("p1"), OpenProjectPlacement.missing(listOf(member, placedElsewhere), open))
        assertEquals(emptyList<String>(), OpenProjectPlacement.missing(emptyList(), open))
    }

    @Test fun aCompletedCoordinatorInAnotherWorkspaceLeavesTheMemberARowOfItsOwn() {
        val member = session("s1", "TASK", "w1")
        val answer = Wire.decode("""{"projects":[{"projectId":"p1","sessionCount":2,"waiting":[],"coordinator":
            {"id":"c1","title":"Coordinate","status":"SUCCEEDED","lifecycleState":"COMPLETED","agentId":"w2",
             "projectMembership":{"projectId":"p1","projectTitle":"Project one","projectStatus":"DONE","role":"COORDINATOR"}}}]}""".encodeToByteArray(),
            ProjectPlacementAnswer.serializer())
        val placed = answer.projects.mapNotNull { it.coordinator }
        assertEquals(listOf("c1"), placed.map { it.id })

        val listing = SessionProjectGrouping.listing(listOf(member), emptyList(), emptyList(), SessionView.OPEN, byTag = false,
            coordinators = placed, workspaceId = "w1")
        assertTrue("no project row in w1 for a coordinator that ran in w2", listing.projects.isEmpty())
        assertEquals(listOf("s1"), listing.sessions.map { it.id })
        assertEquals("p1", listing.marks["s1"]?.projectId)

        // Without the placement read, the member was drawn under a project row saying "No coordinator".
        val openOnly = SessionProjectGrouping.listing(listOf(member), emptyList(), emptyList(), SessionView.OPEN, byTag = false,
            workspaceId = "w1")
        assertEquals(listOf("p1"), openOnly.projects.map { it.projectId })
    }
}
