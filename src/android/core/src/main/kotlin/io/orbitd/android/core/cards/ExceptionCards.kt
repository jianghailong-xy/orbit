package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import java.time.Duration
import java.time.Instant
import kotlin.math.roundToLong

/** The doors a card may lead with; the rest only look or only stop, and are drawn quiet. */
private val leadingActions = setOf("OPEN_TASK_SESSION", "RETRY", "ASK_COORDINATOR_AGAIN")

/** The next step a kind asks for where the design names one; any other kind keeps the server's order. */
private val kindNextStep = mapOf("INTEGRATION_CONFLICT" to "OPEN_TASK_SESSION", "INTEGRATION_CHECK_FAILED" to "OPEN_TASK_SESSION",
    "TASK_FAILED" to "RETRY")

/** The kinds the owner closes by hand (the server's `HAND_CLOSABLE_RESOLUTIONS`, OrbitKit's `handClosableKinds`): a delivery
 * review among them, and X-E5's silence, theirs to judge as dealt with (§4.6). */
private val handClosableKinds = setOf("INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR", "TASK_FAILED", "DELIVERY_REVIEW",
    "LANDING_LEASE_EXPIRED")

/** The kinds the card draws once they are the owner's by escalation, a hand-over, an ended or missing coordinator. A failed
 * chain's 3rd failure, a silent landing claim, and a failing landing baseline keep cards of their own. */
private val whoFixesKinds = setOf("INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR", "TASK_FAILED", "DELIVERY_REVIEW")

private fun parseInstant(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }

private fun boolOf(row: JsonObject, key: String): Boolean? = (row[key] as? JsonPrimitive)?.booleanOrNull

