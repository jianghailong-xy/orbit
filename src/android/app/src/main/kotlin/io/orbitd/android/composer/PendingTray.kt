package io.orbitd.android.composer

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.QueuedTurn
import io.orbitd.android.reader.SteerDelivery
import io.orbitd.android.reader.UnreadSteer
import io.orbitd.android.reader.personWords
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.translation.TranslationShown
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

/** One row of the tray above the composer: a message the reader sent that nothing has read yet (docs/mocks/steer-tray, decided
 * 2026-10-16; OrbitKit `PendingTrayRow`, web `PendingTray.tsx`). */
@Immutable
internal data class PendingTrayRow(
    val turnId: String,
    /** Where it is going: into the turn running now (a steer, ↳), or the next turn. */
    val intoTurn: Boolean,
    /** What the row says: the reader's words, a `!cmd` as the command, or what a message of attachments alone carries ("1 image"). */
    val text: String,
    /** No words of its own: the row says what it carries, in the quieter tone. */
    val filesOnly: Boolean,
    val shell: Boolean,
    /** Its first picture, by attachment id: the row's thumbnail. */
    val image: String?,
    /** How it stands: Sending…, Waiting to be read, Withdrawing…, Queued for next turn. */
    val state: String,
    /** A press for it is out: the row dims and offers nothing to press twice. */
    val busy: Boolean,
    /** Withdraw: taken back, its words returned to the composer. Not where nothing can give it back (a Codex steer once Codex has it). */
    val offersWithdraw: Boolean,
    /** Steer: a queued message sent into the turn running now. */
    val offersSteer: Boolean,
    /** On its way into the turn, whoever holds it: a refused Withdraw is said as a steer's. */
    val steer: Boolean,
    /** What Withdraw hands back to the composer: the words as typed, a `!cmd` as the command; null for pictures and files alone. */
    val restores: String?,
    /** When it was sent; null for one this device sent a moment ago. */
    val at: String?,
)

/** The tray's words in one UI language: the catalog's `sessions.tray*` keys, the web's and iOS's too. */
internal class PendingTrayWords(val l10n: OrbitL10n) {
    val label: String get() = l10n.t(Sessions.trayLabel)
    val queued: String get() = l10n.t(Sessions.trayQueued)
    val withdrawing: String get() = l10n.t(Sessions.trayWithdrawing)
    val steer: String get() = l10n.t(Sessions.traySteer)
    val steerHint: String get() = l10n.t(Sessions.traySteerHint)
    val withdraw: String get() = l10n.t(Sessions.trayWithdraw)
    val withdrawHint: String get() = l10n.t(Sessions.trayWithdrawHint)
    val queueForNextTurn: String get() = l10n.t(Sessions.trayQueueForNextTurn)
    val steerRefused: String get() = l10n.t(Sessions.traySteerRefused)
    val steerUnsupported: String get() = l10n.t(Sessions.traySteerUnsupported)
    val turnOver: String get() = l10n.t(Sessions.trayTurnOver)
    val tooLate: String get() = l10n.t(Sessions.trayTooLate)
    val couldntWithdraw: String get() = l10n.t(Sessions.trayCouldNotWithdraw)
    val alreadyProcessing: String get() = l10n.t(Sessions.trayAlreadyProcessing)
    val intoTurn: String get() = l10n.t(Sessions.trayIntoTurn)
    val nextTurn: String get() = l10n.t(Sessions.trayNextTurn)
    val expanded: String get() = l10n.t(Sessions.trayExpanded)
    val collapsed: String get() = l10n.t(Sessions.trayCollapsed)

    /** Why a Steer was refused, by the reason CURRENT_WORK_UNAVAILABLE carries: the agent, or the turn. */
    fun steerRefusal(reason: String?) = if (reason == "STEER_UNSUPPORTED") steerUnsupported else turnOver

    /** A Withdraw that came too late: the engine read it first. */
    fun alreadyRead(engine: String): String = when (engine) {
        ProviderEngines.CODEX -> l10n.t(Sessions.trayAlreadyRead, mapOf("engine" to "Codex"))
        ProviderEngines.CLAUDE -> l10n.t(Sessions.trayAlreadyRead, mapOf("engine" to "Claude"))
        else -> l10n.t(Sessions.trayAlreadyReadAgent)
    }

