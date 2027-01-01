package io.orbitd.android.directory

import io.orbitd.android.cards.NeedsYouLogic
import io.orbitd.android.core.cards.CoordinatorDelivery
import io.orbitd.android.core.cards.CoordinatorDeliveryLine
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.protocol.SessionCapabilities
import io.orbitd.android.core.teams.WorkStanding
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.wiki.WikiDate
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** [position] is null until the workspace is first dragged into place (schema.prisma Workspace.position Int?). [repoUrl] is the
 * remote the workspace records, null with none and from a server that does not send it: what makes a wiki of it (mock 41). */
@Serializable
data class DirectoryWorkspace(val id: String, val name: String, val runnerId: String? = null,
    val enabled: Boolean = true, val position: Int? = null, val createdAt: String? = null, val repoUrl: String? = null,
    /** `PULL_REQUEST` or `PUSH_AS_ME`; null with none chosen and from a server that does not send it. */
    val landingMode: String? = null,
    /** `GITHUB` or `MACHINE` (docs/workspace-machines-design.md §2), its attached machines in priority order, and the machine the
     * server would place an Auto session on now. All null from a server before multi-machine workspaces. */
    val source: String? = null, val machines: List<WorkspaceMachine>? = null, val recommendedMachineId: String? = null) {
    /** A GitHub workspace whose last machine was deleted with its runner (§9.4): readable, but nothing new starts until one is added. */
    val hasNoMachine get() = source == "GITHUB" && machines?.isEmpty() == true
    /** Whether [runner] holds this workspace: its single runner, or one of its attached machines (web `workspaceUsesRunner`). */
    fun usesRunner(runner: String?) = ObjectId.same(runnerId, runner) || machines.orEmpty().any { ObjectId.same(it.runnerId, runner) }
    /** Opens a console: on a runner, or a GitHub workspace waiting for a machine (web `workspaceIsOpenable`). */
    val isOpenable get() = runnerId != null || source == "GITHUB"
    /** The quiet sidebar badge of a GitHub workspace (§9.2, web `machineBadge`): how many machines it has, and the warning when none can
     * take an Auto session — none attached, or every Auto machine failed or offline, a [wakeableRunnerId] (Orbit Cloud asleep) aside. */
    fun machineBadge(wakeableRunnerId: String? = null, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): MachineBadge? {
        val attached = machines?.takeIf { source == "GITHUB" } ?: return null
        val viable = attached.any { m -> !m.manual && m.cloneState != "FAILED" &&
            (m.runner?.online != false || ObjectId.same(m.runnerId, wakeableRunnerId)) }
        val warning = when {
            attached.isEmpty() -> l10n.t(Projects.listNoMachines)
            !viable -> l10n.t(Projects.listNoAutoMachine)
            else -> null
        }
        // Only a warning is drawn in the row: one machine is said by its name, several by a long press listing them (web: a tooltip).
        if (warning == null) return null
        return MachineBadge(l10n.t(Projects.listMachineCount, mapOf("count" to attached.size)), warning)
    }
}
data class MachineBadge(val label: String, val warning: String?)

/** What a managed runner is called: Orbit Cloud, the account's one — in a [team], which has one for each of its seats, by its own name. */
internal fun DirectoryRunner.cloudName(team: Boolean): String =
    displayName?.takeIf { team && it.isNotBlank() } ?: io.orbitd.android.management.RunnerCopy.MANAGED_RUNNER_LABEL

/** A GitHub workspace's machines by name, in priority order: [runners]' names (Orbit Cloud by its label), else the machine's own runner's. */
fun DirectoryWorkspace.machineNames(runners: List<DirectoryRunner>, team: Boolean = false): List<String> = machines?.takeIf { source == "GITHUB" }.orEmpty().mapNotNull { m ->
    runners.firstOrNull { ObjectId.same(it.id, m.runnerId) }
        ?.let { if (io.orbitd.android.management.RunnerPage.isManaged(it.id, managed = it.managed)) it.cloudName(team) else it.name }
        ?: m.runner?.let { it.displayName?.takeIf(String::isNotBlank) ?: it.name }
}

