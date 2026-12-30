package io.orbitd.android.directory

import androidx.activity.compose.LocalFullyDrawnReporterOwner
import androidx.activity.compose.ReportDrawn
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.cards.CardFocus
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.LocalSessionRecaps
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.text
import io.orbitd.android.navigation.*
import io.orbitd.android.perf.OrbitPerf
import io.orbitd.android.realtime.PagePoll
import io.orbitd.android.realtime.PagePolls
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.LocalAccountsStore
import io.orbitd.android.teams.WorkScopeBar
import io.orbitd.android.watch.WatchSessionSummary
import io.orbitd.android.watch.watchKey
import io.orbitd.android.wiki.PageBar
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** What a page's list draws, worked out once per change of what it is worked out from: the body also runs for what moves no row.
 * [marks]: the project of each member that is a row of its own here, its project's row being where its coordinator runs. */
private class ListContent(val groups: List<SessionGroup>, val projects: Map<String, SessionProjectRow>, val marks: Map<String, SessionProjectMark>,
    val folders: List<Pair<Folder, List<DirectorySession>>>, val held: Map<String, String>, val landingFolders: Set<String>)

/** How long a pull's spinner stays for a read that has not answered: a read gets 10 s, and past that the store keeps retrying by itself. */
private const val PULL_WAIT_MS = 12_000L

