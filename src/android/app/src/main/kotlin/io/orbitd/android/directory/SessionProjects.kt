package io.orbitd.android.directory

import androidx.compose.runtime.*
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.LandingCandidateStates
import io.orbitd.android.core.landing.ProjectListActiveCandidate
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.ProjectAttention
import io.orbitd.android.projects.ProjectTime
import io.orbitd.android.projects.RunSettings
import io.orbitd.android.realtime.PagePoll
import io.orbitd.android.realtime.PagePolls
import io.orbitd.android.core.teams.WorkStanding
import io.orbitd.android.watch.WatchSessionSummary
import io.orbitd.android.watch.watchKey
import java.text.Collator
import java.time.Instant
import java.util.Locale
import kotlin.math.max
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

// A05-6: one row per project in a workspace's session list, in place of its member sessions — OrbitKit's SessionProjectGrouping,
// SessionProjectCopy and SessionProjectMembers (the web's sessionProjects.ts), over the directory's sessions and
// `GET /projects/sidebar`. SessionProjectsTest holds them to the Swift cases, SessionProjectCopyParityTest to the Swift words.

/** A project's progress as `GET /projects/sidebar` stores it, CANCELLED left out of the total (`ProjectSidebarTaskCounts`). */
data class ProjectTaskCounts(val done: Int, val failed: Int, val total: Int)

/** A project's pause as its `GET /projects/sidebar` row says it (OrbitKit `ProjectSummary.pausedAt` / `fuse`): Pause project in
 * [pausedAt] and [pausedReason], and the daily limit's pause in [fusePaused], lifted through
 * `/fuse/[fuseEpisodeId]/resume`, with the reading it was taken on. A row without the fields — an older server — is not paused. */
