package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import io.orbitd.android.core.i18n.generated.Common

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.LoadingMessage
import io.orbitd.android.directory.StatusMessage
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.taskprojects.SharePanel
import io.orbitd.android.taskprojects.SharePanelCopy
import io.orbitd.android.taskprojects.ShareRootKind
import io.orbitd.android.taskprojects.ShareSheet
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import java.time.Instant
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider

/** The maintenance workspace as this client holds it, and whether its runner is online — nil when unknown. */
internal fun wikiMaintenanceRunnerOnline(space: WikiSpace?, data: DirectoryData): Boolean? {
    val workspace = space?.settings?.maintenance?.workspaceId?.let { id -> data.workspaces.firstOrNull { ObjectId.same(it.id, id) } } ?: return null
    val runner = workspace.runnerId ?: return null
    if (!data.ready) return null
    return data.runners.firstOrNull { ObjectId.same(it.id, runner) }?.online
}

/** A minute's clock for the relative times, as iOS's `TimelineView(.periodic(by: 60))`. No network call. */
@Composable
internal fun rememberMinuteClock(): Instant {
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(Unit) { while (true) { delay(60_000); now = Instant.now() } }
    return now
}

/** The Wiki section's root (iOS `WikiHomeView`): the content of the space the reader opened. Its head is drawn at once from
 * the spaces list the drawer has read; its own reads once they answer, the plan's read beside them (the Contents sheet's
 * Plan count). What the home used to say of how the wiki is kept — the status line, what waits, the decisions, the
 * changes, the agents' use — is Activity's, behind the bar's history mark with what waits on the owner on it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WikiHomeScreen(store: WikiStore, route: OrbitRoute, data: DirectoryData, nav: WikiNav) {
    val l10n = LocalOrbitL10n.current
    val state by store.state.collectAsState()
    val scope = rememberCoroutineScope()
    var contentsShown by rememberSaveable { mutableStateOf(false) }
    /** Set up maintenance, which the setup card's first step opens where the reader is. */
    var settingUp by rememberSaveable { mutableStateOf(false) }
    /** The Share panel, and the space's public link as last read or saved — what the bar's globe says. */
    var sharing by rememberSaveable { mutableStateOf(false) }
    /** New wiki… in the head picker: the Create wiki form, the head staying on this space until one is made. */
    var creating by rememberSaveable { mutableStateOf(false) }
    var shareRead by remember { mutableStateOf<JsonObject?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    /** When the reader last looked, read as the home opens, before its look moves it: what the dots mark. */
    var seen by remember { mutableStateOf<Double?>(null) }
    // A space a link named (`orbit://wiki/<spaceId>`) is picked once its row is known; the route keeps only the id.
    // A space the account does not have — deleted, or another account's — is said to be unavailable, and no other
    // space's home stands in for it; until the link is settled, nothing is drawn.
    var linkedSpaceApplied by rememberSaveable(route.id) { mutableStateOf(route.id == null) }
    var linkedSpaceMissing by rememberSaveable(route.id) { mutableStateOf(false) }
    // Whether the read has answered is a key of its own: an account with no space reads an empty list, which changes nothing.
    LaunchedEffect(state.spaces, state.spacesState.hasLoaded, route.id) {
        if (linkedSpaceApplied || !state.spacesState.hasLoaded) return@LaunchedEffect
        val linked = state.spaces.firstOrNull { sameWikiId(it.id, route.id) }
        linkedSpaceApplied = true
        if (linked == null) linkedSpaceMissing = true else store.select(linked.slug)
    }
    val space = state.currentSpace
    // The space on screen, read and looked at: as the home opens, and again when another is picked. What came after the
    // reader's last look is new, and this look moves the stamp (design §12.3.2, the web home's `readWikiSeen`, then
    // `moveWikiSeen`). The effect acts on its keys as they were when it was launched, never on the link's state as it
    // stands when the effect gets to run: read live, an effect launched before the link was settled ran too, the stamp
    // moved twice, and the second look saw nothing new.
    val linkSettled = linkedSpaceApplied && !linkedSpaceMissing
    LaunchedEffect(store, space?.slug, linkSettled) {
        // Opened before the drawer read the spaces: the head waits for them, then this runs again.
        if (space == null) { store.loadSpaces(); return@LaunchedEffect }
        if (!linkSettled) return@LaunchedEffect
        seen = store.seen(space.slug); store.moveSeen(space.slug)
        wikiHomeLoad(store)
    }
    // What Trash holds: the first-wiki card offers it once no wiki is left. The picker does not (docs/mocks/wiki-trash/02-trash-entry).
    LaunchedEffect(store) { store.loadTrash() }
    val openTrash = { nav.open(OrbitRoute(Destination.WIKI_TRASH)) }.takeIf { state.trash.isNotEmpty() }
    if (state.disabled) {
        PageBar.Bind(route, title = "")
        WikiDisabledNote()
        return
    }
    if (linkedSpaceMissing || !linkedSpaceApplied) {
        PageBar.Bind(route, title = "")
        Box(Modifier.fillMaxSize().testTag(if (linkedSpaceMissing) "wiki-space-unavailable" else "wiki-home-loading"), contentAlignment = Alignment.Center) {
            if (linkedSpaceMissing) StatusMessage(WikiCopy.spaceUnavailable(l10n), WikiCopy.spaceUnavailableNote(l10n)) else LoadingMessage(l10n.t(Common.loading))
        }
        return
    }
    if (space == null) {
        PageBar.Bind(route, title = "")
        WikiHomePlaceholder(state, store, data, openTrash) { scope.launch { store.loadSpaces() } }
        return
    }
    // The space's public link: read as each space opens, so the globe says whether it has one. A read that failed leaves
    // the globe as it is when there is none.
    LaunchedEffect(store, space.id) { shareRead = optional { store.client.share(space.id) } }
    // The page's own header carries the title, the space's name; the bar takes it once the header scrolls away (iOS's large title). The
    // bar's actions are the web head's — Contents, Activity, Share, Settings — and Activity wears the drawer's number.
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    val headerOnScreen by remember { derivedStateOf { listState.firstVisibleItemIndex == 0 } }
    PageBar.Bind(route, title = if (headerOnScreen) "" else WikiSpaceLogic.names(state.spaces)[space.id] ?: space.title ?: space.slug) {
        BarIcon(R.drawable.ic_contents, WikiArticleCopy.contents(l10n), "wiki-bar-contents") { contentsShown = true }
        WikiActivityButton(state.currentSpaceWaiting) { nav.open(OrbitRoute(Destination.WIKI_ACTIVITY)) }
        WikiShareButton(live = SharePanel.open(shareRead) != null) { sharing = true }
        BarIcon(R.drawable.ic_settings, WikiModeCopy.settings(l10n), "wiki-bar-settings") { nav.open(OrbitRoute(Destination.WIKI_SETTINGS)) }
    }
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = {
        scope.launch { refreshing = true; try { wikiHomeLoad(store) } finally { refreshing = false } }
    }, modifier = Modifier.fillMaxSize().testTag("wiki-home")) {
        WikiHomePage(space, state, seen, store, data, nav, listState, retry = { scope.launch { wikiHomeLoad(store) } },
            // The home reads the space picked as its effect's key changes.
            pickSpace = store::select, manageSpaces = { nav.open(OrbitRoute(Destination.WIKI_SETTINGS)) }, newWiki = { creating = true },
            setUp = { settingUp = true })
    }
    if (settingUp) WikiSetUpSheet(store, space, data, close = { settingUp = false })
    if (creating) WikiCreateSheet(store, data, close = { creating = false })
    if (contentsShown) WikiContentsSheet(store, WikiContentsAt.Home, wikiMaintenanceRunnerOnline(space, data), close = { contentsShown = false }) { pick ->
        // The home is where the reader already is; the rest open as pages.
        if (pick != WikiContentsPick.Home) wikiGo(pick, nav)
    }
    // The one Share panel, on the space; each answer it hears is what the globe says next.
    if (sharing) ShareSheet(LocalContext.current.applicationContext as OrbitApplication, store.handle, ShareRootKind.WIKI, space.id,
        close = { sharing = false }) { shareRead = it }
}

