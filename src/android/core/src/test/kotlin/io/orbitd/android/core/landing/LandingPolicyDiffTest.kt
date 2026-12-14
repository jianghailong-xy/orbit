package io.orbitd.android.core.landing

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.ceil
import kotlin.math.sqrt

/** [LandingPolicyDiff] against `src/shared/src/landing-policy-diff.fixture.json`, the web and OrbitKit cases. */
class LandingPolicyDiffTest {
    private val fixture: File = listOf("../../shared/src", "../../../shared/src", "../src/shared/src")
        .map { File(it, "landing-policy-diff.fixture.json") }
        .firstOrNull { it.exists() }
        ?: error("landing-policy-diff.fixture.json was not found from ${File(".").absolutePath}")

    private fun expected(json: JsonObject): LandingPolicyDiff = when (json["state"]?.jsonPrimitive?.content) {
        "first" -> LandingPolicyDiff.First
        "unchanged" -> LandingPolicyDiff.Unchanged
        else -> LandingPolicyDiff.Changed(
            json["summary"]!!.jsonPrimitive.content,
            json["clauses"]!!.jsonArray.map { clause ->
                val c = clause.jsonObject
                LandingPolicyDiff.Clause(
                    c["label"]?.jsonPrimitive?.contentOrNull,
                    c["runs"]!!.jsonArray.map { run ->
                        val r = run.jsonObject
                        LandingPolicyDiff.Run(
                            LandingPolicyDiff.Op.entries.first { it.symbol == r["op"]!!.jsonPrimitive.content },
                            r["text"]!!.jsonPrimitive.content,
                        )
                    },
                )
            },
        )
    }

    @Test fun everySharedCase() {
        val cases = Json.parseToJsonElement(fixture.readText()).jsonObject["cases"]!!.jsonArray
        assertTrue(cases.size > 5)
        for (item in cases) {
            val c = item.jsonObject
            assertEquals(
                "shared case failed: ${c["name"]}",
                expected(c["expected"]!!.jsonObject),
                LandingPolicyDiff.of(c["previous"]!!.jsonPrimitive.content, c["proposed"]!!.jsonPrimitive.content),
            )
        }
    }

    @Test fun middleTooLargeToCompareIsOneReplacement() {
        val size = ceil(sqrt(LandingPolicyDiff.LCS_CELL_LIMIT.toDouble())).toInt() + 1
        fun words(prefix: String) = (0 until size).joinToString(" ") { "$prefix$it" }
        val diff = LandingPolicyDiff.of("Keep ${words("a")} end.", "Keep ${words("b")} end.") as LandingPolicyDiff.Changed
        assertEquals("1 replacement", diff.summary)
        assertEquals(
            listOf(LandingPolicyDiff.Op.KEPT, LandingPolicyDiff.Op.REMOVED, LandingPolicyDiff.Op.INSERTED, LandingPolicyDiff.Op.KEPT),
            diff.clauses[0].runs.map { it.op },
        )
    }
}
