package io.orbitd.android.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.Ink
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.TeamMachineAddKey
import io.orbitd.android.management.personalFailure
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.LocalAccountsStore
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Composable
internal fun TeamMachinePrivateNotice(
    api: ManagementApi,
    teamShared: Boolean,
    canEnsureOwnMachine: Boolean,
    visibility: WorkVisibility? = null,
    onEnsured: () -> Unit,
) {
    val accounts = LocalAccounts.current
    val store = LocalAccountsStore.current
    val team = accounts.team ?: return
    if (!teamShared || accounts.role < AccountRole.MEMBER) return
    LaunchedEffect(team.id) { if (accounts.visibilityDefault == null) store?.loadVisibilityDefault() }
    if ((visibility ?: accounts.visibilityDefault ?: WorkVisibility.ONLY_ME) != WorkVisibility.ONLY_ME) return
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    var busy by remember(api) { mutableStateOf(false) }
    var ensured by remember(api) { mutableStateOf(false) }
    var failure by remember(api) { mutableStateOf<String?>(null) }

    TeamMachineNotice(l10n.t(Sessions.teamMachinePrivateTitle), l10n.t(Sessions.teamMachinePrivateNotice), "team-machine-private") {
        if (canEnsureOwnMachine && !ensured) TextButton(enabled = !busy, onClick = {
            scope.launch {
                busy = true
                failure = null
                try {
                    api.post("managed-runner/ensure", buildJsonObject { put("idempotencyKey", UUID.randomUUID().toString()) })
                    ensured = true
                    onEnsured()
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (e: Exception) {
                    failure = personalFailure(e)
                } finally {
                    busy = false
                }
            }
        }) { Text(l10n.t(Settings.teamMachineSetUp)) }
        failure?.let { Text(it, color = Ink.red) }
    }
}

private val noTeamKeyParts = OrbitL10n(UiLanguage.EN).t(Sessions.noTeamKey, mapOf("team" to "\u0000", "engine" to "\u0000")).split('\u0000')

@Composable
internal fun TeamMachineKeyHold(server: String, error: String?) {
    val accounts = LocalAccounts.current
    val l10n = LocalOrbitL10n.current
    val (before, between, after) = noTeamKeyParts
    val (team, engine) = if (error != null && error.startsWith(before) && error.endsWith(after)) {
        val names = error.removePrefix(before).removeSuffix(after)
        names.substringBeforeLast(between, "") to names.substringAfterLast(between, "")
    } else "" to ""
    val reason = if (team.isEmpty() || engine.isEmpty()) l10n.t(Sessions.noTeamKeyFallback)
        else l10n.t(Sessions.noTeamKey, mapOf("team" to team, "engine" to engine))
    val body = if (accounts.manages) reason else "$reason ${l10n.t(Sessions.noTeamKeyAdminHelp)}"
    TeamMachineNotice(l10n.t(Sessions.noTeamKeyTitle), body, "team-machine-key-hold") {
        TeamMachineAddKey(server)
    }
}

@Composable
private fun TeamMachineNotice(title: String, body: String, tag: String, actions: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)
        .clip(MaterialTheme.shapes.medium).background(Ink.amber.copy(alpha = .12f)).padding(10.dp).testTag(tag)) {
        Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
        Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        actions()
    }
}
