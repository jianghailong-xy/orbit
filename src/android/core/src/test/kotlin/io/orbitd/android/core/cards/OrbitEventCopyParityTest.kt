package io.orbitd.android.core.cards

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The generic From Orbit line says the web's words (`OrbitEventLine.tsx`, landed first) and OrbitKit's (`OrbitEvent.swift`) by the same
 * `sessions.*` catalog keys, and draws for the same turns. A missing counterpart is a failure, never a skip.
 */
class OrbitEventCopyParityTest {
    private val web = ApprovalCopyParity.source("src/web/src/components/OrbitEventLine.tsx")
    private val swift = ApprovalCopyParity.source("src/macos/OrbitKit/Sources/OrbitKit/Transcript/OrbitEvent.swift")
    private val kotlin = ApprovalCopyParity.source("src/android/core/src/main/kotlin/io/orbitd/android/core/cards/OrbitEvent.kt") +
        ApprovalCopyParity.source("src/android/app/src/main/kotlin/io/orbitd/android/cards/OrbitEventViews.kt")

    /** The line's own words, and a sandbox fact's copy button and its way to the session's Sandboxes (board sandbox-running-notice). */
    @Test fun sharedCatalogKeysMatchAcrossWebSwiftAndAndroid() {
        for (key in listOf("transcriptFromOrbit", "transcriptDetails", "transcriptWhatAgentRead", "transcriptEventContext",
            "transcriptCopySandboxId", "transcriptCopied", "transcriptOpenInSandboxes")) {
            assertTrue("OrbitEventLine.tsx is missing sessions.$key", web.contains("t('sessions.$key')"))
            assertTrue("OrbitEvent.swift is missing OrbitL10n.Sessions.$key", Regex("""OrbitL10n\.Sessions\.$key\b""").containsMatchIn(swift))
            assertTrue("the Android line is missing Sessions.$key", Regex("""\bSessions\.$key\b""").containsMatchIn(kotlin))
        }
        assertTrue(web.contains("export const ORBIT_EVENT_MARK = '${OrbitEvent.mark}';"))
        assertTrue(swift.contains("public static let mark = \"${OrbitEvent.mark}\""))
        assertTrue(web.contains("return describeNote(note) || t('sessions.transcriptEventContext');"))
    }

    @Test fun aNoteThatNamesNothingIsNamedInBothLanguages() {
        ApprovalCopyParity.assertTranslated("context") { OrbitEvent.name("", it) }
        assertTrue(OrbitEvent.name("session reply", ApprovalCopyParity.zh) == "session reply")
    }

    @Test fun itDrawsForTheTurnsTheOtherEndsDrawItFor() {
        assertTrue(OrbitEvent.draws("", "<orbit-future-thing>\n  x\n</orbit-future-thing>", hasAttachments = false))
        assertFalse(OrbitEvent.draws("Ship it", "<orbit-future-thing>\n  x\n</orbit-future-thing>", hasAttachments = false))
        assertFalse(OrbitEvent.draws("", "<orbit-future-thing>\n  x\n</orbit-future-thing>", hasAttachments = true))
        assertFalse(OrbitEvent.draws("", null, hasAttachments = false))
    }
}
