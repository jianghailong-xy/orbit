package io.orbitd.android.projects

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Holds the Android project page's Agent-First block order, copy, coordinator row, open items,
 * Details links and header ⋯ menu to the web sources (docs/mocks/project-page-agent-first; web
 * commits 08c5f5b889, 5023ec5e99, b8a274686a, 558d004642) — the Android twin of OrbitKit's
 * `ProjectPageParityFixtureTests` and `ProjectPageSectionsCopyParityTests`.
 *
 * The words themselves are the shared catalog's (src/shared/locales): web draws each by `t('<key>')` and Android by the generated
 * constant, so the parity is the key — and the English the page renders, and that a Simplified Chinese reader gets other words.
 *
 * A missing web source is a FAILURE, never a skip.
 */
class ProjectPageParityTest {
    private val root: File = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .firstOrNull { File(it, "src/web/src/pages/ProjectsPage.tsx").isFile }
        ?: error("Repository root holding src/web/src/pages/ProjectsPage.tsx was not found above ${System.getProperty("user.dir")}")

    private fun raw(relative: String): String {
        val file = File(root, relative)
        assertTrue("$relative was not found in repository", file.isFile)
        return file.readText()
    }

    /** Source with string concatenations joined, JSX apostrophes unescaped, and whitespace collapsed. */
    private fun source(relative: String): String = raw(relative)
        .replace(Regex("""['`]\s*\+\s*['`]"""), "")
        .replace("&apos;", "'")
        .replace(Regex("""\s+"""), " ")

    private fun assertSays(web: String, literal: String, file: String) {
        assertTrue("$file no longer says: $literal", web.contains(literal))
    }

    /** The Android project page's sources, where its words are drawn from the catalog. */
    private val androidPage: String by lazy {
        listOf("ProjectPage.kt", "ProjectsScreen.kt", "ProjectSettings.kt", "CoordinatorChange.kt", "ProjectGraph.kt", "ProjectGraphLayout.kt")
            .joinToString("\n") { raw("src/android/app/src/main/kotlin/io/orbitd/android/projects/$it") }
    }

    /** Both sides draw [key] (`projects.projectGoal`) from the catalog: web's [file] by its quoted key, Android by the generated
     * constant (`Projects.projectGoal`). */
    private fun assertKey(web: String, file: String, key: String) {
        assertSays(web, "'$key'", file)
        val (namespace, name) = key.split('.')
        val constant = "${namespace.replaceFirstChar { it.uppercase() }}.$name"
        assertTrue("the Android project page no longer draws $key ($constant)", androidPage.contains(constant))
    }

    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** A Simplified Chinese reader gets the catalog's own words for [key], not the English. */
    private fun assertChinese(english: String, chinese: String, key: String, params: Map<String, Any> = emptyMap()) {
        assertEquals(zh.t(key, params), chinese)
        assertNotEquals("$key reads the same in Simplified Chinese as in English", english, chinese)
    }

    // MARK: - section order

    /** Web's page blocks, top to bottom, and the Android row each maps to. Web draws two blocks
     * Android does not split out as standalone sections: coordinator questions are answered in the
     * coordinator conversation, and the chain strip is part of the task graph's own block. The latest
     * landing is on web alone so far. */
    private val webBlockToRow: Map<String, ProjectPageRow?> = mapOf(
        "goal" to ProjectPageRow.GOAL,
        "overview" to ProjectPageRow.OVERVIEW,
        "coordinator" to ProjectPageRow.COORDINATOR,
        "open-items" to ProjectPageRow.OPEN_ITEMS,
        "promotion" to ProjectPageRow.PROMOTION,
        "latest-landing" to null,
        "coordinator-questions" to null,
        "blockers" to ProjectPageRow.BLOCKERS,
        "crossings" to ProjectPageRow.CROSSINGS,
        "task-graph" to ProjectPageRow.GRAPH,
        "chain-progress" to null,
        "acceptance-criteria" to ProjectPageRow.CRITERIA,
        "run-queue" to ProjectPageRow.RUN_QUEUE,
        "details" to ProjectPageRow.DETAILS,
        "integration-line" to ProjectPageRow.INTEGRATION_LINE,
        "run-settings" to ProjectPageRow.RUN_SETTINGS,
        "instructions" to ProjectPageRow.INSTRUCTIONS,
        "tasks" to ProjectPageRow.TASKS,
    )