/**
 * The exception that became the owner's without anybody asking, and the pause only they can lift, as the coordinator's conversation
 * draws them (A08-17; OrbitKit `ExceptionCards`, the browser's `ProjectProgressStatus.tsx`). The card opens with what has to happen
 * next in the server's own sentence (`requiredAction`) and who is already fixing it (`handledBy`); then the doors the server listed,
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
    /** RETRY's two names: a task's landing (or a failed task's run) again, and a merge candidate's check again. */
    val retry get() = t(Common.retry)
    val rerunCheck get() = t(Projects.projectActionRerunCheck)
    /** §10.8's two doors (revision 29): the owner's answer to work that reached main without their confirmation, and another look at
     * the line — on work not seen there, and on the item a project's failing observations open. */
    val accept get() = t(Projects.projectActionAccept)
    val observeAgain get() = t(Projects.projectActionObserve)
    /** The browser's `ACTION_LABEL`, key for key. */
    private val actionLabels get() = mapOf("REVIEW" to t(Projects.projectActionReview), "ANSWER" to t(Projects.projectActionAnswer),
        "RESUME" to t(Projects.projectActionResume), "OPEN_COORDINATOR" to t(Projects.projectOpenCoordinator),
        "OPEN_TASK_SESSION" to openTaskSession, "RETRY" to retry, "CANCEL_TASK" to t(Projects.projectActionCancelTask),
        "ASK_COORDINATOR_AGAIN" to t(Projects.projectActionAskAgain), "OPEN_LANDING" to openLanding, "ABANDON" to abandon,
        "ACCEPT" to accept, "OBSERVE" to observeAgain)
    /** The browser's `ACTION_CONSEQUENCE_KEYS`, key for key. */
    private val actionConsequences get() = mapOf(
        "REVIEW" to t(Projects.projectWhyReview),
        "ANSWER" to t(Projects.projectWhyAnswer),
        "RESUME" to t(Projects.projectWhyResume),
        "OPEN_COORDINATOR" to t(Projects.projectWhyOpenCoordinator),
        "OPEN_TASK_SESSION" to t(Projects.projectWhyOpenTaskSession),
        "RETRY" to t(Projects.projectWhyRetry),
        "CANCEL_TASK" to t(Projects.projectWhyCancelTask),
        "ASK_COORDINATOR_AGAIN" to t(Projects.projectWhyAskAgain),
        "OPEN_LANDING" to t(Projects.projectWhyOpenLanding),
        "ABANDON" to t(Projects.projectWhyAbandon),
        "ACCEPT" to t(Projects.projectWhyAccept),
        "OBSERVE" to t(Projects.projectWhyObserve))
    val promotionRetryConsequence get() = t(Projects.projectWhyPromotionRetry)
    val taskRunAgainConsequence get() = t(Projects.projectWhyTaskRunAgain)
    /** J12's other half, for a claim Orbit cannot prove never pushed (a legacy claim, a v2 one that recorded a push, or a row that
     * predates the facts) — the browser's `ABANDON_MAY_HAVE_PUSHED`. */
    val abandonMayHavePushed get() = t(Projects.projectWhyAbandonMayHavePushed)
    val markHandledConsequence get() = t(Projects.projectWhyMarkHandled)

    /** What one door is called: a RETRY on a row that names a merge candidate re-runs that candidate's check. Null for a door the
     * browser has no label for, which is never drawn. */
    fun actionLabel(row: JsonObject, action: String): String? =
        if (action == "RETRY" && row.text("promotionId") != null) rerunCheck else actionLabels[action]

    /** The line under a door: for a RETRY, the candidate's re-check, a failed task's run again, or a landing queued again; for an
     * ABANDON, J12's verdict on whether a push can be ruled out. */
    fun actionConsequence(row: JsonObject, action: String): String {
        if (action == "RETRY") {
            if (row.text("promotionId") != null) return promotionRetryConsequence
            if (row.text("kind") == "TASK_FAILED") return taskRunAgainConsequence
        }
        if (action == "ABANDON") return if (ExceptionCards.pushIsImpossible(row.obj("lease"))) actionConsequences.getValue("ABANDON") else abandonMayHavePushed
        return actionConsequences[action].orEmpty()
    }

    /**
     * Which of RETRY's three doors this row's press goes through (`open-item-doors.ts`): a failed task runs again (`task-start`,
     * `POST tasks/:id/execute`); a row that names a merge candidate re-runs that candidate's check (`integration-retry-promotion`,
     * `POST projects/:id/promotions/:promotionId/integration/retry`); any other row queues its task's landing again
     * (`integration-retry-task`, `POST projects/:id/tasks/:taskId/integration/retry`). Null when the row carries no address for it.
     */
    fun retryVerb(row: JsonObject): CardVerb? = when {
        row.text("kind") == "TASK_FAILED" -> if (row.text("taskId") != null) CardVerb.RETRY_TASK else null
        row.text("promotionId") != null -> CardVerb.RERUN_CHECK
        row.text("taskId") != null -> CardVerb.RETRY_INTEGRATION
        else -> null
    }

    /** Whether the row carries the address a press needs. [mergeCard] is the merge candidate whose card this conversation draws:
     * `Review` scrolls to that card, so it is drawn only where the card is. */
    fun addressed(row: JsonObject, action: String, mergeCard: String? = null): Boolean = when (action) {
        // Accept answers the item itself; Observe again is the project's door, onto the line the card's project names (§10.8).
        "ASK_COORDINATOR_AGAIN", "ANSWER", "RESUME", "ACCEPT", "OBSERVE" -> true
        "RETRY" -> row.text("taskId") != null || row.text("promotionId") != null
        "CANCEL_TASK" -> row.text("taskId") != null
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
        row.strings("actions").filter { actionLabel(row, it) != null && addressed(row, it, mergeCard) }

    /** The doors a card leads with, in order: the server's `primaryAction` when it lists it, else the step the kind asks for — or,
     * on an item that has become the owner's, the way back to the coordinator — then the same step taken another way. */
    fun leadingDoors(row: JsonObject, actions: List<String>): List<String> {
        // §4.6 X-E5 is escalated at birth with ABANDON as its lead: a server that sends no primaryAction (an older build) still
        // leads with the one press that ends the attempt, and with nothing else.
        if (row.text("kind") == "LANDING_LEASE_EXPIRED") {
            val ending = actions.filter { it == "ABANDON" }
            if (ending.isNotEmpty()) return ending + actions.filter { it != "ABANDON" }
        }
        row.text("primaryAction")?.takeIf { it in actions }?.let { primary -> return listOf(primary) + actions.filter { it != primary } }
        val leading = actions.filter { it in leadingActions }
        val next = if (row.text("assignee") == "OWNER") "ASK_COORDINATOR_AGAIN" else kindNextStep[row.text("kind")]
        if (next == null || next !in leading) return leading
        return listOf(next) + leading.filter { it != next }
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
                else ExceptionCards.PressTier.LINK, actionLabel(row, action) ?: action, if (quiet) "" else actionConsequence(row, action))
        }
    }

    /** What the card draws: a pause's one Resume, prominent — a pause is a card of its own, not one of the three weights — and any
     * other item's [presses]. */
    fun cardPresses(row: JsonObject, mergeCard: String? = null): List<ExceptionCards.CardPress> =
        if (row.text("kind") != "FUSE_PAUSED") presses(row, mergeCard)
        else drawn(row).filter { it == "RESUME" }.map {
            ExceptionCards.CardPress(it, ExceptionCards.PressTier.PRIMARY, actionLabel(row, it) ?: it, actionConsequence(row, it))
        }

    /** The request a door sends, where it is one: the card's verb for it, which the catalogue grants from the same row. Null for a
     * door that only looks — the two ways onto the work, and `Review`. */
    fun verb(row: JsonObject, action: String): CardVerb? = when (action) {
        "ASK_COORDINATOR_AGAIN" -> CardVerb.RETURN_COORDINATOR
        "RETRY" -> retryVerb(row)
        "CANCEL_TASK" -> CardVerb.CANCEL_TASK
        "RESUME" -> CardVerb.RESUME
        // OPEN_LANDING only looks (it opens a session), so it has no verb: the card opens it where it is pressed.
        "ABANDON" -> CardVerb.ABANDON
        "ACCEPT" -> CardVerb.ACCEPT
        "OBSERVE" -> CardVerb.OBSERVE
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
    /** The dialog the card's Cancel task asks first, in the owner's language: the question and what cancelling does. */
    val cancelTask get() = t(Projects.projectActionCancelTask)
    val cancelTaskTitle get() = t(Projects.projectExceptionCancelTaskTitle)
    val cancelTaskBody get() = t(Projects.projectExceptionCancelTaskBody)

    /** Whether the owner may close this item themselves: it is theirs, and its kind is one the door closes by hand. */
    fun markable(row: JsonObject): Boolean = row.text("assignee") == "OWNER" && row.text("kind") in handClosableKinds

    // MARK: Observe again's reason (§10.8)

    /** The door requires a reason, so the press asks for one first, as Mark as handled does, and says what an observation does. */
    val observeTitle get() = t(Projects.projectObserveTitle)
    val observeBody get() = t(Projects.projectObserveBody)
    val observeReason get() = t(Projects.projectObserveReason)

    // What a refused press says, by the door it went through (the browser's headlines).
    val notMarkedHandled get() = t(Projects.projectItemNotClosed)
    val notRerunCheck get() = t(Projects.projectCheckNotRerun)
    val notRetriedLanding get() = t(Projects.projectIntegrationNotRetried)
    val notRunAgain get() = t(Projects.projectTaskNotRunAgain)
    val notReturned get() = t(Projects.projectExceptionNotReturned)
    val notResumed get() = t(Projects.projectNotResumed)
    val notAbandoned get() = t(Projects.projectAbandonFailed)
    val notAccepted get() = t(Projects.projectAcceptFailed)
    val notObserved get() = t(Projects.projectObserveFailed)

    /** The headline a refusal of [verb] is said under, ahead of the server's reason; null for a verb this card does not press. */
    fun refusalHeadline(verb: CardVerb): String? = when (verb) {
        CardVerb.MARK_HANDLED -> notMarkedHandled
        CardVerb.RERUN_CHECK -> notRerunCheck
        CardVerb.RETRY_INTEGRATION -> notRetriedLanding
        CardVerb.RETRY_TASK -> notRunAgain
        CardVerb.RETURN_COORDINATOR -> notReturned
        CardVerb.RESUME -> notResumed
        CardVerb.ABANDON -> notAbandoned
        CardVerb.ACCEPT -> notAccepted
        CardVerb.OBSERVE -> notObserved
        else -> null
    }

    // MARK: the coordinator's handling (§4.7 H1)

    /** The rows a card draws while a rerun or an observation it asked for is in flight: what is running, and the reason given for it. */
    val handlingLabel get() = t(Projects.projectTagHandling)
    val reasonLabel get() = t(Projects.projectFactReason)
    /** The fold under a long value and a long log, and the line that opens it again. */
    val showLess get() = t(Common.showLess)
    val showDetails get() = t(Projects.taskStartShowDetails)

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

    /** An escalated item's heading while its coordinator cannot be reached — web's `projectYoursUnreachable`. */
    val escalatedUnreachableHeading get() = t(Projects.projectYoursUnreachable)
    /** The same item while its coordinator can be asked again, with no number: the card's one clock is the total wait at its top right
     * (board owner-exception-who-fixes, D3 = A), and how long the coordinator had it is in Details. Web's `projectYoursReachable`. */
    val escalatedReachableHeading get() = t(Projects.projectYoursReachable)
    val coordinatorEndedHeading get() = t(Projects.projectYoursEnded)
    val handedOverHeading get() = t(Projects.projectYoursHandedOver)
    val noCoordinatorHeading get() = t(Projects.projectYoursNoCoordinator)

    /** How the item became the owner's, one sentence per way; null for an item that was the owner's from the start. */
    fun heading(row: JsonObject, now: Instant = Instant.now()): String? {
        if (row.obj("baseline") != null)
            return landingCheck.title(row.obj("facts")?.text("targetRef")?.removePrefix("refs/heads/") ?: t(Projects.projectTheProjectBranch))
        // §4.6 X-E5 (revision 23): the item is escalated at birth, so `waitedBeforeEscalation` would only ever say "1s". Its heading
        // is the fact it is about — how long the claim has been silent, counted from the last report the runner made (board v4 06).
        if (row.text("kind") == "LANDING_LEASE_EXPIRED") {
            val silent = leaseSilentMinutes(row)
            return if (silent == null) t(Projects.projectYoursNoReport)
            else t(Projects.projectYoursNoReportFor, mapOf("count" to silent))
        }
        return headingByReason(row, now)
    }

    private fun headingByReason(row: JsonObject, now: Instant): String? = when (row.text("assigneeReason")) {
        // The clock moved it, but with no coordinator to ask or message (the server's reading, which the doors already show), "no one
        // acted" would point at somebody who cannot.
        "ESCALATED" -> if (row.flag("coordinatorUnreachable")) escalatedUnreachableHeading else escalatedReachableHeading
        "COORDINATOR_ENDED" -> coordinatorEndedHeading
        "CHAIN_LIMIT" -> t(Projects.projectYoursChain)
        "HANDED_OVER" -> handedOverHeading
        "NO_COORDINATOR" -> noCoordinatorHeading
        else -> null
    }

    /** The card's first line: how it became the owner's, or its own title. */
    fun headingLine(row: JsonObject, now: Instant = Instant.now()): String = heading(row, now) ?: row.text("title").orEmpty()

    /** What escalated, under a heading that is not the title; null when the heading is the title. */
    fun subject(row: JsonObject, now: Instant = Instant.now()): String? = if (heading(row, now) == null) null else row.text("title")

    /** The minutes the claim had been silent when the item was opened — the server's own count, off the two instants the row carries.
     * Nil when the row predates the facts. */
    fun leaseSilentMinutes(row: JsonObject): Int? {
        val lease = row.obj("lease") ?: return null
        val reported = lease.text("lastReportAt")?.let(::parseInstant) ?: return null
        val opened = (row.text("escalatedAt") ?: row.text("waitingSince"))?.let(::parseInstant) ?: return null
        return maxOf(1, Duration.between(reported, opened).seconds.toInt() / 60)
    }

    /** How long the coordinator had it before the clock took it away; "a while" when the read does not say. */
    fun waitedBeforeEscalation(row: JsonObject): String {
        val escalated = parseInstant(row.text("escalatedAt")) ?: return t(Projects.projectAWhile)
        val since = parseInstant(row.text("waitingSince")) ?: return t(Projects.projectAWhile)
        return span(Duration.between(since, escalated))
    }

    /** How long it has been waiting. */
    fun waited(row: JsonObject, now: Instant = Instant.now()): String =
        parseInstant(row.text("waitingSince"))?.let { span(Duration.between(it, now)) } ?: t(Projects.projectAWhile)

    /** "Owner: you · waiting 2h 10m", and when a clock moved it, how long the coordinator had it first. */
    fun ownerLine(row: JsonObject, now: Instant = Instant.now()): String {
        val waiting = t(Projects.projectWaited, mapOf("span" to waited(row, now)))
        // §4.6 X-E5 is escalated at birth: there is no window it waited the coordinator through, so the footer says the wait alone.
        if (row.text("kind") == "LANDING_LEASE_EXPIRED" || row.text("escalatedAt") == null)
            return t(Projects.projectOwnerYou, mapOf("waited" to waiting))
        return t(Projects.projectOwnerYouCameAt, mapOf("waited" to waiting, "span" to waitedBeforeEscalation(row)))
    }

    private fun span(duration: Duration) = SpanWords.span(BackgroundWakeCard.duration(duration.seconds), l10n)

    // MARK: the fact block (§7.5, mock 5)

    val taskLabel get() = t(Projects.projectFactTask)
    val intoLabel get() = t(Projects.projectFactInto)
    val filesLabel get() = t(Projects.projectFactFiles)
    val afterAFixLabel get() = t(Projects.projectFactAfterFix)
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
    val checkLabel get() = t(Projects.projectFactCheck)
    val branchLabel get() = t(Projects.projectFactBranch)
    val howLabel get() = t(Projects.projectFactHow)
    val retriesLabel get() = t(Projects.projectFactRetries)
    val errorLabel get() = t(Projects.projectFactError)
    val nothingLandedWord get() = t(Projects.projectFactNothingLanded)
    val afterAFix get() = t(Projects.projectFactAfterFixBody)
    val branchUnchanged get() = t(Projects.projectBranchUnchanged)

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
        val task = facts.obj("task")
        task?.text("title")?.let { rows += ExceptionCards.FactRow(taskLabel, it) }
        facts.text("targetRef")?.let { ref ->
            // The branch by its name: `refs/heads/main` is the server's spelling, not a person's.
            var into = ref.removePrefix("refs/heads/")
            facts.text("targetSha")?.let { into += " " + t(Projects.projectFactAt, mapOf("sha" to it.take(7))) }
            if (facts.flag("nothingLanded")) into += " · " + nothingLandedWord
            rows += ExceptionCards.FactRow(intoLabel, into)
        }
        val files = facts.strings("files")
        if (files.isNotEmpty()) rows += ExceptionCards.FactRow(filesLabel, files.joinToString(" · "), mono = true)
        // Only where the item is about a task: the push this sentence describes is to that task's branch.
        if (task != null && files.isNotEmpty()) rows += ExceptionCards.FactRow(afterAFixLabel, afterAFix)
        facts.obj("check")?.let { check ->
            val took = ExceptionCards.checkDuration((check["durationMs"] as? JsonPrimitive)?.doubleOrNull ?: 0.0)
            rows += ExceptionCards.FactRow(checkLabel, listOf(
                ExceptionCards.Run(check.text("command").orEmpty(), ExceptionCards.Face.MONO),
                ExceptionCards.Run(" · "), ExceptionCards.Run(checkVerdict(check), ExceptionCards.Face.BAD),
                ExceptionCards.Run(" " + t(Projects.projectFactAfter, mapOf("span" to SpanWords.span(took, l10n))))),
                ExceptionCards.CheckTail.of(check.text("outputTail")))
        }
        // The server writes the sentence by the job the check failed in (a task's landing, or a promotion of the project branch or of one
        // task's branch to main); a server older than `branchLine` leaves the task's.
        if (facts.flag("branchUnchanged")) rows += ExceptionCards.FactRow(branchLabel, facts.text("branchLine") ?: branchUnchanged)
        facts.obj("failure")?.let { failure ->
            rows += ExceptionCards.FactRow(howLabel, howFailed(failure))
            chainStanding(failure)?.let { rows += ExceptionCards.FactRow(retriesLabel, it) }
        }
        facts.text("errorCode")?.let { rows += ExceptionCards.FactRow(errorLabel, it, mono = true) }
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

    /** How a check ended: the code it returned, or that its budget ran out. */
    fun checkVerdict(check: JsonObject): String = check.number("exitCode")?.let { t(Projects.projectCheckExit, mapOf("code" to it)) }
        ?: if (check.flag("timedOut")) t(Projects.projectCheckTimedOut) else t(Projects.projectCheckNoExit)

    /** Why an attempt failed, in the browser's words, the same sentence whether or not it knows the reason. */
    fun howFailed(failure: JsonObject): String {
        val how = mapOf(
            "ACCEPTANCE_EXIT_MISMATCH" to Projects.projectFailedAcceptance,
            "RUN_FAILED" to Projects.projectFailedTurn,
            "RUNNER_FINALIZED_FAILED" to Projects.projectFailedFinalized,
            "REAPED_API_ERROR" to Projects.projectFailedReaped,
            "ATTEMPT_LOST_RUNNER_OFFLINE" to Projects.projectFailedOffline,
            "ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED" to Projects.projectFailedRuntime,
            "REPORTED_FAILED" to Projects.projectFailedReported)
        val said = t(failure.text("how")?.let { how[it] } ?: Projects.projectFailedDefault)
        val exitCode = failure.number("exitCode") ?: return said
        return t(Projects.projectFailedExit, mapOf("how" to said, "code" to exitCode,
            "expected" to (failure.number("expectedExitCode") ?: 0)))
    }

    /** Where the attempt's chain stands; null when the payload carries no counts. */
    fun chainStanding(failure: JsonObject): String? {
        val attempt = failure.number("attempt") ?: return null
        val limit = failure.number("limit") ?: return null
        val counts = mapOf<String, Any>("attempt" to attempt, "limit" to limit)
        return if (attempt >= limit) t(Projects.projectChainOwners, counts)
        else t(Projects.projectChainStraightToOwner, counts + mapOf("nth" to ordinal(limit)))
    }

    fun ordinal(n: Int): String {
        val args = mapOf("n" to n)
        if (n % 100 in 11..13) return t(Projects.projectOrdinalTh, args)
        return when (n % 10) {
            1 -> t(Projects.projectOrdinalSt, args)
            2 -> t(Projects.projectOrdinalNd, args)
            3 -> t(Projects.projectOrdinalRd, args)
            else -> t(Projects.projectOrdinalTh, args)
        }
    }

    // MARK: "Who fixes it?" (board docs/mocks/owner-exception-who-fixes, D1–D4 = A; web `WhoFixesItCard`)
    //
    // The owner exception card organised around the owner's first question: the heading is the live cause, a subline says what it is,
    // then WHO FIXES IT? — the coordinator (why it can or cannot, and the one press that brings it back or hands this to it) and you
    // (the task session) — then how it ends, the facts folded into Details, and after a divider the two ways to end it without fixing
    // it. One clock: the total wait at the top right. D1 = A: a repair press only repairs the coordinator; once it is back the item
    // reads askable and the card turns into the reachable card where it is. Every word is web's (`ExceptionCardsTest` reads it).

    val whoFixesIt get() = t(Projects.projectWhoFixes)
    val whoFixesCoordinator get() = t(Projects.projectWhoCoordinator)
    val whoFixesYou get() = t(Projects.projectWhoYou)
    val fixItMyself get() = t(Projects.projectFixMyself)
    val startNewCoordinator get() = t(Sessions.composerNewCoordinator)
    val setUpCoordinator get() = t(Projects.projectSetUpCoordinator)
    val chatFirstLink get() = t(Projects.projectChatFirst)
    val chatAboutThis get() = t(Sessions.ownerRequestChat)
    val openTheRun get() = t(Projects.taskRunOpenRun)
    val back get() = t(Common.back)
    val askAgainOnceBack get() = t(Projects.projectAskAgainOnceBack)
    val runnerDownSentence get() = t(Projects.projectWhoRunnerDown)
    val coordinatorEndedSentence get() = t(Projects.projectWhoEnded)
    val noCoordinatorSentence get() = t(Projects.projectWhoNone)
    val handedOverSentence get() = t(Projects.projectWhoHandedOver)
    /** The web's `projectHandoverCaption`: the caption over the coordinator's hand-over note, in the coordinator row. */
    val handoverNoteCaption get() = t(Projects.projectHandoverCaption)
    val closesByItself get() = t(Projects.projectClosesByItself)
    val alreadySettled get() = t(Projects.projectAlreadySettled)
    val markHandledSettledConsequence get() = t(Projects.projectMarkHandledSettled)
    val cancelTaskSettledConsequence get() = t(Projects.projectCancelTaskSettled)
    val detailsLabel get() = t(Projects.projectDetailsLabel)
    val cameToYouLabel get() = t(Projects.projectCameToYouLabel)
    /** The coordinator card's Change workspace… press (web `projectChangeButton`). */
    val changeWorkspace get() = t(Projects.projectChangeButton)

    /** The subline's word for what kind of exception this is (web `WHO_FIXES_KIND`). */
    val whoFixesKind get() = mapOf("INTEGRATION_CONFLICT" to t(Projects.projectBlockerMergeConflict),
        "INTEGRATION_CHECK_FAILED" to t(Projects.projectKindChecksFailed), "INTEGRATION_ERROR" to t(Projects.projectItemIntegrationError),
        "TASK_FAILED" to t(Projects.projectItemTaskFailed), "DELIVERY_REVIEW" to t(Projects.projectKindDeliveryReview))
    /** A delivery review's subline word, by the reason it was opened (web `REVIEW_HEADING`); else the item's title. */
    private val reviewHeading get() = mapOf("CRITERION_EXEMPTION_ARGUED" to t(Projects.projectReviewExemption),
        "OUTSIDE_DECLARED_SCOPE" to t(Projects.projectBlockerOutsideScope), "MERGE_REFUSED_BY_GIT" to t(Projects.projectBlockerGitRefused))
    /** What "Fix it myself" opens and what the owner does there, by kind (web `FIX_IT_MYSELF_CONSEQUENCE`). */
    val fixItMyselfConsequence get() = mapOf(
        "INTEGRATION_CONFLICT" to t(Projects.projectFixMyselfConflict),
        "INTEGRATION_CHECK_FAILED" to t(Projects.projectFixMyselfCheck),
        "DEFAULT" to t(Projects.projectFixMyselfDefault))

    fun fixItMyselfLine(row: JsonObject): String = fixItMyselfConsequence[row.text("kind")] ?: fixItMyselfConsequence.getValue("DEFAULT")

    /** The one fix a broken coordinator workspace has (web `coordinatorWorkspace.ts`). */
    fun fixLabel(cause: ExceptionCards.CoordinatorCause, workspace: String): String? {
        val named = mapOf("workspace" to workspace)
        return when (cause) {
            ExceptionCards.CoordinatorCause.WORKSPACE_DISABLED -> t(Projects.projectFixEnable, named)
            ExceptionCards.CoordinatorCause.WORKSPACE_TRASHED -> t(Projects.projectFixRestore, named)
            ExceptionCards.CoordinatorCause.WORKSPACE_UNBOUND -> t(Projects.projectFixBind, named)
            else -> null
        }
    }

    fun whoFixesIt(row: JsonObject): Boolean = row.obj("baseline") == null &&
        row.text("assignee") == "OWNER" && row.text("kind") in whoFixesKinds &&
        row.text("assigneeReason") != "CHAIN_LIMIT" && row.text("assigneeReason") != "DEFAULT"

    /** Whether the server drew Ask again: the coordinator can take it, and the status is not read. */
    fun askable(row: JsonObject): Boolean = "ASK_COORDINATOR_AGAIN" in row.strings("actions")

    /**
     * The live cause, board part 6 (web `readCoordinatorCause`). Askable first; otherwise what the coordinator status says is wrong —
     * the bound workspace (UNAVAILABLE's refusal detail, or for a LIVE conversation the workspace list), no coordinator ever, a
     * conversation that ended — and, when nothing else is wrong, its run is down. Without a status read yet, the row decides.
     */
    fun readCoordinatorCause(row: JsonObject, status: ExceptionCards.CoordinatorStatus? = null,
        workspace: ExceptionCards.WorkspaceFacts? = null): ExceptionCards.CoordinatorReading {
        fun read(cause: ExceptionCards.CoordinatorCause) = ExceptionCards.CoordinatorReading(cause, status?.workspaceId, status?.workspaceName)
        if (askable(row)) return read(if (row.text("assigneeReason") == "HANDED_OVER") ExceptionCards.CoordinatorCause.HANDED_OVER
            else ExceptionCards.CoordinatorCause.ESCALATED)
        val unreachable = boolOf(row, "coordinatorUnreachable")
        if (status != null) {
            if (status.state == "UNAVAILABLE") return read(when (status.refusalDetail) {
                "WORKSPACE_DISABLED" -> ExceptionCards.CoordinatorCause.WORKSPACE_DISABLED
                "WORKSPACE_TRASHED" -> ExceptionCards.CoordinatorCause.WORKSPACE_TRASHED
                "WORKSPACE_UNBOUND" -> ExceptionCards.CoordinatorCause.WORKSPACE_UNBOUND
                else -> ExceptionCards.CoordinatorCause.COORDINATOR_ENDED
            })
            if (status.state == "NEVER_OPENED") return read(ExceptionCards.CoordinatorCause.NO_COORDINATOR)
            if (status.state == "TRASHED") return read(ExceptionCards.CoordinatorCause.COORDINATOR_ENDED)
            if (status.sessionLifecycleState == "COMPLETED") return read(ExceptionCards.CoordinatorCause.COORDINATOR_ENDED)
            // It takes a message but cannot be asked: the conversation is over.
            if (unreachable == false) return read(ExceptionCards.CoordinatorCause.COORDINATOR_ENDED)
            if (workspace?.enabled == false) return read(ExceptionCards.CoordinatorCause.WORKSPACE_DISABLED)
            if (workspace?.bound == false) return read(ExceptionCards.CoordinatorCause.WORKSPACE_UNBOUND)
            return read(ExceptionCards.CoordinatorCause.RUNNER_DOWN)
        }
        if (row.text("assigneeReason") == "NO_COORDINATOR" || row.obj("chat")?.text("refusal") == "NO_COORDINATOR")
            return read(ExceptionCards.CoordinatorCause.NO_COORDINATOR)
        if (unreachable == false || row.text("assigneeReason") == "COORDINATOR_ENDED") return read(ExceptionCards.CoordinatorCause.COORDINATOR_ENDED)
        return read(ExceptionCards.CoordinatorCause.RUNNER_DOWN)
    }

    /** The card's heading for each cause (board part 6, first column). */
    fun whoFixesHeading(cause: ExceptionCards.CoordinatorCause): String = when (cause) {
        ExceptionCards.CoordinatorCause.COORDINATOR_ENDED -> coordinatorEndedHeading
        ExceptionCards.CoordinatorCause.NO_COORDINATOR -> noCoordinatorHeading
        ExceptionCards.CoordinatorCause.ESCALATED -> escalatedReachableHeading
        ExceptionCards.CoordinatorCause.HANDED_OVER -> handedOverHeading
        else -> escalatedUnreachableHeading
    }

    /** The coordinator row's status sentence (board part 6, second column). */
    fun coordinatorRowSentence(row: JsonObject, reading: ExceptionCards.CoordinatorReading): String {
        val named = reading.workspaceName?.let { mapOf("workspace" to it) }
        return when (reading.cause) {
            ExceptionCards.CoordinatorCause.WORKSPACE_DISABLED ->
                named?.let { t(Projects.projectWhoDisabled, it) } ?: t(Projects.projectWhoDisabledUnnamed)
            ExceptionCards.CoordinatorCause.WORKSPACE_TRASHED ->
                named?.let { t(Projects.projectWhoTrashed, it) } ?: t(Projects.projectWhoTrashedUnnamed)
            ExceptionCards.CoordinatorCause.WORKSPACE_UNBOUND ->
                named?.let { t(Projects.projectWhoUnbound, it) } ?: t(Projects.projectWhoUnboundUnnamed)
            ExceptionCards.CoordinatorCause.RUNNER_DOWN -> runnerDownSentence
            ExceptionCards.CoordinatorCause.COORDINATOR_ENDED -> coordinatorEndedSentence
            ExceptionCards.CoordinatorCause.NO_COORDINATOR -> noCoordinatorSentence
            ExceptionCards.CoordinatorCause.ESCALATED -> t(Projects.projectWhoEscalated, mapOf("span" to waitedBeforeEscalation(row)))
            // The coordinator's own note is drawn under its caption (OwnerCardTranslation.handoverNote), not in here.
            ExceptionCards.CoordinatorCause.HANDED_OVER -> handedOverSentence
        }
    }

    /** The coordinator row's presses (board part 6, third column), in order, with their weight. */
    fun coordinatorRowPresses(reading: ExceptionCards.CoordinatorReading): List<ExceptionCards.RowPress> {
        val ask = actionLabels.getValue("ASK_COORDINATOR_AGAIN")
        val chat = ExceptionCards.RowPress(ExceptionCards.RowPressKind.CHAT_FIRST, ExceptionCards.PressTier.LINK, chatFirstLink)
        val change = { tier: ExceptionCards.PressTier -> ExceptionCards.RowPress(ExceptionCards.RowPressKind.CHANGE_WORKSPACE, tier, changeWorkspace) }
        return when (reading.cause) {
            ExceptionCards.CoordinatorCause.WORKSPACE_DISABLED, ExceptionCards.CoordinatorCause.WORKSPACE_TRASHED,
            ExceptionCards.CoordinatorCause.WORKSPACE_UNBOUND -> reading.workspaceName
                ?.let { listOf(ExceptionCards.RowPress(ExceptionCards.RowPressKind.FIX, ExceptionCards.PressTier.PRIMARY, fixLabel(reading.cause, it)!!),
                    change(ExceptionCards.PressTier.LINK)) }
                ?: listOf(change(ExceptionCards.PressTier.SECONDARY))
            ExceptionCards.CoordinatorCause.RUNNER_DOWN -> listOf(change(ExceptionCards.PressTier.SECONDARY))
            ExceptionCards.CoordinatorCause.COORDINATOR_ENDED -> listOf(ExceptionCards.RowPress(
                ExceptionCards.RowPressKind.START_NEW_COORDINATOR, ExceptionCards.PressTier.PRIMARY, startNewCoordinator))
            ExceptionCards.CoordinatorCause.NO_COORDINATOR -> listOf(ExceptionCards.RowPress(
                ExceptionCards.RowPressKind.SET_UP_COORDINATOR, ExceptionCards.PressTier.PRIMARY, setUpCoordinator))
            ExceptionCards.CoordinatorCause.ESCALATED -> listOf(ExceptionCards.RowPress(
                ExceptionCards.RowPressKind.ASK_AGAIN, ExceptionCards.PressTier.PRIMARY, ask), chat)
            // D4 = A: the owner was handed this on purpose, so "Fix it myself" leads and Ask again is the second weight.
            ExceptionCards.CoordinatorCause.HANDED_OVER -> listOf(ExceptionCards.RowPress(
                ExceptionCards.RowPressKind.ASK_AGAIN, ExceptionCards.PressTier.SECONDARY, ask), chat)
        }
    }

    /** Ask again's note naming the project's escalation window (web `projectAskAgainClock`): "… with a fresh 2h clock." */
    fun askAgainFreshClock(escalationSeconds: Long): String =
        t(Projects.projectAskAgainClock, mapOf("span" to span(Duration.ofSeconds(escalationSeconds))))

    /** The line under the coordinator row's presses. [escalationSeconds] is the project's window (`exceptionEscalationSeconds` on the
     * project document); without one, Ask again keeps its standing consequence. */
    fun coordinatorRowNote(row: JsonObject, reading: ExceptionCards.CoordinatorReading, escalationSeconds: Long? = null): String? = when (reading.cause) {
        ExceptionCards.CoordinatorCause.ESCALATED, ExceptionCards.CoordinatorCause.HANDED_OVER ->
            if (escalationSeconds != null && escalationSeconds > 0) askAgainFreshClock(escalationSeconds) else actionConsequence(row, "ASK_COORDINATOR_AGAIN")
        ExceptionCards.CoordinatorCause.RUNNER_DOWN -> null
        else -> askAgainOnceBack
    }

    /** D4 = A: a hand-over leads with the owner's own row; everything else with the coordinator's. */
    fun youLead(reading: ExceptionCards.CoordinatorReading): Boolean = reading.cause == ExceptionCards.CoordinatorCause.HANDED_OVER

    /** "Fix it myself" is the primary press where nothing in the coordinator row is: a hand-over, and a run that is only down. */
    fun fixItMyselfLeads(reading: ExceptionCards.CoordinatorReading): Boolean =
        reading.cause == ExceptionCards.CoordinatorCause.HANDED_OVER || reading.cause == ExceptionCards.CoordinatorCause.RUNNER_DOWN

    /** The green line: an integration item with a task branch closes by itself once a fix lands there. A candidate's failed check has
     * no task branch to push to. */
    fun closesByItself(row: JsonObject): Boolean =
        row.text("kind") in setOf("INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR") &&
            row.text("taskId") != null && row.text("promotionId") == null

    /** "<kind> · <task title> → <project name>", from what the row carries. */
    fun whoFixesSubline(row: JsonObject, projectName: String?): String {
        val kind = if (row.text("kind") == "DELIVERY_REVIEW") row.obj("facts")?.obj("review")?.text("reason")?.let { reviewHeading[it] } ?: row.text("title").orEmpty()
            else whoFixesKind[row.text("kind")] ?: row.text("title").orEmpty()
        val task = row.obj("facts")?.obj("task")?.text("title") ?: return kind
        return if (projectName != null) "$kind · $task → $projectName" else "$kind · $task"
    }

    /** The folded Details summary: "Details · 9 files". */
    fun detailsSummary(row: JsonObject): String {
        val files = row.obj("facts")?.strings("files")?.size ?: 0
        return listOfNotNull(detailsLabel, if (files > 0) t(Projects.projectFileCount, mapOf("count" to files)) else null).joinToString(" · ")
    }

    /** The "Came to you" fact: how long the coordinator had it, which the heading no longer says. */
    fun cameToYouLine(row: JsonObject): String? =
        if (row.text("escalatedAt") == null) null else t(Projects.projectCameToYou, mapOf("span" to waitedBeforeEscalation(row)))

    /** A target ref as Details draws it: the branch name, its long id cut short. */
    fun shortRef(ref: String): String {
        val name = ref.removePrefix("refs/heads/")
        return if (name.length > 18) "${name.take(16)}…" else name
    }

    /** The card's one clock (D3 = A): the total wait, from `waitingSince`. */
    fun whoFixesClock(row: JsonObject, now: Instant = Instant.now()): String = t(Projects.projectWaited, mapOf("span" to waited(row, now)))

    /** The facts Details unfolds into (web `ItemFactRows` folded): the task is already on the subline, the branch is the project's by
     * name, the files stop at five, and "After a fix" gives way to the card's own line about how it ends; then how long the coordinator
     * had it. The landing row is the view's, because it is a link. */
    fun detailRows(row: JsonObject, projectName: String?): List<ExceptionCards.FactRow> {
        val all = when (val facts = facts(row)) {
            is ExceptionCards.Facts.Rows -> facts.rows
            is ExceptionCards.Facts.DetailLine -> emptyList()
        }
        val payload = row.obj("facts")
        val rows = mutableListOf<ExceptionCards.FactRow>()
        all.forEach { fact ->
            when (fact.label) {
                taskLabel, afterAFixLabel -> Unit
                intoLabel -> payload?.text("targetRef")?.let { ref ->
                    val runs = mutableListOf<ExceptionCards.Run>()
                    projectName?.let { runs += ExceptionCards.Run(t(Projects.projectFactProjectBranch, mapOf("project" to it)) + " ") }
                    runs += ExceptionCards.Run(shortRef(ref), ExceptionCards.Face.MONO)
                    var tail = payload.text("targetSha")?.let { " " + t(Projects.projectFactAt, mapOf("sha" to it.take(7))) }.orEmpty()
                    if (payload.flag("nothingLanded")) tail += " · " + nothingLandedWord
                    if (tail.isNotEmpty()) runs += ExceptionCards.Run(tail)
                    rows += ExceptionCards.FactRow(intoLabel, runs)
                }
                filesLabel -> payload?.strings("files")?.let { files ->
                    val runs = mutableListOf(ExceptionCards.Run(files.take(ExceptionCards.detailFilesShown).joinToString(" · "), ExceptionCards.Face.MONO))
                    if (files.size > ExceptionCards.detailFilesShown)
                        runs += ExceptionCards.Run(" " + t(Projects.projectFactFilesMore, mapOf("count" to files.size - ExceptionCards.detailFilesShown)))
                    rows += ExceptionCards.FactRow(t(Projects.projectFactFilesCount, mapOf("count" to files.size)), runs)
                }
                else -> rows += fact
            }
        }
        cameToYouLine(row)?.let { rows += ExceptionCards.FactRow(cameToYouLabel, it) }
        return rows
    }
}

