package io.orbitd.android.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.RunnerSignInCard
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.text.openInBrowser
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject

/**
 * The card under a first message held because its author has no model (docs/mocks/orbit-models/01-first-message; web
 * `OrbitModelCard`). Start free accepts the free credit and sends the message in one press; one that fails is said here, with the
 * message still held. Connect your own turns the card into the ways to do that.
 */
@Composable
internal fun OrbitModelCard(offer: OrbitStart, starting: Boolean, refused: String?, api: ManagementApi, runner: JsonObject?, server: String,
    start: () -> Unit, signedIn: (engine: String) -> Unit, connecting: (Boolean) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var connect by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(14.dp)
    Column(Modifier.fillMaxWidth().border(1.5.dp, MaterialTheme.colorScheme.onSurface, shape).background(MaterialTheme.colorScheme.surface, shape)
        .padding(horizontal = 16.dp, vertical = 14.dp).testTag("orbit-model-card"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(l10n.t(if (connect) Sessions.freeTrialConnectTitle else Sessions.freeTrialCardTitle), style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold)
        if (connect) {
            ConnectModelOptions(api, runner, server, signedIn)
            OutlinedButton(onClick = { connect = false; connecting(false) }, Modifier.testTag("orbit-model-back")) { Text(l10n.t(Sessions.orbitOfferBack)) }
            return@Column
        }
        val (before, after) = l10n.t(Sessions.orbitOfferTry, mapOf("model" to "\u0000", "amount" to OrbitModels.FREE_USE)).split("\u0000")
        Text(buildAnnotatedString { append(before); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(offer.label) }; append(after) },
            style = MaterialTheme.typography.bodyMedium)
        Text(l10n.t(Sessions.orbitOfferFine), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        refused?.let {
            Text(l10n.t(Sessions.orbitOfferFailed, mapOf("error" to it)), Modifier.testTag("orbit-model-refused").semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = start, Modifier.testTag("orbit-model-start"), enabled = !starting) {
                if (starting) { CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp); Spacer(Modifier.width(8.dp)) }
                Text(l10n.t(Sessions.orbitOfferStart))
            }
            OutlinedButton(onClick = { connect = true; connecting(true) }, Modifier.testTag("orbit-model-connect"), enabled = !starting) {
                Text(l10n.t(Sessions.freeTrialConnect))
            }
        }
    }
}

/** The ways to a model of one's own (web `ConnectStep`): a sign-in of each CLI the machine has, in place, and an API key, which is added
 * on the web by whoever manages the account. */
@Composable
internal fun ConnectModelOptions(api: ManagementApi, runner: JsonObject?, server: String, signedIn: (engine: String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    var signingIn by remember { mutableStateOf<String?>(null) }
    val engine = signingIn
    if (engine != null && runner != null) {
        RunnerSignInCard(api, runner, engine, autoStart = true, onClose = { signingIn = null }, onSignedIn = { signedIn(engine) })
        return
    }
    @Composable fun row(title: String, meta: String, tag: String, press: () -> Unit) {
        val shape = RoundedCornerShape(10.dp)
        Row(Modifier.fillMaxWidth().clip(shape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .clickable(role = Role.Button, onClick = press).heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 9.dp).testTag(tag),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        runner?.let(MachineSetup::installedLogins).orEmpty().forEach { login ->
            row(l10n.t(Sessions.freeTrialSignIn, mapOf("engine" to RunnerPage.engineName(login))), l10n.t(Sessions.freeTrialSignInMeta),
                "connect-model:$login") { signingIn = login }
        }
        if (LocalAccounts.current.manages) row(l10n.t(Sessions.freeTrialAddKey), l10n.t(Sessions.freeTrialAddKeyMeta), "connect-model:key") {
            runCatching { openInBrowser(context, server.trimEnd('/') + "/settings/providers/new") }
        }
    }
}

/**
 * Why Orbit's own models stopped the agent (web `OrbitModelsStopCard`). The app offers no way to pay, so the one way on is a model of
 * the person's own — while the conversation still stands where it stopped ([live]).
 */
@Composable
internal fun OrbitModelsStopCard(code: String, live: Boolean, api: ManagementApi?, runner: JsonObject?, server: String) {
    val l10n = LocalOrbitL10n.current
    val (title, body) = OrbitModels.stopWords(code, l10n)
    val tint = if (live) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.onSurfaceVariant
    var connect by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().background(tint.copy(alpha = .08f), RoundedCornerShape(10.dp)).padding(10.dp).testTag("orbit-models-stop:$code"),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(16.dp), tint = tint)
            Text(title, fontWeight = FontWeight.SemiBold, color = tint)
        }
        Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (live && api != null) OutlinedButton(onClick = { connect = true }, Modifier.testTag("orbit-models-stop-connect")) {
            Text(l10n.t(Sessions.freeTrialConnect))
        }
    }
    if (connect && api != null) AlertDialog(onDismissRequest = { connect = false },
        title = { Text(l10n.t(Sessions.freeTrialConnectTitle)) },
        text = { ConnectModelOptions(api, runner, server) { connect = false } },
        confirmButton = { TextButton(onClick = { connect = false }) { Text(l10n.t(Common.close)) } })
}
