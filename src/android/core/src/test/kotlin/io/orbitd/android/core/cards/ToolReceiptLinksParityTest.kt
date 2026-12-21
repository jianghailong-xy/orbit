package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * The links a written Orbit receipt names, proved against the shared fixture used by web and OrbitKit.
 * A missing fixture is a failure, never a skip.
 */
class ToolReceiptLinksParityTest {
    private val fixture: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "src/shared/src/tool-receipt-links.fixture.json") }.firstOrNull { it.isFile }
        assertNotNull("src/shared/src/tool-receipt-links.fixture.json was not found above ${System.getProperty("user.dir")}", file)
        Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }

    @Test fun everyCaseReadsAsTheFixtureSays() {
        for (c in fixture["cases"]!!.jsonArray.map { it.jsonObject }) {
            assertEquals(
                c["name"]!!.jsonPrimitive.content,
                c["expected"]!!.jsonArray.map { it.jsonPrimitive.content },
                ToolReceiptLinks.written(c["result"]!!.jsonPrimitive.content),
            )
        }
    }
}
