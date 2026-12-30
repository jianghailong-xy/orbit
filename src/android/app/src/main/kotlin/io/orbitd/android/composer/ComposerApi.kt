package io.orbitd.android.composer

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.navigation.ObjectId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

/** A read a page makes as it opens, tried three times — 300 ms, then 600 ms apart — before it fails (A07-18, iOS bc790273c
 * `fetchRunners`): one transient failure, common on a phone, would otherwise leave what it reads missing until the page opens again. */
/** A send's endpoint that is a page chat's own create door ([ChatDoor]): the prefix, then the path. */
internal const val CHAT_CREATE = "chat-create:"
/** A coordinator draft's Send: `POST /projects/:id/coordinator/replace`, the project's id after the prefix. */
internal const val COORDINATOR_REPLACE = "coordinator-replace:"

/** A send that makes a session — the draft's `POST /sessions` or a page chat's door: never replayed when its answer is lost. */
internal fun isCreate(endpoint: String): Boolean =
    endpoint == "create" || endpoint.startsWith(CHAT_CREATE) || endpoint.startsWith(COORDINATOR_REPLACE)
/** Whether a send waits as a Sending… / Not sent bubble and may be retried: all but a chat door's create, which cannot be replayed. */
internal fun bubbled(endpoint: String): Boolean = !endpoint.startsWith(CHAT_CREATE)

