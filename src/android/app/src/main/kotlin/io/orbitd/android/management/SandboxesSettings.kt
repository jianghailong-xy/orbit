package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.cards.SettingChangedLine
import io.orbitd.android.cards.settingRow
import io.orbitd.android.core.cards.AccountSandbox
import io.orbitd.android.core.cards.AccountSandboxes
import io.orbitd.android.core.cards.SandboxDayUsage
import io.orbitd.android.core.cards.SandboxEvent
import io.orbitd.android.core.cards.SandboxOs
import io.orbitd.android.core.cards.SandboxUsage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.sandboxMachine
import io.orbitd.android.ui.sandboxOsIcon
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.ZoneId

private const val MAX_PAST_MONTHS = 1200

/**
 * State & network actions for Settings → Sandboxes (docs/sandbox-design.md §9; web `SandboxesPage.tsx`,
 * iOS `SandboxesModel.swift`): account sandboxes list, monthly/daily core-hours usage, on-demand event history,
 * stop, and delete.
 */
@Stable
internal class SandboxesSettingsModel(private val api: ManagementApi) {
    var rows by mutableStateOf<List<AccountSandbox>>(emptyList()); private set
    var rowsLoaded by mutableStateOf(false); private set
    var usage by mutableStateOf<SandboxUsage?>(null); private set
    var error by mutableStateOf<String?>(null); private set
    var histories by mutableStateOf<Map<String, List<SandboxEvent>>>(emptyMap()); private set
    var historyLoading by mutableStateOf<Set<String>>(emptySet()); private set
    var historyFailed by mutableStateOf<Set<String>>(emptySet()); private set
    var acting by mutableStateOf<Set<String>>(emptySet()); private set

    /** The type History is narrowed to (docs/sandbox-design.md S39), null for every type. Its rows and count are the server's
     *  pages, never a filter over rows held here. */
    var type by mutableStateOf<SandboxOs?>(null); private set
    var typeRows by mutableStateOf<List<AccountSandbox>>(emptyList()); private set
    var typeTotal by mutableStateOf<Int?>(null); private set
    var typeCursor by mutableStateOf<String?>(null); private set
    var typeFailed by mutableStateOf(false); private set
    var typeLoadingMore by mutableStateOf(false); private set

    /** Narrows History to one type, or back to every type; what the type before had goes at once. */
    suspend fun narrow(os: SandboxOs?) {
        if (os != type) {
            type = os
            typeRows = emptyList()
            typeTotal = null
            typeCursor = null
            typeFailed = false
            typeLoadingMore = false
        }
        loadType()
    }

    /** Reads the picked type's rows again, as many pages as are on screen. */
    suspend fun loadType() {
        val os = type ?: return
        val want = typeRows.size
        try {
            var page = typePage(os, null)
            var read = page.items
            while (read.size < want && page.nextCursor != null) {
                page = typePage(os, page.nextCursor)
                read = read + page.items
            }
            if (os != type) return
            typeRows = read.distinctBy { it.id }
            typeCursor = page.nextCursor
            typeTotal = page.total
            typeFailed = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (os == type) typeFailed = true
        }
    }

    suspend fun loadMoreOfType() {
        val os = type ?: return
        val cursor = typeCursor ?: return
        if (typeLoadingMore) return
        typeLoadingMore = true
        try {
            val page = typePage(os, cursor)
            if (os != type) return
            typeRows = (typeRows + page.items).distinctBy { it.id }
            typeCursor = page.nextCursor
            typeTotal = page.total
            typeFailed = false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (os == type) typeFailed = true
        } finally {
            if (os == type) typeLoadingMore = false
        }
    }

    private suspend fun typePage(os: SandboxOs, cursor: String?) = AccountSandboxes.decodeTypePage(
        api.get("sandboxes/account/page", listOfNotNull("kind" to os.name, cursor?.let { "cursor" to it })), os)

