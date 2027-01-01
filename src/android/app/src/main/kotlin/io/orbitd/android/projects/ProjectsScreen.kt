package io.orbitd.android.projects

import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.teams.WorkStanding
import io.orbitd.android.management.LocalTranslation
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.cards.LandingPolicyChangeCard
import io.orbitd.android.cards.OwnerRequestStore
import io.orbitd.android.cards.ProjectReopenCard
import io.orbitd.android.core.cards.ProjectReopenFacts
import io.orbitd.android.core.cards.*
import androidx.compose.foundation.gestures.scrollBy
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.landing.LandingPolicyCopy
import io.orbitd.android.core.landing.ProjectLandingCandidate
import io.orbitd.android.core.landing.ProjectLandingPolicy
import io.orbitd.android.core.landing.ProjectOpenItemLandings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.directory.ProjectMergeSlot
import io.orbitd.android.directory.ProjectMergeTakeover
import io.orbitd.android.navigation.*
import io.orbitd.android.cards.CardFocus
import io.orbitd.android.reader.InlineLandingCandidateCard
import io.orbitd.android.reader.landingReviewContext
import io.orbitd.android.reader.LandingFix
import io.orbitd.android.reader.LandingFixWindowCopy
import io.orbitd.android.realtime.PagePoll
import io.orbitd.android.realtime.PagePolls
import io.orbitd.android.taskprojects.*
import io.orbitd.android.tasks.OfflineNote
import io.orbitd.android.teams.AnsweredBy
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.LocalWorkScope
import io.orbitd.android.teams.OpensShared
import io.orbitd.android.teams.TeamRowLine
import io.orbitd.android.teams.TeamRowMark
import io.orbitd.android.teams.WorkScopeBar
import io.orbitd.android.text.*
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.Instant
import java.util.UUID
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider

/** How often a project's page is read while its line has a job in flight, which no event announces. */
private const val DETAIL_IN_FLIGHT_MS = 15_000L

/** Projects keep the host's object stack, the A03 handle and A04's account stream. */
@Composable
fun ProjectsScreen(app: OrbitApplication, handle: SessionHandle, route: OrbitRoute, open: (OrbitRoute) -> Unit, back: () -> Unit = {}) {
    val resources = LocalReaderResources.current ?: remember(handle) { ReaderResources(app.session, handle, imageCache = app.imageCache(handle)) }
    CompositionLocalProvider(LocalReaderResources provides resources) {
        val id = route.id
        if (id == null) ProjectIndex(app, handle, open) else ProjectDetail(app, handle, id, open, back, anchor = route.recordId)
    }
}

/** `ProjectPalette`: one colour per work lane, and a shape beside every colour. */
@Composable
internal fun glyphColor(glyph: Glyph): Color = when (glyph) {
    Glyph.DISC, Glyph.SPINNER, Glyph.HOURGLASS -> MaterialTheme.colorScheme.primary
    Glyph.TRIANGLE -> LocalOrbitColors.current.needsYou
    Glyph.SQUARE -> MaterialTheme.colorScheme.onSurfaceVariant
    Glyph.CHECK, Glyph.BRANCH -> LocalOrbitColors.current.success
    Glyph.CROSS -> MaterialTheme.colorScheme.error
    Glyph.SLASH -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f)
}
internal fun glyphText(glyph: Glyph) = when (glyph) {
    Glyph.DISC -> "●"; Glyph.TRIANGLE -> "▲"; Glyph.SQUARE -> "■"; Glyph.HOURGLASS -> "⧗"; Glyph.CHECK -> "✓"; Glyph.CROSS -> "✕"
    Glyph.SLASH -> "⊘"; Glyph.SPINNER -> "◌"; Glyph.BRANCH -> "⎇"
}
@Composable
internal fun toneColor(tone: TagTone): Color = when (tone) {
    TagTone.NEUTRAL -> MaterialTheme.colorScheme.onSurfaceVariant
    TagTone.BRAND, TagTone.VERIFICATION -> MaterialTheme.colorScheme.primary
    TagTone.WARNING -> LocalOrbitColors.current.needsYou
    TagTone.DANGER -> MaterialTheme.colorScheme.error
    TagTone.SUCCESS -> LocalOrbitColors.current.success
}

