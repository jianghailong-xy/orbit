package io.orbitd.android.projects

import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.ProtocolException
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.taskprojects.FeatureWriteRefused
import io.orbitd.android.taskprojects.FeatureWrites
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

/** The project reads and writes OrbitKit's APIClient makes (`ProjectsModel`), over A03's handle.
 * Each section is its own read, so one that fails keeps what it last showed. */
class ProjectApi(private val auth: AuthSession, private val handle: SessionHandle, private val writable: () -> Boolean = { true }) {
    private val writes = FeatureWrites(auth, handle, writable)

    private suspend fun read(path: List<String>, query: List<Pair<String, String>> = emptyList()): JsonElement =
        Wire.decode(auth.request(handle, ApiRequest(path, query = query)).body, JsonElement.serializer())
    private suspend fun readObject(path: List<String>, query: List<Pair<String, String>> = emptyList()) = read(path, query) as JsonObject

    suspend fun index(): List<JsonObject> = (read(listOf("projects")) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    suspend fun document(id: String) = readObject(listOf("projects", id))
    suspend fun panorama(id: String) = readObject(listOf("projects", id, "panorama"))
    suspend fun integration(id: String) = readObject(listOf("projects", id, "integration"))
    /** The project's sealed landing policy (or legacy v1 compat view; `GET /projects/:id/landing-policy`). */
    suspend fun landingPolicy(id: String): ProjectLandingPolicy =
        Wire.decode(auth.request(handle, ApiRequest(listOf("projects", id, "landing-policy"))).body, ProjectLandingPolicy.serializer())
    /** Owner-interactive landing policy update (`PATCH /projects/:id/landing-policy`). */
    suspend fun updateLandingPolicy(id: String, body: UpdateProjectLandingPolicyBody, revision: String = ""): ProjectLandingPolicy {
        val json = send("landing-policy:$revision", listOf("projects", id, "landing-policy"), HttpMethod.PATCH, body.toJson()) as? JsonObject
            ?: throw ProtocolException()
        return Wire.json.decodeFromJsonElement(ProjectLandingPolicy.serializer(), json)
    }
    /** Observe landing candidates for a project (`GET /projects/:id/landings`). */
    suspend fun landings(id: String, candidateId: String? = null, state: String? = null): ProjectLandingsResponse {
        val query = listOfNotNull(candidateId?.let { "candidateId" to it }, state?.let { "state" to it })
        return Wire.decode(auth.request(handle, ApiRequest(listOf("projects", id, "landings"), query = query)).body, ProjectLandingsResponse.serializer())
    }
    /** Owner interactive approval of an `AWAITING_OWNER` landing candidate with strict CAS (`POST /projects/:id/landings/:candidateId/approve`). */
    suspend fun approveLandingCandidate(id: String, candidateId: String, candidateTreeSha: String, policyRevision: Int): ProjectLandingCandidate? {
        val json = send(
            "candidate:approve:$candidateId:$candidateTreeSha:$policyRevision",
            listOf("projects", id, "landings", candidateId, "approve"),
            body = buildJsonObject {
                put("candidateTreeSha", candidateTreeSha)
                put("policyRevision", policyRevision)
            },
        ) as? JsonObject
        return ProjectLandingCandidate.decode(json)
    }
    /** Owner interactive decline of an `AWAITING_OWNER` landing candidate (`POST /projects/:id/landings/:candidateId/decline`). */
    suspend fun declineLandingCandidate(id: String, candidateId: String, reason: String? = null): ProjectLandingCandidate? {
        val json = send(
            "candidate:decline:$candidateId",
            listOf("projects", id, "landings", candidateId, "decline"),
            body = buildJsonObject { reason?.trim()?.takeIf { it.isNotEmpty() }?.let { put("reason", it) } },
        ) as? JsonObject
        return ProjectLandingCandidate.decode(json)
    }
    /** Owner interactive cancel of a non-terminal landing candidate (`POST /projects/:id/landings/:candidateId/cancel`). */
    suspend fun cancelLandingCandidate(id: String, candidateId: String, reason: String? = null): ProjectLandingCandidate? {
        val json = send(
            "candidate:cancel:$candidateId",
            listOf("projects", id, "landings", candidateId, "cancel"),
            body = buildJsonObject { reason?.trim()?.takeIf { it.isNotEmpty() }?.let { put("reason", it) } },
        ) as? JsonObject
        return ProjectLandingCandidate.decode(json)
    }
    suspend fun openItems(id: String) = readObject(listOf("projects", id, "open-items"))
    suspend fun coordinator(id: String) = readObject(listOf("projects", id, "coordinator", "status"))
    suspend fun graph(id: String) = readObject(listOf("projects", id, "dependency-graph"))
    suspend fun ready(id: String) = readObject(listOf("projects", id, "panorama", "ready"), listOf("limit" to "5"))
    suspend fun doneCheck(id: String) = readObject(listOf("projects", id, "done-check"))
    suspend fun confirmation(id: String) = readObject(listOf("projects", id, "acceptance", "confirmation"))
    suspend fun share(id: String) = readObject(listOf("projects", id, "share"))
    /** Every crossing this project is an end of, in either direction (`GET /projects/:id/handoffs`). */
    suspend fun crossings(id: String) = ProjectCrossings.rows(read(listOf("projects", id, "handoffs"))) ?: throw ProtocolException()
    suspend fun tasks(id: String, cursor: String? = null, limit: Int = 200) = readObject(listOf("projects", id, "tasks", "page"),
        listOfNotNull("limit" to "$limit", cursor?.let { "cursor" to it }))
    /** The window a page already showed, read again from the top (`refreshedTaskWindow`). */
    suspend fun taskWindow(id: String, count: Int): Pair<List<JsonObject>, String?> {
        val items = mutableListOf<JsonObject>()
        var cursor: String? = null
        do {
            val page = tasks(id, cursor, minOf(200, count - items.size))
            items += page.objects("items")
            val next = page.text("nextCursor")
            if (next != null && next == cursor) break
            cursor = next
        } while (items.size < count && cursor != null)
        return items to cursor
    }

    private suspend fun send(key: String, path: List<String>, method: HttpMethod = HttpMethod.POST, body: JsonObject? = null, resends: Int = 0): JsonElement? {
        // A new trigger must not turn an uncertain Run press into a second request on the same row (as `TaskApi.write`).
        val identity = body?.let { JsonObject(it.filterKeys { field -> field != "triggerId" }) }
        return writes.execute("project:$key:$method:${path.joinToString("/")}:$identity", ApiRequest(path, method, body = body?.toString()?.encodeToByteArray()), resends)
    }

    /** The owner's done door: the seal read, the gaps accepted, the DONE_REQUEST answered or null. */
    suspend fun done(id: String, body: JsonObject) = send("done:${body.text("criteriaDigest")}:${body.text("requestId")}", listOf("projects", id, "done"), body = body) as? JsonObject
    /** "Not yet…" on the coordinator's request: the request ends, and the owner's note goes to the coordinator with the card's facts. */
    suspend fun declineDone(id: String, itemId: String, note: String, sendAsWritten: Boolean = false) = send("decline:$itemId", listOf("projects", id, "done-requests", itemId, "decline"),
        body = buildJsonObject { put("note", note); if (sendAsWritten) put("sendAsWritten", true) })
    suspend fun setStatus(id: String, status: String, revision: String) = send(revision, listOf("projects", id), HttpMethod.PATCH, buildJsonObject { put("status", status) })
    suspend fun authorize(id: String, body: JsonObject) = send(body.text("expectedConfigRevision").orEmpty(), listOf("projects", id), HttpMethod.PATCH, body)
    /** How one criterion is met: the whole set restated (`DoneFollowUps.modeBody`); the server may hold it for a decision and
     * answers `acceptanceCriteriaHold.notice` then. */
    suspend fun setCriteria(id: String, body: JsonObject) = send("criteria:$body", listOf("projects", id), HttpMethod.PATCH, body) as? JsonObject
    /** Move to a follow-up… — the owner's alone: the criterion and its open serving tasks go to a chosen or a new project. */
    suspend fun moveCriterion(id: String, criterionKey: String, body: JsonObject) =
        send("move:$criterionKey", listOf("projects", id, "criteria", criterionKey, "move"), body = body) as? JsonObject
    /** The owner's three doors on a criterion met by confirmation. */
    suspend fun confirmCriterion(id: String, criterionId: String, body: JsonObject) =
        send("confirm:$criterionId", listOf("projects", id, "criteria", criterionId, "confirmations"), body = body)
    suspend fun withdrawConfirmation(id: String, criterionId: String) =
        send("withdraw:$criterionId", listOf("projects", id, "criteria", criterionId, "confirmations", "withdraw"))
    suspend fun startCheck(id: String, criterionId: String) =
        send("check:$criterionId", listOf("projects", id, "criteria", criterionId, "checks"), body = buildJsonObject {})
    /** The Confirm sheet's one screenshot, uploaded on its own (`POST /attachments`): its id travels with Confirm. */
    suspend fun uploadImage(name: String, mime: String, bytes: ByteArray): String {
        if (!writable()) throw FeatureWriteRefused()
        val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", name, bytes.toRequestBody(mime.toMediaType())).build()
        val encoded = Buffer().apply { multipart.writeTo(this) }.readByteArray()
        val answer = auth.request(handle, ApiRequest(listOf("attachments"), HttpMethod.POST, body = encoded, contentType = multipart.contentType().toString()))
        return (Wire.decode(answer.body, JsonElement.serializer()) as? JsonObject)?.text("id") ?: throw ProtocolException()
    }
    /** An attachment's bytes, for a confirmation's screenshot thumbnail. */
    suspend fun attachmentBytes(attachmentId: String): ByteArray = auth.request(handle, ApiRequest(listOf("attachments", attachmentId), maxResponseBytes = 25L * 1024 * 1024)).body
    suspend fun updateIntegration(id: String, body: JsonObject, revision: String) = send(revision, listOf("projects", id, "integration"), HttpMethod.PATCH, body)
    /** The owner's Revert on one of the coordinator's recorded landing-check changes (§12.15 P-R1): the old value goes back as the
     * owner's own, so the coordinator needs a card for that field from then on. */
    suspend fun revertSettingChange(id: String, changeId: String) =
        send("revert:$changeId", listOf("projects", id, "setting-changes", changeId, "revert")) as? JsonObject
    suspend fun pause(id: String, paused: Boolean, revision: String) = send(revision, listOf("projects", id, if (paused) "pause" else "resume"))
    /** One answer to a crossing, from its row's second press: the crossing key travels with it, so an answer given on a list that
     * changed since it was read is refused rather than recorded against another crossing. A yes to a move IS the move. The answer is
     * not read here: the list the page reads again says what it left. */
    suspend fun decideCrossing(id: String, row: JsonObject, approve: Boolean) = send("crossing:${row.text("crossingKey")}",
        listOf("projects", id, "handoffs", ProjectCrossings.doorId(row), "decision"), body = ProjectCrossings.request(row, approve))
    /** The task moves a session draws on its crossing cards (`GET /sessions/:id/task-moves`): every waiting batch, then the latest answered ones. */
    suspend fun taskMoves(sessionId: String) = read(listOf("sessions", sessionId, "task-moves"))
    /** One answer to a whole batch of moves, from the crossing card's review: every move with the crossing key the card read, so
     * a batch that changed since the read is refused whole rather than answered in part (`POST /sessions/:id/task-moves/decision`). */
    suspend fun decideMoveBatch(sessionId: String, batch: CrossingBatch, approve: Boolean) =
        send("moves:${batch.pending.joinToString(",") { it.text("crossingKey").orEmpty() }}", listOf("sessions", sessionId, "task-moves", "decision"),
            body = CrossingCards.moveRequest(batch, approve))
    /** The owner's Retry on a landing job the integration read says can be retried: its silent generation ends and the next one is
     * queued. Answers the integration view read again. */
    suspend fun retryJob(id: String, jobId: String) = send("retry:$jobId", listOf("projects", id, "integration", "jobs", jobId, "retry")) as? JsonObject
    suspend fun skipLandingCheck(id: String, taskId: String) =
        send("skip-check:$taskId", listOf("projects", id, "tasks", taskId, "integration", "skip-merge-check"),
            body = buildJsonObject { put("reason", ProjectPage.landingSkipCheckReason) })
    /** J-T8's owner stop of a task's in-flight landing (the landing page's Stop landing), before the push boundary only. */
    suspend fun stopTaskIntegration(id: String, taskId: String) =
        send("stop:$taskId", listOf("projects", id, "tasks", taskId, "integration", "stop"))
    /** J-T10's owner abandon of one running job whose runner stopped reporting: it ends, and nothing is queued again. */
    suspend fun abandonJob(id: String, jobId: String) =
        send("abandon:$jobId", listOf("projects", id, "integration", "jobs", jobId, "abandon"))
    /** Revision 16's owner re-check of a timed-out merge check on the same candidate; the page's Re-run the check. The owner
     *  route takes a reason (`RetryIntegrationDto.reason`), so one travels with the press. */
    suspend fun recheckPromotion(id: String, promotionId: String, reason: String) =
        send("promotion:recheck:$promotionId", listOf("projects", id, "promotions", promotionId, "integration", "retry"),
            body = buildJsonObject { put("reason", reason) })
    suspend fun start(id: String, body: JsonObject) = send(body.text("criteriaDigest").orEmpty(), listOf("projects", id, "start"), body = body)
    /** The candidate this project is asking its owner to merge into main, or null while it asks nothing — which the server answers
     * with no body. Its latest candidate, whatever state it is in. */
    suspend fun currentPromotion(id: String): JsonObject? {
        val body = auth.request(handle, ApiRequest(listOf("projects", id, "promotions", "current"))).body
        return if (body.isEmpty()) null else Wire.decode(body, JsonElement.serializer()) as? JsonObject
    }
    /** The merges this project has already made, newest first: the records a merge leaves. */
    suspend fun mergedPromotions(id: String) = (read(listOf("projects", id, "promotions", "merged")) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    /** M-T4: merge it. The candidate's own source SHA travels with the press, so a card drawn before a newer candidate superseded it
     * is refused rather than merging whatever is on the branch now. Each door answers the candidate's new state. */
    suspend fun confirmPromotion(id: String, promotionId: String, sourceSha: String) = send("promotion:confirm:$promotionId",
        listOf("projects", id, "promotions", promotionId, "confirm"), body = buildJsonObject { put("sourceSha", sourceSha) }) as? JsonObject
    /** M-T5: not now. The branch stays where it is, and the next landing offers it again. */
    suspend fun declinePromotion(id: String, promotionId: String) = send("promotion:decline:$promotionId",
        listOf("projects", id, "promotions", promotionId, "decline")) as? JsonObject
    /** M-T10: call a confirmed merge back, while its job has not reached the push. */
    suspend fun cancelPromotion(id: String, promotionId: String) = send("promotion:cancel:$promotionId",
        listOf("projects", id, "promotions", promotionId, "cancel")) as? JsonObject
    suspend fun delete(id: String) = send("delete", listOf("projects", id), HttpMethod.DELETE)
    suspend fun resumeFuse(id: String, episode: String) = send(episode, listOf("projects", id, "fuse", episode, "resume"))
    suspend fun resolveBlocker(id: String, blocker: String, reason: String) = send(blocker, listOf("projects", id, "blockers", blocker, "resolve"),
        body = buildJsonObject { put("reason", reason) })
    /** One press, one name: the same `triggerId` rides every resend. */
    suspend fun run(taskId: String, triggerId: String, revision: String) = send(revision, listOf("tasks", taskId, "execute"),
        body = buildJsonObject { put("triggerId", triggerId) }, resends = 3)
    suspend fun resumeList(listId: String) = send("resume", listOf("task-lists", listId), HttpMethod.PATCH,
        buildJsonObject { put("paused", false); put("note", ProjectPage.resumeListNote) })
    /** Resolve-or-create: the same conversation every time, so it is asked directly. */
    suspend fun openCoordinator(id: String): JsonObject {
        if (!writable()) throw FeatureWriteRefused()
        return Wire.decode(auth.request(handle, ApiRequest(listOf("projects", id, "coordinator"), HttpMethod.POST)).body, JsonObject.serializer())
    }
    /** A [workspaceId] opens the new coordinator there (Change workspace…), and the project is coordinated from there
     * afterwards; none opens it where the last one ran. */
    suspend fun replaceCoordinator(id: String, revision: String, workspaceId: String? = null) = send(revision, listOf("projects", id, "coordinator", "replace"),
        body = workspaceId?.let { buildJsonObject { put("workspaceId", it) } }) as? JsonObject
    /** The owner's workspaces and runners, for Change workspace…'s list. */
    suspend fun workspaces(): List<JsonObject> = (read(listOf("workspaces")) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    suspend fun runners(): List<JsonObject> = (read(listOf("runners")) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
}

/** What `GET /projects/:id/integration` says about the project's main branch (`ProjectIntegrationView`, contract L6): the
 * repository, the branches it can be chosen from, this account's last choice for that repository, and when this project's own
 * was chosen. A server that predates them sends none of the four, and that reads as none. */
object ProjectMainBranch {
    /** The branches the runner last reported for the coordination workspace's checkout, without Orbit's own session branches — the
     * Merge menu's list. */
    data class Branches(val names: List<String>, val workspaceName: String, val reportedAt: String?)
    /** This account's last choice of main branch for the repository, both short. */
    data class LastChoice(val branch: String, val repository: String, val chosenAt: String?)

    /** The repository, short ("acme/payments-api"); null for a project with none, which has no main branch to choose. */
    fun repository(view: JsonObject?): String? = view?.text("repository")?.takeIf { it.isNotEmpty() }
    fun branches(view: JsonObject?): Branches? {
        val read = view?.obj("branches") ?: return null
        return Branches(read.strings("names"), read.text("workspaceName") ?: return null, read.text("reportedAt"))
    }
    fun lastChoice(view: JsonObject?): LastChoice? {
        val read = view?.obj("lastMainBranch") ?: return null
        val branch = read.text("branch")?.takeIf { it.isNotEmpty() } ?: return null
        return LastChoice(branch, read.text("repository").orEmpty(), read.text("chosenAt"))
    }
    /** When the owner chose this project's own main branch; null while it is still the default or one carried over. */
    fun chosenAt(view: JsonObject?): String? = view?.text("upstreamChosenAt")
    /** The main branch the project stands on, by name — before it is bound to its repository, the one binding gives it: the owner's
     * last choice there, else main — and null for a project with no repository (web's `storedUpstream`). */
    fun stored(view: JsonObject?): String? =
        if (repository(view) == null) null else RunSettings.mainBranchName(view?.text("upstreamRef") ?: lastChoice(view)?.branch)
}

/** A project that has started with no line (§12.15 P-M2, §12.16, ruling D2): no task has delivered a commit, so nothing has a line to
 * land on. The page draws no landing card, no Landings row, no landing segment on its task rows and no landing lanes — and nothing
 * in their place. Read off the server's integration view alone ([view] its line, null while undecided); nothing here asks whether
 * the project has code. Until the line starts at the first committing DONE, then everything is drawn as before. */
object ProjectLine {
    fun none(view: JsonObject?, started: Boolean?): Boolean = started == true && view != null && view.text("line") == null
}

/** A project's landing check as revision 42 reads it (§12.15 P-C1, §12.16): which of the three values it holds — the merge check
 * (null), a command, or none at all (`NONE`) — and who wrote it last, and when. A server that predates `landingCheck` sends none,
 * and the value is read from `landingCheckCommand` and its absent reason with nobody named. Nothing here infers whether the
 * project has code. */
object ProjectLandingCheck {
    enum class Mode { MERGE_CHECK, COMMAND, NONE }
    /** [setBy] is OWNER, CARD, START or COORDINATOR, null when nobody is named; [setAt] null when the time is not recorded. */
    data class Read(val mode: Mode, val command: String?, val setBy: String?, val setAt: String?)

    fun of(view: JsonObject?): Read? {
        view ?: return null
        val check = view.obj("landingCheck")
        if (check != null) {
            val command = check.text("command")
            val mode = when (command) { null -> Mode.MERGE_CHECK; "NONE" -> Mode.NONE; else -> Mode.COMMAND }
            return Read(mode, command?.takeIf { mode == Mode.COMMAND },
                check.text("setBy")?.takeIf { it in setOf("OWNER", "CARD", "START", "COORDINATOR") }, check.text("setAt"))
        }
        val command = view.text("landingCheckCommand")
        val mode = when { command != null -> Mode.COMMAND; view.text("landingCheckCommandAbsentReason") == "NONE" -> Mode.NONE; else -> Mode.MERGE_CHECK }
        return Read(mode, command, null, null)
    }
}

/** The coordinator's landing-check changes as `GET /projects/:id` lists them, newest first (`settingChanges`, §12.15 P-R1): the
 * project's landing check, or one task's exemption, from what to what, why, who and when, and whether the owner may still put it
 * back. Null from a server that predates the list; every slot of a row but its id, field and time optional. */
object ProjectSettingChanges {
    sealed interface Value {
        data class LandingCheck(val command: String?, val timeoutSeconds: Int?, val none: Boolean) : Value
        data class Exempt(val exempt: Boolean, val reason: String?) : Value
    }
    data class Change(val id: String, val taskId: String?, val field: String, val origin: String, val old: Value?, val new: Value?,
        val reason: String?, val revertsChangeId: String?, val revertedAt: String?, val revertible: Boolean, val createdAt: String)

    fun of(doc: JsonObject?): List<Change>? {
        val rows = doc?.get("settingChanges") as? JsonArray ?: return null
        return rows.filterIsInstance<JsonObject>().mapNotNull { row ->
            val field = row.text("field")?.takeIf { it == "LANDING_CHECK" || it == "TASK_LANDING_CHECK_EXEMPT" } ?: return@mapNotNull null
            Change(row.text("id") ?: return@mapNotNull null, row.text("taskId"), field,
                // The first rows were the coordinator's alone, and carried no origin.
                row.text("origin") ?: "COORDINATOR", value(field, row.obj("oldValue")), value(field, row.obj("newValue")),
                row.text("reason"), row.text("revertsChangeId"), row.text("revertedAt"), row.flag("revertible"),
                row.text("createdAt") ?: return@mapNotNull null)
        }
    }

    private fun value(field: String, read: JsonObject?): Value? = read?.let {
        if (field == "LANDING_CHECK") Value.LandingCheck(it.text("command"), it.number("timeoutSeconds"), it.flag("none"))
        else Value.Exempt(it.flag("exempt"), it.text("reason"))
    }

    /** The rows the list draws: an owner's revert is said on the row it put back ("Reverted by you", board ⑤ d), not as a row of its own. */
    fun listed(changes: List<Change>): List<Change> = changes.filter { it.revertsChangeId == null }

    /** Who exempted [taskId] and when: the newest record of its exemption that set it and was not reverted, as web's
     *  `TaskLandingExempt` finds it. */
    fun latestExemption(changes: List<Change>?, taskId: String): Change? =
        changes?.firstOrNull { it.field == "TASK_LANDING_CHECK_EXEMPT" && it.taskId != null && io.orbitd.android.navigation.ObjectId.same(it.taskId, taskId) &&
            (it.new as? Value.Exempt)?.exempt == true && it.revertedAt == null }
}

/** One task's exemption from its project's landing check, as the task read gives it (§12.15 P-C2): absent on a server that predates
 * it, which reads as not exempt. [bySessionId] is the coordinator session that wrote it, null when the owner did. */
data class TaskLandingExemption(val reason: String?, val bySessionId: String?) {
    companion object {
        fun of(task: JsonObject?): TaskLandingExemption? = task?.takeIf { it.flag("landingCheckExempt") }?.let {
            TaskLandingExemption(it.text("landingCheckExemptReason"), it.text("landingCheckExemptBySessionId"))
        }
    }
}

/** `APIClient.failureReason`: the server's own sentence when it wrote one (`ComposerLogic.serverMessage`). */
fun failureReason(error: Throwable): String = when (error) {
    is ApiError -> when {
        error.status == 401 -> "you're signed out"
        error.messages.isNotEmpty() -> error.messages.joinToString("\n")
        else -> (error.body as? JsonObject)?.text("error")?.takeIf { it.isNotEmpty() } ?: "the server returned ${error.status}"
    }
    // Android's own fences (FeatureWrites) and other refusals made on this device say so in their own words.
    is IllegalStateException -> error.message?.takeIf { it.isNotBlank() }?.trimEnd('.') ?: "the connection dropped"
    else -> "the connection dropped"
}
