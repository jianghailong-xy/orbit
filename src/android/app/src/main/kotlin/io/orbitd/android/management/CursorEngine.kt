package io.orbitd.android.management

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.Segment
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlin.math.ceil

/**
 * Cursor CLI on the management pages, as the owner's board draws it for a phone (docs/mocks/cursor-engine, iOS 2–4): its words — the
 * web's (P7a) wherever it has the same thing to say — and what a machine's page and a key's page read off the runner and the key.
 */
internal object CursorCopy {
    private val en = OrbitL10n(UiLanguage.EN)
    private fun cli() = mapOf("cli" to CursorRuntime.CLI)

    /** The engine page's footer (iOS 2 ③): the build Orbit pins, and whose plan a session spends. */
    fun engineFooter(l10n: OrbitL10n = en) =
        l10n.t(Sessions.pickerCursorEngineFooter, mapOf("cli" to CursorRuntime.CLI, "version" to CursorRuntime.PINNED_VERSION))
    val ENGINE_FOOTER get() = engineFooter()
    /** A machine's Engines footer once it draws Cursor CLI's row (iOS 2 ②): every CLI there is kept current but the one Orbit pins. */
    fun enginesFooter(l10n: OrbitL10n = en) = l10n.t(Sessions.pickerCursorMachineFooter, cli())
    val ENGINES_FOOTER get() = enginesFooter()
    /** An account's plan, as Cursor names it: "Free plan". */
    fun plan(name: String, l10n: OrbitL10n = en) = l10n.t(Projects.runnerPlanNamed, mapOf("plan" to name))
    /** A signed-in account Cursor reports no usage for, or only 0%, which is no reading (contract §11): never a 0% drawn. */
    const val USAGE_UNAVAILABLE = "Usage unavailable"
    /** Why there is no number, after "Usage unavailable — " (the board's iOS 2 ③, which Android follows; OrbitKit
     * `CursorRuntime.usageUnavailable`): the Free plan's requests by their own name. Drawn whole by [CursorRuntime.usageUnavailable]. */
    fun usageUnavailable(plan: String?) = CursorRuntime.usageUnavailable(plan).removePrefix("$USAGE_UNAVAILABLE — ")
    /** An account a turn met Cursor's usage limit on this period: until when, when Cursor said (web statusOf). */
    fun spent(resets: String?, l10n: OrbitL10n = en) =
        if (resets == null) l10n.t(Settings.poolStatusSpent) else l10n.t(Settings.poolStatusSpentResets, mapOf("when" to resets))
    /** A build other than the pinned one is put back the way a missing one is put there (iOS 2: the engine page's press). */
    fun reinstall(l10n: OrbitL10n = en) = l10n.t(Sessions.pickerCursorReinstallCli, cli())
    val REINSTALL get() = reinstall()

    // The sign-in link (iOS 3; web RunnerSignIn's Cursor card)

