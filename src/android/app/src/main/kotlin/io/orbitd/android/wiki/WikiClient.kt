package io.orbitd.android.wiki

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.projects.failureReason
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.*

/** OrbitKit `APIClient`'s Wiki door (`/api/wiki`, the owner's JWT, never a session header), on A03's handle. */
internal class WikiClient(private val api: OrbitApi, private val handle: SessionHandle) {
    private suspend fun raw(path: List<String>, query: List<Pair<String, String>> = emptyList(),
        method: HttpMethod = HttpMethod.GET, body: JsonElement? = null): ByteArray =
        api.request(handle, ApiRequest(path, method, query, body?.toString()?.encodeToByteArray())).body
    private suspend fun json(path: List<String>, query: List<Pair<String, String>> = emptyList(),
        method: HttpMethod = HttpMethod.GET, body: JsonElement? = null): JsonElement =
        raw(path, query, method, body).let { if (it.isEmpty()) JsonNull else Wire.decode(it, JsonElement.serializer()) }
    private suspend fun <T> get(path: List<String>, serializer: KSerializer<T>, query: List<Pair<String, String>> = emptyList()): T =
        Wire.decode(raw(path, query), serializer)
    private fun spacePath(id: String, vararg rest: String) = listOf("wiki", "spaces", id) + rest

    suspend fun spaces(): List<WikiSpace> = get(listOf("wiki", "spaces"), ListSerializer(WikiSpace.serializer()))
    suspend fun space(id: String): WikiSpace = get(spacePath(id), WikiSpace.serializer(), listOf("include" to "usage"))
    /** A space's entries of every status, newest recorded first — of one kind when [kind] is given. The server answers
     * 200 at most. */
    suspend fun entries(spaceId: String, kind: String? = null, limit: Int = 200): List<WikiEntry> =
        get(spacePath(spaceId, "entries"), ListSerializer(WikiEntry.serializer()),
            listOfNotNull(kind?.let { "kind" to it }, "limit" to limit.toString()))
    suspend fun timeline(spaceId: String): WikiTimeline = get(spacePath(spaceId, "timeline"), WikiTimeline.serializer())
    suspend fun health(spaceId: String): WikiSpaceHealth = WikiSpaceHealth.decode(json(spacePath(spaceId, "health")))
    /** `GET /wiki/system-model`: the deployment's System model and the executor switch for this account (P9). */
    suspend fun systemModel(): WikiSystemModelStatus = WikiSystemModelStatus.read(json(listOf("wiki", "system-model")))
    /** `GET /wiki/spaces/:id/jobs`: the space's newest server runs with their newest calls (P9). */
    suspend fun jobs(spaceId: String): WikiJobsRead = WikiJobsRead.decode(json(spacePath(spaceId, "jobs")))
    /** `GET /wiki/spaces/:id/share`: the space's public link — null when it has none — with what its layers hold, as
     * `{link, counts}` (share-links §10). */
    suspend fun share(spaceId: String): JsonObject = json(spacePath(spaceId, "share")).jsonObject
    suspend fun articleDirectory(spaceId: String) = get(spacePath(spaceId, "articles"), WikiArticleDirectory.serializer())
    suspend fun article(spaceId: String, slug: String, part: Int): WikiArticle =
        get(if (part > 0) spacePath(spaceId, "articles", slug, part.toString()) else spacePath(spaceId, "articles", slug), WikiArticle.serializer())
    suspend fun articleIndex(spaceId: String) = get(spacePath(spaceId, "article-index"), WikiArticleIndex.serializer())
    suspend fun topic(spaceId: String, slug: String) = get(spacePath(spaceId, "topics", slug), WikiTopicView.serializer())
    suspend fun review(spaceId: String? = null, pageSize: Int = 100): List<WikiChangeset> {
        val items = mutableListOf<WikiChangeset>()
        val seen = HashSet<String>()
        var cursor: String? = null
        while (true) {
            val query = buildList {
                spaceId?.let { add("space" to it) }
                if (pageSize != 100) add("limit" to pageSize.toString())
                cursor?.let { add("cursor" to it) }
            }
            val page = get(listOf("wiki", "review"), ListSerializer(WikiChangeset.serializer()), query)
            var added = 0
            for (row in page) {
                if (seen.add(row.id)) {
                    items += row
                    added += 1
                }
            }
            if (page.size < pageSize || added == 0) break
            cursor = page.lastOrNull()?.id ?: break
        }
        return items
    }
    suspend fun changeset(id: String): WikiChangesetView = WikiChangesetView.decode(json(listOf("wiki", "changesets", id)))
    suspend fun entry(id: String): WikiEntryDetail =
        WikiEntryDetail.decode(json(listOf("wiki", "entries", id), listOf("include" to "sources,history,exposure")))
    suspend fun search(query: String, spaceId: String?): WikiSearchResponse = get(listOf("wiki", "search"), WikiSearchResponse.serializer(),
        listOf("q" to query, "include" to "topics,docs") + spaceId?.let { listOf("space" to it) }.orEmpty())