data class ProjectPause(
    val pausedAt: String? = null, val pausedReason: String? = null,
    val fusePaused: Boolean = false, val fuseEpisodeId: String? = null, val fuseObserved: Int? = null, val fuseLimit: Int? = null,
) {
    /** Paused either way: by you, or at the daily limit. */
    val paused: Boolean get() = pausedAt != null || fusePaused
    /** Which pause is said when both hold: the daily limit's (design §4.2). */
    val lineKind: SessionProjectRow.PauseLine? get() = when {
        fusePaused -> SessionProjectRow.PauseLine.DAILY_LIMIT
        pausedAt != null && pausedReason == "COORDINATOR_ENDED" -> SessionProjectRow.PauseLine.COORDINATOR_ENDED
        pausedAt != null -> SessionProjectRow.PauseLine.OWNER
        else -> null
    }
    /** The line that says so, on the project's row and on its sessions page (web `projectPauseLine`); null while not paused. */
    fun line(running: Int, now: Instant, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): SessionLine? = when (lineKind) {
        SessionProjectRow.PauseLine.DAILY_LIMIT -> SessionLine(ProjectPauseCopy.pausedAtLimit(fuseObserved, fuseLimit, l10n), SessionLine.Tone.WARNING)
        SessionProjectRow.PauseLine.COORDINATOR_ENDED -> SessionLine(CoordinatorDownCopy.pausedCoordinatorEnded(l10n), SessionLine.Tone.WARNING)
        SessionProjectRow.PauseLine.OWNER -> SessionLine(ProjectPauseCopy.pausedByYou(running, ProjectAttention.elapsedLabel(pausedAt, now, l10n), l10n), SessionLine.Tone.PREVIEW)
        null -> null
    }
    companion object {
        val NONE = ProjectPause()
        /** Whether the sidebar row says the project has started: `startedAt` null is one nobody has; a row without the field (an
         * older server) is taken as started, since the server refuses a Pause it cannot take. */
        fun started(summary: JsonObject?): Boolean = summary == null || !summary.containsKey("startedAt") || summary.text("startedAt") != null
        fun of(summary: JsonObject?): ProjectPause {
            // `GET /projects/sidebar` also lists a closed project while its landing is in flight; a closed project is not paused,
            // whatever pause it closed with (OrbitKit `SessionProjectPause`).
            if (summary == null || summary.text("status").let { it != null && it != "OPEN" }) return NONE
            val fuse = summary.obj("fuse")
            return ProjectPause(summary.text("pausedAt"), summary.text("pausedReason"),
                (fuse?.get("paused") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true,
                fuse?.text("episodeId"), fuse?.number("observed"), fuse?.number("limit"))
        }
    }
}

/** One project in place of its member sessions (OrbitKit `SessionProjectRow`), at its coordinator's place and in its words. Its
 * activity, folder and indicator are this workspace's and this view's; sessions elsewhere only supply what its line says. */
data class SessionProjectRow(
    val projectId: String, val title: String, val status: String, val members: List<DirectorySession>, val sessionCount: Int,
    val coordinator: DirectorySession?, val folderId: String?, val pinnedAt: String?, val lastTurnAt: String?, val createdAt: String?,
    val needsYou: Boolean, val running: Boolean, val indicator: Indicator?, val line: SessionLine, val target: Target,
    val taskCounts: ProjectTaskCounts?, val runningCount: Int, val pause: ProjectPause = ProjectPause.NONE,
    val started: Boolean = true, val pauseLine: PauseLine? = null,
    /** The newest listing among the members: the order key and the row's time, as [DirectorySession.listedAt] is a session's. */
    val listedAt: String? = null,
    /** The coordinator was released by a failure: with a retry armed, or with none (web `coordinatorDown`). */
    val coordinatorDown: CoordinatorDown? = null,
    /** Who is in charge of it, in a team only — from the sidebar read. */
    val standing: WorkStanding? = null,
) {
    /** Which pause the second line says (design §4.2 2a, 2b; a coordinator that ended), or null when it says something else. */
    enum class PauseLine { DAILY_LIMIT, COORDINATOR_ENDED, OWNER }
    enum class CoordinatorDown { FAILED, RETRYING }
    enum class Indicator { NEEDS_YOU, RUNNING }
    /** Whether the row's menu leads with Complete (design §4.3, owner 2026-11-07; iOS `offersComplete(in:)`): only a DONE or
     * CANCELLED project, and only in Open, where there is something left to move to Completed. */
    fun offersComplete(view: SessionView) = view == SessionView.OPEN && (status == "DONE" || status == "CANCELLED")
    /** The member a tap on the row opens (owner 2026-11-14): the one its line says is waiting on you — never the coordinator, which
     * the tap opens anyway. Null for every other row, which opens its coordinator (owner 2026-11-11, board 5). */
    val waitingMember: String? get() = (target as? Target.Session)?.id
        ?.takeIf { line.tone == SessionLine.Tone.APPROVAL && !ObjectId.same(it, coordinator?.id) }
    /** What the line speaks for, which Open Session opens: a session, or — with none — the project. */
    sealed interface Target {
        data class Session(val id: String) : Target
        data class Project(val id: String) : Target
    }
}

/** The project an ordinary row belongs to where that project has no row: a member in a workspace its coordinator does not run in
 * (owner 2026-11-07, docs/mocks/project-rows-by-workspace, option A). OrbitKit `SessionProjectMark`, the web's `SessionProjectMark`. */
data class SessionProjectMark(val projectId: String, val title: String, val status: String,
    /** Null for a project the sidebar does not list (a DONE one, an older server): the mark is its status. */
    val taskCounts: ProjectTaskCounts?, val runningCount: Int) {
    /** What the mark says: the project's abbreviation, its progress being in [hint] (owner 2026-11-29,
     * docs/mocks/session-row-project-abbr). Empty for a title with no letter or digit: the mark is its status. */
    val abbreviation: String get() = projectAbbreviation(title)
    /** The web's hover, here what the mark says to a screen reader: the title, the progress where it is known. */
    val hint: String get() = hint(OrbitL10n(UiLanguage.EN))
    fun hint(l10n: OrbitL10n): String = taskCounts?.let { SessionProjectCopy.markProgressHint(title, it.done, it.total, l10n) }
        ?: SessionProjectCopy.markHint(title, l10n)
}

private val CJK_RANGES = listOf(0x3040..0x30FF, 0x3400..0x4DBF, 0x4E00..0x9FFF, 0xAC00..0xD7AF, 0xF900..0xFAFF, 0x20000..0x2FFFF)
private val ABBREVIATION_SKIPS = setOf("a", "an", "the", "of", "for", "and")
/** The web's `\p{L}\p{N}`: a letter or a number of any kind; everything else separates words. */
private val WORD_TYPES = setOf(Character.UPPERCASE_LETTER, Character.LOWERCASE_LETTER, Character.TITLECASE_LETTER, Character.MODIFIER_LETTER,
    Character.OTHER_LETTER, Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER).map { it.toInt() }.toSet()

/** The web's `projectAbbreviation` (src/web/src/lib/sessionProjects.ts) and OrbitKit's `SessionProjectAbbreviation`: a title that
 * starts with a CJK character gives its first two letters, any other the initials of its first four words, upper-cased, without
 * a/an/the/of/for/and unless nothing else is left. */
fun projectAbbreviation(title: String): String {
    val words = mutableListOf<IntArray>()
    var word = mutableListOf<Int>()
    title.codePoints().forEach { cp ->
        if (Character.getType(cp) in WORD_TYPES) word.add(cp)
        else if (word.isNotEmpty()) { words.add(word.toIntArray()); word = mutableListOf() }
    }
    if (word.isNotEmpty()) words.add(word.toIntArray())
    val first = words.firstOrNull() ?: return ""
    val text = { cps: IntArray -> String(cps, 0, cps.size) }
    if (CJK_RANGES.any { first[0] in it }) return text(first.take(2).toIntArray())
    val kept = words.filter { text(it).lowercase() !in ABBREVIATION_SKIPS }
    return kept.ifEmpty { words }.take(4).joinToString("") { text(intArrayOf(it[0])).uppercase() }
}

/** A row of the list: an ordinary session, or a project in place of its members. */
sealed interface SessionProjectEntry {
    val id: String
    val pinnedAt: String?
    val lastTurnAt: String?
    val listedAt: String?
    val createdAt: String?
    data class Session(val session: DirectorySession) : SessionProjectEntry {
        override val id get() = session.id
        override val pinnedAt get() = session.pinnedAt
        override val lastTurnAt get() = session.lastTurnAt
        override val listedAt get() = session.listedAt
        override val createdAt get() = session.createdAt
    }
    data class Project(val row: SessionProjectRow) : SessionProjectEntry {
        override val id get() = row.projectId
        override val pinnedAt get() = row.pinnedAt
        override val lastTurnAt get() = row.lastTurnAt
        override val listedAt get() = row.listedAt
        override val createdAt get() = row.createdAt
    }
    /** The entry as the time sections file it (`timeGroupingSession`): a project under its own id, at its coordinator's pin and its
     * members' newest listing. */
    val groupingSession: DirectorySession get() = when (this) {
        is Session -> session
        is Project -> DirectorySession(id, row.title, pinnedAt = pinnedAt, lastTurnAt = lastTurnAt, listedAt = listedAt, createdAt = createdAt,
            // What the sections read: a waiting member is Needs you, a running one Working.
            status = if (row.running) "RUNNING" else "AWAITING_INPUT", pendingApprovals = if (row.needsYou) 1 else 0)
    }
}

/** [assigned]: the sessions as their folders count them — a member in its coordinator's folder, wherever it is filed itself.
 * [marks]: the members among [sessions] that are rows of their own here, by session id — their project's row is in the workspace its
 * coordinator runs in, not this one. [held]: the project key of each session a project row holds, by session id — a folder counts
 * such a project as one row, as its page lists it. [landingFolders]: the folders a project whose landing is at work is filed in. */
data class SessionProjectListing(val assigned: List<DirectorySession>, val projects: List<SessionProjectRow>,
    val sessions: List<DirectorySession>, val entries: List<SessionProjectEntry>, val marks: Map<String, SessionProjectMark>,
    val held: Map<String, String> = emptyMap(), val landingFolders: Set<String> = emptySet())

/** OrbitKit `SessionProjectGrouping`, a port of the web's `sessionProjects.ts` (design §4, §6, §7), after folder grouping. */
object SessionProjectGrouping {
    /** Open and Completed group; Trash, a tag (narrowed to or grouped by) and a search stay flat. */
    fun listShowsProjects(view: SessionView, byTag: Boolean, searching: Boolean = false) = view != SessionView.TRASH && !byTag && !searching

    /** The workspaces a landing at work belongs to: each landing project's coordinator's (`GET /projects/sidebar`; web
     * `landingWorkspaceIds`). An older server names none. */
    internal fun landingWorkspaces(projects: List<JsonObject>, now: Instant = Instant.now()): Set<String> = projects.mapNotNull { project ->
        project.text("coordinatorWorkspaceId")
            ?.takeIf { SessionProjectCopy.landingLine(project.obj("integration"), now)?.tone == SessionLine.Tone.RUNNING }
    }.toSet()

    /**
     * [sessions]: this workspace's for [view]; [folders]: its folders. [coordinators] and [contentSessions] are every workspace's: a
     * coordinator decides where its project's row is, and a member elsewhere still supplies its line. [folderId] lists a
     * folder's page. [line] is the session line, by default [SessionLine.make] with the watch a session is parked on.
     *
     * A project is a row only in the workspace its coordinator runs in, [workspaceId] being the list's own. Anywhere else its members
     * are that workspace's own rows, filed by their own folders and each marked with the project (owner 2026-11-07,
     * docs/mocks/project-rows-by-workspace, option A). A project with no coordinator, or one whose coordinator's workspace nobody can
     * tell, is a row wherever it has members, as before. Without a [workspaceId], every project with members here is a row.
     */
    internal fun listing(sessions: List<DirectorySession>, folders: List<Folder>, projects: List<JsonObject>, view: SessionView,
        byTag: Boolean, searching: Boolean = false, folderId: String? = null, runnerOffline: Boolean = false, now: Instant = Instant.now(),
        coordinators: List<DirectorySession> = emptyList(), contentSessions: List<DirectorySession>? = null,
        watching: Map<String, WatchSessionSummary> = emptyMap(), recaps: Boolean = true, workspaceId: String? = null,
        l10n: OrbitL10n = OrbitL10n(UiLanguage.EN), line: ((DirectorySession) -> SessionLine)? = null): SessionProjectListing {
        // A LANDING row is platform work with no engine (LS6): it is never a project row's member, and it never counts among the
        // row's needs-you, running or background jobs, should a flat read ever carry one.
        val conversations = sessions.filterNot { it.isLanding }
        if (!listShowsProjects(view, byTag, searching))
            return SessionProjectListing(conversations, emptyList(), conversations, conversations.map { SessionProjectEntry.Session(it) }, emptyMap())
        fun watch(session: DirectorySession) = watching[watchKey(session.id)]
        val sessionLine = line ?: { session -> SessionLine.make(session, live = true, watching = watch(session), recaps = recaps, now = now, l10n = l10n) }
        val coordinatorByProject = mutableMapOf<String, DirectorySession>()
        for (session in coordinators + conversations) session.projectMembership?.takeIf { it.isCoordinator }?.let { coordinatorByProject[key(it.projectId)] = session }
        // The project whose row holds this session here, by its key: none for a session in no project, or for a member whose coordinator
        // runs in another workspace. Where the coordinator runs is read as the list reads a session's workspace, in either spelling.
        fun heldBy(session: DirectorySession): String? {
            val project = key(session.projectMembership?.projectId ?: return null)
            val home = coordinatorByProject[project]?.workspace
            return if (workspaceId != null && home != null && !ObjectId.same(home, workspaceId)) null else project
        }
        val groups = linkedMapOf<String, MutableList<DirectorySession>>()
        for (session in conversations) heldBy(session)?.let { groups.getOrPut(it) { mutableListOf() } += session }
        // Folder rows count every member a row holds under its coordinator's folder, whatever folder the member itself is in.
        val assigned = conversations.map { session -> heldBy(session)?.let { session.copy(folderId = coordinatorByProject[it]?.folderId) } ?: session }
        fun inScope(id: String?): Boolean = if (folderId != null) ObjectId.same(id, folderId) else id == null || folders.none { ObjectId.same(it.id, id) }
        val loose = conversations.filter { heldBy(it) == null && inScope(it.folderId) }
        val marks = loose.mapNotNull { session ->
            val membership = session.projectMembership ?: return@mapNotNull null
            val summary = projects.firstOrNull { it.text("id")?.let(::key) == key(membership.projectId) }
            session.id to SessionProjectMark(membership.projectId, summary?.text("title") ?: membership.projectTitle,
                summary?.text("status") ?: membership.projectStatus, taskCounts(summary), summary?.obj("buckets")?.number("running") ?: 0)
        }.toMap()
        val held = groups.flatMap { (project, members) -> members.map { it.id to project } }.toMap()
        if (groups.isEmpty()) return SessionProjectListing(assigned, emptyList(), loose, loose.map { SessionProjectEntry.Session(it) }, marks)
        // Each project's share of the content list, split once.
        val contentByProject = contentSessions?.filter { it.projectMembership != null && !it.isLanding }?.groupBy { key(it.projectMembership!!.projectId) }
        val rows = mutableListOf<SessionProjectRow>()
        // A landing is no session: the folder its project is filed in runs with it while the landing line says it is at work.
        val landingFolders = mutableSetOf<String>()
        for ((project, members) in groups) {
            val coordinator = coordinatorByProject[project]
            val rowFolder = coordinator?.folderId
            val summary = projects.firstOrNull { it.text("id")?.let(::key) == project }
            if (rowFolder != null && SessionProjectCopy.landingLine(summary?.obj("integration"), now)?.tone == SessionLine.Tone.RUNNING)
                landingFolders += rowFolder
            if (!inScope(rowFolder)) continue
            val membership = members[0].projectMembership!!
            // A later copy of a session replaces an earlier one in its place: this workspace's rows over the content list's.
            val content = if (contentByProject == null) members else LinkedHashMap<String, DirectorySession>().apply {
                (contentByProject[project].orEmpty() + members).forEach { put(it.id, it) }
            }.values.toList()
            val lines = content.associate { it.id to sessionLine(it) }
            val coordinatorLine = coordinator?.let { lines[it.id] ?: sessionLine(it) }
            val waiting = content.filter { lines[it.id]?.tone == SessionLine.Tone.APPROVAL }.sortedWith { a, b ->
                val left = waitingInstant(a); val right = waitingInstant(b)
                when {
                    left != right -> if (!left.isFinite()) 1 else if (!right.isFinite()) -1 else left.compareTo(right)
                    // The web's `localeCompare`, which puts "a" before "Z".
                    else -> collator.compare(a.id, b.id)
                }
            }
            // The row's `mainBranch` (`GET /projects/sidebar`) names the merge and the sync.
            val mainBranch = RunSettings.mainBranchName(summary?.text("mainBranch"))
            val landing = SessionProjectCopy.landingLine(summary?.obj("integration"), now, mainBranch, l10n)
            val held = summary?.obj("attention")?.obj("coordinatorItems")
            val summaryOwnerItems = summary?.takeIf { view == SessionView.OPEN && it.text("status") in setOf(null, "OPEN") }
                ?.obj("attention")?.objects("ownerItems").orEmpty()
                .filter { (it.number("count") ?: 1) > 0 }
            val hasSummaryOwnerItems = summaryOwnerItems.isNotEmpty()
            val summaryApprovalLine = summary?.takeIf { hasSummaryOwnerItems }
                ?.let(ProjectAttention::leadOwnerItem)
                ?.takeIf { (it.number("count") ?: 1) > 0 }
                ?.let { item ->
                    io.orbitd.android.cards.NeedsYouLogic.kindWord(item.text("kind").orEmpty(), mainBranch, l10n)
                        ?.let { word -> SessionLine(word, SessionLine.Tone.APPROVAL) }
                }
            val pause = ProjectPause.of(summary)
            val pauseLineKind = pause.lineKind
            val coordinatorEnded = pause.pausedAt != null && pause.pausedReason == "COORDINATOR_ENDED"
            // Read off `retryAt`, never `waitingOn`: a failed coordinator with only a scheduled wake-up is failed. A server that sends no
            // session facts marks nothing (docs/mocks/coordinator-down-project-row).
            val coordinatorDown = coordinator?.takeIf { !coordinatorEnded && it.released == true && it.endReason.isNullOrEmpty() && it.lastTurnOutcome == "FAILED" }
                ?.let { if (it.retryAt.isNullOrEmpty()) SessionProjectRow.CoordinatorDown.FAILED else SessionProjectRow.CoordinatorDown.RETRYING }
            val pauseSaid = pause.line(summary?.obj("buckets")?.number("running") ?: 0, now, l10n)
            val (selected, target) = when {
                coordinator != null && coordinatorLine?.tone == SessionLine.Tone.APPROVAL -> coordinatorLine to SessionProjectRow.Target.Session(coordinator.id)
                waiting.isNotEmpty() -> waiting.first().let { lead ->
                    SessionLine(SessionProjectCopy.waitingSession(lines.getValue(lead.id).text, lead.title.orEmpty()), SessionLine.Tone.APPROVAL) to
                        SessionProjectRow.Target.Session(lead.id)
                }
                summaryApprovalLine != null -> summaryApprovalLine to (coordinator?.let { SessionProjectRow.Target.Session(it.id) } ?: SessionProjectRow.Target.Project(membership.projectId))
                // 2a and 2b (design §4.2, owner 2026-11-19): a pause outranks everything but what waits on you; the daily limit outranks yours.
                pauseSaid != null -> pauseSaid to (coordinator?.let { SessionProjectRow.Target.Session(it.id) } ?: SessionProjectRow.Target.Project(membership.projectId))
                coordinator != null && coordinatorDown != null -> when (coordinatorDown) {
                    SessionProjectRow.CoordinatorDown.FAILED -> SessionLine(CoordinatorDownCopy.coordinatorFailed(l10n), SessionLine.Tone.FAILED)
                    SessionProjectRow.CoordinatorDown.RETRYING -> SessionLine(CoordinatorDownCopy.coordinatorRetrying(l10n), SessionLine.Tone.PREVIEW)
                } to SessionProjectRow.Target.Session(coordinator.id)
                // An exception stays open until its work lands, so its age says nothing about the landing under way
                // (docs/mocks/project-row-landing-first).
                landing != null && held != null && !landingHeldByConflict(summary?.obj("integration")) ->
                    landing to (coordinator?.let { SessionProjectRow.Target.Session(it.id) } ?: SessionProjectRow.Target.Project(membership.projectId))
                coordinator != null && held != null -> SessionLine(listOfNotNull(SessionProjectCopy.coordinatorLead(held.text("leadKind"), l10n),
                    ProjectAttention.elapsedLabel(held.text("oldestWaitingSince"), now, l10n)).joinToString(" · "), SessionLine.Tone.RUNNING) to
                    SessionProjectRow.Target.Session(coordinator.id)
                coordinator != null && coordinatorLine != null && !runnerOffline && coordinator.isRunning() -> coordinatorLine to SessionProjectRow.Target.Session(coordinator.id)
                landing != null -> landing to (coordinator?.let { SessionProjectRow.Target.Session(it.id) } ?: SessionProjectRow.Target.Project(membership.projectId))
                coordinator != null && coordinatorLine != null -> coordinatorLine to SessionProjectRow.Target.Session(coordinator.id)
                else -> SessionLine(SessionProjectCopy.noCoordinator(l10n), SessionLine.Tone.PREVIEW) to SessionProjectRow.Target.Project(membership.projectId)
            }
            // `latest` places and dates the row; the member that spoke last is carried as its liveness clock, which nothing orders or
            // dates by.
            val latest = members.maxBy { instant(it.listedAt ?: it.createdAt) }
            val spoke = members.maxBy { instant(it.lastTurnAt ?: it.createdAt) }
            // Unlike the counted badges, the row shows a start request as amber too. A failed coordinator (no retry),
            // a project paused for COORDINATOR_ENDED, or project-level ownerItems (even when coordinator == null) enter Needs you.
            val needsYou = members.any { lines[it.id]?.tone == SessionLine.Tone.APPROVAL }
                || coordinatorDown == SessionProjectRow.CoordinatorDown.FAILED
                || coordinatorEnded
                || hasSummaryOwnerItems
            // A member with a background job in flight runs too: no separate, quieter mark.
            val runningCount = if (runnerOffline) 0 else members.count { it.isRunning() || it.isRunningJob(watch(it)) }
            val counts = taskCounts(summary)
            rows += SessionProjectRow(membership.projectId, summary?.text("title") ?: membership.projectTitle, summary?.text("status") ?: membership.projectStatus,
                members, content.size, coordinator, rowFolder, coordinator?.pinnedAt, spoke.lastTurnAt ?: spoke.createdAt, coordinator?.createdAt ?: latest.createdAt,
                needsYou, runningCount > 0, when { needsYou -> SessionProjectRow.Indicator.NEEDS_YOU; runningCount > 0 -> SessionProjectRow.Indicator.RUNNING
                    else -> null }, selected, target, counts,
                if (summary != null) summary.obj("buckets")?.number("running") ?: 0 else runningCount, pause, ProjectPause.started(summary),
                if (selected === pauseSaid) pauseLineKind else null,
                latest.listedAt ?: latest.createdAt, coordinatorDown, WorkStanding.of(summary))
        }
        val entries = (loose.map { SessionProjectEntry.Session(it) } + rows.map { SessionProjectEntry.Project(it) })
            .map { it to instant(it.listedAt ?: it.createdAt) }
            .sortedWith { a, b ->
                if (view == SessionView.OPEN && (a.first.pinnedAt != null) != (b.first.pinnedAt != null)) (if (a.first.pinnedAt != null) -1 else 1)
                else b.second.compareTo(a.second).takeIf { it != 0 }
                    ?: instant(b.first.createdAt).compareTo(instant(a.first.createdAt)).takeIf { it != 0 }
                    ?: a.first.id.compareTo(b.first.id)
            }.map { it.first }
        return SessionProjectListing(assigned, rows, loose, entries, marks, held, landingFolders)
    }

    /** A project's progress as its `GET /projects/sidebar` row stores it; null for a project the sidebar does not list. */
    private fun taskCounts(summary: JsonObject?) =
        summary?.obj("taskCounts")?.let { ProjectTaskCounts(it.number("done") ?: 0, it.number("failed") ?: 0, it.number("total") ?: 0) }

    /** Either spelling of an id is one key. */
    internal fun key(id: String) = ObjectId.canonical(id) ?: id
    private val collator: Collator = Collator.getInstance(Locale.ROOT)
    private fun instant(iso: String?): Double = ProjectTime.parse(iso)?.let { it.toEpochMilli() / 1000.0 } ?: Double.NEGATIVE_INFINITY
    /** How long a member has waited on you: its oldest owner item's `since`, else its latest activity. */
    private fun waitingInstant(session: DirectorySession): Double {
        val times = io.orbitd.android.cards.NeedsYouLogic.ownerItems(session.ownerItems.orEmpty().filterIsInstance<JsonObject>())
            .map { instant(it.since) }.filter { it.isFinite() }
        return times.minOrNull() ?: instant(session.lastTurnAt ?: session.createdAt)
    }
}

/** Project rows and pages say the web's `SESSION_PROJECT_COPY` words, through OrbitKit's `SessionProjectCopy`
 * (docs/session-list-projects-design.md §6). */
object SessionProjectCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun progress(done: Int, total: Int) = "$done/$total"
    /** The progress mark on a member's own row, where its project has no row (owner 2026-11-07): the web's hover, here what the mark
     * says to a screen reader. The way in is the long press's Sessions. */
    fun markHint(title: String, l10n: OrbitL10n = en) = l10n.t(Sessions.projectMarkHint, mapOf("title" to title))
    /** The same, for a project the sidebar lists: its progress, which the mark itself no longer draws. */
    fun markProgressHint(title: String, done: Int, total: Int, l10n: OrbitL10n = en) =
        l10n.t(Sessions.projectMarkProgressHint, mapOf("title" to title, "done" to done, "total" to total))
    fun waitingSession(text: String, title: String) = "$text · $title"
    val noCoordinator: String get() = noCoordinator(en)
    fun noCoordinator(l10n: OrbitL10n) = l10n.t(Sessions.projectNoCoordinator)
    val openSession: String get() = openSession(en)
    fun openSession(l10n: OrbitL10n) = l10n.t(Sessions.projectOpenSession)
    /** The first item of a finished project's row menu (design §4.3, owner 2026-11-07). */
    val complete: String get() = complete(en)
    fun complete(l10n: OrbitL10n) = l10n.t(Sessions.projectComplete)
    val sessions: String get() = sessions(en)
    fun sessions(l10n: OrbitL10n) = l10n.t(Sessions.projectSessions)
    val openProject: String get() = openProject(en)
    fun openProject(l10n: OrbitL10n) = l10n.t(Sessions.projectOpenProject)
    val pin: String get() = pin(en)
    fun pin(l10n: OrbitL10n) = l10n.t(Sessions.listPin)
    val unpin: String get() = unpin(en)
    fun unpin(l10n: OrbitL10n) = l10n.t(Sessions.listUnpin)
    val move: String get() = move(en)
    fun move(l10n: OrbitL10n) = l10n.t(Sessions.folderMoveEllipsis)

    fun pageSubtitle(sessions: Int, l10n: OrbitL10n = en) = l10n.t(Sessions.projectPageSubtitle, mapOf("count" to sessions))
    /** Before the members have been read: no count it cannot vouch for yet. */
    val pageSubtitleLoading: String get() = pageSubtitleLoading(en)
    fun pageSubtitleLoading(l10n: OrbitL10n) = l10n.t(Sessions.projectProject)
    val coordinatorSection: String get() = coordinatorSection(en)
    fun coordinatorSection(l10n: OrbitL10n) = l10n.t(Sessions.projectCoordinatorSection)
    fun pageProgress(done: Int, total: Int, running: Int, l10n: OrbitL10n = en) =
        l10n.t(Sessions.projectPageProgress, mapOf("done" to done, "total" to total, "running" to running))
    /** A project nobody has started says so, rather than reading like one that runs nothing. */
    fun pageNotStarted(tasks: Int, l10n: OrbitL10n = en) = l10n.t(Sessions.projectPageNotStarted, mapOf("count" to tasks))
    /** The start row when the coordinator has asked: since when, what it suggests, and the press that opens the start card. */
    fun startAsked(ago: String, l10n: OrbitL10n = en) = l10n.t(Sessions.projectStartAsked, mapOf("ago" to ago))
    /** …directly into the main branch the start opens with, [main] — the suggestion's own when nothing else is read. */
    fun startSuggestion(settings: JsonObject, main: String = RunSettings.mainBranchName(settings.text("upstreamRef")),
        l10n: OrbitL10n = en, notGit: Boolean = false): String {
        val count = settings.number("maxConcurrentTasks") ?: 1
        // The project's folder is not a git repository: nothing lands, so only the count is left.
        return if (notGit) l10n.t(Sessions.projectSuggestNotGit, mapOf("count" to count))
            else if (settings.text("line") == "MAIN") l10n.t(Sessions.projectSuggestMain, mapOf("branch" to main, "count" to count))
            else l10n.t(Sessions.projectSuggestBranch, mapOf("count" to count))
    }
    val startReview: String get() = startReview(en)
    fun startReview(l10n: OrbitL10n) = l10n.t(Sessions.projectStartReview)
    /** …and when nobody has, beside the owner's own Start…. */
    val startNotAsked: String get() = startNotAsked(en)
    fun startNotAsked(l10n: OrbitL10n) = l10n.t(Sessions.projectStartNotAsked)
    /** What either press opens, for a reader who cannot see the card it will put up. */
    val startHint: String get() = startHint(en)
    fun startHint(l10n: OrbitL10n) = l10n.t(Sessions.projectStartHint)

    /** A runner that stopped reporting, in the row's own scale: "no report for 11m", or "no report yet". */
    fun landingSilentWord(minutes: Int?, l10n: OrbitL10n = en) =
        minutes?.let { l10n.t(Sessions.projectNoReportFor, mapOf("minutes" to it)) } ?: l10n.t(Sessions.projectNoReportYet)
    /** §7.2 V6 in the row's own scale: the server judged the claim timed out — amber words and no needs-you dot, because a stopped
     * landing is a fact rather than a question. */
    val landingTimedOut: String get() = landingTimedOut(en)
    fun landingTimedOut(l10n: OrbitL10n) = l10n.t(Sessions.projectTimedOut)
    /** The server's SILENT claim in the row's scale: "no word from runner · 4m" — inside the lease, so not a timeout. */
    val landingNoWordFromRunner: String get() = landingNoWordFromRunner(en)
    fun landingNoWordFromRunner(l10n: OrbitL10n) = l10n.t(Sessions.projectNoWord)
    /** A queued job held until the project branch has absorbed main (`WAITING_MAIN_SYNC`): no runner will take it, so it is not "queued". */
    val landingBlockedByConflict: String get() = landingBlockedByConflict(en)
    fun landingBlockedByConflict(l10n: OrbitL10n) = l10n.t(Sessions.projectBlockedByConflict)

    /** The project page's landing line, shortened for a row: "Merge to main · queued · 13m", "Landing · checking · 4m · <task>";
     * null when nothing is in flight, and "Landing · N jobs" from a server that sends only the count. A silent runner is said in
     * the state slot, never as a timeout: that is the job's own verdict, the server's to give. */
    fun landingLine(integration: JsonObject?, now: Instant, main: String = RunSettings.defaultMainBranch, l10n: OrbitL10n = en): SessionLine? {
        ProjectListActiveCandidate.fromIntegration(integration)?.let { candidate ->
            return ActiveCandidateLineCopy.line(candidate, now, main, l10n)
        }
        val count = integration?.number("activeJobCount") ?: 0
        val job = integration?.obj("inFlight")
            ?: return if (count > 0) SessionLine(l10n.t(Sessions.projectLandingJobs, mapOf("count" to count)), SessionLine.Tone.QUEUED) else null
        val running = job.text("state") == "RUNNING"
        val heartbeat = ProjectTime.parse(job.text("heartbeatAt"))
        val word = jobWord(job.text("kind"), main, l10n)
        val head = if (count > 1) l10n.t(Sessions.projectJobsCount, mapOf("job" to word, "count" to count)) else word
        val since = heartbeat ?: ProjectTime.parse(job.text("startedAt"))
        val minutes = since?.let { max(0, ProjectTime.between(it, now).toInt() / 60) } ?: 0
        // §7.2 V6: a server that derives the claim's liveness hands this row the fact, so it no longer reads the heartbeat against
        // the claim lease by itself. A timeout is the server's verdict and is said in amber words — not the needs-you ink, not its dot.
        job.text("liveness")?.takeIf { running }?.let { liveness ->
            if (liveness == "LEASE_EXPIRED") return SessionLine(listOf(head, landingTimedOut(l10n), landingSilentWord(minutes, l10n)).joinToString(" · "),
                SessionLine.Tone.WARNING)
            if (liveness == "SILENT") return SessionLine(listOf(head, l10n.t(Sessions.projectNoWordFor, mapOf("minutes" to minutes))).joinToString(" · "),
                SessionLine.Tone.QUEUED)
            // LIVE, QUIET and LEGACY: the runner is reporting (or reports only between steps, so its quiet is not silence). A healthy
            // long check stays "checking".
            val state = phaseWord(job.text("phase"), main, l10n)
            val text = listOfNotNull(head, state, ProjectAttention.elapsedLabel(job.text("startedAt"), now, l10n),
                if (count > 1) null else job.text("taskTitle")).filter { it.isNotEmpty() }.joinToString(" · ")
            return SessionLine(text, SessionLine.Tone.RUNNING)
        }
        // An older server: the runner has gone quiet — the same claim lease the project page's landing row reads the same fact with.
        val silent = running && (heartbeat?.let { ProjectTime.between(it, now) > 600 } ?: true)
        val blocked = job.text("state") == "QUEUED" && job.obj("blockingReason")?.text("code") == "WAITING_MAIN_SYNC"
        val state = if (blocked) landingBlockedByConflict(l10n)
            else if (!running) l10n.t(Sessions.projectStateQueued)
            else if (silent) landingSilentWord(heartbeat?.let { (max(0.0, ProjectTime.between(it, now)) / 60).toInt() }, l10n)
            else phaseWord(job.text("phase"), main, l10n)
        val text = listOfNotNull(head, state, ProjectAttention.elapsedLabel(job.text("startedAt"), now, l10n),
            if (count > 1) null else job.text("taskTitle")).filter { it.isNotEmpty() }.joinToString(" · ")
        return SessionLine(text, if (blocked) SessionLine.Tone.WARNING else if (running && !silent) SessionLine.Tone.RUNNING else SessionLine.Tone.QUEUED)
    }

    /** What a landing job is doing, the project page's own word for its kind (`ProjectPage.jobWords`). */
    private fun jobWord(kind: String?, main: String, l10n: OrbitL10n) = when (kind) {
        "LAND_TASK" -> l10n.t(Sessions.projectJobLanding)
        "CHECK_PROMOTION" -> l10n.t(Sessions.projectMergeCheck)
        "LAND_PROMOTION" -> l10n.t(Sessions.projectMergeTo, mapOf("branch" to main))
        else -> l10n.t(Sessions.projectJobIntegration)
    }

    /** …and for the phase it is in (`ProjectPage.phaseWords`). */
    private fun phaseWord(phase: String?, main: String, l10n: OrbitL10n) = when (phase) {
        "FETCH" -> l10n.t(Sessions.projectPhaseFetching)
        "MAIN_SYNC" -> l10n.t(Sessions.projectPhaseSyncing, mapOf("branch" to main))
        "REBASE" -> l10n.t(Sessions.projectPhaseRebasing)
        "MERGE" -> l10n.t(Sessions.projectPhaseMerging)
        "CHECK" -> l10n.t(Sessions.projectPhaseChecking)
        "VERIFY" -> l10n.t(Sessions.projectCandidateVerifying)
        "PUSH" -> l10n.t(Sessions.projectPhasePushing)
        else -> l10n.t(Sessions.projectStateRunning)
    }

    /** The project page's coordinator chip without its prefix, capitalised for the row; null for a kind this build does not know. */
    fun coordinatorLead(kind: String?, l10n: OrbitL10n = en): String? = when (kind) {
        "INTEGRATION_CONFLICT" -> l10n.t(Sessions.projectLeadConflict)
        "INTEGRATION_CHECK_FAILED" -> l10n.t(Sessions.projectLeadChecksFailed)
        "INTEGRATION_ERROR" -> l10n.t(Sessions.projectLeadIntegrationError)
        "TASK_FAILED" -> l10n.t(Sessions.projectLeadTaskFailed)
        "DELIVERY_REVIEW" -> l10n.t(Sessions.projectLeadDeliveryReview)
        // §10.7: work not seen on its line (the browser's `SESSION_PROJECT_COORDINATOR_COPY`, settled by R29-10).
        "LANDING_UNOBSERVED" -> l10n.t(Sessions.projectLeadUnobserved)
        else -> null
    }

    /** What a project row's state says to a reader who cannot see its dot or spinner. */
    fun statusWords(row: SessionProjectRow, l10n: OrbitL10n = en) = when (row.indicator) {
        SessionProjectRow.Indicator.NEEDS_YOU -> l10n.t(Sessions.projectWaitingForYou)
        SessionProjectRow.Indicator.RUNNING -> l10n.t(Common.sessionRunning)
        null -> statusLabel(row.status, l10n)
    }
    /** `ProjectStatus.label`: a status this build does not know reads Unknown. */
    fun statusLabel(status: String, l10n: OrbitL10n = en) = l10n.t(when (status) {
        "OPEN" -> Sessions.projectStatusOpen
        "DONE" -> Sessions.projectStatusDone
        "CANCELLED" -> Sessions.projectStatusCancelled
        else -> Sessions.projectStatusUnknown
    })
}

