package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject
import java.time.Duration
import java.time.Instant
import kotlin.math.roundToLong

private fun parseInstant(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }

/**
 * The landing whose runner stopped reporting, work that landed without the owner's confirmation, and the pause only the owner can lift,
 * as the coordinator's conversation draws them (A08-17; OrbitKit `ExceptionCards`, the browser's `ProjectProgressStatus.tsx`). The card
 * opens with what has to happen next in the server's own sentence (`requiredAction`) and who is already fixing it (`handledBy`); then the doors the server listed,
 * in three weights, the server's `primaryAction` first, each with the one line saying what pressing it does; then the facts of the
 * item's payload; and last the owner's own ending. Every word is a catalog message the browser draws by the same key
 * (`ExceptionCardsTest` reads the catalog, the web and OrbitKit).
 *
 * The row is the open-items read's own (`ProjectOpenItemRow`); actions and kinds keep the server's spelling.
 *
 * [ExceptionCardWords] draws them in the reader's language; [ExceptionCards] is the same words in English, which is what a test and
 * a caller with no language in scope get.
 */
open class ExceptionCardWords(val l10n: OrbitL10n) {
    protected fun t(key: String, args: Map<String, Any> = emptyMap()) = l10n.t(key, args)

    /** The landing baseline card's words, which an item carrying a baseline draws its facts from. */
    protected val landingCheck get() = LandingCheckWords(l10n)

    val escalatedTitle get() = t(Sessions.lineEscalated)
    val pauseTitle get() = t(Sessions.linePaused)
    /** Work that reached main without the owner's confirmation (§10.7, owner 2026-10-28) is theirs from birth and never escalates, so
     * its card wears its own kind word — the browser's `LANDED_STATUS_FALLBACK`. */
    val landedTitle get() = t(Sessions.lineLandedUnconfirmed)
    val provenance get() = t(Projects.projectFromOrbit)

    /** The word a card is headed by: a pause's, work that landed without the owner's confirmation, else an escalation's. */
    fun title(row: JsonObject): String = when (row.text("kind")) {
        "FUSE_PAUSED" -> pauseTitle
        "LANDED_WITHOUT_CONFIRMATION" -> landedTitle
        else -> escalatedTitle
    }
    /** Whether a row is drawn as the landed card (iOS `landedCardHere`): work that reached the branch without the owner's
     * confirmation, theirs, with no repair task on it. */
    fun landedCardHere(row: JsonObject): Boolean =
        row.text("kind") == "LANDED_WITHOUT_CONFIRMATION" && row.text("assignee") == "OWNER" && !fixing(row)

    /** Whether the landed card draws Accept: the server listed it. */
    fun landedAcceptable(row: JsonObject): Boolean = "ACCEPT" in drawn(row)

    /** Whether the landed card draws `Open task session`: the server listed it and the row names a session or a task. */
    fun landedSession(row: JsonObject): Boolean = "OPEN_TASK_SESSION" in drawn(row)

    /** A landed title — `Reached <branch> without your confirmation: <work>` — as its card's two lines, the status and the work. A
     * title that does not read that way is kept whole as the heading, under the kind word (iOS `landedTitleParts`). */
    fun landedTitleParts(title: String): Pair<String, String> {
        val parts = Regex("(Reached .+? without your confirmation): (.+)", RegexOption.DOT_MATCHES_ALL).matchEntire(title)
        return parts?.let { it.groupValues[1] to it.groupValues[2] } ?: (landedTitle to title)
    }

    /** What a card whose item the read no longer carries says about itself. */
    val gone get() = t(Projects.projectExceptionGone)

    // MARK: what has to happen next

    /** What a card opens with when the row names no next step and carries no sentence of its own. */
    val requiredActionFallback get() = t(Projects.projectRequiredActionFallback)

    /** The card's first sentence: the server's `requiredAction`, else the fact that opened the item, else the standing sentence. */
    fun requiredAction(row: JsonObject): String = row.text("requiredAction")?.takeIf { it.isNotBlank() }
        ?: row.text("detailLine")?.takeIf { it.isNotEmpty() } ?: requiredActionFallback

