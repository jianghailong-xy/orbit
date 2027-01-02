package io.orbitd.android.composer

import android.content.ClipboardManager
import android.view.ViewTreeObserver
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.attachments.*
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.DshRuntime
import io.orbitd.android.core.cards.ModeCapsule
import io.orbitd.android.core.cards.PermissionModeDisplay
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.PermissionModes
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.management.LocalSmartSelection
import io.orbitd.android.management.LocalTranslation
import io.orbitd.android.management.LocalPromptOptimizer
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.ComposerFold
import io.orbitd.android.reader.SteerDelivery
import io.orbitd.android.reader.UnreadSteer
import io.orbitd.android.reader.queuedTail
import io.orbitd.android.reader.turnsOnTheirWay
import io.orbitd.android.tasks.TaskDetailCopy
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.ViewerComposer
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.ui.OrbitDropdownMenu

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SessionComposer(app: OrbitApplication, handle: SessionHandle, sessionId: String, session: SessionState?, target: DraftTarget? = null, focusRequest: Int = 0,
    seedDetail: JsonObject? = null,
    inputFocusChanged: (Boolean) -> Unit = {},
    openTask: ((String) -> Unit)? = null, openRunner: ((runner: String, engine: String) -> Unit)? = null,
    openTranslationSettings: (() -> Unit)? = null,
    /** The page's own placeholder, over the composer's: a new account's welcome card (WelcomeCopy.WELCOME_PLACEHOLDER). */
    placeholder: String? = null) {
    val accounts = LocalAccounts.current
    accounts.team?.takeIf { it.role == AccountRole.VIEWER }?.let { ViewerComposer(it); return }
    val model = remember(app, handle, sessionId) { app.composer(handle, sessionId, target) }
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    SideEffect { model.l10n = l10n }
    val read by model.state.collectAsState()
    val state = remember(read) { read.withOrbitModels() }
    val context = LocalContext.current
    val draft = state.draft
    var field by remember(model) { mutableStateOf(TextFieldValue()) }
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val window = LocalWindowInfo.current
    // A hand-off from a sheet ("Chat about this" in a card's review) comes while the sheet's window still has the focus, and a
    // focus or keyboard asked for then is lost with nothing to ask again (A08i): it is asked for once this window has it back.
    LaunchedEffect(focusRequest) {
        if (focusRequest > 0) { snapshotFlow { window.isWindowFocused }.first { it }; focus.requestFocus(); keyboard?.show() }
    }
    // Keep TextFieldValue's composing range during IME updates. Disk stores committed text/cursor,
    // never an IME's stale composing range after a new input connection or process.
    LaunchedEffect(draft.text, draft.selectionStart, draft.selectionEnd) {
        if (field.text != draft.text) field = TextFieldValue(draft.text,
            TextRange(draft.selectionStart.coerceIn(0, draft.text.length), draft.selectionEnd.coerceIn(0, draft.text.length)))
    }
    // The conversation this box sends into, as the page reads it (docs/mocks/composer-sending-bubble): the seq a message sent now is
    // recognised after, and each change of it settles the bubbles — an echo replaces a Not sent one; the queue or the echo takes over
    // from a sent one. Only once the server's own tail is in: a copy off the disk could be older than what was said since.
    val liveEvents = session?.takeIf { target == null && it.transcript.seeded && !it.seededFromCache }?.transcript?.events
    val listedTurns = session?.snapshot?.queuedTurns
    LaunchedEffect(model, liveEvents, listedTurns, state.sending, state.draft.pending, state.sent) {
        model.seenSeq = liveEvents?.let(::newestSeq)
        if (liveEvents != null) model.settle(liveEvents, listedTurns.orEmpty())
    }
    var menu by remember { mutableStateOf(false) }
    var drivePicker by remember { mutableStateOf(false) }
    val driveOffered = io.orbitd.android.drive.driveShown(app, handle)
    var models by remember { mutableStateOf(false) }
    // Use another provider, under the box: the model menu opens on its Provider list.
    var modelsOnProvider by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<StagedAttachment?>(null) }
    var slashScope by remember { mutableStateOf<String?>(null) }
    var selectionNotice by remember { mutableStateOf<String?>(null) }
    // Board 02 ②: while the coordinator writes its handoff note, and while it hands over, nothing is sent into it.
    val handingOver = target == null && CoordinatorHandoff.outgoing(session?.snapshot?.detail)?.locksComposer == true
    val usable = state.loaded && session.canCompose() && !handingOver
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        uris.forEach { importAttachment(context, model, it, "file") }
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(5)) { uris ->
        // The older OpenDocument fallback does not enforce Photo Picker's selection count.
        selectionNotice = if (uris.size > 5) l10n.t(Sessions.composerFirstFivePhotos) else null
        uris.take(5).forEach { importAttachment(context, model, it, "photo") }
    }
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    val detail = session?.snapshot?.detail ?: seedDetail ?: JsonObject(emptyMap())
    if (drivePicker) {
        // It opens on the session's project folder (D22), named as the project is.
        val project = ((detail["projectMembership"] as? JsonObject)?.get("projectTitle") as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content
        io.orbitd.android.drive.DrivePickerSheet(io.orbitd.android.drive.DriveStore.of(app, handle), project,
            onDismiss = { drivePicker = false }) { paths ->
            drivePicker = false
            val text = draft.text
            val added = (if (text.isNotEmpty() && !text.last().isWhitespace()) " " else "") + paths.joinToString(" ") + " "
            val end = text.length + added.length
            model.edit(text + added, end, end)
        }
    }
    // A person with no model of their own starts on Orbit's ([OrbitModels]).
    val orbit = if (target == null) null else state.orbitStart
    val picked = JsonObject(detail + draft.resumeConfig).let { orbit?.over(it) ?: it }
    // A new session that names no model starts on its workspace's `lastModel` when it runs on the workspace's lastEngine and
    // lastProvider, while the runner still offers it (docs/workspace-default-model-design.md) — read once the workspace has one.
    val lastModel = detail.text("lastModel") != null
    LaunchedEffect(model, lastModel) {
        if (target != null && lastModel && model.state.value.let { it.catalog == null && !it.catalogLoading }) model.loadCatalog()
    }
    val seed = if (target == null || orbit != null || draft.resumeConfig["model"] != null) null else state.catalog?.let { catalog ->
        catalog.engineOf(picked).let { engine ->
            catalog.liveLastModel(engine, draft.resumeConfig.text("provider") ?: detail.text("lastProvider") ?: engine, detail)
        }
    }
    val effective = if (seed == null) picked else JsonObject(picked + ("model" to JsonPrimitive(seed)))
    val running = detail.text("runState") == "RUNNING" || detail.text("status") == "RUNNING"
    // The engine this session's turns run on, which no pick here changes: whether a message can go into a running one (Send's other
    // way), and what the box says while Cursor CLI's runs.
    val engine = ProviderChoices.engine(detail, state.catalog?.providers.orEmpty())
    val midTurn = SteerDelivery.runtimeTakesMidTurnSteer(engine)
    // The engine the box's picks run on: the session's, or a draft's pick.
    val shownEngine = ProviderChoices.engine(effective, state.catalog?.providers.orEmpty())
    // DeepSeek Harness takes no ! command, and picks its own model until the runner reports one (A07-5).
    val dsh = shownEngine == DshRuntime.ENGINE
    // The decision behind this task run, while the chip still shows the model it picked (A11-1).
    val smart = smartRoute(detail.text("taskId"), detail["route"] as? JsonObject, effective.text("model").orEmpty(), LocalSmartSelection.current)
    // The engine's guess at the next message, offered in the empty box and taken with a double-tap on it,
    // which fills the box and sends nothing (docs/prompt-suggestions-design.md §4). A message just sent answers
    // it before its `user` event arrives, so the one standing at the send is held back until the transcript moves on.
    val standing = session?.transcript?.promptSuggestion
    val translation = LocalTranslation.current
    // Frame 6 of the failure policy board: while the server skips a failing translator, the tag warns that messages will wait — until
    // the instant passes, which the server does not announce, so a timer here draws the ordinary tag again.
    val translationUnavailable = translationUnavailable(translation)
    var spent by remember(model) { mutableStateOf<String?>(null) }
    LaunchedEffect(standing) { if (standing == null) spent = null }
    val suggestion = if (target != null || standing == spent) null else offeredPromptSuggestion(standing, detail,
        draftEmpty = draft.text.isEmpty() && draft.attachments.isEmpty() && draft.pending == null,
        usable = usable && !state.busy && !state.waiting,
        heldTurns = turnsOnTheirWay(session?.snapshot?.queuedTurns.orEmpty(), session?.transcript?.events.orEmpty()))
    val send = { queueForNextTurn: Boolean -> spent = standing; model.send(seed, queueForNextTurn) }
    var inputFocused by remember { mutableStateOf(false) }
    // Android hides its keyboard without taking the field's focus with it, where iOS's first responder resigns. The
    // reader's chrome fold (iOS `ConsoleView.foldsChrome`) reads this box's editing state, so the keyboard going
    // hands the page its bar and rows back instead of leaving a phone without them.
    // The keyboard is up when Compose's IME inset says so, or when the window's own insets do (A15 F-48, as `ComposerFold`):
    // Android 15's recreated window fits the keyboard itself and leaves the inset at 0. Nothing composes this box again as that
    // window's keyboard comes and goes, so the window's word is read each time the window lays out.
    val focusManager = LocalFocusManager.current
    val view = LocalView.current
    var windowIme by remember(view) { mutableStateOf(ComposerFold.windowIme(view)) }
    DisposableEffect(view) {
        val read = ViewTreeObserver.OnGlobalLayoutListener { windowIme = ComposerFold.windowIme(view) }
        view.viewTreeObserver.addOnGlobalLayoutListener(read)
        onDispose { view.viewTreeObserver.removeOnGlobalLayoutListener(read) }
    }
    var imeWasUp by remember { mutableStateOf(false) }
    val imeUp = WindowInsets.ime.getBottom(LocalDensity.current) > 0 || windowIme
    LaunchedEffect(imeUp) {
        if (imeUp) imeWasUp = true
        else if (imeWasUp) { imeWasUp = false; if (inputFocused) focusManager.clearFocus() }
    }
    val focusField: () -> Unit = { focus.requestFocus(); keyboard?.show() }
    // `@` a session, `#` a project or task (docs/composer-references-design.md rev. 3; web SessionComposer): the menu the query before the
    // caret opens, the chips a pick or a pasted page link leaves, and one delete that takes a chip whole ([ComposerRefs]).
    val refs = draft.refs
    var refDismissed by remember(model) { mutableStateOf<String?>(null) }
    val beforeCaret = field.text.takeIf { usable && field.selection.collapsed }?.substring(0, field.selection.start.coerceIn(0, field.text.length))
    val refMenu = rememberRefMenu(model.api, beforeCaret, refs, sessionId, CoordinatorHandoff.projectId(detail), refDismissed)
    val refScope = rememberCoroutineScope()
    val server = handle.account.server
    val uri = LocalUriHandler.current
    // Add a model: the key's page on the web, where its model list is edited (iOS `ConsoleModel.addModelURL`).
    val addModel: (JsonObject) -> Unit = { key ->
        val slug = key.text("slug").orEmpty()
        refScope.launch {
            val id = try { model.api.ownKeyId(slug) } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel } catch (_: Exception) { null }
            runCatching { uri.openUri(server.trimEnd('/') + KeyNoModels.webPath(id, slug)) }
        }
    }
    val pickRef: (ComposerRefs.Row) -> Unit = { row ->
        val picked = ComposerRefs.pick(field.text, field.selection.start, row.title, row.ref, refs)
        field = TextFieldValue(picked.text, TextRange(picked.caret))
        model.edit(picked.text, picked.caret, picked.caret, picked.refs)
        refDismissed = null
    }
    val changeText: (TextFieldValue) -> Unit = { next ->
        val old = field
        val whole = if (old.selection.collapsed) ComposerRefs.chipDeletion(old.text, old.selection.start, next.text, next.selection.start, refs) else null
        if (whole != null) {
            field = TextFieldValue(whole.text, TextRange(whole.caret))
            model.edit(whole.text, whole.caret, whole.caret)
        } else {
            field = next
            model.edit(next.text, next.selection.start, next.selection.end)
            // A pasted page link becomes its chip once its title is read; if it cannot be, the URL stays.
            ComposerRefs.pastedLink(old.text, next.text, server)?.let { link ->
                refScope.launch {
                    val title = try { ComposerRefs.previewTitle(model.api.linkPreview(link.kind, link.canonicalId)) }
                        catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel } catch (_: Exception) { null } ?: return@launch
                    val chip = ComposerRefs.chipPasted(field.text, field.selection.start, link, title, model.state.value.draft.refs) ?: return@launch
                    field = TextFieldValue(chip.text, TextRange(chip.caret))
                    model.edit(chip.text, chip.caret, chip.caret, chip.refs)
                }
            }
        }
    }
    // Prompt optimizer (board docs/mocks/prompt-optimizer, frames 2–6; iOS ComposerView): ✦ Optimize beside Send while the account has
    // it on and the box holds a draft it can improve — and, while a press is out, as the busy button that cancels it.
    val optimizer = state.optimizer
    val showsOptimize = optimizer.isOptimizing || PromptOptimizer.showsButton(LocalPromptOptimizer.current, field.text)
    // Edit, then use: the box takes the caret once the sheet's window has given the focus back (A08i, as [focusRequest]).
    var editFocus by remember { mutableIntStateOf(0) }
    LaunchedEffect(editFocus) {
        if (editFocus > 0) { snapshotFlow { window.isWindowFocused }.first { it }; focus.requestFocus(); keyboard?.show() }
    }
    val useSuggestion: () -> Unit = {
        suggestion?.let {
            field = TextFieldValue(it, TextRange(it.length))
            model.edit(it, it.length, it.length)
            focusField()
        }
    }
    val rawCaps = detail["capabilities"] as? JsonObject
    // A workspace draft reads its picked machine, else the recommended one (§9.4), as its catalog does.
    val sessionRunnerId = ComposerMachine.runnerId(ComposerMachine.withPick(detail, draft.resumeConfig)) ?: target?.runnerId
    // Seed synchronously from the account's warm runner cache so tapping the model chip renders immediately without a spinner (iOS parity).
    if (state.catalog == null && sessionRunnerId != null) {
        remember(model, sessionRunnerId) {
            app.cachedCatalog(handle, sessionRunnerId)?.also(model::seedCatalog) != null
        }
    }
    // Kick off a single background refresh per composer even when seeded so quotas and catalog stay up to date.
    LaunchedEffect(model, sessionRunnerId) {
        if (!model.catalogFetched && !model.state.value.catalogLoading) model.loadCatalog()
    }
    val managedAcceptsWork = ManagedRunner.row(sessionRunnerId, LocalManagedRunnerStatus.current)?.acceptsWork == true
    val sendCaps = if (target == null) effectiveSendCapabilities(detail, managedAcceptsWork) else null
    val showsCompletedNotice = target == null && showsCompletedResumeNotice(detail, rawCaps)
    val blockedMessage = if (target == null) composerBlockedMessage(detail, sendCaps, l10n) else null
    // A key with no models configured (docs/mocks/provider-key-no-models; iOS `ConsoleModel.noModelsKey`): the chip names none, a note
    // under the box says why, and nothing is sent on it until one is added.
    val noModelsKey = KeyNoModels.shown(shownEngine, effective.text("provider"), state.catalog)
    val noModelsLabel = noModelsKey?.let { it.text("label") ?: it.text("slug").orEmpty() }
    // Board docs/mocks/android-composer-parity (iOS ComposerView's card): what the toolbar shows, worked out before it is drawn.
    val hasDraft = draft.text.isNotBlank() || draft.attachments.isNotEmpty()
    // With nothing typed, Send is Stop wherever there is something to stop — a turn running, one the engine started for
    // itself, or work left running under a parked turn (A07-20, iOS 593920cea). Steer and Queue for next turn still ask for
    // a running turn.
    val stop = hasSomethingToStop(detail) && !hasDraft
    val sendEnabled = usable && !state.busy && !state.waiting && draft.createdSessionId == null && (if (stop) true else hasDraft && draft.pending == null && blockedMessage == null && noModelsKey == null)
    // Held while a turn runs, Send offers the other way to send it: queued for the next turn instead of into this one (decided
    // 2026-10-16, docs/mocks/steer-tray; iOS's context menu on Send, the web's ⌥Enter). Only where the engine would otherwise
    // take it into the turn, and never for a `!cmd`, which always waits.
    val queueOffered = target == null && running && hasDraft && midTurn && sendEnabled && !draft.text.trim().startsWith("!")
    // Cursor CLI's model by its catalogue's name, its effort and what the session set (iOS 5 ①②) — one name, its effort inside it.
    val cursorModel = if (shownEngine == CursorRuntime.ENGINE) CursorRuntime.modelName(state.catalog,
        effective.text("provider") ?: shownEngine, effective.text("model").orEmpty(), effective.text("effort"), l10n) else null
    // Any other model by its catalogue's name too (web and iOS do), and a Claude id the catalogue has no row for
    // as Claude Code names it — a signed-out runner whose probe failed showed the bare `claude-opus-5-5`.
    val modelName = effective.text("model")?.let { id ->
        if (id.isBlank()) l10n.t(Sessions.pickerRuntimeDefault)
        else state.catalog?.modelLabel(shownEngine, effective.text("provider") ?: shownEngine, id)?.let(words::model)
            ?: if (shownEngine == ProviderEngines.CLAUDE) ProviderEngines.claudeModelName(id) else id
    }?.let { name ->
        // Orbit's own model says whose it is, once it is what the person runs on: while it is only offered it reads by its name alone.
        if (effective.text("provider") == OrbitModels.PROVIDER && orbit?.accepted != false) OrbitModels.label(effective.text("model").orEmpty(), name, l10n) else name
    }
    val dshPicks = dsh && effective.text("model").isNullOrBlank()
    val chipName = if (noModelsKey != null) "⚠ ${KeyNoModels.configured(l10n)}" else cursorModel ?: if (dshPicks) words.model(DshRuntime.PICKED_BY)
        else modelName ?: l10n.t(Sessions.pickerModel)
    // The effort after the name (decided 2026-11-19, iOS `chipEffortLabel`): "High", and " · Fast" with the fast lane on. Cursor CLI's
    // name already carries its effort and settings; a model DeepSeek Harness picks has none to name.
    val chipEffort = if (cursorModel != null || dshPicks || noModelsKey != null) null else words.effort(effective.text("effort")) +
        if (effective.flag("fastMode") == true && state.catalog?.fast(shownEngine, effective.text("provider") ?: shownEngine, effective.text("model").orEmpty()) == true) " · " + l10n.t(Sessions.pickerFast) else ""
    // The permission mode beside `+` (iOS `modeMenu`): the mode the session runs in, as the server recorded it, and any gap from the
    // one asked for (board permission-mode-actual A1); before a run starts, what it starts in (C1). Never a guess made here.
    val startsNext = runStartsNext(detail, target != null)
    var modeTick by remember { mutableIntStateOf(0) }
    val modeEvents = session?.transcript?.events.orEmpty()
    val capsule = remember(detail, effective, shownEngine, state.catalog, target, modeTick, modeEvents) {
        modeCapsule(detail, effective, shownEngine, state.catalog, target != null, modeClock(), modeEvents)
    }
    // Claude's report reads as being switched back for a minute; past that it is drawn again, as the gap it is.
    val correctingAt = PermissionModes.changes(detail).lastOrNull()?.at?.takeIf { capsule.gap == ModeCapsule.Gap.CORRECTING }
    LaunchedEffect(correctingAt) {
        val ends = correctingAt?.let(PermissionModeDisplay::correctionEnds) ?: return@LaunchedEffect
        kotlinx.coroutines.delay(maxOf(0L, ends.toEpochMilli() - modeClock().toEpochMilli()) + 100); modeTick++
    }
    // A gap is explained by the model's name where it has no Auto, which the catalogue says: read it as the gap shows.
    LaunchedEffect(model, capsule.gap != null) { if (capsule.gap != null && state.catalog == null && !state.catalogLoading) model.loadCatalog() }
    val modeLabel = words.label(capsule)
    // The plan's binding window, which the gauge draws beside the ring once the catalogue that reports it is in.
    val planRow = state.catalog?.usage(effective)?.let { io.orbitd.android.management.bindingRow(it, System.currentTimeMillis(), effective.text("model")) }
    var modeMenu by remember { mutableStateOf(false) }
    // The band under the card is the page's own colour (iOS `ComposerBand`): a tonal elevation tinted it grey-blue apart from the page.
    // Not a Surface: a Surface clips to itself, and the card's light-mode shadow spreads over the page above the band, as on iOS.
    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 6.dp)
            .testTag("session-composer")) {
            val unbubbledPending = draft.pending?.takeIf { !bubbled(it.endpoint) }
            val hasBanner = state.error != null || (!state.loaded && !state.busy) || state.notice != null ||
                state.acknowledgementPending || selectionNotice != null || unbubbledPending != null || optimizer.failed
            // Only compose banners when present and bound them without `weight`, so an empty or short banner never splits
            // the composer card's vertical budget in half.
            if (hasBanner) {
                Column(Modifier.heightIn(max = 96.dp).verticalScroll(rememberScrollState())) {
                    state.error?.let {
                        Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(it, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error,
                                maxLines = 6, overflow = TextOverflow.Ellipsis)
                            IconButton(onClick = model::clearError, modifier = Modifier.size(32.dp).semantics { contentDescription = l10n.t(Sessions.composerDismissError) }) {
                                Text("✕", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                    if (!state.loaded && !state.busy) TextButton(onClick = model::restore) { Text(l10n.t(Sessions.composerRetryDraft)) }
                    state.notice?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    if (state.acknowledgementPending) {
                        Text(l10n.t(Sessions.composerConfirmationUnsaved))
                        Button(enabled = !state.busy, onClick = model::retrySend) { Text(l10n.t(Sessions.composerRetryConfirmation)) }
                    }
                    selectionNotice?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    // A message into the session waits in the conversation as its bubble, Retry in its foot (owner decision 1, 2026-11-27);
                    // only a chat's create, which has no bubble,, still says it above the box.
                    unbubbledPending?.let { pending ->
                        Text(l10n.t(Sessions.composerDeliveryUnconfirmed, mapOf("text" to pending.text.take(120))), style = MaterialTheme.typography.bodySmall)
                        Text(l10n.t(Sessions.composerCreationUnconfirmed))
                    }
                    // Frame 6: the press failed; the draft below is untouched.
                    if (optimizer.failed) PromptOptimizationFailureLine(retry = model::retryOptimize, dismiss = model::dismissOptimization)
                }
            }
            refMenu?.let { ComposerRefMenuAbove(it, pickRef) }
            // The card: optional docked notice strip, staged attachments, the text across its whole width, and the toolbar pinned
            // to its foot. The text grows upward and the toolbar never moves, so `+` and Send stay where the thumb left them.
            Column(Modifier.weight(1f, fill = false).fillMaxWidth().composerCardLift().clip(ComposerCardShape).background(composerCardColor())
                .border(1.dp, composerCardBorder(), ComposerCardShape).testTag("composer-card")) {
                // Docked header strip inside the composer card (shared with iOS `ComposerView`): Completed reopen and blocked-send
                // notices sit inside the card's top border instead of floating between the worktree bar and composer.
                if (blockedMessage != null) {
                    ComposerDockedNotice(
                        icon = R.drawable.ic_exclamation_circle,
                        text = blockedMessage,
                        tag = "composer-blocked-notice",
                        action = if (canRefreshBlockedSend(sendCaps)) l10n.t(Sessions.composerCheckAgain) else null,
                        onAction = { app.realtime.refreshSession() },
                    )
                } else if (showsCompletedNotice) {
                    ComposerDockedNotice(
                        icon = R.drawable.ic_check_circle,
                        text = l10n.t(Sessions.composerCompletedNotice),
                        tag = "composer-completed-resume-notice",
                    )
                }
                // Decided 2026-11-19: inside the card, above the text, as iOS draws them.
                AttachmentStrip(draft.attachments, state.uploads, bytes = { model.attachmentBytes(it) },
                    open = { preview = it }, remove = { model.removeAttachment(it.id) })
                // Settings › Translation (6A): while it is on, the box says which way its words go — "Chinese → English" —
                // tapping it focuses the input box instead of jumping away, and long-pressing opens Settings › Sessions,
                // where the switch and the language are. Like the placeholder, it shows only while the box is empty, so
                // typed text gets the whole width. A suggestion on offer takes the line instead
                // (docs/mocks/prompt-suggestion-room), unless the tag is warning that translation is unavailable.
                val tag = translation.takeIf { it.on && field.text.isEmpty() && (suggestion == null || translationUnavailable) }
                // Give the input row finite height directly (no outer verticalScroll) so BasicTextField expands freely up to
                // maxLines and uses its own cursor-tracking vertical scroll whenever space is tight.
                Row(Modifier.weight(1f, fill = false).fillMaxWidth().padding(start = 16.dp, end = if (tag != null) 10.dp else 16.dp, top = 14.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.Top) {
                    Box(Modifier.weight(1f)) {
                        SuggestionTaps(suggestion != null, inputFocused, focusField, useSuggestion) { taps ->
                            val textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface)
                            val chipBrand = MaterialTheme.colorScheme.primary
                            var chipTextLayout by remember { mutableStateOf<TextLayoutResult?>(null) }
                            val visualChips = remember(field.text, refs) { ChipTransformation.visualChips(field.text, refs) }
                            val sessionIcon = painterResource(R.drawable.ic_chat)
                            val projectIcon = painterResource(R.drawable.ic_project)
                            val taskIcon = painterResource(R.drawable.ic_square_check)
                            BasicTextField(field, onValueChange = changeText,
                                modifier = Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { inputFocused = it.isFocused; inputFocusChanged(it.isFocused) }
                                    .testTag("composer-input")
                                    .then(taps)
                                    // TalkBack's own double-tap is "activate": it takes the guess with this action.
                                    .semantics { if (suggestion != null) customActions = listOf(CustomAccessibilityAction(l10n.t(Sessions.composerSuggestionUseAction)) { useSuggestion(); true }) }
                                    .onPreviewKeyEvent {
                                        if (it.type == KeyEventType.KeyDown && it.key == Key.Escape && refMenu != null) {
                                            refDismissed = refMenu.query; true
                                        } else if (it.type == KeyEventType.KeyDown && it.key == Key.Enter && (it.isCtrlPressed || it.isMetaPressed) && field.composition == null && usable && blockedMessage == null && noModelsKey == null) {
                                            send(false); true
                                        } else false
                                    }, enabled = state.loaded && !handingOver,
                                textStyle = textStyle, cursorBrush = SolidColor(chipBrand),
                                visualTransformation = ChipTransformation(refs, chipBrand),
                                onTextLayout = { chipTextLayout = it },
                                minLines = 1, maxLines = 6,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
                                decorationBox = { inner ->
                                    Box(Modifier.drawWithContent {
                                        drawContent()
                                        val layout = chipTextLayout ?: return@drawWithContent
                                        if (visualChips.isEmpty()) return@drawWithContent
                                        val textLen = layout.layoutInput.text.length
                                        val iconPx = textStyle.fontSize.toPx() * 0.87f
                                        val gapPx = 3.dp.toPx()
                                        val filter = ColorFilter.tint(chipBrand)
                                        clipRect {
                                            for (chip in visualChips) {
                                                if (chip.sigilEnd > textLen) continue
                                                val startBox = layout.getBoundingBox(chip.sigilStart)
                                                val endBox = layout.getBoundingBox(chip.sigilEnd - 1)
                                                val line = layout.getLineForOffset(chip.sigilStart)
                                                val lineTop = layout.getLineTop(line)
                                                val lineBottom = layout.getLineBottom(line)
                                                val baseline = layout.getLineBaseline(line)
                                                val left = (endBox.right - gapPx - iconPx).coerceAtLeast(startBox.left)
                                                val top = (baseline - iconPx * 0.86f)
                                                    .coerceIn(lineTop, (lineBottom - iconPx).coerceAtLeast(lineTop))
                                                val painter = when (chip.kind) {
                                                    ReferenceKind.SESSION -> sessionIcon
                                                    ReferenceKind.PROJECT -> projectIcon
                                                    ReferenceKind.TASK -> taskIcon
                                                }
                                                translate(left = left, top = top) {
                                                    with(painter) { draw(Size(iconPx, iconPx), colorFilter = filter) }
                                                }
                                            }
                                        }
                                    }) {
                                        if (field.text.isEmpty()) CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant,
                                            LocalTextStyle provides textStyle.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)) {
                                            if (suggestion != null) SuggestionPlaceholder(suggestion)
                                            // Cursor CLI takes no message mid-turn: one written now waits for the turn to end (iOS 5 ⑥).
                                            else Text(when {
                                                placeholder != null -> placeholder
                                                handingOver -> l10n.t(Sessions.consoleHandoffHandingOver)
                                                target?.isMachineDraft == true || (target != null && MachineSetup.standsInForMachine(detail)) ->
                                                    detail.text("name")?.takeIf { it.isNotEmpty() }?.let { MachineSetupCopy.composerPlaceholderFor(it, l10n) } ?: l10n.t(Sessions.composerMessagePlaceholder)
                                                target == null && running && engine == CursorRuntime.ENGINE -> CursorRuntime.runningPlaceholder(l10n)
                                                // A person in several accounts is told which one they are asking in.
                                                accounts.several -> accounts.current?.let(TeamAccounts::ask) ?: l10n.t(Sessions.composerMessagePlaceholder)
                                                else -> l10n.t(Sessions.composerMessagePlaceholder)
                                            }, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                        inner()
                                    }
                                })
                        }
                    }
                    tag?.let { on ->
                        Text(io.orbitd.android.translation.TranslationFailureCopy.composerTag(on.language, on.agentLanguage, translationUnavailable,
                            io.orbitd.android.i18n.LocalOrbitL10n.current),
                            Modifier.padding(start = 8.dp, top = 1.dp).testTag("composer-translation-tag")
                            .clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceVariant)
                            .combinedClickable(
                                onClick = { if (state.loaded && !handingOver) focusField() },
                                onLongClick = openTranslationSettings,
                                onLongClickLabel = if (openTranslationSettings != null) l10n.t(Sessions.composerOpenTranslationSettings) else null,
                            )
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                            style = MaterialTheme.typography.labelSmall,
                            color = if (translationUnavailable) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                // The toolbar: `+` and the mode on the left; the model, the gauge, Optimize and Send on the right. Only the model's name
                // gives way, and only after Optimize has folded to ✦ and the effort has left the chip ([toolbarFit]).
                val measure = rememberToolbarMeasure()
                val optimizerWords = promptOptimizerWords()
                val toolbarStyle = toolbarTextStyle()
                val optimizeStyle = MaterialTheme.typography.labelMedium
                BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = (TOOLBAR_EDGE / 2).dp).padding(bottom = 4.dp)
                    .graphicsLayer { alpha = if (blockedMessage != null && !stop) 0.55f else 1f }) {
                    val fixed = TOOLBAR_PLUS + TOOLBAR_SEND + (if (planRow != null) TOOLBAR_CAPSULE else TOOLBAR_RING) +
                        measure(modeLabel, toolbarStyle.copy(fontWeight = FontWeight.Medium)) + modeMarkWidth(capsule.gap) + TOOLBAR_TEXT_PAD
                    val chipWithEffort = measure(chipName, toolbarStyle.copy(fontWeight = FontWeight.SemiBold)) + TOOLBAR_TEXT_PAD +
                        (chipEffort?.let { 5f + measure(it, toolbarStyle) } ?: 0f) + (if (smart != null) 30f else 0f)
                    // PromptOptimizeButton's full pill: its mark (✦, or the 12 dp spinner), 4 dp, the word, 9 dp each side, 2 dp around.
                    val optimizeWidth = if (!showsOptimize) null else (if (optimizer.isOptimizing) 12f else measure("✦", optimizeStyle)) + 4f +
                        measure(if (optimizer.isOptimizing) optimizerWords.optimizing else optimizerWords.optimize, optimizeStyle) + 22f
                    val fit = toolbarFit(maxWidth.value - fixed, chipWithEffort, optimizeWidth)
                    Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box {
                            ToolbarPlus(enabled = state.loaded) {
                                menu = true
                                if (state.catalog == null && !state.catalogLoading) model.loadCatalog()
                            }
                            val slashItems = state.catalog?.let { it.slashItems(it.engineOf(effective), detail.text("agentId")) }.orEmpty()
                            val hasCommands = slashItems.any { it.text("type") == "command" }
                            val hasSkills = slashItems.any { it.text("type") == "skill" }
                            ComposerAddMenu(menu, onDismissRequest = { menu = false }) {
                                // Top-to-bottom order matches what iOS's `addMenu` draws opening upward from `+`
                                // (docs/mocks/composer-attach-menu-phone.html): media above the rule, commands under the thumb.
                                // From Drive (board 04-android ⑭, D21): a drive file's path goes in the message; nothing is uploaded again.
                                if (driveOffered) {
                                    ComposerAddMenuItem(l10n.t(Sessions.composerMenuDrive), R.drawable.ic_folder, modifier = Modifier.testTag("composer-from-drive")) {
                                        menu = false; drivePicker = true
                                    }
                                }
                                val clip = clipboard.primaryClip
                                if (clip != null && clip.itemCount > 0 && clip.description.hasMimeType("image/*")) {
                                    ComposerAddMenuItem(l10n.t(Sessions.composerMenuPasteImage), R.drawable.ic_clipboard) {
                                        menu = false; clip.getItemAt(0).uri?.let { importAttachment(context, model, it, "paste") }
                                    }
                                }
                                ComposerAddMenuItem(l10n.t(Sessions.composerMenuFile), R.drawable.ic_paperclip) {
                                    menu = false; files.launch(arrayOf("*/*"))
                                }
                                ComposerAddMenuItem(l10n.t(Sessions.composerMenuImage), R.drawable.ic_image) {
                                    menu = false; photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                                }
                                ComposerAddMenuDivider()
                                ComposerAddMenuItem(l10n.t(Sessions.composerMenuShell), R.drawable.ic_terminal) {
                                    menu = false
                                    if (!draft.text.startsWith("!")) model.edit("!${draft.text}", 1, 1)
                                }
                                ComposerAddMenuItem(l10n.t(Sessions.composerMenuSkill), R.drawable.ic_bolt_outline, enabled = usable && hasSkills) {
                                    menu = false; slashScope = "skill"; model.loadCatalog()
                                }
                                ComposerAddMenuItem(l10n.t(Sessions.composerMenuCommand), R.drawable.ic_slash_command, enabled = usable && hasCommands) {
                                    menu = false; slashScope = "command"; model.loadCatalog()
                                }
                            }
                        }
                        Box {
                            ToolbarMode(capsule, enabled = usable && !state.busy && draft.pending == null && draft.createdSessionId == null,
                                open = modeMenu) {
                                modeMenu = true; model.loadCatalog()
                            }
                            // At the toolbar's left edge, above the capsule, the board's width (permission-mode-actual 03-android-02).
                            OrbitDropdownMenu(modeMenu, onDismissRequest = { modeMenu = false }, Modifier.width(MODE_MENU_WIDTH.dp),
                                offset = DpOffset(-TOOLBAR_PLUS.dp, 4.dp)) {
                                ModeMenuHead(capsule)
                                PermissionModeItems(model, state, effective, usable, startsNext, capsule.gap != null) { modeMenu = false }
                            }
                        }
                        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                            Box {
                                ModelChip(chipName, words.effort(effective.text("effort")), smart != null,
                                    enabled = usable && !state.busy && draft.pending == null && draft.createdSessionId == null,
                                    shownEffort = chipEffort?.takeIf { fit.showsEffort }, warning = noModelsKey != null,
                                    // …and aloud with its effort said once (iOS `chipAccessibilityLabel`): the name above already holds it.
                                    spokenName = if (noModelsKey != null) KeyNoModels.configured(l10n) else if (cursorModel == null) null else CursorRuntime.spokenName(state.catalog,
                                        effective.text("provider") ?: shownEngine, effective.text("model").orEmpty(), effective.text("effort"), l10n)) {
                                    models = true; model.loadCatalog()
                                }
                                if (session?.accessDenied != true) {
                                    ModelMenu(
                                        expanded = models,
                                        onDismissRequest = { models = false; modelsOnProvider = false },
                                        model = model,
                                        state = state,
                                        detail = effective,
                                        usable = usable,
                                        smart = smart,
                                        taskId = detail.text("taskId"),
                                        openTask = openTask,
                                        openRunner = openRunner,
                                        isDriveDraft = target?.chat == "drive",
                                        openOnProvider = modelsOnProvider,
                                        addModel = addModel,
                                    )
                                }
                            }
                        }
                        ComposerUsage(model, state, effective, session, planRow)
                        // Frame 2's ✦ Optimize beside Send; frame 3's busy "Optimizing…", which cancels when pressed.
                        if (showsOptimize) PromptOptimizeButton(busy = optimizer.isOptimizing, enabled = state.loaded, compact = fit.compactOptimize, press = model::optimize)
                        var queueMenu by remember { mutableStateOf(false) }
                        LaunchedEffect(queueOffered) { if (!queueOffered) queueMenu = false }
                        Box {
                            // Uploading is the one wait Send draws; a message on its way is its bubble's, and Send a plain disabled arrow.
                            RoundSend(stop = stop, waiting = state.waiting, enabled = sendEnabled,
                                label = if (state.waiting) l10n.t(Sessions.composerUploading) else if (state.busy) l10n.t(Sessions.trayStateSending)
                                    else if (stop) l10n.t(Sessions.composerStop)
                                    else noModelsLabel?.let { KeyNoModels.sendHint(it, l10n) } ?: l10n.t(Sessions.composerSend),
                                modifier = Modifier.testTag("composer-send").holdToOffer(queueOffered) { queueMenu = true }.semantics {
                                    if (queueOffered) customActions = listOf(CustomAccessibilityAction(l10n.t(Sessions.trayQueueForNextTurn)) { send(true); true })
                                }, press = { if (stop) model.stop() else send(false) })
                            OrbitDropdownMenu(queueMenu, onDismissRequest = { queueMenu = false }) {
                                DropdownMenuItem(text = { Text(l10n.t(Sessions.trayQueueForNextTurn)) }, modifier = Modifier.testTag("composer-queue-next-turn"),
                                    leadingIcon = { Icon(painterResource(R.drawable.ic_queue_next), null, Modifier.size(16.dp)) },
                                    onClick = { queueMenu = false; send(true) })
                            }
                        }
                    }
                }
            }
            // Frame 5: after Use, Undo puts the owner's own draft back, for as long as the box still holds what Use put there, and for a
            // few seconds.
            if (optimizer.offersUndo(draft.text)) PromptOptimizationUndoToast(undo = model::undoOptimization, expired = model::forgetOptimizationUndo)
            // A07-19 (a): what the provider picked here will do, and when — under the box, for as long as the pick stands.
            state.switchNote?.let { Text(it, Modifier.fillMaxWidth().padding(top = 4.dp).testTag("composer-switch-note"),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            // Board provider-key-no-models ③: why nothing is sent on this key, and the two ways out.
            if (noModelsKey != null && noModelsLabel != null) {
                val otherProvider = target?.chat != "drive" && state.catalog?.let { catalog ->
                    catalog.credentials(shownEngine, catalog.antigravityKeyAvailable(effective)).any { it.id != noModelsKey.text("slug") }
                } == true
                NoModelsNote(noModelsLabel, addModel = { addModel(noModelsKey) },
                    useAnother = if (!otherProvider) null else { { modelsOnProvider = true; models = true; model.loadCatalog() } })
            }
        }
    }
    // Frame 4 on a phone: the suggestion is a bottom sheet over the composer; the box is untouched until Use.
    optimizer.suggestion?.let { optimization ->
        PromptOptimizationSheet(optimization, optimizer.basedOnEarlierDraft(draft.text), showingPrompt = !optimizer.showingGloss,
            togglePrompt = model::toggleOptimizationGloss, use = model::useOptimization,
            edit = { model.useOptimization(); editFocus++ }, tryAgain = model::retryOptimize, dismiss = model::dismissOptimization)
    }
    preview?.let { att ->
        if (att.mime.startsWith("image/")) {
            val images = draft.attachments.filter { it.mime.startsWith("image/") }
            val startIndex = images.indexOfFirst { it.id == att.id }.coerceAtLeast(0)
            ImageViewer(
                pages = images.map { img -> ImageViewerPage(img.id, img.name, img.mime) { model.attachmentBytes(img.id) } },
                startIndex = startIndex,
                close = { preview = null },
            )
        } else {
            AttachmentActions(att.name, att.mime, { model.attachmentBytes(att.id) }, contentKey = att.id) { preview = null }
        }
    }
    slashScope?.let { kind ->
        AlertDialog(onDismissRequest = { slashScope = null }, title = { Text(l10n.t(if (kind == "command") Sessions.composerMenuCommand else Sessions.composerMenuSkill)) }, text = {
            Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                if (state.catalogLoading) CircularProgressIndicator()
                state.catalogError?.let { Text(it); TextButton(onClick = model::loadCatalog) { Text(l10n.t(Sessions.composerRetryCatalog)) } }
                val items = state.catalog?.let { it.slashItems(it.engineOf(effective), detail.text("agentId")) }.orEmpty().filter { it.text("type") == kind }
                if (!state.catalogLoading && state.catalogError == null && items.isEmpty())
                    Text(l10n.t(if (kind == "command") Sessions.composerNoCommands else Sessions.composerNoSkills))
                items.forEach { item ->
                    TextButton(onClick = {
                        val word = draft.text.takeLastWhile { !it.isWhitespace() }
                        val prefix = if (word.startsWith("/")) draft.text.dropLast(word.length) else draft.text + (if (draft.text.isEmpty() || draft.text.last().isWhitespace()) "" else " ")
                        val text = prefix + "/${item.text("name")} "
                        model.edit(text, text.length, text.length); slashScope = null
                    }) { Text("/${item.text("name")} · ${item.text("description").orEmpty()}") }
                }
            }
        }, confirmButton = { TextButton(onClick = { slashScope = null }) { Text(l10n.t(Common.close)) } })
    }
}

