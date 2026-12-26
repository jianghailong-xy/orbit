package io.orbitd.android.reader

import io.orbitd.android.core.cards.BgJob
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The Job card says what the web's says (board 350t1lTONlrPMjilBdXx7; web `JobCard.tsx` and `lib/bgJobCard.ts`, which landed first), by
 * the same `sessions.*` catalog keys. A missing counterpart is a failure, never a skip.
 */
class JobCardCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/components/JobCard.tsx").isFile }
    private fun read(path: String) = File(root, path).readText()
    private val card = read("src/web/src/components/JobCard.tsx")
    private val lib = read("src/web/src/lib/bgJobCard.ts")
    private val tray = read("src/web/src/components/BackgroundShellsTray.tsx")
    private val kotlin = read("src/android/core/src/main/kotlin/io/orbitd/android/core/cards/BgJob.kt") +
        read("src/android/app/src/main/kotlin/io/orbitd/android/reader/JobCard.kt")
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun has(source: String, name: String, literal: String) = assertTrue("$name no longer contains $literal", source.contains(literal))

    private fun shares(source: String, name: String, vararg keys: String) = keys.forEach { key ->
        has(source, name, "'sessions.$key'")
        assertTrue("the Android job card is missing Sessions.$key", Regex("""\bSessions\.$key\b""").containsMatchIn(kotlin))
    }

    private fun says(english: String, words: (OrbitL10n) -> String?) {
        assertEquals(english, words(OrbitL10n(UiLanguage.EN)))
        assertNotEquals(english, words(zh))
    }

    @Test fun sharedCatalogKeysMatchAcrossWebAndAndroid() {
        has(lib, "bgJobCard.ts", "export const BG_RUN_TOOL = '${BgJob.TOOL}';")
        shares(card, "JobCard.tsx", "transcriptJobShowFull", "transcriptJobShowAll", "transcriptJobWoke", "transcriptWhatAgentRead",
            "transcriptJobStopTitle", "transcriptStop", "transcriptJobQuiet", "transcriptJobExit", "transcriptJobKilled",
            "transcriptJobNewOutput", "transcriptJobStarted", "transcriptOnPlace", "subagentReadAt", "subagentDone",
            "subagentFailed")
        // How long it ran is said under the output, by the line the Background list shares.
        shares(read("src/web/src/lib/jobOutput.ts"), "jobOutput.ts", "transcriptJobRan")
        // The Background tray asks the card's own question before it stops a job.
        assertTrue("BackgroundShellsTray.tsx asks something else",
            listOf("title=\"Stop this job?\"", "title={t('sessions.transcriptJobStopTitle')}").any(tray::contains))
        has(card, "JobCard.tsx", "export const TAIL_PACE_MS = 5_000;")
        has(card, "JobCard.tsx", "export const TAIL_RETRY_MS = 30_000;")
        has(card, "JobCard.tsx", "const OPEN_LINES = ${BgJob.OPEN_LINES};")
        assertEquals(5_000L, BgJob.TAIL_PACE_MS); assertEquals(30_000L, BgJob.TAIL_RETRY_MS)
        // Popconfirm's own default cancelText.
        has(read("src/web/src/components/ui/Popconfirm.tsx"), "Popconfirm.tsx", "cancelText ?? t('common.cancel')")
        has(kotlin, "JobCard.kt", "l10n.t(Common.cancel)")
    }

    @Test fun theCardsWordsRenderInEnglishAndSimplifiedChinese() {
        says("quiet 10m") { BgJob.quiet(600_000, it) }
        says("exit 137") { BgJob.exit(137, it) }
        says("Show all 52 lines") { BgJob.showAll(52, it) }
        says("Woke the agent 1 time") { BgJob.woke(1, it) }
        says("Woke the agent 3 times") { BgJob.woke(3, it) }
    }

    @Test fun everyKilledLineIsTheWebs() {
        listOf("requested" to "transcriptJobKilledByAgent", "stopped_by_owner" to "transcriptJobKilledByOwner",
            "runner_shutdown" to "transcriptJobKilledWithRunner", "session_cancelled" to "transcriptJobKilledWithSession",
            "not_allowed" to "transcriptJobNotAllowed").forEach { (reason, key) ->
            assertTrue("bgJobCard.ts no longer says sessions.$key for $reason",
                Regex("""case '$reason':\s*(?:case '\w+':\s*)*return t\('sessions\.$key'\);""").containsMatchIn(lib))
            assertEquals(OrbitL10n(UiLanguage.EN).t("sessions.$key"), BgJob.killedBy(reason))
            assertEquals(zh.t("sessions.$key"), BgJob.killedBy(reason, zh))
            assertNotEquals(BgJob.killedBy(reason), BgJob.killedBy(reason, zh))
        }
    }

    @Test fun theElapsedTimeAndTheTwoLineHeaderFollowTheWeb() {
        has(lib, "bgJobCard.ts", "if (minutes >= 20) return `\${minutes}m`;")
        has(lib, "bgJobCard.ts", "padStart(2, '0')")
        // R4: at phone width the kind and the run time leave the first line for a second one; the web's PHONE_QUERY is that breakpoint.
        val query = File(root, "src/web/src/lib/useMediaQuery.ts").readText()
        has(query, "useMediaQuery.ts", "PHONE_QUERY")
        assertTrue("the web breakpoint names ${PHONE_WIDTH_DP}px", Regex("PHONE_QUERY\\s*=\\s*'\\(max-width:\\s*(\\d+)px\\)'").find(query)
            ?.groupValues?.get(1)?.toInt() == PHONE_WIDTH_DP)
    }
}
