package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import java.time.chrono.IsoChronology
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.max

/** The owner records a project done at `POST /projects/:id/done` — bound to the seal they read, answering the coordinator's
 * DONE_REQUEST when there is one, and leaving an OWNER record a later check does not undo — or answers the request "Not yet…"
 * at `POST /projects/:id/done-requests/:itemId/decline`. Ported from OrbitKit `ProjectDone.swift` on main (7c9d0ceec and the
 * fixes after it: 84d546a21, 63f5e83c6, e0a942b89, 33a94300f, 21090b959): the words, the gaps an unasked card carries, the body
 * a press sends, the receipt, the rows the page shows and which card a coordinator conversation draws. Every number is the
 * server's (`derivedDone.counts`). */
open class ProjectDoneWords(val l10n: OrbitL10n, private val reader: TeamAccounts.Reader? = null) {
    protected fun t(key: String, vararg params: Pair<String, Any>) = l10n.t(key, mapOf(*params))
    private val followUps get() = DoneFollowUpsWords(l10n, reader)

    val staleHeading get() = t(Projects.doneRequestStaleHeading)
    val staleDetail get() = t(Projects.doneRequestStaleDetail)
    fun staleRequest(items: JsonObject?): String? {
        if (items?.obj("doneRequest") != null) return null
        val stale = items?.obj("latestDoneRequestSuperseded") ?: return null
        val declined = items.obj("latestDoneRequestDecline")?.text("declinedAt")
        if (declined != null && declined >= (stale.text("supersededAt") ?: "")) return null
        return t(Projects.doneRequestStaleLine, "reason" to (stale.text("reason") ?: "").trimEnd('.', ' ', '\n'), "detail" to staleDetail)
    }