    suspend fun loadRows() {
        try {
            rows = AccountSandboxes.decodeSandboxes(api.get("sandboxes/account"))
            rowsLoaded = true
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!rowsLoaded) error = personalFailure(e).ifBlank { AccountSandboxes.COULD_NOT_LOAD }
        }
    }

    suspend fun loadUsage() {
        try {
            // Days and months in this device's time zone, the zone `dayOfMonth` reads Today in.
            usage = AccountSandboxes.decodeUsage(api.get("sandboxes/usage", listOf("tz" to ZoneId.systemDefault().id)))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Usage stays null or stale; rows remain actionable.
        }
    }

    suspend fun loadHistory(id: String) {
        if (id in historyLoading) return
        historyLoading = historyLoading + id
        historyFailed = historyFailed - id
        try {
            val events = AccountSandboxes.decodeHistory(api.get("sandboxes/$id/history"))
            histories = histories + (id to events)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            historyFailed = historyFailed + id
        } finally {
            historyLoading = historyLoading - id
        }
    }

    suspend fun stop(id: String): String? {
        if (id in acting) return null
        acting = acting + id
        return try {
            api.post("sandboxes/$id/stop")
            loadRows()
            loadUsage()
            loadType()
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            personalFailure(e)
        } finally {
            acting = acting - id
        }
    }

    suspend fun delete(id: String): String? {
        if (id in acting) return null
        acting = acting + id
        return try {
            api.delete("sandboxes/$id")
            histories = histories - id
            loadRows()
            loadUsage()
            loadType()
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            personalFailure(e)
        } finally {
            acting = acting - id
        }
    }
}

/**
 * Settings → Sandboxes (docs/sandbox-design.md §9; web `SandboxesPage.tsx`, iOS `SandboxesSettingsView.swift`):
 *   1. Enable sandboxes switch (with confirmation when turning off)
 *   2. Sandbox types: each narrows everything below it to itself (docs/mocks/sandbox-type-filter)
 *   3. Swipeable monthly core-hours hero + interactive By day bar chart
 *   4. Running and pending (resource strip while running/seeding, share bar, session link, Stop)
 *   5. History (collapsible All sandboxes with inline event timeline and overflow actions)
 */