    /** How far a steer nothing has read yet has got: the engine has it, or nothing has taken it (`SteerDelivery.label`'s first two). */
    fun unread(delivery: String?): String = l10n.t(if (delivery == "written") Sessions.trayStateWaiting else Sessions.trayStateSending)

    /** What a row of pictures and files alone says instead of words: "1 image", "2 images, 1 file". */
    fun summary(images: Int, files: Int): String {
        val pictures = if (images > 0) l10n.t(Sessions.trayImages, mapOf("count" to images)) else ""
        val others = if (files > 0) l10n.t(Sessions.trayFiles, mapOf("count" to files)) else ""
        return if (pictures.isEmpty() || others.isEmpty()) pictures + others
            else l10n.t(Sessions.trayImagesAndFiles, mapOf("images" to pictures, "files" to others))
    }
}

/** The tray's words in the composition's UI language. */
@Composable
internal fun pendingTrayWords(): PendingTrayWords {
    val l10n = LocalOrbitL10n.current
    return remember(l10n.language) { PendingTrayWords(l10n) }
}

/** The tray's rows, and its words in English; a composable draws [pendingTrayWords]. */
internal object PendingTray {
    private val EN = PendingTrayWords(OrbitL10n(UiLanguage.EN))
    val LABEL: String get() = EN.label
    val QUEUED: String get() = EN.queued
    val WITHDRAWING: String get() = EN.withdrawing
    val STEER: String get() = EN.steer
    val STEER_HINT: String get() = EN.steerHint
    val WITHDRAW: String get() = EN.withdraw
    val WITHDRAW_HINT: String get() = EN.withdrawHint
    val QUEUE_FOR_NEXT_TURN: String get() = EN.queueForNextTurn
    val STEER_REFUSED: String get() = EN.steerRefused
    val STEER_UNSUPPORTED: String get() = EN.steerUnsupported
    val TURN_OVER: String get() = EN.turnOver
    val TOO_LATE: String get() = EN.tooLate
    val COULDNT_WITHDRAW: String get() = EN.couldntWithdraw
    val ALREADY_PROCESSING: String get() = EN.alreadyProcessing
    val INTO_TURN: String get() = EN.intoTurn
    val NEXT_TURN: String get() = EN.nextTurn
    fun steerRefusal(reason: String?) = EN.steerRefusal(reason)
    fun alreadyRead(engine: String) = EN.alreadyRead(engine)
    fun summary(images: Int, files: Int): String = EN.summary(images, files)

    /**
     * The tray's rows, in the order they were sent (OrbitKit `PendingTray.rows`, web `pendingTrayRows`): the reader's steers nothing
     * has read ([unread], `SteerDelivery.place`) and their messages still on the queue ([queued]'s `inTray`). [state] holds the presses
     * out for each and what the server confirmed before anything else said so; [steerOffered], whether a turn is running on an engine
     * that can take a message into one.
     */
    fun rows(unread: List<UnreadSteer>, queued: List<QueuedTurn>, state: ComposerState, steerOffered: Boolean,
        words: PendingTrayWords = EN): List<PendingTrayRow> {
        fun asked(set: Set<String>, turnId: String) = (ObjectId.canonical(turnId) ?: turnId) in set
        val steers = unread.map { steer ->
            val turnId = steer.event.turnId!!
            // Missed the turn it was aimed at and handed back to run as the next one: queued now, and shortly the message that opens
            // that turn.
            val requeued = steer.delivery == SteerDelivery.REQUEUED
            val taking = asked(state.withdrawing, turnId)
            row(turnId, intoTurn = !requeued, steer.event.personWords().trim(), Translation.turn(steer.event.fields["translation"]),
                shell = false, steer.event.fields.objects("attachments"),
                if (taking) words.withdrawing else if (requeued) words.queued else words.unread(steer.delivery), busy = taking,
                offersWithdraw = !taking && !requeued && SteerDelivery.offersWithdraw(steer.delivery, steer.withdrawable),
                offersSteer = false, steer = true, at = steer.event.ts, copy = words)
        }
        val echoed = steers.map { ObjectId.canonical(it.turnId) ?: it.turnId }.toSet()
        val waiting = queued.filter { it.inTray && !asked(echoed, it.turnId!!) }.map { turn ->
            val turnId = turn.turnId!!
            val steering = asked(state.steering, turnId)
            val intoTurn = turn.steer || steering || asked(state.steered, turnId)
            val taking = asked(state.withdrawing, turnId)
            val busy = taking || steering
            row(turnId, intoTurn, turn.event.fields.text("text").orEmpty().trim(), turn.translation, turn.shell,
                turn.event.fields.objects("attachments"),
                if (taking) words.withdrawing else if (intoTurn) words.unread(null) else words.queued, busy = busy,
                // Not handed to a runner yet, either way: the server takes it back alone.
                offersWithdraw = !busy, offersSteer = !busy && !intoTurn && !turn.shell && steerOffered, steer = intoTurn, at = turn.createdAt,
                copy = words)
        }
        // A row this device just sent has no time yet: it is the newest. Stable for the rest.
        return (steers + waiting).filterNot { asked(state.withdrawn, it.turnId) }
            .sortedBy { row -> row.at?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: Long.MAX_VALUE }
    }

