package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.composer.ComposerWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.TEAM_MEMBERS
import io.orbitd.android.ui.OrbitDropdownMenu

@Composable
private fun rememberReload(resumed: Boolean, revision: Long, load: suspend () -> Unit) {
    LaunchedEffect(resumed, revision) { if (resumed) load() }
}

/** Machines & models (Settings' row of that name), or one of its pages when the route names it: a pool (own:<id> / shared:<id>), one
 * of the account's own keys (key:<id>) or a Cursor key (cursor-key:<id>). [newSession] opens a New Session, where a key's Fix with an
 * agent goes. */
@Composable
fun MachinesAndModelsSettings(api: ManagementApi, revision: Long, record: String?, open: (OrbitRoute) -> Unit, back: () -> Unit,
    newSession: () -> Unit = {}) {
    when {
        record?.startsWith("own:") == true -> PoolScreen(api, revision, ownId = record.removePrefix("own:"), sharedId = null, open = open, back = back)
        record?.startsWith("shared:") == true -> PoolScreen(api, revision, ownId = null, sharedId = record.removePrefix("shared:"), open = open, back = back)
        record?.startsWith("key:") == true -> DeepSeekKeyPage(api, revision, record.removePrefix("key:"), back, newSession)
        record?.startsWith("cursor-key:") == true -> CursorKeyPage(api, revision, record.removePrefix("cursor-key:"))
        else -> MachinesAndModelsPage(api, revision, open)
    }
}

/** The names the pool pages have read, so the shell's title is the pool's, as iOS titles the page. */
private val poolNames = mutableStateMapOf<String, String>()

internal fun poolTitle(id: String): String? = poolNames[ObjectId.canonical(id) ?: id]

/**
 * What the API keys list and a key's page say about the engines a key runs on (boards 1 ③④ and 2): the server's answer, each key's
 * `engines` with its default first (docs/provider-engine-contract.md §6.3) — only the server, holding the key, can tell a Claude
 * subscription token, which runs on Claude Code alone. A key is never named after one of its engines.
 */
internal object KeyEngines {
    private val en = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN)

    fun worksWithFooter(l10n: io.orbitd.android.core.i18n.OrbitL10n = en) = l10n.t(io.orbitd.android.core.i18n.generated.Settings.providersWorksWithFooter)
    fun keyHeader(l10n: io.orbitd.android.core.i18n.OrbitL10n = en) = l10n.t(io.orbitd.android.core.i18n.generated.Settings.providersKeyHeader)
    fun protocolLabel(l10n: io.orbitd.android.core.i18n.OrbitL10n = en) = l10n.t(io.orbitd.android.core.i18n.generated.Settings.providersProtocol)

    val WORKS_WITH_FOOTER = worksWithFooter()
    val KEY = keyHeader()
    val PROTOCOL = protocolLabel()

    /** The engines [key] runs on, its default first. */
    fun engines(key: JsonObject): List<String> = ProviderEngines.providerEngines(key.str("slug"), listOf(key))

    /** A Claude subscription token: the one key on Anthropic's protocol that only Claude Code runs — as the server says; a payload
     * from before `engines` says nothing of it. */
    fun subscriptionToken(key: JsonObject) = key["engines"] is JsonArray &&
        ProviderEngines.keyDialect(key.str("runtime")) == "anthropic" && engines(key) == listOf(ProviderEngines.CLAUDE)

    /** The line under a key's default model: `Claude Code · OpenCode · DeepSeek Harness`, `Claude Code · subscription token`. */
    fun line(key: JsonObject, l10n: OrbitL10n = en): String? = engines(key).takeIf { it.isNotEmpty() }
        ?.let { engines -> engines.map(ProviderEngines::cliName) + listOfNotNull(DeepSeekBalance.subscriptionToken(l10n).takeIf { subscriptionToken(key) }) }
        ?.joinToString(RunnerCopy.SEP)

    /** The protocol a key's endpoint speaks, its row's `runtime` — not an engine: a key runs on several. */
    fun protocol(runtime: String?) = when (runtime) {
        ProviderEngines.CODEX, ProviderEngines.GROK -> "OpenAI-compatible"; ProviderEngines.KIMI -> "Moonshot API"; ProviderEngines.ANTIGRAVITY -> "Gemini API"
        ProviderEngines.CURSOR -> CursorCopy.PROTOCOL
        else -> "Anthropic-compatible"
    }

    /** A key's page footer: where it changes, and that turning it off there stops it on every engine it runs on. */
    fun footer(engines: List<String>, l10n: OrbitL10n = en) = if (engines.isEmpty()) DeepSeekBalance.editOnWeb(l10n)
        else l10n.t(Sessions.pickerCursorKeyPage, mapOf("cli" to andList(engines)))

    /** A key's page footer where the page edits the key: turning it off stops it on every engine it runs on. */
    fun turnOffNote(engines: List<String>, l10n: io.orbitd.android.core.i18n.OrbitL10n = en) =
        if (engines.isEmpty()) null else l10n.t(io.orbitd.android.core.i18n.generated.Settings.providersTurnOffNote, mapOf("engines" to andList(engines)))

    private fun andList(names: List<String>) = if (names.size == 1) names.single() else names.dropLast(1).joinToString(", ") + " and " + names.last()

    /** The vendor a key belongs to, by its preset: a Harness key is DeepSeek's, a key with none is Custom. */
    fun vendorOf(presetSlug: String?) = when { presetSlug.isNullOrEmpty() -> "custom"; presetSlug == "deepseek-harness" -> "deepseek"; else -> presetSlug }

    /** The keys with each vendor's together (board 1 ③), the vendors in the order of each one's first key, and each vendor's keys in
     * the list's own order. */
    fun byVendor(keys: List<JsonObject>): List<JsonObject> = keys.groupBy { vendorOf(it.str("presetSlug")) }.values.flatten()
}

@Composable
internal fun poolTone(tone: String) = when (tone) {
    "success" -> Ink.green; "brand" -> MaterialTheme.colorScheme.primary; "warning" -> Ink.amber; "danger" -> Ink.red; else -> Ink.muted
}

