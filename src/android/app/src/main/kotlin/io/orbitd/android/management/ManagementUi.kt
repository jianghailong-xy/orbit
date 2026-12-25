package io.orbitd.android.management

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The status inks iOS's RunnerInk draws, taken from the app theme so dark mode follows. */
internal object Ink {
    val green @Composable get() = LocalOrbitColors.current.success
    val amber @Composable get() = LocalOrbitColors.current.needsYou
    val red @Composable get() = MaterialTheme.colorScheme.error
    val muted @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
    @Composable fun tone(tone: String?) = when (tone) { "ok" -> green; "warn" -> amber; "bad" -> red; else -> muted }
}

/** Shared section heading for destructive operations across Settings screens. */
internal const val DANGER_ZONE = "Danger Zone"

/** A grouped form section: header (and its trailing note), the card, and the footer under it — words, or [footerContent]. */
@Composable
internal fun FormSection(header: String? = null, trailing: String? = null, footer: String? = null,
                         footerContent: (@Composable ColumnScope.() -> Unit)? = null, headerColor: Color = Color.Unspecified,
                         content: @Composable ColumnScope.() -> Unit) {
    if (header != null) Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp),
        verticalAlignment = Alignment.Bottom) {
        Text(header, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = headerColor.takeOrElse { MaterialTheme.colorScheme.onSurfaceVariant })
        trailing?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1) }
    } else Spacer(Modifier.height(16.dp))
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), content = content)
    }
    footer?.let { Text(it, Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp), style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant) }
    footerContent?.let { Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), content = it) }
}

/** RunnerGauge: a capsule track filled to `fraction`. */
@Composable
internal fun Gauge(fraction: Float, tint: Color, modifier: Modifier = Modifier, height: Dp = 5.dp) {
    val value = fraction.coerceIn(0f, 1f)
    Box(modifier.fillMaxWidth().height(height).clip(CircleShape).background(MaterialTheme.colorScheme.onSurface.copy(alpha = .08f))
        .semantics { progressBarRangeInfo = ProgressBarRangeInfo(value, 0f..1f) }) {
        Box(Modifier.fillMaxWidth(value).fillMaxHeight().clip(CircleShape).background(tint))
    }
}

/** Capacity gauge: queued work trails the running segment in translucent amber. */
@Composable
internal fun Gauge(runFraction: Float, queuedFraction: Float, tint: Color, modifier: Modifier = Modifier, height: Dp = 5.dp) {
    val run = runFraction.coerceIn(0f, 1f)
    val queued = queuedFraction.coerceIn(0f, 1f - run)
    val amber = Ink.amber
    Box(modifier.fillMaxWidth().height(height).clip(CircleShape).background(MaterialTheme.colorScheme.onSurface.copy(alpha = .08f))
        .semantics { progressBarRangeInfo = ProgressBarRangeInfo(run + queued, 0f..1f) }) {
        if (run > 0f) Box(Modifier.fillMaxWidth(run).fillMaxHeight().clip(CircleShape).background(tint))
        if (queued > 0f) Box(Modifier.fillMaxWidth().fillMaxHeight().clip(CircleShape)
            .drawBehind {
                drawRoundRect(amber.copy(alpha = .35f), topLeft = Offset(size.width * run, 0f),
                    size = androidx.compose.ui.geometry.Size(size.width * queued, size.height), cornerRadius = androidx.compose.ui.geometry.CornerRadius(size.height / 2))
            })
    }
}

/** One quota window: its label and percent — what is left of an Antigravity bucket, said so — the gauge (amber from 90%
 * used, full and red once spent), and when it resets. A runner page's row ([withGroup]) names the window's group above it (RunnerWindowRow). */
@Composable
internal fun UsageWindowRow(row: UsageRow, resets: String?, withGroup: Boolean = false) {
    Column(Modifier.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (withGroup) row.groupLabel?.let { Text(it, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.muted) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(row.label, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold))
            Text(row.reading, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        }
        Gauge(row.gaugeFraction, if (row.spent) Ink.red else if (row.nearLimit) Ink.amber else MaterialTheme.colorScheme.primary)
        resets?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = if (row.nearLimit) Ink.amber else Ink.muted) }
    }
}