    /** `POST /wiki/changesets/:id/decide`: one owner answer to one pending op. */
    suspend fun decide(changesetId: String, opId: String, action: String, edited: JsonObject? = null,
        reason: String? = null, note: String? = null): JsonElement = json(listOf("wiki", "changesets", changesetId, "decide"),
        method = HttpMethod.POST, body = buildJsonObject {
            putJsonArray("decisions") { add(buildJsonObject {
                put("opId", opId); put("action", action)
                edited?.let { put("edited", it) }; reason?.let { put("reason", it) }; note?.let { put("note", it) }
            }) }
        })
    /** `POST /wiki/spaces/:id/changesets`: the owner's own write, which applies at once. */
    suspend fun submit(spaceId: String, op: JsonObject, rationale: String, idempotencyKey: String): WikiChangeResult =
        Wire.json.decodeFromJsonElement(WikiChangeResult.serializer(), json(spacePath(spaceId, "changesets"), method = HttpMethod.POST,
            body = buildJsonObject { putJsonArray("ops") { add(op) }; put("rationale", rationale); put("idempotencyKey", idempotencyKey) }))
    /** `PATCH /wiki/spaces/:id`: a key left out is left as it is. */
    suspend fun updateSpace(id: String, update: JsonObject): JsonElement = json(spacePath(id), method = HttpMethod.PATCH, body = update)
    /** Which tier the workspace's folder would be read on (docs/wiki-repo-tiers-design.md §7.3); the server's words. */
    suspend fun probeMaintenance(spaceId: String, workspaceId: String): WikiRepoProbeAnswer? = WikiRepoProbeAnswer.read(
        json(spacePath(spaceId, "maintenance", "probe"), method = HttpMethod.POST, body = buildJsonObject { put("workspaceId", workspaceId) }))
    /** Check again and run now — Use this folder with [acceptFolder]: a run at once, counted against the day. */
    suspend fun runMaintenanceNow(spaceId: String, acceptFolder: Boolean) {
        raw(spacePath(spaceId, "maintenance", "run"), method = HttpMethod.POST,
            body = buildJsonObject { if (acceptFolder) put("acceptFolder", true) })
    }
    /** `POST /wiki/spaces`, the owner's: the wiki, with maintenance on and its plan's first draft asked for in the one request.
     * Its answer is the space. */
    suspend fun createSpace(request: JsonObject): WikiSpace = Wire.json.decodeFromJsonElement(WikiSpace.serializer(),
        json(listOf("wiki", "spaces"), method = HttpMethod.POST, body = request))
    suspend fun spaceWorkspaces(id: String): WikiSpaceWorkspaces = get(spacePath(id, "workspaces"), WikiSpaceWorkspaces.serializer())
    /** Bring a workspace into the wiki, or back into it. Refused to every session. */
    suspend fun addWorkspace(spaceId: String, workspaceId: String) {
        raw(spacePath(spaceId, "workspaces"), method = HttpMethod.POST, body = buildJsonObject { put("workspaceId", workspaceId) })
    }
    /** Leave a workspace out of the wiki. Refused to every session. */
    suspend fun leaveWorkspaceOut(spaceId: String, workspaceId: String) {
        raw(spacePath(spaceId, "workspaces", workspaceId), method = HttpMethod.DELETE)
    }
    /** Move a wiki to Trash, where what it holds is kept 365 days (contract `space.trash`). Refused to every session, as
     * the three below are. */
    suspend fun moveToTrash(id: String) { raw(spacePath(id), method = HttpMethod.DELETE) }
    /** Bring a wiki back from Trash; refused, with what to do, while a newer wiki holds its repository. */
    suspend fun restoreSpace(id: String) { raw(spacePath(id, "restore"), method = HttpMethod.POST) }
    /** Delete a wiki in Trash for good: it leaves Trash at once, and the server deletes what it holds in the background. */
    suspend fun purgeSpace(id: String) { raw(spacePath(id, "purge"), method = HttpMethod.DELETE) }
    /** `GET /wiki/trash`: the owner's wikis in Trash, the newest move first. */
    suspend fun trash(): WikiTrash = get(listOf("wiki", "trash"), WikiTrash.serializer())
    suspend fun confirmEntry(id: String) { raw(listOf("wiki", "entries", id, "confirm"), method = HttpMethod.POST) }
    suspend fun rejectEntry(id: String, reason: String) {
        raw(listOf("wiki", "entries", id, "reject"), method = HttpMethod.POST, body = buildJsonObject { put("reason", reason) })
    }
    suspend fun revert(id: String): JsonElement = json(listOf("wiki", "changesets", id, "revert"), method = HttpMethod.POST)