/** A small mark beside a name — NEXT, SHARED, OWNER — as the account pools and the engine page draw it. */
@Composable
internal fun Chip(text: String, modifier: Modifier = Modifier, brand: Boolean = false) {
    Text(text, modifier.clip(RoundedCornerShape(5.dp)).background(if (brand) MaterialTheme.colorScheme.primary.copy(alpha = .12f) else Ink.muted.copy(alpha = .1f))
        .padding(horizontal = 5.dp, vertical = 1.dp), style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
        color = if (brand) MaterialTheme.colorScheme.primary else Ink.muted, maxLines = 1, softWrap = false)
}

@Composable
private fun Avatar(name: String, color: Long) {
    Box(Modifier.size(32.dp).clip(CircleShape).background(Color(color)), Alignment.Center) {
        Text(PoolPage.initial(name), color = Color.White, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold))
    }
}

@Composable
private fun FactLine(fact: Fact) {
    Text(buildAnnotatedString { withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)) { append(fact.lead) }; append(fact.rest) },
        style = MaterialTheme.typography.bodySmall, color = Ink.muted)
}

/** One pool's page: an own Claude account pool, an own Codex pool, or a Codex pool shared with this account. */
@Composable
private fun PoolScreen(api: ManagementApi, revision: Long, ownId: String?, sharedId: String?, open: (OrbitRoute) -> Unit, back: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val accounts = LocalAccounts.current
    val now = rememberNow(30_000)
    val scope = rememberCoroutineScope()
    val notice = remember { Notice() }
    var own by remember { mutableStateOf<JsonObject?>(null) }
    var access by remember { mutableStateOf<JsonObject?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var gone by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var accessError by remember { mutableStateOf<String?>(null) }
    val accessId = ownId ?: sharedId!!
    suspend fun load() {
        try {
            if (ownId != null) {
                own = providerObjects(api.get("providers/pools")).firstOrNull { ObjectId.same(it.text("id"), ownId) }
                gone = own == null
                // Who can use it is a read of its own. A failure keeps what was read before and says so, as iOS keeps
                // the last good read (SharedPoolsModel.loadAccess); it is never taken for a pool of the owner's alone.
                if (own?.str("engine") == "codex") try { access = api.get("providers/shared-pools/$ownId").jsonObject; accessError = null }
                    catch (e: CancellationException) { throw e } catch (e: Exception) { accessError = personalFailure(e) }
                else access = null
            } else access = api.get("providers/shared-pools/$sharedId").jsonObject
            (own?.let { it.str("label") ?: it.str("slug") } ?: access?.str("label"))?.let { poolNames[ObjectId.canonical(accessId) ?: accessId] = it }
            loaded = true; error = null
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            if (e is io.orbitd.android.core.net.ApiError && e.status == 404) { gone = true; loaded = true } else error = personalFailure(e)
        }
    }
    rememberReload(rememberResumed(), revision) { load() }
    val ownPool = own?.let { ProviderPools.own(it, now, l10n) }
    // Re-read the server's next selection as each pause expires while the page is open.
    val pauses = (ownPool?.members.orEmpty() + (access?.let { ProviderPools.shared(it, now, l10n).members }.orEmpty())).mapNotNull { isoMs(it.pausedUntil) }.filter { it > now }
    LaunchedEffect(pauses.minOrNull()) { pauses.minOrNull()?.let { delay(maxOf(0, it - System.currentTimeMillis())); load() } }
    suspend fun press(done: String? = null, action: suspend () -> Unit) {
        try { action(); load(); done?.let(notice::show) } catch (e: CancellationException) { throw e } catch (e: Exception) { notice.show(personalFailure(e)) }
    }
    Column(Modifier.fillMaxSize()) {
        // A later read that failed: the page stays as last read, and says so.
        (error ?: accessError).takeIf { loaded && !gone }?.let { failure ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(l10n.t(Settings.poolRefreshFailed, mapOf("reason" to failure)), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = Ink.red)
                TextButton(onClick = { scope.launch { load() } }) { Text(l10n.t(Common.retry)) }
            }
        }
        Box(Modifier.fillMaxWidth().weight(1f)) {
            when {
                gone -> Text(l10n.t(Settings.providersPoolGone), Modifier.padding(24.dp), color = Ink.muted)
                !loaded -> Text(error ?: l10n.t(Common.loading), Modifier.padding(24.dp), color = if (error != null) Ink.red else Ink.muted)
                ownPool != null && !CodexLogins.isLoginPool(ownPool) && ownPool.engine != "codex" -> AccountPoolPage(api, ownPool, now, canPause = accounts.manages) { member, minutes ->
                    pauseMember(api, ownPool.id, member.id, minutes) { load() }
                }
                else -> {
                    val view = CodexPoolView(ownPool, access, now, peopleUnread = ownPool != null && access == null && accessError != null, l10n = l10n, teamName = accounts.team?.name)
                    CodexPoolPage(api, view, now, notice, teamName = accounts.team?.name, openMembers = { open(OrbitRoute(Destination.SETTINGS, TEAM_MEMBERS)) }, reload = { load() }, press = { done, action -> scope.launch { press(done, action) } },
                        pause = { member, minutes -> pauseMember(api, view.pool.id, member.id, minutes) { load() } },
                        exit = {
                            try {
                                when { ownId != null -> api.delete("providers/pools/$ownId"); view.deletes -> api.delete("providers/shared-pools/$accessId")
                                    else -> api.post("providers/shared-pools/$accessId/leave") }
                                back(); null
                            } catch (e: CancellationException) { throw e } catch (e: Exception) { personalFailure(e) }
                        })
                }
            }
            notice.Host(Modifier.align(Alignment.BottomCenter))
        }
    }
}

