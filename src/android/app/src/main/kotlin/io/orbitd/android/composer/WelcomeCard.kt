package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.Ink
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.AgentSetupPromptBox
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.copyText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.UUID

/*
 * A new account's welcome card (docs/mocks/new-user-onboarding, board 02, the owner's picks A/A/A/A): the web's WelcomeCard.tsx on
 * Android. Three steps — a computer, a model, a first message — on a bare machine's
 * setup card, and on the home of an account with no machine. Only while the account has never had a session; nothing is stored.
 */

/**
 * Whether this account has never had a session: `GET /sessions?view=open&limit=1` and `?view=completed&limit=1` both answer empty
 * lists. A read that fails, or answers anything else, is an account that is not new.
 */
internal suspend fun isNewAccount(api: ManagementApi): Boolean = try {
    coroutineScope {
        val reads = listOf("open", "completed").map { view ->
            async { api.get("sessions", listOf("view" to view, "limit" to "1")) }
        }
        reads.all { (it.await() as? JsonArray)?.isEmpty() == true }
    }
} catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { false }

/** [isNewAccount], asked while [enabled]; false until it answers. */
@Composable
internal fun rememberNewAccount(api: ManagementApi, enabled: Boolean): Boolean {
    var answer by remember(api) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(api, enabled) { if (enabled && answer == null) answer = isNewAccount(api) }
    return enabled && answer == true
}

/** The account's name for the card's greeting (`GET /users/me`); null until read, or without one. */
@Composable
internal fun rememberAccountName(api: ManagementApi, enabled: Boolean): String? {
    var name by remember(api) { mutableStateOf<String?>(null) }
    LaunchedEffect(api, enabled) {
        if (!enabled || name != null) return@LaunchedEffect
        name = runCatching { (api.get("users/me") as? JsonObject)?.text("name") }.getOrNull()
    }
    return name
}

/** Whether the server offers managed runners (`GET /auth/capabilities`); null until it answers, false on any failure. */
@Composable
internal fun rememberManagedOffered(api: ManagementApi, enabled: Boolean = true): Boolean? {
    var offered by remember(api) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(api, enabled) {
        if (!enabled || offered != null) return@LaunchedEffect
        offered = try { ManagedRunner.offered(api.get("auth/capabilities")) }
            catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { false }
    }
    return offered
}

/** The owner's managed runner and its Retry and Set up, as the welcome card reads them. */
@Stable
internal class ManagedRunnerReader(private val api: ManagementApi, sharedRunnerId: String? = null) {
    private val shared = sharedRunnerId != null
    private val path = if (sharedRunnerId == null) "managed-runner" else "runners/$sharedRunnerId/managed"

    private fun display(status: ManagedRunner.Status?) = ManagedRunner.display(status, l10n)?.let {
        if (shared) it.copy(signIn = false, ensure = false) else it
    }
    var shown by mutableStateOf<ManagedRunner.Shown?>(null)
        private set
    var loaded by mutableStateOf(false)
        private set
    /** The last read got no answer: [shown] is then nothing, and it is asked again. */
    var failed by mutableStateOf(false)
        private set
    /** Whether [FollowManagedRunner] has something to keep current: a managed runner, or a read to make again. */
    val follows get() = shown != null || failed
    var busy by mutableStateOf(false)
        private set
    /** A refused Retry or Set up, in the server's words. */
    var refusal by mutableStateOf<String?>(null)
        private set

    /** The build the last Update Now finished on, shown as the Updated card for a day; an Update Now the server took and the runner has not finished. */
    var updated by mutableStateOf<ManagedUpdated?>(null)
        private set
    var pending by mutableStateOf<ManagedPendingUpdate?>(null)
        private set

    /** The page's language, which [rememberManagedRunner] sets: what [shown] and a refusal say. */
    var l10n: OrbitL10n = ENGLISH
        set(value) {
            if (field.language == value.language) return
            field = value
            shown = shown?.let { it.copy(display = display(it.status) ?: it.display) }
        }

    suspend fun read() {
        val answer = runCatching { ManagedRunner.status(api.get(path)) }
        val status = answer.getOrNull()
        failed = answer.isFailure
        adopt(status)
        loaded = true
        if (status != null && !shared) ManagedRunnerIdentity.runnerId = shown?.status?.runnerId
    }

