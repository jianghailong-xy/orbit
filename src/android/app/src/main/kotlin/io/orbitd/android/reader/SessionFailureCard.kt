package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.cards.failureReason
import io.orbitd.android.composer.ComposerWords
import io.orbitd.android.composer.OrbitModels
import io.orbitd.android.composer.OrbitModelsStopCard
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.SessionFailure
import io.orbitd.android.core.cards.SessionFailureCopy
import io.orbitd.android.core.cards.SessionRunStart
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.tasks.TaskApi
import io.orbitd.android.tasks.TaskRunConflictCard
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import java.util.UUID

/** The failure the card under the transcript says, so the transcript does not draw it a second time (web
 * `FailureCardShownCtx`): its error, and the seq of the last message before it. Null where no failure card is drawn. */
internal data class FailureCardShown(val error: String, val after: Long)
internal val LocalFailureCardShown = compositionLocalOf<FailureCardShown?> { null }

/** Which limit a usage-limit failure says ran out, as its title names it, or null when it names none (shared `failureLimitName`). */
internal fun failureLimitName(error: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
    EngineErrors.quotaLimitModel(error)?.let { return it }
    val said = error.orEmpty().lowercase()
    if ("hit your session limit" in said || "hit your 5-hour limit" in said) return l10n.t(Sessions.failureLimit5Hour)
    return if ("hit your weekly limit" in said) l10n.t(Sessions.failureLimitWeekly) else null
}

/** `at 6:20 PM` today, `on Wed, Aug 6, 1:00 PM` beyond it (web `resetsWhen`). */
private fun resetsWhen(atMs: Long, nowMs: Long, l10n: OrbitL10n, zone: ZoneId = ZoneId.systemDefault()): String {
    val at = Instant.ofEpochMilli(atMs).atZone(zone)
    val sameDay = at.toLocalDate() == Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    val formatted = if (l10n.language == UiLanguage.ZH_HANS) {
        val fmt = if (sameDay) DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
        else DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        fmt.withLocale(Locale.SIMPLIFIED_CHINESE).format(at)
    } else {
        DateTimeFormatter.ofPattern(if (sameDay) "h:mm a" else "EEE, MMM d, h:mm a", Locale.US).format(at)
    }
    return l10n.t(if (sameDay) Sessions.failureResetsAt else Sessions.failureResetsOn, mapOf("time" to formatted))
}

/** [OrbitModelsStopCard] in a conversation: its machine, read as the card appears, is where Connect your own signs in. */
@Composable
internal fun ConsoleOrbitStop(code: String, live: Boolean, console: SessionConsole?) {
    if (live && console != null) LaunchedEffect(console) { console.reload() }
    OrbitModelsStopCard(code, live, console?.management, console?.runner, console?.handle?.account?.server.orEmpty())
}