/** One machine attached to a workspace (`GET /workspaces` `machines[]`, server `machineView`): the runner it is, where its checkout is,
 * whether Auto may place sessions on it, and its clone. Every slot but the ids optional: the server sends nulls. */
@Serializable
data class WorkspaceMachine(val id: String, val runnerId: String, val position: Int? = null, val schedulingMode: String? = null,
    val workDir: String? = null, val cloneState: String? = null, val cloneError: String? = null, val runner: WorkspaceMachineRunner? = null) {
    /** `MANUAL`: only an explicit pick runs a session here. */
    val manual get() = schedulingMode == "MANUAL"
}
@Serializable
data class WorkspaceMachineRunner(val id: String? = null, val name: String? = null, val displayName: String? = null,
    val status: String? = null, val online: Boolean? = null, val lastHeartbeatAt: String? = null, val capabilities: JsonElement? = null, val teamShared: Boolean? = null)
@Serializable
data class DirectoryRunner(val id: String, val name: String, val status: String? = null, val online: Boolean? = null,
    val displayName: String? = null, val lastHeartbeatAt: String? = null,
    /** True on the account's managed runner (Orbit Cloud); null from an older server (RunnerPage.isManaged). */
    val managed: Boolean? = null,
    /** The runner's Max Concurrent and the sessions it runs now; null from an older server. */
    val maxConcurrent: Int? = null, val activeSessions: Int? = null)
@Serializable
data class Folder(val id: String, val workspaceId: String, val name: String, val pinnedAt: String? = null) {
    val isPinned: Boolean get() = pinnedAt != null
}
@Serializable
data class Tag(val id: String, val name: String, val color: String? = null,
    val isSystem: Boolean = false, val position: Int = 0)
