package io.orbitd.android.wiki

import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.DataKind
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/** A read whose failure leaves its part out, without swallowing cancellation as `runCatching` would. */
internal suspend fun <T> optional(read: suspend () -> T): T? = try { read() }
    catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }

/** OrbitKit `ListLoadState`: in flight, answered at least once, and whether the latest answer failed. */
internal data class LoadState(val loading: Boolean = false, val hasLoaded: Boolean = false, val lastLoadFailed: Boolean = false) {
    fun begin() = copy(loading = true)
    fun succeed() = LoadState(loading = false, hasLoaded = true, lastLoadFailed = false)
    fun fail() = copy(loading = false, lastLoadFailed = true)
}

/** OrbitKit `LoadFailureLogic.presentation`: never "empty" before an answer, never a stale empty after a failure. */
internal enum class LoadPresentation { LOADING, FAILED, EMPTY, CONTENT, CONTENT_WITH_ERROR }
internal fun presentation(state: LoadState, isEmpty: Boolean): LoadPresentation = when {
    !isEmpty -> if (state.lastLoadFailed) LoadPresentation.CONTENT_WITH_ERROR else LoadPresentation.CONTENT
    state.lastLoadFailed -> if (state.loading) LoadPresentation.LOADING else LoadPresentation.FAILED
    state.hasLoaded -> LoadPresentation.EMPTY
    else -> LoadPresentation.LOADING
}

internal data class WikiArticleAddress(val topic: String, val part: Int)

/** What a write came to after the page or sheet that asked for it had gone (a link, the drawer, Back): said once at the
 * top of the next Wiki page. While the asker is there it hears the answer itself, as on iOS. */
internal data class WikiNotice(val text: String, val refused: Boolean, val serial: Long)

/** Everything the Wiki pages draw from — iOS `WikiModel`'s stored properties, as one value. */
internal data class WikiState(
    val spaces: List<WikiSpace> = emptyList(), val spacesState: LoadState = LoadState(),
    /** The server said the wiki is not switched on for this account (404 WIKI_DISABLED): an answer, not a failure — the
     * drawer draws no Wiki row, and the section says why. */
    val disabled: Boolean = false,
    /** The home's content (design §12.3.1): every principle of the space on screen, read by kind, and the space it was
     * read for. Until that is the space on screen the home has none of its own reads to draw ([homeLoading]). */
    val principles: List<WikiEntry> = emptyList(), val homeSpaceId: String? = null, val homeState: LoadState = LoadState(),
    /** What Activity draws of the space on screen (design §12.3.2), once its five reads are in. */
    val activity: WikiHomeContent? = null, val activityState: LoadState = LoadState(),
    /** The plans of the other spaces where something waits on the owner (`planWaiting`), by space id: Activity's banners
     * for them (design §12.3.3). Read for Activity, and only those. */
    val otherPlans: Map<String, WikiPlanState> = emptyMap(),
    /** The space's newest entries, as many as one read answers (200): the summaries a document's page shows under the
     * entries its quotes came through. */
    val entries: List<WikiEntry> = emptyList(),
    /** The workspace the reader was in when they last came into the Wiki (design §12.3.4). */
    val fromWorkspaceId: String? = null,
    val review: List<WikiChangeset> = emptyList(), val reviewState: LoadState = LoadState(), val answered: Set<String> = emptySet(),
    val details: Map<String, WikiEntryDetail> = emptyMap(), val missing: Set<String> = emptySet(), val failed: Set<String> = emptySet(),
    val busy: Boolean = false,
    val directory: WikiArticleDirectory? = null, val directoryState: LoadState = LoadState(),
    val articleIndex: WikiArticleIndex? = null, val articleIndexState: LoadState = LoadState(),
    val articles: Map<WikiArticleAddress, WikiArticle> = emptyMap(), val missingArticles: Set<WikiArticleAddress> = emptySet(),
    val failedArticles: Set<WikiArticleAddress> = emptySet(), val topicEntries: Map<String, List<WikiEntry>> = emptyMap(),
    val runs: Map<String, WikiChangesetView> = emptyMap(), val missingRuns: Set<String> = emptySet(),
    val docsDirectory: WikiDocsDirectory? = null, val docs: Map<String, WikiDoc> = emptyMap(), val missingDocs: Set<String> = emptySet(),
    val failedDocs: Set<String> = emptySet(), val docIndex: WikiDocsIndex? = null,
    val plan: WikiPlanState? = null, val planState: LoadState = LoadState(), val planMissing: Boolean = false,
    val planVersions: List<WikiPlanVersionSummary> = emptyList(), val planVersionReads: Map<Int, WikiPlanVersion> = emptyMap(),
    /** The deployment's System model and the executor switch for this account (P9): what the settings page reads
     * while the server executes the account's wiki. */
    val systemModel: WikiSystemModelStatus? = null,
    /** The space on screen's server runs, and the space they were read for (P9). */
    val jobs: WikiJobsRead? = null,
    /** The owner's wikis in Trash, the newest move first: the Trash page, and the ways to it while it holds one — the
     * settings page's row, the space picker's item and the first-wiki card's line. */
    val trash: List<WikiTrashRow> = emptyList(), val trashState: LoadState = LoadState(),
    val selectedSlug: String? = null,
    /** The titles the link-preview cards gave the tasks and sessions a page names, by `kind:key` (iOS `model.linkCards`). */
    val linkTitles: Map<String, String> = emptyMap(),
    val notice: WikiNotice? = null,
) {
    fun linkTitle(kind: String, id: String): String? = linkTitles["$kind:${wikiKey(id)}"]
    /** The space the pages are about: the one picked or opened, else the one the Wiki opens by its rule
     * ([WikiSpaceLogic.defaultSpace]). */
    val currentSpace: WikiSpace? get() = spaces.firstOrNull { it.slug == selectedSlug } ?: WikiSpaceLogic.defaultSpace(spaces, fromWorkspaceId, null)
    /** What waits on the owner across every space, each space's proposals and what its plan waits for: the drawer's
     * amber number and the bar's Activity badge. */
    val waiting: Int get() = WikiSpaceLogic.waiting(spaces)
    /** Whether the home's content is still on its first read for the space on screen: its head is drawn from the spaces
     * list at once, its own reads once they answer. A read the home already has stays drawn while it is read again. */
    val homeLoading: Boolean get() = homeSpaceId == null || !sameWikiId(homeSpaceId, currentSpace?.id)
    /** Whether the drawer draws the Wiki row at all. */
    val shown: Boolean get() = WikiLogic.shown(spacesState, disabled)
    val reviewCards: List<WikiLogic.ReviewCard> get() = WikiLogic.reviewCards(review).filter { it.op.id !in answered }
    fun detail(id: String) = details[wikiKey(id)]
    fun isMissing(id: String) = wikiKey(id) in missing
    fun loadFailed(id: String) = wikiKey(id) in failed
    fun run(id: String): WikiChangesetView? = runs[wikiKey(id)] ?: activity?.run(id)
    fun isMissingRun(id: String) = wikiKey(id) in missingRuns
    /** Whether the server runs this account's wiki (contract `jobs.executor.read`): nil/absent draws no server-only part. */
    val serverExecutes: Boolean get() = systemModel?.executor?.serverExecutes == true
    /** The space on screen's server runs, when the read in hand is that space's. */
    val currentJobs: List<WikiJob>? get() = jobs?.takeIf { sameWikiId(it.spaceId, currentSpace?.id) }?.jobs
    fun job(id: String): WikiJob? = currentJobs?.firstOrNull { sameWikiId(it.id, id) }
    /** Whether a run of the space on screen is still on its way: what the run page reads again for. */
    val jobsUnderWay: Boolean get() = currentJobs.orEmpty().any { it.state == "queued" || it.state == "running" || it.state == "waiting" }
}

