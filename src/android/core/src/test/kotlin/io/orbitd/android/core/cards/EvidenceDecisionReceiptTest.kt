package io.orbitd.android.core.cards

import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import org.junit.Assert.*
import org.junit.Test

class EvidenceDecisionReceiptTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val now = Instant.parse("2026-12-06T20:00:00Z")

    private fun decided(decision: String = "CONFIRM", by: String = "USER", revision: String = "2",
        at: String = "2026-12-06T17:43:39.243Z", note: String? = null) = buildJsonObject {
        put("taskId", JsonPrimitive("t1"))
        put("title", JsonPrimitive("Reclaim failed task sessions"))
        put("evidenceRevision", JsonPrimitive(revision))
        put("decision", JsonPrimitive(decision))
        put("decidedAt", JsonPrimitive(at))
        put("decidedByType", JsonPrimitive(by))
        note?.let { put("note", JsonPrimitive(it)) }
    }

    @Test fun headingDistinguishesAgentFromOwner() {
        assertEquals("Decision recorded", EvidenceDecisionReceipt.heading(decided(by = "USER")))
        assertEquals("An agent recorded a decision", EvidenceDecisionReceipt.heading(decided(by = "AGENT")))
        assertFalse(EvidenceDecisionReceipt.recordedByAgent(decided(by = "USER")))
        assertTrue(EvidenceDecisionReceipt.recordedByAgent(decided(by = "AGENT")))
    }

    @Test fun receiptLineMatchesActionRevisionAndClock() {
        val confirm = EvidenceDecisionReceipt.receiptLine(decided(decision = "CONFIRM", revision = "1", at = "2026-12-06T17:43:39.243Z"),
            now, zone, Locale.US).replace('\u202f', ' ')
        assertEquals("Confirm done · rev 1 · 1:43 AM", confirm)

        val sendBack = EvidenceDecisionReceipt.receiptLine(decided(decision = "SEND_BACK", revision = "3", at = "2026-12-05T11:59:30Z"),
            now, zone, Locale.US).replace('\u202f', ' ')
        assertEquals("Send back · rev 3 · 12/5 7:59 PM", sendBack)

        val rawAt = EvidenceDecisionReceipt.receiptLine(decided(decision = "CONFIRM", revision = "4", at = "not-a-timestamp"), now, zone, Locale.US)
        assertEquals("Confirm done · rev 4 · not-a-timestamp", rawAt)
    }

    @Test fun noteLabelsAndTogglesMatchDecision() {
        val confirm = decided(decision = "CONFIRM", note = "Verified commit.")
        val sendBack = decided(decision = "SEND_BACK", note = "Missing test.")
        assertEquals("Verified commit.", EvidenceDecisionReceipt.note(confirm))
        assertNull(EvidenceDecisionReceipt.note(decided(note = null)))
        assertNull(EvidenceDecisionReceipt.note(decided(note = "")))

        assertEquals("Show the note", EvidenceDecisionReceipt.noteToggle(confirm, open = false))
        assertEquals("Hide the note", EvidenceDecisionReceipt.noteToggle(confirm, open = true))
        assertEquals("Note: Verified commit.", EvidenceDecisionReceipt.noteLine(confirm, "Verified commit."))

        assertEquals("Show the reason", EvidenceDecisionReceipt.noteToggle(sendBack, open = false))
        assertEquals("Hide the reason", EvidenceDecisionReceipt.noteToggle(sendBack, open = true))
        assertEquals("Reason: Missing test.", EvidenceDecisionReceipt.noteLine(sendBack, "Missing test."))
    }

    @Test fun copyMatchesWebAndIosSources() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/web/src/components/EvidenceDecisionCard.tsx").isFile }
        val web = File(root, "src/web/src/components/EvidenceDecisionCard.tsx").readText()
        val ios = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/EvidenceDecision.swift").readText()

        // Every word is a catalog key both the web and OrbitKit read, said in English and Simplified Chinese.
        val english = OrbitL10n(UiLanguage.EN)
        val chinese = OrbitL10n(UiLanguage.ZH_HANS)
        val zh = EvidenceDecisionReceiptWords(chinese)
        mapOf<String, (EvidenceDecisionReceiptWords) -> String>(
            Projects.evidenceDecisionRecordedHeading to { it.recordedHeading },
            Projects.evidenceDecisionAgentRecorded to { it.agentRecordedHeading },
            Projects.evidenceDecisionConfirm to { it.confirmAction },
            Projects.evidenceDecisionSendBack to { it.sendBackAction },
        ).forEach { (key, word) ->
            assertTrue("the web reads $key", web.contains("'$key'"))
            assertTrue("OrbitKit reads $key", ios.contains("OrbitL10n.Projects.${key.removePrefix("projects.")}"))
            assertEquals(english.t(key), word(EvidenceDecisionReceipt))
            assertEquals(chinese.t(key), word(zh))
        }
        for (key in listOf(Projects.evidenceReceiptNoteLabel, Projects.evidenceReceiptReasonLabel, Projects.evidenceDecisionRev)) {
            assertTrue("the web reads $key", web.contains("'$key'"))
        }
        assertEquals(english.t(Projects.evidenceReceiptNoteLabel), EvidenceDecisionReceipt.receiptNoteLabel)
        assertEquals(chinese.t(Projects.evidenceReceiptNoteLabel), zh.receiptNoteLabel)
        assertEquals(english.t(Projects.evidenceReceiptReasonLabel), EvidenceDecisionReceipt.receiptReasonLabel)
        assertEquals(chinese.t(Projects.evidenceReceiptReasonLabel), zh.receiptReasonLabel)
        val confirm = decided(decision = "CONFIRM", note = "ok")
        val sendBack = decided(decision = "SEND_BACK", note = "no")
        assertEquals(chinese.t(Projects.evidenceReceiptNote, mapOf("note" to "ok")), zh.noteLine(confirm, "ok"))
        assertEquals(chinese.t(Projects.evidenceReceiptReason, mapOf("note" to "no")), zh.noteLine(sendBack, "no"))
        assertEquals(chinese.t(Projects.evidenceReceiptShowNote), zh.noteToggle(confirm, open = false))
        assertEquals(chinese.t(Projects.evidenceReceiptHideReason), zh.noteToggle(sendBack, open = true))
        assertNotEquals(EvidenceDecisionReceipt.recordedHeading, zh.recordedHeading)
    }
}
