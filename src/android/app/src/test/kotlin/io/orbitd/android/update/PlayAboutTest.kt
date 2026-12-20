package io.orbitd.android.update

import android.app.Application
import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import io.orbitd.android.BuildConfig
import io.orbitd.android.TestOrbitApplication
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A Google Play build: Play updates the app, so Settings → About shows the version and no update controls. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class PlayAboutTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)

    @After fun tearDown() = scope.cancel()

    @Test fun playBuildShowsTheVersionWithoutUpdateControls() {
        val app = RuntimeEnvironment.getApplication() as Application
        val updates = AppUpdater(app, scope, UpdateConfig(false, "http://127.0.0.1/feed.json", BuildConfig.APPLICATION_ID,
            BuildConfig.VERSION_CODE.toLong(), 29, "test"))
        compose.setContent { AboutSection(updates, selfUpdate = false) }

        compose.onNodeWithText("Orbit ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})").assertIsDisplayed()
        compose.onAllNodesWithText("Updates").assertCountEquals(0)
        compose.onAllNodesWithText("Check for updates").assertCountEquals(0)
        compose.onAllNodesWithText("Receive beta updates").assertCountEquals(0)
    }
}