    // The card's words, by the catalog keys the web's projectDone.ts draws them with.
    val declineHeading get() = t(Projects.doneDeclineHeading)
    /** [declineHeading], naming the team's member who answered where that is not the reader. */
    fun declineHeading(decline: JsonObject): String =
        reader?.decidedBy(decline.text("decidedByUserId"), l10n)?.let { t(Projects.doneDeclineHeadingByMember, "name" to it) } ?: declineHeading
    val declineHint get() = t(Projects.doneDeclineHint)
    val heading get() = t(Projects.doneCardHeading)
    val recordHeading get() = t(Projects.doneCardRecordHeading)
    val coordinatorCall get() = t(Projects.doneCardCoordinatorCall)
    val doneWhen get() = t(Projects.doneCardDoneWhen)
    val whatOrbitCantProve get() = t(Projects.doneCardWhatOrbitCantProve)
    val coordinatorChecked get() = t(Projects.doneCardCoordinatorChecked)
    val orbitChecked get() = t(Projects.doneCardOrbitChecked)
    val recordAsDone get() = t(Projects.doneCardRecord)
    val checkNoCriteria get() = t(Projects.doneCheckNoCriteria)
    fun checkUnlanded(n: String, main: String) = t(Projects.doneCheckUnlanded, "n" to n, "main" to main)
    fun checkTasks(count: Int) = t(Projects.doneCheckTasksRunning, "count" to count)
    fun checkOwnerItems(n: Int) = t(Projects.doneCheckOwnerItems, "n" to "$n")
    fun checkLandings(n: Int) = t(Projects.doneCheckLandings, "n" to "$n")
    fun checkDeferredLandings(n: Int) = t(Projects.doneCheckDeferredLandings, "n" to "$n")
    fun findingsHeading(count: Int) = t(Projects.doneCardFindingsHeading, "count" to count)
    val findingsAccepted get() = t(Projects.doneCardFindingsAccepted)
    val recordAsDoneAnyway get() = t(Projects.doneCardRecordAnyway)
    val notYet get() = t(Projects.doneCardNotYet)
    val missingBeforeDone get() = t(Projects.doneCardMissing)
    val notYetOptionalLabel get() = t(Projects.doneCardNotYetOptionalLabel)
    val notYetOptionalPlaceholder get() = t(Projects.doneCardNotYetOptionalPlaceholder)
    val notYetEscalatedHint get() = t(Projects.doneCardNotYetEscalatedHint)
    val keepProjectOpen get() = t(Projects.doneCardKeepOpen)
    val cancel get() = t(Common.cancel)
    fun landOnMain(main: String) = t(Projects.doneCardLandOnMain, "main" to main)
    val askCoordinatorLand get() = t(Projects.doneCardAskCoordinatorLand)
    val reviewAndAct get() = t(Projects.doneCardReviewAndAct)
    val escalatedMeta get() = t(Projects.doneCardEscalatedMeta)
    val ownerCheckMeta get() = t(Projects.doneCardOwnerCheckMeta)
    fun checkOnProjectBranchGroup(criteria: String, main: String) = t(Projects.doneCheckOnProjectBranchGroup, "criteria" to criteria, "main" to main)
    val checkOnProjectBranchNoMerge get() = t(Projects.doneCheckOnProjectBranchNoMerge)
    val receipt get() = t(Projects.doneCardReceipt)
    val gapsAccepted get() = t(Projects.doneCardGapsAccepted)
    val seeWhatAccepted get() = t(Projects.doneCardSeeAccepted)
    fun seeWhatAccepted(doc: JsonObject, record: JsonObject?): String =
        if (recorder(doc, record) != null) t(Projects.doneCardSeeAcceptedByMember) else seeWhatAccepted
    val reopenProject get() = t(Projects.doneCardReopen)
    val recordingExplanation get() = t(Projects.doneCardExplanation)
    val notYetHint get() = t(Projects.doneCardNotYetHint)
    val askedByCoordinator get() = t(Projects.doneCardAskedByCoordinator)
    val showAll get() = t(Sessions.approvalShowAll)
    val showLess get() = t(Common.showLess)
    val sendToCoordinator get() = t(Projects.doneCardSendToCoordinator)
    val back get() = t(Common.back)
    val derivedReopenHint get() = t(Projects.doneCardDerivedReopenHint)
    fun derivedLine(confirmedAt: String?, zone: ZoneId = ZoneId.systemDefault(), confirmedById: String? = null): String? {
        val date = date(confirmedAt, zone) ?: return null
        val from = reader?.decidedBy(confirmedById, l10n)?.let { t(Projects.doneCardDerivedFromMember, "name" to it, "date" to date) }
            ?: t(Projects.doneCardDerivedFrom, "date" to date)
        return "$from $derivedReopenHint"
    }
    val thisProjectIsDone get() = t(Projects.doneCardThisProjectIsDone)
    val onProjectBranch get() = t(Projects.doneWhyOnProjectBranch)
    val mergedOutsideOrbit get() = t(Projects.doneWhyMergedOutsideOrbit)
    val nothingToLand get() = t(Projects.doneWhyNothingToLand)
    val notMet get() = t(Projects.doneWhyNotMet)
    val recordedByYou get() = t(Projects.doneProjectRecordedByYou)
    val recordedByOrbit get() = t(Projects.doneProjectRecordedByOrbit)
    val readyToClose get() = t(Projects.doneReadyToClose)
    val coordinatorAsked get() = t(Projects.doneProjectCoordinatorAsked)
    val gapsItCouldntProve get() = t(Projects.doneProjectGapsItCouldntProve)
    val notAskedYet get() = t(Projects.doneProjectNotAskedYet)
    val recordAsDoneRow get() = t(Projects.doneProjectRecordAsDoneRow)
    val noRequestMeta get() = t(Projects.doneCardNoRequestMeta)
    /** "on main" and "landed on main", said of the project's main branch (web's `whyNotDoneOn`, `landedOn`). */
    fun on(main: String) = t(Projects.doneWhyOnMain, "main" to main)
    fun landedOn(main: String) = t(Projects.doneLandedOnMain, "main" to main)
    /** The branch the cards name where work landed: the project document's `integration.upstreamRef`, main when it says none. */
    fun mainBranch(doc: JsonObject) = RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef"))
    /** The cards' provenance badge. */
    val provenanceBadge get() = t(Projects.doneFromOrbit)
    val noGaps get() = t(Projects.doneGapsNone)
    /** What a press the door did not take says, over the door's own message — and the two presses beside it. */
    val notRecorded get() = t(Projects.doneNotRecorded)
    val notDeclined get() = t(Projects.doneNotDeclined)
    val notReopened get() = t(Projects.doneNotReopened)