private suspend fun pauseMember(api: ManagementApi, poolId: String, memberId: String, minutes: Int?, reload: suspend () -> Unit): String? = try {
    api.post("providers/pools/$poolId/members/$memberId/pause", buildJsonObject { put("durationMinutes", minutes?.let(::JsonPrimitive) ?: JsonNull) })
    reload(); null
} catch (e: CancellationException) { throw e } catch (e: Exception) { personalFailure(e) }

/** AccountPoolPageView: a Claude account pool — its accounts, which is next, their quota, pause. */
@Composable
private fun AccountPoolPage(api: ManagementApi, pool: Pool, now: Long, canPause: Boolean, pause: suspend (PoolMember, Int?) -> String?) {
    val l10n = LocalOrbitL10n.current
    val words = ComposerWords(l10n)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Column(Modifier.padding(vertical = 8.dp)) {
            Text(pool.label, style = MaterialTheme.typography.titleLarge)
            Text(l10n.t(Settings.poolAccountPoolTitle), style = MaterialTheme.typography.titleMedium)
            Text(ProviderPools.availability(pool, now, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
        PoolHeader(l10n.t(Settings.poolAccountsHeader), null, ProviderPools.headline(pool, now, l10n = l10n), ProviderPools.headGauge(pool, now, l10n))
        FormSection(footer = ProviderPools.accountsFooter(l10n) + " " + DeepSeekBalance.editOnWeb(l10n)) {
            pool.members.forEachIndexed { index, member ->
                if (index > 0) HorizontalDivider()
                val status = ProviderPools.memberStatus(member, now, l10n = l10n)
                val quota = ProviderPools.memberQuota(member, now)
                Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.Top) {
                        Column(Modifier.weight(1f)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(member.label, style = MaterialTheme.typography.titleMedium, maxLines = 1); if (member.next) Chip(l10n.t(Settings.poolChipNext))
                            }
                            Text(status.label, style = MaterialTheme.typography.bodySmall, color = poolTone(status.tone))
                        }
                        quota?.let { row ->
                            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(words.reading(row), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                                Gauge(row.percent / 100f, if (row.percent >= 90) Ink.amber else MaterialTheme.colorScheme.primary, Modifier.width(96.dp))
                                Text(words.window(row.label), style = MaterialTheme.typography.labelSmall, color = Ink.muted)
                            }
                        }
                    }
                    AccountHealthProviderLine(api, member.id)
                    AccountPauseControls(member.label, member.pausedUntil, l10n.t(Projects.runnerPoolPauseScope), member.planUsage?.let(::usageRows).orEmpty(), canManage = canPause) { minutes -> pause(member, minutes) }
                }
            }
        }
        Spacer(Modifier.height(48.dp))
    }
}

@Composable
private fun PoolHeader(title: String, count: Int?, trailing: String?, reading: PoolStatus?) {
    // One line while it fits; at large text sizes the trailing words go under the title, still at the end.
    FlowRow(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, Modifier.align(Alignment.Bottom), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.muted)
        count?.let { Text("$it", Modifier.align(Alignment.Bottom), style = MaterialTheme.typography.labelMedium, color = Ink.muted.copy(alpha = .6f)) }
        if (trailing != null || reading != null) FlowRow(Modifier.weight(1f).align(Alignment.Bottom), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End)) {
            trailing?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.muted, maxLines = 2) }
            reading?.let { Text(it.label, style = MaterialTheme.typography.labelMedium.copy(fontWeight = if (it.tone == "warning") FontWeight.SemiBold else FontWeight.Normal),
                color = poolTone(it.tone), maxLines = 1, softWrap = false) }
        }
    }
}

private sealed interface PoolSheet {
    data object Choose : PoolSheet
    data class SignIn(val again: JsonObject?) : PoolSheet
    data object AddKey : PoolSheet
    data class Replace(val key: JsonObject) : PoolSheet
    data object Share : PoolSheet
}

