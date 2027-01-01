package io.orbitd.android.cards

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Native Compose frames of EvidenceReceiptCard (light and dark, folded and expanded, with and without files). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h840dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class EvidenceReceiptShotsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun card(key: String, source: JsonObject) = InteractionCard(key, CardFamily.EVIDENCE,
        EvidenceDecisionReceipt.heading(source), source, "s1",
        objectId = source.text("taskId") ?: "t1", binding = source.text("evidenceRevision") ?: "1", status = "Recorded")

    private fun renderAndCapture(darkTheme: Boolean, name: String) {
        val note = "Verified commit 1d9b54f71e (branch orbit/task-reclaim-failed-task-sessions-when-s-b2acd0) against all six acceptance criteria: " +
            "reclaimFailedTaskSessions files only open released unretried FAILED task work runs in Completed while preserving transcripts; " +
            "wired into fresh-run start (including crash-recovery and replaceRefusedRun), CANCELLED update, and terminal transitions."
        val agentConfirm = buildJsonObject {
            put("taskId", JsonPrimitive("t1"))
            put("title", JsonPrimitive("Reclaim failed task sessions when superseded, settled, deleted, or handled by creator"))
            put("evidenceRevision", JsonPrimitive("1"))
            put("decision", JsonPrimitive("CONFIRM"))
            put("decidedAt", JsonPrimitive("2026-12-06T17:43:39.243Z"))
            put("decidedByType", JsonPrimitive("AGENT"))
            put("note", JsonPrimitive(note))
        }
        val folded = card("receipt:EVIDENCE:t1:folded", agentConfirm)
        val expanded = card("receipt:EVIDENCE:t1:expanded", agentConfirm)
        val sendBackWithFiles = card("receipt:EVIDENCE:t2:1", buildJsonObject {
            put("taskId", JsonPrimitive("t2"))
            put("title", JsonPrimitive("P4.3 keyboard windows"))
            put("evidenceRevision", JsonPrimitive("1"))
            put("decision", JsonPrimitive("SEND_BACK"))
            put("decidedAt", JsonPrimitive("2026-11-02T07:00:00.000Z"))
            put("decidedByType", JsonPrimitive("USER"))
            put("note", JsonPrimitive("Firefox is missing."))
            put("citesFiles", JsonPrimitive(true))
        })
        val app = compose.activity.application as OrbitApplication
        val handle = SessionHandle::class.java.getConstructor(AccountKey::class.java).newInstance(AccountKey("https://orbit.test/", "u1"))
        val files = EvidenceFilesStore(app.session, handle, CoroutineScope(Dispatchers.Unconfined), mutableStateOf(null))

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = darkTheme) {
                    Surface(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalEvidenceFiles provides files) {
                            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                Text("Agent confirm · folded (default)", style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                                EvidenceReceiptCard(folded)

                                Text("Agent confirm · expanded", style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                                EvidenceReceiptCard(expanded)

                                Text("Owner send back · with files", style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                                EvidenceReceiptCard(sendBackWithFiles)
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("${expanded.key}:note-toggle", useUnmergedTree = true).performClick()
        compose.waitForIdle()

        capture(name)
    }

    private fun capture(name: String) {
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/evidence-receipt").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        assertTrue(view.width > 0 && view.height > 0)
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun captureLight() = renderAndCapture(darkTheme = false, name = "evidence-receipt-light")
    @Test fun captureDark() = renderAndCapture(darkTheme = true, name = "evidence-receipt-dark")

    private fun renderRecords(darkTheme: Boolean, name: String) {
        fun record(n: Int, title: String, at: String, decision: String = "CONFIRM") = card("receipt:EVIDENCE:r$n:1", buildJsonObject {
            put("taskId", JsonPrimitive("r$n"))
            put("title", JsonPrimitive(title))
            put("evidenceRevision", JsonPrimitive("1"))
            put("decision", JsonPrimitive(decision))
            put("decidedAt", JsonPrimitive(at))
            put("decidedByType", JsonPrimitive("AGENT"))
            put("note", JsonPrimitive("I checked the raw logs myself."))
            put("citesFiles", JsonPrimitive(true))
        })
        val merge = "Merge main again, keep both ledger entries, and renumber the machine move migration past"
        val run = listOf(record(0, "Draw the board", "2026-12-21T05:02:00.000Z"), record(1, "$merge 2340", "2026-12-22T05:02:00.000Z"),
            record(2, "$merge 2354", "2026-12-22T14:08:50.000Z"), record(3, "$merge 2375", "2026-12-22T20:08:50.000Z"),
            record(4, "Merge main with the Antigravity hook trust model, keeping both Prisma models", "2026-12-23T06:44:00.000Z", "SEND_BACK"))
        val app = compose.activity.application as OrbitApplication
        val handle = SessionHandle::class.java.getConstructor(AccountKey::class.java).newInstance(AccountKey("https://orbit.test/", "u1"))
        val files = EvidenceFilesStore(app.session, handle, CoroutineScope(Dispatchers.Unconfined), mutableStateOf(null))
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = darkTheme) {
                    Surface(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalEvidenceFiles provides files) { Box(Modifier.padding(16.dp)) { DecisionRecordsCard(run) } }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(run[2].key, useUnmergedTree = true).performClick()
        compose.waitForIdle()
        capture(name)
    }

    @Test fun captureRecordsLight() = renderRecords(darkTheme = false, name = "decision-records-light")
    @Test fun captureRecordsDark() = renderRecords(darkTheme = true, name = "decision-records-dark")
}
