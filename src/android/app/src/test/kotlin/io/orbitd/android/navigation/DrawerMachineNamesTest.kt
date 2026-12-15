package io.orbitd.android.navigation

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.directory.MachineBadge
import io.orbitd.android.directory.WorkspaceMachinesCopy
import io.orbitd.android.management.ManagementShellApplication
import io.orbitd.android.ui.OrbitTheme
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A drawer workspace row on several machines names none of them; a long press lists them, one a line, as the web's tooltip does. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w393dp-h800dp-xhdpi")
class DrawerMachineNamesTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private fun row(names: List<String>, badge: MachineBadge? = null, runner: String? = "orbit-ws01") = compose.setContent {
        OrbitTheme {
            DrawerWorkspaceRow(name = "orbit-api", runner = runner, disabled = false, stateLabel = null, waiting = 0, running = 0,
                live = false, selected = false, onClick = {}, machines = badge, machineNames = names)
        }
    }

    @Test fun aLongPressListsSeveralMachinesByName() {
        row(listOf("orbit-ws01", "Mac mini"))
        compose.onNodeWithText(" · orbit-ws01").assertDoesNotExist()
        compose.onNodeWithTag("workspace-machine-names").assertDoesNotExist()
        compose.onNodeWithText("orbit-api").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithTag("workspace-machine-names").assertExists()
        compose.onNodeWithText("orbit-ws01").assertExists()
        compose.onNodeWithText("Mac mini").assertExists()
    }

    @Test fun oneMachineIsNamedInTheRowAndALongPressDoesNothing() {
        row(listOf("Orbit Cloud"), runner = "Orbit Cloud")
        compose.onNodeWithText(" · Orbit Cloud").assertExists()
        compose.onNodeWithText("orbit-api").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithTag("workspace-machine-names").assertDoesNotExist()
    }

    @Test fun aWarningKeepsItsBadgeInTheRow() {
        row(listOf("orbit-ws01", "Mac mini"), MachineBadge("2 machines", WorkspaceMachinesCopy.NO_AUTO_MACHINE))
        compose.onNodeWithTag("workspace-machines", useUnmergedTree = true).assertTextEquals("2 machines")
        compose.onNodeWithText("orbit-api").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithTag("workspace-machine-names").assertDoesNotExist()
    }
}