    private fun webOrder(): List<ProjectPageRow> {
        val page = raw("src/web/src/pages/ProjectsPage.tsx")
        val marks = mutableListOf<Pair<Int, String>>()
        Regex("""<ProjectPageBlock name="([a-z-]+)">""").findAll(page).forEach { match ->
            marks += match.range.first to match.groupValues[1]
        }
        fun mark(needle: String, key: String) {
            val idx = page.indexOf(needle)
            assertTrue("ProjectsPage.tsx no longer contains $needle", idx >= 0)
            marks += idx to key
        }
        mark("<ProjectPanoramaHeader", "overview")
        mark("<ProjectCoordinatorSection", "coordinator")
        mark("<nav className=\"project-details-nav\"", "details")
        return marks.sortedBy { it.first }.mapNotNull { (_, name) ->
            assertTrue("web added a block '$name' this parity test does not map", webBlockToRow.containsKey(name))
            webBlockToRow[name]
        }
    }

    @Test fun thePageOrderMatchesWebsAgentFirstOrderWithGoalFirstAndGraphBeforeAcceptance() {
        val web = webOrder()
        assertEquals("web's page leads with the goal under its title", ProjectPageRow.GOAL, web.first())
        assertEquals(listOf(ProjectPageRow.HEADER) + web, ProjectPageListLogic.rows)
        val rows = ProjectPageListLogic.rows
        assertEquals(1, rows.indexOf(ProjectPageRow.GOAL))
        assertEquals(2, rows.indexOf(ProjectPageRow.OVERVIEW))
        assertEquals(3, rows.indexOf(ProjectPageRow.COORDINATOR))
        assertEquals(4, rows.indexOf(ProjectPageRow.OPEN_ITEMS))
        assertTrue("task graph must come before acceptance criteria",
            rows.indexOf(ProjectPageRow.GRAPH) < rows.indexOf(ProjectPageRow.CRITERIA))
        val details = rows.indexOf(ProjectPageRow.DETAILS)
        for (decision in listOf(ProjectPageRow.BLOCKERS, ProjectPageRow.CROSSINGS, ProjectPageRow.GRAPH,
            ProjectPageRow.CRITERIA, ProjectPageRow.RUN_QUEUE)) {
            assertTrue("$decision must come before Details", rows.indexOf(decision) < details)
        }
        for (detail in listOf(ProjectPageRow.INTEGRATION_LINE, ProjectPageRow.RUN_SETTINGS,
            ProjectPageRow.INSTRUCTIONS, ProjectPageRow.TASKS)) {
            assertTrue("$detail must come after Details", rows.indexOf(detail) > details)
        }

        // Cross-check the TSX section order directly as well.
        val collapsed = source("src/web/src/pages/ProjectsPage.tsx")
        val markers = listOf(
            "<ProjectGoalCard", "<ProjectPanoramaHeader", "<ProjectCoordinatorSection",
            "<ProjectOpenItems", "<ProjectPromotionSlot", "<ProjectBlockersCard",
            "<ProjectCrossingsCard projectId", "<ProjectTasksGraph", "<ProjectAcceptanceCard",
            "<ProjectReadyToRun", "<nav className=\"project-details-nav\"", "<ProjectIntegrationLine",
            "<ProjectRunSettings", "<Field label={t('projects.projectInstructions')}", "<ProjectTasks projectId",
        )
        val positions = markers.map { marker ->
            val pos = collapsed.indexOf(marker)
            assertTrue("ProjectsPage.tsx lost $marker", pos >= 0)
            pos
        }
        assertEquals(positions.sorted(), positions)

        // And the public share page keeps the same order for its public blocks.
        val blocksSrc = raw("src/web/src/components/ProjectPageBlocks.tsx")
        val publicBlocks = Regex("""\{\s*key:\s*'([a-z-]+)'[^}]*public:\s*true\s*}""").findAll(blocksSrc)
            .map { it.groupValues[1] }.toList()
        assertEquals(listOf("header", "goal", "work-overview", "task-graph", "chain-progress", "acceptance-criteria", "tasks"), publicBlocks)
        val shared = raw("src/web/src/pages/SharedProjectPage.tsx")
        val sharedOrder = listOf(
            "data-project-block=\"header\"",
            "<ProjectPageBlock name=\"goal\">",
            "<ProjectPanoramaCard",
            "<ProjectPageBlock name=\"task-graph\">",
            "<ProjectPageBlock name=\"chain-progress\">",
            "<ProjectPageBlock name=\"acceptance-criteria\">",
            "<ProjectPageBlock name=\"tasks\">",
        ).map { needle ->
            val pos = shared.indexOf(needle)
            assertTrue("SharedProjectPage.tsx lost $needle", pos >= 0)
            pos
        }
        assertEquals(sharedOrder.sorted(), sharedOrder)
    }