/**
 * A workspace's session list, or a folder's page (iOS `AgentPanes`, `SessionFolderPage`). The bar holds the scope and everything
 * else in ≡, and ✎; the list holds the needs-you capsule, rows that a tap opens and a long press offers the menu of, and a search
 * at its foot; a pull refreshes it. Nothing is drawn beside rows while a read is out, and nothing waits on one: a server's refusal
 * says so through the prompts it always has. A folder's page has the list's ≡ with the folder's Rename… and Delete Folder… at its
 * end (iOS `SessionFolderPage.folderMenu`), and no capsule or search. Open / Completed is one choice for the list and its folders;
 * Trash, which has no folders, leaves a folder's page for the workspace's Trash ([back]).
 * [watching] is every session parked on a watch that will resume it, which a row's line says.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DirectoryScreen(route: OrbitRoute, data: DirectoryData, api: DirectoryApi, handle: SessionHandle,
    open: (OrbitRoute) -> Unit, refresh: () -> Unit, watching: Map<String, WatchSessionSummary> = emptyMap(),
    scopeList: SessionScopeList = remember(api) { SessionScopeList(api) }, back: () -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val app = LocalContext.current.applicationContext as OrbitApplication
    val workspace = route.workspaceId ?: route.id.orEmpty()
    // The view is the workspace's, shared by its list and its folders' pages. The one the route was opened in becomes it once, as the
    // page first shows (iOS `SessionFolderPage.seededView`): a folder opened by a completed session opens in Completed, and the list
    // behind it follows. A page brought back keeps what was picked since, here or on a page over it.
    val routeView = SessionView.entries.firstOrNull { it.query == route.sessionView } ?: SessionView.OPEN
    var seededView by rememberSaveable { mutableStateOf(false) }
    // A function, so the bar's menu, which the shell draws from a lambda bound here, reads the state itself and follows a pick.
    fun shownView() = if (seededView) app.sessionListViews[workspace] else routeView
    val view = shownView()
    // Whose sessions, in a team: everybody's Open and Completed are read here; Trash is the reader's own, and so is the app's Open list.
    val accounts = LocalAccounts.current
    val accountsStore = LocalAccountsStore.current
    val whose = if (view == SessionView.TRASH) WorkScope.MINE else accounts.sessionScope
    val appOpen = view == SessionView.OPEN && whose == WorkScope.MINE
    LaunchedEffect(Unit) { if (!seededView) { app.sessionListViews[workspace] = routeView; seededView = true } }
    fun pickView(next: SessionView) { app.sessionListViews[workspace] = next; seededView = true }
    var grouping by rememberSaveable { mutableStateOf(Grouping.RECENCY) }
    var tag by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    var action by remember { mutableStateOf<DirectoryDialog?>(null) }
    var projectMenu by remember { mutableStateOf<SessionProjectRow?>(null) }
    var pulling by remember { mutableStateOf(false) }
    var pinnedCollapsed by rememberSectionCollapsed("pinnedCollapsed")
    var needsYouCollapsed by rememberSectionCollapsed("needsYouCollapsed")
    val sidebar by rememberProjectSidebar(app, handle, api)
    val asks by app.realtime.directoryAsks.collectAsState()
    val trashing by app.trashing.ids.collectAsState()
    val recaps = LocalSessionRecaps.current
    val list = rememberLazyListState()
    val swipeState = rememberRowSwipeState(list)
    val coroutines = rememberCoroutineScope()
    val currentRefresh by rememberUpdatedState(refresh)
    val sessionActions = remember(api) { SessionActions(api, app) { currentRefresh() } }
    val folder = data.folders.firstOrNull { ObjectId.same(it.id, route.id) }
    val isFolder = route.destination == Destination.FOLDER
    val folderId = if (isFolder) route.id else null
    LaunchedEffect(view, workspace, folderId, query) { swipeState.openId = null }
    val folderTitle = folder?.name.takeIf { isFolder }
    val workspaceName = data.workspaces.firstOrNull { ObjectId.same(it.id, workspace) }?.name ?: l10n.t(Common.workspace)
    val runnerOffline = data.runners.firstOrNull { ObjectId.same(it.id, data.workspaces.firstOrNull { w -> ObjectId.same(w.id, workspace) }?.runnerId) }?.online == false
    val showFolders = listShowsFolders(isFolder, view, tag, grouping)

    LaunchedEffect(view, whose, asks) {
        if (appOpen) scopeList.clear() else scopeList.show(view, asks, whose)
    }
    if (!appOpen) {
        // Keep Completed / Trash fresh when another device or completed task moves rows, matching iOS `ViewPoll`.
        PagePoll(app, handle, PagePolls.SESSION_LIFECYCLE_EVENTS, scopeList, view, whose, initialRead = false) {
            scopeList.read(view, asks, whose)
        }
    }

    val openSnapshot = data.sessions[SessionView.OPEN.query].orEmpty()
    val openRows = remember(openSnapshot) { openSnapshot.withoutScheduledRuns() }
    val scopeRows = if (appOpen) null else scopeList.rows(view, whose)
    val failure = if (appOpen) data.error.takeIf { !data.ready } else scopeList.error(view, whose, l10n).takeIf { scopeRows == null }
    val waiting = failure == null && if (appOpen) !data.ready else scopeRows == null
    val liveSessions = if (appOpen) openRows else remember(scopeRows, trashing) {
        TrashingSessions.without(scopeRows.orEmpty().withoutScheduledRuns(), trashing) { it.id }
    }
    // iOS `SessionFolderPage` calls `loadSessions` without `reset: true`, so switching Open ↔ Completed inside a folder keeps
    // the rows already on screen in place until the new scope answers rather than blanking to "Loading…".
    var keptFolder by remember(workspace, folderId) { mutableStateOf<Pair<SessionView, List<DirectorySession>>?>(null) }
    if (isFolder && !waiting && failure == null) keptFolder = view to liveSessions
    val showingKeptFolder = isFolder && waiting && keptFolder != null
    val displayView = if (showingKeptFolder) keptFolder!!.first else view
    val sessions = if (showingKeptFolder) remember(keptFolder, trashing) {
        TrashingSessions.without(keptFolder!!.second, trashing) { it.id }
    } else liveSessions
    // A coordinator completed elsewhere is not in the Open list, yet where it ran places its project's Open members here.
    val openPlaceIds = remember(openRows, workspace, view) {
        if (view != SessionView.OPEN) emptyList()
        else OpenProjectPlacement.missing(openRows.filter { ObjectId.same(it.workspace, workspace) }, openRows)
    }
    val openPlaced by rememberOpenPlacedCoordinators(api, openPlaceIds)
    val content = remember(sessions, openRows, openPlaced, data.folders, sidebar, displayView, workspace, folderId,
        showFolders, tag, grouping, runnerOffline, watching, recaps, l10n) {
        // This workspace's rows, by the few spellings of a workspace there are: `ObjectId.same` parses both ids, and an owner's Completed
        // has thousands of rows, mostly in other workspaces.
        val spellings = sessions.mapTo(HashSet()) { it.workspace }.filterTo(HashSet()) { ObjectId.same(it, workspace) }
        val local = sessions.filter { it.workspace in spellings }
        // A05-6: in Open and Completed, a project's members are one row in its coordinator's place. Members elsewhere may supply the
        // words the row borrows; what the row counts and shows moving is this workspace's. A project whose coordinator runs in another
        // workspace has no row here: its members are rows of their own, each marked with it (owner 2026-11-07, option A).
        val listing = if (!SessionProjectGrouping.listShowsProjects(displayView, byTag = tag != null || grouping == Grouping.TAG)) null else {
            SessionProjectGrouping.listing(local, data.folders.filter { ObjectId.same(it.workspaceId, workspace) },
                sidebar, displayView, byTag = false, folderId = folderId, runnerOffline = runnerOffline,
                coordinators = (openPlaced + sessions + openRows).filter { it.projectMembership?.isCoordinator == true },
                // The view's own list across every workspace (iOS: the account's Open list, or the scope's `allSessions`).
                contentSessions = sessions, watching = watching, recaps = recaps, workspaceId = workspace, l10n = l10n)
        }
        val groups = directoryGroups(listing?.entries?.map { it.groupingSession } ?: visibleSessions(local, data.folders, workspace,
            folderId, displayView, tag, grouping == Grouping.TAG), displayView, grouping, tagFiltered = tag != null)
        // A folder counts a project's members where their coordinator is filed.
        val counted = listing?.assigned ?: local
        val folders = if (!showFolders) emptyList() else orderedFolders(data.folders.filter { f ->
            ObjectId.same(f.workspaceId, workspace) && (displayView == SessionView.OPEN || counted.any { ObjectId.same(it.folderId, f.id) })
        }).map { f -> f to counted.filter { ObjectId.same(it.folderId, f.id) } }
        ListContent(groups, listing?.projects.orEmpty().associateBy { it.projectId }, listing?.marks.orEmpty(), folders, listing?.held.orEmpty(),
            listing?.landingFolders.orEmpty())
    }
    val machine = data.machineName(workspace)

    // Outside Open the bar names the view too (board ④); in Open the workspace list carries the freshness line (ios-launch-updating).
    // Read through State inside `center`, which the shell draws in TopAppBar outside this scope, so updates recompose the bar.
    val viewLine = view.localizedLabel(l10n).takeIf { view != SessionView.OPEN }
    val listEmpty = content.groups.isEmpty() && content.folders.isEmpty()
    val titleNameState = rememberUpdatedState(workspaceName)
    val titleStatusState = rememberUpdatedState(data.openListStatus)
    val titleEmptyState = rememberUpdatedState(listEmpty)
    val appOpenState = rememberUpdatedState(appOpen)
    PageBar.Bind(
        route,
        title = folderTitle,
        subtitle = if (folderTitle != null) listOfNotNull(workspaceName, viewLine).joinToString(" · ") else null,
        center = if (isFolder) null else ({
            val currentView = shownView()
            WorkspaceTitle(
                name = titleNameState.value,
                status = if (currentView == SessionView.OPEN && appOpenState.value) titleStatusState.value else null,
                scope = currentView,
                empty = titleEmptyState.value,
                onRetry = { app.realtime.retryOpenList() },
            )
        }),
        actions = {
        if (!isFolder || folder != null) SessionOptionsMenu(shownView(), data.tags, tag, grouping == Grouping.TAG,
            onView = { next ->
                pickView(next)
                if (isFolder && next == SessionView.TRASH) back() else coroutines.launch { list.scrollToItem(0) }
            },
            onTag = { tag = it }, onByTag = { grouping = if (it) Grouping.TAG else Grouping.RECENCY },
            onNewFolder = { action = DirectoryDialog.NewFolder(workspace) },
            onSettings = { open(OrbitRoute(Destination.SETTINGS, id = "workspace", workspaceId = workspace)) },
            folder = if (!isFolder) null else FolderMenu(
                onRename = { folder?.let { action = DirectoryDialog.EditFolder(it) } },
                onDelete = { folder?.let { action = DirectoryDialog.DeleteFolder(it) } },
                isPinned = folder?.isPinned == true,
                onTogglePin = { folder?.let { sessionActions.pinFolder(it.id, !it.isPinned) } }))
        IconButton(onClick = { open(OrbitRoute(Destination.DRAFT, workspaceId = workspace, folderId = folderId)) }) {
            val composeLabel = if (isFolder) SessionListCopy.startSessionIn(folderTitle ?: l10n.t(Sessions.folderFolder), l10n)
                else SessionListCopy.startSession(workspaceName, l10n)
            Icon(painterResource(R.drawable.ic_compose), composeLabel)
        }
    })

    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize()) {
            if (query.isNotBlank()) {
                SearchResultsList(query, api, open, bottom = SEARCH_FIELD_ROOM)
            } else {
                Column(Modifier.fillMaxSize()) {
                if (!isFolder && view != SessionView.TRASH) WorkScopeBar(whose, Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) { accountsStore?.show(it) }
                // Its rows are the folders and the session and project rows, keyed by id; not the headings.
                ReportDirectoryDrawn(data, list) { (it.key as? String)?.startsWith("heading:") == false }
                PullToRefreshBox(isRefreshing = pulling, onRefresh = {
                    pulling = true
                    coroutines.launch {
                        try {
                            when {
                                !appOpen -> scopeList.read(view, asks, whose)
                                !data.offline -> withTimeoutOrNull(PULL_WAIT_MS) { app.realtime.rereadDirectory() }
                                else -> Unit
                            }
                        } finally { pulling = false }
                    }
                }, modifier = Modifier.fillMaxSize()) {
                    CompositionLocalProvider(LocalRowSwipeState provides swipeState) {
                    LazyColumn(Modifier.fillMaxSize().testTag("directory-list"), state = list,
                        contentPadding = PaddingValues(bottom = if (isFolder) 24.dp else SEARCH_FIELD_ROOM)) {
                        if (data.ready && isFolder && folderTitle == null) {
                            item { StatusMessage(l10n.t(Sessions.folderUnavailable), l10n.t(Sessions.listFolderGone), refresh) }
                        } else {
                            items(content.folders, key = { "folder:${it.first.id}" }) { (f, children) ->
                                // A project is one row on the folder's page, so it counts once.
                                SwipeableFolderRow(
                                    folder = f,
                                    onTogglePin = { sessionActions.pinFolder(f.id, !f.isPinned) },
                                    onNewSession = { open(OrbitRoute(Destination.DRAFT, workspaceId = workspace, folderId = f.id)) },
                                    onRename = { action = DirectoryDialog.EditFolder(f) },
                                    onDelete = { action = DirectoryDialog.DeleteFolder(f) },
                                ) {
                                    FolderRow(f, children, children.distinctBy { content.held[it.id]?.let { p -> "project:$p" } ?: it.id }.size, runnerOffline, watching,
                                        landing = content.landingFolders.any { ObjectId.same(it, f.id) },
                                        onOpen = { open(OrbitRoute(Destination.FOLDER, f.id, workspace, origin = Origin.LIST, sessionView = view.query)) },
                                        onOptions = { action = DirectoryDialog.FolderMenu(f) })
                                }
                                RowDivider()
                            }
                            content.groups.forEachIndexed { index, group ->
                                val pinned = group.id == "time:0"
                                val needsYou = group.id == NEEDS_YOU_GROUP
                                // iOS: a list that opens on today would be saying what its rows say, and section titles scroll with their rows (`TitledListSection`).
                                if (index != 0 || group.id != "time:1") item(key = "heading:${group.id}") {
                                    when {
                                        pinned -> FoldHeading(sectionTitle(group.title, l10n), pinnedCollapsed, SessionListCopy.PINNED_SHOWS(l10n), SessionListCopy.PINNED_HIDES(l10n),
                                            "pinned-heading") { pinnedCollapsed = !pinnedCollapsed }
                                        needsYou -> FoldHeading(sectionTitle(group.title, l10n), needsYouCollapsed, SessionListCopy.NEEDS_YOU_SHOWS(l10n), SessionListCopy.NEEDS_YOU_HIDES(l10n),
                                            "needs-you-heading") { needsYouCollapsed = !needsYouCollapsed }
                                        group.id.startsWith("tag:") -> TagHeading(group.sessions.first().tags.first())
                                        group.id == "bucket:untagged" -> TagHeading(null)
                                        else -> ListHeading(sectionTitle(group.title, l10n))
                                    }
                                }
                                if (!(pinned && pinnedCollapsed) && !(needsYou && needsYouCollapsed)) itemsIndexed(group.sessions, key = { _, it -> it.id }) { rowIndex, session ->
                                    val project = content.projects[session.id]
                                    // A project's row opens its coordinator's conversation (owner 2026-11-11, docs/mocks/project-sessions-column
                                    // board 5), whose bar opens the project's sessions; a project with no coordinator opens them as a page. A row
                                    // whose line says a member waits on you opens that member, onto its waiting card (owner 2026-11-14).
                                    if (project != null) SwipeableProjectRow(project, view, true, onAction = { act ->
                                        when (act) {
                                            ProjectRowAction.PAUSE -> sessionActions.pauseProject(project)
                                            ProjectRowAction.RESUME -> sessionActions.resumeProject(project)
                                            ProjectRowAction.COMPLETE -> sessionActions.completeProject(project.projectId, project.title)
                                            ProjectRowAction.PIN, ProjectRowAction.UNPIN -> project.coordinator?.let { sessionActions.pin(it.id, it.pinnedAt == null) }
                                            ProjectRowAction.MOVE -> project.coordinator?.let { action = DirectoryDialog.Move(it) }
                                        }
                                    }) { SessionProjectRowView(project, {
                                        val member = project.waitingMember
                                        if (member != null) CardFocus.request(member, CardFocus.WAITING)
                                        open((member ?: project.coordinator?.id)?.let { OrbitRoute(Destination.SESSION, it, workspace, folderId) }
                                            ?: OrbitRoute(Destination.PROJECT_SESSIONS, project.projectId, workspace, origin = Origin.LIST))
                                    }) {
                                        projectMenu = project
                                    } }
                                    else SwipeableSessionRow(
                                        session = session,
                                        view = view,
                                        hasProjectMark = content.marks[session.id] != null,
                                        onComplete = { sessionActions.complete(session.id, session.title) },
                                        onRestore = { sessionActions.restore(session.id, session.title) },
                                        onPin = { sessionActions.pin(session.id, session.pinnedAt == null) },
                                        onShare = { action = DirectoryDialog.Share(session) },
                                        onMove = { action = DirectoryDialog.Move(session) },
                                        onDelete = { sessionActions.trash(session.id, session.title) },
                                        onPurge = { action = DirectoryDialog.Purge(session) },
                                    ) {
                                        SessionRow(session, machine, { open(OrbitRoute(Destination.SESSION, session.id, workspace, folderId)) },
                                            deleted = view == SessionView.TRASH, watching = watching[watchKey(session.id)], mark = content.marks[session.id]) {
                                            action = DirectoryDialog.SessionMenu(session, view, content.marks[session.id])
                                        }
                                    }
                                    val nextId = group.sessions.getOrNull(rowIndex + 1)?.id
                                    val hideDivider = swipeState.openId == session.id || (nextId != null && swipeState.openId == nextId)
                                    RowDivider(Modifier.alpha(if (hideDivider) 0f else 1f))
                                }
                            }
                            // iOS overlay on an empty list (`AgentsView.body` / `SessionFolderPage.list`): grey placeholder rows for an
                            // Open list never read yet, `ContentUnavailableView` (icon + title) for Completed/Trash loading or empty,
                            // nothing while a folder page waits for its read, and Retry on failure.
                            if (content.groups.isEmpty() && content.folders.isEmpty()) {
                                if (failure == null && !isFolder && waiting && view == SessionView.OPEN) {
                                    item(key = "placeholder") { SessionListPlaceholder() }
                                } else if (failure != null || !isFolder || !waiting) {
                                    item(key = "empty") {
                                        Box(Modifier.fillParentMaxHeight(0.8f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                                            if (failure != null) StatusMessage(l10n.t(Sessions.listCouldNotLoad), failure) {
                                                if (appOpen) refresh()
                                                else coroutines.launch { scopeList.read(view, asks, whose) }
                                            } else if (waiting) {
                                                SessionListEmptyState(R.drawable.ic_sessions, SessionListCopy.LOADING(l10n))
                                            } else if (isFolder) {
                                                SessionListEmptyState(
                                                    R.drawable.ic_folder,
                                                    SessionListCopy.folderEmpty(view, data.tags.firstOrNull { ObjectId.same(it.id, tag) }?.name, l10n),
                                                )
                                            } else if (tag != null) {
                                                SessionListEmptyState(R.drawable.ic_search, l10n.t(Sessions.listNoMatches))
                                            } else {
                                                SessionListEmptyState(R.drawable.ic_sessions,
                                                    (if (view == SessionView.OPEN) accounts.nothingShared("session", whose) else null) ?: SessionListCopy.noSessions(view, l10n))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    }
                }
                }
            }
            if (!isFolder) Box(Modifier.align(Alignment.BottomCenter)) { BottomSearch(list, query) { query = it } }
        }
    }
    // A row's menu does not wait for a read either (iOS): what the server refuses comes back in its own words. A marked member's
    // Sessions opens its project's sessions page, as the project's row does where its coordinator runs.
    action?.let { DirectoryActionDialog(it, api, data.copy(fresh = true), setDialog = { action = it },
        openSessions = { project -> open(OrbitRoute(Destination.PROJECT_SESSIONS, project, workspace, origin = Origin.LIST)) },
        openNewSessionInFolder = { target -> open(OrbitRoute(Destination.DRAFT, workspaceId = workspace, folderId = target.id)) },
        onChanged = refresh) }
    projectMenu?.let { row ->
        ProjectRowMenu(row, true, view, close = { projectMenu = null },
            complete = { SessionActions(api, app) { refresh() }.completeProject(row.projectId, row.title) },
            openSession = { id -> open(OrbitRoute(Destination.SESSION, id, workspace, folderId)) },
            openSessions = { open(OrbitRoute(Destination.PROJECT_SESSIONS, row.projectId, workspace, origin = Origin.LIST)) },
            openProject = { open(OrbitRoute(Destination.PROJECT, row.projectId)) },
            pin = { coordinator -> SessionActions(api, app) { refresh() }.pin(coordinator.id, coordinator.pinnedAt == null) },
            move = { coordinator -> action = DirectoryDialog.Move(coordinator) },
            pause = { SessionActions(api, app) { refresh() }.pauseProject(row) },
            resume = { SessionActions(api, app) { refresh() }.resumeProject(row) })
    }
}

/** What the list leaves clear at its foot for the field floating there. */
private val SEARCH_FIELD_ROOM = 84.dp

