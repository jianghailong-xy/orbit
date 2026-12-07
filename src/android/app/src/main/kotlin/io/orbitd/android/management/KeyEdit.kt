package io.orbitd.android.management

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.ui.OrbitDropdownMenu

/**
 * An edit of one of the account's own keys from its page (PATCH providers/mine/:id), iOS's `ProviderKeyEdit` word for word: only what
 * the owner changed goes, so a rename never re-checks the endpoint or the key the server guards while a session runs on them, and a
 * blank key keeps the stored one (web's ProviderConnectPage does the same).
 */
internal object KeyEdit {
    const val EDIT = "Edit key"
    const val TITLE = "Edit key"
    const val NAME = "Name"
    const val API_KEY = "API key"
    const val API_KEY_PLACEHOLDER = "Leave blank to keep the current key"
    const val ENDPOINT = "Endpoint"
    const val DEFAULT_MODEL = "Default model"
    const val ON = "On"
    const val SAVE = "Save"
    const val CANCEL = "Cancel"
    const val DELETE = "Delete key"
    const val DELETE_DETAIL = "Sessions can no longer use it. This can't be undone."

    fun deleteTitle(label: String) = "Delete “$label”?"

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

/** The edit of one of the account's own keys: its name, a new key (blank keeps the stored one), its endpoint, its default model among
 * the ones it lists, and whether it is on. The server's refusal — an endpoint or key a running session still needs — stays on it. */
@Composable
internal fun KeyEditDialog(key: JsonObject, turnOffNote: String?, save: suspend (JsonObject) -> String?, onDismiss: () -> Unit) {
    var name by remember { mutableStateOf(key.str("label").orEmpty()) }
    var apiKey by remember { mutableStateOf("") }
    var endpoint by remember { mutableStateOf(key.str("baseUrl").orEmpty()) }
    val models = remember(key) { KeyEdit.models(key) }
    var defaultModel by remember { mutableStateOf(key.str("defaultModel") ?: models.firstOrNull()?.first) }
    var enabled by remember { mutableStateOf(key.bool("enabled") ?: true) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    AlertDialog(onDismissRequest = { if (!saving) onDismiss() }, title = { Text(KeyEdit.TITLE) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(name, { name = it }, label = { Text(KeyEdit.NAME) }, singleLine = true, enabled = !saving)
            OutlinedTextField(apiKey, { apiKey = it }, label = { Text(KeyEdit.API_KEY) }, supportingText = { Text(KeyEdit.API_KEY_PLACEHOLDER) },
                singleLine = true, enabled = !saving, visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
            OutlinedTextField(endpoint, { endpoint = it }, label = { Text(KeyEdit.ENDPOINT) }, singleLine = true, enabled = !saving,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
            if (models.size > 1) Box {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(KeyEdit.DEFAULT_MODEL, Modifier.weight(1f))
                    TextButton(onClick = { picking = true }, enabled = !saving) {
                        Text("${models.firstOrNull { it.first == defaultModel }?.second ?: defaultModel.orEmpty()} ▾")
                    }
                }
                OrbitDropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                    models.forEach { (value, label) -> DropdownMenuItem(text = { Text(label) }, onClick = { defaultModel = value; picking = false }) }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(KeyEdit.ON, Modifier.weight(1f))
                Switch(checked = enabled, onCheckedChange = { enabled = it }, enabled = !saving)
            }
            turnOffNote?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
            failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        }
    }, confirmButton = {
        Button(enabled = !saving && KeyEdit.canSave(key, name, apiKey, endpoint, defaultModel, enabled), onClick = {
            val body = KeyEdit.changes(key, name, apiKey, endpoint, defaultModel, enabled) ?: return@Button
            saving = true; failure = null
            scope.launch { failure = save(body); saving = false; if (failure == null) onDismiss() }
        }) { Text(if (saving) "Saving…" else KeyEdit.SAVE) }
    }, dismissButton = { TextButton(onClick = onDismiss, enabled = !saving) { Text(KeyEdit.CANCEL) } })
}