/** The card's words in English, and everything about it that is not words: the shapes its rows and presses are drawn in, the ceilings
 * its doors carry, and the reason a RETRY sends the server. */
object ExceptionCards : ExceptionCardWords(OrbitL10n(UiLanguage.EN)) {
    /** The three weights a press is drawn in: the step this kind of exception asks for, the other way to take it, and the quiet rest. */
    enum class PressTier { PRIMARY, SECONDARY, LINK }

    /** One press: the server's action, its weight, what it is called and the line under it saying what pressing it does. */
    data class CardPress(val action: String, val tier: PressTier, val label: String, val consequence: String)

    /** J12's rule (contract §4.6 revision 23 E1): a `CHECK_PROMOTION` never pushes, and a v2 claim that never recorded a PUSH proves
     * none happened. A legacy claim reports only between steps, so its silence proves nothing — nor does a row without facts. */
    fun pushIsImpossible(lease: JsonObject?): Boolean =
        lease?.text("jobKind") == "CHECK_PROMOTION" || (lease?.text("progressProtocol") == "v2" && lease?.flag("pushReported") == false)

    /** The reason a RETRY carries when the row has no `requiredAction`: the door requires one. It is sent to the server and read by a
     * runner, not by a person, so it stays English as the browser's `RETRY_REASON_FALLBACK` does. */
    const val retryReasonFallback = "Retry the integration after the failed check."