/** The hairline between a list's rows, from the rows' leading edge. */
@Composable
internal fun RowDivider(modifier: Modifier = Modifier) =
    HorizontalDivider(modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

@Composable
fun SearchScreen(api: DirectoryApi, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var query by rememberSaveable { mutableStateOf("") }
    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(16.dp),
            singleLine = true, label = { Text(l10n.t(Common.searchSessions)) },
            trailingIcon = { if (query.isNotEmpty()) TextButton(onClick = { query = "" }) { Text(l10n.t(Common.clear)) } })
        SearchResultsList(query, api, open)
    }
}

@Composable
private fun SearchResultsList(query: String, api: DirectoryApi, open: (OrbitRoute) -> Unit, bottom: Dp = 24.dp) {
    val l10n = LocalOrbitL10n.current
    var results by remember { mutableStateOf<SearchResults?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<Exception?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    // Cancellation on every edit/disposal prevents an old query or account from replacing new hits.
    LaunchedEffect(query, retry, api) {
        loading = true; results = null; error = null
        delay(250)
        try { results = api.search(query.trim()) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { error = failure }
        finally { loading = false }
    }
    // Keep the lazy interval set stable for a complete measure pass.
    val displayedResults = results
    val displayedError = error
    val displayedLoading = loading
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = bottom)) {
        if (displayedLoading) item { LoadingMessage(l10n.t(Sessions.listSearchingSessions)) }
        displayedError?.let { item { StatusMessage(l10n.t(Sessions.listSearchFailed), directoryError(it, l10n), { retry++ }) } }
        displayedResults?.let { result ->
            item { SectionHeading(if (query.isBlank()) l10n.t(Sessions.listRecentSessions)
                else l10n.t(Sessions.listMatchingCount, mapOf("shown" to result.hits.size, "total" to (result.total ?: result.hits.size)))) }
            if (query.isNotBlank() && !result.contentSearched) item {
                Text(l10n.t(Sessions.listNamesOnly), Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall)
            }
            if (result.hits.isEmpty()) item { StatusMessage(l10n.t(if (query.isBlank()) Sessions.listNoneYet else Sessions.listNoMatches),
                l10n.t(if (query.isBlank()) Sessions.listRecentAppearHere else Sessions.listTryAnother)) }
            items(result.hits, key = { it.id }) { hit ->
                SearchHitRow(hit) { open(OrbitRoute(Destination.SESSION, hit.id, hit.agent?.id, origin = Origin.SEARCH)) }
            }
        }
    }
}

