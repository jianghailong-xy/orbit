package io.orbitd.android.directory

import io.orbitd.android.directory.SessionLine.Tone
import io.orbitd.android.directory.SessionProjectRow.Indicator
import io.orbitd.android.directory.SessionProjectRow.Target
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.watch.WatchFixture
import io.orbitd.android.watch.WatchSessionSummary
import io.orbitd.android.watch.watchKey
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** OrbitKit's `SessionProjectGroupingTests`, `SessionProjectLandingLineTests`, `SessionProjectCopyTests` and
 * `SessionProjectMembersTests`, case for case (A05-6, A05-7). Folder rows are Android's own; what they count is [SessionProjectListing.assigned]. */
class SessionProjectsTest {
    private var now = Instant.parse("2026-10-04T10:00:00Z")
    private fun ago(minutes: Double): String = DateTimeFormatter.ISO_INSTANT.format(now.minusMillis((minutes * 60_000).toLong()))
    private fun ago(minutes: Int) = ago(minutes.toDouble())

    private fun session(id: String, role: String? = "TASK", projectId: String = "p1", projectStatus: String = "OPEN", title: String? = null,
        folder: String? = null, state: String = "AWAITING_INPUT", approvals: Int = 0, waitingKind: String? = null, since: List<String> = emptyList(),
        bg: Int = 0, jobs: Int = 0, subagents: Int = 0, pinnedAt: String? = null, lastTurnAt: String? = "2026-10-04T09:40:00Z",
        createdAt: String? = "2026-10-04T09:00:00Z", reply: String? = "Last reply", userText: String? = null, tool: String? = null,
        review: JsonObject? = null, workspace: String = "w1", lifecycle: String? = null) =
        DirectorySession(id, title ?: id, status = "AWAITING_INPUT", runState = state, lifecycleState = lifecycle, agentId = workspace,
            pendingApprovals = approvals, waitingKind = waitingKind,
            ownerItems = JsonArray(since.mapIndexed { index, at -> buildJsonObject { put("itemId", "$id-$index"); put("kind", "COORDINATOR_QUESTION"); put("title", "Question"); put("since", at) } }),
            lastAssistantText = reply, lastToolUse = tool, lastUserText = userText, runningBgCount = bg, runningBgJobCount = jobs,
            runningSubagentCount = subagents, pinnedAt = pinnedAt, createdAt = createdAt, lastTurnAt = lastTurnAt, listedAt = lastTurnAt, folderId = folder,
            confirmationUnderReview = review, projectMembership = role?.let { SessionProjectMembership(projectId, "Project one", projectStatus, it) })

    private fun coordinator(folder: String? = null, approvals: Int = 0, pinnedAt: String? = null, lastTurnAt: String? = "2026-10-04T09:40:00Z") =
        session("coordinator", role = "COORDINATOR", folder = folder, approvals = approvals, pinnedAt = pinnedAt, lastTurnAt = lastTurnAt)

    private fun folder(id: String, name: String) = Folder(id, "w1", name)
    private fun held(kind: String, since: String) = buildJsonObject { put("count", 1); put("leadKind", kind); put("oldestWaitingSince", since) }

    private fun project(held: JsonObject? = null, integration: JsonObject? = null, title: String = "Project summary",
        counts: Triple<Int, Int, Int> = Triple(3, 1, 8)) = buildJsonObject {
        put("id", "p1"); put("title", title); put("status", "OPEN"); putJsonObject("buckets") { put("running", 2) }
        put("lastActivityAt", ago(1)); putJsonObject("attention") { held?.let { put("coordinatorItems", it) } }
        integration?.let { put("integration", it) }
        putJsonObject("taskCounts") { put("done", counts.first); put("failed", counts.second); put("total", counts.third) }
    }

    private fun listing(sessions: List<DirectorySession>, view: SessionView = SessionView.OPEN, byTag: Boolean = false, searching: Boolean = false,
        folderId: String? = null, offline: Boolean = false, projects: List<JsonObject>? = null, folders: List<Folder> = emptyList(),
        workspace: String? = null, coordinators: List<DirectorySession> = emptyList(), content: List<DirectorySession>? = null,
        watching: Map<String, WatchSessionSummary> = emptyMap(), line: ((DirectorySession) -> SessionLine)? = null) =
        SessionProjectGrouping.listing(sessions, folders, projects ?: listOf(project()), view, byTag, searching, folderId, offline, now,
            coordinators, content, watching, workspaceId = workspace, line = line)
    private fun make(s: DirectorySession, watching: WatchSessionSummary? = null) = SessionLine.make(s, true, watching, now = now)
    private fun counted(listing: SessionProjectListing, folder: String) = listing.assigned.filter { it.folderId == folder }

    /** §2.9 LS6: a LANDING row is platform work, never a project row's member — it adds nothing to the row's count, needs-you,
     * running or background jobs, and it is no row of its own (the page's Landings row counts it, and its project's Landings window
     * lists it). */
    @Test fun landingRowsAreNeverAProjectRowsMembers() {
        val landing = session("land", role = "LANDING", state = "RUNNING", approvals = 1, jobs = 1).copy(
            sessionKind = "LANDING", landing = SessionLandingSummary("TASK", "AWAITING_DECISION", null, null))
        val base = listing(listOf(coordinator(), session("worker")))
        val withLanding = listing(listOf(coordinator(), session("worker"), landing))
        val (a, b) = base.projects.single() to withLanding.projects.single()
        assertEquals(a.sessionCount, b.sessionCount); assertEquals(a.needsYou, b.needsYou)
        assertEquals(a.runningCount, b.runningCount)
        assertTrue(b.members.none { it.isLanding })
        assertTrue(withLanding.sessions.none { it.isLanding })
        assertEquals(listOf("p1"), withLanding.entries.map { it.id })
        // And the page's own reads split them the same way: members never take one, landings take only it.
        assertEquals(listOf("coordinator", "worker"), SessionProjectMembers.members("p1", listOf(coordinator(), session("worker"), landing)).map { it.id })
        assertEquals(listOf("land"), SessionProjectMembers.landings("p1", listOf(coordinator(), session("worker"), landing)).map { it.id })
    }

    @Test fun allMembershipRolesMergeInOpenAndCompleted() {
        val members = listOf(coordinator()) + listOf("TASK", "CONTEXT", "JUDGMENT", "CHILD").map { session(it, role = it) }
        for (view in listOf(SessionView.OPEN, SessionView.COMPLETED)) {
            val out = listing(members + session("ordinary", role = null), view = view)
            assertEquals(1, out.projects.size)
            assertEquals(members, out.projects.first().members)
            assertEquals("Project summary", out.projects.first().title)
            assertEquals(listOf("ordinary"), out.sessions.map { it.id })
            assertEquals(listOf("ordinary", "p1"), out.entries.map { it.id })
        }
    }

    @Test fun trashTagsAndSearchKeepFiledMembersFlat() {
        val sessions = listOf(coordinator(folder = "f1"), session("worker"), session("ordinary", role = null))
        for ((view, byTag, searching) in listOf(Triple(SessionView.TRASH, false, false), Triple(SessionView.OPEN, true, false),
            Triple(SessionView.COMPLETED, true, false), Triple(SessionView.OPEN, false, true))) {
            val out = listing(sessions, view = view, byTag = byTag, searching = searching, folders = listOf(folder("f1", "Filed")))
            assertEquals(sessions, out.sessions)
            assertTrue(out.projects.isEmpty())
            assertEquals(sessions, out.assigned)
            assertEquals(sessions.map { SessionProjectEntry.Session(it) }, out.entries)
        }
        assertTrue(SessionProjectGrouping.listShowsProjects(SessionView.OPEN, byTag = false))
        assertTrue(SessionProjectGrouping.listShowsProjects(SessionView.COMPLETED, byTag = false))
    }

    /** An older server's coordinator relation (`projectId` alone) is not a membership: the list stays flat. */
    @Test fun legacyProjectRelationDoesNotInventMembership() {
        val legacy = io.orbitd.android.core.protocol.Wire.json.decodeFromString(DirectorySession.serializer(),
            """{"id":"legacy","status":"AWAITING_INPUT","projectId":"p1","projectTitle":"Project one"}""")
        val out = listing(listOf(legacy, session("ordinary", role = null)))
        assertTrue(out.projects.isEmpty())
        assertEquals(listOf("legacy", "ordinary"), out.sessions.map { it.id })
    }

    @Test fun ordinaryOnlyListingPreservesInputOrderIncludingFolderPages() {
        val sessions = listOf(session("older", role = null, folder = "f1", lastTurnAt = ago(60)), session("newer", role = null, folder = "f1", lastTurnAt = ago(1)),
            session("pinned", role = null, folder = "f1", pinnedAt = ago(30)))
        assertEquals(sessions.map { SessionProjectEntry.Session(it) }, listing(sessions).entries)
        assertEquals(sessions.map { SessionProjectEntry.Session(it) }, listing(sessions, folderId = "f1", folders = listOf(folder("f1", "Filed"))).entries)
    }

