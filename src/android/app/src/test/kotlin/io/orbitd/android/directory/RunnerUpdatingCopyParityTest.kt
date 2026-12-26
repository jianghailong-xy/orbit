package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/**
 * Shared catalog-key parity between Web `src/web/src/lib/runnerSlots.ts` (runner_updating half) and
 * Android's `RunnerUpdating`, verifying identical `settings.*` catalog keys and `en`/`zh-Hans` output.
 */
class RunnerUpdatingCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/runnerSlots.ts").isFile }

    private val sharedKeys = listOf(
        "runnerUpdatingTitle",
        "runnerUpdatingTag",
        "runnerStoppingTitle",
        "runnerStoppingTag",
        "runnerUpdatingQueued",
        "runnerUpdatingTheRunner",
        "runnerUpdatingIt",
        "runnerUpdatingTurnsFinish",
        "runnerUpdatingMoreTurns",
        "runnerUpdatingStoppingLead",
        "runnerUpdatingToVersionLead",
        "runnerUpdatingBareLead",
        "runnerUpdatingStartsNoNewWork",
        "runnerUpdatingTurnsEnd",
        "runnerUpdatingSessionStartsRightAfter",
        "runnerUpdatingSessionStartsOnceBack",
        "runnerUpdatingMessageStopsAfterTurns",
        "runnerUpdatingMessageStopsNow",
        "runnerUpdatingMessageUpdatesToAfterTurns",
        "runnerUpdatingMessageUpdatesAfterTurns",
        "runnerUpdatingMessageUpdatesToNow",
        "runnerUpdatingMessageUpdatesNow",
        "runnerUpdatingWaitingLessThanMinute",
        "runnerUpdatingWaitingMinutes",
        "runnerUpdatingWaitingHours",
        "runnerUpdatingWaitingHoursMinutes",
        "runnerAccountInUseUntitled",
        "poolListSeparator",
        "poolListLastSeparator",
    )

    @Test fun sharedCatalogKeysMatchAcrossWebAndAndroid() {
        val web = File(root, "src/web/src/lib/runnerSlots.ts").readText()
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/directory/RunnerUpdating.kt").readText()
        for (key in sharedKeys) {
            assertTrue("Web runnerSlots.ts missing settings.$key", web.contains("settings.$key"))
            assertTrue("Android RunnerUpdating.kt missing Settings.$key", kt.contains("Settings.$key"))
        }
        assertTrue(web.contains("queuedReason === 'runner_updating'"))
        assertTrue(web.contains("gate?.queuedRunnerUpdate?.stopping === true"))
    }

    @Test fun rendersUpdatingAndStoppingInEnglishAndSimplifiedChinese() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val now = Instant.parse("2026-11-12T12:00:00Z")
        val gate = QueuedGate(
            queuedReason = "runner_updating",
            queuedActive = 2,
            queuedRunnerUpdate = QueuedRunnerUpdate(
                targetVersion = "0.1.254",
                since = now.minusSeconds(38 * 60).toString(),
                turns = listOf(
                    QueuedRunnerUpdate.Turn("a1", "Backfill missing shard rows"),
                    QueuedRunnerUpdate.Turn("b2", "Why are 11-08 metrics zero"),
                ),
            ),
        )

        assertEquals("Runner updating", RunnerUpdating.runnerUpdatingTitle(gate, en))
        assertEquals(zh.t(Settings.runnerUpdatingTitle), RunnerUpdating.runnerUpdatingTitle(gate, zh))
        assertNotEquals(RunnerUpdating.runnerUpdatingTitle(gate, en), RunnerUpdating.runnerUpdatingTitle(gate, zh))

        val enPlain = RunnerUpdating.runnerUpdatingPlain(RunnerUpdating.runnerUpdatingDescription(gate, "studio-mac", en))
        val zhPlain = RunnerUpdating.runnerUpdatingPlain(RunnerUpdating.runnerUpdatingDescription(gate, "studio-mac", zh))
        assertEquals(
            "studio-mac is updating to 0.1.254. It starts no new work until 2 turns finish: Backfill missing shard rows and Why are 11-08 metrics zero. This session starts right after.",
            enPlain,
        )
        assertTrue(zhPlain.contains("studio-mac"))
        assertTrue(zhPlain.contains("0.1.254"))
        assertNotEquals(enPlain, zhPlain)

        assertEquals("Waiting 38 min", RunnerUpdating.runnerUpdatingWaited(gate, now, en))
        assertEquals(zh.t(Settings.runnerUpdatingWaitingMinutes, mapOf("minutes" to 38)), RunnerUpdating.runnerUpdatingWaited(gate, now, zh))

        val stopping = gate.copy(queuedRunnerUpdate = gate.queuedRunnerUpdate!!.copy(stopping = true, targetVersion = null))
        assertEquals("Runner stopping", RunnerUpdating.runnerUpdatingTitle(stopping, en))
        assertEquals(zh.t(Settings.runnerStoppingTitle), RunnerUpdating.runnerUpdatingTitle(stopping, zh))
        assertEquals(
            "HPC starts no new turns until 2 turns finish, then stops. This message is sent once it is back.",
            RunnerUpdating.runnerUpdatingMessageText(stopping, "HPC", en),
        )
        assertNotEquals(
            RunnerUpdating.runnerUpdatingMessageText(stopping, "HPC", en),
            RunnerUpdating.runnerUpdatingMessageText(stopping, "HPC", zh),
        )
    }
}