/** A project sessions page's members (OrbitKit `SessionProjectMembers`, design §5). */
object SessionProjectMembers {
    /** How long a poll leaves the Completed members as last read while nothing says they moved (the web's `PROJECT_SESSION_REFRESH_MS`). */
    const val completedRefreshMs = 60_000L

    /** [projectId]'s members out of [sessions], in either spelling of the id, never Trash and never a LANDING row — those are the
     * project's Landings row and window, not the page's timeline (§2.9 LS6). The first copy of a session wins, so the freshest list goes first; newest
     * activity first. */
    fun members(projectId: String, sessions: List<DirectorySession>): List<DirectorySession> {
        val key = SessionProjectGrouping.key(projectId)
        val seen = mutableSetOf<String>()
        return sessions.filter { session ->
            val membership = session.projectMembership ?: return@filter false
            !session.isLanding && session.effectiveLifecycleState != "TRASH" && SessionProjectGrouping.key(membership.projectId) == key && seen.add(session.id)
        }.sortedByDescending { it.lastTurnAt ?: it.createdAt ?: "" }
    }

    /** [projectId]'s landing sessions out of [sessions] — never Trash, which cannot take one (LS6). */
    fun landings(projectId: String, sessions: List<DirectorySession>): List<DirectorySession> {
        val key = SessionProjectGrouping.key(projectId)
        val seen = mutableSetOf<String>()
        return sessions.filter { session ->
            val membership = session.projectMembership ?: return@filter false
            session.isLanding && session.effectiveLifecycleState != "TRASH" && SessionProjectGrouping.key(membership.projectId) == key && seen.add(session.id)
        }
    }

