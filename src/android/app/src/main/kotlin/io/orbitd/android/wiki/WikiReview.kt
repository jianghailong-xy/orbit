package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import io.orbitd.android.core.i18n.generated.Common

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.LoadingMessage
import io.orbitd.android.directory.StatusMessage
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.toast.OrbitToasts
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.Instant
import io.orbitd.android.ui.OrbitDropdownMenu

/** Where a press on Review goes (iOS `WikiReviewActions`). */
internal class WikiReviewActions(
    val decide: (WikiLogic.ReviewCard, String, String?) -> Unit = { _, _, _ -> },
    val edit: (WikiLogic.ReviewCard) -> Unit = {},
    val openSession: (String) -> Unit = {},
    /** A challenge's Amend: the owner's version of the entry it names. */
    val amend: (WikiLogic.ReviewCard) -> Unit = {},
    /** A challenge's Retire…, confirmed in its dialog: the reason given there goes on the record. */
    val retire: (WikiLogic.ReviewCard, String) -> Unit = { _, _ -> },
)

/** Review: the current space's proposals waiting for the owner, one card at a time (iOS `WikiReviewView`). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WikiReviewScreen(store: WikiStore, route: OrbitRoute, data: DirectoryData, nav: WikiNav) {
    val l10n = LocalOrbitL10n.current
    val state by store.state.collectAsState()
    val scope = rememberCoroutineScope()
    val now = rememberMinuteClock()
    // The card a form is open on, by id; looked up among every waiting op, so an answer in flight keeps its form.
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var amending by rememberSaveable { mutableStateOf<String?>(null) }
    var notice by rememberSaveable { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    LaunchedEffect(store, state.currentSpace?.id) { store.loadReview() }
    // The entries the waiting ops name — an amend's "before", a retire's title — read as the queue changes.
    val queue = state.review.map { it.id }
    LaunchedEffect(queue) { store.loadEntriesNamed(store.state.value.reviewCards) }
    val cards = state.reviewCards
    PageBar.Bind(route, title = WikiCopy.reviewTitle(l10n), subtitle = reviewSubtitle(cards, now, l10n))

    /** A refusal opens the alert with the server's reason; an answer that landed floats its outcome with the entry under it. */
    fun finish(answer: String?, card: WikiLogic.ReviewCard, action: String, renamed: String? = null) {
        if (answer != null) notice = answer
        else {
            val entry = card.op.entryId?.let { store.state.value.detail(it)?.entry }
            OrbitToasts.show(WikiLogic.decidedToast(card.op.op, action, l10n = l10n), renamed ?: WikiLogic.knownTitle(card, entry))
        }
    }
    val actions = WikiReviewActions(
        decide = { card, action, reason -> scope.launch { finish(store.decide(card, action, reason), card, action) } },
        edit = { editing = it.id },
        openSession = nav::session,
        amend = { amending = it.id },
        retire = { card, note -> scope.launch { finish(store.decide(card, "retire", note = note), card, "retire") } })
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = {
        scope.launch { refreshing = true; try { store.loadReview() } finally { refreshing = false } }
    }, modifier = Modifier.fillMaxSize().testTag("wiki-review")) {
        when {
            state.reviewState.hasLoaded || state.review.isNotEmpty() ->
                WikiReviewPage(cards, entry = { id -> state.detail(id)?.entry }, now = now, busy = state.busy, actions = actions,
                    mode = WikiModeLogic.mode(state.currentSpace?.settings))
            state.reviewState.lastLoadFailed -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                StatusMessage(l10n.t(Wiki.reviewLoadFailed), "") { scope.launch { store.loadReview() } }
            }
            else -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingMessage(l10n.t(Common.loading)) }
        }
    }
    val waiting = WikiLogic.reviewCards(state.review)
    waiting.firstOrNull { it.id == editing }?.let { card ->
        WikiProposalForm(card, card.op.entryId?.let { state.detail(it)?.entry }, close = { editing = null }) { edited ->
            val answer = store.decide(card, "edit", edited = edited)
            finish(answer, card, "edit", renamed = edited["title"].text())
            answer == null
        }
    }
    waiting.firstOrNull { it.id == amending }?.let { card ->
        card.op.entryId?.let { state.detail(it)?.entry }?.let { entry ->
            WikiChallengeAmendForm(entry, close = { amending = null }) { edited ->
                val answer = store.decide(card, "amend", edited = edited)
                finish(answer, card, "amend", renamed = edited["title"].text())
                answer == null
            }
        }
    }
    WikiRefusalAlert(WikiCopy.decideFailed(l10n), notice) { notice = null }
}