/** One search result. With the session facts it leads with the state icon and says the state word and then every mark (iOS
 * `SessionSearchRow`), a screen reader hearing both as the row's value, as [SessionRow]'s; from an older server, today's line. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SearchHitRow(hit: SearchHit, onOpen: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val state = SessionDisplay.state(hit.displayFacts)
    val value = SessionDisplay.spoken(hit.displayFacts, l10n)
    val line = listOfNotNull(hit.agent?.name, hit.lifecycleState, state?.localizedWord(l10n) ?: hit.runState ?: hit.status).joinToString(" · ")
    ListItem(headlineContent = { Text(hit.title) }, supportingContent = {
        Column {
            // The marks wrap under the line where they do not fit beside it, so none is clipped.
            FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                Text(line)
                SessionMarkChips(SessionDisplay.marks(hit.displayFacts))
            }
            hit.snippet?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
        }
    }, leadingContent = state?.let { { SessionStateGlyph(it) } },
        modifier = Modifier.clickable(role = Role.Button, onClick = onOpen)
            .then(if (value == null) Modifier else Modifier.semantics { stateDescription = value }))
}

/** The machine a workspace's sessions run on, by the name its page gives it (web `machineName(runner)`): what a session held for the
 * Claude region says Anthropic is unavailable on. Null before the runners are read. */
