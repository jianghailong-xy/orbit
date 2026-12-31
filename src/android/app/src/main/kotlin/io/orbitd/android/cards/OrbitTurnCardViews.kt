package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.personWords
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject

/**
 * Five more of Orbit's own turns, each drawn as the card it is (docs/mocks/orbit-turn-cards/; web `OrbitTurnCards.tsx`, OrbitKit
 * `OrbitTurnCardViews.swift`): Evidence to review, Evidence sent back, Question from a task run, Notice from a task run — built like
 * the review cards — and the opening of a session Orbit opened, which is one full-width line rather than a card. Nobody typed any of
 * them; the block the agent read folds at the foot.
 */
@Composable
internal fun OrbitTurnCardView(card: InteractionCard, event: RunEvent?, open: (String) -> Unit, undelivered: Boolean) {
    val field = card.key.substringAfterLast(':')
    val source = card.source
    val ts = event?.ts
    when (field) {
        "sessionOpening" -> { SessionOpeningLine(source, event, open); return }
        // A scheduled run's opening turn (docs/mocks/scheduled-run-opening-card): the run it starts, never the reader's bubble.
        "scheduledRun" -> { ScheduledRunCardView(card, event, open, undelivered); return }
        // The message telling a coordinator its project was started (board-4; OrbitKit `ProjectStartedCardView`).
        "projectStarted" -> { ProjectStartedCardView(card, event, open, undelivered); return }
        "evidenceReview" -> TurnCardFrame(
            tag = "turn-evidence-review",
            tone = if (OrbitTurnCards.evidenceReviewOpen(source)) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            icon = R.drawable.ic_doc_magnifier, head = OrbitTurnCards.evidenceToReview, ts = ts,
        ) {
            TaskTitle(source.text("title"), source.text("taskId"), open)
            Meta(OrbitTurnCards.evidenceReviewMeta(source))
            source.text("claim")?.takeIf { it.isNotBlank() }?.let { Claim("${card.key}:claim", it) }
            StateText(OrbitTurnCards.evidenceReviewState(source))
            if (OrbitTurnCards.evidenceReviewOpen(source)) source.text("runSessionId")?.let { OpenTaskSession(it, open) }
            if (undelivered) Undelivered()
            event?.let { BlockFold("${card.key}:told", it, OrbitTurnCards.sessionTold) }
        }
        "evidenceSendBack" -> TurnCardFrame(
            tag = "turn-evidence-sent-back", tone = LocalOrbitColors.current.needsYou,
            icon = R.drawable.ic_back, head = OrbitTurnCards.evidenceSentBack, ts = ts,
        ) {
            TaskTitle(source.text("title"), source.text("taskId"), open)
            val session = source.text("bySessionId").takeIf { source.text("by") == "SESSION" }
            Text(linked(OrbitTurnCards.sentBackPrefix(source), OrbitTurnCards.sentBackBy(source, LocalAccounts.current.reader), session?.let { "orbit-session:$it" }, open),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            source.text("note")?.takeIf { it.isNotBlank() }?.let { Quote("“$it”") }
            if (undelivered) Undelivered()
            event?.let { BlockFold("${card.key}:told", it, OrbitTurnCards.runTold) }
        }
        "runQuestion" -> TurnCardFrame(
            tag = "turn-run-question", tone = MaterialTheme.colorScheme.primary,
            icon = R.drawable.ic_question_bubble, head = OrbitTurnCards.questionFromRun, ts = ts,
        ) {
            val shown = liveRunQuestion(card)
            TaskTitle(OrbitTurnCards.runTaskTitle(shown), shown.text("taskId"), open)
            OrbitTurnCards.runQuestions(shown).forEach { question ->
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(question.text, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                    question.options.forEach { option ->
                        if (option.picked) Text("✓ ${option.label}", style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold))
                        else Text(option.label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    question.ownWords.forEach { words ->
                        Text("✓ “$words”", style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold))
                    }
                }
            }
            StateText(OrbitTurnCards.runQuestionState(shown, reader = LocalAccounts.current.reader))
            if (!OrbitTurnCards.answered(shown)) shown.text("runSessionId")?.let { OpenTaskSession(it, open) }
            if (undelivered) Undelivered()
            event?.let { BlockFold("${card.key}:told", it, OrbitTurnCards.coordinatorTold) }
        }
        "runNotice" -> TurnCardFrame(
            tag = "turn-run-notice", tone = MaterialTheme.colorScheme.onSurfaceVariant,
            icon = R.drawable.ic_bell, head = OrbitTurnCards.noticeFromRun, ts = ts,
        ) {
            TaskTitle(OrbitTurnCards.runTaskTitle(source), source.text("taskId"), open)
            source.text("message")?.takeIf { it.isNotBlank() }?.let { Quote("“$it”") }
            StateText(OrbitTurnCards.StateLine(OrbitTurnCards.noticeState))
            if (undelivered) Undelivered()
            event?.let { BlockFold("${card.key}:told", it, OrbitTurnCards.coordinatorTold) }
        }
        "taskFailure" -> {
            val openCard = OrbitTurnCards.taskFailureOpen(source)
            val icon = when (source.text("kind")) {
                "ACCEPTANCE_FAILED" -> R.drawable.ic_mark_failed
                "ACCEPTANCE_UNAVAILABLE" -> R.drawable.ic_warning
                "DISPATCH_REFUSED" -> R.drawable.ic_stop
                else -> R.drawable.ic_badge_exclamation
            }
            TurnCardFrame(
                tag = "turn-task-failure",
                tone = if (openCard) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.onSurfaceVariant,
                icon = icon,
                head = OrbitTurnCards.taskFailureHead(source),
                ts = ts,
            ) {
                val taskId = source.text("taskId").takeIf { source.text("state") != "DELETED" }
                TaskTitle(source.text("title"), taskId, open)
                Meta(OrbitTurnCards.taskFailureMeta(source))
                source.text("command")?.takeIf { it.isNotBlank() }?.let { cmd ->
                    Text(
                        text = "$ $cmd",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f), RoundedCornerShape(6.dp))
                            .padding(horizontal = 8.dp, vertical = 5.dp),
                    )
                }
                source.text("detail")?.takeIf { it.isNotBlank() }?.let { detail ->
                    if (source.text("kind") == "TASK_MARKED_FAILED") Quote("“$detail”")
                    else Claim("${card.key}:detail", detail)
                }
                StateText(OrbitTurnCards.taskFailureState(source))
                if (openCard) source.text("runSessionId")?.let { OpenTaskSession(it, open) }
                if (undelivered) Undelivered()
                event?.let { BlockFold("${card.key}:told", it, OrbitTurnCards.sessionTold) }
            }
        }
    }
}