    @Test fun projectsScreenWiresEveryBlockInProjectPageListLogicOrder() {
        val screen = raw("src/android/app/src/main/kotlin/io/orbitd/android/projects/ProjectsScreen.kt")
        assertTrue("ProjectsScreen must iterate ProjectPageListLogic.rows", screen.contains("ProjectPageListLogic.rows.forEach"))
        for (row in ProjectPageRow.entries) {
            assertTrue("ProjectsScreen must handle ProjectPageRow.${row.name}", screen.contains("ProjectPageRow.${row.name} ->"))
        }
        for (call in listOf("ProjectPage.goalFoldedLines", "ProjectPage.goalToggle", "ProjectPage.statusLine",
            "ProjectPage.coordinatorRow", "ProjectPage.openItemsBlock", "ProjectPage.detailsLinks",
            "ProjectPage.menuStatusActions", "ProjectPage.menuOffersDelete", "Projects.projectMoreActions")) {
            assertTrue("ProjectsScreen must wire $call", screen.contains(call))
        }
    }

    @Test fun emptyTaskGraphCopyMatchesWebAndWebAlwaysDrawsTheBlock() {
        val graph = source("src/web/src/components/ProjectDependencyGraph.tsx")
        assertSays(graph, "if (!view || !elements || elements.nodes.length === 0) { return <Empty description={t('projects.projectGraphEmpty')} />; }",
            "ProjectDependencyGraph.tsx")
        assertKey(graph, "ProjectDependencyGraph.tsx", "projects.projectGraphEmpty")
        assertEquals("No task dependencies to draw yet", ProjectGraphLayout.empty)
        // Drawn for every project, with no condition on its tasks.
        assertSays(source("src/web/src/pages/ProjectsPage.tsx"),
            "<ProjectPageBlock name=\"task-graph\"> <ProjectTasksGraph projectId={id} /> </ProjectPageBlock>", "ProjectsPage.tsx")
        val tasksGraph = source("src/web/src/components/ProjectTasksGraph.tsx")
        assertSays(tasksGraph, "{t('projects.projectTaskGraph')} </h4>", "ProjectTasksGraph.tsx")
        assertKey(tasksGraph, "ProjectTasksGraph.tsx", "projects.projectTaskGraph")
        assertChinese("No task dependencies to draw yet", zh.t(Projects.projectGraphEmpty), Projects.projectGraphEmpty)
    }

    // MARK: - Goal, Status line, Coordinator row, Open items, Details, Header ⋯ menu

    @Test fun goalCopyAndFoldMatchWeb() {
        val goal = source("src/web/src/components/ProjectGoalCard.tsx")
        assertSays(goal, "{t('projects.projectGoal')} </h5>", "ProjectGoalCard.tsx")
        assertSays(goal, "{expanded ? t('common.showLess') : t('projects.projectShowFullGoal')}", "ProjectGoalCard.tsx")
        assertSays(goal, "{t('projects.projectNoGoal')} </div>", "ProjectGoalCard.tsx")
        for (key in listOf("projects.projectGoal", "projects.projectNoGoal", "projects.projectShowFullGoal", "common.showLess")) {
            assertKey(goal, "ProjectGoalCard.tsx", key)
        }
        assertEquals("Goal", ProjectPage.goalHeading)
        assertEquals("No goal set", ProjectPage.noGoal)
        assertEquals("Show less", ProjectPage.goalToggle(true))
        assertEquals("Show full goal", ProjectPage.goalToggle(false))
        assertChinese(ProjectPage.goalToggle(false), ProjectPage.goalToggle(false, zh), Projects.projectShowFullGoal)
        assertChinese(ProjectPage.goalToggle(true), ProjectPage.goalToggle(true, zh), Common.showLess)
        assertEquals(2, ProjectPage.goalFoldedLines)
        assertSays(source("src/web/src/index.css"), ".project-goal-content.is-folded { max-height: 3.2em; line-height: 1.6em;", "index.css")
    }

