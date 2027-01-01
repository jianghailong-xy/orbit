package io.orbitd.android

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.realtime.EventTransport
import io.orbitd.android.core.realtime.SseFrame
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation

/** One controlled Orbit server for the A05c shell tests: the production Activity, AuthSession, RealtimeStore and
 * navigation over these answers. Three workspaces as `GET /workspaces` orders them (position asc), the runner-less
 * one placed between the two with a runner; a task; sessions of the first workspace; an open project. Not a deployed
 * backend. */
internal object NavShell {
    const val ALPHA = "34A05cWorkspaceAlpha01"
    const val SPARE = "34A05cWorkspaceSpare02"
    const val BETA = "34A05cWorkspaceBeta003"
    const val TASK = "34A05cTaskAssignMe0001"
    const val PROJECT = "34A05cProjectLaunch001"
    /** An open session of Alpha, run by the task [TASK]. */
    const val SESSION = "34A05cSessionReview001"
    /** An open session of Alpha in no task and no project. */
    const val PLAIN = "34A05cSessionPlain0002"
    const val RUN = "34A05cScheduledRun0001"

    /** Every request after the login, as `METHOD path?query`. */
    val calls = CopyOnWriteArrayList<String>()
    /** The lifecycle and run of each session, which the session writes move. */
    @Volatile var lifecycle: Map<String, String> = emptyMap()
    @Volatile var running: Set<String> = emptySet()
    /** Sessions whose run has ended: nothing is left to stop. The rest wait for input, which iOS counts as live. */
    @Volatile var ended: Set<String> = emptySet()
    /** A write answered with this status and message instead of 200. */
    @Volatile var refuse: Pair<Int, String>? = null
    /** What the runner answers a merge of [PLAIN]'s worktree with: `merged`, or `conflict`; null before any merge. */
    @Volatile var mergeAnswer = "merged"
    @Volatile var mergeStatus: String? = null
    /** A move to Trash waits for this before the server takes it — or refuses it, with [refuse]; [holdDeletes] holds one session's. */
    @Volatile var holdDelete: CompletableDeferred<Unit>? = null
    val holdDeletes = java.util.concurrent.ConcurrentHashMap<String, CompletableDeferred<Unit>>()
    /** A read of the Open list waits for this before it answers, with the list as it was when the read arrived. */
    @Volatile var holdOpen: CompletableDeferred<Unit>? = null
    /** A read of Completed or Trash waits for this, and is then answered with [scopeStatus] if there is one. */
    @Volatile var holdScope: CompletableDeferred<Unit>? = null
    @Volatile var scopeStatus: Int? = null
    /** The assistant's first question waits for this. */
    @Volatile var holdAsk: CompletableDeferred<Unit>? = null
    /** More rows than the two sessions, by view, as [row] spells them; the account's folders and tags; a read of the workspaces that fails. */
    @Volatile var extra: Map<String, List<String>> = emptyMap()
    @Volatile var scheduleHistory = false
    @Volatile var folders = "[]"
    /** The folder each of the fixture's own sessions is filed in, on its row and its detail alike. */
    @Volatile var filedIn: Map<String, String> = emptyMap()
    @Volatile var tags = "[]"
    @Volatile var failWorkspaces: Int? = null
    /** Answers a test adds before the fixture's own (the drive's routes): null passes the request on. */
    @Volatile var routes: ((ApiRequest) -> ApiResponse?)? = null
    /** The same, for answers that differ by the account a request is asked in: null is the person's own. */
    @Volatile var inAccount: ((String?, ApiRequest) -> ApiResponse?)? = null

    /** Every request's method, path and body, in the order they were sent. */
    val bodies = java.util.concurrent.CopyOnWriteArrayList<Pair<String, String>>()

    /** The engine every session here runs on (an older Drive chat on another workspace may be on Codex). */
    @Volatile var sessionEngine = "claude"