@Serializable
data class WorkspaceRef(val id: String, val name: String = "")
@Serializable
data class DirectorySession(
    val id: String, val title: String? = null, val status: String = "UNKNOWN",
    val runState: String? = null, val lifecycleState: String? = null,
    /** The session facts (contracts/session-state.contract.json), as words so a new one decodes; null from an older server. */
    val phase: String? = null, val released: Boolean? = null, val lastTurnOutcome: String? = null, val waitingOn: String? = null,
    val workFinished: Boolean? = null,
    /** Why a HOLD is held (`ACCOUNT_PAUSED`); null for the generic On hold and from an older server. */
    val holdReason: String? = null,
    val agent: WorkspaceRef? = null, val agentId: String? = null, val workspaceId: String? = null,
    val folderId: String? = null, val pinnedAt: String? = null,
    val createdAt: String? = null, val lastTurnAt: String? = null,
    /** When the turn now running began, which a working row counts from; null with none running and from an older server. */
    val currentTurnStartedAt: String? = null,
    val pendingApprovals: Int = 0, val runningBgJobCount: Int = 0,
    /** What opened it when a page's chat did: `SCHEDULE_CHAT` for the Scheduled page's; or the chat app it came from, `FEISHU` or `DINGTALK`. Null for any other session and from an older server. */
    val chatOrigin: String? = null,
    val confirmationUnderReview: JsonObject? = null,
    val lastAssistantText: String? = null, val lastUserText: String? = null,
    /** Who sent [lastUserText], when another Orbit session did: the row names that session instead of saying "You"
     *  ([SessionLine.sender]). Null for the owner's own words, and from an older server, which does not send it. */
    val lastUserFrom: SessionMessageFrom? = null,
    /** That [lastUserText] is Orbit's own message (a coordinator's notification, a watch's wake, the owner's answer handed on…), with
     *  the notification card its line is written from: the row says "Orbit: …" ([SessionLine.orbitLine], read by [OrbitMessageFrom.of]).
     *  Null for anybody else's words, and from an older server. Kept as the JSON it came as, so a shape this build cannot read is no
     *  mark rather than a list that fails to decode. */
    val lastUserFromOrbit: JsonElement? = null,
    /** Who sent [lastUserText] when somebody other than the owner did — a connected Feishu group's member (docs/feishu-bot-design.md
     *  §8.2) or a guest the owner invited (docs/session-guests-design.md §3): the row says `From Feishu · <name>` or `From <name>` instead
     *  of "You" ([SessionLine.externalLine], read by [ExternalSender.parse]). Null for anybody
     *  else, and from an older server. Kept as the JSON it came as, so a source this build does not know is no sender. */
    val lastUserFromExternal: JsonElement? = null,
    /** The session's permission mode (`default`, `auto`, `bypassPermissions`…), which Share's People who can reply says a guest's
     *  message runs in. Null from an older server. */
    val permissionMode: String? = null,
    /** The rolling recap the server wrote about this session and when it wrote it (0418), clipped like the previews beside it; the
     *  line the list prefers to [lastAssistantText]. Both null on a session no pass has recapped yet, and from a server that writes
     *  no recaps (`ORBIT_RECAP_ENABLED=0`) — exactly what the row falls back from. The account's Session recaps switch can also hold
     *  it back (`LocalSessionRecaps`). */
    val recapText: String? = null, val recapAt: String? = null,
    val tags: List<Tag> = emptyList(), val capabilities: SessionCapabilities? = null,
    // What SessionLine reads beyond the above (OrbitKit `Session`): null from a server that does not send it.
    val runStatus: String? = null, val endReason: String? = null, val error: String? = null, val retryAt: String? = null,
    /** The server's read of why a failed session failed (`{class, code, said, canRetry}`, contracts/session-state.contract.json);
     * absent from an older server, whose failures the row reads as before. Kept as the JSON it came as. */
    val failureReason: JsonObject? = null,
    val numTurns: Int? = null,
    val completedAt: String? = null, val deletedAt: String? = null, val lastToolUse: String? = null,
    val runningBgCount: Int? = null, val runningSubagentCount: Int? = null, val engineTurnActive: Boolean? = null,
    /** The server's `runnerUnreachable`: a turn running on a runner that is not answering ([SessionMark.RUNNER_UNREACHABLE]); null
     * from an older server. */
    val runnerUnreachable: Boolean? = null,
    /** Tasks this session created that are still running or queued; null when none and from an older server. */
    val createdTasksActive: SessionCreatedTasksActive? = null,
    val sandboxQueued: Boolean = false,
    /** What the newest running sub-agent is doing, as its launch call described it; null when none is or it said nothing. */
    val runningSubagentTitle: String? = null,
    /** What a parked session is still doing (`TURN`, `BACKGROUND_JOB`, `WAITING`), as the server decides it; null when none and
     *  from an older server. See [resumesOnItsOwn]. */
    val activity: String? = null,
    val waitingKind: String? = null, val ownerItems: JsonArray? = null,
    /** `OWNER_REQUEST`'s and `MOVE_REQUEST`'s lists (`@orbit/shared` `SessionOwnerRequest`, `SessionTaskMoveGroup`): the open
     *  requests this session asked, and the waiting task-move groups it draws — what the row's word names ([SessionHeader.waitingWord]).
     *  Kept as the JSON they came as; absent from an older server. */
    val ownerRequests: JsonArray? = null, val taskMoves: JsonArray? = null,
    /** The project this session belongs to in any role; null for an ordinary conversation and from an older server. */
    val projectMembership: SessionProjectMembership? = null,
    /** `LANDING` for platform work with no engine (contract §2.9 LS6), `CONVERSATION` otherwise; absent from an older server. */
    val sessionKind: String? = null,
    /** What a LANDING row says about its subject, on `GET /sessions?projectId=&includeLanding=1` only; absent everywhere else. */
    val landing: SessionLandingSummary? = null,
    /** Which gate the server found holding a queued row (web `QueuedGate`): `runner_updating` is the one this build words for itself
     *  ([RunnerUpdating]). [queuedActive] is the turns in flight that gate judged on. All absent from an older server. */
    val queuedReason: String? = null, val queuedActive: Int? = null, val queuedLimit: Int? = null,
    /** Of [queuedActive], the slots background jobs hold; beside `runner_at_capacity` only ([QueuedCapacity]). */
    val queuedHeldByJobs: Int? = null,
    val queuedSubagents: Int? = null,
    /** Beside queuedReason `runner_updating` only, kept as the JSON it came as and read by [QueuedRunnerUpdate.of]. */
    val queuedRunnerUpdate: JsonElement? = null,
    /** Beside a capacity gate: whether Run now can start this queued message over the limit, and the server's sentence where it
     *  cannot. False and null on any other row, and from an older server. */
    val runNowAvailable: Boolean? = null, val runNowRefusal: String? = null,
    /** On a turn started over its runner's limit, while it runs: `{active, limit, runnerName}`, kept as the JSON it came as and
     *  read by [RunningOverLimit.of]. */
    val runningOverLimit: JsonElement? = null,
    val runSource: String? = null,
    /** When the session last changed for its owner: what every list view but Completed orders by, and the time its row shows
     *  (contracts/session-list-order.fixtures.json). Unlike [lastTurnAt] it does not move with streamed text or background output.
     *  Null from an older server: the row reads as [createdAt]. */
    val listedAt: String? = null,
    /** Who sees it and who is in charge, in a team only ([standing]). [waitsOnAnother] is what [AccountReader.forReader] leaves on a row
     *  whose waiting cards are another member's to answer. */
    val visibility: String? = null, val requestedById: String? = null, val responsibleId: String? = null,
    val handedOverToOwners: Boolean? = null, val waitsOnAnother: Boolean? = null,
) {
    val standing get() = WorkVisibility.of(visibility)?.let { WorkStanding(it, requestedById, responsibleId, handedOverToOwners) }
    /** Whether this row is a landing session (platform work), not a conversation. */
    val isLanding get() = sessionKind == "LANDING"
    val isScheduledRun get() = runSource == "SCHEDULE"
    /** A schedule's change conversation (§8.2): not a run, and kept out of the same lists a run is. */
    val isScheduleChange get() = runSource == "SCHEDULE_CHANGE"
    val workspace get() = workspaceId ?: agentId ?: agent?.id
    val name get() = title?.takeIf(String::isNotBlank) ?: "Untitled session"
}
/** Who sent the message a session row previews, when another Orbit session did (`@orbit/shared` and OrbitKit `SessionMessageFrom`,
 * design §3.5): the sending session and its title as they stood when the message was written. Both slots optional, so a value read
 * only in part still says that someone other than the owner sent it. */