    /** What a RETRY press carries as its reason: the item's own sentence about what has to happen, trimmed, else the fallback. */
    fun retryReason(row: JsonObject): String = row.text("requiredAction")?.trim()?.takeIf { it.isNotEmpty() } ?: retryReasonFallback

    /** The English halves of `projectOwnerYou`, `projectLeaseGeneration`, `…LastReport` and `…Expired`, which the card draws as
     * whole catalog sentences. Nothing is drawn from these: iOS keeps the same five words (`OwnerItemCards.ownerPrefix`,
     * `generationWord`, …) and `ExceptionCardsTest` compares the two clients' word lists by them. */
    const val ownerPrefix = "Owner: you"
    const val generationWord = "generation"
    const val lastReportWord = "last report"
    const val leaseExpiredWord = "lease expired"

    /** The door's own ceiling (`MAX_OPEN_ITEM_RESOLUTION_NOTE`). */
    const val markHandledMaxLength = 2_000
    /** Observe again's own ceiling: blank or longer is 400 `INTEGRATION_OBSERVE_REASON_REQUIRED`. */
    const val observeReasonMaxLength = 2_000
    /** How many files Details lists before "and N more". */
    const val detailFilesShown = 5
    /** The most rounds one claim of a `LAND_TASK` can run: the M of "round N of M" (§7.2 V6) — the first round plus up to two refetches
     * when the push loses a race (contract J5, appendix A-Q5; runner-go `integrate.go` `integrationRefetchRounds + 1`). iOS
     * `ProjectPage.landTaskRoundsPerClaim`. Here because core is what this card and the app's landing head and page both reach. */
    const val landTaskRoundsPerClaim = 3

