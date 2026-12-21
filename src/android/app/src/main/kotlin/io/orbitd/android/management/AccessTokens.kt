package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.OrbitDropdownMenu
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Settings → Access tokens: the personal access tokens this account has issued, filed by whether they still work — backed by
 * shared `Settings` catalog keys matching OrbitKit `AccessTokensList` and web `AccessTokensPage`. The app lists and revokes;
 * a token is issued on the web only (docs/personal-access-token-design.md §9), so the one thing only the apps say is where to
 * go for a new one. GET /access-tokens answers every column but the hash, so never the token itself.
 */
internal object AccessTokens {
    private val en = OrbitL10n(UiLanguage.EN)

    enum class Tab(private val labelKey: String, private val emptyKey: String) {
        ACTIVE(Settings.accessTokensTabActive, Settings.accessTokensEmptyActive),
        ENDED(Settings.accessTokensTabEnded, Settings.accessTokensEmptyEnded);

        val label: String get() = en.t(labelKey)
        val empty: String get() = en.t(emptyKey)
        fun label(l10n: OrbitL10n): String = l10n.t(labelKey)
        fun empty(l10n: OrbitL10n): String = l10n.t(emptyKey)
    }

    val TITLE: String get() = en.t(Settings.pageAccessTokens)
    val SUBTITLE: String get() = en.t(Settings.subtitleAccessTokens)
    /** Where the web page has its New token button: the apps never issue one (§9). */
    val ISSUED_ON_THE_WEB: String get() = en.t(Settings.accessTokensIssuedOnWeb)
    val COULD_NOT_LOAD: String get() = en.t(Settings.accessTokensCouldNotLoad)
    // Revoking asks first: anything using the token stops working at once.
    val REVOKE: String get() = en.t(Settings.accessTokensRevoke)
    val REVOKE_DETAIL: String get() = en.t(Settings.accessTokensRevokeDetail)
    val REVOKED: String get() = en.t(Settings.accessTokensRevoked)
    val COULD_NOT_REVOKE: String get() = en.t(Settings.accessTokensRevokeFailed)
    /** The mark a token that never expires carries in the list (§9, §11.1). */
    val NEVER_EXPIRES: String get() = en.t(Settings.accessTokensNeverExpires)
    val NEVER_USED: String get() = en.t(Settings.accessTokensNeverUsed)
    val ADDRESS_UNKNOWN: String get() = en.t(Settings.accessTokensAddressUnknown)

    fun revokeTitle(token: JsonObject, l10n: OrbitL10n = en) =
        l10n.t(Settings.accessTokensRevokeTitle, mapOf("name" to token.text("name")))

    /** "Couldn't revoke the token: the connection dropped". */
    fun notRevoked(reason: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.accessTokensRevokeFailedReason, mapOf("reason" to reason))

    /** ACTIVE works; EXPIRED, REVOKED — and a state this build does not know — no longer do. */
    fun isActive(token: JsonObject) = token.text("state") == "ACTIVE"
    /** The tokens in one tab, newest first as the server answered them. */
    fun tokens(all: List<JsonObject>, tab: Tab) = all.filter { isActive(it) == (tab == Tab.ACTIVE) }
    /** Only a token that still works has anything left to revoke. */
    fun canRevoke(token: JsonObject) = isActive(token)
    /** "orbit_pat_…k3Fq" — enough of the token to tell it from the others. Orbit never has more. */
    fun hint(token: JsonObject) = "orbit_pat_…${token.text("tokenHint")}"

    // What it can reach: the server's PAT_SCOPES (§4), in the order the web lists them (SCOPE_GROUPS).
    private class ScopeGroup(val resourceKey: String, val read: String, val write: String?)
    private val scopeGroups = listOf(
        ScopeGroup(Settings.accessTokensResourceTasks, "tasks:read", "tasks:write"),
        ScopeGroup(Settings.accessTokensResourceProjects, "projects:read", "projects:write"),
        ScopeGroup(Settings.accessTokensResourceSessions, "sessions:read", "sessions:write"),
        ScopeGroup(Settings.accessTokensResourceWorkspaces, "workspaces:read", "workspaces:write"),
        ScopeGroup(Settings.accessTokensResourceRunners, "runners:read", null),
        ScopeGroup(Settings.accessTokensResourceWiki, "wiki:read", "wiki:write"),
        ScopeGroup(Settings.accessTokensResourceEvents, "events:read", null),
    )
    /** The read-only preset, and every scope there is: the server's twelve PAT_SCOPES. */
    val readScopes = scopeGroups.map { it.read }
    val allScopes = scopeGroups.flatMap { listOfNotNull(it.read, it.write) }