@Serializable
data class SessionMessageFrom(val sessionId: String? = null, val title: String? = null)
/** That the message a session row previews is Orbit's own: a turn the control plane wrote itself (`@orbit/shared` and OrbitKit
 * `OrbitMessageFrom`, design §3.5, owner 2026-11-07). [coordinatorDelivery] is the card the conversation draws a coordinator's
 * notification as, read by the conversation's own rule ([CoordinatorDeliveryLine.parse]): the row says that line's sentence. Null for
 * every other message of Orbit's — and for a card this build cannot read — whose row says its first line. */
data class OrbitMessageFrom(val coordinatorDelivery: CoordinatorDelivery? = null) {
    companion object {
        /** A row's `lastUserFromOrbit`, read as OrbitKit reads it: an object is Orbit's mark, anything else none. */
        fun of(value: JsonElement?): OrbitMessageFrom? = (value as? JsonObject)?.let { mark ->
            OrbitMessageFrom((mark["coordinatorDelivery"] as? JsonObject)?.let { CoordinatorDeliveryLine.parse(it) })
        }
    }
}
/** What a LANDING session row says about its subject (`SessionLandingSummary`, contract §2.9 LS6): the subject it represents and where
 * it stands, so the project's Landings window can put a landing still in hand under `Now` and a settled one in the day it settled, and
 * the page's Landings row can count them. Every slot optional, so a server that sends less still decodes. */
@Serializable
data class SessionLandingSummary(val subject: String? = null, val state: String? = null,
    val settledAs: String? = null, val settledAt: String? = null)

/** A session's project membership (OrbitKit `SessionProjectMembership`): derived from its coordinator, task, context, judgment or
 * root relation. A role or status this build does not know is kept as the server spelled it, and matches none of the known ones. */