    /** One poll of the page without asking for either list again: the Open members are the app's Open list's, the Completed ones
     * [completed] as last read. A member [shown] as Open that the Open list no longer has has moved — completed, trashed or taken out
     * of the project — and only a read of the Completed list can say which: it stays as shown, and `moved` asks for that read. */
    fun poll(shown: List<DirectorySession>, projectId: String, openList: List<DirectorySession>, completed: List<DirectorySession>):
        Pair<List<DirectorySession>, Boolean> {
        val open = members(projectId, openList)
        val openIds = open.map { it.id }.toSet()
        val moved = shown.filter { it.effectiveLifecycleState == "OPEN" && it.id !in openIds }
        return members(projectId, open + completed + moved) to moved.isNotEmpty()
    }
}

/** The project rows' `GET /projects/sidebar` (OrbitKit `ProjectsModel.sidebarProjects`): read when a list that draws them appears, then
 * as a page's poll reads ([PagePoll]: on a project's or its tasks' events and on each connect, once a minute without one, on a backoff
 * while the stream is down, and never while the Activity is stopped). A read that fails keeps the last answer; a server without the read
 * leaves it empty, and the rows say what the sessions' memberships say. Not [live], it reads nothing and keeps its last answer. */
@Composable
internal fun rememberProjectSidebar(app: OrbitApplication, handle: SessionHandle, api: DirectoryApi, live: Boolean = true): State<List<JsonObject>> {
    val rows = remember(api) { mutableStateOf<List<JsonObject>>(emptyList()) }
    val nudge by ProjectSidebarNudge.version.collectAsState()
    if (live) PagePoll(app, handle, PagePolls.PROJECT_EVENTS, api, nudge) {
        try { rows.value = api.read(listOf("projects", "sidebar"), JsonArray.serializer()).filterIsInstance<JsonObject>() }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { }
    }
    return rows
}