/** The home's reads, and the plan's beside them — the count on the Contents' Plan row. */
private suspend fun wikiHomeLoad(store: WikiStore) = kotlinx.coroutines.coroutineScope {
    val plan = launch { store.loadPlan() }
    store.loadHome()
    plan.join()
}

/** The Wiki reached on an account the server has not switched the wiki on for — a link, or a page kept from before: the
 * web page's own sentence, not a failure to retry (iOS `WikiDisabledNote`). */
@Composable
internal fun WikiDisabledNote() {
    val l10n = LocalOrbitL10n.current
    Box(Modifier.fillMaxSize().testTag("wiki-disabled"), contentAlignment = Alignment.Center) { StatusMessage(WikiCopy.title(l10n), WikiCopy.disabledNote(l10n)) }
}

/** What stands where the home would be before there is a space to draw: a spinner, the reason the spaces could not be
 * read, or — only after a read that succeeded — the card of an account with no wiki, with the way to Trash ([openTrash])
 * while it holds one. */
@Composable
private fun WikiHomePlaceholder(state: WikiState, store: WikiStore, data: DirectoryData, openTrash: (() -> Unit)?, retry: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    if (!state.spacesState.lastLoadFailed && state.spacesState.hasLoaded && state.spaces.isEmpty())
        return WikiHomeFirstStart(store, data, state.trash.size, openTrash)
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (state.spacesState.lastLoadFailed) StatusMessage(l10n.t(Wiki.wikiLoadFailed), l10n.t(Wiki.checkConnection), retry)
        else LoadingMessage(l10n.t(Common.loading))
    }
}