/** "Review" over how many proposals from how many sessions, and how old the oldest is. */
internal fun reviewSubtitle(cards: List<WikiLogic.ReviewCard>, now: Instant, l10n: OrbitL10n = wikiEnL10n): String {
    if (cards.isEmpty()) return WikiCopy.noReview(l10n)
    var line = WikiCopy.proposalsFrom(cards.size, WikiLogic.proposingSessions(cards), l10n = l10n)
    WikiLogic.oldestProposal(cards)?.let { WikiDate.relative(it, now, l10n = l10n) }?.let { line += " · " + WikiCopy.oldest(it, l10n = l10n) }
    return line
}

/** The owner's title and one line, each trimmed (iOS `WikiEntryChanges`; a key left out is not sent). */
private fun entryChanges(title: String?, summary: String?, extra: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
    title?.let { put("title", it) }; summary?.let { put("summary", it) }; extra()
}

/** A challenge's Amend: the owner's version of the entry it names, written as the owner's revision. Only what
 * changed is sent, and with nothing changed the answer waits: an Amend that changes nothing is a Keep. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WikiChallengeAmendForm(entry: WikiEntry, close: () -> Unit, submit: suspend (JsonObject) -> Boolean) {
    val l10n = LocalOrbitL10n.current
    var title by rememberSaveable(entry.id) { mutableStateOf(entry.title ?: "") }
    var summary by rememberSaveable(entry.id) { mutableStateOf(entry.summary ?: "") }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val newTitle = title.trim(); val newSummary = summary.trim()
    val changedTitle = newTitle.takeIf { it != (entry.title ?: "").trim() }
    val changedSummary = newSummary.takeIf { it != (entry.summary ?: "").trim() }
    WikiSheet(saving, close, Modifier.testTag("wiki-amend-form")) {
        SheetBar(WikiModeCopy.amend(l10n), WikiModeCopy.cancel(l10n), WikiModeCopy.amend(l10n),
            confirmEnabled = !saving && (changedTitle != null || changedSummary != null) && newTitle.isNotEmpty(),
            confirmTag = "wiki-amend-form-save", cancel = close, cancelEnabled = !saving) {
            saving = true
            val edited = entryChanges(changedTitle, changedSummary)
            scope.launch { val landed = submit(edited); saving = false; if (landed) close() }
        }
        Column(Modifier.padding(16.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth().testTag("wiki-amend-form-title"),
                placeholder = { Text(WikiCopy.titlePlaceholder(l10n)) }, singleLine = true)
            OutlinedTextField(summary, { summary = it }, Modifier.fillMaxWidth().testTag("wiki-amend-form-summary"),
                placeholder = { Text(WikiCopy.summaryPlaceholder(l10n)) }, minLines = 2, maxLines = 5)
            Text(WikiModeCopy.amendNote(l10n), style = WikiType.label, color = WikiPalette.secondary)
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** Edit on a Review card: the owner's version of the proposal's title and one line, accepted as theirs. For an
 * amendment the other changes it proposed ride along untouched. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WikiProposalForm(card: WikiLogic.ReviewCard, entry: WikiEntry?, close: () -> Unit, submit: suspend (JsonObject) -> Boolean) {
    val l10n = LocalOrbitL10n.current
    val draft = card.op.payload["entry"] ?: card.op.payload["changes"]
    var title by rememberSaveable(card.id) { mutableStateOf(draft["title"].text() ?: entry?.title ?: "") }
    var summary by rememberSaveable(card.id) { mutableStateOf(draft["summary"].text() ?: entry?.summary ?: "") }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    /** An add or a supersede merges it over the draft on the server; an amend's version replaces the proposed changes,
     * so the ones this form does not show are carried over. */
    fun edited() = entryChanges(title.trim(), summary.trim()) {
        val proposed = card.op.payload["changes"]
        if (card.op.op == "amend" && proposed is JsonObject) {
            proposed["fields"]?.let { put("fields", it) }
            (proposed["topics"] as? JsonArray)?.let { topics -> put("topics", JsonArray(topics.mapNotNull { it.text()?.let(::JsonPrimitive) })) }
            (proposed["aliases"] as? JsonArray)?.let { aliases -> put("aliases", JsonArray(aliases.mapNotNull { it.text()?.let(::JsonPrimitive) })) }
            // As written, not as echoed: the server's copy carries keys an anchor is refused with.
            (proposed["anchors"] as? JsonArray)?.let { anchors -> put("anchors", JsonArray(anchors.map(WikiLogic::anchorInput))) }
        }
    }
    WikiSheet(saving, close, Modifier.testTag("wiki-proposal-form")) {
        SheetBar(WikiCopy.reviewEdit(l10n), "Cancel", WikiCopy.accept(l10n), confirmEnabled = !saving && title.isNotBlank(),
            confirmTag = "wiki-proposal-form-save", cancel = close, cancelEnabled = !saving) {
            saving = true
            val version = edited()
            scope.launch { val landed = submit(version); saving = false; if (landed) close() }
        }
        Column(Modifier.padding(16.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth().testTag("wiki-proposal-form-title"),
                placeholder = { Text(WikiCopy.titlePlaceholder(l10n)) }, singleLine = true)
            OutlinedTextField(summary, { summary = it }, Modifier.fillMaxWidth().testTag("wiki-proposal-form-summary"),
                placeholder = { Text(WikiCopy.summaryPlaceholder(l10n)) }, minLines = 2, maxLines = 5)
            Text(WikiCopy.acceptNote(l10n), style = WikiType.label, color = WikiPalette.secondary)
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** Review: the proposals waiting for the owner, one card at a time with its position ("1 of 3"), filtered by the
 * tabs, and what applies without asking under them (iOS `WikiReviewPage`). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WikiReviewPage(cards: List<WikiLogic.ReviewCard>, entry: (String) -> WikiEntry?, now: Instant, busy: Boolean,
    actions: WikiReviewActions, mode: String = "manual") {
    val l10n = LocalOrbitL10n.current
    var tab by rememberSaveable { mutableStateOf(WikiLogic.ReviewTab.ALL) }
    // Kept across a decision and a tab change, and clamped to the queue that is there, rather than sent back to the first card.
    var index by rememberSaveable { mutableIntStateOf(0) }
    val visible = WikiLogic.cards(cards, tab)
    val at = WikiLogic.clampedIndex(index, visible.size)
    val scroll = rememberScrollState()
    // When the card shown changes — an answer took the last one away, or Previous, Next or a tab moved on — the new one is
    // read from its head, not with its answers under the finger that just pressed one (owner, 2026-11-07: four presses in
    // a row answered four challenges). The card the page opened on stays where the page put it.
    val shown = at?.let { visible[it].id }
    var lastShown by rememberSaveable { mutableStateOf(shown) }
    LaunchedEffect(shown) { if (shown != lastShown) { lastShown = shown; scroll.scrollTo(0) } }
    Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(16.dp).testTag("wiki-review-page"),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            WikiLogic.ReviewTab.entries.forEachIndexed { i, each ->
                SegmentedButton(selected = tab == each, onClick = { tab = each },
                    shape = SegmentedButtonDefaults.itemShape(i, WikiLogic.ReviewTab.entries.size),
                    modifier = Modifier.testTag("wiki-review-tab:${each.name.lowercase()}"), icon = {}) {
                    Text(WikiLogic.tabLabel(each, cards, l10n = l10n), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                }
            }
        }
        if (at != null) {
            if (visible.size > 1) ReviewPager(at, visible.size) { index = it }
            key(visible[at].id) { WikiReviewCard(visible[at], visible[at].op.entryId?.let(entry), now, busy, actions) }
        } else Text(WikiCopy.noReview(l10n), Modifier.fillMaxWidth().padding(vertical = 28.dp).testTag("wiki-review-empty"),
            style = WikiType.subtext, color = WikiPalette.secondary, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        AutoAccept(mode)
    }
}

/** One card at a time: where this one is in the queue, and the way to the ones either side. */
@Composable
private fun ReviewPager(at: Int, count: Int, go: (Int) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { go(maxOf(0, at - 1)) }, enabled = at > 0, modifier = Modifier.testTag("wiki-review-previous")) {
            Icon(painterResource(R.drawable.ic_back), null, Modifier.size(16.dp)); Spacer(Modifier.width(4.dp)); Text(WikiCopy.previous(l10n), style = WikiType.label)
        }
        Text(WikiCopy.ofCount(at + 1, count, l10n = l10n), Modifier.weight(1f).testTag("wiki-review-position"),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            style = WikiType.label.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"), color = WikiPalette.secondary)
        TextButton(onClick = { go(minOf(count - 1, at + 1)) }, enabled = at < count - 1, modifier = Modifier.testTag("wiki-review-next")) {
            Text(WikiCopy.next(l10n), style = WikiType.label); Spacer(Modifier.width(4.dp))
            Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(16.dp))
        }
    }
}