/** What a project row says of a coordinator that is down, and of a project paused because its coordinator ended: the web's
 * `SESSION_PROJECT_COPY` words (docs/mocks/coordinator-down-project-row). Kept apart from [SessionProjectCopy], whose every word is held
 * to OrbitKit's Swift, until iOS's own copy lands. */
object CoordinatorDownCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val coordinatorFailed: String get() = coordinatorFailed(en)
    fun coordinatorFailed(l10n: OrbitL10n) = l10n.t(Sessions.projectCoordinatorFailed)
    val coordinatorRetrying: String get() = coordinatorRetrying(en)
    fun coordinatorRetrying(l10n: OrbitL10n) = l10n.t(Sessions.projectCoordinatorRetrying)
    val pausedCoordinatorEnded: String get() = pausedCoordinatorEnded(en)
    fun pausedCoordinatorEnded(l10n: OrbitL10n) = l10n.t(Sessions.projectCoordinatorEnded)
}

/** Whether the landing line speaks of a queued job a merge conflict holds: the coordinator's exception is then why nothing moves, so it
 * keeps the row. A live candidate is what the line speaks of instead of the job. Web: `landingHeldByConflict`. */
private fun landingHeldByConflict(integration: JsonObject?): Boolean {
    if (ProjectListActiveCandidate.fromIntegration(integration)?.isTerminal == false) return false
    val job = integration?.obj("inFlight") ?: return false
    return job.text("state") == "QUEUED" && job.obj("blockingReason")?.text("code") == "WAITING_MAIN_SYNC"
}