    private fun row(turnId: String, intoTurn: Boolean, words: String, translation: Translation.Turn?, shell: Boolean,
        attachments: List<JsonObject>, state: String, busy: Boolean, offersWithdraw: Boolean, offersSteer: Boolean, steer: Boolean,
        at: String?, copy: PendingTrayWords): PendingTrayRow {
        val images = attachments.filter { (it.text("mime") ?: it.text("mimeType"))?.startsWith("image/") == true }
        // Translated (Settings › Translation): the row says, and Withdraw hands back, what the reader wrote, as their bubble shows it,
        // not the English delivered (web `queuedRow`'s `translation?.original`, OrbitKit `PendingTray.text(of:)`/`withdrawnText`).
        val shown = TranslationShown.userWords(words, translation, flipped = false).trim().takeIf { it.isNotEmpty() }
            ?.let { if (shell) "!$it" else it }
        return PendingTrayRow(turnId, intoTurn, shown ?: copy.summary(images.size, attachments.size - images.size), shown == null, shell,
            images.firstOrNull()?.text("id"), state, busy, offersWithdraw, offersSteer, steer, shown, at)
    }
}

/** How tall the tray grows before it scrolls: about four rows (the board's), so a long queue never pushes the composer off a phone. */
private val TRAY_MAX_HEIGHT = 248.dp

/**
 * The messages the reader sent that nothing has read yet, one row each (docs/mocks/steer-tray; OrbitApp `PendingTrayView`, web
 * `PendingTray`), as the first card above the composer: right under the conversation, above the parking strip
 * (docs/mocks/pending-tray-above-parking, decided 2026-10-28). They are not part of the conversation until the engine reads them, so
 * what is still open about each — where it is going, how far it got, the way to take it back — is said here, over the composer the
 * next one is being typed in. Not folded while a phone types: it is about the message flow being typed into.
 *
 * A row is headed into the turn running now (↳) or queued for the next one. A queued row on an engine that takes a message mid-turn
 * offers Steer; the trash is Withdraw, and the words return to the composer under any draft. What a row cannot do — a Codex steer
 * cannot be given back once Codex has it — it does not offer.
 */
