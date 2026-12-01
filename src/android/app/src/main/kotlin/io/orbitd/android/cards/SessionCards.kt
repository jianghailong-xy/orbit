package io.orbitd.android.cards

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.directory.ProjectMergeCard
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.projects.CoordinatorDoneCard
import io.orbitd.android.projects.CoordinatorStartCard
import io.orbitd.android.projects.StartPreview
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.taskprojects.canWrite
import io.orbitd.android.projects.RunSettings
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

/**
 * What a conversation's cards hold between the rail in its transcript and the review that opens over it (A08-2; iOS ConsoleView's
 * `approvalReview` and `ApprovalReviewDrafts`): the doors' one [CardActions], the reads the cards need beside the session's own, the
 * cards this window saw, and which card's review is open. The reader remembers it outside the transcript's recyclable rows, so a
 * review open over a card the list has scrolled away keeps its card, its answers and its press.
 */
@Stable
class SessionCardsModel internal constructor(val handle: SessionHandle, val sessionId: String, val actions: CardActions,
    private val reviewKey: MutableState<String?>, private val scope: CoroutineScope, val evidenceFiles: EvidenceFilesStore) {
    var watches by mutableStateOf<List<InteractionCard>>(emptyList()); internal set
    var created by mutableStateOf<JsonObject?>(null); internal set
    var merged by mutableStateOf<List<JsonObject>>(emptyList()); internal set
    var graph by mutableStateOf<JsonObject?>(null); internal set
    var previous by mutableStateOf<List<InteractionCard>>(emptyList()); internal set
    /** The card whose review is open, by its address — kept across the Activity being recreated. */
    val review: String? get() = reviewKey.value
    /** What this window pressed in the open review: the press its record answers to. */
    var pressed by mutableStateOf<CardPress?>(null); internal set
    /** The merge whose receipt is open (A11-9), from its line in the conversation. */
    var receipt by mutableStateOf<JsonObject?>(null)
    fun open(key: String) { pressed = null; reviewKey.value = key }
    fun close() { reviewKey.value = null; pressed = null }

    /** The CLI running the session where the server doesn't say it but the account's providers do (the reader's console): an approval
     * in a DeepSeek Harness session offers no remember (A07-5). */
    var engine by mutableStateOf<String?>(null); internal set

    /** A08-13: the answers this window sent, by item, each as the record the read will publish — drawn in its question's place from
     * the press until the read carries it (`CoordinatorQuestions.answeredHere`). */
    var answered by mutableStateOf<Map<String, JsonObject>>(emptyMap()); internal set

    /** Every press of this conversation's cards: through the doors, and an answer to the coordinator's question kept as its record
     * once the door took it. */
    fun submit(card: InteractionCard, verb: CardVerb, input: CardInput) {
        val press = actions.submit(handle, card, verb, input)
        val review = pressed?.takeIf { it.card === card && it.verb == verb }
        if (verb != CardVerb.OWNER_ANSWER && review == null) return
        scope.launch {
            press.join()
            val answer = actions.state.value[card.key]?.takeIf { it.binding == card.binding }
            // The review's record keeps what the door answered, whatever the reads make of the card after it.
            if (review != null && pressed === review) pressed = review.copy(state = answer)
            if (verb != CardVerb.OWNER_ANSWER) return@launch
            val taken = answer?.takeIf { it.settled && it.response != null } ?: return@launch
            answered = answered + (card.objectId to CoordinatorQuestions.answeredHere(card.source, input.option, input.text, taken.response))
        }
    }

    /** The server's cards now, and the watches this conversation observes. */
    fun current(session: SessionState): List<InteractionCard> = session.snapshot?.let { snapshot ->
        CardCatalog.session(session.id, snapshot, engine = snapshot.detail.text("engine") ?: engine, answered = answered)
    }.orEmpty() + watches
    /** What the rail draws: the current cards, then the ones it saw that the server stopped publishing, kept to say so. Absence is
     * not success. While reconnecting it is what it last saw. */
    fun shown(session: SessionState, current: List<InteractionCard> = current(session)): List<InteractionCard> =
        (if (session.fresh) current + previous.filter { old -> current.none { it.key == old.key } }.map(::stale) else previous.ifEmpty { current })
            .distinctBy { it.key }.filter { CoordinatorCleanStart.drawsCard(session.snapshot?.detail?.text("createdAt"), it) }.map(::withPlan)
    /** The start card reads the project's task graph beside its request (A11b). */
    fun withPlan(card: InteractionCard) =
        if (card.family == CardFamily.START && graph != null) card.copy(context = JsonObject(card.context + ("plan" to graph!!))) else card
    fun fresh(session: SessionState, card: InteractionCard) =
        session.fresh && actions.valid(handle, session.id) && (card.family != CardFamily.START || graph != null)

    internal companion object {
        fun stale(card: InteractionCard) = card.copy(actions = emptyList(), status = CardPreviews.stale)
    }
}

