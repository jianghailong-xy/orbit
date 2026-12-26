package io.orbitd.android.translation

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.translation.Translation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Settings › Translation says the same words on Android as on Web and on iOS/macOS (project instructions: "Keep the copy strings
 * identical across clients"): every [TranslationCopy] string, and every language's name, appears in each client's own source.
 *
 * A client whose source no longer holds the feature at all (no "Translate conversations") FAILS, naming it: a cross-client check never
 * skips (CrossClientChecksNeverSkipTest).
 */
class TranslationCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src").isDirectory && File(it, "src/macos").isDirectory }

    private fun words(): Map<String, String> = TranslationCopy::class.java.declaredFields.mapNotNull { field ->
        field.isAccessible = true
        (runCatching { field.get(null) ?: field.get(TranslationCopy) }.getOrNull() as? String)?.let { field.name to it }
    }.toMap()

    /** A client's sources as one text: inline tags (`<code>`) out, string concatenation joined, every run of white space one space — so a sentence
     * that wraps, or wraps a `<code>` round a name, still reads as the sentence. */
    private fun source(dir: String, extensions: Set<String>): String = File(root, dir).walkTopDown()
        .filter { it.isFile && it.extension in extensions && !it.name.contains(".test.") && listOf("/Tests/", "/.build/", "/DerivedData/").none(it.path::contains) }
        .joinToString("\n") { it.readText() }
        .replace(Regex("\"\\s*\\+\\s*\""), "").replace(Regex("'\\s*\\+\\s*'"), "")
        .replace(Regex("</?(code|b|strong|em|i)>"), "").replace(Regex("\\s+"), " ")

    /** The switch's line is built around the agent language: what comes before and after its name, each said by every client. */
    private fun hintParts(): Map<String, String> = TranslationCopy.translateConversationsHint("en").split("English").let { (before, after) ->
        mapOf("translateConversationsHint before the language" to before.trim(), "translateConversationsHint after the language" to after.trim())
    }

    private fun missing(source: String): Map<String, String> =
        (words() + hintParts() + Translation.LANGUAGES.associate { (code, name) -> code to name }).filterValues { !source.contains(it) }

    @Test fun theCopyHoldsEveryWordTheBoardNames() {
        val all = words()
        assertTrue("TranslationCopy holds no words", all.size >= 8)
        assertEquals("Agents read and write in Japanese; you write and read in your language. Your messages are translated before the agent gets them, its replies before you see them. Tool calls, output and code stay as they are.",
            TranslationCopy.translateConversationsHint("ja"))
        // English only (CLAUDE.md §5).
        all.forEach { (name, value) -> assertTrue("$name is not English: $value", value.none { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }) }
        assertEquals("Couldn't translate, so it wasn't sent", TranslationCopy.SEND_FAILED)
        assertEquals("Translates when the reply is done", TranslationCopy.REPLY_PENDING)
    }

    /** The conversation's words are the catalog's `sessions.translation*` keys on every client (catalog-key parity). */
    private val conversationKeys = listOf(
        "translationTranslated", "translationShowOriginal", "translationHideOriginal", "translationShowBoth",
        "translationHideTranslation", "translationShowTranslation", "translationOriginal", "translationTranslating",
        "translationFailGenericMessage", "translationRetry", "translationSendAsWritten", "translationCancel",
        "translationReplyPending", "translationReplyFailed", "translationSentToAgent", "translationShowAgentOriginal",
    )

    @Test fun theConversationsWordsAreTheSameCatalogKeysOnEveryClient() {
        val web = File(root, "src/web/src/lib/translation.ts").readText()
        val swift = File(root, "src/macos/OrbitKit/Sources/OrbitKit/Models/Translation.swift").readText()
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/translation/TranslationViews.kt").readText()
        for (key in conversationKeys) {
            assertTrue("Web translation.ts misses sessions.$key", web.contains("'sessions.$key'"))
            assertTrue("OrbitKit Translation.swift misses OrbitL10n.Sessions.$key", swift.contains("OrbitL10n.Sessions.$key"))
            assertTrue("Android TranslationViews.kt misses Sessions.$key", kt.contains("Sessions.$key"))
        }
    }

    @Test fun theConversationsWordsRenderInEnglishAndSimplifiedChinese() {
        val en = TranslationWords(OrbitL10n(UiLanguage.EN))
        val zh = TranslationWords(OrbitL10n(UiLanguage.ZH_HANS))
        assertEquals("Show original", en.showOriginal)
        assertEquals("显示原文", zh.showOriginal)
        assertEquals("Sent to the agent in English", en.sentToAgentLabel("en"))
        assertEquals("已用英语发送给智能体", zh.sentToAgentLabel("en"))
        assertEquals("Show Japanese · 9 lines", en.showEnglishLabel(9, "ja"))
        assertEquals("显示日语 · 9 行", zh.showEnglishLabel(9, "ja"))
        assertEquals("Chinese → English", Translation.tag("zh-Hans", "en"))
        assertEquals("中文 → 英语", Translation.tag("zh-Hans", "en", OrbitL10n(UiLanguage.ZH_HANS)))
    }

    @Test fun webSaysTheSameWords() {
        // The web draws the language names from @orbit/shared (TRANSLATION_LANGUAGE_NAMES) and settings copy from the shared i18n catalog.
        val locales = File(root, "src/shared/locales/en").walkTopDown().filter { it.isFile && it.extension == "json" }
            .joinToString("\n") { it.readText().replace(Regex("</?[0-9]+>"), "") }
        val web = source("src/web/src", setOf("ts", "tsx")) + " " + source("src/shared/src", setOf("ts")) + " " + locales
        assertTrue("Web has no Settings › Translation copy in src/web/src/lib/translation.ts", web.contains(TranslationCopy.TRANSLATE_CONVERSATIONS))
        assertEquals("Android words the web does not say", emptyMap<String, String>(), missing(web))
    }

    @Test fun iosAndMacosSayTheSameWords() {
        val swift = source("src/macos", setOf("swift"))
        assertTrue("iOS/macOS has no Settings › Translation copy in src/macos/OrbitKit/Sources/OrbitKit/Models/Translation.swift", swift.contains(TranslationCopy.TRANSLATE_CONVERSATIONS))
        assertEquals("Android words iOS/macOS does not say", emptyMap<String, String>(), missing(swift))
    }

    @Test fun theLanguagesAreTheSharedOnes() {
        val shared = File(root, "src/shared/src/translation.ts").readText()
        Translation.LANGUAGES.forEach { (_, name) -> assertTrue("\"$name\" is not in src/shared", shared.contains("'$name'")) }
    }
}