    private fun adopt(status: ManagedRunner.Status?) {
        val finished = ManagedRunnerUpdateLogic.observe(shown?.status, status, updated, pending, System.currentTimeMillis())
        if (finished != null && finished != updated) pending = null
        updated = finished
        if (!shared) ManagedRunnerRunningBuild.build = status?.update?.running
        shown = display(status)?.let { ManagedRunner.Shown(status!!, it) }
    }

    /** What pressing Update Now… came to: taken (the card turns to Restarting), busy (confirm, then [updateNow] with interrupt), or refused. */
    sealed interface UpdateResult {
        data object Started : UpdateResult
        data class Busy(val busy: ManagedBusy) : UpdateResult
        data class Failed(val why: String) : UpdateResult
    }

    /** The owner's Update Now. Without [interruptTurns] a busy runner answers [UpdateResult.Busy] with what it would stop. */
    suspend fun updateNow(interruptTurns: Boolean, turns: Int, to: ManagedBuild): UpdateResult {
        if (busy) return UpdateResult.Failed(ManagedRunnerCopy.nowFailed(l10n))
        busy = true
        try {
            val answer = api.post("$path/update-now", buildJsonObject { put("interruptTurns", interruptTurns) })
            pending = ManagedPendingUpdate(System.currentTimeMillis(), turns, to)
            adopt(ManagedRunner.status(answer))
            return UpdateResult.Started
        } catch (cancel: CancellationException) { throw cancel }
        catch (e: Exception) {
            ManagedRunnerUpdateLogic.busy(e)?.let { return UpdateResult.Busy(it) }
            read()
            return UpdateResult.Failed((e as? ApiError)?.messages?.joinToString("; ")?.takeIf { it.isNotBlank() } ?: ManagedRunnerCopy.nowFailed(l10n))
        } finally { busy = false }
    }

    suspend fun retry() = act(l10n.t(Sessions.consoleManagedRetryFailed)) { status ->
        api.post("$path/retry", buildJsonObject { put("idempotencyKey", UUID.randomUUID().toString()); put("revision", status.revision) })
    }

    suspend fun ensure() {
        if (shown == null) read()
        act(l10n.t(Sessions.consoleManagedSetUpFailed)) {
            api.post("managed-runner/ensure", buildJsonObject { put("idempotencyKey", UUID.randomUUID().toString()) })
        }
    }

    /** A drawer workspace row's Wake machine: asks the server to wake the asleep runner, then reads its status again. The refusal, if any,
     * in the server's words (null when the wake was taken). */
    suspend fun wake(): String? {
        val refused = try {
            adopt(ManagedRunner.status(api.post("$path/wake", buildJsonObject { put("idempotencyKey", UUID.randomUUID().toString()) })))
            null
        } catch (cancel: CancellationException) { throw cancel }
        catch (e: Exception) {
            val why = (e as? ApiError)?.messages?.joinToString("; ")?.takeIf { it.isNotBlank() } ?: e.message
            listOfNotNull(l10n.t(Sessions.consoleManagedWakeFailed), why?.takeIf { it.isNotBlank() }).joinToString(": ")
        }
        read()
        return refused
    }

    suspend fun sleep() = act(l10n.t(Common.couldNotCompleteAction)) { status ->
        api.post("$path/sleep", buildJsonObject { put("idempotencyKey", UUID.randomUUID().toString()); put("revision", status.revision) })
    }

    private suspend fun act(headline: String, call: suspend (ManagedRunner.Status) -> JsonElement) {
        val current = shown?.status ?: return
        busy = true; refusal = null
        try {
            val status = ManagedRunner.status(call(current))
            adopt(status)
            if (status != null && !shared) ManagedRunnerIdentity.runnerId = shown?.status?.runnerId
        } catch (cancel: CancellationException) { throw cancel }
        catch (e: Exception) {
            // The server's own sentence where it gave one (a 403 for a disabled account says why), else what went wrong.
            val why = (e as? ApiError)?.messages?.joinToString("; ")?.takeIf { it.isNotBlank() } ?: e.message
            refusal = listOfNotNull(headline, why?.takeIf { it.isNotBlank() }).joinToString(": "); read()
        }
        finally { busy = false }
    }
}