/** Sidebar row stage and quiet copy for Agent-First Landing `activeCandidate` (Web/Apple Phase 2 parity).
 * Kept apart from [SessionProjectCopy], whose every constant is held to OrbitKit's Swift by `SessionProjectCopyParityTest`. */
internal object ActiveCandidateLineCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val mergeCheck: String get() = mergeCheck(en)
    fun mergeCheck(l10n: OrbitL10n) = l10n.t(Sessions.projectMergeCheck)
    val preparing: String get() = preparing(en)
    fun preparing(l10n: OrbitL10n) = l10n.t(Sessions.projectCandidatePreparing)
    val planning: String get() = planning(en)
    fun planning(l10n: OrbitL10n) = l10n.t(Sessions.projectCandidatePlanning)
    val verifying: String get() = verifying(en)
    fun verifying(l10n: OrbitL10n) = l10n.t(Sessions.projectCandidateVerifying)
    val reviewingResults: String get() = reviewingResults(en)
    fun reviewingResults(l10n: OrbitL10n) = l10n.t(Sessions.projectCandidateReviewing)
    val landing: String get() = landing(en)
    fun landing(l10n: OrbitL10n) = l10n.t(Sessions.projectCandidateLanding)
    val awaitingPr: String get() = awaitingPr(en)
    fun awaitingPr(l10n: OrbitL10n) = l10n.t(Sessions.projectAwaitingPr)
    val queued: String get() = queued(en)
    fun queued(l10n: OrbitL10n) = l10n.t(Sessions.projectStateQueued)
    fun queuedPosition(position: Int, l10n: OrbitL10n = en) =
        l10n.t(Sessions.projectStateQueuedPosition, mapOf("position" to position.toString()))
    fun mergeTo(branch: String, l10n: OrbitL10n = en) = l10n.t(Sessions.projectMergeTo, mapOf("branch" to branch))
    fun verifyingProgress(completed: Int, total: Int, l10n: OrbitL10n = en) =
        l10n.t(Sessions.projectCandidateVerifyingCount, mapOf("done" to completed, "total" to total))
    fun noProgressFor(minutes: Int, l10n: OrbitL10n = en) = l10n.t(Sessions.projectNoProgressFor, mapOf("minutes" to minutes.coerceAtLeast(1)))

    fun line(candidate: ProjectListActiveCandidate, now: Instant, main: String = RunSettings.defaultMainBranch, l10n: OrbitL10n = en): SessionLine? {
        // AWAITING_OWNER is surfaced via attention.ownerItems approval line (amber dot, no spinner); terminal states draw nothing.
        if (candidate.isAwaitingOwner || candidate.isTerminal) return null
        val branch = candidate.upstreamRef.takeIf { it.isNotBlank() }?.removePrefix("refs/heads/")?.ifEmpty { main } ?: main
        if (candidate.quiet) {
            val minutes = candidate.quietSeconds?.let { (it / 60).coerceAtLeast(1) }
                ?: ProjectTime.parse(candidate.startedAt)?.let { (max(0.0, ProjectTime.between(it, now)) / 60).toInt().coerceAtLeast(1) }
                ?: 1
            return SessionLine(
                listOf(mergeCheck(l10n), noProgressFor(minutes, l10n)).joinToString(" · "),
                SessionLine.Tone.WARNING,
            )
        }
        val elapsed = ProjectAttention.elapsedLabel(candidate.startedAt, now, l10n)
        return when (candidate.state) {
            LandingCandidateStates.PREPARING -> SessionLine(
                listOfNotNull(mergeCheck(l10n), preparing(l10n), elapsed).joinToString(" · "),
                SessionLine.Tone.RUNNING,
            )
            LandingCandidateStates.PLANNING -> SessionLine(
                listOfNotNull(mergeCheck(l10n), planning(l10n), elapsed).joinToString(" · "),
                SessionLine.Tone.RUNNING,
            )
            LandingCandidateStates.VERIFYING -> {
                val stage = candidate.stepProgress?.takeIf { it.total > 0 }
                    ?.let { verifyingProgress(it.completed, it.total, l10n) }
                    ?: verifying(l10n)
                SessionLine(
                    listOfNotNull(mergeCheck(l10n), stage, elapsed).joinToString(" · "),
                    SessionLine.Tone.RUNNING,
                )
            }
            LandingCandidateStates.JUDGING -> SessionLine(
                listOfNotNull(mergeCheck(l10n), reviewingResults(l10n), elapsed).joinToString(" · "),
                SessionLine.Tone.RUNNING,
            )
            LandingCandidateStates.QUEUED_TO_LAND -> SessionLine(
                listOfNotNull(
                    mergeTo(branch, l10n),
                    candidate.queuePosition?.takeIf { it > 0 }?.let { queuedPosition(it, l10n) } ?: queued(l10n),
                    elapsed,
                ).joinToString(" · "),
                SessionLine.Tone.QUEUED,
            )
            LandingCandidateStates.LANDING -> SessionLine(
                listOfNotNull(mergeTo(branch, l10n), landing(l10n), elapsed).joinToString(" · "),
                SessionLine.Tone.RUNNING,
            )
            LandingCandidateStates.PULL_REQUEST -> SessionLine(
                listOfNotNull(mergeTo(branch, l10n), awaitingPr(l10n), elapsed).joinToString(" · "),
                SessionLine.Tone.QUEUED,
            )
            else -> null
        }
    }
}

