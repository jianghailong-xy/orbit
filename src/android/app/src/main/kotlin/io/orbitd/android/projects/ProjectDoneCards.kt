package io.orbitd.android.projects

import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.management.LocalTranslation
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.cards.CardPreviewView
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.teams.AnsweredBy
import io.orbitd.android.teams.AnswersToStrip
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.LocalCardAnswerer
import io.orbitd.android.teams.whoeverIsInCharge
import io.orbitd.android.translation.AnswerNotTranslated
import io.orbitd.android.translation.CardTranslationFoot
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.time.Instant

// "Is this project done?", its receipt, and the settled "This project is done · recorded by Orbit" — the closing cards
// (iOS ProjectDoneCards.swift), drawn from what they are given and from nothing else: the coordinator conversation draws the
// first two (`CoordinatorDoneCard`), the project page's Review / Record as done… opens the same card over the page
// (`ProjectDoneSheet`), and the page draws the settled card where its progress card was (`SessionProjectPage`).
// Every word is `ProjectDone`'s; every number is the server's (`derivedDone.counts`), and nothing here counts anything itself.

/** "Is this project done?" — the coordinator's call, Done when, what Orbit can't prove, what Orbit checked and the two answers —
 * or, once the project is recorded done, its receipt. Whole on the project page; in a coordinator conversation a preview opens it in
 * a review sheet ([review]: no heading of its own, the answers pinned under what scrolls).
 * `request` is the coordinator's open DONE_REQUEST row (null for a card nobody asked for: Orbit then fills in the gaps); `record`
 * is what a press here recorded before the reads caught up; the press is dead until a seal has been read (`sealRead`). */
@Composable
internal fun ProjectDoneCard(doc: JsonObject, request: JsonObject?, confirmedAt: String?, openItems: Int, running: Int, record: JsonObject?,
    sealRead: Boolean, now: Instant, enabled: Boolean, error: String?, tag: String, onRecord: suspend () -> Unit,
    onNotYet: (suspend (String, Boolean) -> Boolean)?, onReopen: (suspend () -> Unit)?, doneCheck: JsonObject? = null, actions: CriteriaActions? = null,
    trailing: @Composable () -> Unit = {}, notTranslated: Boolean = false,
    notTranslatedWhy: Pair<io.orbitd.android.core.translation.Translation.FailureReason, Int?>? = null, review: Boolean = false,
    escalated: Boolean = false, ownerInitiated: Boolean = false, coordinatorEnded: Boolean = false,
    onAskCoordinatorToLand: (suspend () -> Boolean)? = null, onCancel: (() -> Unit)? = null, confirmedById: String? = null) {
    val l10n = LocalOrbitL10n.current
    val done = ProjectDoneWords(l10n)
    val followUps = DoneFollowUpsWords(l10n)
    if (done.recorded(doc, record)) {
        // Recorded while its review was open: the receipt takes the review's place (iOS `ProjectDoneCard`).
        if (review) Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            ProjectDoneReceipt(doc, record, enabled, error, tag, onReopen, trailing) }
        else ProjectDoneReceipt(doc, record, enabled, error, tag, onReopen, trailing)
    } else ProjectDoneQuestion(doc, request, confirmedAt, openItems, running, sealRead, now, enabled, error, tag, onRecord, onNotYet, doneCheck, actions, trailing,
        notTranslated, notTranslatedWhy, review, escalated, ownerInitiated, coordinatorEnded, onAskCoordinatorToLand, onCancel, confirmedById)
}

