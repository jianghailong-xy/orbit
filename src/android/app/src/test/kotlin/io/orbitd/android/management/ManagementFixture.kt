package io.orbitd.android.management

import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.realtime.EventTransport
import io.orbitd.android.core.realtime.SseFrame
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.serialization.json.*
import java.io.IOException
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList

/** One controlled Orbit server for the A13 JVM tests: the routes these pages read and write, what was sent, and switches for failures. */
object ManagementFixture {
    const val WORKSPACE = "0198f3a2-1111-7000-8000-000000000001"
    const val RUNNER = "0198f3a2-2222-7000-8000-000000000002"
    const val SESSION = "0198f3a2-3333-7000-8000-000000000003"
    const val POOL = "0198f3a2-4444-7000-8000-000000000004"
    const val ME = "0198f3a2-5555-7000-8000-000000000005"
    const val OTHER = "0198f3a2-6666-7000-8000-000000000006"
    const val RUNNER_TWO = "0198f3a2-7777-7000-8000-000000000007"
    const val TASK = "0198f3a2-8888-7000-8000-000000000008"
    const val KEY_DEEPSEEK = "0198f3a2-9999-7000-8000-000000000009"
    const val KEY_HARNESS = "0198f3a2-aaaa-7000-8000-00000000000a"
    const val KEY_OPENAI = "0198f3a2-bbbb-7000-8000-00000000000b"

