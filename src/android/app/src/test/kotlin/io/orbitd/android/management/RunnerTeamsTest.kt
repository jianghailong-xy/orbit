package io.orbitd.android.management

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/**
 * Teams and the shared-machine notice on a runner's page (docs/team-design.md §6.1; board 7 of docs/mocks/team-accounts), over the
 * controlled server: a row for each team in the server's words, the card that adds the machine, opens it to the rest of the team and
 * takes it back, and what the page says while other members' agents run there. None of it for a runner that answers 404.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w411dp-h891dp")
class RunnerTeamsTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture

    private val notice = "This runner is open to Lab, so other members' agents also run on this machine."
    private fun team(id: String, name: String, opened: Boolean?, line: String) =
        """{"id":"$id","name":"$name","addedAt":${if (opened == null) "null" else "\"2026-12-23T05:00:00.000Z\""},"opened":${opened == true},"line":"$line"}"""
    private var card = """{"files":"With its files and logins.","own":"Only the work you ask for.","open":"Open it to the rest of the team",
        "openHint":"It then takes every member's work.","takeBack":"You can take the runner back at any time."}"""
    private fun answers(vararg teams: String) { fixture.runnerTeams = """{"teams":[${teams.joinToString()}],"card":$card}""" }

    @Before fun start() { fixture.reset() }

    private fun page(dark: Boolean = false) {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { OrbitTheme(darkTheme = dark) { Surface(color = MaterialTheme.colorScheme.background) {
            RunnerScreen(api, ManagementFixture.RUNNER, null, 0, {}, {}, {})
        } } }
        awaitTag("machine-new-workspace")
    }
    private fun tagged(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun awaitTag(tag: String) = compose.waitUntil(60_000) { tagged(tag) > 0 }
    private fun open(team: String) {
        awaitTag("runner-team:$team")
        compose.onNodeWithTag("runner-team:$team").performScrollTo().performClick()
        awaitTag("runner-team-sheet")
    }
    /** The card is down, and the row says what the server now answers. */
    private fun settled(team: String, line: String) {
        compose.waitUntil(60_000) { tagged("runner-team-sheet") == 0 }
        compose.onNodeWithTag("runner-team:$team").assertTextContains(line)
    }

    @Test fun theCardAddsTheMachineToATeamAndTheSwitchStartsOff() {
        answers(team("T1", "Acme", null, "Not added."), team("T2", "Lab", true, "Open to the whole team"))
        page()
        open("T1")
        compose.onNodeWithTag("runner-team:T2").assertTextContains("Open to the whole team")
        compose.onNodeWithText("Add to Acme").assertExists()
        for (said in listOf("With its files and logins.", "Only the work you ask for.", "It then takes every member's work.", "You can take the runner back at any time."))
            compose.onNodeWithText(said, substring = true).assertExists()
        compose.onNodeWithTag("runner-team-open").assertIsOff()
        assertEquals("nothing to take back yet", 0, tagged("runner-team-take-back"))
        fixture.onTeamWrite = { answers(team("T1", "Acme", false, "Takes only the work you ask for"), team("T2", "Lab", true, "Open to the whole team")) }
        compose.onNodeWithTag("runner-team-confirm").assertTextEquals("Add").performScrollTo().performClick()
        settled("T1", "Takes only the work you ask for")
        assertEquals(listOf("""PUT T1 {"opened":false}"""), fixture.teamWrites.toList())
    }

    @Test fun theSwitchOpensItToTheTeamAndTheNoticeFollows() {
        answers(team("T2", "Lab", false, "Takes only the work you ask for"))
        page()
        assertEquals(0, tagged("runner-shared-notice"))
        open("T2")
        compose.onNodeWithTag("runner-team-confirm").assertTextEquals("Save").assertIsNotEnabled()
        compose.onNodeWithTag("runner-team-open").performClick().assertIsOn()
        assertEquals("the card no longer says it takes only its person's work", 0,
            compose.onAllNodesWithText("Only the work you ask for.").fetchSemanticsNodes().size)
        fixture.onTeamWrite = {
            answers(team("T2", "Lab", true, "Open to the whole team"))
            fixture.runnerExtra = ""","sharedNotice":"$notice""""
        }
        compose.onNodeWithTag("runner-team-confirm").performScrollTo().performClick()
        settled("T2", "Open to the whole team")
        assertEquals(listOf("""PUT T2 {"opened":true}"""), fixture.teamWrites.toList())
        compose.onNodeWithTag("runner-shared-notice").assertTextEquals(notice)
    }

    @Test fun takeBackIsOnTheSameCardAndARefusalIsSaidThere() {
        answers(team("T2", "Lab", true, "Open to the whole team"))
        fixture.teamWriteRefusal = "Not now."
        page()
        open("T2")
        compose.onNodeWithTag("runner-team-take-back").assertTextEquals("Take back").performScrollTo().performClick()
        awaitTag("runner-team-failure")
        compose.onNodeWithTag("runner-team-failure").assertTextEquals("Not now.")
        fixture.teamWriteRefusal = null
        fixture.onTeamWrite = { answers(team("T2", "Lab", null, "Not added.")) }
        compose.onNodeWithTag("runner-team-take-back").performScrollTo().performClick()
        settled("T2", "Not added.")
        assertEquals(listOf("DELETE T2", "DELETE T2"), fixture.teamWrites.toList())
    }

    @Test fun aRunnerThatIsNotOnesOwnHasNoTeams() {
        page()
        compose.waitUntil(60_000) { fixture.calls.any { it.endsWith("runners/${ManagementFixture.RUNNER}/teams") } }
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithText("Teams").fetchSemanticsNodes().size)
        assertEquals(0, tagged("runner-shared-notice"))
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) @Config(qualifiers = "+xhdpi") fun framesInLight() = frames("light", dark = false)
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) @Config(qualifiers = "+xhdpi") fun framesInDark() = frames("dark", dark = true)

    /** The page and its card with the server's own sentences, as PNGs under `src/android/build/evidence/runner-teams-android/`. */
    private fun frames(mode: String, dark: Boolean) {
        card = """{"files":"The team's agents will run on this machine with the files and logins of the account its runner uses.",
            "own":"The runner takes only the work you ask for.","open":"Open it to the rest of the team",
            "openHint":"It then takes every member's work. Their agents get the same files and logins, and can read and act on your own team sessions that run here.",
            "takeBack":"You can take the runner back at any time. No new team work starts here then, and what is already running finishes."}"""
        val lab = team("T2", "Lab", true, "Open to the whole team")
        answers(team("T1", "Acme", null, "Not added. None of its work runs here."), lab)
        fixture.runnerExtra = ""","sharedNotice":"This runner is open to Lab, so other members' agents also run on this machine, as the same machine account. A private session leaves its worktree and the engine's memory here: an agent of another member can read them, and can act on that session. Orbit does not keep them apart on one machine. Run work that must stay private on a runner only you use.""""
        page(dark)
        awaitTag("runner-shared-notice")
        shot("1-notice-$mode")
        awaitTag("runner-team:T2")
        compose.onNodeWithTag("runner-team:T2").performScrollTo()
        shot("2-teams-$mode")
        open("T1")
        shot("3-add-$mode")
        compose.onNodeWithTag("runner-team-open").performClick()
        shot("4-add-open-$mode")
        fixture.onTeamWrite = { answers(team("T1", "Acme", true, "Open to the whole team"), lab) }
        compose.onNodeWithTag("runner-team-confirm").performScrollTo().performClick()
        settled("T1", "Open to the whole team")
        open("T1")
        shot("5-change-$mode")
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android/settings.gradle.kts").isFile }
        val view = (ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window ?: compose.activity.window).decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(root, "src/android/build/evidence/runner-teams-android/$name.png").also { it.parentFile?.mkdirs() }
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
