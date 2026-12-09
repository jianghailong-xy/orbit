package io.orbitd.android.reader

import android.content.ComponentName
import android.view.inputmethod.InputMethodManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.composer.ComposerShellApplication
import io.orbitd.android.ui.dismissKeyboardOnTap
import io.orbitd.android.ui.rememberDismissKeyboard
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Tapping the chat area (empty space or a message) dismisses the soft keyboard, clears composer focus, and
 * restores the folded phone chrome — while dragging/scrolling, long-pressing to select text, clicking interactive
 * rows, and editing a text field inside a transcript card still work untouched.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ComposerShellApplication::class, qualifiers = "w360dp-h640dp")
class TranscriptKeyboardDismissTest : ReaderChromeFoldFixture() {
    @Test fun tappingEmptyChatAreaOrMessageDismissesKeyboardAndUnfoldsChrome() {
        session()
        signIn(); openSession()
        await { has(hasTestTag("app-bar")) && has(lastRead()) }
        val keyboard = shadowOf(compose.activity.getSystemService(InputMethodManager::class.java))
        val input = hasTestTag("composer-input")

        // Focus composer: keyboard opens and phone chrome folds.
        compose.onNode(input).performClick()
        await { !has(hasTestTag("app-bar")) && has(input and isFocused()) }
        assertTrue("keyboard is shown while typing", keyboard.isSoftInputVisible)

        // Tap empty area at the bottom of the transcript list: keyboard hides and chrome returns.
        compose.onNodeWithTag("transcript-list").performTouchInput { click(Offset(centerX, bottom - 8.dp.toPx())) }
        await { has(hasTestTag("app-bar")) && !has(input and isFocused()) }
        assertFalse("keyboard dismissed after tapping empty chat area", keyboard.isSoftInputVisible)
        assertTrue("branch bar unfolded with chrome", has(hasTestTag("worktree-bar")))

        // Focus again, then tap the user message bubble text (inside SelectionContainer).
        compose.onNode(input).performClick()
        await { !has(hasTestTag("app-bar")) && has(input and isFocused()) }
        assertTrue(keyboard.isSoftInputVisible)

        compose.onNodeWithText("First question").performClick()
        await { has(hasTestTag("app-bar")) && !has(input and isFocused()) }
        assertFalse("keyboard dismissed after tapping user bubble", keyboard.isSoftInputVisible)

        // Focus again, then tap the assistant message text (MarkdownText / SelectionContainer).
        compose.onNode(input).performClick()
        await { !has(hasTestTag("app-bar")) && has(input and isFocused()) }
        assertTrue(keyboard.isSoftInputVisible)

        compose.onNodeWithText("Latest answer 9999").performClick()
        await { has(hasTestTag("app-bar")) && !has(input and isFocused()) }
        assertFalse("keyboard dismissed after tapping assistant message", keyboard.isSoftInputVisible)
    }

    @Test fun scrollingOrLongPressingTranscriptDoesNotDismissKeyboard() {
        session()
        signIn(); openSession()
        await { has(hasTestTag("app-bar")) && has(lastRead()) }
        val input = hasTestTag("composer-input")

        compose.onNode(input).performClick()
        await { !has(hasTestTag("app-bar")) && has(input and isFocused()) }

        // A drag exceeding touch slop is not a tap.
        compose.onNodeWithTag("transcript-list").performTouchInput { swipeDown() }
        compose.waitForIdle()
        assertTrue("dragging does not clear composer focus", has(input and isFocused()))
        assertFalse("chrome stays folded during drag", has(hasTestTag("app-bar")))

        // A long press is not a tap.
        compose.onNodeWithTag("transcript-list").performTouchInput {
            down(Offset(centerX, bottom - 8.dp.toPx()))
            advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100L)
            up()
        }
        compose.waitForIdle()
        assertTrue("long press does not clear composer focus", has(input and isFocused()))
    }

    @Test fun tappingEmptySessionChatAreaDismissesKeyboardEvenWhenComposerIsFirstFocusable() {
        io.orbitd.android.composer.ComposerShell.events = emptyList()
        signIn(); openSession()
        await { has(hasTestTag("app-bar")) && has(hasTestTag("transcript-list")) }
        val keyboard = shadowOf(compose.activity.getSystemService(InputMethodManager::class.java))
        val input = hasTestTag("composer-input")

        compose.onNode(input).performClick()
        await { !has(hasTestTag("app-bar")) && has(input and isFocused()) }
        assertTrue("keyboard is shown while typing in empty session", keyboard.isSoftInputVisible)

        compose.onNodeWithTag("transcript-list").performTouchInput { click(center) }
        await { has(hasTestTag("app-bar")) && !has(input and isFocused()) }
        assertFalse("keyboard dismissed in empty session", keyboard.isSoftInputVisible)

        // Tapping the composer again still re-focuses it normally.
        compose.onNode(input).performClick()
        await { !has(hasTestTag("app-bar")) && has(input and isFocused()) }
        assertTrue("composer can be focused again after dismiss", keyboard.isSoftInputVisible)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w360dp-h640dp")
class DismissKeyboardOnTapInteractionTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    @Test fun cardTextFieldAndButtonsInsideListWorkWhileOutsideTapDismisses() {
        var buttonClicks = 0
        var dismissCount = 0
        compose.setContent {
            val clearFocusAndHide = rememberDismissKeyboard()
            var text by remember { mutableStateOf("") }
            Column(Modifier.fillMaxSize()) {
                LazyColumn(
                    Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .dismissKeyboardOnTap {
                            dismissCount++
                            clearFocusAndHide()
                        }
                        .testTag("chat-area"),
                ) {
                    item {
                        Button(onClick = { buttonClicks++ }, modifier = Modifier.testTag("card-button")) {
                            Text("Action")
                        }
                    }
                    item {
                        OutlinedTextField(
                            value = text,
                            onValueChange = { text = it },
                            modifier = Modifier.fillMaxWidth().testTag("card-field"),
                        )
                    }
                    item {
                        Spacer(Modifier.fillMaxWidth().height(200.dp).testTag("empty-space"))
                    }
                }
            }
        }

        // Tapping a card's text field focuses it without firing dismissKeyboardOnTap.
        compose.onNodeWithTag("card-field").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("card-field").assertIsFocused()
        assertEquals(0, dismissCount)

        // Tapping the focused card text field again keeps focus.
        compose.onNodeWithTag("card-field").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("card-field").assertIsFocused()
        assertEquals(0, dismissCount)

        // Tapping a clickable button inside the list invokes it without firing dismissKeyboardOnTap.
        compose.onNodeWithTag("card-button").performClick()
        compose.waitForIdle()
        assertEquals(1, buttonClicks)
        assertEquals(0, dismissCount)

        // Tapping empty space in the chat area clears focus from the card text field.
        compose.onNodeWithTag("empty-space").performClick()
        compose.waitForIdle()
        assertEquals("tapping empty space fires dismiss", 1, dismissCount)
        compose.onNodeWithTag("card-field").assertIsNotFocused()
    }
}
