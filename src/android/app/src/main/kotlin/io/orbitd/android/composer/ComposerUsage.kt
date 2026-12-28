package io.orbitd.android.composer

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.CursorCopy
import io.orbitd.android.management.Gauge
import io.orbitd.android.management.Ink
import io.orbitd.android.management.ManagementApi
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.UsageRow
import io.orbitd.android.management.currentUsageRows
import io.orbitd.android.reader.SessionSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.Locale

/**
 * The toolbar's usage gauge (board docs/mocks/android-composer-parity ②, iOS `ContextWindowIndicator` on a phone): the context
 * window's ring, no number beside it, and — where the account's plan reports a window ([planRow], its binding one) — that window's
 * bar beside the ring in a hairline capsule, kept at its own width. Pressed, the bottom sheet with both readings and the context
 * actions (decided 2026-11-19: a sheet, as iOS's).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComposerUsage(model: ComposerModel, state: ComposerState, detail: JsonObject, session: SessionState?, planRow: UsageRow? = null) {
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    var expanded by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    val running = detail.text("runState") == "RUNNING" || detail.text("status") == "RUNNING"
    val events = session?.transcript?.events.orEmpty()
    fun reported(key: String) = events.asReversed().firstNotNullOfOrNull { event ->
        (event.fields[key] as? JsonPrimitive)?.longOrNull?.takeIf { it > 0 }
    }
    val tokens = reported("contextTokens") ?: 0
    val known = reported("contextTokens") != null
    val window = reported("contextWindow") ?: state.catalog?.let { it.models(it.engineOf(detail), detail.text("provider").orEmpty()) }
        ?.firstOrNull { it.text("value") == detail.text("model") }?.get("contextWindow")?.jsonPrimitive?.longOrNull?.takeIf { it > 0 }
    // Cursor CLI never reports how much of its window a session has used (contract §4.1): no reading, rather than 0 (iOS 5 ⑦).
    val noContext = ProviderChoices.engine(detail, state.catalog?.providers.orEmpty()) == CursorRuntime.ENGINE
    // A07-7: a session on a pool spends one of its accounts at a time, named in the sheet (iOS f929ab1e4) once the catalog is in.
    // The plan's reading beside the ring comes off the catalogue (its runner's report, a pool account's own), read as the composer
    // opens, as iOS reads its runner's plan usage with the console: the bar is there from the start, not after a menu was opened.
    LaunchedEffect(detail.text("provider")) { if (state.catalog == null && !state.catalogLoading) model.loadCatalog() }
    val account = state.catalog?.poolAccount(detail)
    val fraction = if (window != null && !noContext) (tokens.toFloat() / window).coerceIn(0f, 1f) else 0f
    val percent = if (tokens > 0) Math.round(fraction * 100) else 0
    // Aloud: the share used, or why there is none; then the plan's window, which the ring's capsule draws beside it.
    val spoken = when {
        noContext -> l10n.t(Sessions.composerContextSpokenUnavailable)
        tokens <= 0 -> l10n.t(Sessions.composerContextSpokenNone)
        window == null -> l10n.t(Sessions.composerContextSpokenTokens, mapOf("tokens" to tokens))
        else -> l10n.t(Sessions.composerContextSpokenUsed, mapOf("percent" to percent))
    } + (planRow?.let { ", ${words.window(it.label)} ${words.reading(it)}" } ?: "")
    Box(Modifier.height(48.dp).widthIn(min = TOOLBAR_RING.dp).clip(RoundedCornerShape(12.dp))
        .clickable(role = Role.Button) { expanded = true; model.loadCatalog() }
        .semantics { contentDescription = spoken }.testTag("composer-context"), contentAlignment = Alignment.Center) {
        if (planRow == null) UsageRingIcon(percent, noContext)
        // No outline round the pair: iOS 26's hairline capsule (board composer-usage-tap 03 C) does not show on its glass card.
        else Row(Modifier.height(28.dp).padding(horizontal = 7.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            UsageBarIcon(planRow); UsageRingIcon(percent, noContext)
        }
    }
    if (expanded) ModalBottomSheet(onDismissRequest = { expanded = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.testTag("composer-context-sheet"), containerColor = UsageSheetColors.background) {
        ComposerUsageSheetContent(model, state, detail, tokens, window, known, noContext, fraction, percent, running, account,
            onCompact = { expanded = false; model.compact() }, onStartNewCoordinator = { expanded = false; confirming = true })
    }
    // Board 03 ③: the sheet closes and the confirm takes its place; the waits that move are read for it, as a count.
    val projectId = CoordinatorHandoff.projectId(detail)
    if (confirming && projectId != null) {
        val api = remember(model) { CoordinatorHandoffApi(model.auth, model.handle) }
        var waits by remember { mutableStateOf<List<HandoffWait>?>(null) }
        var busy by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf<String?>(null) }
        val scope = rememberCoroutineScope()
        LaunchedEffect(projectId) { waits = runCatching { api.pendingWaits(projectId) }.getOrNull() }
        HandoverConfirm(running, waits, busy, error, model, state, detail, onHandOver = { successor ->
            busy = true; error = null
            scope.launch {
                try { api.post(projectId, successor = successor); confirming = false }
                catch (cancel: CancellationException) { throw cancel }
                catch (e: Exception) { error = CoordinatorHandoff.refusal(e, l10n) }
                finally { busy = false }
            }
        }, onCancel = { confirming = false })
    }
}

/**
 * The usage sheet's body (iOS `ContextActionsSheet`): a centred title over inset-grouped cards for the context reading, the plan's
 * current windows with full-width gauges and readable reset times, and the context actions.
 */