internal suspend fun <T> threeTries(read: suspend () -> T): T {
    repeat(2) { attempt ->
        try { return read() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { delay(300L * (attempt + 1)) }
    }
    return read()
}

/** [l10n]: the language the page draws in, for what this says when the server says nothing. */
class ComposerApi(private val auth: OrbitApi, private val handle: SessionHandle, val sessionId: String, private val target: DraftTarget? = null,
    private val l10n: () -> OrbitL10n = { ENGLISH }) {
    suspend fun read(path: List<String>, query: List<Pair<String, String>> = emptyList()): JsonElement =
        Wire.json.parseToJsonElement(auth.request(handle, ApiRequest(path, query = query)).body.decodeToString())
    suspend fun detail(): JsonObject = when {
        target == null -> read(listOf("sessions", sessionId)).jsonObject
        target.isMachineDraft -> {
            val runner = runner(target.runnerId) ?: error(l10n().t(Sessions.composerRunnerUnavailable))
            MachineSetup.machineDraft(runner.text("id") ?: target.runnerId!!, RunnerPage.displayName(runner), MachineSetup.firstEngineOn(runner))
        }
        target.detail != null -> target.detail
        else -> read(listOf("workspaces", target.workspaceId)).jsonObject
    }
    /** What a person with no model of their own is offered for a first message here ([OrbitModels.start]). */
    internal suspend fun orbitStart(runnerId: String): OrbitStart? = OrbitModels.start(read(listOf("free-model-trial"),
        listOf("runnerId" to runnerId, "workspaceId" to target!!.workspaceId)))
    /** Accepts the free credit for Orbit's models. Accepting again answers the same one. */
    suspend fun acceptOrbitCredit() { auth.request(handle, ApiRequest(listOf("orbit-models", "credit"), HttpMethod.POST)) }
    suspend fun workspaces(): List<JsonObject> = read(listOf("workspaces")).jsonArray.filterIsInstance<JsonObject>()
    /** `POST /workspaces` (a machine's setup card): the workspace made, which answers its `id`. */
    suspend fun createWorkspace(body: JsonObject): JsonObject {
        val response = auth.request(handle, ApiRequest(listOf("workspaces"), HttpMethod.POST, body = body.toString().encodeToByteArray()))
        return Wire.json.parseToJsonElement(response.body.decodeToString()).jsonObject
    }
    suspend fun askDirProbe(runnerId: String, path: String) {
        auth.request(handle, ApiRequest(listOf("runners", runnerId, "dir-probe"), HttpMethod.POST,
            body = buildJsonObject { put("path", path) }.toString().encodeToByteArray()))
    }
    suspend fun readDirProbe(runnerId: String, path: String): DirProbeAnswer =
        DirProbeAnswer.fromJson(read(listOf("runners", runnerId, "dir-probe"), query = listOf("path" to path)).jsonObject)
    suspend fun probeDir(runnerId: String, path: String, ask: Boolean): DirProbeRelay.Outcome =
        DirProbeRelay.probe(
            ask = if (ask) ({ askDirProbe(runnerId, path) }) else null,
            read = { readDirProbe(runnerId, path) },
            sleep = { ms -> delay(ms) },
        )
    /** [answerSeconds]: how long the transport itself may wait for the answer, where its own 10 s read timeout is too short — a
     * message's send, which its 20 s deadline ends instead ([PendingSendCopy.ANSWER_TIMEOUT_MS]). */
    suspend fun mutation(endpoint: String, body: JsonObject? = null, method: HttpMethod = HttpMethod.POST, answerSeconds: Long? = null): JsonObject {
        val path = when {
            endpoint == "create" -> listOf("sessions")
            endpoint.startsWith(CHAT_CREATE) -> endpoint.removePrefix(CHAT_CREATE).split('/')
            endpoint.startsWith(COORDINATOR_REPLACE) -> listOf("projects", endpoint.removePrefix(COORDINATOR_REPLACE), "coordinator", "replace")
            else -> listOf("sessions", sessionId) + endpoint.split('/')
        }
        val response = auth.request(handle, ApiRequest(path, method,
            body = body?.toString()?.encodeToByteArray(), readTimeoutSeconds = answerSeconds, callTimeoutSeconds = answerSeconds))
        return if (response.body.isEmpty()) JsonObject(emptyMap()) else Wire.json.parseToJsonElement(response.body.decodeToString()).jsonObject
    }
    /** The runner [id] as GET /runners lists it, or null where the list no longer holds it. */
    suspend fun runner(id: String?): JsonObject? =
        read(listOf("runners")).jsonArray.filterIsInstance<JsonObject>().firstOrNull { ObjectId.same(it.text("id"), id) }
    /** `POST /workspaces/:id/resolve-machine`: where Auto would place a session on this engine, provider and model now, with each
     * machine's reason. A 400 or 409 (no machine can take it) answers its refusal, with the reasons its body carries. */
    internal suspend fun resolveMachine(workspaceId: String, engine: String?, provider: String?, model: String?): ComposerMachine.Preview {
        val body = buildJsonObject {
            engine?.let { put("engine", it) }; provider?.let { put("provider", it) }; model?.let { put("model", it) }
        }
        return try {
            val response = auth.request(handle, ApiRequest(listOf("workspaces", workspaceId, "resolve-machine"), HttpMethod.POST,
                body = body.toString().encodeToByteArray()))
            ComposerMachine.Preview.of(Wire.json.parseToJsonElement(response.body.decodeToString()).jsonObject)
        } catch (e: ApiError) {
            if (e.status != 400 && e.status != 409) throw e
            ComposerMachine.Preview.of(e.body as? JsonObject ?: JsonObject(emptyMap()), refusal = e.messages.firstOrNull() ?: l10n().t(Sessions.composerNoMachineCanStart))
        }
    }
    suspend fun catalog(detail: JsonObject): ComposerCatalog {
        // The workspace's recommended machine (its primary one when none is recommended), not its legacy single runner (§9.4); a GitHub
        // workspace whose machines were all deleted has none, which its page answers with Add a machine rather than this read.
        val runnerId = ComposerMachine.runnerId(detail)
            ?: error(l10n().t(if (ComposerMachine.hasNoMachine(detail)) Sessions.consoleMachinesNone else Sessions.composerRunnerNotAssigned))
        // Fetch runner, provider, and pool lists in parallel instead of serially so cold catalog load finishes in one RTT.
        val (runners, providers, pools, shared) = coroutineScope {
            val runnersDeferred = async { read(listOf("runners")).jsonArray.filterIsInstance<JsonObject>() }
            val providersDeferred = async { read(listOf("providers")).jsonArray.filterIsInstance<JsonObject>() }
            val poolsDeferred = async { read(listOf("providers", "pools")).jsonArray.filterIsInstance<JsonObject>() }
            val sharedDeferred = async { read(listOf("providers", "shared-pools")).jsonArray.filterIsInstance<JsonObject>() }
            listOf(runnersDeferred.await(), providersDeferred.await(), poolsDeferred.await(), sharedDeferred.await())
        }
        val runner = runners.firstOrNull { ObjectId.same(it.text("id"), runnerId) } ?: error(l10n().t(Sessions.composerRunnerUnavailable))
        val rows = (providers + pools.map { ProviderEngines.poolRow(it, ProviderEngines.CLAUDE) } +
            shared.map { ProviderEngines.poolRow(it, ProviderEngines.CODEX, shared = true) }).distinctBy { it.text("slug") }
        // A session whose key the list no longer has: the account's own keys, turned-off ones included, say whether it was turned
        // off or deleted.
        val provider = detail.text("provider")
        val own = if (provider == null || provider in ProviderEngines.LOGIN_ENGINES || provider == ProviderEngines.OPENCODE ||
            rows.any { it.text("slug") == provider }) null
            else try { read(listOf("providers", "mine")).jsonArray.filterIsInstance<JsonObject>() }
                catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        return ComposerCatalog(runner, rows, own, runners)
    }
    /** The id of the account's own key [slug] (GET /providers/mine), which GET /providers leaves out: its page on the web is by id. */
    suspend fun ownKeyId(slug: String): String? =
        read(listOf("providers", "mine")).jsonArray.filterIsInstance<JsonObject>().firstOrNull { it.text("slug") == slug }?.text("id")
    /** The `@` menu's sessions: `GET /sessions/search`, a blank [q] answering the most recent ones. */
    suspend fun searchSessions(q: String): List<JsonObject> =
        (read(listOf("sessions", "search"), listOf("q" to q, "limit" to "20")).jsonObject["hits"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    /** The `#` menu's open projects, as the sidebar reads them. */
    suspend fun sidebarProjects(): List<JsonObject> = (read(listOf("projects", "sidebar")) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    /** The `#` menu's tasks for a typed query. */
    suspend fun searchTasks(q: String): List<JsonObject> =
        (read(listOf("tasks", "page"), listOf("limit" to "8", "counts" to "none", "q" to q)).jsonObject["items"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    /** `POST /link-previews` for one pasted object: its preview, or null. */
    suspend fun linkPreview(kind: ReferenceKind, id: String): JsonObject? {
        val body = buildJsonObject { putJsonArray("refs") { add(buildJsonObject { put("kind", kind.wire); put("id", id) }) } }
        val response = auth.request(handle, ApiRequest(listOf("link-previews"), HttpMethod.POST, body = body.toString().encodeToByteArray()))
        return (Wire.json.parseToJsonElement(response.body.decodeToString()).jsonObject["previews"] as? JsonArray)?.firstOrNull() as? JsonObject
    }
    /** A sent file's bytes, to stage it again. */
    suspend fun attachment(id: String): ByteArray = auth.request(handle, ApiRequest(listOf("attachments", id), maxResponseBytes = 25L * 1024 * 1024)).body
    suspend fun upload(attachment: StagedAttachment, bytes: ByteArray, progress: (Float) -> Unit): String = withContext(Dispatchers.IO) {
        val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", attachment.name, bytes.toRequestBody(attachment.mime.toMediaType())).build()
        val encoded = Buffer().apply { multipart.writeTo(this) }.readByteArray()
        val response = auth.request(handle, ApiRequest(listOf("attachments"), HttpMethod.POST,
            query = if (target == null) listOf("sessionId" to sessionId) else emptyList(), body = encoded, contentType = multipart.contentType().toString(),
            onUploadProgress = { sent, total -> progress(if (total == 0L) 0f else sent.toFloat() / total) }))
        Wire.json.parseToJsonElement(response.body.decodeToString()).jsonObject.text("id") ?: error(l10n().t(Sessions.composerUploadNoId))
    }
}