internal fun DirectoryData.machineName(workspaceId: String?): String? {
    val runnerId = workspaces.firstOrNull { ObjectId.same(it.id, workspaceId) }?.runnerId ?: return null
    return effectiveRunnerRows.firstOrNull { ObjectId.same(it.text("id"), runnerId) }?.let(RunnerPage::displayName)
}

/**
 * P01 TTFD (A01 D09 v2): the launch is fully drawn once the directory list on screen shows real rows from a valid snapshot —
 * [DirectoryData.ready]: the account's snapshot is published and every row of it decoded — rows a tap opens. Never the loading,
 * waiting or error states before that, which show no rows. The copy this device's cache restored is published before the
 * first read from the server leaves (RealtimeStore.account), so with one this does not wait for the network; without one (a
 * first sign-in, a cache that did not restore) it is that first read.
 *
 * The Activity's FullyDrawnReporter calls reportFullyDrawn once per Activity, from the draw of the frame showing those rows.
 * Nothing holds it before then, so a list that leaves before it is ready reports nothing. With `log.tag.OrbitPerf` at D the
 * report also logs where the rows came from and how many [isRow] items were on screen, for A15's collector. That line waits
 * for the frame to finish: the report runs from the window's draw callback, before AndroidComposeView lays the new rows out
 * in its own dispatchDraw, so counted there they are not on screen yet.
 */