    /** One sentence per task filed as this item's fix, so a reader knows somebody is on it before weighing a press; null when none is. */
    fun handledByLine(row: JsonObject): String? = row.objects("handledBy").takeIf { it.isNotEmpty() }
        ?.joinToString(" · ") { t(Projects.projectCoordinatorFixing, mapOf("title" to it.text("title").orEmpty())) }

    // MARK: a live repair task (board card-ui-polish ①)

    /** The tag an item wears while a repair task filed for it is still live — OrbitKit's `fixingTag`, the browser's `FIXING_TAG`. */
    val fixingTag get() = t(Projects.projectTagFixing)
    /** The one line that replaces the server's sentence and the handled-by sentences, with nothing for the reader to do under it. */
    val beingFixedIn get() = t(Projects.projectBeingFixedIn)
    val fixingNothingForYou get() = t(Projects.projectFixingNothing)

    /** The repair tasks still working on an item: any whose state is not DONE or CANCELLED — the server's own test (`hasLiveFix`), so
     * the card and the sentence it replaces agree. */
    fun liveRepairs(row: JsonObject): List<JsonObject> = row.objects("handledBy").filter { it.text("state") != "DONE" && it.text("state") != "CANCELLED" }

    fun fixing(row: JsonObject): Boolean = liveRepairs(row).isNotEmpty()

    // MARK: the doors (mock 7, 方案 B)

    val openTaskSession get() = t(Projects.projectActionOpenTaskSession)
    /** The two landing doors (board v4 06, §4.6 X-E5): the way into the landing this item is about, and the press that ends a
     * timed-out attempt. */
    val openLanding get() = t(Projects.projectActionOpenLanding)
    val abandon get() = t(Projects.projectActionAbandon)
    /** §10.8's door (revision 29): the owner's answer to work that reached main without their confirmation. */
    val accept get() = t(Projects.projectActionAccept)
    private val actionLabels get() = mapOf("REVIEW" to t(Projects.projectActionReview), "ANSWER" to t(Projects.projectActionAnswer),
        "RESUME" to t(Projects.projectActionResume), "OPEN_COORDINATOR" to t(Projects.projectOpenCoordinator),
        "OPEN_TASK_SESSION" to openTaskSession, "OPEN_LANDING" to openLanding, "ABANDON" to abandon, "ACCEPT" to accept)
    private val actionConsequences get() = mapOf(
        "REVIEW" to t(Projects.projectWhyReview),
        "ANSWER" to t(Projects.projectWhyAnswer),
        "RESUME" to t(Projects.projectWhyResume),
        "OPEN_COORDINATOR" to t(Projects.projectWhyOpenCoordinator),
        "OPEN_TASK_SESSION" to t(Projects.projectWhyOpenTaskSession),
        "OPEN_LANDING" to t(Projects.projectWhyOpenLanding),
        "ABANDON" to t(Projects.projectWhyAbandon),
        "ACCEPT" to t(Projects.projectWhyAccept))
    /** J12's other half, for a claim Orbit cannot prove never pushed (a legacy claim, a v2 one that recorded a push, or a row that
     * predates the facts) — the browser's `ABANDON_MAY_HAVE_PUSHED`. */
    val abandonMayHavePushed get() = t(Projects.projectWhyAbandonMayHavePushed)
    val markHandledConsequence get() = t(Projects.projectWhyMarkHandled)

    /** What one door is called. Null for a door the browser has no label for, which is never drawn. */
    fun actionLabel(action: String): String? = actionLabels[action]

    /** The line under a door: for an ABANDON, J12's verdict on whether a push can be ruled out. */
    fun actionConsequence(row: JsonObject, action: String): String {
        if (action == "ABANDON") return if (ExceptionCards.pushIsImpossible(row.obj("lease"))) actionConsequences.getValue("ABANDON") else abandonMayHavePushed
        return actionConsequences[action].orEmpty()
    }

