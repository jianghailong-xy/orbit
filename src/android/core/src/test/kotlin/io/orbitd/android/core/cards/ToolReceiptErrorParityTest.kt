package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Failed Orbit tool receipt parsing, proved against the shared fixture used by web and OrbitKit.
 * A missing fixture is a failure, never a skip.
 */
class ToolReceiptErrorParityTest {
    private val fixture: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "src/shared/src/tool-receipt-error.fixture.json") }.firstOrNull { it.isFile }
        assertNotNull("src/shared/src/tool-receipt-error.fixture.json was not found above ${System.getProperty("user.dir")}", file)
        Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }

    @Test fun everyCaseReadsAsTheFixtureSays() {
        for (c in fixture["cases"]!!.jsonArray.map { it.jsonObject }) {
            val expectedObj = c["expected"] as? JsonObject
            val expected = expectedObj?.let {
                ToolReceiptError(
                    message = it["message"]!!.jsonPrimitive.content,
                    code = (it["code"] as? JsonPrimitive)?.takeIf { p -> p.isString }?.content,
                    outcome = (it["outcome"] as? JsonPrimitive)?.takeIf { p -> p.isString }?.content,
                )
            }
            assertEquals(
                c["name"]!!.jsonPrimitive.content,
                expected,
                ToolReceiptError.parse(c["result"]!!.jsonPrimitive.content),
            )
        }
    }
}