/** What applies without asking, and what always asks. */
@Composable
private fun AutoAccept(mode: String) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.035f), RoundedCornerShape(14.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(WikiCopy.autoAccept(l10n), Modifier.semantics { heading() }, style = WikiType.subtext.copy(fontWeight = FontWeight.Bold))
        Text(WikiCopy.autoAcceptHint(l10n), style = WikiType.label, color = WikiPalette.secondary)
        AutoRow(WikiCopy.reinforce(l10n), WikiCopy.reinforceNote(l10n))
        AutoRow(WikiCopy.challenge(l10n), WikiCopy.challengeNote(l10n))
        Text(buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(WikiCopy.alwaysAsks(l10n)) }
            append(" · " + WikiCopy.alwaysAsksNote(mode, l10n = l10n))
        }, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f), RoundedCornerShape(10.dp)).padding(10.dp),
            style = WikiType.label)
    }
}

@Composable
private fun AutoRow(title: String, note: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("✓", Modifier.clearAndSetSemantics {}, style = WikiType.label.copy(fontWeight = FontWeight.SemiBold), color = LocalOrbitColors.current.success)
        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(title, style = WikiType.subtext.copy(fontWeight = FontWeight.SemiBold))
            Text(note, style = WikiType.label, color = WikiPalette.secondary)
        }
    }
}

