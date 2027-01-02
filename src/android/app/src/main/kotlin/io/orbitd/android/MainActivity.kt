package io.orbitd.android

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModelProvider
import io.orbitd.android.assistant.AssistantLayer
import io.orbitd.android.assistant.AssistantStore
import io.orbitd.android.cards.NeedsYouMenuIcon
import io.orbitd.android.cards.NeedsYouToasts
import io.orbitd.android.auth.AuthScreen
import io.orbitd.android.auth.AuthViewModel
import io.orbitd.android.auth.loginBackground
import io.orbitd.android.auth.openInSignInBrowser
import io.orbitd.android.core.BuildIdentity
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings as SettingsKeys
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.LastPageMarks
import io.orbitd.android.reader.SESSION_HEADER_BAR_HEIGHT
import io.orbitd.android.reader.SessionDestination
import io.orbitd.android.reader.SessionFloatingHeaderBar
import io.orbitd.android.reader.SessionHeaderCircleButton
import io.orbitd.android.reader.GuestSessionPage
import io.orbitd.android.reader.WorktreeModel
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastHost
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.composer.DraftTarget
import io.orbitd.android.share.ShareCopy
import io.orbitd.android.share.ShareHandoff
import io.orbitd.android.share.ShareIntents
import io.orbitd.android.share.ShareTarget
import io.orbitd.android.share.deliverShare
import io.orbitd.android.tasks.TasksScreen
import io.orbitd.android.projects.ProjectAttention
import io.orbitd.android.projects.ProjectsScreen
import io.orbitd.android.wiki.PageBar
import io.orbitd.android.drive.DRIVE_SECTION
import io.orbitd.android.drive.DriveDestination
import io.orbitd.android.drive.driveShown
import io.orbitd.android.drive.driveStorageValue
import io.orbitd.android.drive.isDrive
import io.orbitd.android.wiki.WikiDrawerCount
import io.orbitd.android.wiki.WikiDrawerRow
import io.orbitd.android.wiki.WikiDestination
import io.orbitd.android.wiki.wikiEntered
import io.orbitd.android.cards.OwnerRequestLinks
import io.orbitd.android.cards.OwnerRequestStore
import io.orbitd.android.core.cards.OwnerRequestsApi
import io.orbitd.android.core.schedule.ScheduleCopy
import io.orbitd.android.schedule.ScheduledDrawerCount
import io.orbitd.android.schedule.ScheduledRunningDot
import io.orbitd.android.schedule.ScheduleChangePage
import io.orbitd.android.schedule.ScheduledChatHost
import io.orbitd.android.schedule.ScheduledPage
import io.orbitd.android.schedule.ScheduledStore
import io.orbitd.android.watch.WatchStore
import io.orbitd.android.composer.MachineSetup
import io.orbitd.android.composer.MachineSetupCopy
import io.orbitd.android.composer.NewSessionComposer
import io.orbitd.android.composer.NewWorkspaceButton
import io.orbitd.android.composer.NewWorkspaceCopy
import io.orbitd.android.composer.NoMachineWelcomeCard
import io.orbitd.android.composer.rememberAccountName
import io.orbitd.android.composer.rememberManagedOffered
import io.orbitd.android.composer.FollowManagedRunner
import io.orbitd.android.composer.LocalManagedRunnerStatus
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.composer.rememberManagedRunner
import io.orbitd.android.composer.rememberNewAccount
import io.orbitd.android.composer.ADD_MACHINE_ANCHOR
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.TeamPage
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.PageAccountChip
import io.orbitd.android.teams.TeamAccountsHost
import io.orbitd.android.teams.TeamErrand
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.reader.LandingPullRequestEnv
import io.orbitd.android.reader.LocalLandingPullRequest
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.text.openInBrowser
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.*
import io.orbitd.android.core.guests.SharedWithMe
import io.orbitd.android.core.guests.leaveGuestSession
import io.orbitd.android.navigation.*
import io.orbitd.android.management.*
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.push.PushNoticeHost
import io.orbitd.android.push.NotificationSettings
import io.orbitd.android.update.AboutSection
import io.orbitd.android.update.UpdatePromptHost
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString

class MainActivity : ComponentActivity() {
    private lateinit var auth: AuthViewModel
    private var incoming by mutableStateOf<IncomingLink?>(null)
    /** What ShareActivity handed over, until the shell has put it in its composer. */
    private var share by mutableStateOf<ShareHandoff?>(null)
    private var linkSequence = 0L
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        auth = ViewModelProvider(this, ViewModelProvider.AndroidViewModelFactory(application))[AuthViewModel::class.java]
        // A recreated activity's intent was handled when it first arrived.
        if (savedInstanceState == null) acceptIntent(intent)
        setContent {
            AccountAppearance(application as OrbitApplication) {
                UpdatePromptHost((application as OrbitApplication).updates) {
                    PushNoticeHost((application as OrbitApplication).push) {
                        TeamAccountsHost(application as OrbitApplication, auth::logout) {
                            OrbitShell(auth, application as OrbitApplication, incoming, share, { share = null }) { address ->
                                auth.continueWithGoogle(address) { url -> openInSignInBrowser(this@MainActivity, url) }
                            }
                        }
                    }
                }
            }
        }
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); acceptIntent(intent) }
    // After onNewIntent: back from the browser with Google's answer, or without one (A03c).
    override fun onResume() { super.onResume(); auth.onResumed() }
    // D09 P02: a session a tap opens is stamped with the tap's own time (LastPageMarks).
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked != MotionEvent.ACTION_UP) return super.dispatchTouchEvent(event)
        LastPageMarks.touchNanos = if (Build.VERSION.SDK_INT >= 34) event.eventTimeNanos else event.eventTime * 1_000_000
        return try { super.dispatchTouchEvent(event) } finally { LastPageMarks.touchNanos = LastPageMarks.NO_TOUCH }
    }
    private fun acceptIntent(intent: Intent) {
        // `orbit://auth/google`, from GoogleSignInRedirectActivity; any other address is not Google's answer.
        intent.data?.let { auth.handleGoogleCallback(it.toString()) }
        ShareIntents.receive(intent)?.let { share = it }
        if (intent.action == Intent.ACTION_VIEW) intent.dataString?.let {
            // A notification's tap carries the notification's tag as the intent's identifier (PushNotifications.show).
            LastPageMarks.delivered(it, intent.identifier != null)
            incoming = IncomingLink(++linkSequence, it, intent.getStringExtra(EXTRA_ACCOUNT))
        }
    }
}