/** The Wiki of an account with no wiki (mock 41): the same card, whose first step makes one. A wiki describes a repository, so
 * with no workspace on one there is nothing to offer yet, and the step says so — once the workspaces are read, so neither a
 * first look nor a failed read says it of an account that has them. While Trash holds [trashed] wikis — the last one moved
 * there among them — the line under the lead says so, and [openTrash] is its way in (docs/mocks/wiki-trash). */
@Composable
private fun WikiHomeFirstStart(store: WikiStore, data: DirectoryData, trashed: Int, openTrash: (() -> Unit)?) {
    val l10n = LocalOrbitL10n.current
    val workspaces = rememberWikiWorkspaceChoices(store, data)
    var creating by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp).testTag("wiki-home-first")) {
        Text(WikiCopy.title(l10n), Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp).semantics { heading() },
            style = MaterialTheme.typography.headlineLarge)
        WikiStartSteps(WikiStartLogic.firstCard(workspaces.loading || workspaces.choices.any { it.repository != null }, l10n = l10n), busy = false,
            underLead = openTrash?.let { open -> { WikiFirstStartTrashLine(trashed, open) } }) { creating = true }
    }
    if (creating) WikiCreateSheet(store, data, close = { creating = false })
}

/** The web's line on its first-wiki card: what Trash holds, then Open Trash as a link. */
@Composable
private fun WikiFirstStartTrashLine(trashed: Int, open: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val link = SpanStyle(color = MaterialTheme.colorScheme.primary)
    Text(buildAnnotatedString {
        append(WikiModeCopy.trashHoldsWhenEmpty(trashed, l10n = l10n) + " ")
        withLink(LinkAnnotation.Clickable("open-trash", TextLinkStyles(link)) { open() }) { append(WikiModeCopy.openTrash(l10n)) }
    }, Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 4.dp).testTag("wiki-home-first-trash"), style = WikiType.label,
        color = WikiPalette.secondary)
}

/** The home of a wiki with nothing to read (design §12.3.1, mock 41): where it stands on the way to something, read from the
 * plan as Activity reads it. What the owner has to do is done from here — the form opens where they are, a draft is asked for
 * on the spot — and only the plan, which has to be read before it is confirmed, and the runners are pages of their own. It
 * draws nothing until the plan is read. */
@Composable
private fun WikiHomeStart(store: WikiStore, state: WikiState, space: WikiSpace, data: DirectoryData, nav: WikiNav, setUp: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val now = rememberMinuteClock()
    val choices = rememberWikiWorkspaceChoices(store, data).choices
    var notice by rememberSaveable { mutableStateOf<String?>(null) }
    val plan = state.plan ?: return
    val maintenance = space.settings?.maintenance ?: WikiMaintenanceSettings.default
    val readsFrom = choices.firstOrNull { sameWikiId(it.id, maintenance.workspaceId) }?.label
    val card = WikiStartLogic.card(plan, WikiStartLogic.Context(now, maintenance.enabled, readsFrom, wikiMaintenanceRunnerOnline(space, data), state.docsDirectory), l10n = l10n)
    WikiStartSteps(card, state.busy) { to ->
        when (to) {
            WikiStartLogic.ActionTo.SET_UP -> setUp()
            WikiStartLogic.ActionTo.PLAN -> nav.open(OrbitRoute(Destination.WIKI_PLAN))
            WikiStartLogic.ActionTo.RUNNERS -> nav.runners()
            WikiStartLogic.ActionTo.DRAFT -> scope.launch {
                val (created, refusal) = store.redraftPlan(null)
                if (refusal != null) notice = refusal else OrbitToasts.show(if (created) WikiPlanCopy.redraftAsked(l10n) else WikiPlanCopy.redraftAlready(l10n))
            }
            WikiStartLogic.ActionTo.CREATE -> Unit
        }
    }
    WikiRefusalAlert(WikiCopy.planDraftFailed(l10n), notice) { notice = null }
}

/** The setup card (mock 41, the web's `WikiStartSteps`): its heading and lead over one card of three steps, with at most one
 * filled button in it. [press] says what a step's button is for; [underLead] is a line between the lead and the steps. */
@Composable
internal fun WikiStartSteps(card: WikiStartLogic.Card, busy: Boolean, underLead: (@Composable () -> Unit)? = null,
    press: (WikiStartLogic.ActionTo) -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        WikiPlanSectionHead(card.title)
        WikiPlanFootnoteText(card.lead, "wiki-home-start-lead")
        underLead?.invoke()
        WikiCard(Modifier.testTag("wiki-home-start")) {
            card.steps.forEachIndexed { index, step ->
                if (index > 0) HorizontalDivider(Modifier.padding(start = 16.dp + wikiStartMarkSize() + 12.dp))
                WikiStartStep(index + 1, step, busy, press)
            }
        }
    }
}

/** One step: its mark, its title, what it says, how far the writing has got, a note, and its button — filled when it is the
 * one thing to press, plain when it only looks. The step in motion stands out; TalkBack reads a step's words as one, the
 * button by itself. */
