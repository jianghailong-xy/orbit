package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Shared catalog-key parity between Web `src/web/src/lib/runnerAccountCopy.ts` and Android's
 * `RunnerAccountCopy`, verifying identical `settings.*` catalog keys and `en`/`zh-Hans` output.
 */
class RunnerAccountCopyParityTest {
    private val root: File by lazy {
        val found = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, "src/web/src/lib/runnerAccountCopy.ts").isFile }
        assertNotNull("the repository root was not found above the test's working directory", found)
        found!!
    }

    private val sharedKeys = listOf(
        "runnerAccountRemoveTitle",
        "runnerAccountRemoveDetail",
        "runnerDefaultRemoveDetail",
        "runnerAccountRemoveDetailAutomatic",
        "runnerAccountRemoveDetailLast",
        "runnerDefaultRemovedLine",
        "runnerDefaultUseAgain",
        "runnerDefaultUseAgainFailed",
        "runnerAccountInUseOne",
        "runnerAccountInUseMany",
        "runnerAccountMovingOne",
        "runnerAccountMovingMany",
        "runnerAccountInUseOpen",
        "runnerAccountInUseRunning",
        "runnerAccountInUseWaiting",
        "runnerAccountInUseUntitled",
        "runnerAccountSetDefault",
        "runnerAccountSetDefaultHint",
        "runnerAccountSetDefaultOffline",
        "runnerAccountSetDefaultUpdate",
        "runnerAccountSetDefaultBusy",
        "runnerAccountSetDefaultTitle",
        "runnerAccountSetDefaultDetail",
        "runnerAccountSetDefaultConfirm",
        "runnerAccountSettingDefault",
        "runnerAccountSettingDefaultOne",
        "runnerAccountSettingDefaultMany",
        "runnerAccountSettingDefaultTerminal",
        "runnerAccountSetDefaultFailed",
        "runnerAccountSetDefaultUnchanged",
        "runnerAccountFormerDefault",
        "runnerDefaultSignOutTitle",
        "runnerDefaultSignOutDetail",
        "runnerDefaultSignOutTerminal",
        "runnerDefaultSignOutConfirm",
        "runnerDefaultSignOut",
        "runnerDefaultSigningOut",
        "runnerDefaultSignOutRunningOne",
        "runnerDefaultSignOutRunningMany",
        "runnerDefaultSignOutRunningDetail",
        "runnerDefaultSignOutFailed",
    )

    @Test fun sharedCatalogKeysMatchAcrossWebAndAndroid() {
        val web = File(root, "src/web/src/lib/runnerAccountCopy.ts").readText()
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/management/RunnerPage.kt").readText()
        for (key in sharedKeys) {
            assertTrue("Web runnerAccountCopy.ts missing settings.$key", web.contains("settings.$key"))
            assertTrue("Android RunnerPage.kt missing Settings.$key", kt.contains("Settings.$key"))
        }
    }

    @Test fun rendersInEnglishAndSimplifiedChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)

        assertEquals("Remove Default?", RunnerAccountCopy.removeTitle("Default", en))
        assertEquals(zh.t(Settings.runnerAccountRemoveTitle, mapOf("name" to "Default")), RunnerAccountCopy.removeTitle("Default", zh))
        assertNotEquals(RunnerAccountCopy.removeTitle("Default", en), RunnerAccountCopy.removeTitle("Default", zh))

        assertEquals("Make Work the default?", RunnerAccountCopy.setDefaultTitle("Work", en))
        assertEquals(zh.t(Settings.runnerAccountSetDefaultTitle, mapOf("name" to "Work")), RunnerAccountCopy.setDefaultTitle("Work", zh))

        assertEquals(
            "3 sessions are running on Default. Sign out anyway?",
            RunnerAccountCopy.defaultSignOutRunningMany(3, "Default", en),
        )
        assertEquals(
            zh.t(Settings.runnerDefaultSignOutRunningMany, mapOf("count" to 3, "name" to "Default")),
            RunnerAccountCopy.defaultSignOutRunningMany(3, "Default", zh),
        )
    }
}
