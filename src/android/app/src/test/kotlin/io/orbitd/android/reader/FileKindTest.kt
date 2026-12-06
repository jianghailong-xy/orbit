package io.orbitd.android.reader

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** How a sent file is labelled, held to the cases web and OrbitKit are held to (`src/shared/src/file-kind.fixture.json`). */
class FileKindTest {
    private val fixture = (File("../../shared/src/file-kind.fixture.json").takeIf { it.exists() } ?: File("../src/shared/src/file-kind.fixture.json"))
        .let { Wire.json.parseToJsonElement(it.readText()).jsonObject }

    @Test fun everyFixtureCase() {
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (c in cases) {
            fun text(key: String) = c.getValue(key).takeIf { it != JsonNull }?.jsonPrimitive?.content
            val expected = FileKind(text("badge")!!, text("kind")!!, FileKind.Tone.valueOf(text("tone")!!.uppercase()))
            assertEquals("${text("name")} (${text("mime")})", expected, FileKind.of(text("name"), text("mime")))
        }
    }

    @Test fun aNamelessFileIsUntitled() {
        assertEquals(fixture.getValue("untitled").jsonPrimitive.content, FileKind.UNTITLED)
    }
}
