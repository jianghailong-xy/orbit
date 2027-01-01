package io.orbitd.android.assistant

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.center
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.toOffset
import io.orbitd.android.R
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.composer.StagedAttachment
import io.orbitd.android.composer.attachmentThumb
import io.orbitd.android.core.assistant.AssistantAction
import io.orbitd.android.core.assistant.AssistantCard
import io.orbitd.android.core.assistant.AssistantCheck
import io.orbitd.android.core.assistant.AssistantCheckOffer
import io.orbitd.android.core.assistant.AssistantCheckResult
import io.orbitd.android.core.assistant.AssistantFeedback
import io.orbitd.android.core.assistant.AssistantLogic
import io.orbitd.android.core.assistant.AssistantReply
import io.orbitd.android.core.assistant.AssistantReplyReport
import io.orbitd.android.core.cards.SettingsFromConversation
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Server
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import java.time.Instant
import kotlinx.coroutines.delay

// The cards under an answer (web GuideActions.tsx, GuideChecks.tsx, GuideFeedback.tsx, GuideReply.tsx). Nothing is changed, collected or sent until its
// button is pressed.

@Composable
internal fun CardNote(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
internal fun AssistantError(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)

/** The board's card: a head with its [tag], the body, and the buttons at the end under a line. */
@Composable
private fun CardFrame(title: String, testTag: String, tag: (@Composable () -> Unit)? = null, error: String? = null, ink: Color = Color.Unspecified,
    actions: (@Composable RowScope.() -> Unit)? = null, body: @Composable ColumnScope.() -> Unit) {
    CardBox(Modifier.testTag(testTag)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, Modifier.weight(1f).semantics { heading() }, color = ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
            tag?.invoke()
        }
        HorizontalDivider(color = assistantTones().line)
        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            body()
            error?.let { AssistantError(it) }
        }
        if (actions != null) CardFoot(actions)
    }
}

@Composable
private fun CardBox(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Column(modifier.fillMaxWidth().clip(shape).border(1.dp, assistantTones().line, shape), content = content)
}

/** A card's buttons, on a second line where one cannot hold them. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CardFoot(actions: @Composable RowScope.() -> Unit) {
    HorizontalDivider(color = assistantTones().line)
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
        itemVerticalAlignment = Alignment.CenterVertically) { actions() }
}

/** The small grey words at a card's head: who proposed or drafted it. */
@Composable
private fun CardTag(text: String) = Text(text, Modifier.background(assistantTones().bubble, RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun QuietButton(label: String, enabled: Boolean, tag: String, press: () -> Unit) =
    TextButton(press, Modifier.testTag(tag), enabled = enabled, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
        contentPadding = PaddingValues(horizontal = 10.dp)) { Text(label) }

@Composable
private fun MainButton(label: String, enabled: Boolean, tag: String, press: () -> Unit) =
    Button(press, Modifier.testTag(tag), enabled = enabled, contentPadding = PaddingValues(horizontal = 20.dp)) { Text(label) }

@Composable
private fun LinkButton(label: String, enabled: Boolean, tag: String, press: () -> Unit) =
    TextButton(press, Modifier.testTag(tag), enabled = enabled, contentPadding = PaddingValues(horizontal = 10.dp)) { Text(label) }

/** A link in a card's small grey words: their size, on a 48 dp target. */
@Composable
private fun NoteLink(label: String, enabled: Boolean, tag: String, modifier: Modifier = Modifier, press: () -> Unit) =
    TextButton(press, modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp).testTag(tag), enabled = enabled, contentPadding = PaddingValues(0.dp)) {
        Text(label, style = MaterialTheme.typography.bodySmall)
    }

/** A link among a [DottedRow]'s words: only as tall as they are, so wrapped lines keep their gap. Touches still get Compose's
 * 48 dp target around it. */
@Composable
private fun RowLink(label: String, enabled: Boolean, tag: String, press: () -> Unit) =
    Text(label, Modifier.testTag(tag).clickable(enabled = enabled, role = Role.Button, onClick = press), style = MaterialTheme.typography.bodySmall,
        color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f))

