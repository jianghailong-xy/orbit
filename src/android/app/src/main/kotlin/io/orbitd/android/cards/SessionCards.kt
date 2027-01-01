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
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.LandingCandidateWords
import io.orbitd.android.core.landing.ProjectLandingCandidate
import io.orbitd.android.core.landing.ProjectOpenItemLandings
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.directory.ProjectMergeCard
import io.orbitd.android.teams.AnswersToStrip
import io.orbitd.android.teams.CardAnsweredBy
import io.orbitd.android.teams.LocalCardAnswerer
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.projects.CoordinatorDoneCard
import io.orbitd.android.projects.CoordinatorStartCard
import io.orbitd.android.projects.StartPreview
import io.orbitd.android.projects.RunSettings
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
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
            answered = answered + (card.objectId to CoordinatorQuestions.answeredHere(card.source, input.option, input.text, taken.response,
                readerId = handle.account.userId))
        }
    }

    /** The server's cards now. Watches live in `WatchStore` (`SessionWatches` and `SessionTasksCard`), never in this rail, as on iOS. */
    fun current(session: SessionState): List<InteractionCard> = session.snapshot?.let { snapshot ->
        CardCatalog.session(session.id, snapshot, engine = snapshot.detail.text("engine") ?: engine, answered = answered)
    }.orEmpty()
    /** What the rail draws: the current cards, then the ones it saw that the server stopped publishing (except those replaced by
     * their receipts), kept to say so. Absence is not success. While reconnecting it is what it last saw. */
    fun shown(session: SessionState, current: List<InteractionCard> = current(session)): List<InteractionCard> {
        val mergedIds = merged.mapNotNull { it.text("promotionId") }.toSet()
        val projectStarted = (session.snapshot?.standing?.get("project") as? JsonObject)?.get("startedAt")
            ?.let { it != JsonNull } == true
        val kept = if (session.fresh) {
            current + SessionCardPlacement.retainStale(current, previous, mergedIds, projectStarted).map(::stale)
        } else {
            previous.ifEmpty { current }
        }
        return kept.distinctBy { it.key }
            .filterNot { it.family == CardFamily.PROMOTION && it.status == CardPreviews.stale && it.objectId in mergedIds }
            .filter { CoordinatorCleanStart.drawsCard(session.snapshot?.detail?.text("createdAt"), it) }
            .map(::withPlan)
    }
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
    return remember(handle, sessionId) { SessionCardsModel(handle, sessionId, CardActions(app.session, app.realtime, app.processScope) { app.l10nStore.l10n }, review, app.processScope,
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
 * the merges it recorded, the project's task graph for a start card; the confirmation re-read when its review is due; the stale
 * copies; and the doors' fences restored. A04 is the only live-state owner; these re-read behind its snapshot reads. */
@Composable
fun SessionCardsReads(cards: SessionCardsModel) {
    val resources = LocalReaderResources.current ?: return
    val app = LocalContext.current.applicationContext as OrbitApplication
    val auth by resources.auth.state.collectAsState()
    val realtime by app.realtime.state.collectAsState()
    if ((auth as? AuthState.SignedIn)?.handle !== resources.handle || realtime.handle !== resources.handle) return
    val sessionId = resources.sessionId ?: return
    val liveSession = realtime.session?.takeIf { it.id == sessionId }
    if (liveSession?.accessDenied == true) return
    // The session's created tasks (`GET /sessions/:id/created-tasks`): start immediately on open
    // from `LocalReaderResources` (alongside `subagents` and `WorktreeBar`), without waiting for
    // `RealtimeStore` to publish `realtime.session` or finish `RealtimeRest.session`'s serial
    // project/confirmation waterfall (`session.fresh`, which also saturates OkHttp's per-host
    // connections on a project session). Subsequent `snapshotReads` re-read once per snapshot
    // (never on unrelated sessions, docs/list-freshness-design.md §4 R5), keeping the last good
    // snapshot across transient failures.
    LaunchedEffect(cards.handle, sessionId) {
        val api = CardAuthority(app.session, cards.handle)
        suspend fun readCreated(): Boolean {
            val next = try { api.get(listOf("sessions", sessionId, "created-tasks")) as? JsonObject }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { null }
            if (next != null) cards.created = next
            return next != null
        }
        val initialOk = readCreated()
        val startReads = app.realtime.state.value.session?.takeIf { it.id == sessionId }?.snapshotReads ?: 0L
        var lastReads = if (!initialOk && startReads == 0L) 0L else maxOf(1L, startReads)
        app.realtime.state
            .map { it.session?.takeIf { s -> s.id == sessionId && !s.accessDenied && s.fresh }?.snapshotReads ?: 0L }
            .distinctUntilChanged()
            .filter { it > lastReads }
            .collect { reads ->
                lastReads = reads
                readCreated()
            }
    }
    val session = liveSession ?: return
    val current = remember(session.snapshot) { session.snapshot?.let { CardCatalog.session(session.id, it) }.orEmpty() }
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
            val receipts = async { project?.let { read(listOf("projects", it, "promotions", "merged")) } }
            val plan = async { if (wantsPlan) project?.let { read(listOf("projects", it, "dependency-graph")) } else null }
            cards.merged = (receipts.await() as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            cards.graph = plan.await() as? JsonObject
        }
    }
    // A08-1: a report still with its reviewer is read again a second after its review is due (iOS `scheduleReviewDueRead`), so
    // "Reviewing since" turns into what came of it without waiting for the next event.
    val reviewDue = current.firstNotNullOfOrNull { card ->
        card.source.obj("waiting")?.obj("review")?.takeIf { card.family == CardFamily.OWNER_CONFIRMATION && it.text("state") == "UNDER_REVIEW" }?.text("dueAt")
    }
    LaunchedEffect(reviewDue) {
        val due = reviewDue?.let { runCatching { java.time.Instant.parse(it) }.getOrNull() } ?: return@LaunchedEffect
        delay((java.time.Duration.between(java.time.Instant.now(), due).toMillis() + 1_000).coerceAtLeast(0))
        app.realtime.refreshSession()
    }
    // Keep only a bounded in-memory history of cards this viewport actually saw. Absence is not success; replaced cards are dropped.
    LaunchedEffect(current, session.fresh, cards.merged) {
        if (session.fresh) {
            val mergedIds = cards.merged.mapNotNull { it.text("promotionId") }.toSet()
            val projectStarted = (session.snapshot?.standing?.get("project") as? JsonObject)?.get("startedAt")
                ?.let { it != JsonNull } == true
            cards.previous = (current + SessionCardPlacement.retainStale(current, cards.previous, mergedIds, projectStarted)
                .map(SessionCardsModel::stale)).take(80)
        }
        try { cards.actions.restore(cards.handle, current) } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { /* Auth/storage errors leave the host's freshness gate closed. */ }
    }
}

/** The measured height available to bring in a waiting card by its top, in px. Zero while the reader positions the rail. */
val LocalCardViewport = compositionLocalOf { 0 }

/** Shared session-level rendering inputs for decision and request cards placed anywhere in the transcript (head, inline, or tail). */
@Stable
internal class SessionCardsEnv(
    val app: OrbitApplication,
    val session: SessionState,
    val results: Map<String, CardActionState>,
    val asked: String?,
    val focus: String?,
    val mergeCard: String?,
    val coordinatedMain: String,
    /** In a team, the work this conversation goes by: who sees it and who its cards answer to. */
    val work: WorkRef?,
)

@Composable
internal fun rememberSessionCardsEnv(
    cards: SessionCardsModel,
    allShown: List<InteractionCard>,
): SessionCardsEnv? {
    val (app, session) = cardSession() ?: return null
    val results by cards.actions.state.collectAsState()
    val asked = CardFocus.pending(session.id)
    val focus = CardFocus.resolve(asked, allShown)
    val mergeCard = allShown.firstOrNull { it.family == CardFamily.PROMOTION && it.status != CardPreviews.stale }?.objectId
    val coordinatedProject = session.snapshot?.standing?.get("project") as? JsonObject
    val coordinatedMain = RunSettings.mainBranchName(coordinatedProject?.obj("integration")?.text("upstreamRef"))
    return SessionCardsEnv(app, session, results, asked, focus, mergeCard, coordinatedMain,
        WorkRef.of(session.snapshot?.detail))
}

/** The frame a card in the conversation is drawn in: what brings it into view when it is asked for by [key], and reports where it stands. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SessionCardFrame(key: String, env: SessionCardsEnv, modifier: Modifier = Modifier.conversationCard(), content: @Composable BoxScope.() -> Unit) {
    val session = env.session
    val requester = remember { BringIntoViewRequester() }
    val viewport = LocalCardViewport.current
    val waiting = env.asked == CardFocus.WAITING
    if (env.focus != null && CardFocus.matches(env.focus, key) && (!waiting || viewport > 0)) LaunchedEffect(env.focus, key) {
        // Until it is held, the list's scroll is the card's, not the reader's.
        CardFocus.bringIn(session.id) {
            // The waiting card a project row opened onto shows its top, not its foot: a span from its top nearly the list's height.
            if (waiting) requester.bringIntoView(Rect(0f, 0f, 1f, viewport * 0.9f))
            else requester.bringIntoView()
            // Spent, and then held where it was brought to: the reader re-applies it as the conversation moves around it. Held
            // once the card has reported where it stands, which on a slow device can be a few frames after it was brought in:
            // holding before that would hold nothing, and the spent request would leave the card free to drift.
            withFrameNanos { }
            repeat(30) { if (CardFocus.position(session.id, key) == null) withFrameNanos { } }
            CardFocus.hold(session.id, key, waiting)
            CardFocus.spend(session.id)
        }
    }
    Box(Modifier.bringIntoViewRequester(requester).onGloballyPositioned { CardFocus.report(session.id, key, it.positionInRoot().y) }
        .then(modifier), content = content)
}

/** The cards of one place in the conversation, in order: decisions an agent recorded one after another are one card (`DecisionRecords`). */
@Composable
internal fun SessionCardItems(
    placed: List<InteractionCard>,
    cards: SessionCardsModel,
    env: SessionCardsEnv,
    open: (String) -> Unit,
    discuss: ((String) -> Unit)? = null,
) = DecisionRecords.runs(placed).forEach { run ->
    val first = run.first()
    if (run.size == 1) key(cards.handle, first.key, first.binding) { SessionCardItem(first, cards, env, open, discuss) }
    else key(cards.handle, "records", first.key) {
        val asked = env.focus?.let { focus -> run.firstOrNull { CardFocus.matches(focus, it.key) }?.key }
        // The record asked for stays the one this card is held by once the request is spent.
        var held by remember { mutableStateOf(first.key) }
        if (asked != null) held = asked
        SessionCardFrame(held, env) {
            CompositionLocalProvider(LocalEvidenceFiles provides cards.evidenceFiles) { DecisionRecordsCard(run, asked) }
        }
    }
}

/** One decision/request card rendered inline at its chronological moment or in the tail rail (matching iOS `DeliveredDecisionCardView`). */
@Composable
internal fun SessionCardItem(
    card: InteractionCard,
    cards: SessionCardsModel,
    env: SessionCardsEnv,
    open: (String) -> Unit,
    discuss: ((String) -> Unit)? = null,
) {
    val session = env.session
    SessionCardFrame(card.key, env, if (CoordinatorQueue.isSent(card)) Modifier else Modifier.conversationCard()) {
        val preview = CardPreviews.preview(card, LocalOrbitL10n.current)
        val fresh = cards.fresh(session, card)
        val result = env.results[card.key]?.takeIf { it.binding == card.binding } ?: CardActionState()
        val submit = { verb: CardVerb, input: CardInput -> cards.submit(card, verb, input) }
        CardAnsweredBy(card, env.work) {
            // A card that waits for somebody else is only read.
            val answerable = fresh && LocalCardAnswerer.current == null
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
            card.key.startsWith("receipt:") && card.family == CardFamily.EVIDENCE ->
                CompositionLocalProvider(LocalEvidenceFiles provides cards.evidenceFiles) { EvidenceReceiptCard(card) }
            CoordinatorQueue.isSent(card) -> SentToCoordinatorLine(card)
            // A08-17: a landing whose runner went silent, work that landed unconfirmed, or a pause, is its own card (iOS `OwnerItemCardView`).
            card.family == CardFamily.EXCEPTION -> ExceptionCard(card, answerable, result, env.mergeCard, open, discuss,
                review = { promotion -> CardFocus.request(session.id, "promotion:$promotion") }, main = env.coordinatedMain, submit = submit)
            else -> CompositionLocalProvider(LocalEvidenceFiles provides cards.evidenceFiles) { BusinessCard(card, answerable, result, open, discuss, submit) }
        } }
    }
}

