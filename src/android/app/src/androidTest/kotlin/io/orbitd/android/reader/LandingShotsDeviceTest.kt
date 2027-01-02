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
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.cards.LandingFixCardView
import io.orbitd.android.core.cards.CardFamily
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.ui.OrbitTheme
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import kotlinx.coroutines.awaitCancellation
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test

/**
 * Emulator frames of the landing card's screenshots (board docs/mocks/landing-card-screenshots, parts 1, 3, 5 and 9): the rows in every
 * state, and the viewer walked across two checks. `-e theme light|dark`. Saved into the app's files under `landing-shots/<theme>/`,
 * taken out with `run-as`.
 */
class LandingShotsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val theme = InstrumentationRegistry.getArguments().getString("theme") ?: "light"
    private val now = Instant.parse("2026-12-14T06:10:00Z")
    private val evidence = "inline-landing:cand-shots:evidence"

    private val long = "The Save button is cut off at the right edge on a 393 pt wide screen. The board gives the footer 16 pt on both " +
        "sides; the page draws 16 pt on the left and 0 on the right, so the last letters of the label fall under the edge. It happens " +
        "in light and dark, and with the keyboard open. The other footers on this page keep their margins. Steps: open Settings, " +
        "choose Notifications, turn on Quiet hours, and look at the bottom right corner."
    private val short = "The rows line up with the board in light and dark."

    private fun step(id: String, name: String, status: String, summary: String, vararg files: String) = ProjectLandingPlanStep(
        id = id, kind = LandingPlanStepKinds.AGENT_CHECK, name = name, status = status, summary = summary, evidenceFileIds = files.toList(),
        startedAt = "2026-12-14T06:00:10Z", finishedAt = "2026-12-14T06:02:10Z")
    // The plan runs the passed check first; its row still comes after the failed one's.
    private val passed = step("list", "Projects list, light and dark", LandingPlanStepStatuses.PASSED, short, "wide-1", "wide-2")
    private val failed = step("settings", "Settings page matches the board", LandingPlanStepStatuses.FAILED, long, "tall-1", "tall-2", "tall-3")
    private val five = step("states", "Every state of the landing card", LandingPlanStepStatuses.PASSED, short, "tall-1", "tall-2", "wide-1", "tall-3", "wide-2")

    /** A stand-in capture, a desktop page (1440×900) or a phone page (393×852 pt at 2x), its number in the title. */
    private fun picture(id: String): LandingEvidencePicture {
        val wide = id.startsWith("wide")
        val number = id.last().digitToInt()
        val w = if (wide) 1440 else 786
        val h = if (wide) 900 else 1704
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        fun paint(color: Long) = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color.toInt() }
        val dark = number == 2
        val ink = paint(if (dark) 0xFFC9CED5 else 0xFF1F2329)
        val line = paint(if (dark) 0xFF424246 else 0xFFDEE0E3)
        val accent = paint(listOf(0xFF3370FF, 0xFF5B8CFF, 0xFFC2710C)[(number - 1) % 3])
        Canvas(bitmap).apply {
            drawColor(if (dark) 0xFF202023.toInt() else -1)
            if (wide) {
                drawRect(0f, 0f, 260f, 900f, line)
                drawText("Projects $number", 300f, 80f, Paint(ink).apply { textSize = 44f; isFakeBoldText = true })
                repeat(3) { drawRoundRect(300f + it * 370, 130f, 640f + it * 370, 320f, 14f, 14f, if (it == 0) accent else line) }
                repeat(9) { drawRoundRect(300f, 360f + it * 56, 1000f + it * 173 % 380, 380f + it * 56, 6f, 6f, line) }
            } else {
                drawText("9:41", 60f, 72f, Paint(ink).apply { textSize = 32f; isFakeBoldText = true })
                drawText("Settings $number", 40f, 192f, Paint(ink).apply { textSize = 56f; isFakeBoldText = true })
                repeat(9) { drawRoundRect(32f, 240f + it * 148, 754f, 364f + it * 148, 24f, 24f, if (it == 1) accent else line) }
            }
        }
        val png = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return LandingEvidencePicture(bitmap.asImageBitmap(), "$id.png", "image/png", png)
    }

    private fun candidate(vararg steps: ProjectLandingPlanStep) =
        ProjectLandingCandidate(id = "cand-shots", projectId = "acme-notes", sourceTaskIds = listOf("t1"),
            upstreamRef = "refs/heads/main", baseSha = "1f0b9d3aa", candidateTreeSha = "7c41e2a99", state = LandingCandidateStates.AWAITING_OWNER,
            reviewHolder = LandingReviewHolders.OWNER, createdAt = "2026-12-14T06:00:00Z", plan = ProjectLandingPlan(steps = steps.toList()))

    private fun show(vararg steps: ProjectLandingPlanStep, load: suspend (String) -> LandingEvidencePicture? = { picture(it) }) {
        val candidate = candidate(*steps)
        content { InlineLandingCandidateCard(candidate = candidate, now = now, loadEvidence = load) }
    }

    private fun content(card: @androidx.compose.runtime.Composable () -> Unit) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = theme == "dark") {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        key(card) { Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp)) { card() } }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun waitFor(matcher: SemanticsMatcher) =
        compose.waitUntil(30_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    private fun swipe(position: String) {
        compose.onNodeWithTag("image-viewer").performTouchInput { swipeLeft(startX = right * 0.9f, endX = right * 0.1f) }
        waitFor(hasText(position))
    }

    @Test fun shots() {
        compose.waitForIdle(); SystemClock.sleep(3_000)
        show(passed, failed)
        capture("row-1-failed-first", "$evidence:list")
        compose.onNodeWithTag("$evidence:settings:toggle").performScrollTo().performClick()
        capture("row-2-expanded", "$evidence:list")

        show(five, step("wording", "Wording is clear to a new member", LandingPlanStepStatuses.NEEDS_OWNER, short, "tall-3", "wide-2"))
        capture("row-3-five-and-decision", "$evidence:states")
        show(step("sheet", "Policy sheet on a phone", LandingPlanStepStatuses.PASSED, short, "tall-1"),
            step("drive", "Drive opens on a wide window", LandingPlanStepStatuses.PASSED, short, "wide-1"))
        capture("row-4-one-picture", "$evidence:drive")
        show(step("sessions", "Sessions list on a phone", LandingPlanStepStatuses.PASSED, short, "tall-1", "broken-1", "tall-3"),
            five.copy(evidenceFileIds = listOf("tall-1", "tall-2", "broken-2", "wide-1", "wide-2"))) { if (it.startsWith("broken")) throw NetworkException() else picture(it) }
        capture("row-5-failed-download", "$evidence:states")
        show(five) { if (it == "tall-1") picture(it) else awaitCancellation() }
        capture("row-6-loading", "$evidence:states")

        // The viewer, opened at the second picture, then walked across to the next check.
        show(passed, failed.copy(evidenceFileIds = listOf("tall-1", "tall-2", "broken-3"))) { if (it.startsWith("broken")) throw NetworkException() else picture(it) }
        compose.onNodeWithTag("$evidence:settings:picture:1").performScrollTo().performClick()
        waitFor(hasText("2 / 5"))
        capture("viewer-1-opened-at-the-tapped-picture", "image-viewer:image")
        compose.onNodeWithTag("image-viewer:caption:toggle").performClick()
        capture("viewer-2-expanded", "image-viewer:image")
        swipe("3 / 5")
        capture("viewer-3-failed-download", "image-viewer:retry")
        swipe("4 / 5")
        capture("viewer-4-next-check", "image-viewer:image")
        swipe("5 / 5")
        capture("viewer-5-last", "image-viewer:image")

        fixCard()
        capture("fix-card", "landing-fix:1:evidence")
    }

    /** The conversation's compact card, drawn under the coordinator's call: the rows on it, and one tap to the second picture. */
    @Test fun conversationShots() {
        compose.waitForIdle(); SystemClock.sleep(3_000)
        val call = RunEvent("tool_use", 1L, buildJsonObject { put("id", "toolu_1"); put("name", "mcp__orbit__landing_submit_candidate") })
        val result = RunEvent("tool_result", 2L, buildJsonObject {
            put("toolUseId", "toolu_1")
            put("content", """{"projectId":"acme-notes","candidateId":"cand-shots","state":"PREPARING","upstreamRef":"refs/heads/main"}""")
        })
        fun conversation(vararg steps: ProjectLandingPlanStep) {
            val candidate = candidate(*steps)
            val host = LandingCandidateHost(candidates = mapOf(candidate.id to candidate), projectId = "acme-notes", loadEvidence = { picture(it) })
            content {
                CompositionLocalProvider(LocalLandingCandidates provides host) {
                    InlineLandingToolRowView(TranscriptRow(call, result = result), highlighted = false, open = {})
                }
            }
        }
        conversation(passed.copy(evidenceFileIds = emptyList()), failed.copy(evidenceFileIds = emptyList()))
        capture("conversation-1-no-screenshots", "inline-landing:cand-shots:compact")
        conversation(passed, failed)
        capture("conversation-2-screenshots", "inline-landing:cand-shots:compact")
        compose.onNodeWithTag("inline-landing:cand-shots:compact-evidence:settings:picture:1").performScrollTo().performClick()
        waitFor(hasText("2 / 5"))
        capture("conversation-3-viewer-at-the-tapped-picture", "image-viewer:image")
    }

    private fun fixCard() {
        val turn = """
            Orbit could not land your work for "Web Settings" into main (candidate 35Cand001).

            Failing runtime verifier check(s):
            - Settings page matches the board (FAILED): The Save button is cut off at the right edge.

            Copied verifier evidence attached to this turn (readable via file_fetch):
            - tall-1.png — Light (image/png, fileId: tall-1, step: Settings page matches the board)
            - tall-2.png — Dark (image/png, fileId: tall-2, step: Settings page matches the board)

            Nothing was merged. main is unchanged.

            Fix it on your own branch, in this checkout:
            1. Address the failure above and verify your fix locally.
            2. Commit your fix, then end your turn.
        """.trimIndent()
        val card = InteractionCard(key = "landing-fix:1", family = CardFamily.EXCEPTION, title = "Landing fix",
            source = buildJsonObject { put("text", turn) }, sessionId = "sess-author", objectId = "1", binding = "b1")
        content { LandingFixCardView(card, event = null, loadEvidence = { picture(it) }) }
    }

    /** Waits until the frame holds what it is meant to show ([tag]), then takes the whole screen. */
    private fun capture(name: String, tag: String) {
        waitFor(hasTestTag(tag))
        runCatching { compose.onNodeWithTag(tag).performScrollTo() }
        SystemClock.sleep(1_500)
        var bitmap: Bitmap? = null
        repeat(5) { if (bitmap == null) { bitmap = instrumentation.uiAutomation.takeScreenshot(); if (bitmap == null) SystemClock.sleep(1_000) } }
        val shot = bitmap ?: error("no screenshot for $name")
        val directory = File(compose.activity.filesDir, "landing-shots/$theme").also { it.mkdirs() }
        File(directory, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}