    val calls = CopyOnWriteArrayList<String>()
    /** The calls that carried a query, with it: "GET providers/mine/<id>/balance?refresh=1". */
    val queries = CopyOnWriteArrayList<String>()
    /** The account's switch for smart model selection as users/me's preferences carry it; null leaves it out, as before it was written. */
    @Volatile var modelRouting: Boolean? = null
    /** The account-wide Optimize For as users/me's preferences carry it; null leaves it out, which reads as "balance". */
    @Volatile var optimizeFor: String? = null
    @Volatile var relaxBlockedPins: Boolean? = null
    @Volatile var cardFreeTaskCreates: Int? = null
    /** The account's Session recaps switch as users/me's preferences carry it; null leaves it out, as before it was written. */
    @Volatile var recaps: Boolean? = null
    /** GET access-tokens' tokens, newest first; DELETE access-tokens/:id revokes one (REVOKED, by its USER). */
    @Volatile var accessTokens: List<JsonObject> = emptyList()
    @Volatile var accessTokensFail = false
    /** GET providers (the pickers' catalogue, no ids) and GET providers/mine (the account's own, with ids, endpoints and hasApiKey). */
    @Volatile var providerCatalog = "[]"
    @Volatile var providersMine = "[]"
    /** GET account-health's body; POST account-health/:id/check clears it, as the server's Check again does. */
    @Volatile var accountHealth = """{"blocks":[]}"""
    /** Each DeepSeek key's balance answer by provider id, and a gate that holds a key's read until it completes. */
    val balances = java.util.concurrent.ConcurrentHashMap<String, String>()
    val balanceGates = java.util.concurrent.ConcurrentHashMap<String, CompletableDeferred<Unit>>()
    /** GET providers/subagent-tiers' body; users/me's preferences.subagentBlockedProviders (null leaves it out); the SubAgents fields
     * GET workspaces/:id carries (`,"subagentsEnabled":false,…`); and every write's body, as "PATCH path {…}". */
    @Volatile var subagentTiers = """{"providers":[]}"""
    @Volatile var subagentBlocked: List<String>? = null
    @Volatile var workspaceExtra = ""
    /** GET tasks/model-routing/report/subagents' body (Model routing's runs), or, given [routingReportFailure], a 503 in those words. */
    @Volatile var routingReport = """{"subagents":[],"workflows":[]}"""
    @Volatile var routingReportFailure: String? = null
    val bodies = CopyOnWriteArrayList<String>()
    /** GET tasks/:id for [TASK]. */
    @Volatile var task = "{}"
    /** GET attachments/:id raw bytes by id. */
    val attachments = java.util.concurrent.ConcurrentHashMap<String, ByteArray>()
    /** GET tasks/:id/evidence for [TASK]: its evidence versions, oldest first. */
    @Volatile var evidence = "[]"
    /** GET projects/P1: the task's project, as the page reads it for an exempt task's settingChanges. */
    @Volatile var project = "{}"
    @Volatile var workspaceName = "Alpha"
    @Volatile var runnerAlias = "Old alias"
    @Volatile var runnerCapacity = 2
    @Volatile var poolLabel = "Team Codex"
    /** The pool a team has, listed among the shared ones and read by its id; null leaves the account its own pool. */
    @Volatile var teamPool: String? = null
    @Volatile var theme = "system"
    @Volatile var uiLanguage: String? = null
    @Volatile var shareFails = false
    /** The account also has a wiki space's link, which GET share-links lists only to a client that names WIKI. */
    @Volatile var wikiLinks = false
    @Volatile var accessFails = false
    /** The viewer's place in the pool: ADMIN and creator (its owner), ADMIN, or MEMBER. */
    @Volatile var viewerRole = "ADMIN"
    @Volatile var viewerCreates = true
    @Volatile var membersCanAdd = false
    @Volatile var membersCanAddAccounts = false
    @Volatile var loginState = "ACTIVE"
    @Volatile var secondRunner = false
    /** Whether each runner is online; offline, it last checked in yesterday. */
    @Volatile var runnerOnline = true
    @Volatile var runnerTwoOnline = true
    const val CLOUD_RUNNER = "0198f3a2-7777-7000-8000-000000000008"
    val reorderRequests = CopyOnWriteArrayList<List<String>>()
    @Volatile var runnerOrder = listOf(RUNNER, RUNNER_TWO)
    @Volatile var removedRunners = emptySet<String>()
    /** The runner's selfUpdate report's state; null is a runner too old to report one. */
    @Volatile var selfUpdate: String? = null
    /** The runner's engines as GET /runners reports them, and more of its members (`,"capabilities":[…],"antigravity":{…}`). */
    @Volatile var runnerEngines = "[]"
    @Volatile var runnerExtra = ""
    /** More of the managed runner's row's members, as [runnerExtra] is the first's: its slots and engines among them. */
    @Volatile var cloudRunnerExtra = ""
    /** More of the second runner's members, as [runnerExtra] is the first's: its engines and capabilities among them. */
    @Volatile var runnerTwoExtra = ""
    /** The sign-in relay as GET runners/:id/login reads it. POST login answers [loginStarted] and POST login/code [codeSent],
     * each of which it then reads; DELETE cancels it. The bodies sent are kept, in order. */
    @Volatile var loginRelay = """{"status":null}"""
    @Volatile var loginStarted = """{"status":"pending"}"""
    @Volatile var codeSent = """{"status":"done"}"""
    /** Run when a code is sent, as a runner reports the account it signed in on its next check-in. */
    @Volatile var onCode: () -> Unit = {}
    val loginBodies = CopyOnWriteArrayList<JsonObject>()
    val pauseBodies = CopyOnWriteArrayList<String>()
    /** DELETE runners/:id/accounts/:engine/default answers done at once, as the server records Default's removal from Orbit without the
     * runner — or, given a sentence, refuses it in those words, as the server does with no other account of the engine. POST
     * …/default/restore answers ok, or fails while [restoreFails]. Each that goes through runs [onAccountWrite] with its path, as what
     * GET runners serves then changes. */
    @Volatile var defaultRemoveRefusal: String? = null
    /** POST runners/:id/accounts/:engine/:account/set-default answers [setDefaultAnswer] after [onAccountWrite] — as the server's next GET
     * runners carries the swap in `claudeAccountSwap` — or, given [setDefaultRefusal], refuses 409 in those words. */
    @Volatile var setDefaultRefusal: String? = null
    @Volatile var setDefaultAnswer = """{"account":null,"status":"pending","message":null,"waitingOn":[],"foreignProcesses":[]}"""
    @Volatile var restoreFails = false
    /** POST runners/:id/accounts/:engine/default/sign-out runs [onAccountWrite] with its path, then answers pending; given [signOutRefusal]
     * it refuses 400 in those words. */
    @Volatile var signOutRefusal: String? = null
    @Volatile var onAccountWrite: (String) -> Unit = {}
    /** POST runners/:id/engines/:engine/update-warning/dismiss runs this with the engine, then answers `{engine, latest}` with [dismissLatest],
     * as the server records the engine's current update.latest — so GET runners can serve the dismissal from then on. */
    @Volatile var onEngineDismiss: (String) -> Unit = {}
    @Volatile var dismissLatest = "0.169.0"
    /** POST runners/:id/attention/:kind/fix, as "<kind> <body>" in order: each runs [onAgentFix] with the kind — as the server's next GET
     * runners carries the fixing entry — and answers the session it started, or, given [agentFixRefusal], refuses 409 in those words. */
    val agentFixBodies = CopyOnWriteArrayList<String>()
    @Volatile var onAgentFix: (String) -> Unit = {}
    @Volatile var agentFixRefusal: String? = null
    /** GET runners/:id/teams' body; null answers 404, as for a runner that is not the person's own. PUT and DELETE …/teams/:teamId, as
     * "<method> <teamId> <body>" in order, run [onTeamWrite] with it — as the server's next read then says — or, given
     * [teamWriteRefusal], are refused 409 in those words. */
    @Volatile var runnerTeams: String? = null
    val teamWrites = CopyOnWriteArrayList<String>()
    @Volatile var onTeamWrite: (String) -> Unit = {}
    @Volatile var teamWriteRefusal: String? = null
    /** PUT runners/:id/assignee's bodies, in order: each runs [onAssign] — as the server's next read then says — or, given
     * [assignRefusal], is refused 409 in those words. POST runners/:id/login is refused 409 in [loginRefusal]'s. */
    val assignBodies = CopyOnWriteArrayList<String>()
    @Volatile var onAssign: () -> Unit = {}
    @Volatile var assignRefusal: String? = null
    @Volatile var loginRefusal: String? = null
    /** POST runners/:id/install's bodies, in order; each answers the relay as pending for its engine. */
    val installBodies = CopyOnWriteArrayList<JsonObject>()
    /** Check again (POST runners/:id/region-check, docs/claude-region-check-contract.md §7): answered with when it was asked, after
     * [onRegionCheck] — as the runner's next check lands in its `region`. */
    @Volatile var onRegionCheck: () -> Unit = {}
    /** A Cursor key's Check Again (POST providers/mine/:id/key-check): what it answers, and what it does to GET providers/mine first —
     * as a runner's answer kept on the key would. */
    @Volatile var keyCheckAnswer = """{"ok":true,"keyCheck":"VALID","message":"Cursor accepted this key.","recorded":true,"keyCheckState":"VALID","keyCheckedAt":null}"""
    @Volatile var onKeyCheck: () -> Unit = {}
    /** A connection test — of a new key (POST providers/test) and of a saved key's own (POST providers/mine/:id/test) — answers this. */
    @Volatile var keyTestAnswer = """{"ok":true,"message":"Connected."}"""
    /** GET runners/device/:code for [DEVICE_CODE], the request `orbit register` made, as the server reads it. POST …/approve and …/deny
     * decide a PENDING one; deciding one already decided the other way is refused 409 in the server's words. [deviceGate], while set,
     * holds a decision until it completes. */
    const val DEVICE_CODE = "ABCDE-FGH23"
    @Volatile var deviceStatus = "PENDING"
    @Volatile var deviceConflict = false
    @Volatile var deviceLastSeen: String? = null
    @Volatile var deviceGate: CompletableDeferred<Unit>? = null
    /** The request is gone — past its ten minutes, used, or decided by another account: every device route answers 404. */
    @Volatile var deviceGone = false
    /** GET auth/capabilities' body, or null for a server from before it (404). Without one there is no managed UI and no managed read. */
    @Volatile var capabilities: String? = null
    /** The first runner's version; null is one that has never reported (a managed runner still being prepared). */
    @Volatile var runnerVersion: String? = "0.1.200"
    /** GET managed-runner's body; POST managed-runner/ensure runs [onEnsure] and answers [ensured] (or refuses 403 with [ensureRefusal]). */
    @Volatile var managedStatus = "{}"
    /** How many reads of GET managed-runner fail before one is answered. */
    @Volatile var managedFailures = 0
    @Volatile var ensured = "{}"
    @Volatile var ensureRefusal: String? = null
    @Volatile var onEnsure: () -> Unit = {}
    val ensureBodies = CopyOnWriteArrayList<JsonObject>()
    /** Completing it drops the control stream; a reconnect then never opens. */
    @Volatile var drop = CompletableDeferred<Unit>()
    @Volatile private var opened = 0

