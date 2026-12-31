package io.orbitd.android.core.teams

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.net.RequestAccount
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

/** A person's accounts, and the team [handle] is in (docs/team-design.md; OrbitKit APIClient "accounts"). */
class AccountsApi(private val api: OrbitApi, private val handle: SessionHandle) {
    // About the person rather than the account they are in, so answered even after they have left it.
    suspend fun accounts(): List<AccountSummary> =
        send(ListSerializer(AccountSummary.serializer()), listOf("accounts"), account = RequestAccount.Person)
    suspend fun create(name: String): AccountSummary =
        send(AccountSummary.serializer(), listOf("accounts"), HttpMethod.POST, RequestAccount.Person) { put("name", name) }
    suspend fun acceptInvite(token: String): AccountSummary =
        send(AccountSummary.serializer(), listOf("accounts", "invites", "accept"), HttpMethod.POST, RequestAccount.Person) { put("token", token) }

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

    /** The tasks members ask to take out of the team, for an Admin or Owner to answer. */
    suspend fun moveRequests(): List<MoveRequest> = send(ListSerializer(MoveRequest.serializer()), listOf("account", "move-requests"))
    suspend fun answerMove(id: String, approve: Boolean) =
        write(listOf("account", "move-requests", id, if (approve) "approve" else "decline"), HttpMethod.POST)

    private fun request(path: List<String>, method: HttpMethod, body: JsonObject?, account: RequestAccount = RequestAccount.Acting) =
        ApiRequest(path, method, body = body?.toString()?.encodeToByteArray(), account = account)
    private suspend fun <T> send(serializer: DeserializationStrategy<T>, path: List<String>, method: HttpMethod = HttpMethod.GET,
        account: RequestAccount = RequestAccount.Acting, body: (JsonObjectBuilder.() -> Unit)? = null): T =
        Wire.decode(api.request(handle, request(path, method, body?.let { buildJsonObject(it) }, account)).body, serializer)
    private suspend fun write(path: List<String>, method: HttpMethod, body: (JsonObjectBuilder.() -> Unit)? = null) {
        api.request(handle, request(path, method, body?.let { buildJsonObject(it) }))
    }
}