/** A line over the page's foot for a few seconds (iOS runnerNotice). */
@Stable
internal class Notice {
    var text by mutableStateOf<String?>(null); private set
    private var serial by mutableIntStateOf(0)
    fun show(message: String) { text = message; serial++ }
    @Composable fun Host(modifier: Modifier = Modifier) {
        LaunchedEffect(serial) { if (text != null) { delay(3_000); text = null } }
        text?.let {
            Box(modifier.fillMaxWidth().padding(24.dp), Alignment.BottomCenter) {
                Surface(shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.inverseSurface, tonalElevation = 3.dp) {
                    Text(it, Modifier.padding(horizontal = 16.dp, vertical = 10.dp), color = MaterialTheme.colorScheme.inverseOnSurface,
                        style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }
}

internal fun copyText(context: Context, label: String, text: String) {
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(label, text))
}

/** What the clipboard holds, as text. Android 12+ says so itself ("pasted from your clipboard"): the platform's notice, kept. */
internal fun pasteText(context: Context): String? = (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
    .primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()

/** `Oct 7, 2026 at 3:45 PM`: Date.formatted(date: .abbreviated, time: .shortened) in English. */
internal fun abbreviatedDateTime(ms: Long, zone: ZoneId = ZoneId.systemDefault()): String =
    DateTimeFormatter.ofPattern("MMM d, yyyy 'at' h:mm a", Locale.US).withZone(zone).format(Instant.ofEpochMilli(ms))

/**
 * AccountPauseControls: the same pause controls on runner accounts and pool members. The label is
 * shown to everyone; the buttons only to whoever can manage the account. The owner refreshes after writes.
 */
@Composable
internal fun AccountPauseControls(name: String, pausedUntil: String?, scope: String, windows: List<UsageRow>, canManage: Boolean = true,
                                  signInAgain: (() -> Unit)? = null, signInDisabled: Boolean = false,
                                  save: suspend (Int?) -> String?) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(pausedUntil) { while (true) { now = System.currentTimeMillis(); delay(1_000) } }
    val until = isoMs(pausedUntil)?.takeIf { it > now }
    var choosing by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val coroutines = rememberCoroutineScope()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        until?.let {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Paused", Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.amber)
                Text("Until ${abbreviatedDateTime(it)}", style = MaterialTheme.typography.labelSmall, color = Ink.amber)
            }
        }
        if (canManage || signInAgain != null) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            signInAgain?.let { OutlinedButton(onClick = it, enabled = !signInDisabled && !saving) { Text("Sign In Again") } }
            if (canManage) {
                if (until != null) {
                    OutlinedButton(enabled = !saving, onClick = {
                        saving = true; failure = null
                        coroutines.launch { failure = save(null); saving = false }
                    }) { Text("Resume Now") }
                    TextButton(onClick = { choosing = true }, enabled = !saving) { Text("Change Duration…") }
                } else OutlinedButton(onClick = { choosing = true }, enabled = !saving) { Text("Pause…") }
            }
        }
        failure?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
    }
    if (choosing) AccountPauseDialog(name, scope, windows, onDismiss = { choosing = false }, save = save)
}

/** AccountPauseLine: an account's pause as a line of its row — Paused, and until when — a state, not a control; nothing once
 * the pause has run out. What resumes it or changes the pause is the row's menu. */
@Composable
internal fun AccountPauseLine(pausedUntil: String?) {
    val until = isoMs(pausedUntil) ?: return
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    // Read again until the pause runs out, so the line goes with it.
    LaunchedEffect(until) { while (now < until) { delay(1_000); now = System.currentTimeMillis() } }
    if (until <= now) return
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Paused", Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.amber)
        Text("Until ${abbreviatedDateTime(until)}", style = MaterialTheme.typography.labelSmall, color = Ink.amber)
    }
}

private sealed interface PauseChoice {
    data object Reset : PauseChoice
    data class Preset(val minutes: Int) : PauseChoice
    data object Custom : PauseChoice
}

/** AccountPauseSheet: how long to pause an account for — until its quota resets where that is known ([windows]), a preset, or a
 * time of the reader's own. */
