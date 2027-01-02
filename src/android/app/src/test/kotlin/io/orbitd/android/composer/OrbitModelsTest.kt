package io.orbitd.android.composer

import androidx.compose.ui.test.*
import io.orbitd.android.core.net.ApiResponse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import java.io.File

/**
 * Orbit's own models in the app (docs/orbit-models-design.md §3; web `WorkspaceView.orbitModels.test.tsx`): who a first message is
 * offered them, the one send Start free makes, Connect your own, and what each stop reason says.
 */
class OrbitModelsTest : ComposerShellTest() {
    private val card = hasTestTag("orbit-model-card")
    private val held = hasTestTag("pending-send:held")
    private val label = "Orbit · DeepSeek V4.1 Flash"

    private fun ok(body: String) = { ApiResponse(200, body.encodeToByteArray()) }
    private fun offer(eligible: Boolean = true, accepted: Boolean = false) {
        ComposerShell.answers["GET free-model-trial"] = ok("""{"eligible":$eligible,"orbitModels":{"eligible":$eligible,"reason":null,
            "accepted":$accepted,"provider":"orbit-models","models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash","contextWindow":1000000}],
            "defaultModel":"deepseek-flash"}}""")
    }
    /** A new Orbit Cloud machine: OpenCode and two CLIs nobody signed in to. */
    private fun nobodysModel() {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Orbit Cloud","online":true,"status":"ONLINE",
            "version":"0.1.230","engines":[{"engine":"claude","installed":true,"auth":"no"},{"engine":"codex","installed":true,"auth":"no"},
            {"engine":"opencode","installed":true}],"modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}]}}""")
    }
    private fun creates() = ComposerShell.bodies.filter { it.first == "POST sessions" }.map { ComposerShell.obj(it.second) }
    private fun credits() = ComposerShell.calls.count { it == "POST orbit-models/credit" }
    private fun JsonObject.named() = listOf("engine", "provider", "model").map { (this[it] as? JsonPrimitive)?.contentOrNull }
    private fun chip(name: String) = hasTestTag("composer-model") and hasText(name)

    private fun draft() {
        signIn(); openDraft()
        await { ComposerShell.calls.any { it.startsWith("GET free-model-trial") } }
    }
    private fun send(text: String = "Build me a landing page") {
        compose.onNodeWithTag("composer-input").performTextInput(text)
        await { has(hasTestTag("composer-send") and isEnabled()) }
        compose.onNodeWithTag("composer-send").performClick()
    }
    private fun sendUnderTheOffer() { draft(); await { has(chip("DeepSeek V4.1 Flash")) }; send(); await { has(card) } }

    @Test fun withNoModelTheFirstMessageWaitsUnderTheOffer() {
        nobodysModel(); offer(); sendUnderTheOffer()
        assertTrue(has(held))
        assertTrue(shows("Not sent yet") && shows("Build me a landing page"))
        assertTrue(shows("No model is connected yet"))
        assertTrue(shows("Start now on Orbit's model, DeepSeek V4.1 Flash. Your first $0.50 of use is free."))
        assertTrue(shows("Your messages, and the code the agent reads, go through Orbit to DeepSeek. When the free use is finished, the agent stops. Nothing is charged unless you turn it on."))
        assertFalse("while it is only offered the model is not yet Orbit's to them", shows(label))
        assertEquals("nothing is sent", 0, creates().size)
        assertEquals("nothing is accepted for them", 0, credits())
        assertTrue(ComposerShell.calls.any { "runnerId=${ComposerShell.RUNNER}" in it && "workspaceId=${ComposerShell.WORKSPACE}" in it })
    }

    @Test fun startFreeAcceptsTheCreditAndSendsTheMessageOnce() {
        nobodysModel(); offer()
        val credit = CompletableDeferred<Unit>()
        ComposerShell.gates["POST orbit-models/credit"] = credit
        sendUnderTheOffer()
        val start = compose.onNodeWithTag("orbit-model-start")
        start.performScrollTo().performClick()
        await { credits() == 1 }
        start.assertIsNotEnabled()
        // A second press that got in before the button drew itself busy, and the server saying it is accepted before its own answer is in.
        val model = app().composer((app().session.state.value as io.orbitd.android.core.auth.AuthState.SignedIn).handle,
            DraftTarget(ComposerShell.WORKSPACE).key, DraftTarget(ComposerShell.WORKSPACE))
        offer(accepted = true)
        compose.runOnIdle { model.startOnOrbit(); model.readOrbitOffer(ComposerShell.RUNNER) }
        await { creates().isNotEmpty() }
        credit.complete(Unit)
        await { !model.state.value.orbitStarting }
        compose.waitForIdle()
        assertEquals(1, credits())
        val sent = creates().single()
        assertEquals(listOf("opencode", "orbit-models", "deepseek-flash"), sent.named())
        assertEquals("Build me a landing page", sent["prompt"]?.jsonPrimitive?.content)
    }

    @Test fun aRefusedCreditLeavesTheMessageHeldAndSaysWhy() {
        nobodysModel(); offer()
        ComposerShell.answers["POST orbit-models/credit"] = { ApiResponse(503, """{"statusCode":503,"message":"Orbit models are not available now."}""".encodeToByteArray()) }
        sendUnderTheOffer()
        compose.onNodeWithTag("orbit-model-start").performScrollTo().performClick()
        await { shows("Orbit's model did not start: Orbit models are not available now.") }
        assertTrue(has(held)); assertEquals(0, creates().size)
        // The press again, once it can be given.
        ComposerShell.answers["POST orbit-models/credit"] = ok("{}")
        compose.onNodeWithTag("orbit-model-start").performClick()
        await { creates().size == 1 }
        assertEquals("orbit-models", creates().single().named()[1])
    }

    @Test fun onceAcceptedAMessageGoesAtOnceOnOrbitsModelUnderItsLabel() {
        nobodysModel(); offer(accepted = true); draft()
        await { has(chip(label)) }
        send(); await { creates().size == 1 }
        assertEquals(listOf("opencode", "orbit-models", "deepseek-flash"), creates().single().named())
        assertEquals(0, credits()); assertFalse(has(card))
    }

    @Test fun someoneWithTheirOwnModelIsNeverOfferedIt() {
        offer(eligible = false); draft()
        await { has(chip("Opus 5.5")) }
        send(); await { creates().size == 1 }
        assertFalse(has(card)); assertEquals(0, credits())
        assertFalse("orbit-models" in creates().single().toString())
    }

    @Test fun aServerWithoutOrbitModelsSendsAsItAlwaysDid() {
        ComposerShell.answers["GET free-model-trial"] = ok("""{"eligible":false}"""); draft()
        send(); await { creates().size == 1 }
        assertFalse(has(card)); assertFalse("orbit-models" in creates().single().toString())
    }

    @Test fun anotherProviderPickedForTheDraftWinsOverTheOffer() {
        nobodysModel(); offer()
        ComposerShell.providers = """[{"slug":"mine","label":"Mine","runtime":"claude","engines":["claude","opencode"],"models":[{"value":"m1","label":"Model One"}],"defaultModel":"m1"}]"""
        draft(); await { has(chip("DeepSeek V4.1 Flash")) }
        openModelMenu()
        assertTrue("its price is in the menu", has(hasText("Current · $0.15 input, $0.003 cached input, $0.60 output per million tokens")))
        openProviderSubmenu()
        assertTrue(shows("Orbit models"))
        compose.onNodeWithTag("composer-provider:mine").performScrollTo().performClick()
        await { has(chip("Model One")) }
        send(); await { creates().size == 1 }
        assertFalse(has(card)); assertEquals("mine", creates().single().named()[1])
    }

    @Test fun connectYourOwnSignsInOnTheMachineAndSendsOnThatEngine() {
        nobodysModel(); offer(); sendUnderTheOffer()
        compose.onNodeWithTag("orbit-model-connect").performScrollTo().performClick()
        await { shows("Connect a model") }
        assertTrue(shows("Sign in Claude Code") || has(hasTestTag("connect-model:claude")))
        assertTrue(has(hasTestTag("connect-model:codex")))
        assertFalse("only the CLIs the machine has", has(hasTestTag("connect-model:kimi")))
        assertEquals("the message is still held", 0, creates().size)
        ComposerShell.answers["GET runners/${ComposerShell.RUNNER}/login"] = ok("""{"status":"idle"}""")
        ComposerShell.answers["POST runners/${ComposerShell.RUNNER}/login"] = {
            // The runner takes it, and the read after says it is done.
            ComposerShell.answers["GET runners/${ComposerShell.RUNNER}/login"] = ok("""{"status":"done","engine":"claude"}""")
            ok("""{"status":"pending","engine":"claude"}""")()
        }
        compose.onNodeWithTag("connect-model:claude").performScrollTo().performClick()
        await { creates().size == 1 }
        assertEquals(listOf("claude", "claude", null), creates().single().named())
        assertEquals("no free credit is taken for them", 0, credits())
    }

    @Test fun connectYourOwnAddsAKeyOnTheWebAndTheMessageGoesOnceItIsSeen() {
        nobodysModel(); offer(); sendUnderTheOffer()
        compose.onNodeWithTag("orbit-model-connect").performScrollTo().performClick()
        await { has(hasTestTag("connect-model:key")) }
        compose.onNodeWithTag("connect-model:key").performScrollTo().performClick()
        assertEquals("https://a07c.test/settings/providers/new", shadowOf(compose.activity).nextStartedActivity.dataString)
        // Back to the offer, and to the ways again: the message has not moved.
        compose.onNodeWithTag("orbit-model-back").performScrollTo().performClick()
        await { has(hasTestTag("orbit-model-start")) }
        assertEquals(0, creates().size)
        compose.onNodeWithTag("orbit-model-connect").performScrollTo().performClick()
        offer(eligible = false)
        compose.mainClock.advanceTimeBy(6_000)
        await { creates().size == 1 }
        assertEquals("as any first message goes", listOf(null, null, null), creates().single().named())
        assertEquals(0, credits())
    }

    @Test fun theHeldMessageCanGoBackToTheBox() {
        nobodysModel(); offer(); sendUnderTheOffer()
        compose.onNodeWithTag("pending-send:put-back").performClick()
        await { has(hasTestTag("composer-input") and hasText("Build me a landing page")) }
        assertFalse(has(card)); assertEquals(0, creates().size)
    }

    // The free use is finished, or the day's limit is reached.

    private fun stopped(code: String, message: String = "OpenCode: APIError: Your free use is finished.", vararg after: String, failed: Boolean = false) {
        nobodysModel()
        ComposerShell.session = buildMap {
            put("engine", JsonPrimitive("opencode")); put("provider", JsonPrimitive("orbit-models")); put("model", JsonPrimitive("deepseek-flash"))
            if (failed) {
                put("status", JsonPrimitive("FAILED")); put("runStatus", JsonPrimitive("FAILED")); put("error", JsonPrimitive(message))
                put("failureReason", ComposerShell.obj("""{"class":"PROVIDER_LIMIT","code":"$code","said":null,"canRetry":true}"""))
            }
        }
        ComposerShell.events = (listOf("""{"type":"user","seq":1,"payload":{"text":"Ship it"}}""",
            """{"type":"error","seq":2,"payload":{"message":"$message","code":"$code"}}""") + after).map(ComposerShell::obj)
    }
    private val kept = "The agent stopped and its work so far is kept."
    private val words = mapOf(
        "ORBIT_MODELS_CREDIT_USED_UP" to ("Your free use is finished" to "$kept Nothing was charged. Connect your own model to go on."),
        "ORBIT_MODELS_CREDIT_ENDED" to ("Your free use has ended" to "It lasts 30 days. $kept Nothing was charged. Connect your own model to go on."),
        "ORBIT_MODELS_CREDIT_NONE" to ("This account has no free use of Orbit's model" to "$kept Nothing was charged. Connect your own model to go on."),
        "ORBIT_MODELS_CREDIT_HELD" to ("The rest of your free use is held by work still running" to "$kept Send a message when that work finishes, or connect your own model."),
        "ORBIT_MODELS_FREE_DAILY_LIMIT" to ("Orbit's free use has reached its limit for today" to
            "The limit is for everyone's free use together. $kept Send a message after 00:00 UTC, or connect your own model."),
    )
    private fun saysWhy(code: String) {
        stopped(code); signIn(); openSession()
        await { has(hasTestTag("orbit-models-stop:$code")) }
        val (title, body) = words.getValue(code)
        assertTrue(shows(title)); assertTrue(shows(body))
        assertTrue(has(chip(label)))
        assertFalse("no retry by itself", has(hasTestTag("auto-retry-card")))
        for (pay in listOf("Add credit", "Turn on paying", "Pay", "Billing", "Upgrade")) assertFalse(has(hasText(pay, substring = true, ignoreCase = true)))
        compose.onNodeWithTag("orbit-models-stop-connect").performScrollTo().performClick()
        await { has(hasTestTag("connect-model:claude")) && has(hasTestTag("connect-model:key")) }
    }
    @Test fun usedUp() = saysWhy("ORBIT_MODELS_CREDIT_USED_UP")
    @Test fun ended() = saysWhy("ORBIT_MODELS_CREDIT_ENDED")
    @Test fun none() = saysWhy("ORBIT_MODELS_CREDIT_NONE")
    @Test fun heldByOtherWork() = saysWhy("ORBIT_MODELS_CREDIT_HELD")
    @Test fun dailyLimit() = saysWhy("ORBIT_MODELS_FREE_DAILY_LIMIT")

    @Test fun aStopTheConversationMovedPastOffersNothing() {
        stopped("ORBIT_MODELS_CREDIT_USED_UP", after = arrayOf("""{"type":"user","seq":3,"payload":{"text":"Go on"}}""", """{"type":"assistant","seq":4,"payload":{"text":"Done."}}"""))
        signIn(); openSession(); await { has(hasTestTag("orbit-models-stop:ORBIT_MODELS_CREDIT_USED_UP")) }
        assertFalse(has(hasTestTag("orbit-models-stop-connect")))
    }

    @Test fun aFailedSessionDrawsOneCardForTheStop() {
        stopped("ORBIT_MODELS_CREDIT_USED_UP", failed = true)
        signIn(); openSession(); await { has(hasTestTag("orbit-models-stop:ORBIT_MODELS_CREDIT_USED_UP")) }
        compose.waitForIdle()
        compose.onAllNodesWithTag("orbit-models-stop:ORBIT_MODELS_CREDIT_USED_UP").assertCountEquals(1)
        assertFalse(has(hasTestTag("session-failure-card")))
    }

    @Test fun theAmountsNamesAndCodesAreTheSharedOnes() {
        val shared = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.map { File(it, "src/shared/src/orbitModels.ts") }.first { it.isFile }.readText()
        val codes = shared.substringAfter("ORBIT_MODELS_FREE_REFUSALS = {").substringBefore("} as const")
        assertEquals(Regex("'(ORBIT_MODELS_\\w+)'").findAll(codes).map { it.groupValues[1] }.toSet(), OrbitModels.STOP_CODES)
        val rows = Regex("value: '([^']+)', label: '([^']+)'").findAll(shared).associate { it.groupValues[1] to it.groupValues[2] }
        assertEquals(rows, OrbitModels.LABELS)
        assertTrue("USD: { 'deepseek-flash': { cachedInput: 3_000, input: 150_000, output: 600_000 } }" in shared)
        assertTrue("ORBIT_MODELS_CREDIT_USD = 500_000;" in shared)
        assertTrue("ORBIT_MODELS_CREDIT_DAYS = ${OrbitModels.CREDIT_DAYS};" in shared)
    }
}
