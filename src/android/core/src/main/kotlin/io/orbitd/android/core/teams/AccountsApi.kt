package io.orbitd.android.core.teams

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.net.RequestAccount
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.text
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

@Serializable
private class TeamLinkAnswer(val link: String? = null)

/** What a link into a team says it is for. Told to anybody who has it, signed in or not: [send] puts a request with no sign-in on it. */
class TeamLinksApi(private val send: suspend (ApiRequest) -> ApiResponse) {
    suspend fun invitation(token: String): TeamInvitation = view("invites", token, TeamInvitation.serializer())
    suspend fun link(token: String): TeamLinkView = view("join", token, TeamLinkView.serializer())
    private suspend fun <T> view(kind: String, token: String, serializer: DeserializationStrategy<T>): T =
        Wire.decode(send(ApiRequest(listOf("accounts", kind, "view"), HttpMethod.POST, body = buildJsonObject { put("token", token) }.toString().encodeToByteArray()))
            .requireSuccess().body, serializer)
}

/** A person's accounts, and the team [handle] is in (docs/team-design.md; OrbitKit APIClient "accounts"). */
class AccountsApi(private val api: OrbitApi, private val handle: SessionHandle) {
    // About the person rather than the account they are in, so answered even after they have left it.
    suspend fun accounts(): List<AccountSummary> =
        send(ListSerializer(AccountSummary.serializer()), listOf("accounts"), account = RequestAccount.Person)
    /** The same [key] sent again answers with the team it made. */
    suspend fun create(name: String, key: String): AccountSummary =
        send(AccountSummary.serializer(), listOf("accounts"), HttpMethod.POST, RequestAccount.Person) { put("name", name); put("key", key) }
    suspend fun acceptInvite(token: String): AccountSummary =
        send(AccountSummary.serializer(), listOf("accounts", "invites", "accept"), HttpMethod.POST, RequestAccount.Person) { put("token", token) }
    /** The invitations sent to the reader's own address. */
    suspend fun myInvites(): List<TeamInvitation> =
        send(ListSerializer(TeamInvitation.serializer()), listOf("accounts", "invites"), account = RequestAccount.Person)
    suspend fun acceptMyInvite(id: String): AccountSummary =
        send(AccountSummary.serializer(), listOf("accounts", "invites", id, "accept"), HttpMethod.POST, RequestAccount.Person)
    suspend fun joinStanding(token: String): TeamJoinStanding =
        send(TeamJoinStanding.serializer(), listOf("accounts", "join", "mine"), HttpMethod.POST, RequestAccount.Person) { put("token", token) }
    suspend fun askToJoin(token: String): TeamJoinStanding =
        send(TeamJoinStanding.serializer(), listOf("accounts", "join"), HttpMethod.POST, RequestAccount.Person) { put("token", token) }
    suspend fun withdrawJoin(id: String) {
        api.request(handle, request(listOf("accounts", "join", id), HttpMethod.DELETE, null, RequestAccount.Person))
    }

    // The team.
    suspend fun members(): AccountMembers = send(AccountMembers.serializer(), listOf("account", "members"))
    suspend fun rename(name: String) = write(listOf("account"), HttpMethod.PATCH) { put("name", name) }
    suspend fun invite(email: String, role: AccountRole): AccountInviteSent =
        send(AccountInviteSent.serializer(), listOf("account", "invites"), HttpMethod.POST) { put("email", email); put("role", role.name) }
    suspend fun revokeInvite(id: String) = write(listOf("account", "invites", id), HttpMethod.DELETE)
    suspend fun setRole(userId: String, role: AccountRole) =
        write(listOf("account", "members", userId), HttpMethod.PATCH) { put("role", role.name) }
    suspend fun removeMember(userId: String) = write(listOf("account", "members", userId), HttpMethod.DELETE)
    suspend fun leave() = write(listOf("account", "leave"), HttpMethod.POST)

    suspend fun visibilityDefault(): WorkVisibility =
        Wire.json.decodeFromJsonElement(send(JsonObject.serializer(), listOf("account", "visibility-default")).getValue("visibility"))
    /** The caller's own choice; the server takes nobody else's. */
    suspend fun setVisibilityDefault(visibility: WorkVisibility, userId: String) =
        write(listOf("account", "members", userId, "visibility-default"), HttpMethod.PATCH) { put("visibility", visibility.wire) }