    @Test fun doneProjectMissingFromSidebarUsesMembershipWithoutProgress() {
        val row = listing(listOf(session("done", projectStatus = "DONE")), view = SessionView.COMPLETED, projects = emptyList()).projects.first()
        assertEquals("DONE", row.status)
        assertEquals("Project one", row.title)
        assertNull(row.taskCounts)
        assertEquals(SessionLine("No coordinator", Tone.PREVIEW), row.line)
        assertEquals(Target.Project("p1"), row.target)
    }

    @Test fun onlyCoordinatorPinsAndLatestLocalActivityOrdersRows() {
        val out = listing(listOf(coordinator(lastTurnAt = ago(10_000)), session("worker", pinnedAt = ago(30), lastTurnAt = ago(1)),
            session("ordinary", role = null, lastTurnAt = ago(5))))
        assertNull(out.projects.first().pinnedAt)
        assertEquals(ago(1), out.projects.first().lastTurnAt)
        assertEquals(listOf("p1", "ordinary"), out.entries.map { it.id })
        val pinned = listing(listOf(coordinator(pinnedAt = ago(40), lastTurnAt = ago(10_000)), session("worker", lastTurnAt = ago(10_000)),
            session("ordinary", role = null, lastTurnAt = ago(1))))
        assertEquals(listOf("p1", "ordinary"), pinned.entries.map { it.id })
        assertEquals(ago(40), pinned.entries.first().pinnedAt)
        val completed = listing(listOf(coordinator(pinnedAt = ago(40), lastTurnAt = ago(10_000)), session("ordinary", role = null, lastTurnAt = ago(1))),
            view = SessionView.COMPLETED)
        assertEquals(listOf("ordinary", "p1"), completed.entries.map { it.id })
    }

    @Test fun newMemberUsesCreatedAtIgnoringGlobalProjectActivity() {
        assertEquals(ago(2), listing(listOf(coordinator(), session("new", lastTurnAt = null, createdAt = ago(2)))).projects.first().lastTurnAt)
    }

    @Test fun coordinatorFolderOwnsAllMemberCountsAndActivityWithoutMutatingInputs() {
        val folders = listOf(folder("f1", "Release"), folder("f2", "Tasks"), folder("empty", "Empty"))
        val sessions = listOf(coordinator(folder = "f1"), session("worker", folder = "f2", state = "RUNNING"), session("waiting", approvals = 1),
            session("ordinary", role = null))
        val snapshot = sessions.toList()
        val out = listing(sessions, folders = folders)
        assertTrue(out.projects.isEmpty())
        assertEquals(listOf("ordinary"), out.sessions.map { it.id })
        assertEquals(listOf(3, 0, 0), listOf("f1", "f2", "empty").map { counted(out, it).size })
        assertEquals(listOf("coordinator", "worker", "waiting"), counted(out, "f1").map { it.id })
        val inside = listing(sessions, folderId = "f1", folders = folders)
        assertTrue(inside.sessions.isEmpty())
        assertEquals(sessions.dropLast(1), inside.projects.first().members)
        assertEquals(Indicator.NEEDS_YOU, inside.projects.first().indicator)
        assertTrue(listing(sessions, folderId = "f2", folders = folders).entries.isEmpty())
        assertEquals(snapshot, sessions)
        assertTrue(counted(listing(listOf(coordinator(folder = "f1"), session("worker", state = "RUNNING")), folders = folders), "f1").any { it.isRunning() })
    }

    @Test fun completedCountsOnlyWhereTheCoordinatorIsAndADeletedFolderKeepsTheProjectVisible() {
        val out = listing(listOf(coordinator(folder = "gone"), session("worker", folder = "f1")), view = SessionView.COMPLETED, folders = listOf(folder("f1", "Old task folder")))
        assertTrue(counted(out, "f1").isEmpty())
        assertEquals(1, out.projects.size)
        val filed = listing(listOf(coordinator(folder = "f1"), session("worker", folder = "f2")), view = SessionView.COMPLETED,
            folders = listOf(folder("f1", "Release"), folder("f2", "Tasks")))
        assertEquals(2, counted(filed, "f1").size)
        assertTrue(counted(filed, "f2").isEmpty())
    }

    @Test fun supplementalCoordinatorAffectsWordingAndPlacementOnly() {
        val coord = session("coordinator", role = "COORDINATOR", state = "RUNNING", pinnedAt = ago(5), lastTurnAt = ago(1), tool = "Bash")
        val worker = session("completed", lastTurnAt = ago(60))
        val row = listing(listOf(worker), view = SessionView.COMPLETED, coordinators = listOf(coord)).projects.first()
        assertEquals(coord, row.coordinator)
        assertEquals(ago(60), row.lastTurnAt)
        assertEquals(listOf(worker), row.members)
        assertEquals(1, row.sessionCount)
        assertNull(row.indicator)
        assertEquals(make(coord), row.line)
        assertEquals(Target.Session(coord.id), row.target)
        val filed = listing(listOf(worker), folders = listOf(folder("f1", "Release")), coordinators = listOf(coord.copy(folderId = "f1")))
        assertTrue(filed.projects.isEmpty())
        assertEquals(1, counted(filed, "f1").size)
        assertFalse(counted(filed, "f1").any { it.isRunning() })
    }

    @Test fun coordinatorWaitingWordsOutrankOlderWaitingMembers() {
        for (text in listOf("Approve merge to main", "Question from coordinator", "Escalated to you", "Paused", "Ready to start")) {
            val row = listing(listOf(coordinator(approvals = 1), session("older", approvals = 1, since = listOf(ago(90)))),
                line = { SessionLine(if (it.id == "coordinator") text else "Waiting", Tone.APPROVAL) }).projects.first()
            assertEquals(SessionLine(text, Tone.APPROVAL), row.line)
            assertEquals(Target.Session("coordinator"), row.target)
            assertEquals(Indicator.NEEDS_YOU, row.indicator)
        }
    }

    @Test fun longestWaitUsesOwnerItemSinceInsteadOfRecentActivity() {
        val old = session("old", title = "Quota retry", approvals = 1, waitingKind = "OWNER_CONFIRMATION", since = listOf(ago(10), "invalid", ago(90)), lastTurnAt = ago(1))
        val recent = session("recent", approvals = 1, since = listOf(ago(5)), lastTurnAt = ago(80))
        val row = listing(listOf(coordinator(), recent, old)).projects.first()
        assertEquals(SessionLine("Waiting for your confirmation · Quota retry", Tone.APPROVAL), row.line)
        assertEquals(Target.Session("old"), row.target)
    }

    @Test fun remoteWaitSuppliesContentWhileIndicatorAndTimeStayLocal() {
        val coord = coordinator()
        val local = session("local", state = "RUNNING", lastTurnAt = ago(20))
        val remote = session("remote", title = "Remote retry", approvals = 1, waitingKind = "OWNER_CONFIRMATION", since = listOf(ago(90)), lastTurnAt = ago(1))
        val unrelated = session("unrelated", projectId = "p2", approvals = 1, since = listOf(ago(120)))
        val content = listOf(coord, local, remote, unrelated)
        val row = listing(listOf(coord, local), content = content).projects.first()
        assertEquals(SessionLine("Waiting for your confirmation · Remote retry", Tone.APPROVAL), row.line)
        assertEquals(Target.Session("remote"), row.target)
        assertEquals(listOf(coord, local), row.members)
        assertEquals(3, row.sessionCount)
        assertEquals(Indicator.RUNNING, row.indicator)
        assertFalse(row.needsYou)
        assertEquals(ago(20), row.lastTurnAt)
        assertNull(listing(listOf(coord, session("local", lastTurnAt = ago(20))), content = content).projects.first().indicator)
        val both = listing(listOf(coord, session("local", approvals = 1, since = listOf(ago(5)))), content = content).projects.first()
        assertEquals(Target.Session("remote"), both.target)
        assertEquals(Indicator.NEEDS_YOU, both.indicator)
        assertEquals(2, listing(listOf(coord, local)).projects.first().sessionCount)
    }

    @Test fun legacyWaitUsesActivityAndInvalidInstantsSortLastWithIdTieBreak() {
        val row = listing(listOf(coordinator(), session("unknown", approvals = 1, lastTurnAt = "invalid", createdAt = null),
            session("z-known", approvals = 1, lastTurnAt = ago(30)), session("a-known", approvals = 1, lastTurnAt = ago(30)))).projects.first()
        assertEquals(Target.Session("a-known"), row.target)
    }