/** The account's wiki behind every Wiki page, rebuilt per signed-in handle (iOS `WikiModel`). Refetched
 * rather than patched: a nudge re-reads what is loaded, and so does every write this client makes. Each read lands
 * only while it is the newest one asked for its part, and the owner's writes run on the store's own scope to their
 * answer, whatever happens to the page that asked. */
internal class WikiStore(private val auth: AuthSession, val handle: SessionHandle, private val scope: CoroutineScope,
    val client: WikiClient = WikiClient(auth, handle)) {
    private val mutable = MutableStateFlow(WikiState())
    val state: StateFlow<WikiState> = mutable.asStateFlow()
    private var articlesSpaceId: String? = null
    /** The space `review` was read for. */
    @Volatile private var reviewSpaceId: String? = null
    private val onScreen = mutableMapOf<String, Int>()
    private fun set(change: (WikiState) -> WikiState) = mutable.update(change)
    private val current get() = mutable.value
    /** The newest read asked for, by part: an answer to an older one is dropped (a write asks again, so it outdates them). */
    private val reads = ConcurrentHashMap<String, Long>()
    private val notices = AtomicLong()
    /** Nudges waiting: one re-read at a time, and a nudge that comes while one runs gets one more after it. */
    private val nudges = Channel<Unit>(Channel.CONFLATED)

    /** The space last looked at has been read back from the account's cache (or there was none). */
    private val restored = CompletableDeferred<Unit>()
    /** A space to choose by the rule, once the spaces are in ([open]). */
    @Volatile private var choosing: Choice? = null
    private class Choice(val workspaceId: String?, val ready: Boolean)
    /** Whether Activity has read the other spaces' plans, so a nudge reads them again. */
    @Volatile private var otherPlansRead = false
    /** What each space's seen stamp said before this run moved it, and the stamps as this run knows them. */
    private val seenLog = WikiSeenLog()
    private val stamps = ConcurrentHashMap<String, Double>()

    init {
        scope.launch {
            try {
                val saved = optional { auth.readData(handle, DataKind.CACHE, SPACE_KEY)?.decodeToString() }
                if (saved != null && current.selectedSlug == null) set { it.copy(selectedSlug = saved) }
            } finally { restored.complete(Unit) }
        }
        scope.launch {
            for (signal in nudges) {
                delay(NUDGE_DELAY_MS)
                // What came during the wait is covered by the re-read about to start.
                nudges.tryReceive()
                if (live()) optional { reloadLoaded() }
            }
        }
    }

    /** A read of [part] is asked for; it may land only while it stays the newest one. */
    private fun ask(part: String): Long = reads.merge(part, 1L, Long::plus)!!
    private fun newest(part: String, ticket: Long) = reads[part] == ticket
    /** A write changed what these parts read: whatever is already on its way for them is older than the write. */
    private fun outdate(vararg parts: String) { parts.forEach(::ask) }

    /** Whether this store still speaks for the signed-in account; another account's pages are never drawn. */
    fun live() = (auth.state.value as? AuthState.SignedIn)?.handle === handle

    /** The space the pages show, by slug — picked, or opened by a link or by the rule — kept across launches as the one
     * last looked at. An explicit pick settles a choice the rule was still to make. */
    fun select(slug: String) {
        choosing = null
        if (current.selectedSlug == slug) return
        set { it.copy(selectedSlug = slug) }
        scope.launch { optional { auth.writeData(handle, DataKind.CACHE, SPACE_KEY, slug.encodeToByteArray()) } }
    }

    /** The reader comes into the Wiki [from] where they were (iOS `open(fromWorkspace:)`, design §12.3.4): it opens the
     * space bound to that workspace, else the one last looked at, else the one with the most documents written
     * ([WikiSpaceLogic.defaultSpace]) — chosen now, or once the spaces read answers. A project's page speaks for the
     * workspace its coordinator runs in, which the project's own read says. */
    fun open(from: WikiFrom) {
        if (from.projectId == null || from.workspaceId != null) {
            choosing = Choice(from.workspaceId, ready = true)
            set { it.copy(fromWorkspaceId = from.workspaceId) }
            scope.launch { chooseSpace() }
            return
        }
        val choice = Choice(null, ready = false)
        choosing = choice
        scope.launch {
            val workspace = optional { client.coordinatorWorkspace(from.projectId) }
            if (choosing !== choice) return@launch
            choosing = Choice(workspace, ready = true)
            set { it.copy(fromWorkspaceId = workspace) }
            chooseSpace()
        }
    }

    private suspend fun chooseSpace() {
        val choice = choosing ?: return
        if (!choice.ready || !current.spacesState.hasLoaded) return
        restored.await()
        if (choosing !== choice) return
        choosing = null
        WikiSpaceLogic.defaultSpace(current.spaces, choice.workspaceId, current.selectedSlug)?.let { select(it.slug) }
    }

    // MARK: since the reader last looked

    /** When the reader last looked at the space [slug] (seconds since 1970, 0 for never), as the home reads it as it opens
     * — before its own look moves it (the web home's `readWikiSeen`). Kept in the account's own cache. */
    suspend fun seen(slug: String): Double = stamp(WikiSeenLog.key(slug))

    /** When the reader last looked at the space [slug], as Activity reads it: from before the home moved it as it opened
     * ([WikiSeenLog], the web's `readWikiSeenBefore`). */
    suspend fun seenBefore(slug: String): Double = WikiSeenLog.key(slug).let { seenLog.seenBefore(it, stamp(it)) }

    /** The reader looks at the space [slug] now — the home as it opens, and Activity (`moveWikiSeen`). */
    suspend fun moveSeen(slug: String, at: java.time.Instant = java.time.Instant.now()) {
        val key = WikiSeenLog.key(slug)
        val now = at.toEpochMilli() / 1000.0
        seenLog.move(key, now, stamp(key))
        stamps[key] = now
        optional { auth.writeData(handle, DataKind.CACHE, key, now.toString().encodeToByteArray()) }
    }

    private suspend fun stamp(key: String): Double {
        stamps[key]?.let { return it }
        val stored = optional { auth.readData(handle, DataKind.CACHE, key)?.decodeToString()?.toDoubleOrNull() } ?: 0.0
        return stamps.putIfAbsent(key, stored) ?: stored
    }

    fun entryAppeared(id: String) { onScreen[wikiKey(id)] = (onScreen[wikiKey(id)] ?: 0) + 1 }
    fun entryDisappeared(id: String) {
        val key = wikiKey(id); val count = onScreen[key] ?: return
        if (count > 1) onScreen[key] = count - 1 else onScreen.remove(key)
    }

    // MARK: reads

    suspend fun loadSpaces() {
        val ticket = ask(SPACES)
        set { it.copy(spacesState = it.spacesState.begin()) }
        try {
            val list = client.spaces()
            if (newest(SPACES, ticket)) {
                set { it.copy(spaces = list, disabled = false, spacesState = it.spacesState.succeed()) }
                chooseSpace()
            }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (!newest(SPACES, ticket)) return
            if (WikiLogic.isDisabled(error)) set { it.copy(spaces = emptyList(), disabled = true, spacesState = it.spacesState.succeed()) }
            else set { it.copy(spacesState = it.spacesState.fail()) }
        }
    }

    /** The home's content (design §12.3.1), side by side: the principles by kind, the confirmed plan's documents and the
     * topic articles the home lists before a plan — and the spaces list again, for the head's numbers. The head needs none
     * of them: it is the spaces list the drawer has already read, and only a page opened before that read waits for it
     * here. The principles read their own kind: out of the newest 200 entries of every kind, a space of thousands had none
     * of them left to show. */
    suspend fun loadHome() = supervisorScope {
        if (!current.spacesState.hasLoaded) loadSpaces()
        val space = articlesSpace()
        if (space == null) {
            set { it.copy(homeState = if (it.spacesState.lastLoadFailed) it.homeState.fail() else it.homeState.succeed()) }
            return@supervisorScope
        }
        val ticket = ask(HOME)
        set { it.copy(homeState = it.homeState.begin()) }
        // The head's numbers, read beside the content and never cut short by it.
        val spacesRead = launch { loadSpaces() }
        val principlesRead = async { client.entries(space.id, "principle", WikiLogic.PRINCIPLES_READ) }
        val docsRead = async { client.docs(space.id) }
        val articlesRead = async { client.articleDirectory(space.id) }
        try {
            val docs = docsRead.await()
            // The topic articles are what the home lists only before a plan is confirmed.
            val articles = if (WikiDocLogic.readsByDocs(docs)) optional { articlesRead.await() } else articlesRead.await()
            // Without its principles the home still draws its documents; the ones it had stay.
            val principles = optional { principlesRead.await() }
            // Another space was picked while this one was reading: its own read owns the page.
            if (articlesSpaceId == space.id && newest(HOME, ticket)) set {
                it.copy(docsDirectory = docs, directory = articles ?: it.directory,
                    directoryState = if (articles != null) it.directoryState.succeed() else it.directoryState,
                    principles = principles ?: it.principles, homeSpaceId = space.id, homeState = it.homeState.succeed())
            }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {
            principlesRead.cancel(); docsRead.cancel(); articlesRead.cancel()
            if (articlesSpaceId == space.id && newest(HOME, ticket)) set { it.copy(homeState = it.homeState.fail()) }
        }
        spacesRead.join()
    }

    /** What Activity draws (design §12.3.2): the space with its usage window, its newest entries, its newest decisions by
     * kind, the timeline and its health, side by side — and then each run Recently changed folds, by its own read. Recent
     * decisions read their own kind: out of the newest 200 entries of every kind, a space of thousands had none left. */
    suspend fun loadActivity() = supervisorScope {
        val ticket = ask(ACTIVITY)
        set { it.copy(activityState = it.activityState.begin()) }
        loadSpaces()
        val space = current.currentSpace
        if (space == null) {
            set { it.copy(activity = null, activityState = if (it.spacesState.lastLoadFailed) it.activityState.fail() else it.activityState.succeed()) }
            return@supervisorScope
        }
        val document = async { client.space(space.id) }
        val entries = async { client.entries(space.id) }
        val decisions = async { client.entries(space.id, "decision", WikiHomeContent.RECENT_DECISIONS) }
        val timeline = async { optional { client.timeline(space.id) } }
        val health = async { optional { client.health(space.id) } }
        val jobs = async { optional { client.jobs(space.id) } }
        try {
            val base = WikiHomeContent(document.await(), current.spaces, entries.await(), timeline.await()?.items.orEmpty(),
                decisionEntries = decisions.await())
            val runs = base.recentRunIds.map { id -> async { optional { client.changeset(id) } } }.mapNotNull { it.await() }
            val healthRead = health.await()
            val jobsRead = jobs.await()?.takeIf { sameWikiId(it.spaceId, space.id) }
            if (current.currentSpace?.id != space.id || !newest(ACTIVITY, ticket)) return@supervisorScope
            set { it.copy(activity = base.copy(runs = runs, health = healthRead), jobs = jobsRead, activityState = it.activityState.succeed()) }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {
            document.cancel(); entries.cancel(); decisions.cancel(); timeline.cancel(); health.cancel(); jobs.cancel()
            if (current.currentSpace?.id == space.id && newest(ACTIVITY, ticket)) set { it.copy(activityState = it.activityState.fail()) }
        }
    }

    /** The plans of the other spaces where something waits (`planWaiting`), side by side: Activity says what waits in
     * each. A read that fails leaves that space's banners out. */
    suspend fun loadOtherPlans() = supervisorScope {
        if (current.spaces.isEmpty()) loadSpaces()
        val currentId = current.currentSpace?.id
        val read = current.spaces.filter { it.id != currentId && (it.planWaiting ?: 0) > 0 }
            .map { space -> async { optional { client.plan(space.id) }?.let { space.id to it } } }.mapNotNull { it.await() }.toMap()
        otherPlansRead = true
        set { it.copy(otherPlans = read) }
    }

    /** The deployment's System model and the executor switch as it stands for this account (contract `systemModel.read`,
     * P9). A server older than the read answers 404, which reads as none — the server-only parts are then not drawn. */
    suspend fun loadSystemModel() {
        try {
            val read = client.systemModel()
            set { it.copy(systemModel = read) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (error is ApiError && error.status == 404) set { it.copy(systemModel = null) }
            // Any other failure keeps what is on screen; the next pass reads it again.
        }
    }

    /** The space on screen's server runs, newest first, each with its newest calls (contract `jobs.read`, P9). A
     * server from before the read answers 404, which reads as none — the Runs band is then drawn only when the server
     * executes the account's wiki. */
    suspend fun loadJobs() {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = current.currentSpace
        if (space == null) { set { it.copy(jobs = null) }; return }
        val ticket = ask(JOBS)
        try {
            val read = client.jobs(space.id)
            if (current.currentSpace?.id == space.id && newest(JOBS, ticket)) set { it.copy(jobs = read) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (error is ApiError && error.status == 404 && current.currentSpace?.id == space.id && newest(JOBS, ticket)) set { it.copy(jobs = null) }
            // Any other failure keeps what is on screen; the next pass reads it again.
        }
    }

    /** The owner's wikis in Trash (contract `space.trash.list`). A server from before Trash, or one the wiki is off on,
     * answers 404, which reads as none: no way to Trash is drawn. */
    suspend fun loadTrash() {
        val ticket = ask(TRASH)
        set { it.copy(trashState = it.trashState.begin()) }
        try {
            val read = client.trash()
            if (newest(TRASH, ticket)) set { it.copy(trash = read.spaces, trashState = it.trashState.succeed()) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (!newest(TRASH, ticket)) return
            if (error is ApiError && error.status == 404) set { it.copy(trash = emptyList(), trashState = it.trashState.succeed()) }
            else set { it.copy(trashState = it.trashState.fail()) }
        }
    }

    /** The current space's queue: each space is reviewed in its own Review (owner, 2026-12-17). Another space's queue
     * is not drawn while this one is read. */
    suspend fun loadReview() {
        val ticket = ask(REVIEW)
        if (current.currentSpace == null) loadSpaces()
        val spaceId = current.currentSpace?.id
        if (!newest(REVIEW, ticket)) return
        if (reviewSpaceId != spaceId) {
            reviewSpaceId = spaceId
            set { it.copy(review = emptyList()) }
        }
        set { it.copy(reviewState = it.reviewState.begin()) }
        try {
            val queue = if (spaceId == null) emptyList() else client.review(spaceId)
            if (newest(REVIEW, ticket)) set { it.copy(review = queue, reviewState = it.reviewState.succeed()) }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {
            if (newest(REVIEW, ticket)) set { it.copy(reviewState = it.reviewState.fail()) }
        }
    }

    /** A 404 is an entry the server will not show — deleted, or not this account's (`WikiModel.loadEntry`). */
    suspend fun loadEntry(id: String) {
        val key = wikiKey(id)
        val ticket = ask("$ENTRY$key")
        try {
            val detail = client.entry(id)
            if (newest("$ENTRY$key", ticket)) set { it.copy(details = it.details + (key to detail), missing = it.missing - key, failed = it.failed - key) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (!newest("$ENTRY$key", ticket)) return
            // A 404 is an entry the server will not show — deleted, or not this account's: what was shown of it goes;
            // any other failure keeps what is on screen, and says so only when there is nothing on screen
            // (`WikiModel.loadEntry`). A 404 WIKI_DISABLED is the wiki off for this account, which a link can land on.
            if (WikiLogic.isDisabled(error)) set { it.copy(disabled = true) }
            else if (error is ApiError && error.status == 404) set { it.copy(missing = it.missing + key, details = it.details - key) }
            else set { it.copy(failed = it.failed + key) }
        }
    }

    /** Ask for the cards of the objects a page names — one batched read, nothing re-read that is already held
     * (iOS `WikiEntryView.noteCards` over the app's card store). A failed read leaves the rows on their ids. */
    suspend fun noteLinkCards(refs: List<Pair<String, String>>) {
        val wanted = refs.distinctBy { (kind, id) -> "$kind:${wikiKey(id)}" }
            .filter { (kind, id) -> current.linkTitle(kind, id) == null }
        wanted.chunked(50).forEach { batch ->
            val answers = optional { client.linkPreviews(batch) } ?: return@forEach
            // One preview per ref, in the order they were asked for.
            val titles = batch.zip(answers).mapNotNull { (ref, preview) ->
                if (preview["state"].text() != "ok") return@mapNotNull null
                val title = preview[ref.first]["title"].text()?.takeIf { it.isNotBlank() } ?: wikiPublicId(ref.second)
                "${ref.first}:${wikiKey(ref.second)}" to title
            }
            if (titles.isNotEmpty()) set { it.copy(linkTitles = it.linkTitles + titles) }
        }
    }

    /** The space the article reads are of, forgetting what another space's pages read. */
    private fun articlesSpace(): WikiSpace? {
        val space = current.currentSpace ?: return null
        if (articlesSpaceId != space.id) {
            articlesSpaceId = space.id
            set { it.copy(directory = null, directoryState = LoadState(), articleIndex = null, articleIndexState = LoadState(),
                articles = emptyMap(), missingArticles = emptySet(), failedArticles = emptySet(), topicEntries = emptyMap(),
                docsDirectory = null, docs = emptyMap(), missingDocs = emptySet(), failedDocs = emptySet(), docIndex = null,
                entries = emptyList(), principles = emptyList(), homeSpaceId = null, homeState = LoadState(),
                plan = null, planState = LoadState(), planMissing = false, planVersions = emptyList(), planVersionReads = emptyMap()) }
        }
        return space
    }

    suspend fun loadDirectory() {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        set { it.copy(directoryState = it.directoryState.begin()) }
        try {
            val read = client.articleDirectory(space.id)
            if (articlesSpaceId == space.id) set { it.copy(directory = read, directoryState = it.directoryState.succeed()) }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { set { it.copy(directoryState = it.directoryState.fail()) } }
    }

    suspend fun loadArticleIndex() {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        set { it.copy(articleIndexState = it.articleIndexState.begin()) }
        try {
            val read = client.articleIndex(space.id)
            if (articlesSpaceId == space.id) set { it.copy(articleIndex = read, articleIndexState = it.articleIndexState.succeed()) }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { set { it.copy(articleIndexState = it.articleIndexState.fail()) } }
    }

    /** One article, and the entries of its topic. A 404 is a topic with no such article yet. */
    suspend fun loadArticle(address: WikiArticleAddress) {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        optional { client.topic(space.id, address.topic) }?.let { read ->
            if (articlesSpaceId == space.id) set { it.copy(topicEntries = it.topicEntries + (address.topic to read.entries.orEmpty())) }
        }
        try {
            val read = client.article(space.id, address.topic, address.part)
            if (articlesSpaceId == space.id) set { it.copy(articles = it.articles + (address to read),
                missingArticles = it.missingArticles - address, failedArticles = it.failedArticles - address) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (error is ApiError && error.status == 404) set { it.copy(missingArticles = it.missingArticles + address) }
            else set { it.copy(failedArticles = it.failedArticles + address) }
        }
    }

    /** The entries a query finds in the space on screen. */
    suspend fun search(query: String): List<WikiSearchHit> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        return client.search(trimmed, current.currentSpace?.id).hits.orEmpty()
    }

    /** `wiki.changed` arrived, or the stream reconnected: re-read what is loaded, once for a burst, never two at once. */
    fun nudge() { nudges.trySend(Unit) }

    suspend fun reloadLoaded() {
        val s = current
        if (s.homeSpaceId != null || s.homeState.hasLoaded) loadHome() else loadSpaces()
        if (current.trashState.hasLoaded) loadTrash()
        if (current.activity != null || current.activityState.hasLoaded) loadActivity()
        if (current.directory != null) loadDirectory()
        if (current.articleIndex != null) loadArticleIndex()
        current.articles.keys.toList().forEach { loadArticle(it) }
        if (current.docsDirectory != null) loadDocsDirectory()
        if (current.docIndex != null) loadDocIndex()
        if (current.entries.isNotEmpty()) loadEntries()
        current.docs.keys.toList().forEach { loadDoc(it) }
        if (current.plan != null || current.planState.hasLoaded) loadPlan()
        if (otherPlansRead) loadOtherPlans()
        if (current.jobs != null) loadJobs()
        current.runs.keys.toList().forEach { loadRun(it) }
        if (current.reviewState.hasLoaded) loadReview()
        onScreen.keys.toList().forEach { loadEntry(it) }
    }

    // MARK: the documents

    suspend fun loadDocsDirectory() {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        val ticket = ask(DOCS)
        val read = optional { client.docs(space.id) } ?: return
        if (articlesSpaceId == space.id && newest(DOCS, ticket)) set { it.copy(docsDirectory = read) }
    }

    /** A 404 is a document the confirmed plan does not have. */
    suspend fun loadDoc(slug: String) {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        try {
            val read = client.doc(space.id, slug)
            if (articlesSpaceId == space.id) set { it.copy(docs = it.docs + (slug to read), missingDocs = it.missingDocs - slug, failedDocs = it.failedDocs - slug) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (error is ApiError && error.status == 404) set { it.copy(missingDocs = it.missingDocs + slug) }
            else set { it.copy(failedDocs = it.failedDocs + slug) }
        }
    }

    suspend fun loadDocIndex() {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        val read = optional { client.docIndex(space.id) } ?: return
        if (articlesSpaceId == space.id) set { it.copy(docIndex = read) }
    }

    /** The space's newest entries, for the summaries a document's page shows under its entries. */
    suspend fun loadEntries() {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return
        val read = optional { client.entries(space.id) } ?: return
        if (articlesSpaceId == space.id) set { it.copy(entries = read) }
    }

    // MARK: the plan — the owner's door only

    suspend fun loadPlan() = supervisorScope {
        if (current.spaces.isEmpty()) loadSpaces()
        val space = articlesSpace() ?: return@supervisorScope
        val ticket = ask(PLAN)
        fun landing() = articlesSpaceId == space.id && newest(PLAN, ticket)
        set { it.copy(planState = it.planState.begin()) }
        val versions = async { optional { client.planVersions(space.id) } }
        try {
            val read = client.plan(space.id)
            if (landing()) set { it.copy(planMissing = false, plan = read, planState = it.planState.succeed()) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (error is ApiError && error.status == 404) {
                if (landing()) set { it.copy(planMissing = true, plan = null, planState = it.planState.succeed()) }
            } else if (landing()) set { it.copy(planState = it.planState.fail()) }
        }
        versions.await()?.let { read -> if (landing()) set { it.copy(planVersions = read.versions) } }
    }

    suspend fun loadPlanVersion(version: Int) {
        val space = articlesSpace() ?: return
        if (current.planVersionReads[version] != null) return
        val read = optional { client.planVersion(space.id, version) } ?: return
        if (articlesSpaceId == space.id) set { it.copy(planVersionReads = it.planVersionReads + (version to read)) }
    }

    sealed interface PlanWrite {
        data class Done(val version: Int) : PlanWrite
        data class Refused(val errors: List<WikiPlanGateError>) : PlanWrite
        data class Failed(val message: String) : PlanWrite
        /** Accept's first write went through — the change is in draft [version] — and the confirm after it did not. */
        data class AcceptedNotConfirmed(val version: Int, val why: String) : PlanWrite
    }

    /** Draft plan, or Redraft… with the owner's words. Nil refusal on success, with whether a job was made. */
    suspend fun redraftPlan(instructions: String?): Pair<Boolean, String?> {
        val space = current.currentSpace ?: return false to WikiCopy.noSpaces
        return owned({ (created, refusal) -> notice(refusal, if (created) WikiPlanCopy.redraftAsked else WikiPlanCopy.redraftAlready, WikiPlanCopy.title) }) {
            try { val created = client.redraftPlan(space.id, instructions); outdate(PLAN); loadPlan(); created to null }
            catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadPlan(); false to wikiRefusal(error) }
        }
    }
    suspend fun confirmPlan(version: Int) = planWrite(WikiPlanCopy::confirmed) { client.confirmPlan(it.id, version) }
    suspend fun editPlan(body: JsonObject) = planWrite(WikiPlanCopy::draftSaved) { client.editPlan(it.id, body) }
    suspend fun rejectPlanProposal(id: String): String? = owned({ refusal -> notice(refusal, WikiPlanCopy.changeRejected, WikiPlanCopy.title) }) {
        try { client.decidePlanProposal(id, accept = false); outdate(PLAN); loadPlan(); null }
        catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadPlan(); wikiRefusal(error) }
    }
    /** Accept: a new draft over the newest version; with no other draft waiting it is confirmed at once. Both writes
     * run to their answers together, so a page that goes between them never leaves the draft half done unsaid. */
    suspend fun acceptPlanProposal(id: String, confirm: Boolean): Pair<PlanWrite, Boolean> {
        val space = current.currentSpace ?: return PlanWrite.Failed(WikiCopy.noSpaces) to false
        return owned({ (write, confirmed) -> planNotice(write, if (confirmed) WikiPlanCopy::confirmed else WikiPlanCopy::changeAdded) }) {
            val draft = try {
                // An accept answered with no draft (iOS: `APIClient.failureReason(APIError.invalidResponse)`).
                client.decidePlanProposal(id, accept = true) ?: run { loadPlan(); return@owned PlanWrite.Failed("the server's reply couldn't be read") to false }
            } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
                loadPlan()
                return@owned (wikiGateErrors(error)?.let { PlanWrite.Refused(it) } ?: PlanWrite.Failed(wikiRefusal(error))) to false
            }
            outdate(PLAN, DOCS)
            if (!confirm) { loadPlan(); return@owned PlanWrite.Done(draft.version) to false }
            try {
                val confirmed = client.confirmPlan(space.id, draft.version)
                loadPlan(); loadDocsDirectory()
                PlanWrite.Done(confirmed.version) to true
            } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
                loadPlan()
                val why = wikiGateErrors(error)?.joinToString("\n") { "${it.path} ${it.message}" } ?: wikiRefusal(error)
                PlanWrite.AcceptedNotConfirmed(draft.version, why) to false
            }
        }
    }
    private suspend fun planWrite(done: (Int) -> String, write: suspend (WikiSpace) -> WikiPlanVersion): PlanWrite {
        val space = current.currentSpace ?: return PlanWrite.Failed(WikiCopy.noSpaces)
        return owned({ answer: PlanWrite -> planNotice(answer, done) }) {
            try { val version = write(space); outdate(PLAN, DOCS); loadPlan(); loadDocsDirectory(); PlanWrite.Done(version.version) }
            catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
                loadPlan(); wikiGateErrors(error)?.let { PlanWrite.Refused(it) } ?: PlanWrite.Failed(wikiRefusal(error))
            }
        }
    }
    private fun planNotice(write: PlanWrite, done: (Int) -> String): WikiNotice = when (write) {
        is PlanWrite.Done -> notice(null, done(write.version), WikiPlanCopy.title)
        is PlanWrite.Refused -> notice(write.errors.joinToString("\n") { "${it.path} ${it.message}" }, "", WikiPlanCopy.title)
        is PlanWrite.Failed -> notice(write.message, "", WikiPlanCopy.title)
        is PlanWrite.AcceptedNotConfirmed -> notice(WikiPlanCopy.acceptedNotConfirmed(write.version, write.why), "", WikiPlanCopy.title)
    }

    // MARK: Review

    /** The owner's answer to one pending op. Nil on success, else the sentence to show. The decide's answer says
     * what the server recorded for the op: `conflict` (the entry moved past it, or is no longer active) and
     * `withdrawn` applied nothing, and say so — but a challenge's Retire is recorded `withdrawn` when it went
     * through (see [WikiLogic.decisionRefusal]). An op that went through leaves the queue at once (`answered`),
     * and the reads catch the queue, the drawer's count and the home page up behind it. [note] goes on the record with
     * the answer: a challenge's Retire… says why. */
    suspend fun decide(card: WikiLogic.ReviewCard, action: String, reason: String? = null,
        edited: JsonObject? = null, note: String? = null): String? {
        val subject = WikiLogic.knownTitle(card, card.op.entryId?.let { current.detail(it)?.entry })
        return owned({ refusal -> notice(refusal, WikiLogic.decidedToast(card.op.op, action), subject) }) {
            val refusal = try {
                val answer = client.decide(card.changeset.id, card.op.id, action, edited, reason, note)
                outdate(REVIEW, SPACES, HOME, ACTIVITY)
                WikiLogic.decisionRefusal(WikiLogic.recordedDecision(answer, card.op.id), card.op.op, action)
            } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { reloadAfterWrite(); return@owned wikiRefusal(error) }
            if (refusal != null) { reloadAfterWrite(); return@owned refusal }
            set { it.copy(answered = it.answered + card.op.id) }
            scope.launch {
                optional { reloadAfterWrite() }
                // Only what the server no longer lists as waiting comes off the list.
                val waiting = WikiLogic.reviewCards(current.review).map { it.op.id }.toSet()
                set { it.copy(answered = it.answered.intersect(waiting)) }
            }
            null
        }
    }

    /** The entry an op names, for the cards that are about an existing entry. */
    suspend fun loadEntriesNamed(cards: List<WikiLogic.ReviewCard>) {
        cards.forEach { card ->
            val id = card.op.entryId ?: return@forEach
            if (current.detail(id) == null && !current.isMissing(id)) loadEntry(id)
        }
    }

    // MARK: Wiki settings

    suspend fun updateSpace(space: WikiSpace, update: JsonObject): String? = owned({ refusal -> notice(refusal, WikiCopy.settingsSaved, space.slug) }) {
        try {
            client.updateSpace(space.id, update); outdate(SPACES, HOME, ACTIVITY); reloadAfterWrite()
            // A held draft goes on once maintenance has a workspace, and the home's setup card says so from this read.
            if (current.plan != null || current.planState.hasLoaded) loadPlan()
            null
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadSpaces(); wikiRefusal(error) }
    }

    /** Check again and run now — Use this folder with [acceptFolder] (docs/wiki-repo-tiers-design.md §7.3): null once the run
     * is made, else the server's sentence (409 WIKI_MAINTENANCE_RUNNING, WIKI_MAINTENANCE_DAILY_LIMIT). */
    suspend fun runMaintenanceNow(space: WikiSpace, acceptFolder: Boolean): String? =
        try { client.runMaintenanceNow(space.id, acceptFolder); null }
        catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { wikiRefusal(error) }

    /** Create wiki: the space, in one request, and then that space on screen — a home that finds it in the spaces list, so it is
     * read before it is picked. Nothing is left to say of one that landed, whoever is still there to hear it: the home shows it.
     * Null on success, else the sentence to show. */
    suspend fun createSpace(title: String, request: JsonObject): String? = owned({ refusal: String? -> refusal?.let { notice(it, "", title) } }) {
        try { val space = client.createSpace(request); outdate(SPACES); loadSpaces(); select(space.slug); null }
        catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { wikiRefusal(error) }
    }

    /** Bring a workspace into a space or leave it out, written at once. Null on success, else the sentence to show. */
    suspend fun setWorkspace(space: WikiSpace, workspaceId: String, inWiki: Boolean): String? = owned({ refusal -> notice(refusal, WikiCopy.settingsSaved, space.slug) }) {
        try {
            if (inWiki) client.addWorkspace(space.id, workspaceId) else client.leaveWorkspaceOut(space.id, workspaceId)
            outdate(SPACES, HOME, ACTIVITY); reloadAfterWrite(); null
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { wikiRefusal(error) }
    }

    /** Move a wiki to Trash (contract `space.trash`), where what it holds is kept 365 days. [leave] runs the moment it is
     * gone, before the wikis are read again, so the page that asked never draws the next wiki's settings. Null on success,
     * else the sentence to show. */
    suspend fun moveToTrash(space: WikiSpace, leave: () -> Unit): String? = owned({ refusal -> refusal?.let { notice(it, WikiModeCopy.trashTitle, space.slug) } }) work@{
        try { client.moveToTrash(space.id) }
        catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { return@work wikiRefusal(error) }
        leave()
        outdate(SPACES, HOME, ACTIVITY, TRASH); reloadAfterWrite(); null
    }

    // MARK: Trash

    /** Bring a wiki back from Trash (contract `space.trash.restore`): it leaves Trash and is one of the wikis again. Null
     * on success, else the sentence to show — the server's own when a newer wiki holds its repository. */
    suspend fun restore(row: WikiTrashRow): String? =
        owned({ refusal -> if (refusal == null) notice(null, WikiModeCopy.restored(row.name), null) else notice(refusal, "", row.name) }) {
            try { client.restoreSpace(row.id); outdate(SPACES, HOME, ACTIVITY, TRASH); reloadAfterWrite(); null }
            catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadTrash(); wikiRefusal(error) }
        }

    /** Delete a wiki in Trash for good (contract `space.trash.purge`): it leaves Trash at once, and the server deletes
     * what it holds in the background. Null on success, else the sentence to show. */
    suspend fun purge(row: WikiTrashRow): String? = owned({ refusal: String? -> refusal?.let { notice(it, "", row.name) } }) {
        try { client.purgeSpace(row.id); outdate(TRASH); loadTrash(); null }
        catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadTrash(); wikiRefusal(error) }
    }

    // MARK: an entry a review mode applied

    suspend fun confirm(entry: WikiEntry): String? = answer(entry.id, WikiModeCopy.confirmed, entry.displayTitle) { client.confirmEntry(entry.id) }
    suspend fun reject(entryId: String, reason: String): String? {
        require(reason in WikiCopy.rejectReasons)
        return answer(entryId, WikiModeCopy.rejected, current.detail(entryId)?.entry?.displayTitle) { client.rejectEntry(entryId, reason) }
    }
    private suspend fun answer(entryId: String, done: String, subject: String?, write: suspend () -> Unit): String? =
        owned({ refusal -> notice(refusal, done, subject) }) {
            try { write(); outdate("$ENTRY${wikiKey(entryId)}", SPACES, HOME, ACTIVITY, REVIEW); reloadAfterWrite(); loadEntry(entryId); null }
            catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadEntry(entryId); wikiRefusal(error) }
        }

    // MARK: one run

    suspend fun loadRun(id: String) {
        val key = wikiKey(id)
        val ticket = ask("$RUN$key")
        try {
            val read = client.changeset(id)
            if (newest("$RUN$key", ticket)) set { it.copy(runs = it.runs + (key to read), missingRuns = it.missingRuns - key) }
        } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) {
            if (error is ApiError && error.status == 404 && newest("$RUN$key", ticket)) set { it.copy(missingRuns = it.missingRuns + key) }
        }
    }
    suspend fun revert(run: WikiChangesetView): String? = owned({ refusal -> notice(refusal, WikiModeCopy.reverted, WikiModeCopy.maintenanceName) }) {
        try { client.revert(run.id); outdate("$RUN${wikiKey(run.id)}", SPACES, HOME, ACTIVITY, REVIEW); reloadAfterWrite(); loadRun(run.id); null }
        catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { wikiRefusal(error) }
    }

    // MARK: the owner's own writes, from an entry's page

    suspend fun edit(entry: WikiEntry, title: String, summary: String) = write(entry, buildJsonObject {
        put("op", JsonPrimitive("amend")); put("entryId", JsonPrimitive(entry.id))
        put("baseRevision", JsonPrimitive(entry.currentRevision ?: 1))
        put("changes", buildJsonObject {
            put("title", JsonPrimitive(title)); put("summary", JsonPrimitive(summary)) })
    }, WikiCopy.editedRationale(entry.displayTitle), "wiki-edit", WikiCopy.saved)

    /** A replacement with the entry's kind, fields, topics, aliases and anchors, under a new title and summary. */
    suspend fun supersede(entry: WikiEntry, title: String, summary: String) = write(entry, wikiSupersedeOp(entry, title, summary),
        WikiCopy.replacedRationale(entry.displayTitle), "wiki-supersede", WikiCopy.superseded)

    suspend fun retire(entry: WikiEntry, reason: String) = write(entry, buildJsonObject {
        put("op", JsonPrimitive("retire")); put("entryId", JsonPrimitive(entry.id))
        put("baseRevision", JsonPrimitive(entry.currentRevision ?: 1)); put("reason", JsonPrimitive(reason))
    }, WikiCopy.retiredRationale(entry.displayTitle), "wiki-retire", WikiCopy.retired)

    /** One owner write with an idempotency key of its own, so a resend of the same press is one write. */
    private suspend fun write(entry: WikiEntry, op: JsonObject, rationale: String, key: String, done: String): String? {
        val spaceId = entry.spaceId ?: current.currentSpace?.id ?: return WikiCopy.noSpaces
        return owned({ refusal -> notice(refusal, done, entry.displayTitle) }) {
            try {
                val result = client.submit(spaceId, op, rationale, "$key:${UUID.randomUUID().toString().lowercase()}")
                outdate("$ENTRY${wikiKey(entry.id)}", SPACES, HOME, ACTIVITY, REVIEW)
                reloadAfterWrite(); loadEntry(entry.id)
                result.ops?.firstNotNullOfOrNull { it.reasons?.firstOrNull()?.message }
            } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { loadEntry(entry.id); wikiRefusal(error) }
        }
    }

    private suspend fun reloadAfterWrite() {
        loadSpaces()
        if (current.trashState.hasLoaded) loadTrash()
        if (current.reviewState.hasLoaded) loadReview()
        if (current.homeState.hasLoaded) loadHome()
        if (current.activityState.hasLoaded) loadActivity()
    }

    /** A write in flight, so its controls do not take a second press. */
    private suspend fun <T> busy(work: suspend () -> T): T {
        set { it.copy(busy = true) }
        try { return work() } finally { set { it.copy(busy = false) } }
    }

    /** One owner write, run on the store's own scope to its answer: the page or sheet that asked may go — Back, a link,
     * the drawer — and A03's AuthSession, which cancels a request whose caller is cancelled, is never asked to. When
     * nobody is left to hear the answer, [said] words it for the next Wiki page. */
    private suspend fun <T> owned(said: (T) -> WikiNotice?, work: suspend () -> T): T {
        val write = scope.async { busy(work) }
        try { return write.await() } catch (cancel: CancellationException) {
            write.invokeOnCompletion { failure -> if (failure == null) said(write.getCompleted())?.let { notice -> set { it.copy(notice = notice) } } }
            throw cancel
        }
    }
    private fun notice(refusal: String?, done: String, subject: String?) =
        if (refusal == null) WikiNotice(WikiCopy.landed(done, subject), refused = false, notices.incrementAndGet())
        else WikiNotice(WikiCopy.refusedFor(subject, refusal), refused = true, notices.incrementAndGet())
    /** The banner was read: it goes, and a later write's takes its place. */
    fun dismissNotice(serial: Long) = set { if (it.notice?.serial == serial) it.copy(notice = null) else it }

    companion object {
        private const val SPACE_KEY = "wiki-selected-space"
        const val NUDGE_DELAY_MS = 500L
        private const val SPACES = "spaces"
        private const val HOME = "home"
        private const val ACTIVITY = "activity"
        private const val REVIEW = "review"
        private const val PLAN = "plan"
        private const val DOCS = "docs"
        private const val JOBS = "jobs"
        private const val TRASH = "trash"
        private const val ENTRY = "entry:"
        private const val RUN = "run:"
        private var shared: WikiStore? = null
        /** One store per signed-in handle; another account's store is dropped with its handle. */
        fun of(auth: AuthSession, handle: SessionHandle, scope: CoroutineScope): WikiStore {
            shared?.takeIf { it.handle === handle }?.let { return it }
            return WikiStore(auth, handle, scope).also { shared = it }
        }
    }
}

/** An anchor as a proposer writes it: every key but `check`. */
internal fun wikiAnchorInput(anchor: WikiAnchor): JsonObject = buildJsonObject {
    anchor.type?.let { put("type", JsonPrimitive(it)) }
    listOf("path" to anchor.path, "symbol" to anchor.symbol, "regionSha256" to anchor.regionSha256, "sha" to anchor.sha,
        "criterionId" to anchor.criterionId, "semanticHash" to anchor.semanticHash, "contentHash" to anchor.contentHash,
        "command" to anchor.command, "ref" to anchor.ref).forEach { (key, value) -> value?.let { put(key, JsonPrimitive(it)) } }
    anchor.expectedExit?.let { put("expectedExit", JsonPrimitive(it)) }
}

internal fun wikiSupersedeOp(entry: WikiEntry, title: String, summary: String) = buildJsonObject {
    put("op", JsonPrimitive("supersede")); put("entryId", JsonPrimitive(entry.id))
    put("baseRevision", JsonPrimitive(entry.currentRevision ?: 1))
    put("entry", buildJsonObject {
        put("kind", JsonPrimitive(entry.kind ?: "unknown"))
        put("title", JsonPrimitive(title)); put("summary", JsonPrimitive(summary))
        put("fields", entry.fields ?: JsonObject(emptyMap()))
        put("topics", JsonArray(entry.topics.orEmpty().map(::jsonText)))
        put("aliases", JsonArray(entry.aliases.orEmpty().map(::jsonText)))
        put("anchors", JsonArray(entry.anchors.orEmpty().map(::wikiAnchorInput)))
    })
}
private fun jsonText(value: String) = JsonPrimitive(value)
