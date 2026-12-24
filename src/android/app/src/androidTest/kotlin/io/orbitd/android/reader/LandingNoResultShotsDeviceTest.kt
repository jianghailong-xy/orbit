package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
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
 * Emulator frames of the chat landing card's check left without a result, the board's states (docs/mocks/landing-card-needs-owner-native,
 * part 5 Android, step 1): verifying with a coordinator, the coordinator holding the review, the owner holding it, no coordinator;
 * plus the folded note opened and the evidence row. Sample project "Acme Notes" as on the board. Saved into the app's files under
 * `landing-no-result-shots/`, taken out with `run-as`.
 */
class LandingNoResultShotsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val now = Instant.parse("2026-12-14T06:06:00Z")
    private val card = "inline-landing:cand-sync"
    private val mac = "$card:steps:mac"

    private fun shell(id: String, name: String, command: String, start: String, end: String) = ProjectLandingPlanStep(
        id = id, kind = LandingPlanStepKinds.SHELL, name = name, spec = InspectionStepSpec(kind = "SHELL", command = command),
        status = LandingPlanStepStatuses.PASSED, startedAt = start, finishedAt = end)

    private fun candidate(state: String, holder: String? = null, copyPassed: Boolean = false, copyEvidence: List<String> = emptyList()) =
        ProjectLandingCandidate(
            id = "cand-sync", projectId = "acme-notes", sourceTaskIds = listOf("t1"), upstreamRef = "refs/heads/main",
            baseSha = "1f0b9d3aa", candidateTreeSha = "7c41e2a99", state = state, reviewHolder = holder, policySessionId = "sess-policy",
            createdAt = "2026-12-14T06:00:00Z",
            plan = ProjectLandingPlan(
                rationale = "One task touches the macOS menu bar and the sync settings screen. Typecheck, unit tests and the Android " +
                    "build cover the shared code; two agent checks cover the Mac menu bar and the settings copy.",
                steps = listOf(
                    shell("tc", "Typecheck", "npm run typecheck", "2026-12-14T06:00:10Z", "2026-12-14T06:00:52Z"),
                    shell("unit", "Unit tests", "npm test", "2026-12-14T06:00:52Z", "2026-12-14T06:02:40Z"),
                    shell("apk", "Android build", "./gradlew assembleDebug", "2026-12-14T06:00:52Z", "2026-12-14T06:03:57Z"),
                    ProjectLandingPlanStep(
                        id = "mac", kind = LandingPlanStepKinds.AGENT_CHECK, name = "Check the menu bar sync badge on macOS",
                        status = LandingPlanStepStatuses.NEEDS_OWNER, verifierSessionId = "sess-verifier-mac",
                        summary = "Couldn't run: this verifier has no Mac to reach (the step needs os:darwin), so the menu bar was " +
                            "never opened. Nothing on macOS was checked; a person or a Mac verifier has to run it.",
                        evidenceFileIds = listOf("mac-note-1", "mac-note-2"),
                        startedAt = "2026-12-14T06:01:00Z", finishedAt = "2026-12-14T06:05:10Z",
                    ),
                    ProjectLandingPlanStep(
                        id = "copy", kind = LandingPlanStepKinds.AGENT_CHECK, name = "Review the sync settings copy",
                        status = if (copyPassed) LandingPlanStepStatuses.PASSED else LandingPlanStepStatuses.RUNNING,
                        verifierSessionId = "sess-verifier-copy",
                        summary = if (copyPassed) "Copy matches the design; no truncation at 320 pt." else null,
                        evidenceFileIds = copyEvidence,
                        startedAt = "2026-12-14T06:04:48Z", finishedAt = if (copyPassed) "2026-12-14T06:07:28Z" else null,
                    ),
                ),
            ),
        )

    /** A stand-in screenshot: a stored picture is all the row needs to draw a tile. */
    private fun picture(color: Int): LandingEvidencePicture {
        val bitmap = Bitmap.createBitmap(320, 200, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).apply {
            drawColor(0xFFF2F4F7.toInt())
            drawRect(24f, 24f, 296f, 64f, Paint().apply { this.color = color })
            drawRect(24f, 84f, 220f, 104f, Paint().apply { this.color = 0xFFCBD2DC.toInt() })
            drawRect(24f, 120f, 260f, 140f, Paint().apply { this.color = 0xFFCBD2DC.toInt() })
        }
        val png = java.io.ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return LandingEvidencePicture(bitmap.asImageBitmap(), "sync-settings-320pt.png", "image/png", png)
    }

    /** Only the copy check's two screenshots are stored pictures; the Mac check's files are text notes. */
    private val load: suspend (String) -> LandingEvidencePicture? = { id ->
        when (id) {
            "copy-1" -> picture(0xFF2F6FEB.toInt())
            "copy-2" -> picture(0xFF1F883D.toInt())
            else -> null
        }
    }

    private fun show(candidate: ProjectLandingCandidate, hasCoordinator: Boolean) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp)) {
                            Text("Coordinator", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(bottom = 12.dp))
                            Text("Submitted the sync badge task for landing.", modifier = Modifier.padding(bottom = 8.dp))
                            InlineLandingCandidateCard(candidate = candidate, now = now, hasCoordinator = hasCoordinator, loadEvidence = load)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun shots() {
        compose.waitForIdle(); SystemClock.sleep(3_000)
        // ② Verifying in a project with a coordinator: "No result from the verifier yet", the note folded.
        show(candidate(LandingCandidateStates.VERIFYING), hasCoordinator = true)
        capture("2-verifying-with-coordinator", "$mac:no-result")
        compose.onNodeWithTag("$mac:verifier-note").performScrollTo().performClick()
        capture("2b-verifying-with-coordinator-note-open", "$mac:verifier-note:body")

        // ③ The coordinator holds the review: the same row, its words say so.
        show(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR, copyPassed = true), hasCoordinator = true)
        capture("3-coordinator-holds", "$mac:no-result")

        // ④ The owner holds it: amber ◆, "Needs a decision", the whole note; no tile for the text notes.
        show(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.OWNER, copyPassed = true), hasCoordinator = true)
        capture("4-owner-holds", "$mac:needs-decision")

        // ④ No coordinator, still verifying: the owner decides the same way.
        show(candidate(LandingCandidateStates.VERIFYING), hasCoordinator = false)
        capture("4b-no-coordinator", "$mac:needs-decision")

        // Evidence row: the copy check's two screenshots, same text, one tile "+1"; nothing for the Mac check's notes.
        show(candidate(LandingCandidateStates.VERIFYING, copyPassed = true, copyEvidence = listOf("copy-1", "copy-2")), hasCoordinator = true)
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("$card:evidence:copy").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("$card:evidence").performScrollTo()
        capture("5-evidence-row", "$card:evidence:copy")
    }

    /** Waits until the frame holds what it is meant to show ([tag]), then takes the whole screen. */
    private fun capture(name: String, tag: String) {
        compose.waitUntil(20_000) {
            runCatching { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() || error("no $tag") }.getOrDefault(false)
        }
        runCatching { compose.onNodeWithTag(tag).performScrollTo() }
        compose.waitForIdle()
        SystemClock.sleep(1_200)
        var bitmap: Bitmap? = null
        repeat(5) { if (bitmap == null) { bitmap = instrumentation.uiAutomation.takeScreenshot(); if (bitmap == null) SystemClock.sleep(1_000) } }
        val shot = bitmap ?: error("no screenshot for $name")
        val directory = File(compose.activity.filesDir, "landing-no-result-shots").also { it.mkdirs() }
        File(directory, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}