@Composable
fun rememberSessionCards(app: OrbitApplication, handle: SessionHandle, sessionId: String): SessionCardsModel {
    val review = rememberSaveable(sessionId) { mutableStateOf<String?>(null) }
    val filesPage = rememberSaveable(sessionId) { mutableStateOf<String?>(null) }
    return remember(handle, sessionId) { SessionCardsModel(handle, sessionId, CardActions(app.session, app.realtime, app.processScope), review, app.processScope,
        EvidenceFilesStore(app.session, handle, app.processScope, filesPage)) }
}

/** The signed-in session the cards belong to, or null while another account, another session or no access is showing. */
@Composable
internal fun cardSession(): Pair<OrbitApplication, SessionState>? {
    val resources = LocalReaderResources.current ?: return null
    val app = LocalContext.current.applicationContext as OrbitApplication
    val auth by resources.auth.state.collectAsState()
    val realtime by app.realtime.state.collectAsState()
    if ((auth as? AuthState.SignedIn)?.handle !== resources.handle || realtime.handle !== resources.handle) return null
    val session = realtime.session?.takeIf { it.id == resources.sessionId && !it.accessDenied } ?: return null
    return app to session
}

/** The cards' own reads and bookkeeping, run by the reader whether or not the rail is on screen: what this conversation created,
 * the merges it recorded, the project's task graph for a start card, the watches it observes; the confirmation re-read when its
 * review is due; the stale copies; and the doors' fences restored. A04 is the only live-state owner; these re-read behind its
 * snapshot reads. */
