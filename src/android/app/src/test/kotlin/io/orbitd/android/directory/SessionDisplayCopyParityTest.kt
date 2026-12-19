package io.orbitd.android.directory

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The three state words and every mark's word and tone are web's (`src/web/src/lib/sessionDisplay.ts`, the approved board's two
 * functions), in the same drawing order. A missing counterpart is a failure, never a skip. */
class SessionDisplayCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib").isDirectory }
    private val web = File(root, "src/web/src/lib/sessionDisplay.ts").readText()

    @Test fun theStateWordsAndIconsAreTheWebs() {
        SessionDisplayState.entries.forEach { state ->
            val icon = state.icon.name.lowercase()
            val line = when (state) {
                SessionDisplayState.QUEUED -> "  PENDING: { word: '${state.word}', icon: '$icon' },"
                SessionDisplayState.RUNNING -> "  RUNNING: { word: '${state.word}', icon: '$icon' },"
                SessionDisplayState.IDLE -> "  IDLE: { word: '${state.word}', icon: '$icon' },"
                SessionDisplayState.SANDBOX_QUEUED -> {
                    assertTrue(web.contains("return { phase, word: SANDBOX_QUEUED_LINE, icon: '$icon' }"))
                    "export const SANDBOX_QUEUED_LINE = '${state.word}';"
                }
            }
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
        }
    }

    @Test fun theMarksAreTheWebsInTheWebsOrder() {
        // The six literals web's SESSION_MARKS declares, then the failure marks it spreads in from sessionFailureCopy —
        // read from the golden table both spread from, so a drift between the two files is caught here too.
        val golden = File(root, "src/shared/src/sessionFailureCopy.golden.json").also {
            assertTrue("the golden failure-copy table is missing", it.isFile) }.readText()
        val failureMarks = Regex("^    \"([A-Z_]+)\": \\{", RegexOption.MULTILINE)
            .findAll(golden.substringAfter("\"marks\"").substringBefore("\"classMarks\"")).map { it.groupValues[1] }.toList()
        assertEquals("the golden table's marks changed", 8, failureMarks.size)
        SessionMark.entries.take(6).forEach { mark ->
            val line = "  ${mark.name}: { word: '${mark.word}', tone: '${mark.tone.name.lowercase()}' },"
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
        }
        val declared = Regex("^  ([A-Z_]+): \\{ word: '", RegexOption.MULTILINE).findAll(web.substringAfter("export const SESSION_MARKS"))
            .map { it.groupValues[1] }.toList()
        assertEquals(declared + failureMarks, SessionMark.entries.map { it.name })
    }

    @Test fun theRowIconTipsAreTheWebs() {
        SessionRowIcon.entries.forEach { icon ->
            val line = "  ${icon.name}: '${icon.tip}',"
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
        }
    }
}
