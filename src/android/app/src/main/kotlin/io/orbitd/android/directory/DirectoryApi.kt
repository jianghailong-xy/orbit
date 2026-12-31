package io.orbitd.android.directory

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.OpenListFreshness
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountReader
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.*

/** All operations retain A03's handle; no bearer, absolute URL or mock directory enters the UI. */
class DirectoryApi(private val api: OrbitApi, private val handle: SessionHandle) {
    suspend fun <T> read(path: List<String>, serializer: DeserializationStrategy<T>, query: List<Pair<String, String>> = emptyList()): T =
        Wire.decode(api.request(handle, ApiRequest(path, query = query)).body, serializer)

    /** `GET /sessions`, each row as the reader reads it: in a team, what another member answers is not asked of them. */
    suspend fun sessions(query: List<Pair<String, String>>): List<DirectorySession> =
        read(listOf("sessions"), ListSerializer(JsonObject.serializer()), query)
            .map { Wire.json.decodeFromJsonElement(DirectorySession.serializer(), AccountReader.forReader(it, handle.account.userId)) }

    suspend fun search(query: String): SearchResults = read(listOf("sessions", "search"), SearchResults.serializer(),
        listOf("q" to query, "limit" to "100"))
    suspend fun moveTargets(id: String): MoveTargets = read(listOf("sessions", id, "move-targets"), MoveTargets.serializer())
    suspend fun objectRead(path: List<String>): JsonObject = read(path, JsonObject.serializer())
    /** A file's bytes, bounded by the server's 25 MiB upload limit. */
    suspend fun bytes(path: List<String>, query: List<Pair<String, String>> = emptyList()): ByteArray =
        api.request(handle, ApiRequest(path, query = query, maxResponseBytes = 25L * 1024 * 1024)).body

    suspend fun mutate(path: List<String>, method: HttpMethod = HttpMethod.POST, body: JsonObject? = null): ByteArray =
        api.request(handle, ApiRequest(path, method, body = body?.toString()?.encodeToByteArray())).body
    suspend fun rename(id: String, name: String) { mutate(listOf("sessions", id), HttpMethod.PATCH, buildJsonObject { put("title", name.trim()) }) }
    suspend fun renameWorkspace(id: String, name: String) { mutate(listOf("workspaces", id), HttpMethod.PATCH, buildJsonObject { put("name", name.trim()) }) }
    suspend fun pin(id: String, pinned: Boolean) { mutate(listOf("sessions", id, "pin"), if (pinned) HttpMethod.POST else HttpMethod.DELETE) }
    /** [withdrawPendingQuestions] ends the session's waiting questions unanswered, so it stays in Completed; sent only when true. */
    suspend fun complete(id: String, withdrawPendingQuestions: Boolean = false) {
        mutate(listOf("sessions", id, "complete"), body = if (withdrawPendingQuestions) buildJsonObject { put("withdrawPendingQuestions", true) } else null)
    }
    /** Complete on a DONE or CANCELLED project's row (docs/session-list-projects-design.md §3.6): its coordinator and its members
     * still in Open, in every workspace, move to Completed together. An OPEN project is refused 409 PROJECT_STILL_OPEN. */
    suspend fun completeProject(projectId: String) { mutate(listOf("projects", projectId, "sessions", "complete")) }
    /** Pause project and its Resume (`POST /projects/:id/pause`, `/resume`), and the daily limit's resume, which raises no limit. */
    suspend fun pauseProject(projectId: String) { mutate(listOf("projects", projectId, "pause")) }
    suspend fun resumeProject(projectId: String) { mutate(listOf("projects", projectId, "resume")) }
    suspend fun resumeFuse(projectId: String, episodeId: String) { mutate(listOf("projects", projectId, "fuse", episodeId, "resume")) }
    suspend fun restore(id: String) { mutate(listOf("sessions", id, "restore")) }
    suspend fun delete(id: String, permanent: Boolean) { mutate(listOf("sessions", id) + if (permanent) listOf("purge") else emptyList(), HttpMethod.DELETE) }
    /** File a session in a folder, or move it to another workspace. A move to another workspace of a session still held waits
     * while the server lets it go (up to 45 s, SessionsService.releaseForMove), longer than OkHttp's 10 s read and 30 s call. */
    suspend fun move(id: String, workspace: String?, folder: String?) {
        val body = buildJsonObject {
            put("folderId", folder?.let(::JsonPrimitive) ?: JsonNull)
            workspace?.let { put("workspaceId", it) }
        }
        api.request(handle, ApiRequest(listOf("sessions", id, "move"), HttpMethod.POST, body = body.toString().encodeToByteArray(),
            readTimeoutSeconds = 60, callTimeoutSeconds = 75))
    }
    /** Switch machines in the same workspace. The server confirms the branch on both runners first. */
    suspend fun moveToMachine(id: String, machineId: String) {
        val body = buildJsonObject { put("machineId", machineId) }
        api.request(handle, ApiRequest(listOf("sessions", id, "move"), HttpMethod.POST, body = body.toString().encodeToByteArray(),
            readTimeoutSeconds = 60, callTimeoutSeconds = 75))
    }
    suspend fun createFolder(workspace: String, name: String) {
        mutate(listOf("session-folders"), body = buildJsonObject { put("workspaceId", workspace); put("name", name.trim()) })
    }
    suspend fun renameFolder(id: String, name: String) {
        mutate(listOf("session-folders", id), HttpMethod.PATCH, buildJsonObject { put("name", name.trim()) })
    }
    suspend fun setFolderPinned(id: String, pinned: Boolean) {
        mutate(listOf("session-folders", id), HttpMethod.PATCH, buildJsonObject { put("pinned", pinned) })
    }
    suspend fun deleteFolder(id: String) { mutate(listOf("session-folders", id), HttpMethod.DELETE) }
    suspend fun setTags(id: String, tags: Set<String>) {
        mutate(listOf("sessions", id, "tags"), HttpMethod.PUT, buildJsonObject { putJsonArray("tagIds") { tags.forEach { add(it) } } })
    }
    suspend fun createTag(name: String) {
        mutate(listOf("session-tags"), body = buildJsonObject { put("name", name.trim()); put("color", "#3B82F6") })
    }
}

