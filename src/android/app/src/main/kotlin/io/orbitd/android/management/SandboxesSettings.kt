package io.orbitd.android.management

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.cards.SettingChangedLine
import io.orbitd.android.cards.settingRow
import io.orbitd.android.core.cards.AccountSandbox
import io.orbitd.android.core.cards.AccountSandboxes
import io.orbitd.android.core.cards.SandboxEvent
import io.orbitd.android.core.cards.SandboxMonthUsage
import io.orbitd.android.core.cards.SandboxShare
import io.orbitd.android.core.cards.SandboxUsage
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import kotlin.math.max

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
            usage = AccountSandboxes.decodeUsage(api.get("sandboxes/usage"))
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
 *   2. This month's core-hours hero + interactive By day bar chart
 *   3. Running and pending (resource strip while running/seeding, share bar, session link, Stop)
 *   4. By month (6-month bar chart + expandable earlier-month per-sandbox shares)
 *   5. History (collapsible All sandboxes with inline event timeline and overflow actions)
 */
@Composable
internal fun SandboxesSettingsPage(api: ManagementApi, revision: Long, open: (OrbitRoute) -> Unit) {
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
    var openMonth by rememberSaveable { mutableStateOf<String?>(null) }
    var historyOpen by rememberSaveable { mutableStateOf(false) }
    var expandedHistory by remember { mutableStateOf<Set<String>>(emptySet()) }

    LaunchedEffect(api, revision) {
        while (true) {
            model.loadRows()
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

    val rows = model.rows
    val byId = remember(rows) { rows.associateBy { it.id } }
    val current = model.usage?.months?.firstOrNull()
    val earlier = model.usage?.months?.drop(1).orEmpty()
    val running = remember(rows) { rows.filter { it.state in AccountSandboxes.meteredStates } }
    val cores = remember(running) { running.sumOf { it.cpuMillis / 1000.0 } }
    val queued = remember(rows) { rows.count { it.state == "QUEUED" } }
    val active = remember(rows, current) { AccountSandboxes.activeRows(rows, current) }
    val largestActive = remember(active) { active.maxOfOrNull { it.coreHours } ?: 0.0 }
    val orderedHistory = remember(rows) { AccountSandboxes.orderedHistory(rows) }

    Box(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            Text(
                AccountSandboxes.PAGE_DESCRIPTION,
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
            SettingsGroup(null, footer = AccountSandboxes.ENABLE_DESCRIPTION) {
                SettingsSwitch(
                    title = AccountSandboxes.ENABLE_TITLE,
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

            // 2. This month's core-hours hero + By day chart
            SettingsGroup(null, footer = AccountSandboxes.HERO_NOTE) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        current?.let { AccountSandboxes.monthLabel(it.month) } ?: AccountSandboxes.THIS_MONTH_FALLBACK,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            AccountSandboxes.coreHoursNumber(current?.coreHours ?: 0.0),
                            modifier = Modifier.testTag("sandboxes-hero-hours"),
                            style = MaterialTheme.typography.headlineLarge.copy(fontWeight = FontWeight.SemiBold),
                        )
                        Text(
                            AccountSandboxes.CORE_HOURS_UNIT,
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
                            AccountSandboxes.runningNowLine(running.size, cores, queued),
                            modifier = Modifier.testTag("sandboxes-running-now"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    val monthKey = current?.month
                    val days = model.usage?.days
                    if (monthKey != null && days != null) {
                        HorizontalDivider(Modifier.padding(top = 4.dp))
                        ByDayChart(
                            month = monthKey,
                            days = days,
                            selectedDay = selectedDay,
                            onSelect = { day -> selectedDay = if (selectedDay == day) null else day },
                        )
                    }
                }
            }

            // 3. Running and pending
            SettingsGroup(AccountSandboxes.RUNNING_AND_PENDING_HEADER) {
                if (active.isEmpty()) {
                    Text(
                        if (model.rowsLoaded) AccountSandboxes.EMPTY_RUNNING else AccountSandboxes.LOADING,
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

            // 4. By month
            val months = model.usage?.months.orEmpty()
            if (months.isNotEmpty()) {
                SettingsGroup(AccountSandboxes.BY_MONTH_HEADER) {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        ByMonthChart(
                            months = months,
                            selectedMonth = openMonth,
                            onSelect = { month ->
                                if (earlier.any { it.month == month }) {
                                    openMonth = if (openMonth == month) null else month
                                }
                            },
                        )
                    }
                    if (earlier.isNotEmpty()) {
                        val maxEarlier = max(earlier.maxOfOrNull { it.coreHours } ?: 0.0, current?.coreHours ?: 0.0)
                        earlier.forEach { month ->
                            HorizontalDivider()
                            val expanded = openMonth == month.month
                            EarlierMonthRow(
                                month = month,
                                largest = maxEarlier,
                                expanded = expanded,
                                byId = byId,
                                onToggle = { openMonth = if (expanded) null else month.month },
                            )
                        }
                    }
                }
            }

            // 5. History → All sandboxes
            SettingsGroup(AccountSandboxes.HISTORY_HEADER) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .testTag("sandboxes-all-toggle")
                        .clickable(role = Role.Button) { historyOpen = !historyOpen }
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        AccountSandboxes.ALL_SANDBOXES_LABEL,
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    if (model.rowsLoaded) {
                        Text(
                            rows.size.toString(),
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
                if (historyOpen) {
                    HorizontalDivider()
                    if (orderedHistory.isEmpty()) {
                        Text(
                            if (model.rowsLoaded) AccountSandboxes.EMPTY_HISTORY else AccountSandboxes.LOADING,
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
                }
            }

            Spacer(Modifier.height(48.dp))
        }
        notice.Host(Modifier.align(Alignment.BottomCenter))
    }

    // Confirmation dialogs
    if (askingTurnOff) {
        val question = AccountSandboxes.turnOffQuestion(AccountSandboxes.stoppedByTurningOff(rows).size)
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
                    }
                }) { Text(AccountSandboxes.TURN_OFF_CONFIRM, color = Ink.red) }
            },
            dismissButton = {
                TextButton(onClick = { askingTurnOff = false }) { Text(AccountSandboxes.CANCEL) }
            },
        )
    }

    pendingStop?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingStop = null },
            title = { Text(AccountSandboxes.STOP_TITLE) },
            text = { Text(AccountSandboxes.STOP_DESCRIPTION) },
            confirmButton = {
                TextButton(onClick = {
                    pendingStop = null
                    scope.launch { model.stop(target.id)?.let { notice.show(it) } }
                }) { Text(AccountSandboxes.STOP_CONFIRM, color = Ink.red) }
            },
            dismissButton = {
                TextButton(onClick = { pendingStop = null }) { Text(AccountSandboxes.CANCEL) }
            },
        )
    }

    pendingDelete?.let { target ->
        val question = AccountSandboxes.deleteQuestion(target)
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text(question.title) },
            text = { Text(question.description) },
            confirmButton = {
                TextButton(onClick = {
                    pendingDelete = null
                    scope.launch { model.delete(target.id)?.let { notice.show(it) } }
                }) { Text(AccountSandboxes.DELETE_CONFIRM, color = Ink.red) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) { Text(AccountSandboxes.CANCEL) }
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
    val live = row.state == "RUNNING"
    val metered = row.state in AccountSandboxes.meteredStates
    val stateText = when {
        live -> listOfNotNull("Running", AccountSandboxes.timeLine(row, now)).joinToString(" · ")
        row.state == "QUEUED" -> AccountSandboxes.queuedPlaceLine(row)
        row.state in AccountSandboxes.startingStates -> "${AccountSandboxes.stateLine(row)} · ${AccountSandboxes.sandboxSizeLine(row)}"
        else -> AccountSandboxes.stateLine(row)
    }
    val res = if (metered) AccountSandboxes.sandboxResourceStrip(row) else null
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).testTag("sandbox-active:${row.id}"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SandboxDot(AccountSandboxes.dotKind(row.state), Modifier.padding(top = 6.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    AccountSandboxes.billName(row),
                    style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    stateText,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                SessionAttributionLine(row, onOpenSession)
            }
            if (live) {
                OutlinedButton(
                    onClick = onStop,
                    enabled = !busy,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.heightIn(min = 32.dp),
                ) {
                    Text(AccountSandboxes.STOP_BUTTON, style = MaterialTheme.typography.labelMedium)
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
                ResourceMetric("CPU", res.cpu, Modifier.weight(1f))
                ResourceMetric("Memory", res.memory, Modifier.weight(1f))
                Column(Modifier.weight(1.3f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("Disk", style = MaterialTheme.typography.labelSmall, color = Ink.muted)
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
                AccountSandboxes.coreHoursLine(coreHours),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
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
    val sessionId = row.runsForSessionId
    val sessionTitle = row.runsForSessionTitle
    if (sessionId == null) {
        Text(
            AccountSandboxes.FOR_YOUR_OWN_TERMINAL,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    } else if (sessionTitle != null) {
        val label = sessionTitle.ifBlank { AccountSandboxes.UNTITLED_CONVERSATION }
        Text(
            "for $label",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.primary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clickable(role = Role.Button) { onOpenSession(sessionId) },
        )
    }
}

@Composable
private fun ByDayChart(
    month: String,
    days: List<io.orbitd.android.core.cards.SandboxDayUsage>,
    selectedDay: Int?,
    onSelect: (Int) -> Unit,
) {
    val totalDays = AccountSandboxes.daysInMonth(month)
    val byDay = remember(days) {
        days.associateBy { it.day.substringAfterLast('-').toIntOrNull() ?: 0 }
    }
    val peak = remember(days) { days.maxOfOrNull { it.coreHours } ?: 0.0 }
    val top = remember(peak) { AccountSandboxes.chartTop(peak) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                AccountSandboxes.BY_DAY_TITLE,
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
                val entry = byDay[day]
                val hours = entry?.coreHours ?: 0.0
                val fraction = if (top > 0.0 && hours > 0.0) (hours / top).toFloat().coerceIn(0.06f, 1f) else 0.04f
                val selected = selectedDay == day
                val barColor = when {
                    hours <= 0.0 -> emptyColor
                    selectedDay == null || selected -> activeColor
                    else -> mutedColor
                }
                Box(
                    Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .semantics { contentDescription = "${AccountSandboxes.dayLabel(month, day)}: ${AccountSandboxes.coreHoursLine(hours)}" }
                        .clickable { onSelect(day) },
                    contentAlignment = Alignment.BottomCenter,
                ) {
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
        selectedDay?.let { day ->
            val entry = byDay[day]
            val hours = entry?.coreHours ?: 0.0
            val count = entry?.sandboxes ?: 0
            val detail = buildString {
                append(AccountSandboxes.dayLabel(month, day))
                append(" · ")
                append(AccountSandboxes.coreHoursLine(hours))
                if (count > 0) append(" · $count ${if (count == 1) "sandbox" else "sandboxes"}")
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
private fun ByMonthChart(
    months: List<SandboxMonthUsage>,
    selectedMonth: String?,
    onSelect: (String) -> Unit,
) {
    val current = months.firstOrNull()?.month ?: return
    val slots = remember(months, current) { AccountSandboxes.monthSlots(months, current) }
    val byMonth = remember(months) { months.associateBy { it.month } }
    val peak = remember(months) { months.maxOfOrNull { it.coreHours } ?: 0.0 }
    val top = remember(peak) { AccountSandboxes.chartTop(peak) }
    val activeColor = MaterialTheme.colorScheme.primary
    val mutedColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)
    val emptyColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            Text(
                "${AccountSandboxes.chartNumber(top)} ch",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Row(
            Modifier.fillMaxWidth().height(84.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            slots.forEach { slot ->
                val hours = byMonth[slot]?.coreHours ?: 0.0
                val fraction = if (top > 0.0 && hours > 0.0) (hours / top).toFloat().coerceIn(0.06f, 1f) else 0.04f
                val selected = selectedMonth == slot
                val barColor = when {
                    hours <= 0.0 -> emptyColor
                    selectedMonth == null || selected -> activeColor
                    else -> mutedColor
                }
                Column(
                    Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clickable(enabled = hours > 0.0) { onSelect(slot) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Bottom,
                ) {
                    if (hours > 0.0) {
                        Text(
                            AccountSandboxes.chartNumber(hours),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.BottomCenter) {
                        Box(
                            Modifier
                                .fillMaxWidth(0.7f)
                                .fillMaxHeight(fraction)
                                .clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp))
                                .background(barColor),
                        )
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            slots.forEach { slot ->
                Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    Text(
                        AccountSandboxes.monthShortLabel(slot),
                        style = MaterialTheme.typography.labelSmall,
                        color = if (slot == current || slot == selectedMonth) MaterialTheme.colorScheme.onSurface
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun EarlierMonthRow(
    month: SandboxMonthUsage,
    largest: Double,
    expanded: Boolean,
    byId: Map<String, AccountSandbox>,
    onToggle: () -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button, onClick = onToggle)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                AccountSandboxes.monthLabel(month.month),
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
            )
            Gauge(
                fraction = if (largest > 0.0) (month.coreHours / largest).toFloat() else 0f,
                tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.7f),
                modifier = Modifier.width(56.dp),
                height = 4.dp,
            )
            Text(
                AccountSandboxes.coreHoursLine(month.coreHours),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Icon(
                painterResource(if (expanded) R.drawable.ic_chevron_down else R.drawable.ic_chevron_forward),
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (expanded && month.sandboxes.isNotEmpty()) {
            val peak = month.sandboxes.maxOfOrNull { it.coreHours } ?: 0.0
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.45f))
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                month.sandboxes.forEach { share ->
                    MonthShareRow(share, byId[share.sandboxId], peak)
                }
            }
        }
    }
}

@Composable
private fun MonthShareRow(share: SandboxShare, live: AccountSandbox?, peak: Double) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            AccountSandboxes.shareName(share, live),
            Modifier.weight(1f),
            style = MaterialTheme.typography.bodySmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Gauge(
            fraction = if (peak > 0.0) (share.coreHours / peak).toFloat() else 0f,
            tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.65f),
            modifier = Modifier.width(48.dp),
            height = 4.dp,
        )
        Text(
            AccountSandboxes.coreHoursLine(share.coreHours),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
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
    var menuOpen by remember { mutableStateOf(false) }
    val hasActions = row.state == "RUNNING" || row.state == "QUEUED" || !row.deleted
    val statusLine = when {
        row.deleted -> AccountSandboxes.deletedLine(row) ?: AccountSandboxes.stateLine(row)
        row.state == "FAILED" -> AccountSandboxes.failureLine(row)
        row.state == "QUEUED" -> AccountSandboxes.queuedLine(row)
        else -> listOfNotNull(AccountSandboxes.stateLine(row), AccountSandboxes.timeLine(row, now)).joinToString(" · ")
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
            SandboxDot(AccountSandboxes.dotKind(row.state), Modifier.padding(top = 6.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    AccountSandboxes.billName(row),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    statusLine,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (row.state == "FAILED") Ink.red else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "${AccountSandboxes.imageLine(row)} · ${AccountSandboxes.accountDiskLine(row)}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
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
                            contentDescription = "Sandbox actions",
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        if (row.state == "RUNNING") {
                            DropdownMenuItem(
                                text = { Text(AccountSandboxes.STOP_BUTTON) },
                                onClick = { menuOpen = false; onStop() },
                            )
                        }
                        if (row.state == "QUEUED") {
                            DropdownMenuItem(
                                text = { Text(AccountSandboxes.STOP_WAITING) },
                                onClick = { menuOpen = false; onStopWaiting() },
                            )
                        }
                        if (!row.deleted) {
                            DropdownMenuItem(
                                text = { Text(AccountSandboxes.DELETE_MENU, color = Ink.red) },
                                onClick = { menuOpen = false; onDelete() },
                            )
                        }
                    }
                }
            }
        }
        Row(Modifier.padding(start = 18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (timelineOpen) AccountSandboxes.HIDE_HISTORY_BUTTON else AccountSandboxes.HISTORY_BUTTON,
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
                        AccountSandboxes.LOADING,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    historyFailed && events == null -> Text(
                        AccountSandboxes.HISTORY_LOAD_FAILED,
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
                                Text(AccountSandboxes.historyLine(event), style = MaterialTheme.typography.bodySmall)
                                Text(
                                    AccountSandboxes.historyTime(event.at),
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