    /** A token's scopes in a few words: a preset's name, or what it can do resource by resource — "Read-only · everything",
     * "Tasks: read & write · Sessions: read". Scopes newer than this build are still what the token holds: named, not dropped. */
    fun scopeSummary(scopes: List<String>, l10n: OrbitL10n = en): String {
        if (sameSet(scopes, allScopes)) return l10n.t(Settings.accessTokensScopeAll)
        if (sameSet(scopes, readScopes)) return l10n.t(Settings.accessTokensScopeReadAll)
        val parts = scopeGroups.mapNotNull { group ->
            val read = group.read in scopes
            val write = group.write?.let { it in scopes } ?: false
            val resource = l10n.t(group.resourceKey)
            when {
                read && write -> l10n.t(Settings.accessTokensScopeReadWrite, mapOf("resource" to resource))
                read -> l10n.t(Settings.accessTokensScopeRead, mapOf("resource" to resource))
                write -> l10n.t(Settings.accessTokensScopeWrite, mapOf("resource" to resource))
                else -> null
            }
        }
        return if (parts.isEmpty()) scopes.joinToString(", ") else parts.joinToString(" · ")
    }

    /** Which workspaces it reaches: all of them, or those it is confined to — a workspace deleted since is counted, since its
     * name is gone. */
    fun workspacesLine(token: JsonObject, l10n: OrbitL10n = en): String {
        val ids = token.strings("workspaceIds")
        if (ids.isEmpty()) return l10n.t(Settings.accessTokensAllWorkspaces)
        val named = token.list("workspaces")
        val gone = ids.size - named.size
        val names = named.map { it.text("name") } + if (gone > 0) {
            listOf(l10n.t(Settings.accessTokensDeletedWorkspaces, mapOf("count" to gone)))
        } else emptyList()
        return names.joinToString(", ")
    }

    /** What it can do, and where when it is confined: "Read-only · everything", "Tasks: read & write · in orbit, docs". */
    fun accessLine(token: JsonObject, l10n: OrbitL10n = en): String {
        val summary = scopeSummary(token.strings("scopes"), l10n)
        return if (token.strings("workspaceIds").isEmpty()) summary
        else l10n.t(Settings.accessTokensScopeIn, mapOf("summary" to summary, "workspaces" to workspacesLine(token, l10n)))
    }

    /** A working token with no expiry: the list marks it, since a leak of it lasts until revoked. */
    fun isNeverExpiring(token: JsonObject) = isActive(token) && token.str("expiresAt") == null

