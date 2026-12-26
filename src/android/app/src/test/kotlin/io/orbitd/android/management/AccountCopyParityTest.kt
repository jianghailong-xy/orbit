package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Shared catalog-key parity for `AccountCopy` (engine accounts and Antigravity Google sign-in),
 * verifying all copy is backed by shared `Settings.*` / `Common.*` catalog keys and renders
 * properly in both `en` and `zh-Hans`.
 */
class AccountCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/shared/locales/en/settings.json").isFile }

    private val sharedSettingsKeys = listOf(
        "accountCopySignInAgain",
        "accountCopySignInWithGoogle",
        "runnerEngineRenew",
        "runnerEngineAccountSignedOutNote",
        "runnerEngineKeychainUnreadableNote",
        "runnerUnitDay",
        "runnerUnitDays",
        "accountCopyEnvKey",
        "accountCopyEnvKeyLine",
        "runnerResourcesUpdate",
        "accountCopyHintUpdate",
        "accountCopyGoogleTermsWarning",
        "accountCopyGoogleTerms",
        "accountCopyRename",
        "accountCopyPause",
        "accountCopyResumeNow",
        "accountCopyChangeDuration",
        "accountCopyRemove",
        "accountCopyAddAccount",
        "accountCopyEnterCode",
        "accountCopyCopyCodeAndOpen",
        "runnerCopy",
        "accountCopyCopied",
        "accountCopyOpenPage",
        "accountCopyPasteTheCode",
        "accountCopyApproveThenPaste",
        "accountCopySubmit",
        "accountCopyWaitingForApproval",
        "runnerEngineLoginExpires",
        "runnerEngineSignedOutAlone",
        "runnerEngineNext",
    )

    @Test fun accountWordsAreBackedBySharedCatalogKeys() {
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/management/RunnerPage.kt").readText()
        val enJson = File(root, "src/shared/locales/en/settings.json").readText()
        val zhJson = File(root, "src/shared/locales/zh-Hans/settings.json").readText()
        for (key in sharedSettingsKeys) {
            assertTrue("Android RunnerPage.kt missing Settings.$key", kt.contains("Settings.$key"))
            assertTrue("en/settings.json missing $key", enJson.contains("\"$key\""))
            assertTrue("zh-Hans/settings.json missing $key", zhJson.contains("\"$key\""))
        }
    }

    @Test fun rendersInEnglishAndSimplifiedChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)

        assertEquals("Sign In Again", AccountCopy.signInAgain(en))
        assertEquals(zh.t(Settings.accountCopySignInAgain), AccountCopy.signInAgain(zh))
        assertNotEquals(AccountCopy.signInAgain(en), AccountCopy.signInAgain(zh))

        assertEquals("Login expires in 3 days", AccountCopy.loginExpires(3, AccountCopy.unitDays(en), en))
        assertEquals(
            zh.t(Settings.runnerEngineLoginExpires, mapOf("count" to 3, "unit" to AccountCopy.unitDays(zh))),
            AccountCopy.loginExpires(3, AccountCopy.unitDays(zh), zh),
        )
        assertNotEquals(
            AccountCopy.loginExpires(3, AccountCopy.unitDays(en), en),
            AccountCopy.loginExpires(3, AccountCopy.unitDays(zh), zh),
        )

        assertEquals("Next: Work", AccountCopy.next("Work", en))
        assertEquals(zh.t(Settings.runnerEngineNext, mapOf("account" to "Work")), AccountCopy.next("Work", zh))
    }
}