    /** Whether the row carries the address a press needs. [mergeCard] is the merge candidate whose card this conversation draws:
     * `Review` scrolls to that card, so it is drawn only where the card is. */
    fun addressed(row: JsonObject, action: String, mergeCard: String? = null): Boolean = when (action) {
        // Accept answers the item itself (§10.8).
        "ANSWER", "RESUME", "ACCEPT" -> true
        "REVIEW" -> row.text("promotionId") != null && row.text("promotionId") == mergeCard
        "OPEN_COORDINATOR" -> row.obj("delivery")?.text("sessionId") != null
        "OPEN_TASK_SESSION" -> row.text("sessionId") != null || row.text("taskId") != null
        // A reading door: the landing this item is about, which a row an older build opened names nowhere — then the door is not
        // drawn rather than pointed at nothing.
        "OPEN_LANDING" -> !row.text("landingSessionId").isNullOrEmpty()
        // The one job the item is about; a row that names none draws no Abandon.
        "ABANDON" -> !row.text("integrationJobId").isNullOrEmpty()
        else -> false
    }

    /** The doors a card draws: the server's own list, minus what this build cannot name and what the row carries no address for. */
    fun drawn(row: JsonObject, mergeCard: String? = null): List<String> =
        row.strings("actions").filter { actionLabel(it) != null && addressed(row, it, mergeCard) }

    /** The doors a card leads with, in order: the server's `primaryAction` when it lists it, else the way onto the work. */
    fun leadingDoors(row: JsonObject, actions: List<String>): List<String> {
        // §4.6 X-E5 is escalated at birth with ABANDON as its lead: a server that sends no primaryAction (an older build) still
        // leads with the one press that ends the attempt, and with nothing else.
        if (row.text("kind") == "LANDING_LEASE_EXPIRED") {
            val ending = actions.filter { it == "ABANDON" }
            if (ending.isNotEmpty()) return ending + actions.filter { it != "ABANDON" }
        }
        row.text("primaryAction")?.takeIf { it in actions }?.let { primary -> return listOf(primary) + actions.filter { it != primary } }
        return actions.filter { it == "OPEN_TASK_SESSION" }
    }

    /** The card's whole action row: the pair it leads with in their own order, then the rest of the server's list, quiet. [quiet] is a
     * repair task already on the item (board card-ui-polish ①, D1 = A): every door is a quiet link and none of them is the reader's
     * next step, so no door carries a consequence line. */
    fun presses(row: JsonObject, mergeCard: String? = null, quiet: Boolean = false): List<ExceptionCards.CardPress> {
        val actions = drawn(row, mergeCard)
        val leading = leadingDoors(row, actions)
        val primary = leading.firstOrNull()
        val secondary = leading.getOrNull(1)
        return (leading + actions.filter { it !in leading }).map { action ->
            ExceptionCards.CardPress(action, if (quiet) ExceptionCards.PressTier.LINK
                else if (action == primary) ExceptionCards.PressTier.PRIMARY
                else if (action == secondary) ExceptionCards.PressTier.SECONDARY
                else ExceptionCards.PressTier.LINK, actionLabel(action) ?: action, if (quiet) "" else actionConsequence(row, action))
        }
    }

    /** What the card draws: a pause's one Resume, prominent — a pause is a card of its own, not one of the three weights — and any
     * other item's [presses]. */
    fun cardPresses(row: JsonObject, mergeCard: String? = null): List<ExceptionCards.CardPress> =
        if (row.text("kind") != "FUSE_PAUSED") presses(row, mergeCard)
        else drawn(row).filter { it == "RESUME" }.map {
            ExceptionCards.CardPress(it, ExceptionCards.PressTier.PRIMARY, actionLabel(it) ?: it, actionConsequence(row, it))
        }

    /** The request a door sends, where it is one: the card's verb for it, which the catalogue grants from the same row. Null for a
     * door that only looks — the two ways onto the work, and `Review`. */
    fun verb(action: String): CardVerb? = when (action) {
        "RESUME" -> CardVerb.RESUME
        // OPEN_LANDING only looks (it opens a session), so it has no verb: the card opens it where it is pressed.
        "ABANDON" -> CardVerb.ABANDON
        "ACCEPT" -> CardVerb.ACCEPT
        else -> null
    }

