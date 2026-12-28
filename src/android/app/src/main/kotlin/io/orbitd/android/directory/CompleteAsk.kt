package io.orbitd.android.directory

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The question Complete asks first when the session still has questions waiting on the owner (web `COMPLETE_WITH_QUESTIONS_COPY`):
 * the app's one dialog, so it outlives the menu that asked. [confirm] completes with `withdrawPendingQuestions`; Keep it open sends nothing.
 */
internal object CompleteAsk {
    class Ask(val sessionId: String, val count: Int, val confirm: () -> Unit)

    private val current = MutableStateFlow<Ask?>(null)
    val ask: StateFlow<Ask?> = current.asStateFlow()

    fun show(ask: Ask) { current.value = ask }
    fun dismiss() { current.value = null }
}

@Composable
internal fun CompleteAskDialog() {
    val ask by CompleteAsk.ask.collectAsState()
    val shown = ask ?: return
    val l10n = LocalOrbitL10n.current
    AlertDialog(onDismissRequest = CompleteAsk::dismiss, modifier = Modifier.testTag("complete-ask"),
        title = { Text(OwnerRequests.completeWithQuestionsTitle(shown.count, l10n)) },
        text = { Text(OwnerRequests.completeWithQuestionsDescription(shown.count, l10n)) },
        confirmButton = { TextButton({ CompleteAsk.dismiss(); shown.confirm() }) { Text(l10n.t(Sessions.ownerRequestCompleteConfirm)) } },
        dismissButton = { TextButton(CompleteAsk::dismiss) { Text(l10n.t(Sessions.ownerRequestCompleteCancel)) } })
}
