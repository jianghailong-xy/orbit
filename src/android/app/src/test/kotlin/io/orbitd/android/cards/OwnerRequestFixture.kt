package io.orbitd.android.cards

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.OkHttpTransport
import io.orbitd.android.core.net.ServerAddress
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

/**
 * A loopback owner-requests server for the card and link tests: the requests it holds move from PENDING as the owner's doors are
 * pressed, and every call is kept with its body, through OkHttp and `AuthSession` as the app makes them.
 */
internal class OwnerRequestFixture {
    data class Call(val method: String, val path: String, val query: String?, val body: String)

    val calls = CopyOnWriteArrayList<Call>()
    val held = ConcurrentHashMap<String, JsonObject>()
    /** The secret door's refusal, when a test wants one. */
    @Volatile var refuseSecret: String? = null
    /** `GET /account-secrets`: the saved secrets' rows, by label only. */
    @Volatile var savedSecrets: String = "[]"
    /** Settings › Translation: done and decline refuse the owner's words 422 TRANSLATION_FAILED unless sent as written. */
    @Volatile var refuseUntranslated = false
    /** SETTINGS_CHANGE: Save changes is refused 409 SETTINGS_STALE, and `GET /users/me` as the account answers (with its `changedBy`). */
    @Volatile var staleApply = false
    /** CHANGE: the apply door's reply, verbatim, when a test holds one from a real server. */
    @Volatile var applyReply: String? = null
    /** GIT_IDENTITY: the git-identity door's status and body, verbatim, as a real server answered. */
    @Volatile var gitIdentityReply: Pair<Int, String>? = null
    @Volatile var me: JsonObject = buildJsonObject { put("id", "u"); put("email", "u@example.test"); put("name", "U") }

    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val query = request.requestUrl!!.query
                calls += Call(request.method!!, path, query, request.body.readUtf8())
                fun json(code: Int, body: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
                val parts = path.removePrefix("/api/").split('/')
                return when {
                    path == "/api/auth/login" -> json(200, """{"accessToken":"or-access","refreshToken":"or-refresh","user":{"id":"u","email":"u@example.test","name":"U"}}""")
                    path == "/api/account-secrets" -> json(200, """{"secrets":$savedSecrets}""")
                    path == "/api/users/me" -> json(200, me.toString())
                    path == "/api/users/me/preferences" && request.method == "PATCH" -> json(200, me.toString())
                    parts.first() == "tasks" -> json(200, """{"id":"${parts[1]}","title":"Ship the login page"}""")
                    path == "/api/owner-requests" -> {
                        val state = request.requestUrl!!.queryParameter("state")
                        val rows = held.values.filter { row ->
                            when (state) { "open" -> row.s("state") == "PENDING"; "done" -> row.s("state") == "DONE"; "declined" -> row.s("state") == "DECLINED"; else -> true }
                        }.sortedByDescending { it.s("createdAt") }
                        json(200, buildJsonObject { put("requests", JsonArray(rows)) }.toString())
                    }
                    // One request by either spelling of its id: what an `orbit://owner-request/<id>` link reads.
                    parts.first() == "owner-requests" && parts.size == 2 && request.method == "GET" ->
                        held.values.firstOrNull { io.orbitd.android.navigation.ObjectId.same(it.s("id"), parts[1]) }?.let { json(200, it.toString()) }
                            ?: json(404, """{"message":"owner request not found"}""")
                    parts.first() == "owner-requests" && request.method == "POST" -> {
                        val id = parts[1]
                        val row = held[id] ?: return json(404, """{"message":"owner request not found"}""")
                        val body = calls.last().body.takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject } ?: JsonObject(emptyMap())
                        val ended = { state: String, extra: JsonObjectBuilder.() -> Unit -> JsonObject(row + buildJsonObject {
                            put("state", state); put("resolvedAt", Instant.now().toString()); put("resolvedByUserId", "u"); extra()
                        }) }
                        val door = parts.drop(2).joinToString("/")
                        if (refuseUntranslated && door in setOf("done", "decline") && body["sendAsWritten"] != JsonPrimitive(true))
                            return json(422, """{"code":"TRANSLATION_FAILED","message":"The answer could not be translated, so nothing was recorded."}""")
                        if (door == "git-identity") return gitIdentityReply?.let { (status, reply) ->
                            if (status == 200) held[id] = Json.parseToJsonElement(reply).jsonObject
                            json(status, reply)
                        } ?: json(404, "{}")
                        val next = when (door) {
                            "done" -> ended("DONE") { put("answer", body) }
                            "apply-settings" -> if (staleApply) return json(409, """{"code":"SETTINGS_STALE","message":"SETTINGS_STALE"}""")
                                else ended("DONE") {}
                            "reopen-project" -> ended("DONE") {}
                            "confirm-public-preview" -> ended("DONE") { putJsonObject("answer") { put("publicUntil", Instant.now().plusSeconds(3_600).toString()) } }
                            "apply" -> applyReply?.let { reply -> return json(200, reply).also { held[id] = Json.parseToJsonElement(reply).jsonObject } }
                                ?: ended("DONE") { putJsonObject("answer") { put("applied", body["maxConcurrent"]!!); put("actualBefore", 4) } }
                            "decline" -> ended("DECLINED") { put("resolutionNote", body["reason"]!!) }
                            "secret" -> refuseSecret?.let { return json(400, buildJsonObject { put("message", it) }.toString()) }
                                ?: JsonObject(row + buildJsonObject { putJsonObject("secretGrant") {
                                    put("state", "PENDING_DELIVERY"); put("exposure", "ENV"); put("expiresAt", Instant.now().plusSeconds(86_400).toString())
                                    put("runnerOnline", true)
                                    (body["keys"] as? JsonArray)?.let { put("keyCount", it.size) }
                                } })
                            else -> return json(404, "{}")
                        }
                        held[id] = next
                        json(200, next.toString())
                    }
                    else -> json(404, "{}")
                }
            }
        }
        start()
    }

    val auth = AuthSession(OkHttpTransport(), object : CredentialStore {
        private var saved: StoredSession? = null
        override suspend fun load() = saved
        override suspend fun save(session: StoredSession) { saved = session }
        override suspend fun clear() { saved = null }
    }, object : InstanceStore {
        override suspend fun load(): String? = null
        override suspend fun save(server: String) {}
    }, object : SessionDataStore {
        override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
        override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
        override suspend fun clearAll() {}
    }, "test", allowLoopbackHttp = true)

    suspend fun signIn(): SessionHandle =
        auth.login(ServerAddress.parse(server.url("/").toString(), allowLoopbackHttp = true), "u@example.test", "fixture-password")

    fun hold(vararg rows: JsonObject) = rows.forEach { held[it.s("id")!!] = it }
    fun posts() = calls.filter { it.method == "POST" && it.path.startsWith("/api/owner-requests/") }
    fun close() = server.shutdown()

    companion object {
        const val SESSION = "01a0d6a9-d763-70e1-b4cf-8793e971b500"
        const val RUNNER = "01a0d6a9-d763-70e1-b4cf-8793e971b5aa"
        const val TASK = "01a0d6a9-d763-70e1-b4cf-8793e971b5bb"
        const val SECRET_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b501"
        const val STEPS_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b502"
        const val DECISION_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b503"
        const val CONFIRM_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b504"

        private fun JsonObject.s(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull

        private fun request(id: String, kind: String, title: String, why: String, minutesAgo: Long, extra: JsonObjectBuilder.() -> Unit) = buildJsonObject {
            put("id", id); put("kind", kind); put("state", "PENDING"); put("title", title); put("why", why)
            putJsonArray("blocksTaskIds") { add(TASK) }
            put("ifUnanswered", "The session keeps the task blocked and asks again tomorrow.")
            put("expiresAt", Instant.now().plusSeconds(3 * 86_400 + 600).toString())
            put("askedBySessionId", SESSION); put("projectId", JsonNull)
            put("createdAt", Instant.now().minusSeconds(minutesAgo * 60).toString())
            extra()
        }

        fun secret() = request(SECRET_ID, "SECRET", "Staging Stripe key", "The payment tests call Stripe's test API and need a restricted key.", 2) {
            putJsonObject("secretSpec") { put("name", "Stripe test key"); put("runnerId", RUNNER); put("envVar", "STRIPE_API_KEY") }
            put("secretScope", "TASK"); put("secretGrant", JsonNull)
        }

        fun steps() = request(STEPS_ID, "MANUAL_STEP", "Enable the billing API", "The deploy fails until the billing API is on for the project.", 14) {
            putJsonArray("steps") {
                addJsonObject { put("text", "Open the Cloud console's API library"); put("link", "https://console.cloud.google.com/apis/library") }
                addJsonObject { put("text", "Enable the Cloud Billing API") }
                addJsonObject { put("text", "Check it from a terminal"); put("command", "gcloud services list --enabled | grep billing") }
            }
        }

        fun decision() = request(DECISION_ID, "DECISION", "Which region should staging run in?", "Latency to the payment provider differs by region.", 30) {
            putJsonArray("options") {
                addJsonObject { put("label", "Singapore"); put("description", "Closest to most users") }
                addJsonObject { put("label", "Hong Kong") }
            }
            put("recommendedOption", 0)
        }

        const val SETTINGS_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b505"

        /** An agent's proposal of three changes: two on the Translation page (one a tier-2, new-sessions-only key) and the Theme. */
        fun settingsChange() = request(SETTINGS_ID, "SETTINGS_CHANGE", "Change 3 settings?", "You asked for the agents to write Chinese and for the app to be dark.", 1) {
            putJsonObject("payload") { putJsonArray("changes") {
                addJsonObject { put("key", "translationEnabled"); put("from", false); put("to", true); put("tier", 1) }
                addJsonObject { put("key", "translationLanguage"); put("from", "en"); put("to", "zh-Hans"); put("tier", 1) }
                addJsonObject { put("key", "defaultPermissionMode"); put("from", "default"); put("to", "plan"); put("tier", 2) }
            } }
        }

        const val REOPEN_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b506"
        const val REOPEN_PROJECT = "01a0d6a9-d763-70e1-b4cf-8793e971b507"

        /** An agent asking to reopen a settled project, with a second session that joined the ask. */
        fun projectReopen() = request(REOPEN_ID, "PROJECT_REOPEN", "Reopen project “Share to Orbit”?", "The share sheet needs a dark-mode fix that changes its acceptance criteria.", 3) {
            put("projectId", REOPEN_PROJECT); put("askedBySessionTitle", "Fix share sheet colours")
            putJsonObject("payload") {
                put("projectId", REOPEN_PROJECT); put("statusAtAsk", "DONE"); put("settledAt", "2026-11-18T09:00:00.000Z")
                put("plannedWork", "Restyle the share sheet for dark mode and add a screenshot check.")
                putJsonArray("askers") {
                    addJsonObject { put("sessionId", SESSION); put("title", "Fix share sheet colours") }
                    addJsonObject { put("sessionId", "01a0d6a9-d763-70e1-b4cf-8793e971b5cc"); put("title", "Audit dark mode") }
                }
            }
        }

        const val KEY_PAIR_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b508"

        /** A SECRET request asking for two keys (docs/mocks/owner-request-multi-secret): an R2 access key ID and its secret. */
        fun keyPair() = request(KEY_PAIR_ID, "SECRET", "Cloudflare R2 keys for the backup bucket",
            "The nightly backup uploads to R2. I need the access key ID and its secret to run `rclone sync` against `orbit-backups`.", 2) {
            putJsonObject("secretSpec") { put("name", "Access key ID"); put("runnerId", RUNNER); put("envVar", "R2_ACCESS_KEY_ID") }
            putJsonArray("secretSpecs") {
                addJsonObject { put("name", "Access key ID"); put("envVar", "R2_ACCESS_KEY_ID") }
                addJsonObject { put("name", "Secret access key"); put("envVar", "R2_SECRET_ACCESS_KEY") }
            }
            put("secretScope", "TASK"); put("secretGrant", JsonNull)
            put("ifUnanswered", "tonight’s backup is skipped.")
        }

        const val PREVIEW_ID = "01a0d6a9-d763-70e1-b4cf-8793e971b509"

        /** A PUBLIC_PREVIEW request as the server files it (apiserver `requestPublicPreview`): no blocked task, 24 hours to answer. */
        fun publicPreview() = request(PREVIEW_ID, "PUBLIC_PREVIEW", "Make preview port 3000 public?",
            "A session asked to let anyone with https://demo.preview.test open it for 60 minutes. The content is user-hosted and can change after approval.", 2) {
            putJsonArray("blocksTaskIds") {}; put("ifUnanswered", JsonNull)
            put("expiresAt", Instant.now().plusSeconds(86_400 - 120).toString())
            putJsonObject("payload") { put("routeId", "01a0d6a9-d763-70e1-b4cf-8793e971b5dd"); put("host", "demo.preview.test"); put("publicMinutes", 60) }
        }

        fun confirm() = request(CONFIRM_ID, "CONFIRM", "Confirm the DNS change", "The new records point the app at the new load balancer.", 45) {}
    }
}
