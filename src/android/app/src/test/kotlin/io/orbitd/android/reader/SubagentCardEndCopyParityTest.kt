package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.io.File
import java.time.Instant
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The SubAgent card's end says what the web's says (board docs/mocks/subagent-card-and-end-line; web `SubagentCardEnd.tsx`, which landed
 * first): both read the same `sessions.*` catalog keys. A missing counterpart is a failure, never a skip.
 */
class SubagentCardEndCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/components/SubagentCardEnd.tsx").isFile }
    private val web = File(root, "src/web/src/components/SubagentCardEnd.tsx").readText()
    private val kotlin = listOf("SubagentCardEnd.kt", "SubagentBlock.kt").joinToString("\n") {
        File(root, "src/android/app/src/main/kotlin/io/orbitd/android/reader/$it").readText()
    }
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun has(literal: String) = assertTrue("SubagentCardEnd.tsx no longer contains $literal", web.contains(literal))

    /** [words] in both languages: the English unchanged, the Chinese its own. */
    private fun says(english: String, words: (OrbitL10n) -> String?) {
        assertEquals(english, words(OrbitL10n(UiLanguage.EN)))
        assertNotEquals(english, words(zh))
    }

    @Test fun sharedCatalogKeysMatchAcrossWebAndAndroid() {
        listOf("subagentBecauseInterrupted", "subagentBecauseFailed", "subagentBecauseStopped", "subagentDone", "subagentInterrupted",
            "subagentFailed", "subagentStopped", "subagentFilesLeft", "subagentShowFiles", "subagentFilesLeftInTree", "subagentMoreFiles",
            "transcriptWhatAgentRead", "subagentRun", "subagentReadAt", "subagentWaitingToRead", "subagentDontSend", "subagentStoppedWhen",
            "subagentFailedWhen", "subagentFailedHead", "subagentInterruptedWhen", "subagentInterruptedHead",
            // The wait for a slot, folded and opened.
            "subagentQueued", "subagentWaitingForSlotOn", "subagentWaitingForSlot", "subagentQueuePosition", "subagentSlotsInUse",
            "subagentAllSlotsInUse", "subagentFifoPosition", "subagentStartsWhenFree", "subagentWaited", "subagentStopping", "transcriptStop",
        ).forEach { key ->
            has("'sessions.$key'")
            assertTrue("the SubAgent card is missing Sessions.$key", Regex("""\bSessions\.$key\b""").containsMatchIn(kotlin))
        }
        has("const FILES_SHOWN = ${SubagentEnd.FILES_SHOWN};")
        has("files.slice(0, 2).map(basename)")
        has("`+\${files.length - first.length}`")
        has("join(' · ')")
    }

    @Test fun theEndRendersInEnglishAndSimplifiedChinese() {
        mapOf("INTERRUPTED" to "The runner hosting it stopped (a restart, an update or a crash) before it finished.",
            "FAILED" to "It did not finish its work.", "STOPPED" to "Stopped by the agent.").forEach { (status, english) ->
            says(english) { SubagentEnd.because(status, it) }
            says(status.lowercase()) { SubagentEnd.chip(status, it) }
        }
        says("1 file left uncommitted") { SubagentEnd.fileCount(1, it) }
        says("9 files left uncommitted") { SubagentEnd.fileCount(9, it) }
        says("9 files left uncommitted in the working tree:") { SubagentEnd.filesHead(9, it) }
        says("… 6 more") { SubagentEnd.more(6, it) }
        says("Run run-1") { SubagentEnd.runLine("run-1", null, it) }
        assertEquals("the names are the files' own", "a.kt · b.kt · +2", SubagentEnd.names(listOf("x/a.kt", "b.kt", "c.kt", "d.kt")))
    }

    @Test fun theHeadCarriesTheReasonAndTheTimeInBothLanguages() {
        val now = Instant.parse("2026-11-20T08:10:00Z")
        fun run(status: String, endedAt: String?) = SubagentRun.from(buildJsonObject {
            put("toolUseId", "t"); put("status", status); put("background", true); endedAt?.let { put("endedAt", it) } })!!
        val ended = "2026-11-20T08:00:00Z"
        mapOf(run("FAILED", ended) to "Failed 10m ago: it did not finish its work.", run("FAILED", null) to "Failed: it did not finish its work.",
            run("INTERRUPTED", ended) to "Interrupted 10m ago: the runner hosting it stopped (a restart, an update or a crash) before it finished.",
            run("STOPPED", ended) to "Stopped 10m ago by the agent.", run("STOPPED", null) to "Stopped by the agent.",
        ).forEach { (run, english) -> says(english) { SubagentEnd.head(run, now, it) } }
        assertNull(SubagentEnd.head(run("DONE", ended), now, zh))
    }
}
