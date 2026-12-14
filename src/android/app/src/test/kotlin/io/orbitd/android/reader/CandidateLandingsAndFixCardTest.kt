package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.cards.LandingFixCardView
import io.orbitd.android.core.cards.CardFamily
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.landing.*
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Compose UI tests for the upgraded `LandingFixCardView` with `AGENT_CHECK` failure screenshots (§11.3). The Landings Window
 * `CandidateReceiptCard` these tests once covered is gone: nothing drew it, and the chat card carries its evidence row now.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1600dp")
class CandidateLandingsAndFixCardTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val now = Instant.parse("2026-12-07T14:20:00Z")

    @Test fun upgradedLandingFixCardDisplaysAgentCheckFailureAndScreenshotEvidence() {
        val fixTurnText = """
            Orbit could not land your work for "Web Settings & Start UI" into main (candidate 35Cand001).

            Failing runtime verifier check(s):
            - Browser visual check · Mobile 375px (FAILED): Horizontal overflow on policy box (+28px) in LandingPolicyCard.

            Copied verifier evidence attached to this turn (readable via file_fetch):
            - mobile-375px-overflow.png — Annotated failing element attached to fix turn (image/png, fileId: 35ShotId1, step: Browser visual check · Mobile 375px)

            Nothing was merged. main is unchanged.

            Fix it on your own branch, in this checkout:
            1. Address the failure above and verify your fix locally.
            2. Commit your fix, then end your turn.

            Orbit will automatically stage your new commit and create the next landing candidate generation. Do not push main.
            If this is not yours to fix, end your turn without committing and say why; the project coordinator will take over.
            The full record: landing 35LandSess1.
        """.trimIndent()
        val card = InteractionCard(
            key = "landing-fix:1",
            family = CardFamily.EXCEPTION,
            title = "Landing fix",
            source = buildJsonObject { put("text", fixTurnText) },
            sessionId = "sess-author",
            objectId = "1",
            binding = "b1",
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        LandingFixCardView(card, event = null)
                    }
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithTag("landing-fix:1:kind").assertTextEquals("Agent check failed")
        compose.onNodeWithTag("landing-fix:1:agent-check:0").assertExists()
        compose.onNodeWithTag("landing-fix:1:evidence:0:name").assertTextEquals("mobile-375px-overflow.png")
    }
}