    /** Where it stands on its clock: "Expires Jan 4, 2027 · in 90 days" while it works, "Never expires" for one that never
     * will, and why one that stopped did ("Revoked Oct 6, 2026"). */
    fun expiryLine(token: JsonObject, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String {
        if (!isActive(token)) return endedLine(token, zone, l10n)
        val expiresAt = token.str("expiresAt") ?: return l10n.t(Settings.accessTokensNeverExpires)
        val day = fullDate(expiresAt, zone, l10n) ?: expiresAt
        return untilLine(expiresAt, nowMs, l10n)?.let {
            l10n.t(Settings.accessTokensExpiresDateUntil, mapOf("date" to day, "until" to it))
        } ?: l10n.t(Settings.accessTokensExpiresDate, mapOf("date" to day))
    }

    /** Why a token that no longer works stopped, in the list's words. */
    fun endedLine(token: JsonObject, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String {
        if (token.text("state") == "EXPIRED") {
            val day = (token.str("expiresAt") ?: token.str("revokedAt"))?.let { fullDate(it, zone, l10n) }
                ?: return l10n.t(Settings.accessTokensExpired)
            return l10n.t(Settings.accessTokensExpiredAt, mapOf("date" to day))
        }
        val day = token.str("revokedAt")?.let { fullDate(it, zone, l10n) }
        return when (token.str("revokedReason")) {
            "ADMIN" -> day?.let { l10n.t(Settings.accessTokensRevokedAdminAt, mapOf("date" to it)) }
                ?: l10n.t(Settings.accessTokensRevokedAdmin)
            "PASSWORD_CHANGED" -> day?.let { l10n.t(Settings.accessTokensRevokedPwdAt, mapOf("date" to it)) }
                ?: l10n.t(Settings.accessTokensRevokedPwd)
            else -> day?.let { l10n.t(Settings.accessTokensRevokedAt, mapOf("date" to it)) }
                ?: l10n.t(Settings.accessTokensRevokedLabel)
        }
    }

    /** How far off an expiry still ahead is: "in 89 days", "in 5 hours", "in less than an hour" (halves away from zero, as
     * Swift rounds). */
    fun untilLine(iso: String, nowMs: Long, l10n: OrbitL10n = en): String? {
        val at = isoMs(iso) ?: return null
        val hours = Math.round((at - nowMs) / 3_600_000.0)
        if (hours < 1) return l10n.t(Settings.accessTokensInLessThanHour)
        if (hours < 24) return l10n.t(Settings.accessTokensInHours, mapOf("count" to hours))
        val days = Math.round(hours / 24.0)
        return l10n.t(Settings.accessTokensInDays, mapOf("count" to days))
    }

    /** "Last used 3h 20m ago · 203.0.113.7", or "Never used" — the place a lost device's token gives itself away. */
    fun lastUsedLine(token: JsonObject, nowMs: Long, l10n: OrbitL10n = en): String {
        val lastUsedAt = token.str("lastUsedAt") ?: return l10n.t(Settings.accessTokensNeverUsed)
        val whenText = ShareCopy.ago(lastUsedAt, nowMs) ?: l10n.t(Common.unknown)
        val ip = token.str("lastUsedIp") ?: l10n.t(Settings.accessTokensAddressUnknown)
        return l10n.t(Settings.accessTokensLastUsedLine, mapOf("when" to whenText, "ip" to ip))
    }

    /** "Oct 6, 2026" in English, locale-formatted in other UI languages. */
    fun fullDate(iso: String, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? =
        isoMs(iso)?.let { ms ->
            if (l10n.language == UiLanguage.EN) {
                DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US).withZone(zone).format(Instant.ofEpochMilli(ms))
            } else {
                l10n.formatDate(Date(ms), TimeZone.getTimeZone(zone))
            }
        }

    private fun sameSet(scopes: List<String>, of: List<String>) = scopes.size == of.size && of.all { it in scopes }
}

/** GET /access-tokens: every token the account has issued, newest first. A malformed answer is no list — never "No active tokens". */
internal fun accessTokenList(value: JsonElement): List<JsonObject> {
    val read = value as? JsonObject ?: throw IllegalStateException("Invalid access-token response")
    val tokens = read["tokens"] as? JsonArray ?: throw IllegalStateException("Missing access-token list")
    return tokens.map { token -> (token as? JsonObject)?.takeIf { it.text("id").isNotBlank() } ?: throw IllegalStateException("Invalid access token") }
}

/** AccessTokensSettingsPage: every personal access token this account has issued, by whether it still works — the web page's tabs,
 * lines and words. A working token is revoked from its ⋯ menu (iOS's swipe), which asks first; anything using it stops working at
 * once. A new token is issued on the web only, which the page says. */
@Composable
fun AccessTokensSettings(api: ManagementApi, revision: Long) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val notice = remember { Notice() }
    val now = rememberNow(60_000)
    var tokens by remember(api) { mutableStateOf<List<JsonObject>?>(null) }
    var failure by remember(api) { mutableStateOf<String?>(null) }
    var tab by rememberSaveable { mutableStateOf(AccessTokens.Tab.ACTIVE) }
    var asking by remember { mutableStateOf<JsonObject?>(null) }
    var revoking by remember { mutableStateOf<String?>(null) }
    suspend fun load() {
        try { tokens = accessTokenList(api.get("access-tokens")); failure = null }
        catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) }
    }
    // Revoked or not, the list is read again, so it shows what the server has.
    fun revoke(token: JsonObject) {
        revoking = token.text("id")
        scope.launch {
            val reason = try { api.delete("access-tokens/${token.text("id")}"); null }
                catch (e: CancellationException) { throw e } catch (e: Exception) { personalFailure(e) }
            load()
            revoking = null
            notice.show(reason?.let { AccessTokens.notRevoked(it, l10n) } ?: l10n.t(Settings.accessTokensRevoked))
        }
    }
    LaunchedEffect(api, revision, rememberResumed()) { load() }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val all = tokens.orEmpty()
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                AccessTokens.Tab.entries.forEachIndexed { index, each ->
                    SegmentedButton(selected = tab == each, onClick = { tab = each }, shape = SegmentedButtonDefaults.itemShape(index, AccessTokens.Tab.entries.size)) {
                        Text("${each.label(l10n)} ${AccessTokens.tokens(all, each).size}")
                    }
                }
            }
            Text("${l10n.t(Settings.subtitleAccessTokens)} ${l10n.t(Settings.accessTokensIssuedOnWeb)}", style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            when {
                tokens == null && failure != null -> {
                    Text("${l10n.t(Settings.accessTokensCouldNotLoad)} $failure", color = Ink.muted)
                    TextButton(onClick = { scope.launch { load() } }) { Text(l10n.t(Common.retry)) }
                }
                tokens == null -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
                else -> {
                    failure?.let { Text("${l10n.t(Settings.accessTokensCouldNotLoad)} $it", color = Ink.red, style = MaterialTheme.typography.labelMedium) }
                    val shown = AccessTokens.tokens(all, tab)
                    if (shown.isEmpty()) Text(tab.empty(l10n), color = Ink.muted)
                    shown.forEach { token ->
                        HorizontalDivider()
                        AccessTokenRow(token, now, busy = revoking == token.text("id"),
                            revoke = if (AccessTokens.canRevoke(token)) { { asking = token } } else null)
                    }
                }
            }
        }
        notice.Host(Modifier.align(Alignment.BottomCenter))
    }
    // On a phone a confirmation is a dialog with Cancel beside its press, as every other one (A13-15).
    asking?.let { token ->
        AlertDialog(onDismissRequest = { asking = null },
            title = { Text(AccessTokens.revokeTitle(token, l10n)) },
            text = { Text(l10n.t(Settings.accessTokensRevokeDetail)) },
            confirmButton = { TextButton(onClick = { asking = null; revoke(token) }) { Text(l10n.t(Settings.accessTokensRevoke), color = Ink.red) } },
            dismissButton = { TextButton(onClick = { asking = null }) { Text(l10n.t(Common.cancel)) } })
    }
}

