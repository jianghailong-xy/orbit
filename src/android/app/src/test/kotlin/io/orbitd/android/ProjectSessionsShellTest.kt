package io.orbitd.android

import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A05-6 and A05-7 in the production shell (iOS 164d91245, 86b2ceaa4, 609d4f226, 859fc2e0c, ff3711fdf, aa163019d): a workspace's list
 * draws a project's sessions as one row in its coordinator's place, saying what they say; the row opens the coordinator's conversation,
 * whose bar opens the project's sessions in a bottom sheet (owner 2026-11-11), and its menu's Sessions opens them as a page over the
 * list; the drawer's project row opens that page as its destination's root. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ProjectShellApplication::class, qualifiers = "w411dp-h891dp")
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ProjectSessionsShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    /** The page's day sections read at midday, whatever the hour the suite runs at. */
    @get:Rule(order = 0)
    val midday = MiddayZone()
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() = ProjectShell.reset()

    @Test fun theListDrawsTheProjectsSessionsAsOneRowInTheirWords() {
        signIn(); openAlpha()
        // The coordinator and the running member are the project's row; the ordinary session keeps its own.
        compose.onAllNodes(hasRowMenu("Options for Coordinate launch")).assertCountEquals(0)
        compose.onAllNodes(hasRowMenu("Options for Wire tests")).assertCountEquals(0)
        await { exists(hasRowMenu("Options for Plain notes")) }
        val row = compose.onNodeWithTag("project-row:${ProjectShell.LAUNCH}")
        row.assert(hasText("Launch", substring = true))
        // A member in Beta waits on you: the row says so in its words, and its own dot stays this workspace's — a member runs here.
        compose.onNode(hasTestTag("project-row-line") and hasText("Waiting for your confirmation · Quota retry"), useUnmergedTree = true).assertExists()
        compose.onNode(hasText("3/8") and hasAnyAncestor(hasTestTag("project-progress-chip")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("project-row-running", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("project-row-needs-you", useUnmergedTree = true).assertCountEquals(0)
        assertEquals("Session running", row.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription))
    }

    /** Owner 2026-11-11 (docs/mocks/project-sessions-column board 5): the row opens the coordinator's conversation, not the project's
     * sessions page; the conversation's bar carries the project glyph and the project's session count ("Project sessions"), which opens
     * those sessions in a bottom sheet — the page as it is, under a head with ✕ — and Back from the conversation returns to the list. */
    @Test fun theRowOpensTheCoordinatorWhoseBarOpensTheProjectsSessionsInASheet() {
        // Nobody waits on you: a row whose line names a waiting member opens that member instead (owner 2026-11-14).
        ProjectShell.memberWaiting = false
        signIn(); openAlpha()
        compose.onNodeWithTag("project-row:${ProjectShell.LAUNCH}").performClick()
        await { ProjectShell.calls.any { it == "GET sessions/${ProjectShell.COORD}" } && exists(hasContentDescription("Project sessions")) }
        compose.onAllNodesWithTag("project-sessions").assertCountEquals(0)
        compose.onAllNodesWithTag("project-row:${ProjectShell.LAUNCH}").assertCountEquals(0)
        // Before the sheet is ever opened, the button counts what its head will: Open and Completed, read as the conversation opened —
        // never the Open list's 3 first.
        compose.onAllNodesWithTag("project-sessions-sheet").assertCountEquals(0)
        await { exists(hasTestTag("project-sessions-button-count"), unmerged = true) }
        val counted = buttonCount()
        assertEquals(4, counted)
        // A member runs (the sheet's "1 running"): the glyph gives its place to the spinner, and the button says so (owner
        // 2026-11-17, docs/mocks/project-sessions-button-running, option C).
        await { exists(hasTestTag("project-sessions-button-active"), unmerged = true) }
        assertEquals("Active", compose.onNodeWithTag("project-sessions-button").fetchSemanticsNode().config
            .getOrNull(SemanticsProperties.StateDescription))
        assertTrue(ProjectShell.calls.any { it == "GET sessions?view=completed&projectId=${ProjectShell.LAUNCH}&includeLanding=1" })
        compose.onNodeWithContentDescription("Project sessions").performClick()
        await { exists(hasTestTag("project-sessions-sheet")) && exists(hasText("Shipped docs")) }
        await { exists(hasText("Launch") and hasText("Project · $counted sessions")) }
        assertEquals(counted, buttonCount())
        compose.onNodeWithContentDescription("Open Project").assertExists()
        assertTrue(ProjectShell.calls.any { it == "GET sessions?view=completed&projectId=${ProjectShell.LAUNCH}" })
        assertEquals(listOf("Coordinator", "Coordinate launch", "Today", "Wire tests", "Quota retry", "2–7 days ago", "Shipped docs"), pageLines())
        compose.onNode(hasTestTag("project-sessions-progress-line") and hasText("3/8 done · 1 running")).assertExists()
        // ✕ closes it; the conversation stays, its button still saying what the sheet's head said.
        compose.onNodeWithTag("project-sessions-sheet-close").performClick()
        await { !exists(hasTestTag("project-sessions-sheet")) }
        assertEquals(counted, buttonCount())
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
        compose.onAllNodesWithContentDescription("Project sessions").assertCountEquals(0)
    }

    /** Board 5 ③: a member picked in the sheet closes it and opens in the conversation's place — Back returns to the list, not to the
     * coordinator — and a member's bar carries the same button, whose sheet opens the coordinator the same way. */
    @Test fun aMemberPickedInTheSheetClosesItAndTakesTheConversationsPlace() {
        signIn(); openAlpha()
        openSheetFromTheRow()
        pickInSheet("Wire tests")
        await { ProjectShell.calls.any { it == "GET sessions/${ProjectShell.WORKER}" } && !exists(hasTestTag("project-sessions-sheet")) }
        await { exists(hasContentDescription("Project sessions")) }
        val coordinatorReads = ProjectShell.calls.count { it == "GET sessions/${ProjectShell.COORD}" }
        compose.onNodeWithContentDescription("Project sessions").performClick()
        await { exists(hasTestTag("project-sessions-sheet")) && exists(hasText("Coordinate launch") and hasClickAction()) }
        pickInSheet("Coordinate launch")
        await { ProjectShell.calls.count { it == "GET sessions/${ProjectShell.COORD}" } > coordinatorReads && !exists(hasTestTag("project-sessions-sheet")) }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
        compose.onNodeWithContentDescription("Back").assertDoesNotExist()
    }

    /** A session in no project carries no project sessions button; a project's member opened from the list does. */
    @Test fun onlyAProjectsConversationsCarryTheButton() {
        signIn(); openAlpha()
        await { exists(hasRowMenu("Options for Plain notes")) }
        compose.onNode(hasText("Plain notes") and hasClickAction()).performClick()
        await { exists(hasContentDescription("Back")) && ProjectShell.calls.any { it == "GET sessions/${ProjectShell.PLAIN}" } }
        compose.waitForIdle()
        compose.onAllNodesWithContentDescription("Project sessions").assertCountEquals(0)
    }

    @Test fun projectSessionsOmitsLegacyLandingSurfaces() {
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-progress")) }
        compose.onNodeWithTag("landing-card").assertDoesNotExist()
        compose.onNodeWithTag("landings-row").assertDoesNotExist()
    }

    /** A paused project says so under its progress line, with the row's own Resume; the line goes once the project moves again. */
    @Test fun aPausedProjectIsResumedFromItsSessionsPage() = resumesFromThePage(
        """"pausedAt":"${java.time.Instant.now().minusSeconds(7_200)}","pausedReason":"OWNER"""", "Paused · 2 runs finishing", true, "resume")

    @Test fun aProjectPausedAtTheDailyLimitIsResumedThroughItsEpisode() = resumesFromThePage(
        """"fuse":{"paused":true,"episodeId":"episode-1","observed":6,"limit":6}""", "Paused at the daily limit · 6/6 today", false, "fuse/episode-1/resume")

    private fun resumesFromThePage(pause: String, line: String, stopsEverything: Boolean, door: String) {
        ProjectShell.pause = pause
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-resume")) }
        val card = hasAnyAncestor(hasTestTag("project-sessions-paused"))
        compose.onNode(hasText(line) and card).assertExists()
        compose.onAllNodes(hasText("Nothing new starts or merges") and card).assertCountEquals(if (stopsEverything) 1 else 0)
        compose.onNodeWithTag("project-sessions-resume").assert(hasText("Resume")).performClick()
        await { ProjectShell.calls.any { it == "POST projects/${ProjectShell.LAUNCH}/$door" } }
        await { !exists(hasTestTag("project-sessions-paused")) }
    }

    /** A11-13: both start sheets of this page draw the plan by the review's rule — the graph whole while it fits at 0.7, the
     * fixed-height preview that opens the full-screen graph otherwise (docs/design/start-card-system.md, section 4) — off the
     * dependency graph they read as they open. */
    @Test fun theCoordinatorsStartSheetPreviewsAWidePlanAndOpensTheWholeGraph() {
        ProjectShell.started = false; ProjectShell.startRequest = true
        ProjectShell.plan = graph(listOf("a" to "A · Contract", "b" to "B · Server", "c" to "C · Web", "d" to "D · Android"), listOf("a" to "b", "a" to "c", "a" to "d"))
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-review-start")) }
        compose.onNodeWithTag("project-sessions-review-start").performClick()
        await { exists(hasTestTag("project-start-request-plan-preview")) }
        compose.onNodeWithTag("project-start-request-level:2").assertDoesNotExist()
        compose.onNodeWithTag("project-start-request-plan-preview").performScrollTo().performClick()
        await { exists(hasTestTag("project-graph-fullscreen")) }
    }

    @Test fun theOwnersStartSheetDrawsAPlanThatFitsAsTheTaskGraph() {
        ProjectShell.started = false
        ProjectShell.plan = graph(listOf("a" to "A · Contract", "b" to "B · Server"), listOf("a" to "b"))
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-start-own")) }
        compose.onNodeWithTag("project-sessions-start-own").performClick()
        await { exists(hasTestTag("project-start-plan-graph")) }
        compose.onNodeWithTag("project-start-task-graph").assertDoesNotExist()
        compose.onNode(hasText("PLAN · 2 TASKS") and hasAnyAncestor(hasTestTag("project-start-sheet"))).assertExists()
    }

    /** A11i (A15 F-25): the coordinator's start sheet reads its card afresh as it opens. A read the card cannot be drawn without that
     * fails is said in the server's words, with Retry, where the spinner turned for as long as the failure lasted; Retry reads again
     * at once, not on the next 4 s round, and the card is drawn. */
    @Test fun theCoordinatorsStartSheetSaysWhyItCouldNotLoadAndRetries() {
        ProjectShell.started = false; ProjectShell.startRequest = true
        ProjectShell.plan = graph(listOf("a" to "A · Contract", "b" to "B · Server"), listOf("a" to "b"))
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-review-start")) }
        ProjectShell.documentStatus = 500
        compose.onNodeWithTag("project-sessions-review-start").performClick()
        await { exists(hasText("Couldn't load the start card") and hasAnyAncestor(hasTestTag("project-start-request-sheet"))) }
        compose.onNodeWithText("The project is unavailable.").assertExists()
        compose.onAllNodes(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)).assertCountEquals(0)
        ProjectShell.documentStatus = 200
        retryAtOnce("project-start-request-sheet")
        await { exists(hasTestTag("project-start-request")) }
        compose.onAllNodesWithText("Couldn't load the start card").assertCountEquals(0)
    }

    /** A11i: a read that never answers is given up after 15 s and said, not left under a spinner to whatever the transport waits; the
     * next round, 4 s on, reads again and draws the card. */
    @Test fun aStartSheetReadThatNeverAnswersIsSaidAndTheNextRoundDrawsTheCard() {
        ProjectShell.started = false; ProjectShell.startRequest = true
        ProjectShell.plan = graph(listOf("a" to "A · Contract", "b" to "B · Server"), listOf("a" to "b"))
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-review-start")) }
        ProjectShell.holdDocument = CompletableDeferred()
        compose.onNodeWithTag("project-sessions-review-start").performClick()
        await { exists(hasTestTag("project-start-request-sheet")) }
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate) and hasAnyAncestor(hasTestTag("project-start-request-sheet"))).assertExists()
        compose.mainClock.advanceTimeBy(15_000)
        await { exists(hasText("Couldn't load the start card")) }
        compose.onNodeWithText("The server didn't answer in time.").assertExists()
        ProjectShell.holdDocument = null
        compose.mainClock.advanceTimeBy(4_000)
        await { exists(hasTestTag("project-start-request")) }
    }

    /** A11i: the owner's own start sheet over this page reads the document itself too, and says so with Retry when it cannot. */
    @Test fun theOwnersStartSheetSaysWhyItCouldNotLoadAndRetries() {
        ProjectShell.started = false
        ProjectShell.plan = graph(listOf("a" to "A · Contract", "b" to "B · Server"), listOf("a" to "b"))
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-start-own")) }
        ProjectShell.documentStatus = 500
        compose.onNodeWithTag("project-sessions-start-own").performClick()
        await { exists(hasText("Couldn't load the start card") and hasAnyAncestor(hasTestTag("project-start-sheet"))) }
        compose.onNodeWithText("The project is unavailable.").assertExists()
        ProjectShell.documentStatus = 200
        retryAtOnce("project-start-sheet")
        await { exists(hasTestTag("project-start")) }
    }

    /** Retry with the clock held: the read it asks for goes out within ten frames, not on the sheet's 4 s round. */
    private fun retryAtOnce(sheet: String) {
        val asked = documentReads()
        compose.mainClock.autoAdvance = false
        try {
            compose.onNode(hasText("Retry") and hasAnyAncestor(hasTestTag(sheet))).performClick()
            repeat(10) { compose.mainClock.advanceTimeByFrame() }
            compose.waitForIdle()
            assertTrue("Retry reads the document again at once", documentReads() > asked)
        } finally { compose.mainClock.autoAdvance = true }
    }
    private fun documentReads() = ProjectShell.calls.count { it == "GET projects/${ProjectShell.LAUNCH}" }

    private fun graph(tasks: List<Pair<String, String>>, edges: List<Pair<String, String>>) = """{"marks":[${tasks.joinToString(",") { (id, title) ->
        """{"kind":"TASK","id":"$id","taskId":"$id","title":"$title","status":"OPEN","completionCriterion":"EVIDENCE_JUDGMENT","autoRunWhenReady":true}""" }}],
        "edges":[${edges.joinToString(",") { (s, t) -> """{"sourceMarkId":"$s","targetMarkId":"$t"}""" }}],"taskCount":${tasks.size},"truncated":false}"""

    @Test fun theRowsMenuOpensTheSessionItSpeaksForItsSessionsAndItsProject() {
        signIn(); openAlpha()
        rowMenu()
        assertEquals(listOf("Open Session", "Sessions", "Open Project", "Pause", "Pin", "Move…"), dialogButtons())
        compose.onNode(hasText("Open Session") and hasAnyAncestor(isDialog())).performClick()
        // The member in Beta the line names opens over the list.
        await { ProjectShell.calls.any { it == "GET sessions/${ProjectShell.WAITING}" } }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
        rowMenu(); compose.onNode(hasText("Sessions") and hasAnyAncestor(isDialog())).performClick()
        await { exists(hasTestTag("project-sessions")) }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
        rowMenu(); compose.onNode(hasText("Open Project") and hasAnyAncestor(isDialog())).performClick()
        await { exists(hasTestTag("project-detail")) }
        compose.onNodeWithContentDescription("Back").assertExists()
    }

    /** Design §4.3 (owner 2026-11-07): a finished project's row leads its menu with Complete and a divider; the press is one call on
     * the server's project door, never the coordinator's own Complete, and the row leaves Open for Completed. */
    @Test fun aDoneProjectsRowLeadsWithCompleteWhichMovesItsSessionsToCompleted() {
        ProjectShell.done = true
        signIn(); openAlpha()
        rowMenu()
        assertEquals(listOf("Complete", "Open Session", "Sessions", "Open Project", "Pin", "Move…"), dialogButtons())
        compose.onNode(hasText("Complete") and hasAnyAncestor(isDialog())).performClick()
        await { ProjectShell.calls.any { it == "POST projects/${ProjectShell.LAUNCH}/sessions/complete" } }
        assertFalse(ProjectShell.calls.any { it == "POST sessions/${ProjectShell.COORD}/complete" })
        await { !exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
        await { exists(hasRowMenu("Options for Plain notes")) }
    }

    /** Pin and Move act on the coordinator; its pin is a write on the coordinator's session. */
    @Test fun pinFromTheRowPinsTheCoordinator() {
        signIn(); openAlpha()
        rowMenu(); compose.onNode(hasText("Pin") and hasAnyAncestor(isDialog())).performClick()
        await { ProjectShell.calls.any { it == "POST sessions/${ProjectShell.COORD}/pin" } }
    }

    /** A project's member is listed where its coordinator is: of its sessions, only the coordinator's row offers Move…. */
    @Test fun aMembersMenuHasNoMoveAndTheCoordinatorsHasIt() {
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasRowMenu("Options for Wire tests")) }
        compose.onNode(hasRowMenu("Options for Wire tests")).openRowMenu()
        await { exists(hasText("Rename…") and hasAnyAncestor(isDialog())) }
        assertFalse(dialogButtons().contains("Move…"))
        compose.runOnUiThread { (org.robolectric.shadows.ShadowDialog.getLatestDialog() as androidx.activity.ComponentDialog).onBackPressedDispatcher.onBackPressed() }
        await { !exists(isDialog()) }
        compose.onNode(hasRowMenu("Options for Coordinate launch")).openRowMenu()
        await { exists(hasText("Rename…") and hasAnyAncestor(isDialog())) }
        assertTrue(dialogButtons().contains("Move…"))
    }

    @Test fun aMemberOpensOverThePageAndTheProjectButtonOpensItsPage() {
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasText("Shipped docs") and hasClickAction()) }
        compose.onNode(hasText("Shipped docs") and hasClickAction()).performClick()
        await { ProjectShell.calls.any { it == "GET sessions/${ProjectShell.DONE}" } }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-sessions")) }
        compose.onNodeWithContentDescription("Open Project").performClick()
        await { exists(hasTestTag("project-detail")) }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-sessions")) }
    }

    /** The drawer's project row: the project's sessions page as its destination's root — the drawer's button, not Back, leads it. */
    @Test fun theDrawersProjectRowOpensTheCoordinatorAsItsRoot() {
        signIn(); openAlpha()
        openDrawer(); await { exists(drawerRow("Launch")) }
        compose.onNode(drawerRow("Launch")).performClick()
        await { ProjectShell.calls.any { it == "GET sessions/${ProjectShell.COORD}" } && exists(hasContentDescription("Project sessions")) }
        compose.onNodeWithContentDescription("Back").assertDoesNotExist()
        openDrawer(); compose.onNode(drawerRow("Launch")).assertIsSelected(); compose.onNode(drawerRow("Alpha")).assertIsNotSelected()
    }

    @Test fun aProjectNobodyStartedSaysSoAndItsCoordinatorsRequestOpensTheStartCard() {
        ProjectShell.started = false; ProjectShell.startRequest = true
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-review-start")) }
        compose.onNode(hasTestTag("project-sessions-progress-line") and hasText("Not started · 8 tasks")).assertExists()
        compose.onNode(hasText("Ready to start") and hasAnyAncestor(hasTestTag("project-sessions-start"))).assertExists()
        compose.onNode(hasText("Project branch · 3 at a time")).assertExists()
        compose.onNode(hasText("asked 2h ago")).assertExists()
        compose.onNodeWithTag("project-sessions-review-start").assert(hasText("Review and start"))
            .assert(SemanticsMatcher("its hint") { it.config.getOrNull(androidx.compose.ui.semantics.SemanticsActions.OnClick)?.label ==
                "Opens the start card: the criteria, the plan and how it runs." })
        compose.onNodeWithTag("project-sessions-review-start").performClick()
        await { exists(hasTestTag("project-start-request-sheet")) }
    }

    @Test fun nobodyAskingLeavesTheOwnersOwnStart() {
        ProjectShell.started = false
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-start-own")) }
        compose.onNode(hasText("The coordinator hasn’t asked yet")).assertExists()
        compose.onNodeWithTag("project-sessions-start-own").assert(hasText("Start…")).performClick()
        await { exists(hasTestTag("project-start-sheet")) }
    }

    /** A project with no sessions says so; one whose sessions cannot be read says why, with Retry. */
    @Test fun anEmptyProjectSaysSoAndAFailedReadSaysWhyWithRetry() {
        signIn(); openAlpha()
        openDrawer(); await { exists(drawerRow("Quiet")) }
        compose.onNode(drawerRow("Quiet")).performClick()
        await { exists(hasTestTag("project-sessions-empty")) }
        compose.onNodeWithText("No sessions").assertExists()
        ProjectShell.quietStatus = 500
        openDrawer(); compose.onNode(drawerRow("Alpha")).performClick()
        openDrawer(); compose.onNode(drawerRow("Quiet")).performClick()
        await { exists(hasText("Couldn't load sessions")) }
        compose.onNodeWithText("The project's sessions are unavailable.").assertExists()
        ProjectShell.quietStatus = 200
        compose.onNodeWithText("Retry").performClick()
        await { exists(hasTestTag("project-sessions-empty")) }
    }

    /** A05-7's ending (docs/mocks/project-done-sessions-page, owner decision 2026-10-10): a project that is done draws
     * "This project is done" where its progress card was — the same settled card the conversation draws — off the document the page
     * reads for that state alone (the sidebar's rows are the Open projects, so a done one has none). */
    @Test fun aProjectThatIsDoneDrawsItsEndingInTheProgressCardsPlace() {
        ProjectShell.done = true
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-ending-settled")) }
        val ending = hasAnyAncestor(hasTestTag("project-sessions-ending-settled"))
        compose.onNode(hasText("This project is done") and ending, useUnmergedTree = true).assertExists()
        compose.onNode(hasText("recorded by Orbit") and ending, useUnmergedTree = true).assertExists()
        compose.onNode(hasTestTag("project-sessions-ending-settled-tally"), useUnmergedTree = true)
            .assert(hasText("6 criteria · 5 on main · 1 no code to land"))
        // The card it stands in for — one that would say nothing but "Done" — is gone, and the document was read for it.
        compose.onAllNodesWithTag("project-sessions-progress").assertCountEquals(0)
        assertTrue(ProjectShell.calls.any { it == "GET projects/${ProjectShell.LAUNCH}" })
        // The members are still the page's own list, drawn under the ending.
        await { exists(hasText("Shipped docs")) }
    }

    /** The ending's badge follows the recorder, and a read without the projection's counts — a server before the owner's done door —
     * keeps the progress card, which then says the status the members carry. */
    @Test fun theEndingNamesItsRecorderAndAnOlderReadKeepsTheProgressCard() {
        ProjectShell.done = true; ProjectShell.doneBy = "OWNER"; ProjectShell.doneCounts = false
        signIn(); openAlpha()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasTestTag("project-sessions-progress-line") and hasText("Done")) }
        compose.onAllNodesWithTag("project-sessions-ending-settled").assertCountEquals(0)
        // The current read, recorded by the owner: the same ending, spelled by its badge.
        ProjectShell.doneCounts = true
        // Nothing announces the newer read: the page reads the ending again on its one-minute poll, so a wait of exactly one minute
        // raced it (red 4 of 5 at host load ~40). Give it the poll and a margin.
        compose.waitUntil(120_000) { exists(hasTestTag("project-sessions-ending-settled")) }
        compose.onNode(hasText("recorded by you") and hasAnyAncestor(hasTestTag("project-sessions-ending-settled")),
            useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("project-sessions-progress").assertCountEquals(0)
    }

    /** A05-9 (iOS 62b7009ca): a member moved to Trash leaves the page on the press, and the project's row in the list with it — the
     * row stops saying a member runs here — while the server has yet to answer. */
    @Test fun aMemberMovedToTrashLeavesThePageAndItsProjectRowOnThePress() {
        signIn(); openAlpha()
        compose.onNodeWithTag("project-row-running", useUnmergedTree = true).assertExists()
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        await { exists(hasText("Project · 4 sessions")) && exists(hasRowMenu("Options for Wire tests")) }
        val answer = CompletableDeferred<Unit>()
        ProjectShell.holdDelete = answer
        memberAction("Wire tests", "Move to Trash")
        settled { ProjectShell.calls.any { it == "DELETE sessions/${ProjectShell.WORKER}" } }
        compose.onAllNodes(hasRowMenu("Options for Wire tests")).assertCountEquals(0)
        await { exists(hasText("Project · 3 sessions")) }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
        compose.onAllNodesWithTag("project-row-running", useUnmergedTree = true).assertCountEquals(0)
        assertFalse(toastShows("Moved to Trash"))
        answer.complete(Unit)
        await { toastShows("Moved to Trash") }
        settled { app().trashing.ids.value.isEmpty() }
        compose.onAllNodesWithTag("project-row-running", useUnmergedTree = true).assertCountEquals(0)
    }

    /** A05-9: a member read that left before a move to Trash settled — here the page's first read, still out when the move was taken
     * and let go — answers with the row in its list. It is read again rather than written, so the row stays gone. */
    @Test fun aMemberReadFromBeforeTheMoveSettledDoesNotPutTheRowBack() {
        signIn(); openAlpha()
        val early = CompletableDeferred<Unit>()
        ProjectShell.holdMembers = early
        compose.openProjectSessionsPage(ProjectShell.LAUNCH)
        settled { completedReads() == 1 }
        ProjectShell.holdMembers = null
        // Drawn from the app's own Open list while the page's read is out.
        await { exists(hasRowMenu("Options for Wire tests")) }
        memberAction("Wire tests", "Move to Trash")
        await { toastShows("Moved to Trash") }
        settled { app().trashing.ids.value.isEmpty() && app().trashing.releases == 1L }
        compose.onAllNodes(hasRowMenu("Options for Wire tests")).assertCountEquals(0)
        val before = completedReads()
        early.complete(Unit)
        settled { completedReads() > before }
        compose.waitForIdle()
        compose.onAllNodes(hasRowMenu("Options for Wire tests")).assertCountEquals(0)
        await { exists(hasText("Project · 3 sessions")) }
    }

    /** A11-2's rest: a drawer project row counts what waits on you as M2's iOS does (`ProjectAttention.drawerMark`, a
     * `NeedsYouCountCapsule`) — the four owner items by their counts, the coordinator asking to start the project, and asking to
     * record it done — and a project with nothing waiting carries no count. */
    @Test fun aDrawerProjectRowCountsWhatWaitsOnYou() {
        val since = "2026-10-05T00:00:00Z"
        ProjectShell.attention = """{"ownerItems":[{"kind":"COORDINATOR_QUESTION","count":1,"oldestWaitingSince":"$since"},
            {"kind":"ESCALATED","count":2,"oldestWaitingSince":"$since"},{"kind":"SOMETHING_NEW","count":4,"oldestWaitingSince":"$since"}],
            "startRequest":{"waitingSince":"$since"},"doneRequest":{"waitingSince":"$since"}}"""
        signIn(); openAlpha()
        openDrawer(); await { exists(drawerRow("Launch")) }
        await { compose.onAllNodesWithTag("drawer-project-needs-you:${ProjectShell.LAUNCH}", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("drawer-project-needs-you:${ProjectShell.LAUNCH}", useUnmergedTree = true).assert(hasContentDescription("5 waiting for you"))
        compose.onAllNodesWithTag("drawer-project-needs-you:${ProjectShell.QUIET}", useUnmergedTree = true).assertCountEquals(0)
        compose.onNode(drawerRow("Launch")).assert(hasContentDescription("5 waiting for you"))
    }

    /** A05f: the drawer's projects as M2's iOS draws them (`CompactShell.projectRows`, `projectRow`, `projectsRow`): under "Projects" and
     * how many there are; the one waiting on you first, though the server lists it last (`ProjectAttention.drawerProjects`); the other
     * marked running, its coordinator's turn under way in the Open list (`drawerMark`, `coordinatorPulses`); and the Projects row
     * with no count, as the web's has none. The spinner turns only while the drawer is on screen. */
    @Test fun theDrawersProjectsAreHeadedOrderedMarkedAndCountedAsOnIOS() {
        ProjectShell.coordinatorWorking = true
        ProjectShell.quietAttention = """{"ownerItems":[{"kind":"COORDINATOR_QUESTION","count":2,"oldestWaitingSince":"2026-10-05T00:00:00Z"}]}"""
        signIn(); openAlpha()
        openDrawer(); await { exists(drawerRow("Quiet")) && exists(drawerRow("Launch")) }
        await { compose.onAllNodesWithTag("drawer-project-running:${ProjectShell.LAUNCH}", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("drawer-group:Projects").assert(hasText("Projects")).assert(hasText("2"))
        assertEquals(listOf("Quiet", "Launch"), drawerProjectRows())
        compose.onNode(drawerRow("Launch")).assert(hasContentDescription("Running"))
        compose.onNode(drawerRow("Quiet")).assert(hasContentDescription("2 waiting for you"))
        compose.onAllNodesWithTag("projects-drawer-count", useUnmergedTree = true).assertCountEquals(0)
        // Closed, the drawer stays composed: its spinner goes, its counts stay.
        compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        compose.onAllNodesWithTag("drawer-project-running:${ProjectShell.LAUNCH}", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("drawer-project-needs-you:${ProjectShell.QUIET}", useUnmergedTree = true).assertExists()
    }

    private fun buttonCount(): Int = compose.onNodeWithTag("project-sessions-button-count", useUnmergedTree = true).fetchSemanticsNode()
        .config.getOrNull(SemanticsProperties.Text)!!.first().text.toInt()
    private fun openSheetFromTheRow() {
        compose.onNodeWithTag("project-row:${ProjectShell.LAUNCH}").performClick()
        await { exists(hasContentDescription("Project sessions")) }
        compose.onNodeWithContentDescription("Project sessions").performClick()
        await { exists(hasTestTag("project-sessions-sheet")) && exists(hasText("Coordinate launch") and hasClickAction()) }
    }
    /** A member's row in the sheet, scrolled into the half-height sheet first. */
    private fun pickInSheet(title: String) {
        val row = hasText(title) and hasClickAction() and hasAnyAncestor(hasTestTag("project-sessions-list"))
        compose.onNodeWithTag("project-sessions-list").performScrollToNode(row)
        compose.onNode(row).performClick()
    }
    /** A wait on the fixture or the store, not the screen: it idles the UI on every look, or the store's coroutines (on the main
     * looper) would never run. */
    private fun settled(condition: () -> Boolean) = await { compose.waitForIdle(); condition() }
    private fun completedReads() = ProjectShell.calls.count { it == "GET sessions?view=completed&projectId=${ProjectShell.LAUNCH}" }
    private fun toastShows(text: String) = exists(hasText(text) and hasAnyAncestor(hasTestTag("toast")))
    private fun memberAction(session: String, action: String) {
        compose.onNode(hasRowMenu("Options for $session")).performScrollTo().openRowMenu()
        await { exists(hasText(action) and hasAnyAncestor(isDialog())) }
        compose.onNode(hasText(action) and hasAnyAncestor(isDialog())).performScrollTo().performClick()
        compose.waitForIdle()
    }
    private fun pageLines(): List<String> = compose.onAllNodes(hasAnyAncestor(hasTestTag("project-sessions"))).fetchSemanticsNodes()
        .mapNotNull { node -> node.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text }
        .filter { it in setOf("Coordinator", "Today", "Yesterday", "2–7 days ago", "8–30 days ago", "Older", "Coordinate launch", "Wire tests", "Quota retry", "Shipped docs") }
    private fun dialogButtons(): List<String> = compose.onAllNodes(hasAnyAncestor(isDialog()) and hasClickAction()).fetchSemanticsNodes()
        .mapNotNull { node -> node.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text }
    private fun rowMenu() {
        compose.onNode(hasRowMenu("Options for Launch")).openRowMenu()
        await { exists(hasText("Open Session") and hasAnyAncestor(isDialog())) }
    }
    private fun drawerRow(text: String) = hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)
    /** The drawer's project rows, top to bottom. */
    private fun drawerProjectRows() = compose.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)).fetchSemanticsNodes()
        .mapNotNull { node -> node.config.getOrNull(SemanticsProperties.Text)?.map { it.text }?.firstOrNull { it == "Launch" || it == "Quiet" } }
    private fun openDrawer() { compose.onNodeWithContentDescription("Open navigation").performClick(); compose.waitForIdle() }
    private fun openAlpha() {
        await { exists(hasTestTag("project-row:${ProjectShell.LAUNCH}")) }
    }
    private fun exists(matcher: SemanticsMatcher, unmerged: Boolean = false) = compose.onAllNodes(matcher, useUnmergedTree = unmerged).fetchSemanticsNodes().isNotEmpty()
    private fun app() = compose.activity.application as OrbitApplication
    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { ProjectShell.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
    }
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)
}