/** Under the box while its key has no models configured (board provider-key-no-models ③; iOS `noModelsNote`): why nothing is sent, then
 * Add a model → (the key's page on the web) and, where the menu offers another, Use another provider (its Provider list). */
@Composable
private fun NoModelsNote(label: String, addModel: () -> Unit, useAnother: (() -> Unit)?) {
    val amber = LocalOrbitColors.current.needsYou
    val style = MaterialTheme.typography.bodySmall
    val link = style.copy(fontWeight = FontWeight.SemiBold, textDecoration = TextDecoration.Underline)
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxWidth().padding(top = 4.dp).testTag("composer-no-models-note")) {
        Text("⚠ " + KeyNoModels.composerNote(label, l10n), style = style, color = amber)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(KeyNoModels.addModel(l10n), Modifier.clickable(role = Role.Button, onClick = addModel).padding(vertical = 6.dp)
                .testTag("composer-add-model"), style = link, color = amber)
            if (useAnother != null) {
                Text(" · ", style = style, color = amber)
                Text(KeyNoModels.useAnotherProvider(l10n), Modifier.clickable(role = Role.Button, onClick = useAnother).padding(vertical = 6.dp)
                    .testTag("composer-use-another-provider"), style = link, color = amber)
            }
        }
    }
}

/** Docked header strip inside the top of the composer card for completed-session reopen and blocked-send notices (iOS parity). */
@Composable
private fun ComposerDockedNotice(icon: Int, text: String, tag: String, action: String? = null, onAction: (() -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f)).testTag(tag)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Icon(painterResource(icon), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (action != null && onAction != null) {
                Text(action, Modifier.testTag("composer-check-again")
                    .clickable(role = Role.Button, onClick = onAction)
                    .padding(horizontal = 4.dp, vertical = 2.dp),
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.primary)
            }
        }
        HorizontalDivider(thickness = 1.dp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
    }
}

