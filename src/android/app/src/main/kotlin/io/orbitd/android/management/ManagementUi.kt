package io.orbitd.android.management

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.ComposerWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatTime
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** The status inks iOS's RunnerInk draws, taken from the app theme so dark mode follows. */
internal object Ink {
    val green @Composable get() = LocalOrbitColors.current.success
    val amber @Composable get() = LocalOrbitColors.current.needsYou
    val red @Composable get() = MaterialTheme.colorScheme.error
    val muted @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
    @Composable fun tone(tone: String?) = when (tone) { "ok" -> green; "warn" -> amber; "bad" -> red; else -> muted }
}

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

/** One quota window: its label and percent — what is left of an Antigravity bucket, said so — the gauge (amber from 90%
 * used, full and red once spent), and when it resets. A runner page's row ([withGroup]) names the window's group above it (RunnerWindowRow). */
@Composable
internal fun UsageWindowRow(row: UsageRow, resets: String?, withGroup: Boolean = false) {
    val words = ComposerWords(LocalOrbitL10n.current)
    Column(Modifier.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (withGroup) row.groupLabel?.let { Text(words.windowGroup(it), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.muted) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(words.window(row.label), Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold))
            Text(words.reading(row), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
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

/** `Oct 7, 2026 at 3:45 PM`: Date.formatted(date: .abbreviated, time: .shortened), in the reader's language. */
internal fun abbreviatedDateTime(ms: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
    if (l10n.language != UiLanguage.EN) TimeZone.getTimeZone(zone).let { "${l10n.formatDate(Date(ms), it)} ${l10n.formatTime(Date(ms), it)}" }
    else DateTimeFormatter.ofPattern("MMM d, yyyy 'at' h:mm a", Locale.forLanguageTag(l10n.language.tag)).withZone(zone).format(Instant.ofEpochMilli(ms))

/**
 * AccountPauseControls: the same pause controls on runner accounts and pool members. The label is
 * shown to everyone; the buttons only to whoever can manage the account. The owner refreshes after writes.
 */
@Composable
internal fun AccountPauseControls(name: String, pausedUntil: String?, scope: String, canManage: Boolean = true,
                                  signInAgain: (() -> Unit)? = null, signInDisabled: Boolean = false,
                                  save: suspend (Int?) -> String?) {
    val l10n = LocalOrbitL10n.current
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
                Text(l10n.t(Projects.projectPaused), Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.amber)
                Text(l10n.t(Settings.shareUntilDate, mapOf("date" to abbreviatedDateTime(it, l10n = l10n))), style = MaterialTheme.typography.labelSmall, color = Ink.amber)
            }
        }
        if (canManage || signInAgain != null) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            signInAgain?.let { OutlinedButton(onClick = it, enabled = !signInDisabled && !saving) { Text(l10n.t(Settings.accountCopySignInAgain)) } }
            if (canManage) {
                if (until != null) {
                    OutlinedButton(enabled = !saving, onClick = {
                        saving = true; failure = null
                        coroutines.launch { failure = save(null); saving = false }
                    }) { Text(l10n.t(Settings.accountCopyResumeNow)) }
                    TextButton(onClick = { choosing = true }, enabled = !saving) { Text(l10n.t(Settings.accountCopyChangeDuration)) }
                } else OutlinedButton(onClick = { choosing = true }, enabled = !saving) { Text(l10n.t(Settings.accountCopyPause)) }
            }
        }
        failure?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
    }
    if (choosing) AccountPauseDialog(name, scope, onDismiss = { choosing = false }, save = save)
}

/** AccountPauseLine: an account's pause as a line of its row — Paused, and until when — a state, not a control; nothing once
 * the pause has run out. What resumes it or changes the pause is the row's menu. */
@Composable
internal fun AccountPauseLine(pausedUntil: String?) {
    val l10n = LocalOrbitL10n.current
    val until = isoMs(pausedUntil) ?: return
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    // Read again until the pause runs out, so the line goes with it.
    LaunchedEffect(until) { while (now < until) { delay(1_000); now = System.currentTimeMillis() } }
    if (until <= now) return
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(l10n.t(Projects.projectPaused), Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.amber)
        Text(l10n.t(Settings.shareUntilDate, mapOf("date" to abbreviatedDateTime(until, l10n = l10n))), style = MaterialTheme.typography.labelSmall, color = Ink.amber)
    }
}

@Composable
internal fun AccountPauseDialog(name: String, scope: String, onDismiss: () -> Unit, save: suspend (Int?) -> String?) {
    val l10n = LocalOrbitL10n.current
    var hours by remember { mutableIntStateOf(2) }
    var custom by remember { mutableStateOf(false) }
    var customHours by remember { mutableStateOf("2") }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val coroutines = rememberCoroutineScope()
    val minutes = if (custom) RunnerPage.pauseMinutes(customHours) else hours * 60
    val title = if (custom) l10n.t(Projects.runnerPauseConfirm) else l10n.t(Projects.runnerPauseForHours, mapOf("count" to hours))
    AlertDialog(onDismissRequest = { if (!saving) onDismiss() }, title = { Text(l10n.t(Projects.runnerPauseConfirm)) }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(name, style = MaterialTheme.typography.titleMedium)
            Text(scope, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            Text(l10n.t(Projects.runnerPauseFor), style = MaterialTheme.typography.labelMedium)
            SingleChoiceSegmentedButtonRow {
                listOf(1, 2, 4, 8).forEachIndexed { index, value ->
                    SegmentedButton(selected = !custom && hours == value, onClick = { hours = value; custom = false },
                        shape = SegmentedButtonDefaults.itemShape(index, 4), enabled = !saving) { Text(l10n.t(Projects.runnerPauseHoursShort, mapOf("hours" to value))) }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(l10n.t(Projects.runnerPauseCustom), Modifier.weight(1f))
                Switch(checked = custom, onCheckedChange = { custom = it }, enabled = !saving)
            }
            if (custom) {
                OutlinedTextField(customHours, { customHours = it }, label = { Text(l10n.t(Projects.runnerPauseHours)) }, singleLine = true, enabled = !saving,
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal))
                Text(l10n.t(Projects.runnerPauseRange), style = MaterialTheme.typography.labelSmall, color = Ink.muted)
            }
            minutes?.let { Text(l10n.t(Projects.runnerPauseResumesAtTime,
                mapOf("time" to abbreviatedDateTime(System.currentTimeMillis() + it * 60_000L, l10n = l10n))),
                style = MaterialTheme.typography.bodySmall) }
            Text(l10n.t(Projects.runnerPauseSkips), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        }
    }, confirmButton = {
        Button(enabled = minutes != null && !saving, onClick = {
            val chosen = minutes ?: return@Button
            saving = true; failure = null
            coroutines.launch { failure = save(chosen); saving = false; if (failure == null) onDismiss() }
        }) { Text(if (saving) l10n.t(Sessions.listSaving) else title) }
    }, dismissButton = { TextButton(onClick = onDismiss, enabled = !saving) { Text(l10n.t(Common.cancel)) } })
}
