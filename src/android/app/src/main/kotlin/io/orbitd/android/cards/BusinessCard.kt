package io.orbitd.android.cards

import io.orbitd.android.core.teams.CardDecider
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.LocalTranslation
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.Saver
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.schedule.StartWhenCardLines
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.teams.AnswersToStrip
import io.orbitd.android.teams.CardWhereLine
import io.orbitd.android.teams.ReviewHandOverLink
import io.orbitd.android.translation.CardTranslationFoot
import io.orbitd.android.translation.AnswerNotTranslated
import io.orbitd.android.tasks.TaskReopen
import io.orbitd.android.tasks.TaskReopenCopy
import io.orbitd.android.text.*
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.*
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.*

/** The same component and commands can be embedded in Tasks/Projects and Wiki when routed there. [review] draws it as a review's
 * page (A08-2; iOS `ApprovalReviewLayout`'s review path): its words scroll, its buttons stay pinned under them, and its heading is
 * the review's own title rather than a line of the card. [recorded] — what this window pressed it with — draws it in its review as
 * the record it became: its words as they were asked, dimmed and read-only, what was picked ticked, and no buttons, inputs or hints;
 * the review puts who did what where its buttons were. */
@Composable
fun BusinessCard(card: InteractionCard, fresh: Boolean, result: CardActionState = CardActionState(),
    open: (String) -> Unit, discuss: ((String) -> Unit)? = null, submit: (CardVerb, CardInput) -> Unit, review: Boolean = false,
    recorded: CardInput? = null) {
    val l10n = LocalOrbitL10n.current
    var note by rememberSaveable(card.key, card.binding) { mutableStateOf("") }
    var noteAction by rememberSaveable(card.key, card.binding) { mutableStateOf<CardVerb?>(null) }
    var selections by rememberSaveable(card.key, card.binding, stateSaver = jsonSaver(MapSerializer(String.serializer(), ListSerializer(String.serializer())))) { mutableStateOf<Map<String, List<String>>>(emptyMap()) }
    var custom by rememberSaveable(card.key, card.binding, stateSaver = jsonSaver(MapSerializer(String.serializer(), String.serializer()))) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var ownerAnswers by rememberSaveable(card.key, card.binding, stateSaver = jsonSaver(ListSerializer(OwnerAnswer.serializer()))) { mutableStateOf<List<OwnerAnswer>>(emptyList()) }
    var option by rememberSaveable(card.key, card.binding) { mutableStateOf(card.source.obj("question")?.number("recommendedOption")) }
    var reason by rememberSaveable(card.key, card.binding) { mutableStateOf<String?>(null) }
    val proposal = card.source.obj("payload")?.let { it.obj("entry") ?: it.obj("changes") } ?: card.source.obj("entry")
    var editTitle by rememberSaveable(card.key, card.binding) { mutableStateOf(proposal?.text("title").orEmpty()) }
    var editSummary by rememberSaveable(card.key, card.binding) { mutableStateOf(proposal?.text("summary").orEmpty()) }
    var confirming by remember { mutableStateOf<CardVerb?>(null) }
    // A08-7: the batch review's open task page, by its place in the window; the batch's yes waits on the review it came from.
    var batchPage by rememberSaveable(card.key, card.binding) { mutableStateOf<Int?>(null) }
    var hooksFileOpen by rememberSaveable(card.key, card.binding) { mutableStateOf(false) }
    // Orbit's own cards in the owner's language: one foot flips the whole card to the agent's words and back.
    var showOriginal by rememberSaveable(card.key) { mutableStateOf(false) }
    // The owner cards outside a session — a coordinator's question, evidence, a criteria change, an owner confirmation — the same
    // way, drawn from the card's own `translation` (OwnerCardTranslation); their doors and binding stay the card's.
    val owner = LocalTranslation.current.cardLanguage
    val owned = remember(card, owner) { OwnerCardTranslation.card(card, owner) }
    val shown = if (owned != null) (if (showOriginal) card else owned) else OrbitCardTranslation.shown(card, showOriginal)
    val batchPreview = shown.source.obj("input")?.obj("preview")?.takeIf { card.family == CardFamily.BATCH }
    val skip = card.source.takeIf { it.text("toolName") == SkipMergeCheckCards.tool }?.let { SkipMergeCheckCards.read(it.obj("input") ?: JsonObject(emptyMap())) }
    val enabled = fresh && !result.busy && !result.uncertain && !result.settled
    // Restart the task is a Run press: named once per drawn card, so a press sent again is the same press, not a second run.
    val triggerId = rememberSaveable(card.key, card.binding) { java.util.UUID.randomUUID().toString() }
    val input = CardInput(note, selections, custom, ownerAnswers, option,
        triggerId = triggerId.takeIf { CardVerb.RESTART_TASK in card.actions },
        edited = if (editTitle.isBlank()) null else buildJsonObject {
            // Amend replaces proposed changes, so preserve the fields this two-field form doesn't edit.
            if (card.source.text("op") == "amend") {
                proposal?.filterKeys { it in setOf("fields", "topics", "aliases") }?.forEach { (k, v) -> put(k, v) }
                proposal?.objects("anchors")?.takeIf { it.isNotEmpty() }?.let { anchors ->
                    put("anchors", JsonArray(anchors.map { anchor -> JsonObject(anchor.filterKeys { it in setOf(
                        "type", "path", "symbol", "regionSha256", "sha", "criterionId", "semanticHash", "contentHash", "command", "expectedExit", "ref") }) }))
                }
            }
            put("title", editTitle.trim()); put("summary", editSummary.trim())
        }, reason = reason)
    // The press the door last answered, for Settings › Translation's way out of an answer it could not translate (1A).
    var lastVerb by remember(card.key, card.binding) { mutableStateOf<CardVerb?>(null) }
    fun send(verb: CardVerb) { lastVerb = verb; submit(verb, input) }
    val tone = cardTone(card)
    val showsProvenance = cardShowsProvenance(card)
    val body: @Composable ColumnScope.() -> Unit = {
        if (!review) ApprovalCardHeader(card, tone)
        // A record's words are dimmed, still readable — and what opens (a fold, a task) still opens.
        Column(Modifier.alpha(if (recorded != null) 0.6f else 1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (showsProvenance) Text(l10n.t(Sessions.transcriptFromOrbit), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (recorded == null) card.status?.takeIf { it != "PENDING" }?.let {
                Text(card.statusIn(l10n) ?: it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (batchPreview != null) BatchReviewBody(shown, open, batchPage) { batchPage = it }
            else CardBody(shown, open, owner = when {
                    card.family != CardFamily.OWNER_CONFIRMATION || CardVerb.CONFIRM_OWNER !in card.actions -> null
                    recorded != null -> OwnerForm(recorded.ownerAnswers, false) {}
                    else -> OwnerForm(ownerAnswers, enabled) { answer -> ownerAnswers = ownerAnswers.filterNot { it.key == answer.key } + answer }
                }, reopen = if (CardVerb.REOPEN_TASK in card.actions && enabled) ({ confirming = CardVerb.REOPEN_TASK }) else null,
                recorded = recorded != null, asked = card, hooksFileOpen = hooksFileOpen)
        }
        if (card.key.startsWith("approval:") && card.family in setOf(CardFamily.CREATE, CardFamily.BATCH)) CardWhereLine(CardDecider.of(card.source),
            TeamAccounts.goesIntoProject(card.source.text("toolName"), card.source.obj("input")))
        if (recorded == null && (owned != null || OrbitCardTranslation.translated(card))) CardTranslationFoot(showOriginal, { showOriginal = !showOriginal })
        if (card.family == CardFamily.QUESTION && recorded != null) QuestionAnswered(card, recorded)
        // A coordinator's question has its own beside Send answer, under the box (`doors`).
        if (recorded == null && card.family != CardFamily.OWNER_QUESTION) CardDiscussion.context(card)?.let { context ->
            if (discuss == null) Text(l10n.t(Sessions.cardsBusinessNotConnected), style = MaterialTheme.typography.bodySmall)
            else TextButton(onClick = { discuss(context) }, enabled = fresh && !result.busy) { Text(l10n.t(Sessions.ownerRequestChat)) }
        }
        if (card.family == CardFamily.QUESTION && card.actions.isNotEmpty() && recorded == null) {
            approvalQuestions(card.source.obj("input") ?: JsonObject(emptyMap())).forEach { q ->
                if (!q.header.isNullOrBlank() || q.multiSelect) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        q.header?.takeIf { it.isNotBlank() }?.let {
                            Text(it, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (q.multiSelect) {
                            Text(l10n.t(Sessions.approvalQuestionMultiple), Modifier.background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f), RoundedCornerShape(50))
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                Text(q.question, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold))
                q.options.forEach { choice ->
                    ChoiceRow(choice.label, choice.description, choice.label in selections[q.question].orEmpty(), enabled, q.multiSelect) {
                        val old = selections[q.question].orEmpty()
                        selections = selections + (q.question to if (q.multiSelect) {
                            if (choice.label in old) old - choice.label else old + choice.label
                        } else listOf(choice.label))
                        if (!q.multiSelect) custom = custom - q.question
                    }
                }
                OutlinedTextField(custom[q.question].orEmpty(), { value ->
                    custom = custom + (q.question to value)
                    if (!q.multiSelect) selections = selections - q.question
                }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(l10n.t(Sessions.ownerRequestOwnAnswer)) })
            }
        }
        if (card.family == CardFamily.OWNER_QUESTION && CardVerb.OWNER_ANSWER in card.actions) {
            val q = shown.source.obj("question")
            q?.objects("options")?.forEachIndexed { index, o ->
                ChoiceRow(o.text("label") ?: "", o.text("description"), option == index, enabled,
                    recommended = index == q.number("recommendedOption")) { option = index }
            }
            if (!q?.objects("options").isNullOrEmpty()) ChoiceRow(l10n.t(Sessions.cardsBusinessOther), null, option == null, enabled) { option = null }
            OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth(), enabled = enabled,
                label = { Text(l10n.t(if (option == null) Sessions.ownerRequestYourAnswer else Sessions.ownerRequestAddNote)) })
        }
        if (card.actions.any { it in setOf(CardVerb.WIKI_REJECT, CardVerb.WIKI_REJECT_ENTRY) }) {
            Text("If rejecting, choose a reason", style = MaterialTheme.typography.labelMedium)
            CardRequests.wikiRejectReasons.forEach { value -> ChoiceRow(value.replace('_', ' '), null, reason == value, enabled) { reason = value } }
        }
        if (card.actions.any { it in setOf(CardVerb.WIKI_EDIT, CardVerb.WIKI_AMEND) }) {
            OutlinedTextField(editTitle, { editTitle = it }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text("Revised title") })
            OutlinedTextField(editSummary, { editSummary = it }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text("Revised summary") })
        }
        if (noteAction != null) {
            // A skip's refusal names the landing it keeps checked (iOS `declineSubject`).
            Text(if (skip != null && noteAction == CardVerb.CHAT) "${CardVerb.CHAT.labelIn(l10n)}: ${skip.taskTitle.ifEmpty { l10n.t(Sessions.cardsBusinessThisLanding) }}" else noteAction!!.labelIn(l10n),
                style = MaterialTheme.typography.labelMedium)
            OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(l10n.t(Sessions.approvalDeclinePlaceholder)) })
            TextButton(onClick = { noteAction = null }, enabled = enabled) { Text(l10n.t(Common.back)) }
        }
    }
    val doors: @Composable ColumnScope.() -> Unit = doors@{
        if (batchPage != null) return@doors
        AnswersToStrip()
        // Settings › Translation (3A, 1A): the answer's words could not be translated, so nothing was recorded — send it again, or as
        // it was written (422 TRANSLATION_FAILED).
        val untranslated = lastVerb?.takeIf { result.response?.text("code") == Translation.FAILED_CODE && !result.busy }
        val why = Translation.refusalReason(result.response)
        if (untranslated != null) AnswerNotTranslated({ submit(untranslated, input) }, { submit(untranslated, input.copy(sendAsWritten = true)) }, fresh,
            reason = why?.first, httpStatus = why?.second)
        else result.message?.let { Text(it, Modifier.testTag("card-result"), style = MaterialTheme.typography.bodySmall,
            color = if (result.uncertain) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) }
        result.response?.takeIf { it.text("code") in setOf("TASK_ALREADY_RUNNING", "TASK_RUN_PIN_CONFLICT", "TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED") }
            ?.text("conflictingSessionId")?.takeIf { it.isNotBlank() }?.let { LinkButton(l10n.t(Sessions.cardsBusinessOpenRun), "orbit-session:$it", open) }
        if (result.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (card.family == CardFamily.AGY_HOOKS_TRUST) {
            HooksTrustActions(card, enabled, hooksFileOpen, { hooksFileOpen = !hooksFileOpen }, ::send)
            return@doors
        }
        // Reopen task is pressed in the review's box (iOS `OwnerConfirmationReviewBarView`), not among the card's buttons.
        val visibleActions = card.actions.filter { it != CardVerb.REOPEN_TASK }
        if (visibleActions.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            visibleActions.forEach { verb ->
                val requiresNote = verb in setOf(CardVerb.SEND_BACK, CardVerb.CHAT)
                val valid = runCatching { CardRequests.build(card, verb, input) }.isSuccess
                val label: AnnotatedString = if (verb == CardVerb.REMEMBER) {
                    val rules = ApprovalRules.remember(card.source.text("toolName") ?: "", card.source.obj("input") ?: JsonObject(emptyMap()))
                    buildAnnotatedString {
                        append(l10n.t(Sessions.approvalAllowRemember))
                        withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(ApprovalRules.rememberLabel(rules)) }
                    }
                } else {
                    val text = when {
                        verb == CardVerb.SEND_BACK && noteAction != verb -> l10n.t(Sessions.ownerRequestChat)
                        // The batch's yes names its count, because the question above it scrolls away (iOS `batchCreateAction`).
                        verb == CardVerb.CREATE_BATCH && batchPreview != null -> l10n.t(Sessions.approvalBatchCreate,
                            mapOf("count" to (batchPreview.number("taskCount") ?: BatchReview.tasks(batchPreview).size)))
                        verb == CardVerb.ALLOW && card.source.text("toolName") == ApprovalRules.mergeCheckChange -> l10n.t(Sessions.ownerRequestConfirm)
                        verb == CardVerb.ALLOW && skip != null -> l10n.t(Sessions.approvalSkipAction)
                        else -> verb.labelIn(l10n)
                    }
                    AnnotatedString(text)
                }
                val buttonEnabled = enabled && (valid || requiresNote && noteAction != verb)
                val weight = actionWeight(verb, visibleActions)
                ApprovalActionButton(
                    label = label,
                    weight = weight,
                    enabled = buttonEnabled,
                    tag = "${card.key}:${verb.name}",
                    onClick = {
                        when {
                            requiresNote && noteAction != verb -> noteAction = verb
                            verb in setOf(CardVerb.CONFIRM_MERGE, CardVerb.WIKI_REVERT, CardVerb.WATCH_CANCEL) -> confirming = verb
                            else -> send(verb)
                        }
                    },
                )
            }
            if (card.family == CardFamily.OWNER_QUESTION && discuss != null) CardDiscussion.context(card)?.let { context ->
                ApprovalActionButton(AnnotatedString(l10n.t(Sessions.ownerRequestChat)), ActionWeight.SECONDARY,
                    enabled = fresh && !result.busy, tag = "${card.key}:chat") { discuss(context) }
            }
        }
    }
    // A record — a receipt, a reviewer's return, or a card that is stale/expired — is drawn dimmed, matching iOS `approvalChrome`.
    val record = card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") in setOf("receipt", "returned")
    val dimmed = record || card.status == CardPreviews.stale || card.status == "Expired"
    if (review) Column(Modifier.fillMaxSize().testTag(card.key)) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp), content = body)
        // A record's buttons are gone: the review draws who did what in their place.
        if (recorded == null) {
            HorizontalDivider()
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                doors()
                ReviewHandOverLink()
            }
        }
    } else Column(
        Modifier.fillMaxWidth().testTag(card.key).alpha(if (dimmed) 0.72f else 1f)
            .background(tone.copy(alpha = 0.07f), RoundedCornerShape(14.dp))
            .border(1.dp, tone.copy(alpha = 0.28f), RoundedCornerShape(14.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp), content = body)
        doors()
    }
    confirming?.let { verb -> AlertDialog(onDismissRequest = { confirming = null },
        title = { Text(if (verb == CardVerb.REOPEN_TASK) io.orbitd.android.tasks.TaskReopenWords(l10n).modalTitle else "${verb.labelIn(l10n)}?") },
        text = { Text(when (verb) {
            // The task panel's own question (`TaskReopen`): a receipt's reopen is a second place to press the one door.
            CardVerb.REOPEN_TASK -> TaskReopen.paragraphs(buildJsonObject { (card.context.obj("view")?.text("projectId"))?.let { put("projectId", it) } }, l10n)
                .joinToString("\n\n")
            CardVerb.CONFIRM_MERGE -> l10n.t(Projects.cardConfirmMergeBody, mapOf("branch" to card.source.text("upstreamRef").orEmpty()))
            CardVerb.WIKI_REVERT -> l10n.t(Projects.cardConfirmWikiRevertBody)
            else -> l10n.t(Projects.cardConfirmStopWatchBody)
        }) }, confirmButton = { TextButton(modifier = Modifier.testTag("confirm:${verb.name}"), enabled = enabled, onClick = { confirming = null; send(verb) }) { Text(verb.labelIn(l10n)) } },
        dismissButton = { TextButton(onClick = { confirming = null }) { Text(l10n.t(if (verb == CardVerb.REOPEN_TASK) Common.cancel else Common.back)) } }) }
}

