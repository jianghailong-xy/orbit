package io.orbitd.android.management

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.KeyNoModels
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.ui.OrbitDropdownMenu

/**
 * An edit of one of the account's own keys from its page (PATCH providers/mine/:id), iOS's `ProviderKeyEdit` word for word: only what
 * the owner changed goes, so a rename never re-checks the endpoint or the key the server guards while a session runs on them, and a
 * blank key keeps the stored one (web's ProviderConnectPage does the same).
 */
internal object KeyEdit {
    private val en = OrbitL10n(UiLanguage.EN)

    fun edit(l10n: OrbitL10n = en) = l10n.t(Settings.providersEditKey)
    fun title(l10n: OrbitL10n = en) = l10n.t(Settings.providersEditKey)
    fun name(l10n: OrbitL10n = en) = l10n.t(Settings.name)
    fun apiKey(l10n: OrbitL10n = en) = l10n.t(Settings.providersApiKey)
    fun apiKeyPlaceholder(l10n: OrbitL10n = en) = l10n.t(Settings.providersKeepCurrentKeyPlaceholder)
    fun endpoint(l10n: OrbitL10n = en) = l10n.t(Settings.providersEndpoint)
    fun defaultModel(l10n: OrbitL10n = en) = l10n.t(Settings.providersDefaultModel)
    fun on(l10n: OrbitL10n = en) = l10n.t(Common.on)
    fun save(l10n: OrbitL10n = en) = l10n.t(Common.save)
    fun cancel(l10n: OrbitL10n = en) = l10n.t(Common.cancel)
    fun delete(l10n: OrbitL10n = en) = l10n.t(Settings.providersDeleteKey)
    fun deleteDetail(l10n: OrbitL10n = en) = l10n.t(Settings.providersDeleteSimpleDetail)

    val EDIT = edit()
    val TITLE = title()
    val NAME = name()
    val API_KEY = apiKey()
    val API_KEY_PLACEHOLDER = apiKeyPlaceholder()
    val ENDPOINT = endpoint()
    val DEFAULT_MODEL = defaultModel()
    val ON = on()
    val SAVE = save()
    val CANCEL = cancel()
    val DELETE = delete()
    val DELETE_DETAIL = deleteDetail()

    fun deleteTitle(label: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.providersDeleteSimpleTitle, mapOf("label" to label))

    /** What the edit sends, or null when nothing changed. Name and endpoint are trimmed; the key is sent only when one was typed. */
    fun changes(key: JsonObject, name: String, apiKey: String, endpoint: String, defaultModel: String?, enabled: Boolean): JsonObject? {
        val body = buildJsonObject {
            name.trim().let { if (it != key.str("label").orEmpty()) put("label", it) }
            endpoint.trim().let { if (it != key.str("baseUrl").orEmpty()) put("baseUrl", it) }
            apiKey.trim().let { if (it.isNotEmpty()) put("apiKey", it) }
            if (!defaultModel.isNullOrEmpty() && defaultModel != key.str("defaultModel")) put("defaultModel", defaultModel)
            if (enabled != (key.bool("enabled") ?: true)) put("enabled", enabled)
        }
        return body.takeIf { it.isNotEmpty() }
    }

    /** Whether the form may be saved: a name and an endpoint, and something changed. */
    fun canSave(key: JsonObject, name: String, apiKey: String, endpoint: String, defaultModel: String?, enabled: Boolean) =
        name.isNotBlank() && endpoint.isNotBlank() && changes(key, name, apiKey, endpoint, defaultModel, enabled) != null

