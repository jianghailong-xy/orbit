package io.orbitd.android.management

import io.orbitd.android.composer.WelcomeCopy
import io.orbitd.android.composer.headedUsageRows
import android.content.Intent
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.verticalDrag
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import io.orbitd.android.R
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Auth
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.cards.ClaudeRegion
import io.orbitd.android.core.cards.ClaudeRegionCopy
import io.orbitd.android.core.cards.DshRuntime
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.composer.EngineCopy
import io.orbitd.android.composer.FollowManagedRunner
import io.orbitd.android.composer.MachineSetupCopy
import io.orbitd.android.composer.NewWorkspaceCopy
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.composer.ManagedRunnerIdentity
import io.orbitd.android.composer.ManagedRunnerCopy
import io.orbitd.android.composer.ManagedRunnerNotice
import io.orbitd.android.composer.ManagedRunnerUpdateLogic
import io.orbitd.android.composer.rememberManagedRunner
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.navigation.Destination
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.navigation.Origin
import io.orbitd.android.navigation.newWorkspaceRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.time.Instant
import java.util.concurrent.TimeUnit
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import io.orbitd.android.teams.AdminsPart
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.TeamAdminOnly
import io.orbitd.android.teams.TeamMemberPage

/** RunnersModel: the account's runners and workspaces as GET /runners and /workspaces answer them. */
@Stable
internal class RunnersModel(internal val api: ManagementApi, private val l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
    var runners by mutableStateOf<List<JsonObject>>(emptyList()); private set
    var workspaces by mutableStateOf<List<JsonObject>>(emptyList()); private set
    var counts by mutableStateOf<List<JsonObject>>(emptyList()); private set
    var published by mutableStateOf<String?>(null); private set
    var loaded by mutableStateOf(false); private set
    var failed by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null)
    private var releaseRead = false
    val latestVersion get() = RunnerPage.latestRunnerVersion(published, runners.map { it.str("version") })
    fun runner(id: String) = runners.firstOrNull { ObjectId.same(it.text("id"), id) }
    fun workspacesOf(runnerId: String) = RunnerPage.workspacesOnRunner(runnerId, workspaces)

    suspend fun load() {
        try {
            runners = providerObjects(api.get("runners"))
            runners.forEach { runnerNames[ObjectId.canonical(it.text("id")) ?: it.text("id")] = RunnerPage.displayName(it) }
            try { workspaces = providerObjects(api.get("workspaces")) } catch (e: CancellationException) { throw e } catch (_: Exception) { }
            loaded = true; failed = false; error = null
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            failed = true
            error = if (e is ApiError && e.status == 401) l10n.t(Sessions.listSessionExpired) else l10n.t(Sessions.listRequestFailed)
        }
    }
    suspend fun loadReleaseVersion() { if (!releaseRead) { releaseRead = true; published = runnerReleaseVersion(api.handle.account.server) } }
    suspend fun loadSessionCounts() {
        try { counts = providerObjects(api.get("sessions/counts")) } catch (e: CancellationException) { throw e } catch (_: Exception) { }
    }
    /** GET runners/:id/teams, by runner: a runner page's Teams. None for a runner that is not the person's own, which answers 404. */
    var teams by mutableStateOf<Map<String, JsonObject>>(emptyMap()); private set
    suspend fun loadTeams(id: String) {
        try { teams = teams + (id to api.get("runners/$id/teams").jsonObject) } catch (e: CancellationException) { throw e } catch (_: Exception) { }
    }
    /** Teams' card: add the runner to a team, or open it to the rest of the team or close it; null takes it back. */
    suspend fun setTeam(id: String, team: String, opened: Boolean?): String? = press {
        val path = "runners/$id/teams/$team"
        if (opened != null) api.put(path, buildJsonObject { put("opened", opened) }) else api.delete(path)
        loadTeams(id)
    }
    /** Each press answers null once it went through (then reads again), else why not. */
    suspend fun press(op: suspend () -> Unit): String? = try { op(); load(); null }
        catch (e: CancellationException) { throw e } catch (e: Exception) { personalFailure(e) }
    /** Fix with an agent: one POST starts the session (no sheet, nothing to pick), then the runners are read again either way — the
     * fixing entry appears, or a refusal (409: blocked, already running, no warning) changes what the card shows. Null once started,
     * else why not in the server's words. */
    var agentFixPressing by mutableStateOf(false); private set
    suspend fun fixWithAgent(runnerId: String, kind: String, engine: String?, latest: String?): String? {
        if (agentFixPressing) return null
        agentFixPressing = true
        try {
            val failure = try { api.post(RunnerPage.agentFixPath(runnerId, kind), RunnerPage.agentFixBody(kind, engine, latest)); null }
                catch (e: CancellationException) { throw e } catch (e: Exception) { personalFailure(e) }
            load()
            return failure
        } finally { agentFixPressing = false }
    }
    /** The runners whose Check again is on its way ([checkRegion]): their presses hold until the check they asked for is answered. */
    var regionChecking by mutableStateOf<Set<String>>(emptySet()); private set
    /** Check again (docs/claude-region-check-contract.md §7; OrbitKit RunnersModel.checkRegion): the runner checks its Claude region at
     * once, and the answer lands in its `region` like any other check's — so the runners are read again every two seconds until that
     * one's `checkedAt` reaches the request, for up to 30 seconds. Null once asked; else why not (offline, too old to check), in the
     * server's words. */
    suspend fun checkRegion(id: String): String? {
        if (id in regionChecking) return null
        regionChecking = regionChecking + id
        try {
            val asked = try { api.post("runners/$id/region-check") as? JsonObject }
                catch (e: CancellationException) { throw e } catch (e: Exception) { return personalFailure(e) }
            val askedAt = asked?.str("requestedAt") ?: Instant.now().toString()
            repeat((ClaudeRegion.CHECK_WAIT_MS / ClaudeRegion.CHECK_POLL_MS).toInt()) {
                delay(ClaudeRegion.CHECK_POLL_MS)
                load()
                if (ClaudeRegion.checkAnswered(runner(id)?.obj("region")?.str("checkedAt"), askedAt)) return null
            }
            return null
        } finally { regionChecking = regionChecking - id }
    }
    /** After Update Now went through: read again until the runner reports the restart (its next heartbeat), for up to 30 s. */
    suspend fun awaitUpdateNowAnswer(id: String) = RunnerUpdateNow.awaitAnswer({ runner(id) }) { load() }
    /** The rows move at once; the server's order settles it. */
    suspend fun reorder(ids: List<String>) {
        val before = runners
        runners = ids.mapNotNull { id -> before.firstOrNull { it.text("id") == id } } + before.filterNot { it.text("id") in ids }
        try { runners = providerObjects(api.post("runners/reorder", buildJsonObject { put("ids", JsonArray(ids.map(::JsonPrimitive))) })) }
        catch (e: CancellationException) { throw e } catch (e: Exception) { runners = before; error = personalFailure(e) }
    }
}

private val releaseClient by lazy { OkHttpClient.Builder().followRedirects(false).callTimeout(15, TimeUnit.SECONDS).build() }

/** <origin>/dl/version.json, unauthenticated, as iOS APIClient.runnerReleaseVersion reads it; null when unreadable. */
internal suspend fun runnerReleaseVersion(server: String): String? = withContext(Dispatchers.IO) {
    try {
        val url = server.toHttpUrl().newBuilder().addPathSegments("dl/version.json").build()
        releaseClient.newCall(Request.Builder().url(url).build()).execute().use { response ->
            if (!response.isSuccessful) null
            else (Wire.json.parseToJsonElement(response.body?.string().orEmpty()) as? JsonObject)?.str("version")?.trim()?.takeIf { it.isNotEmpty() }
        }
    } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
}

@Composable
internal fun rememberResumed(): Boolean {
    val state by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    return state.isAtLeast(Lifecycle.State.RESUMED)
}

/** The clock as of this composition (iOS reads `Date()` in the view body), moved on while the page is up. */
@Composable
internal fun rememberNow(every: Long = 15_000): Long {
    var tick by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(every) { while (true) { delay(every); tick = System.currentTimeMillis() } }
    return maxOf(tick, System.currentTimeMillis())
}

/** The aliases runner pages have read, so the shell's title says what the page head says. */
private val runnerNames = mutableStateMapOf<String, String>()

fun runnerTitle(record: String?, runnerId: String?, fallback: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = when {
    record == "name" -> l10n.t(Settings.runnerAboutName)
    record?.startsWith("engine:") == true -> RunnerPage.engineName(record.removePrefix("engine:"))
    runnerId == null -> MachinesAndModels.title(l10n)
    else -> runnerNames[ObjectId.canonical(runnerId) ?: runnerId] ?: fallback ?: l10n.t(Projects.projectFactRunner)
}

/** A machine's status dot, by the web's rule: green online, grey offline (a machine that drains is online). [ringed] gives it the web
 * card's soft ring of its own colour, 2.5 dp at 20%, so a list's dot reads as a light rather than a speck. */
@Composable
internal fun StatusDot(presence: String, size: Int = 9, ringed: Boolean = false) =
    Dot(if (presence == "online") Ink.green else IDLE_DOT, size, ringed)

internal val IDLE_DOT = Color(0xFFA8A8AD)

/** The managed runner's row tone as a colour: green ready, orange attention, grey otherwise (asleep is never a fault's colour). */
@Composable
internal fun managedToneColour(tone: ManagedRunner.Tone): Color = when (tone) {
    ManagedRunner.Tone.READY -> Ink.green
    ManagedRunner.Tone.ATTENTION -> Ink.amber
    ManagedRunner.Tone.PROGRESS -> MaterialTheme.colorScheme.primary
    ManagedRunner.Tone.IDLE -> Ink.muted
}

/** The managed runner's mark in place of the heartbeat's dot: a spinner while it moves by itself, else a dot of its tone. */
@Composable
internal fun ManagedRunnerMark(tone: ManagedRunner.Tone, size: Int = 9, ringed: Boolean = false) {
    if (tone == ManagedRunner.Tone.PROGRESS) CircularProgressIndicator(Modifier.size((size + 3).dp).testTag("managed-runner-spinner"), strokeWidth = 2.dp,
        color = MaterialTheme.colorScheme.primary)
    else Dot(if (tone == ManagedRunner.Tone.IDLE) IDLE_DOT else managedToneColour(tone), size, ringed)
}

/** The mark of the OS a machine reported, a monitor when it has not said. */
private fun osMark(runner: JsonObject) = when (RunnerPage.os(runner)) {
    "darwin" -> R.drawable.ic_os_apple
    "linux" -> R.drawable.ic_os_linux
    "windows" -> R.drawable.ic_os_windows
    else -> R.drawable.ic_runner
}

/** A press that is a row of its own starts where the other rows' words do. */
private val ROW_BUTTON = PaddingValues(vertical = 8.dp)

@Composable
internal fun Dot(colour: Color, size: Int = 8, ringed: Boolean = false) {
    Box(Modifier.clip(CircleShape).background(colour.copy(alpha = if (ringed) .2f else 0f)).padding(if (ringed) 2.5.dp else 0.dp)) {
        Box(Modifier.size(size.dp).clip(CircleShape).background(colour))
    }
}

@Composable
/** A row's "opens a page" mark: drawn, not read (TalkBack would say the character's name). */
internal fun Chevron() = Text("›", Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.titleLarge, color = Ink.muted.copy(alpha = .6f))

/** A sentence with the workspace names it names set bold and the command it quotes in monospace. */
private fun styled(text: String, strong: List<String> = emptyList(), code: List<String> = emptyList()): AnnotatedString = buildAnnotatedString {
    append(text)
    strong.filter { it.isNotEmpty() }.forEach { word -> text.indexOf(word).takeIf { it >= 0 }?.let { addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), it, it + word.length) } }
    code.filter { it.isNotEmpty() }.forEach { word -> text.indexOf(word).takeIf { it >= 0 }?.let { addStyle(SpanStyle(fontFamily = FontFamily.Monospace), it, it + word.length) } }
}

/** Machines & models' machines (iOS 5e75edbde's Machines section): every runner — a row opens it, its handle reorders it and its ⋯ menu
 * removes it, with no Edit mode (iOS 91316c246). The managed runner is pinned above the reorderable rows. Without [remove] (Settings'
 * Machines group, owner 2026-11-30) a row only opens its machine: no ⋯, no handle, no Move actions, so its lines keep the width. */
@Composable
internal fun MachineRows(model: RunnersModel, now: Long, openRunner: (String) -> Unit, managed: ManagedRunner.Status? = null,
                         remove: ((JsonObject) -> Unit)?, addTeamKey: Boolean = false) {
    val accounts = LocalAccounts.current
    val scope = rememberCoroutineScope()
    var drag by remember { mutableStateOf<RunnerDrag?>(null) }
    val heights = remember { mutableStateMapOf<String, Int>() }
    val handles = remember { mutableStateMapOf<String, Rect>() }
    var list by remember { mutableStateOf<LayoutCoordinates?>(null) }
    // A row moves by dragging its handle, as the Wiki plan's Edit sheet moves a section (the owner's decision, card
    // 34bs0PdYUHHwiKHYn3rCp): rows trade places as it passes half of the next one, and the order goes out once, when it is let
    // go. The drag is measured on the list, which stays put, not on the row, which moves with the finger.
    val managedId = managed?.runnerId ?: ManagedRunnerIdentity.runnerId
    val ordered = RunnerPage.managedRunnerFirst(model.runners, managedId)
    val shared = ordered.firstOrNull(TeamMachines::isShared)
    val sharedId = shared?.text("id")
    val sharedReader = rememberManagedRunner(model.api, ask = sharedId != null, sharedRunnerId = sharedId)
    FollowManagedRunner(sharedReader, follow = rememberResumed() && sharedId != null && sharedReader.follows)
    val pinned = ordered.filter {
        !TeamMachines.isShared(it) && RunnerPage.isManaged(it, managedId) &&
            (!TeamMachines.isCloudMachine(it) || ObjectId.same(it.text("id"), managedId) || !TeamMachines.notTheReaders(it, accounts.user?.id))
    } + listOfNotNull(shared)
    val movable = ordered.filterNot { it in pinned }
    val current = movable.map { it.text("id") }
    // Orbit Cloud stays first in the order saved too, for a client that does not pin it (as the web sends it).
    val pinnedIds = pinned.map { it.text("id") }
    val moving = drag?.order?.takeIf { it.size == current.size && it.containsAll(current) }
    val shown = pinned + (moving?.mapNotNull { id -> movable.firstOrNull { it.text("id") == id } } ?: movable)
    Column(Modifier.onPlaced { list = it }.pointerInput(current) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            // Only the handle of a row shown now: a removed row's handle lay where the next row moved to.
            val id = handles.entries.firstOrNull { it.key in current && it.value.contains(down.position) }?.key ?: return@awaitEachGesture
            drag = RunnerDrag(id, current, 0f)
            // Let go or cancelled: the rows stand in order again.
            try {
                val ended = verticalDrag(down.id) { change -> drag = drag?.moved(change.positionChange().y, heights); change.consume() }
                val order = drag?.order
                if (ended && order != null && order != current) scope.launch { model.reorder(pinnedIds + order) }
            } finally { drag = null }
        }
    }) {
        shown.forEachIndexed { index, runner ->
            val id = runner.text("id")
            val isPinned = index < pinned.size
            if (pinned.isNotEmpty() && index == pinned.size) {
                HorizontalDivider(Modifier.testTag("managed-runner-divider"), thickness = with(LocalDensity.current) { 1f.toDp() })
            } else if (index > 0) HorizontalDivider()
            key(id) {
                // A row that goes takes its handle with it.
                DisposableEffect(id) { onDispose { handles.remove(id); heights.remove(id) } }
                val dragged = moving != null && drag?.id == id
                Box(Modifier.onSizeChanged { heights[id] = it.height }.zIndex(if (dragged) 1f else 0f)
                    .graphicsLayer {
                        val offset = if (dragged) drag?.offset ?: 0f else 0f
                        translationY = if (pinned.isNotEmpty() && index == pinned.size) offset.coerceAtLeast(0f) else offset
                    }) {
                    val status = if (TeamMachines.isShared(runner)) sharedReader.shown?.status else managed
                    RunnerRow(runner, model.workspacesOf(id), model.latestVersion, now, ManagedRunner.row(id, status, LocalOrbitL10n.current), isPinned, managedId,
                        canMoveUp = remove != null && index > pinned.size, canMoveDown = remove != null && !isPinned && index < shown.lastIndex,
                        open = { openRunner(id) }, remove = remove?.let { { it(runner) } },
                        move = { by -> scope.launch {
                            val at = current.indexOf(id)
                            if (at >= 0 && at + by in current.indices) {
                                val ids = current.toMutableList()
                                ids.add(at + by, ids.removeAt(at))
                                model.reorder(pinnedIds + ids)
                            }
                        } },
                        handle = Modifier.onGloballyPositioned { at -> list?.takeIf { it.isAttached }?.let { handles[id] = it.localBoundingBoxOf(at) } },
                        updateDot = isPinned && ManagedRunnerUpdateLogic.showsDot(status) && (TeamMachines.isShared(runner) || ObjectId.same(id, managedId)))
                }
                if (TeamMachines.isShared(runner) && addTeamKey) {
                    HorizontalDivider()
                    TeamMachineAddKey(model.api.handle.account.server, inList = true)
                }
            }
        }
    }
}

/** One drag of a row's handle: the row being moved, the order as it stands, and how far the row is from its slot. */
internal data class RunnerDrag(val id: String, val order: List<String>, val offset: Float) {
    /** Moved by [dy]: it takes the next row's place once past half of it, and the offset is kept relative to its new slot. */
    fun moved(dy: Float, heights: Map<String, Int>): RunnerDrag {
        var order = order; var offset = offset + dy
        while (true) {
            val at = order.indexOf(id)
            if (at < 0) return this // not a row of this order: nothing moves
            val next = order.getOrNull(at + 1)?.let { heights[it] }
            val previous = order.getOrNull(at - 1)?.let { heights[it] }
            if (next != null && offset > next / 2f) { order = order.toMutableList().apply { add(at + 1, removeAt(at)) }; offset -= next }
            else if (previous != null && offset < -previous / 2f) { order = order.toMutableList().apply { add(at - 1, removeAt(at)) }; offset += previous }
            else return RunnerDrag(id, order, offset)
        }
    }
}