@Composable
private fun ProjectDoneQuestion(doc: JsonObject, request: JsonObject?, confirmedAt: String?, openItems: Int, running: Int, sealRead: Boolean,
    now: Instant, enabled: Boolean, error: String?, tag: String, onRecord: suspend () -> Unit, onNotYet: (suspend (String, Boolean) -> Boolean)?,
    doneCheck: JsonObject?, actions: CriteriaActions?, trailing: @Composable () -> Unit, notTranslated: Boolean,
    notTranslatedWhy: Pair<io.orbitd.android.core.translation.Translation.FailureReason, Int?>?, review: Boolean,
    escalated: Boolean, ownerInitiated: Boolean, coordinatorEnded: Boolean,
    onAskCoordinatorToLand: (suspend () -> Boolean)?, onCancel: (() -> Unit)?, confirmedById: String?) {
    val l10n = LocalOrbitL10n.current
    val reader = LocalAccounts.current.reader
    val done = ProjectDoneWords(l10n, reader)
    val followUps = DoneFollowUpsWords(l10n, reader)
    val counts = done.counts(doc)
    val main = done.mainBranch(doc)
    // The coordinator's call and gaps, and the project's title and criteria, in the owner's language (Settings › Translation),
    // flipped whole to their own words by the one foot.
    var showOriginal by rememberSaveable(tag) { mutableStateOf(false) }
    val owner = LocalTranslation.current.cardLanguage
    val translated = request?.let { OwnerCardTranslation.openItem(it, owner) }
    val asked = (if (translated != null && !showOriginal) translated else request)?.obj("doneRequest")
    val project = OwnerCardTranslation.project(doc, owner)
    // For drawing only: the presses and what they open keep reading `doc`.
    val shown = project?.takeUnless { showOriginal } ?: doc
    var recording by remember { mutableStateOf(false) }
    // "Not yet…" and the note it asks for, kept while the card is up.
    var notYetOpen by rememberSaveable(tag) { mutableStateOf(false) }
    var note by rememberSaveable(tag) { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var criteriaOpen by remember { mutableStateOf((counts?.number("criteria") ?: 0) <= DONE_WHEN_OPEN_UP_TO) }
    val scope = rememberCoroutineScope()
    val answersHere = LocalCardAnswerer.current == null
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val recordLabel = done.recordLabel(counts, asked != null, doneCheck)
    val isOverride = recordLabel == done.recordAsDoneAnyway
    val canNotYet = onNotYet != null && (asked != null || escalated)
    val noteRequired = asked != null
    val manualMode = asked == null && !escalated && ownerInitiated
    val cardHeading = if (manualMode) done.recordHeading else done.heading
    // In a review the sheet's own bar carries the heading, and the answers are pinned under what scrolls (iOS `ApprovalReviewLayout`).
    val body: @Composable ColumnScope.() -> Unit = {
        if (!review) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("✓", Modifier.clearAndSetSemantics {}, color = accent, style = MaterialTheme.typography.titleMedium)
            Text(cardHeading, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = accent)
            trailing()
        }
        // Which project, and who asked and how long it has waited — or that Orbit escalated / owner opened check.
        Text(done.meta(shown.text("title").orEmpty(), asked != null, if (asked != null) done.requestWaiting(request?.text("waitingSince"), now) else null,
            escalated = escalated, ownerInitiated = ownerInitiated),
            Modifier.testTag("$tag-meta"), style = MaterialTheme.typography.labelMedium, color = muted)
        asked?.let { DoneHead(done.coordinatorCall); DonePanel { Text(it.text("judgment").orEmpty(), Modifier.padding(12.dp).testTag("$tag-judgment")) } }
        if ((asked != null && translated != null) || project != null) CardTranslationFoot(showOriginal, { showOriginal = !showOriginal })
        // Done when: the counts, and every criterion — open at once up to a dozen, one press away beyond.
        val criteria = done.criteria(doc).zip(done.criteria(shown)) { criterion, words -> criterion.copy(text = words.text) }
        val count = counts?.number("criteria") ?: criteria.size
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { DoneHead(done.doneWhenHead(count)) }
            if (count > DONE_WHEN_OPEN_UP_TO) Text(if (criteriaOpen) done.showLess else done.showAll(count),
                Modifier.padding(top = 6.dp).clickable(role = Role.Button) { criteriaOpen = !criteriaOpen }.testTag("$tag-criteria"),
                style = MaterialTheme.typography.labelMedium, color = accent)
        }
        Text(done.cardTally(counts, main, followUps.waitingConfirmation(doc)), Modifier.testTag("$tag-tally"),
            style = MaterialTheme.typography.labelMedium, color = muted)
        if (criteriaOpen) DonePanel {
            criteria.forEachIndexed { index, criterion ->
                if (index > 0) HorizontalDivider()
                DoneCriterionRow(doc, criterion, "${criterion.ordinal ?: index + 1}", main, "$tag-row:${criterion.ordinal ?: index + 1}",
                    actions?.let { it::startConfirm })
            }
        }
        MovedOutLines(doc.objects("criteriaMovedOut"), "$tag-moved-out", actions?.openProject)
        if (asked != null) ProjectDoneGapList(shown, done.gaps(shown, asked), tag, showNoMergeNotice = true)
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("✓", Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.labelMedium, color = LocalOrbitColors.current.success)
            Text(done.orbitCheckedLine(counts, confirmedAt, openItems, running, confirmedById = confirmedById), Modifier.testTag("$tag-orbit-checked"),
                style = MaterialTheme.typography.labelMedium, color = muted)
        }
        val findings = doneCheck?.objects("findings").orEmpty()
        if (asked == null && findings.isNotEmpty()) DoneFindings(doc, findings, tag, actions,
            onAskCoordinatorToLand = if (!coordinatorEnded && onAskCoordinatorToLand != null) ({
                if (!sending) {
                    sending = true
                    scope.launch { try { onAskCoordinatorToLand() } finally { sending = false } }
                }
            }) else null, landBusy = sending || recording || !answersHere)
        else if (asked != null) Text(done.recordingExplanation, style = MaterialTheme.typography.bodyMedium)
        error?.let { Text(it, Modifier.testTag("$tag-error"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error) }
        if (notYetOpen && onNotYet != null) {
            if (!noteRequired) Text(done.notYetOptionalLabel, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = accent)
            OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth().testTag("$tag-note"), enabled = !sending,
                placeholder = { Text(if (noteRequired) done.missingBeforeDone else done.notYetOptionalPlaceholder) }, minLines = 2, maxLines = 5)
            Text(if (noteRequired) done.notYetHint else done.notYetEscalatedHint, style = MaterialTheme.typography.labelMedium, color = muted)
        }
    }
    val answers: @Composable ColumnScope.() -> Unit = {
        AnswersToStrip()
        if (notYetOpen && onNotYet != null) {
            fun send(asWritten: Boolean) {
                val text = done.declineNote(note) ?: if (noteRequired) return else ""
                if (sending) return
                sending = true
                scope.launch { try { if (onNotYet(text, asWritten)) { note = ""; notYetOpen = false } } finally { sending = false } }
            }
            val canSend = enabled && !sending && (!noteRequired || done.declineNote(note) != null)
            // Settings › Translation (2A): the note could not be translated, so nothing was sent.
            if (notTranslated) AnswerNotTranslated({ send(false) }, { send(true) }, canSend,
                Modifier.testTag("$tag-translation-failed"), notTranslatedWhy?.first, notTranslatedWhy?.second)
            Button(onClick = { send(false) }, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-send"), enabled = canSend) {
                Text(if (!noteRequired && coordinatorEnded) done.keepProjectOpen else done.sendToCoordinator) }
            OutlinedButton(onClick = { notYetOpen = false }, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-back"), enabled = !sending) {
                Text(done.back) }
        } else {
            val pressRecord = {
                if (sealRead && !recording) {
                    recording = true
                    scope.launch { try { onRecord() } finally { recording = false } }
                }
            }
            if (escalated && isOverride && canNotYet) {
                Button(onClick = { notYetOpen = true }, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-not-yet"),
                    enabled = enabled && answersHere && !recording && !sending) { Text(done.notYet) }
                OutlinedButton(onClick = pressRecord, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-record"),
                    enabled = enabled && answersHere && sealRead && !recording) { Text(recordLabel) }
            } else {
                if (isOverride) OutlinedButton(onClick = pressRecord, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-record"),
                    enabled = enabled && answersHere && sealRead && !recording) { Text(recordLabel) }
                else Button(onClick = pressRecord, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-record"),
                    enabled = enabled && answersHere && sealRead && !recording) { Text(recordLabel) }
                if (canNotYet) OutlinedButton(onClick = { notYetOpen = true }, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-not-yet"),
                    enabled = answersHere && !recording && !sending) { Text(done.notYet) }
                else if (manualMode && onCancel != null) OutlinedButton(onClick = onCancel, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-cancel"),
                    enabled = !recording && !sending) { Text(done.cancel) }
            }
        }
    }
    if (review) Column(Modifier.fillMaxSize().testTag(tag)) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = body)
        HorizontalDivider()
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = answers)
    } else Column(Modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(10.dp)) { body(); answers() }
}

