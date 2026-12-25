package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import java.time.Instant

/**
 * The Brief: the Projects page's default view (docs/project-integration-line-contract.md §13, revision 49; design board
 * docs/mocks/projects-brief/board.png, revision 3). Every owner-facing item of every OPEN project, as rows of equal weight in two
 * groups, longest wait first, one row per project per group; then one line for the rest of the projects and one closing line.
 *
 * A hand port of `briefView` in src/shared/src/projects-brief.ts (the web's and OrbitKit's rule): `ProjectsBriefParityTest` runs it
 * over every case of `projects-brief.fixture.json`, which the other clients read too. Nothing here approves anything: each row
 * names the existing review surface it opens ([Target]); the Brief is project-scoped, never a global inbox. The All projects view
 * keeps its own rules (`ProjectAttention`).
 */
object ProjectsBrief {
    /** Every owner-facing kind a row can be, declared in the order a tie in waiting time is settled (`BRIEF_ITEM_KINDS`). */
    enum class Kind { PROMOTION_APPROVAL, COORDINATOR_QUESTION, ESCALATED, FUSE_PAUSED, LANDED_WITHOUT_CONFIRMATION, DONE_REQUEST, BLOCKER, START_REQUEST }

    enum class Group(val title: String, val note: String) {
        UNDER_WAY("Work already under way", "blockers, questions, merges and other items on running projects · longest wait first"),
        NOT_STARTED("Not started yet", "Start requests · longest wait first"),
    }

    /** Which group each kind is drawn in. Only a start request is about a project not started yet. */
    fun groupOf(kind: Kind) = if (kind == Kind.START_REQUEST) Group.NOT_STARTED else Group.UNDER_WAY

    /** Rows one project draws in one group: its oldest item; the rest are counted on that row. */
    const val PER_PROJECT_ROWS = 1
    /** Rows a group draws before it says "first 5 shown" and offers Show all (the many state). */
    const val GROUP_ROW_LIMIT = 5
    /** Without a write for this long a project is quiet; within it, it moved today. */
    const val QUIET_MS = 24L * 60 * 60 * 1000

    private val defaultL10n = OrbitL10n(UiLanguage.EN)

    const val TAB = "Brief"
    const val ALL_PROJECTS_TAB = "All projects"
    const val RETRY = "Retry"
    const val REPLY_TO_COORDINATOR = "Reply to coordinator"
    const val START_A_COORDINATOR = "Start a coordinator"
    const val FIRST_SHOWN = "first $GROUP_ROW_LIMIT shown"

    fun groupTitle(group: Group, l10n: OrbitL10n = defaultL10n) = l10n.t(
        if (group == Group.UNDER_WAY) Projects.briefGroupUnderWayTitle else Projects.briefGroupNotStartedTitle,
    )

    fun groupNote(group: Group, l10n: OrbitL10n = defaultL10n) = l10n.t(
        if (group == Group.UNDER_WAY) Projects.briefGroupUnderWayNote else Projects.briefGroupNotStartedNote,
    )

    fun firstShown(l10n: OrbitL10n = defaultL10n) = l10n.t(Projects.briefFirstShown, mapOf("limit" to GROUP_ROW_LIMIT.toString()))

    /** The kind label each row leads with, exactly as drawn. */
    fun kindLabel(kind: Kind, l10n: OrbitL10n = defaultL10n) = l10n.t(when (kind) {
        Kind.BLOCKER -> Projects.briefKindBlocker
        Kind.COORDINATOR_QUESTION -> Projects.briefKindQuestion
        Kind.PROMOTION_APPROVAL -> Projects.briefKindMerge
        Kind.ESCALATED -> Projects.briefKindEscalated
        Kind.FUSE_PAUSED -> Projects.briefKindSpendFuse
        Kind.LANDED_WITHOUT_CONFIRMATION -> Projects.briefKindLanded
        Kind.DONE_REQUEST -> Projects.briefKindDone
        Kind.START_REQUEST -> Projects.briefKindStart
    })

