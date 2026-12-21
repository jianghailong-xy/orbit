package io.orbitd.android.projects

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The Android start card says main's `StartProject.swift` words: OrbitKit's `StartProjectCardCopyParityTests` and the start
 * half of `ProjectRunSettingsCopyParityTests`, pointed at the Swift source instead of the browser's. Every fixed word is
 * declared there under the same name, and every built sentence — rendered here with sentinels, which are put back as Swift's
 * own interpolations — is one literal there, so the words either side of a number are held too. A missing counterpart is a
 * failure, never a skip (ProjectCopyParityTest's rule, which holds every constant as a literal). */
class StartProjectCardCopyTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    /** A Swift source with `"a " + "b"` put back together and a value on the line under its `=` pulled up. */
    private fun swift(name: String) = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/$name").readText()
        .replace(Regex("\"\\s*\\+\\s*\""), "")
        .replace(Regex("=\\s*\\n\\s*\""), "= \"")
    private val start = swift("StartProject.swift")
    private val page = swift("ProjectRunSettings.swift")

    /** Sentinels that occur in no sentence. */
    private val count = 23
    private val n = "$count"

    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** A word both ends still declare as a literal (the two glyphs). */
    private fun assertDeclares(source: String, name: String, value: String) =
        assertTrue("$name drifted: the Swift no longer declares it as \"$value\"", source.contains("static let $name = \"$value\""))

    /** The catalog key Swift draws a word from, by the Swift's own name: `var name: String { w(OrbitL10n.Projects.key) }`. */
    private fun swiftKey(source: String, name: String): String {
        val match = Regex("""var $name: String \{ (?:w|l10n\.t)\(OrbitL10n\.(Projects|Common|Sessions)\.(\w+)\) \}""").find(source)
        assertTrue("$name drifted: the Swift no longer draws it from one catalog key", match != null)
        return "${match!!.groupValues[1].lowercase()}.${match.groupValues[2]}"
    }

    /** The word under [name] is the one catalog key on both ends: Swift draws it under that name, and this end says its English. */
    private fun assertWord(source: String, name: String, value: String) =
        assertEquals("$name drifted from the Swift's key", en.t(swiftKey(source, name)), value)

    /** A built sentence: the Swift renders [key] (with its arguments), and this end's English is that key's. */
    private fun assertSentence(source: String, key: String, rendered: String, args: Map<String, Any> = emptyMap(), what: String) {
        assertTrue("$what drifted: the Swift no longer draws OrbitL10n.Projects.${key.removePrefix("projects.")}",
            source.contains("OrbitL10n.Projects.${key.removePrefix("projects.")}"))
        assertEquals(what, en.t(key, args), rendered)
    }

    @Test fun theCardsFixedWordsAreDeclaredUnderTheirSwiftNames() {
        listOf("title" to StartProjectCopy.title, "readyToStart" to StartProjectCopy.readyToStart, "doneWhen" to StartProjectCopy.doneWhen,
            "plan" to StartProjectCopy.plan, "howItRuns" to StartProjectCopy.howItRuns, "viewTasks" to StartProjectCopy.viewTasks,
            "taskGraph" to StartProjectCopy.taskGraph,
            "action" to StartProjectCopy.action, "nobodyAsked" to StartProjectCopy.nobodyAsked, "noCoordinatorYet" to StartProjectCopy.noCoordinatorYet,
            "coordinator" to StartProjectCopy.coordinator, "more" to StartProjectCopy.more, "less" to StartProjectCopy.less,
            "notRecorded" to StartProjectCopy.notRecorded, "requestGone" to StartProjectCopy.requestGone, "opensCoordinator" to StartProjectCopy.opensCoordinator,
            "now" to StartProjectCopy.now, "you" to StartProjectCopy.you, "coordinatorAsked" to StartProjectCopy.coordinatorAsked,
            // What still comes to the owner, and whose settings these are.
            "comesToYou" to StartProjectCopy.comesToYou, "youConfirm" to StartProjectCopy.youConfirm,
            "criteriaChanges" to StartProjectCopy.criteriaChanges,
            "changeLater" to StartProjectCopy.changeLater,
            "settingsSuggested" to StartProjectCopy.settingsSuggested, "changeThemLater" to StartProjectCopy.changeThemLater,
            // The review's words (docs/design/start-card-system.md): the badge and the preview's foot under the iOS sheet's names.
            "provenance" to StartProjectCopy.fromOrbit, "openWholeGraph" to StartProjectCopy.openWholeGraph,
            "zoomOutForWholePlan" to StartProjectCopy.zoomOutForWholePlan,
            "openGraphLabel" to StartProjectCopy.openGraphLabel,
        ).forEach { (name, value) -> assertWord(start, name, value) }
        assertDeclares(start, "openGraph", StartProjectCopy.openGraph)
        assertDeclares(start, "enterHint", StartProjectCopy.enterHint)
        // Each merge into main is the one sentence said of the default branch.
        assertSentence(start, Projects.startEachMergeInto, StartProjectCopy.eachMergeIntoMain, mapOf("main" to "main"), "each merge into main")
        // How it runs, as the start card draws it.
        listOf("tasksLandOn" to RunSettings.tasksLandOn, "lineProjectBranch" to RunSettings.lineProjectBranch,
            "lineProjectBranchHint" to RunSettings.lineProjectBranchHint, "atMost" to RunSettings.atMost,
        ).forEach { (name, value) -> assertWord(start, name, value) }
        val main = mapOf("main" to "main")
        assertSentence(start, Projects.startRunLineMain, RunSettings.lineMain, main, "directly into main")
        assertSentence(start, Projects.startRunLineMainHint, RunSettings.lineMainHint, main, "directly into main's hint")
        assertSentence(start, Projects.startRunAutomaticHintProjectBranch, RunSettings.automaticHintProjectBranch, main, "the coordinator on a project branch")
        assertSentence(start, Projects.startRunAutomaticHintMain, RunSettings.automaticHintMain, main, "the coordinator directly into main")
        assertSentence(start, Projects.startRunAutomaticOnChecked, RunSettings.automaticOnChecked, main, "automatic, with a merge check")
        assertSentence(start, Projects.startRunAutomaticOnUnchecked, RunSettings.automaticOnUnchecked, main, "automatic, with no merge check")
        assertSentence(start, Projects.startRunAutomaticOnMain, RunSettings.automaticOnMain, main, "automatic, directly into main")
        // The page's half: the start's row and the tag of a project nobody has started.
        listOf("notStarted" to StartProjectCopy.notStarted, "rowAsked" to StartProjectCopy.rowAsked, "rowOwn" to StartProjectCopy.rowOwn,
            "rowNotAsked" to StartProjectCopy.rowNotAsked).forEach { (name, value) -> assertWord(page, name, value) }
        // …in the reader's language too.
        assertEquals(zh.t(Projects.startProjectTitle), StartProjectWords(zh).title)
        assertEquals(zh.t(Projects.startRowAsked), StartProjectWords(zh).rowAsked)
        // The door's bound and the escalation window a read that does not say has.
        assertTrue(start.contains("static let maxConcurrentTasks = ${StartProjectCopy.maxConcurrentTasks}\n"))
        assertTrue(start.contains("static let defaultEscalationSeconds = 7_200\n"))
        assertEquals(7_200, StartProjectCopy.defaultEscalationSeconds)
    }

    /** The review's words of docs/design/start-card-system.md that the web declared first: the one-column plan preview's foot and the
     * conversation preview's press, held to the web's catalog keys (and, by ProjectCopyParityTest, to OrbitKit's). */
    @Test fun theReviewsNewWordsAreTheWebsUnderTheirNames() {
        val words = File(root, "src/web/src/lib/projectStart.ts").readText()
        assertTrue("START_OPEN_WHOLE_GRAPH drifted", words.contains("export const START_OPEN_WHOLE_GRAPH = englishT('projects.startOpenWholeGraph');"))
        assertEquals(en.t(Projects.startOpenWholeGraph), StartProjectCopy.openWholeGraph)
        val card = File(root, "src/web/src/components/StartProjectCard.tsx").readText()
        assertTrue("the preview's press drifted",
            card.contains("{stale ? t('projects.startViewDetails') : t('projects.startViewDetailsAndAct')}"))
        assertEquals(en.t(Projects.startViewDetailsAndAct), io.orbitd.android.core.cards.CardPreviews.viewDetailsAndAct)
        assertEquals(en.t(Projects.startViewDetails), io.orbitd.android.core.cards.CardPreviews.viewDetails)
    }

    @Test fun theNoLineRequestUsesTheWebsCopyAndRules() {
        val words = File(root, "src/web/src/lib/projectStart.ts").readText()
        assertTrue(words.contains("export const START_NO_LINE = englishT('projects.startNoLine');"))
        assertEquals(en.t(Projects.startNoLine), StartProjectCopy.landsWhenATaskCommits)
        assertEquals(zh.t(Projects.startNoLine), StartProjectWords(zh).landsWhenATaskCommits)
        // Every project is Automatic: the one sentence for a request with no line names no branch.
        assertTrue(words.contains("if (line === null) return t('projects.startRunAutomaticOnNoLine');"))
        assertEquals(en.t(Projects.startRunAutomaticOnNoLine), RunSettings.automaticSays(null, true))
        assertTrue(words.contains("input.line === 'MAIN' && input.deliveryMode !== 'AGENT_PUSH'"))
        assertEquals(RunSettings.automaticSays(null, true), RunSettings.automaticSays(null, false, "trunk"))
        assertTrue(StartProjectCopy.comesToYou(null, emptyList(), 7200, "trunk").none { it.text.contains("trunk") })
        val card = File(root, "src/web/src/components/StartProjectCard.tsx").readText()
        listOf("line: settings.line ?? null,", "...(draft.line ? { line: draft.line } : {}),",
            "...(draft.line === 'PROJECT_BRANCH' ? {", "{draft.line === null ? (",
            "{t('projects.startNoLine')}", "{draft.line === 'MAIN' && draft.deliveryMode !== null ? (").forEach {
            assertTrue("StartProjectCard.tsx no longer says $it", card.contains(it))
        }
        org.junit.Assert.assertFalse("StartProjectCard.tsx must not render dead v1 Landing check", card.contains("data-landing-check="))
        org.junit.Assert.assertFalse("StartProjectCard.tsx must not render dead v1 Merge check", card.contains("RUN_MERGE_CHECK"))
    }

    @Test fun theSectionHeadsAndTheHeaderLineAreTheSwiftsWhole() {
        assertSentence(start, Projects.startDoneWhenHead, StartProjectCopy.doneWhenHead(count), mapOf("count" to count), "the Done when head")
        assertEquals("${StartProjectCopy.doneWhen} · 1 criterion", StartProjectCopy.doneWhenHead(1))
        assertEquals(zh.t(Projects.startDoneWhenHead, mapOf("count" to count)), StartProjectWords(zh).doneWhenHead(count))
        assertSentence(start, Projects.startPlanHead, StartProjectCopy.planHead(count), mapOf("count" to count), "the Plan head")
        assertEquals("${StartProjectCopy.plan} · 1 task", StartProjectCopy.planHead(1))
        assertSentence(start, Projects.startPlanHeadLevels, StartProjectCopy.planHead(count, levels = 4),
            mapOf("count" to count, "levels" to "4"), "how many levels")
        assertEquals("${StartProjectCopy.planHead(count)} in 4 levels", StartProjectCopy.planHead(count, levels = 4))
        assertEquals(StartProjectCopy.planHead(count), StartProjectCopy.planHead(count, levels = 1))
        // Who asked, under the project's name; and the line of a card nobody asked for.
        assertSentence(start, Projects.startAskedLine, StartProjectCopy.askedLine("AGO"), mapOf("ago" to "AGO"), "who asked, and when")
        assertEquals(StartProjectCopy.coordinatorAsked, StartProjectCopy.askedLine(null))
        assertTrue("the Swift no longer builds the line of a card nobody asked for",
            start.contains("\"\\(words.nobodyAsked) · \\(words.noCoordinatorYet)\""))
        assertEquals("${StartProjectCopy.nobodyAsked} · ${StartProjectCopy.noCoordinatorYet}", StartProjectCopy.nobodyAskedLine(hasCoordinator = false))
        assertEquals(StartProjectCopy.nobodyAsked, StartProjectCopy.nobodyAskedLine(hasCoordinator = true))
    }

    @Test fun theParagraphsAndTheLineUnderStartAreTheSwiftsWhole() {
        assertSentence(start, Projects.startExplanation, StartProjectCopy.explanation(count), mapOf("count" to n), "what starting binds the project to")
        assertEquals(zh.t(Projects.startExplanation, mapOf("count" to n)), StartProjectWords(zh).explanation(count))
        // Whose settings these are: the coordinator's suggestion, when one asked (every project is Automatic, so it is not named).
        assertTrue(start.contains("l10n.t(asked ? OrbitL10n.Projects.startSettingsSuggestedNote : OrbitL10n.Projects.startChangeLater)"))
        assertEquals("${StartProjectCopy.settingsSuggested} ${StartProjectCopy.changeThemLater}", StartProjectCopy.howItRunsNote(asked = true))
        assertEquals(StartProjectCopy.changeLater, StartProjectCopy.howItRunsNote(asked = false))
        // What pressing Start does, part by part, and the first letter raised.
        listOf("OrbitL10n.Projects.startBarOpensCoordinator", "OrbitL10n.Projects.startBarStartsNow, [\"tasks\": .text(joinAnd(startsNow, l10n: l10n))]",
            "OrbitL10n.Projects.startBarConfirms, [\"count\": .number(criteria)]", "OrbitL10n.Projects.startBarSeal, [\"seal\": .text(seal)]",
            "parts.joined(separator: \" · \")", "line.prefix(1).uppercased() + line.dropFirst()").forEach {
            assertTrue("the Swift no longer builds the caption with $it", start.contains(it))
        }
        assertEquals("Starts X and Y now · confirms these $n criteria · seal qqqqzzzzqqqq", StartProjectCopy.barCaption(false, listOf("X", "Y"), count, "qqqqzzzzqqqq"))
        assertEquals("Opens a coordinator · confirms this criterion", StartProjectCopy.barCaption(true, emptyList(), 1, "qqqqzzzzqqqq"))
    }

    /** What still comes to the owner, in the keys both ends build each line from. */
    @Test fun whatComesToTheOwnerIsSaidInTheSwiftsWords() {
        assertSentence(start, Projects.startTasksYouConfirm, StartProjectCopy.tasksYouConfirm(count), mapOf("count" to n), "the tasks the owner confirms, counted")
        assertSentence(start, Projects.startProblemsUnresolved, StartProjectCopy.problemsUnresolved("WITHIN"), mapOf("within" to "WITHIN"),
            "what reaches the owner after the escalation window")
        assertTrue("a task the owner confirms drifted", start.contains("ComesToYouItem(text: \"\\(\$0.label) · \\(\$0.title)\", detail: words.youConfirm)"))
        assertEquals("LABEL · TITLE", StartProjectCopy.comesToYou("PROJECT_BRANCH", listOf(StartProjectCopy.NamedTask("LABEL", "TITLE")), 7_200).first().text)
        assertTrue(start.contains("OrbitL10n.Projects.startWithinMinutes"))
        assertTrue(start.contains("[\"count\": .number(max(1, Int((Double(seconds) / 60).rounded())))]"))
        assertTrue(start.contains("OrbitL10n.Projects.startWithinHours, [\"count\": .number(Int((Double(seconds) / 3600).rounded()))]"))
        assertEquals("2 h", StartProjectCopy.within(7_200))
        assertEquals("1 min", StartProjectCopy.within(1))
        assertEquals(zh.t(Projects.startWithinHours, mapOf("count" to "2")), StartProjectWords(zh).within(7_200))
    }

    /** The plan's own words: a level of several tasks, the names a list is joined with, and the rule that reads a label. */
    @Test fun thePlansWordsAreTheSwiftsWhole() {
        assertSentence(start, Projects.startInParallel, StartProjectCopy.inParallel(count), mapOf("count" to n), "a level of several tasks")
        assertEquals(zh.t(Projects.startInParallel, mapOf("count" to n)), StartProjectWords(zh).inParallel(count))
        assertTrue("the Swift no longer lists names with the catalog's list words",
            start.contains("OrbitL10n.Sessions.ownerRequestListSeparator") && start.contains("OrbitL10n.Sessions.ownerRequestListLast"))
        assertEquals("A, B and C", StartProjectCopy.joinAnd(listOf("A", "B", "C")))
        assertTrue("the Swift no longer reads P1a as a label the way this end does", start.contains("/^([A-Z]\\d{1,2}[a-z]?)(?:[.):：]|\\s)/u"))
        assertEquals("P1a", StartProjectCopy.planTaskLabel("P1a · wiki-worker"))
        assertSentence(start, Projects.startRunTasksAtATime, RunSettings.tasksAtATime(count), mapOf("count" to count), "the words after the number")
        assertEquals("task at a time", RunSettings.tasksAtATime(1))
    }

    /** The request's row on the project page and the undecided line, held to ProjectRunSettings.swift part by part. Where the line
     * goes directly into the project's main branch, the words name that branch: MainBranchCopyTest holds that half to the web, and
     * the pins here stop at the call, which takes the branch on every client. */
    @Test fun theStartsRowAndTheUndecidedLineAreTheSwiftsWords() {
        val suggestion = Json.parseToJsonElement("""{"line":"PROJECT_BRANCH","automatic":true,"maxConcurrentTasks":$count}""").jsonObject
        assertEquals("The coordinator asked · a project branch · at most $n at a time", StartProjectCopy.requestSummary(suggestion))
        assertEquals("The coordinator asked · directly into main · at most 1 at a time",
            StartProjectCopy.requestSummary(Json.parseToJsonElement("""{"line":"MAIN","automatic":false,"maxConcurrentTasks":1}""").jsonObject))
        // A request that names no line names none: the start card's one sentence (StartProject.landsWhenCommits), not "a project branch".
        assertEquals("The coordinator asked · Lands on the project’s branch when a task commits · at most $n at a time",
            StartProjectCopy.requestSummary(Json.parseToJsonElement("""{"automatic":true,"maxConcurrentTasks":$count}""").jsonObject))
        listOf("PageWords(l10n).rowAsked,", "settings.line.map { RunSettings.lineInSentence(\$0, main: main, l10n: l10n) }",
            "?? l10n.t(OrbitL10n.Projects.startNoLine),",
            "l10n.t(OrbitL10n.Projects.startRunAtMostAtATime, [\"count\": .number(settings.maxConcurrentTasks)]),", "].joined(separator: \" · \")",
        ).forEach { assertTrue("ProjectRunSettings.swift no longer says $it", page.contains(it)) }
        assertEquals("Tasks land on: decided when you start", RunSettings.undecidedLine(null))
        assertEquals("Tasks land on: decided when you start — the coordinator suggests a project branch", RunSettings.undecidedLine("PROJECT_BRANCH"))
        assertTrue(page.contains("\"\\(l10n.t(OrbitL10n.Projects.startRunTasksLandOn)): \\(words.lineDecidedAtStart)\""))
        assertTrue(page.contains("\"\\(decided) — \\(words.lineSuggested) \\(lineInSentence(suggested, main: main, l10n: l10n))\""))
    }

    /** The owner's own Start… is set by the default rule and is a card nobody asked for (`OwnerStartProjectSheet`). The main branch
     * the rule also carries is MainBranchCopyTest's, held to the web. */
    @Test fun theOwnersStartIsSetByTheDefaultRule() {
        listOf("let line = decided ?? (graph.map(planHasDependencies) == true ? .projectBranch : .main)",
            "maxConcurrentTasks: maxConcurrentTasks ?? 1,", "mergeCheckCommand: view?.mergeCheckCommand",
            "ProjectStartRequest(settings: settings, why: \"\", criteriaDigest: criteriaDigest)").forEach {
            assertTrue("ProjectRunSettings.swift no longer says $it", page.contains(it))
        }
    }
}
