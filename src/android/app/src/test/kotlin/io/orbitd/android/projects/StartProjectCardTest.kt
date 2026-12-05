package io.orbitd.android.projects

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.*
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The card's wiring to its words and rules — what OrbitKit's `StartProjectWiringTests` asserts over `StartProjectCard`'s
 * SwiftUI source, asserted here over the drawn Compose tree: the header and the coordinator's own words, the Automatic
 * sentence and what still comes to the owner following the switch and the line, the merge check folded to Set / None with
 * nothing warned about, At most bounded at the door's bounds, the plan by level, the caption under Start, a dead Start that
 * says why — and none of the card's old lines. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class StartProjectCardTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val project = "34WvwUS8YMXfOfWbMqVuu"
    private val seal = "c2b4e16c4b59" + "0".repeat(52)
    private val tag = "start-card"
    private fun j(text: String) = Json.parseToJsonElement(text).jsonObject

    private val criteria = listOf(StartCriterion(1, "Reminders follow one rule on every client."), StartCriterion(2, "The go-live is confirmed by the owner."))
    /** The mock's plan: A; B and C; D after B; E — the go-live, the owner's to confirm — after C and D. */
    private val plan = StartProjectCopy.planView(DependencyGraph(listOf(
        Triple("a", "A · 提醒规则做成两端共用的真源", "EVIDENCE_JUDGMENT"), Triple("b", "B · OrbitKit：提醒规则、文案、DTO 与接口", "EVIDENCE_JUDGMENT"),
        Triple("c", "C · web：Runners 列表与 runner 详情页", "EVIDENCE_JUDGMENT"), Triple("d", "D · iOS/macOS：Runners 列表、Add Runner、Edit", "EVIDENCE_JUDGMENT"),
        Triple("e", "E · 上线", "OWNER_CONFIRMED"),
    ).map { (id, title, criterion) -> GraphMark(MarkKind.TASK, id, title, status = "OPEN", completionCriterion = criterion, autoRunWhenReady = true) },
        listOf("a" to "b", "a" to "c", "b" to "d", "c" to "e", "d" to "e").map { GraphEdge(it.first, it.second) }, 5, false, null), 5)

    private fun request(check: String? = "npm test") = StartProjectCopy.Request(
        StartProjectCopy.Settings("PROJECT_BRANCH", "refs/heads/project/$project", 3, check), "B and C both build on A — one branch checks them together.", seal)

    private var started = 0

    private var viewed = 0

    private fun card(request: StartProjectCopy.Request, asked: Boolean, hasCoordinator: Boolean = true, maxConcurrent: Int? = null,
        standing: StartProjectCopy.Standing = StartProjectCopy.Standing.LIVE, chat: (() -> Unit)? = null, graph: DependencyGraph? = null) {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            // Keyed: a second setContent reuses this composition.
            var draft by androidx.compose.runtime.remember(request, maxConcurrent) {
                val opened = StartProjectCopy.Draft.of(request.settings)
                mutableStateOf(maxConcurrent?.let { opened.copy(maxConcurrentTasks = it) } ?: opened)
            }
            Box(Modifier.fillMaxSize()) {
                StartProjectCard(project, "Runner 页整页改版", asked, if (asked) "56m ago" else null, request, criteria,
                    graph?.let { StartProjectCopy.planView(it, it.taskCount) } ?: plan, hasCoordinator, 7_200, draft,
                    { draft = it }, standing, enabled = true, starting = false, error = null, tag = tag, startTag = "$tag-confirm",
                    onStart = { started++ }, onViewTasks = { viewed++ }, onChatAbout = chat, graph = graph)
            }
        } } }
        compose.waitForIdle()
    }

    private fun shows(text: String) = compose.onNodeWithText(text).into().assertIsDisplayed()
    /** Scrolled into view where it is in the review's scroll; the heading, zone A and the pinned footer are always in view. */
    private fun SemanticsNodeInteraction.into(): SemanticsNodeInteraction = try { performScrollTo() } catch (_: AssertionError) { this }
    /** A setting's editor, opened unless it already is: a second setContent reuses the composition, and what was open with it. */
    private fun openRow(row: String) { if (compose.onAllNodesWithTag("$row-editor").fetchSemanticsNodes().isEmpty()) compose.onNodeWithTag(row).performScrollTo().performClick() }
    private fun texts(): List<String> = compose.onAllNodes(hasText("", substring = true), useUnmergedTree = true).fetchSemanticsNodes()
        .flatMap { node -> if (SemanticsProperties.Text in node.config) node.config[SemanticsProperties.Text].map { it.text } else emptyList() }

    @Test fun theCoordinatorsCardSaysWhoAskedQuotesItAndListsWhatStillComesToTheOwner() {
        card(request(), asked = true, chat = {})
        shows("Runner 页整页改版"); shows(StartProjectCopy.askedLine("56m ago"))
        // The coordinator's words in full within three lines: no More, which would open nothing (iOS d91a0dd48); nor Read all for two
        // criteria shown whole. StartProjectCardClampTest measures the cut ones.
        shows(StartProjectCopy.coordinator.uppercase()); shows(request().why)
        compose.onNodeWithTag("$tag-why").assertDoesNotExist(); compose.onNodeWithTag("$tag-criteria").assertDoesNotExist()
        // No switch (board docs/mocks/all-projects-automatic ③): the row opens with what the coordinator does, and the note says whose
        // settings these are.
        compose.onNodeWithTag("$tag-automatic").assertDoesNotExist()
        compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.ToggleableState)).assertCountEquals(0)
        shows(RunSettings.automaticOnChecked)
        shows(StartProjectCopy.howItRunsNote(asked = true))
        shows("COMES TO YOU"); shows("E · 上线 · you confirm it"); shows(StartProjectCopy.criteriaChanges); shows("Problems it can’t resolve within 2 h")
        // The plan by level: what starts now, what runs side by side, what needs the owner.
        shows("DONE WHEN · 2 CRITERIA"); shows("PLAN · 5 TASKS IN 4 LEVELS")
        compose.onNodeWithTag("$tag-level:1").assertTextContains("A").assertTextContains("提醒规则做成两端共用的真源").assertTextContains(StartProjectCopy.now)
        compose.onNodeWithTag("$tag-level:2").assertTextContains("B · C").assertTextContains("2 in parallel")
        compose.onNodeWithTag("$tag-level:4").assertTextContains("E").assertTextContains("上线").assertTextContains(StartProjectCopy.you)
        shows("Starts A now · confirms these 2 criteria · seal c2b4e16c4b59")
        shows(CardVerb.CHAT.label)
        compose.onNodeWithTag("$tag-confirm").into().assertIsEnabled().performClick()
        assertEquals(1, started)
        // None of the card's old lines: no meta line, no "asked by the coordinator", no order line, no ready check.
        texts().forEach { text ->
            assertFalse(text, text.contains("asked by the coordinator") || text.contains("starts now") || text.contains("start now") ||
                text.contains("Orbit checked the plan") || text.contains(" · seal c2b4e16c4b59 ·") || text.contains(RunSettings.noMergeCheckWarning))
        }
    }

    /** Every project is Automatic: the first row is the coordinator's sentence, the coordinator a start opens and the On list, and
     * none of the Off list's lines or the old footnote is drawn. */
    @Test fun theFirstRowSaysWhatTheCoordinatorDoesWithNoSwitch() {
        card(request(), asked = true, hasCoordinator = false)
        // Unclipped places: the row can run past the card's viewport, and a clipped bound says nothing about the order.
        fun span(node: androidx.compose.ui.semantics.SemanticsNode) = node.positionInRoot.y to node.positionInRoot.y + node.size.height
        val says = span(compose.onNodeWithTag("$tag-says", useUnmergedTree = true).performScrollTo().fetchSemanticsNode())
        val opens = span(compose.onNodeWithTag("$tag-opens", useUnmergedTree = true).fetchSemanticsNode())
        val comes = span(compose.onNodeWithTag("$tag-comes-to-you").fetchSemanticsNode())
        assertTrue("the sentence heads the row: $says $opens", says.second <= opens.first)
        assertTrue("the box is last: $opens $comes", opens.second <= comes.first)
        compose.onNodeWithTag("$tag-says", useUnmergedTree = true).assertTextEquals(RunSettings.automaticOnChecked)
        texts().forEach { text ->
            assertFalse(text, text == "Automatic" || text.contains("Whether each task is done") || text.contains("Problems along the way") ||
                text.contains("Merging the branch into") || text.contains("Automatic is on by default") || text.contains("You decide"))
        }
        shows("Problems it can’t resolve within 2 h")
    }

    /** The line is one row: its value, and a press that opens its two options where the row is — each saying what it means — and
     * picking one closes it; what still comes to the owner follows. */
    @Test fun theLineIsPickedInItsRowAndTheListFollowsIt() {
        card(request(), asked = true)
        compose.onNodeWithTag("$tag-line-value", useUnmergedTree = true).performScrollTo().assertTextEquals(RunSettings.lineProjectBranch)
        compose.onNodeWithText("project/$project — ${RunSettings.lineProjectBranchHint}").assertDoesNotExist()
        compose.onNodeWithTag("$tag-line").performScrollTo().performClick()
        compose.onNodeWithText("project/$project — ${RunSettings.lineProjectBranchHint}").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("$tag-line:PROJECT_BRANCH").assert(hasText("✓ ${RunSettings.lineProjectBranch}"))
        compose.onNodeWithTag("$tag-line:MAIN").performScrollTo().performClick()
        compose.onNodeWithTag("$tag-line-editor").assertDoesNotExist()
        compose.onNodeWithTag("$tag-line-value", useUnmergedTree = true).assertTextEquals(RunSettings.lineMain)
        shows(StartProjectCopy.eachMergeIntoMain)
    }

    /** How it runs is one row per setting, nothing written under a row, and one editor open at a time (section 5). */
    @Test fun eachSettingIsOneRowAndOneEditorOpensAtATime() {
        card(request(check = null), asked = true)
        val rows = listOf(RunSettings.tasksLandOn to RunSettings.lineProjectBranch, LandingCheckCopy.label to LandingCheckCopy.inherits,
            RunSettings.mergeCheck to RunSettings.mergeCheckNone)
        rows.forEach { (name, _) -> shows(name) }
        compose.onNodeWithTag("$tag-at-most", useUnmergedTree = true).performScrollTo().assertTextEquals("3 tasks at a time")
        // The hints live in the editors: nothing under a closed row.
        for (hint in listOf(RunSettings.mergeCheckNoneSays, RunSettings.mergeCheckHint, LandingCheckCopy.hint, RunSettings.lineProjectBranchHint))
            compose.onAllNodes(hasText(hint, substring = true)).assertCountEquals(0)
        compose.onNodeWithTag("$tag-merge-check").performScrollTo().performClick()
        compose.onNodeWithTag("$tag-merge-check-editor").assertExists(); shows(RunSettings.mergeCheckHint)
        compose.onNodeWithTag("$tag-landing-check").performScrollTo().performClick()
        compose.onNodeWithTag("$tag-landing-check-editor").assertExists(); shows(LandingCheckCopy.hint)
        compose.onNodeWithTag("$tag-merge-check-editor").assertDoesNotExist()
        compose.onNodeWithTag("$tag-landing-check").performScrollTo().performClick()
        compose.onNodeWithTag("$tag-landing-check-editor").assertDoesNotExist()
    }

    private fun coordinatorRequest(extra: String) = StartProjectCopy.request(kotlinx.serialization.json.Json.parseToJsonElement(
        """{"startRequest":{"settings":{"line":"PROJECT_BRANCH","automatic":true,"maxConcurrentTasks":3},"why":"","criteriaDigest":"$seal"$extra}}""",
    ).let { it as kotlinx.serialization.json.JsonObject })!!

    @Test fun theLineMenuNamesTheServersDefaultBranchWhenTheRequestNamesNone() {
        card(coordinatorRequest(""","defaultProjectBranchName":"refs/heads/project/runner-ios-macos-web-34WvwUS8""""), asked = true)
        compose.onNodeWithTag("$tag-line").performScrollTo().performClick()
        compose.onNodeWithText("project/runner-ios-macos-web-34WvwUS8 — ${RunSettings.lineProjectBranchHint}").performScrollTo().assertIsDisplayed()
    }

    @Test fun theLineMenuFallsBackToTheProjectIdForAnOlderServer() {
        card(coordinatorRequest(""), asked = true)
        compose.onNodeWithTag("$tag-line").performScrollTo().performClick()
        compose.onNodeWithText("project/$project — ${RunSettings.lineProjectBranchHint}").performScrollTo().assertIsDisplayed()
    }

    @Test fun theOwnersOwnCardNamesTheIntegrationReadsDefaultBranch() {
        card(StartProjectCopy.ownerRequest(StartProjectCopy.Settings("PROJECT_BRANCH", null, 2, null), seal, "refs/heads/project/runner-ios-macos-web-34WvwUS8"),
            asked = false, hasCoordinator = false)
        compose.onNodeWithTag("$tag-line").performScrollTo().performClick()
        compose.onNodeWithText("project/runner-ios-macos-web-34WvwUS8 — ${RunSettings.lineProjectBranchHint}").performScrollTo().assertIsDisplayed()
    }

    @Test fun anEmptyMergeCheckIsNoneAndNothingIsWarnedAbout() {
        card(request(check = null), asked = true)
        compose.onNodeWithTag("$tag-merge-check-value", useUnmergedTree = true).performScrollTo().assertTextEquals(RunSettings.mergeCheckNone)
        compose.onNodeWithText(RunSettings.noMergeCheckWarning).assertDoesNotExist()
        compose.onNodeWithTag("$tag-merge-check").performScrollTo().performClick()
        shows(RunSettings.mergeCheckNoneSays)
        compose.onNodeWithTag("$tag-merge-check-command").performScrollTo().performTextInput("make check")
        compose.onNodeWithTag("$tag-merge-check-value", useUnmergedTree = true).assertTextEquals(RunSettings.mergeCheckSet)
        shows(RunSettings.mergeCheckHint)
    }

    @Test fun atMostIsBoundedWhereTheDoorBoundsIt() {
        card(request(), asked = true, maxConcurrent = StartProjectCopy.maxConcurrentTasks)
        openRow("$tag-at-most-row")
        compose.onNodeWithTag("$tag-at-most-plus").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag("$tag-at-most-minus").assertIsEnabled().performClick()
        compose.onNodeWithTag("$tag-at-most", useUnmergedTree = true).assertTextEquals("99 tasks at a time")
        card(request(), asked = true, maxConcurrent = 1)
        openRow("$tag-at-most-row")
        compose.onNodeWithTag("$tag-at-most-minus").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag("$tag-at-most", useUnmergedTree = true).assertTextEquals("1 task at a time")
    }

    @Test fun theOwnersOwnCardQuotesNobodyAndSaysWhenItOpensACoordinator() {
        card(StartProjectCopy.ownerRequest(StartProjectCopy.Settings("PROJECT_BRANCH", null, 2, null), seal), asked = false, hasCoordinator = false)
        shows(StartProjectCopy.nobodyAskedLine(hasCoordinator = false))
        shows(StartProjectCopy.opensCoordinator)
        shows(StartProjectCopy.howItRunsNote(asked = false))
        shows("Opens a coordinator · starts A now · confirms these 2 criteria")
        compose.onNodeWithText(StartProjectCopy.coordinator.uppercase()).assertDoesNotExist()
        compose.onNodeWithText(CardVerb.CHAT.label).assertDoesNotExist()
        compose.onNodeWithTag("$tag-automatic").assertDoesNotExist()
        card(StartProjectCopy.ownerRequest(StartProjectCopy.Settings("MAIN", null, 1, null), seal), asked = false, hasCoordinator = true)
        shows(StartProjectCopy.nobodyAsked)
        compose.onNodeWithText(StartProjectCopy.opensCoordinator).assertDoesNotExist()
    }

    @Test fun aRequestWithNoLineDrawsOneSentenceInPlaceOfTheLandingRows() {
        val request = request(check = null)
        card(request.copy(settings = request.settings.copy(line = null)), asked = true)
        shows(LandingMeasuredCopy.landsWhenATaskCommits)
        for (row in listOf(RunSettings.tasksLandOn, RunSettings.mainBranch, RunSettings.delivery, LandingCheckCopy.label)) {
            compose.onNodeWithText(row).assertDoesNotExist()
        }
        shows(RunSettings.automaticSays(null, false))
        compose.onNodeWithTag("$tag-confirm").into().assertIsEnabled().performClick()
        assertEquals(1, started)
    }

    @Test fun aRequestThatNoLongerStandsIsDimmedWithStartDeadAndSaysWhy() {
        card(request(), asked = true, standing = StartProjectCopy.Standing.GONE)
        shows(StartProjectCopy.requestGone)
        compose.onNodeWithTag("$tag-confirm").into().assertIsNotEnabled()
        card(request(), asked = true, standing = StartProjectCopy.Standing.UNREAD)
        shows(StartProjectCopy.unreadSeal)
        compose.onNodeWithTag("$tag-confirm").into().assertIsNotEnabled()
        card(request(), asked = true)
        compose.onNodeWithTag("$tag-stale").assertDoesNotExist()
        compose.onNodeWithTag("$tag-confirm").into().assertIsEnabled()
    }

    /** The conversation's card: drawn from the open request the session read carries, and pressed through the card actions
     * with the draft the owner left — the request's branch, and no `automatic` — under the tags the card actions are found by. */
    @Test fun theCoordinatorsCardInItsConversationPressesStartWithTheDraft() {
        val row = j("""{"itemId":"item-1","kind":"START_REQUEST","title":"Start this project?","assignee":"OWNER","waitingSince":"2026-09-29T08:24:00.000Z",
            "actions":[],"startRequest":{"settings":{"line":"PROJECT_BRANCH","projectBranchName":"refs/heads/project/p1","automatic":false,"maxConcurrentTasks":3,
            "mergeCheckCommand":null},"why":"B and C build on A","criteriaDigest":"$seal","planDigest":"pp","repository":null,"warnings":[]}}""")
        val reads = mapOf<String, JsonElement>("project" to j("""{"id":"$project","title":"Aurora","startedAt":null,"exceptionEscalationSeconds":1800,
            "acceptanceCriteriaItems":[{"id":"c1","ordinal":1,"text":"Done."}]}"""), "openItems" to j("""{"needsYou":[],"withCoordinator":[],"startRequest":$row}"""),
            "acceptanceConfirmation" to j("""{"state":"UNCONFIRMED","confirmed":false,"currentVersion":{"digest":"$seal","material":[]}}"""))
        val card = CardCatalog.project("s1", project, reads).single { it.family == CardFamily.START }
        val sent = mutableListOf<Pair<CardVerb, CardInput>>()
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Box(Modifier.fillMaxSize()) {
                CoordinatorStartCard(card, reads, fresh = true, result = CardActionState(), open = {}, discuss = {}) { verb, input -> sent += verb to input }
            }
        } } }
        compose.waitForIdle()
        compose.onNodeWithTag("start:item-1").assertExists()
        shows("Aurora"); shows(StartProjectCopy.howItRunsNote(asked = true)); shows("Problems it can’t resolve within 30 min")
        shows(CardVerb.CHAT.label)
        compose.onNodeWithTag("start:item-1:START").into().assertIsEnabled().performClick()
        assertEquals(listOf(CardVerb.START to ProjectStartSettings("PROJECT_BRANCH", 3, "", "refs/heads/project/p1")), sent.map { it.first to it.second.settings })
        // A refusal stays on the card in the door's words.
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Box(Modifier.fillMaxSize()) {
                CoordinatorStartCard(card, reads, fresh = true, result = CardActionState(message = "This card changed, expired, or was handled elsewhere."),
                    open = {}, discuss = {}) { _, _ -> }
            }
        } } }
        compose.waitForIdle()
        shows("${StartProjectCopy.notRecorded} — This card changed, expired, or was handled elsewhere.")
        // Once the request is gone from the read, the card stays and says why.
        val gone = reads + ("openItems" to j("""{"needsYou":[],"withCoordinator":[]}"""))
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Box(Modifier.fillMaxSize()) {
                CoordinatorStartCard(card.copy(actions = emptyList()), gone, fresh = true, result = CardActionState(), open = {}, discuss = {}) { _, _ -> }
            }
        } } }
        compose.waitForIdle()
        shows(StartProjectCopy.requestGone)
        compose.onNodeWithTag("start:item-1:START").into().assertIsNotEnabled()
    }

    // MARK: the plan as the task graph (iOS d91a0dd48, docs/mocks/start-card-web-width board 02)

    /** The mock's plan is two tasks wide at its widest: 376 dp laid out top to bottom, which a 360 dp phone's card (336 dp inside its
     * panel) draws at 0.89 — the task graph itself, its head counting tasks only, and no "Task graph" press beside View tasks. */
    @Config(qualifiers = "w360dp-h800dp")
    @Test fun aPlanThatFitsAtSevenTenthsIsDrawnAsTheTaskGraph() {
        card(request(), asked = true, graph = mockGraph)
        shows("PLAN · 5 TASKS")
        compose.onNodeWithTag("$tag-plan-graph").performScrollTo().assertIsDisplayed()
        listOf("a", "b", "c", "d", "e").forEach { compose.onNodeWithTag("graph-mark:$it", useUnmergedTree = true).assertExists() }
        compose.onNodeWithTag("$tag-level:1").assertDoesNotExist(); compose.onNodeWithTag("$tag-task-graph").assertDoesNotExist()
        // A task in the picture opens the way View tasks opens the plan's tasks.
        compose.onNodeWithTag("graph-mark:e", useUnmergedTree = true).performClick()
        assertEquals(1, viewed)
    }

    /** Three tasks side by side need 556 dp: at 360 dp that is 0.60, under the line, so one column draws the fixed-height preview —
     * 260 dp, opened at its frontier, not pannable — and a press anywhere on it opens the whole graph (section 4, rule 3). */
    @Config(qualifiers = "w360dp-h800dp")
    @Test fun aPlanTooWideForOneColumnIsTheFixedHeightPreviewThatOpensTheWholeGraph() {
        card(request(), asked = true, graph = wideGraph)
        shows("PLAN · 4 TASKS")
        compose.onNodeWithTag("$tag-plan-preview").performScrollTo().assertIsDisplayed().assertHeightIsEqualTo(StartProjectCopy.planPreviewHeight.dp)
        shows(StartProjectCopy.openWholeGraph)
        compose.onNodeWithTag("$tag-level:1").assertDoesNotExist(); compose.onNodeWithTag("$tag-task-graph").assertDoesNotExist()
        compose.onNodeWithTag("$tag-plan-preview").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-graph-fullscreen").assertExists()
        compose.onNodeWithText("Done").performClick()
        compose.waitForIdle()
        assertEquals("the preview opens the graph, not the tasks", 0, viewed)
        // A read cut short has no graph to draw: no picture, and the task graph a press away.
        card(request(), asked = true, graph = wideGraph.copy(truncated = true))
        shows("PLAN · 4 TASKS")
        compose.onNodeWithTag("$tag-plan-graph").assertDoesNotExist(); compose.onNodeWithTag("$tag-plan-preview").assertDoesNotExist()
        compose.onNodeWithTag("$tag-task-graph").performScrollTo().assertTextEquals("${StartProjectCopy.taskGraph} ${StartProjectCopy.openGraph}").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-graph-fullscreen").assertExists()
        compose.onNodeWithTag("graph-mark:d", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Done").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-graph-fullscreen").assertDoesNotExist()
        // No graph read at all: the levels, and no press to a picture nobody has.
        card(request(), asked = true)
        compose.onNodeWithTag("$tag-level:1").performScrollTo().assertExists(); compose.onNodeWithTag("$tag-task-graph").assertDoesNotExist()
    }

    /** The conversation's card draws the graph its session read hands it (the `plan` the conversation puts on the card's context). */
    @Config(qualifiers = "w360dp-h800dp")
    @Test fun theCoordinatorsCardDrawsThePlanItsConversationRead() {
        val reads = mapOf<String, JsonElement>("project" to j("""{"id":"$project","title":"Aurora","startedAt":null,"exceptionEscalationSeconds":1800,
            "acceptanceCriteriaItems":[{"id":"c1","ordinal":1,"text":"Done."}]}"""), "openItems" to j("""{"needsYou":[],"withCoordinator":[],"startRequest":
            {"itemId":"item-1","kind":"START_REQUEST","title":"Start this project?","assignee":"OWNER","waitingSince":"2026-09-29T08:24:00.000Z","actions":[],
            "startRequest":{"settings":{"line":"PROJECT_BRANCH","projectBranchName":"refs/heads/project/p1","automatic":true,"maxConcurrentTasks":3,
            "mergeCheckCommand":null},"why":"Ready.","criteriaDigest":"$seal","planDigest":"pp","repository":null,"warnings":[]}}}"""),
            "acceptanceConfirmation" to j("""{"state":"UNCONFIRMED","confirmed":false,"currentVersion":{"digest":"$seal","material":[]}}"""))
        val card = CardCatalog.project("s1", project, reads).single { it.family == CardFamily.START }
        fun draw(graph: String) {
            compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
                Box(Modifier.fillMaxSize()) {
                    CoordinatorStartCard(card.copy(context = JsonObject(card.context + ("plan" to j(graph)))), reads, fresh = true, result = CardActionState(),
                        open = {}, discuss = {}) { _, _ -> }
                }
            } } }
            compose.waitForIdle()
        }
        draw(graphJson(listOf("a" to "A", "b" to "B"), listOf("a" to "b")))
        compose.onNodeWithTag("start:item-1-plan-graph").performScrollTo().assertIsDisplayed()
        shows("PLAN · 2 TASKS")
        draw(graphJson(listOf("a" to "A", "b" to "B", "c" to "C", "d" to "D"), listOf("a" to "b", "a" to "c", "a" to "d")))
        compose.onNodeWithTag("start:item-1-plan-preview").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("start:item-1-plan-fitted").assertDoesNotExist()
    }

    // MARK: the layouts and the footer (docs/design/start-card-system.md, sections 3 and 6)

    private fun bounds(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()
    private fun top(text: String) = compose.onNodeWithText(text).getUnclippedBoundsInRoot().top

    /** A phone's sheet is compact: one column in the order Done when, How it runs, then the plan; one heading with FROM ORBIT and
     * Close; and the two buttons side by side, Chat first, equal in width. */
    @Config(qualifiers = "w411dp-h891dp")
    @Test fun aPhoneSheetIsOneColumnWithTheButtonsSideBySideAndEqual() {
        var closed = 0
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) { Box(Modifier.fillMaxSize()) {
            StartProjectCard(project, "Runner 页整页改版", true, "56m ago", request(), criteria, StartProjectCopy.planView(mockGraph, 5), true, 7_200,
                StartProjectCopy.Draft.of(request().settings), {}, StartProjectCopy.Standing.LIVE, enabled = true, starting = false, error = null, tag = tag,
                startTag = "$tag-confirm", onStart = {}, onViewTasks = {}, onChatAbout = {}, graph = mockGraph, close = { closed++ })
        } } } }
        compose.waitForIdle()
        compose.onNodeWithTag("$tag-layout:compact").assertExists()
        compose.onNodeWithTag("start-review-title").assertTextEquals(StartProjectCopy.title)
        compose.onNodeWithTag("start-review-badge").assertTextEquals("FROM ORBIT")
        compose.onAllNodes(hasText(StartProjectCopy.title)).assertCountEquals(1)
        assertTrue(top(StartProjectCopy.doneWhenHead(2).uppercase()) < top(StartProjectCopy.howItRuns.uppercase()))
        assertTrue(top(StartProjectCopy.howItRuns.uppercase()) < top("PLAN · 5 TASKS"))
        val chat = bounds("$tag-chat"); val start = bounds("$tag-confirm")
        assertTrue("Chat is left of Start", chat.right <= start.left)
        assertEquals("equal width", (chat.right - chat.left).value, (start.right - start.left).value, 1f)
        assertEquals("level", chat.top.value, start.top.value, 1f)
        // The footer is pinned: it sits at the bottom of the sheet whatever the content's scroll.
        val footer = bounds("$tag-footer")
        assertTrue("at the sheet's foot: ${footer.bottom}", footer.bottom.value > 830f)
        compose.onNodeWithTag("$tag-close").assertTextEquals("Close").performClick()
        assertEquals(1, closed)
    }

    /** A tablet's sheet in portrait is regular: still one column in the same order, the buttons right-aligned at their own width. */
    @Config(qualifiers = "w800dp-h1280dp")
    @Test fun aRegularSheetKeepsOneColumnAndRightAlignsTheButtons() {
        card(request(), asked = true, chat = {}, graph = mockGraph)
        compose.onNodeWithTag("$tag-layout:regular").assertExists()
        assertTrue(top(StartProjectCopy.howItRuns.uppercase()) < top("PLAN · 5 TASKS"))
        val chat = bounds("$tag-chat"); val start = bounds("$tag-confirm")
        assertTrue(chat.right <= start.left)
        assertEquals("right-aligned", 800f - 16f, start.right.value, 1f)
        assertTrue("natural width, not stretched", (start.right - start.left).value < 300f)
    }

    /** A sheet 1100 dp or wider is wide: A across the top, then the plan on the left, exactly 680 dp, and the decision on the right. */
    @Config(qualifiers = "w1280dp-h800dp-land")
    @Test fun aSheetElevenHundredWideIsTwoColumnsWithThePlanOnTheLeft() {
        card(request(), asked = true, chat = {}, graph = mockGraph)
        compose.onNodeWithTag("$tag-layout:wide").assertExists()
        val plan = bounds("$tag-plan-column"); val decision = bounds("$tag-decision-column")
        assertEquals(StartProjectCopy.reviewPlanColumn.toFloat(), (plan.right - plan.left).value, 0.5f)
        assertTrue("the plan is left of the decision", plan.right <= decision.left)
        assertTrue("A is above both", bounds("$tag-asked").bottom <= plan.top)
        compose.onNode(hasTestTag("$tag-plan-fitted") and hasAnyAncestor(hasTestTag("$tag-plan-column"))).assertExists()
        compose.onNode(hasTestTag("$tag-coordinator") and hasAnyAncestor(hasTestTag("$tag-decision-column"))).assertExists()
        assertTrue(bounds("$tag-chat").right <= bounds("$tag-confirm").left)
    }

    /** A plan too wide even for the 680 dp column: pannable there, opened at its frontier, with its chip, ⤢ and the zoom controls. */
    @Config(qualifiers = "w1280dp-h800dp-land")
    @Test fun aPlanTooWideForTheWideColumnIsPannableThere() {
        val eight = DependencyGraph((listOf("a" to "A · 起点") + (1..8).map { "b$it" to "B$it · 一" }).map { (id, title) ->
            GraphMark(MarkKind.TASK, id, title, status = "OPEN", workState = if (id == "a") "READY" else "BLOCKED", completionCriterion = "EVIDENCE_JUDGMENT",
                autoRunWhenReady = true) }, (1..8).map { GraphEdge("a", "b$it") }, 9, false, null)
        card(request(), asked = true, graph = eight)
        compose.onNodeWithTag("$tag-plan-pannable").assertIsDisplayed()
        compose.onNodeWithTag("$tag-plan-chip", useUnmergedTree = true).assertTextEquals("9 tasks · 1 ready to run · ${StartProjectCopy.zoomOutForWholePlan}")
        compose.onNodeWithTag("$tag-plan-open").assertExists(); compose.onNodeWithTag("$tag-plan-zoom:0").assertExists()
        compose.onNodeWithTag("graph-mark:a", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("$tag-plan-preview").assertDoesNotExist()
    }

    /** Stale: the reason above the buttons in the footer, Start dead, Chat still there, everything still readable. */
    @Test fun aStaleReviewSaysWhyAboveTheButtons() {
        card(request(), asked = true, chat = {}, standing = StartProjectCopy.Standing.GONE)
        assertTrue(bounds("$tag-stale").bottom <= bounds("$tag-confirm").top)
        compose.onNode(hasTestTag("$tag-stale") and hasAnyAncestor(hasTestTag("$tag-footer"))).assertTextEquals(StartProjectCopy.requestGone)
        compose.onNodeWithTag("$tag-confirm").assertIsNotEnabled()
        compose.onNodeWithTag("$tag-chat").assertIsEnabled()
    }

    /** The mock's plan as the graph read serves it. */
    private val mockGraph = DependencyGraph(listOf("a" to "A · 提醒规则做成两端共用的真源", "b" to "B · OrbitKit：提醒规则、文案、DTO 与接口",
        "c" to "C · web：Runners 列表与 runner 详情页", "d" to "D · iOS/macOS：Runners 列表、Add Runner、Edit", "e" to "E · 上线").map { (id, title) ->
        GraphMark(MarkKind.TASK, id, title, status = "OPEN", completionCriterion = "EVIDENCE_JUDGMENT", autoRunWhenReady = true) },
        listOf("a" to "b", "a" to "c", "b" to "d", "c" to "e", "d" to "e").map { GraphEdge(it.first, it.second) }, 5, false, null)
    /** A; then B, C and D side by side. */
    private val wideGraph = DependencyGraph(listOf("a" to "A · 起点", "b" to "B · 一", "c" to "C · 二", "d" to "D · 三").map { (id, title) ->
        GraphMark(MarkKind.TASK, id, title, status = "OPEN", completionCriterion = "EVIDENCE_JUDGMENT", autoRunWhenReady = true) },
        listOf("a" to "b", "a" to "c", "a" to "d").map { GraphEdge(it.first, it.second) }, 4, false, null)
    private fun graphJson(tasks: List<Pair<String, String>>, edges: List<Pair<String, String>>) = buildJsonObject {
        putJsonArray("marks") { tasks.forEach { (id, title) -> addJsonObject { put("kind", "TASK"); put("id", id); put("taskId", id); put("title", title)
            put("status", "OPEN"); put("completionCriterion", "EVIDENCE_JUDGMENT"); put("autoRunWhenReady", true) } } }
        putJsonArray("edges") { edges.forEach { (s, t) -> addJsonObject { put("sourceMarkId", s); put("targetMarkId", t) } } }
        put("taskCount", tasks.size); put("truncated", false)
    }.toString()
}
