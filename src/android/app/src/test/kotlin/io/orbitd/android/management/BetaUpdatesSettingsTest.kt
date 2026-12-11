package io.orbitd.android.management

import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitTheme
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Settings › General › Updates on Android (docs/runner-beta-updates-design.md): one Beta updates switch, the last group of the page,
 * off unless the account saved `true`, written alone as it moves.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BetaUpdatesSettingsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private var preferences = JsonObject(mapOf("defaultPermissionMode" to JsonPrimitive("auto")))
    private val writes = CopyOnWriteArrayList<JsonObject>()
    /** A server without a DeepSeek key, slow to answer: its notices grow the page above the row after the first frames. */
    private var slowServerWithoutDeepSeek = false

    private fun user() = buildJsonObject {
        put("id", "u1"); put("email", "owner@example.test"); put("name", "Owner"); put("preferences", preferences)
        put("translationAvailable", !slowServerWithoutDeepSeek)
        if (slowServerWithoutDeepSeek) put("promptOptimizerAvailable", false)
    }

    private fun stub() = object : OrbitApi {
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val body = when (request.path) {
                listOf("users", "me") -> { if (slowServerWithoutDeepSeek) delay(1500); user().toString() }
                listOf("users", "me", "preferences") -> {
                    val patch = Wire.json.parseToJsonElement(request.body!!.decodeToString()).jsonObject
                    writes += patch
                    preferences = JsonObject(preferences + patch)
                    user().toString()
                }
                else -> "[]"
            }
            return ApiResponse(200, body.encodeToByteArray())
        }
    }

    private fun open(route: OrbitRoute = OrbitRoute(Destination.SETTINGS, "sessions")) {
        val session = (compose.activity.application as OrbitApplication).session
        compose.waitUntil(60_000) { session.state.value is AuthState.SignedOut }
        runBlocking { session.login(ServerAddress.parse("https://fixture.test"), "owner@example.test", "fixture-password") }
        val api = ManagementApi(stub(), (session.state.value as AuthState.SignedIn).handle)
        compose.activityRule.scenario.onActivity { activity -> activity.setContent { OrbitTheme {
            SettingsScreen(api, route, 0, {}, {}, logout = {}, changed = {}, workspaceDeleted = {},
                deviceAlerts = { true }, notifications = {}, about = {})
        } } }
        compose.waitUntil(60_000) { compose.onAllNodes(hasText(SESSION_RECAPS) and isToggleable() and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
    }

    private val toggle get() = compose.onNode(hasText(BETA_UPDATES) and isToggleable())

    /** A runner's Beta updates… (RunnerBetaHeld.route) opens General at this row: the page scrolls it into view, and keeps it there
     * when the account arrives after the first frames and the DeepSeek notices push it down. */
    @Test fun theRowsAnchorScrollsThePageToItOnceTheAccountHasLoaded() {
        slowServerWithoutDeepSeek = true
        open(RunnerBetaHeld.route())
        // The whole row in view: its bounds, clipped to the page, as tall as the row itself.
        compose.waitUntil(10_000) { toggle.fetchSemanticsNode().let { it.boundsInRoot.height >= it.size.height - 1 } }
    }

    @Test fun theSwitchEndsThePageIsOffByDefaultAndIsWrittenAlone() {
        open()
        assertFalse("an untouched account", preferences.containsKey("acceptBetaUpdates"))
        toggle.performScrollTo().assertIsOff().assertIsEnabled()
        compose.onNodeWithText("Updates").assertExists()
        compose.onNodeWithText(BETA_UPDATES_HINT).assertExists()
        toggle.performClick()
        compose.waitUntil(60_000) { writes.isNotEmpty() }
        assertEquals(buildJsonObject { put("acceptBetaUpdates", true) }, writes.single())
        compose.waitUntil(60_000) { runCatching { toggle.assertIsOn() }.isSuccess }
        toggle.performClick()
        compose.waitUntil(60_000) { writes.size == 2 }
        assertEquals(buildJsonObject { put("acceptBetaUpdates", false) }, writes[1])
    }

    @Test fun anAccountThatTurnedItOnReadsOn() {
        preferences = JsonObject(preferences + ("acceptBetaUpdates" to JsonPrimitive(true)))
        open()
        toggle.performScrollTo().assertIsOn()
    }

    @Test fun onlyTrueTurnsItOn() {
        assertFalse(betaUpdatesEnabled(null))
        assertFalse(betaUpdatesEnabled(buildJsonObject { put("acceptBetaUpdates", "true") }))
        assertTrue(betaUpdatesEnabled(buildJsonObject { put("acceptBetaUpdates", true) }))
    }
}
