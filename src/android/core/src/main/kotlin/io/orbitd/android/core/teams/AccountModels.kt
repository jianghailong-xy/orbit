package io.orbitd.android.core.teams

import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.sameId
import io.orbitd.android.core.realtime.text
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull

// A person's accounts, their own and the teams they are in (docs/team-design.md): what the server says of each, of the people in it,
// of who sees a piece of its work and of who decides a card (OrbitKit AccountModels.swift). What the app draws from these is
// TeamAccounts.kt.

@Serializable
enum class AccountKind { PERSONAL, TEAM }

/** A member's role in a team, least able first, so `role >= ADMIN` reads as "at least an Admin". */
@Serializable
enum class AccountRole(val label: String) { VIEWER("Viewer"), MEMBER("Member"), ADMIN("Admin"), OWNER("Owner") }

/** One row of `GET /accounts`: the person's own account first, then their teams. A team just created, renamed or joined comes without
 * [waitingCount]: only `GET /accounts` counts the conversations there that need this person's answer. */
@Serializable
data class AccountSummary(
    val id: String,
    val kind: AccountKind,
    val name: String,
    val slug: String? = null,
    val role: AccountRole = AccountRole.OWNER,
    val memberCount: Int = 1,
    val waitingCount: Int = 0,
    /** The people who ask to join it, for an owner or admin of it. */
    val joinRequests: Int = 0,
) {
    /** Everything there that waits on this person. */
    val waiting: Int get() = waitingCount + joinRequests
    val isTeam: Boolean get() = kind == AccountKind.TEAM
    fun isAccount(id: String?): Boolean = sameId(id, this.id)
}

@Serializable
data class AccountMember(val userId: String, val role: AccountRole, val addedAt: String? = null, val name: String? = null,
    val email: String? = null) {
    /** The name they gave, else the address they were invited at. */
    val shownName: String get() = listOf(name, email).firstNotNullOfOrNull { it?.trim()?.takeIf(String::isNotEmpty) } ?: "A member"
}

@Serializable
data class AccountInvite(val id: String, val email: String, val role: AccountRole, val expiresAt: String? = null)

/** `GET /account/members`. */
@Serializable
data class AccountMembers(val members: List<AccountMember>, val invites: List<AccountInvite> = emptyList()) {
    fun member(userId: String?): AccountMember? = userId?.let { id -> members.firstOrNull { sameId(it.userId, id) } }
}

/** `POST /account/invites`: the invitation, and the link in its email. Where the server sent no email ([emailQueued] false) the link
 * is the only way the person hears of it. */
@Serializable
data class AccountInviteSent(val email: String, val emailQueued: Boolean, val link: String) {
    override fun toString() = "AccountInviteSent([redacted])"
}

/** What the link in an invitation says it is for (`POST /accounts/invites/view`), and, with its id, an invitation sent to the reader's
 * own address (`GET /accounts/invites`). [email] is partly hidden where only the link is known: anybody may hold a forwarded one. */
@Serializable
data class TeamInvitation(val id: String? = null, val teamName: String, val invitedBy: String? = null, val role: AccountRole, val email: String)

/** `POST /accounts/join/view`: what a team's own link says it is for. */
@Serializable
data class TeamLinkView(val teamName: String, val invitedBy: String? = null)

/** Where the reader stands with a link's team: in it, or what came of asking. */
@Serializable
data class TeamJoinStanding(val account: AccountSummary? = null, val request: Request? = null) {
    @Serializable
    data class Request(val id: String, val state: String, val teamName: String) {
        val declined: Boolean get() = state == "DECLINED"
    }
}

/** Somebody who asks to join the team by its link. */
@Serializable
data class TeamJoinRequest(val id: String, val name: String, val email: String)

/** Who sees a piece of a team's work. */
@Serializable
enum class WorkVisibility {
    @SerialName("PRIVATE") ONLY_ME,
    @SerialName("TEAM") TEAM;
    val wire: String get() = if (this == ONLY_ME) "PRIVATE" else "TEAM"

    companion object { fun of(wire: String?): WorkVisibility? = entries.firstOrNull { it.wire == wire } }
}

enum class WorkKind(val wire: String) { SESSION("session"), TASK("task"), PROJECT("project"), SCHEDULE("schedule") }

/** What a team's server says beside every session, task, project and schedule it lists. Absent in a personal account and from an
 * older server, where a row reads as it always did. */
@Serializable
data class WorkStanding(
    val visibility: WorkVisibility,
    val requestedById: String? = null,
    /** The member in charge: the only one its cards answer to. */
    val responsibleId: String? = null,
    /** Its person left, and the owners answer for it together. */
    val handedOverToOwners: Boolean? = null,
) {
    /** Whether a member other than [userId] is in charge of it. */
    fun answersToAnother(userId: String?): Boolean =
        responsibleId != null && handedOverToOwners != true && userId != null && !sameId(responsibleId, userId)

    companion object {
        /** The fields sit on the row itself. */
        fun of(row: JsonObject?): WorkStanding? {
            val visibility = WorkVisibility.of(row?.text("visibility")) ?: return null
            return WorkStanding(visibility, row!!.text("requestedById"), row.text("responsibleId"),
                (row["handedOverToOwners"] as? JsonPrimitive)?.booleanOrNull)
        }
    }
}

