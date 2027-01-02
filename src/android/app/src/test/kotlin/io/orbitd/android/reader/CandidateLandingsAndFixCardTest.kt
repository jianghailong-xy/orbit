package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.cards.LandingFixCardView
import io.orbitd.android.core.cards.CardFamily
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.cards.LandingFixCopy
import io.orbitd.android.core.cards.LandingFixWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.landing.*
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.awaitCancellation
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

    private fun card(): InteractionCard {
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
        return InteractionCard(
            key = "landing-fix:1",
            family = CardFamily.EXCEPTION,
            title = "Landing fix",
            source = buildJsonObject { put("text", fixTurnText) },
            sessionId = "sess-author",
            objectId = "1",
            binding = "b1",
        )

    }

    @Test fun upgradedLandingFixCardDisplaysAgentCheckFailureAndScreenshotEvidence() {
        val card = card()
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        LandingFixCardView(card, event = null, loadEvidence = { awaitCancellation() })
                    }
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithTag("landing-fix:1:kind").assertTextEquals("Agent check failed")
        compose.onNodeWithTag("landing-fix:1:agent-check:0").assertExists()
        // The shared screenshots row, failed, without the conclusion the card already prints above it.
        val row = "landing-fix:1:evidence:Browser visual check · Mobile 375px"
        compose.onNodeWithTag("$row:head").assertContentDescriptionEquals("Failed, Browser visual check · Mobile 375px, 1 screenshot")
        compose.onNodeWithTag("$row:conclusion").assertDoesNotExist()
        compose.onNodeWithText("mobile-375px-overflow.png").assertDoesNotExist()
    }

    /** The card's own words in Chinese — eyebrow, chip, title, foot and the screenshots row — with the turn's lines as written. */
    @Test fun theLandingFixCardReadsInChinese() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val card = card()
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalOrbitL10n provides zh) {
                    OrbitTheme(darkTheme = false) {
                        Column(Modifier.verticalScroll(rememberScrollState())) { LandingFixCardView(card, event = null, loadEvidence = { awaitCancellation() }) }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("landing-fix:1:head").assertTextEquals(zh.t(Projects.landingFixFromOrbitLanding))
        compose.onNodeWithTag("landing-fix:1:kind").assertTextEquals(zh.t(Projects.landingFixAgentCheckFailed))
        compose.onNodeWithTag("landing-fix:1:title").assertTextEquals(LandingFixWords(zh).couldNotLand("main"))
        compose.onNodeWithTag("landing-fix:1:foot").assertTextEquals(zh.t(Projects.landingFixFoot, mapOf("branch" to "main")))
        compose.onNodeWithText(zh.t(Projects.landingCardAgentBadge), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("landing-fix:1:evidence:Browser visual check · Mobile 375px:head").assertContentDescriptionEquals(
            "${zh.t(Projects.landingCardStepFailed)}, Browser visual check · Mobile 375px, ${zh.t(Projects.landingCardScreenshots, mapOf("count" to 1))}")
        assertNotEquals("Agent check failed", zh.t(Projects.landingFixAgentCheckFailed))
        assertNotEquals(LandingFixCopy.couldNotLand("main"), LandingFixWords(zh).couldNotLand("main"))
    }
}
