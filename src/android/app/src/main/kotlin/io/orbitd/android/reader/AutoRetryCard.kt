package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.composer.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.Segment
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatTime
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.tasks.TaskRunConflictCard
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Date
import java.util.TimeZone

/**
 * iOS `AutoRetryCardView` (baseline; ceaf27657 for A07-12): a failure that fixes itself — a spent account quota, or the provider
 * briefly unable to answer — in place of the runtime's sentence: the message goes out again by itself, here is when, and here is
 * how to take over. Every decision is [AutoRetryLogic]'s; this only draws it.
 */
@Composable
internal fun AutoRetryCard(notice: AutoRetryNotice, console: SessionConsole) {
    // The armed retry is a fact about the session, not the transcript: asked for once as the card appears — and, when this window
    // holds no message of the reader's to re-send, what the server would re-send, or that it has nothing to.
    LaunchedEffect(notice.stale, console.retryWordsAreTheReaders) { if (!notice.stale) { console.reloadRetryState(); console.loadRetryText() } }
    // A Cursor CLI card names the account and its plan, read off the runner (iOS 5 ⑧) — once the session says it is Cursor CLI's.
    val onCursor = console.engine == CursorRuntime.ENGINE
    LaunchedEffect(notice.stale, onCursor) { if (!notice.stale && onCursor) console.reload() }
    val retryAt = console.retryAtMs
    // A second hand only where one moves: a settled card, and a live one with nothing armed, are static text.
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(notice.stale, retryAt) {
        now = System.currentTimeMillis()
        if (!notice.stale && retryAt != null) while (true) { delay(1_000); now = System.currentTimeMillis() }
    }
    val composer by console.composer.state.collectAsState()
    val l10n = LocalOrbitL10n.current
    val retryText = console.retryText
    val cursor = if (notice.quota) console.cursorQuota else null
    val s = AutoRetryLogic.state(notice, live = !notice.stale, retryAtMs = retryAt, attempts = console.retryAttempts,
        provider = composer.catalog?.providerName(console.engine, console.provider) ?: console.provider, runnerName = console.runnerName, hasRetryText = retryText.isNotEmpty(),
        nothingToResend = console.retryContinues, nowMs = now, takenOver = console.takenOver, cursor = cursor, l10n = l10n)
    val tint = if (s.needsYou) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().background(tint.copy(alpha = .08f), RoundedCornerShape(10.dp)).padding(10.dp).testTag("auto-retry-card"),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(if (s.needsYou) "⚠" else "◷", color = tint, modifier = Modifier.clearAndSetSemantics { })
            Text(s.title, color = tint, fontWeight = FontWeight.SemiBold)
        }
        Text(s.body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        // Cursor's own words, whose plan ran out and until when — and, since the conversation can't move yet (D5), where a new session
        // could go instead.
        if (cursor != null && !notice.stale) Column(Modifier.testTag("auto-retry-cursor"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(AutoRetryLogic.cursorLine(cursor, notice.message, l10n = l10n), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            cursor.elsewhere?.let { (id, label) ->
                val (lead, press) = AutoRetryLogic.cursorElsewhere(label, l10n)
                Text(lead, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(press, Modifier.clickable(role = Role.Button) { console.startCursorSession(id) }.testTag("auto-retry-cursor-elsewhere"),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
            }
        }
        if (s.showsMessage) SelectionContainer {
            Text(notice.shownMessage, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // A quota leads with the moment its window resets, the countdown beside it; a provider error's minutes are the whole story.
        s.countdown?.let { countdown ->
            val line = if (s.showsResetAt && retryAt != null) l10n.segments(
                if (s.continues) Sessions.transcriptContinuesAt else Sessions.transcriptResetsAt, mapOf("time" to resetAt(retryAt, now, l10n), "countdown" to countdown))
                else l10n.segments(if (s.continues) Sessions.transcriptContinuingIn else Sessions.transcriptRetryingIn, mapOf("countdown" to countdown))
            // The moment itself in bold; what counts down beside it in the line's own weight.
            Text(buildAnnotatedString { line.forEach { part ->
                if (part is Segment.Tag && part.index == 0) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(part.plainText()) }
                else append(part.plainText())
            } }, style = MaterialTheme.typography.bodySmall)
        }
        // A real two-state switch: off is drawn, not implied by the row vanishing.
        if (s.showsAutoRow) Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(s.autoLabel, style = MaterialTheme.typography.bodySmall)
                Text(s.autoDetail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(checked = s.armed, onCheckedChange = { on ->
                if (!on || s.rearmAtMs != null) console.setAutoRetry(if (on) s.rearmAtMs else null)
            }, modifier = Modifier.testTag("auto-retry-switch"))
        }
        if (s.firing) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("↻", modifier = Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.bodySmall)
            Text(s.firingText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        s.retryNowTitle?.let { title ->
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                // Quoted: by now it has scrolled away, and on a first-turn limit it never was in the transcript.
                if (s.quotesRetryText) {
                    Text(l10n.t(Sessions.transcriptWillResend), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(retryText, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = .12f),
                        RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 6.dp),
                        style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                // A press already on its way is not offered a second one.
                OutlinedButton(enabled = !console.retryInFlight && !composer.busy && !composer.waiting && composer.draft.pending == null,
                    onClick = console::retryLastMessage) { Text(title) }
                s.retryNowNote?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }
        // The provider could not answer on this model; another may (docs/mocks/agy-output-retries). A row of its own, so the note
        // under Retry ("this could fail again") is not read as said of the other model.
        val next = if (s.offersOtherModel) composer.catalog?.models(console.engine, console.provider)?.let { rows ->
            AutoRetryLogic.modelAfterCurrent(console.detail?.text("model").orEmpty(), rows) { it.text("value") }
        } else null
        next?.text("value")?.let { value ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(l10n.t(Sessions.transcriptOrAnotherModel), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedButton(enabled = !console.retryInFlight && !composer.busy && !composer.waiting && composer.draft.pending == null,
                    onClick = { console.retryOnModel(value) }, modifier = Modifier.testTag("auto-retry-other-model")) {
                    Text(AutoRetryLogic.retryOnModelTitle(next.text("label") ?: value, s.continues, l10n))
                }
            }
        }
        // Where the Retry was, so the answer arrives where the press did: another run has the task.
        s.takenOver?.let { conflict -> TaskRunConflictCard(conflict, { console.openSession(it) }, null) { console.takenOver = null } }
        console.retryError?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}

/** "6:20 PM" today, "Aug 6, 2026, 1:00 PM" beyond it — a bare time on another day misleads. */
private fun resetAt(atMs: Long, nowMs: Long, l10n: OrbitL10n, zone: ZoneId = ZoneId.systemDefault()): String {
    val at = Instant.ofEpochMilli(atMs).atZone(zone)
    val sameDay = at.toLocalDate() == Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    if (l10n.language != UiLanguage.EN) {
        val time = l10n.formatTime(Date(atMs), TimeZone.getTimeZone(zone))
        return if (sameDay) time else "${l10n.formatDate(Date(atMs), TimeZone.getTimeZone(zone))} $time"
    }
    return (if (sameDay) DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT) else DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT))
        .format(at)
}