@Composable
private fun WikiStartStep(number: Int, step: WikiStartLogic.Step, busy: Boolean, press: (WikiStartLogic.ActionTo) -> Unit) {
    val moving = step.state == WikiStartLogic.StepState.WAIT || step.state == WikiStartLogic.StepState.RUN
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) {}.testTag("wiki-home-start-step:$number"),
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        WikiStartMark(number, step.state)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(step.title, style = WikiType.prose.copy(fontWeight = if (moving) FontWeight.SemiBold else FontWeight.Normal),
                color = if (step.state == WikiStartLogic.StepState.TODO) WikiPalette.secondary else MaterialTheme.colorScheme.onSurface)
            Text(step.text, style = WikiType.subtext, color = if (moving) MaterialTheme.colorScheme.onSurface else WikiPalette.secondary)
            step.progress?.let { WikiPlanProgress(it, "wiki-home-start-progress") }
            step.note?.let { Text(it, style = WikiType.label, color = WikiPalette.secondary) }
            step.action?.let { action ->
                val modifier = Modifier.padding(top = 4.dp).heightIn(min = 48.dp)
                    .testTag("wiki-home-start-${action.to.name.lowercase().replace('_', '-')}")
                if (action.primary) Button(onClick = { press(action.to) }, modifier, enabled = !busy) { Text(action.label) }
                else OutlinedButton(onClick = { press(action.to) }, modifier, enabled = !busy) { Text(action.label) }
            }
        }
    }
}

/** A step's mark grows with the type, as the number column does. */
@Composable
private fun wikiStartMarkSize() = with(LocalDensity.current) { 24.sp.toDp() }

/** A tick once the step is done, else its number: amber waits on the owner, blue is the server at work, grey has not come yet. */
@Composable
private fun WikiStartMark(number: Int, state: WikiStartLogic.StepState) {
    val green = WikiPalette.color(WikiTone.GREEN)
    val look = when (state) {
        WikiStartLogic.StepState.DONE -> Modifier.background(green.copy(alpha = 0.12f), CircleShape).border(1.dp, green.copy(alpha = 0.35f), CircleShape)
        WikiStartLogic.StepState.WAIT -> Modifier.background(WikiPalette.color(WikiTone.AMBER), CircleShape)
        WikiStartLogic.StepState.RUN -> Modifier.background(MaterialTheme.colorScheme.primary, CircleShape)
        WikiStartLogic.StepState.TODO -> Modifier.border(1.dp, WikiPalette.secondary.copy(alpha = 0.5f), CircleShape)
    }
    Box(Modifier.size(wikiStartMarkSize()).then(look).testTag("wiki-home-start-mark:$number:${state.name.lowercase()}"), contentAlignment = Alignment.Center) {
        if (state == WikiStartLogic.StepState.DONE) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(14.dp), tint = green)
        else Text("$number", style = WikiType.label.copy(fontWeight = FontWeight.SemiBold), color = when (state) {
            WikiStartLogic.StepState.WAIT -> Color.White
            WikiStartLogic.StepState.RUN -> MaterialTheme.colorScheme.onPrimary
            else -> WikiPalette.secondary
        })
    }
}

/** One space's home (design §12.3.1, mocks 30 ③, 31 ① ③ ⑦, 39; iOS `WikiHomePage`): the large title with the space beside
 * it, the line that says what the space holds, the search, the principles when there are any, then the documents — each
 * category a card, each written document its number, title and two lines of lead, what is not written yet folded into one
 * row — and Browse by category · A–Z index at the foot. Its bands are [WikiLogic.HomeBand]'s, in their order. What is known
 * is drawn at once: the head is the spaces list the drawer has already read; the line and the documents are grey bars
 * until the home's own first read is in. */