    fun reset() {
        calls.clear(); workspaceName = "Alpha"; runnerAlias = "Old alias"; runnerCapacity = 2; poolLabel = "Team Codex"; teamPool = null; theme = "system"; uiLanguage = null; shareFails = false; accessFails = false
        wikiLinks = false
        viewerRole = "ADMIN"; viewerCreates = true; membersCanAdd = false; membersCanAddAccounts = false; loginState = "ACTIVE"
        secondRunner = false; runnerOnline = true; runnerTwoOnline = true; runnerOrder = listOf(RUNNER, RUNNER_TWO); removedRunners = emptySet(); selfUpdate = null
        reorderRequests.clear(); runnerEngines = "[]"; runnerExtra = ""; cloudRunnerExtra = ""; runnerTwoExtra = ""; loginRelay = """{"status":null}"""; loginStarted = """{"status":"pending"}"""
        codeSent = """{"status":"done"}"""; onCode = {}; loginBodies.clear(); pauseBodies.clear(); installBodies.clear(); onRegionCheck = {}
        defaultRemoveRefusal = null; setDefaultRefusal = null; restoreFails = false; signOutRefusal = null; onAccountWrite = {}; onEngineDismiss = {}; dismissLatest = "0.169.0"
        agentFixBodies.clear(); onAgentFix = {}; agentFixRefusal = null
        assignBodies.clear(); onAssign = {}; assignRefusal = null; loginRefusal = null
        runnerTeams = null; teamWrites.clear(); onTeamWrite = {}; teamWriteRefusal = null
        deviceStatus = "PENDING"; deviceConflict = false; deviceLastSeen = null; deviceGate = null; deviceGone = false
        drop = CompletableDeferred(); opened = 0
        queries.clear(); modelRouting = null; optimizeFor = null; relaxBlockedPins = null; cardFreeTaskCreates = null; recaps = null; accessTokens = emptyList(); accessTokensFail = false; providerCatalog = "[]"; providersMine = "[]" ; accountHealth = """{"blocks":[]}"""
        balances.clear(); balanceGates.clear(); task = "{}"; attachments.clear(); evidence = "[]"; project = "{}"
        keyCheckAnswer = """{"ok":true,"keyCheck":"VALID","message":"Cursor accepted this key.","recorded":true,"keyCheckState":"VALID","keyCheckedAt":null}"""
        onKeyCheck = {}; keyTestAnswer = """{"ok":true,"message":"Connected."}"""
        subagentTiers = """{"providers":[]}"""; subagentBlocked = null; workspaceExtra = ""; bodies.clear()
        routingReport = """{"subagents":[],"workflows":[]}"""; routingReportFailure = null
        capabilities = null; runnerVersion = "0.1.200"; managedStatus = "{}"; managedFailures = 0; ensured = "{}"; ensureRefusal = null; onEnsure = {}; ensureBodies.clear()
    }

