package io.orbitd.android

import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.DirectorySession
import io.orbitd.android.directory.DirectoryWorkspace
import io.orbitd.android.directory.SessionProjectMembership
import io.orbitd.android.navigation.*
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class OrbitNavigationTest {
    private val publicId = "34TcwNgAIo6tGUiIKjqnQ"
    private val uuid = "01a0cca7-8609-70ed-a0e2-d4b55b832b60"

    @Test fun coldDeepLinkSurvivesLoginAndProcessStateRoundTrip() {
        val route = OrbitLinks.parse("orbit://session/$publicId?at=$publicId", origin = Origin.EXTERNAL)!!
        val waiting = OrbitNavigation().receive(route)
        assertEquals(Destination.WORKSPACES, waiting.current.destination)
        val recreated = Wire.json.decodeFromString<OrbitNavigation>(Wire.json.encodeToString(waiting))
        val signedIn = recreated.bindAccount("https://one|user")
        assertEquals(route, signedIn.current)
        assertEquals(uuid, signedIn.current.recordId)
        assertNull(signedIn.pending)
        assertEquals(Destination.WORKSPACES, signedIn.back().current.destination)
    }

    /** A filed session opened over another destination's page gets its workspace's list and its folder's page under it, in the
     * session's view; the stack it leaves notes no folder page. */
    @Test fun aFiledSessionLandsOverItsFoldersPage() {
        val session = OrbitRoute(Destination.SESSION, "s1", origin = Origin.LINK)
        val shown = OrbitNavigation().bindAccount("server|user").land("Tasks", OrbitRoute(Destination.TASKS)).push(session)
        val landed = shown.underFolder("w1", "f1", "completed")
        assertEquals("w1", landed.section)
        assertEquals(listOf(OrbitRoute(Destination.WORKSPACE, "w1", "w1"), OrbitRoute(Destination.FOLDER, "f1", "w1", sessionView = "completed"), session),
            landed.frames)
        assertEquals(OrbitRoute(Destination.FOLDER, "f1", "w1", sessionView = "completed"), landed.back().current)
    }

    /** A05-8 (iOS 3d50935b4, the coordinator's call to follow it): within a destination Back walks its return path —
     * a folder, a search, a session the search opened and the objects it links to — and a drawer row for another
     * destination lands on that destination's root, the stack it leaves going with it. This replaces
     * `folderSearchAndCrossObjectReturnPathsAreRetainedPerSection`, which pinned every section keeping its stack
     * across a switch: switching to Tasks and back used to bring the whole path back. Of a workspace's path only the
     * folder page its list was on comes back (owner, 2026-10-27). */
    @Test fun returnPathsHoldWithinADestinationAndEachDrawerRowLandsOnItsRoot() {
        val root = OrbitRoute(Destination.WORKSPACE, "w1")
        val folder = OrbitRoute(Destination.FOLDER, "f1", "w1")
        val search = OrbitRoute(Destination.SEARCH)
        val path = OrbitNavigation().bindAccount("server|user").select("w1", root)
            .push(folder).push(search).push(OrbitRoute(Destination.SESSION, uuid, origin = Origin.SEARCH))
            .push(OrbitRoute(Destination.TASK, uuid, origin = Origin.LINK))
            .push(OrbitRoute(Destination.PROJECT, uuid, origin = Origin.LINK))
            .push(OrbitRoute(Destination.WIKI_ENTRY, uuid, origin = Origin.LINK))
        var nav = path
        repeat(4) { nav = nav.back() }
        assertEquals(search, nav.current)
        assertEquals(folder, nav.back().current)
        val tasks = path.select("Tasks", OrbitRoute(Destination.TASKS))
        assertEquals(listOf(OrbitRoute(Destination.TASKS)), tasks.frames)
        assertEquals("the stack it left goes", setOf("Tasks"), tasks.stacks.keys)
        val again = tasks.select("w1", root)
        assertEquals("the workspace again, on its folder's page", listOf(root, folder), again.frames)
        assertEquals(listOf(root), again.back().frames)
    }

    /** The owner's rule (2026-10-27, iOS `NavState.switchWorkspace`): a workspace left on one of its folders comes back to
     * that folder's page from its drawer row — each workspace its own, through the process state too — and back to its list
     * when the list was left on it, or when the folder is no longer in the directory. */
    @Test fun aWorkspacesDrawerRowComesBackToTheFolderItsListWasLeftOn() {
        val w1 = OrbitRoute(Destination.WORKSPACE, "w1", "w1", origin = Origin.DRAWER)
        val w2 = OrbitRoute(Destination.WORKSPACE, "w2", "w2", origin = Origin.DRAWER)
        val release = OrbitRoute(Destination.FOLDER, "f1", "w1")
        val bugs = OrbitRoute(Destination.FOLDER, "f2", "w2")
        val inFolder = OrbitNavigation().bindAccount("server|user").select("w1", w1).push(release)
            .push(OrbitRoute(Destination.SESSION, uuid, "w1"))

        val away = inFolder.select("w2", w2)
        assertEquals(listOf(w2), away.frames)
        val back = away.select("w1", w1)
        assertEquals("the folder's page, not the conversation over it", listOf(w1, release), back.frames)
        val restored = Wire.json.decodeFromString<OrbitNavigation>(Wire.json.encodeToString(away))
        assertEquals(listOf(w1, release), restored.select("w1", w1).frames)

        val both = back.select("w2", w2).push(bugs).select("w1", w1)
        assertEquals(listOf(w1, release), both.frames)
        assertEquals(listOf(w2, bugs), both.select("w2", w2).frames)

        val leftOnList = back.back().select("w2", w2).select("w1", w1)
        assertEquals(listOf(w1), leftOnList.frames)
        assertEquals("a folder deleted while away", listOf(w1), away.select("w1", w1) { false }.frames)
    }

    /** The row of the destination already showing only closes the drawer: the page on top of it stays. */
    @Test fun theDestinationAlreadyShowingStaysWhereItIs() {
        val task = OrbitNavigation().bindAccount("server|user").select("Tasks", OrbitRoute(Destination.TASKS))
            .push(OrbitRoute(Destination.TASK, uuid))
        assertEquals(task, task.select("Tasks", OrbitRoute(Destination.TASKS)))
    }

    /** A page that sends the reader to a workspace (a runner's, a deleted workspace's settings) lands on that
     * workspace's root even when it is the destination already showing — unlike a drawer row. */
    @Test fun aPageSendingTheReaderToADestinationLandsOnItsRoot() {
        val root = OrbitRoute(Destination.WORKSPACE, "w1", "w1")
        val runner = OrbitNavigation().bindAccount("server|user").select("w1", root).push(OrbitRoute(Destination.RUNNER, "r1"))
        assertEquals(listOf(root), runner.land("w1", root).frames)
        assertEquals(listOf(OrbitRoute(Destination.WORKSPACES)), runner.land("workspaces", OrbitRoute(Destination.WORKSPACES)).frames)
    }

    /** A drawer project row is a destination of its own; the two spellings of a project's id are one destination. */
    @Test fun aProjectIsADestinationOfItsOwn() {
        assertEquals(projectDestination(publicId), projectDestination(uuid))
        val project = OrbitNavigation().bindAccount("server|user").select("Tasks", OrbitRoute(Destination.TASKS))
            .select(projectDestination(publicId), OrbitRoute(Destination.PROJECT, publicId, origin = Origin.DRAWER))
        assertEquals(listOf(OrbitRoute(Destination.PROJECT, publicId, origin = Origin.DRAWER)), project.frames)
        assertFalse(project.canGoBack)
    }

    /** A11-9's push (iOS 6b4bef713): `orbit://project/<id>` is a merge's project sessions page, which names no workspace, so it waits —
     * through the login and the process state, and while signed in, over whatever is showing — until the shell has read the directory
     * and lands it as its project's root, as the drawer's row does. A later link replaces it; a switch of account drops it. */
    @Test fun aMergesPushWaitsForTheDirectoryAndLandsAsItsProjectsRoot() {
        val arrival = OrbitLinks.parse("orbit://project/$publicId", origin = Origin.EXTERNAL)!!
        assertEquals(OrbitRoute(Destination.PROJECT_SESSIONS, uuid, origin = Origin.EXTERNAL), arrival)
        assertTrue(arrival.waitsForDirectory)
        val showing = OrbitNavigation().bindAccount("server|user").select("w1", OrbitRoute(Destination.WORKSPACE, "w1", "w1"))
            .push(OrbitRoute(Destination.SESSION, uuid, "w1"))
        val waiting = showing.receive(arrival)
        assertEquals(showing.stacks, waiting.stacks)
        assertEquals(arrival, waiting.pending)
        val root = OrbitRoute(Destination.PROJECT_SESSIONS, uuid, "w2", origin = Origin.EXTERNAL)
        assertFalse(root.waitsForDirectory)
        val landed = waiting.landPending(root)
        assertEquals(projectDestination(publicId), landed.section)
        assertEquals(listOf(root), landed.frames)
        assertEquals("the stack it left goes", setOf(projectDestination(uuid)), landed.stacks.keys)
        assertFalse(landed.canGoBack)
        assertNull(landed.pending)

        val cold = Wire.json.decodeFromString<OrbitNavigation>(Wire.json.encodeToString(OrbitNavigation().receive(arrival)))
            .bindAccount("server|user")
        assertEquals(listOf(OrbitRoute(Destination.WORKSPACES)), cold.frames)
        assertEquals(arrival, cold.pending)
        assertNull(cold.bindAccount("server|other").pending)

        val task = OrbitRoute(Destination.TASK, uuid, origin = Origin.EXTERNAL)
        val later = waiting.receive(task)
        assertNull(later.pending)
        assertEquals(task, later.current)
        assertTrue(later.canGoBack)
    }

    /** A project's root page (iOS `openProjectSessions(_:inColumn: false)`): its sessions page over its coordinator's workspace — or the
     * one showing, or the first in the drawer's order — and the project's own page when no workspace is known. */
    @Test fun aProjectsRootIsItsSessionsPageOverItsCoordinatorsWorkspace() {
        val workspaces = listOf(DirectoryWorkspace("w2", "Beta", "r1", position = 1), DirectoryWorkspace("w1", "Alpha", "r1", position = 0))
        val coordinator = DirectorySession("c1", agentId = "w2",
            projectMembership = SessionProjectMembership(uuid, role = "COORDINATOR"))
        val member = DirectorySession("m1", agentId = "w1", projectMembership = SessionProjectMembership(uuid, role = "TASK"))
        val data = DirectoryData(workspaces = workspaces, sessions = mapOf("open" to listOf(member, coordinator)))
        assertEquals(OrbitRoute(Destination.PROJECT_SESSIONS, publicId, "w2", origin = Origin.EXTERNAL),
            projectRoot(publicId, data, "w1", Origin.EXTERNAL))
        val noCoordinator = data.copy(sessions = mapOf("open" to listOf(member)))
        assertEquals("w2", projectRoot(publicId, noCoordinator, "w2", Origin.DRAWER).workspaceId)
        assertEquals("w1", projectRoot(publicId, noCoordinator, null, Origin.DRAWER).workspaceId)
        assertEquals(OrbitRoute(Destination.PROJECT, publicId, origin = Origin.EXTERNAL), projectRoot(publicId, DirectoryData(), null, Origin.EXTERNAL))
    }

    /** A drawer project row opens its coordinator conversation directly as the project destination's root when held,
     * falling back to its sessions page when no coordinator is loaded yet. */
    @Test fun aDrawerProjectRowOpensItsCoordinatorConversationAtRoot() {
        val workspaces = listOf(DirectoryWorkspace("w2", "Beta", "r1", position = 1), DirectoryWorkspace("w1", "Alpha", "r1", position = 0))
        val coordinator = DirectorySession("c1", agentId = "w2",
            projectMembership = SessionProjectMembership(uuid, role = "COORDINATOR"))
        val member = DirectorySession("m1", agentId = "w1", projectMembership = SessionProjectMembership(uuid, role = "TASK"))
        val data = DirectoryData(workspaces = workspaces, sessions = mapOf("open" to listOf(member, coordinator)))

        val root = projectDrawerRoot(publicId, data, "w1")
        assertEquals(OrbitRoute(Destination.SESSION, "c1", "w2", origin = Origin.DRAWER), root)
        val nav = OrbitNavigation().bindAccount("server|user").select(projectDestination(publicId), root)
        assertFalse(nav.canGoBack)
        assertEquals(projectDestination(publicId), nav.section)

        // Swapping to another member from the project sessions sheet keeps the drawer destination at root.
        val swapped = nav.replaceTop(OrbitRoute(Destination.SESSION, "m1", "w1", origin = Origin.LIST))
        assertFalse(swapped.canGoBack)
        assertEquals("m1", swapped.current.id)

        // Without a coordinator in memory, falls back to the project's sessions page with Origin.DRAWER.
        val noCoordinator = data.copy(sessions = mapOf("open" to listOf(member)))
        assertEquals(OrbitRoute(Destination.PROJECT_SESSIONS, publicId, "w2", origin = Origin.DRAWER),
            projectDrawerRoot(publicId, noCoordinator, "w2"))
    }

    /** A05-3: a session completed or moved to Trash from its own page leaves the stack, in either spelling of its id
     * (iOS `NavState.removeConsole`); a stack it is not on stays as it is. */
    @Test fun aSessionLeavingItsPageLeavesTheStack() {
        val root = OrbitRoute(Destination.WORKSPACE, "w1")
        val nav = OrbitNavigation().bindAccount("server|user").select("w1", root)
            .push(OrbitRoute(Destination.SESSION, uuid)).push(OrbitRoute(Destination.TASK, uuid)).push(OrbitRoute(Destination.SESSION, publicId, origin = Origin.LINK))
        assertEquals(listOf(root, OrbitRoute(Destination.TASK, uuid)), nav.dropSession(publicId).frames)
        val other = OrbitNavigation().bindAccount("server|user").select("w1", root)
        assertEquals(other, other.dropSession(publicId))
    }

    /** iOS `openCreatedAgentSession`: the session a draft created takes the draft's place, so Back returns to the list it was opened from. */
    @Test fun aCreatedSessionReplacesItsDraftSoBackSkipsIt() {
        val root = OrbitRoute(Destination.WORKSPACE, "w1")
        val draft = OrbitRoute(Destination.DRAFT, workspaceId = "w1")
        val session = OrbitRoute(Destination.SESSION, uuid, workspaceId = "w1")
        val nav = OrbitNavigation().bindAccount("server|user").select("w1", root).push(draft).replaceTop(session)
        assertEquals(listOf(root, session), nav.frames)
        assertEquals(listOf(root), nav.back().frames)
    }

    /** Copy Link's address names the session by its public id, as the deployment's own routes do (OrbitKit `PublicID.toPublic`). */
    @Test fun aSessionsPublicIdIsItsUuidInBase62() {
        assertEquals(publicId, ObjectId.toPublic(uuid))
        assertEquals(publicId, ObjectId.toPublic(publicId))
    }

    /** Answers are remembered per spelling: asked again, each is the same, an id with no canonical form included. */
    @Test fun anIdsCanonicalFormIsTheSameAskedAgain() {
        repeat(2) {
            assertEquals(uuid, ObjectId.canonical(publicId))
            assertEquals(uuid, ObjectId.canonical(uuid.uppercase()))
            assertNull(ObjectId.canonical("not-an-id"))
            assertNull(ObjectId.canonical(""))
            assertTrue(ObjectId.same(publicId, uuid))
            assertTrue(ObjectId.same(uuid.uppercase(), publicId))
            assertFalse(ObjectId.same("not-an-id", "not-an-id!"))
            assertFalse(ObjectId.same(publicId, null))
            assertTrue(ObjectId.same(null, null))
        }
    }

    @Test fun accountAndInstanceChangesDiscardEveryOldPathAndPendingObject() {
        val nav = OrbitNavigation().bindAccount("server1|user1").push(OrbitRoute(Destination.TASK, uuid))
        listOf(null, "server2|user1", "server1|user2").forEach { scope ->
            val reset = nav.bindAccount(scope)
            assertFalse(reset.canGoBack)
            assertEquals(Destination.WORKSPACES, reset.current.destination)
            assertNull(reset.pending)
        }
    }

    @Test fun aLinkToATaskListOpensTheTasks() {
        listOf("orbit-list:$publicId", "orbit://list/$publicId", "https://orbitd.io/lists/$publicId", "https://orbitd.io/lists/none").forEach {
            assertEquals(it, OrbitRoute(Destination.TASKS, origin = Origin.LINK), OrbitLinks.parse(it, "https://orbitd.io"))
        }
    }

    @Test fun rejectsForeignInstancePrivilegedPathsMalformedIdsAndUnsupportedIosSchemes() {
        listOf("https://other.test/tasks/$publicId", "https://orbitd.io:444/tasks/$publicId",
            "https://orbitd.io/api/sessions/$publicId", "https://orbitd.io/s/$publicId",
            "orbit://projects/$publicId", "orbit://session/../x",
            "orbit-task:invalid!", "orbit://watch/zzzzzzzzzzzzzzzzzzzzzz").forEach {
            assertNull(it, OrbitLinks.parse(it, "https://orbitd.io"))
        }
        assertEquals(uuid, OrbitLinks.parse("https://orbitd.io:443/tasks/$publicId", "https://orbitd.io")!!.id)
        assertEquals(uuid, OrbitLinks.parse("https://orbitd.io/install1/tasks/$publicId", "https://orbitd.io/install1")!!.id)
        assertNull(OrbitLinks.parse("https://orbitd.io/tasks/$publicId", "https://orbitd.io/install1"))
        assertNull(OrbitLinks.parse("orbit://session/$publicId?at=bad!", null)!!.recordId)
    }

    /** DL-1 (A05h): a bare `orbit://` opens the workspaces home, as iOS's DeepLink does (`case "active", ""`), and each variant
     * goes where iOS sends it. The two lists are what OrbitKit's own DeepLink.parse answered for these links over Foundation's
     * URL(string:) (swift-foundation, Swift 6.1.3): a blank inside the host is no URL there, so nothing opens; one after it is
     * percent-encoded and never read. Text that is no `orbit:` link stays no link, and the object links keep their pages. */
    /** The link `orbit register` prints opens Machines & models with that machine's approval over it — this server's link only. */
    @Test fun anEnrollLinkOpensMachinesAndModelsOnItsCode() {
        val expected = OrbitRoute(Destination.RUNNER, recordId = "${ENROLL_RECORD}MY5C2-F8HSW", origin = Origin.LINK)
        listOf("https://orbitd.io/enroll?code=MY5C2-F8HSW", "https://orbitd.io/enroll/?code=my5c2f8hsw",
            "https://orbitd.io:443/enroll?x=1&code=MY5C2-F8HSW#top").forEach { assertEquals(it, expected, OrbitLinks.parse(it, "https://orbitd.io")) }
        listOf("https://example.com/enroll?code=MY5C2-F8HSW", "https://orbitd.io:8443/enroll?code=MY5C2-F8HSW",
            "https://orbitd.io/enroll?code=MY5C2", "https://orbitd.io/enroll", "https://orbitd.io/x/enroll?code=MY5C2-F8HSW").forEach {
            assertNull(it, OrbitLinks.parse(it, "https://orbitd.io"))
        }
    }

    @Test fun aBareOrbitLinkAndEachOfItsVariantsGoWhereIosDeepLinkSendsThem() {
        val home = OrbitRoute(Destination.WORKSPACES, origin = Origin.EXTERNAL)
        listOf("orbit://", "orbit:///", "ORBIT://", "Orbit://", "ORBIT:///", "orbit:/// ", "orbit:///\n", "orbit://?x=1", "orbit://#top",
            "orbit:", "orbit:/", "orbit: ", "orbit:active", "orbit://active", "orbit://ACTIVE", "ORBIT://Active/", "orbit://active/x",
            "orbit://active/ ", "orbit:///x", "orbit:///session/$publicId", "orbit://u@active", "orbit://u:p@active:5/", "orbit://%61ctive",
            "orbit://@", "orbit://:5").forEach { assertEquals(it, home, OrbitLinks.parse(it, "https://orbitd.io", Origin.EXTERNAL)) }
        listOf("orbit:// ", "orbit://\n", "orbit://\t", "orbit://\r\n", " orbit://", "orbit://　", "orbit:// ", "orbit://%20",
            "orbit://active ", "orbit://active%20", "orbit://a_b", "orbit://a+b", "orbit://%zz", "orbit://[::1]", "orbit://é",
            "orbit://auth/google", "active", "orbit", "//", "://", "orbit//", "", "home").forEach {
            assertNull(it, OrbitLinks.parse(it, "https://orbitd.io", Origin.EXTERNAL))
        }
        assertEquals(OrbitRoute(Destination.SESSION, uuid, origin = Origin.EXTERNAL), OrbitLinks.parse("ORBIT://SESSION/$publicId", origin = Origin.EXTERNAL))
        assertEquals(OrbitRoute(Destination.TASK, uuid, origin = Origin.LINK), OrbitLinks.parse("orbit://task/$publicId"))
        assertEquals(OrbitRoute(Destination.WORKSPACES, origin = Origin.LINK), OrbitLinks.parse("orbit://"))

        // It only opens the app (iOS `route(to: .active)`): a workspace's stack stays as it is, with what is open over it.
        val workspace = OrbitRoute(Destination.WORKSPACE, "w1", "w1")
        val session = OrbitRoute(Destination.SESSION, uuid, "w1")
        val inWorkspace = OrbitNavigation().bindAccount("server|user").land("w1", workspace).push(session)
        assertEquals(inWorkspace, inWorkspace.receive(OrbitLinks.parse("orbit://", origin = Origin.EXTERNAL)!!))
        // From anywhere else it goes home, to be landed like a launch; it is not a page Back could return to.
        val inTasks = OrbitNavigation().bindAccount("server|user").land("Tasks", OrbitRoute(Destination.TASKS))
        val homeward = inTasks.receive(OrbitLinks.parse("orbit://", origin = Origin.EXTERNAL)!!)
        assertEquals(listOf(home), homeward.frames)
        // Before sign-in it waits, and signing in lands on the home.
        val cold = OrbitNavigation().receive(OrbitLinks.parse("ORBIT://", origin = Origin.EXTERNAL)!!)
        assertEquals(home, cold.pending)
        val signedIn = cold.bindAccount("server|user")
        assertEquals(listOf(OrbitRoute(Destination.WORKSPACES)), signedIn.frames)
        assertNull(signedIn.pending)
    }

    /** iOS `LoadFailureLogic.defaultLanding`: the launch default gives way to the workspace used last, else the first in the drawer's order;
     * either spelling of an id is the one it remembered, and the landing spells it as the list does. */
    @Test fun theLaunchLandsOnTheWorkspaceUsedLastElseTheFirst() {
        val home = OrbitNavigation().bindAccount("server|user")
        val alpha = OrbitRoute(Destination.WORKSPACE, "w1", "w1")
        val listed = listOf("w1", uuid)
        assertEquals(listOf(alpha), home.landHome(listed, null).frames)
        assertEquals("w1", home.landHome(listed, null).section)
        assertEquals(listOf(alpha), home.landHome(listed, "deleted").frames)
        assertEquals(listOf(OrbitRoute(Destination.WORKSPACE, uuid, uuid)), home.landHome(listed, publicId).frames)
        assertEquals(uuid, home.landHome(listed, publicId).section)
        // Back from it leaves the app: the launch default is gone, not under it.
        assertFalse(home.landHome(listed, null).canGoBack)
        // With nothing to pick from it stays: an account with no workspace lands elsewhere.
        assertEquals(home, home.landHome(emptyList(), "w1"))
    }

    /** What has been opened over the launch default keeps its place, and Back from it reaches the list — its own workspace's, if it has one.
     * A place someone went to isn't taken from them, and a link waiting for the directory is the directory's to land. */
    @Test fun aLandingKeepsWhatIsOpenOverItAndLeavesAChosenPlace() {
        val home = OrbitNavigation().bindAccount("server|user")
        val listed = listOf("w1", "w2")
        val session = OrbitRoute(Destination.SESSION, uuid, origin = Origin.EXTERNAL)
        val linked = home.receive(session)
        val landed = linked.landHome(listed, "w1", opened = "w2")
        assertEquals(session, landed.current)
        assertEquals(OrbitRoute(Destination.WORKSPACE, "w2", "w2"), landed.back().current)
        assertEquals("w2", landed.section)
        assertEquals(session, linked.landHome(listed, "w1").current)
        assertEquals(OrbitRoute(Destination.WORKSPACE, "w1", "w1"), linked.landHome(listed, "w1").back().current)

        val tasks = home.land("Tasks", OrbitRoute(Destination.TASKS))
        assertSame(tasks, tasks.landHome(listed, "w1"))
        val beta = home.land("w2", OrbitRoute(Destination.WORKSPACE, "w2", "w2"))
        assertSame(beta, beta.landHome(listed, "w1"))
        val waiting = home.receive(OrbitRoute(Destination.PROJECT_SESSIONS, uuid, origin = Origin.EXTERNAL))
        assertSame(waiting, waiting.landHome(listed, "w1"))
    }

    /** iOS `provisionalLandingAgentID`: a landing made from the saved list is decided again by the first read from the server, so a
     * workspace deleted since isn't kept, unless something has been opened over it: then it is a place someone chose to be. */
    @Test fun aLandingFromTheSavedListIsDecidedAgainUntilSomethingIsOpenedOverIt() {
        val saved = OrbitNavigation().bindAccount("server|user").landHome(listOf("gone", "w1"), "gone")
        assertEquals("gone", saved.section)
        val decided = saved.landHome(listOf("w1"), "gone", provisional = "gone")
        assertEquals(listOf(OrbitRoute(Destination.WORKSPACE, "w1", "w1")), decided.frames)
        assertEquals("w1", decided.section)
        // Still there: the same landing, nothing moved.
        assertSame(saved, saved.landHome(listOf("gone", "w1"), "gone", provisional = "gone"))
        // Opened over, or left for another: it stays.
        val opened = saved.push(OrbitRoute(Destination.SESSION, uuid, "gone"))
        assertSame(opened, opened.landHome(listOf("w1"), "gone", provisional = "gone"))
        val other = saved.select("w2", OrbitRoute(Destination.WORKSPACE, "w2", "w2"))
        assertSame(other, other.landHome(listOf("w1", "w2"), "gone", provisional = "gone"))
    }

    @Test fun objectLinksConsumeExistingCrossPlatformGoldenTargets() {
        val fixture = File("../../shared/src/orbit-link.fixture.json").takeIf { it.exists() }
            ?: File("../src/shared/src/orbit-link.fixture.json")
        val root = Wire.json.parseToJsonElement(fixture.readText()).jsonObject
        var checked = 0
        root.getValue("cases").jsonArray.forEach { c ->
            val row = c.jsonObject
            val host = row["host"]?.jsonPrimitive?.content ?: root.getValue("host").jsonPrimitive.content
            row.getValue("blocks").jsonArray.forEach { block ->
                val card = block.jsonObject["card"] as? JsonObject ?: return@forEach
                val raw = (card["url"] ?: card["ref"])!!.jsonPrimitive.content
                val result = OrbitLinks.parse(raw, if (host.contains("://")) host else "https://$host")
                assertNotNull(raw, result)
                // Task lists are gone: a link to one opens Tasks, which names no object.
                if (card.getValue("kind").jsonPrimitive.content == "list") assertEquals(raw, Destination.TASKS to null, result!!.let { it.destination to it.id })
                else assertEquals(raw, card.getValue("id").jsonPrimitive.content, result!!.id)
                checked++
            }
        }
        assertEquals("Every golden card target must be consumed", root.getValue("cases").jsonArray.sumOf { c -> c.jsonObject.getValue("blocks").jsonArray.count { it.jsonObject.containsKey("card") } }, checked)
        assertTrue(checked > 0)
    }
}