/**
 * The session's tray of messages nothing has read yet (docs/mocks/steer-tray): the reader's steers — [unreadSteers], which the
 * conversation leaves out until the engine reads them ([SteerDelivery.place]) — and their messages still on the queue, acted on
 * through the session's composer [model]. The session page draws it as its band's first card, right under the conversation and
 * above the parking strip (docs/mocks/pending-tray-above-parking, decided 2026-10-28).
 */
@Composable
internal fun SessionPendingTray(model: ComposerModel, session: SessionState?, unreadSteers: List<UnreadSteer>,
    held: (@Composable () -> Unit)? = null) {
    val state by model.state.collectAsState()
    val detail = session?.snapshot?.detail ?: JsonObject(emptyMap())
    // What is still waiting, as the transcript's tail draws it (A07-14), and whether one can go into the turn running now.
    val waiting = remember(session?.snapshot?.queuedTurns, session?.transcript?.events) {
        queuedTail(session?.snapshot?.queuedTurns.orEmpty(), session?.transcript?.events.orEmpty())
    }
    val running = detail.text("runState") == "RUNNING" || detail.text("status") == "RUNNING"
    // The engine this session's turns run on: whether it takes a message mid-turn, and who it was that read one too late to withdraw.
    val engine = ProviderChoices.engine(detail, state.catalog?.providers.orEmpty())
    val usable = state.loaded && session.canCompose()
    val rows = PendingTray.rows(unreadSteers, waiting, state, steerOffered = usable && running && SteerDelivery.runtimeTakesMidTurnSteer(engine),
        words = pendingTrayWords())
    PendingTrayCard(rows, enabled = usable, steer = { model.steer(it.turnId) },
        withdraw = { model.withdraw(it.turnId, it.restores, it.steer, engine) },
        // Cursor CLI takes no message mid-turn — one would stop the turn — so the tray says why its rows wait (iOS 5 ⑤).
        note = if (engine == CursorRuntime.ENGINE) CursorRuntime.queueNote(LocalOrbitL10n.current) else null, held = held)
}