/** One machine (iOS 5e75edbde's RunnerRow): its status dot and name, the bar of its slots in use — or Offline; under it where its engines
 * stand (MachinesAndModels.machineLine) — or, when something needs a person, its first item in place of the engines' summary, only its
 * words coloured and "+1" for the rest: no triangle, no third line (docs/mocks/machines-list-quiet-attention, A). A press opens it, its
 * handle — the list's drag — moves it, and its ⋯ menu removes it (iOS's swipe). TalkBack, which cannot drag, moves it with the row's
 * Move up and Move down actions. */
@Composable
private fun RunnerRow(runner: JsonObject, workspaces: List<JsonObject>, latest: String?, now: Long, managed: ManagedRunner.Row?,
                      pinned: Boolean, managedId: String?, canMoveUp: Boolean, canMoveDown: Boolean, open: () -> Unit,
                      remove: (() -> Unit)?, move: (Int) -> Unit, handle: Modifier, updateDot: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val accounts = LocalAccounts.current
    val items = RunnerPage.attention(runner, workspaces, now, latest, managed = pinned, l10n = l10n,
        team = accounts.team != null, readerId = accounts.user?.id).filterNot { TeamMachines.isShared(runner) && it.action?.kind == "signIn" }
    val name = RunnerPage.displayName(runner, managedId, l10n = l10n)
    // A team has several of them, and the reader's own is drawn as the others are.
    val teamCloud = TeamMachines.isCloudMachine(runner)
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).clickable(role = Role.Button, onClick = open).semantics {
                customActions = listOfNotNull(CustomAccessibilityAction(l10n.t(Projects.machineMoveUp)) { move(-1); true }.takeIf { canMoveUp },
                    CustomAccessibilityAction(l10n.t(Projects.machineMoveDown)) { move(1); true }.takeIf { canMoveDown })
            }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            // The marks take the same width whichever they are, so every row's text starts at one edge.
            Box(Modifier.size(18.dp), Alignment.Center) {
                if (pinned || teamCloud) Icon(painterResource(R.drawable.ic_cloud), null, Modifier.size(18.dp).testTag("managed-runner-icon"),
                    tint = MaterialTheme.colorScheme.primary)
                // Every other machine by the OS it reported, a monitor when it has not said (docs/mocks/machine-menu-icons, A).
                else Icon(painterResource(osMark(runner)), null, Modifier.size(16.dp).testTag("runner-os-icon:${RunnerPage.os(runner) ?: "unknown"}"), tint = Ink.muted)
            }
            if (managed != null) ManagedRunnerMark(managed.tone, ringed = true) else StatusDot(RunnerPage.presence(runner, now), ringed = true)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(name, Modifier.weight(1f), maxLines = if (teamCloud) 1 else 2, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold.takeIf { pinned && !teamCloud })
                    // An older build is running and nothing is moving it yet: the machine row's update dot.
                    if (updateDot) Box(Modifier.padding(horizontal = 6.dp).size(7.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary)
                        .semantics { contentDescription = ManagedRunnerCopy.rowTitle(l10n = l10n) }.testTag("runner-update-dot"))
                    val slots = RunnerPage.slots(runner, now)
                    // The account's managed runner says the shared state's short label, never the heartbeat's Offline (D4).
                    if (managed != null) Text(managed.label, Modifier.testTag("managed-runner-label"), style = MaterialTheme.typography.bodySmall,
                        color = managedToneColour(managed.tone))
                    else if (slots != null) {
                        val (active, max) = slots
                        // Blue even when every slot is taken: a busy machine is not a fault in the list
                        // (docs/mocks/machines-list-quiet-attention). The machine's own page still turns its gauge amber.
                        Gauge(if (max > 0) active.toFloat() / max else 0f, MaterialTheme.colorScheme.primary, Modifier.width(44.dp))
                    } else if (RunnerPage.isOffline(runner, now)) Text(l10n.t(Settings.runnerOffline), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
                // Whose a team's Cloud Machine is.
                TeamMachines.listLine(runner, l10n)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                // iOS 0dcc890868's order: the managed row's asleep line, then what needs a person in the engines' summary's place —
                // a Ready Orbit Cloud row has no detail, so attention still shows on it — then the summary.
                val detail = managed?.detail
                val attention = MachinesAndModels.attentionLine(runner, items, l10n = l10n)
                if (detail != null) {
                    // The asleep line is a whole sentence: it wraps rather than being cut.
                    Text(detail, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 2)
                } else if (attention != null) {
                    // Only its words are coloured.
                    val ink = Ink.tone(RunnerPage.listTone(items) ?: "warn")
                    Text(buildAnnotatedString {
                        append(attention.lead)
                        withStyle(SpanStyle(color = ink)) { append(attention.attention) }
                        attention.more?.let { append(" $it") }
                    }, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 2)
                } else {
                    Text(MachinesAndModels.machineLine(runner, now, l10n = l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 2)
                }
            }
        }
        if (remove != null && !pinned) Box {
            TextButton(onClick = { menu = true }) { Text("⋯", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Settings.moreForItem, mapOf("title" to name)) }) }
            OrbitDropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(AccountCopy.remove(l10n = l10n), color = Ink.red) }, onClick = { menu = false; remove() })
            }
        }
        // The handle a row is dragged by; the drag itself is the list's.
        // An open-only row (Settings) says it goes somewhere with iOS's disclosure chevron.
        if (remove == null) Icon(painterResource(R.drawable.ic_chevron_forward), null,
            Modifier.padding(start = 8.dp).size(14.dp).testTag("runner-chevron:${runner.text("id")}"), tint = Ink.muted)
        if (remove != null && !pinned) Box(handle.size(48.dp).testTag("runner-handle:${runner.text("id")}").clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.ic_reorder), null, tint = Ink.muted)
        }
    }
}

/** The RUNNER destination: a runner's page, or its engine's or name's page one push further. */
@Composable
fun RunnerScreen(api: ManagementApi, runnerId: String?, record: String?, revision: Long, open: (OrbitRoute) -> Unit,
                 back: () -> Unit, openWorkspace: (String) -> Unit) {
    if (runnerId == null) MachinesAndModelsPage(api, revision, open, record = record)
    else CompositionLocalProvider(LocalFormInk provides MaterialTheme.colorScheme.onSurface) { when {
        record == "name" -> TeamAdminOnly { RunnerNamePage(api, runnerId, revision, back) }
        record?.startsWith("engine:") == true -> TeamMemberPage { RunnerEnginePage(api, runnerId, record.removePrefix("engine:"), revision, open) }
        else -> TeamMemberPage { RunnerDetail(api, runnerId, record, revision, open, back, openWorkspace) }
    } }
}

@Composable
private fun RunnerGone(title: String) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Text(l10n.t(Sessions.composerRunnerGone), color = Ink.muted)
    }
}