    /** How one run of a fact's value is drawn: the card's prose, the machine's own words (mono), or a check's verdict (alert). */
    enum class Face { PLAIN, MONO, BAD }
    data class Run(val text: String, val face: Face = Face.PLAIN)

    /** One fact: a label, its value in the runs it is drawn in, and — on the Check row — the failed check's log, hung under it. */
    data class FactRow(val label: String, val runs: List<Run>, val logTail: CheckTail? = null) {
        constructor(label: String, value: String, mono: Boolean = false) : this(label, listOf(Run(value, if (mono) Face.MONO else Face.PLAIN)))
        val value: String get() = runs.joinToString("") { it.text }
    }

    /** What a failed check printed, folded from the end, where the reason it is red always is; its colour codes stripped. */
    data class CheckTail(val lines: List<String>, val hidden: Int) {
        val shown: List<String> get() = if (hidden == 0) lines else lines.takeLast(foldedLines)
        /** "Show 3 more lines", or null when every line is on screen. */
        fun more(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
            if (hidden > 0) l10n.t(Projects.projectShowMoreLines, mapOf("count" to hidden)) else null

        companion object {
            const val foldedLines = 6
            /** The fold's own word in English, as iOS keeps it (`CheckTail.less`); a view draws [ExceptionCardWords.showLess]. */
            val less: String get() = ExceptionCards.showLess
            private val ansi = Regex("\u001B\\[[0-9;?]*[ -/]*[@-~]")

            /** The tail as the card draws it, or null when the check printed nothing. */
            fun of(outputTail: String?): CheckTail? {
                val cleaned = outputTail?.replace(ansi, "") ?: return null
                if (cleaned.isBlank()) return null
                val lines = cleaned.split("\n")
                return CheckTail(lines, maxOf(0, lines.size - foldedLines))
            }
        }
    }

