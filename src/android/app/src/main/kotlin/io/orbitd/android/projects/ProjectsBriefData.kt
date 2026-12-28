package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.cards.ProjectsBrief.Kind
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import java.time.Instant

/**
 * What the Brief reads (contract §13.8), cut to `ProjectsBrief.Project`: the `GET /projects` rows say which OPEN projects have
 * something waiting on the owner; only those are read further — `GET /projects/:id/open-items` for the owner items and the start
 * and done requests, `GET /projects/:id` for the USER-owned blockers. Nothing here writes.
 */
object ProjectsBriefData {
    /** `ownerItemKind`'s escalation reasons (apiserver project-open-item.ts `OPEN_ITEM_ESCALATION_REASONS`). */
    private val escalationReasons = setOf("NO_COORDINATOR", "COORDINATOR_ENDED", "CHAIN_LIMIT", "ESCALATED", "HANDED_OVER")
    private val ownedAsIs = setOf("PROMOTION_APPROVAL", "COORDINATOR_QUESTION", "FUSE_PAUSED", "LANDED_WITHOUT_CONFIRMATION")

    /** The owner item an open-items row is, the server's `ownerItemKind`: only the owner's, never one still in the coordinator's
     * hands. Null for every row the Brief does not draw. */
    fun ownerItemKind(row: JsonObject): Kind? {
        if (row.text("assignee") != "OWNER") return null
        val kind = row.text("kind")
        if (kind in ownedAsIs) return Kind.valueOf(kind!!)
        return if (row.text("assigneeReason") in escalationReasons) Kind.ESCALATED else null
    }

    /** Whether [anchor] — where a Brief row's press goes (contract §13.5) — names this open item, its id in either spelling. */
    fun named(anchor: String, row: JsonObject): Boolean {
        val kind = ownerItemKind(row) ?: return false
        val item = ProjectsBrief.Item(kind, row.text("itemId").orEmpty(), row.text("waitingSince"),
            landingCandidateId = row.text("landingCandidateId"), promotionId = row.text("promotionId"))
        val own = (ProjectsBrief.target(item, "") as? ProjectsBrief.Target.ProjectPage)?.anchor ?: return false
        if (own == anchor) return true
        val prefix = listOf("question-", "promotion-", "open-item-", "fuse-").firstOrNull(own::startsWith) ?: return false
        return anchor.startsWith(prefix) && ObjectId.same(own.removePrefix(prefix), anchor.removePrefix(prefix))
    }

    /** Whether the list row says the project has an owner item, a start request or a done request: its open items are read. */
    fun asksThroughOpenItems(project: JsonObject): Boolean {
        if (!ProjectAttention.open(project)) return false
        val attention = project.obj("attention") ?: return false
        return attention.objects("ownerItems").any { (it.number("count") ?: 0) > 0 } ||
            attention.obj("startRequest")?.text("waitingSince") != null || attention.obj("doneRequest")?.text("waitingSince") != null
    }

    /** Whether the list row counts a USER-owned blocker: the project's document is read for them. */
    fun asksThroughBlockers(project: JsonObject): Boolean =
        ProjectAttention.open(project) && (project.obj("attention")?.number("userBlockers") ?: 0) > 0

    private fun later(a: String?, b: String?): String? {
        val at = ProjectTime.parse(a); val bt = ProjectTime.parse(b)
        return when { at == null -> b; bt == null -> a; bt.isAfter(at) -> b; else -> a }
    }

    /** One OPEN list row as the Brief reads it, with what its open items and its document said (null when not read). */
    fun project(row: JsonObject, openItems: JsonObject?, document: JsonObject?): ProjectsBrief.Project {
        val id = row.text("id").orEmpty()
        val items = mutableListOf<ProjectsBrief.Item>()
        document?.obj("blockers")?.objects("open").orEmpty().filter { it.text("owner") == "USER" }.forEach { blocker ->
            items += ProjectsBrief.Item(Kind.BLOCKER, blocker.text("id").orEmpty(), blocker.text("escalatedAt") ?: blocker.text("firstSeenAt"),
                text = blocker.text("requiredAction"), severity = blocker.text("severity"))
        }
        val candidate = openItems?.obj("awaitingLandingCandidate")
        openItems?.objects("needsYou").orEmpty().forEach { item ->
            val kind = ownerItemKind(item) ?: return@forEach
            val text = when (kind) {
                Kind.COORDINATOR_QUESTION -> item.obj("translation")?.takeUnless { it.flag("failed") }?.text("question")
                    ?: item.obj("question")?.text("question")
                Kind.ESCALATED -> item.text("title")
                else -> null
            }
            val candidateId = item.text("landingCandidateId")
            // A merge approval: the tasks its candidate includes, known only when the served candidate is this one.
            val taskCount = if (kind == Kind.PROMOTION_APPROVAL && candidateId != null && candidate?.text("id") == candidateId)
                (candidate["sourceTaskIds"] as? JsonArray)?.size else null
            items += ProjectsBrief.Item(kind, item.text("itemId").orEmpty(), item.text("waitingSince"), text = text,
                taskCount = taskCount, landingCandidateId = candidateId, promotionId = item.text("promotionId"))
        }
        openItems?.obj("startRequest")?.let { start ->
            // The tasks its plan files: a project not started yet holds only those.
            items += ProjectsBrief.Item(Kind.START_REQUEST, start.text("itemId").orEmpty(), start.text("waitingSince"),
                taskCount = row.obj("_count")?.number("tasks"))
        }
        openItems?.obj("doneRequest")?.let { done ->
            items += ProjectsBrief.Item(Kind.DONE_REQUEST, done.text("itemId").orEmpty(), done.text("waitingSince"),
                gapCount = done.obj("doneRequest")?.let { it.objects("gaps").size })
        }
        val coordinator = row.obj("coordinatorActivity")
        return ProjectsBrief.Project(id, row.text("title").orEmpty(), RunSettings.mainBranchName(row.text("mainBranch")),
            later(row.text("lastActivityAt"), coordinator?.text("lastTurnAt")), hasCoordinator = coordinator != null, items = items)
    }

    /** Every OPEN project of the list, in its order. */
    fun projects(rows: List<JsonObject>, openItems: Map<String, JsonObject>, documents: Map<String, JsonObject>): List<ProjectsBrief.Project> =
        rows.filter(ProjectAttention::open).map { row -> row.text("id").orEmpty().let { project(row, openItems[it], documents[it]) } }

    /** The rest line's halves as All projects filters them: the OPEN projects with nothing asking that moved today, or that are quiet. */
    enum class RestFilter { MOVED_TODAY, QUIET }

    fun matches(project: ProjectsBrief.Project, filter: RestFilter, now: Instant): Boolean =
        project.items.isEmpty() && ProjectsBrief.movedToday(project, now.toString()) == (filter == RestFilter.MOVED_TODAY)
}
