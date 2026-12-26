package io.orbitd.android.management

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import io.orbitd.android.ui.LocalOrbitColors
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.cards.WorkspaceLandingText
import io.orbitd.android.core.cards.WorkspaceLandingWords
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.text
import io.orbitd.android.cards.LocalSettingsAnchor
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The workspace's landing setting (docs/mocks/protected-branch-landing, option A, owner 2026-11-23; one row since
 * docs/mocks/workspace-settings-redesign): Push as me (Default) and Pull request side by side, the chosen one's words under them, then
 * the permissions notice and the refusal notice. [workspace] is `GET /workspaces/:id`; a
 * choice is saved at once with `PATCH { landingMode }` and read back, as the web's section does.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun WorkspaceLandingSetting(api: ManagementApi, workspaceId: String, workspace: JsonObject, open: (OrbitRoute) -> Unit,
    changed: () -> Unit, onFailure: (Throwable) -> Unit) {
    val landing = workspace.obj("landing") ?: return
    val l10n = LocalOrbitL10n.current
    val words = remember(l10n.language) { WorkspaceLandingText(l10n) }
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    var mode by remember(workspaceId) { mutableStateOf(landing.text("mode")) }
    var saving by remember { mutableStateOf(false) }
    if (mode == null) {
        FormSection(words.SECTION) { Text(words.NOT_GITHUB, Modifier.padding(vertical = 12.dp).testTag("landing-setting:not-github"),
            style = MaterialTheme.typography.bodyMedium, color = Ink.muted) }
        return
    }
    val push = landing.obj("pushAsMe")
    val pushDisabled = (push?.get("available") as? kotlinx.serialization.json.JsonPrimitive)?.content == "false"
    val refusal = landing.obj("lastRefusal")?.takeIf { mode == "PUSH_AS_ME" }
    val pending = landing.obj("permissionsPending")
    fun choose(next: String) {
        if (saving || next == mode) return
        val before = mode
        mode = next; saving = true
        scope.launch {
            try { api.patch("workspaces/$workspaceId", buildJsonObject { put("landingMode", next) }); changed() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { mode = before; onFailure(e) }
            finally { saving = false }
        }
    }
    // A link to the Landing section (`recordId == "landing"`, the web's #landing) opens the page scrolled to it.
    val requester = remember { BringIntoViewRequester() }
    val anchored = LocalSettingsAnchor.current == "landing"
    LaunchedEffect(anchored) { if (anchored) { kotlinx.coroutines.delay(100); requester.bringIntoView() } }
    // A Column, not a Box: FormSection draws its header and its card one under the other.
    Column(Modifier.bringIntoViewRequester(requester)) { FormSection(words.SECTION) {
        // One row (board docs/mocks/workspace-settings-redesign): the lead as its title, the two modes side by side, the chosen one's
        // words under them.
        Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(words.LEAD.removeSuffix(".").removeSuffix("\u3002"))
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().testTag("landing-setting")) {
                SegmentedButton(mode == "PUSH_AS_ME", { choose("PUSH_AS_ME") }, SegmentedButtonDefaults.itemShape(0, 2),
                    Modifier.testTag("landing-setting:PUSH_AS_ME"), enabled = !saving && !pushDisabled, icon = {}) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(words.PUSH_AS_ME, maxLines = 1)
                        Text(words.DEFAULT, Modifier.testTag("landing-setting:PUSH_AS_ME:badge"), style = MaterialTheme.typography.labelSmall,
                            color = Ink.muted, maxLines = 1)
                    }
                }
                SegmentedButton(mode == "PULL_REQUEST", { choose("PULL_REQUEST") }, SegmentedButtonDefaults.itemShape(1, 2),
                    Modifier.testTag("landing-setting:PULL_REQUEST"), enabled = !saving, icon = {}) { Text(words.PULL_REQUEST, maxLines = 1) }
            }
            Text(if (mode == "PUSH_AS_ME") words.PUSH_AS_ME_BODY else words.PULL_REQUEST_BODY, style = MaterialTheme.typography.bodySmall,
                color = Ink.muted)
            if (landing.obj("pushAsMe")?.text("reason") == "GITHUB_NOT_CONNECTED") Row(verticalAlignment = Alignment.CenterVertically) {
                Text(words.NOT_CONNECTED, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                TextButton(onClick = { open(OrbitRoute(Destination.SETTINGS, "github")) }, modifier = Modifier.testTag("landing-setting:connect")) {
                    Text(words.CONNECT, fontWeight = FontWeight.SemiBold) }
            }
        }
        pending?.let {
            Notice("permissions-pending", words.permissionsText(it.text("account").orEmpty()), null, words.REVIEW, { it.text("reviewUrl")?.let(uri::openUri) })
        }
        refusal?.let {
            Notice("refused", words.refusalText(it.text("branch").orEmpty(), WorkspaceLandingWords.repoSlug(workspace.text("repoUrl")), it.text("message").orEmpty()),
                words.REFUSED, words.CONNECT_AGAIN, { open(OrbitRoute(Destination.SETTINGS, "github")) })
        }
    } }
}

/** The amber notice box of the board (web `landing-setting-notice`): warning wash and border, warning ink, a bold lead where there is one,
 * and the link inside the box. */
@Composable
private fun Notice(tag: String, text: String, lead: String?, action: String, onAction: () -> Unit) {
    val warning = LocalOrbitColors.current.needsYou
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).background(warning.copy(alpha = 0.1f), shape).border(1.dp, warning.copy(alpha = 0.4f), shape)
        .padding(horizontal = 12.dp, vertical = 8.dp).testTag("landing-setting:$tag")) {
        Text(buildAnnotatedString {
            if (lead != null) { withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(lead) }; append(' ') }
            append(text)
        }, style = MaterialTheme.typography.bodySmall, color = warning)
        TextButton(onClick = onAction, modifier = Modifier.testTag("landing-setting:$tag:action")) { Text(action, fontWeight = FontWeight.SemiBold, color = warning) }
    }
}