/** A link as it reached the app; [account] is the account a notification's tap is of. */
private data class IncomingLink(val sequence: Long, val link: String, val account: String?)
internal const val EXTRA_ACCOUNT = "io.orbitd.android.ACCOUNT"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OrbitShell(auth: AuthViewModel, app: OrbitApplication, incoming: IncomingLink?, share: ShareHandoff?, shareTaken: () -> Unit,
    continueWithGoogle: (String) -> Unit) {
    val authState by auth.state.collectAsState()
    val authMessage by auth.message.collectAsState()
    val googleBusy by auth.googleBusy.collectAsState()
    val signedIn = authState as? AuthState.SignedIn
    val accountKey = signedIn?.handle?.account?.let { "${it.server}|${it.userId}${it.accountId?.let { id -> "|$id" }.orEmpty()}" }
    val accounts = LocalAccounts.current
    val saver = remember { Saver<OrbitNavigation, String>(save = { Wire.json.encodeToString(it) }, restore = { Wire.json.decodeFromString<OrbitNavigation>(it) }) }
    var navigation by rememberSaveable(stateSaver = saver) { mutableStateOf(OrbitNavigation()) }
    var showBuild by rememberSaveable { mutableStateOf(false) }
    val drawer = rememberOrbitDrawerState()
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(authState) {
        if (authState != AuthState.Restoring) {
            // Another account opens on its own page, not under the drawer it was picked in.
            val changed = navigation.account != accountKey
            navigation = navigation.bindAccount(accountKey)
            if (signedIn == null || changed) drawer.close()
        }
    }
    // An owner request's link (its push's action) names the request only: it waits here, through a sign-in, for the read that says
    // which conversation asked, and that conversation opens on its card (iOS 0efaa61e4).
    var ownerRequestLink by remember { mutableStateOf<String?>(null) }
    // A page link of the site (an App Link, AndroidManifest.xml) is read against the server signed in to, so one that arrives
    // signed out waits for the sign-in.
    var webLink by remember { mutableStateOf<String?>(null) }
    // A link of an account, a notification's or a team's page (`/a/<slug>/…`), waits for the sign-in too, then opens in that account.
    var accountLink by remember { mutableStateOf<IncomingLink?>(null) }
    fun receive(raw: String) {
        if (raw == io.orbitd.android.push.PushPayload.ACCOUNT_WAITING_LINK) { app.accounts.openWaiting(); return }
        if (OrbitLinks.ownerRequest(raw) != null) { ownerRequestLink = raw; return }
        OrbitLinks.joinRequest(raw)?.let { app.accounts.openJoinRequest(it); return }
        if (OrbitLinks.isWebLink(raw)) { webLink = raw; return }
        OrbitLinks.parse(raw, signedIn?.handle?.account?.server, Origin.EXTERNAL)?.let { route ->
            if (navigation.current != route) LastPageMarks.arrived(route, raw)
            // The upload notification's Show lands on Drive, its uploads sheet open, whatever was showing.
            navigation = if (route.isDrive && navigation.account != null) navigation.land(DRIVE_SECTION, route) else navigation.receive(route)
        }
    }
    LaunchedEffect(incoming) {
        val arrived = incoming ?: return@LaunchedEffect
        TeamAccounts.link(arrived.link)?.let { app.accounts.open(it); return@LaunchedEffect }
        app.accounts.leavePages()
        if (arrived.account != null || TeamAccounts.page(arrived.link) != null) accountLink = arrived else receive(arrived.link)
    }
    val context = LocalContext.current
    LaunchedEffect(accountLink, signedIn?.handle) {
        val arrived = accountLink ?: return@LaunchedEffect
        val handle = signedIn?.handle ?: return@LaunchedEffect
        accountLink = null
        val (slug, page) = TeamAccounts.page(arrived.link) ?: return@LaunchedEffect app.accounts.openIn(arrived.account!!, arrived.link)
        if (OrbitLinks.onServer(arrived.link, handle.account.server)) app.accounts.openIn(page) { it.isTeam && it.slug == slug }
        else runCatching { openInBrowser(context, arrived.link) }
    }
    val arrival by app.accounts.arrival.collectAsState()
    LaunchedEffect(arrival, navigation.account, signedIn?.handle, accounts.handle) {
        val at = arrival ?: return@LaunchedEffect
        // The store too: entering the account clears the pages over the app, and a link may open one.
        if (signedIn?.handle !== at.handle || accounts.handle !== at.handle || navigation.account != accountKey) return@LaunchedEffect
        app.accounts.arrived(at)
        at.route?.let { navigation = navigation.receive(it) }
        at.link?.let(::receive)
    }
    LaunchedEffect(webLink, signedIn?.handle) {
        val raw = webLink ?: return@LaunchedEffect
        val handle = signedIn?.handle ?: return@LaunchedEffect
        webLink = null
        val server = handle.account.server
        val route = OrbitLinks.parse(raw, server, Origin.EXTERNAL) ?: OrbitLinks.page(raw, server, Origin.EXTERNAL)
        if (route == null) {
            // Another server's page, or one this app has no page for.
            runCatching { openInBrowser(context, raw) }
        } else {
            if (navigation.current != route) LastPageMarks.arrived(route, raw)
            navigation = navigation.receive(route)
        }
    }
    LaunchedEffect(ownerRequestLink, signedIn?.handle) {
        val link = ownerRequestLink ?: return@LaunchedEffect
        val handle = signedIn?.handle ?: return@LaunchedEffect
        val id = OrbitLinks.ownerRequest(link) ?: return@LaunchedEffect
        val route = OwnerRequestLinks.open(id) { OwnerRequestsApi(app.session, handle).get(it) }
        if (route == null) OrbitToasts.show(OwnerRequestLinks.unreadable, tone = ToastTone.ERROR)
        else {
            if (navigation.current != route) LastPageMarks.arrived(route, link)
            navigation = navigation.receive(route)
        }
        ownerRequestLink = null
    }
    // Android dispatches IME Back before this callback. Animated IME visibility can lag
    // its actual dismissal; gating the route callback on it can finish the Activity.
    BackHandler(enabled = navigation.account == accountKey && (drawer.isOpen || navigation.canGoBack || showBuild)) {
        when { drawer.isOpen -> scope.launch { drawer.close() }; showBuild -> showBuild = false; else -> navigation = navigation.back() }
    }
    if (signedIn == null) {
        val layoutDirection = LocalLayoutDirection.current
        AnimatedContent(
            targetState = showBuild,
            modifier = Modifier.fillMaxSize(),
            transitionSpec = { slidePageTransition(push = targetState, layoutDirection = layoutDirection) },
            label = "signed-out-page",
        ) { showingBuild ->
            val bg = MaterialTheme.colorScheme.background
            Scaffold(containerColor = bg) { padding ->
                val backdrop = if (showingBuild) Modifier.background(bg) else Modifier.loginBackground(MaterialTheme.colorScheme.primary)
                Box(Modifier.fillMaxSize().then(backdrop).padding(padding).consumeWindowInsets(padding).imePadding()) {
                    if (showingBuild) BuildInformation { showBuild = false }
                    else AuthScreen(authState, authMessage, googleBusy, auth::login, auth::logout, auth::signInMethods, auth::rememberedEmail,
                        continueWithGoogle) { showBuild = true }
                }
            }
        }
        return
    }
    if (navigation.account != accountKey) {
        // The one frame between the sign-in being restored and the shell: the same bare spinner on either side of it.
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        return
    }
    // Saved UI keys must survive a process restart; request ownership still uses the live handle.
    key(accountKey) {
        val api = remember(signedIn.handle) { DirectoryApi(app.session, signedIn.handle) }
        val management = remember(signedIn.handle) { ManagementApi(app.session, signedIn.handle, app.processScope) }
        val scopeList = remember(api) { SessionScopeList(api) }
        val data by rememberDirectoryData(app, signedIn.handle)
        val live by remember(app) { app.realtime.state.map { it.handle to it.invalidationRevision }.distinctUntilChanged() }
            .collectAsState(null to 0L)
        val revision = if (live.first === signedIn.handle) live.second else 0L
        // The sessions parked on a watch that will resume them, as Following last read them: a project row's line says so (A05-6).
        val watches by remember(signedIn.handle) { WatchStore.of(app.session, signedIn.handle, app.processScope).state }.collectAsState()
        val holder = rememberSaveableStateHolder()
        // A13's settings and runner pages are built anew each time they are pushed, as on iOS: once such a route has
        // left every stack, its saved state goes too, so a cancelled edit or an old draft never comes back.
        val held = remember { mutableSetOf<OrbitRoute>() }
        LaunchedEffect(navigation.stacks) {
            val kept = navigation.stacks.values.flatten().toSet()
            held.filterNot(kept::contains).forEach { holder.removeState(Wire.json.encodeToString(it)) }
            held.retainAll(kept)
            held += kept.filter { it.destination == Destination.SETTINGS || it.destination == Destination.RUNNER }
        }
        // A12's Wiki pages start afresh each time they are pushed, as on iOS: once such a route has left every
        // stack its saved state goes too, so a document opened again at a section scrolls there and an old refusal is
        // not shown on the next visit. (A link's arrival is a route of its own: OrbitRoute.entry.)
        val wikiHeld = remember { mutableSetOf<OrbitRoute>() }
        LaunchedEffect(navigation.stacks) {
            val kept = navigation.stacks.values.flatten().toSet()
            wikiHeld.filterNot(kept::contains).forEach { holder.removeState(Wire.json.encodeToString(it)) }
            wikiHeld.retainAll(kept)
            wikiHeld += kept.filter { it.isWiki }
        }
        val route = navigation.current
        // Google Analytics' screen view: the destination's kind only, never its id.
        LaunchedEffect(route.destination) { io.orbitd.android.core.analytics.UsageAnalytics.screen(route.destination.name.lowercase()) }
        fun open(next: OrbitRoute) {
            keyboard?.hide(); focus.clearFocus()
            if (navigation.current != next) LastPageMarks.opened(next)
            // A link to the app itself (`https://<server>/`) goes home: there is no page of its own to push.
            navigation = if (next.destination == Destination.WORKSPACES) navigation.receive(next) else navigation.push(next)
        }
        fun replaceTop(next: OrbitRoute) {
            keyboard?.hide(); focus.clearFocus()
            if (navigation.current != next) LastPageMarks.opened(next)
            navigation = navigation.replaceTop(next)
        }
        fun openScheduledRun(id: String) = open(OrbitRoute(Destination.SESSION, id, origin = Origin.LIST))
        // A filed session opened from outside the app (a link, a push, a share) lands with its folder's page under it, so Back
        // reaches its row: the workspace's list hides a filed session behind its folder. A link inside the app opens over the page
        // it was on, which Back returns to. Its folder is the directory row's, else the detail's once read. Once per open, and
        // only while the session is still on top: a page opened over it, or Back, ends the open, and a return to it is no new one
        // (iOS `nav.path == openingPath`).
        var filedOpening by remember(signedIn.handle) { mutableStateOf<OrbitRoute?>(null) }
        var shownTop by remember(signedIn.handle) { mutableStateOf<Pair<String, List<OrbitRoute>>?>(null) }
        LaunchedEffect(navigation.section, navigation.frames) {
            val before = shownTop
            shownTop = navigation.section to navigation.frames
            if (before?.second?.lastOrNull() == route) return@LaunchedEffect
            val returned = before != null && before.first == navigation.section && before.second.size > navigation.frames.size &&
                before.second.take(navigation.frames.size) == navigation.frames
            filedOpening = route.takeIf {
                !returned && it.destination == Destination.SESSION && it.id != null && it.folderId == null &&
                    it.origin == Origin.EXTERNAL
            }
        }
        filedOpening?.let { opening ->
            val read by remember(app, signedIn.handle, opening.id) {
                app.realtime.state.map { state ->
                    state.session?.takeIf { state.handle === signedIn.handle && ObjectId.same(it.id, opening.id) }
                        ?.snapshot?.detail?.let { detail ->
                            val workspace = sequenceOf(detail.text("workspaceId"), detail.obj("workspace")?.text("id"),
                                detail.text("agentId"), detail.obj("agent")?.text("id")).firstOrNull { !it.isNullOrEmpty() }
                            Triple(workspace, detail.text("folderId"), detail.text("lifecycleState"))
                        }
                }.distinctUntilChanged()
            }.collectAsState(null)
            LaunchedEffect(opening, read, data.sessions, data.folders, data.workspaces) {
                if (navigation.current != opening) return@LaunchedEffect
                val row = data.sessions.values.firstNotNullOfOrNull { rows -> rows.firstOrNull { ObjectId.same(it.id, opening.id) } }
                val (workspace, folderId, lifecycle) = row?.let { Triple(it.workspace, it.folderId, it.lifecycleState) } ?: read ?: return@LaunchedEffect
                val view = SessionView.entries.firstOrNull { it.query == lifecycle.orEmpty().lowercase() } ?: SessionView.OPEN
                if (folderId.isNullOrEmpty() || !listShowsFolders(false, view, null, Grouping.RECENCY)) { filedOpening = null; return@LaunchedEffect }
                val folder = data.folders.firstOrNull { ObjectId.same(it.id, folderId) && ObjectId.same(it.workspaceId, workspace) } ?: return@LaunchedEffect
                val id = data.workspaces.firstOrNull { ObjectId.same(it.id, workspace) }?.id ?: return@LaunchedEffect
                filedOpening = null
                val beneath = navigation.frames.getOrNull(navigation.frames.lastIndex - 1)
                if (beneath?.destination != Destination.FOLDER || !ObjectId.same(beneath.id, folder.id))
                    navigation = navigation.underFolder(id, folder.id, view.query)
            }
        }
        // A drawer row: the destination already showing only closes the drawer, any other opens at its root (A05-8) — a
        // workspace's, on the folder page its list was left on, while the directory still has that folder.
        fun select(key: String, root: OrbitRoute) {
            keyboard?.hide(); focus.clearFocus()
            navigation = navigation.select(key, root) { id ->
                data.folders.any { ObjectId.same(it.id, id) }
            }
            scope.launch { drawer.close() }
        }
        // A page sending the reader to a destination: its root, whatever was showing.
        fun land(key: String, root: OrbitRoute) { keyboard?.hide(); focus.clearFocus(); navigation = navigation.land(key, root) }
        val workspaces = orderedWorkspaces(data.workspaces)
        val managedForLanding = rememberManagedRunner(management, ask = data.ready)
        FollowManagedRunner(managedForLanding, follow = data.ready && managedForLanding.follows)
        val managedStatus = managedForLanding.shown?.status
        val managedOfferedForLanding = rememberManagedOffered(management, data.ready)
        val managedLandingReady = managedOfferedForLanding == false || managedForLanding.loaded
        val machinesToSetUp = MachineSetup.machinesToSetUp(data.effectiveRunnerRows, data.effectiveWorkspaceRows, managedStatus = managedStatus,
            readerId = signedIn.handle.account.userId, manages = accounts.manages)
        val firstOnline = MachineSetup.firstOnlineRunnerId(data.effectiveRunnerRows, managedStatus = managedStatus,
            readerId = signedIn.handle.account.userId)
        // The drawer's Workspaces + (docs/mocks/new-workspace-form/02-apple-entry, owner A): every machine, with what it holds. None until
        // the workspace list has answered, when every machine would read as bare.
        val newWorkspaceMachines = if (data.ready && accounts.manages) MachineSetup.newWorkspaceMachines(data.effectiveRunnerRows, data.effectiveWorkspaceRows,
            managedStatus = managedStatus, l10n = LocalOrbitL10n.current) else emptyList()
        fun openNewSession(origin: Origin = Origin.LIST) {
            val workspace = route.workspaceId ?: workspaces.firstOrNull()?.id
            when {
                workspace != null -> open(OrbitRoute(Destination.DRAFT, workspaceId = workspace, origin = origin))
                firstOnline != null -> select(machineDraftDestination(firstOnline), OrbitRoute(Destination.DRAFT, id = firstOnline, origin = origin))
                else -> open(OrbitRoute(Destination.RUNNER, origin = origin))
            }
        }
        // Share to Orbit (docs/share-to-orbit-design.md §3.2, §4): once the directory says which sessions are open, the picked one opens
        // with the items staged in its composer — or, deleted or ended meanwhile, a new-session draft in its workspace, with a toast why.
        LaunchedEffect(share, data.ready, data.error) {
            val handoff = share ?: return@LaunchedEffect
            if (!data.ready && data.error == null) return@LaunchedEffect
            shareTaken()
            app.accounts.leavePages()
            val landing = if (!data.ready) handoff.target
                else handoff.landing { id -> data.sessions["open"].orEmpty().any { ObjectId.same(it.id, id) } }
            if (landing != handoff.target) {
                val l10n = app.l10nStore.l10n
                OrbitToasts.show(l10n.t(Common.shareSessionGone), detail = l10n.t(Common.shareSessionGoneDetail), tone = ToastTone.WARNING)
            }
            val model = when (landing) {
                is ShareTarget.Session -> app.composer(signedIn.handle, landing.id)
                is ShareTarget.NewSession -> DraftTarget(landing.workspaceId).let { app.composer(signedIn.handle, it.key, it) }
            }
            open(when (landing) {
                is ShareTarget.Session -> OrbitRoute(Destination.SESSION, landing.id, origin = Origin.EXTERNAL)
                is ShareTarget.NewSession -> OrbitRoute(Destination.DRAFT, workspaceId = landing.workspaceId, origin = Origin.EXTERNAL)
            })
            app.processScope.launch { deliverShare(app, model, handoff) }
        }
        // Rule 10 & 11: with no workspaces, an online machine lands on its new session page; if all machines are offline, lands on Machines & models.
        LaunchedEffect(route, data.ready, data.workspaces.isEmpty(), data.effectiveRunnerRows.isNotEmpty(), firstOnline, managedLandingReady, navigation.canGoBack, navigation.pending) {
            if (data.ready && data.workspaces.isEmpty() &&
                route.destination == Destination.WORKSPACES && !navigation.canGoBack && navigation.pending == null) {
                if (firstOnline != null) {
                    land(machineDraftDestination(firstOnline), OrbitRoute(Destination.DRAFT, id = firstOnline))
                } else if (managedLandingReady && data.effectiveRunnerRows.isNotEmpty()) {
                    land("settings", OrbitRoute(Destination.RUNNER))
                }
            }
        }
        // What the first read found: a team with no workspace opens on its own first page.
        LaunchedEffect(data.ready, data.cached, data.workspaces.isEmpty(), accounts.handle, accounts.team?.id) {
            if (data.ready && !data.cached) app.accounts.landed(signedIn.handle, hasWorkspace = data.workspaces.isNotEmpty(), atHome = !navigation.canGoBack && navigation.pending == null)
        }
        LaunchedEffect(app.accounts.errand) {
            val errand = app.accounts.errand ?: return@LaunchedEffect
            app.accounts.errand = null
            when (errand) {
                TeamErrand.SET_UP_WORKSPACE -> if (firstOnline != null) land(machineDraftDestination(firstOnline), OrbitRoute(Destination.DRAFT, id = firstOnline))
                    else open(OrbitRoute(Destination.RUNNER))
                TeamErrand.NEW_SESSION -> openNewSession()
                TeamErrand.SHARED_SESSIONS -> { app.accounts.show(WorkScope.TEAM); workspaces.firstOrNull()?.let { land(it.id, OrbitRoute(Destination.WORKSPACE, it.id, it.id)) } }
                TeamErrand.SHARED_PROJECTS -> { app.accounts.opensShared = true; land("Projects", OrbitRoute(Destination.PROJECTS)) }
                TeamErrand.SHARED_TASKS -> { app.accounts.opensShared = true; land("Tasks", OrbitRoute(Destination.TASKS)) }
            }
        }
        // iOS `resolveDefaultLanding`: the launch default gives way to the workspace used last, as soon as there is a list to pick from.
        // One this phone saved is good enough to land on; the first read from the server decides again unless something has been
        // opened over it since.
        val lastWorkspace = remember(signedIn.handle) { LastWorkspace(app.session, signedIn.handle) }
        var provisionalLanding by remember(signedIn.handle) { mutableStateOf<String?>(null) }
        var deletedWorkspace by remember(signedIn.handle) { mutableStateOf<String?>(null) }
        LaunchedEffect(lastWorkspace) { lastWorkspace.load() }
        fun rootOf(shown: OrbitNavigation) = shown.frames.first().takeIf { it.destination == Destination.WORKSPACE }?.id
        LaunchedEffect(lastWorkspace, rootOf(navigation)) { rootOf(navigation)?.let { lastWorkspace.save(it) } }
        LaunchedEffect(lastWorkspace.loaded, data.ready, data.cached, workspaces, navigation.frames, navigation.pending, deletedWorkspace) {
            if (!lastWorkspace.loaded || !data.ready) return@LaunchedEffect
            val top = navigation.current
            val opened = top.workspaceId ?: top.takeIf { it.destination == Destination.SESSION }?.let { session ->
                data.sessions["open"].orEmpty().firstOrNull { ObjectId.same(it.id, session.id) }?.workspace
            }
            val before = navigation
            navigation = before.landHome(workspaces.map { it.id }.filterNot { ObjectId.same(it, deletedWorkspace) }, lastWorkspace.id, opened, provisionalLanding)
            if (!data.cached) provisionalLanding = null else if (navigation !== before) provisionalLanding = rootOf(navigation)
        }
        // A merge's push (A11-9) names its project only: once the directory is read, its sessions page lands as the project's root
        // over the workspace the drawer's row would pick (iOS 6b4bef713 `openProjectMerge`).
        val arrival = navigation.pending?.takeIf { it.waitsForDirectory }
        LaunchedEffect(arrival, data.ready, data.error) {
            val id = arrival?.id ?: return@LaunchedEffect
            if (data.ready || data.error != null)
                navigation = navigation.landPending(projectRoot(id, data, navigation.current.workspaceId, arrival.origin))
        }
        LaunchedEffect(route, signedIn.handle, live.first) {
            // A landing session is the platform's, not a conversation's: it opens no `sessions/:id/events` stream (LS6), and
            // SessionDestination never mounts the reader for one. The reader selects the conversation it shows, and clears
            // the selection when it leaves; leaving a session for any other page clears it here.
            if (live.first === signedIn.handle && route.destination != Destination.SESSION) app.realtime.selectSession(null)
        }
        // iOS `NavigationDrawer(live: progress > 0)`: the drawer's animated marks move only while any of it is on screen. The closed
        // drawer stays composed behind the page, where a spinner would redraw every frame.
        val drawerLive by remember { derivedStateOf { drawer.progress > 0f } }
        val fullscreen = PageBar.fullscreen(route)
        // Like iOS `CompactShell` (`atDestinationRoot`), the drawer gesture belongs only to a destination's root so pushed pages
        // (such as Session details) keep the full left edge for system Back and horizontal drags for their own content.
        val drawerGestures = !fullscreen && !navigation.canGoBack
        LaunchedEffect(drawerGestures) { if (!drawerGestures && (drawer.isOpen || drawer.offset > 0f)) drawer.close() }
        val l10n = LocalOrbitL10n.current
        // The Orbit Assistant: its ✦ in the drawer only once this server says it has one, asked again each time the drawer opens until then.
        val assistant = remember(signedIn.handle) { AssistantStore.of(app, signedIn.handle) }
        LaunchedEffect(assistant, drawer.isOpen) { assistant.loadCapability() }
        // Under its modal sheet nothing is read out or pressed.
        Box(if (assistant.shown) Modifier.clearAndSetSemantics {} else Modifier) { OrbitDrawerShell(drawer, gesturesEnabled = drawerGestures,
            drawer = {
                val projects = rememberDrawerProjects(app, signedIn.handle, api)
                // A landing is no session: the workspace its project is listed in runs with it, as the project's folder does.
                // Read only while the drawer shows: the page behind it reads the same rows for itself.
                val sidebar by rememberProjectSidebar(app, signedIn.handle, api, live = drawerLive)
                val landingWorkspaces = SessionProjectGrouping.landingWorkspaces(sidebar)
                DrawerPanel(
                    header = { DrawerHeader(accounts.current?.takeIf { accounts.several || accounts.myInvites.isNotEmpty() }) { scope.launch { drawer.close() }; open(OrbitRoute(Destination.SEARCH, origin = Origin.DRAWER)) } },
                    actions = {
                        DrawerActionBar(onNewSession = { scope.launch { drawer.close() }; openNewSession(Origin.DRAWER) },
                            onSettings = { scope.launch { drawer.close() }; open(OrbitRoute(Destination.SETTINGS, origin = Origin.DRAWER)) },
                            onAssistant = if (assistant.available) assistant::open else null)
                    }) {
                        // Scheduled (board 01 ①): account-wide, right under Tasks and nowhere in a workspace's list; away while the
                        // server predates scheduled tasks.
                        val scheduled = remember(signedIn.handle) { ScheduledStore.of(app.session, signedIn.handle, app.processScope) }
                        val scheduledState by scheduled.state.collectAsState()
                        LaunchedEffect(scheduled, revision) { scheduled.load() }
                        // What the team still needs, until all of it is there. Its page covers the app, so the row is never the selected one.
                        if (accounts.progress?.unfinished == true) DrawerRow(selected = false, icon = R.drawable.ic_rocket,
                            onClick = { scope.launch { drawer.close() }; app.accounts.open(TeamPage.GET_STARTED) },
                            modifier = Modifier.testTag("drawer:get-started")) { DrawerLabel(l10n.t(SettingsKeys.teamStartNav)) }
                        listOfNotNull(
                            Triple("Projects", Destination.PROJECTS, R.drawable.ic_grid) to l10n.t(Common.navProjects),
                            Triple("Tasks", Destination.TASKS, R.drawable.ic_task) to l10n.t(Common.navTasks),
                            (Triple(ScheduleCopy.Nav.scheduled, Destination.SCHEDULED, R.drawable.ic_calendar) to l10n.t(Common.navScheduled)).takeUnless { scheduledState.unsupported },
                            Triple("Wiki", Destination.WIKI, R.drawable.ic_wiki) to l10n.t(Common.navWiki),
                        ).forEach { (item, label) ->
                            val (name, dest, icon) = item
                            val row = @Composable {
                                DrawerRow(selected = navigation.section == name, icon = icon, onClick = {
                                        // Coming into the Wiki from another section, it opens the space bound to where the reader was.
                                        if (dest == Destination.WIKI && navigation.section != name) wikiEntered(app, signedIn.handle, navigation)
                                        select(name, OrbitRoute(dest, origin = Origin.DRAWER))
                                    },
                                    trailing = when (dest) {
                                        Destination.WIKI -> ({ WikiDrawerCount(app, signedIn.handle) })
                                        Destination.SCHEDULED -> ({ ScheduledDrawerCount(scheduledState.needsYouCount) })
                                        else -> null
                                    },
                                    iconBadge = if (dest == Destination.SCHEDULED && scheduledState.running) ({ ScheduledRunningDot() }) else null,
                                    modifier = if (dest == Destination.SCHEDULED) Modifier.testTag("drawer:scheduled") else Modifier) { DrawerLabel(label) }
                            }
                            if (dest == Destination.WIKI) WikiDrawerRow(app, signedIn.handle, drawer.isOpen, row) else row()
                        }
                        // Documents (board 04-android ①): right after Wiki, no count; away while the server says documents.enabled: false.
                        if (driveShown(app, signedIn.handle)) DrawerRow(selected = navigation.section == DRIVE_SECTION, icon = R.drawable.ic_folder,
                            onClick = { select(DRIVE_SECTION, OrbitRoute(Destination.DRIVE, origin = Origin.DRAWER)) },
                            modifier = Modifier.testTag("drawer:drive")) { DrawerLabel(l10n.t(Common.navDrive)) }
                        DrawerWorkspacesHeading(l10n.t(Common.navWorkspaces)) {
                            NewWorkspaceButton(newWorkspaceMachines) { machine ->
                                select(machineDraftDestination(machine.id), newWorkspaceRoute(machine.id, machine.workspaces > 0, Origin.DRAWER))
                            }
                        }
                        DrawerUnreachableRow(data) { app.realtime.refreshDirectory() }
                        if (data.ready && data.workspaces.isEmpty() && machinesToSetUp.isEmpty()) Text(MachineSetupCopy.noWorkspacesYet(l10n), Modifier.padding(16.dp))
                        workspaces.forEach { workspace ->
                            val runner = data.runners.firstOrNull { ObjectId.same(it.id, workspace.runnerId) }
                            val sessions = data.sessions["open"].orEmpty().filter { ObjectId.same(it.workspace, workspace.id) }
                            val onCloud = runner != null && RunnerPage.isManaged(runner.id, managed = runner.managed)
                            DrawerWorkspaceRow(name = workspace.name,
                                runner = runner?.let { if (onCloud) it.cloudName(accounts.team != null) else it.name },
                                cloud = onCloud,
                                disabled = !workspace.enabled,
                                stateLabel = if (runner?.online == false) ManagedRunner.row(runner.id, managedForLanding.shown?.status, l10n)?.label ?: l10n.t(Common.offline) else null,
                                waiting = sessions.needsYouCount(),
                                running = sessions.count { it.isRunning() || it.isRunningJob() }
                                    .coerceAtLeast(if (runner?.online != false && landingWorkspaces.any { ObjectId.same(it, workspace.id) }) 1 else 0), live = drawerLive,
                                diskHeld = sessions.any(QueuedDiskLow::holds),
                                machineNames = workspace.machineNames(data.runners, team = accounts.team != null),
                                machines = workspace.machineBadge(managedStatus?.runnerId?.takeIf { ManagedRunner.managedSetupState(it, managedStatus) != null }, l10n),
                                selected = navigation.section == workspace.id,
                                onClick = { select(workspace.id, OrbitRoute(Destination.WORKSPACE, workspace.id, workspace.id, origin = Origin.DRAWER)) },
                                menu = workspaceRowMenu(workspace, managedStatus),
                                onMenu = { item ->
                                    when (item) {
                                        WorkspaceRowItem.WAKE -> scope.launch { managedForLanding.wake()?.let { OrbitToasts.show(it, tone = ToastTone.WARNING) } }
                                        WorkspaceRowItem.NEW_SESSION -> { scope.launch { drawer.close() }; open(OrbitRoute(Destination.DRAFT, workspaceId = workspace.id, origin = Origin.DRAWER)) }
                                        WorkspaceRowItem.ADD_MACHINE -> { scope.launch { drawer.close() }
                                            open(OrbitRoute(Destination.SETTINGS, "workspace", workspace.id, recordId = ADD_MACHINE_ANCHOR, origin = Origin.DRAWER)) }
                                        WorkspaceRowItem.SETTINGS -> { scope.launch { drawer.close() }
                                            open(OrbitRoute(Destination.SETTINGS, "workspace", workspace.id, origin = Origin.DRAWER)) }
                                        WorkspaceRowItem.DIVIDER -> Unit
                                    }
                                })
                        }
                        machinesToSetUp.forEachIndexed { index, machine ->
                            val dest = machineDraftDestination(machine.id)
                            val selected = navigation.section == dest ||
                                (route.destination == Destination.DRAFT && route.workspaceId == null && ObjectId.same(route.id, machine.id))
                            DrawerRow(selected = selected,
                                icon = if (machine.managed) R.drawable.ic_cloud else R.drawable.ic_folder_plus,
                                iconTint = MaterialTheme.colorScheme.primary,
                                onClick = { select(dest, OrbitRoute(Destination.DRAFT, id = machine.id, origin = Origin.DRAWER)) },
                                modifier = Modifier.testTag("setup-machine:${machine.id}")) {
                                Text(MachineSetupCopy.setupTitle(machine.name, l10n), color = MaterialTheme.colorScheme.primary, maxLines = 1,
                                    fontWeight = FontWeight.SemiBold.takeIf { machine.managed })
                            }
                            if (machine.managed && index < machinesToSetUp.lastIndex) {
                                HorizontalDivider(Modifier.padding(horizontal = DrawerMetrics.textLeading).testTag("setup-managed-runner-divider"),
                                    thickness = with(LocalDensity.current) { 1f.toDp() })
                            }
                        }
                        // A drawer project row: the project's coordinator conversation directly as its root (iOS `openDrawerProject`),
                        // falling back to its sessions page until the coordinator is read (or when the project has none).
                        DrawerProjects(projects, ProjectAttention.coordinatorPulses(data.sessions["open"].orEmpty()), drawerLive,
                            navigation.section, root = { id -> projectDrawerRoot(id, data, route.workspaceId) }) { key, root -> select(key, root) }
                        // Shared with me, the drawer's last group (web `SharedWithMeGroup`): the open row is the guest view showing, by a
                        // row of its own or by a session link the owner's read answered 404 for.
                        val sharedRows = rememberSharedWithMe(app.session, signedIn.handle)
                        val sharedWithMe by sharedRows
                        val sharedOpenId = route.id?.takeIf {
                            (route.destination == Destination.GUEST_SESSION || route.destination == Destination.SESSION) && sharedWithMeContains(sharedWithMe, it)
                        }
                        DrawerSharedWithMe(sharedWithMe, sharedOpenId,
                            link = { id -> SharedWithMe.link(signedIn.handle.account.server, ObjectId.toPublic(id)) },
                            leave = { row ->
                                app.session.leaveGuestSession(signedIn.handle, row.id)
                                sharedRows.value = sharedRows.value.filterNot { ObjectId.same(it.id, row.id) }
                                // Leaving the one open now: its guest door answers 404 from here on, so go home.
                                if (ObjectId.same(sharedOpenId, row.id)) land("workspaces", OrbitRoute(Destination.WORKSPACES))
                            }) { key, root -> select(key, root) }
                }
            }) {
            val pageEntry = rememberPageTransitionEntry(navigation)
            val activeTransitionKind by rememberUpdatedState(pageEntry.kind)
            val layoutDirection = LocalLayoutDirection.current
            val readerResources = remember(signedIn.handle) {
                ReaderResources(app.session, signedIn.handle, imageCache = app.imageCache(signedIn.handle))
            }
            Box(Modifier.fillMaxSize()) {
                CompositionLocalProvider(
                    LocalReaderResources provides readerResources,
                    LocalManagedRunnerStatus provides managedForLanding.shown?.status,
                    io.orbitd.android.tasks.LocalConnectHeldModel provides remember(management) {
                        io.orbitd.android.tasks.HeldModelConnect(management, signedIn.handle.account.server) },
                    LocalLandingPullRequest provides LandingPullRequestEnv(
                        { id -> data.workspaces.firstOrNull { ObjectId.same(it.id, id) }?.landingMode }, ::open),
                ) {
                    AnimatedContent(
                        targetState = pageEntry,
                        modifier = Modifier.fillMaxSize(),
                        transitionSpec = { pageTransitionSpec(targetState, layoutDirection) },
                        contentKey = { it.key },
                        label = "page-transition",
                    ) { entry ->
                        val pageRoute = entry.route
                        val pageFullscreen = PageBar.fullscreen(pageRoute)
                        val pageFloatingBar = PageBar.floats(pageRoute)
                        val pageFoldsBar = PageBar.folds(pageRoute)
                        val pageBg = if (pageFullscreen) Color.Black else MaterialTheme.colorScheme.background
                        PageTransitionSlot(entry = entry, activeKind = { activeTransitionKind }, backgroundColor = pageBg) { isExiting ->
                            Scaffold(
                                containerColor = pageBg,
                                contentWindowInsets = if (pageFullscreen) WindowInsets(0) else ScaffoldDefaults.contentWindowInsets,
                                topBar = {
                                    // iOS `ConsoleView.foldsChrome`: a phone's page folds the bar away while its own composer holds the
                                    // keyboard — back, title and the page's buttons come back when the keyboard goes.
                                    val machineName = if (pageRoute.destination == Destination.DRAFT && pageRoute.workspaceId == null && pageRoute.id != null) {
                                        data.effectiveRunnerRows.firstOrNull { ObjectId.same(it.text("id"), pageRoute.id) }?.let(RunnerPage::displayName)
                                            ?: data.runners.firstOrNull { ObjectId.same(it.id, pageRoute.id) }?.let { RunnerPage.nameOf(it.id, it.name, it.displayName, managed = it.managed) }
                                    } else null
                                    if (!pageFoldsBar && !pageFloatingBar && !pageFullscreen) TopAppBar(
                                        modifier = if (isExiting) Modifier else Modifier.testTag("app-bar"),
                                        title = {
                                            PageBar.Title(pageRoute) {
                                                if (machineName != null) {
                                                    Column {
                                                        Text(if (pageRoute.addsWorkspace) NewWorkspaceCopy.newWorkspace(l10n) else MachineSetupCopy.pageTitle(l10n), maxLines = 1,
                                                            style = MaterialTheme.typography.titleMedium)
                                                        Text(machineName, maxLines = 1, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                    }
                                                } else {
                                                    Text(routeTitle(pageRoute, data, l10n), maxLines = 2, style = MaterialTheme.typography.titleMedium)
                                                }
                                            }
                                        },
                                        navigationIcon = {
                                            IconButton(onClick = {
                                                if (!isExiting) {
                                                    if (entry.canGoBack) navigation = navigation.back()
                                                    else scope.launch { focus.clearFocus(); drawer.open() }
                                                }
                                            }) {
                                                // The menu carries how many wait on you (needs-you-capsule/12-once).
                                                if (entry.canGoBack) Icon(painterResource(R.drawable.ic_back), l10n.t(Common.back)) else NeedsYouMenuIcon(app, l10n.t(Common.openNavigation))
                                            }
                                        },
                                        actions = {
                                            when (pageRoute.destination) {
                                                Destination.TASKS, Destination.PROJECTS, Destination.SCHEDULED, Destination.DRAFT -> PageAccountChip(Modifier.padding(horizontal = 6.dp))
                                                else -> Unit
                                            }
                                            PageBar.Actions(pageRoute, this)
                                            // As on iOS (`CompactShell.drawerToggle`), the drawer button only lives at a section's root (leading, above);
                                            // pushed pages keep Back and their own bar actions without a trailing drawer button.
                                            val noRefresh = pageRoute.destination == Destination.WORKSPACES || pageRoute.destination == Destination.WORKSPACE ||
                                                pageRoute.destination == Destination.FOLDER ||
                                                (pageRoute.destination == Destination.DRAFT && pageRoute.workspaceId != null) ||
                                                pageRoute.destination == Destination.SESSION || pageRoute.isDrive ||
                                                (pageRoute.destination == Destination.SETTINGS && pageRoute.id == "about") ||
                                                pageRoute.destination == Destination.BUILD
                                            // iOS: a session list is refreshed by pulling it. Draft, session, Drive and local info pages (About, Build) carry no refresh.
                                            if (!noRefresh)
                                                IconButton(onClick = { if (!isExiting) app.realtime.refreshDirectory() }) { Icon(painterResource(R.drawable.ic_refresh), l10n.t(Common.refreshDirectory)) }
                                        },
                                    )
                                },
                            ) { padding ->
                                Box(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding(), contentAlignment = Alignment.TopCenter) {
                                    Box(if (pageFullscreen) Modifier.fillMaxSize() else Modifier.fillMaxHeight().widthIn(max = 840.dp).fillMaxWidth()) {
                                        holder.SaveableStateProvider(entry.key) {
                                            when (pageRoute.destination) {
                                                Destination.WORKSPACES -> WorkspaceHome(data, management, startSession = { openNewSession() }) { app.realtime.refreshDirectory() }
                                                Destination.WORKSPACE, Destination.FOLDER -> DirectoryScreen(pageRoute, data, api, signedIn.handle, ::open, { app.realtime.refreshDirectory() },
                                                    watches.summaries, scopeList) { navigation = navigation.back() }
                                                Destination.PROJECT_SESSIONS -> SessionProjectPage(app, signedIn.handle, pageRoute, data, api, ::open,
                                                    onCoordinatorLoaded = if (pageRoute.origin == Origin.DRAWER && !entry.canGoBack) { coordinator ->
                                                        if (navigation.current == pageRoute) {
                                                            replaceTop(OrbitRoute(Destination.SESSION, coordinator.id, coordinator.workspace ?: pageRoute.workspaceId, origin = Origin.DRAWER))
                                                        }
                                                    } else null)
                                                Destination.SEARCH -> SearchScreen(api, ::open)
                                                // A member picked from a conversation's project sheet takes that conversation's place: Back returns
                                                // to the list it was opened from, or stays at the drawer project root when the drawer opened it
                                                // (owner 2026-11-11, docs/mocks/project-sessions-column board 5).
                                                Destination.SESSION -> SessionDestination(app, signedIn.handle, pageRoute, api, data, ::open, scopeList::holds,
                                                    swap = { next -> keyboard?.hide(); focus.clearFocus(); navigation = navigation.replaceTop(next) }) {
                                                    navigation = navigation.dropSession(pageRoute.id!!)
                                                }
                                                Destination.DRAFT -> NewSessionComposer(app, signedIn.handle, pageRoute, data, ::open, ::land, ::replaceTop)
                                                // A task opened over one of its own runs is that run's task card: the frame under it says which conversation.
                                                Destination.TASKS, Destination.TASK -> TasksScreen(app, signedIn.handle, pageRoute, revision, ::open,
                                                    from = entry.fromSessionId) { navigation = navigation.back() }
                                                Destination.PROJECTS, Destination.PROJECT -> ProjectsScreen(app, signedIn.handle, pageRoute, ::open) { navigation = navigation.back() }
                                                Destination.WIKI, Destination.WIKI_ENTRY, Destination.WIKI_BROWSE, Destination.WIKI_INDEX,
                                                Destination.WIKI_ARTICLE, Destination.WIKI_DOC, Destination.WIKI_REVIEW, Destination.WIKI_SETTINGS,
                                                Destination.WIKI_RUN, Destination.WIKI_JOB, Destination.WIKI_PLAN, Destination.WIKI_PLAN_DOC, Destination.WIKI_PLAN_SECTION,
                                                Destination.WIKI_ACTIVITY, Destination.WIKI_TRASH ->
                                                    WikiDestination(app, signedIn.handle, pageRoute, data, ::open) { change -> navigation = change(navigation) }
                                                Destination.SETTINGS -> {
                                                    val fromSettingsHome = pageRoute.id == "workspace" &&
                                                        navigation.frames.dropLast(1).lastOrNull()?.let { it.destination == Destination.SETTINGS && it.id == null } == true
                                                    SettingsScreen(management, pageRoute, revision, ::open, { navigation = navigation.back() }, auth::logout,
                                                        changed = { app.realtime.refreshDirectory() },
                                                        workspaceDeleted = {
                                                            deletedWorkspace = pageRoute.workspaceId
                                                            if (fromSettingsHome) navigation = navigation.back()
                                                            else land("workspaces", OrbitRoute(Destination.WORKSPACES))
                                                        },
                                                        deviceAlerts = { if (app.push.configured) app.push.notifications.allowed() else null },
                                                        notifications = { NotificationSettings(app.push) }, about = { AboutSection(app.updates) },
                                                        deleteAccount = { auth.deleteAccount(management.handle) },
                                                        driveStorage = driveStorageValue(app, signedIn.handle), newSession = { openNewSession() },
                                                        fromSettings = fromSettingsHome,
                                                        openWorkspace = { id -> land(id, OrbitRoute(Destination.WORKSPACE, id, id)) })
                                                }
                                                Destination.RUNNER -> RunnerScreen(management, pageRoute.id, pageRoute.recordId, revision, ::open, { navigation = navigation.back() }) {
                                                    land(it, OrbitRoute(Destination.WORKSPACE, it, it))
                                                }
                                                Destination.BUILD -> BuildInformation(standalone = false) { navigation = navigation.back() }
                                                Destination.GUEST_SESSION -> pageRoute.id?.let { GuestSessionPage(app, signedIn.handle, pageRoute, it) }
                                                Destination.DRIVE, Destination.DRIVE_FILE, Destination.DRIVE_TRASH, Destination.DRIVE_STORAGE ->
                                                    DriveDestination(app, signedIn.handle, pageRoute, api, data, ::open) { navigation = navigation.back() }
                                                // The timeline (board 01 ②) has its own bottom sheet. Change… opens the schedule's draft
                                                // change conversation (§8.2), no longer a blank new session.
                                                // A scheduled task's and a condition's pending items head the page (no Waiting on you page): the account's
                                                // open owner requests.
                                                Destination.SCHEDULED -> {
                                                    val requests = remember(signedIn.handle) { OwnerRequestStore.of(app.session, signedIn.handle, app.processScope) }
                                                    val requestState by requests.state.collectAsState()
                                                    LaunchedEffect(requests, revision) { requests.load(OwnerRequestStore.OPEN) }
                                                    ScheduledPage(remember(signedIn.handle) { ScheduledStore.of(app.session, signedIn.handle, app.processScope) },
                                                        workspaces.map { it.id to it.name }, lastWorkspace.id, pageRoute.id,
                                                        openSession = { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LIST)) },
                                                        openRun = ::openScheduledRun,
                                                        change = { open(OrbitRoute(Destination.SCHEDULE_CHANGE, ObjectId.canonical(it.id) ?: it.id, origin = Origin.LIST)) },
                                                        openTask = { open(OrbitRoute(Destination.TASK, it, origin = Origin.LIST)) },
                                                        waiting = requestState.scheduleItems, conditionWaiting = requestState.conditionItems,
                                                        answered = { requests.load(OwnerRequestStore.OPEN) },
                                                        chat = ScheduledChatHost(api, data, ::open))
                                                }
                                                // A schedule's Change… (§8.2, board 03-change ③): the draft change conversation. The
                                                // conversation it opens — or the one already open — takes the page's place.
                                                Destination.SCHEDULE_CHANGE -> pageRoute.id?.let { scheduleId ->
                                                    ScheduleChangePage(remember(signedIn.handle) { ScheduledStore.of(app.session, signedIn.handle, app.processScope) }, scheduleId,
                                                        openSession = { keyboard?.hide(); focus.clearFocus(); navigation = navigation.back().push(OrbitRoute(Destination.SESSION, it, origin = Origin.LIST)) },
                                                        openSchedule = { open(OrbitRoute(Destination.SCHEDULED, ObjectId.canonical(it) ?: it, origin = Origin.LIST)) })
                                                }
                                                else -> ObjectDestination(pageRoute, api, data, revision, ::open) { app.realtime.refreshDirectory() }
                                            }
                                        }
                                    }
                                    // Floating iOS-style session header overlaid on top of the transcript (no opaque TopAppBar slab).
                                    if (pageFloatingBar && !pageFoldsBar && !pageFullscreen) {
                                        SessionFloatingHeaderBar(
                                            modifier = Modifier.align(Alignment.TopCenter).widthIn(max = 840.dp)
                                                .then(if (isExiting) Modifier else Modifier.testTag("app-bar")),
                                            leading = {
                                                if (entry.canGoBack) {
                                                    SessionHeaderCircleButton(contentDescription = l10n.t(Common.back), onClick = { if (!isExiting) navigation = navigation.back() }) {
                                                        Icon(painterResource(R.drawable.ic_chevron_back), null, Modifier.size(20.dp))
                                                    }
                                                } else {
                                                    SessionHeaderCircleButton(contentDescription = l10n.t(Common.openNavigation),
                                                        onClick = { if (!isExiting) scope.launch { focus.clearFocus(); drawer.open() } }) {
                                                        NeedsYouMenuIcon(app, null)
                                                    }
                                                }
                                            },
                                            center = { PageBar.Title(pageRoute) {} },
                                            trailing = { PageBar.Actions(pageRoute, this) },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                // A05-4: the app's one toast surface, under the bar and over every page, so an outcome outlives the
                // page that asked for it. A toast that names a session opens it — unless it is the page showing —
                // and following it takes the toast down.
                fun openSession(id: String) {
                    if (route.destination != Destination.SESSION || !ObjectId.same(route.id, id)) open(OrbitRoute(Destination.SESSION, id, origin = Origin.LINK))
                }
                io.orbitd.android.directory.CompleteAskDialog()
                // Complete asks first when the session has a question waiting (CompleteAsk): the Open list it counts from is kept read.
                LaunchedEffect(signedIn.handle, revision) { OwnerRequestStore.of(app.session, signedIn.handle, app.processScope).load(OwnerRequestStore.OPEN) }
                val toastTopPad = when {
                    fullscreen || PageBar.folds(route) -> 0.dp
                    PageBar.floats(route) -> SESSION_HEADER_BAR_HEIGHT
                    else -> TopAppBarDefaults.TopAppBarExpandedHeight
                }
                ToastHost(open = { toast -> OrbitToasts.dismiss(toast.id); toast.sessionId?.let(::openSession) },
                    undo = { toast ->
                        OrbitToasts.dismiss(toast.id)
                        toast.sessionId?.let { SessionActions(api, app) { app.realtime.refreshDirectory(); app.realtime.refreshSession() }.restore(it, toast.subtitle) }
                    },
                    resolve = { toast ->
                        val session = toast.sessionId; val conflict = toast.mergeConflict
                        OrbitToasts.dismiss(toast.id)
                        if (session != null && conflict != null) {
                            openSession(session)
                            WorktreeModel(api, session, app.processScope).also { it.l10n = app.l10nStore.l10n }
                                .resolveInSession(conflict.branch, conflict.target)
                        }
                    }, modifier = Modifier.align(Alignment.TopCenter)
                        .windowInsetsPadding(if (fullscreen) WindowInsets(0) else ScaffoldDefaults.contentWindowInsets.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                        .padding(top = toastTopPad).widthIn(max = 560.dp),
                        // Keyed: another account's first look takes stock of its own list, not of the last one's.
                        needsYou = { key(signedIn.handle) { NeedsYouToasts(app, signedIn.handle, ::open) } })
            }
        } }
        AssistantLayer(assistant, accounts.user?.name, admin = accounts.user?.role == "ADMIN", data.runners,
            listOfNotNull(lastWorkspace.id) + workspaces.map { it.id }) { next -> scope.launch { drawer.close() }; open(next) }
    }
}

private fun routeTitle(route: OrbitRoute, data: DirectoryData, l10n: io.orbitd.android.core.i18n.OrbitL10n = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN)): String = when (route.destination) {
    Destination.WORKSPACES -> ""
    Destination.WORKSPACE -> data.workspaces.firstOrNull { ObjectId.same(it.id, route.id) }?.name ?: l10n.t(Common.workspace)
    Destination.FOLDER -> data.folders.firstOrNull { ObjectId.same(it.id, route.id) }?.name ?: l10n.t(Common.folderUnavailable)
    Destination.SEARCH -> l10n.t(Common.searchSessions)
    // The workspace the draft will run in names the page, as iOS's bar does (`WorkspaceTitle`); a machine's setup card has none yet.
    Destination.DRAFT -> route.workspaceId?.let { id -> data.workspaces.firstOrNull { ObjectId.same(it.id, id) }?.name } ?: l10n.t(Common.newSession)
    Destination.PROJECT_SESSIONS -> l10n.t(Common.project)
    Destination.PROJECTS -> l10n.t(Common.navProjects)
    Destination.TASKS -> l10n.t(Common.navTasks)
    Destination.WIKI, Destination.WIKI_ENTRY -> l10n.t(Common.navWiki)
    Destination.WIKI_BROWSE -> "Browse"
    Destination.WIKI_INDEX -> "Index"
    Destination.WIKI_ARTICLE -> "Article"
    Destination.WIKI_DOC -> "Document"
    Destination.WIKI_REVIEW -> "Review"
    Destination.WIKI_ACTIVITY -> "Activity"
    Destination.WIKI_SETTINGS -> "Wiki settings"
    Destination.WIKI_TRASH -> "Trash"
    Destination.WIKI_RUN -> "Maintenance"
    Destination.WIKI_JOB -> "Run"
    Destination.WIKI_PLAN, Destination.WIKI_PLAN_DOC, Destination.WIKI_PLAN_SECTION -> "Wiki plan"
    // The page draws its own large "Scheduled" (board 01 ②).
    Destination.SCHEDULED -> ""
    // The page draws its own "Change {title}" once the opening has been read (board 03-change ③).
    Destination.SCHEDULE_CHANGE -> ""
    Destination.GUEST_SESSION -> io.orbitd.android.core.guests.GuestCopy.SHARED_WITH_ME
    Destination.DRIVE -> route.id?.let { route.recordId } ?: l10n.t(Common.navDrive)
    Destination.DRIVE_FILE -> route.recordId ?: l10n.t(Common.navDrive)
    Destination.DRIVE_TRASH -> "Trash"
    Destination.DRIVE_STORAGE -> l10n.t(SettingsKeys.pageStorage)
    Destination.SETTINGS -> if (route.id == "workspace") data.workspaces.firstOrNull { ObjectId.same(it.id, route.workspaceId) }?.name
        ?.let { l10n.t(SettingsKeys.workspaceNamedSettings, mapOf("name" to it)) } ?: settingsTitle(route.id, l10n = l10n) else settingsTitle(route.id, route.recordId, l10n)
    Destination.RUNNER -> runnerTitle(route.recordId, route.id, data.runners.firstOrNull { ObjectId.same(it.id, route.id) }?.let { RunnerPage.nameOf(it.id, it.name, it.displayName, managed = it.managed) }, l10n)
    Destination.BUILD -> l10n.t(SettingsKeys.buildInformation)
    else -> route.destination.name.lowercase().replaceFirstChar(Char::uppercase)
}

/** What stands in for a workspace's list until the launch has landed on one (iOS `workspaceList`): a bare spinner while the list is
 * coming, or why it can't, or that there is nothing to land on. With workspaces this page is gone a frame later. */
@Composable
private fun WorkspaceHome(data: DirectoryData, management: ManagementApi, startSession: () -> Unit, retry: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    // Before the phone has said what network it has, having none yet means nothing.
    var patient by remember { mutableStateOf(true) }
    LaunchedEffect(Unit) { delay(2_000); patient = false }
    // A new account with no machine at all, on a server that starts none for it, meets the welcome card (docs/mocks/new-user-onboarding,
    // P3): how to connect a computer. Once one comes online the launch's landing takes its setup page.
    val noMachine = data.ready && data.workspaces.isEmpty() && data.effectiveRunnerRows.isEmpty()
    // A member of a team without a machine is not told to connect one: that is an owner's or admin's to do.
    val noMachineTeam = LocalAccounts.current.takeIf { noMachine && !it.manages }?.team
    val asks = noMachine && noMachineTeam == null
    val managedOffered = rememberManagedOffered(management, asks)
    val welcome = rememberNewAccount(management, asks && managedOffered == false) && asks && managedOffered == false
    val welcomeName = rememberAccountName(management, welcome)
    var troubled by remember { mutableStateOf(false) }
    if (troubled) AddRunnerDialog(management, onDismiss = { troubled = false }) { troubled = false; retry() }
    if (welcome) {
        ReportDirectoryDrawn(data, rememberLazyListState()) { false }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 12.dp)) {
            NoMachineWelcomeCard(welcomeName, management, onTrouble = { troubled = true }, onArrived = retry)
        }
        return
    }
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        when {
            data.ready && data.workspaces.isEmpty() && noMachineTeam != null -> {
                ReportDirectoryDrawn(data, rememberLazyListState()) { false }
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(TeamAccounts.noMachine(noMachineTeam.name), style = MaterialTheme.typography.titleMedium)
                    Text(TeamAccounts.NO_MACHINE_HELP, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            data.ready && data.workspaces.isEmpty() -> {
                // A launch that lands here has drawn all it is going to.
                ReportDirectoryDrawn(data, rememberLazyListState()) { false }
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(MachineSetupCopy.noWorkspacesYet(l10n), style = MaterialTheme.typography.titleMedium)
                    Text(MachineSetupCopy.noWorkspacesDetail(l10n), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(onClick = startSession) { Text(MachineSetupCopy.startASession(l10n)) }
                }
            }
            !data.ready && (data.error != null || (data.waitingForConnection && !patient)) ->
                Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(SessionListCopy.WORKSPACES_FAILED(l10n), style = MaterialTheme.typography.titleMedium)
                    Text(data.error ?: SessionListCopy.REQUEST_FAILED(l10n), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(onClick = retry) { Text(SessionListCopy.RETRY(l10n)) }
                }
            else -> CircularProgressIndicator(Modifier.testTag("workspaces-loading"))
        }
    }
}

@Composable
internal fun BuildInformation(standalone: Boolean = true, onBack: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val identity = BuildIdentity(
        versionName = BuildConfig.VERSION_NAME,
        sourceRevision = BuildConfig.SOURCE_SHA,
        buildType = BuildConfig.BUILD_TYPE,
        isSourceDirty = BuildConfig.SOURCE_DIRTY,
    )
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        if (standalone) {
            Row(
                Modifier.fillMaxWidth().padding(bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    l10n.t(SettingsKeys.buildInformation),
                    Modifier.weight(1f).padding(start = 4.dp),
                    style = MaterialTheme.typography.titleLarge,
                )
                TextButton(onClick = onBack) { Text(l10n.t(Common.back)) }
            }
        }
        SettingsGroup(l10n.t(SettingsKeys.buildAppSection)) {
            IdentityField(l10n.t(SettingsKeys.packageLabel), BuildConfig.APPLICATION_ID, monospace = true)
            HorizontalDivider()
            IdentityField(l10n.t(SettingsKeys.buildLabel), identity.displayId, monospace = true)
            HorizontalDivider()
            IdentityField(l10n.t(SettingsKeys.sourceShaLabel), identity.sourceRevision, monospace = true)
            HorizontalDivider()
            IdentityField(
                l10n.t(SettingsKeys.sourceTreeLabel),
                l10n.t(if (identity.isSourceDirty) SettingsKeys.sourceModified else SettingsKeys.sourceClean),
            )
        }
        SettingsGroup(l10n.t(SettingsKeys.buildDeviceSection)) {
            IdentityField(l10n.t(SettingsKeys.deviceLabel), "${Build.MANUFACTURER} ${Build.MODEL}")
            HorizontalDivider()
            IdentityField(
                l10n.t(SettingsKeys.androidLabel),
                l10n.t(SettingsKeys.androidVersion, mapOf("release" to Build.VERSION.RELEASE, "sdk" to Build.VERSION.SDK_INT)),
            )
            HorizontalDivider()
            IdentityField(l10n.t(SettingsKeys.osBuildLabel), Build.DISPLAY, monospace = true)
        }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun IdentityField(label: String, value: String, monospace: Boolean = false) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        SelectionContainer {
            Text(
                value,
                color = MaterialTheme.colorScheme.onSurface,
                style = if (monospace) MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)
                else MaterialTheme.typography.bodyMedium,
            )
        }
    }
}