    /** Where `Open task session` goes: the attempt that opened the item, else its task. */
    fun openTaskSessionLink(row: JsonObject): String? =
        row.text("sessionId")?.let { "orbit-session:$it" } ?: row.text("taskId")?.let { "orbit-task:$it" }

    // MARK: the owner's own ending

    val markHandled get() = t(Projects.projectMarkHandled)
    val markHandledTitle get() = t(Projects.projectMarkHandledTitle)
    val markHandledBody get() = t(Projects.projectMarkHandledBody)
    val markHandledReason get() = t(Projects.projectWhyNoLongerOpen)

    /** Whether the owner may close this item themselves: X-E5's silence alone, theirs to judge as dealt with (§4.6). */
    fun markable(row: JsonObject): Boolean = row.text("assignee") == "OWNER" && row.text("kind") == "LANDING_LEASE_EXPIRED"

    // What a refused press says, by the door it went through (the browser's headlines).
    val notMarkedHandled get() = t(Projects.projectItemNotClosed)
    val notResumed get() = t(Projects.projectNotResumed)
    val notAbandoned get() = t(Projects.projectAbandonFailed)
    val notAccepted get() = t(Projects.projectAcceptFailed)

    /** The headline a refusal of [verb] is said under, ahead of the server's reason; null for a verb this card does not press. */
    fun refusalHeadline(verb: CardVerb): String? = when (verb) {
        CardVerb.MARK_HANDLED -> notMarkedHandled
        CardVerb.RESUME -> notResumed
        CardVerb.ABANDON -> notAbandoned
        CardVerb.ACCEPT -> notAccepted
        else -> null
    }

    // MARK: the coordinator's handling (§4.7 H1)

    /** The rows a card draws while a rerun or an observation it asked for is in flight: what is running, and the reason given for it. */
    val handlingLabel get() = t(Projects.projectTagHandling)
    val reasonLabel get() = t(Projects.projectFactReason)
    /** The fold under a long value, and the line that opens it again. */
    val showLess get() = t(Common.showLess)
    val showDetails get() = t(Projects.taskStartShowDetails)
    val chatAboutThis get() = t(Sessions.ownerRequestChat)
    val back get() = t(Common.back)

    /** "Observing main…": an observation lands nothing and re-runs nothing, it only looks (§10.8), so it says its own words. */
    fun observing(branch: String) = t(Projects.projectObserving, mapOf("branch" to branch))

    /** §4.7 H1 in one line (the browser's `handlingLine`): which rerun, which generation, where it is and since when it was asked —
     * "the rerun of the landing — generation 3 is queued · asked 2m ago" — and for an observation, "Observing main… — running · asked
     * 2m ago". [main] is the project's main branch by name: an observation only ever handles work not seen there. Null when nothing
     * is handling the item. */
    fun handlingLine(row: JsonObject, now: Instant = Instant.now(), main: String = "main"): String? {
        val handling = row.obj("handling") ?: return null
        val running = handling.text("state") == "RUNNING"
        val asked = ago(handling.text("startedAt"), now)
        if (handling.text("jobKind") == "OBSERVE_LANDING")
            return t(if (running) Projects.projectHandlingObservingRunning else Projects.projectHandlingObservingQueued,
                mapOf("line" to observing(main), "ago" to asked))
        val check = handling.text("jobKind")?.let { it == "CHECK_PROMOTION" } ?: (row.text("promotionId") != null)
        val rerun = if (check) t(Projects.projectRerunMerge, mapOf("branch" to main)) else t(Projects.projectRerunLanding)
        return t(if (running) Projects.projectHandlingRunning else Projects.projectHandlingQueued,
            mapOf("rerun" to rerun, "generation" to handling.number("generation").toString(), "ago" to asked))
    }

    /** The reason the rerun or observation was asked for, as its asker gave it; null when nothing is handling the item. */
    fun handlingReason(row: JsonObject): String? = row.obj("handling")?.text("reason")?.takeIf { it.isNotBlank() }