@Composable
private fun WikiHomePage(space: WikiSpace, state: WikiState, seen: Double?, store: WikiStore, data: DirectoryData, nav: WikiNav,
    listState: androidx.compose.foundation.lazy.LazyListState, retry: () -> Unit, pickSpace: (String) -> Unit, manageSpaces: () -> Unit, newWiki: () -> Unit,
    setUp: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    var query by rememberSaveable { mutableStateOf("") }
    /** What the last search answered, with its query; null before one, and [searchFailed] when it failed. */
    var found by remember { mutableStateOf<Pair<String, WikiSearchResponse>?>(null) }
    var searchFailed by remember { mutableStateOf(false) }
    var searchAgain by remember { mutableStateOf(0) }
    /** Every section sent, past the first five (`Show all N sections`). */
    var allSections by remember { mutableStateOf(false) }
    /** Every principle, past the first three (`All N ›`). */
    var allPrinciples by rememberSaveable { mutableStateOf(false) }
    /** The categories whose documents not written yet are listed, their folded row opened. */
    var unfolded by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val searching = query.trim { it == ' ' }.isNotEmpty()
    LaunchedEffect(query, searchAgain) {
        val text = query
        if (text.trim { it == ' ' }.isEmpty()) { found = null; searchFailed = false; return@LaunchedEffect }
        delay(250)
        val answer = try { store.search(text) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        found = answer?.let { text to it }; searchFailed = answer == null; allSections = false
    }
    val loading = state.homeLoading
    val principles = WikiLogic.principles(state.principles)
    val line = WikiLogic.homeLine(state.docsDirectory, state.directory, loading, l10n = l10n)
    val documents = WikiLogic.homeDocuments(state.docsDirectory, state.directory, loading, seen, l10n = l10n)
    LazyColumn(Modifier.fillMaxSize().testTag("wiki-home-list"), state = listState) {
        item(key = "header") { HomeHeader(space, state.spaces, pickSpace, manageSpaces, newWiki) }
        WikiLogic.HomeBand.entries.forEach { band ->
            when (band) {
                WikiLogic.HomeBand.STATE -> item(key = "state") { HomeLine(line) }
                WikiLogic.HomeBand.SEARCH -> item(key = "search") { SearchField(query) { query = it } }
                WikiLogic.HomeBand.PRINCIPLES -> if (!searching && principles.isNotEmpty())
                    principlesBand(principles, allPrinciples, seen, l10n, showAll = { allPrinciples = true }, open = nav::entry)
                WikiLogic.HomeBand.DOCUMENTS -> if (!searching) documentsBand(documents, failed = loading && state.homeState.lastLoadFailed,
                    unfolded = unfolded, l10n = l10n, fold = { key -> unfolded = if (key in unfolded) unfolded - key else unfolded + key }, retry = retry,
                    openDoc = { slug -> nav.open(OrbitRoute(Destination.WIKI_DOC, slug)) },
                    openArticle = { topic -> nav.open(OrbitRoute(Destination.WIKI_ARTICLE, topic, wikiPart = 0)) },
                    start = { WikiHomeStart(store, state, space, data, nav, setUp) })
                WikiLogic.HomeBand.MORE -> if (!searching && documents.listed) item(key = "more") {
                    HomeMore(browse = { nav.open(OrbitRoute(Destination.WIKI_BROWSE)) }, index = { nav.open(OrbitRoute(Destination.WIKI_INDEX)) })
                }
            }
        }
        if (searching) {
            if (searchFailed) item(key = "search-failed") {
                StatusMessage(WikiSearchCopy.failed(l10n), l10n.t(Wiki.checkConnection), retry = { searchAgain++ })
            } else found?.let { (asked, answer) ->
                wikiSearchResults(answer, asked, allSections, l10n = l10n, showAll = { allSections = true }, openEntry = nav::entry,
                    openSection = { hit -> nav.open(OrbitRoute(Destination.WIKI_DOC, hit.docSlug, wikiSection = hit.sectionKey)) })
            }
        }
        item(key = "end") { Spacer(Modifier.height(24.dp)) }
    }
}

/** A category's (and the principles') head over its card: a dark grey, absolute, as the mock's. */
private val wikiHomeHeadColor @Composable get() = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.62f)

/** What the space holds (`35 documents · 5 written`), or a grey bar in its place while the first read is out — placeholder
 * shapes, never numbers that could be read as the space's. */
@Composable
private fun HomeLine(line: String?) {
    if (line != null) Text(line, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp).testTag("wiki-home-line"),
        style = WikiType.subtext, color = WikiPalette.secondary)
    else Box(Modifier.padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth(0.55f).height(12.dp)
        .background(wikiPlaceholder(), RoundedCornerShape(4.dp)).testTag("wiki-home-line-loading").clearAndSetSemantics {})
}

@Composable
private fun wikiPlaceholder(): Color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f)

