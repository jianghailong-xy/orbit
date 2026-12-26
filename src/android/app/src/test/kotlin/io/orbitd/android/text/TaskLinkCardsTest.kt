package io.orbitd.android.text

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.FakeReaderServer
import io.orbitd.android.translation.InterleavedReply
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant

/** A reply's task references as the web draws them since 8c4f85f572 (docs/mocks/task-link-card/board.png, B). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class TaskLinkCardsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val a = "01a0cca7-8609-70ed-a0e2-d4b55b832b61"
    private val b = "01a0cca7-8609-70ed-a0e2-d4b55b832b62"
    private val c = "01a0cca7-8609-70ed-a0e2-d4b55b832b63"
    private fun ref(id: String, name: String = "Task") = "[$name](orbit-task:${ObjectId.toPublic(id)})"

    private fun blocks(markdown: String) = TaskLinkPlacement.blocks(markdownParser.parse(markdown).children(), markdown)
    private fun shape(markdown: String) = blocks(markdown).map { run ->
        when (run) {
            is TaskLinkPlacement.Run.Item -> "md"
            is TaskLinkPlacement.Run.Card -> "card:${run.ref.id}"
            is TaskLinkPlacement.Run.Group -> "list:" + run.refs.joinToString(",") { it.id }
        }
    }

    @Test fun aLoneReferenceIsACardAndAnyOtherReferenceStaysALink() {
        assertEquals(listOf("md", "card:$a", "md"), shape("Here it is:\n\n  ${ref(a)}  \n\nDone."))
        assertEquals(listOf("md"), shape("See ${ref(a)} for the fix."))
        assertEquals(listOf("md"), shape("- ${ref(a)}\n- ${ref(b)}"))
        assertEquals(listOf("md"), shape("| t |\n|---|\n| ${ref(a)} |"))
        // Another kind, a title, an autolink and an id that is no id stay links.
        assertEquals(listOf("md"), shape("[s](orbit-session:${ObjectId.toPublic(a)})"))
        assertEquals(listOf("md"), shape("[t](orbit-task:${ObjectId.toPublic(a)} \"title\")"))
        assertEquals(listOf("md"), shape("<orbit-task:${ObjectId.toPublic(a)}>"))
        assertEquals(listOf("md"), shape("[t](orbit-task:not-an-id!)"))
        // Either spelling of the id is the canonical UUID.
        assertEquals(TaskLinkRef(a, "orbit-task:$a"), TaskLinkPlacement.loneTask("[x](orbit-task:${a.uppercase()})")?.copy(reference = "orbit-task:$a"))
        assertEquals(a, TaskLinkPlacement.loneTask(ref(a))?.id)
    }

    @Test fun adjacentReferencesAreOneListAndOneAloneIsACard() {
        assertEquals(listOf("md", "list:$a,$b,$c"), shape("Watching:\n\n${ref(a)}\n\n${ref(b)}\n\n\n${ref(c)}"))
        assertEquals(listOf("card:$a", "md", "card:$b"), shape("${ref(a)}\n\nbetween\n\n${ref(b)}"))
        assertEquals(listOf("list:$a,$b", "md", "card:$c"), shape("${ref(a)}\n\n${ref(b)}\n\n# Next\n\n${ref(c)}"))
    }

    @Test fun bilingualPairsGroupLikeTheWeb() {
        fun pair(kind: Translation.BlockKind, text: String) = Translation.BilingualPair(kind, 0, if (kind == Translation.BlockKind.ITEM) "-" else null, text, "orig")
        val runs = TaskLinkPlacement.interleaved(listOf(pair(Translation.BlockKind.PARAGRAPH, "Intro"),
            pair(Translation.BlockKind.ITEM, ref(a)), pair(Translation.BlockKind.ITEM, ref(b)), pair(Translation.BlockKind.PARAGRAPH, "Then"),
            pair(Translation.BlockKind.ITEM, ref(c)), pair(Translation.BlockKind.QUOTE, ref(a)), pair(Translation.BlockKind.ITEM, "See ${ref(a)}")))
        assertEquals(listOf("Item", "Group", "Item", "Card", "Item", "Item"), runs.map { it::class.simpleName })
        assertEquals(listOf(a, b), (runs[1] as TaskLinkPlacement.Run.Group).refs.map { it.id })
        assertEquals(c, (runs[3] as TaskLinkPlacement.Run.Card).ref.id)
    }

    private fun task(project: String? = "orbit", assignee: String? = "orbit-ws01", runs: Int = 1, lastRun: TaskLinkPreview.LastRun? =
        TaskLinkPreview.LastRun("SUCCEEDED", 191, "2026-11-29T08:00:00Z"), status: String = "DONE", running: Boolean = false, queued: Boolean = false) =
        TaskLinkPreview("Server: config", status, running, queued, project, assignee, runs, lastRun, "2026-11-28T00:00:00Z")

    @Test fun theCopyIsTheWebs() {
        assertEquals("never run", TaskLinkCopy.runs(0)); assertEquals("1 run", TaskLinkCopy.runs(1)); assertEquals("1,200 runs", TaskLinkCopy.runs(1200))
        assertEquals("1 turn", TaskLinkCopy.turns(1)); assertEquals("93 turns", TaskLinkCopy.turns(93))
        assertEquals("last Finished, 93 turns", TaskLinkCopy.lastRun("Finished", 93)); assertEquals("last Failed", TaskLinkCopy.lastRun("Failed", 0))
        assertEquals("1 task", TaskLinkCopy.taskCount(1)); assertEquals("4 tasks", TaskLinkCopy.taskCount(4))
        assertEquals("orbit-ws01 · 1 run · 191 turns", TaskLinkCopy.facts(task()))
        assertEquals("Unassigned · never run", TaskLinkCopy.facts(task(assignee = null, runs = 0, lastRun = null)))
        assertEquals("orbit-ws01 · run 1", TaskLinkCopy.facts(task(status = "IN_PROGRESS", running = true, runs = 1, lastRun = TaskLinkPreview.LastRun("RUNNING", 0, null))))
        assertEquals("orbit-ws01 · run 2 · 4 turns", TaskLinkCopy.facts(task(status = "IN_PROGRESS", running = true, runs = 2, lastRun = TaskLinkPreview.LastRun("RUNNING", 4, null))))
        assertEquals("orbit-ws01 · 1 run · merge check red", TaskLinkCopy.facts(task(status = "FAILED", runs = 1, lastRun = TaskLinkPreview.LastRun("FAILED", 0, null, "merge check red"))))
        assertEquals("orbit-ws01 · 1 run", TaskLinkCopy.facts(task(status = "FAILED", runs = 1, lastRun = TaskLinkPreview.LastRun("FAILED", 0, null))))
        assertEquals("orbit-ws01 · 2 runs · last Failed", TaskLinkCopy.facts(task(status = "OPEN", runs = 2, lastRun = TaskLinkPreview.LastRun("FAILED", 0, null))))
        val now = Instant.parse("2026-11-29T12:00:00Z")
        assertEquals("4h ago", TaskLinkCopy.time(task(), now))
        assertEquals("1d ago", TaskLinkCopy.time(task(lastRun = null), now))
        assertEquals("orbit · orbit-ws01 · 1 run · 191 turns · 4h ago", TaskLinkCopy.cardLine(task(), "4h ago"))
        assertEquals("Unassigned · never run", TaskLinkCopy.cardLine(task(project = null, assignee = null, runs = 0, lastRun = null), null))
        assertEquals("orbit-ws01 · 1 run · 191 turns", TaskLinkCopy.rowLine(task(), "orbit"))
        assertEquals("orbit · orbit-ws01 · 1 run · 191 turns", TaskLinkCopy.rowLine(task(), null))
        assertEquals(listOf("Running", "Queued", "Done", "In progress", "Open", "Failed", "Cancelled"), listOf(task(running = true),
            task(queued = true), task(), task(status = "IN_PROGRESS"), task(status = "OPEN"), task(status = "FAILED"), task(status = "CANCELLED"))
            .map { TaskLinkCopy.state(it).word })
        assertEquals(TaskLinkCopy.Tone.LIVE, TaskLinkCopy.state(task(status = "IN_PROGRESS")).tone)
        assertEquals(TaskLinkCopy.Glyph.CROSSED, TaskLinkCopy.state(task(status = "FAILED")).glyph)
    }

    @Test fun theHeaderNamesTheProjectOnlyWhenEveryRowSharesIt() {
        assertEquals("orbit", TaskLinkCopy.sharedProject(listOf(task(), task())))
        assertNull(TaskLinkCopy.sharedProject(listOf(task(), task(project = "other"))))
        assertNull(TaskLinkCopy.sharedProject(listOf(task(project = null), task(project = null))))
        assertNull("a row still loading or unavailable", TaskLinkCopy.sharedProject(listOf(task(), null)))
    }

    private fun preview(id: String, title: String, project: String = "orbit", status: String = "DONE", runnable: Boolean? = null) = """{"kind":"task","id":"$id","state":"ok","task":{"title":"$title",
        "status":"$status","running":false,"queued":false,"project":{"id":"p","title":"$project"},"assignee":{"id":"w","name":"orbit-ws01"},
        "runs":1,"lastRun":{"status":"FINISHED","runState":"SUCCEEDED","numTurns":191,"endedAt":"2026-11-29T08:00:00Z"},"updatedAt":"2026-11-29T08:00:00Z"${runnable?.let { ",\"runnable\":$it" } ?: ""}}}"""

    @Test fun aConversationViewReadsItsTaskReferencesInOneRequest() {
        val server = FakeReaderServer().apply {
            respond = { api ->
                if (api.path == listOf("link-previews")) ApiResponse(200, """{"previews":[${preview(a, "First task")},${preview(b, "Second task")},
                    {"kind":"task","id":"$c","state":"unavailable"}]}""".encodeToByteArray())
                else ApiResponse(404, "{}".encodeToByteArray())
            }
        }
        val handle = runBlocking { server.signIn() }
        val cards = TaskLinkCards.of(server.auth, handle)
        val opened = mutableListOf<String>()
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalTaskLinkCards provides cards) {
                TaskLinkCardsReads(cards, 0L)
                Column {
                    // Two replies of one conversation: a list of two, a lone card, and a reference in a sentence that stays a link.
                    MarkdownText("Watching these:\n\n${ref(a)}\n\n${ref(b)}", open = opened::add)
                    MarkdownText("And this one, see also ${ref(a, "inline")}:\n\n${ref(c)}", open = opened::add)
                }
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Second task").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val reads = server.calls.filter { it.path == listOf("link-previews") }
        assertEquals("one request for the whole view", 1, reads.size)
        assertEquals(HttpMethod.POST, reads[0].method)
        val refs = Json.parseToJsonElement(reads[0].body!!.decodeToString()).jsonObject["refs"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf(a, b, c), refs.map { it["id"]!!.jsonPrimitive.content }.sorted())
        assertTrue(refs.all { it["kind"]!!.jsonPrimitive.content == "task" })

        compose.onNodeWithText("2 tasks").assertExists()
        compose.onNodeWithText("orbit", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithText("orbit-ws01 · 1 run · 191 turns", useUnmergedTree = true).assertCountEquals(2)
        compose.onNodeWithText("Not available", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Deleted, or not in this account.", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("inline", substring = true).assertExists()
        compose.onNodeWithText("First task").performClick()
        assertEquals(listOf("orbit-task:${ObjectId.toPublic(a)}"), opened)
    }

    @Test fun aTaskOffersRunWhereTheServerWouldStartIt() {
        fun t(status: String, runnable: Boolean, running: Boolean = false) =
            task(status = status, running = running).copy(runnable = runnable)
        assertTrue(TaskLinkCopy.startable(t("OPEN", true)))
        assertEquals("Run", TaskLinkCopy.runLabel(t("OPEN", true)))
        assertTrue(TaskLinkCopy.startable(t("FAILED", true)))
        assertEquals("Retry", TaskLinkCopy.runLabel(t("FAILED", true)))
        assertFalse(TaskLinkCopy.startable(t("OPEN", false)))
        assertFalse(TaskLinkCopy.startable(t("OPEN", true, running = true)))
        assertFalse(TaskLinkCopy.startable(t("DONE", true)))
        // The wire: `runnable` read when the server sends it, false from one that does not.
        val withIt = TaskLinkPreview.of(Json.parseToJsonElement(preview(a, "x", runnable = true)).jsonObject)!!
        assertTrue(withIt.runnable)
        assertFalse(TaskLinkPreview.of(Json.parseToJsonElement(preview(a, "x")).jsonObject)!!.runnable)
    }

    @Test fun aRunPressStartsTheTaskAndReadsItsCardAgain() {
        val server = FakeReaderServer().apply {
            respond = { api ->
                when (api.path) {
                    listOf("link-previews") -> ApiResponse(200, """{"previews":[${preview(a, "First task", status = "OPEN", runnable = true)}]}""".encodeToByteArray())
                    else -> ApiResponse(200, "{}".encodeToByteArray())
                }
            }
        }
        val handle = runBlocking { server.signIn() }
        val cards = TaskLinkCards.of(server.auth, handle)
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalTaskLinkCards provides cards) {
                TaskLinkCardsReads(cards, 0L)
                MarkdownText("Next:\n\n${ref(a)}")
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("First task").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("task-link-run", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Run", useUnmergedTree = true).performClick()
        compose.waitUntil(10_000) { server.calls.count { it.path == listOf("link-previews") } >= 2 }
        val runs = server.calls.filter { it.path.lastOrNull() == "execute" }
        assertEquals(1, runs.size)
        assertEquals(listOf("tasks", a, "execute"), runs[0].path)
        assertEquals(HttpMethod.POST, runs[0].method)
        assertNotNull(Json.parseToJsonElement(runs[0].body!!.decodeToString()).jsonObject["triggerId"])
    }

    @Test fun showBothLanguagesDrawsAdjacentReferencesOnceAsAList() {
        val server = FakeReaderServer().apply {
            respond = { api -> ApiResponse(200, """{"previews":[${preview(a, "First task")},${preview(b, "Second task")},${preview(c, "Third task", "web")}]}""".encodeToByteArray()) }
        }
        val handle = runBlocking { server.signIn() }
        val cards = TaskLinkCards.of(server.auth, handle)
        fun item(id: String) = Translation.BilingualPair(Translation.BlockKind.ITEM, 0, "-", ref(id), "original of $id")
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalTaskLinkCards provides cards) {
                TaskLinkCardsReads(cards, 0L)
                InterleavedReply(listOf(item(a), item(b), Translation.BilingualPair(Translation.BlockKind.PARAGRAPH, 0, null, "Fixed here:", "orig"),
                    item(c)), {})
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Third task").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("task-link-list").assertExists()
        compose.onAllNodesWithTag("task-link-card").assertCountEquals(1)
        compose.onNodeWithText("original of $a").assertDoesNotExist()
        compose.onNodeWithText("original of $c").assertExists()
        compose.onNodeWithText("• ").assertDoesNotExist()
        assertEquals(1, server.calls.count { it.path == listOf("link-previews") })
    }

    /** A task a "Create task" row above already draws (docs/mocks/task-create-card, A) stays a link in the reply; another task is
     *  still a card. The created set is read off the create's receipt link. */
    @Test fun aCreatedTaskIsNotDrawnTwice() {
        val shown = TaskLinkPlacement.created(listOf("orbit-task:${ObjectId.toPublic(a)}", "orbit-session:s1")).map { it.id }.toSet()
        assertEquals(setOf(a), shown)
        val markdown = "${ref(a)}\n\n${ref(b)}"
        val runs = TaskLinkPlacement.blocks(markdownParser.parse(markdown).children(), markdown, shown)
        assertTrue(runs[0] is TaskLinkPlacement.Run.Item)
        assertEquals(b, (runs[1] as TaskLinkPlacement.Run.Card).ref.id)
        assertNull(TaskLinkPlacement.loneTask(ref(a), shown))
        assertEquals(b, TaskLinkPlacement.loneTask(ref(b), shown)?.id)
    }

    private val p = "01a0cca7-8609-70ed-a0e2-d4b55b832b70"
    private fun projectRef(id: String, name: String = "Project") = "[$name](orbit-project:${ObjectId.toPublic(id)})"

    /** A project on a line of its own is its card (iOS's `projectCard`), never folded into a run of tasks; one a "Create project"
     *  row already draws stays a link. */
    @Test fun aLoneProjectReferenceIsItsOwnCard() {
        assertEquals(listOf("card:$p"), shape(projectRef(p)))
        assertEquals(listOf("card:$a", "card:$p", "card:$b"), shape("${ref(a)}\n\n${projectRef(p)}\n\n${ref(b)}"))
        assertEquals(listOf("md"), shape("See ${projectRef(p)} for the plan."))
        assertEquals("project", TaskLinkPlacement.loneProject(projectRef(p))?.kind)
        assertNull(TaskLinkPlacement.loneProject(projectRef(p), setOf(p)))
        assertEquals(listOf(a, p), TaskLinkPlacement.created(listOf("orbit-task:${ObjectId.toPublic(a)}", "orbit-project:${ObjectId.toPublic(p)}",
            "orbit-session:${ObjectId.toPublic(b)}")).map { it.id })
    }

    @Test fun theProjectCopyIsOrbitKits() {
        fun project(done: Int, running: Int, ready: Int, failed: Int, total: Int) =
            ProjectLinkPreview("Ship it", total, done, running, ready, 0, 0, failed, null, null)
        assertEquals("Done 7 / 8 · Open 1", TaskLinkCopy.progressLine(project(7, 0, 1, 0, 8)))
        assertEquals("Done 3 / 10 · Open 6 · Running 2 · Failed 1", TaskLinkCopy.progressLine(project(3, 2, 4, 1, 10)))
        assertEquals("1 task is ready, but nothing is running.", TaskLinkCopy.stalled(1))
        assertEquals("1,200 tasks are ready, but nothing is running.", TaskLinkCopy.stalled(1200))
        assertTrue(project(0, 0, 2, 0, 2).stalled)
        assertFalse(project(0, 1, 2, 0, 3).stalled)
    }

    @Test fun aProjectCardIsReadAsAProjectAndDrawnWithItsLanes() {
        val server = FakeReaderServer().apply {
            respond = { api ->
                if (api.path == listOf("link-previews")) ApiResponse(200, """{"previews":[{"kind":"project","id":"$p","state":"ok","project":{
                    "title":"Wiki second reader","status":"ACTIVE","total":5,"buckets":{"running":0,"ready":2,"blocked":0,"awaitingVerification":0,
                    "done":2,"failed":1,"cancelled":0},"coordinatorSessionId":"s","coordinator":{"id":"s","title":"c","runState":"RUNNING",
                    "updatedAt":"2026-11-29T08:00:00Z"}}}]}""".encodeToByteArray())
                else ApiResponse(404, "{}".encodeToByteArray())
            }
        }
        val handle = runBlocking { server.signIn() }
        val cards = TaskLinkCards.of(server.auth, handle)
        val opened = mutableListOf<String>()
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalTaskLinkCards provides cards) {
                TaskLinkCardsReads(cards, 0L)
                MarkdownText("Filed under:\n\n${projectRef(p)}", open = opened::add)
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Wiki second reader").fetchSemanticsNodes().isNotEmpty() }
        val refs = Json.parseToJsonElement(server.calls.first { it.path == listOf("link-previews") }.body!!.decodeToString())
            .jsonObject["refs"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf("project"), refs.map { it["kind"]!!.jsonPrimitive.content })
        compose.onNodeWithText("Project").assertExists()
        compose.onNodeWithText("Done 2 / 5 · Open 2 · Failed 1").assertExists()
        compose.onNodeWithText("2 tasks are ready, but nothing is running.").assertExists()
        compose.onNodeWithText("Coordinator · Running").assertExists()
        compose.onNodeWithTag("project-link-card").performClick()
        assertEquals(listOf("orbit-project:${ObjectId.toPublic(p)}"), opened)
    }

    @Test fun unifiedCreateCardDrawsTaskAndProjectOnceWithoutDuplicatingTitle() {
        val server = FakeReaderServer().apply {
            respond = { api ->
                if (api.path == listOf("link-previews")) ApiResponse(200, """{"previews":[
                    {"kind":"task","id":"$a","state":"ok","task":{"title":"Fix login redirect","status":"IN_PROGRESS","running":true,"queued":false,
                        "assignee":{"id":"w","name":"orbit-ws01"},"runs":1,"lastRun":{"status":"RUNNING","runState":"RUNNING","numTurns":0,"endedAt":null},
                        "updatedAt":null}},
                    {"kind":"project","id":"$p","state":"ok","project":{"title":"Windows ACP parity","status":"OPEN","total":5,
                        "buckets":{"running":1,"ready":2,"blocked":0,"awaitingVerification":0,"done":2,"failed":0,"cancelled":0},
                        "coordinatorSessionId":"s","coordinator":{"id":"s","title":"c","runState":"RUNNING","updatedAt":null}}}
                ]}""".encodeToByteArray())
                else ApiResponse(404, "{}".encodeToByteArray())
            }
        }
        val handle = runBlocking { server.signIn() }
        val cards = TaskLinkCards.of(server.auth, handle)
        val opened = mutableListOf<String>()
        val taskRef = TaskLinkRef(a, "orbit-task:${ObjectId.toPublic(a)}")
        val projRef = TaskLinkRef(p, "orbit-project:${ObjectId.toPublic(p)}")
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalTaskLinkCards provides cards) {
                TaskLinkCardsReads(cards, 0L)
                Column {
                    UnifiedCreateToolCard(
                        label = "Create task",
                        iconRes = io.orbitd.android.R.drawable.ic_square_check,
                        toneColor = MaterialTheme.colorScheme.primary,
                        fallbackTitle = "Fix login redirect",
                        batchSummary = null,
                        refs = listOf(taskRef),
                        hasDetail = true,
                        expanded = false,
                        onToggle = {},
                        open = opened::add,
                    )
                    UnifiedCreateToolCard(
                        label = "Create project",
                        iconRes = io.orbitd.android.R.drawable.ic_project,
                        toneColor = MaterialTheme.colorScheme.primary,
                        fallbackTitle = "Windows ACP parity",
                        batchSummary = null,
                        refs = listOf(projRef),
                        hasDetail = true,
                        expanded = false,
                        onToggle = {},
                        open = opened::add,
                    )
                }
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("orbit-ws01 · run 1", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("Fix login redirect", useUnmergedTree = true).assertCountEquals(1)
        compose.onAllNodesWithText("Windows ACP parity", useUnmergedTree = true).assertCountEquals(1)
        compose.onNodeWithText("Done 2 / 5 · Open 3 · Running 1", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Fix login redirect").performClick()
        assertEquals(listOf("orbit-task:${ObjectId.toPublic(a)}"), opened)
    }

    /** Every word in Simplified Chinese is the catalog's, and a run's own words stay as it said them. */
    @Test fun theCardsWordsAreTranslated() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        fun both(words: (OrbitL10n) -> String) = assertNotEquals(words(OrbitL10n(UiLanguage.EN)), words(zh))
        both { TaskLinkCopy.runs(0, it) }; both { TaskLinkCopy.runs(2, it) }; both { TaskLinkCopy.turns(3, it) }
        both { TaskLinkCopy.taskCount(4, it) }; both { TaskLinkCopy.stalled(2, it) }
        both { TaskLinkCopy.progressLine(ProjectLinkPreview("Ship it", 10, 3, 2, 4, 0, 0, 1, null, null), it) }
        both { TaskLinkCopy.coordinatorLine("Running", it) }
        listOf("OPEN", "IN_PROGRESS", "DONE", "FAILED", "CANCELLED").forEach { status -> both { TaskLinkCopy.state(task(status = status), it).word } }
        val red = TaskLinkCopy.facts(task(status = "FAILED", runs = 1, lastRun = TaskLinkPreview.LastRun("FAILED", 0, null, "merge check red")), zh)
        assertTrue(red, red.endsWith("merge check red"))
        assertTrue(TaskLinkCopy.coordinatorLine("SOMETHING_NEW", zh).endsWith("SOMETHING_NEW"))
    }

    /** A refused Run says why: the server's own words where it gave some, the sentence around them in the reader's language. */
    @Test fun aRefusedRunIsSaidInTheReadersLanguage() = runBlocking {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val a = TaskLinkRef("0192f8a0-0000-7000-8000-000000000001", "orbit-task:a")
        val refused = TaskLinkCards(fetch = { JsonArray(emptyList()) }, execute = { error("runner offline") })
        assertEquals("Couldn't start the task — runner offline.", refused.run(a))
        val said = refused.run(a, zh)!!
        assertTrue(said, "runner offline" in said && "start" !in said)
        val silent = TaskLinkCards(fetch = { JsonArray(emptyList()) }, execute = { throw IllegalStateException() })
        assertEquals("Couldn't start the task — the server refused it.", silent.run(a))
        assertNotEquals(silent.run(a), silent.run(a, zh))
    }

    /** The cards are drawn in Simplified Chinese when that is the interface's language. */
    @Test fun theCardsAreDrawnInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val ref = TaskLinkRef("0192f8a0-0000-7000-8000-000000000001", "orbit-task:0192f8a0-0000-7000-8000-000000000001")
        val project = TaskLinkRef("0192f8a0-0000-7000-8000-000000000002", "orbit-project:0192f8a0-0000-7000-8000-000000000002")
        val cards = TaskLinkCards(fetch = { keys -> buildJsonArray { keys.forEach { key -> addJsonObject {
            put("kind", key.substringBefore(':')); put("id", key.substringAfter(':')); put("state", "unavailable") } } } })
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalTaskLinkCards provides cards, LocalOrbitL10n provides zh) {
                TaskLinkCardsReads(cards, 0L)
                Column { TaskLinkCard(ref, {}); ProjectLinkCard(project, {}) }
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText(TaskLinkCopy.notAvailable(zh), useUnmergedTree = true).fetchSemanticsNodes().size == 2 }
        compose.onAllNodesWithText(TaskLinkCopy.unavailableReason(zh), useUnmergedTree = true).assertCountEquals(2)
        compose.onNodeWithText(TaskLinkCopy.project(zh), useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Not available", useUnmergedTree = true).assertDoesNotExist()
    }
}