    private fun JsonObject.n(key: String) = number(key) ?: 0

    /** The projection's counts; a server without the owner's done door sends none (web's `hasDoneGate`), and no card is drawn then. */
    fun counts(doc: JsonObject): JsonObject? = doc.obj("derivedDone")?.obj("counts")
    fun hasDoneDoor(doc: JsonObject) = counts(doc) != null

    /** Whether a project's sessions page draws its ending where the progress card was (docs/mocks/project-done-sessions-page, owner
     * decision 2026-10-10): DONE, with the projection's counts to tally. The same card, and the same rule, the conversation's settled
     * branch keeps — and a read without the counts (a server before the owner's done door) keeps the progress card, which in that
     * state says its status and nothing else. */
    fun drawsEnding(doc: JsonObject?) = doc != null && ProjectDoc.status(doc) == "DONE" && counts(doc) != null
    fun showAll(count: Int) = t(Projects.doneCardShowAll, "count" to "$count")

    // The counts, in words.
    private val reasonOrder = listOf("IN_FLIGHT", "ON_PROJECT_BRANCH", "NO_RECEIPT", "NO_BRANCH", "NOTHING_TO_LAND", "CODELESS")
    /** A reason as a tally counts it (`REASON_LABELS`): "2 in flight". */
    fun reasonCount(reason: String, count: Int) = when (reason) {
        "IN_FLIGHT" -> t(Projects.doneCountInFlight, "count" to "$count")
        "ON_PROJECT_BRANCH" -> t(Projects.doneCountOnProjectBranch, "count" to "$count")
        "NOTHING_TO_LAND" -> t(Projects.doneCountNothingToLand, "count" to "$count")
        "NO_RECEIPT" -> t(Projects.doneCountMergedOutside, "count" to "$count")
        "NO_BRANCH" -> t(Projects.doneCountNoBranch, "count" to "$count")
        "CODELESS" -> t(Projects.doneCountNoCode, "count" to "$count")
        else -> "$count $reason"
    }
    private fun notMetCount(count: Int) = t(Projects.doneCountNotMet, "count" to "$count")
    private fun reasonParts(counted: (String) -> Int) = reasonOrder.mapNotNull { reason -> counted(reason).takeIf { it > 0 }?.let { reasonCount(reason, it) } }
    /** CODELESS says the same thing to a reader as a zero-commit task: there is nothing to land. NO_BRANCH is not counted: work
     * that ran without a branch may have changed code, and Orbit cannot see whether it reached main. */
    private fun nothingToLandCount(counts: JsonObject) = counts.obj("byReason").let { (it?.number("NOTHING_TO_LAND") ?: 0) + (it?.number("CODELESS") ?: 0) }
    /** `projectDoneCardTally`: the request card's counts — its head already says how many criteria there are. Ran without a branch
     * and nothing to land only when there are some, and the criteria that wait for a confirmation. */
    fun cardTally(counts: JsonObject?, main: String = RunSettings.defaultMainBranch, waitingConfirmation: Int = 0): String {
        counts ?: return ""
        val wait = listOfNotNull(waitingConfirmation.takeIf { it > 0 }?.let { t(Projects.doneCardWaitConfirmation, "n" to "$it") })
        val onProjectBranch = counts.obj("byReason")?.number("ON_PROJECT_BRANCH") ?: 0
        val noBranch = counts.obj("byReason")?.number("NO_BRANCH") ?: 0
        val nothing = nothingToLandCount(counts)
        // The unmet criteria, apart from any landing reason; those waiting for a confirmation are said by their own part, so none is
        // counted twice.
        val unmet = max(0, notMetCount(counts) - waitingConfirmation)
        return (listOf(t(Projects.doneCountMet, "count" to "${counts.n("met")}"), t(Projects.doneCountLandedOn, "count" to "${counts.n("onMain")}", "main" to main)) +
            listOfNotNull(onProjectBranch.takeIf { it > 0 }?.let { reasonCount("ON_PROJECT_BRANCH", it) },
                noBranch.takeIf { it > 0 }?.let { reasonCount("NO_BRANCH", it) }, nothing.takeIf { it > 0 }?.let { reasonCount("NOTHING_TO_LAND", it) },
                unmet.takeIf { it > 0 }?.let { notMetCount(it) }) + wait)
            .joinToString(" · ")
    }
    /** The criteria their work has not met, counted apart: `counts.byReason` and `onMain` tally met criteria only, so an unmet one is
     * never said by its landing lane (web's and OrbitKit's `notMetCount`). */
    private fun notMetCount(counts: JsonObject) = max(0, counts.n("criteria") - counts.n("met"))
    /** `projectDoneTally` (OrbitKit `ProjectDone.tally`): the criteria, how many are met, where met work landed, and the unmet ones apart:
     * "5 criteria · 1 met · 0 landed on main · 1 in flight · 4 not met". */
    fun tally(counts: JsonObject?, main: String = RunSettings.defaultMainBranch): String {
        counts ?: return ""
        val byReason = counts.obj("byReason")
        return (listOf(t(Projects.doneCountCriteria, "count" to "${counts.n("criteria")}"), t(Projects.doneCountMet, "count" to "${counts.n("met")}"),
            t(Projects.doneCountLandedOn, "count" to "${counts.n("onMain")}", "main" to main)) +
            reasonParts { byReason?.number(it) ?: 0 } + listOfNotNull(notMetCount(counts).takeIf { it > 0 }?.let { notMetCount(it) })).joinToString(" · ")
    }
    /** What the page's Record as done confirmation says (OrbitKit `recordAsDoneTally`): the Done tally, unmet criteria counted apart and
     * never by their landing reason; with no counts (an older server) the criteria themselves are counted the same way. */
    fun recordAsDoneTally(doc: JsonObject): String {
        val counts = counts(doc)
        if (counts != null) return tally(counts, mainBranch(doc))
        val (all, met) = doc.objects("acceptanceCriteriaItems").let { c -> c.size to c.count { ProjectDoc.satisfied(it) == true } }
        return (listOf(t(Projects.doneCountCriteria, "count" to "$all"), t(Projects.doneCountMet, "count" to "$met")) +
            listOfNotNull((all - met).takeIf { it > 0 }?.let { notMetCount(it) })).joinToString(" · ")
    }
    /** `projectDoneReceiptTally`: how many were met, then the same three, then what was accepted. */
    fun receiptTally(counts: JsonObject?, acceptedGaps: Int, main: String = RunSettings.defaultMainBranch): String {
        val gaps = t(Projects.doneCountGapsAccepted, "count" to "$acceptedGaps")
        if (counts == null) return gaps
        return listOf(t(Projects.doneCountCriteriaMet, "count" to "${counts.n("criteria")}"),
            t(Projects.doneCountLandedOn, "count" to "${counts.n("onMain")}", "main" to main),
            t(Projects.doneCountNothingToLand, "count" to "${nothingToLandCount(counts)}"), gaps).joinToString(" · ")
    }
    /** `projectWhyNotDoneTally`: the criteria, then where each one stands, in parts that add up to them — a met criterion where its
     * work is, an unmet one as not met and never by its landing lane: "8 criteria · 2 on main · 6 not met". */
    fun whyNotDoneTally(doc: JsonObject): String {
        val criteria = doc.obj("derivedDone")?.objects("criteria") ?: return ""
        val met = criteria.filter { it.flag("satisfied") }
        val parts = listOf(t(Projects.doneCountCriteria, "count" to "${criteria.size}"),
            t(Projects.doneCountOn, "count" to "${met.count { it.text("landingReason") == null }}", "main" to mainBranch(doc))) +
            reasonParts { reason -> met.count { it.text("landingReason") == reason } }
        return (parts + listOfNotNull((criteria.size - met.size).takeIf { it > 0 }?.let { notMetCount(it) })).joinToString(" · ")
    }