    /** What the card draws for the item's facts: the payload's rows, or — for a row whose payload this build cannot read — the
     * server's own sentence, as the card drew it before the rows existed. */
    sealed interface Facts {
        data class DetailLine(val line: String) : Facts
        data class Rows(val rows: List<FactRow>) : Facts {
            /** The failed check's log, wherever its row is. */
            val logTail: CheckTail? get() = rows.firstNotNullOfOrNull { it.logTail }
        }
    }

    /** How long a check took, as the browser's `checkDuration` rounds it: "48s", "6m 12s", "1h 4m". The shapes `SpanWords.span` puts
     * in the reader's language, so it is these English units a caller hands it. */
    fun checkDuration(ms: Double): String {
        val seconds = maxOf(0L, (ms / 1_000).roundToLong())
        val h = seconds / 3_600; val m = (seconds % 3_600) / 60; val s = seconds % 60
        if (h > 0) return if (m > 0) "${h}h ${m}m" else "${h}h"
        if (m > 0) return if (s > 0) "${m}m ${s}s" else "${m}m"
        return "${s}s"
    }

    /** Why the coordinator can or cannot take this item right now (board part 6's rows). */
    enum class CoordinatorCause { WORKSPACE_DISABLED, WORKSPACE_TRASHED, WORKSPACE_UNBOUND, RUNNER_DOWN, COORDINATOR_ENDED, NO_COORDINATOR, ESCALATED, HANDED_OVER }

