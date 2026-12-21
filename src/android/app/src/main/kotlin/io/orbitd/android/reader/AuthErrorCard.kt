package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.core.cards.AntigravityRepair
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.RunnerSignInCard
import io.orbitd.android.management.rememberResumed
import io.orbitd.android.text.openInBrowser
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.launch

/**
 * Web `AuthErrorCard` / iOS `AuthErrorCardView`: the transcript's remedy card for an open sign-in or credential failure.
 * Hosts `RunnerSignInCard` while signed out, transitions to a neutral green-check ready state once authentication completes
 * (or the session switches onto a runnable credential), and quotes the failed message — including pre-inbox refused turns via
 * `GET /sessions/:id/retry-message` — or offers `Continue` when an internal wake turn carried no user words.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AuthErrorCard(message: String, eventTsMs: Long?, console: SessionConsole) {
    val composer by console.composer.state.collectAsState()
    val resumeConfig = composer.draft.resumeConfig
    val activeProvider = console.activeProvider(resumeConfig)
    if (activeProvider == "antigravity" || (console.executesAntigravity && AntigravityRepair.of(message) == AntigravityRepair.NEEDS_KEY)) {
        AntigravityRepairCard(AntigravityRepair.NEEDS_KEY, console)
        return
    }

    var signedInHere by remember(message, eventTsMs) { mutableStateOf(false) }
    val resumed = rememberResumed()
    LaunchedEffect(console.runnerId, console.retryWordsAreTheReaders) {
        console.reloadAuthContext()
        console.loadRetryText()
    }
    LaunchedEffect(resumed) {
        if (resumed) {
            console.reloadAuthContext()
            console.loadRetryText()
        }
    }

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val continues = console.retryText.isEmpty() && console.retryContinues
    val retryText = if (continues) "" else console.retryText
    val isLocalLogin = activeProvider in ProviderEngines.LOGIN_ENGINES || activeProvider == ProviderEngines.OPENCODE
    val failedWasLocalLogin = console.provider in ProviderEngines.LOGIN_ENGINES || console.provider == ProviderEngines.OPENCODE
    val ready = (isLocalLogin || failedWasLocalLogin) &&
        console.isSignInFailureResolved(eventTsMs, message, signedInHere, resumeConfig)

    val warn = LocalOrbitColors.current.needsYou
    val green = Color(0xFF16A34A)
    val shape = RoundedCornerShape(10.dp)
    val bg = if (ready) MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = .08f) else warn.copy(alpha = .08f)
    val borderMod = if (ready) Modifier.border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = .28f), shape) else Modifier
    val runnerName = console.runnerName
    val failureAtMs = console.authFailureAtMs(eventTsMs)

    Column(
        Modifier.fillMaxWidth().background(bg, shape).then(borderMod).padding(10.dp).testTag("auth-error-card"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (ready) {
            val signedInTitle = if (activeProvider in ProviderEngines.LOGIN_ENGINES || activeProvider == ProviderEngines.OPENCODE) {
                val cli = if (activeProvider == ProviderEngines.OPENCODE) "OpenCode" else RunnerPage.engineName(activeProvider)
                EngineAuth.signedInTitle(cli, console.authReadyAccountLabel(activeProvider, resumeConfig), runnerName)
            } else {
                val label = composer.catalog?.providerName(console.engine, activeProvider) ?: activeProvider
                "Ready to run on $label"
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("✓", color = green, modifier = Modifier.clearAndSetSemantics { }, fontWeight = FontWeight.Bold)
                Text(signedInTitle, fontWeight = FontWeight.SemiBold)
            }
            Text(
                EngineAuth.signedInBody(continues),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val runner = console.runner
            if (activeProvider in ProviderEngines.LOGIN_ENGINES && runner != null) {
                RunnerSignInCard(
                    console.management,
                    runner,
                    activeProvider,
                    account = console.authRepairAccount(activeProvider, resumeConfig),
                    sinceMs = failureAtMs,
                    hidden = true,
                    onSignedIn = { signedInHere = true },
                )
            }
        } else {
            val title = when {
                activeProvider in ProviderEngines.LOGIN_ENGINES ->
                    if (!runnerName.isNullOrEmpty()) "Sign-in expired on “$runnerName”" else "Sign-in expired"
                activeProvider == ProviderEngines.OPENCODE -> "Sign-in expired"
                activeProvider == ProviderEngines.PI ->
                    if (!runnerName.isNullOrEmpty()) "Pi has no API key on “$runnerName”" else "Pi has no API key"
                else -> "Provider authentication failed"
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("⚠", color = warn, modifier = Modifier.clearAndSetSemantics { })
                Text(title, color = warn, fontWeight = FontWeight.SemiBold)
            }
            SelectionContainer {
                Text(message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            when {
                activeProvider in ProviderEngines.LOGIN_ENGINES -> {
                    val runner = console.runner
                    if (runner != null) {
                        RunnerSignInCard(
                            console.management,
                            runner,
                            activeProvider,
                            account = console.authRepairAccount(activeProvider, resumeConfig),
                            sinceMs = failureAtMs,
                            onSignedIn = { signedInHere = true },
                        )
                    } else {
                        val cli = RunnerPage.engineName(activeProvider)
                        Text(
                            "Sign in to $cli on the runner this session belongs to.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                activeProvider == ProviderEngines.OPENCODE -> {
                    Text(
                        "Run opencode auth login on that machine and choose the provider there — OpenCode's sign-in is provider-specific, so it can't be driven from here.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                activeProvider == ProviderEngines.PI -> {
                    Text(
                        "Pi's own configuration there has no key. Pick one of your API keys in this session's Provider menu, or add one to ~/.pi/agent on that machine, then send your message again.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(onClick = { scope.launch { runCatching { openInBrowser(context, console.providerKeyUrl()) } } }) {
                        Text("Use an API key")
                    }
                }
                else -> {
                    val keyLabel = console.sessionKeyName?.replaceFirstChar(Char::uppercase) ?: "The API key"
                    Text(
                        "$keyLabel was rejected. Update it on the Machines & models page, then send your message again.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Button(onClick = { scope.launch { runCatching { openInBrowser(context, console.providerKeyUrl()) } } }) {
                        Text("Update the API key")
                    }
                }
            }
        }

        if (retryText.isNotEmpty() || continues) {
            if (retryText.isNotEmpty()) {
                Text(
                    retryText,
                    Modifier.fillMaxWidth()
                        .background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = .12f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Default),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val enabled = !console.retryInFlight && !composer.busy && !composer.waiting && composer.draft.pending == null
            val label = if (continues) "Continue" else "Retry — re-send my last message"
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (ready) {
                    Button(enabled = enabled, onClick = console::retryLastMessage) { Text(label) }
                } else {
                    OutlinedButton(enabled = enabled, onClick = console::retryLastMessage) { Text(label) }
                }
                if (continues) {
                    Text(
                        "Sends “${AutoRetryLogic.continueMessage}”",
                        Modifier.align(Alignment.CenterVertically),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        console.retryError?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}
