package io.orbitd.android.reader

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.cards.OrbitEventLine
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.OrbitEvent
import io.orbitd.android.core.cards.OrbitEventKind
import io.orbitd.android.core.cards.OrbitEventTone
import io.orbitd.android.core.cards.SessionSandbox
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.SettingsScreen
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.time.Duration
import java.time.Instant

/**
 * Emulator frames of Windows sandboxes (docs/mocks/windows-sandbox-native): the session panel's Sandboxes row, Settings →
 * Sandboxes and the transcript's sandbox card, drawn by the production composables from `sandboxWindowsPayloads.json` — the
 * byte-for-byte copy of `src/web/src/test/sandboxWindowsPayloads.json`, which a real apiserver answered — and Stop's
 * question on both. The capture's times are moved to now, so "1h 45m left" reads as captured. Saved into the app's files
 * under `windows-sandbox-shots/`, taken out with `run-as`. Light and dark are separate runs (see SandboxesShotsDeviceTest).
 */
class WindowsSandboxShotsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private val capture: JsonObject by lazy {
        var text = instrumentation.context.assets.open("sandboxWindowsPayloads.json").use { it.readBytes().decodeToString() }
        val asOf = Instant.parse(Wire.json.parseToJsonElement(text).jsonObject["runningAndQueued"]!!.jsonObject["usage"]!!
            .jsonObject["asOf"]!!.jsonPrimitive.content)
        val shift = Duration.between(asOf, Instant.now())
        text = Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z""").replace(text) { Instant.parse(it.value).plus(shift).toString() }
        Wire.json.parseToJsonElement(text).jsonObject
    }
    private val sessionId get() = capture["sessionId"]!!.jsonPrimitive.content
    private fun scene(name: String) = capture[name]!!.jsonObject
    private fun session(scene: String) = scene(scene)["session"]!!.jsonArray.map { it.jsonObject }

    private class FakeDoor(private val answer: List<JsonObject>) : SandboxDoor {
        override suspend fun list(): List<JsonObject> = answer
        override suspend fun stop(id: String) {}
    }

    /** Settings' reads, answered from one scene of the capture; every write is refused, so nothing a shot presses lands. */
    private class CapturedApi(private val scene: JsonObject) : OrbitApi {
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val path = request.path.joinToString("/")
            val body = when {
                request.method.name != "GET" -> return ApiResponse(409, "{}".encodeToByteArray())
                path == "users/me" -> """{"id":"u1","email":"owner@example.test","name":"Owner","sandboxesAvailable":true,"preferences":{"sandboxesEnabled":true}}"""
                path == "sandboxes/account" -> scene["all"]!!.jsonObject["items"]!!.toString()
                path == "sandboxes/usage" -> scene["usage"]!!.toString()
                else -> "[]"
            }
            return ApiResponse(200, body.encodeToByteArray())
        }
    }

    /** The account the page reads as: a handle no request ever reaches a server with (the API above answers them all). */
    private fun handle(): SessionHandle = SessionHandle::class.java.getDeclaredConstructor(AccountKey::class.java)
        .apply { isAccessible = true }.newInstance(AccountKey("https://fixture.test", "u1"))

    private fun show(dark: Boolean, content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize().safeDrawingPadding()) { content() } }
            }
        }
        compose.waitForIdle()
    }

    @Test fun panelLight() { panel(dark = false) }
    @Test fun panelDark() { panel(dark = true) }
    @Test fun settingsLight() { settings(dark = false) }
    @Test fun settingsDark() { settings(dark = true) }
    @Test fun transcriptLight() { transcript(dark = false) }
    @Test fun transcriptDark() { transcript(dark = true) }

    private fun settle() { compose.waitForIdle(); SystemClock.sleep(3_000) }

    private fun panel(dark: Boolean) {
        val name = if (dark) "dark" else "light"
        settle()
        for ((scene, label) in listOf("runningAndQueued" to "running-queued", "resettingAndStopping" to "resetting-stopping")) {
            // A key per scene, so the row's saved open state does not carry over from the scene before.
            show(dark) { androidx.compose.runtime.key(scene) { Column { SandboxesTray(FakeDoor(session(scene)), sessionId) } } }
            capture("panel-$label-folded-$name", "sandboxes-tray:row")
            compose.onNodeWithTag("sandboxes-tray:row").performSemanticsAction(SemanticsActions.OnClick)
            capture("panel-$label-$name", "sandboxes-tray:list")
            if (scene == "runningAndQueued") {
                val running = session(scene).first { it["state"]!!.jsonPrimitive.content == "RUNNING" }["id"]!!.jsonPrimitive.content
                compose.onNodeWithTag("sandbox-row:$running:stop").performClick()
                capture("panel-stop-confirm-$name", "sandbox-stop-dialog")
            }
        }
    }

    private fun settings(dark: Boolean) {
        val name = if (dark) "dark" else "light"
        settle()
        for ((scene, label) in listOf("runningAndQueued" to "running-queued", "resettingAndStopping" to "resetting-stopping")) {
            val api = ManagementApi(CapturedApi(scene(scene)), handle())
            show(dark) { androidx.compose.runtime.key(scene) {
                SettingsScreen(api, OrbitRoute(Destination.SETTINGS, "sandboxes"), 0, open = {}, back = {}, logout = {},
                    changed = {}, workspaceDeleted = {}, deviceAlerts = { true }, notifications = {}, about = {})
            } }
            val active = scene(scene)["active"]!!.jsonObject["items"]!!.jsonArray.map { it.jsonObject }
            // Running and pending lists what runs or is on its way and has a share this month: the running one is there.
            val first = active.first { it["state"]!!.jsonPrimitive.content != "QUEUED" }["id"]!!.jsonPrimitive.content
            capture("settings-$label-top-$name", null, text = "Running and pending")
            compose.onNodeWithTag("sandbox-active:$first").performScrollTo()
            capture("settings-$label-running-$name", "sandbox-active:$first")
            compose.onAllNodesWithText("All sandboxes").onFirst().performScrollTo().performClick()
            val last = scene(scene)["all"]!!.jsonObject["items"]!!.jsonArray.last().jsonObject["id"]!!.jsonPrimitive.content
            compose.waitUntil(20_000) { compose.onAllNodesWithTag("sandbox-history:$last").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("sandbox-history:$last").performScrollTo()
            capture("settings-$label-history-$name", "sandbox-history:$last")
            if (scene == "runningAndQueued") {
                val running = active.first { it["state"]!!.jsonPrimitive.content == "RUNNING" }["id"]!!.jsonPrimitive.content
                compose.onNodeWithTag("sandbox-active:$running").performScrollTo()
                compose.onAllNodes(hasText("Stop") and hasAnyAncestor(hasTestTag("sandbox-active:$running"))).onFirst().performClick()
                capture("settings-stop-confirm-$name", null, text = "Stop this sandbox?")
            }
        }
    }

    private fun transcript(dark: Boolean) {
        val name = if (dark) "dark" else "light"
        settle()
        val running = session("runningAndQueued").first { it["state"]!!.jsonPrimitive.content == "RUNNING" }
        val resetting = session("resettingAndStopping").first { it["state"]!!.jsonPrimitive.content == "STOPPING" && it["stopReason"]!!.jsonPrimitive.content == "null" }
        val stopping = session("resettingAndStopping").first { it["state"]!!.jsonPrimitive.content == "STOPPING" && it["stopReason"]!!.jsonPrimitive.content != "null" }
        val purged = session("runningAndQueued").first { it["state"]!!.jsonPrimitive.content == "PURGED" }
        // The running notice sandbox-sweep.ts writes, read against each later state the session's list holds for it.
        fun notice(row: JsonObject, digest: Boolean = false): String {
            val text = { key: String -> row[key]?.jsonPrimitive?.content?.takeIf { it != "null" } }
            val pin = if (digest) " (${text("imageDigest")})" else ""
            return "Sandbox ${text("id")} is running, ${text("imageRef")}$pin, until ${text("stopsAt") ?: text("createdAt")}."
        }
        val cases = listOf(
            Triple("Running", notice(running, digest = true), null),
            Triple("Resetting (no stop reason)", notice(resetting), SessionSandbox.of(resetting)),
            Triple("Stopping (stopped by an agent)", notice(stopping), SessionSandbox.of(stopping)),
            Triple("Stopped and discarded", notice(purged), SessionSandbox.of(purged)),
        )
        show(dark) {
            Column(Modifier.padding(12.dp).testTag("transcript-cards"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                cases.forEach { (label, text, live) ->
                    val parsed = OrbitEvent.parseWrittenNotice(text) { live }
                    Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OrbitEventLine(note = text, ts = null, titleText = parsed?.title, named = parsed?.summary,
                        tone = parsed?.tone ?: OrbitEventTone.NEUTRAL, kind = parsed?.kind ?: OrbitEventKind.ORBIT,
                        facts = parsed?.facts.orEmpty())
                }
            }
        }
        capture("transcript-card-$name", "transcript-cards")
        // Its facts, opened: the last card's Status line.
        compose.onAllNodesWithText("Details").onLast().performClick()
        capture("transcript-card-open-$name", null, text = "Status")
    }

    /** Waits until the frame holds what it is meant to show ([tag] or [text]), then takes the whole screen, dialogs included. */
    private fun capture(name: String, tag: String?, text: String? = null) {
        compose.waitUntil(20_000) {
            runCatching {
                if (tag != null) compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
                else compose.onAllNodesWithText(text!!).fetchSemanticsNodes().isNotEmpty()
            }.getOrDefault(false)
        }
        compose.waitForIdle()
        SystemClock.sleep(1_200)
        var bitmap: Bitmap? = null
        repeat(5) { if (bitmap == null) { bitmap = instrumentation.uiAutomation.takeScreenshot(); if (bitmap == null) SystemClock.sleep(1_000) } }
        val shot = bitmap ?: error("no screenshot for $name")
        val directory = File(compose.activity.filesDir, "windows-sandbox-shots").also { it.mkdirs() }
        File(directory, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}
