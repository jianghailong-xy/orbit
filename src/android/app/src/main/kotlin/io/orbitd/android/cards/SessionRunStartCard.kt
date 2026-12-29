package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.composer.MachineSetupCopy
import io.orbitd.android.composer.WorkspaceClone
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.ClaudeRegionCopy
import io.orbitd.android.core.cards.SessionRunStart
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.reader.EngineErrors
import io.orbitd.android.reader.SessionConsole
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.tasks.TaskApi
import io.orbitd.android.tasks.deviceRefusal
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import java.util.UUID

/**
 * "This run never started" (A08-5; iOS 698b707ea `SessionRunStartCard`): the one surface that answers "why is nothing happening" for
 * a run that produced nothing — first in the band above the composer, and kept while a phone types. A refused source offers "Start it
 * again", a new run of the session's task, and the press is the task's own Run door (`POST /tasks/:id/execute` with a fresh
 * `triggerId`); this conversation stays refused, so the card stays, and a new run that fails the same way draws its own card there.
 *
 * A Claude turn the runner refused for its region (board 03, iOS `SessionRunStartCardView`) names the place [console] read off the
 * runner, and offers its three ways out where this page can make them: Use another provider lists the credentials the session's Claude
 * Code can move to here, Move to another machine opens the session's own Move ([move], null where it can't move), and Check again asks
 * the runner to check now, drawn only where the runner checks at all. The presses wrap where a row can't hold them all — a phone holds
 * two of the three — in the card's order, the order they are read in.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SessionRunStartCard(app: OrbitApplication, handle: SessionHandle, detail: JsonObject?, fresh: Boolean, console: SessionConsole,
    chat: () -> Unit, sendAgain: () -> Unit, openRunner: (String) -> Unit, move: (() -> Unit)?,
    queuedReason: String? = null, signedIn: Boolean = false, hasOpenTranscriptRepair: Boolean = false, retryClone: (suspend () -> Unit)? = null) {
    detail ?: return
    val status = detail.text("runStatus") ?: detail.text("status")
    val isQueued = status == "PENDING" || status == "QUEUED" || detail.text("runState") == "QUEUED"
    if (hasOpenTranscriptRepair && !isQueued) return
    val runner = detail.obj("assignedRunner")
    val l10n = LocalOrbitL10n.current
    val runnerName = console.runnerName ?: runner?.let {
        RunnerPage.nameOf(detail.text("assignedRunnerId") ?: it.text("id"), it.text("name"), it.text("displayName")).takeIf { n -> n.isNotEmpty() }
    }
    val runnerVersion = console.runnerVersion ?: runner?.text("version")
    val card = SessionRunStart.card(
        detail, runnerName, runnerVersion, console.region,
        engine = console.engine,
        signedIn = signedIn,
        queuedReason = queuedReason,
        cloneRepository = WorkspaceClone.repositoryOf(detail.obj("workspace")?.text("repoUrl")),
        isAutoRetryError = { EngineErrors.isUsageLimitErrorText(it) || EngineErrors.isRetryableApiErrorText(it) },
        readerId = LocalAccounts.current.user?.id,
        l10n = l10n,
    ) ?: return
    val api = remember(handle) { TaskApi(app.session, handle) { app.canWrite(handle) } }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val taskId = detail.text("taskId")
    val runnerId = detail.text("assignedRunnerId") ?: runner?.text("id")
    var starting by remember(detail.text("id")) { mutableStateOf(false) }
    var retryingClone by remember(detail.text("id")) { mutableStateOf(false) }
    var said by remember(detail.text("id")) { mutableStateOf<String?>(null) }
    // Use another provider's list of the credentials the session's Claude Code can move to.
    var choosingProvider by remember(detail.text("id")) { mutableStateOf(false) }
    val otherProviders = console.otherProviders
    val warn = LocalOrbitColors.current.needsYou
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val linkStyle = TextLinkStyles(SpanStyle(color = MaterialTheme.colorScheme.primary))
    /** Whether this page can make the press: a press that goes nowhere is not drawn (web parity). */
    fun drawable(action: SessionRunStart.Action) = when (action.kind) {
        SessionRunStart.Kind.OTHER_PROVIDER -> otherProviders.isNotEmpty()
        SessionRunStart.Kind.MOVE_SESSION -> move != null
        // Only where the runner checks at all (`region` is null where it doesn't).
        SessionRunStart.Kind.CHECK_AGAIN -> console.region != null
        SessionRunStart.Kind.RETRY_CLONE -> retryClone != null
        else -> true
    }
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp).background(warn.copy(alpha = 0.08f), RoundedCornerShape(10.dp))
        .padding(10.dp).testTag("session-run-start"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(16.dp), tint = warn)
            Text(card.title ?: SessionRunStart.title(l10n), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold), color = warn)
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (card.why.isNotEmpty()) Text(card.why, Modifier.testTag("session-run-start:why"), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold))
            // The body, and after it the page it cites (the region check's Supported regions), in the link colour.
            if (card.body.isNotEmpty() || card.link != null) {
                Text(buildAnnotatedString {
                    append(card.body)
                    card.link?.let { link ->
                        if (card.body.isNotEmpty()) append(" ")
                        withLink(LinkAnnotation.Url(link.url, linkStyle)) { append(link.label) }
                    }
                }, Modifier.testTag("session-run-start:body"), style = MaterialTheme.typography.bodySmall, color = secondary)
            }
        }
        // Each line wraps, never cut: "Checked 19:58 · Claude’s connection: mainland China (no proxy)" takes two lines on a phone.
        if (card.lines.isNotEmpty()) SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                card.lines.forEachIndexed { index, line ->
                    Text(line, Modifier.testTag("session-run-start:line:$index"),
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = secondary)
                }
            }
        }
        if (card.actions.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            card.actions.filter(::drawable).forEach { action ->
                val enabled = when (action.kind) {
                    SessionRunStart.Kind.START_IT_AGAIN -> fresh && !starting && taskId != null
                    SessionRunStart.Kind.SEND_IT_AGAIN -> fresh
                    SessionRunStart.Kind.OPEN_RUNNER, SessionRunStart.Kind.OPEN_PROVIDERS -> runnerId != null
                    SessionRunStart.Kind.RETRY_CLONE -> fresh && !retryingClone
                    SessionRunStart.Kind.CHAT_ABOUT_THIS -> true
                    SessionRunStart.Kind.OTHER_PROVIDER, SessionRunStart.Kind.MOVE_SESSION -> fresh
                    // Asked of a runner that is there to check, one check at a time.
                    SessionRunStart.Kind.CHECK_AGAIN -> !console.regionChecking &&
                        console.runner?.let { !RunnerPage.isOffline(it, System.currentTimeMillis()) } == true
                }
                val press = {
                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    when (action.kind) {
                        SessionRunStart.Kind.START_IT_AGAIN -> taskId?.let { task -> scope.launch {
                            starting = true; said = null
                            try {
                                api.execute(task, UUID.randomUUID().toString(), revision = "run-start:${detail.text("id")}")
                                said = l10n.t(SessionRunStart.startingAgain)
                            } catch (cancel: CancellationException) { throw cancel }
                            catch (failure: Exception) { said = l10n.t(Projects.runStartAgainFailed, mapOf("reason" to failureReason(failure, l10n))) }
                            finally { starting = false; app.realtime.refreshSession() }
                        } }
                        SessionRunStart.Kind.SEND_IT_AGAIN -> sendAgain()
                        SessionRunStart.Kind.OPEN_RUNNER -> runnerId?.let(openRunner)
                        SessionRunStart.Kind.OPEN_PROVIDERS -> runnerId?.let { console.openRunner(it, console.engine) }
                        SessionRunStart.Kind.RETRY_CLONE -> scope.launch {
                            retryingClone = true
                            try { retryClone?.invoke() }
                            catch (cancel: CancellationException) { throw cancel }
                            catch (failure: Exception) {
                                OrbitToasts.show(MachineSetupCopy.cloneRetryFailed(l10n = l10n), detail = failureReason(failure, l10n), tone = ToastTone.ERROR)
                            } finally { retryingClone = false }
                        }
                        SessionRunStart.Kind.CHAT_ABOUT_THIS -> chat()
                        SessionRunStart.Kind.OTHER_PROVIDER -> choosingProvider = true
                        SessionRunStart.Kind.MOVE_SESSION -> move?.invoke()
                        SessionRunStart.Kind.CHECK_AGAIN -> scope.launch {
                            said = null
                            console.checkRegionAgain()?.let { said = "${ClaudeRegionCopy.checkFailed(l10n)} — ${it.trimEnd('.')}." }
                        }
                    }
                    Unit
                }
                val tag = Modifier.heightIn(min = 48.dp).testTag("session-run-start:${action.kind.name}")
                if (action.primary) Button(onClick = press, tag, enabled = enabled) { Text(action.label) }
                else OutlinedButton(onClick = press, tag, enabled = enabled) { Text(action.label) }
            }
        }
        said?.let { line ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(line, Modifier.weight(1f).testTag("session-run-start:said"), style = MaterialTheme.typography.bodySmall,
                    color = if (line == l10n.t(SessionRunStart.startingAgain)) secondary else warn)
                IconButton(onClick = { said = null }) { Icon(painterResource(R.drawable.ic_close), l10n.t(Common.dismiss), Modifier.size(14.dp)) }
            }
        }
        card.footer?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = secondary) }
    }
    // The credentials the Provider menu offers to move to, by name; a pick moves the session's credential, never its engine.
    if (choosingProvider) AlertDialog(onDismissRequest = { choosingProvider = false },
        title = { Text(ClaudeRegionCopy.useAnotherProvider(l10n)) },
        text = { Column(Modifier.testTag("session-run-start:providers")) {
            otherProviders.forEach { choice ->
                TextButton(onClick = { choosingProvider = false; console.switchTo(choice) },
                    modifier = Modifier.heightIn(min = 48.dp).testTag("session-run-start:provider:${choice.id}")) { Text(choice.label) }
            }
        } },
        confirmButton = {}, dismissButton = { TextButton(onClick = { choosingProvider = false }) { Text(l10n.t(Common.cancel)) } })
}

/** What went wrong, in the words iOS's `APIClient.failureReason` uses. */
internal fun failureReason(error: Throwable, l10n: OrbitL10n): String = when {
    error is ApiError && error.status == 401 -> l10n.t(Projects.worktreeFileSignedOut)
    error is ApiError -> error.messages.joinToString("\n").ifBlank { l10n.t(Sessions.approvalPressServerReturned, mapOf("status" to error.status)) }
    error is NetworkException -> l10n.t(Sessions.composerConnectionDropped)
    else -> error.message?.let { deviceRefusal(it, l10n) }?.trimEnd('.', '。') ?: l10n.t(Sessions.composerReplyUnreadable)
}
