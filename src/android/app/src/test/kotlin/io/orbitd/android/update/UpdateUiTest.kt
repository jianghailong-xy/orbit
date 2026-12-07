package io.orbitd.android.update

import android.content.Intent
import android.content.pm.PackageInstaller
import android.provider.Settings
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import io.orbitd.android.BuildConfig
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.signIn
import io.orbitd.android.core.auth.AuthState
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

internal object UpdateUiFixture {
    const val SIGNER = "1535cc478f09a4209585518569428c9a0f12bd14add7309fba3547609ca82310"
    val github by lazy { GitHubFixture(MockWebServer().apply { start() }) }
    val inspector = FakeInspector(setOf(SIGNER))
    val installed = CopyOnWriteArrayList<File>()
}

class UpdateTestApplication : TestOrbitApplication() {
    override fun createUpdates() = AppUpdater(this, processScope,
        UpdateConfig(true, UpdateUiFixture.github.listUrl, BuildConfig.APPLICATION_ID, BuildConfig.VERSION_CODE.toLong(), 29, "test"),
        UpdateUiFixture.inspector, { UpdateUiFixture.installed += it })
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = UpdateTestApplication::class)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class UpdateUiTest {
    private val code = BuildConfig.VERSION_CODE + 1L

    @get:Rule(order = 0)
    val fixture = object : TestWatcher() {
        override fun starting(description: Description) {
            Dispatchers.setMain(UnconfinedTestDispatcher())
            UpdateUiFixture.github.releases.clear()
            UpdateUiFixture.github.files.clear()
            val detailLines = List(8) { i ->
                "- Detail line ${i + 1} describing verification and rollback behavior for commit `abc1234$i`."
            }.joinToString("\n")
            val markdownNotes = """
                # Orbit 9.0.0

                ## Summary

                This release fixes `canSend: false` on resumable sessions and renders release notes properly.

                - **Web**: no user-visible changes.
                - **Android**:
                  - Renders Markdown headings, lists and `inline code` in update notes.
                  - Keeps long release notes folded in Settings until expanded.

                ## Details
            """.trimIndent() + "\n\n" + detailLines
            UpdateUiFixture.github.publish("9.0.0", code, ByteArray(70_000) { it.toByte() }, UpdateUiFixture.SIGNER,
                applicationId = BuildConfig.APPLICATION_ID,
                notes = if (description.methodName == "rendersMarkdownReleaseNotesInPromptAndAbout") markdownNotes else "Notes for 9.0.0")
            UpdateUiFixture.inspector.archive = { ArchiveIdentity(BuildConfig.APPLICATION_ID, code, setOf(UpdateUiFixture.SIGNER)) }
            UpdateUiFixture.inspector.canInstall = false
        }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }

    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    private fun waitForText(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun launchPromptsThenSettingsAboutInstallsAfterUnknownAppsPermission() {
        // Starting the app is an automatic check; the newer v* release's Android build is offered once.
        waitForText("Update available")
        compose.onNodeWithText("Orbit 9.0.0 ($code) is available.").assertIsDisplayed()
        compose.onNodeWithText("Notes for 9.0.0").assertIsDisplayed()
        compose.onNodeWithText("Later").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Update available").fetchSemanticsNodes().isEmpty() }

        compose.signIn("https://example.test", "fixture@example.test", "fixture-password")
        val app = compose.activity.application as OrbitApplication
        compose.waitUntil(60_000) { app.session.state.value is AuthState.SignedIn }
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.onNodeWithTag("drawer:settings").performClick()

        // Settings → About: the installed version, the found update and a manual check.
        compose.onNodeWithText("About").performScrollTo().performClick()
        compose.onNodeWithText("Orbit ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})").assertIsDisplayed()
        compose.onNodeWithText("Check for updates").performScrollTo().performClick()
        waitForText("Download and install")
        compose.onNodeWithText("Download and install").performScrollTo().performClick()

        waitForText("Open settings")
        compose.onNodeWithText("Open settings").performScrollTo().performClick()
        val settings = shadowOf(compose.activity).nextStartedActivity
        assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, settings.action)
        assertEquals("package:${compose.activity.packageName}", settings.dataString)

        // Returning from Settings with the permission granted continues the same verified update.
        UpdateUiFixture.inspector.canInstall = true
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        waitForText("Waiting for Android to install the update…")
        assertEquals(File(compose.activity.noBackupFilesDir, "updates/orbit-$code.apk"), UpdateUiFixture.installed.single())

        val confirm = Intent("android.content.pm.action.CONFIRM_INSTALL")
        compose.runOnUiThread { app.updates.onInstallStatus(PackageInstaller.STATUS_PENDING_USER_ACTION, confirm) }
        compose.waitForIdle()
        assertEquals(confirm.action, shadowOf(compose.activity).nextStartedActivity.action)
    }

    @Test
    fun aboutAndBuildInformationUseGroupedLayoutWithoutDirectoryRefresh() {
        waitForText("Update available")
        compose.onNodeWithText("Later").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Update available").fetchSemanticsNodes().isEmpty() }

        compose.signIn("https://example.test", "fixture@example.test", "fixture-password")
        val app = compose.activity.application as OrbitApplication
        compose.waitUntil(60_000) { app.session.state.value is AuthState.SignedIn }
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.onNodeWithTag("drawer:settings").performClick()

        compose.onNodeWithText("About").performScrollTo().performClick()
        compose.onNodeWithText("Orbit ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})").assertIsDisplayed()
        compose.onNodeWithText("Updates").assertIsDisplayed()
        compose.onNodeWithText("Notes for 9.0.0").performScrollTo().assertIsDisplayed()
        compose.onAllNodesWithContentDescription("Refresh directory").assertCountEquals(0)

        compose.onNodeWithText("Build information").performScrollTo().performClick()
        compose.onNode(hasText("Build information") and hasAnyAncestor(hasTestTag("app-bar"))).assertIsDisplayed()
        compose.onNodeWithText("App").assertIsDisplayed()
        compose.onNodeWithText(BuildConfig.APPLICATION_ID).assertIsDisplayed()
        compose.onNodeWithText("System").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Device").performScrollTo().assertIsDisplayed()
        compose.onAllNodesWithText("Back").assertCountEquals(0)
        compose.onAllNodesWithContentDescription("Refresh directory").assertCountEquals(0)
    }

    @Test
    fun receiveBetaUpdatesSwitchControlsBetaReleaseEligibility() {
        waitForText("Update available")
        compose.onNodeWithText("Later").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Update available").fetchSemanticsNodes().isEmpty() }

        compose.signIn("https://example.test", "fixture@example.test", "fixture-password")
        val app = compose.activity.application as OrbitApplication
        compose.waitUntil(60_000) { app.session.state.value is AuthState.SignedIn }
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        compose.onNodeWithText("About").performScrollTo().performClick()

        val betaCode = code + 1L
        UpdateUiFixture.github.releases.clear()
        UpdateUiFixture.github.publish("9.1.0-beta.1", betaCode, ByteArray(70_000) { it.toByte() }, UpdateUiFixture.SIGNER,
            applicationId = BuildConfig.APPLICATION_ID)

        // Default off: beta release is ignored.
        compose.onNodeWithText("Receive beta updates").performScrollTo().assertIsOff()
        compose.onNodeWithText("Beta releases ship earlier and may be less stable.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Check for updates").performScrollTo().performClick()
        waitForText("Orbit is up to date.")

        // Turning beta on clears the stale status and makes the beta release eligible.
        compose.onNodeWithText("Receive beta updates").performScrollTo().performClick()
        compose.onNodeWithText("Receive beta updates").assertIsOn()
        compose.onNodeWithText("Check for updates").performScrollTo().performClick()
        waitForText("Orbit 9.1.0-beta.1 ($betaCode) is available.")
        compose.onNodeWithText("Download and install").performScrollTo().assertIsDisplayed()

        // Turning beta back off clears the offered beta update.
        compose.onNodeWithText("Receive beta updates").performScrollTo().performClick()
        compose.onNodeWithText("Receive beta updates").assertIsOff()
        compose.onAllNodesWithText("Download and install").assertCountEquals(0)
    }

    @Test
    fun rendersMarkdownReleaseNotesInPromptAndAbout() {
        // Automatic update dialog renders Markdown instead of raw syntax.
        waitForText("Update available")
        compose.onNodeWithText("Orbit 9.0.0").assertIsDisplayed()
        compose.onNodeWithText("Summary").assertIsDisplayed()
        compose.onNodeWithText("Web: no user-visible changes.").assertIsDisplayed()
        compose.onAllNodesWithText("# Orbit 9.0.0", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("## Summary", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("**Web**", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("`canSend: false`", substring = true).assertCountEquals(0)
        compose.onNodeWithText("Later").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Update available").fetchSemanticsNodes().isEmpty() }

        compose.signIn("https://example.test", "fixture@example.test", "fixture-password")
        val app = compose.activity.application as OrbitApplication
        compose.waitUntil(60_000) { app.session.state.value is AuthState.SignedIn }
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        compose.onNodeWithText("About").performScrollTo().performClick()

        // Settings → About renders Markdown and folds long notes behind Show more / Show less.
        compose.onNodeWithText("Orbit 9.0.0").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Summary").performScrollTo().assertIsDisplayed()
        compose.onAllNodesWithText("# Orbit 9.0.0", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("## Summary", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("**Android**", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("`inline code`", substring = true).assertCountEquals(0)
        compose.onNodeWithText("Show more").performScrollTo().performClick()
        compose.onNodeWithText("Show less").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Show less").performScrollTo().performClick()
        compose.onNodeWithText("Show more").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Download and install").performScrollTo().assertIsDisplayed()
    }
}