@Serializable
data class SessionProjectMembership(val projectId: String, val projectTitle: String = "", val projectStatus: String = "UNKNOWN",
    val role: String = "UNKNOWN") {
    val isCoordinator get() = role == "COORDINATOR"
    /** A landing session's membership (`LANDING`, contract §2.9 LS6): no engine, and never a member of the page's timeline. */
    val isLanding get() = role == "LANDING"
}
@Serializable
data class SearchHit(val id: String, val title: String, val status: String = "UNKNOWN",
    val runState: String? = null, val lifecycleState: String? = null,
    val agent: WorkspaceRef? = null, val snippet: String? = null, val matchField: String = "message",
    /** The session facts and the Background mark's inputs, as [DirectorySession] reads them; all null from an older server. */
    val phase: String? = null, val released: Boolean? = null, val lastTurnOutcome: String? = null, val waitingOn: String? = null,
    val endReason: String? = null, val workFinished: Boolean? = null, val activity: String? = null, val runningBgCount: Int? = null,
    val holdReason: String? = null)
@Serializable
data class SearchResults(val q: String = "", val contentSearched: Boolean = false,
    val hits: List<SearchHit> = emptyList(), val total: Int? = null)
@Serializable
data class MoveFolder(val id: String, val name: String, val sessionCount: Int = 0)
@Serializable
data class MoveTarget(val workspaceId: String, val name: String, val reason: String? = null,
    val conversation: String? = null, val runnerOnline: Boolean = true, val folders: List<MoveFolder> = emptyList())
