package io.orbitd.android.navigation

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** Board docs/mocks/workspace-machine-icon, B: a workspace on Orbit Cloud wears its cloud in the drawer, every other the folder,
 * as the web sidebar and the Apple clients' `WorkspaceFolderIcon` draw it. */
class DrawerWorkspaceIconTest {
    private fun source(path: String): String {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            File(dir, path).takeIf { it.isFile }?.let { return it.readText() }
            dir = dir.parentFile
        }
        error("$path not found")
    }

    @Test fun anOrbitCloudWorkspaceWearsTheCloudAndEveryOtherTheFolder() {
        val chrome = source("app/src/main/kotlin/io/orbitd/android/navigation/DrawerChrome.kt")
        assertTrue(chrome.contains("icon = if (cloud) R.drawable.ic_cloud else R.drawable.ic_folder,"))
        val shell = source("app/src/main/kotlin/io/orbitd/android/MainActivity.kt")
        assertTrue(shell.contains("val onCloud = runner != null && RunnerPage.isManaged(runner.id, managed = runner.managed)"))
        assertTrue(shell.contains("cloud = onCloud,"))
    }

    /** The Projects row wears the 2×2 grid, as iOS draws `AppSection.projects` (`square.grid.2x2`). */
    @Test fun theProjectsRowWearsTheGrid() {
        val shell = source("app/src/main/kotlin/io/orbitd/android/MainActivity.kt")
        assertTrue(shell.contains("Triple(\"Projects\", Destination.PROJECTS, R.drawable.ic_grid)"))
    }

    /** Board docs/mocks/workspace-disk-low-mark, B: a workspace with a session Keep Free holds wears the amber badge, unless its
     * runner's own state (Offline, Asleep…) is said. */
    @Test fun aWorkspaceWithASessionHeldForDiskWearsTheAmberBadge() {
        val chrome = source("app/src/main/kotlin/io/orbitd/android/navigation/DrawerChrome.kt")
        assertTrue(chrome.contains("val badged = diskHeld && stateLabel == null"))
        assertTrue(chrome.contains("iconBadge = if (badged) ({ LowDiskBadge("))
        val shell = source("app/src/main/kotlin/io/orbitd/android/MainActivity.kt")
        assertTrue(shell.contains("diskHeld = sessions.any(QueuedDiskLow::holds),"))
    }
}
