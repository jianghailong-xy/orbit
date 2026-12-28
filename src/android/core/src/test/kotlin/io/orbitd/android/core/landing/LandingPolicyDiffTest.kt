package io.orbitd.android.core.landing

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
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

    /** The summary is the catalog's `projects.landingDiff…` (web `landingPolicyDiff.ts`): in Chinese, the same places in its words. */
    @Test fun theSummaryReadsInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val previous = "(1) lint passes. (2) unit tests pass."
        val proposed = "(1) lint passes. (2) unit tests fail."
        val en = LandingPolicyDiff.of(previous, proposed) as LandingPolicyDiff.Changed
        val chinese = LandingPolicyDiff.of(previous, proposed, zh) as LandingPolicyDiff.Changed
        val label = en.clauses.single().label!!
        assertEquals("1 replacement in clause $label", en.summary)
        assertEquals(zh.t(Projects.landingDiffIn, mapOf("what" to zh.t(Projects.landingDiffReplacement),
            "where" to zh.t(Projects.landingDiffClause, mapOf("list" to label)))), chinese.summary)
        assertNotEquals(en.summary, chinese.summary)
        assertEquals("the clauses are the policy's own words", en.clauses, chinese.clauses)
    }
}
