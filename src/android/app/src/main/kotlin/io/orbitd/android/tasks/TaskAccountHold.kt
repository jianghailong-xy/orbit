package io.orbitd.android.tasks

import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.management.isoMs
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.json.*

/**
 * A task held because no account that could run it can run now (`accountHold` on task reads, task list items and project task rows;
 * docs/account-health-owner-surface-contract.md §3, web `TaskAccountHold.tsx`), or because no model in its tier or one below can
 * (`MODEL_TIER_UNAVAILABLE`, docs/model-routing-design.md §3.6).
 */
internal object TaskAccountHold {
    val OPEN_ACCOUNT get() = ENGLISH_TASK_WORDS.t(Projects.taskHoldOpenAccount)
    val RUN_ELSEWHERE get() = ENGLISH_TASK_WORDS.t(Projects.taskHoldRunElsewhere)
    const val ACCOUNTS_PAGE = "machines"
    const val SETTINGS_PAGE = io.orbitd.android.core.cards.SettingsFromConversation.MODEL_ROUTING_PAGE

    fun of(task: JsonObject): JsonObject? = (task["accountHold"] as? JsonObject)

    /** One quiet line on a row: not while the task runs or waits for a run, nor when the sign-in `hold` stands (that one wins). */
    fun showsOnRow(task: JsonObject): Boolean = of(task) != null && task["hold"].let { it == null || it is JsonNull } &&
        (task["running"] as? JsonPrimitive)?.booleanOrNull != true && (task["queued"] as? JsonPrimitive)?.booleanOrNull != true

    private fun JsonObject.str(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** A tier wait is answered by a model coming within reach, not on an account's page: it offers no Open account. */
    fun offersAccount(hold: JsonObject): Boolean = hold.str("kind") != "MODEL_TIER_UNAVAILABLE"

    private fun time(iso: String?, now: Long, zone: ZoneId, l10n: OrbitL10n): String? = isoMs(iso)?.let {
        val locale = Locale.forLanguageTag(l10n.language.tag)
        val day = DateTimeFormatter.ofPattern("yyyy-MM-dd", locale).withZone(zone)
        val at = Instant.ofEpochMilli(it)
        DateTimeFormatter.ofPattern(if (day.format(at) == day.format(Instant.ofEpochMilli(now))) "HH:mm" else "MMM d, HH:mm", locale).withZone(zone).format(at)
    }

    /** `Held · Cursor said "…" · Next try 13:19`: the first account's words (else the reason) and the first next trial. */
    fun lineText(hold: JsonObject, now: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val first = (hold["accounts"] as? JsonArray)?.firstOrNull() as? JsonObject
        val words = first?.str("line") ?: hold.str("reason").orEmpty()
        val next = first?.let { time(hold.str("until"), now, zone, l10n) }
        return if (next == null) l10n.t(Projects.taskHoldLine, mapOf("reason" to words))
            else l10n.t(Projects.taskHoldLineNext, mapOf("reason" to words, "time" to next))
    }

    fun accountRoute() = OrbitRoute(Destination.SETTINGS, ACCOUNTS_PAGE)

    /** A pinned task held with relaxation off (`setting`: `orbit-settings:relaxBlockedPins`) offers Providers › Model routing,
     * where the `relaxBlockedPins` toggle lives. */
    fun settingRoute(hold: JsonObject): OrbitRoute? = hold.str("setting")?.let {
        OrbitRoute(Destination.SETTINGS, SETTINGS_PAGE, recordId = "relaxBlockedPins")
    }
}

/** The hold on a list or project row: ONE quiet line under the title, in the row's secondary style, with an account hold's Open account at its end. */
@Composable
internal fun TaskAccountHoldLine(task: JsonObject, open: (OrbitRoute) -> Unit, modifier: Modifier = Modifier) {
    val hold = TaskAccountHold.of(task) ?: return
    val l10n = LocalOrbitL10n.current
    val openAccount = l10n.t(Projects.taskHoldOpenAccount)
    val text = TaskAccountHold.lineText(hold, l10n = l10n)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val account = TaskAccountHold.offersAccount(hold)
    val spoken = if (account) "$text · $openAccount" else text
    Row(modifier.fillMaxWidth().testTag("task-account-hold-line").semantics(mergeDescendants = false) { contentDescription = spoken },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(text, Modifier.weight(1f, fill = false).clearAndSetSemantics { }, style = MaterialTheme.typography.labelSmall, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (account) Text(openAccount, Modifier.clickable(role = Role.Button) { open(TaskAccountHold.accountRoute()) }.testTag("task-account-hold-open"),
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary, maxLines = 1)
    }
}

/** The fuller block on the task view: a Held pill, the reason, for an account hold Open account, and for a pinned task Run elsewhere. */
@Composable
internal fun TaskAccountHoldNote(hold: JsonObject, open: (OrbitRoute) -> Unit, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val reason = (hold["reason"] as? JsonPrimitive)?.contentOrNull.orEmpty()
    val setting = TaskAccountHold.settingRoute(hold)
    Column(modifier.fillMaxWidth().testTag("task-account-hold"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(l10n.t(Projects.taskHeld), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = LocalOrbitColors.current.needsYou)
            Text(reason, Modifier.weight(1f).testTag("task-account-hold:reason"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (TaskAccountHold.offersAccount(hold)) Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(l10n.t(Projects.taskHoldOpenAccount), Modifier.clickable(role = Role.Button) { open(TaskAccountHold.accountRoute()) }.testTag("task-account-hold-open"),
                style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            if (setting != null) Text(l10n.t(Projects.taskHoldRunElsewhere), Modifier.clickable(role = Role.Button) { open(setting) }.testTag("task-account-hold-elsewhere"),
                style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        }
    }
}

/** A pinned task that ran elsewhere says which pin, where it ran and why, in the server's sentence, under that run's row. */
@Composable
internal fun RelaxedRunNote(sentence: String, modifier: Modifier = Modifier) {
    Text(sentence, modifier.testTag("relaxed-run"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
