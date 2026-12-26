package io.orbitd.android.cards

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.GitIdentityCopy
import io.orbitd.android.core.cards.GitIdentityRequest
import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import java.io.File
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
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The GIT_IDENTITY card drawn from `src/shared/src/owner-request-git-identity.fixture.json`: the request, the answered view and the
 * 400 bodies as the apiserver serves them (git-identity-pause.pg.spec.ts holds the file to that), and the card's words as the web's
 * `GIT_IDENTITY_COPY` says them. Shots to build/evidence/git-identity-android: (a) the form, (b) the server's refusal, (c) answered.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w393dp-h1000dp-notnight-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GitIdentityCardTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
    private val served = Json.parseToJsonElement(File(root, "src/shared/src/owner-request-git-identity.fixture.json").readText()).jsonObject
    private val card = served["card"]!!.jsonObject
    private val pending = served["pending"]!!.jsonObject
    private val id = pending["id"]!!.jsonPrimitive.content

    private val fixture = OwnerRequestFixture()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var store: OwnerRequestStore

    @Before fun setUp() { OwnerRequestSnoozes.reset(RuntimeEnvironment.getApplication()) }
    @After fun tearDown() { scope.cancel(); runBlocking { fixture.auth.logout() }; fixture.close() }

    private fun word(key: String) = card[key]!!.jsonPrimitive.content
    private fun text(row: JsonObject, key: String) = row[key]!!.jsonPrimitive.content
    private fun request(key: String) = Wire.decode(served[key]!!.toString().encodeToByteArray(), OwnerRequest.serializer())
    private fun refusals() = served["refusals"]!!.jsonArray.map { it.jsonObject }

    private fun draw() {
        fixture.hold(pending)
        store = OwnerRequestStore(fixture.auth, runBlocking { fixture.signIn() }, scope)
        store.load(OwnerRequestStore.OPEN, OwnerRequestStore.ALL)
        compose.waitUntil(10_000) { store.state.value.list(OwnerRequestStore.ALL).size == 1 }
        compose.setContent { OrbitTheme(darkTheme = false) { Surface {
            val state by store.state.collectAsState()
            Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                state.list(OwnerRequestStore.ALL).forEach { OwnerRequestInConversation(it, store, { "this runner" }, {}, null) }
            }
        } } }
        compose.waitForIdle()
    }

    private fun tag(part: String) = compose.onNodeWithTag("owner-request:$id:$part", useUnmergedTree = true)
    private fun field(part: String) = compose.onNodeWithTag("owner-request:$id:$part")
    private fun shown(words: String) = compose.onNodeWithText(words, useUnmergedTree = true).assertExists()

    @Test fun theServedRequestDecodesAndSaysWhatTheWebCardSays() {
        val request = request("pending")
        assertTrue(request.kind in OwnerRequests.kinds)
        assertEquals(OwnerRequests.GIT_IDENTITY, request.kind)
        val facts = GitIdentityRequest.of(request)!!
        assertEquals("wikova", facts.runnerName)
        assertEquals("/root/ClickHouse-on-Ceph", facts.root)
        assertEquals(2, facts.pausedCount)
        assertEquals(word("tag"), OwnerRequests.kindTag(request.kind))
        assertEquals(word("primary"), OwnerRequests.primary(request.kind))
        assertEquals(word("nameLabel"), io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN).t(io.orbitd.android.core.i18n.generated.Sessions.ownerRequestGitName))
        assertEquals(word("emailLabel"), io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN).t(io.orbitd.android.core.i18n.generated.Sessions.ownerRequestGitEmail))
        assertEquals(word("where"), facts.whereSaved())
        assertEquals(card["paused"]!!.jsonArray.map { it.jsonPrimitive.content }, listOf(1, 2).map(GitIdentityCopy::pausedCount))
        assertEquals("Review", OwnerRequests.pushAction(request.kind))
        assertEquals(word("saved"), OwnerRequests.outcomeLine(request("answered"), "this runner"))
    }

    @Test fun blankAndMultiLineValuesAreRefusedInTheServersWordsAndHoldSave() {
        assertEquals(4, refusals().size)
        refusals().forEach { refusal ->
            val name = text(refusal, "name")
            val email = text(refusal, "email")
            val said = GitIdentityCopy.valueError("name", name) ?: GitIdentityCopy.valueError("email", email)
            assertEquals(text(refusal["body"]!!.jsonObject, "message"), "$said Nothing was saved.")
            assertFalse(OwnerRequests.ready(request("pending"), "", false, "", null, null, "", name, email))
        }
        assertEquals("The git email is longer than 256 characters.", GitIdentityCopy.valueError("email", "a".repeat(257)))
        assertNull(GitIdentityCopy.valueError("email", "a".repeat(256)))
    }

    @Test fun theCardNamesTheRunnerAndRepositoryAndStartsEmpty() {
        draw()
        tag("kind").assertTextEquals(word("tag"))
        tag("title").assertTextEquals("Git on wikova needs a name and email for ClickHouse-on-Ceph")
        shown(text(pending, "why"))
        tag("git-where").assertTextEquals(word("where"))
        tag("git-paused").assertTextEquals("2 paused writes will run again.")
        shown(word("primary"))
        // Nothing is guessed from the account: both fields are empty, and Save waits for both.
        field("git-name").assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText,
            androidx.compose.ui.text.AnnotatedString("")))
        field("git-email").assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText,
            androidx.compose.ui.text.AnnotatedString("")))
        field("primary").assertIsNotEnabled()
        field("git-name").performTextInput("   ")
        field("git-email").performTextInput("ada@example.invalid")
        field("primary").assertIsNotEnabled()
        field("git-name").performTextReplacement("Ada Lovelace")
        field("primary").assertIsEnabled()
        shot("a-form")
    }

    @Test fun savePostsNameAndEmailAndTheCardEndsOnTheServersAnswer() {
        fixture.gitIdentityReply = 200 to served["answered"]!!.toString()
        draw()
        field("git-name").performTextInput(" Ada Lovelace ")
        field("git-email").performTextInput("ada@example.invalid")
        field("primary").performScrollTo().performClick()
        compose.waitUntil(10_000) { fixture.posts().isNotEmpty() }
        val post = fixture.posts().single()
        assertEquals("/api/${text(served, "answerPath")}", post.path)
        assertEquals(served["answerBody"], Json.parseToJsonElement(post.body))
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("owner-request:$id:outcome", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        tag("outcome").assertTextEquals(word("saved"))
        shot("c-answered")
    }

    @Test fun aRefusedAnswerShowsTheServersMessageAndKeepsTheForm() {
        val refusal = refusals().first()
        fixture.gitIdentityReply = refusal["status"]!!.jsonPrimitive.int to refusal["body"]!!.toString()
        draw()
        field("git-name").performTextInput("Ada Lovelace")
        field("git-email").performTextInput("ada@example.invalid")
        field("primary").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("owner-request:$id:error", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        tag("error").assertTextEquals("${OwnerRequests.notRecorded}: ${text(refusal["body"]!!.jsonObject, "message")}")
        tag("git-where").assertExists()
        shot("b-refused")
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val output = File(root, "src/android/build/evidence/git-identity-android").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
