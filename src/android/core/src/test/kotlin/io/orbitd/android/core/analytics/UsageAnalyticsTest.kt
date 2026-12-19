package io.orbitd.android.core.analytics

import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

/** Mirrors web's lib/analytics.test.ts: the same event names, the same scrubbing. */
class UsageAnalyticsTest {
    private val sent = mutableListOf<Pair<String, Map<String, Any>>>()

    @After fun tearDown() { UsageAnalytics.sink = null }

    @Test fun offWithoutSink() {
        UsageAnalytics.apiCall("POST", listOf("tasks"), 201)
        UsageAnalytics.screen("session")
        assertTrue(sent.isEmpty())
    }

    @Test fun namesCoreWritesCountsTheRestAndReportsFailures() {
        UsageAnalytics.sink = { name, params -> sent += name to params }
        UsageAnalytics.apiCall("POST", listOf("sessions", "AbC123XyZ", "turns", "current-work-routing"), 200)
        UsageAnalytics.apiCall("POST", listOf("auth", "google", "exchange"), 200)
        UsageAnalytics.apiCall("PATCH", listOf("sessions", "AbC123XyZ"), 200)
        UsageAnalytics.apiCall("GET", listOf("sessions"), 200)
        UsageAnalytics.apiCall("POST", listOf("sessions"), 500)
        assertEquals(listOf(
            "message_send" to emptyMap<String, Any>(),
            "login" to mapOf("method" to "google"),
            "api_write" to mapOf("method" to "PATCH", "endpoint" to "/sessions/:id"),
            "api_error" to mapOf("method" to "POST", "endpoint" to "/sessions", "status" to 500),
        ), sent)
    }

    @Test fun scrubsIdsAndSlugs() {
        assertEquals("/sessions/:id/pin", UsageAnalytics.endpointPattern(listOf("sessions", "5f0c9a2e-1b2c-4d3e-8f90-123456789abc", "pin")))
        assertEquals("/wiki/spaces/:id/articles/:id", UsageAnalytics.endpointPattern(listOf("wiki", "spaces", "AbC", "articles", "acme-merger")))
    }

    private val server = MockWebServer()
    @After fun stopServer() = server.shutdown()

    @Test fun postsOneMeasurementProtocolEvent() {
        server.enqueue(MockResponse().setResponseCode(204))
        server.start()
        MeasurementProtocolSender("G-TEST123", "secret", "client-1", "android", "1.2.3", sessionId = 42,
            endpoint = server.url("/mp/collect").toString())("task_start", mapOf("n" to 1))
        val request = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("G-TEST123", request.requestUrl!!.queryParameter("measurement_id"))
        assertEquals("secret", request.requestUrl!!.queryParameter("api_secret"))
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("client-1", body["client_id"]!!.jsonPrimitive.content)
        val event = body["events"]!!.jsonArray.single().jsonObject
        assertEquals("task_start", event["name"]!!.jsonPrimitive.content)
        val params = event["params"]!!.jsonObject
        assertEquals("android", params["platform"]!!.jsonPrimitive.content)
        assertEquals("42", params["session_id"]!!.jsonPrimitive.content)
        assertEquals("1", params["n"]!!.jsonPrimitive.content)
    }
}