@Composable
internal fun ComposerUsageSheetContent(
    model: ComposerModel,
    state: ComposerState,
    detail: JsonObject,
    tokens: Long,
    window: Long?,
    known: Boolean,
    noContext: Boolean,
    fraction: Float,
    percent: Int,
    running: Boolean,
    account: PoolAccount?,
    onCompact: () -> Unit,
    onStartNewCoordinator: () -> Unit,
    nowMs: Long = System.currentTimeMillis(),
) {
    val l10n = LocalOrbitL10n.current
    val words = composerWords()
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
        Text(l10n.t(Sessions.composerContextAndPlan), Modifier.fillMaxWidth().semantics { heading() }, textAlign = TextAlign.Center,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
        // The reading group (iOS ContextReadingSection): the share used, its bar while the window is known, the tokens, and — for
        // Cursor CLI only, whose chip's words the toolbar may shorten (iOS 5 ④) — the model.
        val reading = when { noContext -> l10n.t(Common.unavailable); !known -> "—"; window != null -> "$percent%"; else -> SessionSettings.tokens(tokens) }
        val caption = when {
            noContext -> CursorRuntime.contextUnavailable(l10n)
            !known -> window?.let { l10n.t(Sessions.composerNotReportedWindow, mapOf("window" to SessionSettings.tokens(it))) }
                ?: l10n.t(Sessions.composerNotReported)
            window == null -> l10n.t(Sessions.composerTokensNoWindow, mapOf("tokens" to SessionSettings.tokens(tokens)))
            else -> l10n.t(Sessions.composerTokensOf, mapOf("tokens" to SessionSettings.tokens(tokens), "window" to SessionSettings.tokens(window)))
        }
        UsageGroup {
            Column(Modifier.padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val readingColor = when {
                    noContext || !known || window == null -> Ink.muted
                    percent >= 90 -> Ink.red
                    percent >= 75 -> UsageSheetColors.orange
                    else -> Ink.muted
                }
                val readingWeight = if (!noContext && known && window != null && percent >= 75) FontWeight.SemiBold else FontWeight.Normal
                UsageLine(l10n.t(Sessions.composerContextWindow), reading,
                    if (noContext) Modifier.testTag("composer-context-unavailable") else Modifier,
                    valueColor = readingColor, valueWeight = readingWeight)
                if (window != null && !noContext) {
                    Gauge(fraction, when { percent >= 90 -> Ink.red; percent >= 75 -> UsageSheetColors.orange; else -> MaterialTheme.colorScheme.primary }, height = 4.dp)
                }
                Text(caption, style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
            if (noContext) {
                SheetDivider()
                UsageLine(l10n.t(Sessions.pickerModel), CursorRuntime.modelName(state.catalog, detail.text("provider") ?: CursorRuntime.ENGINE,
                    detail.text("model").orEmpty(), detail.text("effort"), l10n), Modifier.heightIn(min = ROW_HEIGHT))
            }
        }
        // The plan usage group (iOS PlanUsageSection): whose quota it is, then each current window with its bar and when it resets.
        val usage = state.catalog?.usage(detail)
        val provider = usage?.text("provider")
        val rows = usage?.let { currentUsageRows(it, nowMs) }.orEmpty()
        val groups = usageDisplayGroups(rows, provider)
        // Whose quota this is (iOS ConsoleModel.accountLabel / accountNote): which of the runner's accounts of the engine the session
        // spends, where it has two or more; else a pool's account (iOS a0a76a760). The toolbar has no room for either on a phone.
        val catalog = state.catalog
        val engine = catalog?.engineOf(detail)
        val engineAccounts = engine?.takeIf { detail.text("provider") == it }?.let { catalog.accounts(it) }.orEmpty()
        val draft = model.target != null
        val on = if (engine != null && engineAccounts.size >= 2) catalog.accountOn(engine, detail, state.draft.resumeConfig, draft) else null
        val accountNote = on?.takeIf { it.automatic }?.let {
            if (draft) l10n.t(Sessions.composerAccountAutomaticStart)
            else if (engine != null && catalog.movesAccounts(engine)) l10n.t(Sessions.composerAccountAutomaticMove) else null
        }
        UsageGroup(l10n.t(Sessions.composerPlanUsage)) {
            Column(Modifier.padding(vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                if (on != null) Column(Modifier.testTag("composer-runner-account").semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    UsageLine(l10n.t(Common.account), words.word(RunnerPage.accountLabel(on.account, engineAccounts)), style = MaterialTheme.typography.bodyMedium)
                    accountNote?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = UsageSheetColors.tertiary) }
                    SheetDivider(Modifier.padding(top = 8.dp))
                } else account?.let {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(l10n.t(Common.account), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            Text(it.label, Modifier.widthIn(max = 220.dp).testTag("composer-pool-account").semantics { contentDescription = it.help(l10n) },
                                style = MaterialTheme.typography.bodyMedium, color = Ink.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        SheetDivider()
                    }
                }
                if (state.catalogLoading && catalog == null) CircularProgressIndicator(Modifier.size(24.dp).align(Alignment.CenterHorizontally), strokeWidth = 2.dp)
                state.catalogError?.let { Text(it, color = Ink.muted); TextButton(onClick = model::loadCatalog) { Text(l10n.t(Sessions.composerRetryUsage)) } }
                if (usage == null && !state.catalogLoading) Text(l10n.t(Sessions.composerNoQuota), color = Ink.muted)
                if (provider == ProviderEngines.CURSOR) usage?.text("planName")?.let { Text(CursorCopy.plan(it), style = MaterialTheme.typography.bodyMedium) }
                groups.forEachIndexed { groupIndex, group ->
                    if (groupIndex > 0) SheetDivider()
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        group.header?.let { header ->
                            Text(words.windowGroup(header).uppercase(Locale.US),
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.4.sp),
                                color = Ink.muted)
                        }
                        group.rows.forEach { row ->
                            val valueColor = when {
                                row.spent -> Ink.red
                                row.nearLimit -> UsageSheetColors.orange
                                else -> Ink.muted
                            }
                            val valueWeight = if (row.spent || row.nearLimit) FontWeight.SemiBold else FontWeight.Normal
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                UsageLine(words.window(row.label), words.reading(row), style = MaterialTheme.typography.bodyMedium,
                                    labelWeight = FontWeight.Medium, valueColor = valueColor, valueWeight = valueWeight)
                                // A spent window's bar is full and red: at 0% remaining it would otherwise be an empty track.
                                Gauge(row.gaugeFraction, when { row.spent -> Ink.red; row.nearLimit -> UsageSheetColors.orange; else -> MaterialTheme.colorScheme.primary },
                                    Modifier.testTag("composer-usage-bar-${row.key}"), height = 8.dp)
                                // The Engines page's clock (RunnerPage.resetsLine), matching iOS RunnerPageFormat.resetsLine.
                                words.resetsLine(row, nowMs)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = UsageSheetColors.tertiary) }
                            }
                        }
                    }
                }
                if (provider == ProviderEngines.CURSOR && rows.isEmpty())
                    Text(CursorRuntime.usageUnavailable(usage?.text("planName"), l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                (usage?.objects("rateLimits")?.firstNotNullOfOrNull { it["credits"] as? JsonObject } ?: usage?.get("credits") as? JsonObject)?.let { credit ->
                    UsageLine(l10n.t(Sessions.composerCredits), if (credit.flag("unlimited") == true) l10n.t(Sessions.composerCreditsUnlimited)
                        else credit.text("balance") ?: l10n.t(Sessions.composerCreditsUnreported),
                        style = MaterialTheme.typography.bodyMedium)
                }
                // The runner's own Codex sign-in carries earned reset credits: the card under its windows (iOS CodexResetCreditCard),
                // read off the runner as the card last re-read it — and not drawn for an account with none (A07-9).
                val runner = state.catalog?.runner
                val reset = runner?.text("id")?.let { id -> remember(id) { CodexResetModel(ManagementApi(model.auth, model.handle), id).also { it.runner = runner } } }
                // The sheet's own reads bring newer rows too: the card takes each, so a failed read of its own doesn't hold it to the first.
                if (reset != null) LaunchedEffect(reset, runner) { reset.runner = runner }
                val resetBlock = CodexReset.block(detail, state.catalog?.copy(runner = reset?.runner ?: runner ?: JsonObject(emptyMap()))?.usage(detail))
                if (reset != null && resetBlock != null && CodexReset.visible(resetBlock)) {
                    SheetDivider()
                    CodexResetCreditCard(reset, resetBlock, CodexReset.accountOverride(detail, model.target != null, state.draft.resumeConfig.text("account")),
                        model.target?.workspaceId ?: detail.text("agentId") ?: (detail["workspace"] as? JsonObject)?.text("id"))
                }
            }
        }
        // Board 03: the actions in a group of their own — Compact where the engine has `/compact` (greyed while a turn runs), Start a
        // new coordinator in a project's current coordinator. Neither, no group. While a handoff has the composer locked, no Compact
        // at all: no turn of this conversation is to come (web's `compactOffered`, OrbitKit hides the gauge).
        val compact = model.target == null && CoordinatorHandoff.outgoing(detail)?.locksComposer != true && CoordinatorHandoff.compactOffered(state.catalog?.let { it.slashItems(it.engineOf(detail), detail.text("agentId")) }.orEmpty())
        val handOver = model.target == null && CoordinatorHandoff.startOffered(detail)
        if (compact || handOver) UsageGroup {
            if (compact) {
                val enabled = CoordinatorHandoff.compactEnabled(running, CoordinatorHandoff.outgoing(detail))
                ContextActionRow(R.drawable.ic_compact, l10n.t(Sessions.composerCompact),
                    l10n.t(if (enabled) Sessions.composerCompactDetail else Sessions.composerCompactWhileRunning), enabled, "context-action-compact", onCompact)
            }
            if (compact && handOver) SheetDivider()
            if (handOver) ContextActionRow(R.drawable.ic_handoff, l10n.t(Sessions.composerNewCoordinator),
                l10n.t(if (running) Sessions.composerNewCoordinatorWhileRunning else Sessions.composerNewCoordinatorDetail),
                true, "context-action-new-coordinator", onStartNewCoordinator)
        }
    }
}