    /** `landingReasonLabel`: one criterion's reason, as a row says it. Null is on the project's main branch, [main]. */
    fun landingReasonLabel(reason: String?, main: String = RunSettings.defaultMainBranch) = when (reason) {
        "IN_FLIGHT" -> t(Projects.doneLandingInFlight)
        "ON_PROJECT_BRANCH" -> onProjectBranch
        "NO_RECEIPT" -> mergedOutsideOrbit
        "NOTHING_TO_LAND" -> nothingToLand
        "NO_BRANCH" -> t(Projects.doneLandingRanWithoutBranch)
        "CODELESS" -> t(Projects.doneLandingNoCodeToLand)
        else -> t(Projects.doneLandingLandedOn, "main" to main)
    }

    /** One criterion of the projection beside the words the document states it in. */
    fun criteria(doc: JsonObject): List<ProjectDone.Criterion> = doc.obj("derivedDone")?.objects("criteria").orEmpty().map { c ->
        val id = c.text("definitionId").orEmpty()
        val item = criterion(doc, id)
        ProjectDone.Criterion(item?.text("key") ?: item?.text("id") ?: id, item?.number("ordinal"), item?.text("text") ?: id, c.flag("satisfied"), c.text("landingReason"), c, item)
    }
    /** The criterion a gap or an answer names — by its id or by its key. */
    fun criterion(doc: JsonObject, key: String) = doc.objects("acceptanceCriteriaItems").firstOrNull { it.text("id") == key || it.text("key") == key }