    @Test fun statusLineCopyAndBehaviorMatchWeb() {
        val panorama = source("src/web/src/components/ProjectPanoramaHeader.tsx")
        assertSays(panorama, "<span className=\"project-status-total\">{t('projects.projectNoTasksYet')}</span>", "ProjectPanoramaHeader.tsx")
        assertSays(panorama, "<span className=\"project-status-total\">{t('projects.projectTaskCount', { count: shape.taskCount })}</span>", "ProjectPanoramaHeader.tsx")
        assertSays(panorama, "{cells.filter((cell) => cell.value > 0).map((cell) => (", "ProjectPanoramaHeader.tsx")
        assertSays(panorama, "{t('projects.projectTallyCount', { count: String(cell.value), label: cell.label.toLowerCase() })}", "ProjectPanoramaHeader.tsx")
        for (key in listOf("projects.projectNoTasksYet", "projects.projectTaskCount", "projects.projectTallyCount")) {
            assertKey(panorama, "ProjectPanoramaHeader.tsx", key)
        }
        assertSays(panorama, "{cell.key === 'ready' && (notStarted || paused) ? ` · \${cell.footnote}` : null}", "ProjectPanoramaHeader.tsx")

        val cells = listOf(
            OverviewCell("done", "Done", 4, "44% complete", Glyph.CHECK),
            OverviewCell("running", "Running", 2, "task work in progress", Glyph.DISC),
            OverviewCell("blocked", "Waiting", 0, "waiting on dependencies", Glyph.SQUARE),
            OverviewCell("ready", "Ready", 3, ProjectPage.readyUntilStarted, Glyph.TRIANGLE),
        )
        assertEquals(ProjectPage.StatusLine("No tasks yet", emptyList()), ProjectPage.statusLine(cells, 0, started = true, paused = false))
        val unstarted = ProjectPage.statusLine(cells, 9, started = false, paused = false)
        assertEquals("9 tasks", unstarted.total)
        assertEquals(listOf("4 done", "2 running", "3 ready · starts when you start"), unstarted.counts.map { it.text })
        val running = ProjectPage.statusLine(cells, 9, started = true, paused = false)
        assertEquals(listOf("4 done", "2 running", "3 ready"), running.counts.map { it.text })
        assertEquals("1 task", ProjectPage.statusLine(cells, 1, started = true, paused = true).total)
        assertChinese("9 tasks", ProjectPage.statusLine(cells, 9, started = true, paused = false, l10n = zh).total, Projects.projectTaskCount, mapOf("count" to 9))
        assertChinese("No tasks yet", ProjectPage.statusLine(cells, 0, started = true, paused = false, l10n = zh).total, Projects.projectNoTasksYet)
    }