    /** The browser's `ago`: "just now" under ten seconds, then "12m ago", in the reader's language (`SpanWords.ago`). */
    private fun ago(iso: String?, now: Instant): String {
        val at = parseInstant(iso) ?: return if (iso == null) t(Projects.watchNever) else t(Common.unknown)
        val seconds = Duration.between(at, now).seconds
        return SpanWords.ago(if (seconds < 10) "just now" else "${BackgroundWakeCard.duration(seconds)} ago", l10n)
    }

    // MARK: the heading and the footer

    /** The heading of an item whose title is not it: a failing landing baseline's, and X-E5's. */
    fun heading(row: JsonObject): String? {
        if (row.obj("baseline") != null)
            return landingCheck.title(row.obj("facts")?.text("targetRef")?.removePrefix("refs/heads/") ?: t(Projects.projectTheProjectBranch))
        // §4.6 X-E5 (revision 23): the item is escalated at birth, so its heading
        // is the fact it is about — how long the claim has been silent, counted from the last report the runner made (board v4 06).
        if (row.text("kind") == "LANDING_LEASE_EXPIRED") {
            val silent = leaseSilentMinutes(row)
            return if (silent == null) t(Projects.projectYoursNoReport)
            else t(Projects.projectYoursNoReportFor, mapOf("count" to silent))
        }
        return null
    }

    /** The card's first line: its [heading], or its own title. */
    fun headingLine(row: JsonObject): String = heading(row) ?: row.text("title").orEmpty()

    /** What escalated, under a heading that is not the title; null when the heading is the title. */
    fun subject(row: JsonObject): String? = if (heading(row) == null) null else row.text("title")

    /** The minutes the claim had been silent when the item was opened — the server's own count, off the two instants the row carries.
     * Nil when the row predates the facts. */
    fun leaseSilentMinutes(row: JsonObject): Int? {
        val lease = row.obj("lease") ?: return null
        val reported = lease.text("lastReportAt")?.let(::parseInstant) ?: return null
        val opened = (row.text("escalatedAt") ?: row.text("waitingSince"))?.let(::parseInstant) ?: return null
        return maxOf(1, Duration.between(reported, opened).seconds.toInt() / 60)
    }

    /** How long it has been waiting. */
    fun waited(row: JsonObject, now: Instant = Instant.now()): String =
        parseInstant(row.text("waitingSince"))?.let { span(Duration.between(it, now)) } ?: t(Projects.projectAWhile)

    /** "Owner: you · waiting 2h 10m". */
    fun ownerLine(row: JsonObject, now: Instant = Instant.now()): String {
        val waiting = t(Projects.projectWaited, mapOf("span" to waited(row, now)))
        return t(Projects.projectOwnerYou, mapOf("waited" to waiting))
    }

    private fun span(duration: Duration) = SpanWords.span(BackgroundWakeCard.duration(duration.seconds), l10n)

    // MARK: the fact block (§7.5, mock 5)

    val taskLabel get() = t(Projects.projectFactTask)
    val intoLabel get() = t(Projects.projectFactInto)
    // §4.6 X-E5's lease block (board v4 06 c): the claim the item is about, in three rows.
    val landingFactLabel get() = t(Projects.projectFactLanding)
    val runnerFactLabel get() = t(Projects.projectFactRunner)
    val stepFactLabel get() = t(Projects.projectFactStep)
    /** The landing line's phase words, which `ProjectPage.phaseWords` names too; a lease row wears the same ones. */
    private fun phaseWords(main: String) = mapOf("FETCH" to t(Sessions.projectPhaseFetching),
        "MAIN_SYNC" to t(Sessions.projectPhaseSyncing, mapOf("branch" to main)), "REBASE" to t(Sessions.projectPhaseRebasing),
        "MERGE" to t(Sessions.projectPhaseMerging), "CHECK" to t(Sessions.projectPhaseChecking),
        "VERIFY" to t(Projects.projectPhaseVerifying), "PUSH" to t(Sessions.projectPhasePushing))
    val theRunnerWord get() = t(Projects.projectLeaseTheRunner)
    val nothingLandedWord get() = t(Projects.projectFactNothingLanded)