/** The principles (mock 31 ③): the owner's, the first three a title a row with its day, then `All N ›`. */
private fun androidx.compose.foundation.lazy.LazyListScope.principlesBand(principles: List<WikiEntry>, all: Boolean, seen: Double?,
    l10n: OrbitL10n, showAll: () -> Unit, open: (String) -> Unit) {
    item(key = "principles-head") {
        Row(Modifier.fillMaxWidth().padding(start = 32.dp, end = 20.dp, top = 14.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(WikiCopy.principles(l10n), Modifier.semantics { heading() }, style = WikiType.subtext.copy(fontWeight = FontWeight.SemiBold), color = wikiHomeHeadColor)
            Text("${principles.size}", style = WikiType.subtext.copy(fontFeatureSettings = "tnum"), color = WikiPalette.secondary)
            WikiBadge(WikiCopy.trustLabel("owner", l10n = l10n), WikiTone.OWNER)
            Spacer(Modifier.weight(1f))
            if (!all && principles.size > WikiLogic.PRINCIPLES_SHOWN) TextButton(onClick = showAll,
                // Said without its chevron: TalkBack reads the words.
                modifier = Modifier.testTag("wiki-home-principles-all").semantics { contentDescription = "All ${principles.size}" }) {
                Text(WikiCopy.allPrinciples(principles.size, l10n = l10n), style = WikiType.subtext)
            }
        }
    }
    item(key = "principles") {
        WikiCard(Modifier.testTag("wiki-home-principles")) {
            (if (all) principles else principles.take(WikiLogic.PRINCIPLES_SHOWN)).forEachIndexed { i, entry ->
                if (i > 0) WikiDocDivider()
                WikiDocRow(WikiDocMark.Pin, entry.displayTitle, "wiki-home-principle:${entry.id}",
                    fresh = seen?.let { WikiSeenLog.isNew(entry.validFrom, it) } ?: false, end = WikiDate.monthDay(entry.validFrom) ?: "",
                    onClick = { open(entry.id) })
            }
        }
    }
}

/** The documents by category (mock 30 ③), the topic articles before a plan, the setup card while there is nothing to read
 * (mock 41) — above the categories until the first of them is written — or grey bars while the first read is out (mock 31 ⑦):
 * the reason it failed, with Retry, when it did. */
private fun androidx.compose.foundation.lazy.LazyListScope.documentsBand(documents: WikiLogic.HomeDocuments, failed: Boolean,
    unfolded: List<String>, l10n: OrbitL10n, fold: (String) -> Unit, retry: () -> Unit, openDoc: (String) -> Unit, openArticle: (String) -> Unit,
    start: @Composable () -> Unit) {
    if (documents.start) item(key = "start") { start() }
    when (documents) {
        WikiLogic.HomeDocuments.Loading -> if (failed) item(key = "documents-failed") {
            WikiCard(Modifier.testTag("wiki-home-failed")) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(l10n.t(Wiki.wikiLoadFailed), style = WikiType.subtext.copy(fontWeight = FontWeight.SemiBold))
                    Text(l10n.t(Wiki.checkConnection), style = WikiType.label, color = WikiPalette.secondary)
                    TextButton(onClick = retry, modifier = Modifier.testTag("wiki-home-retry")) { Text(l10n.t(Common.retry)) }
                }
            }
        } else item(key = "documents-skeleton") { HomeSkeleton() }
        is WikiLogic.HomeDocuments.Categories -> documents.categories.forEach { category ->
            item(key = "category:${category.key}") { HomeGroupHead(category.title, number = category.number, tag = "wiki-home-category:${category.key}") }
            item(key = "documents:${category.key}") {
                WikiCard {
                    category.written.forEachIndexed { i, doc ->
                        if (i > 0) WikiDocDivider()
                        WikiDocRow(WikiDocMark.Number(doc.number), doc.title, "wiki-home-doc:${doc.slug}", line = doc.lead, lead = true,
                            fresh = doc.fresh, onClick = { openDoc(doc.slug) })
                    }
                    WikiDocLogic.notWrittenRow(category, l10n = l10n)?.let { text ->
                        val open = category.key in unfolded
                        if (category.written.isNotEmpty()) WikiDocDivider()
                        WikiDocFoldedRow(text, open, "wiki-home-fold:${category.key}") { fold(category.key) }
                        if (open) category.notWritten.forEach { doc ->
                            WikiDocDivider()
                            WikiDocRow(WikiDocMark.Number(doc.number), doc.title, "wiki-home-doc:${doc.slug}", line = WikiDocCopy.notWrittenShort(l10n),
                                muted = true, onClick = { openDoc(doc.slug) })
                        }
                    }
                }
            }
        }
        is WikiLogic.HomeDocuments.Topics -> documents.groups.forEach { group ->
            item(key = "topics-head:${group.key}") { HomeGroupHead(group.title, tag = "wiki-home-topics:${group.key}") }
            item(key = "topics:${group.key}") {
                WikiCard {
                    group.topics.forEachIndexed { i, topic ->
                        if (i > 0) WikiDocDivider(numbered = false)
                        WikiDocRow(null, topic.title, "wiki-home-topic:${topic.slug}", onClick = { openArticle(topic.slug) })
                    }
                }
            }
        }
        WikiLogic.HomeDocuments.Start -> Unit
    }
}

/** A category's head over its card — its number and title — or a topic group's title. */
@Composable
private fun HomeGroupHead(title: String, number: Int? = null, tag: String) {
    Row(Modifier.fillMaxWidth().padding(start = 32.dp, end = 32.dp, top = 18.dp, bottom = 2.dp).semantics(mergeDescendants = true) { heading() }
        .testTag(tag), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (number != null) Text("$number", style = WikiType.subtext.copy(fontFeatureSettings = "tnum"), color = WikiPalette.secondary)
        Text(title, style = WikiType.subtext.copy(fontWeight = FontWeight.SemiBold), color = wikiHomeHeadColor)
    }
}

/** The documents' first read (mock 31 ⑦): a category's bar, then four documents' — number, title, two lines — in grey.
 * Hidden from TalkBack: it holds no words. */
