package io.orbitd.android.reader

import io.orbitd.android.core.cards.OrbitExchangeFold
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A folded turn says the same words on every client, by the same `sessions.*` catalog keys: the group's line, how it counts by kind, a
 * branch's sums, the branch of everything else, a reply's line, and which facts stay in view are the web's (`lib/orbitExchangeFold.ts`,
 * `OrbitExchangeFold.tsx`, `Transcript.tsx`), in order. A missing counterpart is a failure, never a skip.
 */
class OrbitExchangeFoldCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib").isDirectory }
    private fun read(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText()
    private val lib = read("src/web/src/lib/orbitExchangeFold.ts")
    private val view = read("src/web/src/components/OrbitExchangeFold.tsx")
    private val transcript = read("src/web/src/components/Transcript.tsx")
    private val kotlin = read("src/android/core/src/main/kotlin/io/orbitd/android/core/cards/OrbitExchangeFold.kt")
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun assertHas(source: String, file: String, needle: String) = assertTrue("$file no longer contains $needle", source.contains(needle))

    private fun assertShared(source: String, file: String, vararg keys: String) = keys.forEach { key ->
        assertHas(source, file, "t('sessions.$key'")
        assertTrue("OrbitExchangeFold.kt is missing Sessions.$key", Regex("""\bSessions\.$key\b""").containsMatchIn(kotlin))
    }

    private fun assertSays(english: String, words: (OrbitL10n) -> String) {
        assertEquals(english, words(OrbitL10n(UiLanguage.EN)))
        assertNotEquals(english, words(zh))
    }

    @Test fun aGroupCountsByTheWebsKindsInItsOrder() {
        val theirs = Regex("""\['(\w+)', '(sessions\.exchangeKind\w+)'\]""").findAll(lib).map { it.groupValues[1] to it.groupValues[2] }.toList()
        assertEquals(theirs, OrbitExchangeFold.categoryKeys)
        listOf("evidence" to "evidence", "can start" to "can start", "project update" to "project updates", "watch" to "watches",
            "background job" to "background jobs", "run notice" to "run notices", "message" to "messages", "reply" to "replies")
            .zip(theirs) { (one, many), (category, _) ->
                assertSays("1 $one") { OrbitExchangeFold.kinds(listOf(category), it) }
                assertSays("2 $many") { OrbitExchangeFold.kinds(listOf(category, category), it) }
            }
        assertShared(lib, "orbitExchangeFold.ts", "transcriptListSeparator")
        assertSays("2 evidence, 1 watch") { OrbitExchangeFold.kinds(listOf("evidence", "watch", "evidence"), it) }
    }

    @Test fun theLinesReadTheWebsKeysInEnglishAndSimplifiedChinese() {
        assertShared(lib, "orbitExchangeFold.ts", "exchangeNotAboutTask", "exchangeTaskShort")
        assertShared(view, "OrbitExchangeFold.tsx", "exchangeUpdatesHandled", "exchangeUpdates", "exchangeDownstream", "exchangeLast")
        assertShared(transcript, "Transcript.tsx", "exchangeReplyFrom", "exchangeMessageFrom", "exchangeMessage", "exchangeRunNoticeNamed", "exchangeRunNotice")
        assertSays("7 Orbit updates handled") { OrbitExchangeFold.handled(7, it) }
        assertSays("1 update") { OrbitExchangeFold.updates(1, it) }
        assertSays("2 updates") { OrbitExchangeFold.updates(2, it) }
        assertSays("3 downstream") { OrbitExchangeFold.downstream(3, it) }
        assertSays("last: ok") { OrbitExchangeFold.last("ok", it) }
        assertSays("Reply from B4") { OrbitExchangeFold.replyFrom("B4", it) }
        assertSays("Message from B4") { OrbitExchangeFold.messageFrom("B4", it) }
        assertSays("Run notice: B4") { OrbitExchangeFold.runNoticeFor("B4", it) }
        assertHas(lib, "orbitExchangeFold.ts", "A run of the task “([\\s\\S]*?)” used notify\\.")
    }

    @Test fun theSameFactsStayInView() {
        val body = Regex("""const LOUD_DELIVERIES: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)""").find(transcript)
            ?.groupValues?.get(1) ?: error("Transcript.tsx declares no LOUD_DELIVERIES")
        assertEquals(OrbitExchangeFold.loudDeliveries, Regex("'(\\w+)'").findAll(body).map { it.groupValues[1] }.toSet())
        assertHas(transcript, "Transcript.tsx", "(ask_owner|request_owner_action)")
    }
}