@Composable
internal fun ReportDirectoryDrawn(data: DirectoryData, list: LazyListState, isRow: (LazyListItemInfo) -> Boolean) {
    val reporter = LocalFullyDrawnReporterOwner.current?.fullyDrawnReporter
    if (!data.ready || reporter == null || reporter.isFullyDrawnReported) return
    if (OrbitPerf.enabled) {
        val source = if (data.cached) "cache" else "network"
        val view = LocalView.current
        DisposableEffect(reporter) {
            val line: () -> Unit = {
                view.post { OrbitPerf.emit("p01_fully_drawn", "source=$source rows=${list.layoutInfo.visibleItemsInfo.count(isRow)}") }
            }
            reporter.addOnReportDrawnListener(line)
            onDispose { reporter.removeOnReportDrawnListener(line) }
        }
    }
    ReportDrawn()
}

@Composable
fun LoadingMessage(message: String) {
    Row(Modifier.padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite }, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        CircularProgressIndicator(Modifier.size(24.dp)); Text(message)
    }
}

@Composable
fun StatusMessage(title: String, message: String, retry: (() -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().padding(24.dp).semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Text(message, style = MaterialTheme.typography.bodyMedium)
        retry?.let { Button(onClick = it) { Text(LocalOrbitL10n.current.t(Common.retry)) } }
    }
}

@Composable
fun SectionHeading(title: String) {
    Text(title, Modifier.padding(horizontal = 16.dp, vertical = 12.dp).semantics { heading() },
        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