/** Words in a row with "·" between them, wrapping as a line of text does: a word that starts a new line has no "·". */
@Composable
private fun DottedRow(items: @Composable () -> Unit) =
    Layout(listOf(items, { repeat(2) { CardNote(" · ") } }), Modifier.fillMaxWidth()) { (words, dots), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val dot = dots.map { it.measure(loose) }
        val lines = mutableListOf<MutableList<Placeable>>()
        var used = 0
        words.map { it.measure(loose) }.forEachIndexed { i, word ->
            if (i > 0 && used + dot[i - 1].width + word.width <= constraints.maxWidth) {
                lines.last() += listOf(dot[i - 1], word)
                used += dot[i - 1].width + word.width
            } else {
                lines += mutableListOf(word)
                used = word.width
            }
        }
        val heights = lines.map { line -> line.maxOf { it.height } }
        val height = maxOf(heights.sum(), 48.dp.roundToPx())
        layout(constraints.maxWidth, height) {
            var y = (height - heights.sum()) / 2
            lines.forEachIndexed { i, line ->
                var x = 0
                line.forEach { it.placeRelative(x, y + (heights[i] - it.height) / 2); x += it.width }
                y += heights[i]
            }
        }
    }

/** A command to run by hand: copying it is all this card does. */
@Composable
internal fun CommandCard(card: AssistantCard.CopyCommand) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    var copied by remember(card) { mutableStateOf(false) }
    CardFrame(card.title, "assistant-command", actions = {
        MainButton(l10n.t(if (copied) Common.guideCopied else Common.guideCopyCommand), enabled = true, "assistant-copy") {
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(card.title, card.command))
            copied = true
        }
    }) {
        CodeLines(card.command)
        if (card.note.isNotBlank()) CardNote(card.note)
    }
}

@Composable
private fun CodeLines(text: String) = Text(text, Modifier.fillMaxWidth().background(assistantTones().bubble, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 8.dp),
    fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp)

/**
 * A change that waits for the person, or had their decision: a setting, or a failed session's last message to send again. Only a
 * change this build can show has Apply; an applied setting can be undone, the person's own save of the value it replaced.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ActionCard(store: AssistantStore, id: String, action: AssistantAction, links: AssistantLinks) {
    val l10n = LocalOrbitL10n.current
    val setting = action.setting
    val resend = action.resend
    val busy = store.pressing[action.id] == true
    val error = store.failures[action.id]
    val name = setting?.let { set -> if (SettingsFromConversation.place(set.key) != null) SettingsFromConversation.title(set.key, l10n) else set.title }
    fun value(of: kotlinx.serialization.json.JsonElement) = SettingsFromConversation.valueLabel(setting!!.key, of, l10n)
    if (action.state == "approved") {
        val place = setting?.let { SettingsFromConversation.place(it.key) }
        CardFrame(when { setting != null -> l10n.t(Common.guideChanged); resend != null -> l10n.t(Common.guideSentAgain); else -> action.title },
            "assistant-action:approved", error = error) {
            if (setting != null) SettingLine(name!!, value(setting.to))
            resend?.let { Text(it.sessionTitle, style = MaterialTheme.typography.bodyMedium) }
            DottedRow {
                CardNote(l10n.t(Sessions.approvalRecordApproved, mapOf("time" to AssistantLogic.saidAt(action.decidedAt, Instant.now(), l10n))))
                if (setting != null) {
                    if (action.id in store.undone) CardNote(l10n.t(Sessions.approvalSettingsUndone))
                    else RowLink(l10n.t(Common.undo), !busy, "assistant-undo") { store.undo(id, action, setting) }
                    if (place != null) RowLink(l10n.t(Sessions.approvalSettingsOpen), true, "assistant-open-setting") { links.follow("orbit-settings:${setting.key}") }
                }
            }
        }
        return
    }
    CardFrame(when { setting != null -> l10n.t(Common.guideChangeSetting); resend != null -> l10n.t(Common.guideResendLast); else -> action.title },
        "assistant-action:${action.state}", tag = { CardTag(l10n.t(Common.guideProposed)) }, error = error,
        actions = if (action.state != "pending" || !action.shown) null else ({
            QuietButton(l10n.t(Common.dismiss), !busy, "assistant-dismiss") { store.dismiss(id, action) }
            MainButton(l10n.t(if (resend != null) Common.guideResend else Sessions.ownerRequestApply), !busy, "assistant-apply") { store.approve(id, action) }
        })) {
        if (setting != null) SettingLine(name!!, "${value(setting.from)} → ${value(setting.to)}")
        if (resend != null) {
            Text(resend.sessionTitle, style = MaterialTheme.typography.bodyMedium)
            CodeLines(resend.text)
        }
        if (action.reason.isNotBlank()) CardNote(l10n.t(Common.guideReason, mapOf("reason" to action.reason)))
        when (action.state) {
            "dismissed" -> CardNote(l10n.t(Common.guideDismissed))
            "stale" -> CardNote(l10n.t(if (resend != null) Common.guideResendStale else Common.guideSettingStale))
        }
    }
}

@Composable
private fun SettingLine(name: String, value: String) = Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
    Text(name, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    Text(value, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End)
}

/** The checks offered on one machine: the person ticks the ones they want, and Collect asks the machine. */
@Composable
internal fun CheckOfferCard(store: AssistantStore, id: String, offer: AssistantCheckOffer) {
    val l10n = LocalOrbitL10n.current
    val key = AssistantStore.offerKey(id, offer)
    if (key in store.closedOffers) return
    val machine = mapOf("machine" to offer.machine)
    if (offer.unavailable != null) {
        val outdated = offer.unavailable == "outdated"
        CardFrame(l10n.t(if (outdated) Common.guideMachineOutdated else Common.guideMachineOffline, machine), "assistant-offer:${offer.unavailable}") {
            CardNote(l10n.t(if (outdated) Common.guideMachineOutdatedDetail else Common.guideMachineOfflineDetail))
        }
        return
    }
    var chosen by rememberSaveable(key) { mutableStateOf(offer.items.filter { it.selected }.map { it.key }) }
    val busy = store.pressing[key] == true
    CardFrame(l10n.t(Common.guideCheckMachine, machine), "assistant-offer", error = store.failures[key], actions = {
        QuietButton(l10n.t(Common.cancel), !busy, "assistant-offer-cancel") { store.closedOffers += key }
        MainButton(l10n.t(if (busy) Common.guideAsking else Common.guideCollect), !busy && chosen.isNotEmpty(), "assistant-collect") {
            store.collect(id, offer, offer.items.filter { it.key in chosen })
        }
    }) {
        CardNote(l10n.t(Common.guideCheckMachineDesc, machine))
        val group = l10n.t(Common.guideChecksOn, machine)
        Column(Modifier.semantics { contentDescription = group }) {
            offer.items.forEach { item ->
                val on = item.key in chosen
                Row(Modifier.fillMaxWidth().toggleable(on, enabled = !busy, role = Role.Checkbox) { chosen = if (it) chosen + item.key else chosen - item.key }
                    .padding(vertical = 8.dp).testTag("assistant-check-item:${item.name}"), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Checkbox(on, onCheckedChange = null, enabled = !busy)
                    Column(Modifier.weight(1f)) {
                        Text(item.label, style = MaterialTheme.typography.bodyMedium)
                        if (item.note.isNotBlank()) CardNote(item.note)
                    }
                }
            }
        }
        CardNote(l10n.t(Common.guideCollectPrivacy))
    }
}

