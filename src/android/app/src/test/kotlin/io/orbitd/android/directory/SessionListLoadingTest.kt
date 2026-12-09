package io.orbitd.android.directory

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.orbitd.android.R
import io.orbitd.android.core.realtime.OpenListFreshness
import io.orbitd.android.ui.OrbitTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** iOS `WorkspaceTitle` freshness line, `SessionListPlaceholder` skeleton rows, and `SessionListEmptyState` (docs/mocks/ios-launch-updating). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = io.orbitd.android.TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class SessionListLoadingTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    @Test fun workspaceTitleShowsFreshnessStatesAndTapToRetry() {
        var status by mutableStateOf<OpenListFreshness.Status?>(null)
        var empty by mutableStateOf(false)
        var scope by mutableStateOf(SessionView.OPEN)
        var retries = 0
        compose.setContent {
            OrbitTheme {
                WorkspaceTitle(
                    name = "orbit-ws01",
                    status = status,
                    scope = scope,
                    empty = empty,
                    onRetry = { retries++ },
                )
            }
        }
        compose.onNodeWithText("orbit-ws01").assertIsDisplayed()
        compose.onAllNodesWithTag("open-list-status").assertCountEquals(0)

        status = OpenListFreshness.Status.UPDATING
        compose.onNodeWithText("Updating…").assertIsDisplayed()

        empty = true
        compose.onNodeWithText("Loading sessions…").assertIsDisplayed()

        status = OpenListFreshness.Status.CONNECTING
        compose.onNodeWithText("Connecting…").assertIsDisplayed()

        status = OpenListFreshness.Status.OFFLINE
        compose.onNodeWithText("Offline · Tap to retry").assertIsDisplayed()
        compose.onNodeWithTag("open-list-status").performClick()
        assertEquals(1, retries)

        status = null
        scope = SessionView.COMPLETED
        compose.onNodeWithText("Completed").assertIsDisplayed()
        compose.onAllNodesWithText("Offline · Tap to retry").assertCountEquals(0)
    }

    @Test fun sessionListPlaceholderRendersWithoutTextOrSpinner() {
        compose.setContent { OrbitTheme { SessionListPlaceholder() } }
        compose.onNodeWithTag("session-list-placeholder").assertExists()
        compose.onAllNodesWithText("Loading", substring = true).assertCountEquals(0)
    }

    @Test fun sessionListEmptyStateDisplaysTitle() {
        compose.setContent { OrbitTheme { SessionListEmptyState(R.drawable.ic_sessions, SessionListCopy.LOADING) } }
        compose.onNodeWithText(SessionListCopy.LOADING).assertIsDisplayed()
    }
}