/**
 * The card of a failed session, by its failure's class (docs/mocks/session-failure-cards; web `SessionFailureCard`): the icon and
 * title in the class's colour, one sentence, the presses, and Show details with the raw error, the code and the session id. The
 * words are [SessionFailureCopy]'s, pinned to the shared golden table; a class this build does not know, or an older server's
 * none, draws "This run failed". The provider classes carry the Auto-retry switch on its own row (the golden table's
 * autoRetrySwitch rule); where no retry can be armed the row is gone and Try again is the filled press.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SessionFailureCard(app: OrbitApplication, handle: SessionHandle, console: SessionConsole, detail: JsonObject,
    events: List<RunEvent>, fresh: Boolean, chat: () -> Unit, openMachines: () -> Unit, openKey: (String) -> Unit, openRunner: (String) -> Unit,
    openTask: (String) -> Unit, jumpToTurn: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val reason = SessionFailure.reasonOf(detail)
    reason?.code?.takeIf(OrbitModels::isStop)?.let { ConsoleOrbitStop(it, live = true, console); return }
    val cls = SessionFailureCopy.knownClass(reason?.cls)
    val error = detail.text("error")?.trim()?.takeIf { it.isNotEmpty() }
    val retryAt = console.retryAtMs
    // A second hand only where one moves: a card with an armed retry counts down; any other is static text.
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(retryAt) {
        now = System.currentTimeMillis()
        if (retryAt != null) while (true) { delay(1_000); now = System.currentTimeMillis() }
    }
    // What a re-send would carry, where the window holds no message of the reader's (AutoRetryCard's read); and the runner,
    // the providers and the catalog, which the machine's name, a configured key's label, Switch account or model and
    // Retry on <model> read — asked for once as the card appears.
    LaunchedEffect(detail.text("id")) {
        console.reloadRetryState(); console.loadRetryText()
        console.reload(); console.composer.refreshCatalog()
    }
    val failedAtMs = detail.text("lastTurnAt")?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
    val retrying = retryAt?.let { if (it > now) AutoRetryLogic.countdownText((it - now) / 1000.0, l10n) else l10n.t(Sessions.failureRetryingNow) }
    val resetAtMs = if (cls == "PROVIDER_LIMIT") EngineErrors.parseQuotaResetAt(error, failedAtMs ?: now) ?: retryAt else null
    // The session runs on a configured key or pool, fixed in the provider's account, rather than on the engine's own sign-in.
    val apiKey = console.provider !in ProviderEngines.ALL_ENGINES
    // The key whose page shows the balance of the account that was refused.
    var balanceKey by remember(detail.text("id")) { mutableStateOf<String?>(null) }
    if (cls == "AUTH" && apiKey) LaunchedEffect(detail.text("id"), console.provider) { balanceKey = console.balanceKeyId() }
    // Read at composition, so the card recomputes when the runner and providers land: they name the machine, the account and
    // a configured key on the card.
    val runnerName = console.runnerName
    val providerLabel = console.providers.firstOrNull { it.string("slug") == console.provider }?.string("label")
    val undelivered = console.showsUndelivered
    // A message lost before its echo is the last one, and nothing ran after it.
    val workRan = !undelivered && SessionFailure.workRan(events, error, detail.text("engineStartedAt"))
    val copy = remember(detail, reason, retrying, now, runnerName, providerLabel, balanceKey, workRan, l10n) {
        SessionFailureCopy.card(SessionFailureCopy.Input(
            reason = reason, error = error,
            provider = SessionFailureCopy.providerName(console.provider, providerLabel, l10n),
            engine = ProviderEngines.cliName(console.engine),
            machine = runnerName,
            account = if (apiKey) null else runnerName,
            apiKey = apiKey,
            keyBalance = apiKey && balanceKey != null,
            retrying = retrying,
            workRan = workRan,
            limit = failureLimitName(error, l10n),
            resets = resetAtMs?.let { resetsWhen(it, now, l10n) },
            branch = detail.text("sourceRef") ?: detail.obj("sourceRefusalDetail")?.text("ref"),
        ), l10n)
    }
    // The provider classes' switch (the golden table's autoRetrySwitch): shown while a retry is armed or can be put back — a
    // quota whose reset is known, a provider error with attempts unspent — and gone where no retry can be armed, Try again then
    // the filled press.
    val quota = cls == "PROVIDER_LIMIT"
    val rearmAtMs = when {
        retryAt != null && retryAt > now -> retryAt
        quota -> EngineErrors.parseQuotaResetAt(error, failedAtMs ?: now)?.takeIf { it > now }
        cls == "PROVIDER_UNAVAILABLE" && console.retryAttempts < EngineErrors.maxApiErrorRetries ->
            EngineErrors.apiErrorRetryAt(console.retryAttempts, now)
        else -> null
    }
    val switch = (cls == "PROVIDER_LIMIT" || cls == "PROVIDER_UNAVAILABLE") && rearmAtMs != null
    // Where no retry can be armed the switch row is gone and Try again is the filled press (the golden table's autoRetrySwitch).
    val providerClass = cls == "PROVIDER_LIMIT" || cls == "PROVIDER_UNAVAILABLE"
    // The prerequisite whose work the line lacks: the refusal's, else the task's own first dependency (web `prerequisiteId`).
    val taskId = detail.text("taskId")
    var prerequisite by remember(detail.text("id")) { mutableStateOf<String?>(null) }
    if (cls == "POLICY_GATE" && taskId != null) LaunchedEffect(taskId) {
        val task = runCatching { console.management.get("tasks/$taskId") as? JsonObject }.getOrNull()
        prerequisite = ((task?.obj("dispatchRefusal")?.objects("missing")?.firstOrNull()?.text("taskId"))
            ?: (task?.objects("dependsOn")?.firstOrNull()?.text("dependsOnTaskId")))
    }
    // The check's own turn, whose bubble and output View check output scrolls to.
    val checkTurn = if (cls == "TASK_CHECK") SessionFailure.checkOutputTurnId(events) else null
    val scope = rememberCoroutineScope()
    val composer by console.composer.state.collectAsState()
    val nextModel = if (copy.actions.contains(SessionFailureCopy.Action.RETRY_ON_MODEL))
        composer.catalog?.models(console.engine, console.provider)?.let { rows ->
            AutoRetryLogic.modelAfterCurrent(detail.text("model").orEmpty(), rows) { it.string("value") }
        } else null
    val taskApi = remember(handle) { TaskApi(app.session, handle) { app.canWrite(handle) } }
    var starting by remember(detail.text("id")) { mutableStateOf(false) }
    var said by remember(detail.text("id")) { mutableStateOf<String?>(null) }
    var choosingProvider by remember(detail.text("id")) { mutableStateOf(false) }
    val otherProviders = console.otherProviders
    // The other engines this session can continue on, and the one picked while its confirmation is up.
    val engines = composer.catalog?.let { EngineSwitch.targets(detail, console.engine, it, now) }.orEmpty()
    var switchingTo by remember(detail.text("id")) { mutableStateOf<EngineSwitchTarget?>(null) }
    val runnerId = console.runnerId
    var detailsOpen by rememberSaveable(detail.text("id")) { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val startingAgain = l10n.t(SessionRunStart.startingAgain)
    /** Whether this page can make the press: a press that goes nowhere is not drawn (web parity). */
    fun drawable(action: SessionFailureCopy.Action): Boolean = when (action) {
        SessionFailureCopy.Action.AUTO_RETRY -> false // the switch row draws it
        SessionFailureCopy.Action.SHOW_DETAILS -> true
        SessionFailureCopy.Action.RETRY_ON_MODEL -> nextModel != null
        SessionFailureCopy.Action.EDIT_MESSAGE -> console.retryText.isNotEmpty()
        SessionFailureCopy.Action.SWITCH_ACCOUNT_OR_MODEL -> otherProviders.isNotEmpty() || engines.isNotEmpty()
        SessionFailureCopy.Action.OPEN_THE_RUNNER -> runnerId != null
        SessionFailureCopy.Action.START_IT_AGAIN -> fresh && taskId != null
        SessionFailureCopy.Action.VIEW_CHECK_OUTPUT -> checkTurn != null
        SessionFailureCopy.Action.OPEN_THE_PREREQUISITE -> prerequisite != null
        else -> true
    }
    val drawn = copy.actions.map { if (it == SessionFailureCopy.Action.AUTO_RETRY && providerClass && !switch) SessionFailureCopy.Action.TRY_AGAIN else it }
        .filter(::drawable)
    val press: (SessionFailureCopy.Action) -> Unit = { action ->
        when (action) {
            SessionFailureCopy.Action.TRY_NOW, SessionFailureCopy.Action.TRY_AGAIN -> console.retryLastMessage()
            SessionFailureCopy.Action.TURN_OFF_AUTO_RETRY -> console.setAutoRetry(null)
            SessionFailureCopy.Action.CONTINUE -> scope.launch { console.composer.sendMessage(AutoRetryLogic.continueMessage) }
            SessionFailureCopy.Action.CHAT_ABOUT_THIS -> chat()
            SessionFailureCopy.Action.SWITCH_ACCOUNT_OR_MODEL -> choosingProvider = true
            SessionFailureCopy.Action.RETRY_ON_MODEL -> nextModel?.string("value")?.let(console::retryOnModel)
            SessionFailureCopy.Action.OPEN_MACHINES_AND_MODELS -> openMachines()
            SessionFailureCopy.Action.VIEW_KEY_AND_BALANCE -> balanceKey?.let(openKey)
            SessionFailureCopy.Action.OPEN_THE_RUNNER -> runnerId?.let(openRunner)
            SessionFailureCopy.Action.START_IT_AGAIN -> taskId?.let { task -> scope.launch {
                starting = true; said = null
                try {
                    taskApi.execute(task, UUID.randomUUID().toString(), revision = "run-start:${detail.text("id")}")
                    said = startingAgain
                } catch (cancel: CancellationException) { throw cancel }
                catch (failure: Exception) { said = l10n.t(Sessions.failureCouldNotStartAgain, mapOf("reason" to failureReason(failure, l10n))) }
                finally { starting = false; app.realtime.refreshSession() }
            } }
            SessionFailureCopy.Action.EDIT_MESSAGE -> console.composer.putBack(console.retryText)
            SessionFailureCopy.Action.SHOW_DETAILS -> detailsOpen = !detailsOpen
            SessionFailureCopy.Action.VIEW_CHECK_OUTPUT -> checkTurn?.let(jumpToTurn)
            SessionFailureCopy.Action.OPEN_THE_PREREQUISITE -> prerequisite?.let(openTask)
            SessionFailureCopy.Action.AUTO_RETRY -> Unit
        }
    }
    val tint = when (copy.tone) {
        SessionFailureCopy.Tone.RED -> MaterialTheme.colorScheme.error
        SessionFailureCopy.Tone.AMBER -> LocalOrbitColors.current.needsYou
        SessionFailureCopy.Tone.GREY -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val icon = when (copy.tone) {
        // The cardIcons of the golden table: a filled circle with an x, a filled warning triangle, a filled clock.
        SessionFailureCopy.Tone.RED -> R.drawable.ic_x_circle_filled
        SessionFailureCopy.Tone.AMBER -> R.drawable.ic_warning
        SessionFailureCopy.Tone.GREY -> R.drawable.ic_clock
    }
    Column(Modifier.fillMaxWidth().background(tint.copy(alpha = .08f), RoundedCornerShape(10.dp)).padding(10.dp)
        .testTag("session-failure-card"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(icon), null, Modifier.size(16.dp), tint = tint)
            Text(copy.title, Modifier.testTag("session-failure-card:title"), fontWeight = FontWeight.SemiBold, color = tint)
        }
        Text(copy.body, Modifier.testTag("session-failure-card:body"), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (switch) Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(SessionFailureCopy.Action.AUTO_RETRY.localizedLabel(l10n), style = MaterialTheme.typography.bodySmall)
                copy.autoRetryNote?.let { Text(it, style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            Switch(checked = retryAt != null && retryAt > now,
                onCheckedChange = { on -> console.setAutoRetry(if (on) rearmAtMs else null) },
                modifier = Modifier.testTag("session-failure-card:auto-retry"))
        }
        if (drawn.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // The filled press is the first — unless the switch carries it (board's provider cards).
            val primary = if (switch) null else drawn.firstOrNull()
            drawn.forEach { action ->
                val model = nextModel?.string("label") ?: nextModel?.string("value").orEmpty()
                val label = action.localizedLabel(l10n, model)
                val enabled = when (action) {
                    SessionFailureCopy.Action.TRY_NOW, SessionFailureCopy.Action.TRY_AGAIN, SessionFailureCopy.Action.CONTINUE,
                    SessionFailureCopy.Action.RETRY_ON_MODEL -> !console.retryInFlight && !composer.busy && !composer.waiting
                    SessionFailureCopy.Action.START_IT_AGAIN -> !starting
                    else -> true
                }
                if (action == primary) Button(onClick = { press(action) }, Modifier.testTag("session-failure-card:${action.name}"),
                    enabled = enabled) { Text(label) }
                else OutlinedButton(onClick = { press(action) }, Modifier.testTag("session-failure-card:${action.name}"),
                    enabled = enabled) { Text(label) }
            }
        }
        console.takenOver?.let { conflict -> TaskRunConflictCard(conflict, { console.openSession(it) }, null) { console.takenOver = null } }
        console.retryError?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        said?.let { line ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(line, Modifier.weight(1f).testTag("session-failure-card:said"), style = MaterialTheme.typography.bodySmall,
                    color = if (line == startingAgain) MaterialTheme.colorScheme.onSurfaceVariant else tint)
                IconButton(onClick = { said = null }) { Icon(painterResource(R.drawable.ic_close), l10n.t(Common.dismiss), Modifier.size(14.dp)) }
            }
        }
        // Show details: the raw error, the code and the session id, with Copy — on every card; REQUEST opens it from its second
        // action, every other card has it under the actions (the golden table's details rule).
        if (!drawn.contains(SessionFailureCopy.Action.SHOW_DETAILS)) {
            TextButton(onClick = { detailsOpen = !detailsOpen }, Modifier.testTag("session-failure-card:details-toggle")) {
                Text(if (detailsOpen) SessionFailureCopy.Details.hide(l10n) else SessionFailureCopy.Details.summary(l10n))
            }
        }
        if (detailsOpen) Column(Modifier.testTag("session-failure-card:details"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (error != null) SelectionContainer {
                Text(error, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp)).padding(8.dp),
                    fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            reason?.code?.let { Text("${SessionFailureCopy.Details.code(l10n)} $it", fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            Text("${SessionFailureCopy.Details.sessionId(l10n)} ${detail.text("id").orEmpty()}", fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedButton(onClick = {
                clipboard.setText(AnnotatedString(listOfNotNull(error, reason?.code, detail.text("id")).joinToString("\n")))
            }, Modifier.testTag("session-failure-card:copy")) { Text(SessionFailureCopy.Details.copy(l10n)) }
        }
    }
    // Switch account or model's chooser: the credentials this session's engine can move to here (the region card's list), then the
    // other engines it can continue on from Orbit's record.
    if (choosingProvider) AlertDialog(onDismissRequest = { choosingProvider = false },
        title = { Text(SessionFailureCopy.Action.SWITCH_ACCOUNT_OR_MODEL.localizedLabel(l10n)) },
        text = { Column(Modifier.verticalScroll(rememberScrollState()).testTag("session-failure-card:providers")) {
            otherProviders.forEach { choice ->
                TextButton(onClick = { choosingProvider = false; console.switchTo(choice) },
                    modifier = Modifier.heightIn(min = 48.dp).testTag("session-failure-card:provider:${choice.id}")) { Text(choice.label) }
            }
            if (engines.isNotEmpty()) {
                if (otherProviders.isNotEmpty()) HorizontalDivider(Modifier.padding(vertical = 8.dp))
                Text(l10n.t(Sessions.engineSwitchFromRecord), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                engines.forEach { target ->
                    TextButton(onClick = { choosingProvider = false; switchingTo = target },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("session-failure-card:engine:${target.engine}"),
                        enabled = !target.spent && !console.retryInFlight) {
                        Text(EngineSwitch.title(target, l10n), Modifier.weight(1f))
                        EngineSwitch.value(target, now, l10n)?.let {
                            Text(it, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        } },
        confirmButton = {}, dismissButton = { TextButton(onClick = { choosingProvider = false }) { Text(l10n.t(Common.cancel)) } })
    switchingTo?.let { target ->
        AlertDialog(onDismissRequest = { switchingTo = null },
            title = { Text(l10n.t(Sessions.engineSwitchTitle, mapOf("target" to ComposerWords(l10n).model(target.modelLabel)))) },
            text = { Column(Modifier.verticalScroll(rememberScrollState()).testTag("session-failure-card:engine-confirm"),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                composer.catalog?.let { EngineSwitch.message(target, detail, console.engine, it, l10n) }.orEmpty().forEach { Text(it) }
            } },
            confirmButton = { TextButton(onClick = {
                switchingTo = null
                console.switchEngine(target, continues = workRan || console.serverNothingToResend)
            }) { Text(l10n.t(Sessions.engineSwitchConfirm)) } },
            dismissButton = { TextButton(onClick = { switchingTo = null }) { Text(l10n.t(Common.cancel)) } })
    }
}