/** One pending proposal: what it is and who proposed it, the warning a web-derived one carries, its title and
 * content, what it cites and stands on, what it resembles, and the answers (iOS `WikiReviewCard`). */
@Composable
internal fun WikiReviewCard(card: WikiLogic.ReviewCard, entry: WikiEntry?, now: Instant, busy: Boolean, actions: WikiReviewActions) {
    val l10n = LocalOrbitL10n.current
    val op = card.op
    val isRetire = op.op == "retire"
    // A challenge is answered about the entry it names: Keep, Amend… — never a decision's — or Retire…, which asks first.
    val isChallenge = op.op == "challenge"
    val amendable = isChallenge && WikiLogic.amendable(card, entry)
    var retiring by rememberSaveable(card.id) { mutableStateOf(false) }
    val tainted = op.tainted == true
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.035f), RoundedCornerShape(14.dp))
        .border(BorderStroke(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)), RoundedCornerShape(14.dp))
        .padding(14.dp).testTag("wiki-review-card:${op.id}"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        CardHead(card, entry, now, actions)
        if (isChallenge) ChallengeLine(op, entry)
        // A spot check: already applied, and what each answer does to it.
        if (op.spotCheck == true) Text(buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(WikiCopy.spotCheckLabel(l10n)) }
            append(" · " + WikiCopy.spotCheckNote(op.op, l10n = l10n))
        }, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primary.copy(alpha = 0.10f), RoundedCornerShape(10.dp))
            .padding(10.dp).testTag("wiki-review-spot-check"), style = WikiType.label)
        if (tainted) Text(buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(WikiCopy.webDerived(l10n)) }
            append(" · " + WikiCopy.webDerivedWarning(l10n))
        }, Modifier.fillMaxWidth().background(WikiPalette.amberWash, RoundedCornerShape(10.dp)).padding(10.dp).testTag("wiki-review-web-derived"),
            style = WikiType.label)
        val title = WikiLogic.cardTitle(card, entry, l10n = l10n)
        Text(if (isRetire) "Retire “$title”" else title, Modifier.semantics { heading() }.testTag("wiki-review-card-title"),
            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold))
        if (isRetire) RetireFields(op) else CardContent(card, entry)
        if (isChallenge) ChallengeAfter(amendable)
        // The approval cards' stack: full width, the prominent answer on top. A challenge's has none: none of its answers
        // is "do what this card proposes".
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            when {
                isRetire -> {
                    AnswerButton(WikiCopy.reviewRetire(l10n), "retire-accept", prominent = true, enabled = !busy) { actions.decide(card, "accept", null) }
                    AnswerButton(WikiCopy.keep(l10n), "retire-keep", enabled = !busy) { actions.decide(card, "reject", "not_true") }
                }
                isChallenge -> {
                    AnswerButton(WikiModeCopy.reconfirm(l10n), "keep", enabled = !busy) { actions.decide(card, "reconfirm", null) }
                    if (amendable) AnswerButton(WikiModeCopy.amendAnswer(l10n), "amend", enabled = !busy && entry != null) { actions.amend(card) }
                    AnswerButton(WikiModeCopy.retireAnswer(l10n), "challenge-retire", danger = true, enabled = !busy) { retiring = true }
                }
                else -> {
                    AnswerButton(WikiCopy.accept(l10n), "accept", prominent = true, enabled = !busy) { actions.decide(card, "accept", null) }
                    AnswerButton(WikiCopy.reviewEdit(l10n), "edit", enabled = !busy) { actions.edit(card) }
                    RejectMenu(enabled = !busy) { reason -> actions.decide(card, "reject", reason) }
                }
            }
        }
        if (isChallenge) Text(WikiModeCopy.challengeWaits(l10n), style = WikiType.label, color = WikiPalette.secondary)
        else if (!isRetire) Text(if (tainted) WikiCopy.webDerivedNote(l10n) else WikiCopy.acceptNote(l10n), style = WikiType.label, color = WikiPalette.secondary)
    }
    if (retiring) ChallengeRetireDialog(op.payload["reason"].text() ?: "", close = { retiring = false }) { note -> actions.retire(card, note) }
}

