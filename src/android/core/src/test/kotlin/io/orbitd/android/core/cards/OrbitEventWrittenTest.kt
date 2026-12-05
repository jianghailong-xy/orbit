package io.orbitd.android.core.cards

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A turn Orbit wrote in words of its own (`authoredByOrbit` beside the echo) is the From Orbit line when no card or line of its own knows
 * it, never the reader's row (owner 2026-12-05). The words follow the templates a production census found drawn as the reader's: a
 * sandbox's lifecycle, a reply's unreachable files, the orphan sweep's notice. Web `Transcript.orbitWritten.test.tsx`, OrbitKit
 * `OrbitEventTests`.
 */
class OrbitEventWrittenTest {
    private val sandbox = "Sandbox a0c354d6-fe4a-4421-a843-d7f60b9054d5 is running, registry/orbit-sandbox@sha256:afc5 " +
        "(sha256:afc5), until 2026-12-05T16:14:09.507Z. Its checkout is in /work."
    private val orphan = "[Nobody has this: a pending item of task “Fix the claim”]\n\nNobody can move it now."

    @Test
    fun aTurnOrbitWroteIsTheLineAndTheSameWordsWithoutTheMarkAreNot() {
        assertTrue(OrbitEvent.drawsWritten(authoredByOrbit = true, text = sandbox, hasAttachments = false))
        assertFalse(OrbitEvent.drawsWritten(authoredByOrbit = false, text = sandbox, hasAttachments = false))
        assertFalse(OrbitEvent.drawsWritten(authoredByOrbit = true, text = sandbox, hasAttachments = true))
        assertFalse(OrbitEvent.drawsWritten(authoredByOrbit = true, text = "  ", hasAttachments = false))
    }

    @Test
    fun theLineIsNamedByItsFirstLineLessOrbitsFrame() {
        assertEquals("Nobody has this: a pending item of task “Fix the claim”", OrbitEvent.writtenName(orphan))
        assertEquals("handoff note", OrbitEvent.writtenName("From Orbit · handoff note\n\nThe owner is handing this project over."))
        assertEquals("The runner update interrupted this turn; continue.",
            OrbitEvent.writtenName("[Orbit] The runner update interrupted this turn; continue."))
        assertEquals("your last reply linked a file the user cannot open.",
            OrbitEvent.writtenName("[Orbit: your last reply linked a file the user cannot open.]"))
        assertEquals(sandbox, OrbitEvent.writtenName(sandbox))
    }
}