@Composable
internal fun PendingTrayCard(rows: List<PendingTrayRow>, enabled: Boolean, steer: (PendingTrayRow) -> Unit, withdraw: (PendingTrayRow) -> Unit,
    modifier: Modifier = Modifier, note: String? = null, held: (@Composable () -> Unit)? = null) {
    if (rows.isEmpty()) return
    val words = pendingTrayWords()
    val shape = RoundedCornerShape(14.dp)
    // As wide as the parking strip's cards under it (`WatchingCardStack`, `SessionTasksCard`).
    Column(modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 6.dp).clip(shape)
        .background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
        .heightIn(max = TRAY_MAX_HEIGHT).verticalScroll(rememberScrollState())
        .semantics { contentDescription = words.label }.testTag("pending-tray")) {
        rows.forEachIndexed { index, row ->
            key(row.turnId) {
                if (index > 0) HorizontalDivider(Modifier.padding(start = 38.dp), color = MaterialTheme.colorScheme.outlineVariant)
                // What holds a row waiting for the next turn — a runner's update, a full runner, run or batch — said in place of
                // `Queued for next turn` (boards queued-card-runner-updating ⑤, queued-card-runner-full ②; web `usePendingTray`).
                TrayRow(row, enabled, { steer(row) }, { withdraw(row) }, held?.takeIf { !row.intoTurn && !row.busy })
            }
        }
        // Why none of them can go into the turn running now — an engine that takes no message mid-turn — said only while one waits for
        // the next turn (web `PendingTray`'s note).
        if (note != null && rows.any { !it.intoTurn }) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Text(note, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).testTag("pending-tray-note"),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun TrayRow(row: PendingTrayRow, enabled: Boolean, steer: () -> Unit, withdraw: () -> Unit, held: (@Composable () -> Unit)? = null) {
    val words = pendingTrayWords()
    // One line, so a long message does not push the composer up the screen; tapped, the words open in place.
    var open by rememberSaveable(row.turnId) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp)
        .testTag("pending-tray:${row.turnId}"), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(if (row.intoTurn) R.drawable.ic_steer else R.drawable.ic_queue_next),
            if (row.intoTurn) words.intoTurn else words.nextTurn, Modifier.size(16.dp),
            tint = if (row.intoTurn) MaterialTheme.colorScheme.primary else secondary)
        Spacer(Modifier.width(10.dp))
        row.image?.let { TrayThumb(it); Spacer(Modifier.width(8.dp)) }
        Column(Modifier.weight(1f).alpha(if (row.busy) 0.5f else 1f)) {
            Text(row.text, (if (row.filesOnly) Modifier else Modifier.clickable { open = !open }
                .semantics { stateDescription = if (open) words.expanded else words.collapsed }).fillMaxWidth().testTag("pending-tray-text"),
                maxLines = if (open) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium,
                fontFamily = if (row.shell) FontFamily.Monospace else null,
                color = if (row.filesOnly) secondary else MaterialTheme.colorScheme.onSurface)
            if (held != null) held()
            else Text(row.state, style = MaterialTheme.typography.bodySmall, color = secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (!row.busy) {
            if (row.offersSteer) Row(Modifier.minimumInteractiveComponentSize().clip(RoundedCornerShape(10.dp))
                .clickable(enabled = enabled, onClickLabel = words.steerHint, role = Role.Button, onClick = steer)
                .padding(horizontal = 8.dp).testTag("pending-tray-steer"), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                val tint = if (enabled) MaterialTheme.colorScheme.primary else secondary
                Icon(painterResource(R.drawable.ic_steer), null, Modifier.size(16.dp), tint = tint)
                Text(words.steer, style = MaterialTheme.typography.labelLarge, color = tint)
            }
            if (row.offersWithdraw) Box(Modifier.minimumInteractiveComponentSize().clip(CircleShape)
                .clickable(enabled = enabled, onClickLabel = words.withdrawHint, role = Role.Button, onClick = withdraw)
                .semantics { contentDescription = words.withdraw }.testTag("pending-tray-withdraw"), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_trash), null, Modifier.size(20.dp), tint = secondary)
            }
        }
    }
}

/** A row's picture, at the size of a line of text: the attachment the message carries, read as the transcript reads one. */
@Composable
private fun TrayThumb(id: String) {
    val resources = LocalReaderResources.current
    val source = "orbit-attachment:$id"
    var bitmap by remember(id, resources) { mutableStateOf(resources?.cachedBitmap(source)) }
    LaunchedEffect(id, resources) {
        if (bitmap != null) return@LaunchedEffect
        withContext(Dispatchers.Main.immediate) {
            bitmap = try {
                resources?.loadBitmap(source)
            } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        }
    }
    val shape = RoundedCornerShape(6.dp)
    Box(Modifier.size(28.dp).clip(shape).background(MaterialTheme.colorScheme.surfaceVariant)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape).testTag("pending-tray-thumb")) {
        bitmap?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
    }
}
