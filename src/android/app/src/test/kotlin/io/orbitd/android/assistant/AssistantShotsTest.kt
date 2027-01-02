package io.orbitd.android.assistant

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.NavShell
import io.orbitd.android.NavShellApplication
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.i18n.UiLanguagePreference
import java.io.File
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The assistant as board docs/mocks/assistant-native 01 part 3 draws it, in light and dark. Shots to build/evidence/assistant-android. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AssistantShotsTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() { NavShell.reset(); AssistantFake.reset(); NavShell.routes = AssistantFake::answer }

    @Test @Config(qualifiers = "w393dp-h852dp-notnight-xhdpi") fun light() = shots("light")
    @Test @Config(qualifiers = "w393dp-h852dp-night-xhdpi") fun dark() = shots("dark")

    // The change's links and the drafted report, in both languages at the normal and a large font size.
    @Test @Config(qualifiers = "w393dp-h852dp-notnight-xhdpi") fun cardsEnglish() = cards("en", "1x")
    @Test @Config(qualifiers = "w393dp-h852dp-notnight-xhdpi", fontScale = 1.5f) fun cardsEnglishLarge() = cards("en", "large")
    @Test @Config(qualifiers = "w393dp-h852dp-notnight-xhdpi") fun cardsChinese() = cards("zh-Hans", "1x")
    @Test @Config(qualifiers = "w393dp-h852dp-notnight-xhdpi", fontScale = 1.5f) fun cardsChineseLarge() = cards("zh-Hans", "large")

    private fun cards(language: String, size: String) {
        val app = signIn()
        compose.onNodeWithContentDescription("Open navigation").performClick()
        await("drawer:assistant")
        compose.onNodeWithTag("drawer:assistant").performClick()
        await("assistant-new-conversation")
        val handle = (app.session.state.value as AuthState.SignedIn).handle
        val store = AssistantStore.of(app, handle)
        compose.runOnUiThread { app.l10nStore.update(handle.account, UiLanguagePreference.fromStored(language)) }
        fun open() {
            compose.runOnUiThread { store.newConversation() }; compose.waitForIdle()
            compose.runOnUiThread { store.conversations.clear(); store.show("q1") }
        }
        AssistantFake.said("Turn on recaps for long sessions", "I can turn them on.", AssistantFake.CHANGE)
        AssistantFake.actions = AssistantFake.change("approved")
        open(); await("assistant-open-setting")
        compose.onNodeWithTag("assistant-open-setting").performScrollTo()
        // The second link shares the first's line, or starts the line right under it.
        val undo = compose.onNodeWithTag("assistant-undo").fetchSemanticsNode().boundsInRoot
        val setting = compose.onNodeWithTag("assistant-open-setting").fetchSemanticsNode().boundsInRoot
        assertTrue("$undo $setting", abs(setting.center.y - undo.center.y) <= 1f || abs(setting.top - undo.bottom) <= 1f)
        shot("card-applied-$language-$size")
        AssistantFake.said("Recaps stop after a day", "That is a bug. I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.actions = ""; AssistantFake.feedback = AssistantFake.report()
        open(); await("assistant-feedback-send")
        compose.onNodeWithTag("assistant-feedback-edit").performScrollTo()
        shot("card-report-$language-$size")
    }

    private fun signIn(): OrbitApplication {
        val app = compose.activity.application as OrbitApplication
        compose.waitUntil(60_000) { app.session.state.value is AuthState.SignedOut }
        app.realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app.session) }
        compose.waitUntil(60_000) { compose.waitForIdle(); app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
        return app
    }

    private fun shots(theme: String) {
        val app = signIn()
        compose.onNodeWithContentDescription("Open navigation").performClick()
        await("drawer:assistant"); shot("1-drawer-$theme")
        compose.onNodeWithTag("drawer:assistant").performClick()
        await("assistant-new-conversation"); shot("2-new-$theme")
        // The question box: its hint, the hint with the cursor, and typed words.
        compose.onNodeWithTag("assistant-input").performClick(); shot("2-new-cursor-$theme")
        compose.onNodeWithTag("assistant-input").performTextInput("Why is build-box slow?"); shot("2-new-typed-$theme")
        compose.onNodeWithTag("assistant-input").performTextClearance()
        val store = AssistantStore.of(app, (app.session.state.value as AuthState.SignedIn).handle)
        fun open() {
            compose.runOnUiThread { store.newConversation() }; compose.waitForIdle()
            compose.runOnUiThread { store.conversations.clear(); store.show("q1") }
        }
        AssistantFake.said("Turn on recaps for long sessions", "Recaps are **off** now, so a long session opens on its last message [1]. I can turn them on.\\n\\nSources:\\n[1] [Session recaps](orbit:/help/sessions/recaps)", AssistantFake.CHANGE)
        AssistantFake.checks = AssistantFake.check("sent"); AssistantFake.actions = AssistantFake.change()
        open(); await("assistant-apply"); shot("3-change-$theme")
        compose.onNodeWithTag("assistant-apply").performScrollTo().performClick()
        await("assistant-action:approved"); shot("4-applied-$theme")
        AssistantFake.said("Why is build-box slow?", "I can look at its log and its sign-ins.", AssistantFake.OFFER)
        AssistantFake.checks = ""; AssistantFake.actions = ""
        open(); await("assistant-collect"); shot("5-checks-$theme")
        AssistantFake.checks = AssistantFake.check("collected")
        open(); await("assistant-check-send"); shot("6-collected-$theme")
        AssistantFake.said("Recaps stop after a day", "That is a bug. I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.checks = ""; AssistantFake.feedback = AssistantFake.report(); AssistantFake.admin = "Sam Lee"
        open(); await("assistant-feedback-send"); shot("7-feedback-$theme")
        compose.onNodeWithTag("assistant-no").performScrollTo().performClick()
        await("assistant-stuck-admin"); shot("8-stuck-$theme")
        val updates = listOf(AssistantFake.update("u1", "Thanks, I can see it too.", true), AssistantFake.update("u2", "It is in the next update.", true, "planned"),
            AssistantFake.update("u3", "Found the cause: the recap timer stops after 24 hours.", false), AssistantFake.update("u4", null, false, "resolved"))
        AssistantFake.messages = AssistantFake.question("Recaps stop after a day") + "," + AssistantFake.answer("That is a bug. I drafted a report.", AssistantFake.REPORT_CARD) + "," +
            AssistantFake.question("It is the long sessions") + "," + AssistantFake.answer("Then this says it better.", AssistantFake.REPORT_CARD.replace("f1", "f2"))
        AssistantFake.feedback = AssistantFake.report() + "," + AssistantFake.report(sent = true, updates.joinToString(","), "Recaps stop in long sessions", "f2", "resolved")
        open(); await("assistant-feedback:sent"); shot("10-feedback-updates-and-earlier-draft-$theme")
        compose.onNodeWithTag("assistant-feedback-all").performScrollTo().performClick(); shot("11-feedback-all-updates-$theme")
        AssistantFake.said("Recaps stop after a day", "That is a bug. I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report(sent = true)
        open(); await("assistant-feedback:sent"); shot("12-feedback-sent-$theme")
        compose.runOnUiThread { store.votes.clear() }
        discussion(theme, ::open)
        AssistantFake.past = AssistantFake.row("q1", "Turn on recaps for long sessions") + "," + AssistantFake.row("q2", "Why is build-box offline?", "failed")
        compose.onNodeWithTag("assistant-history-button").performClick()
        await("assistant-history-row"); shot("9-history-$theme")
    }

    /** The discussion, the reply box and the drafted reply, as docs/mocks/user-feedback-replies draws them. */
    private fun discussion(theme: String, open: () -> Unit) {
        val updates = listOf(AssistantFake.update("u1", "Thanks, I can see it too.", true, "planned"),
            AssistantFake.update("u2", "The fix is out. Does a long session still lose its recap?", true),
            AssistantFake.update("u3", "It works in a new session. An old one still stops after a day.", true, sender = true),
            AssistantFake.update("u4", "Old sessions keep the old timer. Start a new one for now.", false), AssistantFake.update("u5", null, false, "resolved"))
        AssistantFake.said("Recaps stop after a day", "That is a bug. I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report(sent = true, updates.joinToString(","), "Recaps stop in long sessions", status = "resolved")
        open(); await("assistant-feedback-reply"); shot("13-discussion-$theme")
        compose.onNodeWithTag("assistant-feedback-reply").performScrollTo().performClick(); shot("14-reply-box-$theme")
        compose.onNodeWithTag("assistant-feedback-reply").performTextInput("Thanks, a new session works."); shot("15-reply-typed-$theme")
        AssistantFake.said("Tell them a new session works", "I drafted a reply. It goes to the admins once you confirm.", AssistantFake.REPLY_CARD)
        AssistantFake.replies = AssistantFake.reply(note = "A new session works. Thanks for the quick fix.", title = "Recaps stop in long sessions")
        open(); await("assistant-reply-send"); shot("16-drafted-reply-$theme")
        compose.onNodeWithTag("assistant-reply-send").performScrollTo().performClick()
        await("assistant-reply:sent"); shot("17-drafted-reply-sent-$theme")
        AssistantFake.replies = AssistantFake.reply(choices = true, title = "Recaps stop in long sessions")
        open(); await("assistant-reply:choose"); shot("18-which-report-$theme")
    }

    private fun await(tag: String) = compose.waitUntil(30_000) {
        org.robolectric.shadows.ShadowLooper.idleMainLooper(); compose.waitForIdle(); compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
        val output = File(root, "src/android/build/evidence/assistant-android").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
