package io.orbitd.android

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The Brief in the production shell (contract §13): Projects opens on it; a row says what waits and opens the card it is about on
 * the project's page — never approving anything from here; the rest is one line that opens All projects, filtered. The server is
 * ProjectShell's: Launch has work that landed without the owner's confirmation, Quiet has nothing asking and no activity. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ProjectShellApplication::class, qualifiers = "w411dp-h1800dp")
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ProjectsBriefShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() {
        ProjectShell.reset()
        ProjectShell.attention = """{"ownerItems":[{"kind":"LANDED_WITHOUT_CONFIRMATION","count":1,"oldestWaitingSince":"${Instant.now().minusSeconds(7200)}"}]}"""
        ProjectShell.needsYouItems = "[${LandingObservationItems.landed()}]"
    }

    private val row = "brief-row:${LandingObservationItems.LANDED}"

    @Test fun projectsOpensOnTheBriefAndItsRowOpensTheOwnersCard() {
        openProjects()
        await { exists(hasTestTag(row)) }
        compose.onNodeWithTag("brief-headline").assertTextEquals("1 thing needs you, across 1 project.")
        compose.onNodeWithTag("brief-subline").assertDoesNotExist()
        compose.onNodeWithTag("brief-group:UNDER_WAY").assertExists()
        compose.onNodeWithTag("brief-group:NOT_STARTED").assertDoesNotExist()
        compose.onNode(hasText("LANDED") and hasAnyAncestor(hasTestTag(row)), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("$row:question", useUnmergedTree = true).assertTextEquals("Work landed on main without your confirmation")
        compose.onNodeWithTag("$row:context", useUnmergedTree = true).assertTextEquals("Launch · 2h")
        // A phone-width row draws the short button, and a landing offers no coordinator door (§13.4).
        compose.onNodeWithTag("$row:button").assertTextEquals("Review ›")
        compose.onNodeWithTag("$row:secondary").assertDoesNotExist()
        compose.onNodeWithTag("brief-rest-quiet").assertTextEquals("1 quiet for a day or more ›")
        compose.onNodeWithTag("brief-rest-moved").assertDoesNotExist()
        compose.onNode(hasText("No other project is asking for you.")).assertExists()
        compose.onNodeWithTag("projects-tab-all").assertTextEquals("All projects 2")

        // The button opens the project page's Open items, where the landing's own doors are; the Brief itself wrote nothing.
        compose.onNodeWithTag("$row:button").performClick()
        await { exists(hasTestTag("project-open-items-sheet")) }
        await { exists(hasTestTag("open-item:${LandingObservationItems.LANDED}")) }
        assertTrue(ProjectShell.calls.toString(), ProjectShell.calls.none { it.startsWith("POST projects/") })
    }

    @Test fun theRestLineOpensAllProjectsFiltered() {
        openProjects()
        await { exists(hasTestTag("brief-rest-quiet")) }
        compose.onNodeWithTag("brief-rest-quiet").performClick()
        await { exists(hasTestTag("project:${ProjectShell.QUIET}")) }
        compose.onNodeWithTag("projects-rest-filter").assertExists()
        compose.onNodeWithTag("project:${ProjectShell.LAUNCH}").assertDoesNotExist()
        // Clearing the filter lists every project again, in its lanes.
        compose.onNodeWithTag("projects-rest-filter").performClick()
        await { exists(hasTestTag("project:${ProjectShell.LAUNCH}")) }
    }

    // MARK: helpers

    private fun openProjects() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { ProjectShell.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
        compose.onNodeWithContentDescription("Open navigation").performClick()
        await { exists(hasText("Projects") and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)) }
        compose.onNode(hasText("Projects") and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)).performClick()
        await { exists(hasTestTag("projects-brief")) }
    }
    private fun app() = compose.activity.application as OrbitApplication
    private fun exists(matcher: SemanticsMatcher, unmerged: Boolean = false) = compose.onAllNodes(matcher, unmerged).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)
}
