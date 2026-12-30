package io.orbitd.android.cards

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.protocol.User
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.*
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.ui.OrbitTheme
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
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The owner's requests in a team (docs/team-design.md §5): one person answers, the others read whose answer it is, and an answered one
 * says "by you" to whoever answered it alone. iOS and macOS: `TeamOwnerRequestCardsTests`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class TeamOwnerRequestCardTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    private val fixture = OwnerRequestFixture()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var handle: SessionHandle
    private lateinit var store: OwnerRequestStore
    private val acme = "34A05cAccountAcme00001"
    private val cards = listOf(OwnerRequestFixture.projectReopen(), OwnerRequestFixture.settingsChange())

    @Before fun setUp() {
        OwnerRequestSnoozes.reset(RuntimeEnvironment.getApplication())
        handle = runBlocking { fixture.auth.switchAccount(fixture.signIn(), acme) }
        store = OwnerRequestStore(fixture.auth, handle, scope)
    }
    @After fun tearDown() { scope.cancel(); runBlocking { fixture.auth.logout() }; fixture.close() }

    /** The requests as the conversation draws them for [reader], in Acme with Mei. */
    private fun show(rows: List<JsonObject>, reader: String, mei: AccountMember = AccountMember("mei", AccountRole.MEMBER, name = "Mei"),
        fontScale: Float = 1f, turns: Map<String, ResolutionProgress> = emptyMap()) {
        val accounts = AccountsState(listOf(AccountSummary(acme, AccountKind.TEAM, "Acme", role = AccountRole.MEMBER, memberCount = 2)), handle,
            User(reader, "$reader@example.test", reader), AccountMembers(listOf(AccountMember("u", AccountRole.MEMBER, name = "Owner"), mei)))
        compose.setContent {
            CompositionLocalProvider(LocalAccounts provides accounts, LocalResolutionTurns provides turns,
                LocalDensity provides Density(LocalDensity.current.density, fontScale)) { OrbitTheme(darkTheme = false) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                    rows.forEach { OwnerRequestInConversation(Wire.json.decodeFromJsonElement(OwnerRequest.serializer(), it), store, { "mac-mini" }, {}) }
                }
            } }
        }
        compose.waitForIdle()
    }
    private fun JsonObject.id() = getValue("id").jsonPrimitive.content
    private fun node(row: JsonObject, part: String) = compose.onNodeWithTag("owner-request:${row.id()}:$part", useUnmergedTree = true)
    private fun text(row: JsonObject, part: String) = node(row, part).fetchSemanticsNode().config[SemanticsProperties.Text].first().text
    private fun JsonObject.with(build: JsonObjectBuilder.() -> Unit) = JsonObject(this + buildJsonObject(build))
    private fun decidedByMei(you: Boolean) = cards.map { it.with { putJsonObject("decider") { put("userId", "mei"); put("admins", false); put("you", you) } } }
    private fun answeredByMei(state: String) = (cards + OwnerRequestFixture.confirm()).map { it.with {
        put("state", state); put("resolvedAt", "2026-12-28T08:00:00Z"); put("resolvedByUserId", "mei")
    } }

    @Test fun anotherMemberReadsWhoseAnswerItIsWithTheButtonsOff() {
        show(decidedByMei(you = false), reader = "u")
        compose.onAllNodesWithText("Answers to Mei. Only the person in charge decides.", useUnmergedTree = true).assertCountEquals(2)
        cards.forEach { node(it, "primary").assertIsNotEnabled(); node(it, "chat").assertIsNotEnabled() }
    }

    @Test fun thePersonInChargeAnswersAsBefore() {
        show(decidedByMei(you = true), reader = "mei")
        compose.onAllNodesWithTag("card-answers-to", useUnmergedTree = true).assertCountEquals(0)
        cards.forEach { node(it, "primary").assertIsEnabled(); node(it, "chat").assertIsEnabled() }
    }

    @Test fun anAnsweredRequestNamesTheMemberToTheOthers() {
        val rows = answeredByMei("DONE")
        show(rows, reader = "u")
        assertTrue(text(rows[0], "outcome"), Regex("Reopened · .* · by Mei").matches(text(rows[0], "outcome")))
        assertTrue(text(rows[1], "outcome"), text(rows[1], "outcome").endsWith("Changed 3 settings · by Mei"))
        assertTrue(text(rows[2], "by"), text(rows[2], "by").startsWith("by Mei · "))
        compose.onAllNodesWithText("by you", substring = true, useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun aDeclinedRequestNamesTheMemberToTheOthers() {
        val rows = answeredByMei("DECLINED")
        show(rows, reader = "u")
        assertEquals(listOf("Declined · by Mei", "Declined · by Mei"), rows.take(2).map { text(it, "outcome") })
        assertTrue(text(rows[2], "by"), text(rows[2], "by").startsWith("by Mei · "))
    }

    @Test fun anAnsweredRequestSaysByYouToWhoeverAnswered() {
        val rows = answeredByMei("DONE")
        show(rows, reader = "mei")
        rows.take(2).forEach { assertTrue(text(it, "outcome"), text(it, "outcome").endsWith(" · by you")) }
        assertTrue(text(rows[2], "by"), text(rows[2], "by").startsWith("by you · "))
        compose.onAllNodesWithText("by Mei", substring = true, useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun aDeclinedRequestSaysByYouToWhoeverAnsweredAndNamesTheSessionThatTookItBack() {
        val (reopen, settings) = answeredByMei("DECLINED")
        val rows = listOf(reopen, settings.with { put("resolvedByUserId", JsonNull) })
        show(rows, reader = "mei")
        assertEquals(listOf("Declined · by you", "Declined · by the session that asked"), rows.map { text(it, "outcome") })
    }

    // A long name wraps under the title and outcome, as on iPhone; beside them it took their width. Native graphics: real text widths.

    private val email = AccountMember("mei", AccountRole.MEMBER, email = "christopher.anderson@example.com")
    private val longName = AccountMember("mei", AccountRole.MEMBER, name = "Alexandria Montgomery-Fitzgerald")

    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun aLongEmailLeavesTheTitleItsWidth() = titleKeepsItsWidth(email, 1f)

    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun aLongNameLeavesTheTitleItsWidth() = titleKeepsItsWidth(longName, 1f)

    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun aLongEmailLeavesTheTitleItsWidthInLargerText() = titleKeepsItsWidth(email, 1.3f)

    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun aLongNameLeavesTheTitleItsWidthInLargerText() = titleKeepsItsWidth(longName, 1.3f)

    private fun titleKeepsItsWidth(member: AccountMember, fontScale: Float) {
        // A title of more than one line takes all the width it is given.
        val row = answeredByMei("DONE").last().with { put("title", "Confirm the DNS change for the staging load balancer"); put("resolvedClient", "android") }
        show(listOf(row), reader = "u", mei = member, fontScale = fontScale)
        val (whole, title, outcome, by) = listOf("resolved", "resolved-title", "outcome", "by").map { node(row, it).getUnclippedBoundsInRoot() }
        val drawn = "title $title, outcome $outcome, by $by, in $whole"
        assertTrue(text(row, "by"), text(row, "by").let { it.startsWith("by ${member.shownName} · ") && it.endsWith(" · via Android") })
        assertTrue(drawn, title.right - title.left > (whole.right - whole.left) * 0.7f)
        assertTrue(drawn, title.bottom <= outcome.top && outcome.bottom <= by.top)
        assertTrue(drawn, by.right <= whole.right && by.bottom <= whole.bottom)
        assertWordsWhole(row, "resolved-title")
    }

    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun aLongNameLeavesSendNowAndRevokeWhole() {
        val row = OwnerRequestFixture.secret().with {
            put("state", "DONE"); put("resolvedAt", "2026-12-28T08:00:00Z"); put("resolvedByUserId", "mei")
            putJsonObject("secretGrant") { put("state", "ACTIVE"); put("exposure", "ENV"); put("expiresAt", Instant.now().plusSeconds(86_400).toString()) }
        }
        var sent = 0
        show(listOf(row), reader = "u", mei = longName, fontScale = 1.3f,
            turns = mapOf(key(row.id()) to ResolutionProgress.Queued({ sent++ })))
        val (by, progress, send, revoke) = listOf("by", "progress", "send-now", "revoke").map { node(row, it).getUnclippedBoundsInRoot() }
        val drawn = "by $by, progress $progress, send now $send, revoke $revoke"
        assertTrue(drawn, by.bottom <= progress.top && progress.right <= send.left)
        assertTrue(drawn, by.right <= revoke.left && send.right <= revoke.left)
        assertWordsWhole(row, "resolved-title")
        assertEquals("Send now is one line", 1, layout(row, "send-now").lineCount)
        node(row, "send-now").performClick()
        assertEquals(1, sent)
        node(row, "revoke").assertIsEnabled()
    }

    private fun layout(row: JsonObject, part: String): TextLayoutResult = mutableListOf<TextLayoutResult>().also {
        node(row, part).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(it)
    }.single()

    /** No line of [part] ends inside a word. */
    private fun assertWordsWhole(row: JsonObject, part: String) = layout(row, part).let { drawn ->
        val words = drawn.layoutInput.text.text
        val lines = (0 until drawn.lineCount).map { words.substring(drawn.getLineStart(it), drawn.getLineEnd(it)) }
        assertTrue("$part: $lines", lines.dropLast(1).all { it.last().isWhitespace() || it.last() == '-' })
    }
}