/** RunnerDetailContent: Needs Attention, Capacity, Engines, Workspaces, About, then rotate and remove. */
@Composable
private fun RunnerDetail(api: ManagementApi, id: String, record: String?, revision: Long, open: (OrbitRoute) -> Unit, back: () -> Unit, openWorkspace: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val model = remember(api, l10n) { RunnersModel(api, l10n) }
    // In a team its members sign in here for themselves and run their own Cloud Machine; the rest is an admin's.
    val accounts = LocalAccounts.current
    val manages = accounts.manages
    val signsIn = accounts.role >= AccountRole.MEMBER
    val resumed = rememberResumed()
    val now = rememberNow()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val notice = remember { Notice() }
    LaunchedEffect(model, revision, resumed) {
        if (!resumed) return@LaunchedEffect
        model.load(); model.loadReleaseVersion(); model.loadSessionCounts()
        // A machine checks in every 30s: read it again while its page is up.
        while (true) { delay(15_000); model.load(); model.loadSessionCounts() }
    }
    LaunchedEffect(model, id, resumed) { if (resumed) model.loadTeams(id) }
    // The account's managed runner: its state's label in the head and the banner at the top; nothing is read without the capability.
    val runner = model.runner(id)
    val teamShared = TeamMachines.isShared(runner)
    val managedReader = rememberManagedRunner(api, ask = true, sharedRunnerId = id.takeIf { teamShared })
    FollowManagedRunner(managedReader, follow = resumed && managedReader.follows)
    val managed = managedReader.shown?.takeIf { ObjectId.same(it.status.runnerId, id) }
    val managedRow = ManagedRunner.row(id, managed?.status, l10n)
    if (runner == null) {
        if (model.loaded) RunnerGone(l10n.t(Sessions.approvalWorkspaceRunner)) else Text(if (model.failed) model.error.orEmpty() else l10n.t(Common.loading), Modifier.padding(24.dp), color = Ink.muted)
        return
    }
    val workspaces = RunnerPage.listedWorkspaces(model.workspacesOf(id), model.counts)
    val offline = RunnerPage.isOffline(runner, now)
    // The account's managed runner before it first reports (preparing, waiting for capacity, failed to start): no version, no readings,
    // no engines. Its page is the banner and its state only — no Update runner, no "predates" lines, no engine rows to install or sign in
    // (the owner's ruling of 2026-11-14, as the web's MachineSettingsPage). Once it reports a version or is available, the page is as today.
    // Another member's Cloud Machine, or nobody's, has no state to show here: only that it has not reported.
    val anothers = managedRow == null && TeamMachines.isCloudMachine(runner)
    val managedWaiting = (anothers || managedRow != null && managedRow.kind != "available") && runner.str("version")?.trim().isNullOrEmpty()
    // Asleep (or any managed state) is said by the banner, not as a machine away.
    val items = if (managedWaiting) emptyList()
        else RunnerPage.attention(runner, workspaces, now, model.latestVersion, managed = managedRow != null || RunnerPage.isManaged(runner), l10n = l10n,
            team = accounts.team != null, readerId = accounts.user?.id)
            .filter { (managedRow == null && !anothers || it.kind != "offline") && !(teamShared && it.action?.kind == "signIn") }
    var choosingReserve by remember { mutableStateOf(false) }
    var confirmingRotate by remember { mutableStateOf(false) }
    var confirmingRemove by remember { mutableStateOf(false) }
    // The postponed Update card's Update Now… asks first.
    var confirmingUpdateNow by remember { mutableStateOf(false) }
    val updateVersion = runner.obj("selfUpdate")?.str("targetVersion")
    // The newer beta the account's Beta updates holds this self-managed runner back from (GET /runners betaHeld).
    val heldBeta = RunnerBetaHeld.latest(runner)
    var rotatedToken by remember(id) { mutableStateOf<String?>(null) }
    fun show(failure: String?) { failure?.let(notice::show) }
    fun keepFree(mb: Int?) {
        if (mb == RunnerPage.keepFreeValue(runner.int("minFreeDiskMb"))) return
        scope.launch { show(model.press { api.patch("runners/$id", buildJsonObject { put("minFreeDiskMb", mb?.let(::JsonPrimitive) ?: JsonNull) }) }) }
    }
    fun updateEngines() = scope.launch { show(model.press { api.post("runners/$id/engine-update") }) }
    // Dismiss until the engine's next release: the server records its current update.latest (runner.engineUpdateDismissals), which hides
    // both the Needs Attention card and the row's warning until a newer release.
    var dismissing by remember(id) { mutableStateOf(false) }
    fun dismissUpdateWarning(engine: String) = scope.launch {
        dismissing = true
        model.press { api.post(RunnerPage.updateDismissPath(id, engine)) }?.let { notice.show("${l10n.t(Settings.runnerEngineUpdateDismissFailed)} — $it") }
        dismissing = false
    }
    // Checks for its own release now rather than at its next 10-minute check, by the same rules: a turn in flight still holds it.
    fun updateRunner() = scope.launch { notice.show(model.press { api.post("runners/$id/self-update") } ?: l10n.t(Settings.runnerUpdateRunnerRequested)) }
    fun copy(text: String) { copyText(context, "Orbit", text); notice.show(l10n.t(Settings.accountCopyCopied)) }
    // Check again (docs/claude-region-check-contract.md §7): the press holds until the check it asked for has come back.
    fun checkRegion() = scope.launch { model.checkRegion(id)?.let { notice.show("${ClaudeRegionCopy.checkFailed(l10n = l10n)} — $it") } }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
            RunnerHead(runner, now, managedRow)
            // Other members' agents run on the machine too: what that means for a private session here.
            runner.str("sharedNotice")?.takeUnless { teamShared }?.let { FormSection {
                Text(it, Modifier.padding(vertical = 6.dp).testTag("runner-shared-notice"), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            } }
            MachineAssigneeSection(runner, RunnerPage.displayName(runner, l10n = l10n)) { member ->
                model.press { api.put("runners/$id/assignee", buildJsonObject { put("userId", member?.let(::JsonPrimitive) ?: JsonNull) }) }
                    // It may have become the reader's own, or stopped being it.
                    .also { if (it == null) managedReader.read() }
            }
            // Ready is said by the head alone, as on iOS.
            managed?.takeIf { it.display.kind != "available" && !(teamShared && it.display.kind == "modelUnavailable") }?.let {
                val shown = if (teamShared && !manages) it.copy(display = it.display.copy(retry = false)) else it
                ManagedRunnerNotice(managedReader, shown) { open(OrbitRoute(Destination.RUNNER, null)) }
            }
            if (teamShared && managed != null) {
                val wake = accounts.role >= AccountRole.MEMBER && managed.status.canWake
                val sleep = manages && managed.status.canSleep
                if (wake || sleep) FormSection {
                    if (wake) TextButton(enabled = !managedReader.busy, onClick = { scope.launch { show(managedReader.wake()) } },
                        modifier = Modifier.testTag("team-machine-wake")) { Text(l10n.t(Settings.teamMachineWake)) }
                    if (sleep) TextButton(enabled = !managedReader.busy, onClick = { scope.launch { managedReader.sleep(); show(managedReader.refusal) } },
                        modifier = Modifier.testTag("team-machine-sleep")) { Text(l10n.t(Settings.teamMachineSleep)) }
                }
            }
            if (model.failed) model.error?.let { Text("⚠ $it", Modifier.padding(top = 8.dp), color = Ink.amber, style = MaterialTheme.typography.labelMedium) }
            if (managed != null) {
                if (!teamShared || manages) ManagedRunnerUpdateSection(managedReader, notice::show, open = open)
            }
            // Held back from a newer beta by the account's Beta updates: that line, in the Update card's place, with no Update Now.
            else if (!managedWaiting && heldBeta != null && manages) BetaHeldCardView(heldBeta, open)
            else if (!managedWaiting) RunnerPage.updateCard(runner, now, l10n = l10n)?.let { card ->
                // Update Now… interrupts the turns in flight on a runner that takes it (available, draining, postponed); an older one's
                // postponed card keeps the Update Now… that ends the postponement through Update Runner Now.
                val updateNow = RunnerUpdateNow.offered(runner)
                val laterActions: (@Composable () -> Unit)? = if (manages && (card.phase == "draining" || card.phase == "postponed" || updateNow)) { {
                    if (card.phase == "draining" || card.phase == "postponed") RunnerUpdateLaterButton(updateVersion, RunnerPage.displayName(runner, l10n = l10n), { until ->
                        model.press { api.post(RunnerUpdateLater.path(id).joinToString("/"), RunnerUpdateLater.body(until)) }
                    }, change = card.phase == "postponed")
                    if (updateNow) RunnerUpdateNowButton(RunnerPage.displayName(runner, l10n = l10n), updateVersion.orEmpty(), { RunnerPage.updateTurns(runner, System.currentTimeMillis(), l10n = l10n) }, {
                        model.press { api.post(RunnerUpdateNow.path(id).joinToString("/"), RunnerUpdateNow.request()) }
                            .also { if (it == null) { notice.show(RunnerUpdateNow.toast(updateVersion.orEmpty(), l10n)); scope.launch { model.awaitUpdateNowAnswer(id) } } }
                    })
                    else if (card.phase == "postponed") OutlinedButton({ confirmingUpdateNow = true }, Modifier.testTag("runner-update-now")) {
                        Text(RunnerUpdateLater.updateNow(l10n))
                    }
                } } else null
                UpdateCardView(card, laterActions) { session -> open(OrbitRoute(Destination.SESSION, session, origin = Origin.LINK)) }
            }
            if (items.isNotEmpty()) FormSection(l10n.t(Settings.runnerNeedsAttention)) {
                items.forEachIndexed { index, item ->
                    if (index > 0) HorizontalDivider()
                    AttentionRow(item, now) {
                        // A member's own press here is the sign-in; what else a warning offers is an admin's.
                        val action = item.action?.takeIf { manages || signsIn && it.kind == "signIn" }
                        // Fix with an agent: after the card's own buttons, before its Dismiss link; the line under the row says who is at
                        // work on it or why no agent can start.
                        val fix = if (manages) RunnerPage.agentFixOnCard(runner, item) else null
                        val fixTag = "attention-fix:${item.kind}${action?.engine?.let { ":$it" }.orEmpty()}"
                        val fixButton: @Composable () -> Unit = {
                            fix?.let { AgentFixButton(it, fixTag, model.agentFixPressing) {
                                scope.launch { show(model.fixWithAgent(id, item.kind, action?.engine, model.latestVersion)) }
                            } }
                        }
                        when (action?.kind) {
                            // Only where that engine can sign in here, as its Engines row offers it: an Antigravity that needs the runner
                            // updated says why on its row instead (RunnerPage.signInHint).
                            "signIn" -> if (RunnerPage.canSignIn(runner, action.engine.orEmpty())) {
                                AttentionButton(l10n.t(Settings.runnerSignIn)) { open(OrbitRoute(Destination.RUNNER, id, recordId = "engine:${action.engine}")) }
                            }
                            "repair" -> AttentionButton(l10n.t(Settings.runnerRepair)) { scope.launch { show(model.press { api.post("workspaces/${action.workspaceId}/repo-cleanup") }) } }
                            "setReserve" -> AttentionButton(l10n.t(Settings.runnerSetAReserve)) { choosingReserve = true }
                            "copyCommand" -> AttentionButton(l10n.t(Settings.runnerCopyCommand)) { copy(action.command.orEmpty()) }
                            "updateEngines" -> {
                                AttentionButton(l10n.t(Settings.runnerUpdateEnginesNow), enabled = !RunnerPage.engineUpdateInFlight(runner.obj("install"))) { updateEngines() }
                                fixButton()
                                // Until the next release: only a warning against a known latest has one to wait for.
                                val engine = action.engine
                                if (engine != null && RunnerPage.offersUpdateDismiss(runner, engine, now)) {
                                    DismissWarningLink(RunnerCopy.dismissUntilNextRelease(RunnerPage.engineName(engine), l10n = l10n), "attention-dismiss:$engine",
                                        enabled = !dismissing) { dismissUpdateWarning(engine) }
                                }
                            }
                            "updateRunner" -> AttentionButton(l10n.t(Settings.runnerUpdateRunnerNow)) { updateRunner() }
                            "checkRegion" -> AttentionButton(ClaudeRegionCopy.checkAgainTitle(l10n = l10n), enabled = id !in model.regionChecking) { checkRegion() }
                        }
                        if (fix != null) {
                            if (action?.kind != "updateEngines") fixButton()
                            AgentFixLine(fix, "$fixTag:line") { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LINK)) }
                        }
                    }
                }
            }
            if (managedWaiting) FormSection(l10n.t(Settings.runnerResources)) {
                Text(l10n.t(Settings.managedRunnerNotReported), Modifier.padding(vertical = 8.dp).testTag("managed-waiting-resources"), color = Ink.muted)
            }
            else AdminsPart { RunnerResourcesSection(api, runner, workspaces, now, online = !offline, resumed = resumed, awayLabel = managedRow?.label) }
            AdminsPart { RunnerCapacity(runner, now, model, notice, api) }
            // Cursor CLI's row on every machine once one of the account's knows it (RunnerPage.engines), and the footer says it is the one
            // CLI kept on a pinned build (iOS 2 ②).
            val engineRows = RunnerPage.engines(runner, model.runners)
            // A machine blocked for the Claude region says why under its engines, and where Claude's connection came out (board 03's
            // group footnote) — not that a session spends a subscription signed in here, which its Claude ones don't.
            val regionNote = RunnerPage.claudeRegionNote(runner, now, l10n = l10n)
            val engineActions: @Composable () -> Unit = {
                if (!offline && manages) {
                    HorizontalDivider()
                    TextButton(onClick = { updateEngines() }, enabled = !RunnerPage.engineUpdateInFlight(runner.obj("install")), contentPadding = ROW_BUTTON) { Text(l10n.t(Settings.runnerUpdateEnginesNow)) }
                    RunnerPage.updateRelayLines(runner.obj("install"), l10n = l10n).forEach { Text(it.text, style = MaterialTheme.typography.labelMedium, color = if (it.failed) Ink.red else Ink.muted) }
                    // A failed line: an agent can be sent to fix it, under the report (docs/mocks/engine-update-fix-with-agent/03-mobile.png).
                    RunnerPage.agentFixOnUpdate(runner, l10n = l10n)?.let { view ->
                        Column(Modifier.padding(vertical = 6.dp)) {
                            AgentFixButton(view, "update-fix", model.agentFixPressing) {
                                scope.launch { show(model.fixWithAgent(id, "engineUpdateFailed", null, null)) }
                            }
                            AgentFixLine(view, "update-fix:line") { open(OrbitRoute(Destination.SESSION, it, origin = Origin.LINK)) }
                        }
                    }
                    TextButton(onClick = { scope.launch {
                        notice.show(model.press { api.post("runners/$id/refresh-models") } ?: l10n.t(Projects.machineModelsRefreshing))
                    } }, contentPadding = ROW_BUTTON) { Text(l10n.t(Settings.runnerRefreshModelLists)) }
                }
            }
            if (teamShared) TeamMachineEngines(api, runner, actions = engineActions)
            else if (managedWaiting) FormSection(l10n.t(Settings.runnerEngines)) {
                Text(l10n.t(Settings.managedRunnerNotReported), Modifier.padding(vertical = 8.dp).testTag("managed-waiting-engines"), color = Ink.muted)
            }
            else FormSection(l10n.t(Settings.runnerEngines), RunnerPage.enginesNote(runner, now, l10n = l10n), when {
                regionNote != null -> null
                offline -> l10n.t(Settings.runnerEnginesOfflineFooter)
                accounts.team != null -> TeamMachines.SIGN_INS_NOTE
                RunnerPage.isManaged(runner) -> l10n.t(Settings.runnerEnginesManagedFooter)
                engineRows.any { it.str("engine") == ProviderEngines.CURSOR } -> CursorCopy.enginesFooter(l10n)
                else -> l10n.t(Settings.runnerEnginesFooter)
            }, footerContent = regionNote?.let { note -> { ClaudeRegionNote(note, offline) } }) {
                if (runner["engines"] == null || runner["engines"] is JsonNull) Text(l10n.t(Projects.runnerEnginesNotReported), Modifier.padding(vertical = 8.dp), color = Ink.muted)
                engineRows.forEachIndexed { index, health ->
                    if (index > 0) HorizontalDivider()
                    EngineRow(runner, health, offline, now, manages, signsIn, checking = id in model.regionChecking, checkAgain = ::checkRegion,
                        dismissing = dismissing, dismiss = { dismissUpdateWarning(health.text("engine")) },
                        addKey = { runCatching { uri.openUri(api.handle.account.server.trimEnd('/') + EngineCopy.DEEPSEEK_CONNECT_PATH) } }) {
                        open(OrbitRoute(Destination.RUNNER, id, recordId = "engine:${health.text("engine")}"))
                    }
                }
                engineActions()
            }
            if (!teamShared) MemberSignInsSection(runner)
            AdminsPart { FormSection(l10n.t(Settings.runnerWorkspaces), workspaces.size.takeIf { it > 0 }?.toString(),
                footer = if (workspaces.isEmpty() || !manages) null else MachineSetupCopy.runnerWorkspacesTap(l10n = l10n)) {
                if (workspaces.isEmpty()) Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    // Starting one here is an admin's, so a member is not told to.
                    Text(if (manages) MachineSetupCopy.machineEmptyHere(RunnerPage.displayName(runner, l10n = l10n), l10n = l10n) else MachineSetupCopy.noWorkspacesYet(l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                    if (manages) Button(onClick = { open(OrbitRoute(Destination.DRAFT, id = id)) }) { Text(MachineSetupCopy.startASession(l10n = l10n)) }
                }
                workspaces.forEachIndexed { index, workspace ->
                    if (index > 0) HorizontalDivider()
                    WorkspaceRow(workspace, RunnerPage.runningCount(workspace, model.counts), isolation = {
                        // The account's own row: its warnings are about the main checkout, on the primary machine.
                        WorktreeIsolationSwitch(api, model.workspaces.firstOrNull { it.text("id") == workspace.text("id") } ?: workspace, reload = { model.load() }, failed = notice::show)
                    }) { openWorkspace(workspace.text("id")) }
                }
                // One more workspace on this machine (docs/mocks/new-workspace-form/02-apple-entry, owner A). With none yet, Start a
                // session above is the way to its first.
                if (workspaces.isNotEmpty() && manages) {
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { open(newWorkspaceRoute(id, hasWorkspace = true, Origin.LIST)) }
                        .padding(vertical = 10.dp).testTag("machine-new-workspace"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon(painterResource(R.drawable.ic_add_circle), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
                        Text(NewWorkspaceCopy.newWorkspace(l10n), color = MaterialTheme.colorScheme.primary)
                    }
                }
            } }
            RunnerTeamsSection(model.teams[id]) { team, opened -> model.setTeam(id, team, opened) }
            FormSection(l10n.t(Settings.runnerAbout)) {
                Row(Modifier.fillMaxWidth().clickable(enabled = manages, role = Role.Button) { open(OrbitRoute(Destination.RUNNER, id, recordId = "name")) }.padding(vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(l10n.t(Settings.runnerAboutName), Modifier.weight(1f)); Text(RunnerPage.displayName(runner, l10n = l10n), color = Ink.muted, maxLines = 1)
                    if (manages) { Spacer(Modifier.width(8.dp)); Chevron() }
                }
                val aboutManaged = managedRow != null || RunnerPage.isManaged(runner)
                val version = RunnerPage.versionParts(runner, model.latestVersion, managed = aboutManaged, l10n = l10n)
                // A managed runner never installs a release into itself: Orbit replaces its image.
                AboutRow(l10n.t(Settings.runnerAboutVersion), version?.first,
                    if (aboutManaged) null else RunnerPage.lastUpdate(runner, l10n = l10n), version?.second)
                if (manages && !teamShared && RunnerPage.canUpdateNow(runner, now)) { HorizontalDivider(); TextButton(onClick = { updateRunner() }, contentPadding = ROW_BUTTON) { Text(l10n.t(Settings.runnerUpdateRunnerNow)) } }
                AboutRow(l10n.t(Settings.runnerAboutRunsAs), RunnerPage.runsAsValue(runner, l10n = l10n),
                    if (runner.bool("runsAsRoot") == true) l10n.t(Settings.runnerRootNoBypassHere) else null)
                AboutRow(l10n.t(Settings.runnerAboutReposFolder), runner.str("reposRoot")?.let(RunnerPage::tildePath))
                AboutRow(l10n.t(Settings.runnerAboutHostname), runner.str("hostname"))
                AboutRow(l10n.t(Settings.runnerAboutLastCheckIn), RunnerPage.lastCheckIn(runner, now, l10n = l10n))
                AboutRow(l10n.t(Settings.runnerAboutRegistered), RunnerPage.registered(runner, now, l10n = l10n))
            }
            // Orbit Cloud is part of the account: the server refuses both for it, so neither is offered.
            if (manages && managedRow == null && !RunnerPage.isManaged(runner)) {
                FormSection(footer = l10n.t(Settings.runnerRotateTokenFooter)) {
                    TextButton(onClick = { confirmingRotate = true }, contentPadding = ROW_BUTTON) { Text(l10n.t(Settings.runnerRotateToken)) }
                    rotatedToken?.let { token ->
                        SelectionContainer { Text(token, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall) }
                        TextButton(onClick = { copy(token) }) { Text(l10n.t(Settings.runnerCopy)) }
                    }
                }
                FormSection(l10n.t(Settings.dangerZone), headerColor = Ink.red, footer = l10n.t(Settings.runnerRemoveFooterApple)) {
                    TextButton(onClick = { confirmingRemove = true }, Modifier.fillMaxWidth()) { Text(l10n.t(Settings.runnerRemove), color = Ink.red) }
                }
            }
            Spacer(Modifier.height(48.dp))
        }
        notice.Host(Modifier.align(Alignment.BottomCenter))
    }
    val name = RunnerPage.displayName(runner, l10n = l10n)
    if (choosingReserve) AlertDialog(onDismissRequest = { choosingReserve = false }, title = { Text(l10n.t(Settings.runnerKeepFree)) },
        text = { Column { Text(l10n.t(Settings.runnerCapacityFooter)); RunnerPage.keepFreeTiers(l10n).filter { it.first != null }.forEach { (mb, label) ->
            TextButton(onClick = { choosingReserve = false; keepFree(mb) }) { Text(label) } } } },
        confirmButton = {}, dismissButton = { TextButton(onClick = { choosingReserve = false }) { Text(l10n.t(Common.cancel)) } })
    if (confirmingRotate) AlertDialog(onDismissRequest = { confirmingRotate = false }, title = { Text(l10n.t(Projects.runnerTokenRotateTitle, mapOf("machine" to name))) },
        text = { Text(l10n.t(Settings.runnerRotateTokenFooter)) }, confirmButton = {
            TextButton(onClick = { confirmingRotate = false; scope.launch {
                try { rotatedToken = api.post("runners/$id/rotate-token").jsonObject.str("token") }
                catch (e: CancellationException) { throw e } catch (e: Exception) { notice.show(personalFailure(e)) }
            } }) { Text(l10n.t(Projects.runnerTokenRotateButton), color = Ink.red) }
        }, dismissButton = { TextButton(onClick = { confirmingRotate = false }) { Text(l10n.t(Common.cancel)) } })
    if (confirmingUpdateNow) AlertDialog(onDismissRequest = { confirmingUpdateNow = false },
        title = { Text(RunnerUpdateLater.updateNowConfirmTitle(updateVersion ?: "", l10n)) }, text = { Text(RunnerUpdateLater.updateNowConfirmBody(l10n)) },
        confirmButton = { TextButton(onClick = { confirmingUpdateNow = false; updateRunner() }) { Text(RunnerUpdateLater.updateNowConfirm(l10n)) } },
        dismissButton = { TextButton(onClick = { confirmingUpdateNow = false }) { Text(l10n.t(Common.cancel)) } })
    if (confirmingRemove) AlertDialog(onDismissRequest = { confirmingRemove = false }, title = { Text(l10n.t(Projects.runnerRemoveTitle, mapOf("name" to name))) },
        text = { Text(l10n.t(Settings.runnerRemoveFooterApple)) }, confirmButton = {
            TextButton(onClick = { confirmingRemove = false; scope.launch {
                model.press { api.delete("runners/$id") }?.let(notice::show) ?: back()
            } }) { Text(l10n.t(Settings.runnerRemove), color = Ink.red) }
        }, dismissButton = { TextButton(onClick = { confirmingRemove = false }) { Text(l10n.t(Common.cancel)) } })
}

@Composable
private fun RunnerHead(runner: JsonObject, now: Long, managed: ManagedRunner.Row? = null) {
    val l10n = LocalOrbitL10n.current
    val presence = RunnerPage.presence(runner, now)
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Box(Modifier.size(56.dp).clip(RoundedCornerShape(15.dp)).background(Color(0xFF6E7076)), Alignment.BottomEnd) {
            Icon(painterResource(if (RunnerPage.isManaged(runner) || TeamMachines.isCloudMachine(runner)) R.drawable.ic_cloud else osMark(runner)), null,
                Modifier.align(Alignment.Center).size(26.dp).testTag("runner-head-icon"), tint = Color.White)
            Box(Modifier.padding(3.dp)) { if (managed != null) ManagedRunnerMark(managed.tone, 14) else StatusDot(presence, 14) }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(RunnerPage.displayName(runner, l10n = l10n), style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold), maxLines = 2)
            if (managed != null) Text(buildAnnotatedString {
                withStyle(SpanStyle(color = managedToneColour(managed.tone), fontWeight = FontWeight.Medium)) { append(managed.label) }
                managed.detail?.let { append(l10n.t(Settings.runnerLineSeparator)); append(it) }
            }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            else {
                val line = RunnerPage.statusLine(runner, now, l10n = l10n)
                val word = if (RunnerPage.isOffline(runner, now)) l10n.t(Settings.runnerOffline) else l10n.t(Settings.runnerOnline)
                val wordColor = if (word == l10n.t(Settings.runnerOnline)) Ink.green else Ink.muted
                Text(buildAnnotatedString {
                    append(line)
                    if (line.startsWith(word)) addStyle(SpanStyle(color = wordColor, fontWeight = FontWeight.Medium), 0, word.length)
                }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
            RunnerPage.headLine(runner, managed = managed != null || RunnerPage.isManaged(runner), l10n = l10n).takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
        }
    }
}

@Composable
private fun AttentionRow(item: AttentionItem, now: Long, action: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(28.dp).clip(RoundedCornerShape(8.dp)).background(Ink.tone(item.tone).copy(alpha = .13f)), Alignment.Center) {
            Text("!", Modifier.clearAndSetSemantics { }, color = Ink.tone(item.tone), fontWeight = FontWeight.Bold)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(item.title, style = MaterialTheme.typography.titleMedium)
            Text(styled(RunnerPage.attentionDetail(item, now, l10n = l10n), item.names.filter { RunnerPage.attentionDetail(item, now, l10n = l10n).contains(it) },
                listOfNotNull(item.action?.command)), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            action()
        }
    }
}

/** One of About's label/value rows, with what there is to say about the value on lines of their own under it; a value the runner
 * doesn't report has no row. */
@Composable
private fun AboutRow(label: String, value: String?, vararg details: String?) {
    if (value.isNullOrEmpty()) return
    HorizontalDivider()
    Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) { Text(label, Modifier.weight(1f)); SelectionContainer { Text(value, color = Ink.muted) } }
        details.filterNotNull().forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
    }
}

/** Fix with an agent's button, gone while an agent is at work on the warning ([AgentFixView.fixing]). */
@Composable
private fun AgentFixButton(view: AgentFixView, tag: String, pressing: Boolean, onClick: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    if (view.fixing != null) return
    Box(Modifier.testTag(tag)) { AttentionButton(l10n.t(Settings.agentFixButton), enabled = view.enabled && !pressing, onClick = onClick) }
}

/** Under Fix with an agent: "An agent is fixing this in <workspace> · Open session" while its session is open (board 2's blue dot), else
 * the grey line — why no agent can start, or where one would. */
