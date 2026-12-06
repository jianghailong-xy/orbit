package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.translation.UserTranslationFoot
import io.orbitd.android.ui.OrbitTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The guest's held message as the guest view draws it (board docs/mocks/guest-held-message, frames 5–6): the production foot, stacked,
 * in its two states — the "Translating…" chip, and the failure line over Retry · Send as written · Cancel, each press reaching its own door. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class GuestHeldFootTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun show(content: @Composable () -> Unit) {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) { Surface { Column { content() } } } } }
        compose.waitForIdle()
    }
    private fun has(text: String) = compose.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun turn(state: Translation.TurnState) = Translation.Turn(state, "zh-Hans", "好的，请直接修复，然后跑一遍测试")

    @Test fun aTranslatingMessageWearsTheChipAndNoPresses() {
        show { UserTranslationFoot(turn(Translation.TurnState.TRANSLATING), false, {}, retry = {}, sendAsWritten = {}, cancel = {}, stacked = true) }
        assertTrue(has("Translating…"))
        assertFalse(has("Retry") || has("Send as written") || has("Cancel"))
    }

    @Test fun aFailedMessageSaysSoAndEachPressReachesItsOwnDoor() {
        val pressed = mutableListOf<String>()
        show {
            UserTranslationFoot(turn(Translation.TurnState.FAILED), false, {}, retry = { pressed += "retry" }, sendAsWritten = { pressed += "asWritten" },
                cancel = { pressed += "cancel" }, stacked = true)
        }
        assertTrue(has("Couldn't translate, so it wasn't sent"))
        compose.onNodeWithText("Retry", useUnmergedTree = true).performClick()
        compose.onNodeWithText("Send as written", useUnmergedTree = true).performClick()
        compose.onNodeWithText("Cancel", useUnmergedTree = true).performClick()
        assertEquals(listOf("retry", "asWritten", "cancel"), pressed)
    }

    @Test fun theSentenceSitsOnALineOfItsOwnOverThePresses() {
        show { UserTranslationFoot(turn(Translation.TurnState.FAILED), false, {}, retry = {}, sendAsWritten = {}, cancel = {}, stacked = true) }
        val sentence = compose.onNodeWithText("Couldn't translate, so it wasn't sent", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val retry = compose.onNodeWithText("Retry", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("the presses are under the sentence", retry.top >= sentence.bottom - 1)
    }
}
