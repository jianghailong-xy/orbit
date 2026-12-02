package io.orbitd.android.schedule

import android.graphics.Bitmap
import android.graphics.Canvas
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
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.schedule.ScheduleCard
import io.orbitd.android.core.schedule.ScheduleRunView
import io.orbitd.android.core.schedule.ScheduleView
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.serialization.json.Json
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A guard's diagnostic commands on an Android phone (docs/condition-triggers-design.md §7): the create card's "Its runs may run" line
 * under the probe command, the widen card for new diagnostic commands, and a condition run's Refused line. Each is drawn by the
 * production composable from the server's JSON and written under `src/android/build/evidence/diagnostics-android/<theme>/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class DiagnosticsShotsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val rule = """{"kind":"WHEN","conditionId":"c-guard","runsPerWeek":3,"condition":{"text":"Raw used above 90%",
        "command":"ceph df -f json | jq .stats.total_used_raw_ratio","compare":{"op":"GT","value":90},"holdSeconds":600,
        "rearm":{"op":"LT","value":85},"intervalSeconds":300,"unit":"%","timeoutSeconds":20,"repeatSeconds":null},
        "diagnosticCommands":["ceph -s","ceph osd df"]}"""
    private val lines = """{"runsIn":{"workspaceId":"a1","workspaceName":"HPC","engine":"claude"},"may":{"accessLevel":"CHECK_ONLY"},
        "costs":{"runsPerWeek":3,"runLimitMinutes":30}}"""

    private val createCard = """{"id":"q-cap","kind":"CREATE","state":"PENDING","askedBy":"SESSION","createdAt":"2026-11-22T11:55:00Z",
        "title":"Ceph capacity guard","readBack":"Whenever Ceph's raw use goes above 90%, I look at what is using the space.",
        "when":{"rule":$rule,"condition":{"text":"Raw used above 90% for 10 min",
          "detail":"Fires again only after it drops below 85%. Checked every 5 min on workstation-gpu, no model.",
          "command":"ceph df -f json | jq .stats.total_used_raw_ratio",
          "diagnostics":{"label":"Its runs may run","commands":["ceph -s","ceph osd df"]}}},
        "runsIn":{"workspaceId":"a1","workspaceName":"HPC","engine":"claude"},"may":{"accessLevel":"CHECK_ONLY"},
        "costs":{"runsPerWeek":3,"runLimitMinutes":30},"today":{"key":"below-90","summary":"6.9%. Nothing to report."}}"""
    private val widenCard = """{"id":"q-diag","kind":"UPDATE","state":"PENDING","askedBy":"SESSION","scheduleId":"s-guard",
        "createdAt":"2026-11-22T11:58:00Z","title":"Ceph capacity guard","proposed":{"rule":$rule},
        "envelope":{"widens":["DIAGNOSTIC_COMMANDS"],"now":$lines,"asked":$lines}}"""
    // The schedule as approved: no diagnostic commands yet; the proposed rule above carries the two the session adds.
    private val approvedRule = rule.replace("[\"ceph -s\",\"ceph osd df\"]", "[]")
    private val schedule = """{"id":"s-guard","title":"Ceph capacity guard","rule":$approvedRule,"timezone":"UTC","workspaceId":"a1",
        "accessLevel":"CHECK_ONLY"}"""
    private val run = """{"id":"r-1","scheduleId":"s-guard","plannedAt":"2026-11-21T03:12:00.000Z","startedAt":"2026-11-21T03:12:20.000Z",
        "trigger":"CONDITION","state":"CHANGED","refusedCommands":["ceph osd purge 3","rm -rf /var/lib/ceph"]}"""

    private fun json(text: String) = Json.parseToJsonElement(text)
    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/diagnostics-android").also { it.mkdirs() }
    }

    private fun show(dark: Boolean, content: @Composable () -> Unit) {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = dark) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { Column(Modifier.padding(16.dp)) { content() } }
        } } }
        compose.waitForIdle()
    }

    private fun says(words: String) = assertTrue("on screen: $words",
        compose.onAllNodesWithText(words, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())

    private fun shot(theme: String, name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, theme).mkdirs()
        File(output, "$theme/$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun frames(dark: Boolean) {
        val theme = if (dark) "dark" else "light"
        show(dark) { ScheduleCreateCard(ScheduleCard.parse(json(createCard))!!) { ScheduledStore.PressResult.Done } }
        listOf("Raw used above 90%", "ceph df -f json | jq .stats.total_used_raw_ratio", "Its runs may run", "ceph -s", "ceph osd df").forEach(::says)
        shot(theme, "1-create-card")
        val sched = ScheduleView.parse(json(schedule))!!
        show(dark) { ScheduleEnvelopeCard(ScheduleCard.parse(json(widenCard))!!, sched.title, sched.rule) { ScheduledStore.PressResult.Done } }
        listOf("Let Ceph capacity guard run new diagnostic commands?", "No diagnostic commands", "ceph -s", "ceph osd df",
            "Keep the approved commands", "Allow").forEach(::says)
        shot(theme, "2-widen-card")
        show(dark) { ScheduleRunStrip(sched, ScheduleRunView.parse(json(run))!!) }
        says("Refused · ceph osd purge 3; rm -rf /var/lib/ceph")
        shot(theme, "3-run-refused")
    }

    @Test fun lightFrames() = frames(false)
    @Test fun darkFrames() = frames(true)
}
