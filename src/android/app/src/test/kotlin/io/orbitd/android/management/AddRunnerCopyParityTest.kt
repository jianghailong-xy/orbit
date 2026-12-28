package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/**
 * Shared catalog-key parity between Web `src/web/src/lib/runnerCopy.ts` and Android's Add Runner
 * section in `RunnerCopy`, verifying identical `settings.*` catalog keys and `en`/`zh-Hans` output.
 */
class AddRunnerCopyParityTest {
    private val root: File by lazy {
        val found = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, "src/web/src/lib/runnerCopy.ts").isFile }
        assertNotNull("the repository root was not found above the test's working directory", found)
        found!!
    }

    private val sharedKeys = listOf(
        "runnerNoBrowser",
        "runnerDeviceCode",
        "runnerDeviceCodePlaceholder",
        "runnerDeviceCodeFooter",
        "runnerApprove",
        "runnerReregister",
        "runnerDeny",
        "runnerDeviceApproved",
        "runnerDeviceApprovedDetail",
        "runnerDeviceDenied",
        "runnerDeviceDeniedDetail",
        "runnerDeviceNameTaken",
        "runnerDeviceLastOnline",
        "runnerDeviceNameTakenDetail",
        "runnerEnrollTitle",
        "runnerEnrollReregisterTitle",
        "runnerEnrollLead",
        "runnerEnrollCodeHint",
        "runnerEnrollNote",
        "runnerEnrollExpired",
        "runnerEnrollExpiredDetail",
        "runnerAskAgent",
        "runnerAskAgentHelp",
        "runnerRunYourself",
        "runnerAddLead",
    )

    @Test fun sharedCatalogKeysMatchAcrossWebAndAndroid() {
        val web = File(root, "src/web/src/lib/runnerCopy.ts").readText()
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/management/RunnerPage.kt").readText()
        for (key in sharedKeys) {
            assertTrue("Web runnerCopy.ts missing settings.$key", web.contains("settings.$key"))
            assertTrue("Android RunnerPage.kt missing Settings.$key", kt.contains("Settings.$key"))
        }
    }

    @Test fun rendersInEnglishAndSimplifiedChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)

        assertEquals("Approve this machine?", RunnerCopy.enrollTitle(en))
        assertEquals(zh.t(Settings.runnerEnrollTitle), RunnerCopy.enrollTitle(zh))
        assertNotEquals(RunnerCopy.enrollTitle(en), RunnerCopy.enrollTitle(zh))

        assertEquals("Ask the agent on that machine", RunnerCopy.askAgent(en))
        assertEquals(zh.t(Settings.runnerAskAgent), RunnerCopy.askAgent(zh))

        assertEquals("\"mac\" is already on your account", RunnerCopy.deviceNameTaken("mac", en))
        assertEquals(zh.t(Settings.runnerDeviceNameTaken, mapOf("name" to "mac")), RunnerCopy.deviceNameTaken("mac", zh))
    }

    @Test fun theSameNamesNoticeSaysWhenThatRunnerWasLastOnlineOnlyWhenTheServerSays() {
        val nowMs = Instant.parse("2026-10-28T12:00:00Z").toEpochMilli()
        assertEquals(
            "Last online 3d ago. ${RunnerCopy.DEVICE_NAME_TAKEN_DETAIL}",
            RunnerPage.deviceNameTakenDetail(buildJsonObject { put("existingLastSeenAt", "2026-10-25T11:00:00.000Z") }, nowMs),
        )
        assertEquals(
            "Last online 5m ago. ${RunnerCopy.DEVICE_NAME_TAKEN_DETAIL}",
            RunnerPage.deviceNameTakenDetail(buildJsonObject { put("existingLastSeenAt", "2026-10-28T11:55:00.000Z") }, nowMs),
        )
        assertEquals(
            RunnerCopy.DEVICE_NAME_TAKEN_DETAIL,
            RunnerPage.deviceNameTakenDetail(buildJsonObject { put("existingLastSeenAt", JsonNull) }, nowMs),
        )
        assertEquals(RunnerCopy.DEVICE_NAME_TAKEN_DETAIL, RunnerPage.deviceNameTakenDetail(buildJsonObject { }, nowMs))
    }
}