@Composable
private fun AgentFixLine(view: AgentFixView, tag: String, openSession: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val fixing = view.fixing
    if (fixing != null) Row(Modifier.testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.padding(end = 6.dp).size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
        Text(RunnerCopy.agentFixing(fixing.workspaceName, l10n = l10n), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        TextButton(onClick = { openSession(fixing.sessionId) }, modifier = Modifier.testTag("$tag:open"), contentPadding = PaddingValues(horizontal = 0.dp)) {
            Text(l10n.t(Settings.agentFixOpenSession), style = MaterialTheme.typography.labelMedium)
        }
    }
    else view.line?.let { Text(it, Modifier.testTag(tag), style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
}

/** Dismiss an engine's update warning until its next release: a text link, beside the warning it hides (web's `re-link`). */
@Composable
private fun DismissWarningLink(label: String, tag: String, enabled: Boolean, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.testTag(tag), contentPadding = PaddingValues(horizontal = 0.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
    }
}

@Composable
private fun AttentionButton(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    FilledTonalButton(onClick = onClick, enabled = enabled, modifier = Modifier.padding(top = 4.dp), shape = RoundedCornerShape(50)) { Text(label) }
}

/** Max Concurrent as a meter (`3 of 16 running` over a bar; the limit changed from Edit, in a dialog), and Keep Free. The disk is a
 * reading, shown under Resources (RunnerResourcesSection). */
@Composable
private fun RunnerCapacity(runner: JsonObject, now: Long, model: RunnersModel, notice: Notice, api: ManagementApi) {
    val l10n = LocalOrbitL10n.current
    val id = runner.text("id")
    val serverMax = runner.int("maxConcurrent") ?: 1
    // The most it may be set to: a managed runner's memory ceiling, which the server lowers anything above to; else 64.
    val ceiling = runner.int("maxConcurrentCeiling")?.takeIf { it >= 1 } ?: 64
    // Max Concurrent's dialog, and the number it holds while open.
    var editing by remember(id) { mutableStateOf(false) }
    var draft by remember(id) { mutableIntStateOf(serverMax) }
    val scope = rememberCoroutineScope()
    val capacity = RunnerPage.capacity(runner, now, l10n)
    if (editing) AlertDialog(onDismissRequest = { editing = false }, title = { Text(l10n.t(Settings.runnerMaxConcurrent)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(l10n.t(Settings.runnerMaxConcurrentHint), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                capacity?.takeIf { it.queued > 0 }?.let {
                    Text(buildAnnotatedString {
                        append(l10n.t(Settings.runnerRunningNow, mapOf("active" to it.active)))
                        append(l10n.t(Settings.runnerLineSeparator))
                        withStyle(SpanStyle(color = Ink.amber)) { append(RunnerCopy.queuedCount(it.queued, l10n = l10n)) }
                    }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // The glyph carries the words, so TalkBack says them alone, not "…, minus".
                    TextButton(onClick = { draft -= 1 }, enabled = draft > 1) {
                        Text("−", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Settings.runnerMaxConcurrentDecrease) })
                    }
                    Text("$draft", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 12.dp))
                    TextButton(onClick = { draft += 1 }, enabled = draft < ceiling) {
                        Text("+", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Settings.runnerMaxConcurrentIncrease) })
                    }
                }
            }
        },
        confirmButton = {
            TextButton({
                editing = false
                val value = draft
                if (value != serverMax) scope.launch {
                    model.press { api.patch("runners/$id", buildJsonObject { put("maxConcurrent", value) }) }?.let(notice::show)
                }
            }) { Text(l10n.t(Common.save)) }
        },
        dismissButton = { TextButton({ editing = false }) { Text(l10n.t(Common.cancel)) } })
    FormSection(l10n.t(Settings.runnerCapacity), footer = l10n.t(Settings.runnerCapacityFooter)) {
        // A meter, as Disk is: the name, `3 of 16 running` and Edit on a line, a bar of the slots taken across the row under them
        // (online only), amber once all are. Edit opens the dialog that changes the limit.
        val slots = capacity?.let { it.active to it.max }
        Column(Modifier.padding(bottom = if (slots != null) 8.dp else 0.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(l10n.t(Settings.runnerMaxConcurrent), Modifier.weight(1f))
                val reading = capacity?.let { c ->
                    buildAnnotatedString {
                        append(RunnerCopy.runningOf(c.active, c.max, l10n = l10n))
                        if (c.queued > 0) {
                            append(l10n.t(Settings.runnerLineSeparator))
                            withStyle(SpanStyle(color = Ink.amber)) { append(RunnerCopy.queuedCount(c.queued, l10n = l10n)) }
                        }
                    }
                }
                Text(reading ?: AnnotatedString("$serverMax"), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                // The limit is an admin's to change. No padding after Edit, so it ends where the bar under it does.
                if (LocalAccounts.current.manages) TextButton({ draft = minOf(serverMax, ceiling); editing = true },
                    Modifier.semantics { contentDescription = "${l10n.t(Settings.runnerEdit)} ${l10n.t(Settings.runnerMaxConcurrent)}" },
                    contentPadding = PaddingValues(start = 12.dp)) { Text(l10n.t(Settings.runnerEdit)) }
            }
            capacity?.let { c ->
                Gauge(c.runFraction, c.queuedFraction, if (c.active >= c.max) Ink.amber else MaterialTheme.colorScheme.primary, height = 7.dp)
                c.holdNote?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.amber, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        }
        capacity?.landingJobs?.let { jobs ->
            HorizontalDivider()
            Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(l10n.t(Settings.runnerLandingJobs), Modifier.weight(1f))
                    Text(buildAnnotatedString {
                        append(RunnerCopy.runningOf(jobs.running, jobs.max, l10n = l10n))
                        if (jobs.queued > 0) { append(l10n.t(Settings.runnerLineSeparator)); withStyle(SpanStyle(color = Ink.amber)) { append(RunnerCopy.queuedCount(jobs.queued, l10n = l10n)) } }
                    }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
                Gauge(if (jobs.max > 0) (jobs.running.toFloat() / jobs.max).coerceIn(0f, 1f) else 0f, 0f,
                    if (jobs.full) Ink.amber else MaterialTheme.colorScheme.primary, height = 7.dp)
            }
        }
        HorizontalDivider()
        var expanded by remember { mutableStateOf(false) }
        val current = RunnerPage.keepFreeValue(runner.int("minFreeDiskMb"))
        Box {
            Row(Modifier.fillMaxWidth().clickable(role = Role.DropdownList) { expanded = true }.padding(vertical = 10.dp)) {
                Text(l10n.t(Settings.runnerKeepFree), Modifier.weight(1f)); Text(RunnerPage.keepFreeLabel(current, l10n = l10n), color = Ink.muted)
            }
            OrbitDropdownMenu(expanded, { expanded = false }) {
                RunnerPage.keepFreeChoices(current, l10n = l10n).forEach { (mb, label) ->
                    DropdownMenuItem(text = { Text(label) }, trailingIcon = if (mb == current) { { Text("✓") } } else null, onClick = {
                        expanded = false
                        if (mb != current) scope.launch {
                            model.press { api.patch("runners/$id", buildJsonObject { put("minFreeDiskMb", mb?.let(::JsonPrimitive) ?: JsonNull) }) }?.let(notice::show)
                        }
                    })
                }
            }
        }
    }
}

/** RunnerEngineRow: its version and where its sign-ins stand, a failed update that has become its problem, Sign In when a
 * login it needs is out (or, for an Antigravity that can't sign in with Google here, why not), and one quota window — with
 * several accounts, that of the account a new session starts on, named. Claude Code on a machine blocked for the Claude region says
 * Region not supported, reads no usage and names no next account, and offers Check Again in Sign In's place: a press of its own. */
@Composable
private fun EngineRow(runner: JsonObject, health: JsonObject, offline: Boolean, now: Long, manages: Boolean, signsIn: Boolean, checking: Boolean, checkAgain: () -> Unit,
                      dismissing: Boolean, dismiss: () -> Unit, addKey: () -> Unit, open: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val engine = health.text("engine")
    val installed = health.bool("installed") == true
    val status = RunnerPage.engineStatus(health, runner, l10n = l10n)
    // Kimi's site after its version while it has the one login: `2.1.1 · kimi.ai`.
    val version = if (installed) listOfNotNull(RunnerPage.engineVersion(health.str("version")), RunnerPage.engineSite(health))
        .takeIf { it.isNotEmpty() }?.joinToString(l10n.t(Settings.runnerLineSeparator)) else null
    val hint = RunnerPage.signInHint(runner, engine, l10n = l10n)
    val next = RunnerPage.engineNextAccount(runner, engine, now, l10n = l10n)
    // Cursor CLI on a runner too old for it, a platform it doesn't run on or a build other than the pinned one: the row says what
    // fixes it (iOS 2's four states). Its page installs a missing build, or puts the pinned one back.
    val cursor = if (engine == ProviderEngines.CURSOR) CursorRuntime.state(runner) else null
    val cursorHint = cursor?.takeIf { it.blocksRow }?.let { CursorRuntime.hint(it, health, l10n) }
    // An engine the machine lacks opens its page where that page installs it (MachinesAndModels.installsFromPage).
    val opens = installed || manages && (cursor == CursorRuntime.RunnerState.NOT_INSTALLED || (cursor == null && MachinesAndModels.installsFromPage(runner, engine)))
    Row(Modifier.fillMaxWidth().clickable(enabled = opens, role = Role.Button, onClick = open).padding(vertical = 8.dp)
        .testTag("engine-row:$engine"), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(RunnerPage.engineName(engine))
            Text(buildAnnotatedString {
                append(version.orEmpty())
                status?.let { (text, tone) ->
                    if (version != null) append(l10n.t(Settings.runnerLineSeparator))
                    if (tone == "muted") append(text) else withStyle(SpanStyle(color = Ink.tone(tone))) { append(text) }
                }
            }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            RunnerPage.updateFailedLine(health, now, dismissed = RunnerPage.engineUpdateDismissedFor(runner, engine), l10n = l10n)?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.amber)
                // Until the next release: only a warning against a known latest has one to wait for.
                if (manages && RunnerPage.offersUpdateDismiss(runner, engine, now)) DismissWarningLink(l10n.t(Settings.runnerEngineUpdateDismiss), "engine-row:$engine:dismiss",
                    enabled = !dismissing, onClick = dismiss)
            }
            cursorHint?.let { Text(it, Modifier.testTag("cursor-state-hint"), style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
            if (RunnerPage.claudeRegionBlocked(runner, engine)) Box(Modifier.testTag("engine-row:$engine:check-again")) {
                if (manages) AttentionButton(ClaudeRegionCopy.checkAgainTitle(l10n = l10n), enabled = !offline && !checking, onClick = checkAgain)
            }
            // DeepSeek Harness runs on the account's DeepSeek keys: where it is ready, Add key opens the web's form for one. The keys are
            // the account's, so an offline machine doesn't hold it.
            else if (manages && engine == ProviderEngines.DSH && status?.first == l10n.t(Settings.runnerEngineUsesApiKeys)) Box(Modifier.testTag("engine-row:dsh:add-key")) {
                // The API keys list's "+ Add key": a blue text link, not a filled press (provider-engine-decoupling board).
                TextButton(onClick = addKey, contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp)) {
                    Icon(painterResource(R.drawable.ic_plus), null, Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(l10n.t(Settings.runnerAddKey), style = MaterialTheme.typography.labelLarge)
                }
            }
            else if (hint != null) Text(hint, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            else if (signsIn && RunnerPage.needsSignIn(health, runner)) Text(l10n.t(Settings.runnerSignIn), Modifier.padding(top = 4.dp).clip(RoundedCornerShape(50))
                .background(if (offline) Ink.muted.copy(alpha = .1f) else MaterialTheme.colorScheme.primary.copy(alpha = .12f)).padding(horizontal = 14.dp, vertical = 6.dp),
                color = if (offline) Ink.muted else MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
            next?.let { Text(AccountCopy.next(it, l10n = l10n), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
            val windows = RunnerPage.engineWindows(runner, engine, now)
            if (windows.isNotEmpty()) Column(Modifier.padding(top = if (next == null) 8.dp else 4.dp)) {
                headedUsageRows(windows, engine).forEach { UsageWindowRow(it, RunnerPage.resetsLine(it, now, l10n = l10n), withGroup = true) }
            }
        }
        if (opens) Chevron()
    }
}

@Composable
private fun WorkspaceRow(workspace: JsonObject, running: Int, isolation: @Composable () -> Unit = {}, open: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(workspace.text("name"), maxLines = 1)
            RunnerPage.workspaceLine(workspace, l10n = l10n).takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.muted, maxLines = 1) }
        }
        if (running > 0) Text(RunnerCopy.workspaceRunning(running, l10n = l10n), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
        // Worktree isolation, switched here as on web's runner page (board 04's dialogs say what it means for the main checkout).
        isolation()
        Chevron()
    }
}

/** RunnerNamePage: the alias, saved on Done or when the page goes; empty uses the machine's name. */
@Composable
private fun RunnerNamePage(api: ManagementApi, id: String, revision: Long, back: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val model = remember(api, l10n) { RunnersModel(api, l10n) }
    LaunchedEffect(model, revision) { model.load() }
    val runner = model.runner(id)
    if (runner == null) { if (model.loaded) RunnerGone(l10n.t(Settings.runnerAboutName)); return }
    var name by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var seeded by rememberSaveable(id) { mutableStateOf<String?>(null) }
    LaunchedEffect(runner) { if (name == null) RunnerPage.displayName(runner, l10n = l10n).let { name = it; seeded = it } }
    val current by rememberUpdatedState(RunnerPage.displayName(runner, l10n = l10n))
    var saved by remember { mutableStateOf(false) }
    fun save() {
        // The field's own state, not a copy made at the last composition: a page that goes right after a keystroke
        // is disposed before it recomposes.
        val typed = name?.trim() ?: return
        // Only what was typed here goes out. iOS sends any difference from the live name (RunnerNamePage.save), which
        // writes an untouched field back over a rename made elsewhere while the page was open.
        if (saved || typed == seeded?.trim() || typed == current) return
        saved = true
        api.background.launch { try { api.patch("runners/$id", buildJsonObject { put("displayName", typed) }) } catch (_: Exception) { } }
    }
    // Leaving saves; a rotation does not leave.
    val activity = LocalActivity.current
    DisposableEffect(id) { onDispose { if (activity?.isChangingConfigurations != true) save() } }
    // The name an empty field falls back to: Orbit Cloud for the managed runner, else its machine name.
    val machine = RunnerPage.nameOf(runner.text("id"), runner.text("name"), null, managed = runner.bool("managed"), l10n = l10n)
    Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(name.orEmpty(), { name = it }, Modifier.fillMaxWidth(), placeholder = { Text(machine) }, singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { save(); back() }))
        Text(l10n.t(Projects.machineRenameHint, mapOf("machine" to machine)), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
    }
}

/** The sign-in card that is open is a member's first of an engine on a team's runner, which names no account. */
private const val OWN_SIGN_IN = "own"

/** RunnerEnginePage: one engine CLI on one runner, every account it is signed into, and their sign-ins. */
@Composable
private fun RunnerEnginePage(api: ManagementApi, id: String, engine: String, revision: Long, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val model = remember(api, l10n) { RunnersModel(api, l10n) }
    val resumed = rememberResumed()
    val now = rememberNow(10_000)
    val scope = rememberCoroutineScope()
    val notice = remember { Notice() }
    // On a team's runner a member has accounts of their own, and none is Default, the machine's own login. A viewer can only sign out.
    val who = LocalAccounts.current
    val team = who.team != null
    val manages = who.manages
    val signsIn = who.role >= AccountRole.MEMBER
    LaunchedEffect(model, revision, resumed) {
        if (!resumed) return@LaunchedEffect
        model.load()
        // A sign-in lands on the machine's next check-in: read it again while the page is up.
        while (true) { delay(10_000); model.load() }
    }
    val runner = model.runner(id)
    if (runner == null) { if (model.loaded) RunnerGone(RunnerPage.engineName(engine)); return }
    if (TeamMachines.isShared(runner)) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            TeamMachineEngines(api, runner, onlyEngine = engine)
        }
        return
    }
    val health = RunnerPage.engines(runner, model.runners).firstOrNull { it.str("engine") == engine }
    val offline = RunnerPage.isOffline(runner, now)
    // Cursor CLI: what this runner can do with it at all, before any account (iOS 2).
    val cursor = if (engine == ProviderEngines.CURSOR) CursorRuntime.state(runner) else null
    // Whose sign-in card is open: an account's id, or "+" for a new one. One at a time: the runner runs one relay at a time.
    var signingIn by remember(id, engine) { mutableStateOf<String?>(null) }
    // The account whose card said its sign-in landed: the card folds back once the runner reports it signed in too.
    var landedHere by remember(id, engine) { mutableStateOf<String?>(null) }
    var renaming by remember { mutableStateOf<RunnerPage.AccountLine?>(null) }
    var removing by remember { mutableStateOf<RunnerPage.AccountLine?>(null) }
    var pausing by remember { mutableStateOf<RunnerPage.AccountLine?>(null) }
    // Set as default (Claude Code, added accounts): the runner swaps that login with the one in ~/.claude, after any turn in progress on
    // either account ends. One swap per runner at a time; busy from the press until the list says where it stands.
    var settingDefault by remember { mutableStateOf<RunnerPage.AccountLine?>(null) }
    var swapPressing by remember(id, engine) { mutableStateOf(false) }
    // Default's Sign out…: the first question, then — once the runner refuses over sessions running on Default — the second, which resends
    // with force. [signOutSent] is this page's own request awaiting the runner's word in the list's `accountRemove`.
    var signingOut by remember { mutableStateOf<RunnerPage.AccountLine?>(null) }
    var forcingSignOut by remember { mutableStateOf<RunnerPage.AccountLine?>(null) }
    var signOutSent by remember(id, engine) { mutableStateOf(false) }
    fun show(failure: String?) { failure?.let(notice::show) }
    fun closeSignIn() { signingIn = null; landedHere = null; scope.launch { model.load() } }
    // Said for a moment, then read again now rather than on the next pass.
    fun landed(account: String) = scope.launch { delay(1_500); landedHere = account; model.load() }
    suspend fun pause(line: RunnerPage.AccountLine, minutes: Int?) = model.press {
        api.post("runners/$id/accounts/$engine/${line.id}/pause", buildJsonObject { put("durationMinutes", minutes?.let(::JsonPrimitive) ?: JsonNull) })
    }
    // Use again brings a removed Default back: Orbit's own record, as its removal is, so it works with the runner offline. Busy until the
    // list carries Default back and its line goes.
    var restoring by remember(id, engine) { mutableStateOf(false) }
    fun useAgain(name: String) = scope.launch {
        restoring = true
        model.press { api.post("runners/$id/accounts/$engine/default/restore") }?.let { notice.show("${RunnerAccountCopy.useAgainFailed(name, l10n = l10n)} — $it") }
        restoring = false
    }
    fun install() = scope.launch { show(model.press { api.post("runners/$id/install", buildJsonObject { put("engine", engine) }) }) }
    // Fix with an agent on a failed install: the session starts at once and the page stays; its line links to it.
    fun fixInstall() = scope.launch { show(model.fixWithAgent(id, "installFailed", engine, null)) }
    fun openSession(session: String) = open(OrbitRoute(Destination.SESSION, session, origin = Origin.LINK))
    // Dismiss until the next release, as the machine page's card and row do.
    val dismissed = RunnerPage.engineUpdateDismissedFor(runner, engine)
    var dismissing by remember(id, engine) { mutableStateOf(false) }
    fun dismissUpdateWarning() = scope.launch {
        dismissing = true
        model.press { api.post(RunnerPage.updateDismissPath(id, engine)) }?.let { notice.show("${l10n.t(Settings.runnerEngineUpdateDismissFailed)} — $it") }
        dismissing = false
    }
    // A machine blocked for the Claude region keeps Claude Code's accounts as they are, each saying its sign-in alone, and offers Check
    // Again in Add Account's place (board 03): no Claude sign-in starts there.
    val regionBlocked = RunnerPage.claudeRegionBlocked(runner, engine)
    fun checkRegion() = scope.launch { model.checkRegion(id)?.let { notice.show("${ClaudeRegionCopy.checkFailed(l10n = l10n)} — $it") } }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
            Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(RunnerPage.engineName(engine), style = MaterialTheme.typography.titleMedium)
                // A Cursor CLI this runner can't run says so in its own section below, not as "Not installed".
                if (cursor?.blocksRow != true || health?.bool("installed") == true) Text(buildAnnotatedString {
                    if (health?.bool("installed") != true) append(l10n.t(Settings.runnerEngineNotInstalled)) else {
                        val version = RunnerPage.engineVersion(health.str("version"))
                        append(version.orEmpty())
                        // Cursor CLI's build is the one Orbit pins, which its note says (`pinned · checked 6m ago`).
                        RunnerPage.updateNoteOf(health.obj("update"), now, pinned = engine == ProviderEngines.CURSOR, dismissed = dismissed, l10n = l10n)?.let { (tone, text) ->
                            if (version != null) append(l10n.t(Settings.runnerLineSeparator))
                            if (tone == "warn") withStyle(SpanStyle(color = Ink.amber)) { append(text) } else append(text)
                        }
                    }
                    // The head says so in the machine page's own words for the row.
                    if (regionBlocked) {
                        if (length > 0) append(l10n.t(Settings.runnerLineSeparator))
                        withStyle(SpanStyle(color = Ink.amber)) { append(ClaudeRegionCopy.notSupported(l10n = l10n)) }
                    }
                }, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                health?.let { RunnerPage.updateFailedLine(it, now, dismissed = dismissed, l10n = l10n) }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Ink.amber) }
                // Until the next release: only a warning against a known latest has one to wait for.
                if (manages && RunnerPage.offersUpdateDismiss(runner, engine, now)) DismissWarningLink(l10n.t(Settings.runnerEngineUpdateDismiss), "engine-page:dismiss",
                    enabled = !dismissing) { dismissUpdateWarning() }
                // DeepSeek Harness signs nothing in here: each session runs on the DeepSeek key it was started with (board 1 ⑥).
                if (engine == ProviderEngines.DSH && health != null) RunnerPage.dshStatus(health, runner, l10n = l10n).let { (text, _) ->
                    Text(if (text == l10n.t(Settings.runnerEngineUsesApiKeys)) l10n.t(Settings.runnerDshReady) else text, Modifier.testTag("dsh-engine-status"),
                        style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
            }
            if (engine == DshRuntime.ENGINE) AdminsPart { DshInstallSection(runner, offline) { install() } }
            // A Cursor CLI this runner can't run says why and what fixes it, and nothing signs in until it can.
            if (cursor != null && cursor.blocksRow) AdminsPart { CursorStateSection(runner, cursor, health, offline) { install() } }
            else if (health != null && health.bool("installed") == true && RunnerPage.isLoginEngine(engine)) {
                // Every Google sign-in on the page starts above this footer, so Google's terms are said here, once.
                val terms = engine == "antigravity" && RunnerPage.antigravityCanSignIn(runner)
                val regionNote = if (regionBlocked) RunnerPage.claudeRegionNote(runner, now, l10n = l10n) else null
                FormSection(RunnerPage.accountsTitle(runner, engine, l10n = l10n), footer = when {
                    terms || regionNote != null -> null
                    offline -> l10n.t(Settings.runnerEnginesOfflineFooter)
                    else -> TeamMachines.SIGN_INS_NOTE.takeIf { team }
                },
                    footerContent = when {
                        regionNote != null -> { { ClaudeRegionNote(regionNote, offline) } }
                        terms -> { {
                            GoogleSignInTerms()
                            if (offline) FooterText(l10n.t(Settings.runnerEnginesOfflineFooter)) else if (team) FooterText(TeamMachines.SIGN_INS_NOTE)
                        } }
                        else -> null
                    }) {
                    val alone = health.list("accounts").size < 2
                    val lines = RunnerPage.accountLines(health, EngineAccounts.usage(engine, runner), l10n = l10n)
                        .filterNot { team && it.isDefault && RunnerPage.keepsAccounts(engine) }
                        // The account the sign-in open below makes is that card's until it is in.
                        .filterNot { signingIn == OWN_SIGN_IN && it.auth != "yes" }
                    lines.forEachIndexed { index, line ->
                        if (index > 0) HorizontalDivider()
                        AccountRow(api, runner, engine, line, offline, now, signingIn == line.id, next = (!team || lines.size > 1) && RunnerPage.marksNext(runner, engine, line.id, now),
                            canPause = RunnerPage.keepsAccounts(engine) && health.list("accounts").any { it.str("id") == line.id }, alone = alone && !team, signsIn = signsIn,
                            regionBlocked = regionBlocked,
                            removable = RunnerPage.offersRemove(runner, health, line),
                            foldsBack = signingIn == line.id && landedHere == line.id && line.auth == "yes" && RunnerPage.loginExpiresLine(line, now, l10n = l10n) == null,
                            signIn = { signingIn = line.id }, close = ::closeSignIn, landed = { landed(line.id) },
                            rename = { renaming = line }, remove = { removing = line }, pause = { pausing = line },
                            signOut = if (RunnerPage.offersSignOut(engine, line, runner, team)) { { signingOut = line } } else null,
                            setDefault = if (!team && RunnerPage.offersSetDefault(engine, line)) { { settingDefault = line } } else null,
                            setDefaultBlocked = RunnerPage.setDefaultBlocked(runner, offline, swapPressing, l10n = l10n),
                            resume = { scope.launch { show(pause(line, null)) } }, openSession = ::openSession)
                    }
                    // A Default removed from Orbit ends the accounts that remain, with the way back.
                    RunnerPage.removedDefault(health)?.takeIf { !team && RunnerPage.removedDefaultShown(it) }?.let { removed ->
                        HorizontalDivider()
                        RemovedDefaultRow(RunnerPage.removedDefaultLine(removed, l10n = l10n), busy = restoring) { useAgain(RunnerPage.removedDefaultName(removed, l10n = l10n)) }
                    }
                    // The first of a member's own: it names no account, and the server makes them one under their name.
                    val first = team && RunnerPage.keepsAccounts(engine) && (lines.isEmpty() || signingIn == OWN_SIGN_IN)
                    if (first && lines.any { it.auth == "yes" } && landedHere == OWN_SIGN_IN) LaunchedEffect(Unit) { closeSignIn() }
                    if (regionBlocked) {
                        if (lines.isEmpty() && !manages) Text(ClaudeRegionCopy.notSupported(l10n = l10n), Modifier.padding(vertical = 8.dp), color = Ink.muted)
                        else if (manages) HorizontalDivider()
                        if (manages) TextButton(onClick = { checkRegion() }, enabled = !offline && id !in model.regionChecking,
                            modifier = Modifier.testTag("engine-page:check-again")) { Text(ClaudeRegionCopy.checkAgainTitle(l10n = l10n)) }
                    } else if (first && RunnerPage.canSignIn(runner, engine)) {
                        if (lines.isNotEmpty()) HorizontalDivider()
                        when {
                            signingIn == OWN_SIGN_IN -> RunnerSignInCard(api, runner, engine, autoStart = true, onClose = ::closeSignIn, onSignedIn = { landed(OWN_SIGN_IN) })
                            signsIn -> OutlinedButton(onClick = { signingIn = OWN_SIGN_IN }, Modifier.padding(vertical = 8.dp).testTag("own-sign-in"),
                                enabled = !offline) { Text(l10n.t(Settings.runnerSignIn)) }
                            else -> Text(l10n.t(Settings.runnerEngineSignedOut), Modifier.padding(vertical = 8.dp), color = Ink.muted)
                        }
                    } else if (signsIn && RunnerPage.canAddAccount(runner, engine)) {
                        HorizontalDivider()
                        AddAccountRow(api, model, runner, engine, health, offline, adding = signingIn == "+", start = { signingIn = "+" },
                            close = ::closeSignIn, show = ::show)
                    } else RunnerPage.signInHint(runner, engine, l10n = l10n)?.let { hint ->
                        HorizontalDivider()
                        Text(hint, Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                    }
                }
            }
            // An engine the machine lacks — a sign-in engine, or OpenCode (A07-15 ②) — is installed from here, as the web's engine row
            // installs it (iOS 5e75edbde).
            else if (!manages) Unit
            else if (RunnerPage.isLoginEngine(engine)) EngineInstallSection(runner, engine,
                MachinesAndModels.rowKind(MachinesAndModels.engineHealth(runner, engine), runner.obj("install"), engine),
                MachinesAndModels.installable(runner, engine), offline, ::install, model.agentFixPressing, ::fixInstall, ::openSession)
            else if (engine == ProviderEngines.OPENCODE) EngineInstallSection(runner, engine, MachinesAndModels.rowKind(health, runner.obj("install"), engine),
                MachinesAndModels.installsOpenCode(runner), offline, ::install, model.agentFixPressing, ::fixInstall, ::openSession)
            // Cursor CLI stays on the build Orbit pins, which a runner release moves: Update Engines Now has nothing to do for it.
            if (cursor != null) Text(if (offline) l10n.t(Settings.runnerEnginesOfflineFooter) else CursorCopy.engineFooter(l10n),
                Modifier.padding(horizontal = 16.dp, vertical = 12.dp).testTag("cursor-engine-footer"), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            else if (manages) FormSection(footer = when {
                offline -> l10n.t(Settings.runnerEnginesOfflineFooter)
                RunnerPage.isManaged(runner) -> if (engine == ProviderEngines.DSH) l10n.t(Settings.runnerDshManagedFooter) else l10n.t(Settings.runnerEnginesManagedFooter)
                engine == ProviderEngines.DSH -> l10n.t(Settings.runnerDshFooter)
                else -> l10n.t(Settings.runnerEnginesFooter)
            }) {
                TextButton(enabled = !offline && !RunnerPage.engineUpdateInFlight(runner.obj("install")), onClick = {
                    scope.launch { show(model.press { api.post("runners/$id/engine-update") }) }
                }) { Text(l10n.t(Settings.runnerUpdateEnginesNow)) }
                RunnerPage.updateRelayLines(runner.obj("install"), l10n = l10n).forEach { Text(it.text, style = MaterialTheme.typography.labelMedium, color = if (it.failed) Ink.red else Ink.muted) }
                // A failed line: an agent can be sent to fix it, under the report, as on an Install failed panel.
                RunnerPage.agentFixOnUpdate(runner, l10n = l10n)?.let { view ->
                    Column(Modifier.padding(bottom = 8.dp)) {
                        AgentFixButton(view, "update-fix", model.agentFixPressing) {
                            scope.launch { show(model.fixWithAgent(id, "engineUpdateFailed", null, null)) }
                        }
                        AgentFixLine(view, "update-fix:line", ::openSession)
                    }
                }
            }
            Spacer(Modifier.height(48.dp))
        }
        notice.Host(Modifier.align(Alignment.BottomCenter))
    }
    renaming?.let { line ->
        var draft by remember(line.id) { mutableStateOf(line.name) }
        AlertDialog(onDismissRequest = { renaming = null }, title = { Text(l10n.t(Projects.runnerAccountRenameTitle)) }, text = {
            OutlinedTextField(draft, { draft = it }, placeholder = { Text(if (line.isDefault) l10n.t(Projects.runnerAccountDefault) else l10n.t(Settings.name)) }, singleLine = true)
        }, confirmButton = { TextButton(onClick = {
            renaming = null
            // The session rename's rules: trimmed, and an empty or unchanged name changes nothing.
            val name = draft.trim()
            if (name.isNotEmpty() && name != line.name) scope.launch {
                show(model.press { api.patch("runners/$id/accounts/$engine/${line.id}", buildJsonObject { put("name", name) }) })
            }
        }) { Text(l10n.t(Common.save)) } }, dismissButton = { TextButton(onClick = { renaming = null }) { Text(l10n.t(Common.cancel)) } })
    }
    removing?.let { line ->
        // Default's removal is Orbit's own: the same DELETE, answered at once, or refused in the server's words with no other account.
        val question = health?.let { RunnerPage.removeQuestion(runner, it, line, l10n = l10n) }
            ?.let { if (team) it.first to TeamMachines.removeDetail(RunnerPage.displayName(runner, l10n = l10n)) else it }
        if (question != null) AlertDialog(onDismissRequest = { removing = null }, title = { Text(question.first) }, text = { Text(question.second) },
            confirmButton = { TextButton(onClick = { removing = null; scope.launch {
                try {
                    val state = api.delete("runners/$id/accounts/$engine/${line.id}") as? JsonObject
                    model.load()
                    if (state?.str("status") == "failed") show(state.str("message"))
                } catch (e: CancellationException) { throw e } catch (e: Exception) { show(personalFailure(e)) }
            } }) { Text(l10n.t(Settings.poolRemove), color = Ink.red) } },
            dismissButton = { TextButton(onClick = { removing = null }) { Text(l10n.t(Common.cancel)) } })
    }
    settingDefault?.let { line ->
        val question = health?.let { RunnerPage.setDefaultQuestion(runner, it, line, l10n = l10n) }
        if (question != null) AlertDialog(onDismissRequest = { settingDefault = null }, title = { Text(question.first) }, text = { Text(question.second) },
            confirmButton = { TextButton(onClick = { settingDefault = null; scope.launch {
                swapPressing = true
                model.press { api.post("runners/$id/accounts/$engine/${line.id}/set-default") }?.let {
                    notice.show("${RunnerAccountCopy.setDefaultFailed(line.name, l10n = l10n)} — $it")
                    model.load()
                }
                swapPressing = false
            } }) { Text(RunnerAccountCopy.setDefaultConfirm(l10n = l10n)) } },
            dismissButton = { TextButton(onClick = { settingDefault = null }) { Text(l10n.t(Common.cancel)) } })
    }
    // The runner's word on this page's own sign-out: sessions running on Default raise the second question; any other end settles it.
    val signOutState = runner.obj("accountRemove")
    LaunchedEffect(signOutState) {
        if (!signOutSent || signOutState == null || signOutState.str("engine") != engine || signOutState.str("account") != "default" ||
            signOutState.str("status") == "pending") return@LaunchedEffect
        signOutSent = false
        if (signOutState.str("status") == "failed" && RunnerPage.inUseSessions(signOutState, engine, "default").isNotEmpty()) {
            forcingSignOut = health?.let { RunnerPage.accountLines(it, EngineAccounts.usage(engine, runner), l10n = l10n) }?.firstOrNull { it.isDefault }
        }
    }
    fun signOut(line: RunnerPage.AccountLine, force: Boolean) = scope.launch {
        signOutSent = true
        model.press { api.post("runners/$id/accounts/$engine/default/sign-out", buildJsonObject { put("force", force) }) }?.let {
            signOutSent = false
            notice.show("${RunnerAccountCopy.defaultSignOutFailed(if (team) RunnerPage.engineName(engine) else line.name, l10n = l10n)} — $it")
        }
    }
    signingOut?.let { line ->
        val question = if (!team) RunnerPage.signOutQuestion(runner, engine, line, l10n = l10n)
            else RunnerAccountCopy.defaultSignOutTitle(RunnerPage.engineName(engine), l10n = l10n) to TeamMachines.removeDetail(RunnerPage.displayName(runner, l10n = l10n))
        AlertDialog(onDismissRequest = { signingOut = null }, title = { Text(question.first) }, text = { Text(question.second) },
            confirmButton = { TextButton(onClick = { signingOut = null; signOut(line, false) }, modifier = Modifier.testTag("sign-out-confirm")) {
                Text(RunnerAccountCopy.defaultSignOutConfirm(l10n = l10n), color = Ink.red) } },
            dismissButton = { TextButton(onClick = { signingOut = null }) { Text(l10n.t(Common.cancel)) } })
    }
    forcingSignOut?.let { line ->
        val count = RunnerPage.inUseSessions(runner.obj("accountRemove"), engine, line.id).size
        val question = RunnerPage.signOutAgainQuestion(if (team) line.copy(name = RunnerPage.engineName(engine)) else line, count, l10n = l10n)
        AlertDialog(onDismissRequest = { forcingSignOut = null }, title = { Text(question.first) }, text = { Text(question.second) },
            confirmButton = { TextButton(onClick = { forcingSignOut = null; signOut(line, true) }, modifier = Modifier.testTag("sign-out-force")) {
                Text(RunnerAccountCopy.defaultSignOutConfirm(l10n = l10n), color = Ink.red) } },
            dismissButton = { TextButton(onClick = { forcingSignOut = null }) { Text(l10n.t(Common.cancel)) } })
    }
    pausing?.let { line -> AccountPauseDialog(line.name, l10n.t(Projects.runnerAccountPauseScope), RunnerPage.accountWindows(runner, engine, line.id, System.currentTimeMillis()), onDismiss = { pausing = null }) { minutes -> pause(line, minutes) } }
}