    /** The models a key lists, (value, name) — the name its list gives it, else its id. */
    fun models(key: JsonObject): List<Pair<String, String>> = (key["models"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
        .mapNotNull { m -> m.str("value")?.takeIf(String::isNotEmpty)?.let { it to (m.str("label")?.takeIf(String::isNotEmpty) ?: it) } }
}

/** What a key's edit asks of the server (iOS `ProviderKeyEditActions`): [save] a change (PATCH providers/mine/:id; the server's refusal,
 * or null), [test] a new key before it is saved (POST providers/test), [testStored] the key the server holds (POST
 * providers/mine/:id/test, which changes nothing), and [fix], the hand-off to a New Session once the key is saved off. */
internal class KeyEditActions(
    val save: suspend (JsonObject) -> String?,
    val test: suspend (JsonObject) -> KeyTestAnswer,
    val testStored: suspend () -> KeyTestAnswer,
    val fix: (KeyFixHandoff) -> Unit,
)

/** What a connection test came to: passed or not, in the endpoint's words (the server takes every copy of the key out of a stored
 * key's), and the model it asked with, when there was one. */
internal data class KeyTestAnswer(val ok: Boolean, val message: String, val model: String? = null)

/** A connection test's answer as the server gave it; one that never came back is a failure in the client's words. */
internal suspend fun keyTest(ask: suspend () -> JsonElement): KeyTestAnswer = try {
    val answer = ask() as? JsonObject ?: throw IllegalStateException("Invalid test response")
    KeyTestAnswer(answer.bool("ok") == true, answer.str("message").orEmpty(), answer.str("model"))
} catch (e: CancellationException) { throw e } catch (e: Exception) { KeyTestAnswer(false, personalFailure(e)) }

/** The edit of one of the account's own keys: its name, a new key (blank keeps the stored one), its endpoint, its default model among
 * the ones it lists, and whether it is on. The server's refusal — an endpoint or key a running session still needs — stays on it.
 * A new key is tested before it is saved; a failed test is one panel — Fix with an agent, Save anyway — and a key that is off goes
 * back on through Test and enable (docs/mocks/provider-connect-fix-with-agent; iOS `ProviderKeyEditSheet`). A key with no models
 * says what saving it means (docs/mocks/provider-key-no-models ⑤). */
@Composable
internal fun KeyEditDialog(key: JsonObject, turnOffNote: String?, actions: KeyEditActions, onDismiss: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    var name by remember { mutableStateOf(key.str("label").orEmpty()) }
    var apiKey by remember { mutableStateOf("") }
    var endpoint by remember { mutableStateOf(key.str("baseUrl").orEmpty()) }
    val models = remember(key) { KeyEdit.models(key) }
    var defaultModel by remember { mutableStateOf(key.str("defaultModel") ?: models.firstOrNull()?.first) }
    var enabled by remember { mutableStateOf(key.bool("enabled") ?: true) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf(false) }
    // A connection test under way, and the one that failed, which the panel stands for until the form is changed.
    var testing by remember { mutableStateOf(false) }
    var testFailure by remember { mutableStateOf<KeyTestAnswer?>(null) }
    val scope = rememberCoroutineScope()
    val busy = saving || testing

    fun persist(body: JsonObject) {
        saving = true; failure = null
        scope.launch { failure = actions.save(body); saving = false; if (failure == null) onDismiss() }
    }
    // Save: a new key is tested first, on the model a session on it would get — the web's rule, as only a new key is worth a test.
    // Anything else, or a key with no model to ask, is saved as it stands.
    fun submit() {
        val body = KeyEdit.changes(key, name, apiKey, endpoint, defaultModel, enabled) ?: return
        val newKey = apiKey.trim()
        val probe = KeyFix.probeModel(key, picked = defaultModel)
        if (newKey.isEmpty() || probe.isEmpty()) return persist(body)
        failure = null; testFailure = null; testing = true
        scope.launch {
            val answer = actions.test(buildJsonObject {
                put("baseUrl", endpoint.trim()); put("apiKey", newKey); put("model", probe); key.str("runtime")?.let { put("runtime", it) }
            })
            testing = false
            if (answer.ok) persist(body) else testFailure = answer.copy(model = probe)
        }
    }
    // Save anyway: the form as it stands, as if no test had been asked.
    fun saveAnyway() = KeyEdit.changes(key, name, apiKey, endpoint, defaultModel, enabled)?.let(::persist) ?: onDismiss()
    // Fix with an agent (board ③): the form saved turned off — a new key in it too, or the agent would be fixing the old one — then a
    // New Session holding a message about it. The message names the key, never holds it. Nothing is sent.
    fun fixWithAgent(failed: KeyTestAnswer) {
        val label = name.trim()
        val facts = KeyFix.Facts(label, key.str("slug").orEmpty(), KeyFix.kind(key.str("presetSlug")), key.str("runtime").orEmpty(),
            endpoint, failed.model, failed.message, savedOff = true)
        val handoff = KeyFixHandoff(label, KeyFix.prompt(facts, secrets = listOf(apiKey)))
        saving = true; failure = null
        scope.launch {
            val reason = KeyEdit.changes(key, name, apiKey, endpoint, defaultModel, enabled = false)?.let { actions.save(it) }
            if (reason != null) { failure = reason; saving = false; return@launch }
            actions.fix(handoff)
            onDismiss()
        }
    }
    // Test and enable (board ⑤): the key the server holds is tested, and turned on only if that passes; a failure is the same panel
    // as a failed save's.
    fun testAndEnable() {
        failure = null; testFailure = null; testing = true
        scope.launch {
            val answer = actions.testStored()
            if (!answer.ok) { testing = false; testFailure = answer; return@launch }
            // The key on, and nothing else: what the form holds is Save's to send.
            val reason = KeyEdit.changes(key, key.str("label").orEmpty(), "", key.str("baseUrl").orEmpty(), null, enabled = true)
                ?.let { actions.save(it) }
            testing = false
            if (reason != null) failure = reason else onDismiss()
        }
    }

    AlertDialog(onDismissRequest = { if (!busy) onDismiss() }, title = { Text(KeyEdit.title(l10n)) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(name, { name = it; testFailure = null }, label = { Text(KeyEdit.name(l10n)) }, singleLine = true, enabled = !busy)
            OutlinedTextField(apiKey, { apiKey = it; testFailure = null }, Modifier.testTag("key-edit-api-key"), label = { Text(KeyEdit.apiKey(l10n)) },
                supportingText = { Text(KeyEdit.apiKeyPlaceholder(l10n)) },
                singleLine = true, enabled = !busy, visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
            OutlinedTextField(endpoint, { endpoint = it; testFailure = null }, label = { Text(KeyEdit.endpoint(l10n)) }, singleLine = true,
                enabled = !busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
            if (models.size > 1) Box {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(KeyEdit.defaultModel(l10n), Modifier.weight(1f))
                    TextButton(onClick = { picking = true }, enabled = !busy) {
                        Text("${models.firstOrNull { it.first == defaultModel }?.second ?: defaultModel.orEmpty()} ▾")
                    }
                }
                OrbitDropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                    models.forEach { (value, label) ->
                        DropdownMenuItem(text = { Text(label) }, onClick = { defaultModel = value; testFailure = null; picking = false })
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(KeyEdit.on(l10n), Modifier.weight(1f))
                Switch(checked = enabled, onCheckedChange = { enabled = it }, enabled = !busy)
            }
            // A key that is off goes back on only once the key it holds passes a test (board ⑤).
            if (key.bool("enabled") == false && !enabled) OutlinedButton(onClick = ::testAndEnable, enabled = !busy,
                modifier = Modifier.fillMaxWidth().testTag("key-test-and-enable")) { Text(l10n.t(Settings.providersTestAndEnable)) }
            turnOffNote?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
            // Saving is allowed; starting a session on it is not.
            if (KeyNoModels.applies(key)) Text("⚠ " + l10n.t(Settings.providersNoModelsWarning), Modifier.testTag("key-no-models-warning"),
                style = MaterialTheme.typography.bodySmall, color = Ink.amber)
            if (testing) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                Text(l10n.t(Settings.providersTestingConnection), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
            testFailure?.let { failed -> KeyTestFailedPanel(failed.message, enabled = !saving, l10n = l10n, fix = { fixWithAgent(failed) }, saveAnyway = ::saveAnyway) }
            failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        }
    }, confirmButton = {
        Button(enabled = !busy && KeyEdit.canSave(key, name, apiKey, endpoint, defaultModel, enabled), onClick = ::submit) {
            Text(if (saving) "${l10n.t(Settings.providersActionSaving)}…" else KeyEdit.save(l10n))
        }
    }, dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text(KeyEdit.cancel(l10n)) } })
}

/** A failed connection test (board ②⑥): what failed, then one way forward across the row — Fix with an agent — and Save anyway as a
 * link under it, with what the button does. The dialog's own Cancel and Save stay where they are. */
@Composable
private fun KeyTestFailedPanel(message: String, enabled: Boolean, l10n: OrbitL10n, fix: () -> Unit, saveAnyway: () -> Unit) {
    Column(Modifier.fillMaxWidth().testTag("key-test-failed"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(l10n.t(Settings.providersTestFailed), color = Ink.red, fontWeight = FontWeight.SemiBold)
        SelectionContainer { Text(message, style = MaterialTheme.typography.bodySmall) }
        Button(onClick = fix, enabled = enabled, modifier = Modifier.fillMaxWidth().testTag("key-fix-with-agent")) {
            Text(l10n.t(Settings.providersFixWithAgent), fontWeight = FontWeight.SemiBold)
        }
        TextButton(onClick = saveAnyway, enabled = enabled, modifier = Modifier.fillMaxWidth().testTag("key-save-anyway")) {
            Text(l10n.t(Settings.providersSaveAnyway))
        }
        Text(l10n.t(Settings.providersFixWithAgentHelp), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
    }
}