    @Test fun equalWaitUsesWebLocaleOrderingForMixedCasePublicIds() {
        val row = listing(listOf(coordinator(), session("Z", approvals = 1, since = listOf(ago(30))), session("a", approvals = 1, since = listOf(ago(30))))).projects.first()
        assertEquals(Target.Session("a"), row.target)
    }

    @Test fun everyCoordinatorExceptionUsesProjectWordsAndAge() {
        for ((kind, text) in listOf("INTEGRATION_CONFLICT" to "Resolving a merge conflict", "INTEGRATION_CHECK_FAILED" to "Checks failed",
            "INTEGRATION_ERROR" to "Handling an integration error", "TASK_FAILED" to "Handling a failed task", "DELIVERY_REVIEW" to "Reviewing a delivery",
            // §10.7: work not seen on its line goes to the coordinator first, in the words R29-10 settled.
            "LANDING_UNOBSERVED" to "Handling work not on the line yet")) {
            val row = listing(listOf(coordinator()), projects = listOf(project(held(kind, ago(18))))).projects.first()
            assertEquals(SessionLine("$text · 18m", Tone.RUNNING), row.line)
            assertEquals(Target.Session("coordinator"), row.target)
        }
    }

    @Test fun exceptionAgeMatchesWebBoundariesAndOmitsFutureOrInvalid() {
        for ((at, age) in listOf(ago(0.5) to " · <1m", ago(120) to " · 2h", ago(4_320) to " · 3d", ago(-1) to "", "invalid" to "")) {
            assertEquals("Resolving a merge conflict$age",
                listing(listOf(coordinator()), projects = listOf(project(held("INTEGRATION_CONFLICT", at)))).projects.first().line.text)
        }
    }

    @Test fun waitingOutranksCoordinatorException() {
        val row = listing(listOf(coordinator(), session("worker", approvals = 1)), projects = listOf(project(held("TASK_FAILED", ago(18))))).projects.first()
        assertEquals(Target.Session("worker"), row.target)
        assertEquals(Tone.APPROVAL, row.line.tone)
    }

    @Test fun ordinaryCoordinatorLineIsVerbatimAndTargetsCoordinator() {
        for (coord in listOf(session("coordinator", role = "COORDINATOR", state = "RUNNING", tool = "Bash"), session("coordinator", role = "COORDINATOR", userText = "Continue"),
            session("coordinator", role = "COORDINATOR", reply = "Finished the requested change."))) {
            val row = listing(listOf(coord)).projects.first()
            assertEquals(make(coord), row.line)
            assertEquals(Target.Session("coordinator"), row.target)
        }
    }

    @Test fun noCoordinatorTargetsProjectUnlessMemberWaits() {
        assertEquals(Target.Project("p1"), listing(listOf(session("worker"))).projects.first().target)
        assertEquals(SessionLine("No coordinator", Tone.PREVIEW), listing(listOf(session("worker")), projects = listOf(project(held("TASK_FAILED", ago(18))))).projects.first().line)
        assertEquals(Target.Session("worker"), listing(listOf(session("worker", approvals = 1))).projects.first().target)
    }

    /** Owner 2026-11-14: a row whose line says a member waits on you opens that member; the oldest one, the one the line names. */
    @Test fun aWaitingMembersRowOpensThatMember() {
        val row = listing(listOf(coordinator(), session("younger", approvals = 1, since = listOf(ago(5))),
            session("older", approvals = 1, since = listOf(ago(90))))).projects.first()
        assertEquals(Tone.APPROVAL, row.line.tone)
        assertEquals("older", row.waitingMember)
        // With no coordinator the waiting member still opens, where the row would otherwise open the project's sessions.
        assertEquals("worker", listing(listOf(session("worker", approvals = 1))).projects.first().waitingMember)
    }

    /** Every other row opens the coordinator as before: the coordinator itself waiting, running, landing, a held item, or idle. */
    @Test fun everyOtherRowOpensTheCoordinator() {
        val waiting = listing(listOf(coordinator(approvals = 1), session("worker", approvals = 1, since = listOf(ago(90))))).projects.first()
        assertEquals(Target.Session("coordinator"), waiting.target)
        assertNull("the coordinator waiting", waiting.waitingMember)
        assertNull("a member running", listing(listOf(coordinator(), session("worker", state = "RUNNING", tool = "Bash"))).projects.first().waitingMember)
        assertNull("the coordinator running", listing(listOf(session("coordinator", role = "COORDINATOR", state = "RUNNING", tool = "Bash"),
            session("worker"))).projects.first().waitingMember)
        landingNow()
        val landing = row(listOf(coordinator(), session("worker")), landingProject(queued()))!!
        assertEquals(Tone.QUEUED, landing.line.tone)
        assertNull("landing", landing.waitingMember)
        assertNull("a held item", listing(listOf(coordinator(), session("worker")), projects = listOf(project(held("TASK_FAILED", ago(18))))).projects.first().waitingMember)
        assertNull("idle", listing(listOf(coordinator(), session("worker"))).projects.first().waitingMember)
        assertNull("no coordinator, nobody waiting", listing(listOf(session("worker"))).projects.first().waitingMember)
    }

    @Test fun indicatorUsesSharedReadingsWaitingThenRunningThenJobs() {
        val coord = coordinator()
        val background = session("background", bg = 2, jobs = 1)
        val service = session("service", bg = 1)
        val running = session("running", state = "RUNNING")
        val waiting = session("waiting", approvals = 1)
        assertEquals(Indicator.NEEDS_YOU, listing(listOf(coord, background, running, waiting)).projects.first().indicator)
        assertEquals(Indicator.RUNNING, listing(listOf(coord, background, running)).projects.first().indicator)
        assertTrue(running.isRunning())
        assertEquals(Indicator.RUNNING, listing(listOf(coord, background, service)).projects.first().indicator)
        assertTrue(background.isRunningJob())
        assertNull(listing(listOf(coord, service)).projects.first().indicator)
        assertNull(listing(listOf(coord)).projects.first().indicator)
        assertEquals(Indicator.RUNNING, listing(listOf(coord, session("subagent", subagents = 1))).projects.first().indicator)
    }

    /** `GET /projects/sidebar`'s pause fields (design §4.2 2a/2b): Pause project, the older Automatic switch and the daily limit, and a
     * row without them — an older server, or no sidebar row at all — is not paused. */
    @Test fun sidebarRowsCarryThePauseAndOlderReadsAreNotPaused() {
        fun with(extra: JsonObjectBuilder.() -> Unit) = JsonObject(project() + buildJsonObject(extra))
        val coord = coordinator()
        fun pause(summary: JsonObject?) = listing(listOf(coord), projects = listOfNotNull(summary)).projects.first().pause

        assertEquals(ProjectPause("2026-11-19T10:00:00.000Z", "OWNER"), pause(with {
            put("pausedAt", "2026-11-19T10:00:00.000Z"); put("pausedReason", "OWNER")
            putJsonObject("fuse") { put("paused", false); put("episodeId", JsonNull); put("observed", JsonNull); put("limit", JsonNull) }
        }))
        assertEquals("LEGACY_AUTOMATIC_OFF", pause(with {
            put("pausedAt", "2026-11-19T10:00:00.000Z"); put("pausedReason", "LEGACY_AUTOMATIC_OFF")
        }).pausedReason)
        assertEquals(ProjectPause(fusePaused = true, fuseEpisodeId = "350N4oGD3euQuPJ0VT9TD", fuseObserved = 6, fuseLimit = 6), pause(with {
            put("pausedAt", JsonNull); put("pausedReason", JsonNull)
            putJsonObject("fuse") { put("paused", true); put("episodeId", "350N4oGD3euQuPJ0VT9TD"); put("observed", 6); put("limit", 6) }
        }))
        assertEquals(ProjectPause.NONE, pause(project()))
        assertEquals(ProjectPause.NONE, pause(with { put("fuse", JsonNull) }))
        assertEquals(ProjectPause.NONE, pause(null))
    }

    @Test fun sidebarRunningCountsNeverCreateLocalMotionAndOfflineSuppressesMotionOnly() {
        val coord = coordinator()
        assertEquals(2, listing(listOf(coord)).projects.first().runningCount)
        assertEquals(ProjectTaskCounts(3, 1, 8), listing(listOf(coord)).projects.first().taskCounts)
        assertNull(listing(listOf(coord)).projects.first().indicator)
        val running = session("running", state = "RUNNING")
        val offline = listing(listOf(coord, running, session("background", bg = 1, jobs = 1)), offline = true).projects.first()
        assertFalse(offline.running); assertNull(offline.indicator)
        assertEquals(1, listing(listOf(coord, running), projects = emptyList()).projects.first().runningCount)
        assertEquals(0, listing(listOf(coord, running), offline = true, projects = emptyList()).projects.first().runningCount)
        assertEquals(Indicator.NEEDS_YOU, listing(listOf(coord, running, session("waiting", approvals = 1)), offline = true).projects.first().indicator)
    }