    data class CoordinatorReading(val cause: CoordinatorCause, val workspaceId: String? = null, val workspaceName: String? = null)

    /** What the card reads of `GET /projects/:id/coordinator/status` (docs/project-coordinator-status-contract.md) — only this. */
    data class CoordinatorStatus(val state: String?, val workspaceId: String?, val workspaceName: String?, val sessionLifecycleState: String?,
        val refusalDetail: String?) {
        companion object {
            fun of(view: JsonObject?): CoordinatorStatus? {
                val state = view?.text("state") ?: return null
                val coordination = view.obj("coordination")
                return CoordinatorStatus(state, coordination?.text("workspaceId"), coordination?.text("workspaceName"),
                    coordination?.obj("session")?.text("lifecycleState"), view.obj("openability")?.text("refusalDetail"))
            }
        }
    }

    /** The two facts of the coordinator's workspace a LIVE status does not carry, from `GET /workspaces`: [bound] is null where the
     * list does not say (no `runnerId` key), so an older read never claims a workspace is unbound. */
    data class WorkspaceFacts(val enabled: Boolean?, val bound: Boolean?) {
        companion object {
            fun of(workspace: JsonObject?): WorkspaceFacts? = workspace?.let {
                WorkspaceFacts(boolOf(it, "enabled"), if (it.containsKey("runnerId")) it.text("runnerId") != null else null)
            }
        }
    }

    /** What a coordinator-row press does. */
    enum class RowPressKind { ASK_AGAIN, CHAT_FIRST, FIX, CHANGE_WORKSPACE, START_NEW_COORDINATOR, SET_UP_COORDINATOR }

    /** One coordinator-row press: what it does, its weight (LINK is a text link) and its label. */
    data class RowPress(val kind: RowPressKind, val tier: PressTier, val label: String)
}
