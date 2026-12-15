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

/** A drawer workspace row on several machines names none of them (they are in its Settings › Machines); a long press on any workspace
 * row opens its menu (board docs/mocks/workspace-row-menu). */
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

    private val picked = mutableListOf<WorkspaceRowItem>()
    private fun row(names: List<String>, badge: MachineBadge? = null, runner: String? = "orbit-ws01",
        menu: List<WorkspaceRowItem> = listOf(WorkspaceRowItem.NEW_SESSION, WorkspaceRowItem.DIVIDER, WorkspaceRowItem.ADD_MACHINE, WorkspaceRowItem.SETTINGS)) =
        compose.setContent {
            OrbitTheme {
                DrawerWorkspaceRow(name = "orbit-api", runner = runner, disabled = false, stateLabel = null, waiting = 0, running = 0,
                    live = false, selected = false, onClick = {}, machines = badge, machineNames = names, menu = menu, onMenu = { picked += it })
            }
        }

    @Test fun severalMachinesAreNotNamedAndALongPressOpensTheMenu() {
        row(listOf("orbit-ws01", "Mac mini"))
        compose.onNodeWithText(" · orbit-ws01").assertDoesNotExist()
        compose.onNodeWithTag("workspace-row-menu").assertDoesNotExist()
        compose.onNodeWithText("orbit-api").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithTag("workspace-row-menu").assertExists()
        listOf("New session", "Add machine…", "Settings").forEach { compose.onNodeWithText(it).assertExists() }
        compose.onNodeWithText("Mac mini").assertDoesNotExist()
        compose.onNodeWithText("Add machine…").performClick()
        compose.waitForIdle()
        org.junit.Assert.assertEquals(listOf(WorkspaceRowItem.ADD_MACHINE), picked)
        compose.onNodeWithTag("workspace-row-menu").assertDoesNotExist()
    }

    @Test fun theLongPressIsSaidAsWorkspaceActions() {
        row(listOf("Orbit Cloud"), runner = "Orbit Cloud", menu = listOf(WorkspaceRowItem.SETTINGS))
        compose.onNodeWithText(" · Orbit Cloud").assertExists()
        compose.onNode(hasText("orbit-api", substring = true) and SemanticsMatcher("long click labelled") {
            val longClick = androidx.compose.ui.semantics.SemanticsActions.OnLongClick
            longClick in it.config && it.config[longClick].label == WORKSPACE_ROW_ACTIONS
        }, useUnmergedTree = false).assertExists()
    }

    @Test fun aWarningKeepsItsBadgeInTheRow() {
        row(listOf("orbit-ws01", "Mac mini"), MachineBadge("2 machines", WorkspaceMachinesCopy.NO_AUTO_MACHINE))
        compose.onNodeWithTag("workspace-machines", useUnmergedTree = true).assertTextEquals("2 machines")
    }
}
