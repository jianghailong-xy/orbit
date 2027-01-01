package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.SessionMark
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Holds [SessionFailureCopy] to the golden table web and iOS answer to (`src/shared/src/sessionFailureCopy.golden.json`,
 * asserted by sessionFailureCopy.spec.ts and OrbitKit's parity tests): every card, mark, action and alert, rendered here
 * and compared whole. A missing table fails, never skips.
 */
class SessionFailureCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .firstOrNull { File(it, GOLDEN).isFile } ?: throw AssertionError("$GOLDEN was not found above ${System.getProperty("user.dir")}")
    private val golden = Wire.json.parseToJsonElement(File(root, GOLDEN).readText()).jsonObject

    private fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull

    private fun inputOf(row: JsonObject): SessionFailureCopy.Input {
        val reason = (row["reason"] as? JsonObject)?.let { SessionFailureCopy.Reason(it.text("class"), it.text("code"), it.text("said")) }
        return SessionFailureCopy.Input(
            reason = reason,
            error = row.text("error"),
            provider = row.text("provider"),
            engine = row.text("engine"),
            machine = row.text("machine"),
            account = row.text("account"),
            retrying = row.text("retrying"),
            workRan = (row["workRan"] as? JsonPrimitive)?.booleanOrNull == true,
            limit = row.text("limit"),
            resets = row.text("resets"),
            apiKey = (row["apiKey"] as? JsonPrimitive)?.booleanOrNull == true,
            keyBalance = (row["keyBalance"] as? JsonPrimitive)?.booleanOrNull == true,
            branch = row.text("branch"),
        )
    }

    @Test fun everyCardOfTheGoldenTable() {
        val rows = golden["cards"]!!.jsonArray.map { it.jsonObject }
        assertTrue("the table lost its cards", rows.size >= 20)
        for (row in rows) {
            val name = row.text("name")!!
            val input = inputOf(row["input"]!!.jsonObject)
            val expected = row["card"]!!.jsonObject
            val card = SessionFailureCopy.card(input)
            assertEquals(name, expected.text("title"), card.title)
            assertEquals(name, expected.text("body"), card.body)
            assertEquals(name, expected.text("tone"), card.tone.name.lowercase())
            assertEquals(name, expected["actions"]!!.jsonArray.map { it.jsonPrimitive.content }, card.actions.map { it.name })
            assertEquals(name, expected.text("autoRetryNote"), card.autoRetryNote)
            assertEquals("$name · alert", row["alert"]?.jsonPrimitive?.contentOrNull, SessionFailureCopy.alert(input))
        }
    }

    @Test fun theMarksActionsAndDetails() {
        val marks = golden["marks"]!!.jsonObject
        assertEquals(marks.keys.toList(), SessionFailureCopy.Mark.entries.map { it.name })
        for ((name, row) in marks) {
            val mark = SessionFailureCopy.Mark.valueOf(name)
            val expected = row.jsonObject
            assertEquals(name, expected.text("word"), mark.word)
            assertEquals(name, expected.text("tone"), mark.tone.name.lowercase())
            assertEquals(name, expected.text("icon"), mark.icon.name.lowercase())
        }
        val classMarks = golden["classMarks"]!!.jsonObject
        assertEquals(classMarks.keys.toList(), SessionFailureCopy.CLASSES)
        for ((cls, mark) in classMarks) {
            assertEquals(cls, mark.jsonPrimitive.content, SessionFailureCopy.markOf(cls)?.name)
        }
        for ((code, mark) in golden["codeMarks"]!!.jsonObject) {
            assertEquals(code, mark.jsonPrimitive.content, SessionFailureCopy.markOf("AUTH", code)?.name)
            assertNull(code, SessionFailureCopy.markOf("SOMETHING_NEWER", code))
        }
        val actions = golden["actions"]!!.jsonObject
        assertEquals(actions.keys.toList(), SessionFailureCopy.Action.entries.map { it.name })
        for ((name, label) in actions) assertEquals(name, label.jsonPrimitive.content, SessionFailureCopy.Action.valueOf(name).label)
        val details = golden["details"]!!.jsonObject
        assertEquals(details.text("summary"), SessionFailureCopy.Details.summary)
        assertEquals(details.text("code"), SessionFailureCopy.Details.code)
        assertEquals(details.text("sessionId"), SessionFailureCopy.Details.sessionId)
        assertEquals(details.text("copy"), SessionFailureCopy.Details.copy)
        for (cls in SessionFailureCopy.CLASSES) {
            assertTrue("$cls has no card in the table", golden["cards"]!!.jsonArray.any {
                ((it.jsonObject["input"] as? JsonObject)?.get("reason") as? JsonObject)?.let { r -> r.text("class") } == cls
            })
        }
    }

    @Test fun aMarkThatIsOnlyAWaitIsAClockNeverTheX() {
        val iconByTone = mapOf(SessionFailureCopy.Tone.RED to SessionFailureCopy.MarkIcon.X,
            SessionFailureCopy.Tone.AMBER to SessionFailureCopy.MarkIcon.HAND, SessionFailureCopy.Tone.GREY to SessionFailureCopy.MarkIcon.CLOCK)
        for (mark in SessionFailureCopy.Mark.entries) assertEquals(mark.name, iconByTone[mark.tone], mark.icon)
    }

    @Test fun noClassAnUnknownClassAndAnOlderServerKeepThePlainFailedMark() {
        for (cls in listOf(null, "SOMETHING_NEWER", "toString")) assertNull(cls, SessionFailureCopy.markOf(cls))
    }

    @Test fun thePlainMarksAreTheGoldenOnes() {
        val plain = golden["plainMarks"]!!.jsonObject
        assertEquals(plain["FAILED"]!!.jsonObject.text("word"), SessionMark.FAILED.word)
        assertEquals(plain["FAILED"]!!.jsonObject.text("tone"), SessionMark.FAILED.tone.name.lowercase())
        assertEquals(plain["RETRYING"]!!.jsonObject.text("word"), SessionMark.RETRYING.word)
        assertEquals(plain["RETRYING"]!!.jsonObject.text("tone"), SessionMark.RETRYING.tone.name.lowercase())
    }

    @Test fun theCodexStartUpMessagesAreTheRunners() {
        val runner = File(root, RUNNER).also { assertTrue("$RUNNER is missing", it.isFile) }.readText()
        val rows = golden["codexStartupFailures"]!!.jsonArray.map { it.jsonObject }
        assertTrue("the table lost its Codex start-up messages", rows.isNotEmpty())
        for (row in rows) {
            val error = row.text("error")!!
            assertTrue("the runner no longer writes \"$error\"",
                runner.contains("\"${error.substringBefore(": ")}: %w\""))
            val code = row.text("code")
            assertTrue("a Codex start-up message is a HARNESS failure or unclassified, never another class: $code",
                code in setOf(null, "ENGINE_START_TIMEOUT", "ENGINE_EXITED", "ENGINE_START_FAILED"))
        }
    }

    @Test fun theProviderNamesAreTheSharedOnes() {
        assertEquals("Claude", SessionFailureCopy.providerName("claude", "Claude Code"))
        assertEquals("Youdao", SessionFailureCopy.providerName("youdao-1", "Youdao"))
        assertEquals("The provider", SessionFailureCopy.providerName("youdao-1"))
        assertEquals("The provider", SessionFailureCopy.providerName(null))
    }

    private companion object {
        const val GOLDEN = "src/shared/src/sessionFailureCopy.golden.json"
        const val RUNNER = "src/runner-go/codex_appserver.go"
    }
}