/** The words of a project row's Pause and Resume (design §4.2 2a/2b, §4.3, §6; owner 2026-11-19). Kept apart from [SessionProjectCopy],
 * whose every word is held to OrbitKit's Swift, until iOS's own copy lands. */
object ProjectPauseCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val pause: String get() = pause(en)
    fun pause(l10n: OrbitL10n) = l10n.t(Sessions.projectPause)
    val resume: String get() = resume(en)
    fun resume(l10n: OrbitL10n) = l10n.t(Sessions.projectResume)

    /** 2a: the daily limit's pause, "Paused at the daily limit · 6/6 today"; a server that sent no reading says the sentence alone. */
    fun pausedAtLimit(observed: Int?, limit: Int?, l10n: OrbitL10n = en) =
        if (observed != null && limit != null) l10n.t(Sessions.projectPausedAtLimitCount, mapOf("observed" to observed, "limit" to limit))
        else l10n.t(Sessions.projectPausedAtLimit)
    /** 2b: a pause of yours — while runs still finish, how many; else since when (`2h`, from `pausedAt`). */
    fun pausedByYou(running: Int, ago: String?, l10n: OrbitL10n = en) = when {
        running > 0 -> l10n.t(Sessions.projectPausedRuns, mapOf("count" to running))
        ago != null -> l10n.t(Sessions.projectPausedAgo, mapOf("ago" to ago))
        else -> l10n.t(Sessions.projectPaused)
    }

    /** The toast after Pause: what still moves, and what no longer does. */
    val pausedTitle: String get() = pausedTitle(en)
    fun pausedTitle(l10n: OrbitL10n) = l10n.t(Sessions.projectPausedTitle)
    fun pausedDetail(running: Int, l10n: OrbitL10n = en) =
        if (running > 0) l10n.t(Sessions.projectPausedStill, mapOf("count" to running)) else l10n.t(Sessions.projectPausedNothingNew)
    val undo: String get() = undo(en)
    fun undo(l10n: OrbitL10n) = l10n.t(Common.undo)
    val undoDescription: String get() = undoDescription(en)
    fun undoDescription(l10n: OrbitL10n) = l10n.t(Sessions.projectUndoDescription)
    /** After a Resume at the daily limit: approved to spend again, the limit not raised. */
    val resumedTitle: String get() = resumedTitle(en)
    fun resumedTitle(l10n: OrbitL10n) = l10n.t(Sessions.projectResumedTitle)
    val limitNotRaised: String get() = limitNotRaised(en)
    fun limitNotRaised(l10n: OrbitL10n) = l10n.t(Sessions.projectResumedLimitNote)
    fun couldNot(resume: Boolean, l10n: OrbitL10n = en) = l10n.t(if (resume) Sessions.projectResumeRefused else Sessions.projectPauseRefused)
    /** The refusal in words, never a code: the owner's 403, a project nobody has started, else the server's own message. */
    fun refusal(resume: Boolean, status: Int?, code: String?, message: String?, l10n: OrbitL10n = en): String? = when {
        status == 403 -> l10n.t(if (resume) Sessions.projectOnlyOwnerResume else Sessions.projectOnlyOwnerPause)
        code == "PROJECT_NOT_STARTED" -> l10n.t(Sessions.projectNotStartedYet)
        else -> message?.takeIf { it.isNotBlank() }
    }
}