/** The engine's guess in the empty box (docs/prompt-suggestions-design.md §4.3): the words, cut at the end, and "Double-tap"
 * right after them. TalkBack skips the hint: its own double-tap is "activate", and it takes the guess with the field's
 * "Use suggestion" action. */
@Composable
internal fun SuggestionPlaceholder(suggestion: String) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(suggestion, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(LocalOrbitL10n.current.t(Sessions.composerSuggestionDoubleTap), Modifier.padding(start = 8.dp).testTag("composer-suggestion-hint").clearAndSetSemantics {},
        style = MaterialTheme.typography.bodySmall, maxLines = 1)
}

/** The field, taking the engine's guess with a double-tap (docs/prompt-suggestions-design.md §4.3). While a guess is [offered] and the
 * field is not [focused], a catcher lies over it: the keyboard a first tap would raise lifts the composer, and the second tap would land
 * on the keyboard instead. So a lone tap there (or a long press) is held until the double-tap timeout has passed and handed on as
 * [focus]. A focused field keeps its own taps, and only the second of two is kept from it ([doubleTapToUse]). */
@Composable
internal fun SuggestionTaps(offered: Boolean, focused: Boolean, focus: () -> Unit, use: () -> Unit, field: @Composable (Modifier) -> Unit) {
    val latestFocus by rememberUpdatedState(focus)
    val latestUse by rememberUpdatedState(use)
    Box {
        field(Modifier.doubleTapToUse(offered && focused, use))
        if (offered && !focused) Box(Modifier.matchParentSize().testTag("composer-suggestion-taps").pointerInput(Unit) {
            detectTapGestures(onDoubleTap = { latestUse() }, onLongPress = { latestFocus() }, onTap = { latestFocus() })
        })
    }
}