@Composable
private fun HomeSkeleton() {
    val bar = wikiPlaceholder()
    Column(Modifier.fillMaxWidth().testTag("wiki-home-skeleton").clearAndSetSemantics {}) {
        Box(Modifier.padding(start = 32.dp, top = 22.dp, bottom = 6.dp).width(140.dp).height(12.dp).background(bar, RoundedCornerShape(4.dp)))
        WikiCard {
            repeat(4) { i ->
                if (i > 0) WikiDocDivider()
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.width(wikiDocNumberWidth()).padding(end = 8.dp).height(12.dp).background(bar, RoundedCornerShape(4.dp)))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Box(Modifier.fillMaxWidth(0.62f).height(14.dp).background(bar, RoundedCornerShape(4.dp)))
                        Box(Modifier.fillMaxWidth(0.95f).height(10.dp).background(bar, RoundedCornerShape(4.dp)))
                        Box(Modifier.fillMaxWidth(0.7f).height(10.dp).background(bar, RoundedCornerShape(4.dp)))
                    }
                }
            }
        }
    }
}

/** The ways to everything else (mock 31 ①): Browse by category · A–Z index, wrapping at a large type size. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HomeMore(browse: () -> Unit, index: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        TextButton(onClick = browse, modifier = Modifier.testTag("wiki-home-browse")) {
            Icon(painterResource(R.drawable.ic_grid), null, Modifier.size(16.dp)); Spacer(Modifier.width(6.dp))
            Text(WikiArticleCopy.browse(l10n), style = WikiType.subtext)
        }
        TextButton(onClick = index, modifier = Modifier.testTag("wiki-home-index")) {
            Icon(painterResource(R.drawable.ic_index), null, Modifier.size(16.dp)); Spacer(Modifier.width(6.dp))
            Text(WikiArticleCopy.azIndex(l10n), style = WikiType.subtext)
        }
    }
}

/** The space's name as the page's title, a picker among several — the web's page head (board docs/mocks/wiki-rail-name B). */
@Composable
private fun HomeHeader(space: WikiSpace, spaces: List<WikiSpace>, pickSpace: (String) -> Unit, manageSpaces: () -> Unit, newWiki: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        WikiSpacePicker(space, spaces, pickSpace, manageSpaces, newWiki, title = MaterialTheme.typography.headlineLarge)
    }
}

/** The space beside the title, by the name a reader knows it by (design §12.3.4, mock 31 ④; iOS `WikiSpacePicker`): always
 * a menu, one space or several, since it is the way to New wiki… (the drawer has no such row; board 47) — every space, the current one ticked — its name, the
 * repository and its documents under it, what waits in it as the amber number — then, under the divider, Manage spaces, into Wiki
 * settings, and New wiki… last, which opens the Create wiki form (docs/wiki-explicit-creation-design.md §3.4, board 46 part 4 ③).
 * Trash is not in it: it opens from Wiki settings (docs/mocks/wiki-trash/02-trash-entry). */
@Composable
internal fun WikiSpacePicker(space: WikiSpace, spaces: List<WikiSpace>, pick: (String) -> Unit, manage: () -> Unit, newWiki: () -> Unit = {},
    title: androidx.compose.ui.text.TextStyle? = null) {
    val l10n = LocalOrbitL10n.current
    val names = WikiSpaceLogic.names(spaces)
    val name = names[space.id] ?: space.title ?: space.slug
    // Given a [title] style, the name is the head's title (board docs/mocks/wiki-rail-name B, iOS `WikiSpacePicker`'s
    // `title`): no capsule, the name in that type, and a small chevron after it.
    if (title != null) {
        var expanded by remember { mutableStateOf(false) }
        Box {
            Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { expanded = true }.padding(horizontal = 4.dp, vertical = 2.dp)
                .testTag("wiki-space-picker").semantics(mergeDescendants = true) { heading(); contentDescription = WikiCopy.spacePickerHint(l10n) },
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(name, Modifier.weight(1f, fill = false), style = title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(16.dp), tint = WikiPalette.secondary)
            }
            WikiSpaceMenu(expanded, { expanded = false }, space, spaces, names, pick, manage, newWiki)
        }
        return
    }
    val capsule = Modifier.background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f), CircleShape)
    var expanded by remember { mutableStateOf(false) }
    Box {
        Row(capsule.clickable(role = Role.Button) { expanded = true }.heightIn(min = 36.dp).padding(horizontal = 12.dp, vertical = 6.dp)
            .testTag("wiki-space-picker").semantics(mergeDescendants = true) { contentDescription = WikiCopy.spacePickerHint(l10n) },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(name, Modifier.weight(1f, fill = false), style = WikiType.label.copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(painterResource(R.drawable.ic_chevron_updown), null, Modifier.size(14.dp))
        }
        WikiSpaceMenu(expanded, { expanded = false }, space, spaces, names, pick, manage, newWiki)
    }
}

