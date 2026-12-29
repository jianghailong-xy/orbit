package io.orbitd.android.cards

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.OwnerRequest
import io.orbitd.android.core.protocol.User
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.*
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.ui.OrbitTheme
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
    private fun show(rows: List<JsonObject>, reader: String) {
        val accounts = AccountsState(listOf(AccountSummary(acme, AccountKind.TEAM, "Acme", role = AccountRole.MEMBER, memberCount = 2)), handle,
            User(reader, "$reader@example.test", reader), AccountMembers(listOf(AccountMember("u", AccountRole.MEMBER, name = "Owner"),
                AccountMember("mei", AccountRole.MEMBER, name = "Mei"))))
        compose.setContent {
            CompositionLocalProvider(LocalAccounts provides accounts) { OrbitTheme(darkTheme = false) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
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
        assertTrue(text(rows[2], "by"), text(rows[2], "by").startsWith("by you · "))
        compose.onAllNodesWithText("by Mei", substring = true, useUnmergedTree = true).assertCountEquals(0)
    }
}
