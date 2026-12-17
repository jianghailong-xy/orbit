package io.orbitd.android.directory

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SandboxQueueShotDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun capturesQueuedSessionList() {
        val queued = Wire.json.decodeFromString<DirectorySession>("""{"id":"queued","title":"Swift core on Linux before landing","phase":"IDLE","released":false,"status":"AWAITING_INPUT","runState":"AWAITING_INPUT","waitingOn":"WAKE","sandboxQueued":true,"recapText":"Added a pre-land Swift core check"}""")
        val idle = queued.copy(id = "idle", title = "Sandbox checkout seed state", waitingOn = null,
            sandboxQueued = false, recapText = "Checked the sandbox checkout.")
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.statusBarsPadding()) {
                            Text("Sessions", Modifier.padding(16.dp), style = MaterialTheme.typography.titleLarge)
                            HorizontalDivider()
                            SessionRow(queued, null, {}) {}
                            HorizontalDivider()
                            SessionRow(idle, null, {}) {}
                        }
                    }
                }
            }
        }
        compose.onNodeWithText("Sandbox waiting for room").assertExists()
        compose.onNodeWithTag("session-state-icon:SANDBOX_QUEUED", useUnmergedTree = true).assertExists()
        compose.waitForIdle()
        val instrument = InstrumentationRegistry.getInstrumentation()
        SystemClock.sleep(2000)
        compose.onNodeWithText("Sandbox waiting for room").assertExists()
        val app = compose.onRoot().captureToImage().asAndroidBitmap()
        File(instrument.targetContext.filesDir, "sandbox-queued.png").outputStream().use {
            check(app.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
        val full = checkNotNull(instrument.uiAutomation.takeScreenshot())
        File(instrument.targetContext.filesDir, "sandbox-queued-device.png").outputStream().use {
            check(full.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
        full.recycle()
    }
}
