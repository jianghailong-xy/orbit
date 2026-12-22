package io.orbitd.android.directory

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.composer.SessionDraftPreview
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import io.orbitd.android.watch.WatchFixture
import io.orbitd.android.watch.WatchSessionSummary
import java.time.Instant
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A session's row (iOS `AgentSessionRow.compactRow`): its live mark, its time, its one line and what a screen reader hears. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = io.orbitd.android.TestOrbitApplication::class)
class SessionRowTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()
    private val marks = listOf("needs-you", "review", "queued", "running", "watching", "jobs", "services", "failed").map { "session-mark-$it" }

    private fun draw(session: DirectorySession, watching: WatchSessionSummary? = null, deleted: Boolean = false, machine: String? = null,
        mark: SessionProjectMark? = null, draft: SessionDraftPreview? = null) {
        compose.setContent { OrbitTheme { SessionRow(session, machine, {}, deleted, watching, mark, draft) {} } }
        compose.waitForIdle()
    }
    private fun mark(): List<String> = marks.filter { compose.onAllNodesWithTag(it, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    private fun line(id: String = "s") = compose.onNodeWithTag("session-state:$id", useUnmergedTree = true).fetchSemanticsNode()
        .config[SemanticsProperties.Text].joinToString { it.text }
    private fun parked(id: String = "s") = DirectorySession(id, title = "Row", status = "AWAITING_INPUT", runState = "AWAITING_INPUT", createdAt = "2026-10-08T08:00:00Z")

    @Test fun theMarkIsWhatMustNeverGoSilentAndTheCalmStatesDrawNone() {
        draw(parked().copy(pendingApprovals = 1)); assertEquals(listOf("session-mark-needs-you"), mark())
    }
    @Test fun aReportUnderReviewDrawsTheClockInTheQuietTone() {
        draw(parked().copy(confirmationUnderReview = JsonObject(emptyMap()))); assertEquals(listOf("session-mark-review"), mark())
    }
    @Test fun aWorkingSessionDrawsTheSpinner() {
        draw(parked().copy(runState = "RUNNING", status = "RUNNING")); assertEquals(listOf("session-mark-running"), mark())
    }
    @Test fun aTurnTheRuntimeStartedOrASubAgentDrawsTheSpinnerToo() {
        draw(parked().copy(engineTurnActive = true)); assertEquals(listOf("session-mark-running"), mark())
    }
    @Test fun oneAWatchWillResumeDrawsTheEyeInAJobsPlace() {
        draw(parked().copy(runningBgCount = 1, runningBgJobCount = 1), WatchSessionSummary(listOf(WatchFixture.watch(observer = "s"))))
        assertEquals(listOf("session-mark-watching"), mark())
    }
    @Test fun aJobInFlightBreathesAndAProcessMerelyLeftUpDoesNot() {
        draw(parked().copy(runningBgCount = 1, runningBgJobCount = 1)); assertEquals(listOf("session-mark-jobs"), mark())
    }
    @Test fun aProcessLeftUpDrawsTheStillTerminal() {
        draw(parked().copy(runningBgCount = 1, runningBgJobCount = 0)); assertEquals(listOf("session-mark-services"), mark())
    }
    @Test fun aProcessLeftUpUnderAWatchDrawsTheEye() {
        draw(parked().copy(runningBgCount = 1, runningBgJobCount = 0), WatchSessionSummary(listOf(WatchFixture.watch(observer = "s"))))
        assertEquals(listOf("session-mark-watching"), mark())
    }
    @Test fun aSessionQueuedForASlotDrawsTheClock() {
        draw(parked().copy(runState = "QUEUED", status = "QUEUED")); assertEquals(listOf("session-mark-queued"), mark())
    }
    @Test fun sandboxQueueShowsTheClockAndLineAndKeepsTheWatchEye() {
        val queued = parked().copy(phase = "IDLE", released = false, sandboxQueued = true, recapText = "The recap")
        val watching = WatchSessionSummary(listOf(WatchFixture.watch(observer = "s")))
        draw(queued, watching)
        compose.onNodeWithTag("session-state-icon:SANDBOX_QUEUED", useUnmergedTree = true).assertExists()
        assertEquals(listOf("session-mark-watching"), mark())
        val row = compose.onNode(hasText("Row") and hasClickAction()).fetchSemanticsNode().config
        assertEquals("Sandbox waiting for room", row.getOrNull(SemanticsProperties.StateDescription))
        assertEquals("Sandbox waiting for room", line())
        assertEquals(SessionLine.Tone.QUEUED, SessionLine.make(queued, live = true, watching = watching).tone)
    }

    @Test fun approvalTakesTheLineFromTheSandboxQueue() {
        val queued = parked().copy(phase = "IDLE", released = false, sandboxQueued = true, pendingApprovals = 1)
        assertEquals(SessionLine("Waiting for approval", SessionLine.Tone.APPROVAL), SessionLine.make(queued, live = true))
    }

    @Test fun sandboxQueueRequiresTheWireFlagAndAnIdlePhase() {
        val idle = """{"id":"s","phase":"IDLE","released":false,"recapText":"The recap"}"""
        val queued = Wire.json.decodeFromString<DirectorySession>(idle.dropLast(1) + ""","sandboxQueued":true}""")
        assertEquals(SessionDisplayState.Icon.CLOCK, SessionDisplay.state(queued.displayFacts)?.icon)
        val running = queued.copy(phase = "RUNNING", runState = "RUNNING", status = "RUNNING")
        assertEquals(SessionDisplayState.RUNNING, SessionDisplay.state(running.displayFacts))
        assertNotEquals("Sandbox waiting for room", SessionLine.make(running, live = true).text)
        val unqueued = Wire.json.decodeFromString<DirectorySession>(idle.dropLast(1) + ""","sandboxQueued":false}""")
        for (row in listOf(unqueued, Wire.json.decodeFromString<DirectorySession>(idle))) {
            assertEquals(SessionDisplayState.IDLE, SessionDisplay.state(row.displayFacts))
            assertEquals("The recap", SessionLine.make(row, live = true).text)
        }
    }

    @Test fun aQueuedSessionWaitingOnYouDrawsTheAmberDot() {
        draw(parked().copy(runState = "QUEUED", status = "QUEUED", pendingApprovals = 1)); assertEquals(listOf("session-mark-needs-you"), mark())
    }
    @Test fun aFailureIsRed() {
        draw(parked().copy(runState = "FAILED", status = "FAILED", error = "It broke")); assertEquals(listOf("session-mark-failed"), mark())
    }
    @Test fun aFailureAboutToRetryOrOfAnOfflineRunnerIsNot() {
        draw(parked().copy(runState = "FAILED", status = "FAILED", retryAt = Instant.now().plusSeconds(30).toString())); assertEquals(emptyList<String>(), mark())
    }
    @Test fun anOfflineRunnersFailureIsNotRedEither() {
        draw(parked().copy(runState = "FAILED", status = "FAILED", error = "Runner offline")); assertEquals(emptyList<String>(), mark())
    }
    @Test fun aSessionParkedOrFinishedDrawsNothing() {
        draw(parked()); assertEquals(emptyList<String>(), mark())
    }

    /** A row's value is the state its mark leaves out, and its long press is named for a screen reader. */
    @Test fun aScreenReaderHearsTheStateAndTheMenu() {
        draw(parked())
        val row = compose.onNode(hasText("Row") and hasClickAction()).fetchSemanticsNode().config
        assertEquals("Waiting for your reply", row.getOrNull(SemanticsProperties.StateDescription))
        assertEquals("Options for Row", row.getOrNull(SemanticsActions.OnLongClick)?.label)
    }

    /** One line, in the words of what it is doing; in Trash nothing is live. */
    @Test fun theLineIsWhatTheRowIsDoingAndNothingIsLiveInTrash() {
        draw(parked().copy(pendingApprovals = 1)); assertEquals("Waiting for approval", line())
    }
    @Test fun inTrashTheLineIsNotLive() {
        draw(parked().copy(pendingApprovals = 1, lastAssistantText = "The last reply"), deleted = true)
        assertEquals("The last reply", line())
    }

    /** A session held for the Claude region names its machine, on its line (`SessionLine`'s `machine`). */
    @Test fun aHeldSessionNamesItsMachine() {
        val held = parked().copy(runState = "QUEUED", status = "PENDING", error = "CLAUDE_REGION_UNSUPPORTED: Claude Code stopped")
        assertEquals(SessionLine("Anthropic unavailable on HPC", SessionLine.Tone.QUEUED), SessionLine.make(held, live = true, machine = "HPC"))
        assertEquals("with no machine known it is plain Queued", SessionLine(SessionLineCopy.queued, SessionLine.Tone.QUEUED), SessionLine.make(held, live = true))
    }

    /** A member whose project has no row in the list (owner 2026-11-07, option A) leads its second line with its project's
     * abbreviation (owner 2026-11-29, docs/mocks/session-row-project-abbr), before what the session says; a screen reader hears it
     * as the web's hover, progress included. */
    @Test fun aMarkedMemberLeadsItsSecondLineWithItsProjectsAbbreviation() {
        draw(parked().copy(projectMembership = SessionProjectMembership("p1", "Launch day", "OPEN", "TASK"), lastAssistantText = "Checked the index."),
            mark = SessionProjectMark("p1", "Launch day", "OPEN", ProjectTaskCounts(10, 0, 12), 1))
        val chip = compose.onNodeWithTag("session-project-mark:p1", useUnmergedTree = true)
        chip.assert(hasContentDescription("Launch day · 10/12 done · open its sessions"))
        compose.onNode(hasText("LD") and hasAnyAncestor(hasTestTag("session-project-mark:p1")), useUnmergedTree = true).assertExists()
        compose.onAllNodes(hasText("10/12") and hasAnyAncestor(hasTestTag("session-project-mark:p1")), useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithTag("project-progress-chip", useUnmergedTree = true).assertCountEquals(0)
        val line = compose.onNodeWithTag("session-state:s", useUnmergedTree = true).fetchSemanticsNode()
        assertEquals("Checked the index.", line.config[SemanticsProperties.Text].joinToString { it.text })
        val head = chip.fetchSemanticsNode()
        assertTrue("the chip leads the line", head.positionInRoot.x + head.size.width <= line.positionInRoot.x)
        assertEquals("on the second line", line.boundsInRoot.center.y, head.boundsInRoot.center.y, 2f)
        // The row is still the session's: its title, its menu and its state.
        val row = compose.onNode(hasText("Row") and hasClickAction()).fetchSemanticsNode().config
        assertEquals("Options for Row", row.getOrNull(SemanticsActions.OnLongClick)?.label)
        assertEquals("Waiting for your reply", row.getOrNull(SemanticsProperties.StateDescription))
    }

    /** A project the sidebar does not list (a DONE one) is named too; with no count, the hover is the title alone. */
    @Test fun aMarkWithoutProgressStillNamesTheProject() {
        draw(parked(), mark = SessionProjectMark("p1", "Launch", "DONE", null, 0))
        compose.onNode(hasText("L") and hasAnyAncestor(hasTestTag("session-project-mark:p1")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("session-project-mark:p1", useUnmergedTree = true).assert(hasContentDescription("Launch · open its sessions"))
    }

    /** A title with no letter or digit has no abbreviation: the mark says the project's status, as it did before. */
    @Test fun aMarkWithNoAbbreviationSaysTheProjectsStatus() {
        draw(parked(), mark = SessionProjectMark("p1", "—", "DONE", null, 0))
        compose.onNode(hasText("Done") and hasAnyAncestor(hasTestTag("session-project-mark:p1")), useUnmergedTree = true).assertExists()
    }

    @Test fun aRowWithNoMarkDrawsNoChip() {
        draw(parked().copy(projectMembership = SessionProjectMembership("p1", "Launch", "OPEN", "TASK")))
        compose.onAllNodesWithTag("project-progress-chip", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithContentDescription("Launch · open its sessions", useUnmergedTree = true).assertCountEquals(0)
    }

    /** A coordinator a list draws flat says so (Trash, a tag). */
    @Test fun aCoordinatorDrawnFlatSaysSo() {
        draw(parked().copy(projectMembership = SessionProjectMembership("p", role = "COORDINATOR")))
        compose.onNodeWithContentDescription("Project coordinator", useUnmergedTree = true).assertExists()
    }

    @Test fun theTimeIsHowLongTheTurnHasRunOrWhenItWasListed() {
        val now = Instant.parse("2026-10-09T01:00:00Z")
        val running = parked().copy(runState = "RUNNING", status = "RUNNING")
        assertEquals("12m", SessionListTime.format(running.copy(currentTurnStartedAt = "2026-10-09T00:48:00Z"), now))
        assertNull("no start, no time", SessionListTime.format(running.copy(lastTurnAt = "2026-10-09T00:48:00Z"), now))
        assertEquals("the listing, not the last message", "12m ago",
            SessionListTime.format(parked().copy(listedAt = "2026-10-09T00:48:00Z", lastTurnAt = "2026-10-09T00:59:00Z"), now))
        assertEquals("from when it was made", "1h ago", SessionListTime.format(parked().copy(createdAt = "2026-10-09T00:00:00Z"), now))
        // A parked background job or approval-waiting row whose phase is RUNNING still shows its listed time (iOS SessionListTime).
        assertEquals("12m ago", SessionListTime.format(
            parked().copy(phase = "RUNNING", runningBgCount = 1, runningBgJobCount = 1, listedAt = "2026-10-09T00:48:00Z"), now))
        assertEquals("12m ago", SessionListTime.format(
            running.copy(phase = "RUNNING", pendingApprovals = 1, listedAt = "2026-10-09T00:48:00Z"), now))
        assertEquals("12m", SessionListTime.format(
            parked().copy(engineTurnActive = true, currentTurnStartedAt = "2026-10-09T00:48:00Z"), now))
        assertEquals("12m", SessionListTime.format(
            parked().copy(runningSubagentCount = 1, currentTurnStartedAt = "2026-10-09T00:48:00Z"), now))
    }

    @Test fun liveMarkSitsBeforeCreatedTasksOnTheTitleLine() {
        draw(parked().copy(pendingApprovals = 1, createdTasksActive = SessionCreatedTasksActive(2, 0)))
        val live = compose.onNodeWithTag("session-mark-needs-you", useUnmergedTree = true).fetchSemanticsNode()
        val tasks = compose.onNodeWithTag("session-created-tasks", useUnmergedTree = true).fetchSemanticsNode()
        assertTrue("live indicator sits left of created tasks", live.boundsInRoot.right <= tasks.boundsInRoot.left)
    }

    @Test fun aTagsColourIsItsSixDigitsOrGrey() {
        assertEquals(Color(0xFFFF3B30), tagColor("#FF3B30"))
        assertEquals(Color.Gray, tagColor("red"))
        assertEquals(Color.Gray, tagColor(null))
    }

    @Test fun unsentDraftShowsNeutralPillAndKeepsNeedsYouChip() {
        val waiting = parked().copy(phase = "IDLE", released = false, waitingOn = "PERSON", pendingApprovals = 1, recapText = "Old recap")
        draw(waiting, draft = SessionDraftPreview("Merge into main to upgrade"))
        compose.onNodeWithTag("session-draft-pill:s", useUnmergedTree = true).assertExists()
        val draftNode = compose.onNodeWithTag("session-draft:s", useUnmergedTree = true).fetchSemanticsNode()
        assertEquals("Merge into main to upgrade", draftNode.config[SemanticsProperties.Text].joinToString { it.text })
        compose.onAllNodesWithTag("session-state:s", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("session-mark:NEEDS_YOU", useUnmergedTree = true).assertExists()
        val row = compose.onNode(hasText("Row") and hasClickAction()).fetchSemanticsNode().config
        assertTrue(row.getOrNull(SemanticsProperties.StateDescription).orEmpty().contains("Draft: Merge into main to upgrade"))
    }

    @Test fun trashRowSuppressesComposerDraft() {
        draw(parked().copy(recapText = "Old recap"), deleted = true, draft = SessionDraftPreview("Hidden in trash"))
        compose.onAllNodesWithTag("session-draft-pill:s", useUnmergedTree = true).assertCountEquals(0)
        assertEquals("Old recap", line())
    }
}