/** The managed runner, read once while [ask]: nothing at all without the capability. [FollowManagedRunner] keeps it current. */
@Composable
internal fun rememberManagedRunner(api: ManagementApi, ask: Boolean, sharedRunnerId: String? = null): ManagedRunnerReader {
    val reader = remember(api, sharedRunnerId) { ManagedRunnerReader(api, sharedRunnerId) }
    val l10n = LocalOrbitL10n.current
    SideEffect { reader.l10n = l10n }
    val offeredRead = rememberManagedOffered(api, ask && sharedRunnerId == null)
    val offered = sharedRunnerId != null || offeredRead == true
    // No managed runners on this server (or for this account): no machine is Orbit Cloud, whatever an earlier read said.
    LaunchedEffect(offeredRead) { if (sharedRunnerId == null && offeredRead == false) ManagedRunnerIdentity.runnerId = null }
    LaunchedEffect(reader, ask && offered) { if (ask && offered) reader.read() }
    return reader
}

/** Reads the managed runner again every few seconds while it moves by itself or a read has failed, and every half minute otherwise, while [follow]. */
@Composable
internal fun FollowManagedRunner(reader: ManagedRunnerReader, follow: Boolean) {
    LaunchedEffect(reader, follow) {
        while (follow) {
            delay(1_000L * if (reader.failed || reader.shown?.display?.moving == true || reader.shown?.status?.update?.phase == "updating") ManagedRunner.POLL_MOVING_SECONDS else ManagedRunner.POLL_SETTLED_SECONDS)
            reader.read()
        }
    }
}

/**
 * The sign-in's words on the welcome card, as the web's RunnerSignIn draws them (`WelcomeSignInCopyTest` finds each in
 * src/web/src/components/RunnerSignIn.tsx). Its main button is the shared card's own "Sign in to <engine>".
 */
internal object WelcomeSignInCopy {
    val USE_API_KEY_INSTEAD get() = ENGLISH.t(Sessions.welcomeUseApiKey)
    val KEY_HINT get() = ENGLISH.t(Sessions.welcomeKeyHint)
}

private val CARD_SHAPE = RoundedCornerShape(18.dp)

/** The card's frame: the setup card's surface. */
@Composable
internal fun WelcomeSurface(tag: String, content: @Composable ColumnScope.() -> Unit) {
    Surface(
        modifier = Modifier.fillMaxWidth().testTag(tag),
        shape = CARD_SHAPE,
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 1.dp,
        shadowElevation = 2.dp,
        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
    ) { Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), content = content) }
}

/** The card's head: who it greets and what Orbit is, in one sentence. */
@Composable
internal fun WelcomeHead(name: String?) {
    val words = WelcomeCopy.Words(LocalOrbitL10n.current)
    Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(
            Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.ic_rocket), contentDescription = null, tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(18.dp))
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(words.title(name), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(words.lead, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun StepTitle(text: String) = Text(text, fontWeight = FontWeight.SemiBold)

@Composable
private fun StepHelp(text: String, modifier: Modifier = Modifier) =
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = modifier)

/** A step that opens later: its one quiet line. */
@Composable
private fun Later(text: String) = Text(text, style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f), modifier = Modifier.padding(top = 6.dp))

@Composable
private fun LinkText(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) = Text(
    text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary,
    modifier = modifier.padding(top = 6.dp).clickable(role = Role.Button, onClick = onClick),
)

/** The last step: three first messages to try. Picking one only fills the composer. */
@Composable
internal fun WelcomeExamples(step: Int, picked: String, onPick: (String) -> Unit) {
    val words = WelcomeCopy.Words(LocalOrbitL10n.current)
    SetupStepRow(number = step, done = false) {
        StepTitle(words.first)
        StepHelp(words.firstHelp)
        Column(Modifier.padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            words.examples.forEach { text ->
                val on = picked.trim() == text
                Surface(
                    onClick = { onPick(text) },
                    modifier = Modifier.fillMaxWidth().testTag("welcome-example").semantics { selected = on },
                    shape = RoundedCornerShape(10.dp),
                    color = if (on) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant),
                ) { Text(text, Modifier.padding(horizontal = 12.dp, vertical = 10.dp), style = MaterialTheme.typography.bodyMedium) }
            }
        }
    }
}

/**
 * The managed runner's state in the shared display's words, with only the actions the server allows: Retry, Set up, and the way to the
 * runner's runtimes when what it lacks is one signed in (the web's ManagedRunnerNotice).
 */
