package io.orbitd.android.cards

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A SECRET request asking for two keys (docs/mocks/owner-request-multi-secret/board.html) as the conversation that asked draws it:
 * one card with a field per key, Provide disabled until both are filled (typed or saved), one `{keys}` press by the filed names, then
 * on its way, a failed key, and the delivered line. Each state is drawn by the production composable over the real wire, and written
 * under `src/android/build/evidence/owner-request-multi-secret-android/` beside its semantics tree.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class OwnerRequestMultiSecretTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val fixture = OwnerRequestFixture()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var store: OwnerRequestStore
    private val id = OwnerRequestFixture.KEY_PAIR_ID
    private val tag = "owner-request:$id"
    private val typed = "AKIA-canary-0123456789"

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/owner-request-multi-secret-android").also { it.mkdirs() }
    }

    @Before fun setUp() {
        OwnerRequestSnoozes.reset(RuntimeEnvironment.getApplication())
        fixture.savedSecrets = """[{"id":"a1","label":"r2-backup-id"},{"id":"a2","label":"r2-backup-secret"},{"id":"a3","label":"openai"}]"""
        fixture.hold(OwnerRequestFixture.keyPair())
        load()
    }
    @After fun tearDown() { scope.cancel(); runBlocking { fixture.auth.logout() }; fixture.close() }

    private fun load() {
        if (::store.isInitialized) store.load(OwnerRequestStore.OPEN, OwnerRequestStore.ALL)
        else {
            store = OwnerRequestStore(fixture.auth, runBlocking { fixture.signIn() }, scope)
            store.load(OwnerRequestStore.OPEN, OwnerRequestStore.ALL)
        }
        compose.waitUntil(10_000) { store.state.value.find(id) != null }
    }

    private fun show(dark: Boolean = false) {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = dark) {
            Surface(color = MaterialTheme.colorScheme.background) { Card() }
        } } }
        compose.waitForIdle()
    }

    @Composable private fun Card() {
        val state by store.state.collectAsState()
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
            state.find(id)?.let { OwnerRequestInConversation(it, store, { "HPC" }, {}, discuss = {}) }
        }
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

    private fun node(t: String) = compose.onNodeWithTag(t, useUnmergedTree = true)
    private fun primary() = compose.onNodeWithTag("$tag:primary")
    /** A text drawn inside the node tagged [t]: a box's text sits on its children, not on the box. */
    private fun says(t: String, words: String) =
        compose.onNode(hasText(words, substring = true) and hasAnyAncestor(hasTestTag(t)), useUnmergedTree = true).assertExists()

    /** Serves [row] and waits for the store to hold it: the reload is asynchronous, and the old row is found at once. */
    private fun replace(row: JsonObject) {
        fixture.hold(row); load()
        val state = row["state"]?.jsonPrimitive?.content ?: "PENDING"
        val grant = (row["secretGrant"] as? JsonObject)?.get("state")?.jsonPrimitive?.content
        compose.waitUntil(10_000) { store.state.value.find(id)?.let { it.state == state && it.secretGrant?.state == grant } == true }
        compose.waitForIdle()
    }

    @Test fun oneCardTwoKeysProvideWaitsForBothAndSendsThemTogether() {
        show()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("$tag:key:0:saved:a2", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, compose.onAllNodesWithTag("$tag:keys", useUnmergedTree = true).fetchSemanticsNodes().size)
        node("$tag:key:0").assertExists(); node("$tag:key:1").assertExists()
        says("$tag:delivered-to", "Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY")
        node("$tag:notice").assertTextEquals("Goes straight to HPC. Orbit keeps these keys out of this conversation and away from the agent; " +
            "only commands the agent runs with them can use them. Use keys you can revoke.")
        compose.onNodeWithText("Provide 2 keys", useUnmergedTree = true).assertExists()
        primary().assertIsNotEnabled()
        shot("multi-secret-empty")

        node("$tag:key:0:secret").performTextInput(typed)
        compose.waitForIdle()
        primary().assertIsNotEnabled()
        node("$tag:key:0:ready").assertExists()
        assertTrue(compose.onAllNodesWithTag("$tag:key:1:ready", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        node("$tag:key:1:saved:a2").performClick()
        compose.waitForIdle()
        node("$tag:key:1:using-saved").assertTextEquals("Using saved “r2-backup-secret”")
        primary().assertIsEnabled()
        shot("multi-secret-ready")

        primary().performClick()
        compose.waitUntil(10_000) { fixture.posts().isNotEmpty() }
        val post = fixture.posts().single()
        assertEquals("/api/owner-requests/$id/secret", post.path)
        assertEquals(buildJsonObject { putJsonArray("keys") {
            addJsonObject { put("name", "Access key ID"); put("value", typed) }
            addJsonObject { put("name", "Secret access key"); put("savedSecretId", "a2") }
        } }, Json.parseToJsonElement(post.body))
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("$tag:on-its-way", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        node("$tag:on-its-way").assertTextEquals("2 keys are on their way to HPC.")
        assertTrue(compose.onAllNodes(hasText(typed, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        shot("multi-secret-on-its-way")
    }

    @Test fun aFailedKeyDeliversNeitherAndTheDeliveredLineNamesBoth() {
        val grant = { state: String, extra: JsonObjectBuilder.() -> Unit -> buildJsonObject {
            put("state", state); put("exposure", "ENV"); put("expiresAt", Instant.now().plusSeconds(7 * 86_400).toString())
            put("runnerOnline", true); put("keyCount", 2); extra()
        } }
        // While the runner drops the key it did receive, the card already says which failed, and takes no keys yet.
        replace(JsonObject(OwnerRequestFixture.keyPair() + mapOf("secretGrant" to grant("REMOVING") {
            put("endReason", "DELIVERY_FAILED"); put("removalNote", "The runner could not hold the key."); put("failedKey", "R2_SECRET_ACCESS_KEY")
        })))
        show()
        says("$tag:failed", "R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered")
        says("$tag:failed", "The runner could not hold the key. You can enter both again once HPC confirms the one it received is gone.")
        assertTrue(compose.onAllNodesWithTag("$tag:key:0", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        primary().assertIsNotEnabled()
        shot("multi-secret-failed-removing")

        replace(JsonObject(OwnerRequestFixture.keyPair() + mapOf("secretGrant" to grant("REMOVED") {
            put("endReason", "DELIVERY_FAILED"); put("removalNote", "The runner could not hold the key."); put("failedKey", "R2_SECRET_ACCESS_KEY")
        })))
        show()
        // The saved secrets load beside the card: the inputs come back with their chips, as the board draws them.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("$tag:key:1:saved:a2", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        says("$tag:failed", "R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered")
        says("$tag:failed", "The runner could not hold the key. Enter both again.")
        node("$tag:key:0").assertExists(); node("$tag:key:1").assertExists()
        primary().assertIsNotEnabled()
        shot("multi-secret-failed")

        replace(JsonObject(OwnerRequestFixture.keyPair() + buildJsonObject {
            put("state", "DONE"); put("resolvedAt", Instant.now().minusSeconds(60).toString()); put("resolvedByUserId", "u")
            put("secretGrant", grant("ACTIVE") { put("deliveredAt", Instant.now().minusSeconds(60).toString()) })
        }))
        show()
        node("$tag:outcome").assertTextEquals("Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY")
        compose.onNodeWithText("Keys are in · expires", substring = true, useUnmergedTree = true).assertExists()
        shot("multi-secret-delivered")
        show(dark = true)
        shot("multi-secret-delivered-dark")
    }
}