    @Test fun readyToStartIsAmberOnTheRow() {
        val coord = session("coordinator", role = "COORDINATOR", folder = "f1", approvals = 1, waitingKind = "START_REQUEST")
        val inside = listing(listOf(coord), folderId = "f1", folders = listOf(folder("f1", "Filed"))).projects.first()
        assertEquals(Indicator.NEEDS_YOU, inside.indicator)
        assertEquals("Ready to start", inside.line.text)
    }

    @Test fun underReviewIsNeitherWaitingNorRunning() {
        val review = buildJsonObject { put("requestId", "r1"); put("taskId", "t1"); put("reviewerTitle", "Reviewer"); put("since", ago(18)); put("dueAt", ago(-60)) }
        val coord = session("coordinator", role = "COORDINATOR", review = review)
        val row = listing(listOf(coord)).projects.first()
        assertEquals(make(coord), row.line)
        assertEquals(Tone.REVIEW, row.line.tone)
        assertEquals(Target.Session("coordinator"), row.target)
        assertNull(row.indicator)
    }

    @Test fun watchSuppressesBackgroundJobMotionJustLikeTheSessionGlyph() {
        val coord = session("coordinator", role = "COORDINATOR", bg = 1, jobs = 1)
        val watch = WatchSessionSummary(listOf(WatchFixture.watch(observer = coord.id)))
        val watches = mapOf(watchKey(coord.id) to watch)
        assertFalse(coord.isRunningJob(watch))
        val row = listing(listOf(coord), watching = watches).projects.first()
        assertEquals(make(coord, watch), row.line)
        assertEquals(Tone.WATCHING, row.line.tone)
        assertNull(row.indicator)
        assertEquals(Indicator.RUNNING, listing(listOf(coord, session("worker", state = "RUNNING")), watching = watches).projects.first().indicator)
    }

    /** Both spellings of a project id are one project; the row keeps the members' spelling. */
    @Test fun eitherSpellingOfTheProjectIdIsOneProject() {
        val uuid = "0f8fad5b-d9cb-469f-a165-70867728950e"
        val row = listing(listOf(session("coordinator", role = "COORDINATOR", projectId = ObjectId.toPublic(uuid)), session("worker", projectId = uuid)),
            projects = listOf(JsonObject(project() + ("id" to JsonPrimitive(uuid))))).projects.single()
        assertEquals(2, row.members.size)
        assertEquals("Project summary", row.title)
        assertEquals(ObjectId.toPublic(uuid), row.projectId)
    }

    // A project outside its coordinator's workspace (owner 2026-11-07, option A): OrbitKit's SessionProjectGroupingTests, case for case.
    // A project is a row only in the workspace its coordinator runs in; elsewhere its members are that workspace's own rows, each marked
    // with the project (docs/mocks/project-rows-by-workspace). Web: sessionProjects.test.ts › "a project outside its coordinator’s workspace".

    private val mark = SessionProjectMark("p1", "Project summary", "OPEN", ProjectTaskCounts(3, 1, 8), 2)

    /** The coordinator, running in another workspace than the list's own (`w1`). */
    private fun remote(folder: String? = null, lastTurnAt: String? = "2026-10-04T09:40:00Z") =
        session("coordinator", role = "COORDINATOR", workspace = "w2", folder = folder, lastTurnAt = lastTurnAt)

    @Test fun aProjectWhoseCoordinatorRunsElsewhereHasNoRowAndItsMembersHereAreMarked() {
        val sessions = listOf(session("check", lastTurnAt = ago(22)), session("cert", role = null, lastTurnAt = ago(15)),
            session("deploy", lastTurnAt = ago(41)), session("coordinator-2", role = "COORDINATOR", projectId = "p2", lastTurnAt = ago(30)))
        val out = listing(sessions, workspace = "w1", coordinators = listOf(remote()))
        assertEquals("a project whose coordinator runs here keeps its row", listOf("p2"), out.projects.map { it.projectId })
        assertEquals(listOf("cert", "check", "p2", "deploy"), out.entries.map { it.id })
        assertEquals(mapOf("check" to mark, "deploy" to mark), out.marks)
        assertEquals(listOf("check", "cert", "deploy"), out.sessions.map { it.id })
    }

    @Test fun membersAreMarkedWhenNoProjectHasARowHere() {
        val check = session("check"); val cert = session("cert", role = null)
        val out = listing(listOf(check, cert), workspace = "w1", coordinators = listOf(remote()))
        assertTrue(out.projects.isEmpty())
        assertEquals(listOf(SessionProjectEntry.Session(check), SessionProjectEntry.Session(cert)), out.entries)
        assertEquals(mapOf("check" to mark), out.marks)
    }

    @Test fun theRowStaysWhereTheCoordinatorRunsAndWhereTheListNamesNoWorkspace() {
        val home = listing(listOf(coordinator(), session("worker")), workspace = "w1")
        assertEquals(listOf(listOf("coordinator", "worker")), home.projects.map { row -> row.members.map { it.id } })
        assertEquals(listOf("p1"), home.entries.map { it.id })
        assertTrue(home.marks.isEmpty())
        // The coordinator's workspace still words its row from members that run elsewhere.
        val remoteWorker = session("remote-worker", workspace = "w2", title = "Quota retry", approvals = 1, waitingKind = "OWNER_CONFIRMATION",
            since = listOf(ago(30)))
        val named = listing(listOf(coordinator()), workspace = "w1", content = listOf(coordinator(), remoteWorker))
        assertEquals(SessionLine("Waiting for your confirmation · Quota retry", Tone.APPROVAL), named.projects.first().line)
        // No workspace to compare: the project's row, as before.
        val unscoped = listing(listOf(session("worker")), coordinators = listOf(remote()))
        assertEquals("coordinator", unscoped.projects.first().coordinator?.id)
        assertTrue(unscoped.marks.isEmpty())
    }

    /** The workspace the coordinator runs in is grouped exactly as before: the same rows, folder counts and entries as a list that names
     * no workspace. */
    @Test fun theCoordinatorsOwnWorkspaceIsUnchanged() {
        val folders = listOf(folder("f1", "Release"), folder("f2", "Tasks"))
        val sessions = listOf(coordinator(folder = "f1"), session("worker", folder = "f2", state = "RUNNING"), session("waiting", approvals = 1),
            session("ordinary", role = null))
        for (view in listOf(SessionView.OPEN, SessionView.COMPLETED)) for (folderId in listOf(null, "f1", "f2")) {
            assertEquals(listing(sessions, view = view, folderId = folderId, folders = folders),
                listing(sessions, view = view, folderId = folderId, folders = folders, workspace = "w1"))
        }
    }

    @Test fun aMemberThereIsFiledByItsOwnFolderInsideAFoldersPageToo() {
        val folders = listOf(folder("f1", "Prod checks"), folder("f2", "Release"))
        val sessions = listOf(session("check", folder = "f1", state = "RUNNING"), session("deploy", approvals = 1), session("ordinary", role = null))
        // The coordinator is filed in a folder of its own workspace, which is no folder here.
        val coordinators = listOf(remote(folder = "g1"))
        val out = listing(sessions, folders = folders, workspace = "w1", coordinators = coordinators)
        // Android draws its folder rows from what the listing assigns them: f1 holds its own running member, and nothing more.
        assertEquals(listOf(1, 0), listOf("f1", "f2").map { counted(out, it).size })
        assertTrue(counted(out, "f1").single().isRunning())
        assertEquals(listOf("deploy", "ordinary"), out.entries.map { it.id })
        assertEquals(mapOf("deploy" to mark), out.marks)
        val inside = listing(sessions, folderId = "f1", folders = folders, workspace = "w1", coordinators = coordinators)
        assertEquals(listOf(SessionProjectEntry.Session(sessions[0])), inside.entries)
        assertEquals(mapOf("check" to mark), inside.marks)
        // Where the coordinator runs, its folder still holds every member, whatever folder each is filed in.
        val home = listing(listOf(coordinator(folder = "f2")) + sessions, folders = folders, workspace = "w1")
        assertEquals(listOf(0, 3), listOf("f1", "f2").map { counted(home, it).size })
        assertEquals(listOf("ordinary"), home.entries.map { it.id })
        assertTrue(home.marks.isEmpty())
    }

    @Test fun aMemberThereIsPinnedByItsOwnPinAndInItsOwnTimeSection() {
        val pinned = session("pinned", pinnedAt = ago(5), lastTurnAt = ago(10_000))
        val out = listing(listOf(pinned, session("older", lastTurnAt = ago(1_440)), session("ordinary", role = null, lastTurnAt = ago(1))),
            workspace = "w1", coordinators = listOf(remote(lastTurnAt = ago(1))))
        val sections = directoryGroups(out.entries.map { it.groupingSession }, SessionView.OPEN, Grouping.RECENCY, now, ZoneOffset.UTC)
        assertEquals(listOf("Pinned", "Today", "Yesterday"), sections.map { it.title })
        assertEquals(listOf(listOf("pinned"), listOf("ordinary"), listOf("older")), sections.map { section -> section.sessions.map { it.id } })
        assertEquals(setOf("pinned", "older"), out.marks.keys)
    }

