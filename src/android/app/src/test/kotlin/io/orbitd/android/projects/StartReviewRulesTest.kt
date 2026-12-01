package io.orbitd.android.projects

import io.orbitd.android.core.cards.LandingCheckCopy
import io.orbitd.android.projects.StartProjectCopy.PlanOutcome
import io.orbitd.android.projects.StartProjectCopy.ReviewLayout
import io.orbitd.android.projects.StartProjectCopy.SettingRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The review's rules, docs/design/start-card-system.md sections 3 to 5, over the board's own plans
 * (docs/mocks/start-review-system/01-board.html): the layout by the surface's width, the plan's one decision, where a graph that does
 * not fit opens, and the rows of How it runs. */
class StartReviewRulesTest {
    // MARK: section 3, the layout by the review surface's own width

    @Test fun theLayoutIsChosenByTheSurfacesWidthWithTheBoundariesOnTheWiderSide() {
        assertEquals(ReviewLayout.COMPACT, StartProjectCopy.reviewLayout(0.0))
        assertEquals(ReviewLayout.COMPACT, StartProjectCopy.reviewLayout(427.0)) // the Pixel 10 Pro display, the screenshots' phone
        assertEquals(ReviewLayout.COMPACT, StartProjectCopy.reviewLayout(719.9))
        assertEquals("720 belongs to regular", ReviewLayout.REGULAR, StartProjectCopy.reviewLayout(720.0))
        assertEquals(ReviewLayout.REGULAR, StartProjectCopy.reviewLayout(800.0)) // a tablet in portrait
        assertEquals(ReviewLayout.REGULAR, StartProjectCopy.reviewLayout(1099.9))
        assertEquals("1100 belongs to wide", ReviewLayout.WIDE, StartProjectCopy.reviewLayout(1100.0))
        assertEquals(ReviewLayout.WIDE, StartProjectCopy.reviewLayout(1280.0)) // a tablet in landscape
    }

    // MARK: section 4, the plan rule

    private fun task(id: String, ready: Boolean = false) = GraphMark(MarkKind.TASK, id, "${id.uppercase()} · a task of the board's plan", taskId = id,
        status = "OPEN", workState = if (ready) "READY" else "BLOCKED", completionCriterion = "EVIDENCE_JUDGMENT", autoRunWhenReady = true)
    private fun plan(levels: List<List<String>>, edges: List<Pair<String, String>>, ready: Set<String>) =
        DependencyGraph(levels.flatten().map { task(it, it in ready) }, edges.map { GraphEdge(it.first, it.second) }, levels.flatten().size, false, null)

    /** The board's 7-task plan as its frame draws it: T1 and T6 ready; T2 and T3 after T1; T4 after both and T5 after T3 (the board
     * draws T5 beside T4, "Waiting on 1"); T7 after T4, T5 and T6. Two tasks wide at its widest. */
    private val seven = plan(listOf(listOf("t1", "t6"), listOf("t2", "t3"), listOf("t4", "t5"), listOf("t7")),
        listOf("t1" to "t2", "t1" to "t3", "t2" to "t4", "t3" to "t4", "t3" to "t5", "t4" to "t7", "t5" to "t7", "t6" to "t7"), setOf("t1", "t6"))

    /** The same plan with the board's edge list as written (T5 after T1): by the longest chain T5 then sits beside T2 and T3, three
     * wide, 0.69 of a phone's plan area — just under the line, so the preview. */
    @Test fun theBoardsEdgeListAsWrittenIsThreeWideAndJustMissesAPhone() {
        val asWritten = plan(listOf(listOf("t1", "t6"), listOf("t2", "t3"), listOf("t4", "t5"), listOf("t7")),
            listOf("t1" to "t2", "t1" to "t3", "t2" to "t4", "t3" to "t4", "t1" to "t5", "t4" to "t7", "t5" to "t7", "t6" to "t7"), setOf("t1", "t6"))
        assertTrue(StartProjectCopy.planOutcome(asWritten, phoneArea, ReviewLayout.COMPACT) is PlanOutcome.Preview)
        assertTrue(StartProjectCopy.planOutcome(asWritten, wideArea, ReviewLayout.WIDE) is PlanOutcome.Fitted)
    }

    /** The board's 21-task plan: T0, then levels three and four wide, each task after one of the level before; only T0 ready. */
    private val twentyOne = run {
        val levels = listOf(listOf("t0"), listOf("t3", "t2", "t1"), listOf("t8", "t7", "t9", "t4"), listOf("t10", "t6", "t5"), listOf("t12", "t11"),
            listOf("t15", "t13", "t17"), listOf("t14"), listOf("t16"), listOf("t18"), listOf("t19"), listOf("t20"))
        val edges = levels.zipWithNext().flatMap { (before, level) -> level.mapIndexed { n, id -> before[n % before.size] to id } }
        plan(levels, edges, setOf("t0"))
    }