/** Two taps on a field within the double-tap timeout run [use]. The first is the field's own; the second's lift is kept from it, so it
 * neither drops the cursor into the words it just received nor opens the text toolbar. Watched in the Initial pass, ahead of the field's
 * own gestures. */
internal fun Modifier.doubleTapToUse(enabled: Boolean, use: () -> Unit): Modifier = if (!enabled) this else composed {
    val latestUse by rememberUpdatedState(use)
    pointerInput(Unit) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            waitForUpOrCancellation(PointerEventPass.Initial) ?: return@awaitEachGesture
            withTimeoutOrNull(viewConfiguration.doubleTapTimeoutMillis) {
                awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            } ?: return@awaitEachGesture
            val lift = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                waitForUpOrCancellation(PointerEventPass.Initial)
            } ?: return@awaitEachGesture
            lift.consume()
            latestUse()
        }
    }
}

/** A press held past the long-press timeout runs [offer] instead of the press (Send's Queue for next turn): the lift that ends the hold
 * is kept from the button, so it is not a send as well. A shorter press, or one that slides away, is the button's own. Watched in the
 * Initial pass, ahead of the button's own gestures. */
internal fun Modifier.holdToOffer(enabled: Boolean, offer: () -> Unit): Modifier = if (!enabled) this else composed {
    val latestOffer by rememberUpdatedState(offer)
    pointerInput(Unit) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val ended = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) { waitForUpOrCancellation(PointerEventPass.Initial); true }
            if (ended == true) return@awaitEachGesture
            latestOffer()
            waitForUpOrCancellation(PointerEventPass.Initial)?.consume()
        }
    }
}