/** iOS's inset-grouped list in a sheet: `.systemGroupedBackground` behind white cards (in dark, the elevated greys), hairline
 * separators, the system's orange for a window near its limit, and its tertiary label grey for the reset lines. */
internal object UsageSheetColors {
    private val dark @Composable get() = MaterialTheme.colorScheme.surface.luminance() < .5f
    val background @Composable get() = if (dark) Color(0xFF1C1C1E) else Color(0xFFF2F2F7)
    val card @Composable get() = if (dark) Color(0xFF2C2C2E) else Color.White
    val divider @Composable get() = if (dark) Color(0xFF38383A) else Color(0xFFE5E5EA)
    val orange @Composable get() = if (dark) Color(0xFFFF9F0A) else Color(0xFFFF9500)
    val tertiary @Composable get() = if (dark) Color(0x4DEBEBF5) else Color(0x4D3C3C43)
}

private val ROW_HEIGHT = 44.dp

@Composable
private fun SheetDivider(modifier: Modifier = Modifier) {
    HorizontalDivider(modifier, thickness = 0.5.dp, color = UsageSheetColors.divider)
}

/** One inset group: its header in the secondary grey at body size, in line with the rows' text, over a rounded card. */
@Composable
private fun UsageGroup(header: String? = null, content: @Composable ColumnScope.() -> Unit) {
    if (header != null) Text(header, Modifier.padding(start = 16.dp, top = 24.dp, bottom = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.bodyMedium, color = Ink.muted)
    else Spacer(Modifier.height(20.dp))
    Surface(shape = RoundedCornerShape(20.dp), color = UsageSheetColors.card, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 16.dp), content = content)
    }
}