    @Test fun completedFollowsTheSameRuleDecidedByACoordinatorStillOpen() {
        val t6 = session("t6", lastTurnAt = ago(60))
        val ordinary = session("ordinary", role = null)
        val elsewhere = listing(listOf(t6, ordinary), view = SessionView.COMPLETED, workspace = "w1", coordinators = listOf(remote()))
        assertTrue(elsewhere.projects.isEmpty())
        assertEquals(listOf(SessionProjectEntry.Session(t6), SessionProjectEntry.Session(ordinary)), elsewhere.entries)
        assertEquals(mapOf("t6" to mark), elsewhere.marks)
        val home = listing(listOf(t6), view = SessionView.COMPLETED, workspace = "w1", coordinators = listOf(coordinator()))
        assertEquals("coordinator", home.projects.first().coordinator?.id)
        assertEquals(listOf(t6), home.projects.first().members)
        assertTrue(home.marks.isEmpty())
    }

    @Test fun aProjectWithNoCoordinatorIsARowInEachWorkspaceItHasMembersIn() {
        for (workspace in listOf("w1", "w2")) {
            val out = listing(listOf(session("worker-$workspace", workspace = workspace), session("ordinary", role = null, workspace = workspace)),
                workspace = workspace)
            assertEquals(1, out.projects.size)
            assertNull(out.projects.first().coordinator)
            assertEquals(SessionLine("No coordinator", Tone.PREVIEW), out.projects.first().line)
            assertEquals(Target.Project("p1"), out.projects.first().target)
            assertTrue(out.marks.isEmpty())
        }
    }

    @Test fun aMemberOfAProjectTheSidebarDoesNotListIsMarkedWithItsStatus() {
        val check = session("check", projectStatus = "DONE")
        val out = listing(listOf(check), projects = emptyList(), workspace = "w1",
            coordinators = listOf(session("coordinator", role = "COORDINATOR", projectStatus = "DONE", workspace = "w2")))
        assertEquals(listOf(SessionProjectEntry.Session(check)), out.entries)
        assertEquals(mapOf("check" to SessionProjectMark("p1", "Project one", "DONE", null, 0)), out.marks)
    }

    @Test fun trashTagsAndSearchLeaveMembersThereFlatAndUnmarked() {
        val check = session("check")
        for ((view, byTag, searching) in listOf(Triple(SessionView.TRASH, false, false), Triple(SessionView.OPEN, true, false),
            Triple(SessionView.OPEN, false, true))) {
            val out = listing(listOf(check), view = view, byTag = byTag, searching = searching, workspace = "w1", coordinators = listOf(remote()))
            assertEquals(listOf(SessionProjectEntry.Session(check)), out.entries)
            assertTrue(out.marks.isEmpty())
        }
    }

    /** Where the coordinator runs is read as the list reads a session's workspace (`DirectorySession.workspace`, which DirectoryScreen
     * picks its rows by), the nested workspace included, and in either spelling of its id. A coordinator whose workspace nobody can
     * tell keeps the project's row, as a list that names no workspace does. */
    @Test fun theCoordinatorsWorkspaceIsReadAsTheListReadsIt() {
        val nested = session("coordinator", role = "COORDINATOR").copy(agentId = null, agent = WorkspaceRef("w2", "Develop"))
        assertEquals("w2", nested.workspace)
        assertEquals(mapOf("check" to mark), listing(listOf(session("check")), workspace = "w1", coordinators = listOf(nested)).marks)
        val nowhere = session("coordinator", role = "COORDINATOR").copy(agentId = null)
        val out = listing(listOf(session("check")), workspace = "w1", coordinators = listOf(nowhere))
        assertEquals("coordinator", out.projects.first().coordinator?.id)
        assertTrue(out.marks.isEmpty())
        // The list's own workspace in its other spelling is still this one: the project keeps its row.
        val uuid = "0f8fad5b-d9cb-469f-a165-70867728950e"
        val spelled = listing(listOf(session("check", workspace = ObjectId.toPublic(uuid))), workspace = ObjectId.toPublic(uuid),
            coordinators = listOf(session("coordinator", role = "COORDINATOR", workspace = uuid)))
        assertEquals("coordinator", spelled.projects.single().coordinator?.id)
        assertTrue(spelled.marks.isEmpty())
    }

    // SessionProjectLandingLineTests

    private fun inFlight(state: String, startedAt: String, kind: String, taskTitle: String? = null, phase: String? = null, heartbeatAt: String? = null) =
        buildJsonObject { put("state", state); put("startedAt", startedAt); put("kind", kind); taskTitle?.let { put("taskTitle", it) }
            phase?.let { put("phase", it) }; heartbeatAt?.let { put("heartbeatAt", it) } }
    private fun integration(count: Int, job: JsonObject? = null) = buildJsonObject {
        put("line", "MAIN"); put("ref", "main"); put("activeJobCount", count); job?.let { put("inFlight", it) } }
    private fun queued(count: Int = 1) = integration(count, inFlight("QUEUED", ago(13), "LAND_PROMOTION"))

    /** …and so does the workspace its coordinator runs in. */
    @Test fun aWorkspaceRunsWhileAProjectListedInItIsLanding() {
        fun landing(integration: JsonObject?, workspace: String? = "w1") = SessionProjectGrouping.landingWorkspaces(
            listOf(JsonObject(project(integration = integration) + ("coordinatorWorkspaceId" to JsonPrimitive(workspace)))), now)
        val running = integration(3, inFlight("RUNNING", ago(1), "LANDING_STEP_SHELL", phase = "FETCH", heartbeatAt = ago(0)))
        assertEquals(setOf("w1"), landing(running))
        assertEquals(emptySet<String>(), landing(running, workspace = null))
        assertEquals(emptySet<String>(), landing(queued()))
    }

    /** A landing is no session: the folder its project is filed in runs with it, while the row's landing line says it is at work. */
    @Test fun aFolderRunsWhileAProjectFiledInItIsLanding() {
        val folders = listOf(folder("f1", "Release"), folder("f2", "Tasks"))
        val sessions = listOf(coordinator(folder = "f1"), session("worker", folder = "f2"))
        fun landing(integration: JsonObject?) = listing(sessions, folders = folders, projects = listOf(project(integration = integration))).landingFolders
        assertEquals(setOf("f1"), landing(integration(3, inFlight("RUNNING", ago(1), "LANDING_STEP_SHELL", phase = "FETCH", heartbeatAt = ago(0)))))
        assertEquals(emptySet<String>(), landing(queued()))
        assertEquals(emptySet<String>(), landing(null))
    }
    private fun landingNow() { now = Instant.parse("2026-10-05T11:24:00Z") }
    private fun row(sessions: List<DirectorySession>, summary: JsonObject) = listing(sessions, projects = listOf(summary)).projects.firstOrNull()
    private fun landingProject(integration: JsonObject?, held: JsonObject? = null) = project(held, integration, "Project one", Triple(12, 0, 15))

    @Test fun theLineSaysTheJobItsStateAndItsWaitInMinutes() {
        landingNow()
        assertEquals(SessionLine("Merge to main · queued · 13m", Tone.QUEUED), SessionProjectCopy.landingLine(queued(), now))
        val landing = integration(1, inFlight("RUNNING", ago(4), "LAND_TASK", "P5：接通 Web、macOS 和 iOS", "CHECK", ago(0)))
        assertEquals(SessionLine("Landing · checking · 4m · P5：接通 Web、macOS 和 iOS", Tone.RUNNING), SessionProjectCopy.landingLine(landing, now))
    }

    @Test fun severalJobsAreCountedInsteadOfNamingOneTask() {
        landingNow()
        assertEquals(SessionLine("Landing 2 jobs · rebasing · 4m", Tone.RUNNING),
            SessionProjectCopy.landingLine(integration(2, inFlight("RUNNING", ago(4), "LAND_TASK", "P5", "REBASE", ago(1))), now))
    }

    @Test fun aStalledRunnerGoesQuietAndOlderServersFallBackToTheCount() {
        landingNow()
        val stalled = integration(1, inFlight("RUNNING", ago(30), "CHECK_PROMOTION", phase = "CHECK", heartbeatAt = ago(11)))
        assertEquals(SessionLine("Merge check · no report for 11m · 30m", Tone.QUEUED), SessionProjectCopy.landingLine(stalled, now))
        assertFalse(SessionProjectCopy.landingLine(stalled, now)!!.text.lowercase().contains("timed out"))
        assertEquals(SessionLine("Landing · no report yet · 4m · P5", Tone.QUEUED),
            SessionProjectCopy.landingLine(integration(1, inFlight("RUNNING", ago(4), "LAND_TASK", "P5", "FETCH")), now))
        assertEquals(SessionLine("Landing · 1 job", Tone.QUEUED), SessionProjectCopy.landingLine(integration(1), now))
        assertNull(SessionProjectCopy.landingLine(integration(0), now))
        assertNull(SessionProjectCopy.landingLine(null, now))
    }