    /** A managed runner status as GET managed-runner answers it (contract 1). */
    fun managed(state: String, runnerId: String? = null, canEnsure: Boolean = false, canWake: Boolean = true, usable: Boolean = false,
                desired: String? = null, initialProvider: String? = null, enabled: Boolean = true, reason: String? = null) =
        """{"contractVersion":1,"enabled":$enabled,"revision":3,"managementState":"$state","desiredState":${desired?.let { "\"$it\"" } ?: "null"},
        "runnerId":${runnerId?.let { "\"$it\"" } ?: "null"},"workspaceId":${runnerId?.let { "\"$WORKSPACE\"" } ?: "null"},"usable":$usable,
        "reason":${reason?.let { "{\"code\":\"$it\",\"message\":null}" } ?: "null"},"initialProvider":${initialProvider?.let { "\"$it\"" } ?: "null"},
        "firstSessionProvider":null,"actions":{"canEnsure":$canEnsure,"canWake":$canWake,"canRetry":false}}"""

    /** The capability a server with managed runners switched on answers. */
    const val MANAGED_ON = """{"managedRunners":{"enabled":true,"contractVersion":1}}"""

    fun writes(path: String) = calls.filter { it.endsWith(" $path") && !it.startsWith("GET ") }

    /** Requests answer on the caller's thread, as WatchFixture's do. On IO a page's load resumed on the IO worker under the Compose
     *  rule's unconfined effects and wrote its state there, racing the first composition (an NPE in addPendingInvalidationsLocked). */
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
    }, "a13-test", dispatcher = Dispatchers.Unconfined, eventTransport = events)

    suspend fun signIn(session: AuthSession) = session.login(ServerAddress.parse("https://example.test"), "a13@example.test", "fixture")

    private val now get() = Instant.now()
    private fun user() = """{"id":"$ME","email":"a13@example.test","name":"Fixture","role":"MEMBER","avatarUpdatedAt":null,
        "preferences":{"theme":"$theme"${uiLanguage?.let { ",\"uiLanguage\":\"$it\"" }.orEmpty()},"defaultPermissionMode":"auto","enableOrchestration":true${modelRouting?.let { ",\"modelRouting\":$it" }.orEmpty()}${optimizeFor?.let { ",\"optimizeFor\":\"$it\"" }.orEmpty()}${relaxBlockedPins?.let { ",\"relaxBlockedPins\":$it" }.orEmpty()}${cardFreeTaskCreates?.let { ",\"cardFreeTaskCreates\":$it" }.orEmpty()}${recaps?.let { ",\"recaps\":$it" }.orEmpty()}${subagentBlocked?.let { ",\"subagentBlockedProviders\":" + JsonArray(it.map(::JsonPrimitive)) }.orEmpty()}}}"""
    private fun workspace() = """{"id":"$WORKSPACE","name":"$workspaceName","runnerId":"$RUNNER","enabled":true,"workDir":"/srv/alpha",
        "lastProvider":"claude","effort":"","env":{},"position":0,"createdAt":"2026-09-01T00:00:00Z"$workspaceExtra}"""
    private fun runners() = runnerOrder.filter { (it == RUNNER || secondRunner) && it !in removedRunners }.joinToString(",", "[", "]") {
        when (it) {
            RUNNER -> runner()
            CLOUD_RUNNER -> """{"id":"$CLOUD_RUNNER","name":"orbit-cloud","managed":true,"online":true,"lastHeartbeatAt":"$now"$cloudRunnerExtra}"""
            else -> runnerTwo()
        }
    }
    private fun runnerTwo() = """{"id":"$RUNNER_TWO","name":"spare","displayName":"Spare box","hostname":"spare-01","version":"0.1.200","online":$runnerTwoOnline,
        "status":"${if (runnerTwoOnline) "ONLINE" else "OFFLINE"}","lastHeartbeatAt":"${if (runnerTwoOnline) now else now.minusSeconds(86_400)}","maxConcurrent":1,
        "activeSessions":0,"runsAsRoot":false,"minFreeDiskMb":null,"engines":[],"enrolledAt":"2026-09-02T00:00:00Z"$runnerTwoExtra}"""
    private fun runner() = """{"id":"$RUNNER","name":"box","displayName":"$runnerAlias","hostname":"box-01","version":${runnerVersion?.let { "\"$it\"" } ?: "null"},"online":$runnerOnline,
        "status":"${if (runnerOnline) "ONLINE" else "OFFLINE"}","lastHeartbeatAt":"${if (runnerOnline) now else now.minusSeconds(86_400)}","maxConcurrent":$runnerCapacity,"activeSessions":0,"runsAsRoot":false,"minFreeDiskMb":null,
        "selfUpdate":${selfUpdate?.let { """{"state":"$it"}""" } ?: "null"},"engines":$runnerEngines$runnerExtra,"enrolledAt":"2026-09-01T00:00:00Z"}"""
    private fun sessionRow() = """{"id":"$SESSION","title":"Fixture session","status":"SUCCEEDED","lifecycleState":"OPEN","workspaceId":"$WORKSPACE",
        "agentId":"$WORKSPACE","createdAt":"${now.minusSeconds(600)}","lastTurnAt":"${now.minusSeconds(300)}","pendingApprovals":0}"""
    private fun link() = """{"id":"L1","token":"fixture-token","kind":"SESSION","state":"ACTIVE","root":{"id":"$SESSION","title":"Fixture session"},
        "include":{"toolOutput":true},"viewCount":0}"""
    /** A wiki space's link as the server's owner view lists it: its root has a slug and no status. */
    private fun wikiLink() = """{"id":"L5","token":"wiki-token","kind":"WIKI","state":"ACTIVE","root":{"id":"w1","title":"orbit wiki","slug":"orbit"},
        "include":{"footnotes":false},"viewCount":3}"""
    /** `share-links.service.ts` list: the kinds named in `kind`, else the three every shipped client knows. */
    private fun links(query: List<Pair<String, String>>): String {
        val kinds = query.firstOrNull { it.first == "kind" }?.second?.split(",") ?: listOf("SESSION", "TASK", "PROJECT")
        return listOfNotNull(link().takeIf { "SESSION" in kinds }, wikiLink().takeIf { wikiLinks && "WIKI" in kinds }).joinToString(",", """{"links":[""", "]}")
    }
    private fun login() = """{"state":"$loginState","email":"me@example.test","plan":"plus","fingerprint":"…AB12","userId":"$ME","next":true}"""
    private fun pools() = """[{"id":"$POOL","slug":"team-codex","label":"$poolLabel","engine":"codex","logins":[${login()}]}]"""
    private fun access() = """{"id":"$POOL","slug":"team-codex","label":"$poolLabel","engine":"codex","shared":false,"logins":[${login()}],
        "membersCanAdd":$membersCanAdd,"membersCanAddAccounts":$membersCanAddAccounts,"ownKeyFirst":false,"viewerRole":"$viewerRole",
        "people":[{"userId":"$ME","name":"Fixture","role":"$viewerRole","creator":$viewerCreates,"you":true,"keys":1,"sessions":1},
          {"userId":"$OTHER","name":"Owner Two","role":"${if (viewerCreates) "MEMBER" else "ADMIN"}","creator":${!viewerCreates},"you":false,"keys":0,"sessions":0}],
        "keys":[{"id":"K1","label":"Team key","fingerprint":"sk-…9XYZ","state":"ACTIVE","enabled":true,"contributor":{"userId":"$ME","name":"Fixture","you":true},
          "usage":{"inputTokens":0,"outputTokens":0,"costUsd":0}}]}"""

    private fun device() = """{"userCode":"$DEVICE_CODE","name":"devbox","hostname":"vmi3337007","labels":[],"maxConcurrent":16,
        "status":"$deviceStatus","nameConflict":$deviceConflict,"existingLastSeenAt":${deviceLastSeen?.let { "\"$it\"" } ?: "null"},
        "runnerId":${if (deviceStatus == "APPROVED") "\"$RUNNER_TWO\"" else "null"},"createdAt":"${now.minusSeconds(19)}","expiresAt":"${now.plusSeconds(581)}"}"""
    /** runners.service.ts `deviceDecidedAlready`: the same decision again is answered as it stands; the other way is a 409. */
    private suspend fun decide(wanted: String): ApiResponse {
        deviceGate?.await()
        if (deviceStatus == "PENDING") deviceStatus = wanted
        return when (deviceStatus) {
            wanted -> ok(if (wanted == "APPROVED") """{"ok":true,"name":"devbox","replaced":$deviceConflict,"runnerId":"$RUNNER_TWO"}""" else """{"ok":true,"name":"devbox"}""")
            "DENIED" -> fail(409, "This registration request was denied — run `orbit register` again")
            else -> fail(409, "This registration request was already approved")
        }
    }

    private fun ok(body: String) = ApiResponse(200, body.encodeToByteArray())
    private fun fail(status: Int, message: String) = ApiResponse(status, """{"statusCode":$status,"message":"$message"}""".encodeToByteArray())

    val transport = HttpTransport { request ->
        val api = request.api
        val path = api.path.joinToString("/")
        calls += "${api.method} $path"
        if (api.query.isNotEmpty()) queries += "${api.method} $path?" + api.query.joinToString("&") { (k, v) -> "$k=$v" }
        fun body() = Json.parseToJsonElement(api.body!!.decodeToString()).jsonObject
        if (api.method != HttpMethod.GET) api.body?.let { bodies += "${api.method} $path ${it.decodeToString()}" }
        when (path) {
            "auth/login" -> ok("""{"accessToken":"fixture-access","refreshToken":"fixture-refresh","user":${user()}}""")
            "auth/logout" -> ok("{}")
            "users/me" -> ok(user())
            "users/me/preferences" -> {
                body()["theme"]?.let { theme = it.jsonPrimitive.content }
                body()["uiLanguage"]?.let { uiLanguage = it.jsonPrimitive.content }
                body()["modelRouting"]?.let { modelRouting = it.jsonPrimitive.boolean }
                body()["optimizeFor"]?.let { optimizeFor = it.jsonPrimitive.content }
                body()["relaxBlockedPins"]?.let { relaxBlockedPins = it.jsonPrimitive.boolean }
                body()["cardFreeTaskCreates"]?.let { cardFreeTaskCreates = it.jsonPrimitive.int }
                body()["recaps"]?.let { recaps = it.jsonPrimitive.boolean }
                body()["subagentBlockedProviders"]?.let { list -> subagentBlocked = list.jsonArray.map { it.jsonPrimitive.content } }
                ok(user())
            }
            "access-tokens" -> if (accessTokensFail) fail(503, "token list failed") else ok("""{"tokens":${JsonArray(accessTokens)}}""")
            "providers" -> ok(providerCatalog)
            "providers/mine" -> ok(providersMine)
            "providers/test" -> ok(keyTestAnswer)
            "account-health" -> ok(accountHealth)
            "providers/subagent-tiers" -> ok(subagentTiers)
            "tasks/model-routing/report/subagents" -> routingReportFailure?.let { fail(503, it) } ?: ok(routingReport)
            "tasks/$TASK" -> ok(task)
            "tasks/$TASK/evidence" -> ok(evidence)
            "projects/P1" -> ok(project)
            "users/me/avatar" -> fail(404, "no avatar")
            "workspaces" -> ok("[${workspace()}]")
            "workspaces/$WORKSPACE" -> { if (api.method == HttpMethod.PATCH) body()["name"]?.jsonPrimitive?.content?.let { workspaceName = it }; ok(workspace()) }
            "runners" -> ok(runners())
            "auth/capabilities" -> capabilities?.let(::ok) ?: fail(404, "Cannot GET /api/auth/capabilities")
            "managed-runner" -> if (managedFailures > 0) { managedFailures--; fail(503, "status read failed") } else ok(managedStatus)
            "managed-runner/ensure" -> { ensureBodies += body(); ensureRefusal?.let { fail(403, it) } ?: run { onEnsure(); ok(ensured) } }
            "runners/reorder" -> {
                val ids = body()["ids"]!!.jsonArray.map { it.jsonPrimitive.content }
                reorderRequests += ids
                runnerOrder = ids + runnerOrder.filterNot { it in ids }
                ok(runners())
            }
            "runners/$RUNNER_TWO" -> if (api.method == HttpMethod.DELETE) { removedRunners = removedRunners + RUNNER_TWO; ok("{}") } else ok(runnerTwo())
            "runners/$RUNNER" -> {
                if (api.method == HttpMethod.DELETE) { removedRunners = removedRunners + RUNNER; return@HttpTransport ok("{}") }
                if (api.method == HttpMethod.PATCH) body().let { patch ->
                    patch["displayName"]?.let { runnerAlias = it.jsonPrimitive.content }
                    patch["maxConcurrent"]?.let { runnerCapacity = it.jsonPrimitive.int }
                }
                ok(runner())
            }
            "runners/$RUNNER/login" -> when (api.method) {
                HttpMethod.POST -> { loginBodies += body(); loginRefusal?.let { fail(409, it) } ?: run { loginRelay = loginStarted; ok(loginRelay) } }
                HttpMethod.DELETE -> { loginRelay = """{"status":"cancelled"}"""; ok(loginRelay) }
                else -> ok(loginRelay)
            }
            "runners/$RUNNER/login/code" -> { loginBodies += body(); loginRelay = codeSent; onCode(); ok(loginRelay) }
            "runners/$RUNNER/teams" -> runnerTeams?.let(::ok) ?: fail(404, "runner not found")
            "runners/$RUNNER/assignee" -> { assignBodies += api.body!!.decodeToString(); assignRefusal?.let { fail(409, it) } ?: run { onAssign(); ok("{}") } }
            "runners/$RUNNER/self-update" -> ok("""{"requestedAt":"$now"}""")
            "runners/$RUNNER/install" -> { installBodies += body(); ok("""{"status":"pending","engine":${body()["engine"]},"mode":"install"}""") }
            "runners/$RUNNER/region-check" -> { onRegionCheck(); ok("""{"requestedAt":"$now"}""") }
            "runners/device/$DEVICE_CODE" -> if (deviceGone) fail(404, "enrollment request not found or expired") else ok(device())
            "runners/device/$DEVICE_CODE/approve" -> if (deviceGone) fail(404, "enrollment request not found or expired") else decide("APPROVED")
            "runners/device/$DEVICE_CODE/deny" -> if (deviceGone) fail(404, "enrollment request not found or expired") else decide("DENIED")
            "sessions" -> ok(if (api.query.contains("view" to "open")) "[${sessionRow()}]" else "[]")
            "sessions/$SESSION/share" -> when {
                shareFails -> fail(503, "share read failed")
                api.method == HttpMethod.GET -> ok("""{"link":${link()},"counts":{"messages":3,"toolCalls":1}}""")
                api.method == HttpMethod.DELETE -> ok("{}")
                else -> ok(link())
            }
            "providers/pools" -> ok(if (teamPool == null) pools() else "[]")
            "share-links" -> ok(links(api.query))
            "providers/shared-pools" -> ok(teamPool?.let { "[$it]" } ?: "[]")
            "providers/shared-pools/$POOL" -> if (accessFails) fail(503, "pool read failed") else ok(teamPool ?: access())
            else -> when {
                path.startsWith("runners/$RUNNER/attention/") && path.endsWith("/fix") && api.method == HttpMethod.POST -> path.split('/')[3].let { kind ->
                    agentFixBodies += "$kind ${api.body!!.decodeToString()}"
                    agentFixRefusal?.let { fail(409, it) } ?: run {
                        onAgentFix(kind)
                        ok("""{"sessionId":"$SESSION","workspaceId":"$WORKSPACE","workspaceName":"orbit-dev","title":"Fix: $kind"}""")
                    }
                }
                path.startsWith("runners/$RUNNER/teams/") -> "${api.method} ${path.split('/')[3]} ${api.body?.decodeToString().orEmpty()}".trim().let { write ->
                    teamWrites += write
                    teamWriteRefusal?.let { fail(409, it) } ?: run { onTeamWrite(write); ok("{}") }
                }
                path.startsWith("runners/$RUNNER/engines/") && path.endsWith("/update-warning/dismiss") && api.method == HttpMethod.POST ->
                    path.split('/')[3].let { engine -> onEngineDismiss(engine); ok("""{"engine":"$engine","latest":"$dismissLatest"}""") }
                path.startsWith("runners/$RUNNER/accounts/") && path.endsWith("/pause") -> { pauseBodies += "$path ${api.body!!.decodeToString()}"; ok("{}") }
                path.startsWith("runners/$RUNNER/accounts/") && path.endsWith("/set-default") && api.method == HttpMethod.POST ->
                    setDefaultRefusal?.let { fail(409, it) } ?: run { onAccountWrite(path); ok(setDefaultAnswer) }
                path.startsWith("runners/$RUNNER/accounts/") && path.endsWith("/default/sign-out") && api.method == HttpMethod.POST ->
                    signOutRefusal?.let { fail(400, it) }
                        ?: run { onAccountWrite(path); ok("""{"engine":"${path.split('/')[3]}","account":"default","status":"pending","message":null}""") }
                path.startsWith("runners/$RUNNER/accounts/") && path.endsWith("/default/restore") ->
                    if (restoreFails) fail(404, "runner not found") else { onAccountWrite(path); ok("""{"ok":true}""") }
                path.startsWith("runners/$RUNNER/accounts/") && path.endsWith("/default") && api.method == HttpMethod.DELETE ->
                    defaultRemoveRefusal?.let { fail(400, it) }
                        ?: run { onAccountWrite(path); ok("""{"engine":"${path.split('/')[3]}","account":"default","status":"done","message":null}""") }
                path.startsWith("access-tokens/") && api.method == HttpMethod.DELETE -> {
                    val id = path.removePrefix("access-tokens/")
                    accessTokens = accessTokens.map { if (it["id"]?.jsonPrimitive?.content == id) JsonObject(it + mapOf("state" to JsonPrimitive("REVOKED"),
                        "revokedAt" to JsonPrimitive(now.toString()), "revokedReason" to JsonPrimitive("USER"))) else it }
                    ok("""{"id":"$id","revokedAt":"$now","revokedReason":"USER"}""")
                }
                path.startsWith("account-health/") && path.endsWith("/check") && api.method == HttpMethod.POST -> { accountHealth = """{"blocks":[]}"""; ok("""{"cleared":1}""") }
                path.startsWith("providers/mine/") && path.endsWith("/key-check") && api.method == HttpMethod.POST -> { onKeyCheck(); ok(keyCheckAnswer) }
                path.startsWith("providers/mine/") && path.endsWith("/test") && api.method == HttpMethod.POST -> ok(keyTestAnswer)
                path.startsWith("providers/mine/") && path.endsWith("/balance") -> {
                    val id = path.removePrefix("providers/mine/").removeSuffix("/balance")
                    balanceGates[id]?.await()
                    balances[id]?.let(::ok) ?: fail(404, "Not Found")
                }
                path.startsWith("attachments/") && api.method == HttpMethod.GET -> {
                    val id = path.removePrefix("attachments/")
                    attachments[id]?.let { ApiResponse(200, it) } ?: fail(404, "attachment not found")
                }
                else -> ok("[]")
            }
        }
    }

    val events = object : EventTransport {
        override suspend fun stream(request: HttpRequest, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit) {
            if (request.api.path != listOf("events") || opened++ > 0) awaitCancellation()
            onOpen()
            drop.await()
            throw IOException("control stream dropped")
        }
    }
}

/** The shell's application with the controlled server in place of the network and the device stores. */
class ManagementShellApplication : OrbitApplication() {
    override fun createSession(): AuthSession = ManagementFixture.session()
}