@Serializable
data class SessionMoveMachine(
    val machineId: String, val runnerName: String, val runnerOnline: Boolean? = null,
    val current: Boolean = false, val available: Boolean = false, val reason: String? = null, val workDir: String? = null,
) {
    /** "Online", "Offline · this session" (OrbitKit `SessionSettingsPanel.machineStatus`). */
    fun status(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = runnerOnline?.let {
        (if (it) l10n.t(Settings.runnerOnline) else l10n.t(Settings.runnerOffline)) +
            (if (current) " · " + l10n.t(Sessions.consoleSettingsMachineThisSession) else "")
    }
}

@Serializable
data class MoveTargets(val workspaceId: String? = null, val folderId: String? = null,
    val folders: List<MoveFolder> = emptyList(), val reason: String? = null,
    val needsEnd: Boolean = false, val branch: String? = null, val changedFiles: Int = 0,
    val unmergedFiles: Int = 0, val mergeTarget: String? = null, val targets: List<MoveTarget> = emptyList(),
    val machineReason: String? = null, val machines: List<SessionMoveMachine> = emptyList(),
) {
    val currentMachine: SessionMoveMachine? get() = machines.firstOrNull { it.current }
    val offersMachinePicker: Boolean get() = machines.size > 1

    fun canMoveTo(machine: SessionMoveMachine): Boolean =
        offersMachinePicker && machineReason == null &&
            machines.any { it.machineId == machine.machineId && !it.current && it.available }
}

/** iOS's order (AgentListLogic.ordered): the server's — placed workspaces by position, then never-placed ones
 * (position null) oldest first — with the workspaces that have no runner moved to the bottom; a GitHub workspace waiting for a machine
 * keeps its place (web `orderWorkspaces`). */
fun orderedWorkspaces(workspaces: List<DirectoryWorkspace>): List<DirectoryWorkspace> =
    workspaces.sortedWith(workspaceOrder({ w -> w.runnerId ?: w.id.takeIf { w.isOpenable } }, { it.position }, { it.createdAt }))

/** The same order for the realtime directory's raw rows: Tasks' Set assignee and a task's Assignee picker (iOS `orderedAgents`). */
fun orderedWorkspaceRows(rows: List<JsonObject>): List<JsonObject> = rows.sortedWith(workspaceOrder(
    { (it["runnerId"] as? JsonPrimitive)?.contentOrNull ?: (it["source"] as? JsonPrimitive)?.contentOrNull?.takeIf { s -> s == "GITHUB" } },
    { (it["position"] as? JsonPrimitive)?.intOrNull },
    { (it["createdAt"] as? JsonPrimitive)?.contentOrNull }))

private fun <T> workspaceOrder(runnerId: (T) -> String?, position: (T) -> Int?, createdAt: (T) -> String?) =
    compareBy<T> { runnerId(it) == null }.thenBy(nullsLast()) { position(it) }.thenBy { createdAt(it) }

enum class SessionView(val query: String, val label: String) { OPEN("open", "Open"), COMPLETED("completed", "Completed"), TRASH("trash", "Trash") }
enum class Grouping { RECENCY, TAG }

/** Open / Completed / Trash, one choice for a workspace's list and its folders' pages (iOS `AppModel.sessionListView`,
 * docs/mocks/ios-folder-page-scope Q2, as web's folder head does): a view picked on either is the other's too. */
internal class SessionListViews {
    private val views = androidx.compose.runtime.mutableStateMapOf<String, SessionView>()
    operator fun get(workspace: String): SessionView = views[ObjectId.canonical(workspace) ?: workspace] ?: SessionView.OPEN
    operator fun set(workspace: String, view: SessionView) { views[ObjectId.canonical(workspace) ?: workspace] = view }
}
data class SessionGroup(val id: String, val title: String, val sessions: List<DirectorySession>)

internal fun listShowsFolders(isFolder: Boolean, view: SessionView, tag: String?, grouping: Grouping) =
    !isFolder && view != SessionView.TRASH && tag == null && grouping != Grouping.TAG

/** Folders by name as iOS `SessionFolderGrouping.byName` (`localizedStandardCompare`) orders them: case-insensitive with digit
 * runs compared by numeric value ("Sprint 2" before "Sprint 10"), and id settling a tie. */
internal fun orderedFolders(folders: List<Folder>): List<Folder> =
    folders.sortedWith(Comparator { a, b ->
        when {
            a.isPinned != b.isPinned -> if (a.isPinned) -1 else 1
            else -> compareNatural(a.name, b.name).takeIf { it != 0 } ?: a.id.compareTo(b.id)
        }
    })

internal fun compareNatural(a: String, b: String): Int {
    var i = 0
    var j = 0
    while (i < a.length && j < b.length) {
        if (a[i].isDigit() && b[j].isDigit()) {
            val ai = i; while (i < a.length && a[i].isDigit()) i++
            val bj = j; while (j < b.length && b[j].isDigit()) j++
            val an = a.substring(ai, i).trimStart('0')
            val bn = b.substring(bj, j).trimStart('0')
            val cmp = an.length.compareTo(bn.length).takeIf { it != 0 }
                ?: an.compareTo(bn).takeIf { it != 0 }
                ?: (i - ai).compareTo(j - bj)
            if (cmp != 0) return cmp
        } else {
            val cmp = a[i].lowercaseChar().compareTo(b[j].lowercaseChar())
            if (cmp != 0) return cmp
            i++; j++
        }
    }
    return a.length.compareTo(b.length)
}

internal fun List<DirectorySession>.withoutScheduledRuns() = filterNot { it.isScheduledRun || it.isScheduleChange }

internal data class FolderRowSummary(
    val count: Int,
    val needsYou: Int,
    val running: Boolean,
    val previewTitle: String? = null,
    val previewTimestamp: String? = null,
    val previewNeedsYou: Boolean = false,
    /** How many of its sessions a full runner holds while nothing in it runs: the grey clock (OrbitKit `SessionFolderRow.waiting`). */
    val heldByFullRunner: Int = 0,
    /** A session in it has a queued turn, for any reason: the same clock while nothing in it runs (OrbitKit `SessionFolderRow.queued`). */
    val queued: Boolean = false,
)

/** A turn waiting to be claimed (OrbitKit `SessionFolderGrouping.isQueued`, web `isSessionQueued`): phase PENDING but not a wake or an
 *  armed retry; from an older server, the run state Queued. */
internal fun DirectorySession.isQueuedTurn(): Boolean {
    val phase = phase ?: return effectiveRunState == RunState.QUEUED
    if (phase != "PENDING" || waitingOn == "WAKE") return false
    return !(waitingOn == "PERSON" && retryAt != null && effectiveRunState != RunState.QUEUED)
}

/** Whether this session counts toward the menu badge, the drawer's workspace badge and a folder row's badge
 *  (OrbitKit `NeedsYouLogic.isCounted` + `SessionGrouping.bucket`, Android [NeedsYouLogic.needsYou]): one per waiting
 *  conversation regardless of how many approvals wait on it, leaving out a project whose only wait is `START_REQUEST`,
 *  and counting any row that carries an owner item. */
internal fun DirectorySession.countsAsNeedsYou(): Boolean =
    (pendingApprovals > 0 && waitingKind != "START_REQUEST") ||
        NeedsYouLogic.ownerItems(ownerItems?.filterIsInstance<JsonObject>().orEmpty()).isNotEmpty()

internal fun List<DirectorySession>.needsYouCount() = count(DirectorySession::countsAsNeedsYou)

internal fun List<DirectorySession>.folderNeedsYouCount() = needsYouCount()

/** Where the list places a row: its `listedAt`, or `createdAt` from an older server. */
internal fun DirectorySession.listedInstant(): Instant? = runCatching { Instant.parse(listedAt ?: createdAt) }.getOrNull()

/** Open's first three sections, ahead of the day sections (contracts/session-list-order.fixtures.json). */
internal const val NEEDS_YOU_GROUP = "section:needs-you"
internal const val WORKING_GROUP = "section:working"

/** Pending approvals, questions, or owner decisions waiting on this row. */
internal fun DirectorySession.needsOwner() = pendingApprovals > 0


/** At work: the phase where the row carries one (RUNNING covers a background job or a SubAgent running between turns; IDLE with
 * `sandboxQueued` covers a parked session whose sandboxes are all waiting for room), otherwise the legacy status; or a failure
 * the server is retrying (web `sessionIsWorking`). */
internal fun DirectorySession.isWorkingForList() = when (phase) {
    "RUNNING", "PENDING" -> true
    "IDLE" -> sandboxQueued
    else -> status == "RUNNING" || status == "PENDING"
} || (status == "FAILED" && retryAt != null)

/** Executing now, rather than queued or waiting to retry: leads the Working section ahead of queued rows (web `sessionIsRunning`). */
internal fun DirectorySession.isRunningForList() = when (phase) {
    "RUNNING" -> true
    "PENDING", "IDLE" -> false
    else -> status == "RUNNING"
}

/** [tagFiltered]: the list is narrowed to one tag, so Open draws no Pinned section. */
fun directoryGroups(sessions: List<DirectorySession>, view: SessionView, grouping: Grouping,
    now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), tagFiltered: Boolean = false): List<SessionGroup> {
    val open = view == SessionView.OPEN
    // A pin counts only in Open with no tag filter: it draws the Pinned section, and under Group by tag it leads its tag's section, as
    // web and Apple keep it.
    val pins = open && !tagFiltered
    // Every view buckets by listedAt, which only moves when the session changes for its owner; all but Completed, which keeps the
    // server's order, are ordered by it too.
    fun date(s: DirectorySession) = s.listedInstant()
    fun created(s: DirectorySession) = runCatching { Instant.parse(s.createdAt) }.getOrNull() ?: Instant.MIN
    val sorted = if (view == SessionView.COMPLETED) sessions else sessions.sortedWith(compareByDescending<DirectorySession> { pins && it.pinnedAt != null }
        .thenByDescending { date(it) ?: Instant.MIN }.thenByDescending { created(it) }.thenBy { it.id })
    if (grouping == Grouping.TAG) {
        val tags = sorted.mapNotNull { it.tags.firstOrNull() }.distinctBy { it.id }
            .sortedWith(compareByDescending<Tag> { it.isSystem }.thenBy { it.position }.thenBy { it.name })
        return tags.map { tag -> SessionGroup("tag:${ObjectId.canonical(tag.id) ?: tag.id}", tag.name, sorted.filter { it.tags.firstOrNull()?.id == tag.id }) } +
            listOfNotNull(sorted.filter { it.tags.isEmpty() }.takeIf { it.isNotEmpty() }?.let { SessionGroup("bucket:untagged", "Untagged", it) })
    }
    val today = now.atZone(zone).toLocalDate()
    // 0 Pinned, then (Open only) Needs you and Working, then the day sections by [recencyBucket].
    fun bucket(s: DirectorySession) = when {
        pins && grouping == Grouping.RECENCY && s.pinnedAt != null -> 0
        open && s.needsOwner() -> NEEDS_YOU_BUCKET
        open && s.isWorkingForList() -> WORKING_BUCKET
        else -> recencyBucket(date(s), today, zone)
    }
    val buckets = sorted.groupBy(::bucket)
    return listOfNotNull(buckets[0]?.let { SessionGroup("time:0", recencyTitles[0], it) },
        buckets[NEEDS_YOU_BUCKET]?.let { SessionGroup(NEEDS_YOU_GROUP, "Needs you", it) },
        buckets[WORKING_BUCKET]?.let { items ->
            val (running, queued) = items.partition { it.isRunningForList() }
            SessionGroup(WORKING_GROUP, "Working", running + queued)
        }) +
        (1 until recencyTitles.size).mapNotNull { i -> buckets[i]?.let { SessionGroup("time:$i", recencyTitles[i], it) } }
}

