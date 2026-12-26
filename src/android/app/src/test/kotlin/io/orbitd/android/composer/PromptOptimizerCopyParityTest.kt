package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.promptoptimizer.PromptOptimizationContext
import io.orbitd.android.core.promptoptimizer.PromptOptimizerCopy
import io.orbitd.android.core.promptoptimizer.PromptOptimizerWords
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The prompt optimizer reads the same `sessions.optimizer*` catalog keys on Android, on iOS and macOS (OrbitKit's PromptOptimizer.swift)
 * and, where the web draws the same word, in PromptOptimizer.tsx. */
class PromptOptimizerCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }

    /** The keys every client reads. */
    private val sharedKeys = listOf(
        "optimizerCardTitle", "optimizerBasedOnEarlier", "optimizerUsed", "optimizerUse", "optimizerEditThenUse", "optimizerTryAgain",
        "optimizerShowIn", "optimizerAgentReceives", "optimizerReplaced", "optimizerUndo", "optimizerFailed", "optimizerSourceTurns",
        "optimizerSourceRecap", "optimizerSourceProject", "optimizerSourceWiki",
    )
    /** The keys only the native clients read: a phone's shorter words, and the button's. */
    private val nativeKeys = listOf(
        "optimizerOptimize", "optimizerOptimizing", "optimizerHelp", "optimizerCancelHelp", "optimizerEdit", "optimizerShow", "optimizerHide",
        "optimizerUsedLine", "optimizerSourceLastTurn", "optimizerSourceWorkspaceQuoted",
    )

    @Test fun everyWordIsTheSameCatalogKeyOnEveryClient() {
        val web = File(root, "src/web/src/components/PromptOptimizer.tsx").readText()
        val swift = File(root, "src/macos/OrbitKit/Sources/OrbitKit/Models/PromptOptimizer.swift").readText()
        val kt = File(root, "src/android/core/src/main/kotlin/io/orbitd/android/core/promptoptimizer/PromptOptimizer.kt").readText()
        for (key in sharedKeys) assertTrue("Web PromptOptimizer.tsx misses sessions.$key", web.contains("'sessions.$key'"))
        for (key in sharedKeys + nativeKeys) {
            assertTrue("OrbitKit PromptOptimizer.swift misses OrbitL10n.Sessions.$key", swift.contains("OrbitL10n.Sessions.$key"))
            assertTrue("Android PromptOptimizer.kt misses Sessions.$key", kt.contains("Sessions.$key"))
        }
    }

    @Test fun theWordsRenderInEnglishAndSimplifiedChinese() {
        val en = PromptOptimizerWords(OrbitL10n(UiLanguage.EN))
        val zhL10n = OrbitL10n(UiLanguage.ZH_HANS)
        val zh = PromptOptimizerWords(zhL10n)
        assertEquals("Optimized prompt", PromptOptimizerCopy.CARD_TITLE)
        assertEquals("Edit, then use", PromptOptimizerCopy.EDIT_THEN_USE)
        assertEquals("Draft replaced with the optimized prompt", PromptOptimizerCopy.REPLACED)
        assertEquals("Couldn't optimize this draft.", PromptOptimizerCopy.FAILED)
        assertEquals("Show original", en.showPrompt(null))
        assertEquals("Show in Chinese", en.showIn("zh-Hans"))
        assertEquals("优化后的提示词", zh.cardTitle)
        assertEquals(zhL10n.t(Sessions.optimizerFailed), zh.failed)
        assertEquals("显示英语版本", zh.showPrompt("en"))
        val chips = listOf(PromptOptimizationContext.Turns(106), PromptOptimizationContext.Recap)
        assertEquals("Used this session's last 106 turns · session recap", en.usedLine(chips.mapNotNull { it.words(en.l10n) }))
        assertEquals("已参考 此会话最近 106 个轮次 · 会话回顾", zh.usedLine(chips.mapNotNull { it.words(zhL10n) }))
    }
}