    @Test fun aLandingReplacesAnIdleCoordinatorsLineAndKeepsItsTarget() {
        landingNow()
        val out = row(listOf(session("coordinator", role = "COORDINATOR", createdAt = ago(600), lastTurnAt = ago(1))), landingProject(queued()))
        assertEquals(SessionLine("Merge to main · queued · 13m", Tone.QUEUED), out?.line)
        assertEquals(Target.Session("coordinator"), out?.target)
    }

    /** Web: "comes before a held exception, whose age is not this landing’s, unless a merge conflict holds the job". */
    @Test fun aLandingComesBeforeAHeldExceptionUnlessAMergeConflictHoldsTheJob() {
        landingNow()
        val held = held("INTEGRATION_CHECK_FAILED", ago(8 * 1440))
        val candidate = buildJsonObject { put("candidateId", "c1"); put("state", "VERIFYING"); put("upstreamRef", "main"); put("taskCount", 2)
            put("startedAt", ago(38)); putJsonObject("stepProgress") { put("completed", 4); put("total", 5) }; put("quiet", false) }
        val verifying = JsonObject(queued() + ("activeCandidate" to candidate))
        val coordinator = session("coordinator", role = "COORDINATOR")
        val out = row(listOf(coordinator), landingProject(verifying, held))
        assertEquals(SessionLine("Merge check · verifying (4/5) · 38m", Tone.RUNNING), out?.line)
        assertEquals(Target.Session("coordinator"), out?.target)
        assertEquals("Merge check · verifying (4/5) · 38m",
            row(listOf(session("coordinator", role = "COORDINATOR", state = "RUNNING", tool = "Edit")), landingProject(verifying, held))?.line?.text)
        assertEquals("Merge to main · queued · 13m", row(listOf(coordinator), landingProject(queued(), held))?.line?.text)
        val job = JsonObject(inFlight("QUEUED", ago(13), "LAND_TASK", "P5") + ("blockingReason" to buildJsonObject { put("code", "WAITING_MAIN_SYNC") }))
        assertEquals("Checks failed · 8d", row(listOf(coordinator), landingProject(integration(1, job), held))?.line?.text)
        assertEquals("Merge check · verifying (4/5) · 38m",
            row(listOf(coordinator), landingProject(JsonObject(verifying + ("inFlight" to job)), held))?.line?.text)
    }

    @Test fun aLandingYieldsToACoordinatorMidTurnAndAnApprovalAndLeavesAnExceptionAloneOnceNothingLands() {
        landingNow()
        assertEquals("Running Edit…", row(listOf(session("coordinator", role = "COORDINATOR", state = "RUNNING", tool = "Edit")), landingProject(queued()))?.line?.text)
        assertEquals("Checks failed · 12m", row(listOf(session("coordinator", role = "COORDINATOR")), landingProject(integration(0), held("INTEGRATION_CHECK_FAILED", ago(12))))?.line?.text)
        assertEquals(Tone.APPROVAL, row(listOf(session("coordinator", role = "COORDINATOR", approvals = 1)), landingProject(queued()))?.line?.tone)
    }

    @Test fun withoutACoordinatorTheLandingIsSaidAndTheRowOpensTheProject() {
        landingNow()
        val out = row(listOf(session("worker")), landingProject(queued()))
        assertEquals("Merge to main · queued · 13m", out?.line?.text)
        assertEquals(Target.Project("p1"), out?.target)
    }

    @Test fun nothingLandingLeavesTheCoordinatorsLineAlone() {
        landingNow()
        assertEquals("Last reply", row(listOf(session("coordinator", role = "COORDINATOR")), landingProject(integration(0)))?.line?.text)
    }

    // SessionProjectCopyTests

    @Test fun progressAndPageCountsUseTheDesignsWords() {
        assertEquals("Open Session", SessionProjectCopy.openSession)
        assertEquals("0/0", SessionProjectCopy.progress(0, 0))
        assertEquals("Project · 5 sessions", SessionProjectCopy.pageSubtitle(5))
        assertEquals("3/5 done · 2 running", SessionProjectCopy.pageProgress(3, 5, 2))
        assertEquals("Waiting for your confirmation · Retry", SessionProjectCopy.waitingSession("Waiting for your confirmation", "Retry"))
        assertNull(SessionProjectCopy.coordinatorLead("SOMETHING_NEW"))
        assertEquals("Not started · 1 task", SessionProjectCopy.pageNotStarted(1))
        assertEquals("Not started · 5 tasks", SessionProjectCopy.pageNotStarted(5))
        assertEquals("Project branch · 3 at a time", SessionProjectCopy.startSuggestion(buildJsonObject { put("line", "PROJECT_BRANCH"); put("automatic", true); put("maxConcurrentTasks", 3) }))
        assertEquals("Directly into main · 1 at a time", SessionProjectCopy.startSuggestion(buildJsonObject { put("line", "MAIN"); put("automatic", false); put("maxConcurrentTasks", 1) }))
        assertEquals("3 at a time", SessionProjectCopy.startSuggestion(buildJsonObject { put("line", "MAIN"); put("maxConcurrentTasks", 3) }, notGit = true))
    }

    // SessionProjectMembersTests

    private fun member(id: String, project: String? = "p1", role: String = "TASK", workspace: String = "w1", lifecycle: String = "OPEN",
        lastTurnAt: String? = null, title: String? = null) = DirectorySession(id, title ?: id, status = "AWAITING_INPUT", lifecycleState = lifecycle,
        agentId = workspace, createdAt = "2026-10-06T08:00:00Z", lastTurnAt = lastTurnAt,
        projectMembership = project?.let { SessionProjectMembership(it, "Project one", "OPEN", role) })

    @Test fun thePageOpensOnTheMembersTheAppAlreadyHolds() {
        val openList = listOf(member("coordinator", role = "COORDINATOR", lastTurnAt = "2026-10-06T09:00:00Z"),
            member("other-project", project = "p2", lastTurnAt = "2026-10-06T09:59:00Z"), member("loose", project = null, lastTurnAt = "2026-10-06T09:58:00Z"),
            member("worker", workspace = "w2", lastTurnAt = "2026-10-06T09:30:00Z"))
        val workspaceList = listOf(member("done", lifecycle = "COMPLETED", lastTurnAt = "2026-10-06T07:00:00Z"),
            member("trashed", lifecycle = "TRASH", lastTurnAt = "2026-10-06T09:50:00Z"))
        assertEquals(listOf("worker", "coordinator", "done"), SessionProjectMembers.members("p1", openList + workspaceList).map { it.id })
    }

    @Test fun thePageOpensOnAsManySessionsAsItsListRowCounts() {
        val account = listOf(member("coordinator", role = "COORDINATOR", lastTurnAt = "2026-10-06T09:00:00Z"),
            member("worker", workspace = "w2", lastTurnAt = "2026-10-06T09:30:00Z"), member("helper", lastTurnAt = "2026-10-06T09:10:00Z"), member("loose", project = null))
        val shown = account.filter { it.agentId == "w1" }
        val row = SessionProjectGrouping.listing(shown, emptyList(), emptyList(), SessionView.OPEN, false, contentSessions = account).projects.first()
        val members = SessionProjectMembers.members(row.projectId, account + shown)
        assertEquals(row.sessionCount, members.size)
        assertTrue(members.map { it.id }.containsAll(row.members.map { it.id }))
        assertEquals(row.coordinator?.id, members.first { it.projectMembership?.isCoordinator == true }.id)
    }

    @Test fun theFirstCopyOfASessionWins() {
        val fresh = member("worker", lastTurnAt = "2026-10-06T09:30:00Z", title = "fresh")
        val stale = member("worker", lifecycle = "COMPLETED", lastTurnAt = "2026-10-06T08:00:00Z", title = "stale")
        assertEquals(listOf("fresh"), SessionProjectMembers.members("p1", listOf(fresh, stale)).map { it.title })
    }

    @Test fun eitherSpellingOfTheProjectIdFindsItsMembers() {
        val uuid = "0f8fad5b-d9cb-469f-a165-70867728950e"
        val publicId = ObjectId.toPublic(uuid)
        assertEquals(listOf("a"), SessionProjectMembers.members(uuid, listOf(member("a", project = publicId))).map { it.id })
        assertEquals(listOf("b"), SessionProjectMembers.members(publicId, listOf(member("b", project = uuid))).map { it.id })
    }

