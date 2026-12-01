package io.orbitd.android.management

import android.content.ComponentName
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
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
 * Add Runner's sheet on its Windows tab: Windows isn't supported yet, said on the page outside the command box, and the box keeps
 * the Linux command for WSL. Drawn natively to `src/android/build/evidence/add-runner-windows/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AddRunnerWindowsShotTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture

    @Before fun start() { fixture.reset() }

    @Test fun theWindowsTabSaysWindowsIsNotSupportedYetOutsideTheCommandBox() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { AddRunnerDialog(api, {}, {}) }
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Windows").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Windows").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("windows-note").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("windows-note").assertTextEquals(RunnerCopy.WINDOWS_NOTE)
        compose.onNodeWithText("curl -fsSL", substring = true).assertExists()
        assertTrue(compose.onAllNodesWithText("install.ps1", substring = true).fetchSemanticsNodes().isEmpty())
    }

    /** The same tab on a new account's welcome card, which is a plain window a native frame can be drawn from. */
    @Test fun theWelcomeCardsWindowsTabSaysTheSameAndIsDrawn() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        compose.setContent { io.orbitd.android.ui.OrbitTheme(darkTheme = true) {
            androidx.compose.material3.Surface(color = androidx.compose.material3.MaterialTheme.colorScheme.background) {
                androidx.compose.foundation.layout.Column(androidx.compose.ui.Modifier.verticalScroll(rememberScrollState())) {
                    io.orbitd.android.composer.NoMachineWelcomeCard("Mia", api, {}, {})
                }
            }
        } }
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Windows").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Windows").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText(RunnerCopy.WINDOWS_NOTE).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodesWithText("install.ps1", substring = true).fetchSemanticsNodes().isEmpty())
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/android/settings.gradle.kts").isFile }
        val out = File(root, "src/android/build/evidence/add-runner-windows").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(android.graphics.Canvas(bitmap))
        File(out, "welcome-card-windows.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
