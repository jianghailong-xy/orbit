package io.orbitd.android.translation

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.LinkAnnotation
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellTest
import io.orbitd.android.core.net.ApiResponse
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.GraphicsMode

/**
 * "Show both languages" in an Android conversation (docs/mocks/session-translation/02-bilingual.png, 03-interleaved.png), in the
 * production shell over [ComposerShell]: on, the owner's message shows their language on top and the English under a dashed divider; a
 * reply whose blocks pair with its translation's is drawn block by block, each original right under it and never collapsed; one that does
 * not pair is drawn whole as before, its long English collapsing to "Show English · N lines", which opens it in place. The feet lose the
 * flip ("Sent to the agent in English", "Translated"). Off — the account's default — the conversation is exactly today's. The NATIVE frames go under
 * `src/android/build/evidence/session-translation-android/` beside their semantics.
 */
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TranslationBilingualTest : ComposerShellTest() {
    private val askedZh = "登录页在 Safari 上点 Google 登录没反应，帮我查一下原因并修好"
    private val askedEn = "The Google sign-in button on the login page does nothing in Safari. Find out why and fix it."
    private val shortEn = "Let me look at how the login page calls `signInWithPopup`."
    private val shortZh = "我先看一下登录页里 Google 登录按钮的处理逻辑。"
    private val longEn = listOf(
        "Done. The popup now opens synchronously on click:",
        "1. The script preloads on page load in a useEffect;",
        "2. The click handler no longer awaits before signInWithPopup;",
        "```ts",
        "useEffect(() => { void loadGoogleScript(); }, []);",
        "```",
        "3. A new LoginPage.safari.test.tsx covers this case.",
        "All tests pass.",
        "The fix is on the branch.",
        "Safari keeps blocking popups that are opened after an await.",
        "Chrome and Firefox were never affected.",
        "Want me to open a pull request?",
    ).joinToString("\n")
    private val longZh = "改好了。现在弹窗在点击时同步打开：\n1. 脚本在页面加载时用 useEffect 预先加载；\n2. 点击处理不再 await，直接调用 signInWithPopup；\n3. 新增 LoginPage.safari.test.tsx 覆盖这个场景，全部测试通过。"
    // The same reply translated as one paragraph: its blocks do not pair, so it is drawn whole (frame 4).
    private val mergedZh = "改好了。现在弹窗在点击时同步打开，测试全部通过。"

    private fun conversation(bilingual: Boolean?, agentLanguage: String? = null) {
        val both = (if (bilingual == null) "" else ""","translationBilingual":$bilingual""") +
            (if (agentLanguage == null) "" else ""","translationAgentLanguage":"$agentLanguage"""")
        ComposerShell.answers["GET users/me"] = { ApiResponse(200, """{"id":"u1","email":"owner@a07c.test","name":"Owner",
            "preferences":{"translationEnabled":true,"translationLanguage":"zh-Hans"$both},"translationAvailable":true}""".encodeToByteArray()) }
        fun reply(seq: Int, en: String, zh: String) = ComposerShell.obj(
            """{"type":"assistant","seq":$seq,"turnId":"t-1","payload":{"text":${JsonPrimitive(en)},"translation":{"lang":"zh-Hans","text":${JsonPrimitive(zh)}}}}""")
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-1","ts":"2026-11-12T01:00:00Z","payload":{"text":"$askedEn",
                "translation":{"state":"DONE","from":"zh-Hans","original":"$askedZh"}}}"""),
            reply(2, shortEn, shortZh),
            reply(3, longEn, longZh),
            reply(4, longEn, mergedZh),
            ComposerShell.obj("""{"type":"turn_end","seq":5,"turnId":"t-1","payload":{"subtype":"success"}}"""))
    }

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/session-translation-android").also { it.mkdirs() }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        File(output, "$name-semantics.txt").writeText(compose.onRoot(useUnmergedTree = true).printToString())
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun row(seq: Int) = hasAnyAncestor(hasTestTag("event:$seq"))
    private fun text(t: String, substring: Boolean = true) = hasText(t, substring = substring)
    private fun english(seq: Int) = hasAnyAncestor(hasTestTag("translation-english")) and row(seq)
    private fun original(seq: Int) = hasTestTag("translation-original") and row(seq)
    /** A reply's tail action, a link in its text (docs/mocks/translation-bilingual-hover): present only while the tail is shown. */
    private fun tailLink(action: String) = SemanticsMatcher("has the link $action") { node ->
        node.config.getOrNull(SemanticsProperties.Text)?.any { text ->
            text.getLinkAnnotations(0, text.length).any { (it.item as? LinkAnnotation.Clickable)?.tag == "translation-action:$action" }
        } == true
    }
    /** A tap on a reply's original, on its first words: never on the tail at the end of its last line, whose presses are links while
     *  it shows, so that the tap reveals or hides the tail rather than pressing "Hide original" or "Hide translation". */
    private fun tapOriginal(seq: Int) = compose.onAllNodes(original(seq), useUnmergedTree = true)[0].performTouchInput { click(Offset(2f, 2f)) }
    private fun pressTail(seq: Int, action: String) = compose.onNode(tailLink(action) and row(seq), useUnmergedTree = true)
        .performFirstLinkClick({ (it.item as? LinkAnnotation.Clickable)?.tag == "translation-action:$action" })
    /** Brings a row into the list: with the long reply drawn block by block, the list opens on its last rows and an earlier one is
     *  not composed until it is scrolled to. */
    private fun scrollTo(seq: Int) {
        await { (1..4).any { has(hasTestTag("event:$it"), unmerged = true) } }
        compose.onNode(hasTestTag("transcript-list"), useUnmergedTree = true).performScrollToNode(hasTestTag("event:$seq"))
    }

    @Test fun onBothLanguagesAreDrawnBlockByBlockAndAnUnpairedRepliesEnglishOpensInPlace() {
        conversation(bilingual = true)
        signIn(); openSession()
        scrollTo(1)
        await { has(text(askedZh) and row(1), unmerged = true) }
        // The owner's message: what they wrote, the English the agent got under it, and the foot that says so (mark C).
        assertTrue(has(text("does nothing in Safari") and english(1), unmerged = true))
        assertTrue(has(text(TranslationCopy.sentToAgentLabel(), substring = false) and row(1), unmerged = true))
        assertFalse(has(hasTestTag("translation-action:${TranslationCopy.SHOW_ORIGINAL}"), unmerged = true))
        // A short reply: its original right under it, no divider, "Translated" alone (mark D).
        scrollTo(2)
        assertTrue(has(text("我先看一下") and row(2), unmerged = true))
        assertTrue(has(hasTestTag("translation-interleaved") and row(2), unmerged = true))
        assertFalse(has(english(2), unmerged = true))
        // Its inline code is drawn as code: the backticks go.
        assertTrue(has(text("Let me look at how the login page calls signInWithPopup.") and original(2), unmerged = true))
        assertFalse(has(text("`signInWithPopup`") and original(2), unmerged = true))
        // "Translated · Hide original" ends the original's last line, clear and not yet a link (docs/mocks/translation-bilingual-hover).
        assertTrue(has(text("signInWithPopup.  ${TranslationCopy.TRANSLATED} · ${TranslationCopy.HIDE_ORIGINAL}") and original(2), unmerged = true))
        assertFalse(has(tailLink(TranslationCopy.HIDE_ORIGINAL) and row(2), unmerged = true))
        assertFalse(has(hasTestTag("translation-foot") and row(2), unmerged = true))
        // A long reply that pairs: each item with its original under it, never collapsed; its code block is drawn once, translated.
        scrollTo(3)
        assertTrue(has(text("The script preloads on page load in a useEffect;") and original(3), unmerged = true))
        assertTrue(has(text("A new LoginPage.safari.test.tsx covers this case.") and original(3), unmerged = true))
        assertFalse(has(hasTestTag("translation-english-collapsed") and row(3), unmerged = true))
        assertFalse(has(hasTestTag("translation-action:${TranslationCopy.showEnglishLabel(10)}") and row(3), unmerged = true))
        shot("8-bilingual-on-interleaved")
        // A long reply that does not pair: drawn whole, collapsed to its preview with "Show English · 10 lines" (frame 3).
        scrollTo(4)
        assertTrue(has(hasTestTag("translation-english-collapsed") and row(4), unmerged = true))
        assertFalse(has(original(4), unmerged = true))
        val more = hasTestTag("translation-action:${TranslationCopy.showEnglishLabel(10)}") and row(4)
        assertTrue(has(more, unmerged = true))
        assertFalse(has(text("loadGoogleScript(); }") and english(4), unmerged = true))
        // Its last line out of sight, the tail follows the press.
        assertTrue(has(text("${TranslationCopy.TRANSLATED} · ${TranslationCopy.HIDE_ORIGINAL}") and english(4), unmerged = true))
        shot("9-bilingual-on-unpaired-collapsed")
        compose.onNode(more, useUnmergedTree = true).performClick()
        await { has(hasTestTag("translation-english-text") and row(4), unmerged = true) }
        assertFalse(has(more, unmerged = true))
        assertTrue(has(text("Want me to open a pull request?  ${TranslationCopy.TRANSLATED} · ${TranslationCopy.HIDE_ORIGINAL}") and english(4), unmerged = true))
        shot("9-bilingual-on-unpaired-expanded")
    }

    /** "Hide original" (docs/mocks/translation-hide-original): one message's original goes, its own language stays, "Show both" brings it back. */
    @Test fun hideOriginalLeavesOneMessageInYourLanguage() {
        conversation(bilingual = true)
        signIn(); openSession()
        scrollTo(1)
        await { has(text(askedZh) and row(1), unmerged = true) }
        val hide1 = hasTestTag("translation-action:${TranslationCopy.HIDE_ORIGINAL}") and row(1)
        compose.onNode(hide1, useUnmergedTree = true).performClick()
        await { !has(english(1), unmerged = true) }
        assertTrue(has(text(askedZh) and row(1), unmerged = true))
        val both1 = hasTestTag("translation-action:${TranslationCopy.SHOW_BOTH}") and row(1)
        assertTrue(has(both1, unmerged = true))
        compose.onNode(both1, useUnmergedTree = true).performClick()
        await { has(text("does nothing in Safari") and english(1), unmerged = true) }
        // A reply drawn block by block: a tap on it shows its tail (docs/mocks/translation-bilingual-hover), a second hides it again.
        scrollTo(2)
        tapOriginal(2)
        await { has(tailLink(TranslationCopy.HIDE_ORIGINAL) and row(2), unmerged = true) }
        tapOriginal(2)
        await { !has(tailLink(TranslationCopy.HIDE_ORIGINAL) and row(2), unmerged = true) }
        tapOriginal(2)
        await { has(tailLink(TranslationCopy.HIDE_ORIGINAL) and row(2), unmerged = true) }
        // Hidden, it is its translation alone, "Show both" kept at the end of its last line; the others keep both.
        pressTail(2, TranslationCopy.HIDE_ORIGINAL)
        await { !has(original(2), unmerged = true) }
        assertTrue(has(text("我先看一下") and row(2), unmerged = true))
        assertTrue(has(tailLink(TranslationCopy.SHOW_BOTH) and text("我先看一下") and row(2), unmerged = true))
        scrollTo(3)
        assertTrue(has(original(3), unmerged = true))
        assertFalse(has(tailLink(TranslationCopy.HIDE_ORIGINAL) and row(3), unmerged = true))
        // "Show both" brings the original back.
        scrollTo(2)
        pressTail(2, TranslationCopy.SHOW_BOTH)
        await { has(original(2), unmerged = true) }
    }

    /** "Hide translation" (docs/mocks/translation-original-only): one reply's translation goes, its original stays whole, "Show both" brings it back. */
    @Test fun hideTranslationLeavesOneReplyAsTheAgentWroteIt() {
        conversation(bilingual = true)
        signIn(); openSession()
        scrollTo(2)
        await { has(original(2), unmerged = true) }
        assertTrue(has(text("${TranslationCopy.TRANSLATED} · ${TranslationCopy.HIDE_ORIGINAL} · ${TranslationCopy.HIDE_TRANSLATION}") and original(2), unmerged = true))
        tapOriginal(2)
        await { has(tailLink(TranslationCopy.HIDE_TRANSLATION) and row(2), unmerged = true) }
        pressTail(2, TranslationCopy.HIDE_TRANSLATION)
        // The original alone, in the reply's own text, "Original · Show both" kept at the end of its last line.
        await { !has(text("我先看一下") and row(2), unmerged = true) }
        assertFalse(has(original(2), unmerged = true))
        assertTrue(has(text("Let me look at how the login page calls signInWithPopup.  ${TranslationCopy.ORIGINAL} · ${TranslationCopy.SHOW_BOTH}") and row(2), unmerged = true))
        assertTrue(has(tailLink(TranslationCopy.SHOW_BOTH) and row(2), unmerged = true))
        shot("10-bilingual-on-translation-hidden")
        // A reply whose original has a code block draws it whole, the block included, not only the paired prose.
        scrollTo(3)
        tapOriginal(3)
        await { has(tailLink(TranslationCopy.HIDE_TRANSLATION) and row(3), unmerged = true) }
        pressTail(3, TranslationCopy.HIDE_TRANSLATION)
        await { !has(original(3), unmerged = true) }
        assertTrue(has(text("loadGoogleScript") and row(3), unmerged = true))
        // "Show both" brings the translation back.
        scrollTo(2)
        pressTail(2, TranslationCopy.SHOW_BOTH)
        await { has(original(2), unmerged = true) }
        assertTrue(has(text("我先看一下") and row(2), unmerged = true))
    }

    @Test fun theBlockNamesTheLanguageAgentsWorkIn() {
        conversation(bilingual = true, agentLanguage = "ja")
        signIn(); openSession()
        scrollTo(1)
        await { has(text(askedZh) and row(1), unmerged = true) }
        assertTrue(has(text("Sent to the agent in Japanese", substring = false) and row(1), unmerged = true))
        scrollTo(4)
        assertTrue(has(hasTestTag("translation-action:Show Japanese · 10 lines") and row(4), unmerged = true))
        assertFalse(has(text("Show English"), unmerged = true))
    }

    @Test fun offIsTodaysConversation() {
        conversation(bilingual = null)
        signIn(); openSession()
        await { has(text(askedZh) and row(1), unmerged = true) }
        assertFalse(has(hasTestTag("translation-english"), unmerged = true))
        assertFalse(has(text("does nothing in Safari"), unmerged = true))
        assertTrue(has(hasTestTag("translation-action:${TranslationCopy.SHOW_ORIGINAL}") and row(1), unmerged = true))
        assertTrue(has(hasTestTag("translation-action:${TranslationCopy.SHOW_ORIGINAL}") and row(2), unmerged = true))
        assertFalse(has(text(TranslationCopy.sentToAgentLabel("en")), unmerged = true))
        shot("10-bilingual-off")
    }

    @Test fun explicitlyOffIsTodaysConversationToo() {
        conversation(bilingual = false)
        signIn(); openSession()
        await { has(text(askedZh) and row(1), unmerged = true) }
        assertFalse(has(hasTestTag("translation-english"), unmerged = true))
        assertTrue(has(hasTestTag("translation-action:${TranslationCopy.SHOW_ORIGINAL}") and row(2), unmerged = true))
    }

    private fun mockPng(bg: Int, fg: Int, label: String): ByteArray {
        val bmp = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        c.drawColor(bg)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fg; textSize = 26f }
        c.drawText(label, 24f, 100f, paint)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        return out.toByteArray()
    }

    @Test fun imagesUnderListItemsKeepTheOriginalAboveAndDropFilenames() {
        val iosLight = "0195c0de-0000-7000-8000-0000000000b1"
        val iosDark = "0195c0de-0000-7000-8000-0000000000b2"
        val androidLight = "0195c0de-0000-7000-8000-0000000000b3"
        ComposerShell.answers["GET users/me"] = { ApiResponse(200, """{"id":"u1","email":"owner@a07c.test","name":"Owner",
            "preferences":{"translationEnabled":true,"translationLanguage":"zh-Hans","translationBilingual":true},"translationAvailable":true}""".encodeToByteArray()) }
        ComposerShell.attachments = mapOf(
            iosLight to mockPng(0xFFF6F7F9.toInt(), 0xFF1F2329.toInt(), "iOS Light Screenshot"),
            iosDark to mockPng(0xFF16181D.toInt(), 0xFFE5E7EB.toInt(), "iOS Dark Screenshot"),
            androidLight to mockPng(0xFFF3F6FA.toInt(), 0xFF1F2329.toInt(), "Android Light Screenshot"),
        )
        val en = listOf(
            "- **iOS Simulator (iPhone 17 Pro):**",
            "  ![ios-chinese-light.png](orbit-attachment:$iosLight)",
            "  ![ios-chinese-dark.png](orbit-attachment:$iosDark)",
            "",
            "- **Android Emulator (Pixel 10 Pro):**",
            "  ![android-chinese-light.png](orbit-attachment:$androidLight)",
        ).joinToString("\n")
        val zh = listOf(
            "- **iOS 模拟器（iPhone 17 Pro）：**",
            "  ![ios-chinese-light.png](orbit-attachment:$iosLight)",
            "  ![ios-chinese-dark.png](orbit-attachment:$iosDark)",
            "",
            "- **Android 模拟器（Pixel 10 Pro）：**",
            "  ![android-chinese-light.png](orbit-attachment:$androidLight)",
        ).joinToString("\n")
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-1","ts":"2026-11-12T01:00:00Z","payload":{"text":"Show the screenshots.",
                "translation":{"state":"DONE","from":"zh-Hans","original":"给我看看截图。"}}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-1","payload":{"text":${JsonPrimitive(en)},
                "translation":{"lang":"zh-Hans","text":${JsonPrimitive(zh)}}}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":3,"turnId":"t-1","payload":{"subtype":"success"}}"""),
        )
        signIn(); openSession()
        await { has(text("iOS Simulator (iPhone 17 Pro):") and original(2), unmerged = true) }
        await { ComposerShell.calls.count { it.startsWith("GET attachments/") } >= 3 }
        assertTrue(has(text("iOS 模拟器（iPhone 17 Pro）：") and row(2), unmerged = true))
        assertTrue(has(text("Android 模拟器（Pixel 10 Pro）：") and row(2), unmerged = true))
        assertTrue(has(text("Android Emulator (Pixel 10 Pro):") and original(2), unmerged = true))
        assertFalse(has(text("ios-chinese-light.png") and row(2), unmerged = true))
        assertFalse(has(text("ios-chinese-dark.png") and row(2), unmerged = true))
        assertFalse(has(text("android-chinese-light.png") and row(2), unmerged = true))
        shot("11-bilingual-list-images")
    }
}