/** An engine the machine doesn't have, installed from its page as the web's engine row installs it (iOS RunnerEnginePage
 * `installSection`): Install, or Retry after an install that failed, Installing… while one runs, and the relay's own words. Nothing for an
 * engine it has, or for an Antigravity this runner can't run at all ([installable]). */
@Composable
private fun EngineInstallSection(runner: JsonObject, engine: String, kind: MachinesAndModels.RowKind, installable: Boolean, offline: Boolean,
                                 install: () -> Unit, fixPressing: Boolean, fix: () -> Unit, openSession: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    if (kind != MachinesAndModels.RowKind.INSTALLING && !installable) return
    val relay = runner.obj("install")
    FormSection {
        if (kind == MachinesAndModels.RowKind.INSTALLING) Text(MachinesAndModels.installing(l10n = l10n), Modifier.padding(vertical = 8.dp), color = Ink.muted)
        else TextButton(enabled = !offline && relay?.str("status") !in setOf("pending", "installing"), onClick = install) {
            Text(if (kind == MachinesAndModels.RowKind.INSTALL_FAILED) MachinesAndModels.retry(l10n = l10n) else MachinesAndModels.install(engine, l10n = l10n))
        }
        relay?.takeIf { it.str("engine") == engine }?.str("message")?.takeIf { it.isNotEmpty() }?.let {
            Text(it, Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        }
        // A failed install: Fix with an agent after the machine's own words, with the line saying where the session starts or why not.
        if (kind == MachinesAndModels.RowKind.INSTALL_FAILED) RunnerPage.agentFixOnInstall(runner, engine, l10n = l10n)?.let { view ->
            Column(Modifier.padding(bottom = 8.dp)) {
                AgentFixButton(view, "install-fix:$engine", fixPressing, fix)
                AgentFixLine(view, "install-fix:$engine:line", openSession)
            }
        }
    }
}

/** A Cursor CLI this runner can't run at all (iOS 2's states): what it is and what fixes it — and, for a build other than the pinned
 * one, the press that puts the pinned one back, as Install puts a missing one there. A runner too old for it, or a platform its pinned
 * build doesn't run on, has nothing here to press. */
@Composable
private fun CursorStateSection(runner: JsonObject, state: CursorRuntime.RunnerState, health: JsonObject?, offline: Boolean, install: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val relay = runner.obj("install")
    FormSection {
        Text(state.label(l10n).orEmpty(), Modifier.padding(top = 8.dp).testTag("cursor-state"), color = Ink.amber, fontWeight = FontWeight.SemiBold)
        CursorRuntime.hint(state, health, l10n)?.let { Text(it, Modifier.padding(vertical = 6.dp), style = MaterialTheme.typography.bodySmall, color = Ink.muted) }
        if (state == CursorRuntime.RunnerState.UNSUPPORTED_VERSION) {
            val installing = relay?.str("engine") == ProviderEngines.CURSOR && relay.str("status") in setOf("pending", "installing")
            if (installing) Text(MachinesAndModels.installing(l10n = l10n), Modifier.padding(vertical = 8.dp), color = Ink.muted)
            else TextButton(enabled = !offline && relay?.str("status") !in setOf("pending", "installing"), onClick = install) { Text(CursorCopy.reinstall(l10n)) }
            relay?.takeIf { it.str("engine") == ProviderEngines.CURSOR }?.str("message")?.takeIf { it.isNotEmpty() }?.let {
                Text(it, Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
        }
    }
}

/**
 * One account: its name — NEXT beside it where a new session starts on it ([next]) — and where it lives, where it stands,
 * its windows — a login about to lapse, a pause, what being signed out costs — and its way (back) in where it is out. Its
 * presses are its ⋯ menu's (the swipe iOS gives it): Rename…, Sign In Again, Pause… or Resume Now and Change Duration…,
 * Set as default on an added Claude Code account ([setDefault]), Remove… where it is [removable] — an added one, and Default
 * while another account stays. None reach an offline machine but
 * Rename…, the pause and Default's Remove…, which Orbit keeps.
 */
@Composable
private fun AccountRow(api: ManagementApi, runner: JsonObject, engine: String, line: RunnerPage.AccountLine, offline: Boolean, now: Long,
                       signingIn: Boolean, next: Boolean, canPause: Boolean, alone: Boolean, removable: Boolean, foldsBack: Boolean, signIn: () -> Unit,
                       close: () -> Unit, landed: () -> Unit, rename: () -> Unit, remove: () -> Unit, pause: () -> Unit, resume: () -> Unit,
                       openSession: (String) -> Unit, regionBlocked: Boolean = false, setDefault: (() -> Unit)? = null,
                       setDefaultBlocked: String? = null, signOut: (() -> Unit)? = null, signsIn: Boolean = true) {
    val l10n = LocalOrbitL10n.current
    val windows = RunnerPage.accountWindows(runner, engine, line.id, now)
    val removal = RunnerPage.removal(runner.obj("accountRemove"), engine, line.id)
    val paused = RunnerPage.isPaused(line.pausedUntil, now)
    val canSignIn = signsIn && RunnerPage.canSignIn(runner, engine)
    val signInBlocked = offline || removal?.first == true
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(foldsBack) { if (foldsBack) close() }
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                // Where Automatic starts the next session: the account pools' mark for the same thing.
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(line.name, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.titleMedium)
                    if (next) Chip(l10n.t(Settings.poolChipNext))
                }
                // What doesn't fit goes from the middle: a Kimi account's site leads the line, and the directory's last part
                // is what tells two accounts apart.
                line.subtitle?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.muted, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }
            }
            // A Cursor CLI account a turn met Cursor's usage limit on is spent until its included usage resets, which no reading says.
            val spent = if (engine == ProviderEngines.CURSOR && line.auth == "yes") RunnerPage.cursorSpent(runner, line.id, now) else null
            if (spent != null) Text(CursorCopy.spent(spent.resetsAt?.let { RunnerPage.resetsWhen(it, now, l10n = l10n) }, l10n), Modifier.testTag("cursor-spent"),
                style = MaterialTheme.typography.bodySmall, color = Ink.amber)
            else RunnerPage.authStatus(line.auth, l10n = l10n)?.let { (text, tone) -> Text(text, style = MaterialTheme.typography.bodySmall, color = Ink.tone(tone)) }
            Box {
                TextButton(onClick = { menu = true }) { Text("⋯", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Settings.moreForItem, mapOf("title" to line.name)) }) }
                OrbitDropdownMenu(menu, { menu = false }) {
                    if (signsIn) DropdownMenuItem(text = { Text(AccountCopy.rename(l10n = l10n)) }, onClick = { menu = false; rename() })
                    if (line.auth == "yes" && !line.envKey && canSignIn) DropdownMenuItem(text = { Text(AccountCopy.signInAgain(l10n = l10n)) },
                        enabled = !signInBlocked, onClick = { menu = false; signIn() })
                    if (canPause && signsIn) {
                        if (paused) {
                            DropdownMenuItem(text = { Text(AccountCopy.resumeNow(l10n = l10n)) }, onClick = { menu = false; resume() })
                            DropdownMenuItem(text = { Text(AccountCopy.changeDuration(l10n = l10n)) }, onClick = { menu = false; pause() })
                        } else if (line.auth == "yes") DropdownMenuItem(text = { Text(AccountCopy.pause(l10n = l10n)) }, onClick = { menu = false; pause() })
                    }
                    // What it does under its name, or why it can't be chosen now.
                    if (setDefault != null) DropdownMenuItem(text = {
                        Column {
                            Text(RunnerAccountCopy.setDefault(l10n = l10n))
                            Text(setDefaultBlocked ?: RunnerAccountCopy.setDefaultHint(l10n = l10n), style = MaterialTheme.typography.labelSmall, color = Ink.muted)
                        }
                    }, enabled = setDefaultBlocked == null, modifier = Modifier.testTag("account-set-default"), onClick = { menu = false; setDefault() })
                    if (signOut != null) {
                        OrbitMenuDivider()
                        DropdownMenuItem(text = { Text(RunnerAccountCopy.defaultSignOut(l10n = l10n), color = if (RunnerPage.canSignOut(offline, removal?.first == true)) Ink.red else Ink.muted) },
                            enabled = RunnerPage.canSignOut(offline, removal?.first == true), modifier = Modifier.testTag("account-sign-out"),
                            onClick = { menu = false; signOut() })
                    }
                    if (removable) {
                        // Default comes off Orbit's list, not the machine: nothing goes to the runner, so it is offered offline too.
                        val enabled = line.isDefault || !offline
                        OrbitMenuDivider()
                        DropdownMenuItem(text = { Text(AccountCopy.remove(l10n = l10n), color = if (enabled) Ink.red else Ink.muted) }, enabled = enabled,
                            onClick = { menu = false; remove() })
                    }
                }
            }
        }
        if (windows.isNotEmpty()) headedUsageRows(windows, engine).forEach { UsageWindowRow(it, RunnerPage.resetsLine(it, now, l10n = l10n), withGroup = true) }
        else if (line.envKey) Text(AccountCopy.envKeyLine(l10n = l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        // Cursor reports no usage for this account, or only 0%, which is no reading (contract §11): under its plan's name, no number at
        // all rather than one Orbit made up (iOS 2 ③).
        else if (line.auth == "yes" && engine == ProviderEngines.CURSOR) Text(buildAnnotatedString {
            line.plan?.let { withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(CursorCopy.plan(it, l10n)) }; append(l10n.t(Settings.runnerLineSeparator)) }
            append(CursorRuntime.usageUnavailable(line.plan, l10n))
        }, Modifier.testTag("cursor-usage-unavailable"), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        // On a machine blocked for the Claude region an account says its sign-in alone: no quota is read there (web parity).
        else if (line.auth == "yes" && RunnerPage.reportsQuota(engine) && !regionBlocked) Text(
            if (RunnerPage.accountNoQuotaLimit(runner, engine, line.id)) l10n.t(Settings.runnerEngineNoQuotaLimit) else l10n.t(Settings.runnerEngineNoQuota),
            style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        // A login about to lapse, said before it does the way Claude Code says it, with the way to renew it beside it — but not where
        // nothing signs it in again.
        if (!signingIn && !regionBlocked && signsIn) RunnerPage.loginExpiresLine(line, now, l10n = l10n)?.let { expiring ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("⚠ $expiring", Modifier.weight(1f), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = Ink.amber)
                OutlinedButton(onClick = signIn, enabled = !signInBlocked) { Text(AccountCopy.renew(l10n = l10n)) }
            }
        }
        // Under way, and waiting on the sessions it moved to another account to leave this one.
        RunnerPage.movingLine(runner.obj("accountRemove"), engine, line.id, l10n = l10n)?.let {
            Text(it, Modifier.testTag("account-moving"), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        }
        // Becoming the Default: said under the account, as a removal's move is, until the swap is done.
        RunnerPage.settingDefaultLine(runner, line, l10n = l10n)?.let {
            Text(it, Modifier.testTag("account-setting-default"), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        }
        // The machine could not swap the logins, and put both back: its reason, as a refused removal's.
        RunnerPage.failedSwap(runner, line)?.let { failed ->
            Column(Modifier.testTag("account-swap-failed")) {
                Text(RunnerAccountCopy.setDefaultFailed(line.name, l10n = l10n), style = MaterialTheme.typography.labelMedium, color = Ink.red)
                failed.str("message")?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
                Text(RunnerAccountCopy.setDefaultUnchanged(l10n = l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
        }
        // Refused over sessions running in it: those sessions, each a way to it, in place of the machine's sentence.
        val inUse = RunnerPage.inUseSessions(runner.obj("accountRemove"), engine, line.id)
        if (line.isDefault && removal?.first == true && signOut != null) {
            Text(RunnerAccountCopy.defaultSigningOut(l10n = l10n), Modifier.testTag("account-signing-out"), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        }
        if (inUse.isNotEmpty() && !line.isDefault) AccountInUse(engine, inUse, openSession)
        else if (inUse.isNotEmpty()) Text(RunnerPage.signOutInUse(line.name, inUse.size, l10n = l10n), style = MaterialTheme.typography.labelMedium, color = Ink.red)
        else removal?.second?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
        // A refusal the provider stated, or runs that would not start: why Orbit passes over this account, with Check again.
        runner.text("id").takeIf { it.isNotEmpty() }?.let { AccountHealthLine(api, it, engine, line.id) }
        if (signingIn) RunnerSignInCard(api, runner, engine, account = line.signInAccount, autoStart = true, onClose = close, onSignedIn = landed)
        else {
            // Paused is the row's state; Resume and a new duration are its menu's.
            AccountPauseLine(line.pausedUntil)
            if (!regionBlocked) (RunnerPage.signedOutNote(line, alone, engine, l10n = l10n) ?: RunnerPage.keychainUnreadableNote(line, l10n = l10n))
                ?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
            // A Default on the machine's Gemini key is not signed in to Google: alone, it offers that sign-in; beside Google
            // accounts, Add Account is where another joins. An account signed in is signed in again from its menu.
            // Not where the Mac's Keychain is locked: a new sign-in would go into the same Keychain.
            if (canSignIn && (!line.envKey || alone) && line.auth != "yes" && !line.keychainUnreadable) OutlinedButton(onClick = signIn, enabled = !signInBlocked) {
                Text(if (line.envKey) AccountCopy.signInWithGoogle(l10n = l10n) else l10n.t(Settings.runnerSignIn))
            }
        }
    }
}

/** A removal refused over sessions running in the account: what to do, then each session — its dot, title, state and Open session. */
@Composable
private fun AccountInUse(engine: String, sessions: List<RunnerPage.InUseSession>, openSession: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.testTag("account-in-use")) {
        Text(RunnerPage.inUseHeading(engine, sessions.size, l10n = l10n), style = MaterialTheme.typography.labelMedium, color = Ink.red)
        sessions.forEach { session ->
            val (label, tone) = RunnerPage.inUseStatus(session.status, l10n = l10n)
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { openSession(session.id) }.padding(vertical = 6.dp)
                .testTag("account-in-use:${session.id}"), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.padding(end = 8.dp).size(6.dp).clip(CircleShape).background(Ink.tone(tone)))
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(RunnerPage.inUseTitle(session, l10n = l10n), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    label?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
                }
                Text(RunnerAccountCopy.inUseOpen(l10n = l10n), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

/** Where an engine's accounts end while its Default is removed from Orbit (web RemovedDefault): which one it is and where it lives on
 * the machine, which keeps it and its sign-in, and Use again, which brings it back. */
@Composable
private fun RemovedDefaultRow(line: String, busy: Boolean, useAgain: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("removed-default"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(line, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        OutlinedButton(onClick = useAgain, enabled = !busy) { Text(RunnerAccountCopy.useAgain(l10n = l10n)) }
    }
}

/** GoogleSignInTermsView: Google's terms, with the way to read them. */
@Composable
private fun GoogleSignInTerms() {
    val l10n = LocalOrbitL10n.current
    val uri = LocalUriHandler.current
    FooterText(AccountCopy.googleTermsWarning(l10n = l10n))
    Text(AccountCopy.googleTerms(l10n = l10n), Modifier.clickable(role = Role.Button) { runCatching { uri.openUri(AccountCopy.GOOGLE_TERMS_URL) } }
        .padding(vertical = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
}

@Composable
private fun FooterText(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** What a machine blocked for the Claude region says under its engines, on its page and on Claude Code's (OrbitKit ClaudeRegionNoteView,
 * board 03's group footnote, the web's note): why, and what still runs there, with Anthropic's Supported regions after it; then when it
 * was checked and where Claude's connection came out — and, offline, that nothing here can be pressed until it is back. */
@Composable
private fun ClaudeRegionNote(region: RunnerPage.RegionNote, offline: Boolean) {
    val l10n = LocalOrbitL10n.current
    val link = TextLinkStyles(SpanStyle(color = MaterialTheme.colorScheme.primary))
    Text(buildAnnotatedString {
        append(region.note + " ")
        withLink(LinkAnnotation.Url(ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL, link)) { append(ClaudeRegionCopy.supportedRegions(l10n = l10n)) }
    }, Modifier.testTag("claude-region-note"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    region.checked?.let { Text(it, Modifier.testTag("claude-region-checked"), style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant) }
    if (offline) FooterText(l10n.t(Settings.runnerEnginesOfflineFooter))
}

/**
 * Add Account: the same sign-in, started by the press under a name the page picks; the name stays editable and is
 * given to the account once the runner reports it. The card folds back when that account is signed in and named.
 */
@Composable
private fun AddAccountRow(api: ManagementApi, model: RunnersModel, runner: JsonObject, engine: String, health: JsonObject, offline: Boolean,
                          adding: Boolean, start: () -> Unit, close: () -> Unit, show: (String?) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val id = runner.text("id")
    var name by remember(id, engine) { mutableStateOf("") }
    var picked by remember(id, engine) { mutableStateOf("") }
    var before by remember(id, engine) { mutableStateOf<Set<String>?>(null) }
    var waiting by remember(id, engine) { mutableStateOf<String?>(null) }
    var renamingAdded by remember(id, engine) { mutableStateOf(false) }
    var focused by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val accounts = health.list("accounts")
    val added = before?.let { had -> accounts.lastOrNull { it.text("id") !in had } }
    fun renameAdded(account: JsonObject, to: String) {
        if (to == RunnerPage.accountLabel(account.text("id"), listOf(account), l10n = l10n)) return
        renamingAdded = true
        scope.launch {
            show(model.press { api.patch("runners/$id/accounts/$engine/${account.text("id")}", buildJsonObject { put("name", to) }) })
            renamingAdded = false
        }
    }
    fun saveName() {
        val typed = name.trim()
        when {
            typed.isEmpty() -> name = added?.let { RunnerPage.accountLabel(it.text("id"), listOf(it), l10n = l10n) } ?: waiting ?: picked
            added != null -> renameAdded(added, typed)
            else -> waiting = typed
        }
    }
    LaunchedEffect(added?.text("id")) { val account = added ?: return@LaunchedEffect; waiting?.let { waiting = null; renameAdded(account, it) } }
    val done = added != null && added.str("auth") == "yes" && !focused && waiting == null && !renamingAdded &&
        name.trim() == RunnerPage.accountLabel(added.text("id"), listOf(added), l10n = l10n)
    LaunchedEffect(done) { if (done && adding) close() }
    if (adding) Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth().onFocusChanged { state -> if (focused && !state.isFocused) saveName(); focused = state.isFocused },
            label = { Text(l10n.t(Projects.runnerAccountNameLabel)) }, placeholder = { Text(l10n.t(Projects.runnerAccountNamePlaceholder)) }, singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { saveName() }))
        // The card's own Cancel or Close puts it away; the name typed so far is saved as it goes.
        RunnerSignInCard(api, runner, engine, accountName = name, autoStart = true, onClose = { saveName(); close() })
    } else TextButton(enabled = !offline, onClick = {
        picked = RunnerPage.defaultAccountName(accounts, l10n = l10n); name = picked
        before = accounts.map { it.text("id") }.toSet(); waiting = null
        start()
    }) { Text(AccountCopy.addAccount(l10n = l10n)) }
}

/** The page a sign-in may open, or null: only ever an https page, whatever the runner reported (web `signInPage`). */
internal fun signInPage(url: String?): String? = url?.takeIf { runCatching { java.net.URI(it).scheme == "https" }.getOrDefault(false) }

/** RunnerSignInModel: one engine/account's sign-in relay on a runner, read every 2s while it is in flight. */
@Stable
private class SignInRelay(private val api: ManagementApi, val runnerId: String, val engine: String, val account: String?, val adding: Boolean, val sinceMs: Long? = null,
    /** On a team's runner: a sign-in that names no account goes to one the server picks, the member's own, and a refusal is said in its words. */
    private val team: Boolean = false, private val l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
    var relay by mutableStateOf<JsonObject?>(null); private set
    var busy by mutableStateOf(false); private set
    var submitting by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var code by mutableStateOf("")
    private var sent by mutableStateOf(false)
    private var watched by mutableStateOf(false)
    private var startedHere = false
    private var poll: Job? = null

    private fun slot(value: String?) = value?.trim()?.takeIf { it.isNotEmpty() } ?: "default"

    private val mine get(): Boolean {
        val relayEngine = relay?.str("engine") ?: return true
        if (relayEngine != engine) return false
        if (adding || team && account == null) return startedHere
        return slot(account) == slot(relay?.str("account"))
    }
    private fun inFlight(status: String?) = status in setOf("pending", "awaiting_code", "awaiting_approval")
    val status get(): String? {
        val reported = if (mine) relay?.str("status") else null
        if (watched || inFlight(reported)) return reported
        if (reported == "done" && sinceMs != null) {
            val atMs = relay?.str("at")?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }
            if (atMs != null && atMs >= sinceMs) return "done"
        }
        return null
    }
    /** A sign-in of this card's is under way: one another device started for the account is followed, not started over. */
    val underWay get() = inFlight(status)
    val verifying get() = submitting || (sent && status == "awaiting_code" && relay?.str("message") == null)
    val url get() = if (mine) relay?.str("url") else null
    /** When the link at [url] stops working, as the runner reported it (Cursor CLI's). */
    val expiresAt get() = if (mine) relay?.str("expiresAt") else null
    val userCode get() = if (mine) relay?.str("userCode") else null
    val message get() = if (mine) relay?.str("message") else null
    /** Kimi: the site the page it signs in on belongs to, read off its address. */
    val site get() = if (engine == "kimi") KimiSite.ofUrl(url) else null

    suspend fun refresh(scope: CoroutineScope) {
        try { adopt(api.get("runners/$runnerId/login").jsonObject, scope) } catch (e: CancellationException) { throw e } catch (_: Exception) { }
    }
    /** [site]: Kimi's, where the press names one (KimiSite.named); naming none is the runner's bare `kimi login`. */
    suspend fun begin(accountName: String?, scope: CoroutineScope, site: KimiSite? = null) {
        val began = act(scope) {
            startedHere = true
            val name = if (adding) accountName?.trim() else null
            api.post("runners/$runnerId/login", buildJsonObject {
                put("engine", engine); account?.let { put("account", it) }; name?.let { put("accountName", it) }; site?.let { put("region", it.region) }
            })
        }
        // Refused, the sign-in under way there is another member's.
        if (!began && team) startedHere = false
    }
    suspend fun submit(scope: CoroutineScope) {
        val trimmed = code.trim()
        if (trimmed.isEmpty()) return
        submitting = true
        sent = true
        val ok = act(scope) { api.post("runners/$runnerId/login/code", buildJsonObject { put("code", trimmed) }) }
        if (ok) code = "" else sent = false
        submitting = false
    }
    suspend fun cancel(scope: CoroutineScope) = act(scope) { api.delete("runners/$runnerId/login") }

    private suspend fun act(scope: CoroutineScope, request: suspend () -> JsonElement): Boolean {
        error = null; busy = true
        return try { adopt(request().jsonObject, scope); true }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = if (e is ApiError && e.status == 401) l10n.t(Projects.runnerSignInSessionExpired) else if (team) personalFailure(e) else l10n.t(Sessions.listRequestFailed); false }
        finally { busy = false }
    }
    private fun adopt(next: JsonObject, scope: CoroutineScope) {
        relay = next
        if (inFlight(next.str("status")) && mine) watched = true
        if (status != "awaiting_code") sent = false
        if (inFlight(next.str("status")) && poll?.isActive != true) poll = scope.launch {
            while (true) {
                delay(2_000)
                val read = try { api.get("runners/$runnerId/login").jsonObject } catch (e: CancellationException) { throw e } catch (_: Exception) { continue }
                adopt(read, scope)
                if (!inFlight(read.str("status"))) break
            }
        }
    }
}

/**
 * RunnerSignInView: the relay for one engine/account, from start to signed in. With [autoStart] the press that raised the
 * card — Add Account, an account's Sign In, Sign In Again or Renew — already asked for the sign-in, so it starts as the card
 * appears; a card for an account the runner has follows a sign-in already under way for it instead. Kimi's starts on the site
 * it is asked for, so its card never starts one by appearing. Given [onClose], the card offers the one way to put it away:
 * Cancel while a sign-in is under way (cancelling it first), Close otherwise — never both. [onSignedIn]: the sign-in landed.
 */
@Composable
internal fun RunnerSignInCard(api: ManagementApi, runner: JsonObject, engine: String, account: String? = null, accountName: String? = null,
                             autoStart: Boolean = false, signInTitle: String? = null, onUseApiKey: (() -> Unit)? = null,
                             onClose: (() -> Unit)? = null, onSignedIn: (() -> Unit)? = null,
                             apiKeyLabel: String = io.orbitd.android.composer.MachineSetupCopy.useApiKey(l10n = LocalOrbitL10n.current),
                             apiKeyHint: String? = null, sinceMs: Long? = null, hidden: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val runnerId = runner.text("id")
    val scope = rememberCoroutineScope()
    val team = LocalAccounts.current.team != null
    val relay = remember(runnerId, engine, account, sinceMs, team) { SignInRelay(api, runnerId, engine, account, adding = accountName != null, sinceMs = sinceMs, team = team, l10n = l10n) }
    // A card adding an account signs in under its name: nothing starts while it has none.
    val named = accountName == null || accountName.isNotBlank()
    val uri = LocalUriHandler.current
    val context = LocalContext.current
    val cli = RunnerPage.engineName(engine)
    LaunchedEffect(relay) {
        if (autoStart && engine != "kimi") {
            if (accountName == null) relay.refresh(this)
            if (!relay.underWay) relay.begin(accountName, this)
        } else relay.refresh(this)
    }
    val done = relay.status == "done"
    LaunchedEffect(done) { if (done) onSignedIn?.invoke() }
    if (hidden) return
    fun open(url: String) { runCatching { uri.openUri(url) } }
    val page = signInPage(relay.url)
    @Composable fun cancel() = TextButton(onClick = { scope.launch { if (relay.cancel(scope)) onClose?.invoke() } }, enabled = !relay.busy) {
        Text(AccountCopy.cancel(l10n = l10n))
    }
    @Composable fun close() { onClose?.let { TextButton(onClick = it) { Text(AccountCopy.close(l10n = l10n)) } } }
    @Composable fun waiting(title: String, hint: String) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp); Text(title, style = MaterialTheme.typography.labelMedium)
        }
        Text(hint, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
        cancel()
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when (relay.status) {
            "done" -> { Text("✓ " + l10n.t(Projects.runnerSignInReady), style = MaterialTheme.typography.labelMedium, color = Ink.green); close() }
            "pending" -> waiting(l10n.t(Projects.runnerSignInStarting), l10n.t(Projects.runnerSignInStartingHint))
            // Cursor CLI's `agent login` prints one link and waits on it: the card offers it and waits (iOS 3 ②③).
            "awaiting_approval" -> if (engine == ProviderEngines.CURSOR && page != null) CursorSignInLink(page, relay.expiresAt,
                adding = accountName != null, again = account != null, busy = relay.busy) { scope.launch { if (relay.cancel(scope)) onClose?.invoke() } }
            // Device flow: the code comes first, and one press both copies it and opens the page it goes into — over there,
            // all that is left is a paste.
            else {
                // Kimi's page belongs to one of its two sites, named so the user knows which account it wants — on a card
                // adding one, the account being added.
                val site = relay.site
                Text((if (accountName != null) site?.enterCodeAdding(l10n) else site?.enterCode(l10n)) ?: AccountCopy.enterCode(l10n = l10n),
                    style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                // Its own Copy, for whoever signs in somewhere other than this phone (the runner's browser, a computer) and wants
                // the code without opening a page here.
                relay.userCode?.let { code ->
                    var copiedCode by remember { mutableStateOf(false) }
                    LaunchedEffect(copiedCode) { if (copiedCode) { delay(2_000); copiedCode = false } }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SelectionContainer { Text(code, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), fontFamily = FontFamily.Monospace) }
                        TextButton(onClick = { copyText(context, "Sign-in code", code); copiedCode = true }) {
                            Text(if (copiedCode) "✓ ${AccountCopy.copied(l10n = l10n)}" else AccountCopy.copy(l10n = l10n), color = if (copiedCode) Ink.green else Color.Unspecified)
                        }
                    }
                }
                page?.let { url ->
                    Button(onClick = { relay.userCode?.let { copyText(context, "Sign-in code", it) }; open(url) }) {
                        Text(if (relay.userCode != null) site?.copyCodeAndOpen(l10n) ?: AccountCopy.copyCodeAndOpen(l10n = l10n) else site?.openPage(l10n) ?: AccountCopy.openPage(l10n = l10n))
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp); Text(AccountCopy.waitingForApproval(l10n = l10n), style = MaterialTheme.typography.labelMedium)
                }
                // The wrong site is the one mistake the user can't see until they are on its page: their account isn't there.
                // Starting over on the other one — under the same name, for an account being added — is a single press.
                Row(verticalAlignment = Alignment.CenterVertically) {
                    cancel()
                    site?.other?.let { other ->
                        TextButton(onClick = { scope.launch { relay.begin(accountName, scope, KimiSite.named(other, runner)) } }, enabled = !relay.busy) {
                            Text(other.useInstead(l10n))
                        }
                    }
                }
            }
            "awaiting_code" -> if (relay.verifying) waiting(l10n.t(Projects.runnerSignInWithCode), l10n.t(Projects.runnerSignInWithCodeHint))
            else PasteBack(relay, page, ::open) { cancel() }
            else -> {
                if (engine == "antigravity") GoogleSignInTerms()
                if (relay.status == "failed") relay.message?.let {
                    Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.amber)
                    // The page the CLI asks the person to open before trying again (web `failureNote`).
                    page?.let { url -> OutlinedButton(onClick = { open(url) }) { Text(l10n.t(Sessions.readerLinkOpen)) } }
                }
                // Kimi's sign-in is itself a choice: kimi.com and kimi.ai keep separate accounts, and left to itself the CLI goes
                // to the site its installer came from. So the press that starts it picks the site, and nothing is picked for the
                // user; Current marks the site of the login it signs in again.
                if (engine == "kimi") {
                    Text(KimiSite.question(l10n), style = MaterialTheme.typography.labelMedium)
                    val current = KimiSite.current(runner, account, adding = accountName != null)
                    KimiSite.entries.forEach { site ->
                        KimiSiteButton(site, current == site, enabled = !relay.busy && named) {
                            scope.launch { relay.begin(accountName, scope, KimiSite.named(site, runner)) }
                        }
                    }
                    Text(KimiSite.separateAccounts(l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                    onUseApiKey?.let { useKey ->
                        OutlinedButton(onClick = useKey) { Text(apiKeyLabel) }
                    }
                } else FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    // The key button wraps under the sign-in where both don't fit on a line, rather than being squeezed beside it.
                    Button(onClick = { scope.launch { relay.begin(accountName, scope) } }, enabled = !relay.busy && named) {
                        Text(when {
                            relay.busy -> l10n.t(Settings.codexSignInStarting)
                            // Cursor's link is what ran out or failed: a new run of `agent login` hands a new one.
                            relay.status == "failed" -> if (engine == ProviderEngines.CURSOR) CursorCopy.getANewLink(l10n) else l10n.t(Projects.runnerSignInTryAgain, mapOf("engine" to cli))
                            engine == "antigravity" -> AccountCopy.signInWithGoogle(l10n = l10n)
                            signInTitle != null -> signInTitle
                            else -> l10n.t(Sessions.composerSignInTo, mapOf("account" to cli))
                        })
                    }
                    onUseApiKey?.let { useKey ->
                        OutlinedButton(onClick = useKey) { Text(apiKeyLabel) }
                    }
                }
                // What a key is beside a sign-in, where the card says it (the web's RunnerSignIn hint, on the welcome card).
                if (onUseApiKey != null && apiKeyHint != null) Text(apiKeyHint, style = MaterialTheme.typography.labelMedium, color = Ink.muted)
                close()
            }
        }
        relay.error?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
    }
}

/** One of Kimi's sites as the press that signs in on it: its domain, whose accounts it holds, and Current on the site of the
 * login the card signs in again. */
@Composable
private fun KimiSiteButton(site: KimiSite, current: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    Surface(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().alpha(if (enabled) 1f else .38f),
        shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surface) {
        Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(site.domain, style = MaterialTheme.typography.titleMedium)
                Text(site.place(l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
            }
            if (current) Chip(KimiSite.current(l10n), brand = true)
        }
    }
}

/**
 * PasteBackForm (Claude, Antigravity): the page hands over a code that comes back through here. The prominent press follows
 * the next step: Open the sign-in page until it was opened from here and the app came back, then Paste, which reads the
 * clipboard and sends the code at once (Android says it was pasted, as it does for every app). A code typed by hand goes
 * with Submit, or Done.
 */
@Composable
private fun PasteBack(relay: SignInRelay, page: String?, open: (String) -> Unit, cancel: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var opened by remember { mutableStateOf(false) }
    var returned by remember { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // Back from the page this opened: the code is on the clipboard now, so Paste is the press.
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME && opened) returned = true }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    fun submit() { scope.launch { relay.submit(scope) } }
    // A rejected code lands back here with the same page still valid: the message is what says anything changed.
    relay.message?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.amber) }
    page?.let { url ->
        if (returned) TextButton(onClick = { open(url) }) { Text(AccountCopy.openPage(l10n = l10n)) }
        else Button(onClick = { opened = true; open(url) }) { Text(AccountCopy.openPage(l10n = l10n)) }
    }
    Text(AccountCopy.approveThenPaste(l10n = l10n), style = MaterialTheme.typography.labelMedium, color = Ink.muted)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        OutlinedTextField(relay.code, { relay.code = it }, Modifier.weight(1f), placeholder = { Text(AccountCopy.pasteTheCode(l10n = l10n)) }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }))
        if (relay.code.isNotBlank()) OutlinedButton(onClick = ::submit, enabled = !relay.busy) { Text(AccountCopy.submit(l10n = l10n)) }
        else {
            val paste = {
                pasteText(context)?.trim()?.takeIf { it.isNotEmpty() }?.let { code -> relay.code = code; submit() }
                Unit
            }
            if (returned) Button(onClick = paste, enabled = !relay.busy) { Text(l10n.t(Projects.runnerSignInPaste)) }
            else OutlinedButton(onClick = paste, enabled = !relay.busy) { Text(l10n.t(Projects.runnerSignInPaste)) }
        }
    }
    cancel()
}