    fun reset() {
        sessionEngine = "claude"; bodies.clear(); calls.clear(); muted = false; refuse = null; mergeAnswer = "merged"; mergeStatus = null
        lifecycle = mapOf(SESSION to "OPEN", PLAIN to "OPEN"); running = emptySet(); ended = emptySet()
        // An earlier test's held request is dropped, never answered: answered now, it would write into this test's server state
        // and post its toast here.
        holdDelete = null; holdOpen = null; holdDeletes.clear()
        holdScope = null; scopeStatus = null; holdAsk = null; extra = emptyMap(); scheduleHistory = false
        folders = "[]"; filedIn = emptyMap(); tags = "[]"; failWorkspaces = null; routes = null; inAccount = null
    }

    /** A row of Alpha's. [fields] are more of its JSON, starting with a comma. */
    fun row(id: String, title: String, at: String = "2026-10-09T01:00:00Z", pending: Int = 0, fields: String = "") =
        """{"id":"$id","title":"$title","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","lifecycleState":"OPEN",
        "agent":{"id":"$ALPHA","name":"Alpha"},"agentId":"$ALPHA","createdAt":"2026-10-08T08:00:00Z","lastTurnAt":"$at","listedAt":"$at",
        "capabilities":{"canComplete":true,"canRestore":false},"pendingApprovals":$pending$fields}"""

    val workspaces = """[
        {"id":"$ALPHA","name":"Alpha","runnerId":"r1","enabled":true,"position":0,"createdAt":"2026-10-01T01:00:00.000Z"},
        {"id":"$SPARE","name":"Spare","runnerId":null,"enabled":true,"position":1,"createdAt":"2026-10-01T02:00:00.000Z"},
        {"id":"$BETA","name":"Beta","runnerId":"r1","enabled":true,"position":2,"createdAt":"2026-10-01T03:00:00.000Z"}]"""