    /** Cursor's page, in bold inside the lead. */
    const val SITE = "cursor.com"
    /** The lead over the link: whose account to sign in with there, [SITE] as its one tag. */
    fun signInLeadSegments(adding: Boolean, again: Boolean, l10n: OrbitL10n = en) = l10n.segments(when {
        adding -> Projects.runnerSignInCursorAdding
        again -> Projects.runnerSignInCursorAgain
        else -> Projects.runnerSignInCursorThis
    })
    fun signInLead(adding: Boolean, again: Boolean, l10n: OrbitL10n = en) =
        signInLeadSegments(adding, again, l10n).joinToString("") { it.plainText() }
    fun openSite(l10n: OrbitL10n = en) = l10n.t(Projects.runnerSignInOpenCursor)
    fun copyLink(l10n: OrbitL10n = en) = l10n.t(Projects.runnerSignInCopyLinkButton)
    fun linkCopied(l10n: OrbitL10n = en) = l10n.t(Projects.runnerSignInLinkCopiedButton)
    fun waiting(l10n: OrbitL10n = en) = l10n.t(Projects.runnerSignInWaitingYou)
    val OPEN_SITE get() = openSite()
    val COPY_LINK get() = copyLink()
    val LINK_COPIED get() = linkCopied()
    val WAITING get() = waiting()
    /** " · link expires in 26 min" — counted down a minute at a time — or that it has. */
    fun expiry(minutesLeft: Int, l10n: OrbitL10n = en) =
        if (minutesLeft > 0) l10n.t(Projects.runnerSignInLinkExpires, mapOf("minutes" to minutesLeft)) else l10n.t(Projects.runnerSignInLinkExpired)
    /** A new run of `agent login` hands a new link: what ran out or failed was the link. */
    fun getANewLink(l10n: OrbitL10n = en) = l10n.t(Projects.runnerSignInNewLinkButton)
    val GET_A_NEW_LINK get() = getANewLink()
    /** Where the runner can't sign Cursor CLI in (no cursor-account-login/v1): the server's own refusal (CURSOR_LOGIN_TOO_OLD). */
    fun signInTooOld(l10n: OrbitL10n = en) = l10n.t(Projects.runnerSignInTooOld, cli())
    val SIGN_IN_TOO_OLD get() = signInTooOld()

    // A Cursor User API Key's page (iOS 4)

    /** Under Cursor CLI in Works with: what a session on the key spends. */
    fun billed(l10n: OrbitL10n = en) = l10n.t(Sessions.pickerCursorKeyBilled)
    fun worksWithFooter(l10n: OrbitL10n = en) = l10n.t(Sessions.pickerCursorKeyRuns, cli())
    fun check(l10n: OrbitL10n = en) = l10n.t(Projects.projectFactCheck)
    fun lastCheckLabel(l10n: OrbitL10n = en) = l10n.t(Projects.runnerKeyLastCheck)
    fun checkAgain(l10n: OrbitL10n = en) = l10n.t(Sessions.composerCheckAgain)
    fun checking(l10n: OrbitL10n = en) = l10n.t(Projects.mergeRecoveryChecking)
    fun checkFooterHow(l10n: OrbitL10n = en) = l10n.t(Sessions.pickerCursorCheckHow, cli())
    val BILLED get() = billed()
    val WORKS_WITH_FOOTER get() = worksWithFooter()
    val CHECK get() = check()
    val LAST_CHECK get() = lastCheckLabel()
    val VALID get() = en.t(Sessions.pickerCursorKeyValid)
    val REJECTED get() = en.t(Sessions.pickerCursorKeyRejected)
    val COULDNT_CHECK get() = en.t(Settings.runnerEngineCouldntCheck)
    val NOT_CHECKED get() = en.t(Sessions.pickerCursorKeyNotChecked)
    val CHECK_AGAIN get() = checkAgain()
    val CHECKING get() = checking()
    val CHECK_FOOTER get() = checkFooterHow()
    val REJECTED_FOOTER get() = en.t(Sessions.pickerCursorCheckRejected)
    /** The server's own words for a check that never reached Cursor (UNREACHABLE): the network, never the key. */
    val UNREACHABLE_FOOTER get() = en.t(Sessions.pickerCursorCheckUnreachable)
    /** A Cursor key's protocol. */
    const val PROTOCOL = "Cursor API"
    /** Where Cursor's API lives, as a key's page names it when the key's own address says no host (iOS `CursorRuntime.keyEndpoint`). */
    const val ENDPOINT = "api2.cursor.sh"

    /** A Cursor User API Key among the account's own keys: its row's runtime is Cursor's dialect, or it was connected from the Cursor
     * preset (OrbitKit `CursorRuntime.isKey`). */
    fun isKey(key: JsonObject) = key.str("runtime") == ProviderEngines.CURSOR || key.str("presetSlug") == CursorRuntime.KEY_PRESET