    /** `syntheticGaps`: the gaps a card nobody asked for carries — every criterion not met, or not on main for a reason that is a gap
     * (nothing to land and no code to land are outcomes, not gaps). */
    fun syntheticGaps(doc: JsonObject): List<JsonObject> = criteria(doc).filter { c ->
        (c.landingReason != null && c.landingReason != "NOTHING_TO_LAND" && c.landingReason != "CODELESS") || !c.satisfied
    }.map { c ->
        val main = mainBranch(doc)
        buildJsonObject {
            put("criterionKey", c.key)
            put("title", c.text)
            put("whyNotProven", if (c.satisfied) t(Projects.doneSyntheticNotOnMain, "main" to main, "reason" to landingReasonLabel(c.landingReason, main))
                else t(Projects.doneSyntheticNotMet))
        }
    }
    /** The gaps the card shows: the request's, or the ones Orbit fills in when nobody asked. */
    fun gaps(doc: JsonObject, request: JsonObject?): List<JsonObject> = request?.objects("gaps") ?: syntheticGaps(doc)

    /** `doneFindingLine`: an unmet criterion names what holds it (its open tasks, none, or the confirmation it waits for —
     * [confirmation]); an unlanded one reads the finding's own reason. */
    fun findingLine(finding: JsonObject, main: String, confirmation: Boolean = false): String {
        val ordinal = "${finding.obj("criterion")?.number("ordinal")}"
        return when (finding.text("code")) {
            "DONE_NO_CRITERIA" -> checkNoCriteria
            "DONE_CRITERION_UNSATISFIED" -> followUps.unmetLine(finding, ordinal, confirmation)
            "DONE_CRITERION_UNLANDED" -> followUps.unlandedLine(finding, ordinal, main)
            "DONE_TASKS_IN_FLIGHT" -> checkTasks(finding.objects("tasks").size)
            "DONE_OWNER_ITEMS_OPEN" -> checkOwnerItems(finding.objects("items").size)
            "DONE_INTEGRATION_IN_FLIGHT" -> checkLandings(finding.objects("jobs").size)
            "DONE_LANDING_DEFERRED" -> checkDeferredLandings(finding.objects("tasks").size)
            else -> finding.text("message").orEmpty()
        }
    }

    /** The body a press sends: the request it answers (or null), the seal — the request's own, or the one standing now when nobody
     * asked — and the gaps the card showed. Null when no seal could be read: no press then. */
    fun body(doc: JsonObject, requestId: String?, request: JsonObject?, currentDigest: String?): JsonObject? {
        val digest = request?.text("criteriaDigest") ?: currentDigest ?: return null
        return buildJsonObject {
            put("requestId", requestId?.let(::JsonPrimitive) ?: JsonNull)
            put("criteriaDigest", digest)
            put("acceptedGaps", JsonArray(request?.objects("gaps") ?: emptyList()))
        }
    }
    /** The note "Not yet…" sends, or null while there is nothing in it. */
    fun declineNote(text: String) = text.trim().ifEmpty { null }