    /** The rows of the item's payload, in the browser's order (`ItemFactRows`), field for field. X-E5 draws the claim it is about in
     * three rows instead of the item's sentence; an item an older build opened carries no lease and keeps that sentence. */
    fun facts(row: JsonObject): ExceptionCards.Facts {
        row.obj("baseline")?.let { baseline -> return ExceptionCards.Facts.Rows(listOf(
            ExceptionCards.FactRow("", landingCheck.baselineBody),
            ExceptionCards.FactRow(landingCheck.held, row.strings("heldTaskIds").size.toString()),
            ExceptionCards.FactRow(landingCheck.upstream, baseline.text("upstreamSha").orEmpty(), mono = true),
            ExceptionCards.FactRow(landingCheck.tip, baseline.text("targetSha").orEmpty(), mono = true),
            ExceptionCards.FactRow(landingCheck.baseline, baseline.text("mergeTreeSha").orEmpty(), mono = true),
            ExceptionCards.FactRow(landingCheck.label, baseline.obj("check")?.text("command").orEmpty(), mono = true),
            ExceptionCards.FactRow("", landingCheck.resumes))) }

        if (row.text("kind") == "LANDING_LEASE_EXPIRED") row.obj("lease")?.let { return ExceptionCards.Facts.Rows(leaseFacts(row, it)) }
        val facts = row.obj("facts") ?: return ExceptionCards.Facts.DetailLine(row.text("detailLine").orEmpty())
        val rows = mutableListOf<ExceptionCards.FactRow>()
        facts.obj("task")?.text("title")?.let { rows += ExceptionCards.FactRow(taskLabel, it) }
        facts.text("targetRef")?.let { ref ->
            // The branch by its name: `refs/heads/main` is the server's spelling, not a person's.
            var into = ref.removePrefix("refs/heads/")
            facts.text("targetSha")?.let { into += " " + t(Projects.projectFactAt, mapOf("sha" to it.take(7))) }
            if (facts.flag("nothingLanded")) into += " · " + nothingLandedWord
            rows += ExceptionCards.FactRow(intoLabel, into)
        }
        return ExceptionCards.Facts.Rows(rows)
    }

    /** §4.6 X-E5's three rows: which landing on which runner and since when, and where the runner had got to (board v4 06 c). */
    private fun leaseFacts(row: JsonObject, lease: JsonObject): List<ExceptionCards.FactRow> {
        val rows = mutableListOf<ExceptionCards.FactRow>()
        val generation = lease.number("generation")?.let { t(Projects.projectLeaseGeneration, mapOf("generation" to it)) }
        val landing = listOfNotNull(row.obj("facts")?.obj("task")?.text("title"), generation).joinToString(" · ")
        if (landing.isNotEmpty()) rows += ExceptionCards.FactRow(landingFactLabel, landing)
        fun clock(at: String?): String? = parseInstant(at)?.let { instant ->
            val time = instant.atZone(java.time.ZoneId.systemDefault())
            "%02d:%02d".format(time.hour, time.minute)
        }
        val runner = listOfNotNull(lease.text("runner") ?: theRunnerWord,
            lease.text("lastReportAt")?.let(::clock)?.let { t(Projects.projectLeaseLastReport, mapOf("time" to it)) },
            lease.text("leaseExpiredAt")?.let(::clock)?.let { t(Projects.projectLeaseExpired, mapOf("time" to it)) }).joinToString(" · ")
        if (runner.isNotEmpty()) rows += ExceptionCards.FactRow(runnerFactLabel, runner)
        // The M is the job kind's most rounds per claim (§7.2 V6), never `checkCount`: the two merge kinds have one round and name none.
        val round = lease.number("round")?.let { n ->
            if (lease.text("jobKind") == "LAND_TASK")
                t(Projects.projectLivenessRoundOf, mapOf("round" to n, "total" to ExceptionCards.landTaskRoundsPerClaim))
            else t(Projects.projectLivenessRound, mapOf("round" to n))
        }
        // The step in the landing line's own words where the phase has one, else the server's step word (iOS `leaseFacts`).
        val step = listOfNotNull(lease.text("phase")?.let { phaseWords("main")[it] } ?: lease.text("step"),
            lease.text("claimGeneration")?.let { t(Projects.projectLivenessClaim, mapOf("claim" to it)) }, round).joinToString(" · ")
        if (step.isNotEmpty()) rows += ExceptionCards.FactRow(stepFactLabel, step)
        return rows
    }
}