    /** The value Last check says: what Cursor answered the key's last check, and how long ago — "Valid · 4m ago". */
    fun lastCheck(key: JsonObject, nowMs: Long, l10n: OrbitL10n = en): String {
        val state = when (key.str("keyCheckState")) {
            "VALID" -> l10n.t(Sessions.pickerCursorKeyValid)
            "INVALID" -> l10n.t(Sessions.pickerCursorKeyRejected)
            "UNREACHABLE" -> l10n.t(Settings.runnerEngineCouldntCheck)
            else -> return l10n.t(Sessions.pickerCursorKeyNotChecked)
        }
        return key.str("keyCheckedAt")?.let { "$state · ${DeepSeekBalance.ago(it, nowMs, l10n)}" } ?: state
    }

    /** The footer under Check: what the last answer means and what to do about it. */
    fun checkFooter(key: JsonObject, l10n: OrbitL10n = en) = when (key.str("keyCheckState")) {
        "INVALID" -> l10n.t(Sessions.pickerCursorCheckRejected)
        "UNREACHABLE" -> l10n.t(Sessions.pickerCursorCheckUnreachable)
        else -> checkFooterHow(l10n)
    }

    /** What a Cursor key's row in API keys says at its end (iOS 4 ②): Rejected, where the Unavailable of a DeepSeek balance goes. */
    fun rowValue(key: JsonObject, l10n: OrbitL10n = en): PoolStatus? =
        if (key.str("keyCheckState") == "INVALID") PoolStatus(l10n.t(Sessions.pickerCursorKeyRejected), "warning") else null
}

/**
 * Cursor CLI's sign-in link (iOS 3 ②③; web RunnerSignIn): `agent login` prints one link and waits on it (contract §9), and nothing comes
 * back through here — the runner sees the sign-in finish — so the card offers the link, on this phone or another device, says how long it
 * lasts, and waits.
 */