@Composable
fun SessionCardsReads(cards: SessionCardsModel) {
    val (app, session) = cardSession() ?: return
    val sessionCards = remember(session.snapshot) { session.snapshot?.let { CardCatalog.session(session.id, it) }.orEmpty() }
    val current = sessionCards + cards.watches
    val project = session.snapshot?.detail?.text("projectId") ?: session.snapshot?.detail?.obj("project")?.text("id")
    val wantsPlan = current.any { it.family == CardFamily.START }
    // Behind each snapshot read the store lands (`snapshotReads`): a connect, an account event about this conversation or its project,
    // its own stream's, and the minute's safety read. Never on an event about another session (docs/list-freshness-design.md §4 R5).
    LaunchedEffect(session.fresh, cards.handle, session.id, project, session.snapshotReads, wantsPlan) {
        if (!session.fresh) return@LaunchedEffect
        cards.evidenceFiles.readAgain()
        val api = CardAuthority(app.session, cards.handle)
        suspend fun read(path: List<String>, query: List<Pair<String, String>> = emptyList()): JsonElement? = try { api.get(path, query) }
            catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        coroutineScope {
            val tasks = async { read(listOf("sessions", session.id, "created-tasks")) }
            val receipts = async { project?.let { read(listOf("projects", it, "promotions", "merged")) } }
            val plan = async { if (wantsPlan) project?.let { read(listOf("projects", it, "dependency-graph")) } else null }
            val following = listOf(listOf("state" to "ACTIVE"), listOf("state" to "PAUSED"), emptyList(), listOf("needsAttention" to "true")).map { query ->
                async { (read(listOf("watches"), query) as? JsonArray).orEmpty().filterIsInstance<JsonObject>() }
            }
            cards.created = tasks.await() as? JsonObject
            cards.merged = (receipts.await() as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            cards.graph = plan.await() as? JsonObject
            cards.watches = following.flatMap { it.await() }.distinctBy { it.text("id") }
                .filter { ObjectId.same(it.text("observerSessionId"), session.id) }
                .mapNotNull { AuxiliaryCards.watch(session.id, it) }
        }
    }
    // A08-1: a report still with its reviewer is read again a second after its review is due (iOS `scheduleReviewDueRead`), so
    // "Reviewing since" turns into what came of it without waiting for the next event.
    val reviewDue = sessionCards.firstNotNullOfOrNull { card ->
        card.source.obj("waiting")?.obj("review")?.takeIf { card.family == CardFamily.OWNER_CONFIRMATION && it.text("state") == "UNDER_REVIEW" }?.text("dueAt")
    }
    LaunchedEffect(reviewDue) {
        val due = reviewDue?.let { runCatching { java.time.Instant.parse(it) }.getOrNull() } ?: return@LaunchedEffect
        delay((java.time.Duration.between(java.time.Instant.now(), due).toMillis() + 1_000).coerceAtLeast(0))
        app.realtime.refreshSession()
    }
    // Keep only a bounded in-memory history of cards this viewport actually saw. Absence is not success.
    LaunchedEffect(current, session.fresh) {
        if (session.fresh) cards.previous = (current + cards.previous.filter { old -> current.none { it.key == old.key } }
            .map(SessionCardsModel::stale)).take(80)
        try { cards.actions.restore(cards.handle, current) } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { /* Auth/storage errors leave the host's freshness gate closed. */ }
    }
}

/** The measured height available to bring in a waiting card by its top, in px. Zero while the reader positions the rail. */
val LocalCardViewport = compositionLocalOf { 0 }

/** A04 is the only live-state owner. Reconnection/foreground/REST invalidations all feed this rail. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SessionCards(cards: SessionCardsModel, open: (String) -> Unit, discuss: ((String) -> Unit)? = null) {
    val (app, session) = cardSession() ?: return
    val results by cards.actions.state.collectAsState()
    // A question whose answer a turn of this conversation handed to the coordinator is drawn by that turn, once (`AnsweredQuestions`).
    val answered = LocalAnsweredQuestions.current
    val shown = cards.shown(session).filterNot { answered?.leftToItsTurn(it) == true }
    Column(Modifier.fillMaxWidth().testTag("interaction-cards"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (shown.isNotEmpty()) {
            Text("Decisions and requests", style = MaterialTheme.typography.titleMedium)
            TextButton(onClick = { app.realtime.refreshSession() }) { Text("Check status") }
            if (!session.fresh) Text("Reconnecting · actions are unavailable until the server is checked.", style = MaterialTheme.typography.bodySmall)
        }
        val asked = CardFocus.pending(session.id)
        val focus = CardFocus.resolve(asked, shown)
        // A merge that happened is its record's line below, not a candidate that is no longer on offer (iOS closes its card).
        val mergedIds = cards.merged.mapNotNull { it.text("promotionId") }.toSet()
        // The merge candidate whose line this conversation draws: an exception's Review goes to it, and is drawn only while it is here.
        val mergeCard = shown.firstOrNull { it.family == CardFamily.PROMOTION && it.status != CardPreviews.stale }?.objectId
        // The main branch of the project this conversation coordinates, which an exception's rerun or observation names.
        // The project's name, which an owner exception card's subline names, and the project page's coordinator reads and writes,
        // which its coordinator row repairs the coordinator with (board owner-exception-who-fixes).
        val coordinatedProject = session.snapshot?.standing?.get("project") as? JsonObject
        val coordinatedTitle = coordinatedProject?.text("title")
        // The project's escalation window, which Ask again's note names ("with a fresh 2h clock").
        val escalationSeconds = (coordinatedProject?.get("exceptionEscalationSeconds") as? JsonPrimitive)?.longOrNull
        val coordinatorDoors = remember(cards.handle) {
            ProjectCoordinatorDoors(ProjectApi(app.session, cards.handle) { app.canWrite(cards.handle) }) { app.realtime.refreshSession() }
        }
        val coordinatedMain = RunSettings.mainBranchName((session.snapshot?.standing?.get("project") as? JsonObject)?.obj("integration")?.text("upstreamRef"))
        shown.filterNot { it.family == CardFamily.PROMOTION && it.status == CardPreviews.stale && it.objectId in mergedIds }.forEach { card -> key(cards.handle, card.key, card.binding) {
            // A11 hook: the card a project page opened this conversation onto is brought into view once drawn.
            val requester = remember { BringIntoViewRequester() }
            val viewport = LocalCardViewport.current
            val waiting = asked == CardFocus.WAITING
            if (focus != null && CardFocus.matches(focus, card.key) && (!waiting || viewport > 0)) LaunchedEffect(focus, card.key) {
                // Until it is held, the list's scroll is the card's, not the reader's.
                CardFocus.bringIn(session.id) {
                    // The waiting card a project row opened onto shows its top, not its foot: a span from its top nearly the list's height.
                    if (waiting) requester.bringIntoView(Rect(0f, 0f, 1f, viewport * 0.9f))
                    else requester.bringIntoView()
                    // Spent, and then held where it was brought to: the reader re-applies it as the conversation moves around it. Held
                    // once the card has reported where it stands, which on a slow device can be a few frames after it was brought in:
                    // holding before that would hold nothing, and the spent request would leave the card free to drift.
                    withFrameNanos { }
                    repeat(30) { if (CardFocus.position(session.id, card.key) == null) withFrameNanos { } }
                    CardFocus.hold(session.id, card.key, waiting)
                    CardFocus.spend(session.id)
                }
            }
            Box(Modifier.bringIntoViewRequester(requester).onGloballyPositioned { CardFocus.report(session.id, card.key, it.positionInRoot().y) }.then(if (CoordinatorQueue.isSent(card)) Modifier else Modifier.conversationCard())) {
                val preview = CardPreviews.preview(card)
                val fresh = cards.fresh(session, card)
                val result = results[card.key]?.takeIf { it.binding == card.binding } ?: CardActionState()
                val submit = { verb: CardVerb, input: CardInput -> cards.submit(card, verb, input) }
                when {
                    // A08-13: a question that has ended is the record it became, unfolded in place (board card-ui-polish ③).
                    card.family == CardFamily.QUESTION_RECORD -> QuestionRecordCard(card, open = open)
                    // A11-9: the merge into main is one line where it happened; its card is on the project's sessions page, and the line
                    // opens the same review (iOS `PromotionEventLine`, 6b4bef713) — the conversation's way into a review, as a preview is.
                    card.family == CardFamily.PROMOTION -> PromotionEventLine(card.source.takeUnless { card.status == CardPreviews.stale },
                        "${card.key}:preview", Modifier.testTag(card.key)) { cards.open(card.key) }
                    // The start card is its preview here (docs/design/start-card-system.md, 1.1), its standing read off the session's reads.
                    card.family == CardFamily.START -> StartPreview(card, session.snapshot?.standing.orEmpty()) { cards.open(card.key) }
                    // A08-2: a long decision is a compact preview here, answered in its full-height review.
                    preview != null -> CardPreviewView(card, preview) { cards.open(card.key) }
                    // Board-4: the criteria decision's receipt is orange with what it approved folded under it, and the start's receipt
                    // says what the project was started on and with — each its own card, never a list of the record's fields.
                    card.key.startsWith("receipt:") && card.family == CardFamily.CRITERIA_CHANGE -> CriteriaReceiptCard(card)
                    card.key.startsWith("receipt:") && card.family == CardFamily.ACCEPTANCE -> StartReceiptCard(card)
                    CoordinatorQueue.isSent(card) -> SentToCoordinatorLine(card)
                    // A08-17: an exception that became the owner's, or a pause, is its own card (iOS `OwnerItemCardView`).
                    card.family == CardFamily.EXCEPTION -> ExceptionCard(card, fresh, result, mergeCard, open, discuss,
                        review = { promotion -> CardFocus.request(session.id, "promotion:$promotion") }, main = coordinatedMain,
                        projectName = coordinatedTitle, escalationSeconds = escalationSeconds, coordinator = coordinatorDoors, submit = submit)
                    else -> CompositionLocalProvider(LocalEvidenceFiles provides cards.evidenceFiles) { BusinessCard(card, fresh, result, open, discuss, submit) }
                }
            }
        } }
        // A11c: the project's closing card in the conversation that coordinates the project (iOS `ProjectDoneCardView`: a
        // session's `projectId` is set on coordinators alone) — a preview while it asks, whose review sheet is open while [doneReview].
        session.snapshot?.detail?.let { detail -> detail.text("projectId")?.let { coordinated ->
            // The needs-you bar points at this card while it asks: brought into view, and its review opened, as a press on it does.
            val requester = remember { BringIntoViewRequester() }
            val key = NeedsYouLogic.doneKey(coordinated)
            var doneReview by rememberSaveable(session.id, coordinated) { mutableStateOf(false) }
            if (focus != null && CardFocus.matches(focus, key)) LaunchedEffect(focus, key) {
                requester.bringIntoView(); doneReview = true; CardFocus.spend(session.id)
            }
            Box(Modifier.bringIntoViewRequester(requester).conversationCard()) {
                CoordinatorDoneCard(app, cards.handle, session.id, coordinated, detail, session.snapshot?.standing.orEmpty(), session.fresh, open,
                    reviewing = doneReview, review = { doneReview = it })
            }
        } }
        // A11-9: each merge the project made is one line, opening its receipt (iOS `PromotionReceiptLine`).
        PromotionCards.receipts(cards.merged).filter { CoordinatorCleanStart.drawsRecord(session.snapshot?.detail?.text("createdAt"), it.moment) }.forEach { receipt ->
            PromotionReceiptLine(receipt.promotion, "${receipt.id}:line", Modifier.testTag(receipt.id)) { cards.receipt = receipt.promotion }
        }
        // A08-6: what this conversation created is the Tasks card above the composer (`SessionTasksCard`), with what its watches wait on.
        session.snapshot?.background?.forEach { job ->
            DetailFold("Background work · ${job.text("description") ?: job.text("taskId") ?: job.text("id") ?: ""}") {
                CardFields(job, listOf("status", "command", "description", "latestOutput", "output", "outputTail", "exitCode", "killReason"), open)
            }
        }
    }
}

/** A revision that waited for its coordinator and has been handed to it (`CoordinatorQueue`): one line where its card was, saying
 * when (iOS's capsule). */
@Composable
private fun SentToCoordinatorLine(card: InteractionCard) {
    Box(Modifier.fillMaxWidth().testTag(card.key), contentAlignment = Alignment.Center) {
        Text(CoordinatorQueue.sentLine(card.source.text("deliveredAt")?.let { OwnerReview.receiptTime(it) }),
            Modifier.background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(50)).padding(horizontal = 12.dp, vertical = 6.dp),
            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The tone's colour (iOS `approvalChrome`'s tint). */
@Composable
internal fun PreviewTone.color(): Color = when (this) {
    PreviewTone.BLUE -> MaterialTheme.colorScheme.primary
    PreviewTone.PURPLE -> Color(0xFF8E44AD)
    PreviewTone.ORANGE -> LocalOrbitColors.current.needsYou
}

/**
 * A long decision as the conversation shows it (A08-2; iOS `ApprovalReviewLayout`'s compact preview): one press — its heading, its
 * summary in three lines, then "View details & act" — that opens the full review. No provenance, no fields, no buttons here; a
 * preview that asks nothing any more is dimmed and says "View details".
 */
@Composable
internal fun CardPreviewView(card: InteractionCard, preview: CardPreview, reason: String? = null, mark: String? = null, onOpen: () -> Unit) =
    CardPreviewView(card.key, preview, reason, mark, onOpen)

/** The same preview for a card that is not one of the session's interaction cards — the project's closing card (`CoordinatorDoneCard`). */
@Composable
internal fun CardPreviewView(key: String, preview: CardPreview, reason: String? = null, mark: String? = null, onOpen: () -> Unit) {
    val tone = preview.tone.color()
    Box(Modifier.testTag(key)) { Column(Modifier.fillMaxWidth().alpha(if (preview.dimmed) 0.72f else 1f)
        .background(tone.copy(alpha = 0.07f), RoundedCornerShape(14.dp)).border(1.dp, tone.copy(alpha = 0.28f), RoundedCornerShape(14.dp))
        .clickable(role = Role.Button, onClick = onOpen).testTag("$key:preview").padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // The kind's mark in its tinted square, where it has one (the start card's ▶, as iOS draws it).
            Box(Modifier.size(22.dp).background(tone.copy(alpha = 0.16f), RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
                mark?.let { Text(it, Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.labelMedium, color = tone) }
            }
            Text(preview.title, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            preview.badge?.let {
                Text(it, Modifier.background(tone.copy(alpha = 0.16f), RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
                    style = MaterialTheme.typography.labelSmall, color = tone, maxLines = 1)
            }
        }
        if (preview.summary.isNotBlank()) Text(preview.summary, style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
        // Why a preview that no longer asks is only there to be read, in one line; its press then reads View details, muted.
        reason?.let { Text(it, Modifier.testTag("$key:reason"), style = MaterialTheme.typography.bodySmall, color = LocalOrbitColors.current.needsYou) }
        HorizontalDivider(color = tone.copy(alpha = 0.28f))
        val press = if (reason != null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(preview.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = press)
            Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp), tint = press)
        }
    } }
}

/**
 * The full-height review a preview opens (A08-2; iOS `ApprovalReviewSheet`): the card whole, its buttons pinned under it, a ✕ that
 * closes it. Hosted by the reader outside the transcript's rows; the answers typed in it are kept per card version while it closes
 * and opens again ([states]). After this window's own press it says so — "Sending your answer…", then the record the card became:
 * the card as it was asked, read-only, and where its buttons were, who did what and when — and about 2 s later it leaves on its own.
 * A refused answer, an answer from another end and a record opened from the conversation stay until closed. A request that went
 * away says that instead of drawing nothing, and stays until closed too.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CardReviewSheet(cards: SessionCardsModel, states: SaveableStateHolder, open: (String) -> Unit, discuss: ((String) -> Unit)?) {
    val key = cards.review ?: return
    val (app, session) = cardSession() ?: return
    val results by cards.actions.state.collectAsState()
    val card = cards.shown(session).firstOrNull { it.key == key }
    val result = card?.let { results[it.key]?.takeIf { r -> r.binding == it.binding } } ?: CardActionState()
    // The press is judged on the card it was made on, which the reads may have moved on from since.
    val press = cards.pressed?.takeIf { it.card.key == key }
    val pressResult = press?.let { it.state ?: results[it.card.key]?.takeIf { r -> r.binding == it.card.binding } } ?: CardActionState()
    val phase = press?.let { CardPreviews.phase(it.card, pressResult, it.verb) } ?: CardPreviews.Phase.CARD
    val record = if (phase == CardPreviews.Phase.RECORDED) press?.let { CardPreviews.record(it.card, it.verb, pressResult, it.at) } else null
    val preview = card?.let { CardPreviews.preview(it) }
    // Read again as it opens: what it shows is the server's now, not the preview's.
    LaunchedEffect(key) { app.realtime.refreshSession() }
    LaunchedEffect(phase) { if (phase == CardPreviews.Phase.CLOSED) cards.close() }
    // The record confirms the press, and then the review gets out of the way (the owner's call of 2026-11-02; iOS `ApprovalReviewSheet`).
    // A coordinator's question never reaches RECORDED, and its record reads the same whoever answered, so only the door taking this
    // press counts: refused because another end answered first, the card is a record all the same, and that one stays to be read.
    val answeredHere = phase == CardPreviews.Phase.RECORDED ||
        press?.verb == CardVerb.OWNER_ANSWER && pressResult.settled && card?.family == CardFamily.QUESTION_RECORD
    // Closing by hand clears `key`, so this function returns at its top and this effect leaves the composition, timer and all: no timer
    // outlives its review to close the next one.
    LaunchedEffect(key, answeredHere) { if (answeredHere) { delay(2_000); cards.close() } }
    val title = when {
        record != null -> record.title
        card == null -> CardPreviews.requestClosed
        phase == CardPreviews.Phase.SENDING -> CardPreviews.sendingTitle
        else -> preview?.title ?: card.title
    }
    // The start review is a full-screen sheet as wide as the window (docs/design/start-card-system.md, section 8), drawing its own
    // heading — FROM ORBIT and Close — while it asks; its record and the other cards keep this sheet's.
    val start = (press?.card ?: card)?.family == CardFamily.START
    val startReview = card?.family == CardFamily.START && record == null && phase != CardPreviews.Phase.SENDING
    ModalBottomSheet(onDismissRequest = { cards.close() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        sheetMaxWidth = if (start) Dp.Unspecified else BottomSheetDefaults.SheetMaxWidth,
        dragHandle = if (start) null else ({ BottomSheetDefaults.DragHandle() })) {
        Column(Modifier.fillMaxWidth().fillMaxHeight().imePadding().testTag("card-review")) {
            if (!startReview) Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f).testTag("card-review:title"), style = MaterialTheme.typography.titleMedium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconButton(onClick = { cards.close() }, Modifier.testTag("card-review:close")) {
                    Icon(painterResource(R.drawable.ic_close), CardPreviews.close)
                }
            }
            // A refusal since it opened reads at the top, where the eye is after a press (iOS's banner).
            if (!startReview && card != null && phase == CardPreviews.Phase.CARD && press != null && !result.busy && !result.settled) result.message?.let {
                Text(it, Modifier.fillMaxWidth().background(LocalOrbitColors.current.needsYou.copy(alpha = 0.12f)).padding(horizontal = 16.dp, vertical = 8.dp)
                    .testTag("card-review:banner"), style = MaterialTheme.typography.bodySmall, color = LocalOrbitColors.current.needsYou, maxLines = 4)
            }
            if (!startReview) HorizontalDivider()
            when {
                // The record is drawn from the card as it was pressed: the reads may have moved it on, or taken it away.
                record != null && press != null -> Column(Modifier.fillMaxSize().testTag("card-review:record")) {
                    Box(Modifier.weight(1f)) {
                        if (press.card.family == CardFamily.START) CoordinatorStartCard(press.card, session.snapshot?.standing.orEmpty(), false, pressResult, open,
                            null, press.input) { _, _ -> }
                        else BusinessCard(press.card, false, pressResult, open, null, { _, _ -> }, review = true, recorded = press.input)
                    }
                    HorizontalDivider()
                    RecordFooter(record)
                }
                card == null -> Centered { Text(CardPreviews.noLongerWaiting, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge) }
                phase == CardPreviews.Phase.SENDING -> Centered {
                    CircularProgressIndicator()
                    Text(CardPreviews.sending, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                else -> states.SaveableStateProvider("review:${card.key}") {
                    val fresh = cards.fresh(session, card)
                    // A hand-off to the composer closes the review first: the reply is typed under the conversation.
                    val talk = discuss?.let { into -> { context: String -> cards.close(); into(context) } }
                    val submit = { verb: CardVerb, input: CardInput ->
                        cards.pressed = CardPress(card, verb, input, java.time.Instant.now()); cards.submit(card, verb, input) }
                    // A question answered with its review open is its record now: the review replays it — and, drawn by the turn that
                    // told the coordinator, what that turn said.
                    if (card.family == CardFamily.QUESTION_RECORD) QuestionRecordReview(card, LocalAnsweredQuestions.current?.told(card), open)
                    else if (card.family == CardFamily.START) CoordinatorStartCard(card, session.snapshot?.standing.orEmpty(), fresh, result, open, talk,
                        close = { cards.close() }, submit = submit)
                    else if (card.family == CardFamily.PROMOTION) PromotionCardReview(cards, session, card, fresh, result)
                    else BusinessCard(card, fresh, result, open, talk, submit, review = true)
                }
            }
        }
    }
}

/** The merge review as the conversation opens it (A11-9; iOS `PromotionReviewSheet` with the console as its source): the candidate as
 * this conversation last read it, the project's criteria and open items beside it — and, for a blocked one, the landing in front of it,
 * off the integration read the session read makes while it is blocked (iOS befc9694c) — and its presses through this conversation's
 * doors. A decline that went through closes it. */
@Composable
private fun PromotionCardReview(cards: SessionCardsModel, session: SessionState, card: InteractionCard, fresh: Boolean, result: CardActionState) {
    val standing = session.snapshot?.standing.orEmpty()
    val criteria = (standing["project"] as? JsonObject)?.objects("acceptanceCriteriaItems").orEmpty()
    val met = criteria.takeIf { it.isNotEmpty() }?.let { items -> items.count { (it["satisfied"] as? JsonPrimitive)?.booleanOrNull == true } to items.size }
    var declined by remember(card.key) { mutableStateOf(false) }
    LaunchedEffect(declined, result.settled) { if (declined && result.settled) cards.close() }
    fun press(verb: CardVerb) {
        if (verb == CardVerb.DECLINE_MERGE) declined = true
        cards.actions.submit(cards.handle, card, verb, CardInput())
    }
    val view = card.source.takeUnless { card.status == CardPreviews.stale }
    PromotionReview(view, met, PromotionCards.holder(card.objectId, standing["openItems"] as? JsonObject),
        acting = result.busy, error = result.message?.takeIf { !result.busy && !result.settled }, tag = card.key,
        enabled = fresh && !result.uncertain && !result.settled,
        confirm = { press(CardVerb.CONFIRM_MERGE) }, decline = { press(CardVerb.DECLINE_MERGE) }, cancel = { press(CardVerb.CANCEL_MERGE) },
        blockedBy = view?.let { ProjectMergeCard.blockedByLine(it, standing["integration"] as? JsonObject) })
}

/** The receipt a merge's line in this conversation opens (A11-9), hosted beside the review so the rail's rows cannot dismiss it. */
@Composable
fun CardReceiptSheet(cards: SessionCardsModel, openLanding: ((String) -> Unit)? = null) {
    cards.receipt?.let { PromotionReceiptSheet(it, openLanding = openLanding) { cards.receipt = null } }
}

@Composable
private fun Centered(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally, content = content)
}

/** Where the record's buttons were (the coordinator question's footer, `QuestionRecordReview`): a round icon, who did what and when,
 * and what came of it. */
@Composable
private fun RecordFooter(record: CardRecord) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val (icon, tint) = when (record.icon) {
        CardRecord.Icon.CHECK -> R.drawable.ic_check_circle to LocalOrbitColors.current.success
        CardRecord.Icon.KEPT -> R.drawable.ic_refresh to secondary
        CardRecord.Icon.REFUSED -> R.drawable.ic_x_circle to secondary
    }
    Column(Modifier.fillMaxWidth().heightIn(max = 420.dp).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp)
        .testTag("card-review:footer"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(icon), null, Modifier.size(16.dp), tint = tint)
            Text(record.line, Modifier.testTag("card-review:footer-line"), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
        }
        record.detail?.let {
            Text(it, Modifier.padding(start = 22.dp).testTag("card-review:footer-detail"), style = MaterialTheme.typography.bodySmall, color = secondary)
        }
        record.receipt?.let { ReceiptFold(it) }
    }
}