    /** The row's button, and the shorter word a phone-width row draws in its place. */
    fun button(kind: Kind, l10n: OrbitL10n = defaultL10n): Pair<String, String> = when (kind) {
        Kind.BLOCKER -> l10n.t(Projects.briefButtonBlocker) to l10n.t(Projects.briefButtonBlockerCompact)
        Kind.COORDINATOR_QUESTION -> l10n.t(Projects.briefButtonQuestion) to l10n.t(Projects.briefButtonQuestionCompact)
        Kind.PROMOTION_APPROVAL -> l10n.t(Projects.briefButtonMerge) to l10n.t(Projects.briefButtonMergeCompact)
        Kind.ESCALATED -> l10n.t(Projects.briefButtonEscalated) to l10n.t(Projects.briefButtonEscalatedCompact)
        Kind.FUSE_PAUSED -> l10n.t(Projects.briefButtonSpendFuse) to l10n.t(Projects.briefButtonSpendFuseCompact)
        Kind.LANDED_WITHOUT_CONFIRMATION -> l10n.t(Projects.briefButtonLanded) to l10n.t(Projects.briefButtonLandedCompact)
        Kind.DONE_REQUEST -> l10n.t(Projects.briefButtonDone) to l10n.t(Projects.briefButtonDoneCompact)
        Kind.START_REQUEST -> l10n.t(Projects.briefButtonStart) to l10n.t(Projects.briefButtonStartCompact)
    }

    /** The kinds whose row also offers the project's coordinator conversation, for "not yet, because…". */
    val SECONDARY_KINDS = setOf(Kind.BLOCKER, Kind.ESCALATED, Kind.START_REQUEST)

    /** What "+N more … on this project" calls N items of one kind: one, many. */
    fun noun(kind: Kind): Pair<String, String> = when (kind) {
        Kind.BLOCKER -> "blocker" to "blockers"
        Kind.COORDINATOR_QUESTION -> "question" to "questions"
        Kind.PROMOTION_APPROVAL -> "merge approval" to "merge approvals"
        Kind.ESCALATED -> "escalated item" to "escalated items"
        Kind.FUSE_PAUSED -> "spend-fuse pause" to "spend-fuse pauses"
        Kind.LANDED_WITHOUT_CONFIRMATION -> "unconfirmed landing" to "unconfirmed landings"
        Kind.DONE_REQUEST -> "done request" to "done requests"
        Kind.START_REQUEST -> "start request" to "start requests"
    }

    private fun moreKey(kind: Kind) = when (kind) {
        Kind.BLOCKER -> Projects.briefMoreBlocker
        Kind.COORDINATOR_QUESTION -> Projects.briefMoreQuestion
        Kind.PROMOTION_APPROVAL -> Projects.briefMoreMerge
        Kind.ESCALATED -> Projects.briefMoreEscalated
        Kind.FUSE_PAUSED -> Projects.briefMoreSpendFuse
        Kind.LANDED_WITHOUT_CONFIRMATION -> Projects.briefMoreLanded
        Kind.DONE_REQUEST -> Projects.briefMoreDone
        Kind.START_REQUEST -> Projects.briefMoreStart
    }

    /** The many state's filter chips, in the order they are drawn after `All <n>`. */
    val CHIP_ORDER = listOf(Kind.BLOCKER, Kind.COORDINATOR_QUESTION, Kind.START_REQUEST, Kind.PROMOTION_APPROVAL, Kind.ESCALATED, Kind.FUSE_PAUSED,
        Kind.LANDED_WITHOUT_CONFIRMATION, Kind.DONE_REQUEST)
    fun chipLabel(kind: Kind) = when (kind) {
        Kind.BLOCKER -> "Blockers"
        Kind.COORDINATOR_QUESTION -> "Questions"
        Kind.START_REQUEST -> "Start"
        Kind.PROMOTION_APPROVAL -> "Merge"
        Kind.ESCALATED -> "Escalated"
        Kind.FUSE_PAUSED -> "Spend fuse"
        Kind.LANDED_WITHOUT_CONFIRMATION -> "Landed"
        Kind.DONE_REQUEST -> "Done"
    }

    private fun chipKey(kind: Kind) = when (kind) {
        Kind.BLOCKER -> Projects.briefChipBlockers
        Kind.COORDINATOR_QUESTION -> Projects.briefChipQuestions
        Kind.START_REQUEST -> Projects.briefChipStart
        Kind.PROMOTION_APPROVAL -> Projects.briefChipMerge
        Kind.ESCALATED -> Projects.briefChipEscalated
        Kind.FUSE_PAUSED -> Projects.briefChipSpendFuse
        Kind.LANDED_WITHOUT_CONFIRMATION -> Projects.briefChipLanded
        Kind.DONE_REQUEST -> Projects.briefChipDone
    }