private const val NEEDS_YOU_BUCKET = -1
private const val WORKING_BUCKET = -2

/** The list's sections in order, Pinned first; [recencyBucket] indexes into them. */
internal val recencyTitles = listOf("Pinned", "Today", "Yesterday", "2–7 days ago", "8–30 days ago", "Older")

/** 1 Today · 2 Yesterday · 3 2–7 days ago · 4 8–30 days ago · 5 Older, for any instant — so a row that is not a session (a merge on a
 * project's timeline) lands in the section its time says. A future instant reads as Today; none at all falls to Older. */
internal fun recencyBucket(at: Instant?, today: java.time.LocalDate, zone: ZoneId): Int {
    val days = at?.atZone(zone)?.toLocalDate()?.let { ChronoUnit.DAYS.between(it, today) }
    return when {
        days == null -> 5
        days <= 0 -> 1
        days == 1L -> 2
        days <= 7 -> 3
        days <= 30 -> 4
        else -> 5
    }
}

/** A session row's "when", counted the way its [recencyBucket] heading counts: by calendar day, with the same day cuts and zone
 * (OrbitKit `SessionListTime.listed`). [WikiDate.relative] counts elapsed 24-hour periods, so a row listed at 20:00 two days ago
 * read "1d ago" at 10:00 under "2–7 days ago". Today and Older keep [WikiDate.relative]'s words; Yesterday is hours under 24 h,
 * else "1d ago" (never "2d", even across a 25-hour day); 2–7 days ago says "2d ago" … "7d ago"; 8–30 days ago says whole weeks of
 * calendar days, "1w ago" … "4w ago". */