    @Test fun coordinatorRowWordsMatchWeb() {
        val coord = source("src/web/src/components/ProjectCoordinatorCard.tsx")
        assertSays(coord, "if (layout === 'row' && status.state === 'LIVE' && session) {", "ProjectCoordinatorCard.tsx")
        assertSays(coord, "fontSize: 13 }}>{t('projects.projectCoordinator')}</span>", "ProjectCoordinatorCard.tsx")
        assertSays(coord, "{finished || !needsYou ? t('projects.projectOpenCoordinator') : t('projects.projectReviewRequests', { count: pending })}",
            "ProjectCoordinatorCard.tsx")
        assertSays(coord, "label: item(changeCopy(t).button, changeCopy(t).foot),", "ProjectCoordinatorCard.tsx")
        assertSays(coord, "textValue: t('sessions.composerNewCoordinator'),", "ProjectCoordinatorCard.tsx")
        assertSays(coord, "? t('projects.projectSplitReplaceFinished') : t('projects.projectSplitReplaceOpen'),", "ProjectCoordinatorCard.tsx")
        for (key in listOf("projects.projectCoordinator", "projects.projectOpenCoordinator", "projects.projectReviewRequests",
            "sessions.composerNewCoordinator", "projects.projectSplitReplaceFinished", "projects.projectSplitReplaceOpen")) {
            assertKey(coord, "ProjectCoordinatorCard.tsx", key)
        }
        assertEquals("Coordinator", ProjectPage.coordinatorRowLabel)
        assertEquals("Open coordinator", ProjectPage.coordinatorPress(finished = false, waiting = 0))
        assertEquals("Open coordinator", ProjectPage.coordinatorPress(finished = true, waiting = 3))
        assertEquals("Review 1 request", ProjectPage.coordinatorPress(finished = false, waiting = 1))
        assertEquals("Review 3 requests", ProjectPage.coordinatorPress(finished = false, waiting = 3))
        assertEquals("Start a new coordinator", ProjectPage.startNewCoordinator)
        assertChinese(ProjectPage.coordinatorPress(false, 3), ProjectPage.coordinatorPress(false, 3, zh), Projects.projectReviewRequests, mapOf("count" to 3))
        assertChinese(ProjectPage.startNewCoordinatorDetail(true), ProjectPage.startNewCoordinatorDetail(true, zh), Projects.projectSplitReplaceFinished)
        val workspace = source("src/web/src/lib/coordinatorWorkspace.ts")
        assertSays(workspace, "button: t('projects.projectChangeButton'),", "coordinatorWorkspace.ts")
        assertSays(workspace, "foot: t('projects.projectChangeFoot'),", "coordinatorWorkspace.ts")
        assertKey(workspace, "coordinatorWorkspace.ts", "projects.projectChangeButton")
        assertKey(workspace, "coordinatorWorkspace.ts", "projects.projectChangeFoot")
        assertEquals("Change workspace…", CoordinatorChange.button)
        val replace = source("src/web/src/components/ReplaceCoordinatorDialog.tsx")
        for (key in listOf("projects.projectReplaceTitleOpen", "projects.projectReplaceBodyOpen", "projects.projectReplaceConfirmOpen", "projects.projectReplaceCancel")) {
            assertKey(replace, "ReplaceCoordinatorDialog.tsx", key)
        }
        assertEquals("Keep this coordinator", ProjectPage.replaceCoordinatorKeep)
    }