/** The space menu both looks of [WikiSpacePicker] open. */
@Composable
private fun WikiSpaceMenu(expanded: Boolean, close: () -> Unit, space: WikiSpace, spaces: List<WikiSpace>, names: Map<String, String>,
    pick: (String) -> Unit, manage: () -> Unit, newWiki: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    OrbitDropdownMenu(expanded, close) {
        WikiSpaceLogic.menuRows(spaces, names).forEach { row ->
            val current = row.id == space.id
            DropdownMenuItem(modifier = Modifier.testTag("wiki-space:${row.slug}").semantics { selected = current },
                leadingIcon = { if (current) Icon(painterResource(R.drawable.ic_check), null) else Spacer(Modifier.size(24.dp)) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(row.name)
                        Text(row.subtitle(sayWaiting = false), style = WikiType.label, color = WikiPalette.secondary)
                    }
                },
                trailingIcon = if (row.waiting > 0) ({ WikiWaitingBadge(row.waiting, WikiCopy.spaceWaiting(row.waiting, l10n = l10n).removePrefix("· ")) }) else null,
                onClick = { close(); if (!current) pick(row.slug) })
        }
        OrbitMenuDivider()
        DropdownMenuItem(modifier = Modifier.testTag("wiki-space-manage"), text = { Text(WikiCopy.manageSpaces(l10n)) },
            leadingIcon = { Icon(painterResource(R.drawable.ic_settings), null) }, onClick = { close(); manage() })
        DropdownMenuItem(modifier = Modifier.testTag("wiki-space-new"), text = { Text(WikiStartCopy.newWiki(l10n)) },
            leadingIcon = { Icon(painterResource(R.drawable.ic_plus), null) }, onClick = { close(); newWiki() })
    }
}

/** What waits on the owner as an amber number in a circle — said in [words] to TalkBack. */
@Composable
internal fun WikiWaitingBadge(count: Int, words: String) {
    Text("$count", Modifier.background(Color(0xFFFF9500), CircleShape).padding(horizontal = 6.dp, vertical = 1.dp)
        .semantics { contentDescription = words }, color = Color.White, style = WikiType.meta.copy(fontWeight = FontWeight.SemiBold))
}

/** The bar's way into Activity (design §12.3.2): the history mark, with the drawer's orange number in its corner — what
 * waits on the owner across every space — and nothing at zero; TalkBack says "Activity" and the number in words. */
@Composable
internal fun WikiActivityButton(waiting: Int, onClick: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    IconButton(onClick = onClick, modifier = Modifier.testTag("wiki-bar-activity")
        .semantics { if (waiting > 0) stateDescription = WikiCopy.waitingOnYou(waiting, l10n = l10n) }) {
        BadgedBox(badge = {
            // The number keeps the size it has at the default type size, as the bar's icons do: grown with the type, the
            // badge passed the button's round clip and was cut in half (dark, 200 %). TalkBack says it as words.
            if (waiting > 0) CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1f)) {
                Badge(Modifier.testTag("wiki-bar-activity-badge").clearAndSetSemantics {}, containerColor = Color(0xFFFF9500),
                    contentColor = Color.White) { Text("$waiting") }
            }
        }) { Icon(painterResource(R.drawable.ic_history), WikiCopy.activity(l10n)) }
    }
}

/** The bar's way to the space's public link (share-links §10): a globe, green while the space has a link open — the colour
 * the web head's `Shared · Live` pill wears, the theme's green here where iOS draws the system one. TalkBack says "Share…",
 * and "Live link" while one is open. */
@Composable
internal fun WikiShareButton(live: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.testTag("wiki-bar-share")
        .semantics { if (live) stateDescription = SharePanelCopy.liveLink }) {
        Icon(painterResource(R.drawable.ic_globe), SharePanelCopy.share, tint = if (live) LocalOrbitColors.current.success else LocalContentColor.current)
    }
}

/** The search under the title (the owner's call for iOS: under the title, never at the bottom). */
@Composable
private fun SearchField(query: String, change: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val focus = LocalFocusManager.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f), RoundedCornerShape(10.dp)).padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.ic_search), null, Modifier.size(20.dp), tint = WikiPalette.secondary)
        BasicTextField(query, change, Modifier.weight(1f).heightIn(min = 40.dp).wrapContentHeight(Alignment.CenterVertically).testTag("wiki-search"),
            singleLine = true, textStyle = WikiType.prose.copy(color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Search),
            keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { focus.clearFocus() }),
            decorationBox = { inner ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty()) Text(WikiCopy.searchPlaceholder(l10n), style = WikiType.prose, color = WikiPalette.secondary)
                    inner()
                }
            })
        if (query.isNotEmpty()) IconButton(onClick = { change("") }, Modifier.size(40.dp)) {
            Icon(painterResource(R.drawable.ic_clear), "Clear", Modifier.size(18.dp), tint = WikiPalette.secondary)
        }
    }
}