@Composable
internal fun CursorSignInLink(url: String, expiresAt: String?, adding: Boolean, again: Boolean, busy: Boolean, cancel: () -> Unit) {
    val uri = LocalUriHandler.current
    val context = LocalContext.current
    var copied by remember(url) { mutableStateOf(false) }
    // The link stops working about 23 minutes after the runner relays it: counted down a minute at a time.
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(url) { while (true) { now = System.currentTimeMillis(); delay(30_000) } }
    val left = isoMs(expiresAt)?.let { ceil((it - now) / 60_000.0).toInt() }
    val l10n = LocalOrbitL10n.current
    val lead = CursorCopy.signInLeadSegments(adding, again, l10n)
    Column(Modifier.testTag("cursor-sign-in-link"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(buildAnnotatedString {
            lead.forEach { part ->
                when (part) {
                    is Segment.Text -> append(part.value)
                    is Segment.Tag -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(part.plainText()) }
                }
            }
        }, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(onClick = { runCatching { uri.openUri(url) } }) { Text(CursorCopy.openSite(l10n)) }
            OutlinedButton(onClick = { copyText(context, "Sign-in link", url); copied = true }) {
                Text(if (copied) CursorCopy.linkCopied(l10n) else CursorCopy.copyLink(l10n))
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            Text(CursorCopy.waiting(l10n) + (left?.let { " · " + CursorCopy.expiry(it, l10n) } ?: ""), style = MaterialTheme.typography.labelMedium)
        }
        TextButton(onClick = cancel, enabled = !busy) { Text(l10n.t(Common.cancel)) }
    }
}

/**
 * A Cursor User API Key's page, read-only (iOS 4 ③④⑤): what it runs on — Cursor CLI alone, billed to the key's own Cursor plan — what
 * Cursor answered its last check, with Check Again where that was no yes, and the key itself. Adding or changing a key happens on the web.
 */
@Composable
internal fun CursorKeyPage(api: ManagementApi, revision: Long, providerId: String) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val now = rememberNow(30_000)
    var key by remember(providerId) { mutableStateOf<JsonObject?>(null) }
    // The model a session on it starts on (iOS 4 ③): Cursor CLI's default, by its catalogue's name on the first machine online that runs
    // it — Auto with none, and while none has been read.
    var model by remember(providerId) { mutableStateOf(CursorRuntime.AUTO) }
    var gone by remember(providerId) { mutableStateOf(false) }
    var failure by remember(providerId) { mutableStateOf<String?>(null) }
    var checking by remember { mutableStateOf(false) }
    // What the last Check Again answered when its answer was not kept on the key (no runner could ask), in the server's words.
    var answer by remember(providerId) { mutableStateOf<String?>(null) }
    suspend fun load() {
        try {
            val found = providerObjects(api.get("providers/mine")).firstOrNull { ObjectId.same(it.text("id"), providerId) && CursorCopy.isKey(it) }
            key = found; gone = found == null; failure = null
            found?.let { rememberProviderKeyTitle(providerId, it.str("label") ?: it.text("slug")) }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) }
        try { model = MachinesAndModels.cursorModel(providerObjects(api.get("runners")).filter { it.bool("online") == true }) }
        catch (e: CancellationException) { throw e } catch (_: Exception) { }
    }
    LaunchedEffect(providerId, revision, rememberResumed()) { load() }
    fun checkAgain() {
        if (checking) return
        checking = true; answer = null
        scope.launch {
            try {
                val reply = api.post("providers/mine/$providerId/key-check") as? JsonObject
                if (reply?.bool("recorded") != true) answer = reply?.str("message")
            } catch (e: CancellationException) { throw e } catch (e: Exception) { answer = personalFailure(e) }
            load()
            checking = false
        }
    }
    val provider = key
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        when {
            gone -> { Text(DeepSeekBalance.keyGone(l10n), Modifier.padding(24.dp), color = Ink.muted); return@Column }
            provider == null -> { Text(failure ?: l10n.t(Common.loading), Modifier.padding(24.dp), color = if (failure != null) Ink.red else Ink.muted); return@Column }
        }
        FormSection(DeepSeekBalance.worksWith(l10n), footer = CursorCopy.worksWithFooter(l10n)) {
            Column(Modifier.padding(vertical = 8.dp)) {
                Text(CursorRuntime.CLI)
                Text(CursorCopy.billed(l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
        }
        val state = provider.str("keyCheckState")
        FormSection(CursorCopy.check(l10n), footerContent = {
            Text(CursorCopy.checkFooter(provider, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            answer?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.amber) }
        }) {
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp).testTag("cursor-key-last-check")) {
                Text(CursorCopy.lastCheckLabel(l10n), Modifier.weight(1f))
                Text(CursorCopy.lastCheck(provider, now, l10n), color = if (state == "INVALID") Ink.amber else Ink.muted,
                    fontWeight = if (state == "INVALID") FontWeight.SemiBold else null)
            }
            if (state != "VALID") {
                HorizontalDivider()
                TextButton(onClick = ::checkAgain, enabled = !checking, modifier = Modifier.testTag("cursor-key-check-again")) {
                    Text(if (checking) CursorCopy.checking(l10n) else CursorCopy.checkAgain(l10n))
                }
            }
        }
        FormSection(KeyEngines.keyHeader(l10n), footer = KeyEngines.footer(listOf(CursorRuntime.CLI), l10n)) {
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp)) { Text(KeyEngines.protocolLabel(l10n), Modifier.weight(1f)); Text(CursorCopy.PROTOCOL, color = Ink.muted) }
            HorizontalDivider()
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp)) { Text(DeepSeekBalance.defaultModel(l10n), Modifier.weight(1f)); Text(model, color = Ink.muted) }
            HorizontalDivider()
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp)) {
                Text(DeepSeekBalance.endpoint(l10n), Modifier.weight(1f)); Text(DeepSeekBalance.endpointHost(provider) ?: CursorCopy.ENDPOINT, color = Ink.muted)
            }
        }
        Spacer(Modifier.height(48.dp))
    }
}
