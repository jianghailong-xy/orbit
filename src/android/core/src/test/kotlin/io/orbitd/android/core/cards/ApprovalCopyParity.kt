package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import java.io.File

/** The approval cards say one thing on every client by reading one catalog key: the web's `ApprovalPanel.tsx` and the Android card
 * that draws the same words name the same `sessions.*` keys, and each has words of its own in Simplified Chinese. */
internal object ApprovalCopyParity {
    val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private val root = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
        .first { File(it, "src/web/src/components/ApprovalPanel.tsx").isFile }

    fun source(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText()

    fun assertShared(kotlinFile: String, keys: List<String>, web: String = "src/web/src/components/ApprovalPanel.tsx") {
        val webText = source(web)
        val kotlin = source("src/android/core/src/main/kotlin/io/orbitd/android/core/cards/$kotlinFile")
        for (key in keys) {
            assertTrue("$web missing sessions.$key", webText.contains("sessions.$key'"))
            assertTrue("$kotlinFile missing Sessions.$key", Regex("""Sessions\.$key\b""").containsMatchIn(kotlin))
        }
    }

    /** [words] in both languages: the English unchanged, the Chinese its own. */
    fun assertTranslated(english: String, words: (OrbitL10n) -> String) {
        assertEquals(english, words(OrbitL10n(UiLanguage.EN)))
        assertNotEquals(english, words(zh))
    }
}
