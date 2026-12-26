package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.ProjectListActiveCandidate
import io.orbitd.android.directory.DirectorySession
import io.orbitd.android.directory.SessionProjectGrouping
import io.orbitd.android.directory.isRunning
import kotlinx.serialization.json.JsonObject
import java.time.Instant

/** OrbitKit `ProjectAttentionSection`: the six lanes, in next-actor order, each with the catalog keys of its title and note (the web's
 * `SECTIONS`). [title] and [note] are the English words; [title]`(l10n)` and [note]`(l10n)` any language's. */
enum class ProjectLane(private val titleKey: String, private val noteKey: String) {
    ATTENTION(Projects.projectAttentionNeeds, Projects.projectAttentionNeedsNote),
    RUNNING(Projects.projectAttentionRunning, Projects.projectAttentionRunningNote),
    READY(Projects.projectAttentionReady, Projects.projectAttentionReadyNote),
    WAITING(Projects.projectAttentionWaiting, Projects.projectAttentionWaitingNote),
    DEFINITION(Projects.projectAttentionDefinition, Projects.projectAttentionDefinitionNote),
    COMPLETED(Projects.projectAttentionCompleted, Projects.projectAttentionCompletedNote);
    val title: String get() = title(OrbitL10n(UiLanguage.EN))
    val note: String get() = note(OrbitL10n(UiLanguage.EN))
    fun title(l10n: OrbitL10n) = l10n.t(titleKey)
    fun note(l10n: OrbitL10n) = l10n.t(noteKey)
    val defaultCollapsed get() = this == COMPLETED
}

/** OrbitKit `ProjectAttentionReason`; `rank` is the one tier the five owner items and a coordinator's request to start the project
 * or to record it done share. DONE_REQUEST is that request ("Needs you · Ready to close"); READY_TO_CLOSE a project whose tasks all
 * settled and that nobody asked about. LANDED_WITHOUT_CONFIRMATION is work that reached main without the owner's confirmation (§10.7),
 * counted like a merge approval or a question (owner 2026-10-28). */
enum class AttentionReason(val rank: Int, val ownerItem: Boolean = false) {
    APPROVE_MERGE_TO_MAIN(1, true), COORDINATOR_QUESTION(1, true), ESCALATED_TO_YOU(1, true), FUSE_PAUSED(1, true),
    LANDED_WITHOUT_CONFIRMATION(1, true),
    READY_TO_START(1), DONE_REQUEST(1), NEEDS_USER(2), AUTO_REMEDIATION(3), NO_ACTIVITY_RUNNING(4), NO_ACTIVITY_READY(5),
    READY_TO_CLOSE(6), COORDINATOR_HANDLING(7);
    val needsYou get() = ownerItem || this == READY_TO_START || this == DONE_REQUEST
}

/** The chip beside a row's title: `warning` is something a person should look at, else the brand tone. */
data class AttentionChip(val warning: Boolean, val text: String)
data class IntegrationChip(val text: String, val branch: Boolean)

/** OrbitKit `ProjectDrawerMark`: how a project reads as one line of the navigation drawer. */
sealed interface DrawerMark {
    /** Something is waiting on the reader, with how many things wait ([ProjectAttention.needsYouItemCount]): the row's amber count. */
    data class NeedsYou(val count: Int) : DrawerMark
    /** Tasks are running, its coordinator is working, or a landing is in flight. */
    data object Running : DrawerMark
    data object Idle : DrawerMark
}

/** OrbitKit `ProjectCoordinatorPulse`: what the live session list says about a project's coordinator conversation — whether it draws
 * the list's running spinner, and its newest turn, activity the project's own task stamps do not record. The drawer's project rows
 * are fetched, but a coordinator's turns arrive with the session list: read beside the row, they make a project whose coordinator is
 * working read as running, and sort where the work is, as soon as the session list shows it rather than at the next fetch. */
data class CoordinatorPulse(val working: Boolean, val lastTurnAt: String?)

/** A port of OrbitKit `ProjectAttention` over the `GET /projects` rows: a row first answers whether
 * something requires a person, then whether work is running; raw `ready` counts never rank projects. */
