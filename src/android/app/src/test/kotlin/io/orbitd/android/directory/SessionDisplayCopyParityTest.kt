package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The state words and every mark's word and tone are web's (`src/web/src/lib/sessionDisplay.ts`, the approved board's two
 * functions), in the same drawing order and off the same catalog keys. A missing counterpart is a failure, never a skip. */
class SessionDisplayCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib").isDirectory }
    private val web = File(root, "src/web/src/lib/sessionDisplay.ts").readText()
    private val kotlin = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/directory/SessionListL10n.kt").readText()
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** The catalog key SessionListL10n.kt says [value] with, as web writes it. */
    private fun key(value: String): String =
        Regex("${Regex.escape(value)} -> (Sessions|Common)\\.(\\w+)").find(kotlin)?.let { "${it.groupValues[1].lowercase()}.${it.groupValues[2]}" }
            ?: throw AssertionError("SessionListL10n.kt has no word for $value")

    @Test fun theStateWordsAndIconsAreTheWebs() {
        val states = mapOf(SessionDisplayState.QUEUED to "PENDING", SessionDisplayState.RUNNING to "RUNNING", SessionDisplayState.IDLE to "IDLE")
        SessionDisplayState.entries.forEach { state ->
            val icon = state.icon.name.lowercase()
            val key = key("SessionDisplayState.${state.name}")
            val line = states[state]?.let { "  $it: { key: '$key', icon: '$icon' }," }
                ?: "return { phase, word: sandboxQueuedLine(t), icon: '$icon' }".also {
                    assertTrue(Regex("sandboxQueuedLine = [^;]*t\\('${Regex.escape(key)}'\\)").containsMatchIn(web))
                }
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
            assertEquals(state.word, state.localizedWord(en))
            assertTrue("${state.word} has no translation", state.localizedWord(zh) != state.word)
        }
    }

    @Test fun theMarksAreTheWebsInTheWebsOrder() {
        // The six base marks web's MARKS declares with string keys, then the eight failure marks from sessionFailureCopy —
        // read from the golden table both share, so a drift between the two files is caught here too.
        val golden = File(root, "src/shared/src/sessionFailureCopy.golden.json").also {
            assertTrue("the golden failure-copy table is missing", it.isFile) }.readText()
        val failureMarks = Regex("^    \"([A-Z_]+)\": \\{", RegexOption.MULTILINE)
            .findAll(golden.substringAfter("\"marks\"").substringBefore("\"classMarks\"")).map { it.groupValues[1] }.toList()
        assertEquals("the golden table's marks changed", 8, failureMarks.size)
        SessionMark.entries.take(6).forEach { mark ->
            val line = "  ${mark.name}: { key: '${key("SessionMark.${mark.name}")}', tone: '${mark.tone.name.lowercase()}' },"
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
            assertEquals(mark.word, mark.localizedWord(en))
            assertTrue("${mark.word} has no translation", mark.localizedWord(zh) != mark.word)
        }
        SessionMark.entries.drop(6).forEach { mark ->
            val line = "  ${mark.name}: { key: SESSION_FAILURE_MARK_KEYS.${mark.name},"
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
            assertEquals(mark.word, mark.localizedWord(en))
            assertTrue("${mark.word} has no translation", mark.localizedWord(zh) != mark.word)
        }
        val declared = Regex("^  ([A-Z_]+): \\{ key: '", RegexOption.MULTILINE).findAll(web.substringAfter("const MARKS"))
            .map { it.groupValues[1] }.toList()
        assertEquals(declared + failureMarks, SessionMark.entries.map { it.name })
    }

    @Test fun theRowIconTipsAreTheWebs() {
        SessionRowIcon.entries.forEach { icon ->
            val line = "  ${icon.name}: '${key("SessionRowIcon.${icon.name}")}',"
            assertTrue("sessionDisplay.ts no longer says \"$line\"", web.contains(line))
            assertEquals(icon.tip, icon.localizedTip(en))
        }
    }
}