    @Test fun aPollTakesTheOpenMembersFromTheOpenListAndKeepsTheCompletedRead() {
        val done = member("done", lifecycle = "COMPLETED", lastTurnAt = "2026-10-06T07:00:00Z")
        val shown = listOf(member("worker", lastTurnAt = "2026-10-06T09:00:00Z"), done)
        val openList = listOf(member("worker", lastTurnAt = "2026-10-06T09:45:00Z", title = "worker, later"), member("new", lastTurnAt = "2026-10-06T09:50:00Z"),
            member("elsewhere", project = "p2"))
        val (members, moved) = SessionProjectMembers.poll(shown, "p1", openList, listOf(done))
        assertEquals(listOf("new", "worker, later", "done"), members.map { it.title })
        assertFalse(moved)
    }

    @Test fun aMemberThatLeftTheOpenListStaysUntilTheCompletedListIsRead() {
        val coordinator = member("coordinator", role = "COORDINATOR", lastTurnAt = "2026-10-06T08:00:00Z")
        val (members, moved) = SessionProjectMembers.poll(listOf(member("worker", lastTurnAt = "2026-10-06T09:00:00Z"), coordinator), "p1", listOf(coordinator), emptyList())
        assertEquals(listOf("worker", "coordinator"), members.map { it.id })
        assertTrue(moved)
    }

    @Test fun aCompletedMemberBackInTheOpenListIsShownOnceAsOpen() {
        val completed = member("worker", lifecycle = "COMPLETED")
        val (members, moved) = SessionProjectMembers.poll(listOf(completed), "p1", listOf(member("worker")), listOf(completed))
        assertEquals(listOf("worker"), members.map { it.id })
        assertEquals("OPEN", members.first().effectiveLifecycleState)
        assertFalse(moved)
    }

    /** §7.2 V6: a landing the server judged timed out is amber words, and the needs-you dot stays off — that dot means a
     * question for the reader, and a stopped runner is a fact. */
    @Test fun aTimedOutLandingIsAmberWordsAndLightsNoDot() {
        val integration = buildJsonObject {
            put("line", "MAIN"); put("ref", "main"); put("activeJobCount", 1)
            putJsonObject("inFlight") {
                put("state", "RUNNING"); put("kind", "LAND_PROMOTION"); put("phase", "CHECK")
                put("startedAt", ago(31)); put("heartbeatAt", ago(23)); put("liveness", "LEASE_EXPIRED")
            }
        }
        val row = listing(listOf(coordinator()), projects = listOf(project(integration = integration))).projects.first()
        assertEquals("Merge to main · timed out · no report for 23m", row.line.text)
        assertEquals(Tone.WARNING, row.line.tone)
        assertNull(row.indicator)
        assertFalse(row.needsYou)
    }

    // ---- Pause / Resume on the row (design §4.2 2a/2b, §4.3, owner 2026-11-19) ----

    private fun paused(extra: JsonObjectBuilder.() -> Unit = {}) = JsonObject(project() + buildJsonObject(extra))
    private fun ownerPaused(running: Int = 2) = paused {
        put("pausedAt", ago(120)); put("pausedReason", "OWNER"); putJsonObject("buckets") { put("running", running) }
    }
    private fun limitPaused() = paused {
        putJsonObject("fuse") { put("paused", true); put("episodeId", "ep1"); put("observed", 6); put("limit", 6) }
    }
    private fun projectRow(summary: JsonObject, coord: DirectorySession = coordinator(), status: String? = null) =
        listing(listOf(coord), projects = listOf(if (status == null) summary else JsonObject(summary + ("status" to JsonPrimitive(status))))).projects.first()
    private fun actions(row: SessionProjectRow, view: SessionView = SessionView.OPEN) =
        ProjectRowActions.swipeRight(row, view).map { it.name } to ProjectRowActions.swipeLeft(row).map { it.name }

    @Test fun swipeActionsFollowTheProjectsState() {
        val notStarted = paused { put("startedAt", JsonNull) }
        assertEquals(listOf("PIN") to listOf("MOVE"), actions(projectRow(notStarted)))
        val running = paused { put("startedAt", "2026-11-01T00:00:00Z") }
        assertEquals(listOf("PAUSE", "PIN") to listOf("MOVE"), actions(projectRow(running)))
        assertEquals(listOf("RESUME", "PIN") to listOf("MOVE"), actions(projectRow(ownerPaused())))
        assertEquals(listOf("RESUME", "UNPIN") to listOf("MOVE"), actions(projectRow(limitPaused(), coordinator(pinnedAt = ago(5)))))
        assertEquals(listOf("COMPLETE", "PIN") to listOf("MOVE"), actions(projectRow(running, status = "DONE")))
        assertEquals(listOf("COMPLETE", "PIN") to listOf("MOVE"), actions(projectRow(running, status = "CANCELLED")))
        // Completed view: nothing left to complete.
        assertEquals(listOf("PIN") to listOf("MOVE"), actions(projectRow(running, status = "DONE"), SessionView.COMPLETED))
        // A server that sends no startedAt is taken as started.
        assertEquals(listOf("PAUSE", "PIN"), actions(projectRow(project())).first)
    }

    @Test fun pinAndMoveNeedACoordinatorAndAFullSwipeFiresNothing() {
        val row = listing(listOf(session("member")), projects = listOf(project())).projects.first()
        assertNull(row.coordinator)
        assertEquals(listOf("PAUSE"), ProjectRowActions.swipeRight(row, SessionView.OPEN).map { it.name })
        assertTrue(ProjectRowActions.swipeLeft(row).isEmpty())
        assertFalse(ProjectRowActions.fullSwipeFires)
    }

    @Test fun theMenuGroupLeadsWithPauseOrResume() {
        fun group(row: SessionProjectRow) = ProjectRowActions.menuGroup(row, SessionView.OPEN).map { it.name }
        assertEquals(listOf("PAUSE", "PIN", "MOVE"), group(projectRow(paused())))
        assertEquals(listOf("RESUME", "PIN", "MOVE"), group(projectRow(ownerPaused())))
        // Complete leads the menu on its own, not in the group.
        assertEquals(listOf("PIN", "MOVE"), group(projectRow(paused(), status = "DONE")))
    }

    @Test fun theLimitsPauseSaysTheDailyLimitAndIsLiftedThroughTheFuseDoor() {
        val row = projectRow(limitPaused())
        assertEquals("Paused at the daily limit · 6/6 today", row.line.text)
        assertEquals(Tone.WARNING, row.line.tone)
        assertEquals(SessionProjectRow.PauseLine.DAILY_LIMIT, row.pauseLine)
        assertTrue(row.pause.fusePaused); assertEquals("ep1", row.pause.fuseEpisodeId)
        // Both at once: the limit comes first.
        val both = projectRow(JsonObject(limitPaused() + ownerPaused()))
        assertEquals(SessionProjectRow.PauseLine.DAILY_LIMIT, both.pauseLine)
    }

    @Test fun yourPauseSaysRunsFinishingOrHowLongAndGoesGrey() {
        assertEquals("Paused · 2 runs finishing", projectRow(ownerPaused(2)).line.text)
        assertEquals("Paused · 1 run finishing", projectRow(ownerPaused(1)).line.text)
        val idle = projectRow(ownerPaused(0))
        assertEquals("Paused · 2h", idle.line.text)
        assertEquals(Tone.PREVIEW, idle.line.tone)
        assertEquals(SessionProjectRow.PauseLine.OWNER, idle.pauseLine)
        assertTrue(idle.pause.paused)
        // The older Automatic switch reads the same.
        assertEquals(SessionProjectRow.PauseLine.OWNER, projectRow(JsonObject(ownerPaused() + ("pausedReason" to JsonPrimitive("LEGACY_AUTOMATIC_OFF")))).pauseLine)
    }

    @Test fun theSecondLinesOrderPutsThePausesAfterWhatWaitsOnYouAndBeforeTheRest() {
        // 1: the coordinator waiting on you outranks a pause.
        val waiting = projectRow(limitPaused(), coordinator(approvals = 1))
        assertEquals(Tone.APPROVAL, waiting.line.tone); assertNull(waiting.pauseLine)
        // 2: so does a run waiting on you.
        val run = session("exec", approvals = 1, role = "TASK")
        val member = listing(listOf(coordinator(), run), projects = listOf(ownerPaused())).projects.first()
        assertEquals(Tone.APPROVAL, member.line.tone); assertNull(member.pauseLine)
        // 2a, 2b: then the pause, over a coordinator handling an exception.
        val held = held("TASK_FAILED", ago(18))
        val exception = JsonObject(ownerPaused() + ("attention" to buildJsonObject { put("coordinatorItems", held) }))
        assertEquals("Paused · 2 runs finishing", projectRow(exception).line.text)
        // 3 and below are unchanged without a pause.
        assertEquals("Handling a failed task · 18m", projectRow(project(held = held)).line.text)
    }