    /** Eight tasks side by side after one: too wide for even the wide layout's 680 dp column at 0.7. */
    private val eightWide = plan(listOf(listOf("a"), (1..8).map { "b$it" }), (1..8).map { "a" to "b$it" }, setOf("a"))

    /** A phone (Pixel 10 Pro display, 427 dp) less the sheet's 16 dp padding either side: the plan area of one column. */
    private val phoneArea = 427.0 - 32
    /** The wide layout's plan column less its padding. */
    private val wideArea = StartProjectCopy.reviewPlanColumn - 32

    @Test fun theSevenTaskPlanIsFittedWholeOnAPhoneAndInTheWideColumn() {
        for ((area, layout) in listOf(phoneArea to ReviewLayout.COMPACT, wideArea to ReviewLayout.WIDE, 800.0 to ReviewLayout.REGULAR)) {
            val outcome = StartProjectCopy.planOutcome(seven, area, layout)
            assertTrue("$layout: $outcome", outcome is PlanOutcome.Fitted)
            outcome as PlanOutcome.Fitted
            // Never above natural size, never below the fit scale.
            assertTrue(outcome.graph.scale <= 1.0 && outcome.graph.scale >= StartProjectCopy.planGraphMinFit)
            assertEquals(7, outcome.graph.layout.placements.size)
        }
    }

    @Test fun theTwentyOneTaskPlanIsTheFixedHeightPreviewInOneColumn() {
        // Four tasks side by side are 736 dp: 0.54 of a phone's plan area.
        assertTrue(StartProjectCopy.planOutcome(twentyOne, phoneArea, ReviewLayout.COMPACT) is PlanOutcome.Preview)
        assertTrue(StartProjectCopy.planOutcome(twentyOne, 500.0, ReviewLayout.REGULAR) is PlanOutcome.Preview)
        // The wide column has 648 dp: 0.88, so the same plan is drawn whole there.
        assertTrue(StartProjectCopy.planOutcome(twentyOne, wideArea, ReviewLayout.WIDE) is PlanOutcome.Fitted)
        assertEquals(260.0, StartProjectCopy.planPreviewHeight, 0.0)
    }

    @Test fun aPlanTooWideForTheWideColumnIsPannableThereAndThePreviewInOneColumn() {
        assertTrue(StartProjectCopy.planOutcome(eightWide, wideArea, ReviewLayout.WIDE) is PlanOutcome.Pannable)
        assertTrue(StartProjectCopy.planOutcome(eightWide, wideArea, ReviewLayout.REGULAR) is PlanOutcome.Preview)
        assertTrue(StartProjectCopy.planOutcome(eightWide, phoneArea, ReviewLayout.COMPACT) is PlanOutcome.Preview)
    }

    @Test fun theLevelsAreOnlyForAPlanWithNoGraphToDraw() {
        val folded = DependencyGraph(seven.marks + GraphMark(MarkKind.MOTIF, "m", "12 more", taskCount = 12), seven.edges, 19, false, null)
        for (layout in ReviewLayout.entries) {
            assertEquals(PlanOutcome.Levels, StartProjectCopy.planOutcome(null, phoneArea, layout))
            assertEquals(PlanOutcome.Levels, StartProjectCopy.planOutcome(folded, phoneArea, layout))
            assertEquals(PlanOutcome.Levels, StartProjectCopy.planOutcome(twentyOne.copy(truncated = true), phoneArea, layout))
            // Big or small, a drawable graph is never listed.
            for (graph in listOf(seven, twentyOne, eightWide)) assertTrue(StartProjectCopy.planOutcome(graph, phoneArea, layout) != PlanOutcome.Levels)
        }
    }

