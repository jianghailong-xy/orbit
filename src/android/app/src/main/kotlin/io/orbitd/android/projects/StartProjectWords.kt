package io.orbitd.android.projects

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.text
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The start card's words (OrbitKit `StartProject`, web lib/projectStart.ts) in the reader's language. [StartProjectCopy] is these in
 * English, beside the card's rules; a view draws `StartProjectWords(LocalOrbitL10n.current)`.
 */
open class StartProjectWords(val l10n: OrbitL10n) {
    protected fun t(key: String, args: Map<String, Any> = emptyMap()) = l10n.t(key, args)

    val title get() = t(Projects.startProjectTitle)
    val readyToStart get() = t(Projects.startReadyToStart)
    val doneWhen get() = t(Projects.startDoneWhen)
    val plan get() = t(Projects.startPlan)
    val howItRuns get() = t(Projects.startHowItRuns)
    val viewTasks get() = t(Projects.startViewTasks)
    /** Beside it, while the plan is listed by level: the project page's task graph, full screen. */
    val taskGraph get() = t(Projects.startTaskGraph)
    val action get() = t(Projects.startProjectAction)
    val nobodyAsked get() = t(Projects.startNobodyAsked)
    val noCoordinatorYet get() = t(Projects.startNoCoordinatorYet)
    val coordinator get() = t(Projects.startCoordinator)
    val more get() = t(Projects.startMore)
    val less get() = t(Projects.startLess)
    val notRecorded get() = t(Projects.startNotRecorded)
    val requestGone get() = t(Projects.startRequestGone)
    val opensCoordinator get() = t(Projects.startOpensCoordinator)
    val now get() = t(Projects.startNow)
    val you get() = t(Projects.startYou)
    val notStarted get() = t(Projects.startNotStarted)
    val rowAsked get() = t(Projects.startRowAsked)
    val rowOwn get() = t(Projects.startRowOwn)
    val rowNotAsked get() = t(Projects.startRowNotAsked)
    val coordinatorAsked get() = t(Projects.startCoordinatorAsked)
    val showLess get() = t(Common.showLess)
    fun readAll(count: Int) = t(Projects.confirmReadAll, mapOf("count" to count))
    /** `AcceptanceConfirmations.staleExplanation(nil)`: the seal could not be read, so no press is offered. */
    val unreadSeal get() = t(Projects.confirmUnreadExplanation)
    /** `CriteriaDecisions.shortSeal`: enough to tell two seals apart. */
    fun shortSeal(seal: String) = if (seal.isEmpty()) t(Sessions.approvalReceiptSealUnreadable) else seal.take(12)

    fun doneWhenHead(count: Int) = t(Projects.startDoneWhenHead, mapOf("count" to count))
    /** "Plan · 12 tasks in 7 levels": the levels only when there are more than one. */
    fun planHead(count: Int, levels: Int = 1): String =
        if (levels > 1) t(Projects.startPlanHeadLevels, mapOf("count" to count, "levels" to levels.toString()))
        else t(Projects.startPlanHead, mapOf("count" to count))
    /** "The coordinator asked 56m ago"; a time the clock cannot say is the words alone. */
    fun askedLine(ago: String?) = ago?.let { t(Projects.startAskedLine, mapOf("ago" to it)) } ?: coordinatorAsked
    fun nobodyAskedLine(hasCoordinator: Boolean) = if (hasCoordinator) nobodyAsked else "$nobodyAsked · $noCoordinatorYet"
    fun explanation(count: Int) = t(Projects.startExplanation, mapOf("count" to count.toString()))
    /** What pressing Start does: who it opens, what starts at once, what it confirms — the seal left out when it opens a coordinator. */
    fun barCaption(opensCoordinator: Boolean, startsNow: List<String>, criteria: Int, seal: String): String {
        val parts = buildList {
            if (opensCoordinator) add(t(Projects.startBarOpensCoordinator))
            if (startsNow.isNotEmpty()) add(t(Projects.startBarStartsNow, mapOf("tasks" to joinAnd(startsNow))))
            add(t(Projects.startBarConfirms, mapOf("count" to criteria)))
            if (!opensCoordinator) add(t(Projects.startBarSeal, mapOf("seal" to seal)))
        }
        val line = parts.joinToString(" · ")
        return line.take(1).uppercase() + line.drop(1)
    }
    /** "A, B and C". */
    fun joinAnd(words: List<String>) = if (words.size <= 1) words.firstOrNull().orEmpty()
        else "${words.dropLast(1).joinToString(t(Sessions.ownerRequestListSeparator))}${t(Sessions.ownerRequestListLast)}${words.last()}"

    // The footnote under How it runs.
    val changeLater get() = t(Projects.startChangeLater)
    // The approved board's footnote (docs/mocks/all-projects-automatic ③), web's START_SETTINGS_SUGGESTED and START_CHANGE_THEM_LATER.
    val settingsSuggested get() = t(Projects.startSettingsSuggested)
    val changeThemLater get() = t(Projects.startChangeThemLater)
    /** Request with no line (web `START_NO_LINE`). */
    val landsWhenATaskCommits get() = t(Projects.startNoLine)
    /** Whose settings these are: the coordinator's suggestion when one asked. Every project is Automatic, so it no longer names it. */
    fun howItRunsNote(asked: Boolean): String = t(if (asked) Projects.startSettingsSuggestedNote else Projects.startChangeLater)
    /** How a start's record says what it was pressed with, in one read-only line: "project/cards · Main branch: main ·
     * At most 2 tasks at a time". [branch] is the project branch, named when tasks land on it. */
    fun settingsLine(draft: StartProjectCopy.Draft, branch: String): String = listOfNotNull(
        when (draft.line) { null -> landsWhenATaskCommits; "MAIN" -> RunSettings.lineMain(draft.main, l10n); else -> branch },
        draft.upstream?.let { "${t(Projects.startRunMainBranch)}: $it" },
        "${t(Projects.startRunAtMost)} ${draft.maxConcurrentTasks} ${RunSettings.tasksAtATime(draft.maxConcurrentTasks, l10n)}",
    ).joinToString(" · ")

