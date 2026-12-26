package io.orbitd.android.reader

import io.orbitd.android.core.cards.SessionMessageClamp
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A long message from another session folds at the same height and says the same words on every client: the web's
 * `SessionMessageCard.tsx` thresholds, and its toggle by the same catalog keys. A missing counterpart is a failure, never a skip.
 */
class SessionMessageClampCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
        .first { File(it, "src/web/src/components").isDirectory }
    private val card = File(root, "src/web/src/components/SessionMessageCard.tsx").also { assertTrue("SessionMessageCard.tsx is gone", it.isFile) }.readText()

    private fun assertHas(needle: String) = assertTrue("SessionMessageCard.tsx no longer contains $needle", card.contains(needle))

    @Test fun foldsWhereTheWebFolds() {
        assertHas("export const SESSION_MESSAGE_CLAMP_LINES = ${SessionMessageClamp.LINES};")
        assertHas("export const SESSION_MESSAGE_CLAMP_FROM = ${SessionMessageClamp.FROM};")
    }

    @Test fun theToggleReadsTheWebsKeysInEnglishAndSimplifiedChinese() {
        assertHas("{expanded ? t('common.showLess') : t('sessions.messageShowMore')}")
        val kotlin = File(root, "src/android/core/src/main/kotlin/io/orbitd/android/core/cards/SessionMessageClamp.kt").readText()
        assertTrue("SessionMessageClamp.kt no longer reads the web's keys", kotlin.contains("l10n.t(if (expanded) Common.showLess else Sessions.messageShowMore)"))
        assertEquals(listOf("Show less", "Show more"), listOf(true, false).map { SessionMessageClamp.toggle(it) })
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        listOf(true, false).forEach { assertNotEquals(SessionMessageClamp.toggle(it), SessionMessageClamp.toggle(it, zh)) }
    }
}