    @Test fun pauseCopyAndRefusalsAreInWords() {
        assertEquals("2 runs still going · nothing new starts or merges", ProjectPauseCopy.pausedDetail(2))
        assertEquals("1 run still going · nothing new starts or merges", ProjectPauseCopy.pausedDetail(1))
        assertEquals("Nothing new starts or merges", ProjectPauseCopy.pausedDetail(0))
        assertEquals("Only the project's owner can pause it", ProjectPauseCopy.refusal(false, 403, null, "Forbidden"))
        assertEquals("Only the project's owner can resume it", ProjectPauseCopy.refusal(true, 403, null, null))
        assertEquals("The project hasn't started yet", ProjectPauseCopy.refusal(false, 409, "PROJECT_NOT_STARTED", "x"))
        assertEquals("Something else", ProjectPauseCopy.refusal(false, 500, null, "Something else"))
        assertEquals("Couldn't resume the project", ProjectPauseCopy.couldNot(true))
    }

    // A coordinator that is down, retrying, or ended and paused (docs/mocks/coordinator-down-project-row): the web's cases.

    private fun released() = coordinator().copy(phase = "IDLE", released = true, lastTurnOutcome = "FAILED")
    private fun endedCoordinator() = released().copy(lastTurnOutcome = "SUCCEEDED", endReason = "completed")
    private fun endedPause(extra: JsonObjectBuilder.() -> Unit = {}) = paused {
        put("startedAt", ago(500)); put("pausedAt", ago(120)); put("pausedReason", "COORDINATOR_ENDED"); putJsonObject("buckets") { put("running", 0) }
        extra()
    }
    private fun downRow(lead: DirectorySession, summary: JsonObject = project(), others: List<DirectorySession> = listOf(session("worker"))) =
        listing(listOf(lead) + others, projects = listOf(summary)).projects.first()
    private val retryAt = "2026-10-04T10:04:00Z"

    @Test fun theThreeStatesAreWordedAndAHealthyRowIsLeftAlone() {
        val failed = downRow(released())
        assertEquals(SessionProjectRow.CoordinatorDown.FAILED, failed.coordinatorDown)
        assertEquals(SessionLine("Coordinator failed", Tone.FAILED), failed.line)
        assertEquals(Target.Session("coordinator"), failed.target)
        assertNull(failed.pauseLine)
        val retrying = downRow(released().copy(retryAt = retryAt))
        assertEquals(SessionProjectRow.CoordinatorDown.RETRYING, retrying.coordinatorDown)
        assertEquals(SessionLine("Coordinator retrying", Tone.PREVIEW), retrying.line)
        assertEquals(Target.Session("coordinator"), retrying.target)
        val ended = downRow(endedCoordinator(), endedPause())
        assertNull(ended.coordinatorDown)
        assertEquals(SessionLine("Coordinator ended", Tone.WARNING), ended.line)
        assertEquals(SessionProjectRow.PauseLine.COORDINATOR_ENDED, ended.pauseLine)
        assertTrue(ended.pause.paused)
        assertEquals(ProjectRowAction.RESUME, ProjectRowActions.stateAction(ended, SessionView.OPEN))
        val healthy = downRow(coordinator().copy(phase = "IDLE", released = false, lastTurnOutcome = "SUCCEEDED"))
        assertNull(healthy.coordinatorDown)
        assertEquals(SessionLine("Last reply", Tone.PREVIEW), healthy.line)
    }

    /** `GET /projects/sidebar` also lists a project recorded done while its landing is in flight, with the pause it closed with: the
     * row says the landing, reads no pause and asks nothing (web `sessionProjectLanding.test.ts`, OrbitKit
     * `SessionProjectCoordinatorDownTests`). */
    @Test fun aClosedProjectStillLandingSaysTheLandingAndNoPause() {
        val landing = integration(1)
        val done = JsonObject(endedPause { put("integration", landing) } + buildJsonObject { put("status", "DONE") })
        val row = downRow(endedCoordinator(), done)
        assertEquals("DONE", row.status)
        assertFalse(row.pause.paused)
        assertNull(row.pauseLine)
        assertFalse(row.needsYou)
        assertEquals(SessionProjectCopy.landingLine(landing, now, "main"), row.line)
        assertEquals(listOf("Open project"), ComposerRefsProbe.titles(listOf(
            buildJsonObject { put("id", "o1"); put("title", "Open project"); put("status", "OPEN"); put("createdAt", ago(5)) },
            buildJsonObject { put("id", "d1"); put("title", "Done project"); put("status", "DONE"); put("createdAt", ago(1)) },
        ), now))
    }

    @Test fun failedIsReadOffRetryAtAloneAScheduledWakeUpNotwithstanding() {
        assertEquals(SessionProjectRow.CoordinatorDown.FAILED, downRow(released().copy(phase = "PENDING", waitingOn = "WAKE")).coordinatorDown)
    }

    @Test fun nothingShortOfAReleaseByFailureIsMarkedNorAServerWithoutTheFacts() {
        for (lead in listOf(released().copy(released = false, retryAt = retryAt), released().copy(endReason = "user"),
            released().copy(lastTurnOutcome = "SUCCEEDED"), coordinator().copy(status = "FAILED", retryAt = retryAt))) {
            val row = downRow(lead)
            assertNull(row.coordinatorDown)
            assertFalse(row.line.text.startsWith("Coordinator"))
        }
    }

    @Test fun failedAndCoordinatorEndedRowsEnterNeedsYouWhileRetryingStaysOut() {
        val failed = downRow(released())
        assertTrue(failed.needsYou)
        assertEquals(SessionProjectRow.Indicator.NEEDS_YOU, failed.indicator)
        val ended = downRow(endedCoordinator(), endedPause())
        assertTrue(ended.needsYou)
        assertEquals(SessionProjectRow.Indicator.NEEDS_YOU, ended.indicator)
        val retrying = downRow(released().copy(retryAt = retryAt))
        assertFalse(retrying.needsYou)
        assertNull(retrying.indicator)
    }

    @Test fun aQuestionAndAPauseOutrankTheLineAndKeepTheMark() {
        val question = downRow(released().copy(pendingApprovals = 1))
        assertEquals(Tone.APPROVAL, question.line.tone)
        val waiting = downRow(released(), others = listOf(session("worker", approvals = 1)))
        assertEquals(Tone.APPROVAL, waiting.line.tone)
        assertEquals(SessionProjectRow.CoordinatorDown.FAILED, waiting.coordinatorDown)
        val paused = downRow(released(), ownerPaused(0))
        assertEquals("Paused · 2h", paused.line.text)
        assertEquals(SessionProjectRow.CoordinatorDown.FAILED, paused.coordinatorDown)
    }

    @Test fun aDownCoordinatorOutranksItsItemsAndALanding() {
        val landing = buildJsonObject { put("activeJobCount", 2) }
        val busy = project(held("TASK_FAILED", ago(18)), landing)
        assertEquals("Coordinator failed", downRow(released(), busy).line.text)
        assertEquals("Coordinator retrying", downRow(released().copy(retryAt = retryAt), busy).line.text)
    }

    @Test fun coordinatorEndedIsSaidOverRunsFinishingWithoutACoordinatorRowAndUnderTheDailyLimit() {
        val finishing = endedPause { putJsonObject("buckets") { put("running", 2) }
            putJsonObject("attention") { put("coordinatorItems", held("TASK_FAILED", ago(18))) } }
        assertEquals("Coordinator ended", downRow(endedCoordinator(), finishing).line.text)
        val alone = listing(listOf(session("worker")), projects = listOf(endedPause())).projects.first()
        assertNull(alone.coordinator)
        assertEquals("Coordinator ended", alone.line.text)
        assertEquals(Target.Project("p1"), alone.target)
        val limit = downRow(endedCoordinator(), endedPause {
            putJsonObject("fuse") { put("paused", true); put("episodeId", "ep1"); put("observed", 6); put("limit", 6) } })
        assertEquals("Paused at the daily limit · 6/6 today", limit.line.text)
    }

    @Test fun noMarkOnceTheOwnerResumedWithTheCoordinatorStillEnded() {
        val resumed = downRow(endedCoordinator(), paused { put("startedAt", ago(500)); put("pausedAt", JsonNull); put("pausedReason", JsonNull) })
        assertNull(resumed.coordinatorDown)
        assertNull(resumed.pauseLine)
        assertEquals("Last reply", resumed.line.text)
    }
}

/** The `#` menu's project rows by title: what [io.orbitd.android.composer.ComposerRefs.projectRows] offers from the sidebar read. */
private object ComposerRefsProbe {
    fun titles(projects: List<JsonObject>, now: Instant) =
        io.orbitd.android.composer.ComposerRefs.projectRows(projects, null, "", emptyList(), now.toEpochMilli()).map { it.title }
}