@Composable
internal fun ManagedRunnerNotice(reader: ManagedRunnerReader, shown: ManagedRunner.Shown, onOpenRunner: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val display = shown.display
    val attention = display.kind in ManagedRunner.ATTENTION
    val tint = if (attention) Ink.amber else MaterialTheme.colorScheme.primary
    Column(
        Modifier.padding(top = 8.dp).fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(tint.copy(alpha = 0.10f)).padding(10.dp)
            .testTag("managed-runner-notice"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.padding(top = 2.dp).size(16.dp), contentAlignment = Alignment.Center) {
                if (display.moving) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = tint)
                else Box(Modifier.size(8.dp).clip(RoundedCornerShape(4.dp)).background(tint))
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(display.title, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                Text(display.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (display.retry || display.ensure || display.signIn) Row(horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val runnerId = shown.status.runnerId
            if (display.signIn && runnerId != null) TextButton(onClick = { onOpenRunner(runnerId) }) { Text(ManagedRunner.signIn(l10n)) }
            if (display.retry) OutlinedButton(enabled = !reader.busy, onClick = { scope.launch { reader.retry() } }) { Text(ManagedRunner.retry(l10n)) }
            if (display.ensure) Button(enabled = !reader.busy, onClick = { scope.launch { reader.ensure() } }) { Text(ManagedRunner.ensure(l10n)) }
        }
        reader.refusal?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.red) }
    }
}

/**
 * The home of a new account with no machine at all (board 02, P3): step 1 is how to connect one — the install command — and steps 2
 * and 3 open after it. The page moves on by itself once a machine comes online: [onArrived] reads the directory again, and the
 * launch's landing takes the new machine's setup page.
 */
@Composable
internal fun NoMachineWelcomeCard(name: String?, api: ManagementApi, onTrouble: () -> Unit, onArrived: () -> Unit) {
    val context = LocalContext.current
    val l10n = LocalOrbitL10n.current
    val words = WelcomeCopy.Words(l10n)
    var platform by rememberSaveable { mutableStateOf("Linux") }
    var copied by remember { mutableStateOf(false) }
    val origin = RunnerPage.origin(api.handle.account.server)
    val command = RunnerPage.installCommand(platform, origin)
    LaunchedEffect(copied) { if (copied) { delay(1_600); copied = false } }
    // No push says a runner came online, so the list is read until one does.
    LaunchedEffect(api) {
        while (true) {
            delay(5_000)
            val runners = runCatching { api.get("runners") as? JsonArray }.getOrNull().orEmpty()
            if (runners.any { (it as? JsonObject)?.get("online")?.jsonPrimitive?.booleanOrNull == true }) onArrived()
        }
    }
    WelcomeSurface("welcome-card") {
        WelcomeHead(name)
        HorizontalDivider(Modifier.padding(top = 12.dp))
        SetupStepRow(number = 1, done = false) {
            StepTitle(words.computer)
            StepHelp(words.computerOwn)
            // The agent already on that computer does the setup (docs/mocks/add-runner-with-agent, welcome-card): copy, or share it there.
            AgentSetupPromptBox(origin, Modifier.padding(top = 8.dp))
            StepHelp(words.runYourself, Modifier.padding(top = 12.dp))
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                listOf("Linux", "macOS", "Windows").forEachIndexed { index, choice ->
                    SegmentedButton(selected = platform == choice, onClick = { platform = choice },
                        shape = SegmentedButtonDefaults.itemShape(index, 3)) { Text(choice) }
                }
            }
            if (platform == "Windows") StepHelp(l10n.t(Settings.runnerWindowsNote), Modifier.padding(top = 8.dp))
            Column(Modifier.fillMaxWidth().padding(top = 8.dp).clip(RoundedCornerShape(12.dp)).background(Color(0xFF1C1C1E)).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SelectionContainer { Text(buildAnnotatedString { withStyle(SpanStyle(color = Color.Gray)) { append("$ ") }; append(command) },
                    color = Color.White, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall) }
                FilledTonalButton(onClick = { copyText(context, l10n.t(Sessions.welcomeInstallCommand), command); copied = true }) {
                    Text(l10n.t(if (copied) Settings.shareCopied else Settings.runnerCopy))
                }
            }
            Text(words.waitingConnect, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
            // The Add Runner sheet has the code entry for a machine with no browser, and the way to tell what went wrong.
            LinkText(words.noBrowser, onTrouble)
            LinkText(words.havingTrouble, onTrouble)
        }
        HorizontalDivider()
        SetupStepRow(number = 2, done = false) {
            StepTitle(words.model)
            StepHelp(words.modelHelp)
            Later(words.afterStepOne)
        }
        HorizontalDivider()
        SetupStepRow(number = 3, done = false) {
            StepTitle(words.first)
            Later(words.afterStepOne)
        }
    }
}