/** AddRunnerSheet: the install command, waiting for the new machine, and approving or denying one with no browser. */
/**
 * The sentence for the agent already on that computer (docs/mocks/add-runner-with-agent): it installs Orbit, registers in the background
 * and brings the person the approval. Copy, or Share to the computer it has to reach. A new account's welcome card's first step, and Add a
 * machine's first section; iOS AgentSetupPromptBox.
 */
@Composable
internal fun AgentSetupPromptBox(origin: String, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val prompt = WelcomeCopy.welcomeAgentPrompt(origin)
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1_600); copied = false } }
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SelectionContainer { Text(prompt, style = MaterialTheme.typography.bodySmall) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { copyText(context, "Agent prompt", prompt); copied = true }) {
                Text(if (copied) l10n.t(Settings.accountCopyCopied) else WelcomeCopy.Words(l10n).copyPrompt)
            }
            FilledTonalButton(onClick = { context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, prompt), null)) }) { Text(l10n.t(Settings.runnerShare)) }
        }
    }
}

/** [enrollCode]: the code an `/enroll?code=…` link carried — the dialog is then that one machine's approval (the web's /enroll page),
 * looked up at once, and none of the ways to set up a new one. */
@Composable
internal fun AddRunnerDialog(api: ManagementApi, onDismiss: () -> Unit, enrollCode: String? = null, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val model = remember(api, l10n) { RunnersModel(api, l10n) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var platform by rememberSaveable { mutableStateOf("Linux") }
    var copied by remember { mutableStateOf(false) }
    var baseline by remember { mutableStateOf<Set<String>?>(null) }
    var arrived by remember { mutableStateOf<JsonObject?>(null) }
    var code by rememberSaveable { mutableStateOf(enrollCode.orEmpty()) }
    var lookedUp by remember { mutableStateOf<String?>(null) }
    var device by remember { mutableStateOf<JsonObject?>(null) }
    var looking by remember { mutableStateOf(false) }
    /** Approve's or Deny's press is in flight: both wait for it. */
    var deciding by remember { mutableStateOf(false) }
    var approved by remember { mutableStateOf(false) }
    var denied by remember { mutableStateOf(false) }
    /** The link's request no longer exists: past its ten minutes, used, or decided by another account (a 404). */
    var gone by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    /** A 404 on a link's request opens the expired page, as the web /enroll page does, not the server's sentence. */
    fun failed(e: Exception) { if (enrollCode != null && e is ApiError && e.status == 404) gone = true else message = personalFailure(e) }
    val command = RunnerPage.installCommand(platform, RunnerPage.origin(api.handle.account.server))
    LaunchedEffect(model) {
        // No push says a runner came online, so the list is read until one does. An approval by link waits for no new runner.
        while (enrollCode == null) {
            model.load()
            if (baseline != null) { if (arrived == null) arrived = RunnerPage.newlyOnline(model.runners, baseline!!) }
            else if (model.loaded && !model.failed) baseline = model.runners.filter { it.bool("online") == true }.map { it.text("id") }.toSet()
            delay(5_000)
        }
    }
    LaunchedEffect(copied) { if (copied) { delay(1_600); copied = false } }
    fun lookUp(userCode: String) {
        lookedUp = userCode; device = null; approved = false; denied = false; gone = false; message = null; looking = true
        scope.launch {
            try {
                val info = api.get("runners/device/$userCode").jsonObject
                if (lookedUp == userCode) { device = info; approved = info.str("status") == "APPROVED"; denied = info.str("status") == "DENIED" }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { if (lookedUp == userCode) failed(e) }
            finally { looking = false }
        }
    }
    /** Approve (or Re-register) or Deny. A refusal — the request decided the other way already — is said in the server's words, and the
     * request stays to decide. */
    fun decide(approve: Boolean) {
        val userCode = lookedUp ?: return
        deciding = true; message = null
        scope.launch {
            try {
                api.post("runners/device/$userCode/${if (approve) "approve" else "deny"}")
                if (lookedUp == userCode) { if (approve) approved = true else denied = true }
                // The runner the approval minted, for a link's Start a session.
                if (approve && enrollCode != null) runCatching { api.get("runners/device/$userCode").jsonObject }.getOrNull()
                    ?.takeIf { lookedUp == userCode }?.let { device = it }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { if (lookedUp == userCode) failed(e) }
            finally { deciding = false }
        }
    }
    LaunchedEffect(code) { RunnerPage.deviceCode(code)?.takeIf { it != lookedUp }?.let(::lookUp) }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            // A link's page: the login's faint wash of blue from the top, as the web /enroll page has.
            val wash = if (enrollCode == null) Modifier else Modifier.background(
                Brush.verticalGradient(0f to MaterialTheme.colorScheme.primary.copy(alpha = 0.07f), 0.5f to Color.Transparent))
            Column(Modifier.fillMaxSize().then(wash).verticalScroll(rememberScrollState()).padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // A link's page carries its own title, large, under the mark.
                    Text(if (enrollCode == null) l10n.t(Settings.runnerAdd) else "", Modifier.weight(1f),
                        style = MaterialTheme.typography.titleLarge)
                    TextButton(onClick = onDismiss) { Text(l10n.t(Common.close)) }
                }
                if (enrollCode != null) EnrollLinkPage(lookedUp ?: enrollCode, device, looking, gone, approved, denied, deciding, message,
                    decide = ::decide, retry = { lookUp(lookedUp ?: enrollCode) }, start = open)
                else {
                    // The agent already on the new machine does the setup, first (the web's Add a machine page).
                    Text(RunnerCopy.askAgent(l10n = l10n), Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
                    Text(RunnerCopy.askAgentHelp(l10n = l10n), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    AgentSetupPromptBox(RunnerPage.origin(api.handle.account.server), Modifier.padding(top = 8.dp))
                    Text(RunnerCopy.runYourself(l10n = l10n), Modifier.padding(top = 20.dp), style = MaterialTheme.typography.titleMedium)
                    // The same small, secondary help as the agent section's above, so neither way in outweighs the other.
                    Text(RunnerCopy.addLead(l10n = l10n), Modifier.padding(top = 4.dp, bottom = 12.dp), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                        listOf("Linux", "macOS", "Windows").forEachIndexed { index, choice ->
                            SegmentedButton(selected = platform == choice, onClick = { platform = choice },
                                shape = SegmentedButtonDefaults.itemShape(index, 3)) { Text(choice) }
                        }
                    }
                    if (platform == "Windows") Text(l10n.t(Settings.runnerWindowsNote), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp).testTag("windows-note"))
                    Column(Modifier.fillMaxWidth().padding(top = 12.dp).clip(RoundedCornerShape(16.dp)).background(Color(0xFF1C1C1E)).padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        SelectionContainer { Text(buildAnnotatedString { withStyle(SpanStyle(color = Color.Gray)) { append("$ ") }; append(command) },
                            color = Color.White, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall) }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilledTonalButton(onClick = { copyText(context, "Install command", command); copied = true }) { Text(if (copied) l10n.t(Settings.accountCopyCopied) else l10n.t(Settings.runnerCopy)) }
                            FilledTonalButton(onClick = { context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain")
                                .putExtra(Intent.EXTRA_TEXT, command), null)) }) { Text(l10n.t(Settings.runnerShare)) }
                        }
                    }
                    FormSection {
                        val newRunner = arrived
                        if (newRunner != null) Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("✓ " + l10n.t(Projects.machineRunnerOnlineReady, mapOf("machine" to RunnerPage.displayName(newRunner, l10n = l10n))), color = Ink.green, fontWeight = FontWeight.SemiBold)
                            Text(MachineSetupCopy.registerNext(l10n = l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                            Button(onClick = { open(newRunner.text("id")) }) { Text(MachineSetupCopy.startASession(l10n = l10n)) }
                        } else Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp); Text(l10n.t(Settings.runnerWaitingForNew))
                        }
                    }
                    FormSection(RunnerCopy.noBrowser(l10n = l10n), footer = RunnerCopy.deviceCodeFooter(l10n = l10n)) {
                        OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth().padding(vertical = 4.dp), label = { Text(RunnerCopy.deviceCode(l10n = l10n)) },
                            placeholder = { Text(RunnerCopy.deviceCodePlaceholder(l10n = l10n)) }, singleLine = true, textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, imeAction = ImeAction.Go),
                            keyboardActions = KeyboardActions(onGo = { code.trim().uppercase().takeIf { it.isNotEmpty() }?.let { lookUp(RunnerPage.deviceCode(it) ?: it) } }))
                        if (looking) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        device?.let { info ->
                            val name = info.text("name")
                            Row(Modifier.padding(vertical = 6.dp)) { Text(l10n.t(Sessions.approvalWorkspaceRunner), Modifier.weight(1f)); Text(name, color = Ink.muted) }
                            info.str("hostname")?.takeIf { it.isNotEmpty() && it != name }?.let { host ->
                                Row(Modifier.padding(vertical = 6.dp)) { Text(l10n.t(Settings.runnerAboutHostname), Modifier.weight(1f)); Text(host, color = Ink.muted) }
                            }
                            (info["labels"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }?.takeIf { it.isNotEmpty() }?.let { labels ->
                                Row(Modifier.padding(vertical = 6.dp)) { Text(l10n.t(Auth.enrollLabels), Modifier.weight(1f)); Text(labels.joinToString(", "), color = Ink.muted) }
                            }
                            if (approved) Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text("✓ ${RunnerCopy.deviceApproved(l10n = l10n)}", color = Ink.green, fontWeight = FontWeight.SemiBold)
                                Text(RunnerCopy.deviceApprovedDetail(name, l10n = l10n), color = Ink.green, style = MaterialTheme.typography.labelMedium)
                            }
                            else if (denied) Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text("✕ ${RunnerCopy.deviceDenied(l10n = l10n)}", color = Ink.muted, fontWeight = FontWeight.SemiBold)
                                Text(RunnerCopy.deviceDeniedDetail(l10n = l10n), color = Ink.muted, style = MaterialTheme.typography.labelMedium)
                            }
                            else {
                                val conflict = info.bool("nameConflict") == true
                                if (conflict) Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text(RunnerCopy.deviceNameTaken(name, l10n = l10n), color = Ink.amber, fontWeight = FontWeight.SemiBold)
                                    Text(RunnerPage.deviceNameTakenDetail(info, System.currentTimeMillis(), l10n = l10n), color = Ink.amber,
                                        style = MaterialTheme.typography.labelMedium)
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(enabled = !deciding, onClick = { decide(approve = true) },
                                        colors = ButtonDefaults.textButtonColors(contentColor = if (conflict) Ink.red else MaterialTheme.colorScheme.primary)) {
                                        Text(if (conflict) RunnerCopy.reregister(l10n = l10n) else RunnerCopy.approve(l10n = l10n))
                                    }
                                    TextButton(enabled = !deciding, onClick = { decide(approve = false) }) { Text(RunnerCopy.deny(l10n = l10n)) }
                                }
                            }
                        }
                        message?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.red) }
                    }
                }
            }
        }
    }
}

