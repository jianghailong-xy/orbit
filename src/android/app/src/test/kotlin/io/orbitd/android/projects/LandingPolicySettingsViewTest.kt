package io.orbitd.android.projects

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.cards.LandingPolicyChangeCard
import io.orbitd.android.cards.OwnerRequestStore
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.cards.OwnerRequestsApi
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Server
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.*
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.runtime.CompositionLocalProvider
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Compose UI & API tests for Project Settings -> `LANDING` (§11.1, D1, R6; mockup
 * `01-settings-before-after.png`) and the new Agent-First Landing API routes.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp")
class LandingPolicySettingsViewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val now = Instant.parse("2026-12-07T16:00:00Z")
    private fun j(text: String) = Json.parseToJsonElement(text).jsonObject

    private fun samplePolicy(
        authority: String = LandingAuthorities.AUTOMATIC,
        guardrails: List<HardGuardrailSpec> = emptyList(),
    ) = ProjectLandingPolicy(
        id = "pol-1",
        projectId = "proj-1",
        upstreamRef = "refs/heads/main",
        authority = authority,
        policyText = "• Batch related UI tasks.\n• Run web typecheck and browser visual check.",
        hardGuardrails = guardrails,
        policyRevision = 1,
        confirmedAt = "2026-12-07T12:00:00Z",
    )

    /** Even with a policy sealed before: Orbit merges nothing in a folder that is not a git repository. */
    @Test fun aFolderThatIsNotAGitRepositoryDrawsNothingAboutLanding() {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            val state = ProjectPageState().apply {
                integration = j("""{"folderNotGit":true,"deliveryMode":"PLATFORM"}""")
                landingPolicy = samplePolicy()
            }
            Column(Modifier.verticalScroll(rememberScrollState())) {
                RunSettingsSection(state, j("""{"id":"proj-1","maxConcurrentTasks":3,"configRevision":"1"}"""), now, true, {}, {}, {})
            }
        } } }
        compose.waitForIdle()
        compose.onNodeWithTag("project-not-git").assertExists()
        compose.onNodeWithTag("project-coordinator").assertExists()
        compose.onNodeWithTag("project-pause").assertExists()
        compose.onAllNodesWithText("Stops new tasks and wake-ups. Running tasks finish.").assertCountEquals(1)
        compose.onNodeWithTag("project-landing-heading").assertDoesNotExist()
        compose.onNodeWithTag("project-line:MAIN").assertDoesNotExist()
    }

    @Test fun settingsShowsLandingSectionWithZeroEscalateAfterAndCollapsedGuardrails() {
        val updates = mutableListOf<UpdateProjectLandingPolicyBody>()
        var currentPolicy by mutableStateOf(samplePolicy())
        val integration = j("""{"repository":"acme/orbit","upstreamRef":"refs/heads/main","escalationSeconds":7200,"branches":{"names":["main","release"],"workspaceName":"ws1"}}""")
        val doc = j("""{"id":"proj-1","maxConcurrentTasks":3,"configRevision":"1"}""")

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    val state = ProjectPageState().apply {
                        this.integration = integration
                        this.landingPolicy = currentPolicy
                    }
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        RunSettingsSection(
                            state = state,
                            doc = doc,
                            now = now,
                            enabled = true,
                            integration = {},
                            stepConcurrency = {},
                            pause = {},
                            updateLandingPolicy = { body ->
                                updates += body
                                currentPolicy = currentPolicy.copy(
                                    upstreamRef = body.upstreamRef ?: currentPolicy.upstreamRef,
                                    authority = body.authority ?: currentPolicy.authority,
                                    policyText = body.policyText ?: currentPolicy.policyText,
                                    hardGuardrails = body.hardGuardrails ?: currentPolicy.hardGuardrails,
                                    policyRevision = currentPolicy.policyRevision + 1,
                                )
                                null
                            },
                        )
                    }
                }
            }
        }
        compose.waitForIdle()

        // 1. LANDING header, Target + transport chip, Into main segmented toggle, Landing policy card, collapsed Hard guardrails (None ›)
        compose.onNodeWithTag("project-landing-heading").assertTextEquals("LANDING")
        compose.onNodeWithTag("project-landing-target-branch").assertTextContains("main", substring = true)
        compose.onNodeWithTag("project-landing-transport-chip", useUnmergedTree = true).assertTextEquals(LandingPolicyCopy.transportDirectPrFallback)
        compose.onNodeWithTag("project-landing-authority:AUTOMATIC", useUnmergedTree = true).assertIsSelected()
        compose.onNodeWithTag("project-landing-policy-badge", useUnmergedTree = true).assertTextEquals(LandingPolicyCopy.yourPolicyBadge)
        compose.onNodeWithTag("project-landing-guardrails-summary", useUnmergedTree = true).assertTextEquals("None ›")
        compose.onNodeWithTag("project-landing-guardrails-editor").assertDoesNotExist()

        // Zero legacy v1 controls in LANDING (no Escalate after, no Landing check 3-way toggle, no Timeout)
        compose.onNodeWithTag("project-escalation").assertDoesNotExist()
        compose.onAllNodesWithText("Escalate after", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("Timeout (seconds)", substring = true).assertCountEquals(0)
        compose.onNodeWithTag("project-landing-check-mode:NONE").assertDoesNotExist()

        // 2. Toggle Into main -> Ask me
        compose.onNodeWithTag("project-landing-authority:ASK_OWNER").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(LandingAuthorities.ASK_OWNER, updates.last().authority)
        compose.onNodeWithTag("project-landing-authority-hint").assertTextEquals(LandingPolicyCopy.askMeHint)

        // 3. Edit landing policy inline and save
        compose.onNodeWithTag("project-landing-policy-edit").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-landing-policy-input").performTextReplacement("Require full Postgres suite on prisma changes.")
        compose.onNodeWithTag("project-landing-policy-save").performClick()
        compose.waitForIdle()
        assertEquals("Require full Postgres suite on prisma changes.", updates.last().policyText)

        // 4. Expand Hard guardrails, enable Require GitHub PR + add shell guardrail, save
        compose.onNodeWithTag("project-landing-guardrails-toggle").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-landing-guardrails-editor").assertExists()
        compose.onNodeWithTag("project-landing-guardrail-pr").performScrollTo().performClick()
        compose.onNodeWithTag("project-landing-guardrail-name").performScrollTo().performTextInput("Smoke check")
        compose.onNodeWithTag("project-landing-guardrail-command").performScrollTo().performTextInput("npm run smoke")
        compose.onNodeWithTag("project-landing-guardrail-add").performScrollTo().performClick()
        compose.onNodeWithTag("project-landing-guardrails-save").performScrollTo().performClick()
        compose.waitForIdle()

        val savedGuardrails = updates.last().hardGuardrails!!
        assertEquals(2, savedGuardrails.size)
        assertTrue(savedGuardrails[0].isRequireGithubPr)
        assertEquals("Smoke check", savedGuardrails[1].name)
        assertEquals("npm run smoke", savedGuardrails[1].command)
        compose.onNodeWithTag("project-landing-transport-chip", useUnmergedTree = true).assertTextEquals(LandingPolicyCopy.transportGithubPr)
    }

    @Test fun projectApiAndOwnerRequestsApiHitAllPhase3LandingRoutes() = runTest {
        val hits = mutableListOf<Triple<HttpMethod, String, String>>()
        val transport = HttpTransport { request ->
            val path = request.api.path.joinToString("/")
            if (request.api.path == listOf("auth", "login")) {
                ApiResponse(200, """{"accessToken":"a","refreshToken":"r","user":{"id":"u1","email":"a@b.c","name":"Owner"}}""".encodeToByteArray())
            } else {
                hits += Triple(request.api.method, path, request.api.body?.decodeToString().orEmpty())
                val body = when {
                    path == "projects/p1/landing-policy" -> """{"id":"pol-1","projectId":"p1","upstreamRef":"refs/heads/main","authority":"AUTOMATIC","policyText":"Rules","hardGuardrails":[],"policyRevision":2,"confirmedAt":"2026-12-07T08:00:00Z"}"""
                    path == "projects/p1/landings" -> """{"projectId":"p1","candidates":[]}"""
                    path.startsWith("projects/p1/landings/c1/") -> """{"id":"c1","projectId":"p1","codebaseId":"cb1","landingId":"l1","serialKey":"k","policyRevision":2,"upstreamRef":"refs/heads/main","state":"LANDING","createdAt":"2026-12-07T08:00:00Z"}"""
                    path == "owner-requests/req-1/apply-landing-policy" -> """{"id":"req-1","kind":"LANDING_POLICY_CHANGE","state":"DONE","title":"Update","createdAt":"2026-12-07T08:00:00Z"}"""
                    else -> "{}"
                }
                ApiResponse(200, body.encodeToByteArray())
            }
        }
        val auth = AuthSession(
            transport,
            object : CredentialStore {
                var saved: StoredSession? = null
                override suspend fun load() = saved
                override suspend fun save(session: StoredSession) { saved = session }
                override suspend fun clear() { saved = null }
            },
            object : InstanceStore {
                override suspend fun load(): String? = null
                override suspend fun save(server: String) {}
            },
            object : SessionDataStore {
                override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
                override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
                override suspend fun clearAll() {}
            },
            "test",
        )
        val handle = auth.login(ServerAddress.parse("https://orbit.example"), "a@b.c", "pw")

        val api = ProjectApi(auth, handle)
        val policy = api.landingPolicy("p1")
        assertEquals("AUTOMATIC", policy.authority)
        api.updateLandingPolicy("p1", UpdateProjectLandingPolicyBody(authority = LandingAuthorities.ASK_OWNER, policyText = "Strict"), "r1")
        api.landings("p1", candidateId = "c1")
        api.approveLandingCandidate("p1", "c1", "tree1234", 2)
        api.declineLandingCandidate("p1", "c1", "Needs changes: Wait for release", LandingDeclineKind.NEEDS_CHANGES)
        api.answerOpenItem("p1", "item1", 2)
        api.cancelLandingCandidate("p1", "c1", "Superseded")

        val ownerApi = OwnerRequestsApi(auth, handle)
        val applied = ownerApi.applyLandingPolicy("req-1")
        assertEquals("DONE", applied.state)

        assertEquals(
            listOf(
                HttpMethod.GET to "projects/p1/landing-policy",
                HttpMethod.PATCH to "projects/p1/landing-policy",
                HttpMethod.GET to "projects/p1/landings",
                HttpMethod.POST to "projects/p1/landings/c1/approve",
                HttpMethod.POST to "projects/p1/landings/c1/decline",
                HttpMethod.POST to "projects/p1/open-items/item1/answer",
                HttpMethod.POST to "projects/p1/landings/c1/cancel",
                HttpMethod.POST to "owner-requests/req-1/apply-landing-policy",
            ),
            hits.map { it.first to it.second },
        )
        assertTrue(hits[3].third.contains("\"candidateTreeSha\":\"tree1234\""))
        assertTrue(hits[3].third.contains("\"policyRevision\":2"))
        assertEquals("""{"reason":"Needs changes: Wait for release","reasonKind":"NEEDS_CHANGES"}""", hits[4].third)
        assertEquals("""{"option":2}""", hits[5].third)
    }

    @Test fun landingPolicyChangeCardShowsDiffAndAppliesViaDedicatedDoor() = runTest {
        val appliedIds = mutableListOf<String>()
        val transport = HttpTransport { request ->
            val path = request.api.path.joinToString("/")
            when {
                request.api.path == listOf("auth", "login") ->
                    ApiResponse(200, """{"accessToken":"a","refreshToken":"r","user":{"id":"u1","email":"a@b.c","name":"Owner"}}""".encodeToByteArray())
                path == "owner-requests/req-lp/apply-landing-policy" -> {
                    appliedIds += "req-lp"
                    ApiResponse(200, """{"id":"req-lp","kind":"LANDING_POLICY_CHANGE","state":"DONE","title":"Add browser check to landing policy","createdAt":"2026-12-07T08:00:00Z"}""".encodeToByteArray())
                }
                else -> ApiResponse(200, "{}".encodeToByteArray())
            }
        }
        val auth = AuthSession(
            transport,
            object : CredentialStore {
                var saved: StoredSession? = null
                override suspend fun load() = saved
                override suspend fun save(session: StoredSession) { saved = session }
                override suspend fun clear() { saved = null }
            },
            object : InstanceStore {
                override suspend fun load(): String? = null
                override suspend fun save(server: String) {}
            },
            object : SessionDataStore {
                override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
                override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
                override suspend fun clearAll() {}
            },
            "test",
        )
        val handle = auth.login(ServerAddress.parse("https://orbit.example"), "a@b.c", "pw")
        val store = OwnerRequestStore(auth, handle, this)

        var req by mutableStateOf(
            OwnerRequest(
                id = "req-lp",
                kind = OwnerRequests.LANDING_POLICY_CHANGE,
                state = "PENDING",
                title = "Add browser check to landing policy",
                why = "UI regressions slipped past unit tests.",
                projectId = "p1",
                payload = j(
                    """{
                        "projectId":"p1",
                        "basePolicyRevision":1,
                        "previousPolicyText":"• Run unit tests.",
                        "proposedPolicyText":"• Run unit tests.\n• Run headless browser visual check.",
                        "proposedAuthority":"ASK_OWNER",
                        "reason":"UI regressions slipped past unit tests."
                    }""",
                ),
                createdAt = "2026-12-07T08:00:00Z",
            ),
        )
        var onAppliedCalled = false

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    LandingPolicyChangeCard(
                        request = req,
                        store = store,
                        onApplied = {
                            onAppliedCalled = true
                            req = req.copy(state = "DONE")
                        },
                    )
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithTag("owner-request:req-lp:kind").assertTextEquals(LandingPolicyCopy.changeTag)
        // The change first: a summary and the changed line only (no markers); the exact texts one switch away.
        compose.onNodeWithTag("owner-request:req-lp:summary").assertTextEquals("1 insertion in line 2")
        compose.onNodeWithTag("owner-request:req-lp:changes")
            .assertTextEquals("• Run headless browser visual check.")
        compose.onNodeWithTag("owner-request:req-lp:previous").assertDoesNotExist()
        compose.onNodeWithTag("owner-request:req-lp:view:previous").performClick()
        compose.onNodeWithTag("owner-request:req-lp:previous").assertTextEquals("• Run unit tests.")
        compose.onNodeWithTag("owner-request:req-lp:view:proposed").performClick()
        compose.onNodeWithTag("owner-request:req-lp:proposed")
            .assertTextEquals("• Run unit tests.\n• Run headless browser visual check.")
        compose.onNodeWithTag("owner-request:req-lp:why")
            .assertTextEquals("${LandingPolicyCopy.changeReasonLead}: “UI regressions slipped past unit tests.”")
        compose.onNodeWithTag("owner-request:req-lp:authority").assertTextEquals(LandingPolicyCopy.askMe)
        compose.onNodeWithTag("owner-request:req-lp:primary").performClick()
        compose.waitUntil(timeoutMillis = 3_000) { appliedIds.isNotEmpty() && onAppliedCalled }
        compose.waitForIdle()

        assertEquals(listOf("req-lp"), appliedIds)
        compose.onNodeWithTag("owner-request:req-lp:outcome").assertTextEquals(LandingPolicyCopy.changeAppliedOutcome)
    }

    /** The section and the change card in Chinese: the catalog's `projects.landingSettings…` / `landingChange…` / `landingDiff…`. */
    @Test fun theSectionAndTheChangeCardReadInTheReadersLanguage() = runTest {
        val appliedIds = mutableListOf<String>()
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val transport = HttpTransport { request ->
            val path = request.api.path.joinToString("/")
            when {
                request.api.path == listOf("auth", "login") ->
                    ApiResponse(200, """{"accessToken":"a","refreshToken":"r","user":{"id":"u1","email":"a@b.c","name":"Owner"}}""".encodeToByteArray())
                path == "owner-requests/req-lp/apply-landing-policy" -> {
                    appliedIds += "req-lp"
                    ApiResponse(200, """{"id":"req-lp","kind":"LANDING_POLICY_CHANGE","state":"DONE","title":"Add browser check to landing policy","createdAt":"2026-12-07T08:00:00Z"}""".encodeToByteArray())
                }
                else -> ApiResponse(200, "{}".encodeToByteArray())
            }
        }
        val auth = AuthSession(
            transport,
            object : CredentialStore {
                var saved: StoredSession? = null
                override suspend fun load() = saved
                override suspend fun save(session: StoredSession) { saved = session }
                override suspend fun clear() { saved = null }
            },
            object : InstanceStore {
                override suspend fun load(): String? = null
                override suspend fun save(server: String) {}
            },
            object : SessionDataStore {
                override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
                override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
                override suspend fun clearAll() {}
            },
            "test",
        )
        val handle = auth.login(ServerAddress.parse("https://orbit.example"), "a@b.c", "pw")
        val store = OwnerRequestStore(auth, handle, this)
        val req = OwnerRequest(id = "req-lp", kind = OwnerRequests.LANDING_POLICY_CHANGE, state = "PENDING",
            title = "Update landing policy for “Billing”?", why = "UI regressions slipped past unit tests.", projectId = "p1",
            payload = j("""{"projectId":"p1","basePolicyRevision":1,"previousPolicyText":"• Run unit tests.",
                "proposedPolicyText":"• Run unit tests.\n• Run headless browser visual check.","proposedAuthority":"ASK_OWNER",
                "reason":"UI regressions slipped past unit tests."}"""),
            createdAt = "2026-12-07T08:00:00Z")
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalOrbitL10n provides zh) {
                    OrbitTheme(darkTheme = false) {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            LandingPolicySettingsSection(samplePolicy(), null, now, true) { null }
                            LandingPolicyChangeCard(request = req, store = store)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithTag("project-landing-heading").assertTextEquals(zh.t(Projects.landingSettingsSection))
        compose.onNodeWithTag("project-landing-transport-chip", useUnmergedTree = true).assertTextEquals(zh.t(Projects.landingSettingsTransportDirectPr))
        compose.onNodeWithTag("project-landing-policy-badge", useUnmergedTree = true).assertTextEquals(zh.t(Projects.landingSettingsYourPolicy))
        compose.onNodeWithTag("project-landing-authority-hint").assertTextEquals(zh.t(Projects.landingSettingsAuthorityAutomaticHint))
        compose.onNodeWithTag("project-landing-guardrails-summary", useUnmergedTree = true).assertTextEquals(zh.t(Common.none) + " ›")
        compose.onNodeWithTag("project-landing-policy-edit").assertTextEquals(zh.t(Projects.landingSettingsEditPolicy))
        assertTrue(confirmedStatusLine(samplePolicy(), now, zh).startsWith(zh.t(Projects.landingSettingsConfirmedAtStart)))
        assertNotEquals(LandingPolicyCopy.sectionTitle, zh.t(Projects.landingSettingsSection))

        compose.onNodeWithTag("owner-request:req-lp:kind").assertTextEquals(zh.t(Sessions.ownerRequestTagLandingPolicy))
        compose.onNodeWithTag("owner-request:req-lp:title").assertTextEquals(zh.t(Server.ownerRequestTitleLandingPolicyChange, mapOf("project" to "Billing")))
        compose.onNodeWithTag("owner-request:req-lp:summary").assertTextEquals(LandingPolicyDiff.let {
            (it.of("• Run unit tests.", "• Run unit tests.\n• Run headless browser visual check.", zh) as LandingPolicyDiff.Changed).summary })
        assertNotEquals("1 insertion in line 2", (LandingPolicyDiff.of("• Run unit tests.", "• Run unit tests.\n• Run headless browser visual check.", zh)
            as LandingPolicyDiff.Changed).summary)
        compose.onNodeWithTag("owner-request:req-lp:view:changes").assertTextContains(zh.t(Projects.landingChangeViewChanges))
        compose.onNodeWithTag("owner-request:req-lp:why").assertTextEquals(zh.t(Projects.landingChangeReason, mapOf("text" to "UI regressions slipped past unit tests.")))
        compose.onNodeWithTag("owner-request:req-lp:authority").assertTextEquals(zh.t(Projects.landingSettingsAuthorityAskOwner))
        compose.onNodeWithTag("owner-request:req-lp:primary").assertTextEquals(zh.t(Projects.landingChangePrimary))
        compose.onNodeWithText(zh.t(Projects.landingChangeProposedAuthorityLead)).assertExists()
    }
}