    /** The request this project is asked about now: its open DONE_REQUEST with a readable payload, while OPEN. */
    fun live(openItems: JsonObject?, status: String?): JsonObject? =
        if (status != "OPEN") null else openItems?.obj("doneRequest")?.takeIf { it.obj("doneRequest") != null }
    fun readyToClose(status: String?, openItems: JsonObject?) = live(openItems, status) != null
    /** "The coordinator asked · 2 gaps it couldn’t prove". */
    fun requestRowDetail(row: JsonObject): String {
        val request = row.obj("doneRequest") ?: return row.text("detailLine").orEmpty()
        return "$coordinatorAsked · ${request.objects("gaps").size} $gapsItCouldntProve"
    }

    /** The done row in Open items: the coordinator's request, the owner's own Record as done…, or nothing (an older server without
     * the projection keeps the status door it had). */
    fun pageRow(doc: JsonObject, openItems: JsonObject?): ProjectDone.PageRow? {
        if (ProjectDoc.status(doc) != "OPEN" || !hasDoneDoor(doc) || openItems == null) return null
        return live(openItems, "OPEN")?.let { ProjectDone.PageRow.Asked(it) } ?: ProjectDone.PageRow.Own
    }

    fun doneWhenHead(count: Int) = t(Projects.doneWhenHead, "count" to "$count")
    fun gapsHead(count: Int) = t(Projects.doneGapsHead, "count" to "$count")
    /** How long the coordinator's request has waited, from its own `waitingSince`: "waiting 25m". Null for an instant this build
     * cannot read. */
    fun requestWaiting(waitingSince: String?, now: Instant): String? = ProjectTime.parse(waitingSince)?.let { t(Projects.doneWaiting, "span" to ProjectTime.span(ProjectTime.between(it, now), l10n)) }
    /** The card's meta line: which project, and who asked and how long it has waited — or that nobody asked:
     * "Aurora · asked by the coordinator · waiting 25m". */
    fun meta(projectTitle: String, asked: Boolean, waiting: String?, escalated: Boolean = false, ownerInitiated: Boolean = false): String {
        if (!asked) {
            val tail = when {
                escalated -> escalatedMeta
                ownerInitiated -> ownerCheckMeta
                else -> noRequestMeta
            }
            return "$projectTitle · $tail"
        }
        return (listOf(projectTitle, askedByCoordinator) + listOfNotNull(waiting)).joinToString(" · ")
    }
    /** What the record press says: anyway while some criterion is not met. */
    /** The press on a card: "anyway" while some criterion is not met, or — on a card nobody asked for — while the check found
     * something or has not answered; with every criterion met and nothing found it is plainly Record as done (board 02 ⑤ H). */
    fun recordLabel(counts: JsonObject?, asked: Boolean, doneCheck: JsonObject?) =
        if ((counts != null && counts.n("met") < counts.n("criteria")) || (!asked && (counts == null || doneCheck == null || doneCheck.objects("findings").isNotEmpty())))
            recordAsDoneAnyway else recordAsDone
    /** What the coordinator checked for a gap, and where the evidence is. */
    fun checkedLine(gap: JsonObject): String? {
        val checked = gap.text("coordinatorChecked") ?: return null
        val refs = gap.strings("evidenceRefs")
        return if (refs.isEmpty()) checked else "$checked · ${t(Projects.doneGapEvidence, "refs" to refs.joinToString(", "))}"
    }
    /** How many items the Orbit checked line counts as open (`orbitCheckedOpenItemCount`): every row the read holds — the owner's,
     * the coordinator's, and the START_REQUEST kept beside them — except the DONE_REQUEST the card is itself reviewing. The close
     * check refuses a request while any other item is open, so a card the coordinator asked for says "no open items". */
    fun openItemsCount(items: JsonObject?): Int {
        if (items == null) return 0
        val reviewing = items.obj("doneRequest")?.text("itemId")
        return (items.objects("needsYou") + items.objects("withCoordinator") + listOfNotNull(items.obj("startRequest")))
            .count { reviewing == null || it.text("itemId") != reviewing }
    }
    /** How many criteria are still landing, met or not — what the Orbit checked line calls running. Read off the criteria, since
     * `counts.byReason` tallies met criteria only (web's and OrbitKit's `criteriaInFlightCount`). */
    fun runningCount(doc: JsonObject) = criteriaInFlightCount(doc.obj("derivedDone"))
    fun criteriaInFlightCount(derivedDone: JsonObject?) = derivedDone?.objects("criteria")?.count { it.text("landingReason") == "IN_FLIGHT" } ?: 0
    /** `orbitCheckedText`: whether every criterion is met, what is running, what is open, and when the owner confirmed the criteria. */
    fun orbitCheckedLine(counts: JsonObject?, confirmedAt: String?, openItems: Int, running: Int, zone: ZoneId = ZoneId.systemDefault(),
        confirmedById: String? = null): String {
        val allMet = counts != null && counts.n("met") == counts.n("criteria")
        val lead = if (allMet) t(Projects.doneOrbitLeadAll)
            else t(Projects.doneOrbitLeadSome, "met" to "${counts?.n("met") ?: 0}", "total" to "${counts?.n("criteria") ?: 0}")
        val parts = listOfNotNull(lead, t(Projects.doneOrbitItemsRunning, "count" to running), t(Projects.doneOrbitOpenItems, "count" to openItems),
            date(confirmedAt, zone)?.let { date ->
                reader?.decidedBy(confirmedById, l10n)?.let { t(Projects.doneOrbitConfirmedOnByMember, "name" to it, "date" to date) }
                    ?: t(Projects.doneOrbitConfirmedOn, "date" to date)
            })
        return t(Projects.doneOrbitCheckedLine, "parts" to parts.joinToString(" · "))
    }

