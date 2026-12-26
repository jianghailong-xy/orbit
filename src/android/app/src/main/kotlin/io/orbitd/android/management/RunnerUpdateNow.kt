package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Update Now (docs/runner-update-drain-design.md, D4; board 3 ⑧ on the web, board 5's confirmation on the phone): install the waiting
 * release now, interrupting the owner's turns in flight, which Orbit continues with a note once the runner is back.
 */
internal object RunnerUpdateNow {
    /** What a runner declares when it takes POST /runners/:id/self-update/now (shared `SELF_UPDATE_NOW_V1`). */
    const val CAPABILITY = "self-update-now/v1"

    // The words, as the web's runnerCopy.ts says them.
    private val en = OrbitL10n(UiLanguage.EN)
    fun updateNow(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNow)
    val UPDATE_NOW get() = updateNow()
    fun title(runner: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowTitle, mapOf("runner" to runner))
    /** The confirmation's first paragraph, by how many turns it interrupts. */
    fun message(version: String, turns: Int, l10n: OrbitL10n = en): String = l10n.t(when (turns) {
        0 -> Settings.runnerUpdateNowBodyNone
        1 -> Settings.runnerUpdateNowBodyOne
        else -> Settings.runnerUpdateNowBodyMany
    }, mapOf("version" to version))
    /** Below the turns. A self-update re-execs the runner, which hands background jobs on; services stop. */
    fun jobsNote(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowJobsNote)
    val JOBS_NOTE get() = jobsNote()
    /** The red button: `Interrupt 2 Turns and Update`; with nothing running, `Update Now`. */
    fun confirm(turns: Int, l10n: OrbitL10n = en): String = when (turns) {
        0 -> l10n.t(Settings.runnerUpdateNowConfirm)
        1 -> l10n.t(Settings.runnerUpdateNowConfirmOne)
        else -> l10n.t(Settings.runnerUpdateNowConfirmMany, mapOf("turns" to turns))
    }
    fun failed(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowFailed)
    val FAILED get() = failed()
    /** The toast once the server took it. */
    fun toast(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowToast, mapOf("version" to version))

    // The transcript: the interrupt the update made (a row title, as `Interrupted — the runner restarted` is), and the turn Orbit sent
    // to continue (shared `RUNNER_UPDATE_RESUME_NOTE`).
    /** The interrupt's `reason` when Update Now stopped the turn (shared `RUNNER_UPDATE_INTERRUPT_REASON`), with `targetVersion`. */
    const val INTERRUPT_REASON = "runner_update"
    fun interruptedTitle(version: String?, l10n: OrbitL10n = en) = if (version.isNullOrEmpty()) l10n.t(Sessions.transcriptInterruptedByUpdate)
        else l10n.t(Sessions.transcriptInterruptedByUpdateTo, mapOf("version" to version))
    const val RESUME_NOTE = "The runner update interrupted this turn; continue."
    /** Whether a user turn is the one Orbit sent to continue a turn the owner's Update Now cut — Orbit's words, not the owner's. */
    fun isResume(text: String?): Boolean = text?.startsWith("[Orbit] $RESUME_NOTE") == true

    /** Whether this runner takes the owner's Update Now: it says it does, and has a release waiting in a phase it can be pressed in. */
    fun offered(runner: JsonObject): Boolean {
        val report = runner.obj("selfUpdate") ?: return false
        return CAPABILITY in runner.strings("capabilities") && !report.str("targetVersion").isNullOrEmpty() &&
            report.str("phase") in setOf("available", "draining", "postponed")
    }

    /** The press is one timestamp the runner's next heartbeat takes, and its report (phase `restarting`) the answer: once taken, the
     *  runners are read again this often, for up to [ANSWER_WAIT_MS], so the Update card turns to Restarting without a pull. */
    const val ANSWER_POLL_MS = 2_000L
    const val ANSWER_WAIT_MS = 30_000L
    /** Whether the runner has answered an Update Now: it no longer reports a release waiting, or is gone. */
    fun answered(runner: JsonObject?): Boolean = runner == null || !offered(runner)
    /** After the press went through: [reread] the runners every [ANSWER_POLL_MS] until [current] has answered, for up to [ANSWER_WAIT_MS]. */
    suspend fun awaitAnswer(current: () -> JsonObject?, reread: suspend () -> Unit) {
        withTimeoutOrNull(ANSWER_WAIT_MS) {
            while (!answered(current())) {
                delay(ANSWER_POLL_MS)
                reread()
            }
        }
    }

    /** The release it would install now. */
    fun version(runner: JsonObject): String = runner.obj("selfUpdate")?.str("targetVersion").orEmpty()

    /** POST /runners/:id/self-update/now and its body (shared `RunnerSelfUpdateNowRequest`): the owner's explicit "interrupt these turns". */
    fun path(runnerId: String) = listOf("runners", runnerId, "self-update", "now")
    fun request(): JsonObject = buildJsonObject { put("interruptTurns", true) }
}

/**
 * Update Now…: a button that raises the confirmation — what it does, the turns it stops with how long each has run, the jobs note, the
 * red button and Cancel. [turns] is read when it opens; [update] answers null once the server took it, or why not.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RunnerUpdateNowButton(runner: String, version: String, turns: () -> List<RunnerPage.UpdateTurn>, update: suspend () -> String?,
    modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    var shown by remember { mutableStateOf<List<RunnerPage.UpdateTurn>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var pressed by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(pressed) {
        if (!pressed) return@LaunchedEffect
        busy = true
        failure = update()
        busy = false
        pressed = false
    }
    OutlinedButton({ shown = turns() }, modifier.testTag("runner-update-now"), enabled = !busy) { Text(RunnerUpdateNow.updateNow(l10n)) }
    shown?.let { list ->
        ModalBottomSheet({ shown = null }, Modifier.testTag("runner-update-now-sheet")) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(RunnerUpdateNow.title(runner, l10n), Modifier.fillMaxWidth().testTag("runner-update-now-sheet:title"), textAlign = TextAlign.Center,
                    fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleSmall)
                Text(RunnerUpdateNow.message(version, list.size, l10n), Modifier.fillMaxWidth().testTag("runner-update-now-sheet:message"),
                    textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (list.isNotEmpty()) Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                    Column {
                        list.forEachIndexed { index, turn ->
                            if (index > 0) HorizontalDivider()
                            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp).testTag("runner-update-now-turn"),
                                verticalAlignment = Alignment.CenterVertically) {
                                Text(turn.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                                turn.running?.let {
                                    Spacer(Modifier.width(8.dp))
                                    Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                                }
                            }
                        }
                    }
                }
                if (list.isNotEmpty()) Text(RunnerUpdateNow.jobsNote(l10n), Modifier.fillMaxWidth().testTag("runner-update-now-sheet:jobs"),
                    textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                HorizontalDivider()
                TextButton({ shown = null; pressed = true }, Modifier.fillMaxWidth().testTag("runner-update-now:confirm")) {
                    Text(RunnerUpdateNow.confirm(list.size, l10n), color = MaterialTheme.colorScheme.error)
                }
                TextButton({ shown = null }, Modifier.fillMaxWidth()) { Text(l10n.t(Common.cancel)) }
            }
        }
    }
    failure?.let { why ->
        AlertDialog({ failure = null }, confirmButton = { TextButton({ failure = null }) { Text(l10n.t(Common.ok)) } },
            title = { Text(RunnerUpdateNow.failed(l10n)) }, text = { Text(why) })
    }
}
