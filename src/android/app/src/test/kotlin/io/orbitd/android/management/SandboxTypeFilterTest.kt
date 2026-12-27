package io.orbitd.android.management

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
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
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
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
 * Settings → Sandboxes narrowed to one type (docs/sandbox-design.md S39, docs/mocks/sandbox-type-filter), over what a real
 * apiserver answered for each type (`src/web/src/test/sandboxTypeFilterPayloads.json`) with its times moved to now. The frames,
 * light and dark, go under `src/android/build/evidence/sandbox-type-filter/`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1100dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SandboxTypeFilterTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val repo: File by lazy {
        generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
    }
    private val capture: JsonObject by lazy {
        val text = File(repo, "src/web/src/test/sandboxTypeFilterPayloads.json").readText()
        val asOf = Wire.json.parseToJsonElement(text).jsonObject["usage"]!!.jsonObject["asOf"]!!
        val shift = Duration.between(Instant.parse(asOf.jsonPrimitive.content), Instant.now())
        Wire.json.parseToJsonElement(Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z""").replace(text) {
            Instant.parse(it.value).plus(shift).toString()
        }).jsonObject
    }

    /** The server: [filters] false is one from before the filter, whose usage has no `byKind`; [echoes] false is one that
     *  ignores `kind` on the page. Pages hold [size] rows. */
    private inner class Server(val filters: Boolean = true, val echoes: Boolean = true, val size: Int = 50) : OrbitApi {
        val pages = mutableListOf<Map<String, String>>()
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val body = when (request.path.joinToString("/")) {
                "users/me" -> """{"id":"u1","email":"alex@example.com","name":"Alex","sandboxesAvailable":true,"preferences":{"sandboxesEnabled":true}}"""
                "sandboxes/account" -> capture["account"]!!.toString()
                "sandboxes/usage" -> (if (filters) capture["usage"]!! else JsonObject(capture["usage"]!!.jsonObject - "byKind")).toString()
                "sandboxes/account/page" -> {
                    val query = request.query.associate { it.first to it.second }.also(pages::add)
                    val page = (if (echoes) capture["byKind"]!!.jsonObject[query["kind"]]!!.jsonObject["all"]!! else capture["all"]!!).jsonObject
                    val from = query["cursor"]?.toInt() ?: 0
                    val items = page["items"]!!.jsonArray
                    val next = (from + size).takeIf { it < items.size }
                    JsonObject(page + ("items" to JsonArray(items.drop(from).take(size))) + ("nextCursor" to JsonPrimitive(next?.toString()))).toString()
                }
                else -> "[]"
            }
            return ApiResponse(200, body.encodeToByteArray())
        }
    }

    private var signed: SessionHandle? = null
    private fun signedIn(): SessionHandle = signed ?: run {
        val session = (compose.activity.application as OrbitApplication).session
        compose.waitUntil(60_000) { session.state.value is AuthState.SignedOut }
        runBlocking { session.login(ServerAddress.parse("https://fixture.test"), "alex@example.com", "fixture-password") }
        (session.state.value as AuthState.SignedIn).handle.also { signed = it }
    }

    private fun open(server: Server = Server(), dark: Boolean = false): Server {
        val management = ManagementApi(server, signedIn())
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                        SettingsScreen(management, OrbitRoute(Destination.SETTINGS, "sandboxes"), 0, open = {}, back = {}, logout = {}, changed = {},
                            workspaceDeleted = {}, deviceAlerts = { true }, notifications = {}, about = {})
                    }
                }
            }
        }
        compose.waitUntil(60_000) { shown("sandbox-types") && compose.onAllNodesWithText("Run the apiserver pg specs").fetchSemanticsNodes().isNotEmpty() }
        return server
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun tile(kind: String) = compose.onNodeWithTag("sandbox-type:$kind")
    private fun pick(kind: String) {
        tile(kind).performScrollTo().performClick()
        compose.waitUntil(60_000) { shown("sandboxes-all-count") || compose.onAllNodesWithText("sandbox yet.", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }
    private fun month(text: String) = compose.onNodeWithTag("sandboxes-hero-month").assertTextEquals(text)
    private fun hours(text: String) = compose.onNodeWithTag("sandboxes-hero-hours").assertTextEquals(text)
    private fun count(text: String) = compose.onNodeWithTag("sandboxes-all-count", useUnmergedTree = true).assertTextEquals(text)
    private fun ids(kind: String) = capture["byKind"]!!.jsonObject[kind]!!.jsonObject["all"]!!.jsonObject["items"]!!.jsonArray
        .map { it.jsonObject["id"]!!.jsonPrimitive.content }
    private fun rows(prefix: String) = compose.onAllNodes(SemanticsMatcher(prefix) { node ->
        node.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true
    }, useUnmergedTree = true).fetchSemanticsNodes().map { it.config[SemanticsProperties.TestTag].removePrefix(prefix) }

    @Test fun aTypeNarrowsEverythingBelowIt() {
        val server = open()
        month("December 2026 so far"); hours("57.04"); count("8")
        for (kind in listOf("LINUX", "WINDOWS", "ANDROID", "MACOS")) tile(kind).assertIsNotSelected()
        assertTrue(!shown("sandbox-types-all"))
        assertTrue("the types come under the switch", tile("LINUX").getUnclippedBoundsInRoot().top > compose.onNodeWithTag("sandboxes-enable").getUnclippedBoundsInRoot().bottom)
        assertTrue("and above the usage", tile("LINUX").getUnclippedBoundsInRoot().bottom < compose.onNodeWithTag("sandboxes-hero-month").getUnclippedBoundsInRoot().top)

        pick("MACOS")
        tile("MACOS").assertIsSelected()
        month("macOS · December 2026 so far"); hours("10"); count("4")
        compose.onNodeWithTag("sandboxes-running-now").assertTextContains("1 running now · 4 cores", substring = true)
        assertEquals(ids("MACOS").take(1), rows("sandbox-active:"))
        compose.onNode(hasText("3 core-hours") and hasAnyAncestor(hasTestTag("sandbox-active:${ids("MACOS").first()}")), useUnmergedTree = true).assertExists()
        compose.onNodeWithText("All macOS sandboxes").performScrollTo().performClick()
        assertEquals(ids("MACOS"), rows("sandbox-history-strip:"))

        // Another tile moves to it, its History with it; the same tile lets go of it.
        pick("LINUX")
        tile("MACOS").assertIsNotSelected()
        hours("46.24"); count("3")
        assertEquals(ids("LINUX"), rows("sandbox-history-strip:"))
        pick("LINUX")
        tile("LINUX").assertIsNotSelected()
        month("December 2026 so far"); hours("57.04"); count("8")

        pick("WINDOWS")
        compose.onNodeWithText("Show all types").performScrollTo().performClick()
        compose.waitForIdle()
        month("December 2026 so far"); count("8")
        assertTrue(!shown("sandbox-types-all"))
        assertEquals(setOf("MACOS", "LINUX", "WINDOWS"), server.pages.map { it["kind"] }.toSet())
    }

    @Test fun aTypeWithNoneSaysSoAndTheSwitchStillAsksAboutAll() {
        open()
        pick("ANDROID")
        hours("0")
        compose.onNodeWithTag("sandboxes-running-empty").assertTextEquals("No Android sandbox is running or starting.")
        assertTrue("nothing to open", !shown("sandboxes-all-toggle"))
        compose.onNodeWithTag("sandboxes-history-empty").assertTextEquals("No Android sandbox yet.")
        compose.onNodeWithTag("sandboxes-enable").performScrollTo().performClick()
        compose.onNodeWithText("2 sandboxes will stop.", substring = true).assertExists()
    }

    @Config(qualifiers = "w840dp-h1100dp-xhdpi")
    @Test fun aWideScreensTilesSayWhatEachIsFor() {
        open()
        tile("MACOS").assertTextEquals("macOS", "Swift builds and tests")
        tile("ANDROID").assertTextEquals("Android", "Phone or tablet")
    }

    @Test fun oneTypesHistoryPages() {
        val server = open(Server(size = 3))
        pick("MACOS")
        count("4")
        compose.onNodeWithText("All macOS sandboxes").performScrollTo().performClick()
        assertEquals(ids("MACOS").take(3), rows("sandbox-history-strip:"))
        compose.onNodeWithTag("sandboxes-show-more").performScrollTo().performClick()
        compose.waitUntil(60_000) { rows("sandbox-history-strip:").size == 4 }
        assertEquals(ids("MACOS"), rows("sandbox-history-strip:"))
        assertTrue(!shown("sandboxes-show-more"))
        assertEquals("3", server.pages.last { "cursor" in it }["cursor"])
    }

    @Test fun anOlderServersTilesOnlyInform() {
        val server = open(Server(filters = false))
        for (kind in listOf("LINUX", "WINDOWS", "ANDROID", "MACOS")) tile(kind).assertHasNoClickAction()
        month("December 2026 so far")
        assertEquals(emptyList<Map<String, String>>(), server.pages)
    }

    @Test fun anAnswerThatIgnoredTheTypeIsNotShownAsIt() {
        open(Server(echoes = false))
        tile("MACOS").performClick()
        compose.onNodeWithText("All macOS sandboxes").performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Couldn't load sandboxes.").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(!shown("sandboxes-all-count"))
        assertEquals(emptyList<String>(), rows("sandbox-history-strip:"))
    }

    private fun frames(name: String, act: () -> Unit) = listOf(false, true).forEach { dark ->
        open(dark = dark)
        act()
        compose.waitForIdle()
        val decor = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)
        decor.draw(Canvas(bitmap))
        File(repo, "src/android/build/evidence/sandbox-type-filter").also { it.mkdirs() }.let { File(it, "$name-${if (dark) "dark" else "light"}.png") }
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
        // Composed empty before the next theme: without it the page is the same one, its type still picked.
        compose.activityRule.scenario.onActivity { it.setContent {} }
        compose.waitForIdle()
    }

    @Test fun allTypesFrame() = frames("all-types") {}
    @Test fun macosFrame() = frames("macos") { pick("MACOS") }
    @Test fun androidEmptyFrame() = frames("android-empty") { pick("ANDROID") }
}