/** The questions as they were asked, answered (record-1): each one's options with those picked ticked on a light row and the rest
 * grey, and words typed instead under YOUR ANSWER, ticked, in quotes. */
@Composable
private fun QuestionAnswered(card: InteractionCard, answered: CardInput) {
    val l10n = LocalOrbitL10n.current
    approvalQuestions(card.source.obj("input") ?: JsonObject(emptyMap())).forEachIndexed { index, q ->
        Text(q.header ?: q.question, style = MaterialTheme.typography.titleSmall)
        if (q.header != null) Text(q.question)
        val picked = answered.selections[q.question].orEmpty()
        q.options.forEachIndexed { option, choice ->
            ReplayOption("${card.key}:question:$index:option:$option", choice.label, choice.description, recommended = false,
                chosen = choice.label in picked, words = null, wordsLabel = null)
        }
        answered.custom[q.question]?.trim()?.takeIf { it.isNotEmpty() }?.let { own ->
            Text(l10n.t(Sessions.approvalYourAnswerCaps), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            ReplayOption("${card.key}:question:$index:own", "“$own”", null, recommended = false, chosen = true, words = null, wordsLabel = null)
        }
    }
}

private fun <T> jsonSaver(serializer: KSerializer<T>) = Saver<T, String>(
    save = { Wire.json.encodeToString(serializer, it) }, restore = { Wire.json.decodeFromString(serializer, it) })

private enum class ActionWeight { PRIMARY, SECONDARY, DESTRUCTIVE }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HooksTrustActions(card: InteractionCard, enabled: Boolean, fileOpen: Boolean, toggleFile: () -> Unit, send: (CardVerb) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val answerable = enabled && CardVerb.ALLOW in card.actions
    val bypassUnavailable = card.source.obj("input")?.flag("bypassUnavailable") == true
    val hint = l10n.t(if (bypassUnavailable) Sessions.agyHooksTrustBypassUnavailable else Sessions.agyHooksTrustUseBypassHint)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (card.actions.isEmpty()) Text(l10n.t(Sessions.approvalUnanswerable),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        ApprovalActionButton(AnnotatedString(l10n.t(Sessions.agyHooksTrustAction)), ActionWeight.PRIMARY, answerable, "${card.key}:ALLOW") { send(CardVerb.ALLOW) }
        ApprovalActionButton(AnnotatedString(l10n.t(if (fileOpen) Sessions.agyHooksTrustHideFile else Sessions.agyHooksTrustOpenFile)),
            ActionWeight.SECONDARY, true, "${card.key}:OPEN_FILE", toggleFile)
        TooltipBox(TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
            tooltip = { PlainTooltip { Text(hint) } }, state = rememberTooltipState()) {
            ApprovalActionButton(AnnotatedString(l10n.t(Sessions.agyHooksTrustUseBypass)), ActionWeight.SECONDARY,
                answerable && CardVerb.USE_BYPASS in card.actions && !bypassUnavailable, "${card.key}:USE_BYPASS") {
                send(CardVerb.USE_BYPASS)
            }
        }
        if (answerable) Text(l10n.t(Sessions.agyHooksTrustWaiting) + if (bypassUnavailable) " · $hint" else "",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private fun actionWeight(verb: CardVerb, visibleActions: List<CardVerb>): ActionWeight = when (verb) {
    CardVerb.DENY, CardVerb.WIKI_REJECT, CardVerb.WIKI_REJECT_ENTRY, CardVerb.WIKI_REVERT,
    CardVerb.WIKI_RETIRE, CardVerb.PLAN_REJECT, CardVerb.WATCH_CANCEL, CardVerb.CANCEL_MERGE -> ActionWeight.DESTRUCTIVE
    CardVerb.REMEMBER, CardVerb.CHAT, CardVerb.SEND_BACK, CardVerb.KEEP_PLANNING,
    CardVerb.REJECT_CRITERIA, CardVerb.DECLINE_MERGE, CardVerb.WIKI_EDIT, CardVerb.WIKI_AMEND,
    CardVerb.WATCH_PAUSE -> ActionWeight.SECONDARY
    else -> ActionWeight.PRIMARY
}

private fun cardShowsProvenance(card: InteractionCard): Boolean =
    card.family in setOf(CardFamily.OWNER_CONFIRMATION, CardFamily.CRITERIA_CHANGE, CardFamily.ACCEPTANCE, CardFamily.OWNER_QUESTION) ||
        (card.family == CardFamily.EVIDENCE && CardVerb.RESTART_TASK !in card.actions && !EvidenceRestart.offered(card.source))

@Composable
private fun cardTone(card: InteractionCard): Color = when (card.family) {
    CardFamily.QUESTION, CardFamily.OWNER_CONFIRMATION, CardFamily.ACCEPTANCE, CardFamily.START,
    CardFamily.OWNER_QUESTION -> MaterialTheme.colorScheme.primary
    CardFamily.EVIDENCE ->
        if (CardVerb.RESTART_TASK in card.actions || EvidenceRestart.offered(card.source)) LocalOrbitColors.current.needsYou
        else MaterialTheme.colorScheme.primary
    CardFamily.PLAN -> Color(0xFF8E44AD)
    else -> LocalOrbitColors.current.needsYou
}

private fun cardHeaderIcon(card: InteractionCard): Int {
    val tool = card.source.text("toolName").orEmpty()
    val input = card.source.obj("input") ?: JsonObject(emptyMap())
    return when (card.family) {
        CardFamily.TOOL -> when (tool) {
            ApprovalRules.mergeCheckChange -> R.drawable.ic_settings
            SkipMergeCheckCards.tool -> R.drawable.ic_arrow_forward
            else -> R.drawable.ic_permission
        }
        CardFamily.CREATE -> when {
            tool == "orbit_project_create" -> R.drawable.ic_folder_plus
            StartWhenCardLines.ofCreateInput(input) != null -> R.drawable.ic_gauge
            else -> R.drawable.ic_created_tasks
        }
        CardFamily.DELETE -> R.drawable.ic_trash
        CardFamily.WORKSPACE_WRITE -> R.drawable.ic_settings
        CardFamily.PROVIDER -> R.drawable.ic_bolt
        CardFamily.BATCH, CardFamily.DAG -> R.drawable.ic_created_tasks
        CardFamily.BLOCKER, CardFamily.CRITERIA_CHANGE -> R.drawable.ic_warning
        CardFamily.QUESTION, CardFamily.OWNER_QUESTION -> R.drawable.ic_question_bubble
        CardFamily.PLAN -> R.drawable.ic_plan
        CardFamily.EVIDENCE ->
            if (CardVerb.RESTART_TASK in card.actions || EvidenceRestart.offered(card.source)) R.drawable.ic_refresh
            else R.drawable.ic_check_circle
        CardFamily.OWNER_CONFIRMATION ->
            if (card.context.text("ownerCard") == "receipt" && card.source.text("decision") != "CONFIRM") R.drawable.ic_back
            else R.drawable.ic_check_circle
        CardFamily.ACCEPTANCE -> R.drawable.ic_check_circle
        else -> R.drawable.ic_permission
    }
}

private fun cardHeaderBadge(card: InteractionCard, l10n: OrbitL10n): String? {
    val tool = card.source.text("toolName").orEmpty()
    val input = card.source.obj("input") ?: JsonObject(emptyMap())
    return when (card.family) {
        CardFamily.TOOL -> when (tool) {
            ApprovalRules.mergeCheckChange, SkipMergeCheckCards.tool -> l10n.t(Sessions.approvalMergeCheckBadge)
            else -> tool.ifBlank { l10n.t(Sessions.approvalTool) }
        }
        CardFamily.CREATE -> when {
            tool == "orbit_project_create" -> l10n.t(Sessions.approvalCreateProjectBadge)
            StartWhenCardLines.ofCreateInput(input) != null -> null
            else -> l10n.t(Sessions.approvalCreateTaskBadge)
        }
        CardFamily.DELETE -> if (tool == DeleteCards.runnerTool) l10n.t(Sessions.approvalRunnerBadge) else l10n.t(Sessions.approvalWorkspaceBadge)
        CardFamily.WORKSPACE_WRITE -> if (tool == WorkspaceWriteCards.createTool) l10n.t(Sessions.cardsBusinessNewWorkspaceBadge) else l10n.t(Sessions.approvalWorkspaceBadge)
        CardFamily.PROVIDER -> if (tool == ProviderWriteCards.createTool) l10n.t(Sessions.cardsBusinessNewProviderBadge) else l10n.t(Sessions.approvalProviderBadge)
        CardFamily.DAG -> l10n.t(Sessions.approvalDagBadge)
        CardFamily.BLOCKER -> l10n.t(Sessions.approvalBlockerBadge)
        CardFamily.CRITERIA_CHANGE -> if (card.actions.isEmpty()) null else l10n.t(Sessions.approvalCriteriaBadge)
        else -> null
    }
}

/** A card's identity row (iOS `ApprovalHeader`): toned 22dp icon chip · bold title · optional trailing monospace badge capsule. */
@Composable
private fun ApprovalCardHeader(card: InteractionCard, tone: Color) {
    val l10n = LocalOrbitL10n.current
    val badge = cardHeaderBadge(card, l10n)
    val plainTool = card.family == CardFamily.TOOL && ToolCalls.plain(card.source.text("toolName").orEmpty())
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.size(22.dp).background(tone.copy(alpha = 0.16f), RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
            Icon(painterResource(cardHeaderIcon(card)), null, Modifier.size(14.dp).clearAndSetSemantics {}, tint = tone)
        }
        Text(card.titleIn(l10n), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        badge?.let {
            Text(it,
                Modifier.widthIn(max = 160.dp).background(tone.copy(alpha = 0.16f), RoundedCornerShape(50))
                    .padding(horizontal = 7.dp, vertical = 2.dp)
                    .then(if (plainTool) Modifier.testTag("tool-call:badge") else Modifier),
                fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelSmall, color = tone,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * A full-width rounded-rect decision button (iOS `ApprovalActions`): filled prominent for the primary yes, soft tinted bordered for
 * secondary choices (such as Allow & remember or Chat about this), and soft destructive red bordered for refusals (Deny). Using a
 * fixed 10dp corner radius instead of Material's default pill prevents multi-line labels from inflating into circles.
 */
@Composable
private fun ApprovalActionButton(label: AnnotatedString, weight: ActionWeight, enabled: Boolean, tag: String, onClick: () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    val modifier = Modifier.fillMaxWidth().heightIn(min = 42.dp).testTag(tag)
    val padding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)
    val textStyle = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold)
    val labelContent: @Composable RowScope.() -> Unit = {
        Text(label, style = textStyle, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
    when (weight) {
        ActionWeight.PRIMARY -> Button(
            onClick = onClick,
            modifier = modifier,
            enabled = enabled,
            shape = shape,
            contentPadding = padding,
            content = labelContent,
        )
        ActionWeight.SECONDARY -> {
            val tint = MaterialTheme.colorScheme.primary
            OutlinedButton(
                onClick = onClick,
                modifier = modifier,
                enabled = enabled,
                shape = shape,
                contentPadding = padding,
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = tint.copy(alpha = 0.08f),
                    contentColor = tint,
                    disabledContainerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f),
                ),
                border = BorderStroke(1.dp, if (enabled) tint.copy(alpha = 0.24f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)),
                content = labelContent,
            )
        }
        ActionWeight.DESTRUCTIVE -> {
            val danger = MaterialTheme.colorScheme.error
            OutlinedButton(
                onClick = onClick,
                modifier = modifier,
                enabled = enabled,
                shape = shape,
                contentPadding = padding,
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = danger.copy(alpha = 0.08f),
                    contentColor = danger,
                    disabledContainerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f),
                ),
                border = BorderStroke(1.dp, if (enabled) danger.copy(alpha = 0.28f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)),
                content = labelContent,
            )
        }
    }
}

@Composable
internal fun ChoiceRow(label: String, description: String?, selected: Boolean, enabled: Boolean,
    multiple: Boolean = false, recommended: Boolean = false, choose: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val primary = MaterialTheme.colorScheme.primary
    val onSurface = MaterialTheme.colorScheme.onSurface
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(10.dp)
    Row(Modifier.fillMaxWidth().heightIn(min = 44.dp)
        .background(if (selected) primary.copy(alpha = 0.14f) else onSurface.copy(alpha = 0.05f), shape)
        .border(1.dp, if (selected) primary.copy(alpha = 0.55f) else onSurface.copy(alpha = 0.10f), shape)
        .selectable(selected, enabled, role = if (multiple) Role.Checkbox else Role.RadioButton, onClick = choose)
        .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        val glyphTint = if (selected) primary else secondary
        when {
            multiple -> Icon(painterResource(if (selected) R.drawable.ic_square_check else R.drawable.ic_square), null,
                Modifier.padding(top = 2.dp).size(18.dp).clearAndSetSemantics {}, tint = glyphTint)
            selected -> Icon(painterResource(R.drawable.ic_check_circle), null,
                Modifier.padding(top = 2.dp).size(18.dp).clearAndSetSemantics {}, tint = primary)
            else -> Box(Modifier.padding(top = 3.dp).size(16.dp).border(1.5.dp, secondary, RoundedCornerShape(50)))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label + if (recommended) " · ${l10n.t(Sessions.ownerRequestRecommended)}" else "",
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal))
            description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = secondary) }
        }
    }
}