/** CodexPoolPageView: accounts and keys, who can use it, the rules, and leaving or deleting it. */
@Composable
private fun CodexPoolPage(api: ManagementApi, page: CodexPoolView, now: Long, notice: Notice, teamName: String?, openMembers: () -> Unit, reload: suspend () -> Unit,
                          press: (String?, suspend () -> Unit) -> Unit, pause: suspend (PoolMember, Int?) -> String?, exit: suspend () -> String?) {
    val l10n = LocalOrbitL10n.current
    val pool = page.pool
    val access = page.access
    val card = access?.let { WhoCanUseIt(it, page.accounts, l10n, teamName) }
    val scope = rememberCoroutineScope()
    var sheet by remember { mutableStateOf<PoolSheet?>(null) }
    var signingOut by remember { mutableStateOf<JsonObject?>(null) }
    var removingKey by remember { mutableStateOf<JsonObject?>(null) }
    var removingPerson by remember { mutableStateOf<JsonObject?>(null) }
    var confirmingJustMine by remember { mutableStateOf(false) }
    var confirmingExit by remember { mutableStateOf(false) }
    val accessPath = "providers/shared-pools/${access?.text("id") ?: pool.id}"
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(pool.label, style = MaterialTheme.typography.titleLarge)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(l10n.t(Settings.poolCodexPoolTitle), style = MaterialTheme.typography.titleMedium); if (page.people) Chip(l10n.t(Settings.poolChipSharedUpper), brand = true)
            }
            Text(buildAnnotatedString {
                page.who?.let { who -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(who) }; append(page.subtitleRest(now)) }
                    ?: append(page.subtitleRest(now).removePrefix(" · "))
            }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            page.adding?.let { adding ->
                Button(onClick = { sheet = when (adding) { "choose" -> PoolSheet.Choose; "signIn" -> PoolSheet.SignIn(null); else -> PoolSheet.AddKey } },
                    Modifier.fillMaxWidth()) { Text(page.addLabel) }
            }
        }
        PoolHeader(l10n.t(Settings.poolAccountsHeader), page.accountsCount, ProviderPools.headline(pool, now, l10n = l10n), ProviderPools.headGauge(pool, now, l10n))
        FormSection(footer = page.howSentence + " " + l10n.t(Settings.poolPausedSkippedFooter)) {
            page.emptyNote?.let { Text(it, Modifier.padding(vertical = 8.dp), color = Ink.muted) }
            pool.members.forEachIndexed { index, member ->
                if (index > 0) HorizontalDivider()
                val login = member.login
                val key = member.key
                if (login != null) {
                    val canSignInAgain = access?.let { PoolPage.canSignInAgain(login, it) } ?: page.mine
                    val canSignOut = access?.let { PoolPage.canSignOut(login, it) } ?: page.mine
                    val contributor = access?.let { a -> login.str("userId")?.let { id -> PoolPage.people(a).firstOrNull { ObjectId.same(it.str("userId"), id) }?.text("name") } }
                    val signedOutNote = when {
                        canSignInAgain -> CodexLogins.signedOutReason(l10n)
                        access != null && PoolPage.signedIn(login, access) -> CodexLogins.signedOutReasonNoRule(l10n)
                        else -> CodexLogins.signedOutReasonNotYours(contributor, l10n)
                    }
                    CodexAccountRow(member, login, CodexLogins.showsNext(member, pool), page.tagged, canSignInAgain, signedOutNote, canSignOut, contributor, now,
                        signInAgain = { sheet = PoolSheet.SignIn(login) }, signOut = { signingOut = login })
                    AccountHealthLoginLine(api, pool.id, member.id)
                    AccountPauseControls(member.label, member.pausedUntil, l10n.t(if (page.people) Projects.runnerPoolPauseScopeShared else Projects.runnerPoolPauseScope),
                        windows = member.planUsage?.let(::usageRows).orEmpty(),
                        canManage = access?.let { PoolPage.canPauseAccount(login, it) } ?: page.mine) { minutes -> pause(member, minutes) }
                } else if (key != null && access != null) {
                    PoolKeyRow(key, access, member.next, page.tagged, replace = { sheet = PoolSheet.Replace(key) }, remove = { removingKey = key },
                        switch = { press(null) { api.patch("$accessPath/keys/${key.text("id")}", buildJsonObject { put("enabled", key.bool("enabled") != true) }) } })
                    AccountHealthProviderLine(api, member.id)
                    AccountPauseControls(member.label, member.pausedUntil, l10n.t(if (page.people) Projects.runnerPoolPauseScopeShared else Projects.runnerPoolPauseScope),
                        windows = member.planUsage?.let(::usageRows).orEmpty(),
                        canManage = PoolPage.canPauseKey(key, access)) { minutes -> pause(member, minutes) }
                }
            }
        }
        if (card != null) {
            PoolHeader(WhoCanUseIt.header(l10n), card.count, card.note, null)
            FormSection {
                if (card.showsMode) Column(Modifier.padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                        listOf(false to CodexPoolView.justMe(l10n), true to WhoCanUseIt.withPeopleLabel(l10n)).forEachIndexed { index, (people, label) ->
                            SegmentedButton(selected = card.people == people, shape = SegmentedButtonDefaults.itemShape(index, 2), onClick = {
                                if (people != card.people) { if (people) sheet = PoolSheet.Share else confirmingJustMine = true }
                            }) { Text(label) }
                        }
                    }
                    Text(card.modeHint, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                }
                card.rows.forEachIndexed { index, person ->
                    if (index > 0 || card.showsMode) HorizontalDivider()
                    PersonRow(person, access, card.line(person), if (card.ran) PoolPage.share(person, access) else null,
                        manages = card.manages(person), offersRoles = card.offersRoles, remove = { removingPerson = person },
                        setRole = { role -> press(null) { api.patch("$accessPath/people/${person.text("userId")}", buildJsonObject { put("role", role) }) } })
                }
                card.teamNote?.let {
                    Text(it, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                    TextButton(onClick = openMembers) { Text(WhoCanUseIt.TEAM_MEMBERS) }
                }
                if (card.addsPeople) TextButton(onClick = { sheet = PoolSheet.Share }) { Text(WhoCanUseIt.addPeople(l10n)) }
            }
            if (card.showsRule) {
                FormSection(footer = card.keysRule.second + "\n\n" + card.accountsRule.second +
                    if (card.showsFoot) "\n\n" + WhoCanUseIt.footLead(l10n) + WhoCanUseIt.footRest(l10n) else "") {
                    listOf("membersCanAdd" to card.keysRule.first, "membersCanAddAccounts" to card.accountsRule.first).forEach { (field, title) ->
                        val on = access.bool(field) == true
                        Row(Modifier.fillMaxWidth().toggleable(on, role = Role.Switch) { value -> press(null) { api.patch(accessPath, buildJsonObject { put(field, value) }) } }
                            .padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(title, Modifier.weight(1f)); Switch(checked = on, onCheckedChange = null)
                        }
                    }
                }
            }
            card.warning?.let { warning ->
                Surface(Modifier.fillMaxWidth().padding(top = 16.dp), RoundedCornerShape(12.dp), color = Ink.amber.copy(alpha = .14f)) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FactLine(warning)
                        Button(onClick = { sheet = PoolSheet.AddKey }) { Text(WhoCanUseIt.addAPIKey(l10n)) }
                    }
                }
            }
        }
        if (page.showsExit) FormSection(l10n.t(Settings.dangerZone), headerColor = Ink.red, footer = page.exitBlocked ?: page.outNote) {
            TextButton(onClick = { confirmingExit = true }, Modifier.fillMaxWidth(), enabled = page.exitBlocked == null) {
                Text(page.exitLabel, color = if (page.exitBlocked == null) Ink.red else Ink.muted)
            }
        }
        Spacer(Modifier.height(48.dp))
    }
    signingOut?.let { login ->
        ConfirmDialog(CodexLogins.signOutTitle(login, l10n), CodexLogins.signOutNote(pool, l10n), l10n.t(Settings.poolSignOut), { signingOut = null }) {
            press(CodexLogins.signedOut(login, l10n)) { api.delete("providers/pools/${pool.id}/codex-login/account", listOf("fingerprint" to login.text("fingerprint"))) }
        }
    }
    removingKey?.let { key ->
        ConfirmDialog(l10n.t(Settings.poolRemoveKeyTitle, mapOf("label" to key.text("label"))), PoolPage.removeKeyNote(l10n), l10n.t(Settings.poolRemove), { removingKey = null }) {
            press(l10n.t(Settings.poolRemovedKeyToast, mapOf("label" to key.text("label")))) { api.delete("$accessPath/keys/${key.text("id")}") }
        }
    }
    removingPerson?.let { person ->
        ConfirmDialog(l10n.t(Settings.poolRemovePersonTitle, mapOf("name" to person.text("name"), "pool" to access?.text("label").orEmpty())), PoolPage.removePersonNote(l10n), l10n.t(Settings.poolRemove), { removingPerson = null }) {
            press(null) { api.delete("$accessPath/people/${person.text("userId")}") }
        }
    }
    if (confirmingJustMine && access != null) ConfirmDialog(JustMine.title(access, l10n), JustMine.cost(access, page.accounts, l10n), JustMine.confirm(l10n), { confirmingJustMine = false }) {
        // One person at a time, stopping at the first that fails (SharedPoolsModel.keepToSelf).
        press(null) { PoolPage.people(access).filter { it.bool("creator") != true }.forEach { api.delete("$accessPath/people/${it.text("userId")}") } }
    }
    if (confirmingExit) ConfirmDialog(page.exitTitle, page.outNote, page.exitConfirm, { confirmingExit = false }) {
        scope.launch { exit()?.let(notice::show) }
    }
    when (val current = sheet) {
        PoolSheet.Choose -> AddAccountSheet(pool, page.logins.size, page.mine, onDismiss = { sheet = null }) { kind ->
            sheet = if (kind == "key") PoolSheet.AddKey else PoolSheet.SignIn(null)
        }
        is PoolSheet.SignIn -> CodexSignInSheet(api, page.own ?: pool, page.mine, current.again, onDismiss = { sheet = null }) { scope.launch { reload() } }
        PoolSheet.AddKey -> if (access != null) AddPoolKeySheet(api, access, accessPath, null, onDismiss = { sheet = null; scope.launch { reload() } })
        is PoolSheet.Replace -> if (access != null) AddPoolKeySheet(api, access, accessPath, current.key, onDismiss = { sheet = null; scope.launch { reload() } }) { notice.show(it) }
        PoolSheet.Share -> if (access != null) SharePoolSheet(api, access, accessPath, page.accounts, onDismiss = { sheet = null }, addKeyFirst = { sheet = PoolSheet.AddKey }) { outcome ->
            sheet = null; notice.show(outcome); scope.launch { reload() }
        }
        null -> Unit
    }
}