    @Test fun openItemsSayNothingNeedsYouOnlyAfterAGoodReadAndMatchWeb() {
        val progress = source("src/web/src/components/ProjectProgressStatus.tsx")
        for (piece in listOf(
            "if (sayWhenEmpty && items.isError) {",
            "<span>{t('projects.projectNeedsYouUnread')}</span>",
            "onClick={() => items.refetch()}>{t('common.retry')}</Button>",
            "return sayWhenEmpty && items.isSuccess ? (",
            "<span>{t('projects.projectNothingNeedsYou')}</span>",
            "{t('projects.projectNeedYouOldest', { count: String(needsYou.length + signIns.length + (accountWait ? 1 : 0)) })}",
        )) {
            assertSays(progress, piece, "ProjectProgressStatus.tsx")
        }
        for (key in listOf("projects.projectNeedsYouUnread", "common.retry", "projects.projectNothingNeedsYou", "projects.projectNeedYouOldest")) {
            assertKey(progress, "ProjectProgressStatus.tsx", key)
        }
        assertEquals("Couldn't check what needs you.", ProjectPage.openItemsUnreadable)
        assertEquals("Nothing needs you.", ProjectPage.nothingNeedsYou)
        assertChinese(ProjectPage.openItemsHint(2), ProjectPage.openItemsHint(2, zh), Projects.projectNeedYouOldest, mapOf("count" to "2"))
        val page = source("src/web/src/pages/ProjectsPage.tsx")
        assertSays(page, "sayWhenEmpty", "ProjectsPage.tsx")
        assertFalse("owner's own Record as done… is in the ⋯ menu, not an open item row", page.contains("onRecordDone="))
        assertFalse("owner's own Start project… is in the ⋯ menu, not an open item row", page.contains("onStartProject="))

        val doc = buildJsonObject {
            put("status", "OPEN"); put("startedAt", "2026-12-17T00:00:00Z")
            put("derivedDone", Json.parseToJsonElement("""{"counts":{"criteria":1,"met":0,"landed":0,"onMain":0},"criteria":[]}"""))
        }
        val empty = Json.parseToJsonElement("""{"needsYou":[],"withCoordinator":[]}""").jsonObject
        // Before first read: claim nothing.
        assertNull(ProjectPage.openItemsBlock(doc, items = null, readFailed = false))
        // After a failed read (even if an older read was in hand): unreadable with retry.
        assertEquals(ProjectPage.OpenItemsBlock.Unreadable, ProjectPage.openItemsBlock(doc, items = null, readFailed = true))
        assertEquals(ProjectPage.OpenItemsBlock.Unreadable, ProjectPage.openItemsBlock(doc, items = empty, readFailed = true))
        // Only after a good empty read: "Nothing needs you."
        assertEquals(ProjectPage.OpenItemsBlock.NothingNeedsYou, ProjectPage.openItemsBlock(doc, items = empty, readFailed = false))
        assertNull(ProjectPage.openItemsSection(doc, empty))

        // With two owner items (and one coordinator item ignored):
        val two = Json.parseToJsonElement("""{"needsYou":[
            {"itemId":"q","kind":"COORDINATOR_QUESTION","title":"Q","assignee":"OWNER","waitingSince":"2026-12-17T00:00:00Z"},
            {"itemId":"f","kind":"TASK_FAILED","title":"F","assignee":"OWNER","waitingSince":"2026-12-17T00:00:00Z"}
        ],"withCoordinator":[
            {"itemId":"c","kind":"TASK_FAILED","title":"C","assignee":"COORDINATOR","waitingSince":"2026-12-17T00:00:00Z"}
        ]}""").jsonObject
        val block = ProjectPage.openItemsBlock(doc, two, readFailed = false) as? ProjectPage.OpenItemsBlock.Items
        assertNotNull(block)
        assertEquals("2 need you · oldest first", block!!.section.hint)
        assertEquals(listOf("q", "f"), block.section.needsYou.map { it["itemId"]?.toString()?.trim('"') })
        assertNull(block.section.start)
        assertNull(block.section.done)
    }

