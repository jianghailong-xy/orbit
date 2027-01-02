package io.orbitd.android.push

import io.orbitd.android.core.net.RequestAccount
import io.orbitd.android.core.protocol.SessionFacts
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.protocol.ProtocolException
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

enum class PushCheck { ACTIVE, STALE, MISSING, FORBIDDEN, UNKNOWN }

/** One pending approval waiting on this member, as `GET /account/approvals` lists it. */
data class WaitingApprovalRef(val id: String, val sessionId: String?, val pending: Boolean)

/** Push supplies identities only. Every decision here is read with the current authenticated handle, in the account the push names
 * ([account]): a person hears of every account they are in, whichever one the app shows. */
class PushAuthority(private val api: OrbitApi, private val handle: SessionHandle, private val account: RequestAccount = RequestAccount.Acting) {
    private fun of(payload: PushPayload) = payload.accountId?.let { PushAuthority(api, handle, RequestAccount.Named(it)) } ?: this

    /** Whether [payload] is of the account the app shows, which is the one [needsYou] is read in. */
    fun shows(payload: PushPayload): Boolean =
        payload.accountId == null || ObjectId.same(payload.accountId, handle.account.accountId ?: handle.account.userId)

    /** The sessions waiting on the owner, from the Open rows the store holds (its `since=` delta reads): this class sends no
     * `GET /sessions` of its own. An invalid row throws: a broken snapshot must never look like an empty set. */
    fun needsYou(rows: List<JsonObject>): Set<String> = rows
        .mapNotNull { row ->
            val id = canonical(row.text("id"))
            val pending = row.number("pendingApprovals")
            val ownerItems = row.optionalArray("ownerItems")
            if (open(row) && ((!row.present("cancelRequestedAt") && pending > 0 && row.text("waitingKind") != "START_REQUEST") ||
                ownerItems.isNotEmpty())) id else null
        }.toSet()

    /** The approvals waiting on this reader (`GET /account/approvals`), in [account], including those asked in
     *  sessions hidden from them. An invalid row throws: a broken snapshot must never look like an empty set. */
    suspend fun waitingApprovals(): List<WaitingApprovalRef> {
        val rows = array(get(listOf("account", "approvals")))
        return rows.map { row ->
            val id = canonical(row.text("id"))
            val status = row.text("status") ?: throw ProtocolException()
            val sessionId = row.text("sessionId")?.let(::canonical)
            val yours = row.obj("decider")?.bool("you") != false
            WaitingApprovalRef(id = id, sessionId = sessionId, pending = status == "PENDING" && yours)
        }
    }

    suspend fun check(message: PushMessage): PushCheck = of(message.payload).read(message)