@Composable
private fun ConfirmDialog(title: String, message: String, confirm: String, dismiss: () -> Unit, action: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    AlertDialog(onDismissRequest = dismiss, title = { Text(title) }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { dismiss(); action() }) { Text(confirm, color = Ink.red) } },
        dismissButton = { TextButton(onClick = dismiss) { Text(l10n.t(Common.cancel)) } })
}

/** A row's second line; “Everyone here” is green and wraps with the rest as one line of text. */
@Composable
private fun SharedLine(line: String, tagged: Boolean) {
    val l10n = LocalOrbitL10n.current
    val green = Ink.green
    Text(buildAnnotatedString {
        append(line)
        if (tagged) { append(" · "); withStyle(SpanStyle(color = green)) { append(l10n.t(Settings.poolEveryoneHere)) } }
    }, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
}

@Composable
private fun CodexAccountRow(member: PoolMember, login: JsonObject, next: Boolean, tagged: Boolean, canSignInAgain: Boolean, signedOutNote: String,
                            canSignOut: Boolean, contributor: String?, now: Long, signInAgain: () -> Unit, signOut: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val status = ProviderPools.memberStatus(member, now, l10n = l10n)
    val windows = CodexLogins.windows(login, now)
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(member.label, style = MaterialTheme.typography.titleMedium, maxLines = 1); if (next) Chip(l10n.t(Settings.poolChipNext))
                }
                SharedLine(CodexLogins.line(login, contributor), tagged)
                Text(if (RunnerPage.isPaused(member.pausedUntil, now) && CodexLogins.active(login)) l10n.t(Settings.poolSignedIn) else status.label,
                    style = MaterialTheme.typography.bodySmall, color = poolTone(status.tone))
                if (member.state == "SIGNED_OUT") {
                    Text(signedOutNote, style = MaterialTheme.typography.labelMedium, color = Ink.red)
                    if (canSignInAgain) Button(onClick = signInAgain) { Text(l10n.t(Settings.poolSignInAgain)) }
                }
            }
            if (canSignOut) TextButton(onClick = signOut, modifier = Modifier.semantics { contentDescription = l10n.t(Settings.poolSignOutLabel, mapOf("label" to CodexLogins.name(login, l10n))) }) { Text(l10n.t(Settings.poolSignOut)) }
        }
        if (windows.isEmpty()) Text(CodexLogins.noQuota(l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        else windows.forEach { row -> UsageWindowRow(row, CodexLogins.resets(row, now, l10n = l10n)) }
    }
}