/** The card's words in English, and everything about it that is not words: the shapes its rows and presses are drawn in, and the
 * ceilings its doors carry. */
object ExceptionCards : ExceptionCardWords(OrbitL10n(UiLanguage.EN)) {
    /** The exceptions a project's coordinator always handles (the server's `COORDINATOR_EXCEPTION_KINDS`): never the owner's card. */
    val coordinatorKinds = setOf("TASK_FAILED", "INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR", "DELIVERY_REVIEW",
        "LANDING_UNOBSERVED")

    /** The three weights a press is drawn in: the step this kind of exception asks for, the other way to take it, and the quiet rest. */
    enum class PressTier { PRIMARY, SECONDARY, LINK }

    /** One press: the server's action, its weight, what it is called and the line under it saying what pressing it does. */
    data class CardPress(val action: String, val tier: PressTier, val label: String, val consequence: String)

    /** J12's rule (contract §4.6 revision 23 E1): a `CHECK_PROMOTION` never pushes, and a v2 claim that never recorded a PUSH proves
     * none happened. A legacy claim reports only between steps, so its silence proves nothing — nor does a row without facts. */
    fun pushIsImpossible(lease: JsonObject?): Boolean =
        lease?.text("jobKind") == "CHECK_PROMOTION" || (lease?.text("progressProtocol") == "v2" && lease?.flag("pushReported") == false)

    /** The English halves of `projectOwnerYou`, `projectLeaseGeneration`, `…LastReport` and `…Expired`, which the card draws as
     * whole catalog sentences. Nothing is drawn from these: iOS keeps the same words (`OwnerItemCards.ownerPrefix`,
     * `generationWord`, …) and `ExceptionCardsTest` compares the two clients' word lists by them. */
    const val ownerPrefix = "Owner: you"
    const val generationWord = "generation"
    const val lastReportWord = "last report"
    const val leaseExpiredWord = "lease expired"

    /** The door's own ceiling (`MAX_OPEN_ITEM_RESOLUTION_NOTE`). */
    const val markHandledMaxLength = 2_000
    /** The most rounds one claim of a `LAND_TASK` can run: the M of "round N of M" (§7.2 V6) — the first round plus up to two refetches
     * when the push loses a race (contract J5, appendix A-Q5; runner-go `integrate.go` `integrationRefetchRounds + 1`). iOS
     * `ProjectPage.landTaskRoundsPerClaim`. Here because core is what this card and the app's landing head and page both reach. */
    const val landTaskRoundsPerClaim = 3

    /** How one run of a fact's value is drawn: the card's prose, or the machine's own words (mono). */
    enum class Face { PLAIN, MONO }
    data class Run(val text: String, val face: Face = Face.PLAIN)

    /** One fact: a label and its value in the runs it is drawn in. */
    data class FactRow(val label: String, val runs: List<Run>) {
        constructor(label: String, value: String, mono: Boolean = false) : this(label, listOf(Run(value, if (mono) Face.MONO else Face.PLAIN)))
        val value: String get() = runs.joinToString("") { it.text }
    }

    /** What the card draws for the item's facts: the payload's rows, or — for a row whose payload this build cannot read — the
     * server's own sentence, as the card drew it before the rows existed. */
    sealed interface Facts {
        data class DetailLine(val line: String) : Facts
        data class Rows(val rows: List<FactRow>) : Facts
    }

    /** How long a check took, as the browser's `checkDuration` rounds it: "48s", "6m 12s", "1h 4m". */
    fun checkDuration(ms: Double): String {
        val seconds = maxOf(0L, (ms / 1_000).roundToLong())
        val h = seconds / 3_600; val m = (seconds % 3_600) / 60; val s = seconds % 60
        if (h > 0) return if (m > 0) "${h}h ${m}m" else "${h}h"
        if (m > 0) return if (s > 0) "${m}m ${s}s" else "${m}m"
        return "${s}s"
    }
}