internal fun sessionRowTime(iso: String?, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String? {
    val at = io.orbitd.android.wiki.RelativeTime.parse(iso) ?: return null
    val today = now.atZone(zone).toLocalDate()
    val days = ChronoUnit.DAYS.between(at.atZone(zone).toLocalDate(), today)
    return when (recencyBucket(at, today, zone)) {
        2 -> if (io.orbitd.android.wiki.RelativeTime.seconds(at, now) >= 86_400) "1d ago" else WikiDate.relative(iso, now, zone)
        3 -> "${days}d ago"
        4 -> "${days / 7}w ago"
        else -> WikiDate.relative(iso, now, zone)
    }
}

/** A missing folder never hides a session. Trash is flat. A folder page contains its own rows once. */
fun visibleSessions(sessions: List<DirectorySession>, folders: List<Folder>, workspace: String,
    folder: String?, view: SessionView, tag: String?, byTag: Boolean = false): List<DirectorySession> = sessions.filter { s ->
    ObjectId.same(s.workspace, workspace) && (tag == null || s.tags.any { ObjectId.same(it.id, tag) }) &&
        (if (folder != null) ObjectId.same(s.folderId, folder)
        else view == SessionView.TRASH || byTag || tag != null || s.folderId == null || folders.none { ObjectId.same(it.id, s.folderId) && ObjectId.same(it.workspaceId, workspace) })
}
