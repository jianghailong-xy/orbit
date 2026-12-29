package io.orbitd.android.management

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.teams.AccountKind
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.TEAM_MEMBERS
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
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

/**
 * A team's pool and its keys on Settings' Providers pages, by the reader's role (docs/team-design.md §6.2; docs/mocks/team-accounts, board 10):
 * the pool's people read only, its rules, deleting and pausing for an admin alone, a member adding what is theirs, and the keys with
 * nothing to change for anybody but an admin.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w411dp-h891dp")
class TeamPoolsTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture
    private val acme = "34A05cAccountAcme00001"
    private val opened = CopyOnWriteArrayList<OrbitRoute>()

    @Before fun start() { fixture.reset() }

    private fun settings(role: AccountRole, page: String, record: String? = null, dark: Boolean = false) {
        fixture.teamPool = """{"id":"${fixture.POOL}","slug":"acme-codex","label":"Acme Codex","engine":"codex","shared":true,"team":true,
            "logins":[],"membersCanAdd":true,"membersCanAddAccounts":true,"ownKeyFirst":true,"viewerRole":"${if (role >= AccountRole.ADMIN) "ADMIN" else "MEMBER"}",
            "people":[{"userId":"${fixture.ME}","name":"Fixture","role":"${if (role >= AccountRole.ADMIN) "ADMIN" else "MEMBER"}","creator":false,"you":true,"keys":1,"sessions":4},
              {"userId":"${fixture.OTHER}","name":"Mei","role":"MEMBER","creator":false,"you":false,"keys":0,"sessions":2}],
            "keys":[{"id":"K1","label":"fixture-key","fingerprint":"sk-…9XYZ","state":"ACTIVE","enabled":true,"next":true,
              "contributor":{"userId":"${fixture.ME}","name":"Fixture","you":true},"usage":{"inputTokens":0,"outputTokens":0,"costUsd":0}}]}"""
        fixture.providersMine = """[{"id":"${fixture.KEY_DEEPSEEK}","slug":"deepseek","label":"DeepSeek","presetSlug":"deepseek","runtime":"claude","hasApiKey":true,
            "enabled":true,"baseUrl":"https://api.deepseek.com/anthropic","defaultModel":"deepseek-chat","models":[],"engines":["claude"]}]"""
        val session = fixture.session()
        runBlocking {
            fixture.signIn(session)
            session.switchAccount((session.state.value as AuthState.SignedIn).handle, acme)
        }
        val handle = (session.state.value as AuthState.SignedIn).handle
        val api = ManagementApi(session, handle)
        val accounts = AccountsState(listOf(AccountSummary(acme, AccountKind.TEAM, "Acme", "acme", role, 2)), handle)
        compose.setContent { OrbitTheme(darkTheme = dark) { Surface(color = MaterialTheme.colorScheme.background) {
            CompositionLocalProvider(LocalAccounts provides accounts) {
                SettingsScreen(api, OrbitRoute(Destination.SETTINGS, page, recordId = record), 0, { opened += it }, {}, {}, {}, {}, { null }, {}, {})
            }
        } } }
    }
    private fun pool(role: AccountRole, dark: Boolean = false) {
        settings(role, "machines-and-models", "shared:${fixture.POOL}", dark)
        await("fixture-key")
    }
    private fun count(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().size
    private fun await(text: String) = compose.waitUntil(60_000) { count(text) > 0 }
    private fun banner() = compose.onAllNodesWithTag("team-admin-only").fetchSemanticsNodes().size
    private fun switches() = compose.onAllNodes(isToggleable()).fetchSemanticsNodes().size

    /** Nobody's to change here, whoever reads it. */
    private fun peopleAreReadOnly() {
        await("These are the members of Acme. People join and leave the pool with the team.")
        assertTrue(count("Everyone in Acme") > 0)
        for (control in listOf("Add people", "Just me", "Me and people I add", "Leave pool", "Set by")) assertEquals(control, 0, count(control))
        compose.onAllNodesWithContentDescription("Actions: Mei").assertCountEquals(0)
        compose.onNodeWithText("Team members").performScrollTo().performClick()
        compose.waitUntil(60_000) { opened.isNotEmpty() }
        assertEquals(TEAM_MEMBERS, opened.single().id)
    }

    @Test fun anAdminRunsTheTeamsPoolButNotItsPeople() {
        pool(AccountRole.ADMIN)
        peopleAreReadOnly()
        assertEquals(0, banner())
        assertEquals("the two rules", 2, switches())
        assertEquals(1, count("Members can add their own API keys"))
        assertTrue("an admin pauses", count("Pause…") > 0)
        compose.onNode(hasText("Delete pool") and hasClickAction()).performScrollTo().assertIsEnabled()
        assertEquals(1, count("nobody in Acme can run on it."))
    }

    @Test fun aMemberAddsTheirOwnAndRunsNothingElse() {
        pool(AccountRole.MEMBER)
        peopleAreReadOnly()
        assertEquals("the page is theirs to press", 0, banner())
        assertEquals(0, switches())
        assertEquals("not even their own key", 0, count("Pause…"))
        assertEquals(0, count("Delete pool"))
        compose.onAllNodesWithContentDescription("Actions: fixture-key").assertCountEquals(1)
        compose.onNode(hasText("Add account") and hasClickAction()).performScrollTo().performClick()
        await("Paste an OpenAI API key")
        assertTrue("and their own ChatGPT account", count("Sign in with ChatGPT") > 0)
    }

    @Test fun aViewerReadsTheTeamsPool() {
        pool(AccountRole.VIEWER)
        assertEquals(1, banner())
        compose.onNode(hasText("Add account") and hasClickAction()).performTouchInput { click() }
        compose.waitForIdle()
        assertEquals(0, count("Paste an OpenAI API key"))
    }

    @Test fun aMemberOpensThePoolFromTheProvidersPageAndNotTheKeys() {
        settings(AccountRole.MEMBER, "providers")
        await("Acme Codex"); await("DeepSeek")
        assertEquals(1, banner())
        compose.onNodeWithTag("model-routing").performScrollTo().performTouchInput { click() }
        compose.waitForIdle()
        assertTrue("$opened", opened.isEmpty())
        compose.onNodeWithText("Acme Codex").performScrollTo().performTouchInput { click() }
        compose.waitUntil(60_000) { opened.isNotEmpty() }
        assertEquals("shared:${fixture.POOL}", opened.single().recordId)
    }

    @Test fun aMemberReadsATeamsKeyWithNothingToChange() {
        settings(AccountRole.MEMBER, "machines-and-models", "key:${fixture.KEY_DEEPSEEK}")
        await("api.deepseek.com")
        assertEquals(0, count(KeyEdit.edit()))
        assertEquals(0, count(KeyEdit.delete()))
        assertEquals(1, banner())
    }

    /** At the other key tests' size: at a phone's, Edit key never comes to rest under Robolectric, in a personal account too. */
    @Test @Config(qualifiers = "w320dp-h470dp") fun anAdminReplacesATeamsKeyAndIsNotOfferedToSeeIt() {
        settings(AccountRole.ADMIN, "machines-and-models", "key:${fixture.KEY_DEEPSEEK}")
        await("api.deepseek.com")
        compose.onNode(hasText(KeyEdit.edit()) and hasClickAction()).performScrollTo().performClick()
        await("Leave blank to keep the current key")
        assertEquals(0, count("Show"))
        compose.onNodeWithTag("key-edit-api-key").performTextInput("sk-replacement")
        compose.onNode(hasText("Save") and hasClickAction()).performClick()
        compose.waitUntil(60_000) { fixture.bodies.any { it.startsWith("PATCH") } }
        assertEquals(listOf("""PATCH providers/mine/${fixture.KEY_DEEPSEEK} {"apiKey":"sk-replacement"}"""), fixture.bodies.filter { it.startsWith("PATCH") })
        assertTrue(fixture.calls.none { "reveal" in it || it.endsWith("/key") })
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) @Config(qualifiers = "+xhdpi") fun framesAsAdmin() = frames(AccountRole.ADMIN, "Delete pool")
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) @Config(qualifiers = "+xhdpi") fun framesAsMember() = frames(AccountRole.MEMBER, "Team members")

    /** The page's head and its foot, as PNGs under `src/android/build/evidence/team-pools-android/`. */
    private fun frames(role: AccountRole, foot: String) {
        pool(role)
        shot("${role.name.lowercase()}-1-head")
        compose.onNode(hasText(foot) and hasClickAction()).performScrollTo()
        shot("${role.name.lowercase()}-2-foot")
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android/settings.gradle.kts").isFile }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(root, "src/android/build/evidence/team-pools-android/$name.png").also { it.parentFile?.mkdirs() }
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}
