package io.orbitd.android.projects

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/** Every word the Android Projects pages share with iOS is the pinned Swift source's, byte for byte
 * (`TaskCopyParityTest`'s rule): each copy object's String constants and String-valued maps must appear
 * as a literal in the named sources. */
class ProjectCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun swift(vararg paths: String) = paths.joinToString("\n") { File(root, it).readText() }
        // `"a" + "b"` across lines, and `out += "b"` after `"a"`, are one sentence to a reader.
        .replace(Regex("\"\\s*\\+\\s*\""), "")
        .replace(Regex("\"\\s*out\\s*\\+=\\s*\""), "")
    private val kit = "src/macos/OrbitKit/Sources/OrbitKit/App/"
    private val views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"

    private fun strings(owner: Any): Map<String, String> = owner.javaClass.declaredFields
        .flatMap { field ->
            field.isAccessible = true
            when (val value = runCatching { field.get(owner) }.getOrNull()) {
                is String -> listOf(field.name to value)
                is Map<*, *> -> value.filterValues { it is String }.map { (k, v) -> "${field.name}[$k]" to v as String }
                else -> emptyList()
            }
        }.toMap()

    private fun assertIn(owner: Any, source: String, composed: Set<String> = emptySet()) {
        val missing = strings(owner).filterKeys { it !in composed }.filterValues { !source.contains("\"$it\"") }
        assertTrue("${owner.javaClass.simpleName} strings not in the Swift source: $missing", missing.isEmpty())
    }

    private val skipCheckKeys = mapOf(
        "landingSkipCheck" to "SKIP_CHECK",
        "landingSkipCheckConfirm" to "SKIP_CHECK_CONFIRM",
        "landingSkipCheckGo" to "SKIP_CHECK_GO",
        "landingSkipCheckCancel" to "SKIP_CHECK_CANCEL",
        "landingSkipCheckFailed" to "SKIP_CHECK_FAILED",
        "landingSkipCheckReason" to "SKIP_CHECK_REASON",
        "landingSkipCheckStopping" to "SKIP_CHECK_STOPPING",
        "landingSkipCheckSkipped" to "SKIP_CHECK_SKIPPED",
    )

    @Test fun projectPageWords() = assertIn(ProjectPage, swift("${kit}ProjectPage.swift", "${kit}ProjectPageSections.swift", "${views}ProjectsView.swift"),
        composed = skipCheckKeys.keys + setOf(
            // The Apple page draws the web's Agent-First layout (board docs/mocks/project-page-agent-first): Delete sits in the ⋯ menu
            // only while no task is filed, and the finished coordinator's note is gone. Android keeps both until its own port.
            "deletePress", "deleteTitle", "deleteMessage", "finishedCoordinatorNote"))
    @Test fun landingSkipCheckWordsMatchWeb() {
        val web = File(root, "src/web/src/components/ProjectPanoramaHeader.tsx").readText()
            .substringAfter("export const LANDING_WORDS = {").substringBefore("\n};")
        val words = strings(ProjectPage)
        for ((androidKey, webKey) in skipCheckKeys) {
            val copy = words.getValue(androidKey)
            assertTrue("LANDING_WORDS.$webKey differs from ProjectPage.$androidKey",
                web.lineSequence().any { it == "  $webKey: '$copy'," || it == "  $webKey: \"$copy\"," })
        }
    }
    @Test fun startWords() = assertIn(StartProjectCopy, swift("${kit}StartProject.swift", "${kit}ProjectRunSettings.swift", "${kit}CriteriaDecision.swift"))
    /** The main branch's own words are new on every client at once: MainBranchCopyTest holds them to the web's projectStart.ts,
     * whose words the Swift parity tests hold OrbitKit's to. So are the delivery mode's (R29-12): LandingObservationCopyTest holds
     * them to the same file, since OrbitKit gains them in its own task. */
    @Test fun runSettingsWords() = assertIn(RunSettings, swift("${kit}ProjectRunSettings.swift", "${kit}StartProject.swift"),
        composed = setOf("defaultMainBranch", "mainBranch", "mainBranchHint", "lastChosen", "typeABranch",
            "delivery", "deliveryPlatform", "deliveryAgentPush"))
    @Test fun markdownWords() = assertIn(ProjectMarkdown, swift("${kit}ShareMarkdown.swift"))
    @Test fun crossingsWords() = assertIn(ProjectCrossings, swift("${kit}ProjectCrossings.swift"))
    @Test fun staleRequestWordsMatchWebAndNewestRowWins() {
        val web = File(root, "src/web/src/lib/projectDone.ts").readText()
        for ((key, words) in listOf("DONE_REQUEST_STALE_HEADING" to ProjectDone.staleHeading,
            "DONE_REQUEST_STALE_DETAIL" to ProjectDone.staleDetail)) {
            assertTrue(web.contains("export const $key = '$words';"))
        }
        fun items(extra: String = "") = Json.parseToJsonElement("""{"latestDoneRequestSuperseded":{"reason":"Task reopened.","supersededAt":"2026-11-10T12:00:00Z"}$extra}""").jsonObject
        assertEquals("Task reopened. ${ProjectDone.staleDetail}", ProjectDone.staleRequest(items()))
        assertEquals(null, ProjectDone.staleRequest(items(",\"doneRequest\":{}")))
        assertEquals(null, ProjectDone.staleRequest(items(",\"latestDoneRequestDecline\":{\"declinedAt\":\"2026-11-10T13:00:00Z\"}")))
        assertEquals(null, ProjectDone.staleRequest(null))
    }
    @Test fun derivedDoneWordsMatchWebLiteralsAndDate() {
        val web = File(root, "src/web/src/lib/projectDone.ts").readText()
        for ((key, words) in listOf("DONE_CARD_DERIVED_FROM" to ProjectDone.derivedFrom,
            "DONE_CARD_DERIVED_REOPEN_HINT" to ProjectDone.derivedReopenHint, "DONE_CARD_REOPEN" to ProjectDone.reopenProject)) {
            assertTrue(web.contains("export const $key = '$words';"))
        }
        assertEquals("From the criteria you confirmed on Oct 2. Not right? Reopen it.",
            ProjectDone.derivedLine("2026-10-02T12:00:00Z", java.time.ZoneOffset.UTC))
        assertEquals(null, ProjectDone.derivedLine(null))
    }
    @Test fun doneCheckWebWords() {
        val web = File(root, "src/web/src/lib/projectDone.ts").readText()
        assertTrue(web.contains("export const DONE_CHECK_NO_CRITERIA = '${ProjectDone.checkNoCriteria}';"))
        assertTrue(web.contains("export const DONE_CHECK_UNMET = '${ProjectDone.checkUnmet}';"))
        assertTrue(web.contains("export const DONE_CHECK_UNLANDED = '${ProjectDone.checkUnlanded}';"))
        assertTrue(web.contains("export const DONE_CHECK_TASKS = '${ProjectDone.checkTasks}';"))
        assertTrue(web.contains("export const DONE_CHECK_TASK = '${ProjectDone.checkTask}';"))
        assertTrue(web.contains("export const DONE_CHECK_OWNER_ITEMS = '${ProjectDone.checkOwnerItems}';"))
        assertTrue(web.contains("export const DONE_CHECK_LANDINGS = '${ProjectDone.checkLandings}';"))
        assertTrue(web.contains("export const DONE_CARD_FINDINGS_HEADING = '${ProjectDone.findingsHeading}';"))
        assertTrue(web.contains("export const DONE_CARD_FINDINGS_ACCEPTED = '${ProjectDone.findingsAccepted}';"))
    }
    @Test fun declineWordsMatchWeb() {
        val web = File(root, "src/web/src/lib/projectDone.ts").readText()
        assertTrue(web.contains("export const DONE_DECLINE_HEADING = '${ProjectDone.declineHeading}';"))
        assertTrue(web.contains("export const DONE_DECLINE_HINT = '${ProjectDone.declineHint}';"))
    }
    @Test fun doneWords() = assertIn(ProjectDone, swift("${kit}ProjectDone.swift"))
    @Test fun attentionWords() {
        val source = swift("${kit}ProjectAttention.swift")
        // The two composed chips: Swift interpolates the start's and the close's own words, and so does Kotlin.
        assertIn(ProjectAttention, source, composed = setOf("readyToStartSays", "readyToCloseSays"))
        assertTrue(source.contains("\"Needs you · \\(StartProject.readyToStart)\""))
        assertTrue(ProjectAttention.readyToStartSays == "Needs you · ${StartProjectCopy.readyToStart}")
        assertTrue(source.contains("\"Needs you · \\(ProjectDone.readyToClose)\""))
        assertTrue(ProjectAttention.readyToCloseSays == "Needs you · ${ProjectDone.readyToClose}")
        val lanes = ProjectLane.entries.flatMap { listOf(it.title, it.note) }.filter { !source.contains("\"$it\"") }
        assertTrue("lane words not in ProjectAttention.swift: $lanes", lanes.isEmpty())
    }
    /** The coordinator chip's words for what it holds: every kind ProjectAttention.swift's `coordinatorLeadCopy` names — a delivery
     * review included (A05-6, iOS 164d91245) — and the chip they make. Work not seen on its line (§10.7) is new on every client at
     * once: LandingObservationCopyTest holds Android's words to the web's, and this test holds them to the Swift's once OrbitKit names
     * the kind too. */
    @Test fun coordinatorChipWords() {
        val block = swift("${kit}ProjectAttention.swift").substringAfter("private static func coordinatorLeadCopy").substringBefore("\n    }\n")
        val words = Regex("""case \.(\w+): return "([^"]+)"""").findAll(block).associate { it.groupValues[1] to it.groupValues[2] }
        val kinds = mapOf("integrationConflict" to "INTEGRATION_CONFLICT", "integrationCheckFailed" to "INTEGRATION_CHECK_FAILED",
            "integrationError" to "INTEGRATION_ERROR", "taskFailed" to "TASK_FAILED", "deliveryReview" to "DELIVERY_REVIEW",
            "landingUnobserved" to "LANDING_UNOBSERVED")
        assertTrue("ProjectAttention.swift names a kind Android does not: ${words.keys - kinds.keys}", kinds.keys.containsAll(words.keys))
        assertTrue(words.keys.containsAll(kinds.keys - "landingUnobserved"))
        val now = Instant.parse("2026-10-05T00:00:00Z")
        words.forEach { (case, said) ->
            val project = Json.parseToJsonElement("""{"id":"p","title":"P","status":"OPEN","_count":{"tasks":1},"buckets":{"ready":1},
                "lastActivityAt":"2026-10-04T23:59:00Z","attention":{"coordinatorItems":{"count":1,"leadKind":"${kinds[case]}",
                "oldestWaitingSince":"2026-10-04T23:42:00Z"}}}""").jsonObject
            assertEquals(case, AttentionChip(false, "Coordinator · $said · 18m"), ProjectAttention.chip(project, now))
        }
    }
}