fun directoryError(error: Throwable, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = when {
    error is ApiError && error.status == 403 -> l10n.t(Sessions.listNoPermission)
    error is ApiError && error.status == 404 -> l10n.t(Sessions.listItemGone)
    error is ApiError && error.status == 409 -> l10n.t(Sessions.listItemChanged)
    error is ApiError && error.status == 401 -> l10n.t(Sessions.listAccessChanged)
    error is NetworkException -> l10n.t(Sessions.listCannotReach)
    else -> l10n.t(Sessions.listLoadFailed)
}

data class DirectoryData(
    val workspaces: List<DirectoryWorkspace> = emptyList(), val runners: List<DirectoryRunner> = emptyList(),
    val sessions: Map<String, List<DirectorySession>> = emptyMap(), val folders: List<Folder> = emptyList(),
    val tags: List<Tag> = emptyList(), val ready: Boolean = false, val fresh: Boolean = false, val refreshing: Boolean = false,
    val error: String? = null,
    /** There is no copy on this device and no connection to read over. A launch sees this too for the moment before the phone says
     * what network it has. */
    val waitingForConnection: Boolean = false,
    /** No connection to read over, rows or none. */
    val offline: Boolean = false,
    /** The rows are the copy this device's cache restored, not yet replaced by a read from the server. */
    val cached: Boolean = false,
    /** Whether the Open list on screen is known to be the server's (iOS `AppModel.openListStatus`). */
    val openListStatus: OpenListFreshness.Status? = null,
    val runnerRows: List<JsonObject> = emptyList(),
    val workspaceRows: List<JsonObject> = emptyList(),
) {
    val effectiveRunnerRows: List<JsonObject>
        get() = runnerRows.ifEmpty {
            runners.map { r ->
                buildJsonObject {
                    put("id", r.id)
                    put("name", r.name)
                    r.displayName?.let { put("displayName", it) }
                    r.managed?.let { put("managed", it) }
                    r.status?.let { put("status", it) }
                    r.online?.let { put("online", it) }
                    r.lastHeartbeatAt?.let { put("lastHeartbeatAt", it) }
                }
            }
        }

    val effectiveWorkspaceRows: List<JsonObject>
        get() = workspaceRows.ifEmpty {
            workspaces.map { w ->
                buildJsonObject {
                    put("id", w.id)
                    put("name", w.name)
                    w.runnerId?.let { put("runnerId", it) }
                }
            }
        }
}