/**
 * A task run's question as it stands now: its request's card ([OrbitTurnCards.runQuestionShown]), read only while the stored card names
 * no answerer, gated and refreshed as the session message's request state (`TranscriptCardView`). Unread or unreadable, the stored card.
 */
@Composable
private fun liveRunQuestion(card: InteractionCard): JsonObject {
    val stored = card.source
    val resources = LocalReaderResources.current
    val app = LocalContext.current.applicationContext as? OrbitApplication
    val live = app?.realtime?.state?.collectAsState()?.value
    val authorized = resources != null && live?.handle === resources.handle && live?.session?.id == resources.sessionId && live?.session?.fresh == true && live?.session?.accessDenied == false
    var request by remember(card.key) { mutableStateOf<JsonObject?>(null) }
    val requestId = stored.text("requestId").takeIf { !OrbitTurnCards.answered(stored) }
    LaunchedEffect(resources, requestId, authorized, live?.session?.snapshotReads) {
        if (!authorized || requestId == null) return@LaunchedEffect
        try { request = CardAuthority(resources!!.auth, resources.handle).get(listOf("session-requests", requestId)) as? JsonObject }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { }
    }
    return OrbitTurnCards.runQuestionShown(stored, request)
}

/** Whether a card is one of Orbit's turns this file draws — the five, a scheduled run's opening, and Project started: the row is then only that card (and the opening, only its line). */
internal fun isOrbitTurnCard(card: InteractionCard) =
    card.key.substringAfterLast(':') in setOf("evidenceReview", "evidenceSendBack", "runQuestion", "runNotice", "taskFailure", "sessionOpening", "scheduledRun", "projectStarted")

@Composable
private fun TurnCardFrame(tag: String, tone: Color, icon: Int, head: String, ts: String?, body: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.conversationCard().testTag(tag)
        .background(tone.copy(alpha = 0.08f), RoundedCornerShape(8.dp))
        .border(1.dp, tone.copy(alpha = 0.30f), RoundedCornerShape(8.dp))
        .padding(horizontal = 10.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(icon), null, Modifier.size(16.dp), tint = tone)
            Text(head, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = tone)
            ts?.let { OwnerReview.receiptTime(it) }?.let {
                Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        body()
    }
}

