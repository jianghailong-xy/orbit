package io.orbitd.android.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp

/**
 * A card while a phone's composer holds the keyboard (iOS `ConsoleView.TypingFold`): folded to no height, not
 * removed, so an open list, the branch bar's sheet host and a "View tasks ›" press made meanwhile all keep their
 * state, and the cards come back as they were when the keyboard goes. A wide page never folds.
 */
internal fun Modifier.typingFold(folded: Boolean): Modifier =
    if (!folded) this else height(0.dp).clipToBounds().clearAndSetSemantics { }

/** Clears input focus and hides the soft keyboard — used when tapping the conversation area above a composer. */
@Composable
internal fun rememberDismissKeyboard(): () -> Unit {
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    return remember(focusManager, keyboard) {
        {
            focusManager.clearFocus()
            keyboard?.hide()
        }
    }
}

/**
 * Calls [dismiss] when an unconsumed tap lands on this area (e.g. a conversation transcript above a composer).
 * Runs in [PointerEventPass.Main] with `requireUnconsumed = true` and does not consume events, so clicks on
 * interactive children (links, buttons, card text fields), drags/scrolls, and long-press text selection work
 * untouched.
 */
internal fun Modifier.dismissKeyboardOnTap(dismiss: () -> Unit): Modifier = pointerInput(dismiss) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = true, pass = PointerEventPass.Main)
        val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
            waitForUpOrCancellation(pass = PointerEventPass.Main)
        }
        if (up != null && (up.position - down.position).getDistance() < viewConfiguration.touchSlop) dismiss()
    }
}