object ProjectAttention {
    private const val MINUTE = 60.0
    private const val HOUR = 3_600.0
    private const val DAY = 86_400.0
    /** The five owner items in the order a tie between them is settled — the contract's own order (§7.1 V1). */
    private val ownerItemOrder = listOf("PROMOTION_APPROVAL", "COORDINATOR_QUESTION", "ESCALATED", "FUSE_PAUSED", "LANDED_WITHOUT_CONFIRMATION")
    private val en = OrbitL10n(UiLanguage.EN)
    val readyToStartSays: String get() = en.t(Projects.projectNeedsStart)
    /** The sixth, in the words the coordinator's session row and the project page say it: its coordinator asked to record it done. */
    val readyToCloseSays: String get() = en.t(Projects.projectNeedsClose)

    private fun at(iso: String?): Double = ProjectTime.parse(iso)?.let { it.toEpochMilli() / 1000.0 } ?: Double.NEGATIVE_INFINITY
    private fun seconds(now: Instant) = now.toEpochMilli() / 1000.0
    private fun byInstantDesc(left: String?, right: String?): Int {
        val l = at(left); val r = at(right)
        return if (l == r) 0 else if (r > l) 1 else -1
    }
    /** Oldest real instant first; missing or invalid instants are unknown and sort last. */
    private fun byInstantAsc(left: String?, right: String?): Int {
        val l = at(left); val r = at(right)
        return when { l == r -> 0; l == Double.NEGATIVE_INFINITY -> 1; r == Double.NEGATIVE_INFINITY -> -1; l < r -> -1; else -> 1 }
    }
    private fun byId(a: JsonObject, b: JsonObject) = a.text("id").orEmpty().compareTo(b.text("id").orEmpty()).coerceIn(-1, 1)