    private fun severityLabel(severity: String?, l10n: OrbitL10n) = when (severity) {
        "CRITICAL" -> l10n.t(Projects.briefSeverityCritical)
        "WARNING" -> l10n.t(Projects.briefSeverityWarning)
        "INFO" -> l10n.t(Projects.briefSeverityInfo)
        else -> null
    }

    /** One owner-facing item, cut to the fields the row reads (`BriefItem`). */
    data class Item(
        val kind: Kind,
        /** The blocker's id for BLOCKER; the open item's `itemId` for every other kind. */
        val id: String,
        /** For a blocker `coalesce(escalatedAt, firstSeenAt)`, for an item its `waitingSince`. */
        val waitingSince: String?,
        /** A blocker's `requiredAction`, a question's `question.question`, an escalated item's `title`. */
        val text: String? = null,
        /** BLOCKER only: INFO | WARNING | CRITICAL. */
        val severity: String? = null,
        /** START_REQUEST: the tasks its plan files. PROMOTION_APPROVAL: the tasks the candidate includes. */
        val taskCount: Int? = null,
        /** DONE_REQUEST: the gaps the request declares. */
        val gapCount: Int? = null,
        val landingCandidateId: String? = null,
        val promotionId: String? = null,
    )

    /** One OPEN project, as the Brief reads it (`BriefProject`). Closed projects are not passed in. */
    data class Project(
        val id: String,
        val title: String,
        val mainBranch: String?,
        /** The later of its last task write and its coordinator's last turn. */
        val lastActivityAt: String?,
        val hasCoordinator: Boolean,
        val items: List<Item>,
    )

    data class Input(
        val projects: List<Project>,
        /** The instant ages are measured to. */
        val now: String,
        /** When the projects were last read successfully. */
        val checkedAt: String,
        /** Whether the latest refresh failed; the projects are then what the last success read. */
        val refreshFailed: Boolean,
        /** `checkedAt` as the client's short local clock ("18:10"), for the failed state's sentences. */
        val checkedClock: String,
    )

    /** Where a row's press goes: a place on the project page, or the project's coordinator conversation. */
    sealed interface Target {
        val projectId: String
        data class ProjectPage(override val projectId: String, val anchor: String) : Target
        data class Coordinator(override val projectId: String, val intent: String?) : Target
    }

    data class Row(
        val kind: Kind,
        val projectId: String,
        val itemId: String,
        val kindLabel: String,
        val question: String,
        val context: String,
        /** "+N more <noun> on this project", or null when the row is the project's only item here. */
        val more: String?,
        val moreCount: Int,
        val button: String,
        val buttonCompact: String,
        val target: Target,
        /** "Reply to coordinator" / "Start a coordinator", or null for kinds that do not offer it. */
        val secondary: String?,
        val secondaryTarget: Target?,
        /** A blocker's severity word as [context] says it, which is drawn in red there. */
        val severity: String?,
    )

    data class GroupView(
        val group: Group,
        val title: String,
        /** The group's note, or "first 5 shown" when it is cut. */
        val note: String,
        /** Items in the group, not rows. */
        val count: Int,
        val rows: List<Row>,
        /** "Show all <count> ›" when the group is cut, else null. */
        val showAll: String?,
    )

    /** A filter chip of the many state; [kind] null is `All <n>`. */
    data class Chip(val kind: Kind?, val label: String)
    data class Banner(val text: String, val action: String)
    data class Rest(val movedToday: String?, val quiet: String?)
    enum class State { NORMAL, ZERO, MANY }

    data class View(
        val state: State,
        /** The last refresh failed: the rows are what was true at `checkedClock`. */
        val stale: Boolean,
        val banner: Banner?,
        val headline: String,
        val subline: String?,
        val chips: List<Chip>?,
        val groups: List<GroupView>,
        val rest: Rest?,
        val closing: String,
        val checked: String,
    )

    private const val MINUTE_MS = 60_000L
    private const val HOUR_MS = 60 * MINUTE_MS
    private const val DAY_MS = 24 * HOUR_MS

    private fun instant(at: String?): Long? = at?.takeIf { it.isNotEmpty() }?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