    @Test fun detailsLinksAndHeaderMenuCopyMatchWeb() {
        val page = source("src/web/src/pages/ProjectsPage.tsx")
        val share = source("src/web/src/components/ProjectShareControls.tsx")

        // Details section links
        assertSays(page, "<span className=\"project-details-title\">{t('projects.projectDetails')}</span>", "ProjectsPage.tsx")
        assertSays(page, "<a href=\"#project-tasks\">{t('projects.projectTasks')}</a>", "ProjectsPage.tsx")
        assertSays(page, "{started !== false ? <a href=\"#project-how-it-runs\">{t('projects.projectHowItRuns')}</a> : null}", "ProjectsPage.tsx")
        assertSays(page, "<a href=\"#project-instructions\">{t('projects.projectInstructions')}</a>", "ProjectsPage.tsx")
        for (key in listOf("projects.projectDetails", "projects.projectTasks", "projects.projectHowItRuns", "projects.projectInstructions")) {
            assertKey(page, "ProjectsPage.tsx", key)
        }
        assertEquals(listOf("Tasks", "How it runs", "Instructions"), ProjectPage.DetailsLink.entries.map { it.label })
        assertEquals(ProjectPage.DetailsLink.entries.map { it.label(zh) }, listOf(Projects.projectTasks, Projects.projectHowItRuns, Projects.projectInstructions).map { zh.t(it) })
        assertChinese(ProjectPage.DetailsLink.TASKS.label, ProjectPage.DetailsLink.TASKS.label(zh), Projects.projectTasks)
        assertSays(page, "{started !== false ? ( <ProjectPageBlock name=\"run-settings\">", "ProjectsPage.tsx")
        assertEquals(listOf(ProjectPage.DetailsLink.TASKS, ProjectPage.DetailsLink.HOW_IT_RUNS, ProjectPage.DetailsLink.INSTRUCTIONS), ProjectPage.detailsLinks(true))
        assertEquals(listOf(ProjectPage.DetailsLink.TASKS, ProjectPage.DetailsLink.HOW_IT_RUNS, ProjectPage.DetailsLink.INSTRUCTIONS), ProjectPage.detailsLinks(null))
        assertEquals(listOf(ProjectPage.DetailsLink.TASKS, ProjectPage.DetailsLink.INSTRUCTIONS), ProjectPage.detailsLinks(false))
        assertFalse(RunSettings.shown(false))
        assertTrue(RunSettings.shown(true))
        assertTrue(RunSettings.shown(null))

        // Header ⋯ menu
        assertSays(share, "aria-label={t('projects.projectMoreActions')}", "ProjectShareControls.tsx")
        assertKey(share, "ProjectShareControls.tsx", "projects.projectMoreActions")
        assertSays(page, "if (started === false) items.push({ key: 'start', label: t('projects.projectMenuStart'),", "ProjectsPage.tsx")
        assertSays(page, "entry: 'projects.projectPressDoneEntry',", "ProjectsPage.tsx")
        assertSays(page, "entry: 'projects.projectPressCancelEntry',", "ProjectsPage.tsx")
        assertSays(page, "entry: 'projects.projectPressReopenEntry',", "ProjectsPage.tsx")
        assertSays(page, "label: t(STATUS_PRESS.DONE.entry),", "ProjectsPage.tsx")
        assertSays(page, "label: t(STATUS_PRESS.CANCELLED.entry),", "ProjectsPage.tsx")
        assertSays(page, "label: t(STATUS_PRESS.OPEN.entry),", "ProjectsPage.tsx")
        assertSays(page, "if (project._count.tasks === 0) {", "ProjectsPage.tsx")
        assertSays(page, "items.push({ key: 'delete', label: t('projects.projectMenuDelete'), danger: true,", "ProjectsPage.tsx")
        for (key in listOf("projects.projectMenuStart", "projects.projectPressDoneEntry", "projects.projectPressCancelEntry",
            "projects.projectPressReopenEntry", "projects.projectMenuDelete")) {
            assertKey(page, "ProjectsPage.tsx", key)
        }
        assertEquals(listOf("Start project…", "Record as done…", "Record as cancelled…", "Reopen project…", "Delete project…"),
            ProjectPage.MenuAction.entries.map { it.label })
        assertEquals("More project actions", ProjectPage.MenuAction.moreLabel)
        assertChinese(ProjectPage.MenuAction.DONE.label, ProjectPage.MenuAction.DONE.label(zh), Projects.projectPressDoneEntry)
        assertEquals(listOf(ProjectPage.MenuAction.START, ProjectPage.MenuAction.DONE, ProjectPage.MenuAction.CANCELLED),
            ProjectPage.menuStatusActions("OPEN", started = false))
        assertEquals(listOf(ProjectPage.MenuAction.DONE, ProjectPage.MenuAction.CANCELLED),
            ProjectPage.menuStatusActions("OPEN", started = true))
        assertEquals(listOf(ProjectPage.MenuAction.DONE, ProjectPage.MenuAction.CANCELLED),
            ProjectPage.menuStatusActions("OPEN", started = null))
        assertEquals(listOf(ProjectPage.MenuAction.REOPEN), ProjectPage.menuStatusActions("DONE", started = true))
        assertEquals(listOf(ProjectPage.MenuAction.REOPEN), ProjectPage.menuStatusActions("CANCELLED", started = false))
        assertTrue(ProjectPage.menuOffersDelete(0))
        assertFalse(ProjectPage.menuOffersDelete(1))

        // Delete dialog
        assertSays(page, "title={t('projects.projectDeleteTitle', { title: p.title })}", "ProjectsPage.tsx")
        assertEquals("Delete “Session move”?", ProjectPage.deleteTitle("Session move"))
        assertSays(page, "description={t('projects.projectDeleteBody')}", "ProjectsPage.tsx")
        assertSays(page, "confirmText={t('common.delete')}", "ProjectsPage.tsx")
        for (key in listOf("projects.projectDeleteTitle", "projects.projectDeleteBody", "common.delete")) assertKey(page, "ProjectsPage.tsx", key)
        assertEquals("This deletes the project and everything filed under it. This action cannot be undone.", ProjectPage.deleteMessage)
        assertEquals("Delete", ProjectPage.deleteConfirm)
        assertChinese(ProjectPage.deleteTitle("Session move"), ProjectPage.deleteTitle("Session move", zh), Projects.projectDeleteTitle,
            mapOf("title" to "Session move"))
    }
}