@Composable
private fun PoolKeyRow(key: JsonObject, pool: JsonObject, next: Boolean, tagged: Boolean, replace: () -> Unit, remove: () -> Unit, switch: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val status = PoolPage.status(key, pool, l10n)
    val contributor = PoolPage.contributor(key)
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Avatar(contributor.text("name"), PoolPage.avatarColor(contributor.text("userId"), pool))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(key.text("label"), style = MaterialTheme.typography.titleMedium, maxLines = 1)
                if (contributor.bool("you") == true) Text(l10n.t(Settings.poolYou), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                if (next) Chip(l10n.t(Settings.poolChipNext))
            }
            SharedLine(PoolPage.keyLine(key), tagged)
            Text(status.label, style = MaterialTheme.typography.bodySmall, color = poolTone(status.tone))
            PoolPage.invalidReason(key, pool, l10n)?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
            if (key.str("state") == "INVALID" && PoolPage.canReplace(key, pool)) Button(onClick = replace) { Text(l10n.t(Settings.poolReplaceKey)) }
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(PoolPage.money(key, l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            PoolPage.capPercent(key)?.let { Gauge(it / 100f, if (it >= 90) Ink.amber else MaterialTheme.colorScheme.primary, Modifier.width(96.dp)) }
            if (PoolPage.canRemove(key, pool) || PoolPage.canSwitch(key)) Box {
                TextButton(onClick = { menu = true }) { Text("⋯", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Common.actions) + ": ${key.text("label")}" }) }
                OrbitDropdownMenu(menu, { menu = false }) {
                    if (PoolPage.canSwitch(key)) DropdownMenuItem(text = { Text(l10n.t(if (key.bool("enabled") == true) Settings.poolDisable else Settings.poolEnable)) }, onClick = { menu = false; switch() })
                    if (PoolPage.canRemove(key, pool)) DropdownMenuItem(text = { Text(l10n.t(Settings.poolRemove), color = Ink.red) }, onClick = { menu = false; remove() })
                }
            }
        }
    }
}

@Composable
private fun PersonRow(person: JsonObject, pool: JsonObject, line: WhoCanUseIt.PersonLine, share: Int?, manages: Boolean, offersRoles: Boolean,
                      remove: () -> Unit, setRole: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Avatar(person.text("name"), PoolPage.avatarColor(person.text("userId"), pool))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(person.text("name"), maxLines = 1)
                if (person.bool("you") == true) Text(l10n.t(Settings.poolYou), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                if (person.bool("creator") == true) Chip(l10n.t(Settings.poolChipOwner)) else if (person.str("role") == "ADMIN") Chip(l10n.t(Settings.poolChipAdmin))
            }
            Text(listOfNotNull(line.runs, line.rest).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
        share?.let {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("$it%", style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                Gauge(it / 100f, MaterialTheme.colorScheme.primary, Modifier.width(96.dp))
            }
        }
        if (manages) Box {
            TextButton(onClick = { menu = true }) { Text("⋯", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Common.actions) + ": ${person.text("name")}" }) }
            OrbitDropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(l10n.t(Settings.poolRemoveFromPool), color = Ink.red) }, onClick = { menu = false; remove() })
                if (offersRoles) {
                    val admin = person.str("role") == "ADMIN"
                    DropdownMenuItem(text = { Text(l10n.t(if (admin) Settings.poolMakeMember else Settings.poolMakeAdmin)) }, onClick = { menu = false; setRole(if (admin) "MEMBER" else "ADMIN") })
                }
            }
        }
    }
}

@Composable
private fun SheetFrame(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val l10n = LocalOrbitL10n.current
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton(onClick = onDismiss) { Text(l10n.t(Common.close)) }
                }
                content()
            }
        }
    }
}

@Composable
private fun FactsCard(facts: List<Fact>, risk: Fact?) {
    Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) { facts.forEach { FactLine(it) } }
    }
    risk?.let {
        Surface(shape = RoundedCornerShape(14.dp), color = Ink.amber.copy(alpha = .14f)) {
            Text(buildAnnotatedString { append("⚠ "); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(it.lead) }; append(it.rest) },
                Modifier.padding(12.dp), style = MaterialTheme.typography.bodySmall, color = Ink.amber)
        }
    }
}