/** One collection: waiting on the machine, collected and read before it is sent, or sent. Only Send to the assistant sends it. */
@Composable
internal fun CheckCard(store: AssistantStore, id: String, check: AssistantCheck, busy: Boolean) {
    val l10n = LocalOrbitL10n.current
    val pressing = store.pressing[check.id] == true
    val error = store.failures[check.id]
    val said = mapOf("machine" to check.machine, "time" to AssistantLogic.saidAt(check.collectedAt, Instant.now(), l10n))
    when (check.state) {
        "collecting" -> CardFrame(l10n.t(Common.guideCheckMachine, mapOf("machine" to check.machine)), "assistant-check:collecting", error = error,
            actions = { QuietButton(l10n.t(Common.cancel), !pressing, "assistant-check-discard") { store.discardChecks(id, check.id) } }) {
            Row(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                CardNote(l10n.t(Common.guideCollecting, mapOf("machine" to check.machine)))
            }
        }
        "collected" -> Column(Modifier.testTag("assistant-check:collected"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            CardNote(l10n.t(Common.guideChecksCollected, said))
            CardBox {
                CheckResults(check.results)
                error?.let { AssistantError(it, Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) }
                CardFoot {
                    QuietButton(l10n.t(Common.guideDiscard), !pressing, "assistant-check-discard") { store.discardChecks(id, check.id) }
                    MainButton(l10n.t(Common.guideSendChecks), !pressing && !busy, "assistant-check-send") { store.sendChecks(id, check.id) }
                }
            }
        }
        // Sent: one quiet line (the board's "✓ …"), and what went under View.
        else -> Column(Modifier.testTag("assistant-check:sent"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            var open by rememberSaveable(check.id) { mutableStateOf(false) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(painterResource(R.drawable.ic_check), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                CardNote(l10n.t(Common.guideChecksSent, said), Modifier.weight(1f))
                LinkButton(l10n.t(if (open) Common.guideHide else Common.guideView), true, "assistant-check-view") { open = !open }
            }
            if (open) CardBox { CheckResults(check.results) }
        }
    }
}

@Composable
private fun CheckResults(results: List<AssistantCheckResult>) = results.forEachIndexed { i, result ->
    key(result.key) {
        if (i > 0) HorizontalDivider(color = assistantTones().line)
        CheckResult(result)
    }
}

/** One collected check: its name, the line that says most, and the whole of it under View. */
@Composable
private fun CheckResult(result: AssistantCheckResult) {
    val l10n = LocalOrbitL10n.current
    var open by rememberSaveable { mutableStateOf(false) }
    val log = result.name == "runner-log"
    val lines = when { result.refused != null -> emptyList(); log -> result.lines; else -> AssistantLogic.factLines(result.facts) }
    Column(Modifier.testTag("assistant-result:${result.name}")) {
        // View stands on the name's own line, at the top of the row.
        Row(Modifier.padding(start = 14.dp, end = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f).alignByBaseline().padding(vertical = 10.dp)) {
                Text(if (log && result.refused == null) l10n.t(Common.guideLogLines, mapOf("label" to result.label, "count" to lines.size)) else result.label,
                    style = MaterialTheme.typography.bodyMedium)
                CardNote(result.refused ?: if (log) lines.lastOrNull() ?: l10n.t(Common.guideNoLines) else lines.joinToString(" · ").ifEmpty { l10n.t(Common.guideNothingFound) })
            }
            if (lines.isNotEmpty()) NoteLink(l10n.t(if (open) Common.guideHide else Common.guideView), true, "assistant-result-view:${result.name}", Modifier.alignByBaseline()) { open = !open }
        }
        if (open) Box(Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp)) { CodeLines(lines.joinToString("\n")) }
    }
}

// ── Send feedback ───────────────────────────────────────────────────────────────────────────────────────────────────

@Composable
internal fun FeedbackCard(store: AssistantStore, id: String, card: AssistantFeedback, cards: List<AssistantFeedback>, page: String?, view: ViewImages) {
    val edit = store.report(card)
    when {
        card.state == "sent" -> SentFeedback(store, id, card, view)
        edit.closed -> {}
        AssistantLogic.foldsDraft(card, cards, edit.opened) -> EarlierDraft("assistant-feedback") { store.editReport(card) { it.copy(opened = true) } }
        else -> OfferedFeedback(store, id, card, page, view)
    }
}

@Composable
private fun kindName(kind: String) = LocalOrbitL10n.current.t(if (kind == "request") Common.feedbackRequest else Common.feedbackBug)

private fun statusName(status: String, l10n: OrbitL10n) = when (status) {
    "new" -> l10n.t(Common.feedbackStatusNew)
    "planned" -> l10n.t(Common.feedbackStatusPlanned)
    "resolved" -> l10n.t(Common.feedbackStatusResolved)
    "declined" -> l10n.t(Common.feedbackStatusDeclined)
    else -> status
}

/** The headings the server writes in a report, drawn as small grey labels where they stand; the sender's language may be another than the reader's. */
private val REPORT_HEADINGS = listOf(Server.feedbackDid, Server.feedbackHappened, Server.feedbackExpected, Server.feedbackWhere, Server.feedbackOften,
    Server.feedbackDifficulty, Server.feedbackWish)

@Composable
private fun ReportText(report: String) {
    val l10n = LocalOrbitL10n.current
    val headings = remember(l10n) { REPORT_HEADINGS.flatMap { listOf(l10n.t(it), OrbitL10n(UiLanguage.EN).t(it)) }.toSet() }
    // The web's layout: a small grey label over each section, and a short gap for the empty line between two.
    Column {
        report.split("\n").forEach { line ->
            when {
                line.isEmpty() -> Spacer(Modifier.height(6.dp))
                line in headings -> Text(line, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> Text(line, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

/** One line in place of a draft the conversation has a later card for. */
@Composable
private fun EarlierDraft(tag: String, show: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val line = MaterialTheme.colorScheme.outline.copy(alpha = 0.6f)
    Row(Modifier.fillMaxWidth().drawBehind {
        drawRoundRect(line, cornerRadius = CornerRadius(16.dp.toPx()), style = Stroke(1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx()))))
    }.padding(start = 14.dp, end = 4.dp).testTag("$tag:earlier"), verticalAlignment = Alignment.CenterVertically) {
        CardNote(l10n.t(Common.feedbackEarlierDraft), Modifier.weight(1f))
        LinkButton(l10n.t(Common.feedbackEarlierShow), true, "$tag-earlier-show", show)
    }
}

/** The report the assistant drafted: the person reads it and what goes with it, may edit it, and confirms before anything is sent. */
@Composable
private fun OfferedFeedback(store: AssistantStore, id: String, card: AssistantFeedback, page: String?, view: ViewImages) {
    val l10n = LocalOrbitL10n.current
    val edit = store.report(card)
    val busy = store.pressing[card.id] == true
    val error = store.failures[card.id]
    val images = card.attachmentIds.filterNot { it in edit.leftOut }
    CardFrame(l10n.t(Common.feedbackHead), "assistant-feedback:offered", tag = { CardTag(l10n.t(Common.feedbackDrafted)) }, error = error, actions = {
        QuietButton(l10n.t(Common.dismiss), !busy, "assistant-feedback-dismiss") { store.editReport(card) { it.copy(closed = true) } }
        QuietButton(l10n.t(if (edit.editing) Common.done else Common.edit), !busy && !(edit.editing && edit.empty), "assistant-feedback-edit") {
            store.editReport(card) { it.copy(editing = !it.editing) }
        }
        MainButton(l10n.t(if (error != null) Common.feedbackTryAgain else Common.feedbackSend), !busy && card.receivable && !edit.empty, "assistant-feedback-send") {
            store.sendReport(id, card, page != null)
        }
    }) {
        if (edit.editing) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("bug", "request").forEach { kind -> FilterChip(edit.kind == kind, { store.editReport(card) { it.copy(kind = kind) } }, { Text(kindName(kind)) }, enabled = !busy) }
            }
            OutlinedTextField(edit.title, { text -> store.editReport(card) { it.copy(title = text.take(AssistantLogic.FEEDBACK_TITLE_CHARS)) } },
                Modifier.fillMaxWidth().testTag("assistant-feedback-title"), readOnly = busy, label = { Text(l10n.t(Common.feedbackTitleAria)) })
            OutlinedTextField(edit.report, { text -> store.editReport(card) { it.copy(report = text.take(AssistantLogic.FEEDBACK_REPORT_CHARS)) } },
                Modifier.fillMaxWidth().testTag("assistant-feedback-report"), readOnly = busy, label = { Text(l10n.t(Common.feedbackReportAria)) }, minLines = 4, maxLines = 16)
        } else {
            Text(l10n.t(Common.feedbackSentLine, mapOf("kind" to kindName(edit.kind), "title" to edit.title)), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            ReportText(edit.report)
        }
        AssistantImages(store, images, view, remove = { image -> if (!busy) store.editReport(card) { it.copy(leftOut = it.leftOut + image) } })
        HorizontalDivider(color = assistantTones().line)
        Text(l10n.t(if (card.receivable) Common.feedbackGoesToAdmins else Common.feedbackNoAdmin), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
        CardNote(l10n.t(Common.feedbackSendsYou))
        if (page != null) Row(Modifier.fillMaxWidth().toggleable(edit.includePage, enabled = !busy, role = Role.Checkbox) { on -> store.editReport(card) { it.copy(includePage = on) } }
            .heightIn(min = 40.dp).testTag("assistant-feedback-page"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Checkbox(edit.includePage, onCheckedChange = null, enabled = !busy)
            CardNote(l10n.t(Common.feedbackSendsPage, mapOf("page" to page)))
        }
        CardNote(l10n.t(if (images.isNotEmpty()) Common.feedbackSendsOnlyImages else Common.feedbackSendsOnly))
    }
}

/** A sent report: where it stands, its discussion with the newest last, where the person answers, and its words as they went. */
@Composable
private fun SentFeedback(store: AssistantStore, id: String, card: AssistantFeedback, view: ViewImages) {
    val l10n = LocalOrbitL10n.current
    var open by rememberSaveable(card.id) { mutableStateOf(false) }
    var all by rememberSaveable(card.id) { mutableStateOf(false) }
    // Which updates were unread when the card was drawn: their marks stay while the person reads.
    val fresh = remember(card.id) { mutableStateListOf<String>() }
    val unread = card.updates.filter { it.unread }.map { it.id }
    LaunchedEffect(unread) { fresh += unread - fresh.toSet() }
    val toSee = AssistantLogic.updateToSee(card)?.id
    var onScreen by remember(card.id) { mutableStateOf<String?>(null) }
    val sees = toSee != null && onScreen == toSee
    // Not in passing: a conversation is drawn at its top before it scrolls to its end.
    LaunchedEffect(toSee, sees) { if (sees) { delay(SEEN_MS); store.readUpdates(id, card) } }
    fun at(time: String?) = AssistantLogic.saidAt(time, Instant.now(), l10n)
    val (shown, earlier) = AssistantLogic.updates(card, fresh, all)
    val shape = RoundedCornerShape(16.dp)
    val line = assistantTones().line
    val shows = remember { BringIntoViewRequester() }
    // After the conversation has scrolled to its end, which it does as it opens.
    LaunchedEffect(store.wantedReport) { if (store.wantedReport == card.id) { repeat(4) { withFrameNanos {} }; shows.bringIntoView(); store.wantedReport = null } }
    Column(Modifier.fillMaxWidth().bringIntoViewRequester(shows).clip(shape).border(1.dp, line, shape).testTag("assistant-feedback:sent")) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(SAID_GAP)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Column(Modifier.weight(1f)) {
                    CardNote(l10n.t(if (card.feedback == "request") Common.feedbackYourRequest else Common.feedbackYourBug))
                    Text(card.title, Modifier.semantics { heading() }, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                }
                card.status?.let { StatusTag(it, Modifier.testTag("assistant-feedback-status"), sent = true) }
            }
            if (earlier > 0) RowLink(l10n.t(Common.feedbackEarlier, mapOf("count" to earlier)), true, "assistant-feedback-all") { all = true }
            shown.forEach { update ->
                key(update.id) {
                    val isNew = update.unread || update.id in fresh
                    // On screen: its middle is inside what the conversation's scrolling leaves visible.
                    Column(Modifier.fillMaxWidth().testTag("assistant-feedback-update").then(if (update.id == toSee) Modifier.onGloballyPositioned {
                        onScreen = update.id.takeIf { _ -> it.boundsInWindow().contains(it.localToWindow(it.size.center.toOffset())) }
                    } else Modifier), verticalArrangement = Arrangement.spacedBy(SAID_GAP)) {
                        update.note?.let { Said(update.sender, at(update.at), isNew, it) }
                        update.status?.let { StatusEvent(it, at(update.at), isNew && update.note == null) }
                    }
                }
            }
            if (card.receivable) ReplyBox(store, id, card)
        }
        HorizontalDivider(color = line)
        Column(Modifier.padding(start = 14.dp, end = 4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CardNote(l10n.t(Common.feedbackSentAt, mapOf("time" to at(card.sentAt))), Modifier.weight(1f))
                LinkButton(l10n.t(if (open) Common.feedbackHideSent else Common.feedbackShowSent), true, "assistant-feedback-show") { open = !open }
            }
            if (open) Column(Modifier.padding(end = 10.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ReportText(card.report); AssistantImages(store, card.attachmentIds, view)
            }
        }
    }
}

private val SAID_GAP = 10.dp
private const val SEEN_MS = 300L

/** Where a report stands; at the card's head, one nobody has decided on says that it was [sent]. */
@Composable
private fun StatusTag(status: String, modifier: Modifier = Modifier, sent: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val ink = when (status) {
        "planned" -> LocalOrbitColors.current.needsYou
        "resolved" -> LocalOrbitColors.current.success
        "new" -> if (sent) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Text(if (sent && status == "new") l10n.t(Common.feedbackSent) else statusName(status, l10n),
        modifier.background(ink.copy(alpha = 0.13f), CircleShape).padding(horizontal = 10.dp, vertical = 2.dp), fontSize = 12.sp, color = ink)
}

@Composable
private fun NewBadge() = Text(LocalOrbitL10n.current.t(Common.feedbackNew), Modifier.background(MaterialTheme.colorScheme.error, RoundedCornerShape(5.dp))
    .padding(horizontal = 6.dp).testTag("assistant-feedback-new"), fontSize = 11.sp, lineHeight = 17.sp, color = assistantTones().sheet)

/** One message of a report's discussion: who and when over the words, the [sender]'s in blue. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Said(sender: Boolean, time: String, isNew: Boolean, note: String) {
    val l10n = LocalOrbitL10n.current
    val blue = MaterialTheme.colorScheme.primary
    val line = assistantTones().line
    val shape = RoundedCornerShape(10.dp)
    Column(Modifier.fillMaxWidth().clip(shape).border(1.dp, if (sender) blue.copy(alpha = 0.35f) else line, shape).testTag("assistant-feedback-said:${if (sender) "you" else "admins"}")) {
        FlowRow(Modifier.fillMaxWidth().background(if (sender) blue.copy(alpha = 0.1f) else assistantTones().bubble.copy(alpha = 0.5f)).padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            Text(l10n.t(if (sender) Common.feedbackYou else Common.feedbackAdmins), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
            CardNote(time)
            if (isNew) NewBadge()
        }
        HorizontalDivider(color = if (sender) blue.copy(alpha = 0.2f) else line)
        Text(note, Modifier.padding(horizontal = 12.dp, vertical = 8.dp), style = MaterialTheme.typography.bodyMedium)
    }
}

/** A change of status in the discussion: one line of it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StatusEvent(status: String, time: String, isNew: Boolean) {
    val dot = when (status) {
        "planned" -> LocalOrbitColors.current.needsYou
        "resolved" -> LocalOrbitColors.current.success
        "declined" -> MaterialTheme.colorScheme.outline
        else -> MaterialTheme.colorScheme.primary
    }
    FlowRow(Modifier.fillMaxWidth().drawBehind { drawCircle(dot, 4.dp.toPx(), Offset(6.dp.toPx(), size.height / 2)) }.padding(start = 18.dp).testTag("assistant-feedback-event"),
        horizontalArrangement = Arrangement.spacedBy(7.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        CardNote(LocalOrbitL10n.current.t(Common.feedbackMarkedAs))
        StatusTag(status)
        CardNote(time)
        if (isNew) NewBadge()
    }
}

/** Where the person answers on their report: one line until it is used. */
@Composable
private fun ReplyBox(store: AssistantStore, id: String, card: AssistantFeedback) {
    val l10n = LocalOrbitL10n.current
    val text = store.replyText(card)
    val busy = store.pressing[card.id] == true
    val error = store.failures[card.id]
    var focused by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val box = remember { BringIntoViewRequester() }
    val open = focused || text.isNotEmpty()
    // The whole box stays above the keyboard as it comes up, its button too.
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(focused, keyboard) { if (focused) { withFrameNanos {}; box.bringIntoView() } }
    DisposableEffect(card.id) { onDispose { if (store.answering == card.id) store.answering = null } }
    // Sent: the keyboard would cover the reply in the list.
    var sending by remember { mutableStateOf(false) }
    LaunchedEffect(busy) { if (busy) sending = true else if (sending) { sending = false; if (store.replyText(card).isEmpty()) focus.clearFocus() } }
    val shape = RoundedCornerShape(10.dp)
    val style = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface)
    val name = l10n.t(Common.feedbackReplyAria)
    Column(Modifier.fillMaxWidth().bringIntoViewRequester(box).border(1.dp, if (focused) MaterialTheme.colorScheme.primary else assistantTones().line, shape).padding(horizontal = 12.dp)) {
        BasicTextField(text, { store.writeReply(card, it) }, Modifier.fillMaxWidth().onFocusChanged {
            focused = it.isFocused
            if (it.isFocused) store.answering = card.id else if (store.answering == card.id) store.answering = null
        }.semantics { contentDescription = name }.testTag("assistant-feedback-reply"), readOnly = busy, textStyle = style,
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary), minLines = if (open) 2 else 1, maxLines = if (open) 8 else 1,
            decorationBox = { inner ->
                Box(Modifier.heightIn(min = 44.dp).padding(vertical = 11.dp)) {
                    if (text.isEmpty()) Text(l10n.t(Common.feedbackReplyPlaceholder), style = style, color = assistantTones().hint)
                    inner()
                }
            })
        error?.let { AssistantError(it) }
        if (open) Row(Modifier.padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CardNote(l10n.t(Common.feedbackReplyHint), Modifier.weight(1f))
            MainButton(l10n.t(Common.feedbackReply), !busy && text.isNotBlank(), "assistant-feedback-reply-send") { store.reply(id, card) }
        }
    }
}

// ── A reply to a report ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A reply to a report that the assistant drafted (web GuideReply.tsx): the person reads it and which report it goes to, picks that where
 * it was not clear, and confirms. Nothing is sent before.
 */
@Composable
internal fun ReplyCard(store: AssistantStore, id: String, card: AssistantReply, cards: List<AssistantReply>) {
    val edit = store.replyEdit(card)
    val report = card.report ?: edit.picked
    when {
        card.state == "sent" -> SentReply(store, card)
        card.state != "offered" || edit.closed -> {}
        AssistantLogic.foldsReply(card, cards, edit.opened) -> EarlierDraft("assistant-reply") { store.editReply(card) { it.copy(opened = true) } }
        report == null -> ReplyChoices(card.choices) { choice -> store.editReply(card) { it.copy(picked = choice) } }
        else -> OfferedReply(store, id, card, edit, report)
    }
}

@Composable
private fun OfferedReply(store: AssistantStore, id: String, card: AssistantReply, edit: ReplyEdit, report: AssistantReplyReport) {
    val l10n = LocalOrbitL10n.current
    val busy = store.pressing[card.id] == true
    val error = store.failures[card.id]
    val empty = edit.note.isBlank()
    CardFrame(l10n.t(Common.feedbackReplyHead), "assistant-reply:offered", tag = { CardTag(l10n.t(Common.feedbackDrafted)) }, error = error, actions = {
        QuietButton(l10n.t(Common.feedbackReplyDiscard), !busy, "assistant-reply-discard") { store.editReply(card) { it.copy(closed = true) } }
        QuietButton(l10n.t(if (edit.editing) Common.done else Common.edit), !busy && !(edit.editing && empty), "assistant-reply-edit") {
            store.editReply(card) { it.copy(editing = !it.editing) }
        }
        MainButton(l10n.t(if (error != null) Common.feedbackTryAgain else Common.feedbackSend), !busy && !empty, "assistant-reply-send") { store.sendReply(id, card, report) }
    }) {
        CardNote(l10n.t(Common.feedbackReplyAbout, mapOf("title" to report.title)))
        if (edit.editing) OutlinedTextField(edit.note, { text -> store.editReply(card) { it.copy(note = text.take(AssistantLogic.FEEDBACK_REPLY_CHARS)) } },
            Modifier.fillMaxWidth().testTag("assistant-reply-note"), readOnly = busy, label = { Text(l10n.t(Common.feedbackReplyAria)) }, minLines = 4, maxLines = 16)
        else Text(edit.note, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun SentReply(store: AssistantStore, card: AssistantReply) {
    val l10n = LocalOrbitL10n.current
    CardFrame("✓ " + l10n.t(Common.feedbackReplySent), "assistant-reply:sent", ink = LocalOrbitColors.current.success,
        tag = { CardTag(AssistantLogic.saidAt(card.sentAt, Instant.now(), l10n)) },
        actions = card.report?.let { report -> { LinkButton(l10n.t(Common.feedbackReplyOpen), true, "assistant-reply-open") { store.showReport(report) } } }) {
        card.report?.let { CardNote(l10n.t(Common.feedbackReplyAbout, mapOf("title" to it.title))) }
        Text(card.note, style = MaterialTheme.typography.bodyMedium)
    }
}

/** The person's reports, where it is not clear which one the reply is about. */
@Composable
private fun ReplyChoices(choices: List<AssistantReplyReport>, pick: (AssistantReplyReport) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val shape = RoundedCornerShape(10.dp)
    Column(Modifier.fillMaxWidth().testTag("assistant-reply:choose"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        CardNote(l10n.t(Common.feedbackReplyWhich))
        choices.forEach { choice ->
            Column(Modifier.fillMaxWidth().clip(shape).border(1.dp, assistantTones().line, shape).clickable(role = Role.Button) { pick(choice) }
                .padding(horizontal = 14.dp, vertical = 10.dp).testTag("assistant-reply-choice")) {
                Text(choice.title, style = MaterialTheme.typography.bodyMedium)
                CardNote(statusName(choice.status, l10n))
            }
        }
    }
}

/** Images of a message or a report, by id: each opens full screen, and with [remove] can be left out. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AssistantImages(store: AssistantStore, ids: List<String>, view: ViewImages, remove: ((String) -> Unit)? = null) {
    if (ids.isEmpty()) return
    val l10n = LocalOrbitL10n.current
    val name = l10n.t(Sessions.composerMenuImage)
    val pages = ids.map { id -> ImageViewerPage(id, name, "image/png") { store.image(id) } }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ids.forEachIndexed { i, id ->
            key(id) {
                val thumb = attachmentThumb(StagedAttachment(id, name, "image/png", size = 1), store::image)
                Box(Modifier.size(56.dp)) {
                    Box(Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
                        .clickable(role = Role.Button) { view(pages, i) }.semantics { contentDescription = name }.testTag("assistant-image")) {
                        thumb?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
                    }
                    if (remove != null) Box(Modifier.align(Alignment.TopEnd).size(28.dp).clip(CircleShape).clickable(role = Role.Button) { remove(id) }
                        .testTag("assistant-image-remove"), contentAlignment = Alignment.Center) {
                        Box(Modifier.size(18.dp).background(Color.Black.copy(alpha = 0.55f), CircleShape), contentAlignment = Alignment.Center) {
                            Icon(painterResource(R.drawable.ic_close), l10n.t(Common.feedbackRemoveImage), Modifier.size(10.dp), tint = Color.White)
                        }
                    }
                }
            }
        }
    }
}
