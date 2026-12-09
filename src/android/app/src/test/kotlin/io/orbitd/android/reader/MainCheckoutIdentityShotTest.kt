package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.printToString
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * The missing-identity line and its form, drawn by the production row from a notice event shaped as the server writes it (the fixture's
 * GIT_IDENTITY_MISSING commit result plus the notice's `retry`), then through [transcriptRows] as the session reader reads it. Frames
 * land in `src/android/build/evidence/main-checkout-identity/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MainCheckoutIdentityShotTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val fixture by lazy {
        val file = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .map { File(it, "src/shared/src/main-checkout-git.fixture.json") }.first { it.isFile }
        Wire.json.parseToJsonElement(file.readText()).jsonObject
    }
    private val output by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/main-checkout-identity").also { it.mkdirs() }
    }

    private class Fake(val workspace: JsonObject) : MainCheckoutTransport {
        override suspend fun get(path: List<String>, query: List<Pair<String, String>>): JsonElement = workspace
        override suspend fun send(path: List<String>, method: HttpMethod, body: JsonObject?): JsonElement? = null
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        java.io.File(output, "$name-semantics.txt").writeText(compose.onRoot().printToString())
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun lineAndFormFromTheNoticeEvent() {
        val case = fixture["results"]!!.jsonArray.map { it.jsonObject }.first { it["name"]!!.jsonPrimitive.content == "GIT_IDENTITY_MISSING commit" }
        val notice = buildJsonObject {
            put("noticeKind", MainCheckout.NOTICE_RESULT); put("notice", case["text"]!!); put("result", case["result"]!!)
            put("retry", buildJsonObject {
                put("kind", "commit"); put("root", "/root/orbit")
                put("fingerprint", "mc1:62325fb4a1c0d3e5f6a7b8c9d0e1f2a3b4c5d6e7:27a2714bb42c00aee96da70da7154696ed3f0e90e9fa66183614c6e8fdc54ba8")
                put("files", JsonArray(listOf(JsonPrimitive("src/api/client.ts")))); put("message", "Add retry backoff")
            })
        }
        val row = transcriptRows(listOf(RunEvent("system", 5, notice))).single()
        val workspace = buildJsonObject { put("id", "ws-1"); put("mainCheckoutActions", true) }
        val model = MainCheckoutModel(Fake(workspace), "sess-1", CoroutineScope(Dispatchers.Unconfined)).also { it.bind("ws-1"); it.adoptWorkspace(workspace) }
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme { Surface(color = MaterialTheme.colorScheme.background) {
                    CompositionLocalProvider(LocalMainCheckout provides model) {
                        Column(Modifier.padding(16.dp)) {
                            Text("Added exponential backoff with jitter to the client and a test for the 429 path.", Modifier.padding(bottom = 14.dp))
                            MainCheckout.resultNotice(row.event.fields)?.let { MainCheckoutResultRow(it, MainCheckout.retryOf(row.event.fields), row.event.seq) }
                        }
                    }
                } }
            }
        }
        compose.waitForIdle()
        shot("01-line-and-form")
        compose.onNodeWithTag("main-checkout-identity-submit").performClick()
        compose.waitForIdle()
        shot("02-empty-email-refused")
    }
}