    /** How long something has waited: `<1m`, `20m`, `2h`, `3d`; null for a missing or future instant. */
    fun age(at: String?, now: String, l10n: OrbitL10n = defaultL10n): String? {
        val from = instant(at) ?: return null
        val to = instant(now) ?: return null
        if (from > to) return null
        val waited = to - from
        return when {
            waited < MINUTE_MS -> "<${l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to "1"))}"
            waited < HOUR_MS -> l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to (waited / MINUTE_MS).toString()))
            waited < DAY_MS -> l10n.t(Sessions.ownerRequestSpanHours, mapOf("count" to (waited / HOUR_MS).toString()))
            else -> l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to (waited / DAY_MS).toString()))
        }
    }

    private fun join(vararg parts: String?) = parts.filter { !it.isNullOrEmpty() }.joinToString(" · ")
    private fun requested(at: String?, now: String, l10n: OrbitL10n): String? {
        val from = instant(at) ?: return null
        val to = instant(now) ?: return null
        if (from > to) return null
        if (to - from < MINUTE_MS) return l10n.t(Projects.briefRequestedJustNow)
        val age = age(at, now, l10n) ?: return null
        return l10n.t(Projects.briefRequestedAgo, mapOf("age" to age))
    }
    private fun said(text: String?) = text?.trim()?.takeIf { it.isNotEmpty() }

    /** The row's question line. */
    fun question(item: Item, title: String, mainBranch: String?, l10n: OrbitL10n = defaultL10n): String {
        val main = mainBranch?.takeIf { it.isNotEmpty() } ?: "main"
        return when (item.kind) {
            Kind.BLOCKER -> said(item.text) ?: l10n.t(Projects.briefFallbackBlocker)
            Kind.COORDINATOR_QUESTION -> said(item.text) ?: l10n.t(Projects.briefFallbackQuestion)
            Kind.ESCALATED -> l10n.t(Projects.briefQuestionEscalated, mapOf("text" to (said(item.text) ?: l10n.t(Projects.briefFallbackEscalated))))
            Kind.PROMOTION_APPROVAL -> l10n.t(Projects.briefQuestionMerge, mapOf("title" to title, "main" to main))
            Kind.FUSE_PAUSED -> l10n.t(Projects.briefQuestionSpendFuse)
            Kind.LANDED_WITHOUT_CONFIRMATION -> l10n.t(Projects.briefQuestionLanded, mapOf("main" to main))
            Kind.DONE_REQUEST -> when (val gaps = item.gapCount) {
                null -> l10n.t(Projects.briefQuestionDone, mapOf("title" to title))
                0 -> l10n.t(Projects.briefQuestionDoneNoGaps, mapOf("title" to title))
                else -> l10n.t(Projects.briefQuestionDoneWithGaps, mapOf("title" to title, "count" to gaps))
            }
            Kind.START_REQUEST -> l10n.t(Projects.briefQuestionStart, mapOf("title" to title))
        }
    }

    /** The row's context line, before "+N more …". */
    fun context(item: Item, title: String, now: String, l10n: OrbitL10n = defaultL10n): String {
        val age = age(item.waitingSince, now, l10n)
        return when (item.kind) {
            Kind.BLOCKER -> join(title, severityLabel(item.severity, l10n), age)
            Kind.COORDINATOR_QUESTION -> join(title, l10n.t(Projects.briefContextFromCoordinator), age)
            Kind.PROMOTION_APPROVAL -> join(l10n.t(Projects.briefContextLandingPolicyAskMe),
                item.taskCount?.let { l10n.t(Projects.briefContextCandidateTasks, mapOf("count" to it)) }, age)
            Kind.ESCALATED, Kind.FUSE_PAUSED, Kind.LANDED_WITHOUT_CONFIRMATION -> join(title, age)
            Kind.DONE_REQUEST -> join(requested(item.waitingSince, now, l10n))
            Kind.START_REQUEST -> join(item.taskCount?.let { l10n.t(Projects.briefContextTasks, mapOf("count" to it)) },
                requested(item.waitingSince, now, l10n))
        }
    }

    /** "+N more <noun> on this project", naming the kind when all N share one. */
    fun more(rest: List<Kind>, l10n: OrbitL10n = defaultL10n): String? {
        if (rest.isEmpty()) return null
        val key = if (rest.toSet().size == 1) moreKey(rest.first()) else Projects.briefMoreMixed
        return l10n.t(key, mapOf("count" to rest.size))
    }

    /** Where the row's button goes (contract §13.5). */
    fun target(item: Item, projectId: String): Target {
        fun page(anchor: String) = Target.ProjectPage(projectId, anchor)
        return when (item.kind) {
            Kind.BLOCKER -> page("blocker-${item.id}")
            Kind.COORDINATOR_QUESTION -> page("question-${item.id}")
            Kind.PROMOTION_APPROVAL -> when {
                !item.landingCandidateId.isNullOrEmpty() -> page("promotion")
                !item.promotionId.isNullOrEmpty() -> page("promotion-${item.promotionId}")
                else -> page("open-item-${item.id}")
            }
            Kind.ESCALATED, Kind.LANDED_WITHOUT_CONFIRMATION -> page("open-item-${item.id}")
            Kind.FUSE_PAUSED -> page("fuse-${item.id}")
            Kind.DONE_REQUEST -> page("done-request")
            Kind.START_REQUEST -> Target.Coordinator(projectId, "start-project")
        }
    }

    private class Entry(val item: Item, val project: Project)

    /** JavaScript's `<` on strings: by UTF-16 code unit, which Kotlin's own compareTo is too. */
    private fun codeUnitOrder(a: String, b: String) = a.compareTo(b).coerceIn(-1, 1)

    /** Longest wait first: the earlier `waitingSince` first (an unreadable one last), then the kind order, then project title,
     * project id and item id, by code unit so every client agrees (`compareBriefItems`). */
    private val order = Comparator<Entry> { a, b ->
        val at = instant(a.item.waitingSince); val bt = instant(b.item.waitingSince)
        when {
            at != bt -> when { at == null -> 1; bt == null -> -1; at < bt -> -1; else -> 1 }
            a.item.kind != b.item.kind -> a.item.kind.ordinal - b.item.kind.ordinal
            else -> codeUnitOrder(a.project.title, b.project.title).takeIf { it != 0 }
                ?: codeUnitOrder(a.project.id, b.project.id).takeIf { it != 0 }
                ?: codeUnitOrder(a.item.id, b.item.id)
        }
    }

    private fun entriesOf(projects: List<Project>, group: Group): List<Entry> =
        projects.flatMap { project -> project.items.map { Entry(it, project) } }.filter { groupOf(it.item.kind) == group }.sortedWith(order)

    private fun rowOf(entry: Entry, rest: List<Kind>, now: String, l10n: OrbitL10n): Row {
        val item = entry.item; val project = entry.project
        val offers = item.kind in SECONDARY_KINDS
        val (label, compact) = button(item.kind, l10n)
        return Row(
            kind = item.kind, projectId = project.id, itemId = item.id, kindLabel = kindLabel(item.kind, l10n),
            question = question(item, project.title, project.mainBranch, l10n), context = context(item, project.title, now, l10n),
            more = more(rest, l10n), moreCount = rest.size, button = label, buttonCompact = compact, target = target(item, project.id),
            secondary = if (!offers) null else l10n.t(if (project.hasCoordinator) Projects.briefReplyToCoordinator else Projects.briefStartACoordinator),
            secondaryTarget = if (offers) Target.Coordinator(project.id, null) else null,
            severity = if (item.kind == Kind.BLOCKER) severityLabel(item.severity, l10n) else null,
        )
    }

    /** A group's rows with the per-project cap: each project's oldest item, the rest counted on it. */
    fun rows(projects: List<Project>, group: Group, now: String, l10n: OrbitL10n = defaultL10n): List<Row> {
        val leads = mutableListOf<Entry>()
        val rest = linkedMapOf<String, MutableList<Kind>>()
        for (entry in entriesOf(projects, group)) {
            val held = rest[entry.project.id]
            if (held == null) { leads += entry; rest[entry.project.id] = mutableListOf() } else held += entry.item.kind
        }
        return leads.map { rowOf(it, rest[it.project.id].orEmpty(), now, l10n) }
    }

    /** Every item of a group as its own row, oldest first: what Show all and "+N more" expand to. */
    fun rowsUncapped(projects: List<Project>, group: Group, now: String, l10n: OrbitL10n = defaultL10n): List<Row> =
        entriesOf(projects, group).map { rowOf(it, emptyList(), now, l10n) }

    /** The headline. Past tense once a refresh failed: it is what was true then. */
    fun headline(items: Int, projects: Int, stale: Boolean, l10n: OrbitL10n = defaultL10n): String {
        if (items == 0) return l10n.t(if (stale) Projects.briefHeadlineZeroStale else Projects.briefHeadlineZero)
        return l10n.t(if (stale) Projects.briefHeadlineStale else Projects.briefHeadlineLive, mapOf("items" to items, "projects" to projects))
    }

    /** The line under the headline: the other projects that moved today, or null when none did. */
    fun subline(movedToday: Int, anyItems: Boolean, l10n: OrbitL10n = defaultL10n): String? {
        if (movedToday == 0) return null
        return l10n.t(if (anyItems) Projects.briefSublineOtherMoved else Projects.briefSublineMoved, mapOf("count" to movedToday))
    }

    /** "Checked <age> ago", to the second while it is under a minute. */
    fun checked(checkedAt: String, now: String, l10n: OrbitL10n = defaultL10n): String {
        val from = instant(checkedAt) ?: return l10n.t(Projects.briefChecked)
        val to = instant(now) ?: return l10n.t(Projects.briefChecked)
        val ago = maxOf(0L, to - from)
        return when {
            ago < 5000 -> l10n.t(Projects.briefCheckedJustNow)
            ago < MINUTE_MS -> l10n.t(Projects.briefCheckedSecondsAgo, mapOf("seconds" to (ago / 1000).toString()))
            else -> l10n.t(Projects.briefCheckedAgo, mapOf("age" to age(checkedAt, now, l10n).orEmpty()))
        }
    }

    fun closing(anyItems: Boolean, stale: Boolean, l10n: OrbitL10n = defaultL10n) = when {
        stale -> l10n.t(Projects.briefClosingStale)
        anyItems -> l10n.t(Projects.briefClosingOther)
        else -> l10n.t(Projects.briefClosingNone)
    }

    fun banner(checkedClock: String, l10n: OrbitL10n = defaultL10n) = l10n.t(Projects.briefBanner, mapOf("clock" to checkedClock))

    /** Whether a project with nothing asking moved within the last day: the rest line's two halves. */
    fun movedToday(project: Project, now: String): Boolean {
        val at = instant(project.lastActivityAt) ?: return false
        val to = instant(now) ?: return false
        return to - at < QUIET_MS
    }

    /** The whole Brief, from the OPEN projects and when they were read (`briefView`). */
    fun view(input: Input, l10n: OrbitL10n = defaultL10n): View {
        val projects = input.projects; val now = input.now; val stale = input.refreshFailed
        val items = projects.sumOf { it.items.size }
        val asking = projects.count { it.items.isNotEmpty() }
        val idle = projects.filter { it.items.isEmpty() }
        val moved = idle.count { movedToday(it, now) }
        val quiet = idle.size - moved

        val grouped = Group.entries.map { group -> Triple(group, rows(projects, group, now, l10n), entriesOf(projects, group).size) }.filter { it.third > 0 }
        val many = grouped.any { it.second.size > GROUP_ROW_LIMIT }
        val groups = grouped.map { (group, rows, count) ->
            val cut = rows.size > GROUP_ROW_LIMIT
            GroupView(group, groupTitle(group, l10n), if (cut) firstShown(l10n) else groupNote(group, l10n), count,
                if (cut) rows.take(GROUP_ROW_LIMIT) else rows,
                if (cut) l10n.t(Projects.briefShowAll, mapOf("count" to count.toString())) else null)
        }
        val chips = if (!many) null else {
            val byKind = projects.flatMap { it.items }.groupingBy { it.kind }.eachCount()
            listOf(Chip(null, l10n.t(Projects.briefChipAll, mapOf("count" to items.toString())))) +
                CHIP_ORDER.filter { (byKind[it] ?: 0) > 0 }.map { Chip(it, l10n.t(chipKey(it), mapOf("count" to byKind[it].toString()))) }
        }
        val rest = if (stale || (moved == 0 && quiet == 0)) null
            else Rest(
                if (moved > 0) l10n.t(Projects.briefRestMoved, mapOf("count" to moved.toString())) else null,
                if (quiet > 0) l10n.t(Projects.briefRestQuiet, mapOf("count" to quiet.toString())) else null,
            )
        return View(
            state = if (items == 0) State.ZERO else if (many) State.MANY else State.NORMAL,
            stale = stale,
            banner = if (stale) Banner(banner(input.checkedClock, l10n), l10n.t(Common.retry)) else null,
            headline = headline(items, asking, stale, l10n),
            subline = if (stale) null else subline(moved, items > 0, l10n),
            chips = chips,
            groups = groups,
            rest = rest,
            closing = closing(items > 0, stale, l10n),
            checked = if (stale) l10n.t(Projects.briefLastChecked, mapOf("clock" to input.checkedClock)) else checked(input.checkedAt, now, l10n),
        )
    }
}
