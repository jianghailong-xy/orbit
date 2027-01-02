package io.orbitd.android.projects

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.CardActionState
import io.orbitd.android.cards.ExceptionCard
import io.orbitd.android.core.cards.CardCatalog
import io.orbitd.android.core.landing.LandingAuthorities
import io.orbitd.android.core.landing.ProjectLandingPolicy
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.directory.*
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.accountsAs
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.coroutines.Job
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Pausing and resuming a project and lifting its coordinator's daily-limit pause need a MEMBER of
 * the team (apiserver auth/team-role-cases.ts): a viewer reads that it is paused and is offered none of them, in every place a member
 * and somebody in their own account are. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp")
class ViewerResumeTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val now = Instant.parse("2026-12-31T10:00:00Z")
    private fun j(text: String): JsonObject = Wire.json.parseToJsonElement(text).jsonObject

    /** The page's content as each reader sees it, null being somebody in their own account. */
    private fun forEachReader(content: @Composable () -> Unit, check: (who: String, mayResume: Boolean) -> Unit) {
        for (role in listOf(null, AccountRole.OWNER, AccountRole.ADMIN, AccountRole.MEMBER, AccountRole.VIEWER)) {
            compose.runOnUiThread { compose.activity.setContent {
                CompositionLocalProvider(LocalAccounts provides accountsAs(role)) { OrbitTheme(darkTheme = false) {
                    // The next reader starts from a page of their own.
                    key(content, role) { Column(Modifier.verticalScroll(rememberScrollState())) { content() } }
                } }
            } }
            compose.waitForIdle()
            check(role?.name ?: "own account", role != AccountRole.VIEWER)
        }
    }
    private fun count(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun offers(who: String, tag: String, offered: Boolean) = assertEquals("$who: $tag", if (offered) 1 else 0, count(hasTestTag(tag)))

    private val running = j("""{"id":"p1","title":"Launch","status":"OPEN","startedAt":"2026-12-01T00:00:00Z"}""")
    private val owner = j("""{"id":"p1","title":"Launch","status":"OPEN","startedAt":"2026-12-01T00:00:00Z",
        "pausedAt":"2026-12-31T08:00:00Z","pausedReason":"OWNER"}""")
    private val limit = j("""{"id":"p1","title":"Launch","status":"OPEN","startedAt":"2026-12-01T00:00:00Z",
        "fuse":{"paused":true,"episodeId":"ep1","observed":6,"limit":6}}""")
    private val fuseItem = j("""{"itemId":"i1","kind":"FUSE_PAUSED","title":"The coordinator is paused","detailLine":"6 of 6 today",
        "assignee":"OWNER","assigneeReason":"DEFAULT","waitingSince":"2026-12-31T08:00:00Z","fuseEpisodeId":"ep1","actions":["RESUME"]}""")

    private fun row(project: JsonObject): SessionProjectRow {
        val coordinator = DirectorySession(id = "c1", title = "Coordinate launch", status = "AWAITING_INPUT", runState = "AWAITING_INPUT",
            createdAt = "2026-12-30T08:00:00Z", lastTurnAt = "2026-12-31T08:00:00Z")
        return SessionProjectRow(projectId = "p1", title = "Launch", status = "OPEN", members = listOf(coordinator), sessionCount = 1,
            coordinator = coordinator, folderId = null, pinnedAt = null, lastTurnAt = "2026-12-31T08:00:00Z", createdAt = "2026-12-30T08:00:00Z",
            needsYou = false, running = false, indicator = null, line = SessionLine("Paused", SessionLine.Tone.PREVIEW),
            target = SessionProjectRow.Target.Session("c1"), taskCounts = ProjectTaskCounts(3, 0, 8), runningCount = 0,
            pause = ProjectPause.of(project), listedAt = "2026-12-31T08:00:00Z")
    }

    @Test fun memberNotInChargeIsNotOfferedPauseOnHowItRuns() {
        val doc = j("""{"id":"p1","title":"Launch","status":"OPEN","startedAt":"2026-12-01T00:00:00Z","visibility":"TEAM",
            "responsibleId":"u2","handedOverToOwners":false}""")
        compose.runOnUiThread { compose.activity.setContent {
            CompositionLocalProvider(LocalAccounts provides accountsAs(AccountRole.MEMBER)) { OrbitTheme(darkTheme = false) {
                RunSettingsSection(ProjectPageState().apply { integration = j("""{"line":"MAIN","upstreamRef":"main"}""") },
                    doc, now, true, {}, {}, {})
            } }
        } }
        compose.waitForIdle()
        offers("MEMBER not in charge", "project-pause", false)
    }

    @Test fun howItRunsOffersPauseAndResumeProject() {
        val settings = listOf(
            "not a repository" to { ProjectPageState().apply { integration = j("""{"folderNotGit":true,"deliveryMode":"PLATFORM"}""") } },
            "a landing policy" to { ProjectPageState().apply { landingPolicy = ProjectLandingPolicy(id = "pol1", projectId = "p1",
                upstreamRef = "refs/heads/main", authority = LandingAuthorities.AUTOMATIC, policyText = "Run the tests.",
                hardGuardrails = emptyList(), policyRevision = 1, confirmedAt = "2026-12-07T12:00:00Z") } },
            "no landing policy" to { ProjectPageState().apply { integration = j("""{"line":"MAIN","ref":"main","upstreamRef":"main"}""") } },
        )
        for ((kind, state) in settings) {
            forEachReader({ RunSettingsSection(state(), owner, now, true, {}, {}, {}) }) { who, mayResume ->
                assertEquals("it says since when: $kind, $who", 1, count(hasText("Paused 2h ago.", substring = true)))
                offers("$kind, $who", "project-pause", mayResume)
            }
            forEachReader({ RunSettingsSection(state(), running, now, true, {}, {}, {}) }) { who, mayPause ->
                offers("not paused, $kind, $who", "project-pause", mayPause)
                assertEquals("Pause project: $kind, $who", if (mayPause) 1 else 0, count(hasText("Pause project")))
            }
        }
    }

    @Test fun theSessionsPageOffersResume() {
        for (project in listOf(owner, limit)) forEachReader({ PausedLine(project, now) { _, _ -> Job() } }) { who, mayResume ->
            offers(who, "project-sessions-paused", true)
            offers(who, "project-sessions-resume", mayResume)
        }
    }

    @Test fun theProjectsRowOffersPauseOrResumeInItsSwipeAndItsMenu() {
        for ((project, action) in listOf(running to "Pause", owner to "Resume", limit to "Resume")) {
            forEachReader({ CompositionLocalProvider(LocalRowSwipeState provides rememberRowSwipeState()) {
                SwipeableProjectRow(row(project), SessionView.OPEN, fresh = true, onAction = {}) {
                    SessionProjectRowView(row(project), onOpen = {}, onOptions = {})
                }
            } }) { who, mayResume ->
                compose.onNodeWithTag("project-swipe:p1").performTouchInput { swipeRight(width * 0.05f, width * 0.9f) }
                compose.waitForIdle()
                offers(who, "project-swipe-action:pin", true)
                offers(who, "project-swipe-action:${action.lowercase()}", mayResume)
            }
            forEachReader({ ProjectRowMenu(row(project), true, SessionView.OPEN, {}, {}, {}, {}, {}, {}, {}, {}, {}) }) { who, mayResume ->
                assertEquals("Pin: $who", 1, count(hasText("Pin")))
                assertEquals("$action: $who", if (mayResume) 1 else 0, count(hasText(action)))
            }
        }
    }

    @Test fun theOpenItemOffersResume() =
        forEachReader({ OpenItemRow(fuseItem, now, "main", true, { _, _ -> }, {}) {} }) { who, mayResume ->
            offers(who, "open-item:i1", true)
            offers(who, "open-item:i1:action", mayResume)
        }

    @Test fun theConversationsCardOffersResumeWithItsLine() {
        val card = CardCatalog.project("s1", "p1", mapOf("project" to j("""{"id":"p1"}"""),
            "openItems" to JsonObject(mapOf("needsYou" to kotlinx.serialization.json.JsonArray(listOf(fuseItem)),
                "withCoordinator" to kotlinx.serialization.json.JsonArray(emptyList()))))).single()
        forEachReader({ ExceptionCard(card, fresh = true, result = CardActionState(), mergeCard = null, open = {}, discuss = null, review = {},
            main = "main") { _, _ -> } }) { who, mayResume ->
            offers(who, card.key, true)
            offers(who, "${card.key}:RESUME", mayResume)
            offers(who, "${card.key}:RESUME:consequence", mayResume)
        }
    }
}
