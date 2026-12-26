package io.orbitd.android.management

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Later (docs/runner-update-drain-design.md §2, D1; iOS `RunnerUpdateLater`): put the update a runner drains for off for an hour,
 * until tonight 02:00 or until tomorrow 09:00, in the reader's own zone. Android draws board 5's action sheet, as iOS does.
 */
internal object RunnerUpdateLater {
    enum class Choice { HOUR, TONIGHT, TOMORROW }

    // The words, as OrbitKit's RunnerPageCopy (the web's runnerCopy.ts) and RunnerUpdateLater say them.
    private val en = OrbitL10n(UiLanguage.EN)
    fun later(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateLater)
    fun change(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateChange)
    fun updateNow(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNow)
    fun updateNowConfirmTitle(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowConfirmTitle, mapOf("version" to version))
    fun updateNowConfirmBody(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowConfirmBody)
    fun updateNowConfirm(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateNowConfirm)
    fun postponeFailed(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdatePostponeFailed)
    fun sheetHour(l10n: OrbitL10n = en) = l10n.t(Projects.runnerUpdateSheetHour)
    val LATER get() = later()
    val CHANGE get() = change()
    val UPDATE_NOW get() = updateNow()
    val UPDATE_NOW_CONFIRM_BODY get() = updateNowConfirmBody()
    val UPDATE_NOW_CONFIRM get() = updateNowConfirm()
    val POSTPONE_FAILED get() = postponeFailed()
    val SHEET_HOUR get() = sheetHour()
    fun sheetTonight(clock: String, l10n: OrbitL10n = en) = l10n.t(Projects.runnerUpdateSheetTonight, mapOf("clock" to clock))
    fun sheetTomorrow(clock: String, l10n: OrbitL10n = en) = l10n.t(Projects.runnerUpdateSheetTomorrow, mapOf("clock" to clock))
    fun sheetMessage(version: String?, machine: String?, l10n: OrbitL10n = en): String = when {
        version != null && machine != null -> l10n.t(Projects.runnerUpdateSheetMessage, mapOf("version" to version, "machine" to machine))
        version != null -> l10n.t(Projects.runnerUpdateSheetMessageVersion, mapOf("version" to version))
        machine != null -> l10n.t(Projects.runnerUpdateSheetMessageMachine, mapOf("machine" to machine))
        else -> l10n.t(Projects.runnerUpdateSheetMessagePlain)
    }

    /** An hour from now; the next 02:00; 09:00 on the next calendar day — in [zone]. */
    fun until(choice: Choice, now: Instant, zone: ZoneId = ZoneId.systemDefault()): Instant {
        val local = ZonedDateTime.ofInstant(now, zone)
        return when (choice) {
            Choice.HOUR -> now.plusSeconds(3600)
            Choice.TONIGHT -> local.toLocalDate().atTime(2, 0).atZone(zone).let { if (it.toInstant().isAfter(now)) it else it.plusDays(1) }.toInstant()
            Choice.TOMORROW -> local.toLocalDate().plusDays(1).atTime(9, 0).atZone(zone).toInstant()
        }
    }

    fun clock(at: Instant, zone: ZoneId = ZoneId.systemDefault()): String = DateTimeFormatter.ofPattern("HH:mm").withZone(zone).format(at)

    data class Row(val choice: Choice, val label: String, val until: Instant)

    /** Board 5's sheet: `In 1 Hour`, `Tonight at 02:00`, `Tomorrow at 09:00`. */
    fun sheetRows(now: Instant, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): List<Row> = Choice.values().map { choice ->
        val at = until(choice, now, zone)
        Row(choice, when (choice) {
            Choice.HOUR -> sheetHour(l10n)
            Choice.TONIGHT -> sheetTonight(clock(at, zone), l10n)
            Choice.TOMORROW -> sheetTomorrow(clock(at, zone), l10n)
        }, at)
    }

    /** POST /runners/:id/self-update/postpone's body (shared `RunnerSelfUpdatePostponeRequest`): the time and the zone it is capped in. */
    fun body(until: Instant, zone: ZoneId = ZoneId.systemDefault()): JsonObject = buildJsonObject {
        put("until", until.toString())
        put("timeZone", zone.id)
    }

    fun path(runnerId: String) = listOf("runners", runnerId, "self-update", "postpone")
}

/**
 * Later… (or Change… on a postponed card): a button that raises board 5's sheet — what it does, the three times, Cancel. [postpone]
 * is handed the time picked and answers null once the server took it, or why not.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RunnerUpdateLaterButton(version: String?, machine: String?, postpone: suspend (Instant) -> String?,
    modifier: Modifier = Modifier, change: Boolean = false, now: () -> Instant = Instant::now) {
    val l10n = LocalOrbitL10n.current
    var open by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var picked by remember { mutableStateOf<Instant?>(null) }
    LaunchedEffect(picked) {
        val until = picked ?: return@LaunchedEffect
        busy = true
        failure = postpone(until)
        busy = false
        picked = null
    }
    OutlinedButton({ open = true }, modifier.testTag("runner-update-later"), enabled = !busy) {
        Text((if (change) RunnerUpdateLater.change(l10n) else RunnerUpdateLater.later(l10n)) + "…")
    }
    if (open) ModalBottomSheet({ open = false }, Modifier.testTag("runner-update-later-sheet")) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(RunnerUpdateLater.sheetMessage(version, machine, l10n), Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("runner-update-later-sheet:message"),
                textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            RunnerUpdateLater.sheetRows(now(), l10n = l10n).forEach { row ->
                TextButton({ open = false; picked = row.until }, Modifier.fillMaxWidth().testTag("runner-update-later:${row.choice.name.lowercase()}")) {
                    Text(row.label)
                }
            }
            HorizontalDivider()
            TextButton({ open = false }, Modifier.fillMaxWidth()) { Text(l10n.t(Common.cancel)) }
        }
    }
    failure?.let { why ->
        AlertDialog({ failure = null }, confirmButton = { TextButton({ failure = null }) { Text(l10n.t(Common.ok)) } },
            title = { Text(RunnerUpdateLater.postponeFailed(l10n)) }, text = { Text(why) })
    }
}