/** [danger]: an answer that cannot be undone, outlined in the error colour. */
@Composable
private fun AnswerButton(label: String, tag: String, prominent: Boolean = false, danger: Boolean = false, enabled: Boolean, onClick: () -> Unit) {
    val modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("wiki-review-$tag")
    if (prominent) Button(onClick = onClick, enabled = enabled, modifier = modifier) { Text(label) }
    else if (danger) OutlinedButton(onClick = onClick, enabled = enabled, modifier = modifier,
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
        border = BorderStroke(1.dp, if (enabled) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f))) { Text(label) }
    else OutlinedButton(onClick = onClick, enabled = enabled, modifier = modifier) { Text(label) }
}

/** A challenge's After row, right above its answers: what each answer shown does to the entry, its word first, and
 * Retire's in the error colour — it cannot be undone. */
@Composable
private fun ChallengeAfter(amendable: Boolean) {
    val l10n = LocalOrbitL10n.current
    val danger = MaterialTheme.colorScheme.error
    val lines = listOfNotNull(Triple(WikiModeCopy.reconfirm(l10n), WikiModeCopy.afterKeep(l10n), false),
        Triple(WikiModeCopy.amend(l10n), WikiModeCopy.afterAmend(l10n), false).takeIf { amendable },
        Triple(WikiModeCopy.retire(l10n), WikiModeCopy.afterRetire(l10n), true))
    Column(Modifier.testTag("wiki-review-after"), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(WikiCopy.afterLabel(l10n), style = WikiType.label, color = WikiPalette.secondary)
        lines.forEach { (word, after, red) ->
            Text(buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = if (red) danger else Color.Unspecified)) { append(word) }
                append(" · $after")
            }, style = WikiType.prose)
        }
    }
}

