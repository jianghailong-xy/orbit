package io.orbitd.android.management

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.reader.SandboxesTray
import io.orbitd.android.reader.TranscriptRowView
import io.orbitd.android.reader.transcriptRows
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Duration
import java.time.Instant

/**
 * NATIVE frames, light and dark, of the macOS sandbox board's scenes (docs/mocks/macos-sandbox) on the production
 * composables, over what a real apiserver answered (`src/web/src/test/sandboxMacosPayloads.json`) with its times moved to
 * now. Written under `src/android/build/evidence/macos-sandbox/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h700dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MacosSandboxShotsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val repo: File by lazy {
        generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
    }
    private val capture: JsonObject by lazy {
        val text = File(repo, "src/web/src/test/sandboxMacosPayloads.json").readText()
        val asOf = Wire.json.parseToJsonElement(text).jsonObject["runningAndQueued"]!!.jsonObject["usage"]!!.jsonObject["asOf"]!!
        val shift = Duration.between(Instant.parse(asOf.jsonPrimitive.content), Instant.now())
        Wire.json.parseToJsonElement(Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z""").replace(text) {
            Instant.parse(it.value).plus(shift).toString()
        }).jsonObject
    }
    private fun scene(name: String) = capture[name]!!.jsonObject
    private val running get() = scene("runningAndQueued")["session"]!!.jsonArray.map { it.jsonObject }
        .single { it["state"]!!.jsonPrimitive.content == "RUNNING" }["id"]!!.jsonPrimitive.content

    private fun show(dark: Boolean, content: @Composable () -> Unit) {
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                OrbitTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() } }
            }
        }
        compose.waitForIdle()
    }

    /** The Activity's window, then a dialog's over it. */
    private fun shot(name: String, dark: Boolean) {
        compose.waitForIdle()
        val global = Class.forName("android.view.WindowManagerGlobal")
        val views = (global.getDeclaredField("mViews").apply { isAccessible = true }
            .get(global.getMethod("getInstance").invoke(null)) as List<*>).filterIsInstance<View>()
        val decor = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        decor.draw(canvas)
        views.filter { it !== decor && it.isAttachedToWindow && it.isShown && it.width > 0 }.forEach { view ->
            val at = view.layoutParams as? WindowManager.LayoutParams
            // A dialog's window sits in the middle, over a scrim the system draws.
            canvas.drawColor(0x52000000)
            canvas.save()
            canvas.translate((at?.x ?: 0) + (decor.width - view.width) / 2f, (at?.y ?: 0) + (decor.height - view.height) / 2f)
            view.draw(canvas)
            canvas.restore()
        }
        val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        assertTrue("$name is blank", pixels.distinct().size > 2)
        File(repo, "src/android/build/evidence/macos-sandbox").also { it.mkdirs() }
            .let { File(it, "$name-${if (dark) "dark" else "light"}.png") }
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun panel(name: String, scene: String, stop: Boolean = false) = listOf(false, true).forEach { dark ->
        val rows = scene(scene)["session"]!!.jsonArray.map { it.jsonObject }
        val door = object : SandboxDoor {
            override suspend fun list(): List<JsonObject> = rows
            override suspend fun stop(id: String) = Unit
        }
        show(dark) { Column(Modifier.padding(top = 16.dp)) { SandboxesTray(door, capture["sessionId"]!!.jsonPrimitive.content) } }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("sandboxes-tray:row").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("sandboxes-tray:row").performClick()
        if (stop) {
            compose.onNodeWithTag("sandbox-row:$running:stop").performClick()
            compose.onNodeWithText("Stopping this macOS sandbox deletes its files and installed programs.").assertExists()
        }
        shot(name, dark)
        show(dark) {}
    }

    @Test fun panelRunning() = panel("panel-running", "runningAndQueued")
    @Test fun panelResetting() = panel("panel-resetting", "resettingAndStopping")
    @Test fun panelStop() = panel("panel-stop", "runningAndQueued", stop = true)
    @Test fun panelLocked() = panel("panel-locked", "locked")

    @Test fun createRefused() = listOf(false, true).forEach { dark ->
        // The server's refusal as the runner prints it to the agent.
        val message = "The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again."
        val body = """{"code":"MACOS_HOST_UNAVAILABLE","message":"$message"}"""
        val rows = transcriptRows(listOf(
            RunEvent("tool_use", 2, Wire.json.parseToJsonElement("""{"id":"toolu_mac_create","name":"mcp__orbit__sandbox_create","input":{"kind":"macos",
                "profile":"macos26-dev","purpose":"Build OrbitKit on macOS 26","seed":"checkout","ttlMinutes":60}}""")),
            RunEvent("tool_result", 3, buildJsonObject {
                put("toolUseId", "toolu_mac_create")
                put("isError", true)
                put("content", "sandbox_create failed: POST /runner/sandboxes -> 503\n  refused: MACOS_HOST_UNAVAILABLE\n  what:    $message\n$body")
            }),
        ))
        show(dark) { Column(Modifier.padding(horizontal = 8.dp, vertical = 16.dp)) { rows.forEach { TranscriptRowView(it, { error("no full read") }, null, {}) } } }
        if (compose.onAllNodesWithText(message, substring = true).fetchSemanticsNodes().isEmpty()) compose.onAllNodes(hasClickAction())[0].performClick()
        compose.onAllNodesWithText(message, substring = true)[0].assertExists()
        shot("create-refused", dark)
        show(dark) {}
    }

    private var signed: SessionHandle? = null
    private fun signedIn(): SessionHandle = signed ?: run {
        val session = (compose.activity.application as OrbitApplication).session
        compose.waitUntil(60_000) { session.state.value is AuthState.SignedOut }
        runBlocking { session.login(ServerAddress.parse("https://fixture.test"), "alex@example.com", "fixture-password") }
        (session.state.value as AuthState.SignedIn).handle.also { signed = it }
    }

    private fun settings(name: String, scene: String, act: () -> Unit = {}) = listOf(false, true).forEach { dark ->
        val answers = scene(scene)
        val api = object : OrbitApi {
            override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
                val body = when (request.path.joinToString("/")) {
                    "users/me" -> """{"id":"u1","email":"alex@example.com","name":"Alex","sandboxesAvailable":true,"preferences":{"sandboxesEnabled":true}}"""
                    // Its one list, from the capture's two pages: a queued one is on the active page alone.
                    "sandboxes/account" -> JsonArray(listOf("active", "all").flatMap { answers[it]!!.jsonObject["items"]!!.jsonArray }
                        .distinctBy { it.jsonObject["id"] }).toString()
                    "sandboxes/usage" -> answers["usage"]!!.toString()
                    else -> "[]"
                }
                return ApiResponse(200, body.encodeToByteArray())
            }
        }
        val management = ManagementApi(api, signedIn())
        show(dark) {
            SettingsScreen(management, OrbitRoute(Destination.SETTINGS, "sandboxes"), 0, open = {}, back = {}, logout = {}, changed = {},
                workspaceDeleted = {}, deviceAlerts = { true }, notifications = {}, about = {})
        }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("sandbox-types").fetchSemanticsNodes().isNotEmpty() }
        act()
        shot(name, dark)
        show(dark) {}
    }

    private fun history() {
        compose.onNodeWithTag("sandboxes-all-toggle").performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Files deleted on", substring = true).fetchSemanticsNodes().isNotEmpty() }
    }

    @Config(qualifiers = "w411dp-h1500dp-xhdpi")
    @Test fun settingsRunning() = settings("settings-running", "runningAndQueued")

    @Config(qualifiers = "w411dp-h1500dp-xhdpi")
    @Test fun settingsResetting() = settings("settings-resetting", "resettingAndStopping")

    @Config(qualifiers = "w411dp-h1500dp-xhdpi")
    @Test fun settingsStop() = settings("settings-stop", "runningAndQueued") {
        compose.onNode(hasText("Stop") and hasClickAction() and hasAnyAncestor(hasTestTag("sandbox-active:$running"))).performClick()
        compose.onNodeWithText("It stops adding core-hours. Stopping this macOS sandbox deletes its files and installed programs.").assertExists()
    }

    @Config(qualifiers = "w411dp-h2400dp-xhdpi")
    @Test fun settingsHistory() = settings("settings-history", "runningAndQueued") { history() }

    @Config(qualifiers = "w411dp-h2400dp-xhdpi")
    @Test fun settingsLocked() = settings("settings-locked", "locked") { history() }
}