    private suspend fun read(message: PushMessage): PushCheck = try {
        val payload = message.payload
        when {
            message.type == PushType.SYNC -> PushCheck.UNKNOWN
            payload.isOwnerItem -> ownerItem(payload)
            payload.kind == "approval" -> approval(payload)
            payload.kind == "project-done" -> {
                val project = objectRead(listOf("projects", payload.projectId!!))
                if (!ObjectId.same(project.text("id"), payload.projectId)) throw ProtocolException()
                if (project.text("status") == "DONE") PushCheck.ACTIVE else PushCheck.STALE
            }
            // The orphan sweep's report to an owner with no coordinator: it stands while its project is still open.
            payload.kind == "project-orphan" -> {
                val project = objectRead(listOf("projects", payload.projectId!!))
                if (!ObjectId.same(project.text("id"), payload.projectId)) throw ProtocolException()
                if (project.text("status") == "OPEN") PushCheck.ACTIVE else PushCheck.STALE
            }
            payload.kind == "watch-matched" -> {
                val row = objectRead(listOf("watches", payload.watchId!!))
                if (!ObjectId.same(row.text("id"), payload.watchId) || row.text("action") == null) throw ProtocolException()
                val matched = row.text("action") == "NOTIFY_USER" && array(row["matches"]).any {
                    it.number("generation") == payload.generation
                }
                if (matched) PushCheck.ACTIVE else PushCheck.STALE
            }
            payload.kind == "confirmation-problems" -> {
                val session = sessionRead(payload.sessionId!!)
                val row = objectRead(listOf("tasks", payload.taskId!!, "owner-confirmation"))
                val exists = array(row["decisions"]).any { decision ->
                    ObjectId.same(decision.text("sessionId"), payload.sessionId) &&
                        ObjectId.same(decision.obj("review")?.obj("problems")?.text("recordId"), payload.recordId)
                }
                if (session.present("deletedAt") || session.text("lifecycleState") == "TRASH") PushCheck.MISSING
                else if (exists) PushCheck.ACTIVE else PushCheck.STALE
            }
            // An owner request stands while it is still PENDING: one ended anywhere takes its notification with it.
            payload.isOwnerRequest -> {
                val row = objectRead(listOf("owner-requests", payload.ownerRequestId!!))
                if (!ObjectId.same(row.text("id"), payload.ownerRequestId) || row.text("state") == null) throw ProtocolException()
                if (row.text("state") == "PENDING") PushCheck.ACTIVE else PushCheck.STALE
            }
            // A crossing request stands while it is still PENDING on the project it was pushed for (GET /projects/:id/handoffs lists
            // both directions): approved, declined or withdrawn anywhere, it takes its notification with it.
            payload.kind == PushPayload.CROSSING_REQUEST -> {
                val rows = array(get(listOf("projects", payload.projectId!!, "handoffs"), listOf("state" to "PENDING")))
                if (rows.any { ObjectId.same(canonical(it.text("id")), payload.handoffId) && it.text("state") == "PENDING" }) PushCheck.ACTIVE
                else PushCheck.STALE
            }
            // A coordinator's raise stands while the task's owner confirmation still waits on the run that session holds.
            payload.kind == PushPayload.CONFIRMATION_RAISED -> {
                val session = sessionRead(payload.sessionId!!)
                val row = objectRead(listOf("tasks", payload.taskId!!, "owner-confirmation"))
                if (session.present("deletedAt") || session.text("lifecycleState") == "TRASH") PushCheck.MISSING
                else if (ObjectId.same(row.obj("waiting")?.text("sessionId"), payload.sessionId)) PushCheck.ACTIVE else PushCheck.STALE
            }
            // A can't-read alert stands while its Waiting on you item is still PENDING: a check that reads again closes it.
            payload.kind == PushPayload.CONDITION && payload.ownerRequestId != null -> {
                val row = objectRead(listOf("owner-requests", payload.ownerRequestId))
                if (!ObjectId.same(row.text("id"), payload.ownerRequestId) || row.text("state") == null) throw ProtocolException()
                if (row.text("state") == "PENDING") PushCheck.ACTIVE else PushCheck.STALE
            }
            // A schedule alert that opens a run's session falls through to the session's own check below.
            payload.sessionId != null -> {
                val row = sessionRead(payload.sessionId)
                if (row.present("deletedAt")) PushCheck.MISSING
                else if (payload.kind in setOf("finished", "failed") && pushStale(row, payload.kind == "finished")) PushCheck.STALE
                else PushCheck.ACTIVE
            }
            // A schedule alert with no run's session stands while its schedule exists.
            payload.kind == PushPayload.SCHEDULE -> {
                val row = objectRead(listOf("schedules", payload.scheduleId!!)).obj("schedule") ?: throw ProtocolException()
                if (ObjectId.same(row.text("id"), payload.scheduleId)) PushCheck.ACTIVE else throw ProtocolException()
            }
            // The block stands while GET /account-health lists it; once cleared (Check again, a success) the push is stale.
            payload.kind == PushPayload.ACCOUNT_NEEDS_ACTION -> {
                val blocks = array(objectRead(listOf("account-health"))["blocks"])
                if (blocks.any { it.text("id") == payload.accountHealthId }) PushCheck.ACTIVE else PushCheck.STALE
            }
            payload.runnerId != null -> {
                val runner = array(get(listOf("runners"))).firstOrNull { ObjectId.same(it.text("id"), payload.runnerId) }
                if (runner == null) PushCheck.MISSING
                // The runner's effective region verdict (docs/claude-region-check-contract.md §6): the flip stands while it
                // reads blocked. A runner that reads no region says nothing either way.
                // Something of the owner's waits on its drain while GET /runners says so (D3); the drain's end, or the wait's, retires it.
                // Offline stands while GET /runners reads the machine offline, back online while it reads online.
                else if (payload.kind == "runner-offline" || payload.kind == "runner-online") {
                    val online = (runner["online"] as? JsonPrimitive)?.booleanOrNull
                    if (online == null) PushCheck.UNKNOWN
                    else if (online == (payload.kind == "runner-online")) PushCheck.ACTIVE else PushCheck.STALE
                } else if (payload.kind == "runner-updating") {
                    if (runner["drainWaiting"] is JsonObject) PushCheck.ACTIVE else PushCheck.STALE
                } else if (payload.kind == "claude-region-blocked") {
                    when (runner.obj("region")?.text("verdict")) { "blocked" -> PushCheck.ACTIVE; "allowed" -> PushCheck.STALE; else -> PushCheck.UNKNOWN }
                } else {
                    val engine = runner.optionalArray("engines").firstOrNull { it.text("engine") == payload.engine }
                    when (engine?.text("auth")) { "no" -> PushCheck.ACTIVE; "yes" -> PushCheck.STALE; else -> PushCheck.UNKNOWN }
                }
            }
            payload.wikiSpaceId != null -> {
                val space = objectRead(listOf("wiki", "spaces", payload.wikiSpaceId))
                if (!ObjectId.same(space.text("id"), payload.wikiSpaceId)) throw ProtocolException()
                PushCheck.ACTIVE
            }
            payload.kind == "agent-message" -> {
                val user = objectRead(listOf("users", "me"))
                if (!ObjectId.same(user.text("id"), handle.account.userId)) throw ProtocolException()
                if (user.obj("preferences")?.get("notifyAgentMessage") == JsonPrimitive(false)) PushCheck.STALE else PushCheck.ACTIVE
            }
            else -> PushCheck.UNKNOWN
        }
    } catch (cancel: CancellationException) {
        throw cancel
    } catch (error: ApiError) {
        when (error.status) { 403 -> PushCheck.FORBIDDEN; 404, 410 -> PushCheck.MISSING; else -> PushCheck.UNKNOWN }
    } catch (_: Exception) {
        PushCheck.UNKNOWN
    }

