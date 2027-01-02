package io.orbitd.android.assistant

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.NavShell
import io.orbitd.android.NavShellApplication
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The Orbit Assistant through the app's own Activity (board docs/mocks/assistant-native 01 part 3): the drawer's ✦, the sheet, asking,
 * each card an answer carries, the past conversations, and Back. Nothing is changed, collected or sent before its button is pressed.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AssistantShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() {
        NavShell.reset(); AssistantFake.reset()
        NavShell.routes = AssistantFake::answer
    }

    // The entrance

    @Test fun aServerWithoutAnAssistantShowsNoEntrance() {
        AssistantFake.capability = null
        openDrawer()
        await { NavShell.calls.any { it == "GET auth/capabilities" } }
        compose.waitForIdle()
        compose.onNodeWithTag("drawer:settings").assertExists()
        assertFalse(exists("drawer:assistant"))
        assertTrue(NavShell.calls.none { it.contains("help/") })
    }

    @Test fun theMarkIsLeftOfSettingsAndOpensTheSheet() {
        openDrawer()
        await { exists("drawer:assistant") }
        val mark = compose.onNodeWithTag("drawer:assistant").assertContentDescriptionEquals("Orbit Assistant").fetchSemanticsNode().boundsInRoot
        val settings = compose.onNodeWithTag("drawer:settings").fetchSemanticsNode().boundsInRoot
        assertTrue("the ✦ is left of Settings", mark.right <= settings.left && settings.left - mark.right < 40f)
        assertEquals("on the same line", settings.center.y, mark.center.y, 1f)
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-sheet") }
        compose.onNodeWithText("Hi Owner. What can I help with?").assertExists()
        assertEquals(3, compose.onAllNodesWithTag("assistant-suggestion").fetchSemanticsNodes().size)
        listOf("Past conversations", "Close assistant").forEach { compose.onNodeWithContentDescription(it).assertExists() }
        assertFalse("a new conversation has nothing to share", exists("assistant-share"))
        compose.onNodeWithText("Reads only · asks before changing").assertExists()
        // Modal: what is behind it is neither read out nor pressed.
        assertFalse(exists("drawer:settings"))
        assertTrue("opening it asks nothing", AssistantFake.writes.isEmpty())
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:settings").assertExists()
    }

    // Asking

    @Test fun aSuggestionIsAskedAsItStandsAndItsAnswerCitesTheWebHelpCenter() {
        AssistantFake.said("How do I add a second machine?", "Run **orbit enroll** [1].\\n\\n[Machines](orbit:/settings/machines)\\n\\nSources:\\n[1] [Add a machine](orbit:/help/machines/add-a-machine)")
        openAssistant()
        compose.onAllNodesWithTag("assistant-suggestion")[0].performClick()
        await { exists("assistant-answer") }
        assertEquals("""POST help/ask {"content":"How do I add a second machine?","surface":"drawer"}""", AssistantFake.writes.single())
        compose.onNodeWithTag("assistant-question").assertExists()
        compose.onNodeWithText("Machines ›").assertExists()
        compose.onNodeWithContentDescription("Source 1: Add a machine").performScrollTo().assertHeightIsAtLeast(48.dp).performClick()
        compose.waitForIdle()
        val sent = shadowOf(compose.activity).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, sent.action)
        assertEquals("https://a05c.test/help/machines/add-a-machine", sent.dataString)
        assertTrue("the sheet stays open behind the browser", exists("assistant-sheet"))
        compose.onNodeWithTag("assistant-yes").performScrollTo().performClick()
        await { AssistantFake.writes.last() == """POST help/feedback {"kind":"answer","id":"q1:0","helpful":true}""" }
    }

    @Test fun aLinkToTheQuestionsIsAButtonThatOpensThatPageInTheBrowser() {
        AssistantFake.said("How is my report?", "It is planned: [Merge spins](orbit:/help/questions/35Lab). See [Your questions](orbit:/help/questions).")
        openAssistant()
        compose.onAllNodesWithTag("assistant-suggestion")[0].performClick()
        await { exists("assistant-answer") }
        assertFalse("neither is a source", exists("assistant-source"))
        for ((button, path) in listOf("Merge spins ›" to "/help/questions/35Lab", "Your questions ›" to "/help/questions")) {
            compose.onNodeWithText(button).performScrollTo().performClick()
            compose.waitForIdle()
            val sent = shadowOf(compose.activity).nextStartedActivity
            assertEquals(Intent.ACTION_VIEW, sent.action)
            assertEquals("https://a05c.test$path", sent.dataString)
        }
    }

    @Test fun anAnswerIsReadAsItIsWrittenAndThenAFollowUpGoesToTheSameConversation() {
        AssistantFake.messages = AssistantFake.question("Why?")
        AssistantFake.status = "working"
        openAssistant()
        type("Why?")
        compose.onNodeWithTag("assistant-send").performClick()
        await { exists("assistant-working") }
        AssistantFake.draft = "It is **asle"
        await { exists("assistant-answer") }
        compose.onNodeWithTag("assistant-input").assertTextEquals("Ask a follow-up", "")
        type("And then?")
        compose.onNodeWithTag("assistant-send").assertIsNotEnabled()
        AssistantFake.draft = null; AssistantFake.status = "answered"
        AssistantFake.said("Why?", "It is asleep.")
        await { compose.onAllNodes(hasTestTag("assistant-send") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("assistant-send").performClick()
        await { AssistantFake.writes.last() == """POST help/ask/q1/messages {"content":"And then?"}""" }
    }

    @Test fun aRefusedQuestionKeepsItsWordsAndSaysWhy() {
        openAssistant()
        type("Why?")
        AssistantFake.refuse = 429 to "Too many questions. Try again in a minute."
        compose.onNodeWithTag("assistant-send").performClick()
        await { exists("assistant-composer-error") }
        compose.onNodeWithTag("assistant-composer-error").assertTextEquals("Too many questions. Try again in a minute.")
        compose.onNodeWithTag("assistant-input").assertTextEquals("Why?")
    }

    @Test fun anImageGoesUpAsItIsAttachedAndWithTheQuestion() {
        AssistantFake.said("What is this?", "A picture.")
        openAssistant()
        compose.onNodeWithContentDescription("Add an image").assertExists()
        compose.runOnUiThread { repeat(5) { store().attach("shot$it.png", "image/png", byteArrayOf(1, 2)) } }
        await { !store().draft().uploading }
        assertEquals("at most four", 4, store().draft().images.size)
        compose.onNodeWithTag("assistant-composer-error").assertTextEquals("Attach at most 4 images to one message.")
        compose.runOnUiThread { store().draft().images.drop(1).forEach { store().detach(it.id) }; store().attach("notes.pdf", "application/pdf", byteArrayOf(1)) }
        await { compose.onAllNodesWithText("Only PNG, JPEG, WebP or GIF images can be attached").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Reads your images · they go with a report").assertExists()
        type("What is this?")
        compose.onNodeWithTag("assistant-send").performClick()
        await { AssistantFake.writes.last() == """POST help/ask {"content":"What is this?","surface":"drawer","attachmentIds":["i1"]}""" }
        await { store().draft("").images.isEmpty() }
    }

    // The cards

    @Test fun aChangeWaitsForApplyAndCanBeUndone() {
        AssistantFake.said("Turn on recaps", "I can turn them on.", AssistantFake.CHANGE)
        AssistantFake.actions = AssistantFake.change()
        openConversation()
        await { exists("assistant-action:pending") }
        compose.onNodeWithText("Off → On").assertExists()
        compose.onNodeWithText("Proposed by the assistant").assertExists()
        // Closed, opened and read again: still only proposed.
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-action:pending") }
        assertTrue("nothing is applied without a press", AssistantFake.writes.isEmpty())
        compose.onNodeWithTag("assistant-apply").performScrollTo().performClick()
        await { exists("assistant-action:approved") }
        assertEquals(listOf("POST help/ask/q1/actions/a1/approve"), AssistantFake.writes.toList())
        assertFalse(exists("assistant-apply"))
        compose.onNodeWithText("✓ Changed").assertExists()
        // The links are on the "Approved by you" line, or go on from it, each on a full target.
        compose.onNodeWithTag("assistant-undo").performScrollTo()
        assertEquals(bounds(hasText("Approved by you", substring = true)).center.y, bounds(hasTestTag("assistant-undo")).center.y, 1f)
        for (link in listOf("assistant-undo", "assistant-open-setting")) compose.onNodeWithTag(link).assertTouchHeightIsEqualTo(48.dp)
        compose.onNodeWithTag("assistant-undo").performClick()
        await { compose.onAllNodesWithText("Undone").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("""PATCH users/me/preferences {"recaps":false}""", AssistantFake.writes.last())
        compose.onNodeWithTag("assistant-open-setting").performScrollTo().performClick()
        await { !exists("assistant-sheet") }
    }

    @Test fun aDismissedChangeAndARefusedOneSaySo() {
        AssistantFake.said("Turn on recaps", "I can turn them on.", AssistantFake.CHANGE)
        AssistantFake.actions = AssistantFake.change()
        openConversation()
        await { exists("assistant-apply") }
        AssistantFake.refuse = 409 to "It could not be changed now."
        compose.onNodeWithTag("assistant-apply").performScrollTo().performClick()
        await { compose.onAllNodesWithText("It could not be changed now.").fetchSemanticsNodes().isNotEmpty() }
        // The conversation is read again before the buttons take a press.
        await { compose.onAllNodes(hasTestTag("assistant-dismiss") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("assistant-dismiss").performScrollTo().performClick()
        await { exists("assistant-action:dismissed") }
        compose.onNodeWithText("Dismissed. Nothing was changed.").assertExists()
        assertFalse(exists("assistant-apply"))
        assertTrue(AssistantFake.writes.none { it.startsWith("PATCH") })
    }

    @Test fun aMessageToSendAgainAndACommandToCopy() {
        AssistantFake.messages = AssistantFake.question("It stopped") + "," + AssistantFake.answer("Send it again.", """{"kind":"resend-message","actionId":"a2"}""") + "," +
            AssistantFake.question("And here?") + "," + AssistantFake.answer("Run this.", """{"kind":"copy-command","title":"Run on build-box","command":"orbit doctor","note":"It only reads."}""")
        AssistantFake.actions = """{"id":"a2","kind":"resend-message","state":"pending","title":"Re-send","reason":"It timed out.","resend":{"sessionId":"s1","sessionTitle":"Fix login","text":"Go on"}}"""
        openConversation()
        await { exists("assistant-command") }
        compose.onNodeWithText("Re-send the last message").assertExists()
        compose.onNodeWithTag("assistant-apply").assertTextEquals("Re-send")
        compose.onNodeWithTag("assistant-copy").performScrollTo().performClick()
        compose.onNodeWithTag("assistant-copy").assertTextEquals("Copied")
        val clip = compose.activity.getSystemService(android.content.ClipboardManager::class.java).primaryClip!!
        assertEquals("orbit doctor", clip.getItemAt(0).text.toString())
        assertTrue(AssistantFake.writes.isEmpty())
    }

    @Test fun aCardThisBuildDoesNotKnowLeavesTheConversationAndOffersNoPress() {
        AssistantFake.messages = AssistantFake.question("One") + "," + AssistantFake.answer("Still readable.", """{"kind":"book-a-flight","to":"Oslo"}""") + "," +
            AssistantFake.question("Two") + "," + AssistantFake.answer("A new kind of change.", """{"kind":"change-setting","actionId":"a9"}""")
        AssistantFake.actions = """{"id":"a9","kind":"rename-session","state":"pending","title":"Rename the session","reason":"You asked."}"""
        openConversation()
        await { exists("assistant-action:pending") }
        assertEquals(2, compose.onAllNodesWithTag("assistant-answer").fetchSemanticsNodes().size)
        compose.onNodeWithText("Rename the session").assertExists()
        assertFalse(exists("assistant-apply"))
    }

    @Test fun aMachineIsAskedOnlyForWhatIsTickedAndTheResultIsReadBeforeItIsSent() {
        AssistantFake.said("Why is it slow?", "I can check it.", AssistantFake.OFFER)
        openConversation()
        await { exists("assistant-offer") }
        assertTrue(AssistantFake.writes.isEmpty())
        compose.onNodeWithTag("assistant-check-item:disk-space").assertIsOff()
        compose.onNodeWithTag("assistant-check-item:runner-log").assertIsOn()
        compose.onNodeWithTag("assistant-collect").performScrollTo().performClick()
        await { exists("assistant-check:collecting") }
        assertEquals("""POST help/ask/q1/checks {"machineId":"r1","probes":[{"name":"runner-log"},{"name":"engine-status","engine":"CLAUDE"}]}""", AssistantFake.writes.single())
        AssistantFake.checks = AssistantFake.check("collected")
        await { exists("assistant-check:collected") }
        compose.onNodeWithText("Runner log · 2 lines").assertExists()
        compose.onNodeWithText("signed in: yes · version: 2.1.0").assertExists()
        // Where it was collected stands above the first result; View is on the result's first line.
        compose.onNodeWithTag("assistant-result-view:runner-log").performScrollTo().assertHeightIsAtLeast(48.dp)
        val name = bounds(hasText("Runner log · 2 lines"))
        assertTrue(bounds(hasText("Collected from build-box", substring = true)).bottom < bounds(hasTestTag("assistant-result:runner-log")).top)
        assertEquals(name.center.y, bounds(hasTestTag("assistant-result-view:runner-log")).center.y, 4f)
        compose.onNodeWithTag("assistant-result-view:runner-log").performClick()
        compose.onNodeWithText("connected\nsession s1 started").assertExists()
        assertEquals("collected is not sent", 1, AssistantFake.writes.size)
        compose.onNodeWithTag("assistant-check-send").performScrollTo().performClick()
        await { exists("assistant-check:sent") }
        assertEquals("POST help/ask/q1/checks/c1/send", AssistantFake.writes.last())
    }

    @Test fun collectedChecksCanBeDiscardedAndAnOfflineMachineIsNotAsked() {
        AssistantFake.said("Why is it slow?", "I can check it.", AssistantFake.OFFER.replace("\"unavailable\":null", "\"unavailable\":\"offline\""))
        AssistantFake.checks = AssistantFake.check("collected")
        openConversation()
        await { exists("assistant-check:collected") }
        compose.onNodeWithTag("assistant-check-discard").performScrollTo().performClick()
        await { exists("assistant-offer:offline") }
        assertEquals("POST help/ask/q1/checks/c1/discard", AssistantFake.writes.single())
        compose.onNodeWithText("build-box is offline").assertExists()
        assertFalse(exists("assistant-collect"))
    }

    @Test fun aReportIsReadAndEditedBeforeItIsSent() {
        AssistantFake.said("Recaps stop", "I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report()
        AssistantFake.page = """{"route":"/tasks","label":"Tasks","errors":[]}"""
        openConversation()
        await { exists("assistant-feedback:offered") }
        compose.onNodeWithText("Goes to the admins of this Orbit").assertExists()
        assertTrue(AssistantFake.writes.isEmpty())
        compose.onNodeWithTag("assistant-feedback-edit").performScrollTo().performClick()
        compose.onNodeWithTag("assistant-feedback-title").performScrollTo().performTextReplacement("Recaps stop after a day")
        compose.onNodeWithTag("assistant-feedback-edit").performScrollTo().performClick()
        compose.onNodeWithText("Bug: Recaps stop after a day").assertExists()
        compose.onNodeWithTag("assistant-feedback-page").performScrollTo().performClick()
        compose.onNodeWithTag("assistant-image-remove").performScrollTo().performClick()
        // The edit outlives the sheet.
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-feedback-send") }
        compose.onNodeWithTag("assistant-feedback-send").performScrollTo().performClick()
        await { exists("assistant-feedback:sent") }
        assertEquals("""POST help/ask/q1/feedback/f1 {"feedback":"bug","title":"Recaps stop after a day","report":"What I did\nOpened a session.","includePage":false}""",
            AssistantFake.writes.last())
    }

    @Test fun aSentReportShowsItsDiscussionFromTheFirstUnreadUpdateAndFoldsWhatIsBefore() {
        AssistantFake.said("Recaps stop", "I drafted a report.", AssistantFake.REPORT_CARD)
        fun updates(read: Boolean) = listOf(AssistantFake.update("u1", "In the next update.", true, "planned"), AssistantFake.update("u2", "Found the cause.", read),
            AssistantFake.update("u3", null, read, "resolved")).joinToString(",")
        AssistantFake.feedback = AssistantFake.report(sent = true, updates(false), status = "resolved")
        openConversation()
        await { exists("assistant-feedback:sent") }
        compose.onNodeWithText("Your bug report").assertExists()
        compose.onNodeWithTag("assistant-feedback-status").assertTextEquals("Resolved")
        await { "POST help/ask/q1/feedback/f1/updates/u3/read" in AssistantFake.writes }
        // Read, the marks stay while the person reads.
        AssistantFake.feedback = AssistantFake.report(sent = true, updates(true), status = "resolved")
        compose.runOnUiThread { store().sendChecks("q1", "none") } // any answer reads the conversation again
        await { store().conversations["q1"]!!.feedback[0].updates.all { it.read } }
        assertSaid("Found the cause.", "Resolved")
        assertEquals(2, compose.onAllNodesWithTag("assistant-feedback-new").fetchSemanticsNodes().size)
        compose.onNodeWithTag("assistant-feedback-all").assertTextEquals("Show 1 earlier message").performScrollTo().performClick()
        assertSaid("In the next update.", "Found the cause.", "Resolved")
        assertEquals(2, compose.onAllNodesWithTag("assistant-feedback-new").fetchSemanticsNodes().size)
        assertFalse(exists("assistant-feedback-all"))
        assertTrue("nobody is named", compose.onAllNodesWithText("Sam", substring = true).fetchSemanticsNodes().isEmpty())
        assertFalse("no Did this answer it?", exists("assistant-no"))
        assertEquals(1, AssistantFake.writes.count { it.endsWith("/read") })
    }

    @Test fun onceAllAreReadOnlyTheNewestUpdateShows() {
        AssistantFake.said("Recaps stop", "I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report(sent = true, (1..3).joinToString(",") { AssistantFake.update("u$it", "Update $it.", true) }, status = "planned")
        openConversation()
        await { exists("assistant-feedback:sent") }
        assertSaid("Update 3.")
        compose.onNodeWithTag("assistant-feedback-all").assertTextEquals("Show 2 earlier messages")
        assertEquals(0, compose.onAllNodesWithTag("assistant-feedback-new").fetchSemanticsNodes().size)
        assertTrue(AssistantFake.writes.isEmpty())
    }

    @Test fun thePersonsOwnReplyIsNotAnUnreadUpdate() {
        AssistantFake.said("Recaps stop", "I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report(sent = true, AssistantFake.update("u1", "Found the cause.", true) + "," +
            AssistantFake.update("r1", "It still stops.", read = false, sender = true), status = "planned")
        openConversation()
        await { exists("assistant-feedback:sent") }
        assertSaid("Found the cause.", "It still stops.")
        compose.onNodeWithTag("assistant-feedback-said:you").assert(hasAnyDescendant(hasText("You")))
        compose.onNodeWithTag("assistant-feedback-said:admins").assert(hasAnyDescendant(hasText("Admins")))
        compose.onNodeWithTag("assistant-feedback-said:you").performScrollTo()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        assertFalse(exists("assistant-feedback-new"))
        assertTrue(AssistantFake.writes.isEmpty())
    }

    @Test fun aReplyIsSentOnceAndStandsInTheList() {
        AssistantFake.said("Recaps stop", "I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report(sent = true, AssistantFake.update("u1", "Found the cause.", true), status = "planned")
        openConversation()
        await { exists("assistant-feedback-reply") }
        assertFalse("one line until it is used", exists("assistant-feedback-reply-send"))
        compose.onNodeWithTag("assistant-feedback-reply").performScrollTo().performClick()
        compose.onNodeWithTag("assistant-feedback-reply-send").assertIsNotEnabled()
        compose.onNodeWithText("The admins see it").assertExists()
        compose.onNodeWithTag("assistant-feedback-reply").performTextInput("It still stops.")
        // What is written outlives the sheet.
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-feedback-reply-send") }
        compose.onNodeWithTag("assistant-feedback-reply").assertTextEquals("It still stops.")
        assertTrue("sent without a press", AssistantFake.writes.isEmpty())
        // Refused, the words stay and it says why.
        AssistantFake.refuse = 429 to "You can send 50 replies a day on one report."
        compose.onNodeWithTag("assistant-feedback-reply-send").performScrollTo().performClick()
        await { compose.onAllNodesWithText("You can send 50 replies a day on one report.").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("assistant-feedback-reply").assertTextEquals("It still stops.")
        AssistantFake.writes.clear()
        // Two presses while the first is out are one reply.
        val card = store().conversations["q1"]!!.feedback[0]
        compose.runOnUiThread { store().reply("q1", card); store().reply("q1", card) }
        await { !exists("assistant-feedback-reply-send") }
        assertSaid("Found the cause.", "It still stops.")
        assertEquals(listOf("""POST help/ask/q1/feedback/f1/replies {"note":"It still stops."}"""), AssistantFake.writes.toList())
        assertFalse("their own words are no news", exists("assistant-feedback-new"))
    }

    @Test fun aDraftedReplyIsSentOnlyByItsPressAsThePersonEditedIt() {
        AssistantFake.said("Tell them it works", "I drafted a reply.", AssistantFake.REPLY_CARD)
        AssistantFake.replies = AssistantFake.reply()
        openConversation()
        await { exists("assistant-reply:offered") }
        for (words in listOf("Reply to the admins", "Drafted by the assistant", "About: Recaps stop", "It works.")) compose.onNodeWithText(words).assertExists()
        compose.onNodeWithTag("assistant-reply-edit").performScrollTo().performClick()
        compose.onNodeWithTag("assistant-reply-note").performScrollTo().performTextReplacement(" ")
        compose.onNodeWithTag("assistant-reply-send").assertIsNotEnabled()
        compose.onNodeWithTag("assistant-reply-note").performTextReplacement("It works now.")
        compose.onNodeWithTag("assistant-reply-edit").performScrollTo().performClick()
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-reply:offered") }
        compose.onNodeWithText("It works now.").assertExists()
        assertTrue("sent without a press", AssistantFake.writes.isEmpty())
        compose.onNodeWithTag("assistant-reply-send").performScrollTo().performClick()
        await { exists("assistant-reply:sent") }
        assertEquals(listOf("""POST help/ask/q1/replies/p1 {"note":"It works now.","feedbackId":"f1"}"""), AssistantFake.writes.toList())
        compose.onNodeWithText("✓ Reply sent to the admins").assertExists()
        assertFalse(exists("assistant-reply-send"))
        assertFalse("no Did this answer it?", exists("assistant-no"))
    }

    @Test fun aDraftedReplyAsksWhichReportAndCanBeLeftUnsent() {
        AssistantFake.said("Tell them it works", "Which one?", AssistantFake.REPLY_CARD)
        AssistantFake.replies = AssistantFake.reply(choices = true)
        openConversation()
        await { exists("assistant-reply:choose") }
        assertFalse(exists("assistant-reply-send"))
        compose.onAllNodesWithTag("assistant-reply-choice").assertCountEquals(2)[1].performScrollTo().performClick()
        compose.onNodeWithText("About: Recaps stop").assertExists()
        compose.onNodeWithTag("assistant-reply-discard").performScrollTo().performClick()
        await { !exists("assistant-reply:offered") }
        assertTrue(AssistantFake.writes.isEmpty())
    }

    @Test fun openTheDiscussionBringsTheReportsCardIntoView() {
        AssistantFake.messages = AssistantFake.question("Recaps stop") + "," + AssistantFake.answer("I drafted a report.", AssistantFake.REPORT_CARD) + "," +
            AssistantFake.question("Something long") + "," + AssistantFake.answer((1..80).joinToString("\\n\\n") { "Line $it" }, AssistantFake.REPLY_CARD)
        AssistantFake.feedback = AssistantFake.report(sent = true, AssistantFake.update("u1", "Found the cause.", true))
        AssistantFake.replies = AssistantFake.reply(sent = true)
        openConversation()
        await { exists("assistant-reply-open") }
        fun onScreen() = bounds(hasTestTag("assistant-feedback:sent")).height > 0
        compose.onNodeWithTag("assistant-reply-open").performScrollTo()
        assertFalse(onScreen())
        compose.onNodeWithTag("assistant-reply-open").performClick()
        await { onScreen() }
        assertNull(store().wantedReport)
    }

    @Test fun anUpdateIsReadOnlyOnceItIsOnScreen() {
        AssistantFake.messages = AssistantFake.question("Recaps stop") + "," + AssistantFake.answer("I drafted a report.", AssistantFake.REPORT_CARD) + "," +
            AssistantFake.question("Something long") + "," + AssistantFake.answer((1..80).joinToString("\\n\\n") { "Line $it" })
        AssistantFake.feedback = AssistantFake.report(sent = true, AssistantFake.update("u1", "Found the cause.", false))
        openConversation()
        await { exists("assistant-feedback:sent") }
        await { compose.onAllNodes(hasTestTag("assistant-no")).fetchSemanticsNodes().any { it.boundsInRoot.height > 0 } }
        assertTrue("read before it was seen", AssistantFake.writes.isEmpty())
        compose.onNodeWithTag("assistant-feedback-update").performScrollTo()
        await { AssistantFake.writes.toList() == listOf("POST help/ask/q1/feedback/f1/updates/u1/read") }
    }

    @Test fun anEarlierDraftFoldsAndCannotBeSentUntilShowOpensIt() {
        AssistantFake.messages = AssistantFake.question("Recaps stop") + "," + AssistantFake.answer("I drafted a report.", AssistantFake.REPORT_CARD) + "," +
            AssistantFake.question("It is the setting") + "," + AssistantFake.answer("Here it is again.", AssistantFake.REPORT_CARD.replace("f1", "f2"))
        AssistantFake.feedback = AssistantFake.report() + "," + AssistantFake.report(id = "f2")
        openConversation()
        await { exists("assistant-feedback:earlier") }
        compose.onNodeWithText("Earlier draft, not sent").assertExists()
        assertEquals("only the later one can be sent", 1, compose.onAllNodesWithTag("assistant-feedback-send").fetchSemanticsNodes().size)
        compose.onNodeWithTag("assistant-feedback-send").performScrollTo().performClick()
        await { exists("assistant-feedback:sent") }
        assertTrue(AssistantFake.writes.single().startsWith("POST help/ask/q1/feedback/f2 "))
        assertFalse(exists("assistant-feedback-send"))
        compose.onNodeWithTag("assistant-feedback-earlier-show").performScrollTo().performClick()
        await { exists("assistant-feedback:offered") }
        // Opened, it stays open.
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-feedback:sent") }
        compose.onNodeWithTag("assistant-feedback-send").assertExists()
        assertFalse(exists("assistant-feedback:earlier"))
    }

    @Test fun aReportThatIsSentTakesTheQuestionAndStillStuckAway() {
        AssistantFake.said("Recaps stop", "I drafted a report.", AssistantFake.REPORT_CARD)
        AssistantFake.feedback = AssistantFake.report()
        AssistantFake.admin = "Sam Lee"
        openConversation()
        await { exists("assistant-no") }
        compose.onNodeWithTag("assistant-no").performScrollTo().performClick()
        await { exists("assistant-stuck") }
        compose.onNodeWithTag("assistant-feedback-send").performScrollTo().performClick()
        await { exists("assistant-feedback:sent") }
        compose.onNodeWithTag("assistant-feedback-status").assertTextEquals("Sent")
        assertFalse(exists("assistant-no"))
        assertFalse(exists("assistant-stuck"))
    }

    @Test fun noOpensStillStuckWhichHandsTheConversationToAnAdmin() {
        AssistantFake.said("Why?", "Because.")
        AssistantFake.admin = "Sam Lee"
        openConversation()
        await { exists("assistant-no") }
        assertFalse(exists("assistant-stuck"))
        compose.onNodeWithTag("assistant-no").performScrollTo().performClick()
        await { exists("assistant-stuck-admin") }
        compose.onNodeWithTag("assistant-stuck-retry").performScrollTo().performClick()
        await { """POST help/ask/q1/stuck {"choice":"retry"}""" in AssistantFake.writes }
        compose.onNodeWithTag("assistant-input").assertIsFocused()
        compose.onNodeWithTag("assistant-stuck-admin").performScrollTo().performClick()
        await { compose.onAllNodesWithText("Sent to Sam Lee. It is in their tasks.").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, AssistantFake.writes.count { it == "POST help/ask/q1/admin" })
        compose.onNodeWithTag("assistant-stuck-admin").assertIsNotEnabled()
    }

    // The past conversations, Back and the draft

    @Test fun aPastConversationGoesOnAndBackClosesTheHistoryThenTheSheet() {
        AssistantFake.past = AssistantFake.row("q1", "Why is build-box offline?") + "," + AssistantFake.row("q2", "An older one", "failed")
        AssistantFake.said("Why is build-box offline?", "It is asleep.")
        openAssistant()
        compose.onNodeWithTag("assistant-history-button").performClick()
        await { compose.onAllNodesWithTag("assistant-history-row").fetchSemanticsNodes().size == 2 }
        compose.onNodeWithText("Did not finish").assertExists()
        assertTrue("the conversation stays under the card", exists("assistant-input"))
        back()
        await { !exists("assistant-history") }
        assertTrue("Back leaves the history, not the sheet", exists("assistant-new-conversation"))
        compose.onNodeWithTag("assistant-history-button").performClick()
        await { compose.onAllNodesWithTag("assistant-history-row").fetchSemanticsNodes().size == 2 }
        compose.onAllNodesWithTag("assistant-history-row")[0].performClick()
        await { exists("assistant-answer") }
        assertFalse(exists("assistant-history"))
        startNew()
        await { exists("assistant-new-conversation") }
        back()
        await { !exists("assistant-sheet") }
        assertTrue("then the sheet, onto the drawer it was opened from", exists("drawer:settings"))
        assertFalse(compose.activity.isFinishing)
    }

    @Test fun aConversationIsSharedFromTheHead() {
        AssistantFake.said("Why?", "Because.")
        openConversation()
        await { exists("assistant-share") }
        compose.onNodeWithTag("assistant-share").performClick()
        await { exists("share-sheet") && "GET help/ask/q1/share" in NavShell.calls }
        compose.onNodeWithText("Share conversation").assertExists()
        assertTrue("nothing is public until the person says so", AssistantFake.writes.isEmpty())
    }

    @Test fun theDraftSurvivesClosingAndTurningTheScreen() {
        openAssistant()
        type("Half a question")
        compose.onNodeWithTag("assistant-back").performClick()
        await { !exists("assistant-sheet") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-input") }
        compose.onNodeWithTag("assistant-input").assertTextEquals("Half a question")
        compose.activityRule.scenario.recreate()
        await { exists("assistant-input") }
        compose.onNodeWithTag("assistant-input").assertTextEquals("Half a question")
        assertTrue(AssistantFake.writes.isEmpty())
    }

    @Test fun aNewConversationIsNotTakenBackByAQuestionStillOnItsWay() {
        AssistantFake.said("Why?", "Because.")
        val held = CompletableDeferred<Unit>().also { NavShell.holdAsk = it }
        openAssistant()
        type("Why?")
        compose.onNodeWithTag("assistant-send").performClick()
        startNew()
        await { compose.onAllNodes(hasTestTag("assistant-input") and hasText("Why?")).fetchSemanticsNodes().isEmpty() }
        type("Another one")
        val reads = NavShell.calls.count { it == "GET help/ask/conversations" }
        held.complete(Unit)
        await { NavShell.calls.count { it == "GET help/ask/conversations" } > reads }
        assertTrue("the new conversation is still on screen", exists("assistant-new-conversation"))
        assertNull(store().askId)
        compose.onNodeWithTag("assistant-input").assertTextEquals("Another one")
        compose.onNodeWithTag("assistant-send").assertIsEnabled()
    }

    @Test fun aQuestionRefusedAfterNewConversationComesBackWithItsWords() {
        val held = CompletableDeferred<Unit>().also { NavShell.holdAsk = it }
        openAssistant()
        type("Why?")
        AssistantFake.refuse = 429 to "Too many questions. Try again in a minute."
        compose.onNodeWithTag("assistant-send").performClick()
        startNew()
        held.complete(Unit)
        await { exists("assistant-composer-error") }
        compose.onNodeWithTag("assistant-input").assertTextEquals("Why?")
    }

    /** What the sent report's updates say, from the top down. */
    private fun assertSaid(vararg words: String) {
        val rows = compose.onAllNodesWithTag("assistant-feedback-update").assertCountEquals(words.size)
        words.forEachIndexed { i, text -> rows[i].assert(hasAnyDescendant(hasText(text))) }
        val tops = rows.fetchSemanticsNodes().map { it.positionInRoot.y }
        assertEquals(tops.sorted(), tops)
    }

    private fun app() = compose.activity.application as OrbitApplication
    private fun store() = AssistantStore.of(app(), (app().session.state.value as AuthState.SignedIn).handle)
    private fun bounds(of: SemanticsMatcher) = compose.onNode(of).fetchSemanticsNode().boundsInRoot
    private fun exists(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(30_000) { org.robolectric.shadows.ShadowLooper.idleMainLooper(); compose.waitForIdle(); condition() }
    private fun type(text: String) { compose.onNodeWithTag("assistant-input").performTextInput(text); compose.waitForIdle() }
    private fun back() { compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }; compose.waitForIdle() }

    /** ◷, then ＋ in its card. */
    private fun startNew() {
        compose.onNodeWithTag("assistant-history-button").performClick()
        await { exists("assistant-new") }
        compose.onNodeWithTag("assistant-new").performClick()
    }

    private fun openDrawer() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        compose.waitUntil(60_000) { compose.waitForIdle(); app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.waitForIdle()
    }
    private fun openAssistant() {
        openDrawer()
        await { exists("drawer:assistant") }
        compose.onNodeWithTag("drawer:assistant").performClick()
        await { exists("assistant-input") }
    }
    /** The sheet on the past conversation `q1`. */
    private fun openConversation() {
        openAssistant()
        compose.runOnUiThread { store().show("q1") }
        compose.waitForIdle()
    }
}