/** One coordinator project-done card or receipt, drawn where it belongs (tail while asking, at its `doneAt` moment once recorded). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SessionDoneCardItem(
    cards: SessionCardsModel,
    env: SessionCardsEnv,
    open: (String) -> Unit,
) {
    val session = env.session
    val detail = session.snapshot?.detail ?: return
    val coordinated = detail.text("projectId") ?: return
    val requester = remember { BringIntoViewRequester() }
    val key = NeedsYouLogic.doneKey(coordinated)
    var doneReview by rememberSaveable(session.id, coordinated) { mutableStateOf(false) }
    if (env.focus != null && CardFocus.matches(env.focus, key)) LaunchedEffect(env.focus, key) {
        requester.bringIntoView(); doneReview = true; CardFocus.spend(session.id)
    }
    Box(Modifier.bringIntoViewRequester(requester).conversationCard()) {
        CoordinatorDoneCard(env.app, cards.handle, session.id, coordinated, detail, session.snapshot?.standing.orEmpty(), session.fresh, open,
            reviewing = doneReview, review = { doneReview = it })
    }
}

/** One merged promotion receipt line (iOS `PromotionReceiptLine`), placed at its merge instant. */
@Composable
internal fun SessionPromotionReceiptItem(cards: SessionCardsModel, receipt: PromotionReceipt) {
    PromotionReceiptLine(receipt.promotion, "${receipt.id}:line", Modifier.testTag(receipt.id)) { cards.receipt = receipt.promotion }
}