/** A challenge's Retire…: the entry page's own dialog — what retiring does and that it is final, then the reason, which
 * starts as the challenge's own and goes on the record. Retire, in red, takes a reason; Cancel leaves the card as it was. */
@Composable
private fun ChallengeRetireDialog(reason: String, close: () -> Unit, retire: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var why by rememberSaveable { mutableStateOf(reason) }
    AlertDialog(onDismissRequest = close, title = { Text(WikiCopy.retire(l10n)) },
        text = { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(WikiCopy.retireNote(l10n))
            // A long reason scrolls inside the field rather than pushing the buttons off the dialog.
            OutlinedTextField(why, { why = it }, Modifier.fillMaxWidth().testTag("wiki-review-challenge-retire-reason"),
                placeholder = { Text(WikiCopy.reasonPlaceholder(l10n)) }, maxLines = 5)
        } },
        confirmButton = { TextButton(onClick = { close(); retire(why.trim()) }, enabled = why.isNotBlank(),
            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
            modifier = Modifier.testTag("wiki-review-challenge-retire-confirm")) { Text(WikiCopy.retireConfirm(l10n)) } },
        dismissButton = { TextButton(onClick = close, modifier = Modifier.testTag("wiki-review-challenge-retire-cancel")) { Text(l10n.t(Common.cancel)) } },
        modifier = Modifier.testTag("wiki-review-challenge-retire-dialog"))
}

/** Reject ▾: the four reasons, headed by where the reason goes. */
@Composable
private fun RejectMenu(enabled: Boolean, reject: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var open by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth()) {
        OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("wiki-review-reject")) {
            Text(WikiCopy.reject(l10n)); Spacer(Modifier.width(4.dp)); Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(12.dp))
        }
        OrbitDropdownMenu(open, { open = false }) {
            Text(WikiCopy.rejectReasonFoot(l10n), Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = WikiType.label, color = WikiPalette.secondary)
            WikiCopy.rejectReasons.forEach { reason ->
                DropdownMenuItem(text = { Text(WikiCopy.rejectReasonLabel(reason, l10n = l10n)) }, modifier = Modifier.testTag("wiki-review-reject:$reason"),
                    onClick = { open = false; reject(reason) })
            }
        }
    }
}

