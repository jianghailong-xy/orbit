package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.SessionMessageBubble
import io.orbitd.android.reader.SteerDelivery
import io.orbitd.android.reader.WorkflowFinishedStripView
import io.orbitd.android.reader.personWords
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Composable
internal fun TranscriptCardView(card: InteractionCard, open: (String) -> Unit, event: RunEvent? = null) {
    val ts = event?.ts
    val l10n = LocalOrbitL10n.current
    // A review's two turns are drawn as their own cards (A08-1), not as a list of their fields.
    if (card.family == CardFamily.REVIEW && (card.key.endsWith(":confirmationReviewRequest") || card.key.endsWith(":confirmationReturn"))) {
        ReviewTurnCard(card, ts, open); return
    }
    // So are the owner's answers handed to the reviewer once they confirmed (contract §7 Q5): "You confirmed", never the reader's bubble.
    if (card.family == CardFamily.REVIEW && card.key.endsWith(":confirmationAnswers")) {
        val delivery = event?.turnId?.let { LocalSteerDeliveries.current[it] } ?: event?.fields?.text("delivery")
        YouConfirmedCard(card, event, open, undelivered = delivery == "failed" || delivery == "unconfirmed"); return
    }
    // Five more of Orbit's own turns (docs/mocks/orbit-turn-cards/): Evidence to review, Evidence sent back, a task run's question and
    // notice, and the opening of a session Orbit opened — each its own card, never a list of its fields or the reader's bubble.
    if (isOrbitTurnCard(card)) {
        val delivery = event?.turnId?.let { LocalSteerDeliveries.current[it] } ?: event?.fields?.text("delivery")
        OrbitTurnCardView(card, event, open, undelivered = delivery == "failed" || delivery == "unconfirmed"); return
    }
    // A SubAgent's end draws nothing: its card is the end (docs/mocks/subagent-card-and-end-line, web `Transcript.tsx`).
    if (card.family == CardFamily.BACKGROUND && card.key.endsWith(":subagent")) return
    // An Orbit workflow's end is its strip (board docs/mocks/subagent-workflow part 4 ②). Anything else the note carried draws its own
    // line after it, and the agent's answer follows as its own reply.
    if (card.family == CardFamily.BACKGROUND && card.key.endsWith(":workflow")) {
        WorkflowFinished.parse(card.source.text("note"))?.let { WorkflowFinishedStripView(it) }
        return
    }
    // A wakeup coming due is a line in the agent's stream (A08-11), not a card of fields. A background job's end, new output or stall
    // draws nothing (board C1): like a SubAgent, the job is one card from start to end (reader `JobCardView`, joined by job id).
    if (card.family == CardFamily.BACKGROUND && card.key.endsWith(":wake")) {
        val wakeups = BgJob.wakeupsOnly(card.source) ?: return
        val fields = event?.fields
        val delivery = event?.turnId?.let { LocalSteerDeliveries.current[it] } ?: fields?.text("delivery")
        val undelivered = delivery == "failed"
        BackgroundWakeLine(wakeups, ts, SteerDelivery.receipt(fields?.get("steer") == JsonPrimitive(true), delivery, undelivered, l10n), undelivered)
        return
    }
    // So is a turn a watch queued (A08-14): the same grammar, the watch's own words.
    if (card.family == CardFamily.BACKGROUND && card.key.endsWith(":watch")) {
        val delivery = event?.turnId?.let { LocalSteerDeliveries.current[it] } ?: event?.fields?.text("delivery")
        WatchWakeLine(card.source, ts, open, undelivered = delivery == "failed")
        return
    }
    // The owner's answer handed to the coordinator is one line that opens to the words the agent read, not a card of fields.
    if (card.key.endsWith(":ownerAnswer")) {
        OwnerAnswerLineView(card, event, openLink = open); return
    }
    // So is a fact told to this session — the coordinator told of one, or the answer to its criteria proposal: its sentence, then when it
    // was sent, opening to the words the agent read.
    if (card.key.endsWith(":coordinatorDelivery")) {
        CoordinatorDeliveryLineView(card, event, open); return
    }
    // A failed landing handed to this task's own session (revision 42, board docs/mocks/landing-fix-own-session ② b) is its own card.
    if (card.key.endsWith(":landingFix")) {
        LandingFixCardView(card, event); return
    }
    // An exception item delivered to the coordinator is its own card, pointing at the item's card (board card-ui-polish ②).
    if (card.key.endsWith(":openItemDelivery")) {
        OpenItemDeliveryCardView(card, event, open); return
    }
    // Another session's message is a bubble on the left (docs/mocks/session-message-bubble), queued or not.
    if (card.key.endsWith(":sessionMessage")) {
        SessionMessageBubble(card.source, event, open); return
    }
    // Every card of the conversation ends at its one width (ConversationCardWidth), as the message bubble beside them does.
    Surface(Modifier.conversationCard(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.secondaryContainer) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(card.title, style = MaterialTheme.typography.titleSmall)
            Text(l10n.t(Sessions.transcriptRecordedByOrbit), style = MaterialTheme.typography.labelSmall)
            CardFields(card.source, listOf("title", "projectTitle", "fromTitle", "preview", "requestPreview", "description", "acceptanceCriteria",
                "completionCriterion", "reason", "problems", "report", "dueAt", "branch", "sha", "task", "files", "check", "failure", "settings",
                "differsFromRequest", "startedAt", "outcome", "replyOptionLabel", "replyText", "excerpt", "closeReason", "closedAt", "status", "command", "outputTail", "progress", "state", "generation", "changedTargets", "jobs", "wakeups"), open)
            listOf("fromSessionId" to Sessions.transcriptOpenSenderSession, "runSessionId" to Sessions.approvalOpenTaskSession,
                "reviewerSessionId" to Sessions.transcriptOpenReviewerSession).forEach { (field, label) ->
                card.source.text(field)?.let { LinkButton(l10n.t(label), "orbit-session:$it", open) }
            }
            if (card.source.text("taskId") != null || card.source.text("projectId") != null) {
                Text(l10n.t(Sessions.transcriptNotConnected), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/**
 * The ended questions this conversation draws — its rail's records — and the turns of it that hand their answers to the coordinator, each
 * by item in one spelling, whichever each read was served ([key]; web `AnsweredQuestionsCtx`, `answeredItemKey`, `answersHandedOver`).
 * Such a turn draws its question's record in its own place (`OwnerAnswerLineView`), so the rail leaves that record out
 * ([leftToItsTurn]), and the record, unfolded, folds what the coordinator was told at its foot ([told]).
 */
internal class AnsweredQuestions(records: List<InteractionCard>, turns: List<RunEvent>) {
    private val records = records.filter { it.family == CardFamily.QUESTION_RECORD }.associateBy { key(it.objectId) }
    private val turns = turns.mapNotNull { turn -> OwnerAnswerLine.question(turn)?.let { key(it) to turn } }.toMap()

    /** The record the turn handing over [answer] draws in its place, when this conversation holds it. */
    fun record(answer: JsonObject): InteractionCard? = OwnerAnswerLine.question(answer)?.let { records[key(it)] }

    /** Whether a turn of this conversation draws [card] in its own place. */
    fun leftToItsTurn(card: InteractionCard) = card.family == CardFamily.QUESTION_RECORD && key(card.objectId).let { it in turns && it in records }

    /** The turn that told the coordinator [card]'s answer, the newest where several did. */
    fun told(card: InteractionCard): RunEvent? = if (leftToItsTurn(card)) turns[key(card.objectId)] else null

    private companion object { fun key(itemId: String) = ObjectId.canonical(itemId) ?: itemId }
}

/** The conversation's [AnsweredQuestions]; none outside a conversation, where every such turn is its line. */
internal val LocalAnsweredQuestions = compositionLocalOf<AnsweredQuestions?> { null }

/**
 * The project start confirmation (`startedWith != null`) paired with any `CONFIRMATION` project-start turn in this
 * conversation (`ProjectStarted.confirmationProject`), matched by canonical project id ([key]; web
 * `StartConfirmationCtx` / `startConfirmationHandedOver`, OrbitKit `StartConfirmationContext`). When such a turn is
 * present, `ProjectStartedCardView` folds `What this confirmed · N criteria` inline and the rail omits the duplicate
 * `Decision recorded` start receipt ([leftToItsTurn]). Later re-confirmations (`startedWith == null`) and conversations
 * without a start turn keep the receipt as usual.
 */
internal class StartConfirmations(cards: List<InteractionCard>, turns: List<RunEvent>) {
    private val receipts = cards
        .filter { it.key.startsWith("receipt:") && it.family == CardFamily.ACCEPTANCE && StartReceipt.isStart(it.source) }
        .associateBy { key(it.objectId) }
    private val startedProjects = turns.mapNotNull { ProjectStarted.confirmationProject(it)?.let(::key) }.toSet()

    /** The start confirmation record to fold into [started], or null when [started] is not a CONFIRMATION start or none matches. */
    fun confirmationFor(started: ProjectStarted): JsonObject? =
        if (started.by == "CONFIRMATION") receipts[key(started.projectId)]?.source else null

    /** Whether a `CONFIRMATION` start turn in this conversation folds [card]'s confirmed criteria itself. */
    fun leftToItsTurn(card: InteractionCard): Boolean =
        card.key.startsWith("receipt:") && card.family == CardFamily.ACCEPTANCE &&
            StartReceipt.isStart(card.source) && key(card.objectId).let { it in startedProjects && it in receipts }

    private companion object { fun key(projectId: String) = ObjectId.canonical(projectId) ?: projectId }
}

/** The conversation's [StartConfirmations]; none outside a conversation. */
internal val LocalStartConfirmations = compositionLocalOf<StartConfirmations?> { null }

/**
 * The owner's answer handed to the coordinator (`OwnerAnswerLine`). Where the conversation holds the question it answers, the turn is that
 * question's own card, Answered, and nothing else (docs/mocks/owner-answer-sent-card/merged.html): the owner reads Answered as "the agent
 * has my answer", so a line under it said so twice. Drawn here, where the coordinator was handed the answer, the card is dashed and says so
 * while the turn still waits on the queue ([queued]), says when its delivery went unconfirmed, and unfolded in place it folds the words the
 * agent read at its foot.
 *
 * Otherwise — a Not yet… to a request to record the project done, which has no card, or a question the conversation does not hold — it is
 * one line, "Sent to the coordinator · 08:29" — the pill a revision handed to its coordinator leaves (`SentToCoordinatorLine`) — in place of
 * the owner's own bubble, which asked the question a second time in the reader's name. Pressing it opens the words the agent read (web
 * `OwnerAnswerLine.tsx`, iOS `OwnerAnswerLineView`).
 */
@Composable
internal fun OwnerAnswerLineView(card: InteractionCard, event: RunEvent?, queued: Boolean = false, openLink: (String) -> Unit = {}) {
    var open by rememberSaveable(card.key) { mutableStateOf(false) }
    val l10n = LocalOrbitL10n.current
    val undelivered = event?.fields?.text("delivery") in setOf("failed", "unconfirmed")
    val answered = LocalAnsweredQuestions.current
    val record = answered?.record(card.source)
    if (answered != null && record != null) {
        Box(Modifier.conversationCard().testTag(card.key)) {
            QuestionRecordCard(record, queued = queued && !undelivered, notice = l10n.t(Sessions.ownerAnswerUndelivered).takeIf { undelivered },
                told = event, open = openLink)
        }
        return
    }
    val tone = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().testTag(card.key), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceVariant)
            .clickable(onClickLabel = l10n.t(Sessions.ownerAnswerTold)) { open = true }.padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("→", Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.labelMedium, color = tone)
            Text(OwnerAnswerLine.line(card.source, l10n = l10n), style = MaterialTheme.typography.labelMedium, color = tone)
            Text("›", Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.labelMedium, color = tone)
        }
        if (undelivered) Text(l10n.t(Sessions.ownerAnswerUndelivered), style = MaterialTheme.typography.labelSmall, color = LocalOrbitColors.current.needsYou)
    }
    if (open) OwnerAnswerTold(card, event) { open = false }
}

/** What the coordinator was told: the line it was sent as, then its words verbatim. */
@Composable
private fun OwnerAnswerTold(card: InteractionCard, event: RunEvent?, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = event?.personWords().orEmpty()
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
            Column(Modifier.padding(12.dp).verticalScroll(rememberScrollState()).testTag("${card.key}:told"),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(l10n.t(Sessions.ownerAnswerTold), style = MaterialTheme.typography.titleSmall)
                    TextButton(onClick = close) { Text(l10n.t(Common.close)) }
                }
                Text(OwnerAnswerLine.line(card.source, l10n = l10n), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                SelectionContainer { Text(words, style = MaterialTheme.typography.bodyMedium) }
            }
        }
    }
}