/** What Orbit can't prove: each gap under the criterion it names, why Orbit cannot prove it, and what the coordinator checked
 * instead — three at a time, the rest one press away. */
@Composable
private fun ProjectDoneGapList(doc: JsonObject, gaps: List<JsonObject>, tag: String, showNoMergeNotice: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val done = ProjectDoneWords(l10n)
    val followUps = DoneFollowUpsWords(l10n)
    var expanded by remember { mutableStateOf(false) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val success = LocalOrbitColors.current.success
    DoneHead(done.gapsHead(gaps.size))
    if (gaps.isEmpty()) { Text(done.noGaps, style = MaterialTheme.typography.labelMedium, color = muted); return }
    val shown = if (expanded) gaps else gaps.take(3)
    DonePanel {
        shown.forEachIndexed { index, gap ->
            if (index > 0) HorizontalDivider()
            val key = gap.text("criterionKey").orEmpty()
            val item = done.criterion(doc, key)
            Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp).testTag("$tag-gap:$key"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DoneOrdinal("${item?.number("ordinal") ?: index + 1}")
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(gap.text("title") ?: item?.text("text") ?: key, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                    gap.text("whyNotProven")?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = muted) }
                    done.checkedLine(gap)?.let { checked -> Text(buildAnnotatedString {
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = success)) { append("${l10n.t(Projects.doneGapChecked)} ") }
                        append(checked)
                    }, style = MaterialTheme.typography.labelMedium) }
                }
            }
        }
    }
    if (!expanded && gaps.size > shown.size) Text(done.showAll(gaps.size), Modifier.clickable(role = Role.Button) { expanded = true }.testTag("$tag-gaps-all"),
        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
    if (showNoMergeNotice && gaps.any { it.obj("finding")?.text("reason") == "ON_PROJECT_BRANCH" || it.text("reason") == "ON_PROJECT_BRANCH" }) {
        Text(done.checkOnProjectBranchNoMerge, Modifier.testTag("$tag-no-merge"), style = MaterialTheme.typography.labelMedium, color = muted)
    }
}

