package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LandingCheckTest {
    /** Each of the web's `landingCheckCopy` words is a catalog key, and the same key is the Kotlin's: a missing counterpart or a
     * duplicate fails. */
    @Test fun everyWebCopyKeyHasAnExactCounterpart() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, "src/web/src/lib/landingCheck.ts").isFile } ?: error("Missing web copy")
        val web = File(root, "src/web/src/lib/landingCheck.ts").readText()
        val kotlin = File(root, "src/android/core/src/main/kotlin/io/orbitd/android/core/cards/LandingCheckCopy.kt").readText()
        val pairs = mapOf(
            "LABEL" to "projects.landingCheckLabel",
            "CONFIRM_TITLE" to "projects.landingCheckConfirmTitle",
            "CONFIRM_ACTION" to "common.confirm",
            "APPLIES" to "projects.landingCheckApplies",
            "WAITING" to "projects.landingCheckWaiting",
            "RESUMES" to "projects.landingCheckResumes",
            "BASELINE_BODY" to "projects.landingCheckBaselineBody",
            "HELD" to "projects.landingCheckHeld",
            "UPSTREAM" to "projects.landingCheckUpstream",
            "TIP" to "projects.landingCheckTip",
            "BASELINE" to "projects.landingCheckBaseline",
            "VIEW_HELD" to "projects.landingCheckViewHeld",
        )
        val body = web.substringAfter("export function landingCheckCopy(", "").substringBefore("export const LANDING_CHECK_COPY", "")
        assertTrue("landingCheck.ts no longer declares landingCheckCopy", body.isNotEmpty())
        val entries = Regex("""(?m)^    ([A-Z_]+): t\('([a-zA-Z.]+)'\),""").findAll(body).toList()
        assertEquals("A missing counterpart or duplicate must fail", pairs.keys.sorted(), entries.map { it.groupValues[1] }.sorted())
        entries.forEach { match ->
            val (field, key) = match.destructured
            assertEquals("LANDING_CHECK_COPY.$field", pairs[field], key)
            val (namespace, name) = key.split('.')
            val owner = namespace.replaceFirstChar { it.uppercase() }
            assertTrue("LandingCheckCopy.kt does not draw $field from $owner.$name", kotlin.contains("$owner.$name)"))
        }
        listOf("landingBaselineTitle", "landingBaselinePasses", "landingBaselineAlsoFails").forEach {
            assertTrue("landingCheck.ts no longer uses projects.$it", web.contains("'projects.$it'"))
            assertTrue("LandingCheckCopy.kt no longer uses Projects.$it", kotlin.contains("Projects.$it"))
        }
        listOf("LANDING_MODE_COPY", "LANDING_CHECK_ORIGIN_COPY", "CHANGES_COPY", "TASK_EXEMPT_COPY").forEach { pruned ->
            assertFalse("$pruned must be pruned from landingCheck.ts", web.contains(pruned))
        }
    }

    @Test fun theWordsReadInEnglishAndInChinese() {
        assertEquals("Landing check", LandingCheckCopy.label)
        assertEquals("Confirm", LandingCheckCopy.confirmAction)
        assertEquals("Baseline checks failing on main", LandingCheckCopy.title("main"))
        assertEquals("Checked the project branch with main, without this task · also fails", LandingCheckCopy.attribution(false))
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val words = LandingCheckWords(zh)
        assertEquals(zh.t(Projects.landingCheckLabel), words.label)
        assertEquals(zh.t(Projects.landingBaselineTitle, mapOf("branch" to "main")), words.title("main"))
        assertEquals(zh.t(Projects.landingBaselinePasses), words.attribution(true))
        listOf(words.label to LandingCheckCopy.label, words.resumes to LandingCheckCopy.resumes, words.viewHeld to LandingCheckCopy.viewHeld,
            words.title("main") to LandingCheckCopy.title("main")).forEach { (zhText, en) -> assertNotEquals(en, zhText) }
        val input = Json.parseToJsonElement("""{"currentLandingCheckTimeoutSeconds":300}""").jsonObject
        assertEquals(zh.t(Sessions.approvalMergeCheckSeconds, mapOf("count" to 300)), IntegrationCheckProposal.timeout(input, "landing", false, zh))
        assertEquals(zh.t(Sessions.approvalMergeCheckNone), IntegrationCheckProposal.command(input, "landing", false, zh))
        assertNotEquals("no check configured", IntegrationCheckProposal.command(input, "landing", false, zh))
    }

    @Test fun confirmationShowsBothChecks() {
        val input = Json.parseToJsonElement("""{"currentLandingCheckCommand":"  make fast  ",
          "currentLandingCheckTimeoutSeconds":300,"currentMergeCheckCommand":"make all",
          "currentMergeCheckTimeoutSeconds":900,"landingCheckTimeoutSeconds":null}""").jsonObject
        assertEquals("  make fast  ", IntegrationCheckProposal.command(input, "landing", true))
        assertEquals("make all", IntegrationCheckProposal.command(input, "merge", true))
        assertEquals("300 seconds", IntegrationCheckProposal.timeout(input, "landing", false))
        assertNull(IntegrationCheckProposal.timeout(input, "landing", true))
    }
    @Test fun baselineCardShowsMeasurementsAndHeldTaskCount() {
        val row = Json.parseToJsonElement("""{"kind":"INTEGRATION_CHECK_FAILED",
          "baseline":{"upstreamSha":"u","targetSha":"t","mergeTreeSha":"m","check":{"command":"make fast"}},
          "heldTaskIds":["t1","t2"]}""").jsonObject
        val facts = ExceptionCards.facts(row) as ExceptionCards.Facts.Rows
        assertEquals(listOf("", "Landings on hold", "Upstream", "Project tip", "Combined baseline", "Landing check", ""), facts.rows.map { it.label })
        assertEquals(listOf(LandingCheckCopy.baselineBody, "2", "u", "t", "m", "make fast", LandingCheckCopy.resumes), facts.rows.map { it.value })
        assertEquals("Baseline checks failing on the project branch", ExceptionCards.headingLine(row))
    }
}