    suspend fun docs(spaceId: String) = get(spacePath(spaceId, "docs"), WikiDocsDirectory.serializer())
    suspend fun doc(spaceId: String, slug: String) = get(spacePath(spaceId, "docs", slug), WikiDoc.serializer())
    suspend fun docIndex(spaceId: String) = get(spacePath(spaceId, "doc-index"), WikiDocsIndex.serializer())
    suspend fun plan(spaceId: String): WikiPlanState = WikiPlanState.decode(json(spacePath(spaceId, "plan")))
    suspend fun planVersions(spaceId: String) = get(spacePath(spaceId, "plan", "versions"), WikiPlanVersions.serializer())
    suspend fun planVersion(spaceId: String, version: Int) = get(spacePath(spaceId, "plan", "versions", version.toString()), WikiPlanVersion.serializer())
    /** With instructions a revision of the newest version; blank instructions are not sent. */
    suspend fun redraftPlan(spaceId: String, instructions: String?): Boolean {
        val words = instructions?.trim().orEmpty()
        val answer = json(spacePath(spaceId, "plan", "redraft"), method = HttpMethod.POST,
            body = buildJsonObject { if (words.isNotEmpty()) put("instructions", words) })
        return answer["created"].bool() ?: false
    }
    suspend fun confirmPlan(spaceId: String, version: Int): WikiPlanVersion = Wire.json.decodeFromJsonElement(WikiPlanVersion.serializer(),
        json(spacePath(spaceId, "plan", "versions", version.toString(), "confirm"), method = HttpMethod.POST, body = buildJsonObject {}))
    suspend fun editPlan(spaceId: String, request: JsonObject): WikiPlanVersion = Wire.json.decodeFromJsonElement(WikiPlanVersion.serializer(),
        json(spacePath(spaceId, "plan", "edits"), method = HttpMethod.POST, body = request))
    /** Its answer: the proposal as decided, and the draft an acceptance made. */
    suspend fun decidePlanProposal(id: String, accept: Boolean): WikiPlanVersion? {
        val answer = json(listOf("wiki", "plan-proposals", id, "decide"), method = HttpMethod.POST,
            body = buildJsonObject { put("action", if (accept) "accept" else "reject") })
        return answer["draft"]?.takeIf { it !is JsonNull }?.let { Wire.json.decodeFromJsonElement(WikiPlanVersion.serializer(), it) }
    }

    /** `POST /link-previews`: the cards for the objects a page names, at most 50 refs a request. Each answer is
     * `ok` with the object's fields, or `unavailable` — the same for another account's, a deleted or no object. */
    suspend fun linkPreviews(refs: List<Pair<String, String>>): JsonArray =
        json(listOf("link-previews"), method = HttpMethod.POST, body = buildJsonObject {
            putJsonArray("refs") { refs.forEach { (kind, id) -> add(buildJsonObject { put("kind", kind); put("id", id) }) } }
        })["previews"] as? JsonArray ?: JsonArray(emptyList())

    /** `GET /projects/:id`: the workspace the project's coordinator runs in — the space the Wiki opens from the project's
     * pages is the one bound to it (design §12.3.4). Null from a server that did not say. */
    suspend fun coordinatorWorkspace(projectId: String): String? = json(listOf("projects", projectId))["coordinatorWorkspaceId"].text()

    /** The options a maintenance form offers: the account's workspaces and runners. */
    suspend fun workspaces(): JsonArray = json(listOf("workspaces")) as? JsonArray ?: JsonArray(emptyList())
    suspend fun runners(): JsonArray = json(listOf("runners")) as? JsonArray ?: JsonArray(emptyList())
}

/** What the server said when it refused a write — its own sentence — or, when it said none, what kind of failure it was
 * (`WikiModel.refusal`, d625d9809: `APIClient.failureReason`). */
internal fun wikiRefusal(error: Throwable): String =
    (error as? ApiError)?.let { (it.body as? JsonObject)?.get("message").text()?.takeIf { m -> m.isNotEmpty() } } ?: failureReason(error)

/** A plan write the gate refused (`WIKI_PLAN_GATE`), with every error it found (`WikiPlanLogic.gateErrors`). */
internal fun wikiGateErrors(error: Throwable): List<WikiPlanGateError>? {
    val api = error as? ApiError ?: return null
    if (api.code != "WIKI_PLAN_GATE") return null
    return (api.body as? JsonObject)?.get("errors").lenient(ListSerializer(WikiPlanGateError.serializer())) ?: emptyList()
}