    private suspend fun approval(payload: PushPayload): PushCheck {
        val sessionId = payload.sessionId
        if (sessionId == null) {
            val approvalId = payload.approvalId ?: return PushCheck.UNKNOWN
            val waiting = waitingApprovals()
            return if (waiting.any { it.pending && ObjectId.same(it.id, approvalId) }) PushCheck.ACTIVE else PushCheck.STALE
        }
        val row = try {
            sessionRead(sessionId)
        } catch (error: ApiError) {
            if (error.status != 403 && error.status != 404) throw error
            return hiddenSessionApproval(sessionId, if (error.status == 403) PushCheck.FORBIDDEN else PushCheck.MISSING)
        }
        if (!open(row) || row.present("cancelRequestedAt")) return PushCheck.STALE
        // This endpoint removes abandoned turn prompts and settled background-job prompts itself.
        val pending = array(get(listOf("sessions", sessionId, "approvals"), listOf("status" to "PENDING")))
        if (pending.any { it.text("status") == null }) throw ProtocolException()
        return if (pending.any { it.text("status") == "PENDING" && it.obj("decider")?.bool("you") != false }) PushCheck.ACTIVE else PushCheck.STALE
    }

    /** A session read answered 403/404: in a team the session may have been hidden while an approval in it still waits
     *  on this member. Confirm against `GET /account/approvals` before removing the alert; a matching 403/404 on that
     *  endpoint keeps the original denial, and a transient failure stays [PushCheck.UNKNOWN] so offline never drops it. */
    private suspend fun hiddenSessionApproval(sessionId: String, denied: PushCheck): PushCheck = try {
        val waiting = waitingApprovals()
        if (waiting.any { it.pending && ObjectId.same(it.sessionId, sessionId) }) PushCheck.ACTIVE else denied
    } catch (cancel: CancellationException) {
        throw cancel
    } catch (error: ApiError) {
        if (error.status == 403 || error.status == 404) denied else PushCheck.UNKNOWN
    } catch (_: Exception) {
        PushCheck.UNKNOWN
    }