/** How a link's request stands, as the mark's badge says it. */
private enum class EnrollMarkState { PENDING, APPROVED, DENIED, EXPIRED }

/**
 * The request an `/enroll?code=…` link carried, drawn as the web /enroll page draws it (EnrollPage.tsx, and iOS AddRunnerSheet's
 * linkPage): the machine and the account it joins with a line between them that says how it went, a title, the lines under it, and what
 * to press — centred, not in form rows. A request that is gone says the link has expired and offers `orbit register` to copy.
 */
@Composable
private fun EnrollLinkPage(code: String, device: JsonObject?, looking: Boolean, gone: Boolean, approved: Boolean, denied: Boolean,
                           deciding: Boolean, message: String?, decide: (Boolean) -> Unit, retry: () -> Unit, start: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val mark = when { gone -> EnrollMarkState.EXPIRED; approved -> EnrollMarkState.APPROVED; denied -> EnrollMarkState.DENIED
        else -> EnrollMarkState.PENDING }
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp).testTag("enroll-link-page"), horizontalAlignment = Alignment.CenterHorizontally) {
        EnrollMark(mark, Modifier.padding(top = 64.dp, bottom = 44.dp))
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        @Composable fun title(text: String) = Text(text, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
            textAlign = TextAlign.Center)
        @Composable fun lead(text: String, strong: String? = null) = Text(enrollStyled(text, strong), Modifier.padding(top = 10.dp),
            color = muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
        val info = device
        when {
            gone -> {
                title(RunnerCopy.enrollExpired(l10n = l10n))
                lead(RunnerCopy.enrollExpiredDetail(l10n = l10n))
                RegisterCommandChip(Modifier.padding(top = 28.dp))
            }
            info != null && approved -> {
                val name = info.text("name")
                title(RunnerCopy.deviceApproved(l10n = l10n))
                lead(RunnerCopy.deviceApprovedDetail(name, l10n = l10n), strong = name)
                Text(MachineSetupCopy.registerNext(l10n = l10n), Modifier.fillMaxWidth().padding(top = 24.dp).clip(RoundedCornerShape(14.dp))
                    .background(enrollFill()).padding(14.dp), color = muted,
                    style = MaterialTheme.typography.bodySmall)
                info.str("runnerId")?.let { runnerId ->
                    Button(onClick = { start(runnerId) }, Modifier.fillMaxWidth().padding(top = 20.dp).heightIn(min = 50.dp)) {
                        Text(MachineSetupCopy.startASession(l10n = l10n))
                    }
                }
            }
            info != null && denied -> {
                title(RunnerCopy.deviceDenied(l10n = l10n))
                lead(RunnerCopy.deviceDeniedDetail(l10n = l10n))
            }
            info != null -> {
                val name = info.text("name")
                val conflict = info.bool("nameConflict") == true
                title(if (conflict) RunnerCopy.enrollReregisterTitle(l10n = l10n) else RunnerCopy.enrollTitle(l10n = l10n))
                lead(RunnerCopy.enrollLead(l10n = l10n))
                SelectionContainer {
                    Text(info.str("userCode") ?: code, Modifier.padding(top = 24.dp).clip(RoundedCornerShape(14.dp))
                        .background(enrollFill()).padding(horizontal = 22.dp, vertical = 12.dp),
                        fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, fontSize = 26.sp, letterSpacing = 2.sp)
                }
                Text(RunnerCopy.enrollCodeHint(l10n = l10n), Modifier.padding(top = 8.dp), color = muted, style = MaterialTheme.typography.bodySmall)
                Column(Modifier.fillMaxWidth().padding(top = 24.dp).clip(RoundedCornerShape(14.dp))
                    .background(enrollFill()).padding(horizontal = 14.dp)) {
                    @Composable fun fact(label: String, value: String, strong: Boolean = false) =
                        Row(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
                            Text(label, Modifier.weight(1f), color = muted)
                            Text(value, fontWeight = if (strong) FontWeight.SemiBold else null, textAlign = TextAlign.End)
                        }
                    fact(l10n.t(Auth.enrollMachine), name, strong = true)
                    info.str("hostname")?.takeIf { it.isNotEmpty() && it != name }?.let { HorizontalDivider(); fact(l10n.t(Settings.runnerAboutHostname), it) }
                    (info["labels"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }?.takeIf { it.isNotEmpty() }?.let {
                        HorizontalDivider(); fact(l10n.t(Auth.enrollLabels), it.joinToString(", "))
                    }
                }
                if (conflict) Column(Modifier.fillMaxWidth().padding(top = 16.dp).clip(RoundedCornerShape(14.dp))
                    .background(Ink.amber.copy(alpha = 0.1f)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(RunnerCopy.deviceNameTaken(name, l10n = l10n), color = Ink.amber, fontWeight = FontWeight.SemiBold)
                    Text(enrollStyled(RunnerPage.deviceNameTakenDetail(info, System.currentTimeMillis(), l10n = l10n), null,
                        code = "orbit register --name <new-name>"), color = Ink.amber,
                        style = MaterialTheme.typography.bodySmall)
                }
                message?.let { Text(it, Modifier.padding(top = 16.dp), color = Ink.red, style = MaterialTheme.typography.labelMedium,
                    textAlign = TextAlign.Center) }
                Button(onClick = { decide(true) }, Modifier.fillMaxWidth().padding(top = 24.dp).heightIn(min = 50.dp), enabled = !deciding,
                    colors = if (conflict) ButtonDefaults.buttonColors(containerColor = Ink.red) else ButtonDefaults.buttonColors()) {
                    Text(if (conflict) RunnerCopy.reregister(l10n = l10n) else RunnerCopy.approve(l10n = l10n))
                }
                FilledTonalButton(onClick = { decide(false) }, Modifier.fillMaxWidth().padding(top = 10.dp).heightIn(min = 50.dp),
                    enabled = !deciding) { Text(RunnerCopy.deny(l10n = l10n)) }
                Text(RunnerCopy.enrollNote(l10n = l10n), Modifier.padding(top = 20.dp), color = muted, style = MaterialTheme.typography.bodySmall,
                    textAlign = TextAlign.Center)
            }
            looking -> CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
            message != null -> {
                Text(message, color = Ink.red, style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center)
                FilledTonalButton(onClick = retry, Modifier.padding(top = 16.dp)) { Text(l10n.t(Settings.updateTryAgain)) }
            }
        }
    }
}

/** The code's chip, the facts card and the command's chip: a neutral grey, as iOS draws them (the scheme's containers are tinted). */
@Composable
private fun enrollFill() = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)

/** A sentence with `orbit register` (or [code]) in monospace on a faint chip, and [strong] (a machine's name) in the weight of a title. */
@Composable
private fun enrollStyled(text: String, strong: String?, code: String = "orbit register"): AnnotatedString {
    val chip = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)
    return buildAnnotatedString {
        append(text)
        val at = text.indexOf(code)
        if (at >= 0) addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = chip), at, at + code.length)
        if (!strong.isNullOrEmpty()) text.indexOf(strong).takeIf { it >= 0 }?.let {
            addStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface), it, it + strong.length)
        }
    }
}