/** What a recorded acceptance confirmation opens to (web `AcceptanceReceiptFold`): closed, a brand-coloured reading control; open,
 * the change rows, the numbered words, a note and the seal. */
@Composable
internal fun ReceiptFold(receipt: AcceptanceReceipt, tag: String = "card-review", indent: Dp = 22.dp) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val colors = LocalOrbitColors.current
    var open by rememberSaveable { mutableStateOf(false) }
    Text(if (open) CardPreviews.receiptCloseLabel else receipt.openLabel,
        Modifier.padding(start = indent, top = 6.dp).clickable { open = !open }.testTag("$tag:receipt-toggle"),
        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.primary)
    if (!open) return
    Column(Modifier.padding(start = indent, top = 6.dp).testTag("$tag:receipt-fold"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        receipt.changes.forEach { row ->
            val tone = when (row.mark) { "+" -> colors.success; "↑" -> colors.needsYou; else -> secondary }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(row.mark, color = tone, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Bold))
                Column {
                    Text(row.kind, color = tone, style = MaterialTheme.typography.labelSmall)
                    Text(row.text, style = MaterialTheme.typography.bodySmall)
                    row.was?.let { Text(it, color = secondary, style = MaterialTheme.typography.labelSmall) }
                }
            }
        }
        receipt.criteria.forEach { item ->
            Text(buildAnnotatedString {
                item.ordinal?.let { append("$it. ") }
                if (item.text != null) append(item.text)
                else withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = secondary)) { append(CardPreviews.receiptWordsGone) }
                item.tags.forEach { tag ->
                    append(" ")
                    withStyle(SpanStyle(fontSize = 11.sp, color = if (tag == CardPreviews.receiptTagNew) colors.success else colors.needsYou)) { append(tag) }
                }
            }, style = MaterialTheme.typography.bodySmall)
        }
        receipt.note?.let { Text(it, color = secondary, style = MaterialTheme.typography.bodySmall) }
        Text(receipt.seal, color = secondary, style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace))
    }
}