/** A04 is the only live-state owner. Reconnection/foreground/REST invalidations all feed this rail. Draws only the cards
 * belonging at the tail (live questions, pending approvals, asking done card); timestamped records and exceptions are placed
 * inline in the transcript by `SessionReader` (matching iOS `TranscriptRows`, with no "Decisions and requests" header or "Check status" button). */
@Composable
internal fun SessionCards(
    cards: SessionCardsModel,
    open: (String) -> Unit,
    discuss: ((String) -> Unit)? = null,
    tailCards: List<InteractionCard>? = null,
    includeDone: Boolean = true,
    includeMerges: Boolean = false,
    env: SessionCardsEnv? = null,
    awaitingLandingCandidate: ProjectLandingCandidate? = null,
    showLandingApprovalReveal: Boolean = true,
    onRevealLandingCandidate: ((String) -> Unit)? = null,
) {
    val answered = LocalAnsweredQuestions.current
    val startConfirmations = LocalStartConfirmations.current
    val resolvedEnv = env ?: run {
        val (_, session) = cardSession() ?: return
        val all = cards.shown(session).filterNot { answered?.leftToItsTurn(it) == true || startConfirmations?.leftToItsTurn(it) == true }
        rememberSessionCardsEnv(cards, all)
    } ?: return
    val session = resolvedEnv.session
    val drawn = tailCards ?: cards.shown(session).filterNot { answered?.leftToItsTurn(it) == true || startConfirmations?.leftToItsTurn(it) == true }
    val awaitingCandidate = (awaitingLandingCandidate
        ?: ProjectOpenItemLandings.awaitingLandingCandidate(session.snapshot?.standing?.get("openItems") as? JsonObject))
        ?.takeIf { it.isAwaitingOwner && !it.approvalQueued }
    Column(Modifier.fillMaxWidth().testTag("interaction-cards"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        drawn.forEach { card ->
            key(cards.handle, card.key, card.binding) {
                SessionCardItem(card, cards, resolvedEnv, open, discuss)
            }
        }
        if (showLandingApprovalReveal && awaitingCandidate != null) {
            key("landing-approval:${awaitingCandidate.id}") {
                LandingApprovalRevealCard(
                    candidate = awaitingCandidate,
                    modifier = Modifier.conversationCard(),
                    onReveal = {
                        onRevealLandingCandidate?.invoke(awaitingCandidate.id)
                            ?: CardFocus.request(session.id, CardFocus.landing(awaitingCandidate.id))
                    },
                )
            }
        }
        if (includeDone) SessionDoneCardItem(cards, resolvedEnv, open)
        if (includeMerges) {
            PromotionCards.receipts(cards.merged).filter { CoordinatorCleanStart.drawsRecord(session.snapshot?.detail?.text("createdAt"), it.moment) }
                .forEach { receipt -> SessionPromotionReceiptItem(cards, receipt) }
        }
        // A08-6: what this conversation created is the Tasks card above the composer (`SessionTasksCard`), with what its watches wait on,
        // and its background work is the Background row above the composer (`BackgroundTray`) — never dumped into the transcript as iOS doesn't.
    }
}

/**
 * Compact approval reveal surface in [SessionCards] for an `AWAITING_OWNER` Agent-First Landing
 * candidate (Phase 2): tapping Review scrolls to or reveals the candidate card in the transcript.
 */
@Composable
internal fun LandingApprovalRevealCard(
    candidate: ProjectLandingCandidate,
    onReveal: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val tone = LocalOrbitColors.current.needsYou
    val tag = "landing-approval:${candidate.id}"
    Row(
        modifier
            .fillMaxWidth()
            .background(tone.copy(alpha = 0.08f), RoundedCornerShape(14.dp))
            .border(1.5.dp, tone, RoundedCornerShape(14.dp))
            .clickable(role = Role.Button, onClick = onReveal)
            .padding(horizontal = 14.dp, vertical = 12.dp)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            Modifier.size(22.dp).background(tone.copy(alpha = 0.16f), RoundedCornerShape(6.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.ic_check_circle), null, Modifier.size(14.dp).clearAndSetSemantics {}, tint = tone)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            val landingCopy = LandingCandidateWords(LocalOrbitL10n.current)
            Text(
                landingCopy.readyToMerge(candidate.targetBranch, candidate.taskCount),
                Modifier.testTag("$tag:title"),
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val subtitle = listOfNotNull(
                landingCopy.awaitingYourApproval,
                candidate.shortTreeSha?.let { landingCopy.verifiedTree(it) },
            ).joinToString(" · ")
            Text(
                subtitle,
                Modifier.testTag("$tag:subtitle"),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Text(
            LocalOrbitL10n.current.t(Sessions.approvalReview),
            Modifier.testTag("$tag:review"),
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
            color = tone,
            maxLines = 1,
            softWrap = false,
        )
    }
}

/** A revision that waited for its coordinator and has been handed to it (`CoordinatorQueue`): one line where its card was, saying
 * when (iOS's capsule). */
@Composable
private fun SentToCoordinatorLine(card: InteractionCard) {
    Box(Modifier.fillMaxWidth().testTag(card.key), contentAlignment = Alignment.Center) {
        Text(CoordinatorQueue.sentLine(card.source.text("deliveredAt")?.let { OwnerReview.receiptTime(it) }, LocalOrbitL10n.current),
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

/** The preview's icon in its 22dp tinted square (matching iOS `ApprovalHeader` symbols). */
private fun previewIcon(family: CardFamily): Int = when (family) {
    CardFamily.QUESTION, CardFamily.OWNER_QUESTION -> R.drawable.ic_question_bubble
    CardFamily.PLAN -> R.drawable.ic_plan
    CardFamily.BATCH, CardFamily.DAG -> R.drawable.ic_created_tasks
    CardFamily.BLOCKER, CardFamily.CRITERIA_CHANGE -> R.drawable.ic_warning
    CardFamily.START -> R.drawable.ic_play
    else -> R.drawable.ic_check_circle
}

/**
 * A long decision as the conversation shows it (A08-2; iOS `ApprovalReviewLayout`'s compact preview): one press — its heading, its
 * summary in three lines, then "View details & act" — that opens the full review. No provenance, no fields, no buttons here; a
 * preview that asks nothing any more is dimmed and says "View details". An open coordinator question wears the solid heavier border
 * (iOS `CoordinatorQuestionCardView`'s `emphasized: open`).
 */
@Composable
internal fun CardPreviewView(card: InteractionCard, preview: CardPreview, reason: String? = null, mark: String? = null,
    icon: Int? = previewIcon(card.family), onOpen: () -> Unit) =
    CardPreviewView(card.key, preview, reason, mark, icon,
        emphasized = card.family == CardFamily.OWNER_QUESTION && !preview.dimmed, onOpen = onOpen)

/** The same preview for a card that is not one of the session's interaction cards — the project's closing card (`CoordinatorDoneCard`). */
@Composable
internal fun CardPreviewView(key: String, preview: CardPreview, reason: String? = null, mark: String? = null,
    icon: Int? = null, emphasized: Boolean = false, onOpen: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val tone = preview.tone.color()
    val borderWidth = if (emphasized) 1.5.dp else 1.dp
    val borderColor = if (emphasized) tone else tone.copy(alpha = 0.28f)
    Box(Modifier.testTag(key)) { Column(Modifier.fillMaxWidth().alpha(if (preview.dimmed) 0.72f else 1f)
        .background(tone.copy(alpha = 0.07f), RoundedCornerShape(14.dp)).border(borderWidth, borderColor, RoundedCornerShape(14.dp))
        .clickable(role = Role.Button, onClick = onOpen).testTag("$key:preview").padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // The kind's icon in its tinted square (iOS `ApprovalHeader`).
            Box(Modifier.size(22.dp).background(tone.copy(alpha = 0.16f), RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
                when {
                    icon != null -> Icon(painterResource(icon), null, Modifier.size(14.dp).clearAndSetSemantics {}, tint = tone)
                    mark != null -> Text(mark, Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.labelMedium, color = tone)
                }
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
        AnswersToStrip()
        reason?.let { Text(it, Modifier.testTag("$key:reason"), style = MaterialTheme.typography.bodySmall, color = LocalOrbitColors.current.needsYou) }
        HorizontalDivider(color = tone.copy(alpha = 0.28f))
        val press = if (reason != null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (LocalCardAnswerer.current != null) CardPreviews.viewDetails else preview.label(l10n), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = press)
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
    val l10n = LocalOrbitL10n.current
    val (app, session) = cardSession() ?: return
    val results by cards.actions.state.collectAsState()
    val card = cards.shown(session).firstOrNull { it.key == key }
    val result = card?.let { results[it.key]?.takeIf { r -> r.binding == it.binding } } ?: CardActionState()
    // The press is judged on the card it was made on, which the reads may have moved on from since.
    val press = cards.pressed?.takeIf { it.card.key == key }
    val pressResult = press?.let { it.state ?: results[it.card.key]?.takeIf { r -> r.binding == it.card.binding } } ?: CardActionState()
    val phase = press?.let { CardPreviews.phase(it.card, pressResult, it.verb) } ?: CardPreviews.Phase.CARD
    val record = if (phase == CardPreviews.Phase.RECORDED) press?.let { CardPreviews.record(it.card, it.verb, pressResult, it.at, l10n = l10n) } else null
    val preview = card?.let { CardPreviews.preview(it, l10n) }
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
        card == null -> l10n.t(Sessions.approvalRequestClosed)
        phase == CardPreviews.Phase.SENDING -> l10n.t(Sessions.approvalSendingTitle)
        else -> preview?.title ?: card.titleIn(l10n)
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
                    Icon(painterResource(R.drawable.ic_close), l10n.t(Common.close))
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
                card == null -> Centered { Text(l10n.t(Sessions.approvalRequestNotWaiting), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge) }
                phase == CardPreviews.Phase.SENDING -> Centered {
                    CircularProgressIndicator()
                    Text(l10n.t(Sessions.approvalSending), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                else -> states.SaveableStateProvider("review:${card.key}") {
                    val fresh = cards.fresh(session, card)
                    // A hand-off to the composer closes the review first: the reply is typed under the conversation.
                    val talk = discuss?.let { into -> { context: String -> cards.close(); into(context) } }
                    val submit = { verb: CardVerb, input: CardInput ->
                        cards.pressed = CardPress(card, verb, input, java.time.Instant.now()); cards.submit(card, verb, input) }
                    // A question answered with its review open is its record now: the review replays it — and, drawn by the turn that
                    // told the coordinator, what that turn said.
                    CardAnsweredBy(card, WorkRef.of(session.snapshot?.detail), inReview = true) {
                        val answerable = fresh && LocalCardAnswerer.current == null
                        if (card.family == CardFamily.QUESTION_RECORD) QuestionRecordReview(card, LocalAnsweredQuestions.current?.told(card), open)
                        else if (card.family == CardFamily.START) CoordinatorStartCard(card, session.snapshot?.standing.orEmpty(), fresh, result, open, talk,
                            close = { cards.close() }, submit = submit)
                        else if (card.family == CardFamily.PROMOTION) PromotionCardReview(cards, session, card, answerable, result)
                        else BusinessCard(card, answerable, result, open, talk, submit, review = true)
                    }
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
        blockedBy = view?.let { ProjectMergeCard.blockedByLine(it, standing["integration"] as? JsonObject, LocalOrbitL10n.current) })
}

/** The receipt a merge's line in this conversation opens (A11-9), hosted beside the review so the rail's rows cannot dismiss it. */
@Composable
fun CardReceiptSheet(cards: SessionCardsModel) {
    cards.receipt?.let { PromotionReceiptSheet(it) { cards.receipt = null } }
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
    val l10n = LocalOrbitL10n.current
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val colors = LocalOrbitColors.current
    var open by rememberSaveable { mutableStateOf(false) }
    Text(if (open) l10n.t(Sessions.approvalReceiptHide) else receipt.openLabel(l10n),
        Modifier.padding(start = indent, top = 6.dp).clickable { open = !open }.testTag("$tag:receipt-toggle"),
        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.primary)
    if (!open) return
    Column(Modifier.padding(start = indent, top = 6.dp).testTag("$tag:receipt-fold"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (receipt.changes.isNotEmpty()) {
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f), RoundedCornerShape(8.dp))
                .padding(horizontal = 10.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                receipt.changes.forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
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
            }
        }
        receipt.criteria.forEach { item ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(buildAnnotatedString {
                    item.ordinal?.let { append("$it. ") }
                    if (item.text != null) append(item.text)
                    else withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = secondary)) { append(l10n.t(Sessions.approvalReceiptWordsGone)) }
                }, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall)
                item.tags.forEach { pill ->
                    val pillTone = if (pill == CardPreviews.receiptTagNew || pill == l10n.t(Sessions.approvalReceiptTagNew)) colors.success else colors.needsYou
                    Text(pill, Modifier.background(pillTone.copy(alpha = 0.14f), RoundedCornerShape(50))
                        .padding(horizontal = 5.dp, vertical = 2.dp),
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp, fontFamily = FontFamily.Monospace),
                        color = pillTone, maxLines = 1)
                }
            }
        }
        receipt.note?.let { Text(it, color = secondary, style = MaterialTheme.typography.bodySmall) }
        Text(receipt.seal, color = secondary, style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace))
    }
}
