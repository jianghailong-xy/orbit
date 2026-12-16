package io.orbitd.android.core.analytics

import java.io.IOException
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/**
 * Usage analytics through the Google Analytics 4 Measurement Protocol, with the web's event names
 * (src/web/src/lib/analytics.ts). Off until the app installs a [sink], which it does only when the build
 * carries a measurement ID and an API secret.
 *
 * Nothing a person wrote is sent: a screen is its destination's name, an API call its endpoint with ids
 * and slugs taken out and its status, never a body or a message.
 */
object UsageAnalytics {
    @Volatile var sink: ((name: String, params: Map<String, Any>) -> Unit)? = null

    fun track(name: String, params: Map<String, Any> = emptyMap()) { sink?.invoke(name, params) }

    fun screen(name: String) = track("screen_view", mapOf("screen_name" to name))

    /** Called for every API response. Reads are not reported; writes and failures are. */
    fun apiCall(method: String, path: List<String>, status: Int) {
        if (sink == null) return
        val endpoint = endpointPattern(path)
        if (status >= 400) return track("api_error", mapOf("method" to method, "endpoint" to endpoint, "status" to status))
        if (method == "GET" || method == "HEAD") return
        when (val named = CORE_EVENTS["$method $endpoint"]) {
            "login" -> track("login", mapOf("method" to if ("google" in endpoint) "google" else "password"))
            null -> track("api_write", mapOf("method" to method, "endpoint" to endpoint))
            else -> track(named)
        }
    }

    private val word = Regex("[a-z]+(-[a-z]+)*")
    private val slugParents = setOf("articles", "docs", "topics")

    /** `["sessions", "AbC123", "pin"]` -> `/sessions/:id/pin`. */
    fun endpointPattern(path: List<String>): String = "/" + path.mapIndexed { i, s ->
        if (word.matches(s) && path.getOrNull(i - 1) !in slugParents) s else ":id"
    }.joinToString("/")

    private val CORE_EVENTS = mapOf(
        "POST /sessions" to "session_create",
        "POST /sessions/:id/turns/current-work-routing" to "message_send",
        "POST /sessions/:id/turns" to "message_send",
        "POST /sessions/:id/resume" to "message_send",
        "POST /guest-sessions/:id/turns" to "message_send",
        "POST /sessions/:id/end" to "session_end",
        "POST /sessions/:id/archive" to "session_archive",
        "POST /tasks" to "task_create",
        "POST /tasks/:id/execute" to "task_start",
        "POST /tasks/:id/comments" to "task_comment",
        "POST /projects" to "project_create",
        "POST /schedules/drafts" to "schedule_create",
        "POST /share-links" to "share_link_create",
        "POST /runners/:id/install" to "engine_install",
        "POST /auth/login" to "login",
        "POST /auth/google/exchange" to "login",
    )
}

/**
 * Posts one event at a time to `/mp/collect`, fire and forget: an event that cannot be sent is dropped.
 * [clientId] is this install's own random id; [sessionId] and `engagement_time_msec` are what GA needs to
 * count the event towards a session and an active user.
 */
class MeasurementProtocolSender(
    private val measurementId: String,
    private val apiSecret: String,
    private val clientId: String,
    private val platform: String,
    private val appVersion: String,
    private val sessionId: Long = System.currentTimeMillis() / 1000,
    private val client: OkHttpClient = OkHttpClient(),
    private val endpoint: String = "https://www.google-analytics.com/mp/collect",
) : (String, Map<String, Any>) -> Unit {
    override fun invoke(name: String, params: Map<String, Any>) {
        val body = buildJsonObject {
            put("client_id", clientId)
            put("events", buildJsonArray {
                add(buildJsonObject {
                    put("name", name)
                    putJsonObject("params") {
                        params.forEach { (key, value) ->
                            put(key, when (value) { is Number -> JsonPrimitive(value); is Boolean -> JsonPrimitive(value); else -> JsonPrimitive(value.toString()) })
                        }
                        put("platform", platform)
                        put("app_version", appVersion)
                        put("session_id", sessionId.toString())
                        put("engagement_time_msec", 1)
                    }
                })
            })
        }.toString()
        val url = endpoint.toHttpUrl().newBuilder()
            .addQueryParameter("measurement_id", measurementId)
            .addQueryParameter("api_secret", apiSecret)
            .build()
        val request = Request.Builder().url(url).post(body.toRequestBody("application/json".toMediaType())).build()
        client.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = Unit
            override fun onResponse(call: Call, response: Response) = response.close()
        })
    }
}
