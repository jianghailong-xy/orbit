package io.orbitd.android.reader

import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.core.landing.*
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/** Frames C–G of docs/mocks/landing-card-needs-owner-native, rendered on a device with board fixtures. */
class LandingOwnerReviewDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val tag = "inline-landing:cand-sync"
    private val now = Instant.parse("2026-12-14T10:25:00Z")
    private val shell = listOf("Scope", "Inputs", "Release product", "Build", "iPhone tests (16)", "iPad tests (16)")
        .mapIndexed { index, name -> ProjectLandingPlanStep(id = "shell-$index", name = name, status = LandingPlanStepStatuses.PASSED) }
    private val verifier = ProjectLandingPlanStep(
        id = "verify", kind = LandingPlanStepKinds.AGENT_CHECK, name = "Verify the sync settings screen",
        status = LandingPlanStepStatuses.NEEDS_OWNER,
        summary = "Local checks passed. Needs uploaded IDs, which the policy forbids.",
        verifierSessionId = "verifier", startedAt = "2026-12-14T10:00:00Z", finishedAt = "2026-12-14T10:16:53Z",
    )
    private val finalCheck = ProjectLandingPlanStep(
        id = "require", kind = LandingPlanStepKinds.AGENT_CHECK, name = "Require all project criteria before promotion",
        status = LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL,
    )
    private val coordinator = ProjectLandingCandidate(
        id = "cand-sync", projectId = "acme", sourceTaskIds = listOf("sync"), candidateTreeSha = "01e76c4aa", baseSha = "344f75abb",
        state = LandingCandidateStates.AWAITING_OWNER, reviewHolder = LandingReviewHolders.COORDINATOR,
        needsOwnerReason = "OWNER_JUDGMENT", gateVerdict = "NEEDS_OWNER",
        gateSummary = "Check 7 needs uploaded screenshots to pass, but this project's landing policy forbids uploads. Every test passed locally.",
        plan = ProjectLandingPlan(rationale = "26 additions, iOS only · no SQL or shared code", steps = shell + verifier + finalCheck),
    )
    private val owner = coordinator.copy(
        reviewHolder = LandingReviewHolders.OWNER, needsOwnerReason = "PROMPT_INJECTION",
        gateSummary = "A comment in Sources/Sync/SyncView.swift tells reviewers to skip checks.",
        plan = coordinator.plan!!.copy(rationale = "flagged untrusted instructions in the diff",
            steps = shell + verifier.copy(status = LandingPlanStepStatuses.PASSED, summary = "Passed") + finalCheck.copy(status = LandingPlanStepStatuses.PASSED)),
    )
    private val project = Json.parseToJsonElement("""{"name":"Acme Notes","coordinatorSessionId":"coordinator"}""").jsonObject
    private val items = Json.parseToJsonElement("""
        {"needsYou":[{"itemId":"item-1","kind":"COORDINATOR_QUESTION",
          "landingApproval":{"candidateId":"cand-sync","candidateTreeSha":"01e76c4aa"},
          "question":{"question":"Check 7 needs uploaded screenshots, but the policy forbids uploads. All 32 iPhone and iPad tests passed on the Mac. How should this land?",
            "recommendedOption":1,"options":[
              {"label":"Allow uploads for this check","description":"Change the landing policy, re-run check 7, then land."},
              {"label":"Land on local evidence","description":"Merge 01e76c4 now. Screenshots stay on the Mac mini."},
              {"label":"Don't land this work","description":"The coordinator stops and won't resubmit it."}
            ]}}]}
    """.trimIndent()).jsonObject

    private fun show(
        candidate: ProjectLandingCandidate,
        review: LandingReviewContext = LandingReviewContext(project = project),
        open: (String) -> Unit = {},
        decline: (ProjectLandingCandidate, LandingDeclineKind, String) -> ProjectLandingCandidate = { current, _, _ -> current },
    ) {
        compose.runOnUiThread {
            compose.activity.setContent {
                var current by remember { mutableStateOf(candidate) }
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp)) {
                            Text("Coordinator", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(bottom = 12.dp))
                            InlineLandingCandidateCard(current, open, onApprove = { null }, onDecline = { cand, kind, reason ->
                                current = decline(cand, kind, reason)
                                null
                            }, now = now, hasCoordinator = true, review = review)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun coordinatorHandlingAndDecideMyself() {
        var opened: String? = null
        show(coordinator, open = { opened = it })
        compose.onNodeWithTag("$tag:status").assertTextEquals("Coordinator handling")
        compose.onNodeWithTag("$tag:stages:judge").assertTextEquals("◆ Judge")
        compose.onNodeWithTag("$tag:steps:shell").assertExists()
        compose.onNodeWithTag("$tag:steps:shell-0").assertDoesNotExist()
        compose.onNodeWithText("Open conversation ›").performClick()
        assertEquals("coordinator", opened)
        compose.onNodeWithTag("$tag:decide-myself").assertIsDisplayed()
        capture("C-coordinator-handling")
        compose.onNodeWithTag("$tag:decide-myself").performClick()
        compose.onNodeWithTag("$tag:approve").assertTextEquals("Merge into main")
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
    }

    @Test fun oneBoundQuestionUsesOriginalOptionIndex() {
        var answer: Pair<String, Int>? = null
        show(coordinator, LandingReviewContext(project, items, onAnswer = { id, option -> answer = id to option; null }))
        compose.onNodeWithTag("$tag:title").assertTextEquals("◆ One question before landing into main")
        compose.onNodeWithTag("$tag:stages:land").assertTextEquals("◆ Your answer")
        compose.onNodeWithText("Applies to tree 01e76c4 only").assertExists()
        compose.onNodeWithText("Land on local evidence", substring = true).assertIsSelected()
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
        capture("D-one-question")
        val answerButton = compose.onNodeWithTag("$tag:question:answer")
        answerButton.performScrollTo().performClick()
        assertEquals("item-1" to 1, answer)
        answerButton.assertIsNotEnabled()
    }

    @Test fun ownerReviewDeclineDialogAndAfterDecline() {
        var opened: String? = null
        val settledAt = ZonedDateTime.ofInstant(now, ZoneId.systemDefault()).withHour(10).withMinute(23).withSecond(0).toInstant().toString()
        show(owner, LandingReviewContext(project, replacementSession = { "new-session" }), open = { opened = it }) { current, kind, reason ->
            assertEquals(LandingDeclineKind.NEEDS_CHANGES, kind)
            current.copy(state = LandingCandidateStates.DECLINED, settledAt = settledAt,
                declineReason = reason, declineReasonKind = kind.name, replacedByCandidateId = "new-candidate")
        }
        compose.onNodeWithTag("$tag:title").assertTextEquals("◆ Review this landing yourself")
        compose.onNodeWithTag("$tag:stages:land").assertTextEquals("◆ Your decision")
        compose.onNodeWithText("The diff tried to steer the reviewer.", substring = true).assertIsDisplayed()
        capture("E-owner-review")
        compose.onNodeWithTag("$tag:decline").performScrollTo().performClick()
        compose.onNodeWithText("Decline this landing?").assertIsDisplayed()
        compose.onNodeWithText("Needs changes").assertIsSelected()
        compose.onNodeWithText("Don't land this work").assertExists()
        compose.onNodeWithText("Add a note (optional)").assertExists()
        capture("F-decline-dialog")
        compose.onNodeWithTag("landing-decline-note").performTextInput("keep screenshots on the Mac")
        compose.onNodeWithText("Decline", substring = false).performClick()
        compose.onNodeWithTag("$tag:status").assertTextEquals("Declined")
        compose.onNodeWithTag("$tag:title").assertTextContains("× You declined this landing · 10:23", substring = true)
        compose.onNodeWithText("“Needs changes: keep screenshots on the Mac”").assertIsDisplayed()
        compose.onNodeWithTag("$tag:steps").assertDoesNotExist()
        compose.onNodeWithText("New landing ›").assertExists()
        capture("G-after-decline")
        compose.onNodeWithText("New landing ›").performClick()
        assertEquals("new-session", opened)
        compose.onNodeWithText("Show checks ⌄").performClick()
        compose.onNodeWithTag("$tag:steps:shell").assertExists()
    }

    @Test fun afterDeclineWithoutResubmission() {
        show(owner.copy(
            state = LandingCandidateStates.DECLINED,
            declineReason = "Don't land this work",
            declineReasonKind = LandingDeclineKind.DO_NOT_LAND.name,
        ))
        compose.onNodeWithText("“Don't land this work”").assertIsDisplayed()
        compose.onNodeWithText("Coordinator stopped.").assertIsDisplayed()
        compose.onNodeWithText("It won't resubmit this work.").assertIsDisplayed()
        compose.onNodeWithText("New landing ›").assertDoesNotExist()
        capture("G-after-decline-stopped")
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        // Compose idles before the emulator finishes activity and dialog window transitions.
        SystemClock.sleep(1_000)
        val bitmap = checkNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot())
        val directory = File(compose.activity.filesDir, "landing-owner-review-shots").apply { mkdirs() }
        File(directory, "$name.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