@Composable
internal fun SandboxesSettingsPage(api: ManagementApi, revision: Long, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val record = remember(api) { PersonalRecord { api.get("users/me") } }
    PersonalRecordLifecycle(record, revision)
    val preference = rememberPreferenceWrite(api, record)
    val model = remember(api) { SandboxesSettingsModel(api) }
    val user = record.value as? JsonObject
    val preferences = user?.get("preferences") as? JsonObject ?: JsonObject(emptyMap())
    val enabled = AccountSandboxes.sandboxesOn(preferences)
    val scope = rememberCoroutineScope()
    val notice = remember { Notice() }

    var now by remember { mutableStateOf(Instant.now()) }
    var askingTurnOff by remember { mutableStateOf(false) }
    var pendingStop by remember { mutableStateOf<AccountSandbox?>(null) }
    var pendingDelete by remember { mutableStateOf<AccountSandbox?>(null) }
    var selectedDay by rememberSaveable { mutableStateOf<Int?>(null) }
    var historyOpen by rememberSaveable { mutableStateOf(false) }
    var picked by rememberSaveable { mutableStateOf<SandboxOs?>(null) }
    var expandedHistory by remember { mutableStateOf<Set<String>>(emptySet()) }
    val pagerState = rememberPagerState(initialPage = MAX_PAST_MONTHS) { MAX_PAST_MONTHS + 1 }

    LaunchedEffect(pagerState.currentPage) {
        selectedDay = null
    }

    LaunchedEffect(api, revision) {
        while (true) {
            model.loadRows()
            model.loadType()
            now = Instant.now()
            delay(if (AccountSandboxes.hasTransitioning(model.rows)) 3_000L else 30_000L)
        }
    }
    LaunchedEffect(api, revision) {
        while (true) {
            model.loadUsage()
            delay(60_000L)
        }
    }

    // Every sandbox of the account: the switch's question is about all of them, whatever the type.
    val allRows = model.rows
    val accountUsage = model.usage
    // The types of sandbox this server runs; nothing from an apiserver that does not say.
    val types = accountUsage?.types.orEmpty()
    val typeUsage = picked?.takeIf { it in types }?.let { accountUsage?.narrowed(it) }
    // The picked type, while the server can narrow to it.
    val type = if (typeUsage == null) null else picked
    val usage = typeUsage ?: accountUsage
    val rows = remember(allRows, type) { if (type == null) allRows else allRows.filter(type::matches) }
    val pick: (SandboxOs?) -> Unit = { picked = it; selectedDay = null }
    LaunchedEffect(model, type) { model.narrow(type) }
    val current = usage?.months?.firstOrNull()
    val running = remember(rows) { rows.filter { it.state in AccountSandboxes.meteredStates } }
    val cores = remember(running) { running.sumOf { it.cpuMillis / 1000.0 } }
    val queued = remember(rows) { rows.count { it.state == "QUEUED" } }
    // Each one's share is in the account's month: one type's months carry none.
    val shares = accountUsage?.months?.firstOrNull()
    val active = remember(rows, shares) { AccountSandboxes.activeRows(rows, shares) }
    val largestActive = remember(active) { active.maxOfOrNull { it.coreHours } ?: 0.0 }
    // One type's History is the server's pages; those of the type before are never this one's.
    val narrowed = type != null && model.type == type
    val orderedHistory = if (type == null) remember(allRows) { AccountSandboxes.orderedHistory(allRows) }
        else if (narrowed) model.typeRows else emptyList()
    val historyCount = if (type == null) allRows.size.takeIf { model.rowsLoaded } else model.typeTotal.takeIf { narrowed }

    Box(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            Text(
                l10n.t(Settings.sandboxesPageDescription),
                Modifier.padding(start = 16.dp, end = 16.dp, top = 4.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (record.busy || record.stale || record.error != null) PersonalRecordStatus(record)
            model.error?.let { err ->
                Text(
                    err,
                    Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp),
                    color = Ink.red,
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            // 1. Enable sandboxes
            SettingsGroup(null, footer = l10n.t(Settings.sandboxesDescription)) {
                SettingsSwitch(
                    title = l10n.t(Settings.sandboxesEnableTitle),
                    checked = enabled,
                    enabled = record.ready,
                    modifier = Modifier.testTag("sandboxes-enable").settingRow("sandboxesEnabled"),
                ) { next ->
                    if (next) {
                        preference("sandboxesEnabled", JsonPrimitive(true))
                    } else {
                        askingTurnOff = true
                    }
                }
                SettingChangedLine("sandboxesEnabled", user, preference)
            }

            // 2. Sandbox types; an older apiserver cannot narrow, so there they stay information
            if (types.isNotEmpty()) SandboxTypes(types, type, pick.takeIf { accountUsage?.byKind != null })

            // 3. Monthly core-hours hero + By day chart (swipe left/right to switch months)
            SettingsGroup(null, footer = l10n.t(Settings.sandboxesHeroNote)) {
                if (usage != null && current != null) {
                    HorizontalPager(
                        state = pagerState,
                        modifier = Modifier.fillMaxWidth().testTag("sandboxes-month-pager"),
                    ) { page ->
                        val monthsBack = MAX_PAST_MONTHS - page
                        val isCurrentMonth = monthsBack == 0
                        val monthKey = AccountSandboxes.shiftMonth(current.month, -monthsBack)
                        val monthData = usage.months.firstOrNull { it.month == monthKey }
                        val days = AccountSandboxes.monthDays(usage, monthKey)
                        val today = if (isCurrentMonth) AccountSandboxes.dayOfMonth(usage.asOf) else null
                        MonthUsageCardPage(
                            monthKey = monthKey,
                            type = type,
                            coreHours = monthData?.coreHours ?: 0.0,
                            days = days,
                            today = today,
                            isCurrentMonth = isCurrentMonth,
                            runningCount = running.size,
                            cores = cores,
                            queued = queued,
                            selectedDay = if (page == pagerState.currentPage) selectedDay else null,
                            onSelectDay = { day -> selectedDay = if (selectedDay == day) null else day },
                            onPrevMonth = {
                                if (page > 0) scope.launch { pagerState.animateScrollToPage(page - 1) }
                            },
                            onNextMonth = {
                                if (page < MAX_PAST_MONTHS) scope.launch { pagerState.animateScrollToPage(page + 1) }
                            },
                        )
                    }
                } else {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            l10n.t(Settings.sandboxesThisMonth),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                "…",
                                modifier = Modifier.testTag("sandboxes-hero-hours"),
                                style = MaterialTheme.typography.headlineLarge.copy(fontWeight = FontWeight.SemiBold),
                            )
                            Text(
                                l10n.t(Settings.sandboxesCoreHoursUnit),
                                Modifier.padding(bottom = 4.dp),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (running.isNotEmpty()) {
                                SandboxDot(AccountSandboxes.DotKind.LIVE)
                            }
                            Text(
                                AccountSandboxes.runningNowLine(running.size, cores, queued, l10n),
                                modifier = Modifier.testTag("sandboxes-running-now"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }

            // 4. Running and pending
            SettingsGroup(l10n.t(Settings.sandboxesRunningAndPending)) {
                if (active.isEmpty()) {
                    Text(
                        if (model.rowsLoaded) type?.emptyRunning(l10n) ?: l10n.t(Settings.sandboxesEmptyRunning) else l10n.t(Settings.sandboxesLoading),
                        Modifier.padding(16.dp).testTag("sandboxes-running-empty"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    active.forEachIndexed { index, item ->
                        if (index > 0) HorizontalDivider()
                        ActiveSandboxRow(
                            row = item.row,
                            coreHours = item.coreHours,
                            largest = largestActive,
                            now = now,
                            busy = item.row.id in model.acting,
                            onOpenSession = { id -> open(OrbitRoute(Destination.SESSION, id)) },
                            onStop = { pendingStop = item.row },
                        )
                    }
                }
            }

            // 5. History → All sandboxes
            SettingsGroup(l10n.t(Settings.sandboxesHistory)) {
                // A type with none says so in place of the fold, as web does.
                val none = type != null && historyCount == 0
                if (!none) Row(
                    Modifier
                        .fillMaxWidth()
                        .testTag("sandboxes-all-toggle")
                        .clickable(role = Role.Button) { historyOpen = !historyOpen }
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        type?.allLabel(l10n) ?: l10n.t(Settings.sandboxesAllSandboxes),
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    if (historyCount != null) {
                        Text(
                            historyCount.toString(),
                            Modifier.testTag("sandboxes-all-count"),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Icon(
                        painterResource(if (historyOpen) R.drawable.ic_chevron_down else R.drawable.ic_chevron_forward),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (historyOpen || none) {
                    if (!none) HorizontalDivider()
                    if (orderedHistory.isEmpty() && !(narrowed && model.typeFailed)) {
                        Text(
                            if (historyCount != null) type?.emptyHistory(l10n) ?: l10n.t(Settings.sandboxesEmptyHistory)
                            else l10n.t(Settings.sandboxesLoading),
                            Modifier.padding(16.dp).testTag("sandboxes-history-empty"),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        orderedHistory.forEachIndexed { index, row ->
                            if (index > 0) HorizontalDivider()
                            val showTimeline = row.id in expandedHistory
                            HistorySandboxRow(
                                row = row,
                                now = now,
                                busy = row.id in model.acting,
                                timelineOpen = showTimeline,
                                events = model.histories[row.id],
                                historyLoading = row.id in model.historyLoading,
                                historyFailed = row.id in model.historyFailed,
                                onOpenSession = { id -> open(OrbitRoute(Destination.SESSION, id)) },
                                onToggleHistory = {
                                    if (showTimeline) {
                                        expandedHistory = expandedHistory - row.id
                                    } else {
                                        expandedHistory = expandedHistory + row.id
                                        scope.launch { model.loadHistory(row.id) }
                                    }
                                },
                                onStop = { pendingStop = row },
                                onStopWaiting = {
                                    scope.launch {
                                        model.stop(row.id)?.let { notice.show(it) }
                                    }
                                },
                                onDelete = { pendingDelete = row },
                            )
                        }
                    }
                    if (narrowed && model.typeFailed) {
                        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(l10n.t(Settings.sandboxesCouldNotLoad), Modifier.weight(1f),
                                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = { scope.launch { model.loadType() } }) { Text(l10n.t(Common.retry)) }
                        }
                    } else if (narrowed && model.typeCursor != null) {
                        TextButton(onClick = { scope.launch { model.loadMoreOfType() } }, Modifier.fillMaxWidth().testTag("sandboxes-show-more"),
                            enabled = !model.typeLoadingMore) { Text(l10n.t(Settings.sandboxesShowMore)) }
                    }
                }
            }

            Spacer(Modifier.height(48.dp))
        }
        notice.Host(Modifier.align(Alignment.BottomCenter))
    }

    // Confirmation dialogs
    if (askingTurnOff) {
        val stopping = AccountSandboxes.stoppedByTurningOff(allRows)
        val question = AccountSandboxes.turnOffQuestion(
            stopping.size,
            android = stopping.count { it.isAndroid },
            windows = stopping.count { it.isWindows },
            macos = stopping.count { it.isMacos },
            l10n = l10n,
        )
        AlertDialog(
            onDismissRequest = { askingTurnOff = false },
            title = { Text(question.title) },
            text = { Text(question.description) },
            confirmButton = {
                TextButton(onClick = {
                    askingTurnOff = false
                    preference("sandboxesEnabled", JsonPrimitive(false))
                    scope.launch {
                        delay(400L)
                        model.loadRows()
                        model.loadUsage()
                        model.loadType()
                    }
                }) { Text(l10n.t(Settings.sandboxesTurnOffConfirm), color = Ink.red) }
            },
            dismissButton = {
                TextButton(onClick = { askingTurnOff = false }) { Text(l10n.t(Common.cancel)) }
            },
        )
    }

    pendingStop?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingStop = null },
            title = { Text(l10n.t(Settings.sandboxesStopTitle)) },
            text = { Text(AccountSandboxes.stopDescription(target, l10n)) },
            confirmButton = {
                TextButton(onClick = {
                    pendingStop = null
                    scope.launch { model.stop(target.id)?.let { notice.show(it) } }
                }) { Text(l10n.t(Settings.sandboxesStop), color = Ink.red) }
            },
            dismissButton = {
                TextButton(onClick = { pendingStop = null }) { Text(l10n.t(Common.cancel)) }
            },
        )
    }

    pendingDelete?.let { target ->
        val question = AccountSandboxes.deleteQuestion(target, l10n)
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text(question.title) },
            text = { Text(question.description) },
            confirmButton = {
                TextButton(onClick = {
                    pendingDelete = null
                    scope.launch { model.delete(target.id)?.let { notice.show(it) } }
                }) { Text(l10n.t(Settings.sandboxesDeleteConfirm), color = Ink.red) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) { Text(l10n.t(Common.cancel)) }
            },
        )
    }
}

@Composable
private fun SandboxDot(kind: AccountSandboxes.DotKind, modifier: Modifier = Modifier) {
    val color = when (kind) {
        AccountSandboxes.DotKind.LIVE -> Ink.green
        AccountSandboxes.DotKind.PENDING -> Ink.amber
        AccountSandboxes.DotKind.FAILED -> Ink.red
        AccountSandboxes.DotKind.STOPPED -> Ink.muted
        AccountSandboxes.DotKind.PURGED -> Ink.muted.copy(alpha = 0.45f)
    }
    Box(modifier.size(8.dp).clip(CircleShape).background(color))
}

/** The types of sandbox on offer, one tile each (docs/mocks/sandbox-type-filter). Pressing one picks it and pressing it
 *  again lets go of it; with no [select] (an apiserver that cannot narrow to a type) the tiles only inform. */
@Composable
private fun SandboxTypes(types: List<SandboxOs>, selected: SandboxOs?, select: ((SandboxOs?) -> Unit)?) {
    val l10n = LocalOrbitL10n.current
    val wide = LocalConfiguration.current.screenWidthDp >= 600
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 16.dp, end = 4.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            l10n.t(Settings.sandboxesTypesHeader),
            Modifier.weight(1f).semantics { heading() },
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (selected != null && select != null) {
            TextButton(onClick = { select(null) }, Modifier.testTag("sandbox-types-all")) { Text(l10n.t(Settings.sandboxesShowAllTypes)) }
        }
    }
    val shape = RoundedCornerShape(12.dp)
    val primary = MaterialTheme.colorScheme.primary
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).testTag("sandbox-types"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (os in types) {
            val on = os == selected
            Column(
                Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(shape)
                    .background(MaterialTheme.colorScheme.surfaceVariant)
                    .then(if (on) Modifier.background(primary.copy(alpha = 0.08f)).border(1.5.dp, primary, shape) else Modifier)
                    .then(if (select == null) Modifier.semantics(mergeDescendants = true) {}
                        else Modifier.selectable(on, role = Role.Button) { select(if (on) null else os) })
                    .padding(horizontal = 6.dp, vertical = 14.dp)
                    .testTag("sandbox-type:${os.name}"),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(painterResource(sandboxOsIcon(os.name)), null, Modifier.size(28.dp), tint = primary)
                Text(os.title(l10n), Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface)
                if (wide) Text(os.use(l10n), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
        }
    }
}

/** The sandbox's system as its logo, with its state on the corner. */
@Composable
private fun SandboxOsMark(row: AccountSandbox) {
    Box(Modifier.padding(top = 2.dp).testTag("sandbox-os:${row.kind ?: "LINUX"}")) {
        Box(
            Modifier.size(34.dp).clip(RoundedCornerShape(9.dp)).background(MaterialTheme.colorScheme.surface.copy(alpha = 0.55f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(sandboxOsIcon(row.kind)), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurface)
        }
        Box(
            Modifier.align(Alignment.BottomEnd).offset(x = 3.dp, y = 3.dp).clip(CircleShape)
                .background(MaterialTheme.colorScheme.surfaceVariant).padding(2.dp),
        ) { SandboxDot(AccountSandboxes.dotKind(row.state)) }
    }
}

/** What it runs, then what it is doing: "Linux · orbit-sandbox · Running · 1h 50m left". A row with no purpose is headed
 *  by the machine already, so its line leaves it out. */
@Composable
private fun factsLine(row: AccountSandbox, said: String) = buildAnnotatedString {
    if (AccountSandboxes.purposeLine(row) != null) {
        append(sandboxMachine(row.kind, AccountSandboxes.machineDetail(row), MaterialTheme.colorScheme.onSurface, LocalOrbitL10n.current))
        append(" · ")
    }
    if (row.state == "FAILED") withStyle(SpanStyle(color = Ink.red)) { append(said) } else append(said)
}

@Composable
private fun ActiveSandboxRow(
    row: AccountSandbox,
    coreHours: Double,
    largest: Double,
    now: Instant,
    busy: Boolean,
    onOpenSession: (String) -> Unit,
    onStop: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val live = row.state == "RUNNING"
    val metered = row.state in AccountSandboxes.meteredStates
    val stateText = when {
        live -> listOfNotNull(l10n.t(Settings.sandboxesStateRunning), AccountSandboxes.timeLine(row, now, l10n = l10n)).joinToString(" · ")
        row.state == "QUEUED" -> AccountSandboxes.queuedPlaceLine(row, l10n)
        row.state in AccountSandboxes.startingStates -> "${AccountSandboxes.stateLine(row, l10n)} · ${AccountSandboxes.sandboxSizeLine(row, l10n)}"
        else -> AccountSandboxes.stateLine(row, l10n)
    }
    val res = if (metered) AccountSandboxes.sandboxResourceStrip(row, l10n) else null
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).testTag("sandbox-active:${row.id}"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SandboxOsMark(row)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    AccountSandboxes.billName(row, l10n = l10n),
                    style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    factsLine(row, stateText),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                SessionAttributionLine(row, onOpenSession)
            }
            if (live && LocalAccounts.current.mayWork) {
                OutlinedButton(
                    onClick = onStop,
                    enabled = !busy,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.heightIn(min = 32.dp),
                ) {
                    Text(l10n.t(Settings.sandboxesStop), style = MaterialTheme.typography.labelMedium)
                }
            }
        }
        if (res != null) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.55f))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ResourceMetric(l10n.t(Settings.sandboxesCpuLabel), res.cpu, Modifier.weight(1f))
                ResourceMetric(l10n.t(Settings.sandboxesMemoryLabel), res.memory, Modifier.weight(1f))
                // An Android, Windows or macOS machine keeps no disk (web: no Disk meter).
                if (!row.isEphemeral) Column(Modifier.weight(1.3f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(l10n.t(Settings.sandboxesDiskLabel), style = MaterialTheme.typography.labelSmall, color = Ink.muted)
                        Text(
                            res.diskDetail,
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                            color = if (res.diskWarn) Ink.amber else MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    res.diskPercent?.let { pct ->
                        Gauge(
                            fraction = pct / 100f,
                            tint = if (res.diskWarn) Ink.amber else MaterialTheme.colorScheme.primary,
                            height = 4.dp,
                        )
                    }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Gauge(
                fraction = if (largest > 0.0) (coreHours / largest).toFloat() else 0f,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.weight(1f),
                height = 4.dp,
            )
            Text(
                AccountSandboxes.coreHoursLine(coreHours, l10n),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/**
 * A History row's strip (web `.sandbox-history-meters`): when it ran, then its CPU, memory and disk. A cell with nothing
 * to say (a queued row's time, an Android or Windows disk) stays empty, so the columns line up row to row.
 */
@Composable
private fun HistoryStrip(row: AccountSandbox, now: Instant, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val ran = AccountSandboxes.runWhen(row, now, l10n = l10n)
    val res = AccountSandboxes.historyResources(row, l10n)
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.55f))
            .padding(horizontal = 10.dp, vertical = 6.dp)
            .testTag("sandbox-history-strip:${row.id}"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (ran != null) ResourceMetric(ran.first, ran.second, Modifier.weight(1.4f)) else Spacer(Modifier.weight(1.4f))
        ResourceMetric(l10n.t(Settings.sandboxesCpuLabel), res.cpu, Modifier.weight(1f))
        ResourceMetric(l10n.t(Settings.sandboxesMemoryLabel), res.memory, Modifier.weight(1f))
        if (row.isEphemeral) Spacer(Modifier.weight(1.2f)) else Column(Modifier.weight(1.2f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            ResourceMetric(l10n.t(Settings.sandboxesDiskLabel), res.diskDetail)
            res.diskPercent?.let { pct ->
                Gauge(
                    fraction = pct / 100f,
                    tint = if (res.diskWarn) Ink.amber else MaterialTheme.colorScheme.primary,
                    height = 4.dp,
                )
            }
        }
    }
}

@Composable
private fun ResourceMetric(label: String, value: String, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = Ink.muted)
        Text(value, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium))
    }
}

@Composable
private fun SessionAttributionLine(row: AccountSandbox, onOpenSession: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val sessionId = row.runsForSessionId
    val sessionTitle = row.runsForSessionTitle
    if (sessionId == null) {
        Text(
            l10n.t(Settings.sandboxesForOwnTerminal),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    } else if (sessionTitle != null) {
        val label = sessionTitle.ifBlank { l10n.t(Settings.sandboxesUntitledConversation) }
        Text(
            l10n.t(Settings.sandboxesForSession, mapOf("title" to label)),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.primary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clickable(role = Role.Button) { onOpenSession(sessionId) },
        )
    }
}

@Composable
private fun MonthUsageCardPage(
    monthKey: String,
    type: SandboxOs?,
    coreHours: Double,
    days: List<SandboxDayUsage>,
    today: Int?,
    isCurrentMonth: Boolean,
    runningCount: Int,
    cores: Double,
    queued: Int,
    selectedDay: Int?,
    onSelectDay: (Int) -> Unit,
    onPrevMonth: () -> Unit,
    onNextMonth: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val label = AccountSandboxes.monthLabel(monthKey, l10n)
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                listOfNotNull(type?.title(l10n), if (isCurrentMonth) l10n.t(Settings.sandboxesMonthSoFar, mapOf("month" to label)) else label)
                    .joinToString(" · "),
                modifier = Modifier.testTag("sandboxes-hero-month"),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                IconButton(
                    onClick = onPrevMonth,
                    modifier = Modifier.size(28.dp).testTag("sandboxes-month-prev"),
                ) {
                    Icon(
                        painterResource(R.drawable.ic_chevron_back),
                        contentDescription = l10n.t(Settings.sandboxesPrevMonth),
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(
                    onClick = onNextMonth,
                    enabled = !isCurrentMonth,
                    modifier = Modifier.size(28.dp).testTag("sandboxes-month-next"),
                ) {
                    Icon(
                        painterResource(R.drawable.ic_chevron_forward),
                        contentDescription = l10n.t(Settings.sandboxesNextMonth),
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = if (isCurrentMonth) 0.35f else 1f),
                    )
                }
            }
        }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                AccountSandboxes.coreHoursNumber(coreHours),
                modifier = Modifier.testTag("sandboxes-hero-hours"),
                style = MaterialTheme.typography.headlineLarge.copy(fontWeight = FontWeight.SemiBold),
            )
            Text(
                l10n.t(Settings.sandboxesCoreHoursUnit),
                Modifier.padding(bottom = 4.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (isCurrentMonth) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (runningCount > 0) {
                    SandboxDot(AccountSandboxes.DotKind.LIVE)
                }
                Text(
                    AccountSandboxes.runningNowLine(runningCount, cores, queued, l10n),
                    modifier = Modifier.testTag("sandboxes-running-now"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        HorizontalDivider(Modifier.padding(top = 4.dp))
        ByDayChart(
            month = monthKey,
            days = days,
            today = today,
            selectedDay = selectedDay,
            onSelect = onSelectDay,
        )
    }
}

@Composable
private fun ByDayChart(
    month: String,
    days: List<SandboxDayUsage>,
    today: Int?,
    selectedDay: Int?,
    onSelect: (Int) -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val totalDays = AccountSandboxes.daysInMonth(month)
    val byDay = remember(month, days) {
        days.filter { it.day.startsWith(month) }
            .associateBy { it.day.substringAfterLast('-').toIntOrNull() ?: 0 }
    }
    val peak = remember(byDay) { byDay.values.maxOfOrNull { it.coreHours } ?: 0.0 }
    val top = remember(peak) { AccountSandboxes.chartTop(peak) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                l10n.t(Settings.sandboxesByDay),
                Modifier.weight(1f),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "${AccountSandboxes.chartNumber(top)} ch",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        val activeColor = MaterialTheme.colorScheme.primary
        val mutedColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)
        val emptyColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)
        Row(
            Modifier.fillMaxWidth().height(72.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            for (day in 1..totalDays) {
                val future = today != null && day > today
                val isToday = today != null && day == today
                val entry = if (future) null else byDay[day]
                val hours = entry?.coreHours ?: 0.0
                val fraction = if (top > 0.0 && hours > 0.0) (hours / top).toFloat().coerceIn(0.06f, 1f) else 0.04f
                val selected = selectedDay == day
                val barColor = when {
                    future || hours <= 0.0 -> emptyColor
                    selectedDay != null -> if (selected) activeColor else mutedColor
                    isToday -> mutedColor
                    else -> activeColor
                }
                val cellModifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .then(
                        if (future) Modifier
                        else Modifier
                            .semantics {
                                contentDescription = "${AccountSandboxes.dayLabel(month, day, l10n)}: ${AccountSandboxes.coreHoursLine(hours, l10n)}"
                            }
                            .clickable { onSelect(day) },
                    )
                Box(cellModifier, contentAlignment = Alignment.BottomCenter) {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .fillMaxHeight(fraction)
                            .clip(RoundedCornerShape(topStart = 2.dp, topEnd = 2.dp))
                            .background(barColor),
                    )
                }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            listOf(1, 10, 20, totalDays).forEach { tick ->
                Text(
                    tick.toString(),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        selectedDay?.takeIf { today == null || it <= today }?.let { day ->
            val entry = byDay[day]
            val hours = entry?.coreHours ?: 0.0
            val count = entry?.sandboxes ?: 0
            val dayText = AccountSandboxes.dayLabel(month, day, l10n)
            val baseDay = if (today != null && day == today) l10n.t(Settings.sandboxesDaySoFar, mapOf("day" to dayText)) else dayText
            val detail = buildString {
                append(baseDay)
                append(" · ")
                append(AccountSandboxes.coreHoursLine(hours, l10n))
                if (count > 0) append(" · ${l10n.t(Settings.sandboxesDaySandboxes, mapOf("count" to count))}")
            }
            Text(
                detail,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
        }
    }
}

@Composable
private fun HistorySandboxRow(
    row: AccountSandbox,
    now: Instant,
    busy: Boolean,
    timelineOpen: Boolean,
    events: List<SandboxEvent>?,
    historyLoading: Boolean,
    historyFailed: Boolean,
    onOpenSession: (String) -> Unit,
    onToggleHistory: () -> Unit,
    onStop: () -> Unit,
    onStopWaiting: () -> Unit,
    onDelete: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    var menuOpen by remember { mutableStateOf(false) }
    val hasActions = LocalAccounts.current.mayWork && (row.state == "RUNNING" || row.state == "QUEUED" || !row.deleted)
    // First line: what it is. Its strip under it: when it ran, and what it holds (web SandboxRow,
    // docs/mocks/sandbox-run-start-native/history-rows.png).
    val statusLine = when {
        row.deleted -> AccountSandboxes.deletedLine(row, l10n = l10n) ?: AccountSandboxes.stateLine(row, l10n)
        row.state == "FAILED" -> AccountSandboxes.failureLine(row, l10n)
        row.state == "QUEUED" -> AccountSandboxes.queuedLine(row, l10n = l10n)
        else -> listOfNotNull(AccountSandboxes.stateLine(row, l10n), AccountSandboxes.timeLine(row, now, withStart = false, l10n = l10n)).joinToString(" · ")
    }
    Column(
        Modifier
            .fillMaxWidth()
            .alpha(if (row.deleted) 0.65f else 1f)
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .testTag("sandbox-history:${row.id}"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SandboxOsMark(row)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    AccountSandboxes.billName(row, l10n = l10n),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    factsLine(row, statusLine),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                HistoryStrip(row, now, Modifier.padding(top = 4.dp))
                SessionAttributionLine(row, onOpenSession)
            }
            if (hasActions) {
                Box {
                    IconButton(
                        onClick = { menuOpen = true },
                        enabled = !busy,
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_more),
                            contentDescription = l10n.t(Settings.moreForItem, mapOf("title" to AccountSandboxes.billName(row, l10n = l10n))),
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    OrbitDropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        if (row.state == "RUNNING") {
                            DropdownMenuItem(
                                text = { Text(l10n.t(Settings.sandboxesStop)) },
                                onClick = { menuOpen = false; onStop() },
                            )
                        }
                        if (row.state == "QUEUED") {
                            DropdownMenuItem(
                                text = { Text(l10n.t(Settings.sandboxesStopWaiting)) },
                                onClick = { menuOpen = false; onStopWaiting() },
                            )
                        }
                        if (!row.deleted) {
                            DropdownMenuItem(
                                text = { Text(l10n.t(Settings.sandboxesDeleteMenu), color = Ink.red) },
                                onClick = { menuOpen = false; onDelete() },
                            )
                        }
                    }
                }
            }
        }
        Row(Modifier.padding(start = 18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (timelineOpen) l10n.t(Settings.sandboxesHideHistoryButton) else l10n.t(Settings.sandboxesHistoryButton),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.clickable(role = Role.Button, onClick = onToggleHistory).padding(vertical = 2.dp),
            )
        }
        if (timelineOpen) {
            Column(
                Modifier.padding(start = 18.dp, top = 4.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                when {
                    historyLoading && events == null -> Text(
                        l10n.t(Settings.sandboxesLoading),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    historyFailed && events == null -> Text(
                        l10n.t(Settings.sandboxesHistoryLoadFailed),
                        style = MaterialTheme.typography.bodySmall,
                        color = Ink.red,
                    )
                    events != null -> events.forEach { event ->
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Box(
                                Modifier
                                    .padding(top = 5.dp)
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(
                                        if (event.kind == "FAILED") Ink.red else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                                    ),
                            )
                            Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                Text(AccountSandboxes.historyLine(event, l10n), style = MaterialTheme.typography.bodySmall)
                                Text(
                                    AccountSandboxes.historyTime(event.at, l10n = l10n),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