/** The model chip (iOS `modelChipLabel`): the model's name in semibold, then [shownEffort] in the secondary colour ("Opus 5.5 High"),
 * which the toolbar leaves out where the row has no room for it before the name truncates; on a task run still on the model smart
 * selection picked, a ✦ before it all on a light tint of the accent. Named aloud "Model X, effort Y" — or [spokenName], where the
 * name already says its effort — and ", picked by smart selection" while it carries the ✦. [warning] draws the name in amber: the
 * key it is on has no models configured. */
@Composable
internal fun ModelChip(name: String, effort: String, smart: Boolean, enabled: Boolean, modifier: Modifier = Modifier, spokenName: String? = null,
    shownEffort: String? = null, warning: Boolean = false, open: () -> Unit) {
    val accent = MaterialTheme.colorScheme.primary
    val l10n = LocalOrbitL10n.current
    val spoken = (spokenName ?: l10n.t(Sessions.pickerModelEffort, mapOf("model" to name, "effort" to effort))) +
        if (smart) l10n.t(Sessions.pickerPickedBySmart) else ""
    val alpha = if (enabled) 1f else 0.38f
    Box(modifier.height(48.dp).clip(RoundedCornerShape(12.dp)).clickable(enabled = enabled, role = Role.Button, onClick = open)
        .testTag("composer-model").semantics { contentDescription = spoken }.padding(horizontal = 6.dp), contentAlignment = Alignment.Center) {
        Row(if (smart) Modifier.background(accent.copy(alpha = 0.12f), RoundedCornerShape(50)).padding(horizontal = 7.dp, vertical = 2.dp) else Modifier,
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            // Said by the chip's spoken name rather than read out as a symbol.
            if (smart) Text("✦", Modifier.testTag("composer-model-smart"), color = accent.copy(alpha = alpha), style = toolbarTextStyle())
            Text(name, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis, style = toolbarTextStyle(),
                fontWeight = FontWeight.SemiBold, color = (if (warning) LocalOrbitColors.current.needsYou else MaterialTheme.colorScheme.onSurface).copy(alpha = alpha))
            shownEffort?.let { Text(it, Modifier.testTag("composer-model-effort"), maxLines = 1, softWrap = false, style = toolbarTextStyle(),
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = alpha)) }
        }
    }
}