/** One press a project row can take (design §4.3). */
enum class ProjectRowAction {
    PAUSE, RESUME, COMPLETE, PIN, UNPIN, MOVE;

    val label: String get() = label(OrbitL10n(UiLanguage.EN))
    fun label(l10n: OrbitL10n): String = when (this) {
        PAUSE -> ProjectPauseCopy.pause(l10n)
        RESUME -> ProjectPauseCopy.resume(l10n)
        COMPLETE -> SessionProjectCopy.complete(l10n)
        PIN -> SessionProjectCopy.pin(l10n)
        UNPIN -> SessionProjectCopy.unpin(l10n)
        MOVE -> SessionProjectCopy.move(l10n)
    }
}

/** The actions of a project row by its state (design §4.3, owner 2026-11-19; iOS `SessionProjectRowActions`). The first right-swipe
 * slot is the one state change the project can take now; Pin and Move act on the coordinator, so a project with none has neither. */
object ProjectRowActions {
    /** A full swipe fires nothing on a project row: dragged to the end it stretches and springs back, and every action is a press. */
    const val fullSwipeFires = false

    /** The state change: Complete for a finished project in Open, Resume for a paused one, Pause for a started one that runs; none for
     * a project nobody has started, which opens a card and spends money, so it stays in the conversation. Nor a Pause or Resume for
     * a team's viewer or a member not in charge, whom the server refuses both. */
    fun stateAction(row: SessionProjectRow, view: SessionView, mayWork: Boolean = true, mayDecide: Boolean = true): ProjectRowAction? = when {
        row.offersComplete(view) -> ProjectRowAction.COMPLETE
        row.status != "OPEN" -> null
        row.pause.paused -> ProjectRowAction.RESUME.takeIf { mayWork && mayDecide }
        row.started -> ProjectRowAction.PAUSE.takeIf { mayWork && mayDecide }
        else -> null
    }
    private fun pin(row: SessionProjectRow) = row.coordinator?.let { if (it.pinnedAt != null) ProjectRowAction.UNPIN else ProjectRowAction.PIN }

    fun swipeRight(row: SessionProjectRow, view: SessionView, mayWork: Boolean = true, mayDecide: Boolean = true) =
        listOfNotNull(stateAction(row, view, mayWork, mayDecide), pin(row))
    fun swipeLeft(row: SessionProjectRow) = listOfNotNull(if (row.coordinator != null) ProjectRowAction.MOVE else null)
    /** The long press's Pin and Move group, led by Pause or Resume; Complete leads the whole menu apart, as before. */
    fun menuGroup(row: SessionProjectRow, view: SessionView, mayWork: Boolean = true, mayDecide: Boolean = true) =
        listOfNotNull(stateAction(row, view, mayWork, mayDecide)?.takeIf { it != ProjectRowAction.COMPLETE }, pin(row), if (row.coordinator != null) ProjectRowAction.MOVE else null)
}

/** A write this device made to a project the rail draws (Pause, Resume) reads the sidebar again at once, rather than waiting on the
 * `project.changed` event the server publishes for it. */
internal object ProjectSidebarNudge {
    val version = kotlinx.coroutines.flow.MutableStateFlow(0)
    fun nudge() { version.value += 1 }
}