    private fun session(id: String): String {
        val title = when (id) {
            SESSION -> "Review navigation"
            RUN -> "Completed run"
            else -> "Plain notes"
        }
        val state = lifecycle[id] ?: "OPEN"
        val run = when (id) { in running -> "RUNNING"; in ended -> "ENDED"; else -> "AWAITING_INPUT" }
        val linked = if (id == SESSION) ""","taskId":"$TASK","projectId":"$PROJECT"""" else if (id == RUN) ""","runSource":"SCHEDULE"""" else
            // Plain notes works in a worktree with one committed change: its bar offers Merge to main.
            ""","isolationStatus":"worktree","branch":"orbit/plain-notes-a05c","worktreeDirty":false,"mergeTargets":["main"],
            "changedFiles":[{"path":"notes.md","additions":3,"deletions":1,"status":"M"}],"mergeTarget":"main"""" +
                (mergeStatus?.let { ""","mergeStatus":"$it"""" } ?: "") +
                (if (mergeStatus == "conflict") ""","mergeError":"CONFLICT (content): notes.md"""" else "")
        return """{"id":"$id","title":"$title","status":"${if (run == "ENDED") "CANCELLED" else run}",
            "runState":"$run","lifecycleState":"$state",
            "agent":{"id":"$ALPHA","name":"Alpha"},"agentId":"$ALPHA","createdAt":"2026-10-08T08:00:00Z","lastTurnAt":"2026-10-09T01:00:00Z",
            "capabilities":{"canComplete":${state == "OPEN"},"canRestore":${state != "OPEN"}},"tags":[],"pendingApprovals":0$linked${filedIn[id]?.let { ""","folderId":"$it"""" } ?: ""},
            "engine":"$sessionEngine",${if (sessionEngine != "claude") """"provider":"$sessionEngine","assignedRunnerId":"r1",""" else ""}"engineVersion":"2.4.1","settings":${settings()},
            "usage":{"inputTokens":190000,"outputTokens":108000,"cacheReadTokens":1520000,"cacheCreationTokens":0,"costUsd":4.37,"numTurns":23}}"""
    }
    /** The session's Settings (`settings` on its detail, and what PATCH /sessions/:id/settings answers): a variable of its own,
     * one from the workspace, and a restart they wait for. */
    @Volatile var muted = false
    private fun settings() = """{"env":{"DEBUG":"orbit:*"},"workspaceEnv":{"GOCACHE":"/mnt/data/gocache"},"notifyTurnFinished":"inherit",
        "notifyNeedsYou":"on","muted":$muted,"envPendingRestart":true}"""
    private fun view(name: String) = "[" + (listOf(SESSION, PLAIN).filter { (lifecycle[it] ?: "OPEN") == name.uppercase() }
        .map { session(it) } + extra[name].orEmpty()).joinToString(",") + "]"

    private val task = """{"id":"$TASK","title":"Assign me","status":"OPEN","priority":0,"createdAt":"2026-10-08T00:00:00Z",
        "updatedAt":"2026-10-08T00:00:00Z","creatorType":"USER","comments":[],"dependsOn":[],"dependedOnBy":[]}"""
    private val project = """{"id":"$PROJECT","title":"Launch","status":"OPEN","goal":"Ship it.","createdAt":"2026-10-01T00:00:00Z"}"""

    private fun ok(body: String) = ApiResponse(200, body.encodeToByteArray())

    val transport = HttpTransport { request ->
        val api = request.api
        val path = api.path.joinToString("/") { part -> listOf(ALPHA, SPARE, BETA, TASK, PROJECT, SESSION, PLAIN, RUN).firstOrNull { ObjectId.same(it, part) } ?: part }
        val method = api.method.name
        if (path == "auth/login") return@HttpTransport ok("""{"accessToken":"a05c-access","refreshToken":"a05c-refresh","user":{"id":"u1","email":"owner@a05c.test","name":"Owner"}}""")
        val query = api.query.joinToString("&") { (k, v) -> "$k=$v" }
        calls += "$method $path" + if (query.isEmpty()) "" else "?$query"
        bodies += ("$method $path" to (api.body?.decodeToString() ?: ""))
        if (method == "POST" && path == "help/ask") holdAsk?.await()
        routes?.invoke(api)?.let { return@HttpTransport it }
        inAccount?.invoke(request.accountId, api)?.let { return@HttpTransport it }
        val id = api.path.getOrNull(1)?.let { part -> listOf(SESSION, PLAIN, RUN).firstOrNull { ObjectId.same(it, part) } }
        if (method == "DELETE") (id?.let { holdDeletes[it] } ?: holdDelete)?.await()
        if (method != "GET") refuse?.let { (status, message) -> return@HttpTransport ApiResponse(status, """{"message":"$message"}""".encodeToByteArray()) }
        when {
            path == "auth/logout" -> ok("{}")
            path == "users/me" -> ok("""{"id":"u1","email":"owner@a05c.test","name":"Owner"}""")
            path == "workspaces" -> failWorkspaces?.let { ApiResponse(it, "{}".encodeToByteArray()) } ?: ok(workspaces)
            path == "workspaces/$ALPHA" -> ok("""{"id":"$ALPHA","name":"Alpha","runnerId":"r1","enabled":true}""")
            path == "session-folders" -> ok(folders)
            path == "session-tags" -> ok(tags)
            path == "runners" -> ok("""[{"id":"r1","name":"Fixture runner","online":true}]""")
            path == "schedules" && scheduleHistory -> ok("""{"schedules":[$schedule],"runs":[]}""")
            path == "schedules/fixture-schedule" && scheduleHistory -> ok("""{"schedule":$schedule,"recentRuns":[{
                "id":"fixture-run","scheduleId":"fixture-schedule","plannedAt":"2026-10-09T01:00:00Z",
                "state":"CHANGED","sessionId":"$RUN","summary":"Found a change."}]}""")
            path == "schedules/drafts" && scheduleHistory -> ok("""{"drafts":[]}""")
            path == "sessions/search" -> ok("""{"q":"Review","contentSearched":true,"total":1,"hits":[{"id":"$SESSION","title":"Found by search","status":"RUNNING"}]}""")
            path == "sessions" -> {
                val name = api.query.firstOrNull { it.first == "view" }?.second ?: "open"
                val answer = view(name)
                if (name == "open") holdOpen?.await()
                else {
                    holdScope?.await()
                    scopeStatus?.let { return@HttpTransport ApiResponse(it, "{}".encodeToByteArray()) }
                }
                ok(answer)
            }
            id != null && api.path.size == 2 && method == "GET" -> ok(session(id))
            id != null && api.path.size == 2 && method == "PATCH" -> ok(session(id))
            id != null && api.path.last() == "settings" && method == "PATCH" -> {
                (Wire.json.parseToJsonElement(api.body!!.decodeToString()) as JsonObject)["muted"]?.let { muted = it.toString() == "true" }
                ok(settings())
            }
            id != null && api.path.last() == "restart" -> ApiResponse(202, """{"queued":true,"afterTurn":false}""".encodeToByteArray())
            id != null && api.path.last() == "share" && method == "GET" -> ok("""{"link":null,"counts":null}""")
            id != null && api.path.last() == "complete" -> { lifecycle = lifecycle + (id to "COMPLETED"); ok("{}") }
            id != null && api.path.last() == "restore" -> { lifecycle = lifecycle + (id to "OPEN"); ok("{}") }
            id != null && api.path.size == 2 && method == "DELETE" -> { lifecycle = lifecycle + (id to "TRASH"); ok("{}") }
            id != null && api.path.last() == "page" -> ok("""{"events":[],"hasMore":false,"lastSeq":0,"latestSeq":0}""")
            id != null && api.path.last() == "merge" -> { mergeStatus = mergeAnswer; ok("{}") }
            path == "tasks/page" -> ok("""{"items":[$task],"nextCursor":null}""")
            path == "tasks/$TASK" -> ok(task)
            path.startsWith("tasks/") -> ok("{}")
            path == "projects" -> ok("[$project]")
            path == "projects/$PROJECT" -> ok(project)
            path.startsWith("projects/") -> ok("{}")
            path.startsWith("wiki/") -> ApiResponse(404, """{"code":"WIKI_DISABLED","message":"The wiki is off."}""".encodeToByteArray())
            method == "GET" -> ok("[]")
            else -> ok("{}")
        }
    }

    private val schedule get() = """{"id":"fixture-schedule","title":"Daily check","rule":{"kind":"DAILY","time":"10:00"},
        "timezone":"UTC","workspaceId":"$BETA","workspaceName":"Beta","state":"ACTIVE",
        "nextDueAt":"${java.time.Instant.now().plusSeconds(600)}"}"""

    /** The streams open and stay quiet: the account is connected, so writes are offered. */
    val events = object : EventTransport {
        override suspend fun stream(request: HttpRequest, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit): Unit {
            onOpen()
            awaitCancellation()
        }
    }

    fun session() = AuthSession(transport, object : CredentialStore {
        private var value: StoredSession? = null
        override suspend fun load() = value
        override suspend fun save(session: StoredSession) { value = session }
        override suspend fun clear() { value = null }
    }, object : InstanceStore {
        override suspend fun load(): String? = null
        override suspend fun save(server: String) = Unit
    }, object : SessionDataStore {
        override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
        override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) = Unit
        override suspend fun clearAll() = Unit
    }, "a05c-shell", eventTransport = events)

    suspend fun signIn(session: AuthSession) = session.login(ServerAddress.parse("https://a05c.test"), "owner@a05c.test", "fixture")
}

/** The shell's application with the controlled server in place of the network and the device stores. */
class NavShellApplication : OrbitApplication() {
    override fun createSession(): AuthSession = NavShell.session()
    // Unit tests must not reach GitHub when an Activity starts.
    override fun createUpdates() = io.orbitd.android.update.AppUpdater(this, processScope,
        io.orbitd.android.update.UpdateConfig.forBuild().copy(enabled = false))
}