@Composable
internal fun AccountPauseDialog(name: String, scope: String, windows: List<UsageRow>, onDismiss: () -> Unit, save: suspend (Int?) -> String?) {
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } }
    // When the quota resets, as the dialog opened: a reading that lands meanwhile moves no choice.
    val reset = remember { RunnerPage.pauseReset(windows, now) }
    var choice by remember { mutableStateOf(if (reset != null) PauseChoice.Reset else PauseChoice.Preset(8 * 60)) }
    var customUntil by remember { mutableLongStateOf(now + 24 * 60 * 60_000L) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val coroutines = rememberCoroutineScope()
    fun minutesAt(at: Long): Int? = when (val picked = choice) {
        PauseChoice.Reset -> reset?.let { RunnerPage.pauseMinutesUntil(it.at, at) }
        is PauseChoice.Preset -> picked.minutes
        PauseChoice.Custom -> RunnerPage.pauseMinutesUntil(customUntil, at)
    }
    fun whenAt(at: Long) = RunnerPage.resetsWhen(Instant.ofEpochMilli(at).toString(), now).orEmpty()
    val minutes = minutesAt(now)
    AlertDialog(onDismissRequest = { if (!saving) onDismiss() }, title = { Text("Pause Account") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(name, style = MaterialTheme.typography.titleMedium)
            Text(scope, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            Text("Pause for", style = MaterialTheme.typography.labelMedium)
            Column(Modifier.selectableGroup()) {
                reset?.let { PauseChoiceRow("Until quota resets", "${it.label} · ${whenAt(it.at)}", choice == PauseChoice.Reset, !saving) { choice = PauseChoice.Reset } }
                RunnerPage.PAUSE_PRESETS.forEach { (length, title) ->
                    PauseChoiceRow(title, null, choice == PauseChoice.Preset(length), !saving) { choice = PauseChoice.Preset(length) }
                }
                PauseChoiceRow("Custom", null, choice == PauseChoice.Custom, !saving) { choice = PauseChoice.Custom }
            }
            if (choice == PauseChoice.Custom) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                val at = Instant.ofEpochMilli(customUntil).atZone(zone)
                Text("Resume at", Modifier.weight(1f))
                OutlinedButton(enabled = !saving, onClick = {
                    DatePickerDialog(context, { _, y, m, d -> customUntil = at.withYear(y).withDayOfYear(LocalDate.of(y, m + 1, d).dayOfYear).toInstant().toEpochMilli() },
                        at.year, at.monthValue - 1, at.dayOfMonth).apply {
                        datePicker.minDate = now
                        datePicker.maxDate = now + RunnerPage.PAUSE_MAX_MINUTES * 60_000L
                    }.show()
                }) { Text("Date") }
                OutlinedButton(enabled = !saving, onClick = {
                    TimePickerDialog(context, { _, h, min -> customUntil = at.withHour(h).withMinute(min).withSecond(0).toInstant().toEpochMilli() },
                        at.hour, at.minute, android.text.format.DateFormat.is24HourFormat(context)).show()
                }) { Text("Time") }
            }
            if (minutes != null) Text("Automatically resumes at ${whenAt(now + minutes * 60_000L)}.", style = MaterialTheme.typography.bodySmall)
            else Text("Choose a time within the next 7 days.", style = MaterialTheme.typography.bodySmall, color = Ink.red)
            Text("Skip this account for new turns. Any running turn will finish normally.", style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        }
    }, confirmButton = {
        Button(enabled = minutes != null && !saving, onClick = {
            // Read again at the press: a reset or a chosen time is a moment, not a length.
            now = System.currentTimeMillis()
            val chosen = minutesAt(now) ?: return@Button
            saving = true; failure = null
            coroutines.launch { failure = save(chosen); saving = false; if (failure == null) onDismiss() }
        }) { Text(if (saving) "Saving…" else "Pause") }
    }, dismissButton = { TextButton(onClick = onDismiss, enabled = !saving) { Text("Cancel") } })
}

/** One length a pause can take, its whole row the press. */
@Composable
private fun PauseChoiceRow(title: String, detail: String?, selected: Boolean, enabled: Boolean, pick: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected, enabled, Role.RadioButton, onClick = pick),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected, onClick = null, enabled = enabled)
        Column {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
        }
    }
}