    /** Whole quiet days, or null when the timestamp is missing, invalid, future, or still fresh. */
    private fun quietDays(lastActivityAt: String?, now: Instant): Int? {
        val at = at(lastActivityAt)
        if (at == Double.NEGATIVE_INFINITY) return null
        val quiet = seconds(now) - at
        return if (quiet < DAY) null else (quiet / DAY).toInt()
    }
    /** `<` cannot be written in a catalog message, so it is put before the span's own words here (web's `elapsedDayLabel`). */
    private fun elapsedDayLabel(iso: String?, now: Instant, l10n: OrbitL10n = en): String? {
        val at = at(iso)
        if (at == Double.NEGATIVE_INFINITY || at > seconds(now)) return null
        val days = ((seconds(now) - at) / DAY).toInt()
        return if (days == 0) "<${l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to 1))}" else l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to days))
    }
    internal fun elapsedLabel(iso: String?, now: Instant, l10n: OrbitL10n = en): String? {
        val at = at(iso)
        if (at == Double.NEGATIVE_INFINITY || at > seconds(now)) return null
        val waited = seconds(now) - at
        return when {
            waited < MINUTE -> "<${l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to 1))}"
            waited < HOUR -> l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to (waited / MINUTE).toInt()))
            waited < DAY -> l10n.t(Sessions.ownerRequestSpanHours, mapOf("count" to (waited / HOUR).toInt()))
            else -> l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to (waited / DAY).toInt()))
        }
    }

    private fun buckets(project: JsonObject) = project.obj("buckets") ?: JsonObject(emptyMap())
    private fun count(project: JsonObject, key: String) = buckets(project).number(key) ?: 0
    fun taskCount(project: JsonObject) = project.obj("_count")?.number("tasks") ?: 0
    fun open(project: JsonObject) = project.text("status") == "OPEN"

    /** Current servers report FAILED explicitly; the remainder is derived only for an older server. */
    fun failedTaskCount(project: JsonObject): Int = buckets(project).number("failed")
        ?: maxOf(0, taskCount(project) - listOf("running", "ready", "blocked", "awaitingVerification", "done", "cancelled").sumOf { count(project, it) })

    private fun autoRemediationBlockers(project: JsonObject) =
        (project.obj("attention")?.number("coordinatorBlockers") ?: 0) + (project.obj("attention")?.number("systemBlockers") ?: 0)
    private fun platformWorking(project: JsonObject) =
        (project.obj("integration")?.number("activeJobCount") ?: 0) > 0 ||
            ProjectListActiveCandidate.fromIntegration(project.obj("integration"))?.isMoving == true ||
            project.obj("coordinatorActivity")?.flag("working") == true

    /** The owner item the row leads with: the longest waiting, a fixed kind order settling a tie. */
    fun leadOwnerItem(project: JsonObject): JsonObject? {
        val items = project.obj("attention")?.objects("ownerItems").orEmpty()
        var lead: JsonObject? = null
        for (kind in ownerItemOrder) {
            val item = items.firstOrNull { it.text("kind") == kind } ?: continue
            if (lead == null || byInstantAsc(item.text("oldestWaitingSince"), lead.text("oldestWaitingSince")) < 0) lead = item
        }
        return lead
    }
    private fun startRequest(project: JsonObject) = project.obj("attention")?.obj("startRequest")?.takeIf { it.text("waitingSince") != null }
    /** The coordinator's open request to record this project done; the server sends it only while the project is OPEN. */
    private fun doneRequest(project: JsonObject) = project.obj("attention")?.obj("doneRequest")?.takeIf { it.text("waitingSince") != null }
    /** The start request leads when it has waited longest — the five first on a tie — unless a request to close waited longer still. */
    private fun startRequestLeads(project: JsonObject): Boolean {
        val start = startRequest(project) ?: return false
        doneRequest(project)?.let { done -> if (byInstantAsc(done.text("waitingSince"), start.text("waitingSince")) < 0) return false }
        val lead = leadOwnerItem(project) ?: return true
        return byInstantAsc(start.text("waitingSince"), lead.text("oldestWaitingSince")) < 0
    }
    /** The request to record the project done leads when it has waited longest — after the five and after a start on a tie. */
    private fun doneRequestLeads(project: JsonObject): Boolean {
        val done = doneRequest(project) ?: return false
        startRequest(project)?.let { start -> if (byInstantAsc(start.text("waitingSince"), done.text("waitingSince")) <= 0) return false }
        val lead = leadOwnerItem(project) ?: return true
        return byInstantAsc(done.text("waitingSince"), lead.text("oldestWaitingSince")) < 0
    }
    private fun needsYouSince(project: JsonObject) = when {
        startRequestLeads(project) -> startRequest(project)?.text("waitingSince")
        doneRequestLeads(project) -> doneRequest(project)?.text("waitingSince")
        else -> leadOwnerItem(project)?.text("oldestWaitingSince")
    }
    private fun reasonFor(kind: String?) = when (kind) {
        "PROMOTION_APPROVAL" -> AttentionReason.APPROVE_MERGE_TO_MAIN
        "COORDINATOR_QUESTION" -> AttentionReason.COORDINATOR_QUESTION
        "ESCALATED" -> AttentionReason.ESCALATED_TO_YOU
        "FUSE_PAUSED" -> AttentionReason.FUSE_PAUSED
        "LANDED_WITHOUT_CONFIRMATION" -> AttentionReason.LANDED_WITHOUT_CONFIRMATION
        else -> null
    }

    // The drawer (OrbitKit `ProjectAttention`, `MARK: the drawer`).

    /** The five owner items this project is waiting on the reader for, of the kinds this build names. */
    private fun waitingOwnerItems(project: JsonObject): List<JsonObject> {
        if (!open(project)) return emptyList()
        return project.obj("attention")?.objects("ownerItems").orEmpty().filter { it.text("kind") in ownerItemOrder && (it.number("count") ?: 0) > 0 }
    }
    /** The coordinator's request to start this project, while it is open and waiting on the reader. */
    private fun waitingStartRequest(project: JsonObject) = if (open(project)) startRequest(project) else null
    /** The coordinator's request to record this project done, while it is open and waiting on the reader. */
    private fun waitingDoneRequest(project: JsonObject) = if (open(project)) doneRequest(project) else null

    /** How many things wait on the reader in this project — a merge to approve, a question, an escalation, a pause, work that landed
     * without their confirmation, and a coordinator asking to start it or to record it done — together: the drawer row's amber count
     * (`ProjectAttention.needsYouItemCount`, web's `projectNeedsYouCount`). An owner item of a kind this build does not name counts
     * nothing, and a closed project asks nothing, whatever it still carries. */
    fun needsYouItemCount(project: JsonObject): Int =
        waitingOwnerItems(project).sumOf { it.number("count") ?: 0 } + (if (waitingStartRequest(project) != null) 1 else 0) +
            (if (waitingDoneRequest(project) != null) 1 else 0)

    /** Whether anything is waiting on the reader in this project: one of the five owner items, or its coordinator asking to start it
     * or to record it done. */
    fun needsYou(project: JsonObject) = needsYouItemCount(project) > 0

    /** When the reader was first asked — the oldest of the things waiting on them. */
    private fun oldestWait(project: JsonObject): String? {
        var oldest = waitingStartRequest(project)?.text("waitingSince")
        val done = waitingDoneRequest(project)?.text("waitingSince")
        if (done != null && (oldest == null || byInstantAsc(done, oldest) < 0)) oldest = done
        for (item in waitingOwnerItems(project)) {
            if (oldest == null || byInstantAsc(item.text("oldestWaitingSince"), oldest) < 0) oldest = item.text("oldestWaitingSince")
        }
        return oldest
    }

    /** A drawer row's mark: how many things wait on the reader; else running while tasks run, its coordinator works — as the live
     * session list says ([coordinator]) when it has the conversation, else as the row's own `coordinatorActivity` says — or a landing
     * is in flight; else idle. */
    fun drawerMark(project: JsonObject, coordinator: CoordinatorPulse? = null): DrawerMark {
        val waiting = needsYouItemCount(project)
        if (waiting > 0) return DrawerMark.NeedsYou(waiting)
        val working = if (coordinator != null) coordinator.working else project.obj("coordinatorActivity")?.flag("working") == true
        if (count(project, "running") > 0 || working || (project.obj("integration")?.number("activeJobCount") ?: 0) > 0 ||
            ProjectListActiveCandidate.fromIntegration(project.obj("integration"))?.isMoving == true) return DrawerMark.Running
        return DrawerMark.Idle
    }

    /** The coordinator conversations in a live session list, by [SessionProjectGrouping.key] of the project each coordinates. The
     * running test is the session list's own spinner ([isRunning]), so the two marks cannot disagree about one conversation. */
    fun coordinatorPulses(sessions: List<DirectorySession>): Map<String, CoordinatorPulse> {
        val pulses = mutableMapOf<String, CoordinatorPulse>()
        for (session in sessions) {
            val projectId = session.projectMembership?.takeIf { it.isCoordinator }?.projectId ?: continue
            val key = SessionProjectGrouping.key(projectId)
            val seen = pulses[key]
            val newest = if (at(session.lastTurnAt) > at(seen?.lastTurnAt)) session.lastTurnAt else seen?.lastTurnAt
            pulses[key] = CoordinatorPulse(session.isRunning() || seen?.working == true, newest)
        }
        return pulses
    }

    /** A project's newest activity: its latest task write, or its coordinator's latest turn when that is newer. */
    private fun latestActivity(project: JsonObject, coordinators: Map<String, CoordinatorPulse>): String? {
        val pulse = project.text("id")?.let { coordinators[SessionProjectGrouping.key(it)] }
        val turn = if (pulse != null) pulse.lastTurnAt else project.obj("coordinatorActivity")?.text("lastTurnAt")
        return if (at(turn) > at(project.text("lastActivityAt"))) turn else project.text("lastActivityAt")
    }

    /** The drawer's project rows: open projects only, the ones waiting on the reader first (longest wait first), then by most recent
     * activity — a task write or a coordinator turn, whichever is newer — then the newest created. */
    fun drawerProjects(all: List<JsonObject>, coordinators: Map<String, CoordinatorPulse> = emptyMap()): List<JsonObject> =
        all.filter(::open).sortedWith { a, b -> drawerOrder(a, b, coordinators) }

    private fun drawerOrder(a: JsonObject, b: JsonObject, coordinators: Map<String, CoordinatorPulse>): Int {
        val aNeeds = needsYou(a); val bNeeds = needsYou(b)
        if (aNeeds != bNeeds) return if (aNeeds) -1 else 1
        if (aNeeds) {
            val byWait = byInstantAsc(oldestWait(a), oldestWait(b))
            if (byWait != 0) return byWait
        }
        val byActivity = byInstantDesc(latestActivity(a, coordinators), latestActivity(b, coordinators))
        if (byActivity != 0) return byActivity
        val byCreated = byInstantDesc(a.text("createdAt"), b.text("createdAt"))
        if (byCreated != 0) return byCreated
        return byId(a, b)
    }

    /** Why an OPEN project needs a visible signal (`ProjectAttention.reason(of:now:)`). */
    fun reason(project: JsonObject, now: Instant): AttentionReason? {
        if (!open(project)) return null
        if (startRequestLeads(project)) return AttentionReason.READY_TO_START
        if (doneRequestLeads(project)) return AttentionReason.DONE_REQUEST
        leadOwnerItem(project)?.let { lead -> reasonFor(lead.text("kind"))?.let { return it } }
        if (autoRemediationBlockers(project) > 0) return AttentionReason.AUTO_REMEDIATION
        if ((project.obj("attention")?.number("userBlockers") ?: 0) > 0) return AttentionReason.NEEDS_USER
        val working = platformWorking(project)
        val quiet = if (working) null else quietDays(project.text("lastActivityAt"), now)
        val running = count(project, "running"); val ready = count(project, "ready")
        if (running > 0 && quiet != null) return AttentionReason.NO_ACTIVITY_RUNNING
        if (running == 0 && ready > 0 && quiet != null) return AttentionReason.NO_ACTIVITY_READY
        if (project.obj("attention")?.obj("coordinatorItems") != null) return AttentionReason.COORDINATOR_HANDLING
        val unsettled = running + ready + count(project, "blocked") + count(project, "awaitingVerification") + failedTaskCount(project)
        if (!working && unsettled == 0 && count(project, "done") + count(project, "cancelled") > 0) return AttentionReason.READY_TO_CLOSE
        return null
    }

    /** Every project lands in exactly one lane; a status this build does not know is Completed. */
    fun lane(project: JsonObject, now: Instant): ProjectLane {
        if (!open(project)) return ProjectLane.COMPLETED
        val reason = reason(project, now)
        if (reason == AttentionReason.AUTO_REMEDIATION || reason?.needsYou == true) return ProjectLane.ATTENTION
        if (platformWorking(project)) return ProjectLane.RUNNING
        val running = count(project, "running"); val ready = count(project, "ready")
        val quietRunning = running > 0 && quietDays(project.text("lastActivityAt"), now) != null
        if (running > 0 && !quietRunning) return ProjectLane.RUNNING
        if (reason != null && reason != AttentionReason.COORDINATOR_HANDLING) return ProjectLane.ATTENTION
        if (reason == AttentionReason.COORDINATOR_HANDLING && ready == 0) return ProjectLane.WAITING
        if (taskCount(project) == 0) return ProjectLane.DEFINITION
        if (ready > 0) return ProjectLane.READY
        if (count(project, "blocked") > 0 || count(project, "awaitingVerification") > 0) return ProjectLane.WAITING
        if (failedTaskCount(project) > 0) return ProjectLane.WAITING
        return ProjectLane.DEFINITION
    }

    private fun severityRank(severity: String?) = when (severity) { "CRITICAL" -> 0; "WARNING" -> 1; "INFO" -> 2; else -> Int.MAX_VALUE }
    private fun severityLabel(severity: String?, l10n: OrbitL10n) = when (severity) {
        "CRITICAL" -> l10n.t(Projects.projectSeverityCritical); "WARNING" -> l10n.t(Projects.projectSeverityWarning)
        "INFO" -> l10n.t(Projects.projectSeverityInfo); else -> null
    }

    /** The visible order inside one lane. */
    fun ordered(projects: List<JsonObject>, lane: ProjectLane, now: Instant): List<JsonObject> =
        projects.sortedWith { a, b -> compare(a, b, lane, now) }

    private fun compare(a: JsonObject, b: JsonObject, lane: ProjectLane, now: Instant): Int {
        fun activity(c: Int) = if (c != 0) c else byId(a, b)
        return when (lane) {
            ProjectLane.ATTENTION -> {
                val left = reason(a, now); val right = reason(b, now)
                val byReason = compareValues(left?.rank ?: Int.MAX_VALUE, right?.rank ?: Int.MAX_VALUE)
                if (byReason != 0) return byReason
                if (left != null && right != null && left.needsYou && right.needsYou) {
                    val byWait = byInstantAsc(needsYouSince(a), needsYouSince(b))
                    if (byWait != 0) return byWait
                }
                if ((left == AttentionReason.NEEDS_USER && right == AttentionReason.NEEDS_USER) ||
                    (left == AttentionReason.AUTO_REMEDIATION && right == AttentionReason.AUTO_REMEDIATION)) {
                    val bySeverity = compareValues(severityRank(a.obj("attention")?.text("maxSeverity")), severityRank(b.obj("attention")?.text("maxSeverity")))
                    if (bySeverity != 0) return bySeverity
                    val byAge = byInstantAsc(a.obj("attention")?.text("attentionSinceAt"), b.obj("attention")?.text("attentionSinceAt"))
                    if (byAge != 0) return byAge
                }
                activity(byInstantAsc(a.text("lastActivityAt"), b.text("lastActivityAt")))
            }
            ProjectLane.RUNNING, ProjectLane.COMPLETED -> activity(byInstantDesc(a.text("lastActivityAt"), b.text("lastActivityAt")))
            ProjectLane.DEFINITION -> activity(a.text("title").orEmpty().compareTo(b.text("title").orEmpty(), ignoreCase = true).coerceIn(-1, 1))
            ProjectLane.READY, ProjectLane.WAITING -> activity(byInstantAsc(a.text("lastActivityAt"), b.text("lastActivityAt")))
        }
    }

    /** All six lanes in order, each ordered for display (empty ones included — the view drops them). */
    fun lanes(all: List<JsonObject>, now: Instant): List<Pair<ProjectLane, List<JsonObject>>> {
        val grouped = all.groupBy { lane(it, now) }
        return ProjectLane.entries.map { it to ordered(grouped[it].orEmpty(), it, now) }
    }

    /** What the coordinator is doing with the item it holds, by its kind (the web's `COORDINATOR_LEAD_COPY`). */
    private fun coordinatorLeadCopy(kind: String?, l10n: OrbitL10n) = when (kind) {
        "INTEGRATION_CONFLICT" -> l10n.t(Projects.projectLeadConflict)
        "INTEGRATION_CHECK_FAILED" -> l10n.t(Projects.projectLeadCheckFailed)
        "INTEGRATION_ERROR" -> l10n.t(Projects.projectLeadIntegrationError)
        "TASK_FAILED" -> l10n.t(Projects.projectLeadTaskFailed)
        "DELIVERY_REVIEW" -> l10n.t(Projects.projectLeadDeliveryReview)
        // §10.7: work not seen on its line, in the words its `need` uses (the browser's `COORDINATOR_LEAD_COPY`, settled by R29-10).
        "LANDING_UNOBSERVED" -> l10n.t(Projects.projectLeadUnobserved)
        else -> null
    }

    /** What the row says the owner must do, by the item's kind; a merge names the project's main branch, [main]. */
    fun ownerItemSays(item: JsonObject, main: String = RunSettings.defaultMainBranch, l10n: OrbitL10n = en): String? {
        val count = item.number("count") ?: 0
        return when (item.text("kind")) {
            "PROMOTION_APPROVAL" -> l10n.t(Projects.projectNeedsMergeApproval, mapOf("main" to main))
            "COORDINATOR_QUESTION" -> l10n.t(Projects.projectNeedsAnswer, mapOf("count" to count))
            "ESCALATED" -> l10n.t(Projects.projectNeedsEscalated, mapOf("count" to count))
            "FUSE_PAUSED" -> l10n.t(Projects.projectFusePaused)
            "LANDED_WITHOUT_CONFIRMATION" -> l10n.t(Projects.projectNeedsLandedUnconfirmed)
            else -> null
        }
    }

    private fun joined(vararg parts: String?) = parts.filterNotNull().joinToString(" · ")

    /** The chip beside the title, or null for a row that needs none (`ProjectAttention.chip(of:now:)`). */
    fun chip(project: JsonObject, now: Instant, l10n: OrbitL10n = en): AttentionChip? {
        val reason = reason(project, now) ?: return null
        val attention = project.obj("attention")
        fun blockers(n: Int) = l10n.t(Projects.projectBlockerCount, mapOf("count" to n))
        return when (reason) {
            AttentionReason.READY_TO_START -> AttentionChip(true, joined(l10n.t(Projects.projectNeedsStart), elapsedLabel(startRequest(project)?.text("waitingSince"), now, l10n)))
            AttentionReason.DONE_REQUEST -> AttentionChip(true, joined(l10n.t(Projects.projectNeedsClose), elapsedLabel(doneRequest(project)?.text("waitingSince"), now, l10n)))
            AttentionReason.APPROVE_MERGE_TO_MAIN, AttentionReason.COORDINATOR_QUESTION, AttentionReason.ESCALATED_TO_YOU, AttentionReason.FUSE_PAUSED,
            AttentionReason.LANDED_WITHOUT_CONFIRMATION -> {
                val item = leadOwnerItem(project) ?: return null
                // The row's `mainBranch` (`GET /projects`): the project's main branch, null with no repository bound.
                val says = ownerItemSays(item, RunSettings.mainBranchName(project.text("mainBranch")), l10n) ?: return null
                AttentionChip(true, joined(says, elapsedLabel(item.text("oldestWaitingSince"), now, l10n)))
            }
            AttentionReason.COORDINATOR_HANDLING -> {
                val held = attention?.obj("coordinatorItems") ?: return null
                AttentionChip(false, joined(l10n.t(Projects.projectCoordinator), coordinatorLeadCopy(held.text("leadKind"), l10n),
                    elapsedLabel(held.text("oldestWaitingSince"), now, l10n)))
            }
            AttentionReason.NEEDS_USER -> AttentionChip(true, joined(l10n.t(Common.needsYou), severityLabel(attention?.text("maxSeverity"), l10n),
                elapsedDayLabel(attention?.text("attentionSinceAt"), now, l10n), blockers(attention?.number("userBlockers") ?: 0)))
            AttentionReason.AUTO_REMEDIATION -> {
                val user = attention?.number("userBlockers") ?: 0
                AttentionChip(true, joined(l10n.t(Projects.projectAutoRemediation), l10n.t(Projects.projectCoordinatorOwned),
                    severityLabel(attention?.text("maxSeverity"), l10n), elapsedDayLabel(attention?.text("attentionSinceAt"), now, l10n),
                    blockers(autoRemediationBlockers(project)), if (user > 0) l10n.t(Projects.projectNeedYou, mapOf("count" to user)) else null))
            }
            AttentionReason.READY_TO_CLOSE -> {
                val settled = count(project, "done") + count(project, "cancelled")
                val total = listOf("running", "ready", "blocked", "awaitingVerification").sumOf { count(project, it) } + failedTaskCount(project) + settled
                AttentionChip(false, l10n.t(Projects.projectSettledStillOpen, mapOf("settled" to settled, "total" to total)))
            }
            AttentionReason.NO_ACTIVITY_RUNNING -> quietDays(project.text("lastActivityAt"), now)?.let { AttentionChip(true, l10n.t(Projects.projectQuietRunning, mapOf("days" to it))) }
            AttentionReason.NO_ACTIVITY_READY -> quietDays(project.text("lastActivityAt"), now)?.let { AttentionChip(true, l10n.t(Projects.projectQuietReady, mapOf("days" to it))) }
        }
    }

    /** The line a row lands on, in the branch's own name; null when no line has been decided. */
    fun integrationChip(project: JsonObject): IntegrationChip? {
        val integration = project.obj("integration") ?: return null
        val ref = integration.text("ref")?.takeIf { it.isNotEmpty() } ?: return null
        return IntegrationChip(ref, integration.text("line") == "PROJECT_BRANCH")
    }

    /** The index's search: title or goal, case-insensitive (`ProjectsListView.filtered`). */
    fun matches(project: JsonObject, query: String): Boolean {
        val needle = query.trim()
        return needle.isEmpty() || project.text("title").orEmpty().contains(needle, ignoreCase = true) ||
            project.text("goal").orEmpty().contains(needle, ignoreCase = true)
    }
}

/** `RelativeTime` for the project pages: the instant reader, and the row's compact age. `ago`/`span`
 * are `SharePanelCopy`'s ports of the same functions. */
object ProjectTime {
    fun parse(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }
    fun between(from: Instant, to: Instant): Double = (to.toEpochMilli() - from.toEpochMilli()) / 1000.0
    /** `RelativeTime.elapsed`: "42s", "5m", "3h", "2d". */
    fun elapsed(iso: String?, now: Instant, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        val date = parse(iso) ?: return null
        val diff = maxOf(0.0, between(date, now))
        return SpanWords.span(when {
            diff < 60 -> "${diff.toInt()}s"
            diff < 3_600 -> "${(diff / 60).toInt()}m"
            diff < 86_400 -> "${(diff / 3_600).toInt()}h"
            else -> "${(diff / 86_400).toInt()}d"
        }, l10n)
    }
    fun span(seconds: Double, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        SpanWords.span(io.orbitd.android.taskprojects.SharePanelCopy.span(seconds), l10n)
    fun ago(iso: String?, now: Instant, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        iso?.let { io.orbitd.android.taskprojects.SharePanelCopy.ago(it, now) }?.let { SpanWords.ago(it, l10n) }
}