/**
 * A fact told to this session (`CoordinatorDeliveryLine`): one line — the fact's sentence, then "Sent to the coordinator · 08:29" — in
 * place of the owner's own bubble, which filled the screen with protocol written for the agent (web `CoordinatorDeliveryLine.tsx`, iOS
 * `CoordinatorDeliveryLineView`). The owner's answer's pill (`OwnerAnswerLineView`): the sentence gives way with an ellipsis and the
 * time does not; at a phone's width the two take a row each, the sentence first. Pressing it opens the words
 * the agent read, with the task the fact names a press away. Unconfirmed, it says so in every Orbit card's words, and nothing of it goes
 * back to the composer: nobody typed it. Where this conversation is not the project's coordinator — the owner's answer to a criteria
 * proposal a task's run filed — the line says "Sent to this session" and opens to "What this session was told".
 */
@Composable
internal fun CoordinatorDeliveryLineView(card: InteractionCard, event: RunEvent?, open: (String) -> Unit) {
    val delivery = remember(card.source) { CoordinatorDeliveryLine.parse(card.source) } ?: return
    var shown by rememberSaveable(card.key) { mutableStateOf(false) }
    val l10n = LocalOrbitL10n.current
    val state = event?.turnId?.let { LocalSteerDeliveries.current[it] } ?: event?.fields?.text("delivery")
    val undelivered = state in setOf("failed", "unconfirmed")
    val orbit = LocalOrbitColors.current
    val attention = delivery.kind == "NOBODY_HAS_THIS" || delivery.kind == "EVIDENCE_UNDECIDED"
    val tone = if (attention) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant
    // A phone's width, as the web's `@media (max-width: 600px)` reads it: the window's, not the row's.
    val phone = LocalConfiguration.current.screenWidthDp < 600
    val pillShape = if (phone) RoundedCornerShape(12.dp) else RoundedCornerShape(50)
    val pillBg = if (attention) orbit.needsYou.copy(alpha = 0.10f) else MaterialTheme.colorScheme.surfaceVariant
    val pillBorder = if (attention) orbit.needsYou.copy(alpha = 0.35f) else MaterialTheme.colorScheme.outline.copy(alpha = 0.22f)
    val sentence = CoordinatorDeliveryLine.sentence(delivery, l10n)
    val sent = CoordinatorDeliveryLine.sent(delivery, l10n = l10n)
    Column(Modifier.fillMaxWidth().testTag(card.key), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row((if (phone) Modifier.fillMaxWidth() else Modifier).clip(pillShape)
            .background(pillBg)
            .border(1.dp, pillBorder, pillShape)
            .clickable(onClickLabel = CoordinatorDeliveryLine.told(delivery, l10n)) { shown = true }.padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (attention) "⚠" else "→", Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.labelMedium,
                color = if (attention) orbit.needsYou else tone)
            if (phone) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(sentence, Modifier.testTag("${card.key}:sentence"), style = MaterialTheme.typography.labelMedium, color = tone,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(sent, Modifier.testTag("${card.key}:sent"), style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.outline, maxLines = 1, softWrap = false)
                }
            } else {
                Text(sentence, Modifier.weight(1f, fill = false).testTag("${card.key}:sentence"), style = MaterialTheme.typography.labelMedium,
                    color = tone, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("·", Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.outline)
                Text(sent, Modifier.testTag("${card.key}:sent"), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.outline, maxLines = 1, softWrap = false)
            }
            Text("›", Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.labelMedium, color = tone)
        }
        if (undelivered) Text(l10n.t(Sessions.ownerAnswerUndelivered), style = MaterialTheme.typography.labelSmall, color = LocalOrbitColors.current.needsYou)
    }
    if (shown) CoordinatorDeliveryTold(card, delivery, event, open) { shown = false }
}

/** What the coordinator — or this session — was told: the line it was sent as, its words verbatim, and the task. */
@Composable
private fun CoordinatorDeliveryTold(card: InteractionCard, delivery: CoordinatorDelivery, event: RunEvent?, open: (String) -> Unit,
    close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = event?.personWords().orEmpty()
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
            Column(Modifier.padding(12.dp).verticalScroll(rememberScrollState()).testTag("${card.key}:told"),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(CoordinatorDeliveryLine.told(delivery, l10n), style = MaterialTheme.typography.titleSmall)
                    TextButton(onClick = close) { Text(l10n.t(Common.close)) }
                }
                Text(CoordinatorDeliveryLine.sentence(delivery, l10n), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(CoordinatorDeliveryLine.sent(delivery, l10n = l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.outline)
                SelectionContainer { Text(words, style = MaterialTheme.typography.bodyMedium) }
                delivery.task?.let { task ->
                    TextButton(onClick = { close(); open("orbit-task:${task.id}") }, Modifier.testTag("${card.key}:task")) {
                        Text(l10n.t(Sessions.messageItsTask))
                    }
                }
            }
        }
    }
}