/** The record a press leaves — "This project is done", who recorded it and when, what was accepted, and the way back: Reopen project. */
@Composable
private fun ProjectDoneReceipt(doc: JsonObject, record: JsonObject?, enabled: Boolean, error: String?, tag: String, onReopen: (suspend () -> Unit)?,
    trailing: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val reader = LocalAccounts.current.reader
    val done = ProjectDoneWords(l10n, reader)
    val followUps = DoneFollowUpsWords(l10n, reader)
    var reopening by remember { mutableStateOf(false) }
    var acceptedOpen by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val accepted = done.accepted(doc, record)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    var showOriginal by rememberSaveable(tag) { mutableStateOf(false) }
    val project = OwnerCardTranslation.project(doc, LocalTranslation.current.cardLanguage)
    val shown = project?.takeUnless { showOriginal } ?: doc
    Column(Modifier.fillMaxWidth().testTag("$tag-receipt"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        DoneSettledHead(done.provenanceBadge, trailing)
        Text(done.receiptMeta(shown, record), Modifier.testTag("$tag-receipt-meta"), style = MaterialTheme.typography.labelMedium, color = muted)
        Text(done.receiptLine(doc, record), Modifier.testTag("$tag-receipt-line"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
        Text(done.receiptTally(doc, record), Modifier.testTag("$tag-receipt-tally"), style = MaterialTheme.typography.labelMedium, color = muted)
        if (accepted.isNotEmpty()) {
            Text(if (acceptedOpen) done.showLess else done.seeWhatAccepted(doc, record), Modifier.clickable(role = Role.Button) { acceptedOpen = !acceptedOpen }
                .testTag("$tag-accepted"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            if (acceptedOpen) ProjectDoneGapList(shown, accepted, tag)
        }
        if (project != null) CardTranslationFoot(showOriginal, { showOriginal = !showOriginal })
        error?.let { Text(it, Modifier.testTag("$tag-error"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error) }
        onReopen?.let { reopen -> OutlinedButton(onClick = {
            if (reopening) return@OutlinedButton
            reopening = true
            scope.launch { try { reopen() } finally { reopening = false } }
        }, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("$tag-reopen"), enabled = enabled && !reopening) { Text(done.reopenProject) } }
    }
}

/** A project that is done: the old question's terminal state, "This project is done · recorded by Orbit" (or "recorded by you"),
 * and how its criteria ended — the card a project's sessions page draws where its progress card was while it is done
 * (docs/mocks/project-done-sessions-page, owner decision 2026-10-10). A coordinator conversation drew it too, for a DONE Orbit
 * recorded itself, until the owner's ruling of 2026-10-25. The chrome belongs to the caller: the page's list. */
@Composable
internal fun ProjectSettledCard(doc: JsonObject, tag: String, confirmedAt: String? = null, enabled: Boolean = true,
    onReopen: (suspend () -> String?)? = null, confirmedById: String? = null) {
    val l10n = LocalOrbitL10n.current
    val reader = LocalAccounts.current.reader
    val done = ProjectDoneWords(l10n, reader)
    val followUps = DoneFollowUpsWords(l10n, reader)
    val scope = rememberCoroutineScope()
    var reopening by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth().testTag("$tag-settled"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        DoneSettledHead(done.settledBadge(doc.text("doneBy"), doc.text("doneById"))) {}
        Text(done.whyNotDoneTally(doc), Modifier.testTag("$tag-settled-tally"), style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (doc.text("doneBy") == "DERIVED") {
            done.derivedLine(confirmedAt, confirmedById = confirmedById)?.let { Text(it, Modifier.testTag("$tag-derived-from"), style = MaterialTheme.typography.bodyMedium) }
            onReopen?.let { reopen ->
                TextButton(onClick = {
                    reopening = true
                    scope.launch { try { error = reopen() } finally { reopening = false } }
                }, enabled = enabled && !reopening, modifier = Modifier.testTag("$tag-reopen")) { Text(done.reopenProject) }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

@Composable
private fun DoneSettledHead(badge: String, trailing: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val done = ProjectDoneWords(l10n)
    val followUps = DoneFollowUpsWords(l10n)
    val success = LocalOrbitColors.current.success
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("✓", Modifier.clearAndSetSemantics {}, color = success, style = MaterialTheme.typography.titleMedium)
        Text(done.thisProjectIsDone, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = success)
        Text(badge, Modifier.background(success.copy(alpha = 0.14f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 1.dp),
            style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = success)
        trailing()
    }
}

/** A section's head on the done cards: small, upper-cased, secondary. */
@Composable
internal fun DoneHead(title: String) = Text(title.uppercase(), Modifier.padding(top = 6.dp), style = MaterialTheme.typography.labelSmall,
    fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** The grouped panel the done cards' sections sit in, rows divided by hairlines — the start card's own panel. */
@Composable
internal fun DonePanel(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth()
    .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(12.dp))
    .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.18f), RoundedCornerShape(12.dp)), content = content)

/** A criterion's number, in the dark disc the cards number their rows with. */
@Composable
internal fun DoneOrdinal(text: String) = Box(Modifier.defaultMinSize(18.dp, 18.dp).background(MaterialTheme.colorScheme.onSurface, CircleShape)
    .padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
    Text(text, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.surface)
}

/** The closing card in a coordinator conversation (iOS `ProjectDoneCardView`): which one is re-derived from the session read on
 * every render (`done.slot`) — the question while the coordinator's request stands or the row says Record as done…, its
 * receipt once the project is recorded, and nothing otherwise, Orbit's own DONE included (the owner's ruling of 2026-10-25: its
 * ending is the page's `ProjectSettledCard`).
 * Pressed at the project's own doors; the question turns into its receipt in place, from the record the press came back
 * with until the read catches up — and a read after the press that still says the project is not DONE means it was reopened since,
 * and the press no longer stands. A refusal stays on the card in the door's words. */
@Composable
@OptIn(ExperimentalMaterial3Api::class)
fun CoordinatorDoneCard(app: OrbitApplication, handle: SessionHandle, sessionId: String, projectId: String, detail: JsonObject,
    reads: Map<String, JsonElement>, fresh: Boolean, open: ((String) -> Unit)? = null, reviewing: Boolean = false, review: (Boolean) -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val done = ProjectDoneWords(l10n)
    val followUps = DoneFollowUpsWords(l10n)
    val doc = reads["project"] as? JsonObject
    val openItems = reads["openItems"] as? JsonObject
    val confirmation = reads["acceptanceConfirmation"] as? JsonObject
    var record by remember(handle, sessionId) { mutableStateOf<JsonObject?>(null) }
    var readsAtRecord by remember(handle, sessionId) { mutableStateOf<Map<String, JsonElement>?>(null) }
    var error by remember(handle, sessionId) { mutableStateOf<String?>(null) }
    // The last "Not yet…" note was refused untranslated (422 TRANSLATION_FAILED): the card offers Retry and Send as written.
    var notTranslated by remember(handle, sessionId) { mutableStateOf(false) }
    var notTranslatedWhy by remember(handle, sessionId) { mutableStateOf<Pair<io.orbitd.android.core.translation.Translation.FailureReason, Int?>?>(null) }
    LaunchedEffect(reads) {
        if (record != null && reads !== readsAtRecord && doc != null && ProjectDoc.status(doc) != "DONE") { record = null; readsAtRecord = null }
    }
    val live = done.live(openItems, doc?.let(ProjectDoc::status))
    val escalated = live == null && (openItems?.obj("recordAsDone") != null || detail.text("waitingKind") == "RECORD_AS_DONE")
    val slot = done.slot(doc, live, detail.text("waitingKind"), record, recordAsDone = openItems?.obj("recordAsDone") != null)
    if (doc == null || slot == ProjectDone.Slot.None) return
    val api = remember(handle) { ProjectApi(app.session, handle) { app.canWrite(handle) } }
    var doneCheck by remember(projectId) { mutableStateOf<JsonObject?>(null) }
    LaunchedEffect(projectId, live?.text("itemId"), doc) {
        if (live == null) try { doneCheck = api.doneCheck(projectId) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { error = failureReason(failure, l10n) }
    }
    val tag = "done:$projectId"
    /** One write at the project's door, owned by the app rather than this card; the conversation is read again either way. */
    suspend fun write(refusal: String, body: suspend () -> Unit): Boolean = app.processScope.async {
        try { body(); error = null; true }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { error = "$refusal — ${failureReason(failure, l10n)}."; false }
        finally { app.realtime.refreshSession(); app.realtime.refreshDirectory() }
    }.await()
    val itemId = live?.text("itemId")
    val notYet: (suspend (String, Boolean) -> Boolean)? = if (itemId == null && !escalated) null else { note, asWritten ->
        write(done.notDeclined) {
            try { api.declineDone(projectId, itemId, note, asWritten); notTranslated = false }
            catch (failure: Exception) { notTranslated = Translation.refused(failure); notTranslatedWhy = Translation.refusalReason(failure); throw failure }
        }.also { if (it) review(false) else if (notTranslated) error = null }
    }
    val askToLand: (suspend () -> Boolean)? = if (itemId != null) null else suspend {
        write(done.notDeclined) { api.declineDone(projectId, null, "", false) }.also { if (it) review(false) }
    }
    // Open, Change, Move to a follow-up… and Confirm… from the conversation: links into the app, and the owner's doors, after which the
    // conversation is read again.
    val actions = remember(handle, projectId, open) { open?.let { link ->
        suspend fun <T> after(body: suspend () -> T): T = try { body() } finally { app.realtime.refreshSession(); app.realtime.refreshDirectory() }
        CriteriaActions(projectId, openTask = { link("orbit-task:$it") }, openProject = { link("orbit-project:$it") }, openSession = { link("orbit-session:$it") },
            projects = { api.index() },
            move = { key, body -> after { api.moveCriterion(projectId, key, body) } },
            confirm = { criterion, body -> after { api.confirmCriterion(projectId, criterion, body) } },
            upload = { name, mime, bytes -> api.uploadImage(name, mime, bytes) }, image = { api.attachmentBytes(it) })
    } }
    @Composable fun card(inReview: Boolean) = ProjectDoneCard(doc, live, confirmation?.obj("confirmation")?.text("confirmedAt"),
        confirmedById = confirmation?.obj("confirmation")?.text("confirmedById"), openItems = done.openItemsCount(openItems),
        running = done.runningCount(doc), record = record, sealRead = live?.obj("doneRequest") != null || (confirmation?.obj("currentVersion")?.text("digest") != null && doneCheck != null),
        now = Instant.now(), enabled = fresh, error = error, tag = tag, doneCheck = doneCheck,
        onRecord = {
            val body = done.body(doc, live?.text("itemId"), live?.obj("doneRequest"), confirmation?.obj("currentVersion")?.text("digest"))
            if (body != null) write(done.notRecorded) { api.done(projectId, body)?.let { record = it; readsAtRecord = reads } }
        },
        onNotYet = notYet, actions = actions, notTranslated = notTranslated, notTranslatedWhy = notTranslatedWhy,
        onReopen = { if (write(done.notReopened) { api.setStatus(projectId, "OPEN", "reopen:${doc.text("updatedAt")}") }) { record = null; readsAtRecord = null } },
        review = inReview, escalated = escalated, onAskCoordinatorToLand = askToLand)
    val asking = slot is ProjectDone.Slot.Done && !done.recorded(doc, record)
    // In the conversation the question is a preview — its heading, the project and its tally — that opens the whole card in a review
    // sheet, its answers pinned at the sheet's foot (the owner, 2026-11-17; iOS `ProjectDoneCardView`). The receipt is short and stays
    // whole where it arrived: it is the answer left in the conversation.
    // The preview names the project in the owner's language; the card it opens offers Show original.
    val title = (OwnerCardTranslation.project(doc, LocalTranslation.current.cardLanguage) ?: doc).text("title").orEmpty()
    // A receipt answers to nobody: only the question waits for whoever is in charge.
    val work = WorkRef.of(detail)
    AnsweredBy(whoeverIsInCharge(work?.standing).takeIf { asking }, work) { if (asking) CardPreviewView(tag, CardPreview(done.heading,
        "$title · ${done.cardTally(done.counts(doc), done.mainBranch(doc),
            followUps.waitingConfirmation(doc))}", PreviewTone.BLUE), icon = R.drawable.ic_check_circle) { review(true) }
    else Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium,
        color = LocalOrbitColors.current.success.copy(alpha = 0.08f).compositeOver(MaterialTheme.colorScheme.surface)) {
        Column(Modifier.padding(16.dp)) { card(inReview = false) }
    }
    if (reviewing) ModalBottomSheet(onDismissRequest = { review(false) }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        dragHandle = { BottomSheetDefaults.DragHandle() }) {
        Column(Modifier.fillMaxWidth().fillMaxHeight().imePadding().testTag("$tag:review")) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(if (asking) done.heading else done.thisProjectIsDone, style = MaterialTheme.typography.titleMedium,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (asking && title.isNotEmpty()) Text(title, style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                IconButton(onClick = { review(false) }, Modifier.testTag("$tag:close")) { Icon(painterResource(R.drawable.ic_close), l10n.t(Common.close)) }
            }
            HorizontalDivider()
            card(inReview = true)
        }
    } }
    actions?.let { CriteriaDialogs(it) }
}

@Composable
internal fun ProjectDoneDeclineRow(decline: JsonObject) {
    val l10n = LocalOrbitL10n.current
    val reader = LocalAccounts.current.reader
    val done = ProjectDoneWords(l10n, reader)
    val followUps = DoneFollowUpsWords(l10n, reader)
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(10.dp))
        .padding(12.dp).testTag("project-done-decline"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("${done.declineHeading(decline)} · ${done.dateTime(decline.text("declinedAt")) ?: ""}",
            style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
        Text("“${decline.text("note") ?: ""}” ${done.declineHint}",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun ProjectStaleDoneRow(detail: String) {
    val l10n = LocalOrbitL10n.current
    val done = ProjectDoneWords(l10n)
    val followUps = DoneFollowUpsWords(l10n)
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceVariant) {
        Column(Modifier.padding(12.dp)) {
            Text(done.staleHeading, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold)
            Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