    // The receipt. `record` is what a press here recorded (the done door's answer), before the reads catch up with it.
    /** Whether the project is recorded done right now, which is when the card is its receipt: its status says DONE, or a press here
     * has just recorded it and the read has not caught up. Not who recorded it once: `doneBy` outlives a reopen. */
    fun recorded(doc: JsonObject, record: JsonObject?) = ProjectDoc.status(doc) == "DONE" || record != null
    /** Whether the owner recorded it — what the receipt line says it in. */
    fun ownerRecorded(doc: JsonObject, record: JsonObject?) = record != null || doc.text("doneBy") == "OWNER"
    /** The gaps the record accepted. */
    fun accepted(doc: JsonObject, record: JsonObject?): List<JsonObject> = record?.objects("acceptedGaps") ?: doc.objects("acceptedGaps")
    private fun doneBy(doc: JsonObject, record: JsonObject?) = if (record != null) record.text("doneBy") ?: "OWNER" else doc.text("doneBy")
    /** The member of a team who recorded it, where that is not the reader: a press here was the reader's own. */
    private fun recorder(doc: JsonObject, record: JsonObject?) = if (record != null) null else reader?.decidedBy(doc.text("doneById"), l10n)
    private fun doneAt(doc: JsonObject, record: JsonObject?) = if (record != null) record.text("doneAt").orEmpty() else doc.text("doneAt")
    /** "Project · recorded by you · 2 gaps accepted · Oct 1". */
    fun receiptMeta(doc: JsonObject, record: JsonObject?, zone: ZoneId = ZoneId.systemDefault()) =
        "${doc.text("title").orEmpty()} · ${provenance(doneBy(doc, record), accepted(doc, record).size, recorder(doc, record))}" + (date(doneAt(doc, record), zone)?.let { " · $it" } ?: "")
    /** "You recorded this project done · Oct 1, 01:40", or Orbit's. */
    fun receiptLine(doc: JsonObject, record: JsonObject?, zone: ZoneId = ZoneId.systemDefault()): String {
        if (!ownerRecorded(doc, record)) return "$thisProjectIsDone · $recordedByOrbit"
        return (recorder(doc, record)?.let { t(Projects.doneCardReceiptByMember, "name" to it) } ?: receipt) + (dateTime(doneAt(doc, record), zone)?.let { " · $it" } ?: "")
    }
    fun receiptTally(doc: JsonObject, record: JsonObject?) = receiptTally(counts(doc), accepted(doc, record).size, mainBranch(doc))

