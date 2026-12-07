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

    @Test
    fun writtenNoticeParsesSandboxLifecycleAndReplyFileWakes() {
        assertEquals("orbit-sandbox", OrbitEvent.shortSandboxImage("10.66.0.3:30500/orbit-sandbox@sha256:afc5 (sha256:afc5)"))
        assertEquals("postgres:17", OrbitEvent.shortSandboxImage("postgres:17 (sha256:deadbeef)"))

        val running = OrbitEvent.parseWrittenNotice(sandbox)!!
        assertEquals("Sandbox running", running.title)
        assertEquals(OrbitEventTone.OK, running.tone)
        assertEquals(OrbitEventKind.SANDBOX, running.kind)
        assertTrue(running.summary.startsWith("orbit-sandbox · until "))
        assertFalse(running.summary.contains("2026-12-05T"))

        val queued = OrbitEvent.parseWrittenNotice("Sandbox 34sbx123 is queued: Orbit Cloud has no room for it right now. Position 1.")!!
        assertEquals("Sandbox queued", queued.title)
        assertEquals("Position 1 · waiting for room", queued.summary)
        assertEquals(OrbitEventTone.NEUTRAL, queued.tone)

        val oom = OrbitEvent.parseWrittenNotice("Sandbox 34sbx123 ran out of memory at 4 GiB and stopped; its files are kept.")!!
        assertEquals("Sandbox out of memory", oom.title)
        assertEquals("stopped at 4 GiB · files kept", oom.summary)
        assertEquals(OrbitEventTone.ERROR, oom.tone)

        val reply = OrbitEvent.parseWrittenNotice("[Orbit: your last reply linked a file the user cannot open: `../DESIGN.md` does not exist. Only a file inside `/work` is attached.]")!!
        assertEquals("Reply link couldn’t be attached", reply.title)
        assertEquals("../DESIGN.md · file not found", reply.summary)
        assertEquals(OrbitEventTone.WARN, reply.tone)
        assertEquals(OrbitEventKind.REPLY_FILE, reply.kind)

        assertEquals(OrbitEventTone.WARN, OrbitEvent.writtenTone("Nobody has this: Fix the claim"))
        assertEquals(OrbitEventTone.NEUTRAL, OrbitEvent.writtenTone("handoff note"))
    }
}
