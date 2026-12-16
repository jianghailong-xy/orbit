package io.orbitd.android.reader

import android.graphics.Bitmap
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.core.landing.*
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.time.Instant
import org.junit.Rule
import org.junit.Test

/**
 * Emulator frames of the conversation's compact landing card (board docs/mocks/landing-card-compact-popup): verifying with the
 * running check named, quiet, ready to merge, blocked, landed, the Details sheet opened over the chat, and the full card as the
 * project page draws it. Sample project
 * "Acme Notes". Saved into the app's files under `landing-compact-shots/`, taken out with `run-as`.
 */
class LandingCompactShotsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val now = Instant.parse("2026-12-14T06:06:00Z")
    private val card = "inline-landing:cand-sync"

    private fun step(id: String, name: String, command: String?, status: String, start: String?, end: String?, summary: String? = null) =
        ProjectLandingPlanStep(
            id = id, kind = if (command != null) LandingPlanStepKinds.SHELL else LandingPlanStepKinds.AGENT_CHECK, name = name,
            spec = command?.let { InspectionStepSpec(kind = "SHELL", command = it) }, status = status, summary = summary,
            verifierSessionId = if (command == null) "sess-verifier-$id" else null, startedAt = start, finishedAt = end)

    private fun candidate(state: String, unit: String = LandingPlanStepStatuses.RUNNING, apk: String = LandingPlanStepStatuses.RUNNING,
                          copy: String = LandingPlanStepStatuses.RUNNING, quiet: Boolean = false, failureCode: String? = null) =
        ProjectLandingCandidate(
            id = "cand-sync", projectId = "acme-notes", sourceTaskIds = listOf("t1", "t2", "t3"), upstreamRef = "refs/heads/main",
            baseSha = "1f0b9d3aa", candidateTreeSha = "7c41e2a99", state = state, policySessionId = "sess-policy",
            landedSha = if (state == LandingCandidateStates.LANDED) "3f1c2a988" else null,
            quiet = quiet, quietSeconds = if (quiet) 1_080 else null, failureCode = failureCode,
            createdAt = "2026-12-14T06:00:00Z",
            settledAt = if (state == LandingCandidateStates.LANDED) "2026-12-14T06:08:14Z" else null,
            plan = ProjectLandingPlan(
                rationale = "Three tasks touch the sync badge, its settings screen and the shared sync model. Typecheck, unit tests " +
                    "and the Android build cover the shared code; an agent check reviews the settings copy.",
                steps = listOf(
                    step("tc", "Typecheck", "npm run typecheck", LandingPlanStepStatuses.PASSED, "2026-12-14T06:00:10Z", "2026-12-14T06:00:52Z"),
                    step("unit", "Unit tests", "npm test", unit, "2026-12-14T06:00:52Z",
                        if (unit == LandingPlanStepStatuses.RUNNING) null else "2026-12-14T06:02:40Z",
                        if (unit == LandingPlanStepStatuses.FAILED) "2 failed: SyncBadge shows the stale count after a resume" else null),
                    step("apk", "Android build", "./gradlew assembleDebug", apk, "2026-12-14T06:00:52Z",
                        if (apk == LandingPlanStepStatuses.RUNNING) null else "2026-12-14T06:03:57Z"),
                    step("copy", "Review the sync settings copy", null, copy, "2026-12-14T06:04:48Z",
                        if (copy == LandingPlanStepStatuses.RUNNING) null else "2026-12-14T06:05:28Z",
                        if (copy == LandingPlanStepStatuses.PASSED) "Copy matches the design; no truncation at 320 pt." else null),
                ),
            ),
        )

    private fun show(candidate: ProjectLandingCandidate, compact: Boolean = true) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp)) {
                            Text("Coordinator", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(bottom = 12.dp))
                            Text("Submitted the three sync badge tasks for landing.", modifier = Modifier.padding(bottom = 8.dp))
                            InlineLandingCandidateCard(
                                candidate = candidate, now = now, hasCoordinator = true, compact = compact,
                                onApprove = { null }, onDecline = { _, _, _ -> null }, onCancel = { null },
                            )
                            Text("I'll tell you when it lands.", modifier = Modifier.padding(top = 12.dp))
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun shots() {
        compose.waitForIdle(); SystemClock.sleep(3_000)
        val passed = LandingPlanStepStatuses.PASSED
        show(candidate(LandingCandidateStates.VERIFYING))
        capture("1-verifying", "$card:compact")
        compose.onNodeWithTag("$card:details").performClick()
        capture("1b-verifying-details", "$card:details-sheet")
        closeSheet()

        show(candidate(LandingCandidateStates.VERIFYING, unit = passed, apk = passed, quiet = true))
        capture("2-quiet", "$card:compact")

        show(candidate(LandingCandidateStates.AWAITING_OWNER, unit = passed, apk = passed, copy = passed))
        capture("3-ready-to-merge", "$card:approve")
        compose.onNodeWithTag("$card:details").performClick()
        capture("3b-ready-to-merge-details", "$card:details-sheet")
        closeSheet()

        show(candidate(LandingCandidateStates.FAILED, unit = LandingPlanStepStatuses.FAILED, apk = passed, copy = LandingPlanStepStatuses.CANCELLED,
            failureCode = "STEP_FAILED"))
        capture("4-blocked", "$card:compact")

        show(candidate(LandingCandidateStates.LANDED, unit = passed, apk = passed, copy = passed))
        capture("5-landed", "$card:compact")
        compose.onNodeWithTag("$card:details").performClick()
        capture("5b-landed-details", "$card:details-sheet")
        closeSheet()

        // The full card as the project page draws it, at a phone's width.
        show(candidate(LandingCandidateStates.VERIFYING), compact = false)
        capture("6-full-verifying", "$card:title")
        show(candidate(LandingCandidateStates.AWAITING_OWNER, unit = passed, apk = passed, copy = passed), compact = false)
        capture("7-full-ready-to-merge", "$card:approve")
        show(candidate(LandingCandidateStates.FAILED, unit = LandingPlanStepStatuses.FAILED, apk = passed, copy = LandingPlanStepStatuses.CANCELLED,
            failureCode = "STEP_FAILED"), compact = false)
        capture("8-full-blocked", "$card:title")
        show(candidate(LandingCandidateStates.LANDED, unit = passed, apk = passed, copy = passed), compact = false)
        capture("9-full-landed", "$card:title")
    }

    /** Back closes the Details sheet, so its scrim does not dim the next frame. */
    private fun closeSheet() {
        instrumentation.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("$card:details-sheet", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
        SystemClock.sleep(800)
    }

    /** Waits until the frame holds what it is meant to show ([tag]), then takes the whole screen. */
    private fun capture(name: String, tag: String) {
        compose.waitUntil(20_000) {
            runCatching { compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() || error("no $tag") }
                .getOrDefault(false)
        }
        compose.waitForIdle()
        // A system ANR dialog from another app on the shared emulator would cover the frame.
        instrumentation.uiAutomation.executeShellCommand("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS").close()
        SystemClock.sleep(1_500)
        var bitmap: Bitmap? = null
        repeat(5) { if (bitmap == null) { bitmap = instrumentation.uiAutomation.takeScreenshot(); if (bitmap == null) SystemClock.sleep(1_000) } }
        val shot = bitmap ?: error("no screenshot for $name")
        val directory = File(compose.activity.filesDir, "landing-compact-shots").also { it.mkdirs() }
        File(directory, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}