/** The op's chip and the kind, then who proposed it and when. */
@Composable
private fun CardHead(card: WikiLogic.ReviewCard, entry: WikiEntry?, now: Instant, actions: WikiReviewActions) {
    val l10n = LocalOrbitL10n.current
    val kind = WikiLogic.cardKind(card, entry)?.let(WikiCopy::kindLabel) ?: ""
    val `when` = card.changeset.createdAt?.let { WikiDate.relative(it, now, l10n = l10n) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(WikiLogic.cardChip(card.op.op, l10n = l10n), Modifier.background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), RoundedCornerShape(4.dp))
                .padding(horizontal = 6.dp, vertical = 2.dp), style = WikiType.meta.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold),
                color = MaterialTheme.colorScheme.primary)
            Text(kind.ifEmpty { WikiCopy.entryWord(l10n) }, style = WikiType.label.copy(fontWeight = FontWeight.SemiBold))
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(WikiCopy.proposedBy(l10n), style = WikiType.label, color = WikiPalette.secondary)
            val session = card.changeset.sessionId
            // The name takes what the label and the time leave, and is the one cut short (iOS's `.lineLimit(1)`).
            if (session != null) TextButton(onClick = { actions.openSession(session) }, contentPadding = PaddingValues(horizontal = 4.dp),
                modifier = Modifier.weight(1f, fill = false).heightIn(min = 48.dp).testTag("wiki-review-proposer")) {
                Text(WikiLogic.proposedBy(card.changeset, l10n = l10n), style = WikiType.label, maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            } else Text(WikiLogic.proposedBy(card.changeset, l10n = l10n), Modifier.weight(1f, fill = false), style = WikiType.label, color = WikiPalette.secondary)
            `when`?.let { Text("· $it", style = WikiType.label, color = WikiPalette.secondary) }
        }
    }
}

/** What a challenge is about, in the amber a Web-derived card wears: each anchor that broke and the commit of main it
 * was checked on; a challenge about something else says its own reason. */
@Composable
private fun ChallengeLine(op: WikiChangesetOp, entry: WikiEntry?) {
    val l10n = LocalOrbitL10n.current
    val broken = WikiModeLogic.brokenAnchors(entry?.anchors, l10n = l10n)
    val ref = WikiModeLogic.challengeRef(entry?.anchors)
    val secondary = WikiPalette.secondary
    val text = buildAnnotatedString {
        if (broken.isEmpty()) {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(WikiModeCopy.challenged(l10n)) }
            append(" · " + (op.payload["reason"].text() ?: WikiModeCopy.challengeWaits(l10n)))
        } else {
            broken.forEachIndexed { i, anchor ->
                if (i > 0) append("; ")
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(if (anchor.state == "changed") "Changed" else "Missing") }
                append(" · " + anchor.label)
            }
            if (ref != null) withStyle(SpanStyle(color = secondary)) { append(" · " + WikiModeCopy.checkedOnMain(ref, l10n = l10n)) }
        }
    }
    Row(Modifier.fillMaxWidth().background(WikiPalette.amberWash, RoundedCornerShape(10.dp)).padding(10.dp).testTag("wiki-review-challenge")
        .semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("◎", Modifier.clearAndSetSemantics {}, style = WikiType.label, color = Color(0xFFFF9500))
        Text(text, style = WikiType.label)
    }
}

/** A retire: why, what backs it, and what happens after. */
@Composable
private fun RetireFields(op: WikiChangesetOp) {
    val l10n = LocalOrbitL10n.current
    val sources = sourceLines(op, l10n)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Labelled(WikiCopy.reasonLabel(l10n), listOf(op.payload["reason"].text() ?: "—"))
        Labelled(WikiCopy.evidenceLabel(l10n), sources.ifEmpty { listOf("—") })
        Labelled(WikiCopy.afterLabel(l10n), listOf(WikiCopy.afterRetire(l10n)))
    }
}