/** The permission mode the toolbar names: the one [detail] holds, else the one a session that names none runs in. */
internal fun shownPermissionMode(detail: JsonObject, engine: String): String =
    detail.text("permissionMode")?.takeIf { it.isNotEmpty() } ?: CursorRuntime.unsetMode(engine)

/**
 * The toolbar's permission mode menu (iOS `modeMenu`): the modes the engine offers for this model, ✓ on the one asked for, each written
 * to the session as the model menu's Permissions rows do. Cursor CLI lists Default too, greyed with why (D6, iOS 6 ①); Auto on a Claude
 * model with none stays a pick, saying what it starts in, or runs as once the run has started (board permission-mode-actual C1,
 * [startsNext]). While the engine runs another mode than the one asked for ([gap]), picking that one again asks for it again. The menu
 * waits for the catalogue that says which modes there are.
 */
@Composable
internal fun PermissionModeItems(model: ComposerModel, state: ComposerState, detail: JsonObject, usable: Boolean, startsNext: Boolean = false,
    gap: Boolean = false, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    val catalog = state.catalog
    if (catalog == null) {
        DropdownMenuItem(text = { Text(state.catalogError ?: l10n.t(Common.loading)) }, enabled = state.catalogError != null, onClick = model::loadCatalog)
        return
    }
    val engine = catalog.engineOf(detail)
    val modes = catalog.permissions(engine, detail.text("provider").orEmpty(), detail.text("model").orEmpty())
    // Bypass on a root runner stays in the list, greyed with why (iOS `permissionModeNote`, web's disabled option): Claude Code
    // refuses it under root, and a session cannot move machines.
    val rootRefused = engine != ProviderEngines.DSH && engine != ProviderEngines.PI && modes.isNotEmpty() && catalog.runner.flag("runsAsRoot") == true
    val listed = MODE_ORDER.filter { it in modes || it == "default" && engine == CursorRuntime.ENGINE && modes.isNotEmpty() ||
        it == PermissionModes.BYPASS && rootRefused }
    val current = shownPermissionMode(detail, engine)
    val enabled = usable && !state.busy && state.draft.pending == null
    val noAuto = noAutoModel(catalog, engine, detail.text("provider") ?: engine, detail.text("model").orEmpty())
    listed.forEach { mode ->
        ModeMenuItem(words.mode(mode), mode == current,
            // iOS `ModeFacts.rootRunnerNote`, shared `describePermissionMode`'s shortNote.
            if (mode == PermissionModes.BYPASS && rootRefused) l10n.t(Sessions.pickerRootRunner)
            else if (engine == CursorRuntime.ENGINE) CursorRuntime.modeNote(mode, l10n)
            else noAuto?.takeIf { mode == PermissionModes.AUTO }?.let { words.autoNote(it, startsNext) },
            enabled && mode in modes, Modifier.testTag("composer-toolbar-mode:$mode")) {
            close(); if (mode != current || gap && !startsNext) model.config(buildJsonObject { put("permissionMode", mode) })
        }
    }
}

