package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The sender's label is the web's (src/web/src/lib/externalSender.ts) and OrbitKit's (`ExternalSender.swift`) by the same `sessions.*`
 * catalog keys, and the row and the conversation say it where those clients do. A missing counterpart is a failure, never a skip. */
class ExternalSenderCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun read(path: String) = File(root, path).also { assertTrue("$path is missing", it.isFile) }.readText()
    private val web = read("src/web/src/lib/externalSender.ts")
    private val swift = read("src/macos/OrbitKit/Sources/OrbitKit/Transcript/ExternalSender.swift")
    private val kotlin = read("src/android/app/src/main/kotlin/io/orbitd/android/directory/ExternalSender.kt")
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    @Test fun sharedCatalogKeysMatchAcrossWebSwiftAndAndroid() {
        for (key in listOf("messageFromFeishu", "messageFromFeishuNamed", "messageFromDingTalk", "messageFromDingTalkNamed", "messageFromNamed")) {
            assertTrue("externalSender.ts is missing sessions.$key", web.contains("'sessions.$key'"))
            assertTrue("ExternalSender.swift is missing OrbitL10n.Sessions.$key", Regex("""OrbitL10n\.Sessions\.$key\b""").containsMatchIn(swift))
            assertTrue("ExternalSender.kt is missing Sessions.$key", Regex("""\bSessions\.$key\b""").containsMatchIn(kotlin))
        }
        assertEquals("FEISHU", ExternalSender.feishuSource)
        assertTrue("externalSender.ts no longer reads only ${ExternalSender.feishuSource}",
            web.contains("if (from.source !== '${ExternalSender.feishuSource}') return null;"))
        assertTrue("ExternalSender.swift no longer reads only ${ExternalSender.feishuSource}",
            swift.contains("public static let feishuSource = \"${ExternalSender.feishuSource}\""))
        assertEquals("DINGTALK", ExternalSender.dingtalkSource)
        assertTrue("externalSender.ts no longer reads ${ExternalSender.dingtalkSource}",
            web.contains("if (from.source === '${ExternalSender.dingtalkSource}') return { source: '${ExternalSender.dingtalkSource}', name };"))
        assertTrue("ExternalSender.swift no longer reads ${ExternalSender.dingtalkSource}",
            swift.contains("public static let dingtalkSource = \"${ExternalSender.dingtalkSource}\""))
        // Every string this object keeps is a source: a word written here and not in the catalog fails.
        val declared = ExternalSender::class.java.declaredFields.filter { it.type == String::class.java }
            .map { it.isAccessible = true; it.get(null) as String }
        assertEquals(setOf(ExternalSender.feishuSource, ExternalSender.dingtalkSource, ExternalSender.guestSource, ExternalSender.readerSource), declared.toSet())
    }

    @Test fun rendersEverySenderInEnglishAndSimplifiedChinese() {
        val senders = mapOf("From Feishu · 小王" to ExternalMessageFrom("小王"), "From Feishu" to ExternalMessageFrom(null),
            "From DingTalk · 小王" to ExternalMessageFrom("小王", ExternalSender.dingtalkSource), "From DingTalk" to ExternalMessageFrom(null, ExternalSender.dingtalkSource),
            "From Lin" to ExternalMessageFrom("Lin", ExternalSender.guestSource), "You" to ExternalMessageFrom(null, ExternalSender.readerSource))
        senders.forEach { (english, from) ->
            assertEquals(english, ExternalSender.label(from))
            assertNotEquals(english, ExternalSender.label(from, zh))
            from.name?.let { assertTrue("the Chinese label keeps the name", ExternalSender.label(from, zh).contains(it)) }
        }
    }

    /** The guest view's own messages (OrbitKit `GuestTranscript.ownMessages`): headed `You`, by the Swift's source and rule. */
    @Test fun theReadersOwnWordsAreTheSwifts() {
        assertEquals("ORBIT_READER", ExternalSender.readerSource)
        assertTrue("ExternalSender.swift no longer names the reader source ${ExternalSender.readerSource}",
            swift.contains("public static let readerSource = \"${ExternalSender.readerSource}\""))
        assertTrue("ExternalSender.swift no longer labels the reader as you",
            swift.contains("if from.source == readerSource { return l10n.t(OrbitL10n.Sessions.lineYou) }"))
        assertTrue("ExternalSender.kt no longer labels the reader as you",
            kotlin.contains("if (from.source == readerSource) return l10n.t(Sessions.lineYou)"))
    }

    /** A guest the owner invited (docs/session-guests-design.md §3): read only with a name, and labelled `From <name>`, by the web's
     * rule and the Swift's. */
    @Test fun theGuestsRuleIsTheWebsAndTheSwifts() {
        assertEquals("ORBIT_GUEST", ExternalSender.guestSource)
        assertTrue("externalSender.ts no longer reads a guest only with a name",
            web.contains("if (from.source === '${ExternalSender.guestSource}') return name ? { source: '${ExternalSender.guestSource}', name } : null;"))
        assertTrue("externalSender.ts no longer labels a guest by its name",
            web.contains("if (from.source === '${ExternalSender.guestSource}') return t('sessions.messageFromNamed', { name: String(from.name) });"))
        assertTrue("ExternalSender.swift no longer names the guest source ${ExternalSender.guestSource}",
            swift.contains("public static let guestSource = \"${ExternalSender.guestSource}\""))
        assertTrue("ExternalSender.swift no longer reads a guest only with a name",
            swift.contains("case guestSource: return name.map { ExternalMessageFrom(source: guestSource, name: \$0) }"))
        assertTrue("ExternalSender.swift no longer labels a guest by its name",
            swift.contains("from.source == guestSource ? OrbitL10n.Sessions.messageFromNamed : OrbitL10n.Sessions.messageFromFeishuNamed"))
    }

    /** The row: the sender's label, then what it said, as the owner's "You" and another session's title are said (`SessionLineCopy.sent`). */
    @Test fun theRowSaysTheLabelWhereTheWebAndTheSwiftDo() {
        val line = read("src/macos/OrbitKit/Sources/OrbitKit/App/SessionLine.swift")
        assertTrue("SessionLine.swift no longer says the label, then the words",
            Regex("""l10n\.t\(OrbitL10n\.Sessions\.lineSaid, \["sender": \.text\(ExternalSender\.label\(from(, l10n: l10n)?\)\), "text": \.text\(plainPreview\(text\)\)]\)""")
                .containsMatchIn(line))
        val workspace = read("src/web/src/components/WorkspaceView.tsx")
        assertTrue("WorkspaceView.tsx no longer names the outsider first",
            workspace.contains("const outsider = parseExternalSender(s.lastUserFromExternal);\n  if (outsider) return externalSenderLabel(outsider, t);"))
        val row = read("src/android/app/src/main/kotlin/io/orbitd/android/directory/SessionLine.kt")
        assertTrue("SessionLine.kt no longer asks Orbit, the outsider, then the sender on both lines that show a pending message",
            row.split("return orbitLine(it, OrbitMessageFrom.of(s.lastUserFromOrbit), l10n) ?: externalLine(it, ExternalSender.parse(s.lastUserFromExternal), l10n) ?: sentLine(it, s.lastUserFrom, l10n) }").size - 1 == 2)
    }

    /** The conversation: the echo's `externalSender` heads the person's words with the label (web `.chat-user-from`, OrbitKit
     * `UserBubbleView`'s sender line). */
    @Test fun theConversationHeadsTheWordsWithTheLabelWhereTheWebAndTheSwiftDo() {
        val transcript = read("src/web/src/components/Transcript.tsx")
        assertTrue("Transcript.tsx no longer reads the echo's externalSender", transcript.contains("parseExternalSender(p.externalSender)"))
        assertTrue("Transcript.tsx no longer heads the bubble with the label",
            transcript.contains("{node.externalSender && <div className=\"chat-user-from\">{externalSenderLabel(node.externalSender, t)}</div>}"))
        assertTrue("TranscriptReducer.swift no longer reads the echo's externalSender",
            read("src/macos/OrbitKit/Sources/OrbitKit/Transcript/TranscriptReducer.swift").contains("ExternalSender.parse(ev.payload[\"externalSender\"])"))
        assertTrue("MessageBubbles.swift no longer heads the bubble with the label",
            read("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift").contains("Text(ExternalSender.label(from, l10n: l10n))"))
        assertTrue("TranscriptRowView.kt no longer heads the words with the label",
            read("src/android/app/src/main/kotlin/io/orbitd/android/reader/TranscriptRowView.kt")
                .contains("?: ExternalSender.parse(event.fields[\"externalSender\"])?.let { ExternalSender.label(it, l10n) } ?: LocalOwnerHeading.current"))
    }
}
