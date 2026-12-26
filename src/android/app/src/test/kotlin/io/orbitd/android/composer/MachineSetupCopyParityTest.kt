package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/**
 * Shared catalog-key parity between Swift's `MachineSetupCopy.swift` (and Web `machineSetupCopy.ts`)
 * and Android's `MachineSetupCopy.kt`, verifying identical `Settings.machineSetup*` keys and
 * `en`/`zh-Hans` output.
 */
class MachineSetupCopyParityTest {
    private val root: File by lazy {
        generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, "src/macos/OrbitKit/Sources/OrbitKit/App/MachineSetupCopy.swift").isFile }
            .also { assertNotNull("the repository root was not found above the test's working directory", it) }!!
    }

    private val sharedKeys = listOf(
        "machineSetupTitle",
        "machineSetupNeedsUpdate",
        "machineSetupOpenMachine",
        "machineSetupFolder",
        "machineSetupNewFolderName",
        "machineSetupFolderHint",
        "machineSetupNewFolderMeta",
        "machineSetupNewFolderDone",
        "machineSetupNewFolderInvalid",
        "machineSetupNewFolderIsFile",
        "machineSetupOr",
        "machineSetupFolderNameInstead",
        "machineSetupFromGithub",
        "machineSetupNewTag",
        "machineSetupGithubMeta",
        "machineSetupConnectGithub",
        "machineSetupConnectGithubMeta",
        "machineSetupGithubSignInAgain",
        "machineSetupReconnectGithub",
        "machineSetupGithubConnectFailed",
        "machineSetupGithubAccount",
        "machineSetupGithubAccountWithRepos",
        "machineSetupGithubSearch",
        "machineSetupGithubNotListed",
        "machineSetupGithubAddRepositories",
        "machineSetupGithubLoading",
        "machineSetupGithubNone",
        "machineSetupGithubListFailed",
        "machineSetupGithubPrivate",
        "machineSetupGithubClonedMeta",
        "machineSetupOtherBranch",
        "machineSetupDefaultBranch",
        "machineSetupBranch",
        "machineSetupGithubFolderExists",
        "machineSetupGithubDone",
        "machineSetupGithubDonePath",
        "machineSetupCloneUpdating",
        "machineSetupCloneNeedsUpdate",
        "machineSetupPushedJustNow",
        "machineSetupPushedMinutesAgo",
        "machineSetupPushedHoursAgo",
        "machineSetupPushedYesterday",
        "machineSetupPushedOnDate",
        "machineSetupChange",
        "machineSetupChecking",
        "machineSetupNoSuchDirectory",
        "machineSetupFoundPrefix",
        "machineSetupNotGit",
        "machineSetupGit",
        "machineSetupGitBranch",
        "machineSetupNotADirectory",
        "machineSetupNoAnswer",
        "machineSetupCouldNotCheck",
        "machineSetupCheckAgain",
        "machineSetupOnAKey",
        "machineSetupOnAPool",
        "machineSetupNewWorkspaceTitle",
        "machineSetupNewWorkspaceLead",
        "machineSetupNewFolderWithWorkspace",
        "machineSetupName",
        "machineSetupNamePlaceholder",
        "machineSetupNameHint",
        "machineSetupNameEdited",
        "machineSetupNameEmpty",
        "machineSetupOfflineCreate",
        "machineSetupConnectingCreate",
        "machineSetupUpdatingCreate",
        "machineSetupFolderOrPathHint",
        "machineSetupPathUnchecked",
        "machineSetupCreate",
        "machineSetupCreateFailed",
        "machineSetupComposerPlaceholder",
        "machineSetupHeldWaiting",
        "machineSetupCreatedWorkspace",
        "machineSetupCreatedOn",
        "machineSetupCreatedRename",
        "machineSetupCreatedSettings",
        "machineSetupCreatedRenameLabel",
        "machineSetupCreatedRenameFailed",
        "machineSetupCloneCloning",
        "machineSetupCloneWaiting",
        "machineSetupCloneCouldNot",
        "machineSetupCloneCouldNotWhy",
        "machineSetupCloneAppRemoved",
        "machineSetupCloneInstallOnGithub",
        "machineSetupCloneSignInExpired",
        "machineSetupCloneReconnect",
        "machineSetupCloneRetry",
        "machineSetupCloneRetryFailed",
        "machineSetupCloneStartsWhenDone",
        "machineSetupStartASession",
        "machineSetupRegisterNext",
        "machineSetupUseApiKey",
        "machineSetupPageTitle",
        "machineSetupMachineEmptyHere",
        "machineSetupRunnerWorkspacesTap",
        "machineSetupNoWorkspacesYet",
        "machineSetupNoWorkspacesDetail",
    )

    @Test fun sharedCatalogKeysMatchAcrossSwiftAndAndroid() {
        val swift = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/MachineSetupCopy.swift").readText()
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/composer/MachineSetupCopy.kt").readText()
        for (key in sharedKeys) {
            assertTrue("Swift MachineSetupCopy.swift missing OrbitL10n.Settings.$key", swift.contains("OrbitL10n.Settings.$key"))
            assertTrue("Android MachineSetupCopy.kt missing Settings.$key", kt.contains("Settings.$key"))
        }
    }

    @Test fun rendersInEnglishAndSimplifiedChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)

        assertEquals("Set up studio-mac", MachineSetupCopy.setupTitle("studio-mac", en))
        assertEquals(zh.t(Settings.machineSetupTitle, mapOf("machine" to "studio-mac")), MachineSetupCopy.setupTitle("studio-mac", zh))
        assertNotEquals(MachineSetupCopy.setupTitle("studio-mac", en), MachineSetupCopy.setupTitle("studio-mac", zh))

        assertEquals("Signed in to GitHub as @octocat · 1 repository", MachineSetupCopy.setupGithubAccount("octocat", 1, en))
        assertEquals("Signed in to GitHub as @octocat · 3 repositories", MachineSetupCopy.setupGithubAccount("octocat", 3, en))
        assertEquals("Signed in to GitHub as @octocat", MachineSetupCopy.setupGithubAccount("octocat", null, en))
        assertNotEquals(
            MachineSetupCopy.setupGithubAccount("octocat", 3, en),
            MachineSetupCopy.setupGithubAccount("octocat", 3, zh),
        )

        val nowMs = Instant.parse("2026-10-20T12:00:00Z").toEpochMilli()
        assertEquals("pushed 5 minutes ago", MachineSetupCopy.pushedAgo("2026-10-20T11:55:00Z", nowMs, en))
        assertEquals(zh.t(Settings.machineSetupPushedMinutesAgo, mapOf("count" to 5)), MachineSetupCopy.pushedAgo("2026-10-20T11:55:00Z", nowMs, zh))
        assertEquals("pushed Oct 1", MachineSetupCopy.pushedAgo("2026-10-01T12:00:00Z", nowMs, en))
        assertNotEquals(
            MachineSetupCopy.pushedAgo("2026-10-01T12:00:00Z", nowMs, en),
            MachineSetupCopy.pushedAgo("2026-10-01T12:00:00Z", nowMs, zh),
        )
    }
}