/** Anything else: an amendment's diff, or the proposal's fields; then its sources, anchors and the entries it resembles. */
@Composable
private fun CardContent(card: WikiLogic.ReviewCard, entry: WikiEntry?) {
    val l10n = LocalOrbitL10n.current
    val op = card.op
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        val hunks = WikiLogic.changesDiff(entryContent(entry), op.payload["changes"], l10n = l10n)
        if (hunks.isNotEmpty()) hunks.forEach { Diff(it) }
        else {
            val fields = op.payload["entry"]["fields"] ?: entry?.fields
            WikiLogic.fieldRows(WikiLogic.cardKind(card, entry), fields, l10n = l10n).forEach { row -> Labelled(row.label, row.lines) }
        }
        Labelled(WikiCopy.sources(l10n), sourceLines(op, l10n).ifEmpty { listOf("—") })
        Labelled(WikiCopy.anchors(l10n), WikiLogic.reviewAnchorLines(op.payload["entry"], entry?.anchors).ifEmpty { listOf("—") }, mono = true)
        Similar(op.similar.orEmpty())
    }
}

/** The named entry's current content, as a diff reads its "before". */
private fun entryContent(entry: WikiEntry?): JsonElement? = entry?.let {
    buildJsonObject {
        it.title?.let { v -> put("title", v) }
        it.summary?.let { v -> put("summary", v) }
        it.fields?.let { v -> put("fields", v) }
        it.topics?.let { v -> put("topics", JsonArray(v.map(::JsonPrimitive))) }
        it.aliases?.let { v -> put("aliases", JsonArray(v.map(::JsonPrimitive))) }
        it.anchors?.let { v -> put("anchors", io.orbitd.android.core.protocol.Wire.json.encodeToJsonElement(
            kotlinx.serialization.builtins.ListSerializer(WikiAnchor.serializer()), v)) }
    }
}

/** The quotes the proposal cites, each the way the web lists it — the quote, then that it has not been checked yet. */
private fun sourceLines(op: WikiChangesetOp, l10n: OrbitL10n = wikiEnL10n): List<String> = (op.payload["sources"] as? JsonArray).orEmpty().mapNotNull { source ->
    val word = WikiLogic.sourceWord(source["kind"].text(), l10n = l10n)
    val quote = source["quote"].text()
    if (quote.isNullOrEmpty()) word.ifEmpty { null } else "“$quote” — $word · ${WikiCopy.quoteUnverified(l10n)}"
}

/** What the proposal resembles, and the note that says none. */
@Composable
private fun Similar(matches: List<WikiSimilar>) {
    val l10n = LocalOrbitL10n.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(WikiCopy.similarEntries(l10n), style = WikiType.label.copy(fontWeight = FontWeight.SemiBold))
            if (matches.isEmpty()) Text(WikiCopy.similarNone(l10n), style = WikiType.label, color = WikiPalette.secondary)
        }
        matches.forEach { match ->
            Text(listOf(match.title ?: match.id, match.kind?.let(WikiCopy::kindLabel) ?: "").filter { it.isNotEmpty() }.joinToString(" · "),
                style = WikiType.label, color = WikiPalette.secondary)
        }
    }
}

@Composable
private fun Labelled(label: String, lines: List<String>, mono: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(label, style = WikiType.label, color = WikiPalette.secondary)
        // The dash that says "none" is a word, not code, whatever the row holds.
        lines.forEach { line -> Text(line, if (line == "—") Modifier.semantics { contentDescription = WikiCopy.similarNone(l10n) } else Modifier,
            style = if (mono && line != "—") WikiType.mono else WikiType.prose) }
    }
}

/** One field's red and green lines. */
@Composable
private fun Diff(hunk: WikiDiffHunk) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(hunk.label, style = WikiType.label, color = WikiPalette.secondary)
        Column(Modifier.fillMaxWidth().background(Color.Transparent, RoundedCornerShape(8.dp))) {
            hunk.lines.forEach { line ->
                Text("${if (line.added) "+" else "-"} ${line.text}", Modifier.fillMaxWidth()
                    .background((if (line.added) Color(0xFF34C759) else Color(0xFFFF3B30)).copy(alpha = 0.12f))
                    .padding(horizontal = 8.dp, vertical = 3.dp), style = WikiType.mono)
            }
        }
    }
}
