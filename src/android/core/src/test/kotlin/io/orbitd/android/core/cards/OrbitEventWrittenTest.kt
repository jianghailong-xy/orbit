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

    /** A Windows sandbox's running notice read against what the session's list says of it later (web `parseSandboxNotice`, W7). */
    @Test
    fun writtenNoticeReconcilesWindowsSandboxes() {
        val text = "Sandbox 62IYPZY9VidKktIJZ8pazi is running, registry.example/win11@sha256:cccc (sha256:cccc), " +
            "until 2026-12-10T19:05:23.839Z."
        fun read(state: String, reason: String? = null) = OrbitEvent.parseWrittenNotice(text) {
            SessionSandbox(
                id = "62IYPZY9VidKktIJZ8pazi", state = state, runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = reason,
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 0,
                kind = "WINDOWS", profile = "win11-dev",
            )
        }!!
        assertEquals("Sandbox running", read("RUNNING").title)
        assertEquals("Sandbox resetting", read("STOPPING").title)
        assertEquals(OrbitEventFact("Status", "Resetting"), read("STOPPING").facts.first())
        assertEquals("Sandbox stopping", read("STOPPING", "AGENT").title)
        val purged = read("PURGED", "OWNER")
        assertEquals("Sandbox stopped", purged.title)
        assertEquals(OrbitEventTone.NEUTRAL, purged.tone)
        assertEquals("win11 · stopped by you", purged.summary)
        assertEquals(OrbitEventFact("Status", "Stopped: stopped by you · files deleted"), purged.facts.first())
        assertEquals("win11 · files deleted", read("PURGED").summary)
    }

    @Test
    fun writtenNoticeReconcilesStoppedAndroidAndLinuxSandboxes() {
        val androidText = "Sandbox 75CHP4WrmhsOyviO4Mp58v is running, 10.66.0.3:30500/orbit-android-api36-phone@sha256:495b " +
            "(sha256:495b), until 2026-12-08T09:21:00.000Z."

        val stoppedAndroid = OrbitEvent.parseWrittenNotice(androidText) {
            SessionSandbox(
                id = "75CHP4WrmhsOyviO4Mp58v", state = "PURGED", runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = "AGENT",
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 0,
                kind = "ANDROID",
            )
        }!!
        assertEquals("Sandbox stopped", stoppedAndroid.title)
        assertEquals(OrbitEventTone.NEUTRAL, stoppedAndroid.tone)
        assertEquals("orbit-android-api36-phone · stopped by an agent", stoppedAndroid.summary)
        assertEquals(OrbitEventFact("Status", "Stopped: stopped by an agent · device discarded"), stoppedAndroid.facts.first())

        val stillRunning = OrbitEvent.parseWrittenNotice(androidText) {
            SessionSandbox(
                id = "75CHP4WrmhsOyviO4Mp58v", state = "RUNNING", runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = null,
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 0,
                kind = "ANDROID",
            )
        }!!
        assertEquals("Sandbox running", stillRunning.title)
        assertEquals(OrbitEventTone.OK, stillRunning.tone)

        val stoppedLinux = OrbitEvent.parseWrittenNotice(sandbox) {
            SessionSandbox(
                id = "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state = "STOPPED", runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = "IDLE",
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 10,
                kind = "LINUX",
            )
        }!!
        assertEquals("Sandbox stopped", stoppedLinux.title)
        assertEquals(OrbitEventTone.NEUTRAL, stoppedLinux.tone)
        assertEquals("orbit-sandbox · idle for 15 minutes", stoppedLinux.summary)

        val deletedLinux = OrbitEvent.parseWrittenNotice(sandbox) {
            SessionSandbox(
                id = "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state = "PURGED", runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = null,
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 10,
                kind = "LINUX",
            )
        }!!
        assertEquals("Sandbox deleted", deletedLinux.title)
        assertEquals(OrbitEventTone.NEUTRAL, deletedLinux.tone)
        assertEquals("orbit-sandbox", deletedLinux.summary)

        val cancelledLinux = OrbitEvent.parseWrittenNotice(sandbox) {
            SessionSandbox(
                id = "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state = "CANCELLED", runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = "AGENT",
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 10,
                kind = "LINUX",
            )
        }!!
        assertEquals("Sandbox cancelled", cancelledLinux.title)
        assertEquals(OrbitEventTone.NEUTRAL, cancelledLinux.tone)
        assertEquals("orbit-sandbox · stopped by an agent", cancelledLinux.summary)
        assertEquals(OrbitEventFact("Status", "Cancelled: stopped by an agent"), cancelledLinux.facts.first())

        val failedSandbox = OrbitEvent.parseWrittenNotice(sandbox) {
            SessionSandbox(
                id = "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state = "FAILED", runsForSessionId = null, createdAt = "",
                purpose = null, imageRef = "", imageDigest = null, stopReason = null,
                purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 10,
                kind = "LINUX", failure = "STARTING: pod evicted.",
            )
        }!!
        assertEquals("Sandbox failed", failedSandbox.title)
        assertEquals(OrbitEventTone.ERROR, failedSandbox.tone)
        assertEquals("orbit-sandbox · pod evicted", failedSandbox.summary)
    }

    @Test
    fun writtenNoticeReconcilesQueuedSandboxesOnceTheyLeaveQueue() {
        val queuedText = "Sandbox 3gV702ZoFMWO5M1Dh9i5Dx is queued: Orbit Cloud has no room for it right now. Position 1. It starts when room frees."
        fun live(state: String, failure: String? = null, stopReason: String? = null) = SessionSandbox(
            id = "3gV702ZoFMWO5M1Dh9i5Dx", state = state, runsForSessionId = null, createdAt = "",
            purpose = null, imageRef = "", imageDigest = null, stopReason = stopReason,
            purgeAt = null, purgedAt = null, stopsAt = null, diskUsedBytes = null, diskGiB = 20,
            kind = "LINUX", failure = failure,
        )

        val stillQueued = OrbitEvent.parseWrittenNotice(queuedText) { live("QUEUED") }!!
        assertEquals("Sandbox queued", stillQueued.title)
        assertEquals("Position 1 · waiting for room", stillQueued.summary)

        val starting = OrbitEvent.parseWrittenNotice(queuedText) { live("STARTING") }!!
        assertEquals("Sandbox starting", starting.title)
        assertEquals("Left queue · starting", starting.summary)
        assertEquals(OrbitEventTone.NEUTRAL, starting.tone)
        assertEquals(OrbitEventFact("Status", "Starting"), starting.facts.first())

        val running = OrbitEvent.parseWrittenNotice(queuedText) { live("RUNNING") }!!
        assertEquals("Sandbox running", running.title)
        assertEquals("Left queue · running", running.summary)
        assertEquals(OrbitEventTone.OK, running.tone)

        val cancelled = OrbitEvent.parseWrittenNotice(queuedText) { live("CANCELLED", stopReason = "OWNER") }!!
        assertEquals("Sandbox cancelled", cancelled.title)
        assertEquals("Left queue · stopped by you", cancelled.summary)
        assertEquals(OrbitEventTone.NEUTRAL, cancelled.tone)

        val failed = OrbitEvent.parseWrittenNotice(queuedText) { live("FAILED", failure = "SANDBOX_NO_CAPACITY: too large.") }!!
        assertEquals("Sandbox failed", failed.title)
        assertEquals("too large", failed.summary)
        assertEquals(OrbitEventTone.ERROR, failed.tone)
    }
}
