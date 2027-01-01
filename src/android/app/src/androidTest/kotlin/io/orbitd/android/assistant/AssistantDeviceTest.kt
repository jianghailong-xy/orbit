package io.orbitd.android.assistant

import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.BuildConfig
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The Orbit Assistant on a device (board docs/mocks/assistant-native 01 part 3): the drawer's ✦, a new conversation, a change before
 * and after Apply, a machine's checks, a report, Still stuck, history and system back. composer-device-test.sh with A07_TEST naming
 * this class serves it (assistant_fixture.py) and copies the shots out.
 */
@RunWith(AndroidJUnit4::class)
class AssistantDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val server get() = InstrumentationRegistry.getArguments().getString("a07_server") ?: "http://127.0.0.1:18767"
    private val evidence get() = File(app.filesDir, "a07-composer").apply { mkdirs() }

    @Test fun walkthrough() = journey("assistant") {
        login("""{"assistant":{"admin":"Sam Lee","past":[
            {"id":"p1","title":"Why is build-box offline?","origin":"Machines","outcome":"failed","createdAt":"2026-12-28T10:12:00Z","sentTo":null},
            {"id":"p2","title":"How do I connect a model?","origin":null,"outcome":"answered","createdAt":"2026-12-22T10:12:00Z","sentTo":null}]}}""")
        compose.onNodeWithContentDescription("Open navigation").performClick()
        await("drawer:assistant"); capture("1-drawer")
        tap("drawer:assistant")
        await("assistant-new-conversation"); capture("2-new-conversation")

        ask("Turn on recaps for long sessions")
        await("assistant-working"); capture("3-working")
        await("assistant-apply"); capture("4-change-proposed")
        assertTrue("nothing is applied without a press", writes().none { "/actions/" in it })
        tap("assistant-apply")
        await("assistant-action:approved"); capture("5-change-applied")
        assertEquals(1, writes().count { it.endsWith("/actions/a1/approve") })
        tap("assistant-undo"); compose.waitUntil(10_000) { compose.onAllNodesWithText("Undone").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("/api/users/me/preferences", writes().last())

        tap("assistant-history-button"); tap("assistant-new"); await("assistant-new-conversation")
        ask("Why is build-box slow?")
        await("assistant-collect"); capture("6-checks-offered")
        tap("assistant-collect")
        await("assistant-check:collecting"); capture("7-checks-collecting")
        await("assistant-check-send"); capture("8-checks-collected")
        assertTrue("nothing is sent without a press", writes().none { "/checks/" in it })
        tap("assistant-result-view:runner-log"); compose.onNodeWithText("10:02 connected\n", substring = true).assertExists()
        tap("assistant-check-send")
        await("assistant-check:sent"); await("assistant-no"); capture("9-checks-sent")

        tap("assistant-history-button"); tap("assistant-new"); await("assistant-new-conversation")
        ask("Report that recaps stop after a day")
        await("assistant-feedback-send"); capture("10-feedback")
        tap("assistant-no"); await("assistant-stuck-admin"); capture("11-still-stuck")
        tap("assistant-feedback-send"); await("assistant-feedback:sent"); gone("assistant-stuck"); gone("assistant-no"); capture("12-feedback-sent")

        tap("assistant-history-button"); await("assistant-history-row"); capture("13-history")
        back(); gone("assistant-history"); assertTrue(exists("assistant-sheet"))
        compose.onNodeWithTag("assistant-input").performTextInput("A draft")
        back(); if (exists("assistant-sheet")) back() // the first closes the keyboard where one is up
        gone("assistant-sheet")
        // The drawer it was opened from is still open under it.
        tap("drawer:assistant"); await("assistant-input")
        compose.onNodeWithTag("assistant-input").assertTextContains("A draft")
        compose.activityRule.scenario.recreate()
        await("assistant-input"); compose.onNodeWithTag("assistant-input").assertTextContains("A draft"); capture("14-draft-kept")
    }

    private fun ask(question: String) {
        compose.onNodeWithTag("assistant-input").performTextInput(question)
        tap("assistant-send")
    }
    /** A card's button is in the thread, which scrolls; the header's and the composer's are not. */
    private fun tap(tag: String) {
        compose.waitForIdle()
        val node = compose.onNodeWithTag(tag)
        if (compose.onAllNodes(hasTestTag(tag) and hasAnyAncestor(hasTestTag("assistant-thread"))).fetchSemanticsNodes().isNotEmpty()) node.performScrollTo()
        node.performClick()
    }
    private fun exists(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun await(tag: String) = compose.waitUntil(30_000) { exists(tag) }
    private fun gone(tag: String) = compose.waitUntil(10_000) { !exists(tag) }
    private fun back() {
        ParcelFileDescriptor.AutoCloseInputStream(instrument.uiAutomation.executeShellCommand("input keyevent KEYCODE_BACK")).use { it.readBytes() }
        compose.waitForIdle(); SystemClock.sleep(500)
    }
    private fun writes() = Json.parseToJsonElement(request("/__stats")).jsonObject["calls"]!!.jsonArray.map { it.jsonObject["path"]!!.jsonPrimitive.content }
    private fun login(setup: String) {
        compose.waitUntil(10000) { app.session.state.value !is AuthState.Restoring }
        runBlocking { app.session.logout() }; request("/__control", """{"reset":true}"""); request("/__control", setup)
        compose.waitUntil(15000) { compose.onAllNodesWithText("Welcome back").fetchSemanticsNodes().isNotEmpty() }
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a07@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a07-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(30000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
    }
    private fun request(path: String, body: String? = null): String = (URL(server + path).openConnection() as HttpURLConnection).run {
        connectTimeout = 5000; readTimeout = 5000
        if (body != null) { requestMethod = "POST"; doOutput = true; outputStream.use { it.write(body.toByteArray()) } }
        check(responseCode == 200); inputStream.bufferedReader().use { it.readText() }.also { disconnect() }
    }
    private fun capture(name: String) {
        compose.waitForIdle(); SystemClock.sleep(500)
        // What TalkBack is given: each node's words, label and whether it can be pressed.
        val tree = StringBuilder()
        fun visit(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 24) return
            val bounds = android.graphics.Rect(); node.getBoundsInScreen(bounds)
            tree.appendLine("${" ".repeat(depth)}${node.className} text=${node.text} desc=${node.contentDescription} click=${node.isClickable} enabled=${node.isEnabled} $bounds")
            for (i in 0 until node.childCount) visit(node.getChild(i), depth + 1)
        }
        visit(instrument.uiAutomation.rootInActiveWindow, 0); File(evidence, "$name-ui.txt").writeText(tree.toString())
        val shot = (1..3).firstNotNullOfOrNull { instrument.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(1000); null } }
        if (shot == null) { File(evidence, "missing-captures.txt").appendText("$name\n"); return }
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }; shot.recycle()
    }
    private fun journey(name: String, block: () -> Unit) {
        instrument.sendStatus(0, Bundle().apply { putString("a07_pid", Process.myPid().toString()) })
        File(evidence, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\napi=${Build.VERSION.SDK_INT}\n")
        try { block(); File(evidence, "$name-result.txt").writeText("PASS\n") }
        catch (e: Throwable) { capture("$name-failure"); File(evidence, "$name-result.txt").writeText(e.stackTraceToString()); throw e }
        finally { File(evidence, "$name-server.json").writeText(request("/__stats")); runBlocking { app.session.logout() } }
    }
}
