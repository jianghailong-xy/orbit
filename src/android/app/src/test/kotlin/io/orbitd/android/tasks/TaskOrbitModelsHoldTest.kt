package io.orbitd.android.tasks

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A task held by Orbit's free use leads to connecting a model, not to Machines (web `TaskAccountHold.orbitModels.test.tsx`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class TaskOrbitModelsHoldTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun hold(code: String) = """{"kind":"ORBIT_MODELS_STOPPED","code":"$code","reason":"Held by $code.","until":null,"accounts":[]}"""
    private fun task(code: String) = Json.parseToJsonElement(
        """{"id":"t1","title":"Index the repository","status":"OPEN","assignee":{"id":"w1","name":"ws"},"accountHold":${hold(code)}}""").jsonObject

    private val stub = object : OrbitApi {
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val body = when (request.path) {
                listOf("users", "me") -> """{"id":"u1","email":"owner@example.test","name":"Owner"}"""
                listOf("workspaces") -> """[{"id":"w1","runnerId":"r2"}]"""
                listOf("runners") -> """[{"id":"r1","name":"first"},{"id":"r2","name":"Build Mac","engines":[{"engine":"codex","installed":true}]}]"""
                else -> "[]"
            }
            return ApiResponse(200, body.encodeToByteArray())
        }
    }

    private fun draw(code: String) {
        val session = (compose.activity.application as OrbitApplication).session
        compose.waitUntil(60_000) { session.state.value is AuthState.SignedOut }
        runBlocking { session.login(ServerAddress.parse("https://fixture.test"), "owner@example.test", "fixture-password") }
        val api = ManagementApi(stub, (session.state.value as AuthState.SignedIn).handle)
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    CompositionLocalProvider(LocalConnectHeldModel provides HeldModelConnect(api, "https://fixture.test")) {
                        Column {
                            TaskRowView(task(code), open = { fail("no Settings page: $it") })
                            TaskAccountHoldNote(Json.parseToJsonElement(hold(code)).jsonObject, { fail("no Settings page: $it") }, assigneeId = "w1")
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun connectsOnTheTasksMachine(code: String) {
        draw(code)
        compose.onAllNodesWithTag("task-account-hold-open").assertCountEquals(0)
        compose.onNodeWithTag("task-account-hold-line").assert(hasContentDescription("· Connect your own", substring = true))
        val presses = compose.onAllNodesWithTag("task-account-hold-connect", useUnmergedTree = true)
        presses.assertCountEquals(2)
        for (at in 0..1) {
            presses[at].performClick()
            // The stop card's dialog, offering the sign-ins of the task's machine.
            compose.waitUntil(60_000) { compose.onAllNodesWithTag("connect-model:codex").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Close").performClick()
            compose.waitForIdle()
        }
    }

    @Test fun aCreditNeverGivenOffersToConnectAModel() = connectsOnTheTasksMachine("ORBIT_MODELS_CREDIT_NONE")
    @Test fun aCreditUsedUpOffersToConnectAModel() = connectsOnTheTasksMachine("ORBIT_MODELS_CREDIT_USED_UP")
    @Test fun aCreditEndedOffersToConnectAModel() = connectsOnTheTasksMachine("ORBIT_MODELS_CREDIT_ENDED")

    private fun offersNothing(code: String) {
        draw(code)
        compose.onNodeWithTag("task-account-hold-line").assert(hasContentDescription("Held · Held by $code."))
        compose.onAllNodesWithTag("task-account-hold-open").assertCountEquals(0)
        compose.onAllNodesWithTag("task-account-hold-connect", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun aHeldCreditEndsByItself() = offersNothing("ORBIT_MODELS_CREDIT_HELD")
    @Test fun theDaysLimitEndsByItself() = offersNothing("ORBIT_MODELS_FREE_DAILY_LIMIT")

    @Test fun anAccountHoldKeepsItsLink() {
        val opened = mutableListOf<OrbitRoute>()
        val held = Json.parseToJsonElement("""{"kind":"ACCOUNT_NEEDS_ACTION","reason":"Waiting for an account.","accounts":[]}""").jsonObject
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme { TaskAccountHoldNote(held, { opened += it }) } } }
        compose.onNodeWithTag("task-account-hold-open").performClick()
        assertEquals(listOf(TaskAccountHold.accountRoute()), opened)
        compose.onAllNodesWithTag("task-account-hold-connect").assertCountEquals(0)
    }
}