/** What the chip's menu opens on for a task run on smart selection's pick (iOS 6826eed7e, 7c49be60a): the tier it picked, its first
 * reason, and the note — a sentence an item, as a phone's menu cuts an item at its third line. */
@Composable
internal fun SmartRouteNote(route: JsonObject) = Column(Modifier.testTag("composer-smart-route"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    val l10n = LocalOrbitL10n.current
    Text("✦ " + l10n.t(Sessions.pickerSmartTier, mapOf("level" to route.text("level").orEmpty())), fontWeight = FontWeight.SemiBold)
    route.strings("reasons").firstOrNull()?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    sentences(l10n.t(Sessions.pickerSmartNote)).forEach {
        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * The new session's Engine list (board 4 ①; iOS `EngineSwitchSheet`): the CLI the session will run on for good, one row per engine
 * in ALL_ENGINES order, each saying the model where a pick of it lands — or why it can't run here. Which credential and which
 * account it spends is the composer's Provider menu's question. DeepSeek Harness with no DeepSeek key offers the connection, on
 * the web, instead.
 */
@Composable
internal fun EngineChoices(model: ComposerModel, state: ComposerState, detail: JsonObject, server: String,
    openRunner: ((runner: String, engine: String) -> Unit)? = null, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    val catalog = state.catalog
    val uri = LocalUriHandler.current
    val current = catalog?.engineOf(detail)
    // Where each engine lands: the draft's pick, then what the workspace last ran there.
    val preferred = listOf(detail.text("engine") to detail.text("provider"), detail.text("lastEngine") to (detail.text("lastProvider") ?: detail.text("provider")))
    AlertDialog(onDismissRequest = close, title = { Text(l10n.t(Sessions.listEngine)) }, text = {
        Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()).testTag("engine-choices")) {
            if (state.catalogLoading) CircularProgressIndicator()
            state.catalogError?.let { Text(it); TextButton(onClick = model::loadCatalog) { Text(l10n.t(Sessions.pickerRetryCatalog)) } }
            if (catalog != null) catalog.engines(preferred, catalog.antigravityKeyAvailable(detail)).forEach { option ->
                val connect = option.unavailable == EngineCopy.CONNECT_DEEPSEEK_KEY
                val landing = option.landing
                // An engine this runner can't run goes to the runner's page for it, where that fixes it (iOS d2737d665).
                val repair = option.fixEngine?.takeIf { openRunner != null }
                val secondary = when {
                    connect -> "${words.word(EngineCopy.CONNECT_DEEPSEEK_KEY)} →"
                    // The runner's Claude region names no fix; the row still opens the machine's Claude Code page.
                    option.unavailable != null -> words.reason(option.unavailable, option.fixEngine?.takeUnless { option.regionBlocked }
                        ?.let { ProviderChoices.fixSuffix(it, option.unavailable) } ?: "")
                    landing != null -> words.model(catalog.modelLabel(option.engine, landing.id, catalog.defaultModel(option.engine, landing.id)))
                    else -> ""
                }
                Row(Modifier.fillMaxWidth().clickable(enabled = connect || repair != null || option.unavailable == null && !state.busy, role = Role.Button) {
                    if (connect) runCatching { uri.openUri(server.trimEnd('/') + EngineCopy.DEEPSEEK_CONNECT_PATH) }
                    else if (repair != null) catalog.runner.text("id")?.let { runner -> openRunner?.invoke(runner, repair) }
                    else if (landing != null && option.engine != current) model.config(buildJsonObject {
                        put("engine", option.engine); put("provider", landing.id)
                        // The workspace's lastModel where the engine lands on its lastEngine and lastProvider, else their default.
                        val next = catalog.newSessionModel(option.engine, landing.id, detail)
                        put("model", next); put("effort", "")
                        // A mode the new engine refuses is not carried over: DeepSeek Harness takes Default, Auto and Don't Ask; Cursor CLI
                        // has no Default, and starts in Accept Edits (D6).
                        detail.text("permissionMode")?.takeIf { it !in catalog.permissions(option.engine, landing.id, next) }
                            ?.let { put("permissionMode", CursorRuntime.fallbackMode(option.engine)) }
                    })
                    close()
                }.padding(vertical = 10.dp).testTag("engine:${option.engine}"), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    // The offer to connect a key goes under Harness's name, whole (board 4 ①); a model or a reason beside its engine.
                    if (connect) Column(Modifier.weight(1f)) {
                        Text(option.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(secondary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                    } else {
                        // The engine's name is the row: it keeps its width and the model beside it gives way first (iOS 0ae7ec209). Half
                        // the row each cut "DeepSeek Harness" beside its model and tick on a 360 dp phone.
                        Text(option.label, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            color = if (option.unavailable == null) Color.Unspecified else MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(secondary, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End,
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (option.engine == current) Text("✓", color = MaterialTheme.colorScheme.primary)
                }
            }
            Text(l10n.t(Sessions.pickerEngineFooter), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }, confirmButton = { TextButton(onClick = close) { Text(l10n.t(Common.done)) } })
}

/** Whether [translation] is unavailable now, flipping back by itself the moment its `translationUnavailableUntil` passes. */
@Composable
internal fun translationUnavailable(translation: io.orbitd.android.management.AccountTranslation): Boolean {
    val until = translation.unavailableUntil
    var unavailable by remember(until) { mutableStateOf(translation.unavailableAt(java.time.Instant.now())) }
    LaunchedEffect(until) {
        if (until == null) return@LaunchedEffect
        val left = java.time.Duration.between(java.time.Instant.now(), until).toMillis()
        if (left > 0) kotlinx.coroutines.delay(left)
        unavailable = false
    }
    return unavailable
}
