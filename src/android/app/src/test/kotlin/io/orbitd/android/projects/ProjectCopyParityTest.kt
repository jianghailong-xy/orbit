package io.orbitd.android.projects

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/** Every word the Android Projects pages share with iOS is the pinned Swift source's, byte for byte
 * (`TaskCopyParityTest`'s rule): each copy object's String constants and String-valued maps must appear
 * as a literal in the named sources. The project page's own words (`ProjectPage`, `RunSettings`, `ProjectAttention`) have moved
 * into the shared catalog (src/shared/locales), so for them the parity is the key: each one the Android page draws is one the web
 * draws too, or one only the native clients say (`projectNative…`). */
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

    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private val en = OrbitL10n(UiLanguage.EN)

    /** The web's product sources, tests left out: where a catalog key is drawn by `t('<key>')`. */
    private val webSource: String by lazy {
        File(root, "src/web/src").walkTopDown().filter { it.isFile && it.extension in setOf("ts", "tsx") && ".test." !in it.name }
            .joinToString("\n") { it.readText() }
    }
    private val pageFiles = listOf("ProjectPage.kt", "ProjectsScreen.kt", "ProjectSettings.kt", "ProjectAttention.kt", "CoordinatorChange.kt",
        "ProjectGraph.kt", "ProjectGraphLayout.kt")
    private fun androidSource(file: String) = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/projects/$file").readText()
    /** Catalog keys the Android project page reuses that the web does not draw: words it shares with the native clients. */
    private val sharedWithNativeOnly = setOf(
        "projects.startTaskByHand",
        "sessions.approvalPlanFit",
        "projects.briefRestMovedChip",
        "projects.briefRestQuietChip",
    )
    /** Sentences only this client says, and said in English before the catalog too: no other client has the moment they describe.
     * The start sheet's own load failure (the web and iOS read the start card inside the page), and the gaps the done card fills in
     * when nobody asked (the web's settlement card says none — `ProjectDoneSettlementCard.test.tsx` holds it to that). */
    private val androidOnly = setOf("projects.startCouldNotLoad", "projects.startNoAnswer",
        "projects.doneSyntheticNotOnMain", "projects.doneSyntheticNotMet")

    @Test fun projectPageWordsAreTheCatalogsTheWebDraws() {
        val keys = pageFiles.flatMap { file ->
            Regex("""\b(Projects|Common|Sessions|Settings)\.([a-z][A-Za-z0-9]*)\b""").findAll(androidSource(file))
                .map { "${it.groupValues[1].lowercase()}.${it.groupValues[2]}" }.toList()
        }.toSet()
        assertTrue("the Android project page draws no catalog keys", keys.size > 300)
        val native = keys.filter { Regex("""^[a-z]+\.[a-z]+Native[A-Z]""").containsMatchIn(it) }.toSet()
        val notOnWeb = (keys - native - sharedWithNativeOnly - androidOnly).filter { key -> listOf("'$key'", "\"$key\"", "`$key`").none { webSource.contains(it) } }
        assertTrue("catalog keys the Android project page draws that the web does not: $notOnWeb", notOnWeb.isEmpty())
        // No sentence a reader sees is left as an English literal in the page's own copy object.
        val leftover = strings(ProjectPage).filterKeys { it !in setOf("landingSkipCheckReason", "resumeListNote", "landingOnto",
            "landingNothingToDo", "landingAllJobs") }
            .filterValues { value -> value.contains(' ') && !value.startsWith("projects.") && !value.startsWith("common.") && !value.startsWith("sessions.") }
        assertTrue("ProjectPage still holds English sentences: $leftover", leftover.isEmpty())
    }
    @Test fun projectPageSaysItsEnglishAndItsChinese() {
        val pairs = listOf(
            Triple(ProjectPage.metByItsWork, Projects.acceptMet, "Met by its work"),
            Triple(ProjectPage.criteriaOutcomeNote, Projects.acceptNoteCompact, "Tasks track process · Nothing judges these criteria."),
            Triple(ProjectPage.queueEmpty, Projects.projectRunQueueEmpty, "No tasks are ready, running, or otherwise ready inside a paused task list. " +
                "A task appears here when its prerequisites are complete and it has an assigned workspace."),
            Triple(ProjectPage.openItemsLoading, Projects.projectNativeOpenItemsLoading, "Loading"),
            Triple(ProjectPage.gone, Projects.projectNativeGone, "This project is gone"),
            Triple(RunSettings.notSaved, Projects.startRunNotSaved, "These settings were not saved"),
            Triple(ProjectAttention.readyToStartSays, Projects.projectNeedsStart, "Needs you · ${StartProjectCopy.readyToStart}"),
        )
        for ((said, key, english) in pairs) {
            assertEquals(english, said)
            assertEquals(english, en.t(key))
            assertNotEquals("$key reads the same in Simplified Chinese", english, zh.t(key))
        }
        assertEquals("Unblocks 1 task", ProjectPage.queueImpact(Json.parseToJsonElement("""{"downstreamBlocked":1}""").jsonObject))
        assertEquals(zh.t(Projects.projectUnblocks, mapOf("count" to 3)), ProjectPage.queueImpact(Json.parseToJsonElement("""{"downstreamBlocked":3}""").jsonObject, zh))
        assertEquals("Directly into trunk", RunSettings.lineMain("trunk"))
        assertEquals(zh.t(Projects.startRunLineMain, mapOf("main" to "trunk")), RunSettings.lineMain("trunk", zh))
        assertNotEquals(RunSettings.lineMain("trunk"), RunSettings.lineMain("trunk", zh))
    }
    @Test fun landingSkipCheckWordsMatchWeb() {
        val web = File(root, "src/web/src/components/ProjectPanoramaHeader.tsx").readText()
            .substringAfter("export const landingWords = (t: TranslateFn) => ({").substringBefore("\n});")
        val words = strings(ProjectPage) + mapOf(
            "landingSkipCheck" to Projects.projectLandingSkipCheck, "landingSkipCheckConfirm" to Projects.projectLandingSkipCheckConfirm,
            "landingSkipCheckGo" to Projects.projectLandingSkipCheckGo, "landingSkipCheckCancel" to Projects.projectLandingSkipCheckCancel,
            "landingSkipCheckFailed" to Projects.projectLandingSkipCheckFailed, "landingSkipCheckStopping" to Projects.projectLandingSkipCheckStopping,
            "landingSkipCheckSkipped" to Projects.projectLandingSkipCheckSkipped)
        for ((androidKey, webKey) in skipCheckKeys) {
            val copy = words.getValue(androidKey)
            // The reason goes to the server, so it stays English on both; every other word is the same catalog key.
            assertTrue("landingWords.$webKey differs from ProjectPage.$androidKey",
                web.lineSequence().any { it == "  $webKey: '$copy'," || it == "  $webKey: \"$copy\"," || it == "  $webKey: t('$copy')," })
        }
        assertEquals("The owner chose to land this without waiting for the landing check.", ProjectPage.landingSkipCheckReason)
        assertEquals(en.t(Projects.projectLandingSkipCheck), ProjectPage.landingSkipCheck)
    }
    /** The Swift client's product sources (OrbitKit and the OrbitApp views that draw its cards): where a catalog key is drawn as
     * `OrbitL10n.Projects.<name>`. */
    private val swiftSource: String by lazy {
        listOf("src/macos/OrbitKit/Sources", "src/macos/OrbitApp/Sources").flatMap { dir ->
            File(root, dir).walkTopDown().filter { it.isFile && it.extension == "swift" }.toList()
        }.joinToString("\n") { it.readText() }
    }
    /** The catalog keys a lifecycle words file draws — `Projects.x`, `Sessions.x`, `Common.x` — and every one of them is drawn by the
     * web (`t('projects.x')`) or by OrbitKit (`OrbitL10n.Projects.x`) too: a key only Android says is a failure, never a skip. */
    private fun assertKeysShared(vararg files: String) {
        val keys = files.flatMap { file ->
            Regex("""\b(Projects|Sessions|Common)\.([a-z]\w+)""").findAll(androidSource(file)).map { it.groupValues[1] to it.groupValues[2] }.toList()
        }.toSet()
        assertTrue("${files.toList()} draw no catalog keys", keys.size > 5)
        val alone = keys.filter { (ns, name) -> "${ns.lowercase()}.$name" !in androidOnly &&
            !webSource.contains("'${ns.lowercase()}.$name'") && !swiftSource.contains("$ns.$name") }
        assertTrue("${files.toList()} draw keys no other client does: $alone", alone.isEmpty())
    }
    @Test fun startWords() {
        assertKeysShared("StartProjectWords.kt")
        assertEquals("Start this project?", StartProjectCopy.title)
        assertEquals("Plan · 12 tasks in 7 levels", StartProjectCopy.planHead(12, 7))
        assertEquals("Opens a coordinator · starts A, B and C now · confirms these 5 criteria",
            StartProjectCopy.barCaption(true, listOf("A", "B", "C"), 5, "abc"))
        val zhStart = StartProjectWords(zh)
        assertEquals(zh.t(Projects.startProjectTitle), zhStart.title)
        assertNotEquals(StartProjectCopy.title, zhStart.title)
        assertEquals(zh.t(Projects.startPlanHeadLevels, mapOf("count" to 12, "levels" to "7")), zhStart.planHead(12, 7))
    }
    /** The main branch's own words are new on every client at once: MainBranchCopyTest holds them to the web's projectStart.ts,
     * whose words the Swift parity tests hold OrbitKit's to. So are the delivery mode's (R29-12): LandingObservationCopyTest holds
     * them to the same file, since OrbitKit gains them in its own task. */
    /** How it runs' words are the catalog's `startRun…` keys, shared with the start card and the web's projectStart.ts. */
    @Test fun runSettingsWords() {
        val source = androidSource("ProjectPage.kt").substringAfter("object RunSettings {").substringBefore("\nobject ProjectMarkdown")
        val keys = Regex("""Projects\.(\w+)""").findAll(source).map { "projects.${it.groupValues[1]}" }.toSet()
        assertTrue(keys.size > 30)
        val notOnWeb = keys.filter { !webSource.contains("'$it'") }
        assertTrue("RunSettings draws keys the web does not: $notOnWeb", notOnWeb.isEmpty())
        assertEquals("Stops new tasks, wake-ups and merges into main. Running tasks finish.", RunSettings.pauseHint)
        assertEquals("1 task at a time", "1 ${RunSettings.tasksAtATime(1)}")
        assertEquals("This project started integrating 2h ago, so the line it lands on can no longer change. Merge it into main, or give up " +
            "the branch, to start another.", RunSettings.lineLocked("2h ago"))
        assertEquals(zh.t(Projects.startRunPauseHint, mapOf("main" to "trunk")), RunSettings.pauseHint("trunk", zh))
        assertNotEquals(RunSettings.pauseHint("trunk"), RunSettings.pauseHint("trunk", zh))
    }
    /** The share Markdown's landing words: OrbitKit's `ShareMarkdown.landingKeys` names each landing's catalog key, and this client's
     * English is that key's, said of the project's main branch. */
    @Test fun markdownWords() {
        val swift = swift("${kit}ShareMarkdown.swift")
        val keys = mapOf("LANDED" to Projects.projectCopyOnMain, "ON_INTEGRATION_LINE" to Projects.projectCopyOnBranch,
            "UNKNOWN" to Projects.projectCopyNoReceipt)
        assertEquals(keys, ProjectMarkdown.landingKeys)
        assertEquals(keys.keys, ProjectMarkdown.landingWords.keys)
        keys.forEach { (landing, key) ->
            assertTrue("ShareMarkdown.swift no longer says $landing with $key",
                swift.contains("\"$landing\": OrbitL10n.Projects.${key.removePrefix("projects.")},"))
            assertEquals(landing, en.t(key, mapOf("main" to "main")), ProjectMarkdown.landingWords[landing])
            assertEquals(landing, en.t(key, mapOf("main" to "trunk")), ProjectMarkdown.landingWords("trunk")[landing])
            assertEquals(landing, zh.t(key, mapOf("main" to "trunk")), ProjectMarkdown.landingWords("trunk", zh)[landing])
        }
    }
    /** The share Markdown follows the reader's language: every heading, status word and criterion answer is the catalog's, so a
     * zh-Hans reader copies a zh-Hans document (`ShareMarkdown.project`). */
    @Test fun markdownFollowsTheLanguage() {
        val doc = Json.parseToJsonElement("""{"title":"Aurora","status":"OPEN","goal":"Ship it.","_count":{"tasks":2},
            "acceptanceCriteriaItems":[{"ordinal":1,"text":"One.","satisfied":true,"landing":"LANDED"},
            {"ordinal":2,"text":"Two.","satisfied":false}]}""").jsonObject
        val buckets = Json.parseToJsonElement("""{"done":1,"running":1}""").jsonObject
        val tasks = listOf(Json.parseToJsonElement("""{"title":"First","status":"DONE"}""").jsonObject)
        val english = ProjectMarkdown.project(doc, "https://orbit.test/projects/p1", buckets, tasks)
        val chinese = ProjectMarkdown.project(doc, "https://orbit.test/projects/p1", buckets, tasks, zh)
        assertTrue(english, english.contains("**Status:** Open · 2 tasks · 1 done, 1 running"))
        assertTrue(english, english.contains("## Goal") && english.contains("## Acceptance criteria") && english.contains("## Tasks"))
        assertTrue(english, english.contains("1. One. — Met by its work · on main") && english.contains("2. Two. — Not met by its work"))
        assertTrue(english, english.contains("- First — Done"))
        assertNotEquals(english, chinese)
        assertTrue(chinese, chinese.contains(zh.t(Projects.projectCopyStatus, mapOf("status" to
            "${zh.t(io.orbitd.android.core.i18n.generated.Common.statusOpen)} · ${zh.t(Projects.projectTaskCount, mapOf("count" to 2))} · " +
            "${zh.t(Projects.projectCopyDone, mapOf("count" to 1))}${zh.t(Projects.projectListSeparator)}${zh.t(Projects.projectCopyRunning, mapOf("count" to 1))}"))))
        assertTrue(chinese, chinese.contains("## ${zh.t(Projects.projectGoal)}") && chinese.contains("## ${zh.t(Projects.projectTasks)}"))
        assertTrue(chinese, chinese.contains("1. One. — ${zh.t(Projects.projectCopyMet)} · ${zh.t(Projects.projectCopyOnMain, mapOf("main" to "main"))}"))
        assertTrue(chinese, chinese.contains("- First — ${zh.t(io.orbitd.android.core.i18n.generated.Common.statusDone)}"))
    }
    @Test fun crossingsWords() {
        assertKeysShared("ProjectCrossings.kt", "CrossingCards.kt")
        assertEquals(en.t(Projects.crossingsTitle), ProjectCrossings.title)
        assertEquals(zh.t(Projects.crossingsTitle), ProjectCrossingsWords(zh).title)
        assertNotEquals(ProjectCrossings.title, ProjectCrossingsWords(zh).title)
    }
    @Test fun staleRequestWordsMatchWebAndNewestRowWins() {
        for (key in listOf("projects.doneRequestStaleHeading", "projects.doneRequestStaleDetail", "projects.doneRequestStaleLine")) {
            assertTrue(key, webSource.contains("'$key'"))
        }
        fun items(extra: String = "") = Json.parseToJsonElement("""{"latestDoneRequestSuperseded":{"reason":"Task reopened.","supersededAt":"2026-11-10T12:00:00Z"}$extra}""").jsonObject
        assertEquals("Task reopened. ${ProjectDone.staleDetail}", ProjectDone.staleRequest(items()))
        assertEquals(null, ProjectDone.staleRequest(items(",\"doneRequest\":{}")))
        assertEquals(null, ProjectDone.staleRequest(items(",\"latestDoneRequestDecline\":{\"declinedAt\":\"2026-11-10T13:00:00Z\"}")))
        assertEquals(null, ProjectDone.staleRequest(null))
        assertEquals("Task reopened。${zh.t(Projects.doneRequestStaleDetail)}", ProjectDoneWords(zh).staleRequest(items()))
    }
    @Test fun derivedDoneWordsMatchWebLiteralsAndDate() {
        for (key in listOf("projects.doneCardDerivedFrom", "projects.doneCardDerivedReopenHint", "projects.doneCardReopen")) {
            assertTrue(key, webSource.contains("'$key'"))
        }
        assertEquals("From the criteria you confirmed on Oct 2. Not right? Reopen it.",
            ProjectDone.derivedLine("2026-10-02T12:00:00Z", java.time.ZoneOffset.UTC))
        assertEquals(null, ProjectDone.derivedLine(null))
        assertEquals("依据你于 10月2日 确认的验收标准。 不对？可以重新打开。",
            ProjectDoneWords(zh).derivedLine("2026-10-02T12:00:00Z", java.time.ZoneOffset.UTC))
    }
    @Test fun doneCheckWebWords() {
        for (key in listOf("projects.doneCheckNoCriteria", "projects.doneCheckUnmetNoTask", "projects.doneCheckUnmetUnconfirmed",
            "projects.doneCheckUnmetOpenTasks", "projects.doneCheckUnlanded", "projects.doneCheckTasksRunning",
            "projects.doneCheckOwnerItems", "projects.doneCheckLandings", "projects.doneCardFindingsHeading", "projects.doneCardFindingsAccepted")) {
            assertTrue(key, webSource.contains("'$key'"))
        }
        assertEquals("Criterion 3 is not on main", ProjectDone.checkUnlanded("3", "main"))
        assertEquals(zh.t(Projects.doneCheckUnlanded, mapOf("n" to "3", "main" to "main")), ProjectDoneWords(zh).checkUnlanded("3", "main"))
    }
    @Test fun declineWordsMatchWeb() {
        assertTrue(webSource.contains("'projects.doneDeclineHeading'"))
        assertTrue(webSource.contains("'projects.doneDeclineHint'"))
        assertEquals(en.t(Projects.doneDeclineHeading), ProjectDone.declineHeading)
        assertEquals("你表示尚未完成", ProjectDoneWords(zh).declineHeading)
    }
    @Test fun doneWords() = assertKeysShared("ProjectDone.kt", "ProjectDoneFollowUps.kt")
    @Test fun attentionWords() {
        // The two composed chips: the start's and the close's own words after "Needs you · ".
        assertEquals("Needs you · ${StartProjectCopy.readyToStart}", ProjectAttention.readyToStartSays)
        assertEquals("Needs you · ${ProjectDone.readyToClose}", ProjectAttention.readyToCloseSays)
        // The index's lanes and chips say what the web's projectAttention.ts says, by the same keys.
        val source = androidSource("ProjectAttention.kt")
        val keys = Regex("""Projects\.(\w+)""").findAll(source).map { "projects.${it.groupValues[1]}" }.toSet()
        val notOnWeb = keys.filter { !webSource.contains("'$it'") }
        assertTrue("ProjectAttention draws keys the web does not: $notOnWeb", notOnWeb.isEmpty())
        for (lane in ProjectLane.entries) {
            assertTrue("${lane.name} has no title", lane.title.isNotBlank())
            assertNotEquals("${lane.name} reads the same in Simplified Chinese", lane.title, lane.title(zh))
        }
    }
    /** The coordinator chip's words for what it holds: every kind ProjectAttention.swift's `coordinatorLeadCopy` names — a delivery
     * review included (A05-6, iOS 164d91245) — and the chip they make. Work not seen on its line (§10.7) is new on every client at
     * once: LandingObservationCopyTest holds Android's words to the web's, and this test holds them to the Swift's once OrbitKit names
     * the kind too. */
    @Test fun coordinatorChipWords() {
        val block = swift("${kit}ProjectAttention.swift").substringAfter("private static func coordinatorLeadCopy").substringBefore("\n    }\n")
        // Swift names each kind's catalog key; the chip says that key's English here, and its Chinese in Chinese.
        val keys = Regex("""case \.(\w+): return l10n\.t\(OrbitL10n\.Projects\.(\w+)\)""").findAll(block)
            .associate { it.groupValues[1] to "projects.${it.groupValues[2]}" }
        val words = keys.mapValues { (_, key) -> en.t(key) }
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
            assertTrue(case, ProjectAttention.chip(project, now, zh)!!.text.contains(zh.t(keys.getValue(case))))
        }
    }
}