/** The machine and the account it joins, and a dashed line between them whose badge says how it went: none while it waits, a check once
 * approved, a cross once denied, a clock once the link is gone (the web /enroll page's EnrollMark, with the login's rings behind it). */
@Composable
private fun EnrollMark(state: EnrollMarkState, modifier: Modifier = Modifier) {
    val accent = MaterialTheme.colorScheme.primary
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val tile = if (dark) Color(0xFF2C2C2E) else Color.White
    val line = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
    val badge = when (state) {
        EnrollMarkState.PENDING -> null
        EnrollMarkState.APPROVED -> R.drawable.ic_check to Ink.green
        EnrollMarkState.DENIED -> R.drawable.ic_close to Ink.red
        EnrollMarkState.EXPIRED -> R.drawable.ic_clock to Color(0xFFFF8A1F)
    }
    Row(modifier.clearAndSetSemantics {}.drawBehind {
        listOf(155.dp, 118.dp).forEach { drawCircle(accent.copy(alpha = 0.13f), it.toPx(), style = Stroke(1.dp.toPx())) }
    }, verticalAlignment = Alignment.CenterVertically) {
        val corner = RoundedCornerShape(16.dp)
        Box(Modifier.size(60.dp).shadow(6.dp, corner, ambientColor = Color.Black.copy(alpha = 0.2f), spotColor = Color.Black.copy(alpha = 0.2f))
            .background(tile, corner).border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.25f), corner),
            contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.ic_runner), null, Modifier.size(30.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Box(Modifier.size(width = 64.dp, height = 34.dp), contentAlignment = Alignment.Center) {
            Canvas(Modifier.fillMaxSize()) {
                drawLine(line, Offset(4.dp.toPx(), size.height / 2), Offset(size.width - 4.dp.toPx(), size.height / 2), 2.dp.toPx(),
                    StrokeCap.Round, PathEffect.dashPathEffect(floatArrayOf(5.dp.toPx(), 6.dp.toPx())))
            }
            badge?.let { (icon, colour) ->
                Box(Modifier.size(34.dp).background(tile, CircleShape).padding(3.dp).background(colour, CircleShape),
                    contentAlignment = Alignment.Center) {
                    Icon(painterResource(icon), null, Modifier.size(16.dp), tint = Color.White)
                }
            }
        }
        Image(painterResource(R.drawable.orbit_app_icon), null, Modifier.shadow(10.dp, RoundedCornerShape(percent = 22),
            ambientColor = accent, spotColor = accent).size(60.dp))
    }
}

/** `$ orbit register` on a faint chip, copied on a press: what a link past its ten minutes asks for. */
@Composable
private fun RegisterCommandChip(modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1_600); copied = false } }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(modifier.clip(RoundedCornerShape(16.dp)).background(enrollFill())
        .clickable(onClickLabel = l10n.t(Auth.enrollCopyCommand), role = Role.Button) { copyText(context, "Command", "orbit register"); copied = true }
        .padding(horizontal = 22.dp, vertical = 14.dp).testTag("enroll-register-command"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("$", color = muted, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyLarge)
        Text("orbit register", fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyLarge)
        Icon(painterResource(if (copied) R.drawable.ic_check else R.drawable.ic_copy), if (copied) l10n.t(Settings.accountCopyCopied) else null,
            Modifier.size(20.dp), tint = muted)
    }
}

/** The Update card (board 4) above Needs Attention: title and phase tag, what happens, and while draining the turns it waits for
 * with a bar. [actions]: Later… while draining, Change… once postponed, and Update Now… on a runner that takes it. */
@Composable
internal fun UpdateCardView(card: RunnerPage.UpdateCard, actions: (@Composable () -> Unit)? = null, openSession: (String) -> Unit = {}) {
    val tint = if (card.warn) Ink.amber else Ink.muted
    Surface(Modifier.fillMaxWidth().padding(top = 16.dp).testTag("runner-update-card"), shape = RoundedCornerShape(12.dp),
        color = if (card.warn) Ink.amber.copy(alpha = 0.08f) else MaterialTheme.colorScheme.surfaceContainerLow,
        border = androidx.compose.foundation.BorderStroke(1.dp, tint.copy(alpha = 0.3f))) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(card.title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.width(8.dp))
                Text(card.tag, color = tint, style = MaterialTheme.typography.labelMedium, maxLines = 1)
            }
            if (card.body.isNotEmpty()) Text(card.body, color = Ink.muted, style = MaterialTheme.typography.bodySmall)
            card.progressLabel?.let { label ->
                Text(label, Modifier.padding(top = 4.dp), color = Ink.muted, style = MaterialTheme.typography.labelMedium)
                LinearProgressIndicator(progress = { card.progress ?: 0f }, modifier = Modifier.fillMaxWidth(), color = Ink.amber)
            }
            // The turns it waits for (board 4): one bordered list, each row opening its session.
            if (card.turns.isNotEmpty()) Surface(Modifier.fillMaxWidth().padding(top = 6.dp), shape = RoundedCornerShape(8.dp),
                color = MaterialTheme.colorScheme.surface, border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                Column {
                    card.turns.forEachIndexed { index, turn ->
                        if (index > 0) HorizontalDivider()
                        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { openSession(turn.id) }.padding(horizontal = 12.dp, vertical = 10.dp)
                            .testTag("runner-update-turn"), verticalAlignment = Alignment.CenterVertically) {
                            Text(turn.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            turn.running?.let { Spacer(Modifier.width(8.dp)); Text(it, color = Ink.muted, style = MaterialTheme.typography.labelMedium, maxLines = 1) }
                        }
                    }
                }
            }
            actions?.let { Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) { it() } }
        }
    }
}