@Composable
private fun AddAccountSheet(pool: Pool, accounts: Int, mine: Boolean, onDismiss: () -> Unit, onContinue: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var kind by remember { mutableStateOf("chatGPT") }
    SheetFrame(l10n.t(Settings.poolAddAccountModalTitle, mapOf("label" to pool.label)), onDismiss) {
        CodexPoolView.kinds(accounts, mine, l10n).forEach { option ->
            Row(Modifier.fillMaxWidth().selectable(kind == option.id, role = Role.RadioButton) { kind = option.id }.padding(vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                RadioButton(selected = kind == option.id, onClick = null)
                Column {
                    Text(option.title, style = MaterialTheme.typography.titleMedium)
                    Text(buildAnnotatedString { append(option.lead + " "); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(option.bold) }; append(option.rest) },
                        style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
            }
        }
        Button(onClick = { onContinue(kind) }, Modifier.fillMaxWidth()) { Text(l10n.t(Settings.poolContinue)) }
    }
}

/** CodexSignInSheet: consent, a code to approve, then the account in the pool — or why not. Leaving gives the attempt up. */
@Composable
private fun CodexSignInSheet(api: ManagementApi, pool: Pool, mine: Boolean, again: JsonObject?, onDismiss: () -> Unit, refresh: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val context = LocalContext.current
    var step by remember { mutableStateOf<CodexSignInText.Step>(CodexSignInText.Step.Consent) }
    var starting by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    var live by remember { mutableStateOf(false) }
    val path = "providers/pools/${pool.id}/codex-login"
    val another = again == null && CodexLogins.logins(pool).isNotEmpty()
    fun giveUp() { if (live) { live = false; api.background.launch { try { api.delete(path) } catch (_: Exception) { } } } }
    DisposableEffect(Unit) { onDispose { giveUp() } }
    fun close() { giveUp(); onDismiss() }
    fun start() {
        starting = true; copied = false
        scope.launch {
            step = try {
                val attempt = api.post(path).jsonObject
                live = true
                CodexSignInText.Step.Code(attempt.text("verificationUrl"), attempt.text("userCode"), attempt.text("expiresAt"))
            } catch (e: CancellationException) { throw e } catch (e: Exception) { CodexSignInText.Step.Failed(personalFailure(e)) }
            starting = false
        }
    }
    val waiting = (step as? CodexSignInText.Step.Code)?.code
    LaunchedEffect(waiting) {
        if (waiting == null) return@LaunchedEffect
        while (true) {
            delay(2_000)
            val next = try { CodexSignInText.after(api.get(path).jsonObject, l10n) } catch (e: CancellationException) { throw e } catch (e: Exception) { CodexSignInText.afterPollFailure(e, l10n) }
            if (next != null) { live = false; if (next is CodexSignInText.Step.Done) refresh(); step = next; return@LaunchedEffect }
        }
    }
    SheetFrame(CodexSignInText.title(l10n), ::close) {
        when (val current = step) {
            CodexSignInText.Step.Consent -> {
                val (prefix, label, suffix) = CodexSignInText.lead(pool, again, l10n)
                Text(buildAnnotatedString { append(prefix); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(label) }; append(suffix) })
                FactsCard(CodexSignInText.facts(pool, mine, another, l10n), CodexSignInText.risk(mine, another, l10n))
                Button(onClick = ::start, enabled = !starting, modifier = Modifier.fillMaxWidth()) { Text(l10n.t(if (starting) Settings.codexSignInStarting else Settings.codexSignInGetCode)) }
            }
            is CodexSignInText.Step.Code -> {
                if (current.url.startsWith("https://")) Button(onClick = { runCatching { uri.openUri(current.url) } }, Modifier.fillMaxWidth()) { Text(l10n.t(Settings.codexSignInOpenPage)) }
                SelectionContainer { Text(current.url, style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
                Text(again?.str("email")?.let { email -> buildAnnotatedString { append(l10n.t(Settings.codexSignInEnterCodeAsPrefix)); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(email) }; append(l10n.t(Settings.codexSignInEnterCodeAsSuffix)) } }
                    ?: buildAnnotatedString { append(l10n.t(Settings.codexSignInEnterCode)) }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                Surface(Modifier.fillMaxWidth().clickable { copyText(context, l10n.t(Settings.codexSignInCopyCode), current.code); copied = true }, RoundedCornerShape(18.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant) {
                    Column(Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(current.code, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.headlineMedium)
                        Text(l10n.t(if (copied) Settings.codexSignInCopied else Settings.codexSignInCopyCode), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp); Text(l10n.t(Settings.codexSignInWaiting))
                }
                CodexSignInText.expiry(current.expiresAt, System.currentTimeMillis(), l10n)?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
                TextButton(onClick = ::close, Modifier.fillMaxWidth()) { Text(l10n.t(Common.cancel)) }
            }
            is CodexSignInText.Step.Done -> {
                Text("✓ " + CodexSignInText.doneTitle(current.account, pool, l10n), style = MaterialTheme.typography.titleMedium, color = Ink.green)
                Text(CodexSignInText.doneDetail(pool, current.logins, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                current.account?.let { Text(CodexSignInText.doneRow(it, l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
                Button(onClick = onDismiss, Modifier.fillMaxWidth()) { Text(l10n.t(Common.done)) }
            }
            else -> {
                val (title, detail, retry) = when (current) {
                    CodexSignInText.Step.Expired -> Triple(l10n.t(Settings.codexSignInExpiredTitle), l10n.t(Settings.codexSignInExpiredDetail), l10n.t(Settings.codexSignInNewCode))
                    is CodexSignInText.Step.Failed -> Triple(l10n.t(Settings.codexSignInFailedTitle), CodexSignInText.sentence(current.reason), l10n.t(Settings.codexSignInTryAgain))
                    is CodexSignInText.Step.Duplicate -> Triple(CodexSignInText.duplicateTitle(pool, l10n), CodexSignInText.duplicateDetail(current.email, l10n), l10n.t(Settings.codexSignInNewCode))
                    else -> Triple("", "", "")
                }
                Text(title, style = MaterialTheme.typography.titleMedium, color = Ink.amber)
                Text(detail, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                Button(onClick = ::start, enabled = !starting, modifier = Modifier.fillMaxWidth()) { Text(retry) }
                TextButton(onClick = ::close, Modifier.fillMaxWidth()) { Text(l10n.t(Common.close)) }
            }
        }
    }
}

/** AddPoolKeySheet: consent, then name, key and monthly limit; or, replacing a refused key, only the key. */
@Composable
private fun AddPoolKeySheet(api: ManagementApi, pool: JsonObject, path: String, replacing: JsonObject?, onDismiss: () -> Unit, replaced: (String) -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    var step by remember { mutableStateOf(if (replacing == null) "consent" else "form") }
    var name by remember { mutableStateOf("") }
    var key by remember { mutableStateOf("") }
    var limit by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var done by remember { mutableStateOf<Pair<String, String>?>(null) }
    var duplicate by remember { mutableStateOf<Pair<String?, Boolean>?>(null) }
    fun send() {
        val typed = key.trim(); val label = name.trim(); val cap = limit.toIntOrNull()
        val before = PoolPage.keys(pool).map { it.text("id") }.toSet()
        sending = true
        scope.launch {
            try {
                if (replacing == null) {
                    val after = api.post("$path/keys", buildJsonObject { put("label", label); put("apiKey", typed); cap?.let { put("shareCap", it) } }) as? JsonObject
                    val added = after?.let(PoolPage::keys)?.firstOrNull { it.text("id") !in before }
                    key = ""; done = (added?.text("label") ?: label) to (added?.text("fingerprint") ?: AddPoolKeyText.fingerprint(typed)); step = "done"
                } else {
                    api.put("$path/keys/${replacing.text("id")}/secret", buildJsonObject { put("apiKey", typed) })
                    replaced(AddPoolKeyText.replaced(replacing, pool, l10n)); onDismiss()
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                val by = AddPoolKeyText.duplicateBy(e)
                when {
                    by == null -> failure = personalFailure(e)
                    replacing == null -> { duplicate = by; step = "duplicate" }
                    else -> failure = AddPoolKeyText.replaceDuplicate(by.first, by.second, pool, l10n)
                }
            } finally { sending = false }
        }
    }
    SheetFrame(replacing?.let { AddPoolKeyText.replaceTitle(it, l10n) } ?: AddPoolKeyText.title(l10n), onDismiss) {
        when (step) {
            "consent" -> {
                Text(buildAnnotatedString { append(l10n.t(Settings.poolAddKeyLeadNativePrefix)); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(pool.text("label")) }; append(".") })
                FactsCard(AddPoolKeyText.facts(pool, l10n), AddPoolKeyText.risk(l10n))
                Button(onClick = { step = "form" }, Modifier.fillMaxWidth()) { Text(l10n.t(Settings.poolContinue)) }
                Text(AddPoolKeyText.consentNext(l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            "form" -> {
                Text(replacing?.let { AddPoolKeyText.replaceLead(it, l10n) } ?: AddPoolKeyText.formLead(l10n))
                if (replacing == null) OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Settings.name)) }, singleLine = true)
                OutlinedTextField(key, { key = it; failure = null }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Settings.providersKeyHeader)) }, placeholder = { Text("sk-…") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
                Text(failure ?: buildAnnotatedString {
                    append(l10n.t(Settings.poolKeyFieldHintPrefix)); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(AddPoolKeyText.fingerprint(key)) }
                    append(l10n.t(Settings.poolKeyFieldHintSuffix))
                }.text, style = MaterialTheme.typography.labelMedium, color = if (failure != null) Ink.red else Ink.muted)
                if (replacing == null) {
                    OutlinedTextField(limit, { typed -> limit = typed.filter { it in '0'..'9' } }, Modifier.fillMaxWidth(), label = { Text(l10n.t(Settings.poolLimitLabel)) },
                        placeholder = { Text(l10n.t(Settings.poolNoLimit)) }, prefix = { Text("$") }, suffix = { Text(l10n.t(Settings.poolLimitSuffix)) }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    Text(AddPoolKeyText.limitHint(pool, l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                }
                val canSend = if (replacing == null) name.isNotBlank() && key.isNotBlank() else key.isNotBlank()
                Button(onClick = ::send, enabled = canSend && !sending, modifier = Modifier.fillMaxWidth()) {
                    Text(if (sending) "…" else l10n.t(if (replacing == null) Settings.poolAddKeyButton else Settings.poolReplaceKey))
                }
            }
            "done" -> done?.let { (label, fingerprint) ->
                Text("✓ " + AddPoolKeyText.doneTitle(label, pool, l10n), style = MaterialTheme.typography.titleMedium, color = Ink.green)
                Text(buildAnnotatedString { withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(fingerprint) }; append(AddPoolKeyText.doneDetail(l10n)) },
                    style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                PoolPage.people(pool).firstOrNull { it.bool("you") == true }?.let { me ->
                    Text(l10n.t(Settings.poolAddKeyDoneRow, mapOf("name" to me.text("name"), "fingerprint" to fingerprint)), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                }
                Button(onClick = onDismiss, Modifier.fillMaxWidth()) { Text(l10n.t(Common.done)) }
            }
            else -> duplicate?.let { (byName, you) ->
                Text(AddPoolKeyText.duplicateTitle(pool, l10n), style = MaterialTheme.typography.titleMedium, color = Ink.amber)
                Text(AddPoolKeyText.duplicateDetail(byName, you, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                Button(onClick = { key = ""; step = "form" }, Modifier.fillMaxWidth()) { Text(l10n.t(Settings.poolAddAnotherKey)) }
                TextButton(onClick = onDismiss, Modifier.fillMaxWidth()) { Text(l10n.t(Common.close)) }
            }
        }
    }
}

/** SharePoolSheet: one or more Orbit emails, what they get, and whether they may add keys of their own. */
@Composable
private fun SharePoolSheet(api: ManagementApi, pool: JsonObject, path: String, accounts: Int?, onDismiss: () -> Unit, addKeyFirst: () -> Unit, shared: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    var typed by remember { mutableStateOf("") }
    var canAdd by remember { mutableStateOf(pool.bool("membersCanAdd") == true) }
    var sending by remember { mutableStateOf(false) }
    val emails = SharePool.emails(typed)
    fun send() {
        sending = true
        scope.launch {
            val missed = mutableListOf<String>()
            for (email in emails) {
                try { api.post("$path/people", buildJsonObject { put("email", email) }) }
                catch (e: CancellationException) { throw e } catch (e: Exception) { missed += "$email (${personalFailure(e)})" }
            }
            var outcome = SharePool.outcome(pool, missed, l10n)
            if (!SharePool.noKey(pool) && canAdd != (pool.bool("membersCanAdd") == true)) {
                try { api.patch(path, buildJsonObject { put("membersCanAdd", canAdd) }) }
                catch (e: CancellationException) { throw e } catch (e: Exception) { outcome = personalFailure(e) }
            }
            sending = false
            shared(outcome)
        }
    }
    SheetFrame(SharePool.title(pool, l10n), onDismiss) {
        OutlinedTextField(typed, { typed = it }, Modifier.fillMaxWidth(), label = { Text(SharePool.emailsLabel(l10n)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false))
        if (SharePool.empty(pool, accounts)) {
            FactsCard(emptyList(), SharePool.risk(pool, accounts, l10n))
            Button(onClick = addKeyFirst, Modifier.fillMaxWidth()) { Text(l10n.t(Settings.poolAddApiKeyFirst)) }
            TextButton(onClick = ::send, enabled = emails.isNotEmpty() && !sending, modifier = Modifier.fillMaxWidth()) { Text(l10n.t(Settings.poolShareAnyway)) }
        } else {
            FactsCard(SharePool.facts(pool, accounts, l10n), null)
            Row(Modifier.fillMaxWidth().toggleable(canAdd, role = Role.Switch) { canAdd = it }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(WhoCanUseIt.ruleTitle(l10n), Modifier.weight(1f)); Switch(checked = canAdd, onCheckedChange = null)
            }
            Button(onClick = ::send, enabled = emails.isNotEmpty() && !sending, modifier = Modifier.fillMaxWidth()) { Text(if (sending) "…" else l10n.t(Settings.poolShareAction)) }
        }
    }
}