    /** The preview and the pannable graph open at the frontier: the ready tasks, their top 16 dp down at 0.75, their middle in the
     * middle of the view — without showing past the graph's own sides. */
    @Test fun aGraphThatDoesNotFitOpensAtItsFrontier() {
        val preview = StartProjectCopy.planOutcome(twentyOne, phoneArea, ReviewLayout.COMPACT) as PlanOutcome.Preview
        val t0 = preview.layout.placements.single { it.mark.id == "t0" }.box
        val scale = StartProjectCopy.planGraphReadableScale
        assertEquals(16.0, preview.pan.y + t0.y * scale, 0.001)
        assertEquals(phoneArea / 2, preview.pan.x + t0.midX * scale, 0.001)
        // A frontier at the graph's edge is not centred past it: the view starts at the graph's side.
        val edge = plan(listOf(listOf("a", "b", "c", "d", "e"), listOf("f")), listOf("a", "b", "c", "d", "e").map { it to "f" }, setOf("a"))
        val opened = StartProjectCopy.planOutcome(edge, phoneArea, ReviewLayout.COMPACT) as PlanOutcome.Preview
        val left = opened.layout.placements.minOf { it.box.x }
        assertTrue("the left side stays in view: ${opened.pan.x}", opened.pan.x <= 0.0 && opened.pan.x + left * scale >= 0.0 - 0.001)
        // Nothing ready: the first rank is the frontier.
        val none = plan(listOf(listOf("a"), listOf("b", "c", "d", "e", "f")), listOf("a" to "b", "a" to "c", "a" to "d", "a" to "e", "a" to "f"), emptySet())
        val first = StartProjectCopy.planOutcome(none, phoneArea, ReviewLayout.COMPACT) as PlanOutcome.Preview
        assertEquals(16.0, first.pan.y + first.layout.placements.single { it.mark.id == "a" }.box.y * scale, 0.001)
    }

    // MARK: section 5, How it runs: one row per setting

    private val projectBranch = StartProjectCopy.Draft("PROJECT_BRANCH", true, 3, "", upstream = "main", deliveryMode = "PLATFORM")

    @Test fun aRequestWithALineHasTheSpecsRowsInOrder() {
        assertEquals(listOf(SettingRow.AUTOMATIC, SettingRow.LINE, SettingRow.MAIN_BRANCH, SettingRow.LANDING_CHECK, SettingRow.MERGE_CHECK, SettingRow.AT_MOST),
            StartProjectCopy.settingRows(projectBranch))
        assertEquals(listOf(RunSettings.tasksLandOn to "A project branch", RunSettings.mainBranch to "main", LandingCheckCopy.label to "Uses merge check",
            RunSettings.mergeCheck to "None", RunSettings.atMost to "3 tasks at a time"),
            StartProjectCopy.settingRows(projectBranch).mapNotNull { StartProjectCopy.settingRow(it, projectBranch) })
        val set = projectBranch.copy(mergeCheckCommand = "bash scripts/merge-check.sh", landingCheckCommand = "make test", maxConcurrentTasks = 1)
        assertEquals(listOf("A project branch", "main", "Set", "Set", "1 task at a time"),
            StartProjectCopy.settingRows(set).mapNotNull { StartProjectCopy.settingRow(it, set)?.second })
    }

    @Test fun deliveryIsARowOnlyOnAMainLine() {
        val main = projectBranch.copy(line = "MAIN", upstream = "trunk", deliveryMode = "AGENT_PUSH")
        assertEquals(listOf(SettingRow.AUTOMATIC, SettingRow.LINE, SettingRow.DELIVERY, SettingRow.MAIN_BRANCH, SettingRow.LANDING_CHECK, SettingRow.MERGE_CHECK,
            SettingRow.AT_MOST), StartProjectCopy.settingRows(main))
        assertEquals(RunSettings.tasksLandOn to "Directly into trunk", StartProjectCopy.settingRow(SettingRow.LINE, main))
        assertEquals(RunSettings.delivery to RunSettings.deliveryAgentPush, StartProjectCopy.settingRow(SettingRow.DELIVERY, main))
        // Nothing lands on a project branch from a main line, so no landing check runs.
        assertEquals(LandingCheckCopy.label to RunSettings.landingCheckNotUsed, StartProjectCopy.settingRow(SettingRow.LANDING_CHECK, main))
        // A read that does not say how work reaches main offers no choice, and a project branch never does.
        assertTrue(SettingRow.DELIVERY !in StartProjectCopy.settingRows(main.copy(deliveryMode = null)))
        assertTrue(SettingRow.DELIVERY !in StartProjectCopy.settingRows(projectBranch))
        // A project with no repository has no main branch to choose.
        assertTrue(SettingRow.MAIN_BRANCH !in StartProjectCopy.settingRows(projectBranch.copy(upstream = null)))
    }

    @Test fun aRequestWithNoLineDrawsItsOneSentenceInPlaceOfTheLandingRows() {
        val none = projectBranch.copy(line = null, upstream = null, deliveryMode = null)
        assertEquals(listOf(SettingRow.AUTOMATIC, SettingRow.NO_LINE, SettingRow.MERGE_CHECK, SettingRow.AT_MOST), StartProjectCopy.settingRows(none))
        assertEquals(null, StartProjectCopy.settingRow(SettingRow.NO_LINE, none))
    }

    @Test fun aRowsValueEndsWithItsMark() {
        assertEquals("›", StartProjectCopy.rowChevron(open = false))
        assertEquals("⌄", StartProjectCopy.rowChevron(open = true))
    }
}
