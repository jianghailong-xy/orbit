package io.orbitd.android.reader

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.time.Instant

/**
 * Emulator frames of the session panel's Sandboxes row (docs/sandbox-design.md §9; web SessionSandboxesStrip, OrbitKit
 * SessionSandboxesBand), drawn from the captured apiserver answers in `sandboxPayloads.json` — the byte-for-byte copy of
 * `src/web/src/test/sandboxPayloads.json` that `SandboxesTrayTest` pins. Each fold case of the web test and the opened
 * list, light and dark. Saved into the app's files under `sandbox-shots/`, taken out with `run-as`.
 */
class SandboxesShotsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private val fixture: JsonObject by lazy {
        Wire.json.parseToJsonElement(instrumentation.context.assets.open("sandboxPayloads.json").use {
            it.readBytes().decodeToString()
        }).jsonObject
    }
    private fun rows(key: String) = fixture[key]!!.jsonArray.map { it.jsonObject }
    private val sessionId get() = fixture["sessions"]!!.jsonObject.keys.first()
    private val running get() = rows("list").single { it["diskGiB"]!!.jsonPrimitive.int == 10 }
    private val others get() = rows("accountList").single { it["diskGiB"]!!.jsonPrimitive.int == 15 }
    private val terminal get() = rows("accountList").single { it["diskGiB"]!!.jsonPrimitive.int == 5 }
    private fun forSession(row: JsonObject) =
        JsonObject(row + ("runsForSessionId" to kotlinx.serialization.json.JsonPrimitive(sessionId)))
    private val capturedNow: Instant get() = Instant.parse(running["createdAt"]!!.jsonPrimitive.content).plusSeconds(60)

    private class FakeDoor(private val answer: List<JsonObject>?) : SandboxDoor {
        override suspend fun list(): List<JsonObject>? = answer
        override suspend fun stop(id: String) {}
    }

    private fun show(dark: Boolean, answer: List<JsonObject>?, clock: () -> Instant = { capturedNow }) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column { SandboxesTray(FakeDoor(answer), sessionId, clock = clock) }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private val themes get() = listOf(false to "light", true to "dark")

    @Test fun shots() {
        // The activity's own first frame can land after a setContent made right at launch: let it settle before drawing ours.
        compose.waitForIdle(); SystemClock.sleep(3_000)
        for ((dark, name) in themes) {
            // One running (its purpose) and one stopped, folded with "1 running" and the spinner.
            show(dark, rows("list"))
            capture("folded-one-running-$name", "sandboxes-tray:row")

            // Three running: the names take turns, newest first, with "3 running".
            show(dark, listOf(running, others, terminal).map(::forSession))
            capture("folded-three-running-$name", "sandboxes-tray:row")

            // None running: the one that stopped last is named, with no count and no mark.
            show(dark, rows("listAfterStop"))
            capture("folded-none-running-$name", "sandboxes-tray:row")

            // Deleted only: named, no count, no mark.
            val deleted = rows("listAfterDelete").filter { it["state"]!!.jsonPrimitive.content == "PURGED" }
            val purgedAt = Instant.parse(deleted.single()["purgedAt"]!!.jsonPrimitive.content)
            show(dark, deleted, clock = { purgedAt.plusSeconds(60) })
            capture("folded-deleted-only-$name", "sandboxes-tray:row")

            // The opened list: running first, then stopped, then deleted, with Stop on the running one only.
            show(dark, rows("listAfterDelete"))
            compose.waitUntil(20_000) {
                runCatching { compose.onNodeWithTag("sandboxes-tray:row").assertExists(); true }.getOrDefault(false)
            }
            // The row's own semantics carry the open action (clearAndSetSemantics); dispatch it directly rather than
            // clicking at coordinates.
            compose.onNodeWithTag("sandboxes-tray:row").performSemanticsAction(SemanticsActions.OnClick)
            capture("open-list-$name", "sandboxes-tray:list")
        }
    }

    /** Waits until the frame holds what it is meant to show ([tag]), then takes the whole screen, dialogs included. */
    private fun capture(name: String, tag: String) {
        compose.waitUntil(20_000) {
            runCatching { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() || error("no $tag") }.getOrDefault(false)
        }
        compose.waitForIdle()
        SystemClock.sleep(1_200)
        var bitmap: Bitmap? = null
        repeat(5) { if (bitmap == null) { bitmap = instrumentation.uiAutomation.takeScreenshot(); if (bitmap == null) SystemClock.sleep(1_000) } }
        val shot = bitmap ?: error("no screenshot for $name")
        val directory = File(compose.activity.filesDir, "sandbox-shots").also { it.mkdirs() }
        File(directory, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}