    // What still comes to the owner once the project starts.
    val comesToYou get() = t(Projects.startComesToYou)
    val youConfirm get() = t(Projects.startYouConfirm)
    val eachMergeIntoMain get() = eachMergeInto(RunSettings.defaultMainBranch)
    /** The one above, said of the project's main branch. */
    fun eachMergeInto(main: String) = t(Projects.startEachMergeInto, mapOf("main" to main))
    val criteriaChanges get() = t(Projects.startCriteriaChanges)
    fun tasksYouConfirm(count: Int) = t(Projects.startTasksYouConfirm, mapOf("count" to count.toString()))
    fun problemsUnresolved(within: String) = t(Projects.startProblemsUnresolved, mapOf("within" to within))
    /** An escalation window as the list says it: "30 min", "2 h". */
    fun within(seconds: Int) = if (seconds < 3600) t(Projects.startWithinMinutes, mapOf("count" to max(1, (seconds / 60.0).roundToInt()).toString()))
        else t(Projects.startWithinHours, mapOf("count" to (seconds / 3600.0).roundToInt().toString()))
    /** What still comes to the owner, listed (`StartProject.comesToYou`, web `startComesToYou`); the merges name the project's main
     * branch. Only a main line's merges ask the owner: an agent that pushes its own work to main ([deliveryMode] AGENT_PUSH) asks nobody
     * to merge it (§10.5 O-L2), and a request with no line decides nothing about merging. */
    fun comesToYou(line: String?, ownerConfirmed: List<StartProjectCopy.NamedTask>, escalationSeconds: Int,
        main: String = RunSettings.defaultMainBranch, deliveryMode: String? = null): List<StartProjectCopy.ComesToYouItem> {
        val confirms = if (ownerConfirmed.size > 3) listOf(StartProjectCopy.ComesToYouItem(tasksYouConfirm(ownerConfirmed.size)))
            else ownerConfirmed.map { StartProjectCopy.ComesToYouItem("${it.label} · ${it.title}", youConfirm) }
        val merges = if (line == "MAIN" && deliveryMode != "AGENT_PUSH") listOf(StartProjectCopy.ComesToYouItem(eachMergeInto(main))) else emptyList()
        return confirms + merges + StartProjectCopy.ComesToYouItem(criteriaChanges) +
            StartProjectCopy.ComesToYouItem(problemsUnresolved(within(escalationSeconds)))
    }
    fun inParallel(count: Int) = t(Projects.startInParallel, mapOf("count" to count.toString()))

    // The review surface (docs/design/start-card-system.md, sections 3 to 6).
    /** Under the review's title, as web's dialog and the iOS sheet carry it. */
    val fromOrbit get() = t(Projects.doneFromOrbit)
    /** At the foot of the one-column plan preview: a press anywhere on it opens the whole graph (web `START_OPEN_WHOLE_GRAPH`). */
    val openWholeGraph get() = t(Projects.startOpenWholeGraph)
    /** The pannable graph's chip ends with this, after the graph's own tally. */
    val zoomOutForWholePlan get() = t(Projects.startZoomOutForWholePlan)
    /** What the control that opens the full-screen graph says to a screen reader. */
    val openGraphLabel get() = t(Projects.startOpenWholeGraphLabel)

    /** A row's name and its current value, as the row shows them — null for the two rows that are not a name and a value. */
    fun settingRow(row: StartProjectCopy.SettingRow, draft: StartProjectCopy.Draft): Pair<String, String>? = when (row) {
        StartProjectCopy.SettingRow.COORDINATOR, StartProjectCopy.SettingRow.NO_LINE -> null
        StartProjectCopy.SettingRow.LINE -> t(Projects.startRunTasksLandOn) to
            (if (draft.line == "MAIN") RunSettings.lineMain(draft.main, l10n) else t(Projects.startRunLineProjectBranch))
        StartProjectCopy.SettingRow.DELIVERY -> t(Projects.startRunDelivery) to
            t(if (draft.agentPushes) Projects.startRunDeliveryAgentPush else Projects.startRunDeliveryPlatform)
        StartProjectCopy.SettingRow.MAIN_BRANCH -> t(Projects.startRunMainBranch) to draft.main
        StartProjectCopy.SettingRow.AT_MOST -> t(Projects.startRunAtMost) to t(Projects.startRunCountAtATime, mapOf("count" to draft.maxConcurrentTasks))
    }

    /** The request's row: who asked and what it suggests — directly into the main branch the start opens with ([StartProjectCopy.startMainBranch]),
     * which a page holding no integration read takes from the suggestion alone. A request that names no line says so in the start
     * card's own sentence ([landsWhenATaskCommits]), never "a project branch". */
    fun requestSummary(settings: JsonObject, main: String = RunSettings.mainBranchName(settings.text("upstreamRef"))) = listOf(rowAsked,
        settings.text("line")?.let { RunSettings.lineInSentence(it, main, l10n) } ?: landsWhenATaskCommits,
        t(Projects.startRunAtMostAtATime, mapOf("count" to (settings.number("maxConcurrentTasks") ?: 1).toString()))).joinToString(" · ")

    fun staleExplanation(standing: StartProjectCopy.Standing) = when (standing) {
        StartProjectCopy.Standing.LIVE -> null
        StartProjectCopy.Standing.GONE -> requestGone
        StartProjectCopy.Standing.UNREAD -> unreadSeal
    }
}