    suspend fun setVisibility(work: WorkRef, visibility: WorkVisibility) =
        write(listOf("account", "work", work.kind.wire, work.id, "visibility"), HttpMethod.PATCH) { put("visibility", visibility.wire) }
    suspend fun putInCharge(work: WorkRef, userId: String) =
        write(listOf("account", "work", work.kind.wire, work.id, "responsible"), HttpMethod.PATCH) { put("userId", userId) }

    suspend fun pushAsMe(): PushAsMe = send(PushAsMe.serializer(), listOf("account", "push-as-me"))
    suspend fun answerPushAsMe(answer: PushAsMeAnswer): PushAsMe =
        send(PushAsMe.serializer(), listOf("account", "push-as-me"), HttpMethod.PUT) { put("answer", answer.name) }

    /** The approvals that wait on this person in the account, wherever each was asked. */
    suspend fun approvalsWaitingOnYou(): List<WaitingApproval> =
        send(ListSerializer(JsonObject.serializer()), listOf("account", "approvals")).map(::WaitingApproval)
    /** Decides one of them by its own id, which needs no sight of its conversation. */
    suspend fun decide(id: String, decision: JsonObject) {
        api.request(handle, request(listOf("account", "approvals", id, "decision"), HttpMethod.POST, decision))
    }

    /** The team's own link; null while there is none. */
    suspend fun joinLink(): String? = send(TeamLinkAnswer.serializer(), listOf("account", "join-link")).link
    /** Made if there is none. [replace] makes another, and the one people have stops working. */
    suspend fun makeJoinLink(replace: Boolean): String? =
        send(TeamLinkAnswer.serializer(), listOf("account", "join-link"), HttpMethod.POST) { if (replace) put("replace", true) }.link
    suspend fun endJoinLink() = write(listOf("account", "join-link"), HttpMethod.DELETE)
    /** Who asks to join, for an Admin or Owner to answer. */
    suspend fun joinRequests(): List<TeamJoinRequest> = send(ListSerializer(TeamJoinRequest.serializer()), listOf("account", "join-requests"))
    /** Lets somebody in with [role]; with none, declines. */
    suspend fun answerJoin(id: String, role: AccountRole?) =
        if (role == null) write(listOf("account", "join-requests", id, "decline"), HttpMethod.POST)
        else write(listOf("account", "join-requests", id, "approve"), HttpMethod.POST) { put("role", role.name) }

    /** The newest [limit] of what the members shared of [kind]. */
    suspend fun shared(kind: WorkKind, limit: Int): List<WorkRef> {
        val team = WorkScope.TEAM.query
        val rows = ListSerializer(JsonObject.serializer())
        val read = when (kind) {
            WorkKind.PROJECT -> send(rows, listOf("projects"), query = team)
            WorkKind.SESSION -> send(rows, listOf("sessions"), query = listOf("view" to "all", "limit" to "$limit") + team)
            else -> Wire.json.decodeFromJsonElement(rows, send(JsonObject.serializer(), listOf("tasks", "page"),
                query = listOf("limit" to "$limit", "counts" to "none") + team).getValue("items"))
        }
        return read.take(limit).mapNotNull { row -> WorkStanding.of(row)?.let { WorkRef(kind, row.text("id") ?: return@mapNotNull null, row.text("title").orEmpty(), it) } }
    }

    /** The tasks members ask to take out of the team, for an Admin or Owner to answer. */
    suspend fun moveRequests(): List<MoveRequest> = send(ListSerializer(MoveRequest.serializer()), listOf("account", "move-requests"))
    suspend fun answerMove(id: String, approve: Boolean) =
        write(listOf("account", "move-requests", id, if (approve) "approve" else "decline"), HttpMethod.POST)

    private fun request(path: List<String>, method: HttpMethod, body: JsonObject?, account: RequestAccount = RequestAccount.Acting,
        query: List<Pair<String, String>> = emptyList()) = ApiRequest(path, method, query = query, body = body?.toString()?.encodeToByteArray(), account = account)
    private suspend fun <T> send(serializer: DeserializationStrategy<T>, path: List<String>, method: HttpMethod = HttpMethod.GET,
        account: RequestAccount = RequestAccount.Acting, query: List<Pair<String, String>> = emptyList(), body: (JsonObjectBuilder.() -> Unit)? = null): T =
        Wire.decode(api.request(handle, request(path, method, body?.let { buildJsonObject(it) }, account, query)).body, serializer)
    private suspend fun write(path: List<String>, method: HttpMethod, body: (JsonObjectBuilder.() -> Unit)? = null) {
        api.request(handle, request(path, method, body?.let { buildJsonObject(it) }))
    }
}