/** A label with its reading at the trailing edge, as an iOS list row puts a value. */
@Composable
private fun UsageLine(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyLarge,
    labelWeight: FontWeight = FontWeight.Normal,
    valueColor: Color = Ink.muted,
    valueWeight: FontWeight = FontWeight.Normal,
) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), style = style.copy(fontWeight = labelWeight))
        Text(value, style = style.copy(fontWeight = valueWeight, fontFeatureSettings = "tnum"), color = valueColor,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

internal data class UsageDisplayGroup(val header: String?, val rows: List<UsageRow>)

/**
 * Groups quota rows for the usage sheet (Option B, board docs/mocks/android-usage-sheet): Antigravity buckets
 * (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`, or model-specific buckets like `gemini-argon-wtu-weekly`) are grouped
 * by model family so the window period is not repeated on two lines. Other engines start a new group wherever a row carries a
 * `groupLabel` (such as a secondary Codex rate-limit bucket). Matches Apple's `PlanUsageDisplayGroup.group(_:provider:)`.
 */
internal fun usageDisplayGroups(rows: List<UsageRow>, provider: String?): List<UsageDisplayGroup> {
    if (rows.isEmpty()) return emptyList()
    if (provider == "antigravity") {
        val byFamily = linkedMapOf<String, MutableList<UsageRow>>()
        rows.forEach { row ->
            val id = row.key.lowercase(Locale.US)
            val family = when {
                id.endsWith("-weekly") -> id.removeSuffix("-weekly")
                id.endsWith("-5h") -> id.removeSuffix("-5h")
                else -> id
            }
            byFamily.getOrPut(family) { mutableListOf() }.add(row)
        }
        return byFamily.map { (family, grouped) ->
            val header = when (family) {
                "gemini" -> "Gemini"
                "3p" -> ENGLISH.t(Sessions.composerThirdPartyModels)
                else -> family
            }
            UsageDisplayGroup(header, grouped)
        }
    }
    val groups = mutableListOf<Pair<String?, MutableList<UsageRow>>>()
    rows.forEach { row ->
        if (row.groupLabel != null || groups.isEmpty()) groups.add(row.groupLabel to mutableListOf(row))
        else groups.last().second.add(row)
    }
    return groups.map { (header, grouped) -> UsageDisplayGroup(header, grouped) }
}

/** The same groups as one list, for a page that draws a row's `groupLabel` above it: each group's header on its first row alone,
 * so the engine page names Antigravity's buckets as the sheet does. Matches Apple's `PlanUsageDisplayGroup.headed(_:provider:)`. */
internal fun headedUsageRows(rows: List<UsageRow>, provider: String?): List<UsageRow> = usageDisplayGroups(rows, provider)
    .flatMap { group -> group.rows.mapIndexed { index, row -> row.copy(groupLabel = group.header.takeIf { index == 0 }) } }