/** One token as the list shows it (AccessTokenRow): its name and the end of the token, what it can reach, when it stops working —
 * one that never does is marked — and when and from where it was last used. Never the token itself: Orbit does not keep it. */
@Composable
private fun AccessTokenRow(token: JsonObject, now: Long, busy: Boolean, revoke: (() -> Unit)?) {
    val l10n = LocalOrbitL10n.current
    var menu by remember { mutableStateOf(false) }
    val name = token.text("name")
    Row(Modifier.fillMaxWidth().alpha(if (busy) .5f else 1f), verticalAlignment = Alignment.Top) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) { }, verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(name, Modifier.weight(1f), maxLines = 2)
                Spacer(Modifier.width(8.dp))
                Text(AccessTokens.hint(token), style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = Ink.muted, maxLines = 1)
            }
            Text(AccessTokens.accessLine(token, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            if (AccessTokens.isNeverExpiring(token)) Text(l10n.t(Settings.accessTokensNeverExpires),
                Modifier.background(Ink.amber.copy(alpha = .14f), RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 1.dp),
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = Ink.amber)
            else Text(AccessTokens.expiryLine(token, now, l10n = l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            Text(AccessTokens.lastUsedLine(token, now, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
        if (revoke != null) Box {
            TextButton(onClick = { menu = true }, enabled = !busy) {
                Text("⋯", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Settings.moreForItem, mapOf("title" to name)) })
            }
            OrbitDropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(l10n.t(Settings.accessTokensRevoke), color = Ink.red) }, onClick = { menu = false; revoke() })
            }
        }
    }
}