@Composable
private fun TaskTitle(title: String?, taskId: String?, open: (String) -> Unit) {
    Text(title.orEmpty(), Modifier.then(if (taskId != null) Modifier.clickable(role = Role.Button) { open("orbit-task:$taskId") } else Modifier),
        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
        color = if (taskId != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
}

/** [lead] then [target], the target a link onto [link] when there is one. */
@Composable
private fun linked(lead: String, target: String?, link: String?, open: (String) -> Unit) = buildAnnotatedString {
    append(lead)
    if (target == null) return@buildAnnotatedString
    if (link == null) { append(target); return@buildAnnotatedString }
    val style = TextLinkStyles(SpanStyle(color = MaterialTheme.colorScheme.primary))
    withLink(LinkAnnotation.Clickable(link, style) { open(link) }) { append(target) }
}

@Composable
private fun Meta(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Quote(text: String) = Text(text, Modifier.padding(start = 4.dp), style = MaterialTheme.typography.bodyMedium)

/** What the run claims, three lines until opened. */
@Composable
private fun Claim(tag: String, claim: String) {
    var all by rememberSaveable(tag) { mutableStateOf(false) }
    var overflows by remember(tag) { mutableStateOf(false) }
    Column(Modifier.testTag(tag), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(claim, Modifier.padding(start = 4.dp), style = MaterialTheme.typography.bodyMedium,
            maxLines = if (all) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis,
            onTextLayout = { if (!all) overflows = it.hasVisualOverflow })
        if (overflows || all) Text(if (all) OrbitTurnCards.showLess else OrbitTurnCards.showAll,
            Modifier.clickable(role = Role.Button) { all = !all }.padding(vertical = 4.dp),
            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
    }
}

@Composable
private fun StateText(line: OrbitTurnCards.StateLine) = Text(line.text, style = MaterialTheme.typography.bodySmall, color = when (line.tone) {
    OrbitTurnCards.Tone.WARNING -> LocalOrbitColors.current.needsYou
    OrbitTurnCards.Tone.SUCCESS -> LocalOrbitColors.current.success
    OrbitTurnCards.Tone.PLAIN -> MaterialTheme.colorScheme.onSurfaceVariant
})

@Composable
private fun OpenTaskSession(run: String, open: (String) -> Unit) =
    OutlinedButton(onClick = { open("orbit-session:$run") }, Modifier.heightIn(min = 48.dp)) { Text(LocalOrbitL10n.current.t(Sessions.approvalOpenTaskSession)) }

@Composable
private fun Undelivered() =
    Text(LocalOrbitL10n.current.t(Sessions.ownerAnswerUndelivered), style = MaterialTheme.typography.labelSmall, color = LocalOrbitColors.current.needsYou)

/** The block the agent read: the turn's own words, or — for a turn whose words are written in at delivery — the control plane's note,
 * which is then the whole turn. Folded under [heading]. */
private fun RunEvent.block(): String = personWords().ifBlank { fields.text("controlPlaneNote").orEmpty() }.trim()

@Composable
private fun BlockFold(tag: String, event: RunEvent, heading: String) {
    val text = event.block().takeIf { it.isNotBlank() } ?: return
    val l10n = LocalOrbitL10n.current
    var open by rememberSaveable(tag) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().padding(top = 4.dp).testTag(tag), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.clickable(role = Role.Button) { open = !open }.semantics { stateDescription = l10n.t(if (open) Sessions.trayExpanded else Sessions.trayCollapsed) }
            .padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("▸", Modifier.rotate(if (open) 90f else 0f).clearAndSetSemantics { }, color = secondary, style = MaterialTheme.typography.labelMedium)
            Text(heading, color = secondary, style = MaterialTheme.typography.bodySmall)
        }
        if (open) SelectionContainer {
            Text(text, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f), RoundedCornerShape(6.dp))
                .padding(8.dp).testTag("$tag:words"), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** The opening of a session Orbit opened: one grey line saying why, the target a link, the brief folded under Show brief. */
@Composable
private fun SessionOpeningLine(source: JsonObject, event: RunEvent?, open: (String) -> Unit) {
    var shown by rememberSaveable(event?.seq) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val (lead, target) = OrbitTurnCards.openingSentence(source)
    val link = OrbitTurnCards.openingLink(source)
    val brief = event?.block()?.takeIf { it.isNotBlank() }
    Column(Modifier.fillMaxWidth().testTag("turn-session-opening")
        .background(secondary.copy(alpha = 0.08f), RoundedCornerShape(10.dp))
        .border(1.dp, secondary.copy(alpha = 0.20f), RoundedCornerShape(10.dp))
        .padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(R.drawable.ic_info), null, Modifier.size(16.dp), tint = secondary)
            Text(linked(lead, target, link, open), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = secondary)
            if (brief != null) Text(if (shown) OrbitTurnCards.hideBrief else OrbitTurnCards.showBrief,
                Modifier.clickable(role = Role.Button) { shown = !shown }.padding(vertical = 4.dp).testTag("turn-session-opening:toggle"),
                style = MaterialTheme.typography.labelMedium, color = secondary)
        }
        OrbitTurnCards.openingMention(source)?.let { Quote("“$it”") }
        if (shown && brief != null) SelectionContainer {
            Text(brief, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f), RoundedCornerShape(6.dp))
                .padding(8.dp).testTag("turn-session-opening:brief"), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
    }
}