    private suspend fun ownerItem(payload: PushPayload): PushCheck {
        val project = objectRead(listOf("projects", payload.projectId!!))
        if (payload.sessionId != null) {
            if (!ObjectId.same(project.text("coordinatorSessionId"), payload.sessionId)) return PushCheck.STALE
            if (!open(sessionRead(payload.sessionId))) return PushCheck.STALE
        }
        val rows = objectRead(listOf("projects", payload.projectId, "open-items"))
        val needsYou = array(rows["needsYou"]).onEach {
            canonical(it.text("itemId"))
            if (it.text("assignee") == null) throw ProtocolException()
        }
        val item = needsYou.firstOrNull { ObjectId.same(it.text("itemId"), payload.openItemId) }
            ?: return PushCheck.STALE
        // needsYou is the server's owed/assignee derivation. Do not reconstruct it from push text.
        return if (item.text("assignee") == "OWNER") PushCheck.ACTIVE else PushCheck.STALE
    }

    private suspend fun get(path: List<String>, query: List<Pair<String, String>> = emptyList()): JsonElement =
        Wire.decode(api.request(handle, ApiRequest(path, query = query, account = account)).requireSuccess().body, JsonElement.serializer())
    private suspend fun objectRead(path: List<String>): JsonObject = get(path) as? JsonObject ?: throw ProtocolException()
    private suspend fun sessionRead(id: String): JsonObject = objectRead(listOf("sessions", id)).also {
        if (!ObjectId.same(it.text("id"), id) || it.text("status") == null) throw ProtocolException()
    }

    private fun canonical(value: String?): String = value?.let(ObjectId::canonical) ?: throw ProtocolException()
    private fun array(value: JsonElement?): List<JsonObject> = (value as? JsonArray ?: throw ProtocolException())
        .map { it as? JsonObject ?: throw ProtocolException() }
    private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.bool(key: String): Boolean? = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
    private fun JsonObject.obj(key: String): JsonObject? = get(key) as? JsonObject
    private fun JsonObject.number(key: String): Int {
        val value = get(key) ?: throw ProtocolException()
        return (value as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it >= 0 } ?: throw ProtocolException()
    }
    private fun JsonObject.optionalArray(key: String): List<JsonObject> = if (get(key) == null || get(key) == JsonNull) emptyList() else array(get(key))
    private fun JsonObject.present(key: String): Boolean = get(key) != null && get(key) != JsonNull
    private fun open(row: JsonObject): Boolean {
        canonical(row.text("id"))
        val lifecycle = row.text("lifecycleState") ?: throw ProtocolException()
        if (lifecycle !in setOf("OPEN", "COMPLETED", "TRASH")) throw ProtocolException()
        return lifecycle == "OPEN" && listOf("completedAt", "archivedAt", "deletedAt").none { row.present(it) }
    }
}

/**
 * Whether a finished or failed push no longer stands for its session's row. With the session facts: Finished stands for a released
 * session whose work finished, Failed for a release after a failed turn that nobody asked for, and an end somebody asked for stands
 * for neither (D2). Without them (an older server) the exact SUCCEEDED / FAILED status decides, as before. An armed retry retires both.
 */
internal fun pushStale(row: JsonObject, finished: Boolean): Boolean {
    fun has(key: String) = row[key] != null && row[key] != JsonNull
    if (has("retryAt")) return true
    if (SessionFacts.present(row)) return !(if (finished) SessionFacts.released(row) == true && SessionFacts.finished(row) else SessionFacts.failed(row)) ||
        (!finished && has("completedAt"))
    return (row["status"] as? JsonPrimitive)?.takeIf { it.isString }?.content != (if (finished) "SUCCEEDED" else "FAILED") || (!finished && has("completedAt"))
}