/** A team lists a shared conversation for everybody while its cards wait on one of them. */
object AccountReader {
    /** On a row read by [forReader]: it waits, on somebody else in the team. */
    const val WAITS_ON_ANOTHER = "waitsOnAnother"

    /** A session's row as [userId] reads it: it asks them nothing where another member is in charge, however many answers it waits for.
     * Every other row, and every row of a personal account, is returned as it is. */
    fun forReader(row: JsonObject, userId: String): JsonObject {
        if (WorkStanding.of(row)?.answersToAnother(userId) != true) return row
        val waits = ((row["pendingApprovals"] as? JsonPrimitive)?.intOrNull ?: 0) > 0
        val changed = row.toMutableMap()
        if ("pendingApprovals" in row) changed["pendingApprovals"] = JsonPrimitive(0)
        if ("ownerItems" in row) changed["ownerItems"] = JsonArray(emptyList())
        if ((row["waitingOn"] as? JsonPrimitive)?.contentOrNull == "PERSON") changed["waitingOn"] = JsonNull
        if (waits) changed[WAITS_ON_ANOTHER] = JsonPrimitive(true)
        return if (changed == row) row else JsonObject(changed)
    }

    /** A task as [userId] reads it: its runs go by the task, so where another member is in charge they ask the reader nothing. */
    fun taskForReader(task: JsonObject, userId: String): JsonObject {
        if (WorkStanding.of(task)?.answersToAnother(userId) != true) return task
        val runs = task["sessions"] as? JsonArray ?: return task
        val standing = listOf("visibility", "requestedById", "responsibleId", "handedOverToOwners").mapNotNull { key -> task[key]?.let { key to it } }
        return JsonObject(task + ("sessions" to JsonArray(runs.map { if (it is JsonObject) forReader(JsonObject(it + standing), userId) else it })))
    }
}

/** A piece of a team's work that has its own person and its own visibility: what goes under it follows it, so a session of a task goes
 * by the task, and a task of a project by the project. */
data class WorkRef(val kind: WorkKind, val id: String, val title: String, val standing: WorkStanding) {
    companion object {
        /** The work a task goes by: its project where it is in one, else itself. Null in a personal account. */
        fun ofTask(task: JsonObject?): WorkRef? {
            val standing = WorkStanding.of(task) ?: return null
            val project = task!!["project"] as? JsonObject
            return if (project != null) WorkRef(WorkKind.PROJECT, project.text("id") ?: return null, project.text("title").orEmpty(), standing)
                else WorkRef(WorkKind.TASK, task.text("id") ?: return null, task.text("title").orEmpty(), standing)
        }

        /** The work a conversation goes by; null in a personal account. */
        fun of(session: JsonObject?): WorkRef? {
            val standing = WorkStanding.of(session) ?: return null
            val membership = session!!["projectMembership"] as? JsonObject
            val task = session.text("taskId")
            val project = session.text("projectId") ?: (session["project"] as? JsonObject)?.text("id")
                ?: if (task == null) null else membership?.text("projectId")
            return when {
                project != null -> WorkRef(WorkKind.PROJECT, project, session.text("projectTitle")
                    ?: (session["project"] as? JsonObject)?.text("title") ?: membership?.text("projectTitle").orEmpty(), standing)
                task != null -> WorkRef(WorkKind.TASK, task, session.text("taskTitle") ?: session.text("title").orEmpty(), standing)
                else -> WorkRef(WorkKind.SESSION, session.text("id") ?: return null, session.text("title").orEmpty(), standing)
            }
        }
    }
}

/** Who answers a waiting card in a team: the member it answers to; no one where it answers to the team's [admins], or to nobody. */
@Serializable
data class CardDecider(val userId: String? = null, val admins: Boolean = false, /** Whether that is the person reading. */ val you: Boolean) {
    companion object {
        /** The `decider` beside a card; null in a personal account and from an older server. */
        fun of(card: JsonObject?): CardDecider? = (card?.get("decider") as? JsonObject)?.let {
            try { Wire.json.decodeFromJsonElement<CardDecider>(it) } catch (_: IllegalArgumentException) { null }
        }
    }
}

/** One of `GET /account/approvals`: a card that waits on the reader, with the conversation it was asked in. A null [sessionTitle] is a
 * conversation the reader does not see: the card is answered where it is, with nothing to open. */
data class WaitingApproval(val approval: JsonObject) {
    val id: String get() = approval.text("id").orEmpty()
    val sessionId: String? get() = approval.text("sessionId")
    val sessionTitle: String? get() = approval.text("sessionTitle")
    val requestedById: String? get() = approval.text("requestedById")
}

/** One of `GET /account/move-requests`, which only an Admin or Owner may read. */
@Serializable
data class MoveRequest(val id: String, val kind: String, val requestedById: String)

@Serializable
enum class PushAsMeAnswer { ALLOWED, REFUSED }

/** `GET /account/push-as-me`. */
@Serializable
data class PushAsMe(val answer: PushAsMeAnswer? = null, val ask: Boolean = false)

/** Which list of a team's work a page shows: what is the reader's, or everything the team shares. */
enum class WorkScope(val label: String) {
    MINE("Mine"), TEAM("Team");
    /** What a list read adds to its query: the reader's own is what the server answers unasked. */
    val query: List<Pair<String, String>> get() = if (this == TEAM) listOf("scope" to "team") else emptyList()
}

