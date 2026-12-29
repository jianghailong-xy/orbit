package io.orbitd.android.cards

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * PUBLIC_PREVIEW on a phone: the pending card, Make public through its own door over the real wire, and the answered line with what it
 * asked under View details. NATIVE frames land in `src/android/build/evidence/public-preview-android/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PublicPreviewCardTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val fixture = OwnerRequestFixture()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val id = OwnerRequestFixture.PREVIEW_ID
    private lateinit var store: OwnerRequestStore

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/public-preview-android").also { it.mkdirs() }
    }

    @Before fun setUp() {
        OwnerRequestSnoozes.reset(RuntimeEnvironment.getApplication())
        fixture.hold(OwnerRequestFixture.publicPreview())
        store = OwnerRequestStore(fixture.auth, runBlocking { fixture.signIn() }, scope)
        store.load(OwnerRequestStore.OPEN, OwnerRequestStore.ALL)
        compose.waitUntil(10_000) { store.state.value.find(id) != null }
    }
    @After fun tearDown() { scope.cancel(); runBlocking { fixture.auth.logout() }; fixture.close() }

    private fun show(content: @Composable () -> Unit) {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Surface(color = MaterialTheme.colorScheme.background) { content() }
        } } }
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        File(output, "$name-semantics.txt").writeText(compose.onRoot(useUnmergedTree = true).printToString())
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Composable private fun Card(id: String) {
        val state by store.state.collectAsState()
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            state.find(id)?.let { OwnerRequestInConversation(it, store, { "mac-mini" }, {}) }
        }
    }

    private fun tag(part: String) = compose.onNodeWithTag("owner-request:$id:$part", useUnmergedTree = true)

    @Test fun makePublicUsesItsOwnDoorAndTheAnsweredLineKeepsTheReason() {
        val why = store.state.value.find(id)!!.why
        show { Card(id) }
        tag("kind").assertTextEquals("PUBLIC PREVIEW")
        compose.onNodeWithText(why, useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Make public", useUnmergedTree = true).assertExists()
        tag("primary").assertIsEnabled()
        tag("decline").assertIsEnabled()
        shot("pending")

        tag("primary").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("owner-request:$id:outcome", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(listOf("/api/owner-requests/$id/confirm-public-preview"), fixture.posts().map { it.path })
        tag("outcome").assertTextEquals("Public preview approved")
        compose.onAllNodesWithText(why, useUnmergedTree = true).assertCountEquals(0)
        tag("details-toggle").performClick()
        compose.onNodeWithText(why, useUnmergedTree = true).assertExists()
        shot("answered")
    }

    @Test fun declineUsesTheOrdinaryDoor() {
        show { Card(id) }
        tag("decline").performClick()
        tag("reason").performTextInput("Not yet")
        tag("decline-send").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("owner-request:$id:outcome", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(listOf("/api/owner-requests/$id/decline"), fixture.posts().map { it.path })
    }
}
