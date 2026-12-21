package io.orbitd.android.projects

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.landing.LandingAuthorities
import io.orbitd.android.core.landing.LandingPolicyCopy
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.runtime.CompositionLocalProvider
import io.orbitd.android.core.landing.ProjectLandingPolicyInput
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Compose UI tests for the Phase 3 Start Card (`docs/design/start-card-system.md` §5,
 * `agent-first-landing.md` §11.2, mockup `02-start-card-landing-policy.png`):
 * single-row settings, zero sub-row badges/Wiki chip outside an open editor, in-place
 * Landing policy editor with verified Repo Wiki chip strictly inside the open editor, and
 * landingPolicy sealed on Start.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1200dp")
class StartCardLandingPolicyTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val tag = "start-policy"
    private val seal = "a1b2c3d4e5f6" + "0".repeat(52)

    private val criteria = listOf(
        StartCriterion(1, "Landing policy seals at project start."),
        StartCriterion(2, "Independent Policy Agent verifies diffs before main."),
    )
    private val plan = StartProjectCopy.PlanView(
        count = 5,
        levels = listOf(
            listOf(StartProjectCopy.LevelTask("t1", "T1", "T1 · Policy schema & API", now = true, you = false)),
            listOf(StartProjectCopy.LevelTask("t2", "T2", "T2 · Policy Agent prompt", now = true, you = false)),
        ),
        startsNow = listOf("T1", "T2"),
    )

    @Test fun singleRowSettingsKeepWikiChipStrictlyInsideOpenPolicyEditorAndSealOnStart() {
        val proposed = "• Stage T1–T3 together, then T4–T5.\n• Verify web typecheck, vitest, copy check, and browser visual check."
        val request = StartProjectCopy.Request(
            settings = StartProjectCopy.Settings(
                line = null,
                projectBranchName = null,
                maxConcurrentTasks = 3,
                mergeCheckCommand = null,
                upstreamRef = "refs/heads/main",
                landingPolicy = ProjectLandingPolicyInput(
                    upstreamRef = "refs/heads/main",
                    authority = LandingAuthorities.AUTOMATIC,
                    policyText = proposed,
                ),
                verifiedWikiGuideCount = 2,
            ),
            why = "Grounded in repo testing guides.",
            criteriaDigest = seal,
        )
        var submittedBody: JsonObject? = null

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    var draft by remember { mutableStateOf(StartProjectCopy.Draft.of(request.settings)) }
                    Box(Modifier.fillMaxSize()) {
                        StartProjectCard(
                            projectId = "proj-1",
                            projectTitle = "Agent-First Landing",
                            asked = true,
                            askedAgo = "4m ago",
                            request = request,
                            criteria = criteria,
                            plan = plan,
                            hasCoordinator = true,
                            escalationSeconds = 7200,
                            draft = draft,
                            onDraft = { draft = it },
                            standing = StartProjectCopy.Standing.LIVE,
                            enabled = true,
                            starting = false,
                            error = null,
                            tag = tag,
                            startTag = "$tag-confirm",
                            onStart = { submittedBody = StartProjectCopy.body(request, draft, "item-1") },
                            onViewTasks = {},
                            onChatAbout = {},
                        )
                    }
                }
            }
        }
        compose.waitForIdle()

        // 1. COMES TO YOU block + single-row values while collapsed
        compose.onNodeWithTag("$tag-comes-to-you-text").performScrollTo().assertTextEquals(LandingPolicyCopy.startComesToYou)
        compose.onNodeWithTag("$tag-lands-into-value", useUnmergedTree = true).performScrollTo().assertTextEquals("main")
        compose.onNodeWithTag("$tag-into-main-value", useUnmergedTree = true).performScrollTo()
            .assertTextEquals(LandingPolicyCopy.startAutomaticWhenPolicyPasses)
        compose.onNodeWithTag("$tag-landing-policy-value", useUnmergedTree = true).performScrollTo()
            .assertTextEquals(LandingPolicyCopy.startPolicyProposed)
        compose.onNodeWithTag("$tag-at-most", useUnmergedTree = true).performScrollTo().assertTextEquals("3 tasks at a time")

        // 2. Strictly ZERO Wiki chip or editor hint outside the open editor (start-card-system.md §5)
        compose.onNodeWithTag("$tag-landing-policy-wiki-chip").assertDoesNotExist()
        compose.onNodeWithTag("$tag-landing-policy-hint").assertDoesNotExist()
        compose.onNodeWithTag("$tag-landing-policy-editor").assertDoesNotExist()

        // 3. Footer retains shared structure naming criteria & landing policy
        compose.onNodeWithTag("$tag-caption").assertTextEquals("Starts T1 and T2 now · confirms these 2 criteria & landing policy · seal a1b2c3d4e5f6")

        // 4. Open Landing policy in-place editor -> verified Wiki chip + editable rules + hint appear inside
        compose.onNodeWithTag("$tag-landing-policy").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag-landing-policy-editor").assertExists()
        compose.onNodeWithTag("$tag-landing-policy-wiki-chip").performScrollTo().assertExists()
        compose.onNodeWithText(LandingPolicyCopy.groundedInWikiGuides(2)).assertExists()
        compose.onNodeWithTag("$tag-landing-policy-hint").performScrollTo().assertTextEquals(LandingPolicyCopy.startPolicyEditorHint)

        // 5. Editing rules flips value from Proposed -> Custom
        compose.onNodeWithTag("$tag-landing-policy-input").performScrollTo().performTextReplacement("Custom strict policy for main.")
        compose.waitForIdle()
        compose.onNodeWithTag("$tag-landing-policy-value", useUnmergedTree = true).assertTextEquals(LandingPolicyCopy.startPolicyCustom)

        // 6. Opening Into main closes Landing policy editor (only one editor open at a time) and lets owner pick Ask me
        compose.onNodeWithTag("$tag-into-main").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag-landing-policy-editor").assertDoesNotExist()
        compose.onNodeWithTag("$tag-landing-policy-wiki-chip").assertDoesNotExist()
        compose.onNodeWithTag("$tag-into-main:ASK_OWNER").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag-into-main-value", useUnmergedTree = true)
            .assertTextEquals(LandingPolicyCopy.startAskMeBeforeMerging)

        // 7. Press Start -> body seals the edited landingPolicy
        compose.onNodeWithTag("$tag-confirm").performClick()
        compose.waitForIdle()
        val lp = submittedBody!!.obj("landingPolicy")!!
        assertEquals("ASK_OWNER", lp.text("authority"))
        assertEquals("Custom strict policy for main.", lp.text("policyText"))
        assertEquals("refs/heads/main", lp.text("upstreamRef"))
    }

    /** The panel in Chinese: the landing words are the catalog's `projects.landingStart…`, the shared rows `startRun…`, and the
     * footer the web's `startBarCaption` with the policy. */
    @Test fun thePanelReadsInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val settings = StartProjectCopy.Settings(line = null, projectBranchName = null, maxConcurrentTasks = 3, mergeCheckCommand = null,
            upstreamRef = "refs/heads/main", landingPolicy = ProjectLandingPolicyInput(upstreamRef = "refs/heads/main",
                authority = LandingAuthorities.AUTOMATIC, policyText = "• Verify."), verifiedWikiGuideCount = 2)
        val draft = StartProjectCopy.Draft.of(settings)
        val policy = draft.landingPolicy!!
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalOrbitL10n provides zh) {
                    OrbitTheme(darkTheme = false) {
                        Box(Modifier.fillMaxSize()) {
                            StartLandingPolicySettings(policy, plan, hasCoordinator = false, draft = draft, onDraft = {}, editable = true,
                                tag = tag, branches = null, lastChoice = null)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("$tag-comes-to-you-text").assertTextEquals(zh.t(Projects.landingStartComesToYouPolicy))
        compose.onNodeWithTag("$tag-opens").assertTextEquals(zh.t(Projects.startOpensCoordinator))
        compose.onNodeWithTag("$tag-into-main-value", useUnmergedTree = true).assertTextEquals(zh.t(Projects.landingStartAuthorityAutomaticValue))
        compose.onNodeWithTag("$tag-landing-policy-value", useUnmergedTree = true).assertTextEquals(zh.t(Projects.landingStartPolicyProposed))
        compose.onNodeWithTag("$tag-at-most", useUnmergedTree = true).assertTextEquals(zh.t(Projects.startRunCountAtATime, mapOf("count" to 3)))
        compose.onNodeWithText(zh.t(Projects.landingIntoBranch, mapOf("branch" to "main"))).assertExists()
        assertNotEquals(LandingPolicyCopy.startComesToYou, zh.t(Projects.landingStartComesToYouPolicy))

        assertEquals("Starts T1 and T2 now · confirms these 2 criteria & landing policy · seal abc",
            StartLandingPolicy.barCaption(false, listOf("T1", "T2"), 2, "abc"))
        assertEquals("Opens a coordinator · confirms this criterion & landing policy", StartLandingPolicy.barCaption(true, emptyList(), 1, "abc"))
        assertEquals(listOf(zh.t(Projects.startBarStartsNow, mapOf("tasks" to "T1" + zh.t(Sessions.ownerRequestListLast) + "T2")),
            zh.t(Projects.startBarConfirmsPolicy, mapOf("count" to 2)), zh.t(Projects.startBarSeal, mapOf("seal" to "abc"))).joinToString(" · "),
            StartLandingPolicy.barCaption(false, listOf("T1", "T2"), 2, "abc", zh))
        assertEquals(zh.t(Projects.landingStartLandingPolicy) to zh.t(Projects.landingStartPolicyProposed),
            StartLandingPolicy.rowLabelAndValue(StartLandingPolicy.Row.LANDING_POLICY, draft, policy, zh))
    }
}