    /** `doneProvenance`: who recorded [doc] done. */
    fun provenance(doc: JsonObject) = provenance(doc.text("doneBy"), doc.objects("acceptedGaps").size, recorder(doc, null))
    fun provenance(doneBy: String?, acceptedGaps: Int, name: String? = null) =
        if (doneBy == "OWNER") "${recordedBy(name)} · ${t(Projects.doneCountGapsAccepted, "count" to "$acceptedGaps")}" else recordedByOrbit
    /** The settled card's badge: who recorded it. */
    fun settledBadge(doneBy: String?, doneById: String? = null) =
        if (doneBy == "OWNER") recordedBy(reader?.decidedBy(doneById, l10n)) else recordedByOrbit
    private fun recordedBy(name: String?) = if (name != null) t(Projects.doneProjectRecordedByMember, "name" to name) else recordedByYou
    /** "Oct 1", in the reader's own time zone and language (`formatDoneDate`). */
    fun date(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String? =
        ProjectTime.parse(iso)?.atZone(zone)?.let { ProjectDone.monthDay(l10n).format(it) }
    /** "Oct 1, 01:40" (`formatDoneDateTime`). */
    fun dateTime(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String? = ProjectTime.parse(iso)?.atZone(zone)?.let {
        if (l10n.language == UiLanguage.EN) DateTimeFormatter.ofPattern("MMM d, HH:mm", Locale.forLanguageTag(l10n.language.tag)).format(it)
        else "${ProjectDone.monthDay(l10n).format(it)} ${DateTimeFormatter.ofPattern("HH:mm").format(it)}"
    }

    /** The one closing card a coordinator conversation draws for its project (`ProjectDone.slot`, web's
     * `SessionProjectSettlementCard`): nothing — a read that has not answered, a server whose projection carries no counts, a
     * project nobody has asked about and nothing has recorded, or a DONE Orbit recorded itself, whose ending is the project page's
     * card and no longer the conversation's (the owner's ruling of 2026-10-25; until then the old question's terminal state, "This
     * project is done · recorded by Orbit"); "Is this project done?" while the coordinator's request stands, the row says Record as
     * done… or a press here recorded it — or its receipt once it is recorded. Nothing asks "Why is this project not done?" in a
     * conversation (21090b959). */
    fun slot(doc: JsonObject?, request: JsonObject?, waitingKind: String?, record: JsonObject?, recordAsDone: Boolean = false): ProjectDone.Slot {
        if (doc == null || counts(doc) == null) return ProjectDone.Slot.None
        if (request != null || waitingKind == "RECORD_AS_DONE" || recordAsDone || record != null) return ProjectDone.Slot.Done(request?.text("itemId"))
        if (ProjectDoc.status(doc) == "DONE" && doc.text("doneBy") == "OWNER") return ProjectDone.Slot.Done(null)
        return ProjectDone.Slot.None
    }
}

/** [ProjectDoneWords] in English — what tests and callers that do not know the reader's language read — and the types its reads
 * come back as. */
object ProjectDone : ProjectDoneWords(OrbitL10n(UiLanguage.EN)) {
    /** One criterion of the projection beside the words the document states it in. */
    data class Criterion(val key: String, val ordinal: Int?, val text: String, val satisfied: Boolean, val landingReason: String?,
        val derived: JsonObject = JsonObject(emptyMap()), val item: JsonObject? = null)
    /** The done row in Open items: the coordinator's request, or the owner's own Record as done…. */
    sealed interface PageRow { data class Asked(val row: JsonObject) : PageRow; data object Own : PageRow }
    sealed interface Slot { data object None : Slot; data class Done(val requestId: String?) : Slot }

    /** "Oct 1" in English; the reader's own month-day shape otherwise ("10月1日"): the locale's long date with its year left out. */
    fun monthDay(l10n: OrbitL10n): DateTimeFormatter {
        val locale = Locale.forLanguageTag(l10n.language.tag)
        if (l10n.language == UiLanguage.EN) return DateTimeFormatter.ofPattern("MMM d", locale)
        val long = DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.LONG, null, IsoChronology.INSTANCE, locale)
        return DateTimeFormatter.ofPattern(long.replace(Regex("^[^M]*y+[^M]*"), ""), locale)
    }
}