@Composable
internal fun Chip(text: String, tone: TagTone, modifier: Modifier = Modifier) {
    val color = toneColor(tone)
    Text(text, modifier.background(color.copy(alpha = 0.13f), RoundedCornerShape(6.dp)).padding(horizontal = 7.dp, vertical = 2.dp),
        style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** A row of coloured segments, one per lane (`ProjectMeter`). */
@Composable
internal fun Meter(segments: List<Pair<Int, Color>>, modifier: Modifier = Modifier, height: Int = 5) {
    val total = segments.sumOf { it.first }
    Row(modifier.height(height.dp).fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(50))) {
        if (total > 0) segments.filter { it.first > 0 }.forEach { (value, color) -> Box(Modifier.weight(value.toFloat()).fillMaxHeight().background(color)) }
    }
}

@Composable
internal fun SectionHead(title: String, detail: String? = null, modifier: Modifier = Modifier, trailing: @Composable () -> Unit = {}) {
    Row(modifier.fillMaxWidth().padding(top = 18.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        if (detail != null) Text(detail, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        else Spacer(Modifier.weight(1f))
        trailing()
    }
}

// MARK: the index

@Composable
private fun ProjectIndex(app: OrbitApplication, handle: SessionHandle, open: (OrbitRoute) -> Unit) {
    val api = remember(handle) { ProjectApi(app.session, handle) }
    var mine by remember(handle) { mutableStateOf<List<JsonObject>?>(null) }
    /** In a team, what its members share, the reader's own among it. */
    var team by remember(handle) { mutableStateOf<List<JsonObject>?>(null) }
    // Which of the two is listed. It opens on Mine.
    var workScope by rememberSaveable { mutableStateOf(WorkScope.MINE) }
    OpensShared { workScope = WorkScope.TEAM }
    val projects = if (workScope == WorkScope.MINE) mine else team
    val accounts = LocalAccounts.current
    var failed by remember(handle) { mutableStateOf(false) }
    var loading by remember(handle) { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var showsCompleted by rememberSaveable { mutableStateOf(false) }
    var now by remember { mutableStateOf(Instant.now()) }
    // The Brief (contract §13) is the default view; All projects keeps the six lanes. The Brief keeps what its last whole read said
    // and when, so a refresh that fails says so over those rows rather than emptying them.
    var showsBrief by rememberSaveable { mutableStateOf(true) }
    var brief by remember(handle) { mutableStateOf<Pair<List<ProjectsBrief.Project>, Instant>?>(null) }
    var briefFailed by remember(handle) { mutableStateOf(false) }
    var briefNow by remember { mutableStateOf(Instant.now()) }
    var restFilter by rememberSaveable { mutableStateOf<ProjectsBriefData.RestFilter?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    /** The Brief's own reads: open items where the list says something asks, the document where a USER blocker does (§13.8). */
    suspend fun readBrief(rows: List<JsonObject>): List<ProjectsBrief.Project> = coroutineScope {
        val openItems = rows.filter(ProjectsBriefData::asksThroughOpenItems).mapNotNull { it.text("id") }.map { id -> async { id to api.openItems(id) } }
        val documents = rows.filter(ProjectsBriefData::asksThroughBlockers).mapNotNull { it.text("id") }.map { id -> async { id to api.document(id) } }
        ProjectsBriefData.projects(rows, openItems.associate { it.await() }, documents.associate { it.await() })
    }
    suspend fun load() {
        loading = true
        try {
            val rows = api.index()
            mine = rows; if (handle.account.accountId != null) team = api.index(WorkScope.TEAM); failed = false
            brief = readBrief(rows) to Instant.now(); briefFailed = false
        }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { if (projects == null) failed = true; briefFailed = true }
        finally { loading = false; briefNow = Instant.now() }
    }
    // The index follows the account stream (docs/list-freshness-design.md R6): read as it opens, on a project's or its tasks' events —
    // one read two seconds after the first of a burst, as iOS `ProjectsModel.nudge` — and on each connect, once a minute without one, on
    // a backoff while the stream is down, and not at all while the Activity is stopped.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS) { if (!loading) load() }
    LaunchedEffect(Unit) { while (true) { delay(60_000); now = Instant.now() } }
    val l10n = LocalOrbitL10n.current
    // "Checked 40s ago" counts seconds while the Brief is shown.
    LaunchedEffect(showsBrief) { while (showsBrief) { delay(1_000); briefNow = Instant.now() } }
    /** A Brief row's press: the project page at the card it names, or the project's coordinator conversation — onto the start card
     * for a start request (the same door as the Open items sheet's Review). */
    fun openTarget(target: ProjectsBrief.Target, row: ProjectsBrief.Row) {
        when (target) {
            is ProjectsBrief.Target.ProjectPage -> open(OrbitRoute(Destination.PROJECT, target.projectId, recordId = target.anchor))
            is ProjectsBrief.Target.Coordinator -> scope.launch {
                try {
                    api.openCoordinator(target.projectId).text("sessionId")?.let { session ->
                        if (target.intent == "start-project") CardFocus.request(session, "start:${row.itemId}")
                        open(OrbitRoute(Destination.SESSION, session))
                    }
                }
                catch (cancel: CancellationException) { throw cancel }
                catch (failure: Exception) {
                    notice = l10n.t(Projects.projectNativeCoordinatorOpenFailed, mapOf("reason" to failureReason(failure, l10n)))
                }
            }
        }
    }
    val openCount = projects.orEmpty().count(ProjectAttention::open)
    val briefById = brief?.first.orEmpty().associateBy { it.id }
    val matching = projects.orEmpty().filter { ProjectAttention.matches(it, query) }.filter { row ->
        val filter = restFilter ?: return@filter true
        briefById[row.text("id")]?.let { ProjectsBriefData.matches(it, filter, now) } == true
    }
    Column(Modifier.fillMaxSize()) {
        WorkScopeBar(workScope, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), mine = mine?.count(ProjectAttention::open), team = team?.count(ProjectAttention::open)) { workScope = it }
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
            SegmentedButton(showsBrief, { showsBrief = true }, SegmentedButtonDefaults.itemShape(0, 2), Modifier.testTag("projects-tab-brief")) {
                Text(l10n.t(Projects.briefTab)) }
            SegmentedButton(!showsBrief, { showsBrief = false }, SegmentedButtonDefaults.itemShape(1, 2), Modifier.testTag("projects-tab-all")) {
                val allLabel = l10n.t(Projects.briefAllProjectsTab)
                Text(if (projects == null) allLabel else "$allLabel $openCount") }
        }
        notice?.let { Text(it, Modifier.fillMaxWidth().clickable { notice = null }.padding(horizontal = 16.dp, vertical = 4.dp).testTag("projects-notice"),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        val read = brief
        if (showsBrief && read != null) {
            val clock = remember(read.second) { java.time.format.DateTimeFormatter.ofPattern("HH:mm").withZone(java.time.ZoneId.systemDefault()).format(read.second) }
            ProjectsBriefPage(ProjectsBrief.Input(read.first, briefNow.toString(), read.second.toString(), briefFailed, clock),
                open = ::openTarget, rest = { filter -> restFilter = filter; query = ""; showsBrief = false },
                retry = { scope.launch { if (!loading) load() } }, retrying = loading, modifier = Modifier.weight(1f))
        } else {
        if (!showsBrief) OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("project-search"),
            label = { Text(l10n.t(Projects.projectSearchLabel)) }, singleLine = true)
        restFilter?.takeIf { !showsBrief }?.let { filter ->
            InputChip(selected = true, onClick = { restFilter = null }, modifier = Modifier.padding(horizontal = 16.dp).testTag("projects-rest-filter"),
                label = { Text(l10n.t(if (filter == ProjectsBriefData.RestFilter.MOVED_TODAY) Projects.briefRestMovedChip else Projects.briefRestQuietChip)) },
                trailingIcon = { Text("✕") })
        }
        CompositionLocalProvider(LocalWorkScope provides workScope) {
        Box(Modifier.weight(1f)) {
            if (!showsBrief) LazyColumn(Modifier.fillMaxSize().testTag("projects-list"), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
                ProjectAttention.lanes(matching, now).filter { it.second.isNotEmpty() }.forEach { (lane, rows) ->
                    item(key = "lane:${lane.name}") {
                        Row(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(lane.title(l10n), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text("${rows.size}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.weight(1f))
                            if (lane.defaultCollapsed && query.isEmpty()) TextButton(onClick = { showsCompleted = !showsCompleted }) {
                                Text(l10n.t(if (showsCompleted) Projects.projectNativeLaneHide else Projects.projectNativeLaneShow)) }
                        }
                    }
                    if (!lane.defaultCollapsed || showsCompleted || query.isNotEmpty()) items(rows, key = { "project:${it.text("id")}" }) { project ->
                        ProjectRow(project, now) { project.text("id")?.let { open(OrbitRoute(Destination.PROJECT, it)) } }
                    }
                }
            }
            when {
                // The Brief's first read is still out, or failed before it had anything to show.
                showsBrief && !failed && !briefFailed -> CircularProgressIndicator(Modifier.align(Alignment.Center))
                projects == null && !failed -> CircularProgressIndicator(Modifier.align(Alignment.Center))
                (projects == null && failed) || showsBrief -> Column(Modifier.align(Alignment.Center).padding(24.dp).testTag("projects-failed"), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(l10n.t(Projects.projectNativeListLoadFailed), style = MaterialTheme.typography.titleMedium)
                    Text(l10n.t(Projects.projectNativeListLoadFailedDetail), style = MaterialTheme.typography.bodySmall)
                    Button(onClick = { scope.launch { load() } }, enabled = !loading) { Text(l10n.t(Common.retry)) }
                }
                projects?.isEmpty() == true -> Column(Modifier.align(Alignment.Center).padding(24.dp).testTag("projects-empty"), horizontalAlignment = Alignment.CenterHorizontally) {
                    val shared = accounts.nothingShared("project", workScope)
                    Text(shared ?: l10n.t(Projects.projectNativeNoProjects), style = MaterialTheme.typography.titleMedium)
                    if (shared == null) Text(l10n.t(Projects.projectNativeNoProjectsDetail), style = MaterialTheme.typography.bodySmall)
                }
                query.isNotEmpty() && matching.isEmpty() -> Text(l10n.t(Projects.projectNativeNoResults, mapOf("query" to query.trim())), Modifier.align(Alignment.Center))
            }
        }
        }
        }
    }
}

/** One project: title and quiet age, the chip that says why it is where it is, the meter and counts, its line. */
@Composable
private fun ProjectRow(project: JsonObject, now: Instant, open: () -> Unit) {
    val b = project.obj("buckets") ?: JsonObject(emptyMap())
    fun n(key: String) = b.number(key) ?: 0
    val failed = ProjectAttention.failedTaskCount(project)
    val l10n = LocalOrbitL10n.current
    val standing = WorkStanding.of(project)
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open).padding(vertical = 8.dp).testTag("project:${project.text("id")}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(project.text("title").orEmpty(), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                color = if (ProjectAttention.open(project)) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
            ProjectTime.elapsed(project.text("lastActivityAt"), now, l10n)?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        TeamRowLine(standing)
        ProjectAttention.chip(project, now, l10n)?.let { Chip(it.text, if (it.warning) TagTone.WARNING else TagTone.BRAND, Modifier.testTag("project-chip")) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Meter(listOf(n("running") to glyphColor(Glyph.DISC), n("ready") to glyphColor(Glyph.TRIANGLE), (n("blocked") + n("awaitingVerification")) to glyphColor(Glyph.SQUARE),
                failed to glyphColor(Glyph.CROSS), n("done") to glyphColor(Glyph.CHECK), n("cancelled") to glyphColor(Glyph.SLASH)), Modifier.widthIn(max = 110.dp))
            listOf(Glyph.DISC to n("running"), Glyph.TRIANGLE to n("ready"), Glyph.SQUARE to n("blocked") + n("awaitingVerification"), Glyph.CROSS to failed, Glyph.CHECK to n("done"))
                .filter { it.second > 0 }.forEach { (glyph, value) ->
                    Text("${glyphText(glyph)} $value", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            Spacer(Modifier.weight(1f))
            ProjectAttention.integrationChip(project)?.let { Text("${if (it.branch) "⎇" else "↓"} ${it.text}", style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
    }
    TeamRowMark(standing)
    }
    HorizontalDivider()
}

// MARK: one project

/** Everything one project's page read. A read that fails keeps the last answer; the document decides gone. */
internal class ProjectPageState {
    var document by mutableStateOf<JsonObject?>(null)
    var missing by mutableStateOf(false)
    var loadFailed by mutableStateOf(false)
    var panorama by mutableStateOf<JsonObject?>(null)
    var integration by mutableStateOf<JsonObject?>(null)
    var integrationReadFailed by mutableStateOf(false)
    var landingPolicy by mutableStateOf<ProjectLandingPolicy?>(null)
    var activeCandidate by mutableStateOf<ProjectLandingCandidate?>(null)
    var openItems by mutableStateOf<JsonObject?>(null)
    /** A failed first read must not leave the Open items sheet spinning or claim there are none. */
    var openItemsUnread by mutableStateOf(false)
    /** True whenever the most recent open-items read failed — even with an earlier read in hand. */
    var openItemsReadFailed by mutableStateOf(false)
    var coordinator by mutableStateOf<JsonObject?>(null)
    var graph by mutableStateOf<JsonObject?>(null)
    var queue by mutableStateOf<JsonObject?>(null)
    var queueUnread by mutableStateOf(false)
    var tasks by mutableStateOf<List<JsonObject>>(emptyList())
    var cursor by mutableStateOf<String?>(null)
    var loadingMore by mutableStateOf(false)
    var share by mutableStateOf<JsonObject?>(null)
    /** What has been asked about work crossing into or out of this project (`ProjectCrossings`); unread only while no read has answered. */
    var crossings by mutableStateOf<List<JsonObject>?>(null)
    var crossingsUnread by mutableStateOf(false)
    /** The crossing an answer is on its way for: its row says so and takes no second press, and no other row takes one either. */
    var answeringCrossing by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
    /** At most as the stepper has it while the write it will make waits for the presses to stop. */
    var pendingConcurrency by mutableStateOf<Int?>(null)
    var starting by mutableStateOf<Set<String>>(emptySet())
    var notice by mutableStateOf<String?>(null)
    var copied by mutableStateOf<String?>(null)
    var refreshing = false
    /** Whether the page is still shown: a write that outlives it finishes, but reads and opens nothing. */
    var attached = true
}

private sealed interface ProjectDialog {
    data class Status(val status: String) : ProjectDialog
    data object Delete : ProjectDialog
    data object Replace : ProjectDialog
    /** Change workspace…: the list, then the question for the workspace picked. */
    data object Change : ProjectDialog
    data class ChangeConfirm(val workspaceId: String, val name: String) : ProjectDialog
    data class Resolve(val blocker: JsonObject) : ProjectDialog
    data class ResumeList(val item: JsonObject) : ProjectDialog
    data object Start : ProjectDialog
    data object Share : ProjectDialog
    data object Done : ProjectDialog
    /** Open items; [anchor] is the item a Brief row's press named, which the sheet opens at. */
    data class OpenItems(val anchor: String? = null) : ProjectDialog
}

@Composable
private fun ProjectDetail(app: OrbitApplication, handle: SessionHandle, id: String, open: (OrbitRoute) -> Unit, back: () -> Unit, anchor: String? = null) {
    val api = remember(handle) { ProjectApi(app.session, handle) { app.canWrite(handle) } }
    val state = remember(handle, id) { ProjectPageState() }
    DisposableEffect(state) { state.attached = true; onDispose { state.attached = false } }
    val scope = rememberCoroutineScope()
    val live by app.realtime.state.collectAsState()
    val auth by app.session.state.collectAsState()
    val connected = writable(live, handle, (auth as? AuthState.SignedIn)?.handle)
    val clipboard = LocalClipboardManager.current
    val l10n = LocalOrbitL10n.current
    /** A refusal said as "<what failed>: <reason>." — one catalog sentence with the server's reason in it. */
    fun failed(key: String): (String) -> String = { reason -> l10n.t(key, mapOf("reason" to reason)) }
    /** …and as "<what was not done> — <reason>.", for the sentences that say what did not happen. */
    fun notDone(what: String): (String) -> String = { reason -> l10n.t(Projects.projectNativeNotDone, mapOf("what" to what, "reason" to reason)) }
    val resources = LocalReaderResources.current ?: remember(handle) { ReaderResources(app.session, handle, imageCache = app.imageCache(handle)) }
    val link = rememberReaderLinkHandler(resources, open)
    var dialog by remember { mutableStateOf<ProjectDialog?>(null) }
    // The crossing whose second press is showing, and the answer it would give (true: approve) — one at a time — and the door's
    // refusal of that answer, on the row it was given on.
    var crossingAsk by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var crossingRefusal by remember { mutableStateOf<Pair<String, ProjectCrossings.Refusal>?>(null) }
    var menu by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(Instant.now()) }
    val listState = rememberLazyListState()
    val openTask: (String) -> Unit = { open(OrbitRoute(Destination.TASK, it)) }

    /** Every section at once, each keeping its last answer when its read fails (`ProjectDetailModel.load`). */
    suspend fun load(refreshGraph: Boolean = true, settled: Boolean = false) {
        // A write's own read waits for one already out rather than being dropped behind it.
        if (settled) while (state.refreshing || state.loadingMore) delay(50)
        if (state.refreshing || state.loadingMore) return
        state.refreshing = true
        try {
            coroutineScope {
                val document = async { runCatching { api.document(id) } }
                val panorama = async { runCatching { api.panorama(id) }.getOrNull() }
                val integration = async { runCatching { api.integration(id) }.getOrNull() }
                val landingPolicy = async { runCatching { api.landingPolicy(id) }.getOrNull() }
                val activeLandings = async { runCatching { api.landings(id, state = "active") }.getOrNull() }
                val openItems = async { runCatching { api.openItems(id) }.getOrNull() }
                val coordinator = async { runCatching { api.coordinator(id) }.getOrNull() }
                val graph = async { if (refreshGraph) runCatching { api.graph(id) }.getOrNull() else null }
                val queue = async { runCatching { api.ready(id) } }
                val tasks = async { runCatching { api.taskWindow(id, maxOf(100, state.tasks.size)) }.getOrNull() }
                val share = async { runCatching { api.share(id) }.getOrNull() }
                val crossings = async { runCatching { api.crossings(id) }.getOrNull() }
                document.await().onSuccess { state.document = it; state.missing = false; state.loadFailed = false }.onFailure { failure ->
                    if (failure is CancellationException) throw failure
                    if (failure is ApiError && failure.status in setOf(403, 404)) { state.missing = true; state.document = null } else state.loadFailed = true
                }
                panorama.await()?.let { state.panorama = it }
                integration.await().let { view ->
                    state.integrationReadFailed = view == null
                    if (view != null) state.integration = view
                }
                landingPolicy.await()?.let { state.landingPolicy = it }
                activeLandings.await()?.let { res ->
                    state.activeCandidate = res.activeCandidate
                    if (state.landingPolicy == null && res.landingPolicy != null) state.landingPolicy = res.landingPolicy
                }
                openItems.await().let {
                    if (it != null) { state.openItems = it; state.openItemsUnread = false; state.openItemsReadFailed = false }
                    else { state.openItemsReadFailed = true; state.openItemsUnread = state.openItems == null }
                }
                coordinator.await()?.let { state.coordinator = it }
                graph.await()?.let { state.graph = it }
                queue.await().onSuccess { state.queue = it; state.queueUnread = false }.onFailure { if (it is CancellationException) throw it; state.queueUnread = true }
                tasks.await()?.let { (items, cursor) -> state.tasks = items; state.cursor = cursor }
                share.await()?.let { state.share = it }
                crossings.await().let { if (it != null) { state.crossings = it; state.crossingsUnread = false } else state.crossingsUnread = state.crossings == null }
            }
        } finally { state.refreshing = false }
    }
    // The page follows the account stream as the index does (R6). The landing it draws publishes no event (§2.9 LS6): while the line has
    // a job in flight the page is read every 15 s as before, without its graph, and an event's read takes the graph again.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, id,
        inFlightMs = { if (ProjectPage.landingInFlight(state.integration)) DETAIL_IN_FLIGHT_MS else null }) {
        load(refreshGraph = state.graph == null || !ProjectPage.landingInFlight(state.integration))
    }
    // Poll GET /projects/:id/landings?state=active at 4s only while an active candidate or integration job is in flight.
    // It reads once at first: asked before any read, the cadence finds no candidate and waits out the minute's safety read.
    PagePoll(app, handle, PagePolls.PROJECT_EVENTS, id,
        inFlightMs = { if (ProjectMergeTakeover.shouldFastPoll(state.integration, state.activeCandidate)) 4_000L else null }) {
        try {
            val res = api.landings(id, state = "active")
            state.activeCandidate = res.activeCandidate
            res.landingPolicy?.let { state.landingPolicy = it }
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { }
    }
    LaunchedEffect(Unit) { while (true) { delay(1_000); now = Instant.now() } }
    LaunchedEffect(state.copied) { if (state.copied != null) { delay(2500); state.copied = null } }

    /** One write: busy while it is out and until the page has read it back; a refusal comes back as the sentence to show
     * (`write`/`runWrite`). The read is inside busy, where iOS's `defer` puts it: a press before it lands would go out over what
     * the page read before the write — At most under the revision the write has just moved on, refused as stale
     * (A15 F-22). The write belongs to the app, not to the page (iOS's model-owned Task): whoever waits on it may go away — the
     * page, a sheet — and it still finishes. */
    suspend fun attempt(refusal: (String) -> String, body: suspend () -> Unit): String? {
        if (state.busy) return null
        state.busy = true
        return app.processScope.async {
            try { body(); null }
            catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) { refusal(failureReason(failure, l10n)) }
            finally {
                try {
                    app.realtime.refreshDirectory()
                    if (state.attached) load(settled = true)
                } finally { state.busy = false }
            }
        }.await()
    }
    /** A refusal written by another page's words, as the prefix they end in (" — "). */
    suspend fun attempt(refusal: String, body: suspend () -> Unit): String? = attempt({ "$refusal$it." }, body)
    fun write(refusal: (String) -> String, body: suspend () -> Unit) { app.processScope.launch { attempt(refusal, body)?.let { state.notice = it } } }
    fun write(refusal: String, body: suspend () -> Unit) { app.processScope.launch { attempt(refusal, body)?.let { state.notice = it } } }
    var concurrencyWrite by remember { mutableStateOf<Job?>(null) }
    /** One press of At most: the number moves now, and one write goes once the presses stop (`stepConcurrency`),
     * even if the page is left before they have. */
    fun stepConcurrency(count: Int) {
        state.pendingConcurrency = count
        concurrencyWrite?.cancel()
        concurrencyWrite = app.processScope.launch {
            delay(700)
            // Another press's write, until the page has read it back, holds the revision this one goes under: it waits for that
            // read rather than being dropped behind the write.
            while (state.busy) delay(50)
            val doc = state.document
            if (doc != null && count != doc.number("maxConcurrentTasks")) {
                val body = RunSettings.authorization(doc, maxConcurrentTasks = count)
                (if (body == null) l10n.t(Projects.projectNativeNotSavedReload, mapOf("what" to l10n.t(Projects.startRunNotSaved)))
                    else attempt(notDone(l10n.t(Projects.startRunNotSaved))) { api.authorize(id, body) })
                    ?.let { state.notice = it }
            }
            if (state.pendingConcurrency == count) state.pendingConcurrency = null
        }
    }
    fun revision(doc: JsonObject) = "${doc.text("configRevision")}:${doc.text("updatedAt")}"
    /** Open (or find) the coordinator conversation — onto the card of the owner's item when there is one
     * (iOS `openCoordinator(focus:)`), by the address that card is drawn under. */
    fun openCoordinator(focus: String? = null) {
        if (state.busy) return
        scope.launch {
            try {
                api.openCoordinator(id).text("sessionId")?.let { session ->
                    focus?.let { CardFocus.request(session, it) }
                    open(OrbitRoute(Destination.SESSION, session))
                }
            }
            catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) { state.notice = failed(Projects.projectNativeCoordinatorOpenFailed)(failureReason(failure, l10n)) }
        }
    }
    /** A write at one of the criteria's doors: thrown back to the sheet or row that pressed it, and the page read again either way. */
    suspend fun <T> criteriaWrite(body: suspend () -> T): T = try { body() } finally {
        app.realtime.refreshDirectory()
        if (state.attached) load(settled = true)
    }
    val criteriaActions = remember(handle, id) { CriteriaActions(id, openTask,
        openProject = { open(OrbitRoute(Destination.PROJECT, it)) }, openSession = { open(OrbitRoute(Destination.SESSION, it)) },
        projects = { api.index() },
        move = { key, body -> criteriaWrite { api.moveCriterion(id, key, body) } },
        confirm = { criterion, body -> criteriaWrite { api.confirmCriterion(id, criterion, body) } },
        upload = { name, mime, bytes -> api.uploadImage(name, mime, bytes) }, image = { api.attachmentBytes(it) },
        withdraw = { criterion -> criteriaWrite { api.withdrawConfirmation(id, criterion) } },
        check = { criterion -> criteriaWrite { api.startCheck(id, criterion) } },
        setMode = { body -> criteriaWrite { api.setCriteria(id, body)?.obj("acceptanceCriteriaHold")?.text("notice") } }) }
    fun replaceCoordinator(workspaceId: String? = null) = write(failed(Projects.projectNativeCoordinatorReplaceFailed)) {
        api.replaceCoordinator(id, "replace:${state.coordinator?.obj("coordination")?.text("sessionId")}", workspaceId)?.text("sessionId")
            ?.let { if (state.attached) open(OrbitRoute(Destination.SESSION, it)) }
    }

    // A Brief row's press arrives with the card it is about (contract §13.5): a blocker is scrolled to on the page, a request to record
    // the project done opens its sheet, and every other owner item opens the Open items sheet at its row, where its doors are.
    var anchored by rememberSaveable(id, anchor) { mutableStateOf(false) }
    LaunchedEffect(anchor, state.document != null) {
        val page = state.document ?: return@LaunchedEffect
        if (anchor == null || anchored) return@LaunchedEffect
        anchored = true
        when {
            anchor.startsWith("blocker-") -> { delay(300); listState.scrollToKey("blocker:${anchor.removePrefix("blocker-")}") }
            anchor == "done-request" -> dialog = if (ProjectDone.hasDoneDoor(page)) ProjectDialog.Done else ProjectDialog.OpenItems()
            else -> dialog = ProjectDialog.OpenItems(anchor)
        }
    }

    val doc = state.document
    if (doc == null) {
        Box(Modifier.fillMaxSize().testTag("project-detail"), contentAlignment = Alignment.Center) {
            when {
                state.missing -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(l10n.t(Projects.projectNativeGone), style = MaterialTheme.typography.titleMedium)
                    Text(l10n.t(Projects.projectNativeGoneDetail), style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = back) { Text(l10n.t(Common.back)) }
                }
                state.loadFailed -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(l10n.t(Projects.projectNativeLoadFailed), style = MaterialTheme.typography.titleMedium)
                    Button(onClick = { scope.launch { load() } }) { Text(l10n.t(Common.retry)) }
                }
                else -> CircularProgressIndicator()
            }
        }
        return
    }
    val enabled = connected && !state.busy
    val status = ProjectDoc.status(doc)
    val started = ProjectDoc.started(doc)
    val paused = doc.text("pausedAt") != null
    val webUrl = "${handle.account.server.trimEnd('/')}/projects/${doc.text("id") ?: id}"
    // An open item's press, from the Open items sheet — which goes down first (iOS `perform`).
    val perform: (String, JsonObject) -> Unit = { action, row ->
        dialog = null
        val owners = row.text("assignee") != "COORDINATOR"
        val card = when {
            !owners -> null
            row.text("kind") == "PROMOTION_APPROVAL" -> ProjectOpenItemLandings.landingCandidateId(row)?.let(CardFocus::landing)
                ?: "promotion:${row.text("promotionId").orEmpty()}"
            else -> row.text("itemId")?.let { "item:$it" }
        }
        when (action) {
            "RESUME" -> row.text("fuseEpisodeId")?.let { episode -> write(failed(Projects.projectNativeFuseResumeFailed)) { api.resumeFuse(id, episode) } }
            "OPEN_TASK_SESSION" -> row.text("sessionId")?.let { open(OrbitRoute(Destination.SESSION, it)) } ?: row.text("taskId")?.let(openTask)
            "OPEN_COORDINATOR" -> row.obj("delivery")?.text("sessionId")?.let { session ->
                card?.let { CardFocus.request(session, it) }; open(OrbitRoute(Destination.SESSION, session))
            } ?: openCoordinator(card)
            // J-T10's owner end of a timed-out attempt, through the same door the landing page's menu presses: it ends, and nothing
            // is queued again. The page reads everything again when it answers (iOS `abandonIntegration`).
            "ABANDON" -> row.text("integrationJobId")?.takeIf { it.isNotEmpty() }?.let { jobId ->
                write(notDone(ExceptionCardWords(l10n).notAbandoned)) { api.abandonJob(id, jobId) }
            }
            else -> openCoordinator(card)
        }
    }
    // Accept on a landed item (iOS `acceptOpenItem`): Open items stays up, and the read after the write drops the item. A refusal is said
    // over the sheet, in the conversation card's headline and the server's words. A second tap that runs after that read finds the item
    // gone and sends nothing.
    val accept: (JsonObject) -> Unit = { row ->
        row.text("itemId")?.let { item -> write(notDone(ExceptionCardWords(l10n).notAccepted)) {
            if (state.openItems?.let(ProjectPage::needsYouRows)?.any { it.text("itemId") == item } == true) api.acceptOpenItem(id, item)
        } }
    }
    // Agents' requests to reopen this project (docs/project-reopen-request-design.md §6.2), above the header while it is settled.
    val ownerRequests = remember(handle) { OwnerRequestStore.of(app.session, handle, app.processScope) }
    val asked by ownerRequests.state.collectAsState()
    LaunchedEffect(ownerRequests, id) { ownerRequests.load(OwnerRequestStore.OPEN) }
    val reopenAsks = if (status == "OPEN") emptyList() else ProjectReopenFacts.pending(asked.open, id)
    val policyChangeAsks = asked.open.filter {
        it.kind == OwnerRequests.LANDING_POLICY_CHANGE && it.pending &&
            it.projectId?.let { pid -> ObjectId.same(pid, id) } == true
    }
    // A row that arrives above the header would leave the page scrolled past it (the list keeps the header where it was): a reader at
    // the top is taken back to the top, where the row is.
    LaunchedEffect(reopenAsks.size) {
        if (reopenAsks.isNotEmpty() && listState.firstVisibleItemIndex == reopenAsks.size && listState.firstVisibleItemScrollOffset == 0) listState.scrollToItem(0)
    }
    val activeMergeSlot = ProjectMergeTakeover.resolve(
        candidates = listOfNotNull(state.activeCandidate),
        landingPolicy = state.landingPolicy,
        promotion = null,
        integration = state.integration,
    )
    val landing: (@Composable () -> Unit)? = (activeMergeSlot as? ProjectMergeSlot.ActiveCandidate)?.let { slot -> {
        Box(Modifier.testTag("project-merge-candidate")) {
            InlineLandingCandidateCard(
                candidate = slot.candidate,
                onOpenSession = { sessionId -> open(OrbitRoute(Destination.SESSION, sessionId)) },
                onApprove = { cand ->
                    try {
                        val updated = api.approveLandingCandidate(id, cand.id, cand.candidateTreeSha.orEmpty(), cand.policyRevision)
                        state.activeCandidate = updated?.takeUnless { it.isTerminal }
                        scope.launch { load(refreshGraph = false) }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
                },
                onDecline = { cand, kind, reason ->
                    try {
                        val updated = api.declineLandingCandidate(id, cand.id, reason, kind)
                        state.activeCandidate = updated?.takeUnless { it.isTerminal }
                        scope.launch { load(refreshGraph = false) }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
                },
                onClearInjection = { cand ->
                    try {
                        val updated = api.clearInjectionLandingCandidate(id, cand.id)
                        state.activeCandidate = updated?.takeUnless { it.isTerminal }
                        scope.launch { load(refreshGraph = false) }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
                },
                onCancel = { cand ->
                    try {
                        val updated = api.cancelLandingCandidate(id, cand.id)
                        state.activeCandidate = updated?.takeUnless { it.isTerminal }
                        scope.launch { load(refreshGraph = false) }
                        null
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (err: Exception) { failureReason(err, l10n) }
                },
                now = now,
                hasCoordinator = doc.text("coordinatorSessionId") != null,
                loadEvidence = api::evidencePicture,
                readLog = api::landingLog,
                compact = true,
                callLabel = false,
                review = landingReviewContext(api, id, doc, state.openItems, l10n) { load(refreshGraph = false) },
            )
        }
    } }
    val itemKeys = remember { mutableListOf<String>() }
    fun scrollToKey(key: String) {
        val index = itemKeys.indexOf(key)
        if (index >= 0) scope.launch { listState.animateScrollToItem(index) }
    }
    LazyColumn(Modifier.fillMaxSize().testTag("project-detail"), state = listState, contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 32.dp)) {
        itemKeys.clear()
        val tracked = TrackedListScope(this, itemKeys)
        tracked.addAll(reopenAsks, { "reopen:${it.id}" }) { ask ->
            Box(Modifier.padding(top = 8.dp)) { AnsweredBy(ask.decider, projectWork(doc)) { ProjectReopenCard(ask, ownerRequests, onProjectPage = true, reopened = { scope.launch { load() } }) } }
        }
        tracked.addAll(policyChangeAsks, { "landing-policy-change:${it.id}" }) { ask ->
            Box(Modifier.padding(top = 8.dp)) { AnsweredBy(ask.decider, projectWork(doc)) { LandingPolicyChangeCard(ask, ownerRequests, onApplied = { scope.launch { load() } }) } }
        }
        val statusActions = ProjectPage.menuStatusActions(status, started)
        ProjectPageListLogic.rows.forEach { block -> when (block) {
            ProjectPageRow.HEADER -> tracked.add("header") { Header(state, doc, connected,
                openItems = { OpenItemsEntry(ProjectPage.openItemsSummary(doc, state.openItems), state.openItemsUnread) { dialog = ProjectDialog.OpenItems() } },
                menu = {
                Box {
                    TextButton(onClick = { menu = true }, enabled = !state.busy, modifier = Modifier.testTag("project-menu").semantics { contentDescription = l10n.t(Projects.projectMoreActions) }) {
                        Text("⋯", style = MaterialTheme.typography.titleLarge) }
                    OrbitDropdownMenu(menu, { menu = false }) {
                        DropdownMenuItem(text = { Text(SharePanelCopy.copyLink(l10n)) }, onClick = { menu = false; clipboard.setText(AnnotatedString(webUrl)); state.copied = SharePanelCopy.linkCopied(l10n) })
                        DropdownMenuItem(text = { Column { Text(SharePanelCopy.share(l10n)); SharePanel.menuStatus(state.share, l10n)?.let { Text(it, style = MaterialTheme.typography.bodySmall) } } },
                            onClick = { menu = false; dialog = ProjectDialog.Share })
                        DropdownMenuItem(text = { Text(SharePanelCopy.copyAsMarkdown(l10n)) }, onClick = {
                            menu = false; clipboard.setText(AnnotatedString(ProjectMarkdown.project(doc, webUrl, state.panorama?.obj("buckets"), state.tasks, l10n)))
                            state.copied = SharePanelCopy.markdownCopied(l10n)
                        })
                        OrbitMenuDivider()
                        statusActions.forEach { action ->
                            when (action) {
                                ProjectPage.MenuAction.START -> DropdownMenuItem(text = { Text(action.label(l10n)) }, enabled = enabled, onClick = { menu = false; dialog = ProjectDialog.Start })
                                ProjectPage.MenuAction.DONE -> DropdownMenuItem(text = { Text(action.label(l10n)) }, enabled = enabled, onClick = {
                                    menu = false; dialog = if (ProjectDone.hasDoneDoor(doc)) ProjectDialog.Done else ProjectDialog.Status("DONE")
                                })
                                ProjectPage.MenuAction.CANCELLED -> DropdownMenuItem(text = { Text(action.label(l10n)) }, enabled = enabled, onClick = { menu = false; dialog = ProjectDialog.Status("CANCELLED") })
                                ProjectPage.MenuAction.REOPEN -> DropdownMenuItem(text = { Text(action.label(l10n)) }, enabled = enabled, onClick = { menu = false; dialog = ProjectDialog.Status("OPEN") })
                                ProjectPage.MenuAction.DELETE -> Unit
                            }
                        }
                        if (ProjectPage.menuOffersDelete(ProjectDoc.taskCount(doc))) {
                            OrbitMenuDivider()
                            DropdownMenuItem(text = { Text(ProjectPage.MenuAction.DELETE.label(l10n), color = MaterialTheme.colorScheme.error) }, enabled = enabled,
                                onClick = { menu = false; dialog = ProjectDialog.Delete })
                        }
                    }
                }
            }) }
            ProjectPageRow.GOAL -> tracked.add("goal") { GoalCard(doc.text("goal"), link) }
            ProjectPageRow.OVERVIEW -> tracked.overviewSection(state, doc, openTask, l10n)
            ProjectPageRow.COORDINATOR -> tracked.coordinatorSection(state, now, enabled, openCoordinator = { openCoordinator() }, replace = { finished ->
                // The New Session draft in the coordinator's workspace (board coordinator-replace-model ⑦): what the next one runs on and its
                // first instruction are picked there, and its Send replaces it. A project bound to no workspace keeps the replace here.
                val workspace = state.coordinator?.obj("coordination")?.text("workspaceId")
                if (workspace != null) open(OrbitRoute(Destination.DRAFT, workspaceId = workspace, coordinatorFor = id))
                else if (finished) replaceCoordinator() else dialog = ProjectDialog.Replace
            }, change = { dialog = ProjectDialog.Change }, l10n = l10n)
            ProjectPageRow.OPEN_ITEMS -> tracked.openItemsPageSection(state, doc, now, enabled,
                reviewStart = { row -> openCoordinator(row.text("itemId")?.let { "start:$it" }) },
                reviewDone = { dialog = ProjectDialog.Done },
                perform = perform, accept = accept, openTask = openTask, openSession = { open(OrbitRoute(Destination.SESSION, it)) },
                retry = { scope.launch { load(refreshGraph = false) } }, l10n = l10n)
            ProjectPageRow.PROMOTION -> if (landing != null) tracked.add("promotion") { Box(Modifier.padding(top = 10.dp)) { landing() } }
            ProjectPageRow.BLOCKERS -> tracked.blockersSection(doc, now, enabled, l10n, titleFor = { tid -> state.tasks.firstOrNull { ObjectId.same(it.text("id"), tid) }?.text("title") }) {
                dialog = ProjectDialog.Resolve(it)
            }
            ProjectPageRow.CROSSINGS -> tracked.crossingsSection(state, connected, crossingAsk, crossingRefusal,
                ask = { row, approve -> crossingRefusal = null; crossingAsk = row.text("id")?.let { it to approve } },
                cancel = { crossingAsk = null; crossingRefusal = null }) { row, approve ->
                val rowId = row.text("id")
                if (rowId != null && state.answeringCrossing == null) {
                    state.answeringCrossing = rowId
                    app.processScope.launch {
                        try {
                            val refusal = try { api.decideCrossing(id, row, approve); null }
                                catch (cancel: CancellationException) { throw cancel }
                                catch (failure: Exception) { ProjectCrossings.refusal(failure) }
                            if (refusal != null) crossingRefusal = rowId to refusal
                            else try {
                                app.realtime.refreshDirectory()
                                if (state.attached) load(settled = true)
                            } finally { crossingAsk = null; crossingRefusal = null }
                        } finally { state.answeringCrossing = null }
                    }
                }
            }
            ProjectPageRow.GRAPH -> state.graph?.let { graph ->
                tracked.add("graph") {
                    SectionHead(l10n.t(Projects.projectTaskGraph), l10n.t(Projects.depGraphDirection))
                    val linked = remember(graph) { ProjectGraphLayout.linked(DependencyGraph.of(graph)) }
                    if (linked.marks.isNotEmpty()) ProjectGraph(linked, openTask)
                    else Text(l10n.t(Projects.projectGraphEmpty), Modifier.fillMaxWidth().padding(vertical = 24.dp).testTag("project-graph-empty"), textAlign = TextAlign.Center,
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            ProjectPageRow.CRITERIA -> tracked.criteriaSectionTracked(doc, openTask, criteriaActions.takeIf { enabled }, now)
            ProjectPageRow.RUN_QUEUE -> tracked.queueSection(state, enabled, open, l10n, run = { item ->
                val taskId = item.text("taskId") ?: return@queueSection
                val trigger = UUID.randomUUID().toString()
                state.starting = state.starting + taskId
                write(failed(Projects.projectNativeTaskStartFailed)) {
                    try { api.run(taskId, trigger, "${taskId}:${item.text("status")}:${item.text("runState")}") } finally { state.starting = state.starting - taskId }
                }
            }, resume = { dialog = ProjectDialog.ResumeList(it) })
            ProjectPageRow.DETAILS -> tracked.add("details") { DetailsNav(started) { target ->
                scrollToKey(when (target) {
                    ProjectPage.DetailsLink.TASKS -> "tasks-head"
                    ProjectPage.DetailsLink.HOW_IT_RUNS -> "runs"
                    ProjectPage.DetailsLink.INSTRUCTIONS -> "instructions"
                })
            } }
            ProjectPageRow.INTEGRATION_LINE -> tracked.integrationLineSection(state, doc, now, l10n)
            ProjectPageRow.RUN_SETTINGS -> if (RunSettings.shown(started)) tracked.add("runs") {
                RunSettingsSection(state, doc, now, enabled,
                    integration = { body -> if (body != null && body.isNotEmpty()) write(notDone(l10n.t(Projects.startRunNotSaved))) { api.updateIntegration(id, body, revision(doc) + body) } },
                    stepConcurrency = { stepConcurrency(it) },
                    pause = { next -> write(notDone(l10n.t(if (next) Projects.startRunNotPaused else Projects.startRunNotResumed))) { api.pause(id, next, revision(doc)) } },
                    mergeLive = {
                        if (ProjectMergeTakeover.skipLegacyMergePolling(state.landingPolicy)) state.activeCandidate != null
                        else try { RunSettings.mergeLive(api.currentPromotion(id)) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { true }
                    },
                    updateLandingPolicy = { body ->
                        attempt("${LandingPolicyCopy.notSaved} — ") {
                            state.landingPolicy = api.updateLandingPolicy(id, body, revision(doc) + body.toJson())
                        }
                    })
            }
            ProjectPageRow.INSTRUCTIONS -> tracked.add("instructions") {
                SectionHead(l10n.t(Projects.projectInstructions))
                doc.text("instructions")?.trim()?.takeIf { it.isNotEmpty() }?.let { Folded(it, 180, link) }
                    ?: Text(l10n.t(Projects.projectNoInstructions), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            ProjectPageRow.TASKS -> tracked.tasksSection(state, doc, openTask, open, l10n, openSession = { open(OrbitRoute(Destination.SESSION, it)) }, loadMore = {
                val cursor = state.cursor ?: return@tasksSection
                if (state.loadingMore || state.refreshing) return@tasksSection
                state.loadingMore = true
                scope.launch {
                    try {
                        val page = api.tasks(id, cursor)
                        val known = state.tasks.mapNotNull { it.text("id") }.toSet()
                        state.tasks = state.tasks + page.objects("items").filter { it.text("id") !in known }
                        state.cursor = page.text("nextCursor")
                    } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { } finally { state.loadingMore = false }
                }
            })
        } }
    }

    state.notice?.let { message -> AlertDialog(onDismissRequest = { state.notice = null }, title = { Text(l10n.t(Projects.projectNativeNoticeTitle)) }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { state.notice = null }, modifier = Modifier.testTag("project-notice-ok")) { Text(l10n.t(Common.ok)) } }, modifier = Modifier.testTag("project-notice")) }
    CriteriaDialogs(criteriaActions)
    when (val current = dialog) {
        null -> Unit
        is ProjectDialog.Status -> AlertDialog(onDismissRequest = { dialog = null }, title = { Text(ProjectPage.confirmTitle(current.status, doc.text("title") ?: l10n.t(Projects.projectNativeThisProject), l10n)) },
            text = { Text(ProjectPage.confirmMessage(current.status, doc, state.panorama?.obj("buckets"), l10n)) },
            confirmButton = { TextButton(onClick = { dialog = null; write(failed(Projects.projectNativeStatusChangeFailed)) { api.setStatus(id, current.status, revision(doc)) } },
                enabled = enabled, modifier = Modifier.testTag("project-status-confirm")) {
                Text(ProjectPage.confirmButton(current.status, l10n), color = if (current.status == "CANCELLED") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary) } },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text(l10n.t(Common.cancel)) } })
        ProjectDialog.Delete -> AlertDialog(onDismissRequest = { dialog = null }, title = { Text(ProjectPage.deleteTitle(doc.text("title") ?: l10n.t(Projects.projectNativeThisProject), l10n)) }, text = { Text(l10n.t(Projects.projectDeleteBody)) },
            confirmButton = { TextButton(onClick = { dialog = null; write(failed(Projects.projectNativeDeleteFailed)) { api.delete(id); state.missing = true; state.document = null } },
                enabled = enabled, modifier = Modifier.testTag("project-delete-confirm")) {
                Text(l10n.t(Common.delete), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text(l10n.t(Common.cancel)) } })
        ProjectDialog.Replace -> AlertDialog(onDismissRequest = { dialog = null }, title = { Text(l10n.t(Projects.projectReplaceTitleOpen)) },
            text = { Text(l10n.t(Projects.projectReplaceBodyOpen)) },
            confirmButton = { TextButton(onClick = { dialog = null; replaceCoordinator() }, enabled = enabled, modifier = Modifier.testTag("project-replace-confirm")) {
                Text(l10n.t(Projects.projectReplaceConfirmOpen), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text(l10n.t(Projects.projectReplaceCancel)) } })
        ProjectDialog.Change -> CoordinatorChangeSheet(api, state.coordinator?.obj("coordination")?.text("workspaceId"), close = { dialog = null }) { row ->
            dialog = ProjectDialog.ChangeConfirm(row.workspaceId, row.name)
        }
        is ProjectDialog.ChangeConfirm -> {
            val outgoing = CoordinatorChange.outgoing(state.coordinator)
            AlertDialog(onDismissRequest = { dialog = null }, title = { Text(CoordinatorChange.title(doc.text("title") ?: l10n.t(Projects.projectNativeThisProject), current.name, l10n)) },
                text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    CoordinatorChange.paragraphs(current.name, state.coordinator?.obj("coordination")?.text("workspaceName"), outgoing, l10n).forEach { Text(it) }
                } },
                confirmButton = { TextButton(onClick = { dialog = null; replaceCoordinator(current.workspaceId) }, enabled = enabled,
                    modifier = Modifier.testTag("project-change-confirm")) {
                    Text(CoordinatorChange.action(current.name, outgoing, l10n),
                        color = if (outgoing == CoordinatorChange.Outgoing.OPEN) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary) } },
                dismissButton = { TextButton(onClick = { dialog = null }) { Text(l10n.t(Common.cancel)) } })
        }
        is ProjectDialog.Resolve -> {
            var reason by remember(current.blocker.text("id")) { mutableStateOf("") }
            AlertDialog(onDismissRequest = { dialog = null }, title = { Text(ProjectPage.resolveBlockerTitle(current.blocker, l10n)) },
                text = { ResolveBlockerText(current.blocker, reason) { reason = it.take(ProjectPage.blockerReasonLimit) } },
                confirmButton = { TextButton(onClick = {
                    dialog = null
                    val blockerId = current.blocker.text("id") ?: return@TextButton
                    write(failed(Projects.projectNativeBlockerResolveFailed)) { api.resolveBlocker(id, blockerId, reason.trim()) }
                }, enabled = enabled && reason.isNotBlank(), modifier = Modifier.testTag("blocker-resolve-confirm")) { Text(ProjectPage.resolveBlockerConfirm(current.blocker, l10n)) } },
                dismissButton = { TextButton(onClick = { dialog = null }) { Text(ProjectPage.resolveBlockerKeep(current.blocker, l10n)) } })
        }
        is ProjectDialog.ResumeList -> AlertDialog(onDismissRequest = { dialog = null },
            title = { Text(current.item.obj("pausedList")?.let { ProjectPage.resumeListQuestion(it, l10n) }.orEmpty()) },
            text = { Text(ProjectPage.resumeListDetail(current.item, l10n)) },
            confirmButton = { TextButton(onClick = {
                dialog = null
                val listId = current.item.obj("pausedList")?.text("id") ?: return@TextButton
                write(failed(Projects.projectNativeListResumeFailed)) { api.resumeList(listId) }
            }, enabled = enabled) { Text(l10n.t(Projects.projectResumeList)) } },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text(l10n.t(Common.cancel)) } })
        ProjectDialog.Start -> OwnerStartSheet(api, id, state, enabled, viewTasks = {
            dialog = null
            scope.launch { delay(300); scrollToKey("tasks-head") }
        }, close = { dialog = null }) { body -> attempt(notDone(l10n.t(Projects.startNotRecorded))) { api.start(id, body) } }
        ProjectDialog.Share -> ShareSheet(app, handle, ShareRootKind.PROJECT, id, close = { dialog = null }) { state.share = it }
        ProjectDialog.Done -> ProjectDoneSheet(api, id, state, now, enabled, close = { dialog = null }, actions = criteriaActions) { refusal, body -> attempt(refusal, body) }
        is ProjectDialog.OpenItems -> OpenItemsSheet(state, doc, now, enabled, current.anchor, recordDone = { dialog = ProjectDialog.Done },
            // Review on the coordinator's request to start: into its conversation, onto the start card.
            reviewStart = { row -> dialog = null; openCoordinator(row.text("itemId")?.let { "start:$it" }) }, perform = perform, accept = accept,
            openTask = { taskId -> dialog = null; openTask(taskId) },
            openSession = { session -> dialog = null; open(OrbitRoute(Destination.SESSION, session)) },
            retry = { scope.launch { load(refreshGraph = false) } }, close = { dialog = null })
    }
}

/**
 * "Resolve / Review this blocker"'s words and reason field, which scroll (A15 F-44): with the keyboard up a phone leaves the dialog
 * less room than they need — a delivery's files alone can outgrow a screen. Unscrolled, the field was measured to nothing, out of
 * sight while typed into; and Android 11, which measures the dialog's window at the screen's height and then at the room above the
 * keyboard, saw the field's label measure differently each time and laid the dialog out again every frame, never idle.
 */
@Composable
internal fun ResolveBlockerText(blocker: JsonObject, reason: String, onReason: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(ProjectPage.resolveBlockerMessage(blocker, l10n), style = MaterialTheme.typography.bodySmall)
        OutlinedTextField(reason, onReason, Modifier.fillMaxWidth().testTag("blocker-reason"), label = { Text(ProjectPage.resolveBlockerQuestion(blocker, l10n)) })
    }
}

private class TrackedListScope(private val scope: LazyListScope, private val keys: MutableList<String>) {
    fun add(key: String, content: @Composable () -> Unit) {
        keys += key
        scope.item(key = key) { content() }
    }
    fun <T> addAll(rows: List<T>, key: (T) -> String, content: @Composable (T) -> Unit) {
        rows.forEach { keys += key(it) }
        scope.items(rows, key = { key(it) }) { content(it) }
    }
}

@Composable
private fun Header(state: ProjectPageState, doc: JsonObject, connected: Boolean, openItems: @Composable () -> Unit, menu: @Composable () -> Unit) {
    Column(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Text(doc.text("title").orEmpty(), Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            menu()
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val running = ProjectDoc.status(doc) == "OPEN" && ProjectDoc.started(doc) != false
            Chip(ProjectDoc.statusLabel(doc, LocalOrbitL10n.current), if (running) TagTone.BRAND else TagTone.NEUTRAL, Modifier.testTag("project-status"))
            if (ProjectDone.readyToClose(ProjectDoc.status(doc), state.openItems)) Chip(ProjectDoneWords(LocalOrbitL10n.current).readyToClose, TagTone.WARNING, Modifier.testTag("project-ready-to-close"))
            Spacer(Modifier.weight(1f))
            openItems()
        }
        if (ProjectDoc.status(doc) == "DONE") Text(ProjectDoneWords(LocalOrbitL10n.current, LocalAccounts.current.reader).provenance(doc), Modifier.testTag("project-done-by"),
            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (!connected) OfflineNote()
        state.copied?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = LocalOrbitColors.current.success) }
    }
}

/** The goal the owner handed over, leading the page under the title (web's `ProjectGoalCard` with `folded`):
 * its first two lines, with "Show full goal" / "Show less" for the rest. */
@Composable
private fun GoalCard(goal: String?, link: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val body = goal?.trim().orEmpty()
    val surface = MaterialTheme.colorScheme.surface
    Column(Modifier.fillMaxWidth().padding(top = 10.dp).background(surface, RoundedCornerShape(10.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp))
        .padding(horizontal = 14.dp, vertical = 12.dp).testTag("project-goal"),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("◎", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
            Text(l10n.t(Projects.projectGoal), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        }
        if (body.isEmpty()) {
            Text(l10n.t(Projects.projectNoGoal), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            var expanded by rememberSaveable(body) { mutableStateOf(false) }
            val bodyStyle = MaterialTheme.typography.bodyMedium
            val twoLines = with(LocalDensity.current) { (if (bodyStyle.lineHeight.isSp) bodyStyle.lineHeight * ProjectPage.goalFoldedLines else 40.sp).toDp() }
            Box(Modifier.fillMaxWidth().then(if (expanded) Modifier else Modifier.heightIn(max = twoLines).clipToBounds())) {
                MarkdownText(body, open = link, bodyStyle = bodyStyle)
                if (!expanded) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(14.dp)
                    .background(Brush.verticalGradient(listOf(Color.Transparent, surface))))
            }
            Text(ProjectPage.goalToggle(expanded, l10n), Modifier.clickable(role = Role.Button) { expanded = !expanded }
                .padding(top = 2.dp).testTag("project-goal-toggle"),
                style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.primary)
        }
    }
}

/** Details navigation strip below the decisions (web's `project-details-nav`): Tasks, How it runs (when started), Instructions. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DetailsNav(started: Boolean?, jump: (ProjectPage.DetailsLink) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(top = 18.dp).testTag("project-details-nav"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        HorizontalDivider()
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(l10n.t(Projects.projectDetails), Modifier.align(Alignment.CenterVertically).padding(end = 4.dp),
                style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
            ProjectPage.detailsLinks(started).forEach { link ->
                OutlinedButton(onClick = { jump(link) }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.heightIn(min = 32.dp).testTag("details-link:${link.name.lowercase()}")) {
                    Text(link.label(l10n), style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }
}

/** Where this project's finished work goes (web's `ProjectIntegrationLine`), under Details and above How it runs. */
private fun TrackedListScope.integrationLineSection(state: ProjectPageState, doc: JsonObject, now: Instant, l10n: OrbitL10n) {
    val view = state.integration ?: return
    val facts = ProjectPage.integrationFacts(view, now, l10n)
    val lineText = when {
        facts != null -> "${if (view.text("line") == "PROJECT_BRANCH") "⎇" else "↓"} ${facts.joinToString(" · ")}"
        view["line"].let { it == null || it is JsonNull } && ProjectDoc.started(doc) == false && !RunSettings.folderNotGit(view) -> {
            val suggestion = state.openItems?.obj("startRequest")?.obj("startRequest")?.obj("settings")
            "⎇ ${RunSettings.undecidedLine(suggestion?.text("line"), StartProjectCopy.startMainBranch(suggestion?.text("upstreamRef"), view), l10n)}"
        }
        else -> null
    } ?: return
    add("integration-line") {
        Box(Modifier.fillMaxWidth().padding(top = 10.dp)
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f), RoundedCornerShape(8.dp))
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp)) {
            Text(lineText, Modifier.testTag("project-integration-facts"), style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** The toolbar's Open items (iOS `openItemsEntry`): the word, and every open item counted — amber while some are the owner's. */
@Composable
private fun OpenItemsEntry(summary: ProjectPage.OpenItemsSummary?, unread: Boolean, open: () -> Unit) {
    val warning = LocalOrbitColors.current.needsYou
    val l10n = LocalOrbitL10n.current
    TextButton(onClick = open, modifier = Modifier.testTag("project-open-items").semantics {
        contentDescription = l10n.t(Projects.projectOpenItems)
        stateDescription = summary?.subtitle(l10n)
            ?: l10n.t(if (unread) Projects.projectNativeOpenItemsCantLoad else Projects.projectNativeOpenItemsLoading)
    }) {
        Text(l10n.t(Projects.projectOpenItems), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
        if (summary != null && summary.count > 0) {
            Spacer(Modifier.width(6.dp))
            Text("${summary.count}", Modifier.background(if (summary.needsYou > 0) warning else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.15f),
                RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 2.dp).testTag("project-open-items-count"),
                style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold,
                color = if (summary.needsYou > 0) Color.White else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Open items inline on the page (web's `ProjectOpenItems` with `sayWhenEmpty`, iOS `openItemsPageSection`):
 * "Nothing needs you." only after a read that succeeded and found nothing; on a failed read,
 * "Couldn't check what needs you." with Retry; while items exist, the Needs you and Being fixed rows. */
private fun TrackedListScope.openItemsPageSection(state: ProjectPageState, doc: JsonObject, now: Instant, enabled: Boolean,
    reviewStart: (JsonObject) -> Unit, reviewDone: () -> Unit, perform: (String, JsonObject) -> Unit,
    accept: (JsonObject) -> Unit, openTask: (String) -> Unit, openSession: (String) -> Unit, retry: () -> Unit, l10n: OrbitL10n) {
    val main = RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef"))
    when (val block = ProjectPage.openItemsBlock(doc, state.openItems, state.openItemsReadFailed, l10n)) {
        null -> Unit
        ProjectPage.OpenItemsBlock.Unreadable -> add("open-items-unreadable") {
            Row(Modifier.fillMaxWidth().padding(top = 10.dp)
                .background(MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.25f), RoundedCornerShape(10.dp))
                .border(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
                .padding(horizontal = 12.dp, vertical = 8.dp).testTag("project-open-items-unreadable"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(l10n.t(Projects.projectNeedsYouUnread), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                TextButton(onClick = retry, enabled = !state.busy, modifier = Modifier.testTag("project-open-items-retry")) { Text(l10n.t(Common.retry)) }
            }
        }
        ProjectPage.OpenItemsBlock.NothingNeedsYou -> add("open-items-calm") {
            Row(Modifier.fillMaxWidth().padding(top = 10.dp)
                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(10.dp))
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp))
                .padding(horizontal = 12.dp, vertical = 10.dp).testTag("project-open-items-calm"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("✓", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = LocalOrbitColors.current.success)
                Text(l10n.t(Projects.projectNothingNeedsYou), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        is ProjectPage.OpenItemsBlock.Items -> {
            val section = block.section
            add("open-items-head") { SectionHead(l10n.t(Projects.projectOpenItems), section.hint, Modifier.testTag("project-open-items-section")) }
            if (section.drawsNeedsYou) {
                add("open-items-needs-you") { GroupLabel(l10n.t(Projects.projectNeedsYouGroup)) }
                section.start?.let { startRow -> add("open-items-start") {
                    AskedRow(StartProjectWords(l10n).title, null,
                        startRow.obj("startRequest")?.obj("settings")?.let {
                            StartProjectWords(l10n).requestSummary(it, StartProjectCopy.startMainBranch(it.text("upstreamRef"), state.integration))
                        } ?: startRow.text("detailLine").orEmpty(),
                        "${ProjectPage.who(startRow, l10n)} · ${ProjectPage.waitingLabel(startRow, now, l10n)}", enabled, "page-start-request") { reviewStart(startRow) }
                } }
                section.done?.let { doneRow -> add("open-items-done") {
                    AskedRow(ProjectDoneWords(l10n).heading, ProjectDoneWords(l10n).readyToClose, ProjectDoneWords(l10n).requestRowDetail(doneRow),
                        "${ProjectPage.who(doneRow, l10n)} · ${ProjectPage.waitingLabel(doneRow, now, l10n)}", enabled, "page-done-request", reviewDone)
                } }
                addAll(section.needsYou, { "page-open-item:${it.text("itemId")}" }) { row ->
                    OpenItem(row, now, main, enabled, perform, accept, openTask, tagPrefix = "page-open-item")
                }
            }
            if (section.beingFixed.isNotEmpty()) {
                add("open-items-fixing-head") { GroupLabel("${LandingFixWindowCopy.BEING_FIXED_BY_ITS_SESSION} · ${section.beingFixed.size}", MaterialTheme.colorScheme.primary) }
                addAll(section.beingFixed, { "page-fixing:${it.text("itemId")}" }) { row ->
                    BeingFixedRow(row, now, enabled, tagPrefix = "page-open-item") { LandingFix.workSession(row)?.sessionId?.let(openSession) }
                }
            }
        }
    }
}

/** Open items, over the page (iOS `openItemsSheet`): what needs the owner — the coordinator's requests to start and close,
 * the owner's items, and work being fixed by its session. A first read that failed says so with Retry, rather than spinning or claiming there is nothing.
 * Opened with an [anchor], it stands at the item that names, marked; one no longer here leaves it at its top. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OpenItemsSheet(state: ProjectPageState, doc: JsonObject, now: Instant, enabled: Boolean, anchor: String?, recordDone: () -> Unit,
    reviewStart: (JsonObject) -> Unit, perform: (String, JsonObject) -> Unit, accept: (JsonObject) -> Unit,
    openTask: (String) -> Unit, openSession: (String) -> Unit, retry: () -> Unit, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scroll = rememberScrollState()
    val named = anchor?.let { name -> state.openItems?.let(ProjectPage::needsYouRows)?.firstOrNull { ProjectsBriefData.named(name, it) } }
    val namedInk = MaterialTheme.colorScheme.primary.copy(alpha = 0.08f)
    var content by remember { mutableStateOf<LayoutCoordinates?>(null) }
    var namedAt by remember { mutableStateOf<LayoutCoordinates?>(null) }
    // Once, when the item the press named is first drawn: its row goes to the top, or as near it as the list's end lets it.
    LaunchedEffect(content != null && namedAt != null) {
        val list = content ?: return@LaunchedEffect
        val row = namedAt ?: return@LaunchedEffect
        if (list.isAttached && row.isAttached) scroll.scrollTo(list.localPositionOf(row, Offset.Zero).y.toInt())
    }
    // Opened at an item the sheet stands at its full height: half open, the end of its list is below the screen.
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = anchor != null),
        modifier = Modifier.testTag("project-open-items-sheet")) {
        Row(Modifier.padding(start = 20.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(l10n.t(Projects.projectOpenItems), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            IconButton(onClick = close, modifier = Modifier.testTag("project-open-items-close")) {
                Icon(painterResource(R.drawable.ic_close), l10n.t(Projects.projectNativeCloseOpenItems), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Column(Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(scroll).onGloballyPositioned { content = it }
            .padding(start = 20.dp, end = 12.dp, bottom = 24.dp)) {
            val items = state.openItems
            val summary = ProjectPage.openItemsSummary(doc, items)
            when {
                items != null && summary != null -> {
                    // Revision 42 (board ④ d): what its own session is fixing is open, though none of it waits on the owner.
                    val fixingCount = LandingFix.beingFixed(items).size
                    Text(if (summary.needsYou == 0 && fixingCount > 0) LandingFixWindowCopy.noneWaitingOnYou(fixingCount) else summary.subtitle(l10n),
                        Modifier.padding(end = 8.dp).testTag("project-open-items-subtitle"), style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    val start = (StartProjectCopy.pageRow(ProjectDoc.status(doc), ProjectDoc.started(doc), items) as? StartProjectCopy.PageRow.Asked)?.row
                    val done = (ProjectDone.pageRow(doc, items) as? ProjectDone.PageRow.Asked)?.row
                    val needsYou = ProjectPage.needsYouRows(items)
                    // The main branch a rerun of a merge check, or an observation of the line, names.
                    val main = RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef"))
                    Column(Modifier.padding(end = 8.dp)) {
                        if (needsYou.isNotEmpty() || start != null || done != null) {
                            GroupLabel(l10n.t(Projects.projectNeedsYouGroup))
                            start?.let { startRow -> AskedRow(StartProjectWords(l10n).title, null,
                                // Directly into the main branch the start card opens with.
                                startRow.obj("startRequest")?.obj("settings")?.let {
                                    StartProjectWords(l10n).requestSummary(it, StartProjectCopy.startMainBranch(it.text("upstreamRef"), state.integration))
                                } ?: startRow.text("detailLine").orEmpty(),
                                "${ProjectPage.who(startRow, l10n)} · ${ProjectPage.waitingLabel(startRow, now, l10n)}", enabled, "start-request") { reviewStart(startRow) } }
                            done?.let { doneRow -> AskedRow(ProjectDoneWords(l10n).heading, ProjectDoneWords(l10n).readyToClose, ProjectDoneWords(l10n).requestRowDetail(doneRow),
                                "${ProjectPage.who(doneRow, l10n)} · ${ProjectPage.waitingLabel(doneRow, now, l10n)}", enabled, "project-done-request", recordDone) }
                            needsYou.forEach { row ->
                                if (row === named) Box(Modifier.fillMaxWidth().onGloballyPositioned { namedAt = it }.semantics { selected = true }
                                    .drawBehind {
                                        val out = 8.dp.toPx()
                                        drawRoundRect(namedInk, Offset(-out, 0f), Size(size.width + 2 * out, size.height), CornerRadius(out))
                                    }) { OpenItem(row, now, main, enabled, perform, accept, openTask) }
                                else OpenItem(row, now, main, enabled, perform, accept, openTask)
                            }
                        }
                        // Revision 42 (board ④ d ①): the landing failures their task's own session is fixing — nobody's Needs you.
                        val beingFixed = LandingFix.beingFixed(items)
                        if (beingFixed.isNotEmpty()) {
                            GroupLabel("${LandingFixWindowCopy.BEING_FIXED_BY_ITS_SESSION} · ${beingFixed.size}", MaterialTheme.colorScheme.primary)
                            beingFixed.forEach { row -> BeingFixedRow(row, now, enabled) { LandingFix.workSession(row)?.sessionId?.let(openSession) } }
                        }
                    }
                }
                state.openItemsUnread -> Column(Modifier.fillMaxWidth().padding(vertical = 24.dp).testTag("project-open-items-failed"),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(l10n.t(Projects.projectNativeOpenItemsUnread), style = MaterialTheme.typography.titleMedium)
                    Button(onClick = retry) { Text(l10n.t(Common.retry)) }
                }
                else -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally).padding(24.dp))
            }
        }
    }
}

@Composable
private fun GroupLabel(text: String, ink: Color = MaterialTheme.colorScheme.onSurfaceVariant) = Text(text.uppercase(), Modifier.padding(top = 14.dp, bottom = 2.dp),
    style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = ink)

/** An item its task's own session is fixing (board ④ d ①): the person mark, the item's title, `The task's session is on it · 4m · round 1
 *  of 2 · nothing was pushed`, and `Open session ›` — the whole row opens that session. No Review: nothing is asked of the owner. */
@Composable
private fun BeingFixedRow(row: JsonObject, now: Instant, enabled: Boolean, tagPrefix: String = "open-item", openSession: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val tag = "$tagPrefix:${row.text("itemId")}"
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = openSession).padding(vertical = 10.dp).testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.Top) {
        Icon(painterResource(R.drawable.ic_person), null, Modifier.padding(top = 2.dp).size(16.dp), tint = MaterialTheme.colorScheme.primary)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(row.text("title").orEmpty(), Modifier.testTag("$tag:title"), fontWeight = FontWeight.SemiBold)
            Text(LandingFix.beingFixedLine(row, now, l10n), Modifier.testTag("$tag:being-fixed"), style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(l10n.t(Projects.watchStripOpenSession), Modifier.testTag("$tag:open-session"), style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
    }
    HorizontalDivider()
}

/** A request somebody asked the owner (iOS `startItem`'s asked row and `ProjectDoneRequestRow`): the amber dot over what it asks,
 * who asked and how long ago, and Review across the row — the whole row opens it too. */
@Composable
private fun AskedRow(title: String, flag: String?, detail: String, meta: String, enabled: Boolean, tag: String, review: () -> Unit) {
    val warning = LocalOrbitColors.current.needsYou
    Column(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = review).padding(vertical = 10.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(8.dp).background(warning, CircleShape))
            if (flag != null) Text(flag, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = warning)
            else Text(title, fontWeight = FontWeight.SemiBold)
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (flag != null) Text(title, fontWeight = FontWeight.SemiBold)
            Text(detail, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(meta, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Button(onClick = review, enabled = enabled, modifier = Modifier.fillMaxWidth().testTag("$tag:action")) { Text(LocalOrbitL10n.current.t(Projects.projectActionReview)) }
    }
    HorizontalDivider()
}

/** One of the owner's open items (iOS `openItem`): work that landed without their confirmation on the card it is accepted on, anything
 * else as its row. */
@Composable
private fun OpenItem(row: JsonObject, now: Instant, main: String, enabled: Boolean, perform: (String, JsonObject) -> Unit, accept: (JsonObject) -> Unit,
    openTask: (String) -> Unit, tagPrefix: String = "open-item") {
    if (ExceptionCards.landedCardHere(row)) LandedItemCard(row, now, enabled, "$tagPrefix:${row.text("itemId")}", accept = { accept(row) },
        openSession = { perform("OPEN_TASK_SESSION", row) }, chat = { perform("OPEN_COORDINATOR", row) })
    else OpenItemRow(row, now, main, enabled, perform, openTask, tagPrefix) { perform("REVIEW", row) }
}

/** Work that reached the branch without the owner's confirmation, while it waits on them (iOS `LandedItemCard`). Nothing failed, so it is
 * a neutral card: a small amber status over the work's name, the commit and the way into its session, then the decision — Accept beside
 * Chat about this, which is how a revert is asked for — and whose it is and for how long. */
@Composable
private fun LandedItemCard(row: JsonObject, now: Instant, enabled: Boolean, tag: String, accept: () -> Unit, openSession: () -> Unit, chat: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = ExceptionCardWords(l10n)
    val (status, subject) = words.landedTitleParts(row.text("title").orEmpty())
    val amber = LocalOrbitColors.current.needsYou
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).background(MaterialTheme.colorScheme.surface, shape)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape).padding(16.dp).testTag(tag)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(R.drawable.ic_merge), null, Modifier.size(16.dp), tint = amber)
            Text(status, Modifier.weight(1f).testTag("$tag:status"), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = amber)
            Text(words.provenance, Modifier.background(muted.copy(alpha = 0.1f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
                style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = muted)
        }
        Text(subject, Modifier.padding(top = 10.dp).testTag("$tag:subject"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        row.text("detailLine")?.takeIf { it.isNotEmpty() }?.let {
            Text(it, Modifier.padding(top = 6.dp).testTag("$tag:detail"), style = MaterialTheme.typography.labelMedium, color = muted)
        }
        if (words.landedSession(row)) TextButton(onClick = openSession, modifier = Modifier.testTag("$tag:session"),
            contentPadding = PaddingValues(horizontal = 0.dp)) { Text("${words.openTaskSession} →") }
        HorizontalDivider(Modifier.padding(vertical = 14.dp))
        Text(words.requiredAction(row), Modifier.testTag("$tag:required"), style = MaterialTheme.typography.bodyMedium)
        FlowRow(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (words.landedAcceptable(row)) Button(onClick = accept, enabled = enabled, modifier = Modifier.heightIn(min = 48.dp).testTag("$tag:accept")) {
                Text(words.accept)
            }
            OutlinedButton(onClick = chat, enabled = enabled, modifier = Modifier.heightIn(min = 48.dp).testTag("$tag:chat")) {
                Icon(painterResource(R.drawable.ic_chat), null, Modifier.padding(end = 6.dp).size(16.dp))
                Text(l10n.t(Projects.landingChangeChat))
            }
        }
        Text(words.ownerLine(row, now), Modifier.padding(top = 12.dp).testTag("$tag:owner"), style = MaterialTheme.typography.labelMedium, color = muted)
    }
}

/** One open item (iOS `openItem`): whose it is, the item's own words — and what is handling it while that runs (§4.7 H1), a rerun or
 * an observation of [main] — how long it has waited, and its first press across the row; the whole row opens the card it is answered
 * on, in the coordinator conversation. */
@Composable
internal fun OpenItemRow(row: JsonObject, now: Instant, main: String, enabled: Boolean, perform: (String, JsonObject) -> Unit, openTask: (String) -> Unit,
    tagPrefix: String = "open-item", tap: () -> Unit) {
    val owner = row.text("assignee") != "COORDINATOR"
    val action = ProjectPage.primaryAction(row, LocalAccounts.current.mayWork)
    val l10n = LocalOrbitL10n.current
    val words = ExceptionCardWords(l10n)
    val tag = "$tagPrefix:${row.text("itemId")}"
    Column(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = tap).padding(vertical = 10.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(8.dp).background(if (owner) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.primary, CircleShape))
            Text(ProjectPage.who(row, l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            // In the owner's language while a usable translation exists; the card it opens offers Show original.
            val language = LocalTranslation.current.cardLanguage
            Text(if (row.obj("baseline") == null) OwnerCardTranslation.listTitle(row, language) else words.headingLine(row), fontWeight = FontWeight.SemiBold)
            if (row.obj("baseline") != null) {
                var heldOpen by remember { mutableStateOf(false) }
                TextButton(onClick = { heldOpen = !heldOpen }, enabled = enabled) { Text(LandingCheckWords(l10n).viewHeld) }
                if (heldOpen) row.strings("heldTaskIds").forEach { taskId ->
                    TextButton(onClick = { openTask(taskId) }, enabled = enabled) { Text(taskId) }
                }
                (words.facts(row) as? ExceptionCards.Facts.Rows)?.rows?.forEach { fact ->
                    Text(if (fact.label.isEmpty()) fact.value else "${fact.label}: ${fact.value}", style = MaterialTheme.typography.labelMedium)
                }
            }
            OwnerCardTranslation.listDetailLine(row, language).takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            words.handlingLine(row, now, main)?.let { line ->
                Row(Modifier.testTag("$tag:handling"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(words.handlingLabel, Modifier.background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), RoundedCornerShape(4.dp))
                        .padding(horizontal = 5.dp, vertical = 1.dp), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                    Text(line, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        Text(ProjectPage.waitingLabel(row, now, l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        action?.let { verb -> ProjectPage.actionLabel(verb, l10n)?.let { label ->
            Button(onClick = { perform(verb, row) }, enabled = enabled, modifier = Modifier.fillMaxWidth().testTag("$tag:action")) { Text(label, textAlign = TextAlign.Center) }
        } }
    }
    HorizontalDivider()
}

@OptIn(ExperimentalLayoutApi::class)
private fun TrackedListScope.overviewSection(state: ProjectPageState, doc: JsonObject, openTask: (String) -> Unit, l10n: OrbitL10n) {
    val panorama = state.panorama ?: return
    val buckets = panorama.obj("buckets") ?: JsonObject(emptyMap())
    val status = ProjectDoc.status(doc)
    val started = ProjectDoc.started(doc)
    val paused = doc.text("pausedAt") != null
    val taskCount = panorama.obj("shape")?.number("taskCount") ?: ProjectDoc.taskCount(doc)
    val manual = if ((buckets.number("ready") ?: 0) > 0) ProjectPage.manualReady(if (state.queueUnread) null else state.queue, status, started, paused) else null
    val cells = ProjectPage.overviewCells(buckets, taskCount, doc.obj("integration")?.text("line"),
        started, paused, manual?.number("count") ?: 0, RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef")),
        noLine = ProjectLine.none(state.integration, started), l10n = l10n)
    val line = ProjectPage.statusLine(cells, taskCount, started, paused, l10n)
    add("overview") {
        Column(Modifier.fillMaxWidth().padding(top = 10.dp)
            .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(10.dp))
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp))
            .padding(horizontal = 14.dp, vertical = 12.dp).testTag("project-overview"),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FlowRow(Modifier.fillMaxWidth().testTag("project-status-line"),
                horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(line.total, Modifier.testTag("project-status-total"), style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
                line.counts.forEach { count ->
                    Row(Modifier.testTag("overview:${count.cell.key}"), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(glyphText(count.cell.glyph), style = MaterialTheme.typography.labelMedium,
                            color = if (count.cell.key == "ready" || count.cell.key == "integrating") MaterialTheme.colorScheme.onSurfaceVariant
                                else glyphColor(count.cell.glyph))
                        Text(count.text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            Meter(cells.map { it.value to (if (it.key == "ready" || it.key == "integrating") MaterialTheme.colorScheme.outline else glyphColor(it.glyph)) }, height = 6)
            manual?.let { ready -> Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp)).padding(10.dp).testTag("manual-ready"),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("▶ ${l10n.t(Projects.projectManualReadyTitle)}", fontWeight = FontWeight.SemiBold)
                Text(ProjectPage.manualReadySentence(ready.number("count") ?: 0, l10n), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text("${ready.text("title").orEmpty()} ›", Modifier.clickable { ready.text("taskId")?.let(openTask) }, style = MaterialTheme.typography.labelMedium)
                OutlinedButton(onClick = { ready.text("taskId")?.let(openTask) }) { Text(l10n.t(Projects.projectOpenTask)) }
            } }
            if (ProjectPage.wrappingUp(status, buckets, state.integration?.obj("inFlight"))) Column(Modifier.fillMaxWidth()
                .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.08f), RoundedCornerShape(8.dp)).padding(10.dp).testTag("wrap-up")) {
                Text("✓ ${l10n.t(Projects.projectWrapUpTitle)}", fontWeight = FontWeight.SemiBold)
                Text(ProjectPage.wrapUpSentence((buckets.number("done") ?: 0) + (buckets.number("cancelled") ?: 0), l10n), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
private fun TrackedListScope.coordinatorSection(state: ProjectPageState, now: Instant, enabled: Boolean, openCoordinator: () -> Unit, replace: (Boolean) -> Unit,
    change: () -> Unit, l10n: OrbitL10n) {
    val status = state.coordinator ?: return
    val pill = ProjectPage.coordinatorPill(status, l10n)
    val coordination = status.obj("coordination") ?: JsonObject(emptyMap())
    val finished = ProjectPage.coordinatorFinished(status)
    if (ProjectPage.coordinatorRow(status)) {
        val session = coordination.obj("session") ?: return
        val waiting = session.number("pendingApprovals") ?: 0
        add("coordinator") {
            val shape = RoundedCornerShape(10.dp)
            Row(Modifier.fillMaxWidth().padding(top = 10.dp).clip(shape)
                .background(MaterialTheme.colorScheme.surface, shape)
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
                .height(IntrinsicSize.Min).testTag("project-coordinator-section")) {
                if (pill.tone != TagTone.NEUTRAL) {
                    Box(Modifier.width(3.dp).fillMaxHeight().background(toneColor(pill.tone)))
                }
                Column(Modifier.weight(1f).padding(horizontal = 12.dp, vertical = 10.dp).testTag("project-coordinator-row"),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(l10n.t(Projects.projectCoordinator), Modifier.align(Alignment.CenterVertically),
                            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        coordination.text("workspaceName")?.let { workspace ->
                            Row(Modifier.align(Alignment.CenterVertically), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                Box(Modifier.size(8.dp).background(MaterialTheme.colorScheme.onSurfaceVariant, RoundedCornerShape(2.dp)))
                                Text(workspace, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        Chip(pill.label, pill.tone, Modifier.align(Alignment.CenterVertically).testTag("coordinator-pill"))
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(session.text("title") ?: l10n.t(Projects.projectCoordinator), Modifier.weight(1f).testTag("project-coordinator-title"),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        var more by remember { mutableStateOf(false) }
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Button(onClick = openCoordinator, enabled = enabled, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                                modifier = Modifier.defaultMinSize(minWidth = 1.dp, minHeight = 36.dp).testTag("project-coordinator")) {
                                Text(ProjectPage.coordinatorPress(finished, waiting, l10n), maxLines = 1)
                            }
                            Box {
                                FilledTonalButton(onClick = { more = true }, enabled = enabled, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                    modifier = Modifier.defaultMinSize(minWidth = 38.dp, minHeight = 36.dp).testTag("project-coordinator-more").semantics { contentDescription = l10n.t(Projects.projectMoreCoordinatorActions) }) { Text("▾") }
                                OrbitDropdownMenu(more, { more = false }) {
                                    DropdownMenuItem(text = { Column(Modifier.widthIn(max = 300.dp)) {
                                        Text(l10n.t(Projects.projectChangeButton))
                                        Text(l10n.t(Projects.projectChangeFoot), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    } }, onClick = { more = false; change() }, modifier = Modifier.testTag("project-coordinator-change"))
                                    DropdownMenuItem(text = { Column(Modifier.widthIn(max = 300.dp)) {
                                        Text(l10n.t(Sessions.composerNewCoordinator))
                                        Text(ProjectPage.startNewCoordinatorDetail(finished, l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    } }, onClick = { more = false; replace(finished) }, modifier = Modifier.testTag("project-coordinator-replace"))
                                }
                            }
                        }
                    }
                }
            }
        }
        return
    }
    add("coordinator") {
        val unavailable = status.text("state") == "UNAVAILABLE"
        Column(Modifier.fillMaxWidth().padding(top = 10.dp)
            .background(if (unavailable) MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.25f) else MaterialTheme.colorScheme.surface, RoundedCornerShape(10.dp))
            .border(1.dp, if (unavailable) MaterialTheme.colorScheme.error.copy(alpha = 0.4f) else MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp))
            .padding(horizontal = 14.dp, vertical = 12.dp).testTag("project-coordinator-section"),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(l10n.t(Projects.projectCoordinator), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Chip(pill.label, pill.tone, Modifier.testTag("coordinator-pill"))
            }
            if (status.text("state") == "NEVER_OPENED") {
                val landingName = status.obj("openability")?.obj("landing")?.text("workspaceName") ?: coordination.text("workspaceName")
                val noLanding = status.obj("openability")?.text("refusalCode") == "NO_LANDING_WORKSPACE" || landingName == null
                Text(l10n.t(Projects.projectCoordinatorPurpose),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (noLanding) {
                    val prompt = if (status.obj("openability")?.text("refusalDetail") == "NO_TASK_ASSIGNEE")
                        l10n.t(Projects.projectCoordinatorNoAssignee)
                    else status.obj("openability")?.text("requiredAction") ?: l10n.t(Projects.projectCoordinatorNoWorkspace)
                    Text(prompt, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(onClick = change, Modifier.fillMaxWidth().testTag("project-coordinator"), enabled = enabled) { Text(l10n.t(Projects.projectChooseWorkspace)) }
                } else {
                    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(8.dp)).padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text("${l10n.t(Projects.projectCoordinatorOpensIn)} $landingName", Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                            TextButton(onClick = change, enabled = enabled, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)) { Text(l10n.t(Projects.projectChangeLink)) }
                        }
                        Text(l10n.t(Projects.projectCoordinatorMoveLater), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Button(onClick = openCoordinator, Modifier.fillMaxWidth().testTag("project-coordinator"), enabled = enabled) { Text(l10n.t(Projects.projectStartCoordinator)) }
                }
            } else {
                coordination.obj("session")?.text("title")?.let { Text(it, fontWeight = FontWeight.SemiBold) }
                coordination.text("workspaceName")?.let { Labeled(l10n.t(Common.workspace), it) }
                coordination.obj("wakeups")?.let { Labeled(l10n.t(Projects.projectWakeups), ProjectPage.wakeupsLine(it, now, l10n)) }
                coordination.obj("fuse")?.let { fuse -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Labeled(l10n.t(Projects.projectSelfStarted), ProjectPage.selfStartedLine(fuse, l10n))
                    ProjectPage.selfStartedFraction(fuse)?.let { LinearProgressIndicator(progress = { it }, Modifier.fillMaxWidth(),
                        color = if (fuse.flag("paused")) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.primary) }
                } }
                if (unavailable) status.obj("openability")?.text("requiredAction")?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (status.obj("openability")?.flag("canOpen") == true) {
                        Button(onClick = openCoordinator, Modifier.weight(1f).testTag("project-coordinator"), enabled = enabled) { Text(l10n.t(Sessions.composerNewCoordinator)) }
                    }
                    OutlinedButton(onClick = change, enabled = enabled, modifier = Modifier.testTag("project-coordinator-change")) { Text(l10n.t(Projects.projectChangeButton)) }
                }
            }
        }
    }
}

@Composable
internal fun Labeled(label: String, value: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label); Spacer(Modifier.weight(1f)); Text(value, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2)
    }
}

/** A Markdown block shown to a height, with More / Less (`folded`). */
@Composable
private fun Folded(source: String, height: Int, link: (String) -> Unit) {
    var expanded by rememberSaveable(source) { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.then(if (expanded) Modifier else Modifier.heightIn(max = height.dp))) { MarkdownText(source, open = link) }
        TextButton(onClick = { expanded = !expanded }) { Text(LocalOrbitL10n.current.t(if (expanded) Projects.startLess else Projects.startMore)) }
    }
}

private fun TrackedListScope.blockersSection(doc: JsonObject, now: Instant, enabled: Boolean, l10n: OrbitL10n, titleFor: (String) -> String? = { null },
    resolve: (JsonObject) -> Unit) {
    val blockers = doc.obj("blockers") ?: return
    val open = blockers.objects("open")
    if (open.isEmpty()) return
    add("blockers-head") { SectionHead(l10n.t(Projects.projectBlockers), ProjectPage.blockersOpen(open.size, l10n)) }
    addAll(open, { "blocker:${it.text("id")}" }) { blocker ->
        val headline = ProjectPage.blockerHeadline(blocker, l10n)
        Column(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("blocker:${blocker.text("id")}"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Chip(headline.tag, headline.tone)
                Text(headline.title, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(ProjectPage.blockerSince(blocker.text("firstSeenAt"), now, l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    ProjectPage.blockerSubjectLine(blocker, l10n)?.let { Text(it, maxLines = 2) }
                    ProjectPage.blockerDecision(blocker, l10n)?.let { Text(it.question, fontWeight = FontWeight.SemiBold) }
                    Text(blocker.text("requiredAction").orEmpty(), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    ProjectPage.blockerPathsLine(blocker.obj("detail")?.strings("paths").orEmpty())?.let {
                        Text(it, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1) }
                    // A refused source: its code and ref, then the tasks whose runs it refuses (A08-5).
                    SessionRunStart.blockerSourceLines(blocker, titleFor).forEach {
                        Text(it, Modifier.testTag("blocker:${blocker.text("id")}:source"), style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                OutlinedButton(onClick = { resolve(blocker) }, enabled = enabled, modifier = Modifier.testTag("blocker:${blocker.text("id")}:resolve")) {
                    Text(ProjectPage.resolveBlockerPress(blocker, l10n)) }
            }
        }
    }
    if (ProjectPage.blockersResolvedSummary(blockers, l10n = l10n) != null) add("blockers-resolved") {
        val reader = LocalAccounts.current.reader
        val summary = ProjectPage.blockersResolvedSummary(blockers, l10n = l10n, reader = reader).orEmpty()
        var open by rememberSaveable { mutableStateOf(false) }
        Column {
            Text("${if (open) "▾" else "▸"} $summary", Modifier.clickable { open = !open }, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (open) blockers.objects("resolved").forEach { Text(ProjectPage.blockerResolvedLine(it, l10n = l10n, reader = reader), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

private fun TrackedListScope.queueSection(state: ProjectPageState, enabled: Boolean, open: (OrbitRoute) -> Unit, l10n: OrbitL10n,
    run: (JsonObject) -> Unit, resume: (JsonObject) -> Unit) {
    val queue = state.queue ?: return
    add("queue-head") { SectionHead(l10n.t(Projects.projectRunQueue), ProjectPage.queueSummary(queue, l10n)) }
    queue.obj("impactTruncated")?.number("maxTasks")?.let { max -> add("queue-truncated") {
        val (title, detail) = ProjectPage.queueImpactTruncated(max, l10n)
        Text("⚠ $title. $detail", style = MaterialTheme.typography.labelMedium, color = LocalOrbitColors.current.needsYou)
    } }
    if (queue.objects("items").isEmpty()) add("queue-empty") { Text(l10n.t(Projects.projectRunQueueEmpty), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    addAll(queue.objects("items"), { "queue:${it.text("taskId")}" }) { item ->
        Row(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("queue:${item.text("taskId")}"), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(item.text("title").orEmpty(), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.clickable { item.text("taskId")?.let { open(OrbitRoute(Destination.TASK, it)) } })
                val mark = when (item.text("runState")) { "READY" -> "✓"; "RUNNING" -> "◌"; "QUEUED" -> "◷"; else -> "⏸" }
                Text("$mark ${ProjectPage.queueRowState(item, l10n)}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(ProjectPage.queueImpact(item, l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            when {
                item.text("runState") == "READY" -> RunPress(l10n.t(if (item.text("taskId") in state.starting) Projects.projectRunStarting else Projects.projectRun),
                    enabled, "queue:${item.text("taskId")}:run", l10n.t(Projects.projectRunTask, mapOf("title" to item.text("title").orEmpty()))) { run(item) }
                item.text("runState") == "PAUSED" && item.obj("pausedList") != null -> OutlinedButton(onClick = { resume(item) }, enabled = enabled) { Text(l10n.t(Projects.projectResumeList)) }
                item.text("runState") in setOf("RUNNING", "QUEUED") && item.text("sessionId") != null -> TextButton(onClick = {
                    item.text("sessionId")?.let { open(OrbitRoute(Destination.SESSION, it)) } }) { Text(l10n.t(Projects.projectOpenSession)) }
                else -> Chip(ProjectPage.queueRowTag(item.text("runState"), l10n), TagTone.NEUTRAL)
            }
        }
    }
    if (queue.objects("items").isNotEmpty()) add("queue-help") { Text(ProjectPage.queueHelp(queue, l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
}

/** The run queue's Run (iOS 6f2a10f9f): the play mark and the word in the tint on a light tint of it, a 48dp press however
 * small the label, and half faded while it cannot be pressed. */
@Composable
internal fun RunPress(label: String, enabled: Boolean, tag: String, description: String, run: () -> Unit) {
    val tint = MaterialTheme.colorScheme.primary
    Box(Modifier.heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.5f).clickable(enabled = enabled, role = Role.Button, onClick = run)
        .testTag(tag).semantics { contentDescription = description }, contentAlignment = Alignment.Center) {
        Row(Modifier.widthIn(min = 72.dp).heightIn(min = 34.dp).background(tint.copy(alpha = 0.08f), RoundedCornerShape(9.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally)) {
            Icon(painterResource(R.drawable.ic_play), null, Modifier.size(12.dp).testTag("$tag:play"), tint = tint)
            Text(label, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = tint, maxLines = 1)
        }
    }
}

internal fun LazyListScope.criteriaSection(doc: JsonObject, openTask: (String) -> Unit, actions: CriteriaActions?, now: Instant) =
    TrackedListScope(this, mutableListOf()).criteriaSectionTracked(doc, openTask, actions, now)

private fun TrackedListScope.criteriaSectionTracked(doc: JsonObject, openTask: (String) -> Unit, actions: CriteriaActions?, now: Instant) {
    val criteria = ProjectPage.withLandingReasons(doc.objects("acceptanceCriteriaItems"), doc.obj("derivedDone")).sortedBy { it.number("ordinal") ?: 0 }
    add("criteria-head") { SectionHead(LocalOrbitL10n.current.t(Projects.acceptTitle)) }
    val movedOut = doc.objects("criteriaMovedOut")
    if (criteria.isEmpty()) { add("criteria-empty") { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(LocalOrbitL10n.current.t(Projects.acceptNone), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        MovedOutLines(movedOut, "criteria-moved-out", actions?.openProject)
    } }; return }
    add("criteria") {
        val l10n = LocalOrbitL10n.current
        var expanded by rememberSaveable { mutableStateOf(false) }
        val limit = ProjectPage.criteriaPreviewCompact
        // The criteria's words in the owner's language (Settings › Translation), flipped to the agent's by the foot. Only the words:
        // each row's menus and writes keep the criterion as it came.
        var showOriginal by rememberSaveable { mutableStateOf(false) }
        val translated = OwnerCardTranslation.project(doc, LocalTranslation.current.cardLanguage)?.objects("acceptanceCriteriaItems")
            ?.takeIf { it != doc.objects("acceptanceCriteriaItems") }
        val words = translated?.takeUnless { showOriginal }?.associate { it.text("id") to it.text("text") }.orEmpty()
        Column(Modifier.testTag("project-criteria"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val mixed = DoneFollowUpsWords(l10n).standingMixed(criteria)
            Text(mixed ?: ProjectPage.criteriaStanding(criteria.size, l10n), Modifier.testTag("criteria-standing"), style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            val main = RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef"))
            (if (expanded) criteria else criteria.take(limit)).forEach { criterion ->
                CriterionRow(criterion, words[criterion.text("id")] ?: criterion.text("text").orEmpty(), doc.obj("integration")?.text("ref"), main,
                    openTask, criteria, actions, now) }
            ProjectPage.criteriaDisclosure(criteria.size, limit, expanded, l10n)?.let { (press, meta) ->
                OutlinedButton(onClick = { expanded = !expanded }, Modifier.fillMaxWidth()) { Text(press) }
                Text(meta, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.align(Alignment.CenterHorizontally))
            }
            if (translated != null) io.orbitd.android.translation.CardTranslationFoot(showOriginal, { showOriginal = !showOriginal })
            MovedOutLines(movedOut, "criteria-moved-out", actions?.openProject)
            Text(if (mixed != null) l10n.t(DoneCopy.ACCEPTANCE_NOTE_MIXED) else l10n.t(Projects.acceptNoteCompact), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun CriterionRow(criterion: JsonObject, text: String, ref: String?, main: String, openTask: (String) -> Unit, all: List<JsonObject>, actions: CriteriaActions?, now: Instant) {
    var method by rememberSaveable(criterion.text("id")) { mutableStateOf(false) }
    val satisfied = ProjectDoc.satisfied(criterion)
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().testTag("criterion:${criterion.number("ordinal")}"), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        val success = LocalOrbitColors.current.success
        Box(Modifier.size(22.dp).then(when (satisfied) {
            true -> Modifier.background(success, CircleShape)
            false -> Modifier.border(1.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f), CircleShape)
            null -> Modifier.border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.6f), CircleShape)
        }), contentAlignment = Alignment.Center) {
            Text("${criterion.number("ordinal") ?: ""}", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
                color = if (satisfied == true) Color.White else MaterialTheme.colorScheme.onSurface)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(text)
            criterion.obj("movedFrom")?.let { MovedFromLine(it, actions?.openProject) }
            if (DoneFollowUps.byConfirmation(criterion)) ConfirmationWorkView(criterion, actions, now, "criterion-confirmation:${criterion.number("ordinal")}")
            else ProjectPage.criterionWork(criterion, ref, main, l10n)?.let { work ->
                Text(buildString {
                    append(work.state); work.landing?.let { append(" · $it") }; work.landingWarning?.let { append(" · $it") }
                }, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold,
                    color = if (satisfied == true) success else MaterialTheme.colorScheme.onSurface)
                work.reasons.forEach { reason ->
                    Text(reason.sentence, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    reason.heldUpBy.forEach { held -> Text("${held.title} — ${held.action}", Modifier.clickable { openTask(held.taskId) }.testTag("held-up:${held.taskId}"),
                        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary) }
                }
            }
            criterion.text("verificationMethod")?.takeIf { it.isNotEmpty() }?.let { text ->
                Text("${if (method) "▾" else "▸"} ${l10n.t(Projects.acceptHowChecked)}", Modifier.clickable { method = !method }, style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary)
                if (method) Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            actions?.let { CriterionModeMenu(criterion, all, it, "criterion-mode:${criterion.number("ordinal")}") }
        }
    }
}

private fun TrackedListScope.tasksSection(state: ProjectPageState, doc: JsonObject, openTask: (String) -> Unit, open: (OrbitRoute) -> Unit, l10n: OrbitL10n,
    openSession: (String) -> Unit, loadMore: () -> Unit) {
    val groups = ProjectPage.taskGroups(state.tasks, l10n)
    add("tasks-head") { SectionHead(l10n.t(Projects.projectTasks), "${ProjectDoc.taskCount(doc)}") }
    if (groups.isEmpty()) add("tasks-empty") { Text(l10n.t(Projects.listEmpty), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    groups.forEach { group ->
        add("group:${group.key}") { GroupLabel(group.heading) }
        addAll(group.tasks, { "task:${group.key}:${it.text("id")}" }) { task ->
            val tags = ProjectPage.rowTags(task, group.heading, doc.obj("integration")?.text("ref"), doc.obj("integration")?.text("upstreamRef"),
                noLine = ProjectLine.none(state.integration, ProjectDoc.started(doc)), l10n = l10n)
            // Revision 42 (board ④ e): while its own session fixes the task's landing, the row goes into that session.
            val fixingIn = ProjectPage.fixingSession(task)
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { fixingIn?.let(openSession) ?: task.text("id")?.let(openTask) }
                .padding(vertical = 6.dp).testTag("project-task:${task.text("id")}"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                val glyph = ProjectPage.taskGlyph(task)
                Text(glyphText(glyph), color = glyphColor(glyph))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(task.text("title").orEmpty(), maxLines = 2, color = if (group.settled) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface)
                    // No account that could run it can run now (§7.5): one quiet line under the title, never a chip in it.
                    if (io.orbitd.android.tasks.TaskAccountHold.showsOnRow(task)) io.orbitd.android.tasks.TaskAccountHoldLine(task, open)
                    val unmet = task.number("unmetCount") ?: 0; val blocks = task.number("blocksCount") ?: 0
                    if (tags.isNotEmpty() || unmet > 0 || blocks > 0) Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        tags.forEach { Chip(it.text, it.tone) }
                        if (unmet > 0) Text(l10n.t(Projects.projectRowWaits, mapOf("count" to unmet.toString())), style = MaterialTheme.typography.labelSmall, color = LocalOrbitColors.current.needsYou)
                        if (blocks > 0) Text(l10n.t(Projects.projectRowBlocks, mapOf("count" to blocks.toString())), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                    }
                }
                Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    if (state.cursor != null) add("tasks-more") {
        TextButton(onClick = loadMore, enabled = !state.loadingMore, modifier = Modifier.fillMaxWidth()) { if (state.loadingMore) CircularProgressIndicator(Modifier.size(16.dp)) else Text(l10n.t(Projects.projectNativeLoadMoreTasks)) }
    }
}

/** Work asked across this project's line, in either direction — the account owner's to answer, and nobody else's (iOS
 * `crossingsSection`, web's `ProjectCrossingsCard.tsx`): drawn once the project is an end of a crossing no coordinator conversation
 * answers, or when the read failed with nothing to show. */
private fun TrackedListScope.crossingsSection(state: ProjectPageState, connected: Boolean, asking: Pair<String, Boolean>?,
    refused: Pair<String, ProjectCrossings.Refusal>?, ask: (JsonObject, Boolean) -> Unit, cancel: () -> Unit,
    answer: (JsonObject, Boolean) -> Unit) {
    val rows = state.crossings?.let(ProjectCrossings::pageRows)
    if (!rows.isNullOrEmpty()) {
        add("crossings-head") { SectionHead(ProjectCrossingsWords(LocalOrbitL10n.current).title, ProjectCrossingsWords(LocalOrbitL10n.current).waiting(ProjectCrossings.waitingCount(rows)), Modifier.testTag("crossings-head")) }
        addAll(ProjectCrossings.ordered(rows), { "crossing:${it.text("id")}" }) { row ->
            val id = row.text("id")
            val mine = asking?.first == id
            CrossingRow(row, if (mine) asking?.second else null, busy = state.answeringCrossing == id,
                locked = state.answeringCrossing != null && state.answeringCrossing != id, connected = connected,
                refusal = if (mine && refused?.first == id) refused?.second else null, ask = { ask(row, it) }, cancel = cancel, answer = { answer(row, it) })
        }
    } else if (state.crossingsUnread) add("crossings-unread") {
        SectionHead(ProjectCrossingsWords(LocalOrbitL10n.current).title)
        Text("⚠ ${ProjectCrossingsWords(LocalOrbitL10n.current).unreadable}", Modifier.testTag("crossings-unread"), style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** One crossing (iOS `ProjectCrossingRow`, web's `CrossingRow`): where it stands — the server's state beside what it is called, and
 * the kind — then what it is about, both ends by title and id, what follows from the state, a move's criteria and the reason given.
 * A question offers two presses; the second names the subject and both ends, says what the answer does, shows the crossing key it
 * echoes, and sends it. A refusal stays on its row with the door's own code and reason, the second press still open. */
@Composable
private fun CrossingRow(asked: JsonObject, confirming: Boolean?, busy: Boolean, locked: Boolean, connected: Boolean, refusal: ProjectCrossings.Refusal?,
    ask: (Boolean) -> Unit, cancel: () -> Unit, answer: (Boolean) -> Unit) {
    val crossings = ProjectCrossingsWords(LocalOrbitL10n.current)
    // Its title and reason in the owner's language (Settings › Translation), flipped whole to the agent's words by the foot; the
    // answer is pressed with the row as it came.
    var showOriginal by remember(asked.text("id")) { mutableStateOf(false) }
    val owner = LocalTranslation.current.cardLanguage
    val translated = remember(asked, owner) { OwnerCardTranslation.crossing(asked, owner) }
    val row = if (translated != null && !showOriginal) translated else asked
    val id = row.text("id")
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val mono = SpanStyle(fontFamily = FontFamily.Monospace, color = secondary)
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("crossing:$id"), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            CodeTag(row.text("state").orEmpty())
            Text(crossings.label(row.text("state").orEmpty()), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            CodeTag(row.text("kind").orEmpty())
        }
        if (ProjectCrossings.isMove(row)) Text(buildAnnotatedString {
            withStyle(SpanStyle(color = secondary)) { append("${crossings.moveSubjectLabel}: ") }
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(ProjectCrossings.subjectTitle(row)) }
            ProjectCrossings.subjectId(row)?.let { withStyle(mono) { append(" $it") } }
        }, Modifier.testTag("crossing:$id:subject"))
        else Text(row.text("title").orEmpty())
        Text(buildAnnotatedString {
            fun end(project: JsonObject?, code: String) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(project?.text("title") ?: crossings.unnamedProject) }
                withStyle(mono) { append(" $code") }
                project?.text("status")?.let { withStyle(SpanStyle(color = secondary)) { append(" · $it") } }
            }
            end(row.obj("fromProject"), ProjectCrossings.fromId(row))
            withStyle(SpanStyle(color = secondary)) { append(ProjectCrossings.arrow) }
            if (ProjectCrossings.hasNoTarget(row)) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(crossings.noProject) }
            else end(row.obj("toProject"), ProjectCrossings.toId(row))
        }, style = MaterialTheme.typography.labelMedium)
        Text(crossings.meaning(row), Modifier.testTag("crossing:$id:meaning"), style = MaterialTheme.typography.labelMedium, color = secondary)
        if (ProjectCrossings.isMove(row)) {
            row.obj("requestedCriterion")?.let { CrossingCriterion(crossings.moveRequestedCriterionLabel, it.text("text") ?: crossings.moveCriterionGone, it.text("key").orEmpty()) }
            row.obj("withdrawnCriterion")?.let { CrossingCriterion(crossings.moveWithdrawnCriterionLabel, it.text("text").orEmpty(), it.text("key").orEmpty(),
                crossings.moveWithdrawnCriterionNote) }
        }
        row.text("reason")?.let { Text(crossings.reasonGiven(it), style = MaterialTheme.typography.labelMedium, color = secondary) }
        if (translated != null) io.orbitd.android.translation.CardTranslationFoot(showOriginal, { showOriginal = !showOriginal },
            Modifier.testTag("crossing:$id:translation-foot"))
        refusal?.let { refused ->
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.error.copy(alpha = 0.08f), RoundedCornerShape(8.dp)).padding(8.dp)
                .testTag("crossing:$id:refusal"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("⚠ ${crossings.notRecorded}", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.error)
                Text(buildAnnotatedString {
                    refused.code?.let { withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append("$it ") } }
                    append(refused.message)
                }, style = MaterialTheme.typography.labelMedium)
            }
        }
        if (ProjectCrossings.isAnswerable(row.text("state"))) {
            if (confirming != null) {
                val prompt = crossings.prompt(row, confirming)
                val tint = if (confirming) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                Column(Modifier.fillMaxWidth().background(tint.copy(alpha = 0.07f), RoundedCornerShape(8.dp)).padding(10.dp).testTag("crossing:$id:confirm"),
                    verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(crossings.question(prompt), fontWeight = FontWeight.SemiBold)
                    Text(prompt.consequence, style = MaterialTheme.typography.labelMedium, color = secondary)
                    Text(buildAnnotatedString {
                        withStyle(SpanStyle(color = secondary)) { append("${crossings.crossingKeyLabel} ") }
                        withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(ProjectCrossings.shortKey(row.text("crossingKey").orEmpty())) }
                    }, style = MaterialTheme.typography.labelMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Button(onClick = { answer(confirming) }, enabled = !busy && !locked && connected, modifier = Modifier.testTag("crossing:$id:answer"),
                            colors = ButtonDefaults.buttonColors(containerColor = tint)) {
                            if (busy) { CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary); Spacer(Modifier.width(6.dp)) }
                            Text(crossings.confirmLabel(prompt))
                        }
                        OutlinedButton(onClick = cancel, enabled = !busy, modifier = Modifier.testTag("crossing:$id:cancel")) { Text(crossings.cancel) }
                    }
                }
            } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { ask(true) }, enabled = !locked, modifier = Modifier.testTag("crossing:$id:approve")) { Text(crossings.approveAsk) }
                OutlinedButton(onClick = { ask(false) }, enabled = !locked, modifier = Modifier.testTag("crossing:$id:refuse")) {
                    Text(crossings.refuseAsk, color = if (locked) Color.Unspecified else MaterialTheme.colorScheme.error) }
            }
        }
    }
    HorizontalDivider()
}

/** The server's own value as a chip: the state's word comes beside it, never instead of it. */
@Composable
private fun CodeTag(code: String) = Text(code, Modifier.background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.12f), RoundedCornerShape(5.dp))
    .padding(horizontal = 6.dp, vertical = 1.dp), style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold,
    color = MaterialTheme.colorScheme.onSurfaceVariant)

/** A move's criterion: what the task would count towards over there, or what it counts towards here now. */
@Composable
private fun CrossingCriterion(label: String, text: String, key: String, note: String? = null) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Text(buildAnnotatedString {
        withStyle(SpanStyle(color = secondary)) { append("$label: ") }
        append(text)
        withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = secondary)) { append(" $key") }
        note?.let { withStyle(SpanStyle(color = secondary)) { append(" $it") } }
    }, style = MaterialTheme.typography.labelMedium)
}

/** Scrolls until the item under [key] is on screen, then brings it to the top; false when the list ends first. */
internal suspend fun androidx.compose.foundation.lazy.LazyListState.scrollToKey(key: Any): Boolean {
    repeat(100) {
        layoutInfo.visibleItemsInfo.firstOrNull { it.key == key }?.let { animateScrollToItem(it.index); return true }
        if (!canScrollForward) return false
        scrollBy(layoutInfo.viewportSize.height * 0.8f)
    }
    return false
}
